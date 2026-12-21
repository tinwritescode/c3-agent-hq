import { useRateLimit } from '@c3/web-data-access/query-client';
import { lazy, Suspense } from 'react';

const RateLimitNotice = lazy(() => import('./rate-limit-notice'));

/** Shown while a query is waiting out a `429 Retry-After` delay before retrying automatically. */
export function RateLimitBanner() {
  const rateLimit = useRateLimit();

  if (rateLimit === null) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <RateLimitNotice retryAt={rateLimit.retryAt} />
    </Suspense>
  );
}
