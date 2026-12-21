import { getToken } from '@clerk/tanstack-react-start';

/** The signed-in Owner's Clerk session JWT in the browser, or `undefined` when signed out. */
export async function clerkTokenInBrowser(): Promise<string | undefined> {
  const token = await getToken();
  return token === null || token === '' ? undefined : token;
}

/** True when Clerk holds an active session in the browser. */
export async function isClerkSignedInInBrowser(): Promise<boolean> {
  return (await clerkTokenInBrowser()) !== undefined;
}
