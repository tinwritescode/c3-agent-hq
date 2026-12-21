/** Propagates sign-in and sign-out transitions across same-origin browser tabs. */
export interface AuthTabSync {
  readonly notifySignedIn: () => void;
  readonly notifySignedOut: () => void;
  readonly dispose: () => void;
}

export const NOOP_AUTH_TAB_SYNC: AuthTabSync = {
  notifySignedIn: () => {},
  notifySignedOut: () => {},
  dispose: () => {},
};
