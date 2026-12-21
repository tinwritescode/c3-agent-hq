import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';

import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import {
  FEATURE_FLAGS_TOKEN,
  type FeatureFlags,
} from '../../../platform/feature-flags/feature-flags.service';
import { CoreApi, TsExtension } from '../../../platform/httpserver/api-surface';
import {
  internalServerProblem,
  ProblemDetailsException,
  safeSetHeader,
} from '../../../platform/httpserver/problem-details';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import {
  disableRequestWriteTimeout,
  getRequestCancellation,
} from '../../../platform/httpserver/request-context';
import { IdempotencyInterceptor } from '../../../platform/idempotency/idempotency.interceptor';
import { IDEMPOTENCY_HEADER_NAME } from '../../../platform/idempotency/idempotency.types';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { type CursorPage, InvalidCursorError } from '../../../platform/pagination/pagination';
import { type NoteEvent, toNoteEventJson } from '../domain/note-event';
import { NOTE_EVENT_BUS_TOKEN, type NoteEventBus } from '../domain/note-event.bus';
import { NOTE_CSV_EXPORTER_TOKEN, type NoteCsvExporter } from '../domain/note-export.port';
import { type NoteImportJobJson, toNoteImportJobJson } from '../domain/note-import.model';
import { NoteImportService } from '../domain/note-import.service';
import {
  MAX_NOTE_VERSION,
  NoteConflictError,
  NoteDomainError,
  type NoteJson,
  type NoteVersionPrecondition,
  parseOwnerId,
  toNoteJson,
} from '../domain/note.model';
import { NoteService } from '../domain/note.service';

import {
  CreateNoteDto,
  CreateNoteImportDto,
  CursorNotePageResponseDto,
  ListNotesQueryDto,
  NoteEventDto,
  NoteIdParamDto,
  NoteImportJobIdParamDto,
  NoteImportJobResponseDto,
  NoteResponseDto,
  UpdateNoteDto,
} from './note.dto';

const SSE_HEARTBEAT_INTERVAL_MS = 25_000;

function formatSseFrame(event: NoteEvent): string {
  const payload = JSON.stringify(toNoteEventJson(event));
  return `event: ${event.type}\ndata: ${payload}\n\n`;
}

function waitForDrainOrClose(res: Response): Promise<void> {
  return new Promise<void>((resolve) => {
    if (res.destroyed || res.writableEnded) {
      resolve();
      return;
    }
    const onDone = (): void => {
      res.off('drain', onDone);
      res.off('close', onDone);
      res.off('error', onDone);
      resolve();
    };
    res.once('drain', onDone);
    res.once('close', onDone);
    res.once('error', onDone);
  });
}

export function formatStrongETag(version: number): string {
  return `"${version}"`;
}

/**
 * Parses RFC 9110 §13.1.1 If-Match values directly into the constructive
 * `NoteVersionPrecondition` discriminated union:
 *   - `*` matches any existing version (`{ kind: 'any' }`)
 *   - comma-separated strong ETags such as `"1"` or `"1", "2"` (`{ kind: 'versions', versions }`)
 *
 * Weak ETags (`W/"1"`) are explicitly rejected per RFC 9110 §13.1.1.
 */
export function parseIfMatchHeader(raw: string): NoteVersionPrecondition {
  const trimmed = raw.trim();
  if (trimmed === '*') {
    return { kind: 'any' };
  }

  const parts = trimmed.split(',');
  const versions: number[] = [];

  for (const part of parts) {
    const v = part.trim();
    if (v === '') {
      throw new Error('empty ETag entry in If-Match header');
    }
    if (v.startsWith('W/') || v.startsWith('w/')) {
      throw new Error('weak ETags are not allowed in If-Match per RFC 9110');
    }
    if (v.length < 2 || !v.startsWith('"') || !v.endsWith('"')) {
      throw new Error('If-Match must contain quoted strong ETags such as "1" or *');
    }
    const inner = v.slice(1, -1);
    if (!/^\d+$/.test(inner)) {
      throw new Error('invalid ETag version in If-Match header');
    }
    const n = Number.parseInt(inner, 10);
    if (!Number.isSafeInteger(n) || n < 1 || n > MAX_NOTE_VERSION) {
      throw new Error('invalid ETag version in If-Match header');
    }
    versions.push(n);
  }

  const [first, ...rest] = versions;
  if (first === undefined) {
    throw new Error('empty ETag entry in If-Match header');
  }

  return { kind: 'versions', versions: [first, ...rest] };
}

/**
 * Thin NestJS HTTP transport adapter for the Note vertical slice.
 * Zod DTOs act as the SINGLE SOURCE OF TRUTH (DRY) for JSON parsing,
 * runtime schema validation (422 RFC 9457), and OpenAPI 3.1 / Scalar docs.
 */
@ApiTags('Notes')
@ApiExtraModels(NoteEventDto)
@RequireBearerAuth()
@UseInterceptors(IdempotencyInterceptor)
@Controller('/api/v1/notes')
export class NoteController {
  constructor(
    private readonly service: NoteService,
    @Inject(NOTE_CSV_EXPORTER_TOKEN)
    private readonly exporter: NoteCsvExporter,
    private readonly importService: NoteImportService,
    @Inject(NOTE_EVENT_BUS_TOKEN)
    private readonly eventBus: NoteEventBus,
    @Optional()
    @Inject(FEATURE_FLAGS_TOKEN)
    private readonly featureFlags?: FeatureFlags,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @CoreApi()
  @ApiOperation({
    operationId: 'list-notes',
    summary: 'List notes (cursor paginated)',
    description:
      'Returns a cursor-paginated page of notes owned by the authenticated principal. Pass next_cursor as ?cursor=... to fetch the next page.',
  })
  @ApiOkResponse({
    type: CursorNotePageResponseDto,
    headers: {
      Link: {
        description: 'RFC 8288 Web Linking header with rel="next" when more pages exist',
        schema: { type: 'string' },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.BAD_REQUEST)
  async list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListNotesQueryDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPage<NoteJson>> {
    try {
      const cancellation = getRequestCancellation(req);
      const page = await this.service.list({
        ownerId: parseOwnerId(principal.user_id),
        limit: query.limit,
        rawCursor: query.cursor,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });

      if (page.has_more && page.next_cursor) {
        safeSetHeader({
          res,
          req,
          name: 'Link',
          value: `</api/v1/notes?limit=${page.limit}&cursor=${page.next_cursor}>; rel="next"`,
        });
      }

      if (page.next_cursor) {
        return {
          items: page.items.map(toNoteJson),
          next_cursor: page.next_cursor,
          has_more: page.has_more,
          limit: page.limit,
        };
      }
      return {
        items: page.items.map(toNoteJson),
        has_more: page.has_more,
        limit: page.limit,
      };
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Post()
  @CoreApi()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'create-note',
    summary: 'Create a note',
    description:
      'Validates and stores a new note owned by the authenticated principal. Supports Idempotency-Key deduplication.',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER_NAME,
    required: false,
    description:
      'Optional idempotency key (unquoted or RFC 9651 quoted, max 128 chars) so retried POST requests only create the note once',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @ApiCreatedResponse({
    type: NoteResponseDto,
    headers: {
      ETag: {
        required: true,
        description: 'RFC 9110 strong entity-tag representing the current note version',
        schema: { type: 'string', example: '"1"' },
      },
      Location: {
        required: true,
        description: 'RFC 9110 Location URI of the newly created note',
        schema: {
          type: 'string',
          example: '/api/v1/notes/550e8400-e29b-41d4-a716-446655440000',
        },
      },
    },
  })
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateNoteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<NoteJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const created = await this.service.create({
        ownerId: parseOwnerId(principal.user_id),
        title: body.title,
        body: body.body,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });

      safeSetHeader({ res, req, name: 'ETag', value: formatStrongETag(created.version) });
      safeSetHeader({ res, req, name: 'Location', value: `/api/v1/notes/${created.id}` });
      return toNoteJson(created);
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Get('events')
  @TsExtension()
  @ApiOperation({
    operationId: 'stream-note-events',
    summary: 'Stream live Note Events (Server-Sent Events)',
    description:
      'Streams Note Events (note.created, note.updated with the new Note Version, note.deleted, attachment.added, attachment.removed, import.finished) over Server-Sent Events for the authenticated Owner only. No server-side replay store is kept; clients invalidate cached queries after reconnecting.',
  })
  @ApiOkResponse({
    description: 'Server-Sent Events stream of Note Events scoped to the authenticated Owner',
    content: {
      'text/event-stream': {
        schema: { $ref: getSchemaPath(NoteEventDto) },
      },
    },
  })
  streamEvents(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
    @Res() res: Response,
  ): void {
    const ownerId = parseOwnerId(principal.user_id);
    const cancellation = getRequestCancellation(req);

    // Long-lived SSE streams must outlive the per-response WRITE_TIMEOUT deadline.
    disableRequestWriteTimeout(req);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.status(HttpStatus.OK);

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    res.flushHeaders();
    res.write(': connected\n\n');

    let closed = false;
    let unsubscribe: (() => void) | undefined;

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      clearInterval(heartbeat);
      unsubscribe?.();
      req.off('close', cleanup);
      res.off('close', cleanup);
      res.off('error', cleanup);
      cancellation.signal?.removeEventListener('abort', cleanup);
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    };

    const heartbeat = setInterval(() => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      res.write(': keep-alive\n\n');
    }, SSE_HEARTBEAT_INTERVAL_MS);
    heartbeat.unref?.();

    unsubscribe = this.eventBus.subscribe(ownerId, {
      onEvent: (event) => {
        if (closed || res.destroyed || res.writableEnded) {
          cleanup();
          return;
        }
        res.write(formatSseFrame(event));
      },
      onClose: cleanup,
    });

    req.once('close', cleanup);
    res.once('close', cleanup);
    res.once('error', cleanup);
    cancellation.signal?.addEventListener('abort', cleanup, { once: true });

    if (cancellation.signal?.aborted || res.destroyed || res.writableEnded) {
      cleanup();
    }
  }

  @Get('export.csv')
  @TsExtension()
  @ApiOperation({
    operationId: 'export-notes-csv',
    summary: 'Stream notes as RFC 4180 CSV (Hybrid NestJS + Go Engine example)',
    description:
      'Streams all notes owned by the authenticated principal as text/csv. Delegates to go-engine (X-Export-Engine: go) when GO_ENGINE_URL is configured for O(1) streaming memory, or falls back to InProcessNoteExporter (X-Export-Engine: ts).',
  })
  @ApiOkResponse({
    description: 'RFC 4180 CSV stream of notes',
    content: { 'text/csv': { schema: { type: 'string' } } },
    headers: {
      'X-Export-Engine': {
        required: true,
        description: 'Execution engine that produced the CSV stream ("go" or "ts")',
        schema: { type: 'string', enum: ['go', 'ts'], example: 'go' },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.BAD_GATEWAY)
  async exportCsv(
    @CurrentPrincipal() principal: Principal,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const cancellation = getRequestCancellation(req);
    const requestId = String(res.getHeader('X-Request-Id') ?? '');

    let exportResult: Awaited<ReturnType<NoteCsvExporter['exportCsv']>>;
    try {
      exportResult = await this.exporter.exportCsv({
        ownerId: parseOwnerId(principal.user_id),
        requestId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw this.mapDomainError(err);
    }

    const reader = exportResult.stream.getReader();
    try {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="notes.csv"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Export-Engine', exportResult.engine);
      res.status(HttpStatus.OK);

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      res.flushHeaders();
      while (true) {
        if (res.destroyed || cancellation.signal?.aborted) {
          break;
        }
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value && value.byteLength > 0) {
          if (!res.write(value)) {
            await waitForDrainOrClose(res);
          }
        }
      }

      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    } catch (err) {
      this.log?.warn({ err, request_id: requestId }, 'csv export stream interrupted');
      if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  @Post('imports')
  @TsExtension()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'enqueue-note-import',
    summary: 'Enqueue async bulk note import (Postgres Outbox + Go pgx.CopyFrom)',
    description:
      'Persists a bulk note import job into PostgreSQL and returns 202 Accepted immediately. The companion go-engine worker pool claims pending jobs via FOR UPDATE SKIP LOCKED and copies rows atomically using pgx.CopyFrom. Supports Idempotency-Key deduplication.',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER_NAME,
    required: false,
    description:
      'Optional idempotency key so retried POST /imports requests only enqueue the batch once',
    example: '4c297434-03aa-4479-9e08-35b9d50112e7',
  })
  @ApiAcceptedResponse({
    type: NoteImportJobResponseDto,
    headers: {
      Location: {
        required: true,
        description: 'RFC 9110 status polling URI for the queued import job',
        schema: {
          type: 'string',
          example: '/api/v1/notes/imports/550e8400-e29b-41d4-a716-446655440000',
        },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async enqueueImport(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateNoteImportDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<NoteImportJobJson> {
    await this.assertNoteImportEnabled(principal);
    try {
      const cancellation = getRequestCancellation(req);
      const requestId = String(res.getHeader('X-Request-Id') ?? '');
      const job = await this.importService.enqueue({
        ownerId: parseOwnerId(principal.user_id),
        items: body.items,
        requestId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });

      safeSetHeader({
        res,
        req,
        name: 'Location',
        value: `/api/v1/notes/imports/${job.id}`,
      });
      return toNoteImportJobJson(job);
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Get('imports/:id')
  @TsExtension()
  @ApiOperation({
    operationId: 'get-note-import-job',
    summary: 'Get async bulk note import job status',
    description:
      'Returns the lifecycle status and imported_count of an import job owned by the authenticated principal.',
  })
  @ApiParam({
    name: 'id',
    description: 'Note import job UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: NoteImportJobResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async getImportById(
    @CurrentPrincipal() principal: Principal,
    @Param() params: NoteImportJobIdParamDto,
    @Req() req: Request,
  ): Promise<NoteImportJobJson> {
    await this.assertNoteImportEnabled(principal);
    try {
      const cancellation = getRequestCancellation(req);
      const job = await this.importService.getById({
        ownerId: parseOwnerId(principal.user_id),
        id: params.id,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toNoteImportJobJson(job);
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Get(':id')
  @CoreApi()
  @ApiOperation({
    operationId: 'get-note',
    summary: 'Get a note by ID',
    description: 'Fetches a single note owned by the authenticated principal.',
  })
  @ApiParam({
    name: 'id',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({
    type: NoteResponseDto,
    headers: {
      ETag: {
        required: true,
        description: 'RFC 9110 strong entity-tag representing the current note version',
        schema: { type: 'string', example: '"1"' },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async get(
    @CurrentPrincipal() principal: Principal,
    @Param() params: NoteIdParamDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<NoteJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const note = await this.service.get({
        ownerId: parseOwnerId(principal.user_id),
        id: params.id,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      safeSetHeader({ res, req, name: 'ETag', value: formatStrongETag(note.version) });
      return toNoteJson(note);
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Patch(':id')
  @CoreApi()
  @ApiOperation({
    operationId: 'update-note',
    summary: 'Partially update a note (RFC 9110 ETag / If-Match optimistic locking)',
    description:
      'Partially updates a note owned by the authenticated principal. Omitted fields keep their current values. Send the strong ETag in `If-Match` (supports `*` and comma-separated lists; returns 412 Precondition Failed on mismatch) or pass `version` in the body (returns 409 Conflict on mismatch).',
  })
  @ApiParam({
    name: 'id',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiHeader({
    name: 'If-Match',
    required: false,
    description:
      'RFC 9110 strong ETag (e.g. "1", "1", "2", or *) matching the current version (returns 412 Precondition Failed on mismatch)',
    example: '"1"',
  })
  @ApiOkResponse({
    type: NoteResponseDto,
    headers: {
      ETag: {
        required: true,
        description: 'RFC 9110 strong entity-tag representing the updated note version',
        schema: { type: 'string', example: '"2"' },
      },
    },
  })
  @ApiProblemResponses(
    HttpStatus.BAD_REQUEST,
    HttpStatus.NOT_FOUND,
    HttpStatus.CONFLICT,
    HttpStatus.PRECONDITION_FAILED,
    HttpStatus.PRECONDITION_REQUIRED,
  )
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param() params: NoteIdParamDto,
    @Headers('if-match') ifMatchRaw: string | undefined,
    @Body() body: UpdateNoteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<NoteJson> {
    const trimmedIfMatch = (ifMatchRaw ?? '').trim();
    const usedIfMatch = trimmedIfMatch !== '';

    let precondition: NoteVersionPrecondition | undefined;

    if (usedIfMatch) {
      try {
        precondition = parseIfMatchHeader(trimmedIfMatch);
      } catch (err) {
        throw new ProblemDetailsException({
          status: HttpStatus.PRECONDITION_FAILED,
          detail: err instanceof Error ? err.message : 'invalid If-Match header',
        });
      }

      if (
        body.version !== undefined &&
        body.version > 0 &&
        precondition.kind === 'versions' &&
        !precondition.versions.includes(body.version)
      ) {
        throw new ProblemDetailsException({
          status: HttpStatus.BAD_REQUEST,
          detail: 'If-Match ETag does not match body version',
        });
      }
    } else if (body.version !== undefined && body.version > 0) {
      precondition = { kind: 'versions', versions: [body.version] };
    }

    if (!precondition) {
      throw new ProblemDetailsException({
        status: HttpStatus.PRECONDITION_REQUIRED,
        detail: 'If-Match header (or body version) is required for conditional updates',
      });
    }

    try {
      const cancellation = getRequestCancellation(req);
      const updated = await this.service.update({
        id: params.id,
        ownerId: parseOwnerId(principal.user_id),
        title: body.title,
        body: body.body,
        precondition,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });

      safeSetHeader({ res, req, name: 'ETag', value: formatStrongETag(updated.version) });
      return toNoteJson(updated);
    } catch (err) {
      // Per RFC 9110 §13.1.1, a failed If-Match precondition returns 412 Precondition Failed.
      if (usedIfMatch && err instanceof NoteConflictError) {
        throw new ProblemDetailsException({
          status: HttpStatus.PRECONDITION_FAILED,
          detail: 'ETag in If-Match no longer matches current resource version',
        });
      }
      throw this.mapDomainError(err);
    }
  }

  @Delete(':id')
  @CoreApi()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'delete-note',
    summary: 'Delete a note',
    description: 'Deletes an existing note owned by the authenticated principal.',
  })
  @ApiParam({
    name: 'id',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({ description: 'Note deleted successfully' })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param() params: NoteIdParamDto,
    @Req() req: Request,
  ): Promise<void> {
    try {
      const cancellation = getRequestCancellation(req);
      await this.service.delete({
        ownerId: parseOwnerId(principal.user_id),
        id: params.id,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  /** Enforces the `note-import` OpenFeature flag with the Owner's id as targeting key. */
  private async assertNoteImportEnabled(principal: Principal): Promise<void> {
    if (!this.featureFlags) {
      return;
    }
    const enabled = await this.featureFlags.isEnabled('note-import', {
      targetingKey: principal.user_id,
    });
    if (!enabled) {
      throw new ProblemDetailsException({
        status: HttpStatus.NOT_FOUND,
        detail: 'note import is disabled',
      });
    }
  }

  /**
   * Single place translating domain errors into RFC 9457 HTTP errors while
   * masking unexpected internal failures.
   */
  private mapDomainError(err: unknown): ProblemDetailsException {
    if (err instanceof ProblemDetailsException) {
      return err;
    }
    if (err instanceof InvalidCursorError) {
      return new ProblemDetailsException({
        status: HttpStatus.BAD_REQUEST,
        detail: err.message,
      });
    }
    if (err instanceof NoteDomainError) {
      switch (err.kind) {
        case 'not_found':
          return new ProblemDetailsException({
            status: HttpStatus.NOT_FOUND,
            detail: err.message,
          });
        case 'invalid_title':
        case 'invalid_body':
        case 'invalid_version':
        case 'empty_update':
        case 'invalid_import_batch':
          return new ProblemDetailsException({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            detail: err.message,
          });
        case 'conflict':
          return new ProblemDetailsException({
            status: HttpStatus.CONFLICT,
            detail: err.message,
          });
        case 'invalid_owner':
          return new ProblemDetailsException({
            status: HttpStatus.UNAUTHORIZED,
            detail: err.message,
          });
        case 'aborted':
          return new ProblemDetailsException({
            status: HttpStatus.SERVICE_UNAVAILABLE,
            detail: 'request timeout exceeded',
          });
        case 'upstream_error':
          return new ProblemDetailsException({
            status: HttpStatus.BAD_GATEWAY,
            detail: 'upstream engine unavailable',
          });
        default: {
          const _exhaustive: never = err.kind;
          return internalServerProblem(
            this.log,
            new Error(`unhandled domain error: ${String(_exhaustive)}`),
          );
        }
      }
    }
    return internalServerProblem(this.log, err);
  }
}
