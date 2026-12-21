import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { Prisma } from '../../../generated/prisma/client';
import { type PrismaService, QueryCanceledError } from '../../../platform/database/prisma.service';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import {
  isNoteImportJobId,
  isNoteImportJobStatus,
  type NoteImportJob,
  NoteImportNotFoundError,
} from '../domain/note-import.model';
import type {
  EnqueueNoteImportRecordParams,
  GetNoteImportJobParams,
  NoteImportRepository,
} from '../domain/note-import.repository';
import { isOwnerId, RequestAbortedError } from '../domain/note.model';

const IMPORT_JOB_SELECT_COLUMNS = Prisma.sql`
  id, owner_id, status, total_items, imported_count, error_message,
  created_at, started_at, completed_at, updated_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at_iso,
  to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const rawImportJobRowSchema = z.object({
  id: z.string().refine(isNoteImportJobId, { error: 'invalid import job UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  status: z.string().refine(isNoteImportJobStatus, { error: 'invalid import job status' }),
  total_items: z.coerce.number().int(),
  imported_count: z.coerce.number().int(),
  error_message: z.string(),
  created_at: z.union([z.date(), z.string()]),
  started_at: z.union([z.date(), z.string()]).nullable(),
  completed_at: z.union([z.date(), z.string()]).nullable(),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  started_at_iso: z.string().nullable(),
  completed_at_iso: z.string().nullable(),
  updated_at_iso: z.string(),
});

const rawImportJobRowsSchema = z.array(rawImportJobRowSchema);

type RawImportJobRow = z.infer<typeof rawImportJobRowSchema>;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function rawRowToDomainJob(row: RawImportJobRow): NoteImportJob {
  return {
    id: row.id,
    ownerId: row.owner_id,
    status: row.status,
    totalItems: row.total_items,
    importedCount: row.imported_count,
    errorMessage: row.error_message,
    createdAt: toDate(row.created_at),
    startedAt: row.started_at === null ? null : toDate(row.started_at),
    completedAt: row.completed_at === null ? null : toDate(row.completed_at),
    updatedAt: toDate(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
    startedAtIso: row.started_at_iso === null ? null : formatRfc3339Utc(row.started_at_iso),
    completedAtIso: row.completed_at_iso === null ? null : formatRfc3339Utc(row.completed_at_iso),
    updatedAtIso: formatRfc3339Utc(row.updated_at_iso),
  };
}

function translateCancellation(err: unknown): never {
  if (err instanceof QueryCanceledError) {
    throw new RequestAbortedError(err.message);
  }
  throw err;
}

/**
 * PostgreSQL Outbox repository adapter powered by Prisma 7 (`@prisma/adapter-pg`).
 * Enqueues jobs into `note_import_jobs` so `go-engine` claims and executes them
 * asynchronously via `FOR UPDATE SKIP LOCKED` + `pgx.CopyFrom`.
 */
@Injectable()
export class PrismaNoteImportRepository implements NoteImportRepository {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue(params: EnqueueNoteImportRecordParams): Promise<void> {
    const { job, items, signal, timeoutMs } = params;
    const payloadJson = JSON.stringify(items);
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.$executeRaw`
          INSERT INTO note_import_jobs (
            id, owner_id, status, payload, total_items, imported_count, error_message, created_at, updated_at
          )
          VALUES (
            ${job.id}::uuid,
            ${job.ownerId},
            ${job.status},
            ${payloadJson}::jsonb,
            ${job.totalItems},
            ${job.importedCount},
            ${job.errorMessage},
            ${job.createdAt},
            ${job.updatedAt}
          )
        `;
      });
    } catch (err) {
      translateCancellation(err);
    }
  }

  async getById(params: GetNoteImportJobParams): Promise<NoteImportJob> {
    const { ownerId, id, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${IMPORT_JOB_SELECT_COLUMNS}
          FROM note_import_jobs
          WHERE id = ${id}::uuid AND owner_id = ${ownerId}
        `;
        const rows = rawImportJobRowsSchema.parse(rawRows);
        const row = rows[0];
        if (!row) {
          throw new NoteImportNotFoundError();
        }
        return rawRowToDomainJob(row);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }
}
