import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import { type C3AppContext, createC3App } from './app-bootstrap';

const FLUSH_TIMEOUT_MS = 2_000;

const vercelContextSchema = z.object({
  get: z.custom<() => unknown>((value) => typeof value === 'function'),
});
const vercelRequestSchema = z.object({
  waitUntil: z.custom<(work: Promise<void>) => void>((value) => typeof value === 'function'),
});

/**
 * Vercel freezes the function once the response is sent. This is the contract `@vercel/functions`
 * wraps; everywhere else the process simply keeps running.
 */
function keepFunctionAliveUntil(work: Promise<void>): void {
  const vercel = vercelContextSchema.safeParse(
    Reflect.get(globalThis, Symbol.for('@vercel/request-context')),
  );
  const request = vercelRequestSchema.safeParse(vercel.data?.get());
  request.data?.waitUntil(work);
}

let appPromise: Promise<C3AppContext> | undefined;

function getApp(): Promise<C3AppContext> {
  appPromise ??= createC3App().catch((err: unknown) => {
    appPromise = undefined;
    throw err;
  });
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { requestHandler, observability, drainBackgroundWork } = await getApp();
  keepFunctionAliveUntil(
    new Promise<void>((resolve) => {
      res.once('close', () => {
        // The request's own 'close' listeners run first: one of them ends its span.
        setImmediate(() => {
          void Promise.allSettled([
            drainBackgroundWork(),
            observability.flush(FLUSH_TIMEOUT_MS),
          ]).then(() => resolve());
        });
      });
    }),
  );
  requestHandler(req, res);
}
