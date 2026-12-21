import {
  context,
  propagation,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';

const matchedRouteSchema = z.object({ path: z.string() });

function finishSpan(options: { span: Span; req: Request; res: Response }): void {
  const { span, req, res } = options;
  // Express sets `req.route` once a route matches. The raw path would put ids in the span name.
  const route = matchedRouteSchema.safeParse(req.route);
  if (route.success) {
    span.updateName(`${req.method} ${route.data.path}`);
    span.setAttribute('http.route', route.data.path);
  }
  // A client that disconnects gets no status.
  if (res.headersSent) {
    span.setAttribute('http.response.status_code', res.statusCode);
    span.setStatus({ code: res.statusCode >= 500 ? SpanStatusCode.ERROR : SpanStatusCode.OK });
  }
  span.end();
}

/**
 * Opens one OpenTelemetry server span per request, as a child of the caller's span when the request
 * carries one. Without a registered provider every call here does nothing.
 */
export function traceRequests(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/healthz') {
    next();
    return;
  }

  const caller = propagation.extract(context.active(), req.headers);
  // Entering the extracted context first matters: it holds a new trace id when the caller sent none.
  context.with(caller, () => {
    trace.getTracer('c3-api').startActiveSpan(
      `${req.method} unmatched route`,
      {
        kind: SpanKind.SERVER,
        attributes: {
          'http.request.method': req.method,
          request_id: String(res.getHeader('X-Request-Id') ?? ''),
        },
      },
      (span) => {
        // 'close' follows 'finish', and is the only one of the two when the client disconnects.
        res.once('close', () => {
          finishSpan({ span, req, res });
        });
        next();
      },
    );
  });
}
