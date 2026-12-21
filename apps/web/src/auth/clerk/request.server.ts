import { auth } from '@clerk/tanstack-react-start/server';

/** The signed-in Owner's Clerk session JWT on the server, or `undefined` when signed out. */
export async function clerkTokenForRequest(): Promise<string | undefined> {
  const session = await auth();
  if (!session.isAuthenticated) {
    return undefined;
  }
  const token = await session.getToken();
  return token === null || token === '' ? undefined : token;
}

/** True when Clerk's request middleware authenticated an Owner on this request. */
export async function isClerkSignedInOnServer(): Promise<boolean> {
  const session = await auth();
  return Boolean(session.isAuthenticated && session.userId);
}
