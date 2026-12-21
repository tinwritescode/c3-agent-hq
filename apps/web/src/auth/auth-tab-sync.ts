import { createBroadcastChannel, type TabBroadcastChannel } from '@c3/web-data-access/tab-sync';
import { localizeHref } from '@c3/web-i18n';
import type { QueryClient } from '@tanstack/react-query';
import type { AnyRouter } from '@tanstack/react-router';
import { z } from 'zod';

import { type AuthTabSync, NOOP_AUTH_TAB_SYNC } from './auth-tab-sync-types';
import { isSignInPathname, safeReturnPath } from './return-path';
import type { AuthSession } from './session-types';

export { type AuthTabSync, NOOP_AUTH_TAB_SYNC };

export const AUTH_SYNC_CHANNEL = 'c3-auth-sync';

const authSyncMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('signed-in'),
    senderId: z.string().min(1),
  }),
  z.object({
    type: z.literal('signed-out'),
    senderId: z.string().min(1),
  }),
]);

export type AuthSyncMessage = z.infer<typeof authSyncMessageSchema>;

export interface AuthTabSyncTarget {
  readonly router: AnyRouter;
  readonly queryClient: QueryClient;
  readonly auth: AuthSession;
}

export interface AuthTabSyncController extends AuthTabSync {
  /** Connects incoming remote auth events to this tab's router, QueryClient, and auth session. */
  readonly attach: (target: AuthTabSyncTarget) => void;
}

export interface CreateAuthTabSyncOptions {
  readonly channelName?: string;
  readonly channel?: TabBroadcastChannel;
  /** Called before sign-out begins so cross-tab query sync pauses while caches are cleared. */
  readonly onSignOutStart?: () => void;
  /** Called after sign-in completes so cross-tab query sync resumes. */
  readonly onSignIn?: () => void;
}

/**
 * Broadcasts auth state transitions (`signed-in` / `signed-out`) across tabs over
 * `BroadcastChannel` without ever placing tokens, cookies, or Owner identifiers on the wire.
 * Receiving tabs verify the real browser session and update their router and query cache.
 */
export function createAuthTabSync({
  channelName = AUTH_SYNC_CHANNEL,
  channel,
  onSignOutStart,
  onSignIn,
}: CreateAuthTabSyncOptions = {}): AuthTabSyncController {
  const senderId = crypto.randomUUID();
  const ownsChannel = channel === undefined;
  const activeChannel = channel ?? createBroadcastChannel(channelName);

  let disposed = false;
  let target: AuthTabSyncTarget | undefined;

  const post = (type: AuthSyncMessage['type']): void => {
    if (disposed) {
      return;
    }
    const message: AuthSyncMessage = { type, senderId };
    activeChannel.publish(message);
  };

  const handleSignedIn = async (current: AuthTabSyncTarget): Promise<void> => {
    const signedIn = await current.auth.isSignedIn();
    if (!signedIn || disposed) {
      return;
    }
    current.queryClient.clear();
    onSignIn?.();
    const { pathname, searchStr } = current.router.state.location;
    if (isSignInPathname(pathname)) {
      const redirectParam = new URLSearchParams(searchStr).get('redirect') ?? undefined;
      await current.router.navigate({
        href: localizeHref(safeReturnPath(redirectParam)),
        replace: true,
      });
      return;
    }
    await current.router.invalidate();
  };

  const handleSignedOut = async (current: AuthTabSyncTarget): Promise<void> => {
    onSignOutStart?.();
    current.auth.clearLocalSession();
    await current.queryClient.cancelQueries();
    try {
      const { pathname } = current.router.state.location;
      if (isSignInPathname(pathname)) {
        await current.router.invalidate();
      } else {
        await current.router.navigate({ to: '/sign-in', replace: true });
      }
    } finally {
      current.queryClient.clear();
    }
  };

  const handleMessage = async (message: AuthSyncMessage): Promise<void> => {
    if (disposed || target === undefined) {
      return;
    }
    switch (message.type) {
      case 'signed-in':
        await handleSignedIn(target);
        return;
      case 'signed-out':
        await handleSignedOut(target);
        return;
      default: {
        const _exhaustive: never = message;
        throw new Error(`unhandled auth sync message: ${String(_exhaustive)}`);
      }
    }
  };

  const unsubscribe = activeChannel.subscribe((raw) => {
    if (disposed) {
      return;
    }
    const parsed = authSyncMessageSchema.safeParse(raw);
    if (!parsed.success || parsed.data.senderId === senderId) {
      return;
    }
    void handleMessage(parsed.data).catch(() => {});
  });

  return {
    notifySignedIn: () => {
      onSignIn?.();
      post('signed-in');
    },
    notifySignedOut: () => {
      onSignOutStart?.();
      post('signed-out');
    },
    attach: (nextTarget) => {
      target = nextTarget;
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      target = undefined;
      unsubscribe();
      if (ownsChannel) {
        activeChannel.close();
      }
    },
  };
}
