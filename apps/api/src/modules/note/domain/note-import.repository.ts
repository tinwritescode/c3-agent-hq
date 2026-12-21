import {
  type NoteImportItem,
  type NoteImportJob,
  type NoteImportJobId,
  NoteImportNotFoundError,
} from './note-import.model';
import { type OperationCancellation, type OwnerId, RequestAbortedError } from './note.model';

export interface EnqueueNoteImportRecordParams extends OperationCancellation {
  readonly job: NoteImportJob;
  readonly items: readonly [NoteImportItem, ...NoteImportItem[]];
}

export interface GetNoteImportJobParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly id: NoteImportJobId;
}

/**
 * Consumer-owned persistence seam for async bulk note import jobs (Postgres Outbox).
 */
export interface NoteImportRepository {
  enqueue(params: EnqueueNoteImportRecordParams): Promise<void>;
  getById(params: GetNoteImportJobParams): Promise<NoteImportJob>;
}

export const NOTE_IMPORT_REPOSITORY_TOKEN = Symbol('NOTE_IMPORT_REPOSITORY');

/**
 * Optional best-effort wake-up seam for scale-to-zero containers / low-latency worker pickup.
 * When `GO_ENGINE_URL` is configured, sends a non-blocking `POST /internal/imports/wake`
 * after the job row commits in PostgreSQL.
 */
export interface NoteImportWakeNotifier {
  notifyNewJob(params: { readonly requestId: string }): Promise<void>;
}

export const NOTE_IMPORT_WAKE_NOTIFIER_TOKEN = Symbol('NOTE_IMPORT_WAKE_NOTIFIER');

/**
 * Domain port for receiving out-of-process Note Import Job completions
 * (e.g. PostgreSQL LISTEN/NOTIFY emitted by `go-engine` inside its commit transaction)
 * and bridging them into the live Owner-scoped Note Event bus.
 */
export interface NoteImportEventSource {
  start(onJobFinished: (job: NoteImportJob) => void): Promise<void>;
  stop(): Promise<void>;
}

export const NOTE_IMPORT_EVENT_SOURCE_TOKEN = Symbol('NOTE_IMPORT_EVENT_SOURCE');

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new RequestAbortedError();
  }
}

/**
 * In-memory adapter for `NoteImportRepository` enabling fast unit & HTTP tests.
 */
export class MemoryNoteImportRepository implements NoteImportRepository {
  private readonly jobs = new Map<NoteImportJobId, NoteImportJob>();
  private readonly payloads = new Map<NoteImportJobId, readonly NoteImportItem[]>();

  async enqueue(params: EnqueueNoteImportRecordParams): Promise<void> {
    throwIfAborted(params.signal);
    this.jobs.set(params.job.id, { ...params.job });
    this.payloads.set(params.job.id, [...params.items]);
  }

  async getById(params: GetNoteImportJobParams): Promise<NoteImportJob> {
    throwIfAborted(params.signal);
    const found = this.jobs.get(params.id);
    if (!found || found.ownerId !== params.ownerId) {
      throw new NoteImportNotFoundError();
    }
    return { ...found };
  }

  /** Helper for unit tests inspecting queued payloads. */
  getStoredItems(id: NoteImportJobId): readonly NoteImportItem[] | undefined {
    return this.payloads.get(id);
  }
}
