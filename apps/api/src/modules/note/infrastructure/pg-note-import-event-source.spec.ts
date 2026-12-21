import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';

import { type NoteImportJob, parseNoteImportJobId } from '../domain/note-import.model';
import { parseOwnerId } from '../domain/note.model';

import {
  NOTE_IMPORT_FINISHED_PG_CHANNEL,
  parsePgImportFinishedPayload,
  PgNoteImportEventSource,
} from './pg-note-import-event-source';

describe('parsePgImportFinishedPayload', () => {
  test('parses completed and failed notifications and ignores malformed or non-terminal payloads', () => {
    const jobId = randomUUID();
    const completed = parsePgImportFinishedPayload(
      JSON.stringify({
        id: jobId,
        owner_id: 'owner-a',
        status: 'completed',
        total_items: 3,
        imported_count: 3,
        error_message: '',
        created_at: '2026-12-21T12:00:00.000000Z',
        started_at: '2026-12-21T12:00:01.000000Z',
        completed_at: '2026-12-21T12:00:02.000000Z',
        updated_at: '2026-12-21T12:00:02.000000Z',
      }),
    );
    expect(completed).toBeDefined();
    expect(completed?.id).toBe(parseNoteImportJobId(jobId));
    expect(completed?.ownerId).toBe(parseOwnerId('owner-a'));
    expect(completed?.status).toBe('completed');
    expect(completed?.importedCount).toBe(3);

    const failed = parsePgImportFinishedPayload(
      JSON.stringify({
        id: jobId,
        owner_id: 'owner-a',
        status: 'failed',
        total_items: 0,
        imported_count: 0,
        error_message: 'import payload must contain at least 1 note',
        created_at: '2026-12-21T12:00:00Z',
        started_at: '2026-12-21T12:00:01Z',
        completed_at: '2026-12-21T12:00:02Z',
        updated_at: '2026-12-21T12:00:02Z',
      }),
    );
    expect(failed?.status).toBe('failed');
    expect(failed?.errorMessage).toBe('import payload must contain at least 1 note');

    // Non-terminal statuses and malformed payloads are ignored safely.
    expect(parsePgImportFinishedPayload(undefined)).toBeUndefined();
    expect(parsePgImportFinishedPayload('not-json')).toBeUndefined();
    expect(
      parsePgImportFinishedPayload(
        JSON.stringify({
          id: jobId,
          owner_id: 'owner-a',
          status: 'processing',
          total_items: 1,
          imported_count: 0,
          created_at: '2026-12-21T12:00:00Z',
          started_at: null,
          completed_at: null,
          updated_at: '2026-12-21T12:00:00Z',
        }),
      ),
    ).toBeUndefined();
  });
});

describe('PgNoteImportEventSource (PostgreSQL LISTEN/NOTIFY)', () => {
  let source: PgNoteImportEventSource | undefined;
  let pool: Pool | undefined;

  afterEach(async () => {
    if (source) {
      await source.stop();
      source = undefined;
    }
    if (pool) {
      await pool.end();
      pool = undefined;
    }
  });

  test('bridges PostgreSQL NOTIFY payloads into Owner-scoped import.finished Note Events', async () => {
    const dbUrl = process.env['TEST_DATABASE_URL']?.trim();
    if (!dbUrl) {
      return;
    }

    const channel = `${NOTE_IMPORT_FINISHED_PG_CHANNEL}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
    const received: NoteImportJob[] = [];
    let resolveNext: ((job: NoteImportJob) => void) | undefined;

    source = new PgNoteImportEventSource({
      connectionString: dbUrl,
      channel,
    });
    await source.start((job) => {
      received.push(job);
      resolveNext?.(job);
      resolveNext = undefined;
    });

    const waitNext = (): Promise<NoteImportJob> =>
      new Promise<NoteImportJob>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('timed out waiting for PostgreSQL NOTIFY event'));
        }, 3_000);
        timer.unref?.();
        resolveNext = (job) => {
          clearTimeout(timer);
          resolve(job);
        };
      });

    pool = new Pool({ connectionString: dbUrl, max: 1 });
    const jobId = randomUUID();
    const payload = JSON.stringify({
      id: jobId,
      owner_id: 'pg-notify-owner',
      status: 'completed',
      total_items: 4,
      imported_count: 4,
      error_message: '',
      created_at: '2026-12-21T12:00:00Z',
      started_at: '2026-12-21T12:00:01Z',
      completed_at: '2026-12-21T12:00:02Z',
      updated_at: '2026-12-21T12:00:02Z',
    });

    const nextPromise = waitNext();
    // Send a malformed payload first to verify the listener ignores it and stays alive.
    await pool.query('SELECT pg_notify($1, $2)', [channel, '{bad json']);
    await pool.query('SELECT pg_notify($1, $2)', [channel, payload]);

    const delivered = await nextPromise;
    expect(delivered.id).toBe(parseNoteImportJobId(jobId));
    expect(delivered.ownerId).toBe(parseOwnerId('pg-notify-owner'));
    expect(delivered.status).toBe('completed');
    expect(delivered.importedCount).toBe(4);
    expect(received).toHaveLength(1);
  });
});
