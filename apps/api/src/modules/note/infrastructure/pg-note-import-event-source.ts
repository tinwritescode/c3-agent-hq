import { Client, type Notification } from 'pg';
import { z } from 'zod';

import type { AppLogger } from '../../../platform/logger/logger';
import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { isNoteImportJobId, type NoteImportJob } from '../domain/note-import.model';
import type { NoteImportEventSource } from '../domain/note-import.repository';
import { isOwnerId } from '../domain/note.model';

/** PostgreSQL LISTEN/NOTIFY channel written transactionally by `go-engine` on job completion/failure. */
export const NOTE_IMPORT_FINISHED_PG_CHANNEL = 'c3_note_import_finished';

const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 10_000;

const pgImportFinishedPayloadSchema = z.object({
  id: z.string().refine(isNoteImportJobId, { error: 'invalid import job UUID' }),
  owner_id: z.string().refine(isOwnerId, { error: 'invalid owner_id' }),
  status: z.enum(['completed', 'failed']),
  total_items: z.number().int().min(0),
  imported_count: z.number().int().min(0),
  error_message: z.string().default(''),
  created_at: z.string().min(1),
  started_at: z.string().min(1).nullable(),
  completed_at: z.string().min(1).nullable(),
  updated_at: z.string().min(1),
});

/**
 * Parses and validates a raw PostgreSQL `NOTIFY c3_note_import_finished` JSON payload
 * into a domain `NoteImportJob`. Returns `undefined` for malformed or non-terminal payloads.
 */
export function parsePgImportFinishedPayload(raw: string | undefined): NoteImportJob | undefined {
  if (!raw || raw.trim() === '') {
    return undefined;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return undefined;
  }

  const parsed = pgImportFinishedPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    return undefined;
  }

  const data = parsed.data;
  const createdAtIso = formatRfc3339Utc(data.created_at);
  const startedAtIso = data.started_at === null ? null : formatRfc3339Utc(data.started_at);
  const completedAtIso = data.completed_at === null ? null : formatRfc3339Utc(data.completed_at);
  const updatedAtIso = formatRfc3339Utc(data.updated_at);

  return {
    id: data.id,
    ownerId: data.owner_id,
    status: data.status,
    totalItems: data.total_items,
    importedCount: data.imported_count,
    errorMessage: data.error_message,
    createdAt: new Date(createdAtIso),
    startedAt: startedAtIso === null ? null : new Date(startedAtIso),
    completedAt: completedAtIso === null ? null : new Date(completedAtIso),
    updatedAt: new Date(updatedAtIso),
    createdAtIso,
    startedAtIso,
    completedAtIso,
    updatedAtIso,
  };
}

export interface PgNoteImportEventSourceOptions {
  readonly connectionString: string;
  readonly connectTimeoutMs?: number | undefined;
  readonly log?: AppLogger | undefined;
  readonly channel?: string | undefined;
  readonly reconnectBaseMs?: number | undefined;
  readonly reconnectMaxMs?: number | undefined;
}

/**
 * Maintains a dedicated PostgreSQL `LISTEN` connection for Note Import Job completion
 * notifications emitted inside `go-engine`'s commit transaction, reconnecting cleanly
 * with exponential backoff after transient drops and closing promptly on shutdown.
 */
export class PgNoteImportEventSource implements NoteImportEventSource {
  private readonly connectionString: string;
  private readonly connectTimeoutMs: number;
  private readonly log: AppLogger | undefined;
  private readonly channel: string;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private client: Client | undefined;
  private onJobFinished: ((job: NoteImportJob) => void) | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempts = 0;
  private stopped = false;

  constructor(options: PgNoteImportEventSourceOptions) {
    this.connectionString = options.connectionString;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
    this.log = options.log;
    this.channel = options.channel ?? NOTE_IMPORT_FINISHED_PG_CHANNEL;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  }

  async start(onJobFinished: (job: NoteImportJob) => void): Promise<void> {
    this.stopped = false;
    this.onJobFinished = onJobFinished;
    try {
      await this.connectAndListen();
    } catch (err) {
      this.log?.warn(
        { err, channel: this.channel },
        'initial postgresql LISTEN connection failed; scheduling reconnect',
      );
      this.scheduleReconnect();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.onJobFinished = undefined;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const active = this.client;
    this.client = undefined;
    if (active) {
      active.removeAllListeners();
      await active.end().catch(() => {});
    }
  }

  private async connectAndListen(): Promise<void> {
    if (this.stopped) {
      return;
    }

    const client = new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: this.connectTimeoutMs,
    });

    const handleDisconnect = (reason: string, err?: unknown): void => {
      if (this.client !== client) {
        return;
      }
      this.client = undefined;
      client.removeAllListeners();
      void client.end().catch(() => {});
      if (this.stopped) {
        return;
      }
      this.log?.warn(
        { err, channel: this.channel, reason },
        'postgresql LISTEN connection closed; scheduling reconnect',
      );
      this.scheduleReconnect();
    };

    client.on('error', (err) => {
      handleDisconnect('error', err);
    });
    client.on('end', () => {
      handleDisconnect('end');
    });
    client.on('notification', (msg: Notification) => {
      if (msg.channel !== this.channel || this.stopped) {
        return;
      }
      const job = parsePgImportFinishedPayload(msg.payload);
      if (!job) {
        this.log?.warn(
          { channel: this.channel },
          'ignored malformed note import finished notification payload',
        );
        return;
      }
      try {
        this.onJobFinished?.(job);
      } catch (err) {
        this.log?.warn({ err, job_id: job.id }, 'failed handling note import finished event');
      }
    });

    this.client = client;
    try {
      await client.connect();
      if (this.stopped) {
        await client.end().catch(() => {});
        return;
      }
      if (!/^[a-z0-9_]+$/.test(this.channel)) {
        throw new Error(`invalid PostgreSQL LISTEN channel name: ${this.channel}`);
      }
      await client.query(`LISTEN ${this.channel}`);
      this.reconnectAttempts = 0;
      this.log?.info({ channel: this.channel }, 'listening for postgresql note import events');
    } catch (err) {
      if (this.client === client) {
        this.client = undefined;
      }
      client.removeAllListeners();
      await client.end().catch(() => {});
      throw err;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) {
      return;
    }
    const delayMs = Math.min(
      this.reconnectBaseMs * 2 ** this.reconnectAttempts,
      this.reconnectMaxMs,
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connectAndListen().catch((err: unknown) => {
        if (!this.stopped) {
          this.log?.warn(
            { err, channel: this.channel },
            'postgresql LISTEN reconnect attempt failed',
          );
          this.scheduleReconnect();
        }
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }
}
