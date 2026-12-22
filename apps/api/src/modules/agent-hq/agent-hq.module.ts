import { type DynamicModule, Module } from '@nestjs/common';

import { APP_LOGGER_TOKEN, type AppLogger } from '../../platform/logger/logger';

import {
  AGENT_HQ_REPOSITORY_TOKEN,
  type AgentHqRepository,
  InMemoryAgentHqRepository,
} from './domain/agent-hq.repository';
import { AgentHqService, type DefaultLlmConfig } from './domain/agent-hq.service';
import { AgentOrchestrationService } from './domain/agent-orchestration.service';
import {
  AGENT_RUN_EVENT_BUS_TOKEN,
  type AgentRunEventBus,
  InMemoryAgentRunEventBus,
} from './domain/agent-run-event.bus';
import { LLM_PROVIDER_PORT_TOKEN, type LlmProviderPort } from './domain/llm-provider.port';
import { MockLlmProvider } from './domain/mock-llm.provider';
import { SECRET_VAULT_TOKEN, SecretVault } from './domain/secret-vault';
import {
  AgentsController,
  AgentSettingsController,
  ConnectorsController,
} from './presentation/agent-hq.controllers';
import {
  AgentRunsController,
  AgentThreadsController,
} from './presentation/agent-orchestration.controllers';
import { SkillsController } from './presentation/skill.controllers';

export interface AgentHqModuleOptions {
  readonly repository?: AgentHqRepository | undefined;
  readonly llmProvider?: LlmProviderPort | undefined;
  readonly eventBus?: AgentRunEventBus | undefined;
  readonly secretVault: SecretVault;
  readonly defaultLlm: DefaultLlmConfig;
}

@Module({})
export class AgentHqModule {
  static register(options: AgentHqModuleOptions): DynamicModule {
    const repository = options.repository ?? new InMemoryAgentHqRepository();
    const llmProvider = options.llmProvider ?? new MockLlmProvider();
    const eventBus = options.eventBus ?? new InMemoryAgentRunEventBus();

    return {
      module: AgentHqModule,
      controllers: [
        AgentsController,
        SkillsController,
        ConnectorsController,
        AgentSettingsController,
        AgentThreadsController,
        AgentRunsController,
      ],
      providers: [
        {
          provide: AGENT_HQ_REPOSITORY_TOKEN,
          useValue: repository,
        },
        {
          provide: SECRET_VAULT_TOKEN,
          useValue: options.secretVault,
        },
        {
          provide: LLM_PROVIDER_PORT_TOKEN,
          useValue: llmProvider,
        },
        {
          provide: AGENT_RUN_EVENT_BUS_TOKEN,
          useValue: eventBus,
        },
        {
          provide: AgentHqService,
          inject: [AGENT_HQ_REPOSITORY_TOKEN, SECRET_VAULT_TOKEN, APP_LOGGER_TOKEN],
          useFactory: (repo: AgentHqRepository, vault: SecretVault, log: AppLogger) =>
            new AgentHqService({
              repo,
              vault,
              defaultLlm: options.defaultLlm,
              log: log.child({ module: 'agent-hq' }),
            }),
        },
        {
          provide: AgentOrchestrationService,
          inject: [
            AGENT_HQ_REPOSITORY_TOKEN,
            SECRET_VAULT_TOKEN,
            LLM_PROVIDER_PORT_TOKEN,
            AGENT_RUN_EVENT_BUS_TOKEN,
            APP_LOGGER_TOKEN,
          ],
          useFactory: (
            repo: AgentHqRepository,
            vault: SecretVault,
            provider: LlmProviderPort,
            bus: AgentRunEventBus,
            log: AppLogger,
          ) =>
            new AgentOrchestrationService({
              repo,
              vault,
              defaultLlm: options.defaultLlm,
              llmProvider: provider,
              eventBus: bus,
              log: log.child({ module: 'agent-hq-orchestrator' }),
            }),
        },
      ],
      exports: [
        AgentHqService,
        AgentOrchestrationService,
        AGENT_HQ_REPOSITORY_TOKEN,
        AGENT_RUN_EVENT_BUS_TOKEN,
        LLM_PROVIDER_PORT_TOKEN,
        SECRET_VAULT_TOKEN,
      ],
    };
  }
}
