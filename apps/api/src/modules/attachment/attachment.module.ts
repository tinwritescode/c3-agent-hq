import { type DynamicModule, Module, type OnModuleDestroy } from '@nestjs/common';

import { APP_LOGGER_TOKEN, type AppLogger } from '../../platform/logger/logger';
import { NOTE_EVENT_BUS_TOKEN, type NoteEventPublisher } from '../note/domain/note-event.bus';
import { NOTE_REPOSITORY_TOKEN, type NoteRepository } from '../note/domain/note.repository';

import {
  DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS,
  PENDING_ATTACHMENT_TTL_MS,
} from './domain/attachment.model';
import {
  ATTACHMENT_REPOSITORY_TOKEN,
  type AttachmentRepository,
  MemoryAttachmentRepository,
} from './domain/attachment.repository';
import { AttachmentService } from './domain/attachment.service';
import type { AttachmentObjectCleanup } from './domain/object-cleanup-queue';
import {
  MemoryObjectStorage,
  OBJECT_STORAGE_TOKEN,
  type ObjectStoragePort,
} from './domain/object-storage.port';
import { AttachmentController } from './presentation/attachment.controller';

export const ATTACHMENT_CLEANUP_LIFECYCLE_TOKEN = Symbol('ATTACHMENT_CLEANUP_LIFECYCLE');

/**
 * Runs periodic cleanup of Pending Attachments older than 24 hours and drains
 * in-flight background object deletions on graceful NestJS shutdown.
 */
export class AttachmentCleanupLifecycle implements OnModuleDestroy {
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private activeSweep: Promise<void> | undefined;

  constructor(
    private readonly service: AttachmentService,
    private readonly log: AppLogger,
    intervalMs: number,
  ) {
    if (intervalMs > 0) {
      this.timer = setInterval(() => {
        void this.triggerSweep();
      }, intervalMs);
      this.timer.unref?.();
    }
  }

  triggerSweep(): Promise<void> {
    if (this.activeSweep !== undefined) {
      return this.activeSweep;
    }
    const sweep = this.service
      .cleanupExpiredPending()
      .then(() => undefined)
      .catch((err: unknown) => {
        this.log.warn({ err }, 'periodic pending attachment cleanup sweep failed');
      })
      .finally(() => {
        this.activeSweep = undefined;
      });
    this.activeSweep = sweep;
    return sweep;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
    }
    if (this.activeSweep !== undefined) {
      await this.activeSweep;
    }
    await this.service.drainBackgroundCleanup();
  }
}

export interface AttachmentModuleOptions {
  readonly noteRepository: NoteRepository;
  readonly attachmentRepository?: AttachmentRepository | undefined;
  readonly objectStorage?: ObjectStoragePort | undefined;
  readonly eventBus?: NoteEventPublisher | undefined;
  readonly objectCleanup?: AttachmentObjectCleanup | undefined;
  readonly pendingTtlMs?: number | undefined;
  readonly cleanupIntervalMs?: number | undefined;
}

@Module({})
export class AttachmentModule {
  static register(options: AttachmentModuleOptions): DynamicModule {
    const attachmentRepository = options.attachmentRepository ?? new MemoryAttachmentRepository();
    const objectStorage = options.objectStorage ?? new MemoryObjectStorage();
    const pendingTtlMs = options.pendingTtlMs ?? PENDING_ATTACHMENT_TTL_MS;
    const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS;

    return {
      module: AttachmentModule,
      controllers: [AttachmentController],
      providers: [
        {
          provide: NOTE_REPOSITORY_TOKEN,
          useValue: options.noteRepository,
        },
        {
          provide: ATTACHMENT_REPOSITORY_TOKEN,
          useValue: attachmentRepository,
        },
        {
          provide: OBJECT_STORAGE_TOKEN,
          useValue: objectStorage,
        },
        {
          provide: NOTE_EVENT_BUS_TOKEN,
          useValue: options.eventBus,
        },
        {
          provide: AttachmentService,
          inject: [
            ATTACHMENT_REPOSITORY_TOKEN,
            NOTE_REPOSITORY_TOKEN,
            OBJECT_STORAGE_TOKEN,
            NOTE_EVENT_BUS_TOKEN,
            APP_LOGGER_TOKEN,
          ],
          useFactory: (
            attachmentRepo: AttachmentRepository,
            noteRepo: NoteRepository,
            storage: ObjectStoragePort,
            events: NoteEventPublisher | undefined,
            log: AppLogger,
          ) =>
            new AttachmentService({
              attachmentRepo,
              noteRepo,
              storage,
              events,
              objectCleanup: options.objectCleanup,
              pendingTtlMs,
              log: log.child({ module: 'attachment' }),
            }),
        },
        {
          provide: ATTACHMENT_CLEANUP_LIFECYCLE_TOKEN,
          inject: [AttachmentService, APP_LOGGER_TOKEN],
          useFactory: (service: AttachmentService, log: AppLogger) =>
            new AttachmentCleanupLifecycle(
              service,
              log.child({ module: 'attachment-cleanup' }),
              cleanupIntervalMs,
            ),
        },
      ],
      exports: [AttachmentService, ATTACHMENT_REPOSITORY_TOKEN, OBJECT_STORAGE_TOKEN],
    };
  }
}
