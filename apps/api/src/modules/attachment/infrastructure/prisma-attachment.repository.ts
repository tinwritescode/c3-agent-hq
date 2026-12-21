import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { Prisma } from '../../../generated/prisma/client';
import { type PrismaService, QueryCanceledError } from '../../../platform/database/prisma.service';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { isNoteId, isOwnerId } from '../../note/domain/note.model';
import {
  type Attachment,
  AttachmentAbortedError,
  AttachmentLimitExceededError,
  AttachmentNotFoundError,
  isAllowedAttachmentContentType,
  isAttachmentId,
  isAttachmentStatus,
} from '../domain/attachment.model';
import type {
  AttachmentRepository,
  CountReadyAttachmentsParams,
  CreatePendingAttachmentParams,
  DeleteAllAttachmentsByNoteParams,
  DeleteAttachmentByIdParams,
  DeletePendingAttachmentByIdParams,
  GetAttachmentByIdParams,
  ListAllAttachmentsByNoteParams,
  ListExpiredPendingAttachmentsParams,
  ListReadyAttachmentsParams,
  MarkAttachmentReadyParams,
} from '../domain/attachment.repository';

const ATTACHMENT_SELECT_COLUMNS = Prisma.sql`
  id, note_id, owner_id, storage_key, filename, content_type, size_bytes, status,
  created_at, confirmed_at, updated_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS confirmed_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const rawAttachmentRowSchema = z.object({
  id: z.string().refine(isAttachmentId, { error: 'invalid attachment UUID from database' }),
  note_id: z.string().refine(isNoteId, { error: 'invalid note UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  storage_key: z.string().min(1),
  filename: z.string().min(1),
  content_type: z
    .string()
    .refine(isAllowedAttachmentContentType, { error: 'invalid attachment content_type' }),
  size_bytes: z.coerce.number().int(),
  status: z.string().refine(isAttachmentStatus, { error: 'invalid attachment status' }),
  created_at: z.union([z.date(), z.string()]),
  confirmed_at: z.union([z.date(), z.string()]).nullable(),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  confirmed_at_iso: z.string().nullable(),
  updated_at_iso: z.string(),
});

const rawAttachmentRowsSchema = z.array(rawAttachmentRowSchema);
const countRowsSchema = z.array(z.object({ count: z.coerce.number().int() }));
const idRowsSchema = z.array(z.object({ id: z.string() }));

type RawAttachmentRow = z.infer<typeof rawAttachmentRowSchema>;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function rawRowToDomain(row: RawAttachmentRow): Attachment {
  return {
    id: row.id,
    noteId: row.note_id,
    ownerId: row.owner_id,
    storageKey: row.storage_key,
    filename: row.filename,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    status: row.status,
    createdAt: toDate(row.created_at),
    confirmedAt: row.confirmed_at === null ? null : toDate(row.confirmed_at),
    updatedAt: toDate(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    confirmedAtIso: row.confirmed_at_iso === null ? null : formatRfc3339Utc(row.confirmed_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function translateCancellation(err: unknown): never {
  if (err instanceof QueryCanceledError) {
    throw new AttachmentAbortedError(err.message);
  }
  throw err;
}

/**
 * PostgreSQL Attachment repository backed by Prisma 7 (`@prisma/adapter-pg`).
 * Scopes every read and mutation by `(owner_id, note_id)` and uses a transaction-scoped
 * advisory lock on `note_id` during confirm so concurrent confirms never exceed the per-Note
 * limit and never touch or lock the `notes` row (ADR 0010).
 */
@Injectable()
export class PrismaAttachmentRepository implements AttachmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createPending(params: CreatePendingAttachmentParams): Promise<Attachment> {
    const { attachment, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          INSERT INTO attachments (
            id, note_id, owner_id, storage_key, filename, content_type, size_bytes, status,
            created_at, confirmed_at, updated_at
          )
          VALUES (
            ${attachment.id}::uuid,
            ${attachment.noteId}::uuid,
            ${attachment.ownerId},
            ${attachment.storageKey},
            ${attachment.filename},
            ${attachment.contentType},
            ${attachment.sizeBytes},
            'pending',
            ${attachment.createdAt},
            NULL,
            ${attachment.updatedAt}
          )
          RETURNING ${ATTACHMENT_SELECT_COLUMNS}
        `;
        const row = rawAttachmentRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new Error('failed to insert pending attachment');
        }
        return rawRowToDomain(row);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async getById(params: GetAttachmentByIdParams): Promise<Attachment> {
    const { ownerId, noteId, attachmentId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${ATTACHMENT_SELECT_COLUMNS}
          FROM attachments
          WHERE id = ${attachmentId}::uuid
            AND note_id = ${noteId}::uuid
            AND owner_id = ${ownerId}
        `;
        const row = rawAttachmentRowsSchema.parse(rawRows)[0];
        if (!row) {
          throw new AttachmentNotFoundError();
        }
        return rawRowToDomain(row);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async listReady(params: ListReadyAttachmentsParams): Promise<Attachment[]> {
    const { ownerId, noteId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${ATTACHMENT_SELECT_COLUMNS}
          FROM attachments
          WHERE note_id = ${noteId}::uuid
            AND owner_id = ${ownerId}
            AND status = 'ready'
          ORDER BY created_at ASC, id ASC
        `;
        return rawAttachmentRowsSchema.parse(rawRows).map(rawRowToDomain);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async countReady(params: CountReadyAttachmentsParams): Promise<number> {
    const { ownerId, noteId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT COUNT(*)::int AS count
          FROM attachments
          WHERE note_id = ${noteId}::uuid
            AND owner_id = ${ownerId}
            AND status = 'ready'
        `;
        return countRowsSchema.parse(rawRows)[0]?.count ?? 0;
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async markReady(params: MarkAttachmentReadyParams): Promise<Attachment> {
    const { ownerId, noteId, attachmentId, maxPerNote, confirmedAt, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation(
        { signal, timeoutMs: timeoutMs ?? 30_000 },
        async (db) => {
          // Serialize concurrent confirms per Note without locking the `notes` row.
          await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${noteId}))`;

          const existingRaw: unknown = await db.$queryRaw`
            SELECT ${ATTACHMENT_SELECT_COLUMNS}
            FROM attachments
            WHERE id = ${attachmentId}::uuid
              AND note_id = ${noteId}::uuid
              AND owner_id = ${ownerId}
          `;
          const existing = rawAttachmentRowsSchema.parse(existingRaw)[0];
          if (!existing) {
            throw new AttachmentNotFoundError();
          }
          if (existing.status === 'ready') {
            return rawRowToDomain(existing);
          }

          const countRaw: unknown = await db.$queryRaw`
            SELECT COUNT(*)::int AS count
            FROM attachments
            WHERE note_id = ${noteId}::uuid
              AND owner_id = ${ownerId}
              AND status = 'ready'
          `;
          const readyCount = countRowsSchema.parse(countRaw)[0]?.count ?? 0;
          if (readyCount >= maxPerNote) {
            throw new AttachmentLimitExceededError();
          }

          const updatedRaw: unknown = await db.$queryRaw`
            UPDATE attachments
            SET status = 'ready',
                confirmed_at = ${confirmedAt},
                updated_at = ${confirmedAt}
            WHERE id = ${attachmentId}::uuid
              AND note_id = ${noteId}::uuid
              AND owner_id = ${ownerId}
            RETURNING ${ATTACHMENT_SELECT_COLUMNS}
          `;
          const updated = rawAttachmentRowsSchema.parse(updatedRaw)[0];
          if (!updated) {
            throw new AttachmentNotFoundError();
          }
          return rawRowToDomain(updated);
        },
      );
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async listAllByNote(params: ListAllAttachmentsByNoteParams): Promise<Attachment[]> {
    const { ownerId, noteId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${ATTACHMENT_SELECT_COLUMNS}
          FROM attachments
          WHERE note_id = ${noteId}::uuid
            AND owner_id = ${ownerId}
          ORDER BY created_at ASC, id ASC
        `;
        return rawAttachmentRowsSchema.parse(rawRows).map(rawRowToDomain);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async deleteById(params: DeleteAttachmentByIdParams): Promise<Attachment> {
    const { ownerId, noteId, attachmentId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM attachments
          WHERE id = ${attachmentId}::uuid
            AND note_id = ${noteId}::uuid
            AND owner_id = ${ownerId}
          RETURNING ${ATTACHMENT_SELECT_COLUMNS}
        `;
        const deleted = rawAttachmentRowsSchema.parse(rawRows)[0];
        if (!deleted) {
          throw new AttachmentNotFoundError();
        }
        return rawRowToDomain(deleted);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async deleteAllByNote(params: DeleteAllAttachmentsByNoteParams): Promise<Attachment[]> {
    const { ownerId, noteId, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM attachments
          WHERE note_id = ${noteId}::uuid
            AND owner_id = ${ownerId}
          RETURNING ${ATTACHMENT_SELECT_COLUMNS}
        `;
        return rawAttachmentRowsSchema.parse(rawRows).map(rawRowToDomain);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async listExpiredPending(params: ListExpiredPendingAttachmentsParams): Promise<Attachment[]> {
    const { olderThan, limit, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${ATTACHMENT_SELECT_COLUMNS}
          FROM attachments
          WHERE status = 'pending'
            AND created_at < ${olderThan}::timestamptz
          ORDER BY created_at ASC, id ASC
          LIMIT ${limit}
        `;
        return rawAttachmentRowsSchema.parse(rawRows).map(rawRowToDomain);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async deletePendingById(params: DeletePendingAttachmentByIdParams): Promise<boolean> {
    const { id, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          DELETE FROM attachments
          WHERE id = ${id}::uuid
            AND status = 'pending'
          RETURNING id
        `;
        return idRowsSchema.parse(rawRows).length > 0;
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }
}
