import {
  type BeforeApplicationShutdown,
  type DynamicModule,
  Inject,
  Module,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';

import { APP_LOGGER_TOKEN, type AppLogger } from '../../platform/logger/logger';

import {
  InMemoryNoteEventBus,
  NOTE_EVENT_BUS_TOKEN,
  type NoteEventBus,
} from './domain/note-event.bus';
import {
  InProcessNoteExporter,
  NOTE_CSV_EXPORTER_TOKEN,
  type NoteCsvExporter,
} from './domain/note-export.port';
import {
  MemoryNoteImportRepository,
  NOTE_IMPORT_EVENT_SOURCE_TOKEN,
  NOTE_IMPORT_REPOSITORY_TOKEN,
  NOTE_IMPORT_WAKE_NOTIFIER_TOKEN,
  type NoteImportEventSource,
  type NoteImportRepository,
  type NoteImportWakeNotifier,
} from './domain/note-import.repository';
import { NoteImportService } from './domain/note-import.service';
import { NOTE_REPOSITORY_TOKEN, type NoteRepository } from './domain/note.repository';
import { type NoteAttachmentCleanupPort, NoteService } from './domain/note.service';
import { NoteController } from './presentation/note.controller';

export const NOTE_ATTACHMENT_CLEANUP_TOKEN = Symbol('NOTE_ATTACHMENT_CLEANUP');

export interface NoteModuleOptions {
  readonly repository: NoteRepository;
  readonly exporter?: NoteCsvExporter | undefined;
  readonly importRepository?: NoteImportRepository | undefined;
  readonly importWakeNotifier?: NoteImportWakeNotifier | undefined;
  readonly importEventSource?: NoteImportEventSource | undefined;
  readonly attachmentCleanup?: NoteAttachmentCleanupPort | undefined;
  readonly eventBus?: NoteEventBus | undefined;
}

@Module({})
export class NoteModule implements OnModuleInit, BeforeApplicationShutdown {
  constructor(
    @Inject(NOTE_EVENT_BUS_TOKEN)
    private readonly eventBus: NoteEventBus,
    @Optional()
    @Inject(NOTE_IMPORT_EVENT_SOURCE_TOKEN)
    private readonly importEventSource?: NoteImportEventSource,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.importEventSource) {
      await this.importEventSource.start((job) => {
        this.eventBus.publish({
          type: 'import.finished',
          ownerId: job.ownerId,
          job,
        });
      });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.eventBus.closeAll();
    if (this.importEventSource) {
      await this.importEventSource.stop();
    }
  }

  static register(options: NoteModuleOptions): DynamicModule {
    const exporter = options.exporter ?? new InProcessNoteExporter(options.repository);
    const importRepository = options.importRepository ?? new MemoryNoteImportRepository();
    const eventBus = options.eventBus ?? new InMemoryNoteEventBus();

    return {
      module: NoteModule,
      controllers: [NoteController],
      providers: [
        {
          provide: NOTE_REPOSITORY_TOKEN,
          useValue: options.repository,
        },
        {
          provide: NOTE_CSV_EXPORTER_TOKEN,
          useValue: exporter,
        },
        {
          provide: NOTE_IMPORT_REPOSITORY_TOKEN,
          useValue: importRepository,
        },
        {
          provide: NOTE_IMPORT_WAKE_NOTIFIER_TOKEN,
          useValue: options.importWakeNotifier,
        },
        {
          provide: NOTE_IMPORT_EVENT_SOURCE_TOKEN,
          useValue: options.importEventSource,
        },
        {
          provide: NOTE_ATTACHMENT_CLEANUP_TOKEN,
          useValue: options.attachmentCleanup,
        },
        {
          provide: NOTE_EVENT_BUS_TOKEN,
          useValue: eventBus,
        },
        {
          provide: NoteService,
          inject: [
            NOTE_REPOSITORY_TOKEN,
            NOTE_ATTACHMENT_CLEANUP_TOKEN,
            NOTE_EVENT_BUS_TOKEN,
            APP_LOGGER_TOKEN,
          ],
          useFactory: (
            repo: NoteRepository,
            attachmentCleanup: NoteAttachmentCleanupPort | undefined,
            events: NoteEventBus,
            log: AppLogger,
          ) =>
            new NoteService({
              repo,
              attachmentCleanup,
              events,
              log: log.child({ module: 'note' }),
            }),
        },
        {
          provide: NoteImportService,
          inject: [NOTE_IMPORT_REPOSITORY_TOKEN, NOTE_IMPORT_WAKE_NOTIFIER_TOKEN, APP_LOGGER_TOKEN],
          useFactory: (
            repo: NoteImportRepository,
            wakeNotifier: NoteImportWakeNotifier | undefined,
            log: AppLogger,
          ) =>
            new NoteImportService({
              repo,
              wakeNotifier,
              log: log.child({ module: 'note-import' }),
            }),
        },
      ],
      exports: [NoteService, NoteImportService, NOTE_EVENT_BUS_TOKEN],
    };
  }
}
