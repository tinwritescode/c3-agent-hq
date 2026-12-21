import type { IncomingMessage } from 'node:http';

import type { Principal } from '../auth/auth.types';

/**
 * Per-request execution context stored in a WeakMap keyed by the Node/Express IncomingMessage.
 * Avoids mutating Express `Request` via unsafe `as AuthenticatedRequest` casts while guaranteeing
 * automatic garbage collection once the HTTP request completes.
 */
export interface RequestContext {
  principal?: Principal;
  rawBody?: Buffer;
  abortController?: AbortController;
  deadlineMs?: number;
  disableWriteTimeout?: () => void;
  timedOut: boolean;
  disconnected: boolean;
  responseFinalizing: boolean;
  readonly capturedReplayHeaders: Record<string, string>;
}

const requestContexts = new WeakMap<IncomingMessage, RequestContext>();

export function ensureRequestContext(req: IncomingMessage): RequestContext {
  let ctx = requestContexts.get(req);
  if (!ctx) {
    ctx = {
      timedOut: false,
      disconnected: false,
      responseFinalizing: false,
      capturedReplayHeaders: {},
    };
    requestContexts.set(req, ctx);
  }
  return ctx;
}

export function getRequestContext(req: IncomingMessage): RequestContext | undefined {
  return requestContexts.get(req);
}

/**
 * Extracts the active AbortSignal and remaining millisecond budget from a request context
 * so downstream PostgreSQL operations honor REQUEST_TIMEOUT and client-disconnect cancellation.
 */
export function getRequestCancellation(req: IncomingMessage): {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
} {
  const ctx = requestContexts.get(req);
  if (!ctx) {
    return {};
  }
  const timeoutMs =
    ctx.deadlineMs !== undefined ? Math.max(1, ctx.deadlineMs - Date.now()) : undefined;
  return {
    signal: ctx.abortController?.signal,
    timeoutMs,
  };
}

/**
 * Cancels the per-response `WRITE_TIMEOUT` deadline for long-lived streaming
 * endpoints such as Server-Sent Events (`text/event-stream`).
 */
export function disableRequestWriteTimeout(req: IncomingMessage): void {
  requestContexts.get(req)?.disableWriteTimeout?.();
}
