import { STATUS_CODES } from 'node:http';
import {
  type ArgumentMetadata,
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodValidationException, ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import type { AppLogger } from '../logger/logger';
import { ensureRequestContext, getRequestContext } from './request-context';

export const PROBLEM_JSON_CONTENT_TYPE = 'application/problem+json';

/**
 * Sentinels assigned to `req.body` by the raw-body middleware to defer request-body
 * errors (`400 Bad Request` / `415 Unsupported Media Type`) until `C3ValidationPipe`
 * runs AFTER Express routing (`404`) and `BearerAuthGuard` (`401`), achieving 1:1
 * precedence parity with Go C3 / Huma v2.
 */
export const JSON_PARSE_ERROR_SENTINEL = Symbol('JSON_PARSE_ERROR');
export const EMPTY_BODY_SENTINEL = Symbol('EMPTY_BODY');

const UNSUPPORTED_MEDIA_TYPE_TAG = Symbol('UNSUPPORTED_MEDIA_TYPE');

export interface UnsupportedMediaTypeSentinel {
  readonly [UNSUPPORTED_MEDIA_TYPE_TAG]: true;
  readonly contentType: string;
}

export function createUnsupportedMediaTypeSentinel(
  contentType: string,
): UnsupportedMediaTypeSentinel {
  return {
    [UNSUPPORTED_MEDIA_TYPE_TAG]: true,
    contentType,
  };
}

function isUnsupportedMediaTypeSentinel(value: unknown): value is UnsupportedMediaTypeSentinel {
  return (
    typeof value === 'object' &&
    value !== null &&
    UNSUPPORTED_MEDIA_TYPE_TAG in value &&
    'contentType' in value &&
    typeof value.contentType === 'string'
  );
}

export interface ProblemErrorDetail {
  readonly location?: string;
  readonly message: string;
  readonly value?: unknown;
}

/**
 * RFC 9457 Problem Details for HTTP APIs (wire-compatible with Huma v2 / C3).
 */
export interface ProblemDetails {
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly errors?: ProblemErrorDetail[];
}

const zodIssueLikeSchema = z.object({
  path: z.array(z.union([z.string(), z.number(), z.symbol()])),
  message: z.string(),
  keys: z.array(z.string()).optional(),
});

const zodErrorLikeSchema = z.object({
  issues: z.array(zodIssueLikeSchema),
});

const httpErrorShapeSchema = z.object({
  status: z.number().optional(),
  statusCode: z.number().optional(),
  type: z.string().optional(),
});

export function httpStatusTitle(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}

export function buildProblemDetails(options: {
  status: number;
  detail: string;
  title?: string;
  errors?: ProblemErrorDetail[];
}): ProblemDetails {
  const base: ProblemDetails = {
    title: options.title ?? httpStatusTitle(options.status),
    status: options.status,
    detail: options.detail,
  };
  if (options.errors && options.errors.length > 0) {
    return { ...base, errors: options.errors };
  }
  return base;
}

export interface SafeSetHeaderParams {
  readonly res: Response;
  readonly name: string;
  readonly value: string;
  readonly req?: Request;
}

/**
 * Sets an HTTP response header safely (no-op on `res` if headers were already flushed,
 * the request timed out, or the client disconnected) while still recording replayable
 * headers (`ETag`, `Location`, `Link`) on the request context so a committed idempotent
 * mutation can still cache them for replay.
 */
export function safeSetHeader(params: SafeSetHeaderParams): void {
  const { res, name, value, req } = params;
  const ctx = req ? ensureRequestContext(req) : undefined;
  if (ctx) {
    ctx.capturedReplayHeaders[name] = value;
  }
  if (!res.headersSent && !ctx?.timedOut && !ctx?.disconnected) {
    res.setHeader(name, value);
  }
}

/**
 * Writes an RFC 9457 `application/problem+json` response directly to an Express response
 * (used by middlewares, guards, and global exception filter).
 * Respects RFC 9110 HEAD semantics (empty body for HEAD requests).
 */
export function sendProblemResponse(options: {
  req: Request;
  res: Response;
  status: number;
  detail: string;
  title?: string;
  errors?: ProblemErrorDetail[];
  headers?: Record<string, string>;
}): void {
  const { req, res, status, detail, title, errors, headers } = options;
  if (res.headersSent || res.destroyed) {
    return;
  }

  if (headers) {
    for (const [name, value] of Object.entries(headers)) {
      res.setHeader(name, value);
    }
  }

  res.setHeader('Content-Type', PROBLEM_JSON_CONTENT_TYPE);
  if (req.method === 'HEAD') {
    res.status(status).end();
    return;
  }

  const problem = buildProblemDetails({ status, detail, title, errors });
  res.status(status).send(JSON.stringify(problem));
}

/**
 * Structured HTTP exception carrying RFC 9457 Problem Details and optional response headers
 * (e.g. `WWW-Authenticate`, `Retry-After`).
 */
export class ProblemDetailsException extends HttpException {
  readonly problem: ProblemDetails;
  readonly responseHeaders: Record<string, string>;

  constructor(options: {
    status: number;
    detail: string;
    title?: string;
    errors?: ProblemErrorDetail[];
    headers?: Record<string, string>;
  }) {
    const problem = buildProblemDetails(options);
    super(problem, options.status);
    this.problem = problem;
    this.responseHeaders = options.headers ?? {};
  }
}

export function internalServerProblem(
  log: AppLogger | undefined,
  err: unknown,
): ProblemDetailsException {
  if (log && err !== undefined) {
    log.error({ err }, 'internal operation error');
  }
  return new ProblemDetailsException({
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    detail: 'internal server error',
  });
}

function mapParamTypeToLocation(paramType: ArgumentMetadata['type']): string {
  switch (paramType) {
    case 'param':
      return 'path';
    case 'query':
      return 'query';
    case 'body':
      return 'body';
    default:
      return 'request';
  }
}

function extractZodErrorDetails(
  rawZodError: unknown,
  locationPrefix: string,
): ProblemErrorDetail[] | undefined {
  const parsed = zodErrorLikeSchema.safeParse(rawZodError);
  if (!parsed.success) {
    return undefined;
  }
  const details: ProblemErrorDetail[] = [];
  for (const issue of parsed.data.issues) {
    if (issue.path.length === 0 && issue.keys && issue.keys.length > 0) {
      for (const unknownKey of issue.keys) {
        details.push({
          location: `${locationPrefix}.${unknownKey}`,
          message: 'unexpected property',
        });
      }
      continue;
    }
    details.push({
      location:
        issue.path.length > 0
          ? `${locationPrefix}.${issue.path.map(String).join('.')}`
          : locationPrefix,
      message: issue.message,
    });
  }
  return details;
}

/**
 * Location-aware Zod validation pipe:
 *   - Converts deferred body sentinels (`UNSUPPORTED_MEDIA_TYPE` -> `415`, `EMPTY_BODY` -> `400`,
 *     `JSON_PARSE_ERROR` -> `400`) AFTER routing (`404`) and `BearerAuthGuard` (`401`).
 *   - Tags Zod validation errors (including strict unknown keys) with accurate RFC 9457
 *     locations (`body.*`, `query.*`, `path.*`) matching Huma v2 / Go C3.
 */
export class C3ValidationPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type === 'body') {
      if (isUnsupportedMediaTypeSentinel(value)) {
        throw new ProblemDetailsException({
          status: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
          detail: 'validation failed',
          errors: [
            {
              location: 'body',
              message: `unknown content type: ${value.contentType}`,
            },
          ],
        });
      }
      if (value === EMPTY_BODY_SENTINEL) {
        throw new ProblemDetailsException({
          status: HttpStatus.BAD_REQUEST,
          detail: 'request body is required',
        });
      }
      if (value === JSON_PARSE_ERROR_SENTINEL) {
        throw new ProblemDetailsException({
          status: HttpStatus.BAD_REQUEST,
          detail: 'invalid JSON request body',
        });
      }
    }

    try {
      return super.transform(value, metadata);
    } catch (err) {
      if (err instanceof ZodValidationException) {
        const prefix = mapParamTypeToLocation(metadata.type);
        const errors = extractZodErrorDetails(err.getZodError(), prefix);
        throw new ProblemDetailsException({
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          detail: 'validation failed',
          errors,
        });
      }
      throw err;
    }
  }
}

function extractClientMessage(exception: HttpException, status: number): string {
  const response = exception.getResponse();
  if (typeof response === 'string' && response.trim() !== '') {
    return response;
  }
  if (typeof response === 'object' && response !== null) {
    if ('detail' in response && typeof response.detail === 'string' && response.detail !== '') {
      return response.detail;
    }
    if ('message' in response) {
      if (typeof response.message === 'string' && response.message !== '') {
        return response.message;
      }
      if (Array.isArray(response.message) && response.message.length > 0) {
        return response.message.map(String).join('; ');
      }
    }
  }
  return httpStatusTitle(status);
}

/**
 * Global NestJS ExceptionFilter ensuring EVERY 4xx/5xx error — including Zod validation
 * errors (422), unsupported media types (415), unmatched routes (404), body limit (413),
 * guards (401), and unexpected exceptions (500, masked) — is serialized as RFC 9457
 * `application/problem+json`.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(private readonly log?: AppLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();

    const reqCtx = getRequestContext(req);
    if (res.headersSent || res.destroyed || reqCtx?.timedOut || reqCtx?.disconnected) {
      return;
    }

    if (exception instanceof ProblemDetailsException) {
      const status = exception.getStatus();
      const detail = status >= 500 ? 'internal server error' : exception.problem.detail;
      if (status >= 500) {
        this.logUnhandledError(req, res, status, exception);
      }
      sendProblemResponse({
        req,
        res,
        status,
        detail,
        title: exception.problem.title,
        errors: status >= 500 ? undefined : exception.problem.errors,
        headers: exception.responseHeaders,
      });
      return;
    }

    if (exception instanceof ZodValidationException) {
      const errors = extractZodErrorDetails(exception.getZodError(), 'body');
      sendProblemResponse({
        req,
        res,
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        detail: 'validation failed',
        errors,
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        this.logUnhandledError(req, res, status, exception);
        sendProblemResponse({
          req,
          res,
          status,
          detail: 'internal server error',
        });
        return;
      }

      sendProblemResponse({
        req,
        res,
        status,
        detail: extractClientMessage(exception, status),
      });
      return;
    }

    if (isPayloadTooLargeError(exception)) {
      sendProblemResponse({
        req,
        res,
        status: HttpStatus.PAYLOAD_TOO_LARGE,
        detail: 'request body exceeds maximum allowed size',
      });
      return;
    }

    if (isMalformedJsonError(exception)) {
      sendProblemResponse({
        req,
        res,
        status: HttpStatus.BAD_REQUEST,
        detail: 'invalid JSON request body',
      });
      return;
    }

    this.logUnhandledError(req, res, HttpStatus.INTERNAL_SERVER_ERROR, exception);
    sendProblemResponse({
      req,
      res,
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'internal server error',
    });
  }

  private logUnhandledError(req: Request, res: Response, status: number, err: unknown): void {
    this.log?.error(
      {
        status,
        method: req.method,
        path: req.path,
        request_id: String(res.getHeader('X-Request-Id') ?? ''),
        err,
      },
      'unhandled http error',
    );
  }
}

export function isPayloadTooLargeError(err: unknown): boolean {
  const parsed = httpErrorShapeSchema.safeParse(err);
  if (!parsed.success) {
    return false;
  }
  return (
    parsed.data.type === 'entity.too.large' ||
    parsed.data.status === HttpStatus.PAYLOAD_TOO_LARGE ||
    parsed.data.statusCode === HttpStatus.PAYLOAD_TOO_LARGE
  );
}

export function isMalformedJsonError(err: unknown): boolean {
  const parsed = httpErrorShapeSchema.safeParse(err);
  if (!parsed.success) {
    return false;
  }
  return (
    parsed.data.type === 'entity.parse.failed' ||
    (err instanceof SyntaxError && (parsed.data.status === 400 || parsed.data.statusCode === 400))
  );
}
