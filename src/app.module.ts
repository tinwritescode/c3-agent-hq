import { type DynamicModule, Global, Module, type Provider } from '@nestjs/common';
import { APP_CONFIG_TOKEN, type AppConfig } from './config/config';
import type { NoteRepository } from './modules/note/domain/note.repository';
import type { NoteCsvExporter } from './modules/note/domain/note-export.port';
import type {
  NoteImportRepository,
  NoteImportWakeNotifier,
} from './modules/note/domain/note-import.repository';
import { NoteModule } from './modules/note/note.module';
import { AuthModule } from './platform/auth/auth.module';
import type { AuthVerifier, DemoCredentials } from './platform/auth/auth.types';
import type { LocalTokenManager } from './platform/auth/local-token-manager';
import type { PrismaService } from './platform/database/prisma.service';
import { HealthController } from './platform/httpserver/health.controller';
import { IdempotencyInterceptor } from './platform/idempotency/idempotency.interceptor';
import {
  IDEMPOTENCY_STORE_TOKEN,
  IDEMPOTENCY_TTL_MS_TOKEN,
  type IdempotencyStore,
} from './platform/idempotency/idempotency.types';
import { APP_LOGGER_TOKEN, type AppLogger } from './platform/logger/logger';

export interface AppModuleOptions {
  readonly cfg: AppConfig;
  readonly log: AppLogger;
  readonly noteRepository: NoteRepository;
  readonly noteExporter?: NoteCsvExporter;
  readonly noteImportRepository?: NoteImportRepository;
  readonly noteImportWakeNotifier?: NoteImportWakeNotifier;
  readonly idempotencyStore: IdempotencyStore;
  readonly prismaService?: PrismaService;
  readonly verifier?: AuthVerifier;
  readonly tokenManager?: LocalTokenManager;
  readonly demoCredentials?: DemoCredentials;
  readonly mountLocalTokenRoute?: boolean;
}

@Global()
@Module({})
export class AppModule {
  static forRoot(options: AppModuleOptions): DynamicModule {
    const sharedProviders: Provider[] = [
      { provide: APP_CONFIG_TOKEN, useValue: options.cfg },
      { provide: APP_LOGGER_TOKEN, useValue: options.log },
      { provide: IDEMPOTENCY_STORE_TOKEN, useValue: options.idempotencyStore },
      { provide: IDEMPOTENCY_TTL_MS_TOKEN, useValue: options.cfg.idempotencyTtlMs },
      IdempotencyInterceptor,
    ];

    if (options.prismaService) {
      sharedProviders.push({
        provide: 'PRISMA_LIFECYCLE',
        useValue: options.prismaService,
      });
    }

    return {
      module: AppModule,
      imports: [
        AuthModule.forRoot({
          cfg: options.cfg,
          verifier: options.verifier,
          tokenManager: options.tokenManager,
          demoCredentials: options.demoCredentials,
          mountLocalTokenRoute: options.mountLocalTokenRoute,
        }),
        NoteModule.register({
          repository: options.noteRepository,
          exporter: options.noteExporter,
          importRepository: options.noteImportRepository,
          importWakeNotifier: options.noteImportWakeNotifier,
        }),
      ],
      controllers: [HealthController],
      providers: sharedProviders,
      exports: [
        APP_CONFIG_TOKEN,
        APP_LOGGER_TOKEN,
        IDEMPOTENCY_STORE_TOKEN,
        IDEMPOTENCY_TTL_MS_TOKEN,
        IdempotencyInterceptor,
      ],
    };
  }
}
