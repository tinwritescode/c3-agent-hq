import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { Prisma } from '../../../generated/prisma/client';
import { type PrismaService, QueryCanceledError } from '../../../platform/database/prisma.service';
import { DEFAULT_LIMIT, formatRfc3339Utc } from '../../../platform/pagination/pagination';
import {
  isNoteId,
  isOwnerId,
  type Note,
  NoteConflictError,
  NoteNotFoundError,
  RequestAbortedError,
} from '../domain/note.model';
import type {
  CreateNoteRecordParams,
  DeleteNoteRecordParams,
  GetNoteByIdParams,
  ListNotesParams,
  NoteRepository,
  UpdateNoteRecordParams,
} from '../domain/note.repository';

/**
 * Shared SQL projection reused across every note SELECT and RETURNING clause (DRY)
 * so timestamp precision and column selection have a single source of truth.
 */
const NOTE_SELECT_COLUMNS = Prisma.sql`
  id, owner_id, title, body, version, created_at, updated_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
`;

const rawNoteRowSchema = z.object({
  id: z.string().refine(isNoteId, { error: 'invalid note UUID from database' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id from database' }),
  title: z.string(),
  body: z.string(),
  version: z.coerce.number().int(),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()]),
  created_at_iso: z.string(),
  updated_at_iso: z.string(),
});

const rawNoteRowsSchema = z.array(rawNoteRowSchema);

type RawNoteRow = z.infer<typeof rawNoteRowSchema>;

function parseRawNoteRows(rows: unknown): RawNoteRow[] {
  return rawNoteRowsSchema.parse(rows);
}

function rawRowToDomainNote(row: RawNoteRow): Note {
  return {
    id: row.id,
    ownerId: row.owner_id,
    title: row.title,
    body: row.body,
    version: row.version,
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at),
    createdAtIso: formatRfc3339Utc(row.created_at_iso),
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
 * PostgreSQL persistence adapter powered by Prisma 7 (`@prisma/adapter-pg`).
 * Satisfies the consumer-owned `NoteRepository` seam so Prisma types NEVER leak
 * into `NoteService` or `NoteController`.
 *
 * Preserves full PostgreSQL microsecond `TIMESTAMPTZ` precision (`created_at_iso` /
 * `updated_at_iso`, canonicalized via `formatRfc3339Utc`) so keyset cursors and JSON
 * timestamps match Go C3 without JavaScript `Date` millisecond truncation.
 */
@Injectable()
export class PrismaNoteRepository implements NoteRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(params: CreateNoteRecordParams): Promise<void> {
    const { note, signal, timeoutMs } = params;
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        await db.note.create({
          data: {
            id: note.id,
            ownerId: note.ownerId,
            title: note.title,
            body: note.body,
            version: note.version,
            createdAt: note.createdAt,
            updatedAt: note.updatedAt,
          },
        });
      });
    } catch (err) {
      translateCancellation(err);
    }
  }

  async getById(params: GetNoteByIdParams): Promise<Note> {
    const { ownerId, id, signal, timeoutMs } = params;
    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${NOTE_SELECT_COLUMNS}
          FROM notes
          WHERE id = ${id}::uuid AND owner_id = ${ownerId}
        `;
        const rows = parseRawNoteRows(rawRows);
        const row = rows[0];
        if (!row) {
          throw new NoteNotFoundError();
        }
        return rawRowToDomainNote(row);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async list(params: ListNotesParams): Promise<Note[]> {
    const { query, signal, timeoutMs } = params;
    const fetchLimit = query.fetchLimit > 0 ? query.fetchLimit : DEFAULT_LIMIT + 1;

    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        if (!query.after) {
          const rawRows: unknown = await db.$queryRaw`
            SELECT ${NOTE_SELECT_COLUMNS}
            FROM notes
            WHERE owner_id = ${query.ownerId}
            ORDER BY created_at ASC, id ASC
            LIMIT ${fetchLimit}
          `;
          return parseRawNoteRows(rawRows).map(rawRowToDomainNote);
        }

        // PostgreSQL tuple keyset comparison `(created_at, id) > ($cursorCreatedAtIso::timestamptz, $cursorId::uuid)`
        // performs an O(1) B-tree index range scan against `idx_notes_owner_created_at` with full microsecond accuracy.
        const rawRows: unknown = await db.$queryRaw`
          SELECT ${NOTE_SELECT_COLUMNS}
          FROM notes
          WHERE owner_id = ${query.ownerId}
            AND (created_at, id) > (${query.after.createdAtIso}::timestamptz, ${query.after.id}::uuid)
          ORDER BY created_at ASC, id ASC
          LIMIT ${fetchLimit}
        `;

        return parseRawNoteRows(rawRows).map(rawRowToDomainNote);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  /**
   * Performs an atomic partial, optimistic-locked update scoped to `owner_id`.
   * If no row matched, checks owner-scoped existence to distinguish `NoteNotFoundError`
   * from `NoteConflictError`.
   */
  async update(params: UpdateNoteRecordParams): Promise<Note> {
    const { input, updatedAt, signal, timeoutMs } = params;
    let matchAny = false;
    let expected: number[] = [];

    switch (input.precondition.kind) {
      case 'any':
        matchAny = true;
        break;
      case 'versions':
        expected = [...input.precondition.versions];
        break;
      default: {
        const _exhaustive: never = input.precondition;
        throw new Error(`unhandled precondition: ${String(_exhaustive)}`);
      }
    }

    const nextTitle = input.title ?? null;
    const nextBody = input.body ?? null;

    try {
      return await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const rawRows: unknown = await db.$queryRaw`
          UPDATE notes
          SET title = COALESCE(${nextTitle}::varchar, title),
              body = COALESCE(${nextBody}::text, body),
              version = version + 1,
              updated_at = ${updatedAt}::timestamptz
          WHERE id = ${input.id}::uuid
            AND owner_id = ${input.ownerId}
            AND (${matchAny}::boolean OR version = ANY(${expected}::int[]))
          RETURNING ${NOTE_SELECT_COLUMNS}
        `;

        const rows = parseRawNoteRows(rawRows);
        const updated = rows[0];
        if (!updated) {
          const exists = await db.note.findFirst({
            where: { id: input.id, ownerId: input.ownerId },
            select: { id: true },
          });
          if (!exists) {
            throw new NoteNotFoundError();
          }
          throw new NoteConflictError();
        }

        return rawRowToDomainNote(updated);
      });
    } catch (err) {
      return translateCancellation(err);
    }
  }

  async delete(params: DeleteNoteRecordParams): Promise<void> {
    const { ownerId, id, signal, timeoutMs } = params;
    try {
      await this.prisma.withCancellation({ signal, timeoutMs }, async (db) => {
        const result = await db.note.deleteMany({
          where: { id, ownerId },
        });
        if (result.count === 0) {
          throw new NoteNotFoundError();
        }
      });
    } catch (err) {
      translateCancellation(err);
    }
  }
}
