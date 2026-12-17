import { type DynamicModule, Module } from '@nestjs/common';
import { APP_LOGGER_TOKEN, type AppLogger } from '../../platform/logger/logger';
import { NOTE_REPOSITORY_TOKEN, type NoteRepository } from './domain/note.repository';
import { NoteService } from './domain/note.service';
import { NoteController } from './presentation/note.controller';

export interface NoteModuleOptions {
  readonly repository: NoteRepository;
}

@Module({})
export class NoteModule {
  static register(options: NoteModuleOptions): DynamicModule {
    return {
      module: NoteModule,
      controllers: [NoteController],
      providers: [
        {
          provide: NOTE_REPOSITORY_TOKEN,
          useValue: options.repository,
        },
        {
          provide: NoteService,
          inject: [NOTE_REPOSITORY_TOKEN, APP_LOGGER_TOKEN],
          useFactory: (repo: NoteRepository, log: AppLogger) =>
            new NoteService({ repo, log: log.child({ module: 'note' }) }),
        },
      ],
      exports: [NoteService],
    };
  }
}
