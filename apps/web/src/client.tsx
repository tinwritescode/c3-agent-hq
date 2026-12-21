import { StartClient } from '@tanstack/react-start/client';
import { StrictMode, startTransition } from 'react';
import { hydrateRoot } from 'react-dom/client';

import { registerServiceWorker } from './offline/register-sw';

registerServiceWorker();

if (document.body.dataset['offlineShell'] === 'true') {
  void import('./offline/boot-offline-shell').then(({ bootOfflineShell }) => bootOfflineShell());
} else {
  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <StartClient />
      </StrictMode>,
    );
  });
}
