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
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Principal } from '../../../platform/auth/auth.types';
import { CurrentPrincipal, RequireBearerAuth } from '../../../platform/auth/bearer-auth.guard';
import {
  internalServerProblem,
  ProblemDetailsException,
  safeSetHeader,
} from '../../../platform/httpserver/problem-details';
import { getRequestCancellation } from '../../../platform/httpserver/request-context';
import { IdempotencyInterceptor } from '../../../platform/idempotency/idempotency.interceptor';
import { IDEMPOTENCY_HEADER_NAME } from '../../../platform/idempotency/idempotency.types';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { type CursorPage, InvalidCursorError } from '../../../platform/pagination/pagination';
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
  CursorNotePageResponseDto,
  ListNotesQueryDto,
  NoteIdParamDto,
  NoteResponseDto,
  UpdateNoteDto,
} from './note.dto';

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
@RequireBearerAuth()
@UseInterceptors(IdempotencyInterceptor)
@Controller('/api/v1/notes')
export class NoteController {
  constructor(
    private readonly service: NoteService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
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
        description: 'RFC 9110 strong entity-tag representing the current note version',
        schema: { type: 'string', example: '"1"' },
      },
      Location: {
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

  @Get(':id')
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
        description: 'RFC 9110 strong entity-tag representing the current note version',
        schema: { type: 'string', example: '"1"' },
      },
    },
  })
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
        description: 'RFC 9110 strong entity-tag representing the updated note version',
        schema: { type: 'string', example: '"2"' },
      },
    },
  })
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
