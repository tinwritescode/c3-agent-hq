import type { CspSources } from './csp-sources';

const SELF = "'self'";
const UNSAFE_INLINE = "'unsafe-inline'";

interface PolicyOptions {
  /** Random per response. `<HeadContent>` and `<Scripts>` put it on every tag they write. */
  readonly nonce: string;
  readonly features: readonly CspSources[];
  readonly isDevServer: boolean;
}

/** The value of the `Content-Security-Policy` header. */
export function contentSecurityPolicy({ nonce, features, isDevServer }: PolicyOptions): string {
  const policy = new Map<string, readonly string[]>([
    ['default-src', [SELF]],
    // No host list, not even the app's own: one file on an allowed host that anyone can influence
    // would be enough to run a script.
    ['script-src', [`'nonce-${nonce}'`, "'strict-dynamic'"]],
    ['style-src', [SELF, `'nonce-${nonce}'`]],
    ['connect-src', [SELF]],
    // Without it, workers follow script-src, which names no host.
    ['worker-src', [SELF]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', [SELF]],
    ['frame-ancestors', ["'none'"]],
  ]);

  // Vite's dev server sends CSS as scripts that write <style> tags without a nonce.
  const all = isDevServer ? [...features, { 'style-src': [UNSAFE_INLINE] }] : features;
  for (const [directive, sources] of all.flatMap((feature) => Object.entries(feature))) {
    policy.set(directive, [...(policy.get(directive) ?? [SELF]), ...sources]);
  }

  return [...policy]
    .map(([directive, sources]) => [directive, ...withoutUselessNonce(sources)].join(' '))
    .join('; ');
}

/** Browsers ignore 'unsafe-inline' next to a nonce, so the two never go together. */
function withoutUselessNonce(sources: readonly string[]): Iterable<string> {
  const unique = new Set(sources);
  return unique.has(UNSAFE_INLINE)
    ? [...unique].filter((source) => !source.startsWith("'nonce-"))
    : unique;
}
