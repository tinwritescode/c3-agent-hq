/**
 * The headers that are the same for every response, scripts and images included. Nitro sends them
 * (`routeRules` in vite.config.ts), because a static file never reaches Start's middleware.
 */
export const SECURITY_HEADERS = {
  // Two years. Without `includeSubDomains`, which would decide for sites that are not this app.
  'Strict-Transport-Security': 'max-age=63072000',
  // For browsers that do not know the policy's frame-ancestors.
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  // Other sites, the API too, learn the origin and not which Note is open.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Nothing here uses these. A feature that does removes its own entry.
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
} as const;
