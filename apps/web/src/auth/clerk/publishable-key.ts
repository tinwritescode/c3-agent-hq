const PUBLISHABLE_KEY = /^pk_(?:test|live)_([A-Za-z0-9+/]+={0,2})$/;
const FRONTEND_API = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\$$/i;

/** The host of Clerk's Frontend API, which a publishable key holds in base64 with a `$` behind it. */
export function clerkFrontendApi(publishableKey: string): string | undefined {
  const encoded = PUBLISHABLE_KEY.exec(publishableKey)?.[1];
  return encoded === undefined ? undefined : FRONTEND_API.exec(decode(encoded))?.[1];
}

function decode(base64: string): string {
  try {
    return atob(base64);
  } catch {
    return '';
  }
}
