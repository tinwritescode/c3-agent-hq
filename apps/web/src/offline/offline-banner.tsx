import { m } from '@c3/web-i18n';
import { Banner } from '@c3/web-ui/banner';
import { CloudOffIcon } from '@c3/web-ui/icon';
import { useSyncExternalStore } from 'react';

function subscribeOnlineStatus(callback: () => void): () => void {
  globalThis.addEventListener('online', callback);
  globalThis.addEventListener('offline', callback);
  return () => {
    globalThis.removeEventListener('online', callback);
    globalThis.removeEventListener('offline', callback);
  };
}

function getOnlineSnapshot(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

/** Shows a calm status bar while the browser is offline so the Owner knows cached Notes are shown. */
export function OfflineBanner() {
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  if (isOnline) {
    return null;
  }

  return (
    <Banner>
      <CloudOffIcon />
      {m.offline_banner_status()}
    </Banner>
  );
}
