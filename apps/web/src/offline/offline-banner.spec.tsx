import { setTestLocale } from '@c3/web-i18n/testing';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';

import { OfflineBanner } from './offline-banner';

afterEach(() => {
  vi.restoreAllMocks();
  setTestLocale('en');
});

test('shows the offline status banner only when the browser is offline', async () => {
  let online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);

  const screen = await render(<OfflineBanner />);
  await expect.element(screen.getByText('Offline — showing saved Notes.')).not.toBeInTheDocument();

  online = false;
  globalThis.dispatchEvent(new Event('offline'));
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Offline — showing saved Notes.');

  online = true;
  globalThis.dispatchEvent(new Event('online'));
  await expect.element(screen.getByText('Offline — showing saved Notes.')).not.toBeInTheDocument();
});

test('shows the offline status banner in Vietnamese when on a Vietnamese route', async () => {
  setTestLocale('vi');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

  const screen = await render(<OfflineBanner />);
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Đang ngoại tuyến — hiển thị các ghi chú đã lưu.');
});
