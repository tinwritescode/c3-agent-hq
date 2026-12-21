import type { ReactNode } from 'react';

import type { AuthSession } from './session-types';

interface AuthProviderProps {
  readonly auth: AuthSession;
  readonly children: ReactNode;
}

/** Mounts Clerk's provider in Clerk mode; transparent in dev-token mode and component tests. */
export function AuthProvider({ auth, children }: AuthProviderProps) {
  if (auth.getMode() !== 'clerk' || auth.Provider === undefined) {
    return children;
  }
  const Provider = auth.Provider;
  return <Provider>{children}</Provider>;
}
