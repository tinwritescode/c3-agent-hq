import { createIsomorphicFn } from '@tanstack/react-start';

import { serverEnv } from '../env/env.server';

import { authMode } from './auth-mode';
import { isClerkSignedInInBrowser } from './clerk/browser';
import { isClerkSignedInOnServer } from './clerk/request.server';
import { ClerkAppProvider, ClerkSignInWidget, ClerkUserControl } from './clerk/ui';
import {
  clearDevTokenCookie,
  devTokenInBrowser,
  fetchDefaultDevOwnerId,
  signInWithDevToken,
  signOutWithDevToken,
} from './dev-token/browser';
import { defaultDevOwnerId, devTokenForRequest } from './dev-token/request.server';
import type { AuthSession } from './session-types';

const checkSignedIn = createIsomorphicFn()
  .server(async (): Promise<boolean> =>
    serverEnv().AUTH_MODE === 'clerk'
      ? isClerkSignedInOnServer()
      : (await devTokenForRequest()) !== undefined,
  )
  .client(async (): Promise<boolean> =>
    authMode() === 'clerk' ? isClerkSignedInInBrowser() : devTokenInBrowser() !== undefined,
  );

const readDefaultDevOwnerId = createIsomorphicFn()
  .server((): Promise<string> => Promise.resolve(defaultDevOwnerId()))
  .client((): Promise<string> => fetchDefaultDevOwnerId());

/** The running app's auth session, delegating to Clerk or dev-token based on `AUTH_MODE`. */
export function createAppAuthSession(): AuthSession {
  return {
    getMode: () => authMode(),
    isSignedIn: () => checkSignedIn(),
    signInDev: async (ownerId?: string) => {
      await signInWithDevToken({ data: ownerId === undefined ? {} : { ownerId } });
    },
    signOut: async () => {
      if (authMode() === 'dev-token') {
        clearDevTokenCookie();
        await signOutWithDevToken();
      }
    },
    clearLocalSession: () => {
      if (authMode() === 'dev-token') {
        clearDevTokenCookie();
      }
    },
    getDefaultDevOwnerId: () => readDefaultDevOwnerId(),
    Provider: ClerkAppProvider,
    ClerkSignIn: ClerkSignInWidget,
    ClerkUserControl,
  };
}
