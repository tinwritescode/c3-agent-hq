import { type DynamicModule, Global, Module, type Provider } from '@nestjs/common';

import { APP_CONFIG_TOKEN, type AppConfig, isProduction } from './config/config';
import { AgentHqModule } from './modules/agent-hq/agent-hq.module';
import type { AgentHqRepository } from './modules/agent-hq/domain/agent-hq.repository';
import type { AgentRunEventBus } from './modules/agent-hq/domain/agent-run-event.bus';
import type { LlmProviderPort } from './modules/agent-hq/domain/llm-provider.port';
import { SecretVault } from './modules/agent-hq/domain/secret-vault';
import type { SsrfGuardOptions } from './modules/agent-hq/domain/ssrf-guard';
import type { LoopbackMcpServer } from './modules/agent-hq/infrastructure/loopback-mcp.server';
import { AttachmentModule } from './modules/attachment/attachment.module';
import {
  type AttachmentRepository,
  MemoryAttachmentRepository,
} from './modules/attachment/domain/attachment.repository';
import { createNoteAttachmentCleanup } from './modules/attachment/domain/attachment.service';
import { AttachmentObjectCleanup } from './modules/attachment/domain/object-cleanup-queue';
import {
  MemoryObjectStorage,
  type ObjectStoragePort,
} from './modules/attachment/domain/object-storage.port';
import { InMemoryNoteEventBus, type NoteEventBus } from './modules/note/domain/note-event.bus';
import type { NoteCsvExporter } from './modules/note/domain/note-export.port';
import type {
  NoteImportEventSource,
  NoteImportRepository,
  NoteImportWakeNotifier,
} from './modules/note/domain/note-import.repository';
import type { NoteRepository } from './modules/note/domain/note.repository';
import { NoteModule } from './modules/note/note.module';
import { AuthModule } from './platform/auth/auth.module';
import type { AuthVerifier, DemoCredentials } from './platform/auth/auth.types';
import type { LocalTokenManager } from './platform/auth/local-token-manager';
import type { PrismaService } from './platform/database/prisma.service';
import {
  createOpenFeatureFlags,
  FEATURE_FLAGS_TOKEN,
  type FeatureFlagProviderAdapter,
  type FeatureFlags,
} from './platform/feature-flags/feature-flags.service';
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
  readonly noteExporter?: NoteCsvExporter | undefined;
  readonly noteImportRepository?: NoteImportRepository | undefined;
  readonly noteImportWakeNotifier?: NoteImportWakeNotifier | undefined;
  readonly noteImportEventSource?: NoteImportEventSource | undefined;
  readonly noteEventBus?: NoteEventBus | undefined;
  readonly attachmentRepository?: AttachmentRepository | undefined;
  readonly objectStorage?: ObjectStoragePort | undefined;
  readonly agentHqRepository?: AgentHqRepository | undefined;
  readonly agentLlmProvider?: LlmProviderPort | undefined;
  readonly agentRunEventBus?: AgentRunEventBus | undefined;
  readonly secretVault?: SecretVault | undefined;
  readonly loopbackMcpServer?: LoopbackMcpServer | undefined;
  readonly connectorSsrfOptions?: SsrfGuardOptions | undefined;
  readonly llmSsrfOptions?: SsrfGuardOptions | undefined;
  readonly idempotencyStore: IdempotencyStore;
  readonly prismaService?: PrismaService | undefined;
  readonly verifier?: AuthVerifier | undefined;
  readonly tokenManager?: LocalTokenManager | undefined;
  readonly demoCredentials?: DemoCredentials | undefined;
  readonly mountLocalTokenRoute?: boolean | undefined;
  readonly featureFlags?: FeatureFlags | undefined;
  readonly featureFlagProvider?: FeatureFlagProviderAdapter | undefined;
}

@Global()
@Module({})
export class AppModule {
  static forRoot(options: AppModuleOptions): DynamicModule {
    const featureFlags =
      options.featureFlags ??
      createOpenFeatureFlags({
        overrides: options.cfg.featureFlags,
        ...(options.featureFlagProvider === undefined
          ? {}
          : { provider: options.featureFlagProvider }),
      });

    const sharedProviders: Provider[] = [
      { provide: APP_CONFIG_TOKEN, useValue: options.cfg },
      { provide: APP_LOGGER_TOKEN, useValue: options.log },
      { provide: FEATURE_FLAGS_TOKEN, useValue: featureFlags },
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

    const noteEventBus = options.noteEventBus ?? new InMemoryNoteEventBus();
    const attachmentRepository = options.attachmentRepository ?? new MemoryAttachmentRepository();
    const objectStorage = options.objectStorage ?? new MemoryObjectStorage();
    const objectCleanup = new AttachmentObjectCleanup({
      storage: objectStorage,
      log: options.log.child({ module: 'attachment-cleanup' }),
    });
    const noteAttachmentCleanup = createNoteAttachmentCleanup({
      attachmentRepo: attachmentRepository,
      objectCleanup,
      log: options.log.child({ module: 'attachment' }),
    });
    const secretVault = options.secretVault ?? new SecretVault(options.cfg.agentEncryptionKey);
    const noteModule = NoteModule.register({
      repository: options.noteRepository,
      exporter: options.noteExporter,
      importRepository: options.noteImportRepository,
      importWakeNotifier: options.noteImportWakeNotifier,
      importEventSource: options.noteImportEventSource,
      attachmentCleanup: noteAttachmentCleanup,
      eventBus: noteEventBus,
    });
    const attachmentModule = AttachmentModule.register({
      noteRepository: options.noteRepository,
      attachmentRepository,
      objectStorage,
      eventBus: noteEventBus,
      objectCleanup,
      pendingTtlMs: options.cfg.attachmentPendingTtlMs,
      cleanupIntervalMs: options.cfg.attachmentCleanupIntervalMs,
    });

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
        noteModule,
        attachmentModule,
        AgentHqModule.register({
          repository: options.agentHqRepository,
          llmProvider: options.agentLlmProvider,
          eventBus: options.agentRunEventBus,
          secretVault,
          loopbackMcpServer: options.loopbackMcpServer,
          connectorSsrfOptions: options.connectorSsrfOptions,
          llmSsrfOptions: options.llmSsrfOptions ?? {
            allowLoopback: !isProduction(options.cfg),
          },
          defaultLlm: {
            provider: options.cfg.aiProvider,
            baseUrl: options.cfg.aiBaseUrl,
            model: options.cfg.aiModel,
            apiKey: options.cfg.aiApiKey,
          },
        }),
      ],
      controllers: [HealthController],
      providers: sharedProviders,
      exports: [
        noteModule,
        attachmentModule,
        APP_CONFIG_TOKEN,
        APP_LOGGER_TOKEN,
        FEATURE_FLAGS_TOKEN,
        IDEMPOTENCY_STORE_TOKEN,
        IDEMPOTENCY_TTL_MS_TOKEN,
        IdempotencyInterceptor,
      ],
    };
  }
}
