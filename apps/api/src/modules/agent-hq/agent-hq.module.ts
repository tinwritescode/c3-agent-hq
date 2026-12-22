import { type DynamicModule, Module } from '@nestjs/common';

import { APP_LOGGER_TOKEN, type AppLogger } from '../../platform/logger/logger';

import {
  AGENT_HQ_REPOSITORY_TOKEN,
  type AgentHqRepository,
  InMemoryAgentHqRepository,
} from './domain/agent-hq.repository';
import { AgentHqService, type DefaultLlmConfig } from './domain/agent-hq.service';
import { SECRET_VAULT_TOKEN, SecretVault } from './domain/secret-vault';
import {
  AgentsController,
  AgentSettingsController,
  ConnectorsController,
  SkillsController,
} from './presentation/agent-hq.controllers';

export interface AgentHqModuleOptions {
  readonly repository?: AgentHqRepository | undefined;
  readonly secretVault: SecretVault;
  readonly defaultLlm: DefaultLlmConfig;
}

@Module({})
export class AgentHqModule {
  static register(options: AgentHqModuleOptions): DynamicModule {
    const repository = options.repository ?? new InMemoryAgentHqRepository();

    return {
      module: AgentHqModule,
      controllers: [
        AgentsController,
        SkillsController,
        ConnectorsController,
        AgentSettingsController,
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
      ],
      exports: [AgentHqService, AGENT_HQ_REPOSITORY_TOKEN, SECRET_VAULT_TOKEN],
    };
  }
}
