import type { ComponentType, ReactNode } from 'react';

import type { AuthMode } from '../env/schema';

export interface ClerkSignInProps {
  readonly path: string;
  readonly redirectUrl: string;
}

/** Auth capabilities attached to `RouterContext` so routes and tests share one seam. */
export interface AuthSession {
  readonly getMode: () => AuthMode;
  readonly isSignedIn: () => Promise<boolean>;
  readonly signInDev: (ownerId?: string) => Promise<void>;
  readonly signOut: () => Promise<void>;
  readonly clearLocalSession: () => void;
  readonly getDefaultDevOwnerId: () => Promise<string>;
  readonly Provider?: ComponentType<{ readonly children: ReactNode }>;
  readonly ClerkSignIn?: ComponentType<ClerkSignInProps>;
  readonly ClerkUserControl?: ComponentType;
}
