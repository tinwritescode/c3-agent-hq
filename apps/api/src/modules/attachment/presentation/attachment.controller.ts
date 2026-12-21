import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Post,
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
import { TsExtension } from '../../../platform/httpserver/api-surface';
import {
  internalServerProblem,
  ProblemDetailsException,
  safeSetHeader,
} from '../../../platform/httpserver/problem-details';
import { ApiProblemResponses } from '../../../platform/httpserver/problem-responses';
import { getRequestCancellation } from '../../../platform/httpserver/request-context';
import { IdempotencyInterceptor } from '../../../platform/idempotency/idempotency.interceptor';
import { IDEMPOTENCY_HEADER_NAME } from '../../../platform/idempotency/idempotency.types';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../../platform/logger/logger';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { NoteDomainError, parseOwnerId } from '../../note/domain/note.model';
import {
  AttachmentDomainError,
  type AttachmentJson,
  toAttachmentJson,
} from '../domain/attachment.model';
import { AttachmentService } from '../domain/attachment.service';

import {
  AttachmentDownloadUrlResponseDto,
  AttachmentIdParamDto,
  AttachmentListResponseDto,
  AttachmentNoteIdParamDto,
  AttachmentResponseDto,
  PresignAttachmentDto,
  PresignAttachmentResponseDto,
} from './attachment.dto';

/**
 * HTTP transport adapter for Note Attachments (C3 TS Extension — ADR 0007, ADR 0008, ADR 0010).
 * File bytes never pass through this controller; it issues presigned upload/download URLs
 * and verifies stored objects before marking an Attachment ready.
 */
@ApiTags('Attachments')
@RequireBearerAuth()
@UseInterceptors(IdempotencyInterceptor)
@Controller('/api/v1/notes/:noteId/attachments')
export class AttachmentController {
  constructor(
    private readonly service: AttachmentService,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {}

  @Get()
  @TsExtension()
  @ApiOperation({
    operationId: 'list-note-attachments',
    summary: 'List ready Attachments for a Note',
    description:
      'Returns all ready Attachments belonging to the Note owned by the authenticated principal. Pending Attachments are omitted.',
  })
  @ApiParam({
    name: 'noteId',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AttachmentListResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async list(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AttachmentNoteIdParamDto,
    @Req() req: Request,
  ): Promise<{ items: AttachmentJson[] }> {
    try {
      const cancellation = getRequestCancellation(req);
      const items = await this.service.listReady({
        ownerId: parseOwnerId(principal.user_id),
        noteId: params.noteId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return { items: items.map(toAttachmentJson) };
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Post('presign')
  @TsExtension()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'presign-note-attachment',
    summary: 'Presign a direct upload URL for a Note Attachment',
    description:
      'Validates filename, MIME type (png/jpeg/webp/gif/pdf/txt), size (up to 10 MB), and per-Note count (up to 10), creates a Pending Attachment, and returns a short-lived presigned PUT URL for direct browser upload.',
  })
  @ApiParam({
    name: 'noteId',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER_NAME,
    required: false,
    description:
      'Optional idempotency key so retried presign requests return the same Pending Attachment',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @ApiCreatedResponse({ type: PresignAttachmentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.BAD_GATEWAY)
  async presign(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AttachmentNoteIdParamDto,
    @Body() body: PresignAttachmentDto,
    @Req() req: Request,
  ): Promise<PresignAttachmentResponseDto> {
    try {
      const cancellation = getRequestCancellation(req);
      const result = await this.service.presign({
        ownerId: parseOwnerId(principal.user_id),
        noteId: params.noteId,
        filename: body.filename,
        contentType: body.content_type,
        sizeBytes: body.size_bytes,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return {
        attachment: toAttachmentJson(result.attachment),
        upload: {
          url: result.upload.url,
          method: result.upload.method,
          headers: { ...result.upload.headers },
          expires_at: formatRfc3339Utc(result.upload.expiresAt),
        },
      };
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Post(':attachmentId/confirm')
  @TsExtension()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'confirm-note-attachment',
    summary: 'Verify uploaded object and mark Attachment ready',
    description:
      'Checks the stored object in object storage against declared size, allowed MIME type, and per-Note limit, then marks the Attachment ready without changing the Note Version.',
  })
  @ApiParam({
    name: 'noteId',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiParam({
    name: 'attachmentId',
    description: 'Attachment UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({ type: AttachmentResponseDto })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.BAD_GATEWAY)
  async confirm(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AttachmentIdParamDto,
    @Req() req: Request,
  ): Promise<AttachmentJson> {
    try {
      const cancellation = getRequestCancellation(req);
      const confirmed = await this.service.confirm({
        ownerId: parseOwnerId(principal.user_id),
        noteId: params.noteId,
        attachmentId: params.attachmentId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      return toAttachmentJson(confirmed);
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Get(':attachmentId/download-url')
  @TsExtension()
  @ApiOperation({
    operationId: 'get-note-attachment-download-url',
    summary: 'Issue a 5-minute presigned download URL for a ready Attachment',
    description:
      'Issues a short-lived presigned GET URL valid for 5 minutes for a ready Attachment owned by the authenticated principal. Objects are never public.',
  })
  @ApiParam({
    name: 'noteId',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiParam({
    name: 'attachmentId',
    description: 'Attachment UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiOkResponse({
    type: AttachmentDownloadUrlResponseDto,
    headers: {
      'Cache-Control': {
        required: true,
        description: 'Prevents caching of short-lived presigned URLs',
        schema: { type: 'string', example: 'no-store' },
      },
    },
  })
  @ApiProblemResponses(HttpStatus.NOT_FOUND, HttpStatus.BAD_GATEWAY)
  async getDownloadUrl(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AttachmentIdParamDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AttachmentDownloadUrlResponseDto> {
    try {
      const cancellation = getRequestCancellation(req);
      const signed = await this.service.getDownloadUrl({
        ownerId: parseOwnerId(principal.user_id),
        noteId: params.noteId,
        attachmentId: params.attachmentId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
      safeSetHeader({ res, req, name: 'Cache-Control', value: 'no-store' });
      return {
        url: signed.url,
        expires_at: formatRfc3339Utc(signed.expiresAt),
        expires_in_seconds: signed.expiresInSeconds,
      };
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  @Delete(':attachmentId')
  @TsExtension()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'delete-note-attachment',
    summary: 'Remove an Attachment from a Note',
    description:
      'Removes an Attachment owned by the authenticated principal without changing the Note Version, and deletes the stored object in the background.',
  })
  @ApiParam({
    name: 'noteId',
    description: 'Note UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiParam({
    name: 'attachmentId',
    description: 'Attachment UUID',
    schema: { type: 'string', format: 'uuid' },
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({ description: 'Attachment removed successfully' })
  @ApiProblemResponses(HttpStatus.NOT_FOUND)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param() params: AttachmentIdParamDto,
    @Req() req: Request,
  ): Promise<void> {
    try {
      const cancellation = getRequestCancellation(req);
      await this.service.remove({
        ownerId: parseOwnerId(principal.user_id),
        noteId: params.noteId,
        attachmentId: params.attachmentId,
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      throw this.mapDomainError(err);
    }
  }

  private mapDomainError(err: unknown): ProblemDetailsException {
    if (err instanceof ProblemDetailsException) {
      return err;
    }
    if (err instanceof NoteDomainError) {
      switch (err.kind) {
        case 'not_found':
          return new ProblemDetailsException({
            status: HttpStatus.NOT_FOUND,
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
        case 'invalid_title':
        case 'invalid_body':
        case 'empty_update':
        case 'invalid_version':
        case 'invalid_import_batch':
        case 'conflict':
        case 'upstream_error':
          return internalServerProblem(this.log, err);
        default: {
          const _exhaustive: never = err.kind;
          return internalServerProblem(
            this.log,
            new Error(`unhandled note domain error: ${String(_exhaustive)}`),
          );
        }
      }
    }
    if (err instanceof AttachmentDomainError) {
      switch (err.kind) {
        case 'not_found':
          return new ProblemDetailsException({
            status: HttpStatus.NOT_FOUND,
            detail: err.message,
          });
        case 'invalid_filename':
        case 'invalid_content_type':
        case 'invalid_size':
        case 'object_invalid':
          return new ProblemDetailsException({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            detail: err.message,
          });
        case 'limit_exceeded':
        case 'object_missing':
          return new ProblemDetailsException({
            status: HttpStatus.CONFLICT,
            detail: err.message,
          });
        case 'aborted':
          return new ProblemDetailsException({
            status: HttpStatus.SERVICE_UNAVAILABLE,
            detail: 'request timeout exceeded',
          });
        case 'storage_unavailable':
          return new ProblemDetailsException({
            status: HttpStatus.BAD_GATEWAY,
            detail: 'object storage unavailable',
          });
        default: {
          const _exhaustive: never = err.kind;
          return internalServerProblem(
            this.log,
            new Error(`unhandled attachment domain error: ${String(_exhaustive)}`),
          );
        }
      }
    }
    return internalServerProblem(this.log, err);
  }
}
