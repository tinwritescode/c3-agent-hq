import { m } from '@c3/web-i18n';
import { Skeleton } from '@c3/web-ui/skeleton';
import { lazy, Suspense } from 'react';

import type { PixelHqStageProps } from './pixel-hq-stage';

const PixelHqStage = lazy(() => import('./pixel-hq-stage'));

/**
 * Lazy-loaded wrapper for the HTML5 Canvas 2D Pixel Agent HQ stage so its rendering engine
 * stays in an async chunk and keeps `/agents` cleanly within `web:budget:check`.
 */
export function PixelHqStageHost(props: PixelHqStageProps) {
  return (
    <Suspense
      fallback={
        <output aria-label={m.agents_hq_loading_canvas()} className="block">
          <Skeleton className="aspect-[3/2] w-full rounded-2xl" />
        </output>
      }
    >
      <PixelHqStage {...props} />
    </Suspense>
  );
}
