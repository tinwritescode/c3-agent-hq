import { randomUUID } from 'node:crypto';

import type { AppLogger } from '../../../platform/logger/logger';

import {
  type NoteImportJob,
  type NoteImportJobId,
  parseNoteImportJobId,
  validateNoteImportItems,
} from './note-import.model';
import type { NoteImportRepository, NoteImportWakeNotifier } from './note-import.repository';
import { InvalidNoteOwnerError, type OperationCancellation, type OwnerId } from './note.model';

export interface NoteImportServiceDeps {
  readonly repo: NoteImportRepository;
  readonly wakeNotifier?: NoteImportWakeNotifier | undefined;
  readonly log?: AppLogger | undefined;
  readonly clock?: () => Date;
  readonly generateId?: () => NoteImportJobId;
}

export interface EnqueueNoteImportParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly items: readonly { readonly title: string; readonly body?: string }[];
  readonly requestId?: string | undefined;
}

export interface GetNoteImportParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly id: NoteImportJobId;
}

/**
 * Pure domain service for async bulk note imports (Postgres Outbox pattern).
 * ZERO NestJS, Express, HTTP, or Prisma imports.
 */
export class NoteImportService {
  private readonly repo: NoteImportRepository;
  private readonly wakeNotifier: NoteImportWakeNotifier | undefined;
  private readonly log: AppLogger | undefined;
  private readonly clock: () => Date;
  private readonly generateId: () => NoteImportJobId;

  constructor(deps: NoteImportServiceDeps) {
    this.repo = deps.repo;
    this.wakeNotifier = deps.wakeNotifier;
    this.log = deps.log;
    this.clock = deps.clock ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => parseNoteImportJobId(randomUUID()));
  }

  async enqueue(params: EnqueueNoteImportParams): Promise<NoteImportJob> {
    if (params.ownerId.trim() === '') {
      throw new InvalidNoteOwnerError();
    }

    const validatedItems = validateNoteImportItems(params.items);
    const now = this.clock();
    const job: NoteImportJob = {
      id: this.generateId(),
      ownerId: params.ownerId,
      status: 'pending',
      totalItems: validatedItems.length,
      importedCount: 0,
      errorMessage: '',
      createdAt: now,
      startedAt: null,
      completedAt: null,
      updatedAt: now,
    };

    await this.repo.enqueue({
      job,
      items: validatedItems,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
    });

    this.log?.info(
      { job_id: job.id, owner_id: job.ownerId, total_items: job.totalItems },
      'note import job enqueued',
    );

    // Best-effort wake nudge for Go worker (e.g. waking Railway Serverless container).
    // Never fail the 202 Accepted response because the Postgres Outbox row is durable.
    if (this.wakeNotifier) {
      const requestId = params.requestId ?? '';
      this.wakeNotifier.notifyNewJob({ requestId }).catch((err: unknown) => {
        this.log?.warn(
          { err, job_id: job.id, request_id: requestId },
          'failed to nudge go-engine import worker; job remains durably queued in postgres',
        );
      });
    }

    return job;
  }

  async getById(params: GetNoteImportParams): Promise<NoteImportJob> {
    if (params.ownerId.trim() === '') {
      throw new InvalidNoteOwnerError();
    }
    return this.repo.getById({
      ownerId: params.ownerId,
      id: params.id,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
    });
  }
}
