import type { PublicEnv } from '../../env/schema';
import type { CspSources } from '../../security/csp-sources';

import { clerkFrontendApi } from './publishable-key';

/**
 * What Clerk's components load, from
 * https://clerk.com/docs/guides/secure/best-practices/csp-headers (read in December 2026).
 * Its script hosts are not here: `<ClerkProvider nonce>` starts Clerk's script, which starts the rest.
 */
export function clerkCspSources({ PUBLIC_CLERK_PUBLISHABLE_KEY }: PublicEnv): CspSources {
  const frontendApi = clerkFrontendApi(PUBLIC_CLERK_PUBLISHABLE_KEY);
  if (frontendApi === undefined) {
    return {};
  }
  return {
    // Fraud protection also uses ports other than 443, hence `:*`.
    'connect-src': [`https://${frontendApi}`, 'https://*.protect.clerk.com:*'],
    // Cloudflare Turnstile, the bot check on sign-up.
    'frame-src': ['https://challenges.cloudflare.com', 'https://*.protect.clerk.com'],
    'img-src': ['https://img.clerk.com'],
    // Clerk writes its styles at run time and does not put a nonce on them.
    'style-src': ["'unsafe-inline'"],
    'worker-src': ['blob:'],
  };
}
