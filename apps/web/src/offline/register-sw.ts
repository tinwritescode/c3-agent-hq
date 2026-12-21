import { isProductionBuild } from '../env/build';

function register(): void {
  void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
    // Service worker registration can fail in restricted contexts; the app still works online.
  });
}

/**
 * Registers the static-assets-only service worker in production browser builds.
 * Skipped during SSR, dev server HMR, and Vitest component runs.
 */
export function registerServiceWorker(): void {
  if (
    !isProductionBuild ||
    import.meta.env.SSR ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }
  if (document.readyState === 'complete') {
    register();
  } else {
    globalThis.addEventListener('load', register, { once: true });
  }
}
