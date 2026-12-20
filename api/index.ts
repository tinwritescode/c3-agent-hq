import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type C3AppContext, createC3App } from '../src/app-bootstrap';

let appPromise: Promise<C3AppContext> | undefined;

function getApp(): Promise<C3AppContext> {
  if (!appPromise) {
    appPromise = createC3App().catch((err: unknown) => {
      appPromise = undefined;
      throw err;
    });
  }
  return appPromise;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { requestHandler } = await getApp();
  requestHandler(req, res);
}
