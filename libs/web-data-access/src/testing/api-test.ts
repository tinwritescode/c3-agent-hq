import { handleStreamNoteEvents } from '@c3/api-contract/msw';
import { http, HttpResponse } from 'msw';
import { setupWorker } from 'msw/browser';
import { test as baseTest } from 'vitest';

import { API_URL, cleanupTestQueryClients } from './test-clients';

export { API_URL };

/**
 * Vitest's `test` with `api`, the network boundary: `api.use(handleListNotes({ body }))` says what
 * the API answers. A test that calls the API without a handler fails and names the request.
 */
export const test = baseTest
  // oxlint-disable-next-line eslint/no-empty-pattern -- Vitest reads which fixtures this one needs
  .extend('worker', { scope: 'file' }, async ({}, { onCleanup }) => {
    const worker = setupWorker();
    // Vite's own requests go through.
    await worker.start({ quiet: true, onUnhandledFrame: 'bypass' });
    onCleanup(async () => {
      await worker.stop();
    });
    return worker;
  })
  .extend('api', { auto: true }, ({ worker }, { onCleanup }) => {
    const unhandled = new Set<string>();
    worker.resetHandlers(
      // Default silent SSE stream so tests rendering `/notes` without testing live events
      // stay open cleanly and can override it per test with `api.use(handleStreamNoteEvents(...))`.
      handleStreamNoteEvents(
        ({ request }) => {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(': connected\n\n'));
              request.signal.addEventListener(
                'abort',
                () => {
                  try {
                    controller.close();
                  } catch {
                    // Already closed.
                  }
                },
                { once: true },
              );
            },
          });
          return new HttpResponse(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        },
        { baseUrl: API_URL },
      ),
      http.all(`${API_URL}/*`, ({ request }) => {
        unhandled.add(`${request.method} ${request.url}`);
        return HttpResponse.error();
      }),
    );
    onCleanup(async () => {
      await cleanupTestQueryClients();
      if (unhandled.size > 0) {
        throw new Error(`no MSW handler for ${[...unhandled].join(', ')}`);
      }
    });
    return worker;
  });
