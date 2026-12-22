import { type DynamicModule, Module } from '@nestjs/common';

import { APP_LOGGER_TOKEN, type AppLogger } from '../../platform/logger/logger';
import { AttachmentService } from '../attachment/domain/attachment.service';
import { NoteService } from '../note/domain/note.service';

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
import {
  C3_WORKSPACE_CONNECTOR_TOKEN,
  type C3WorkspaceConnectorPort,
  CompositeConnectorRuntime,
  CONNECTOR_RUNTIME_PORT_TOKEN,
  type ConnectorRuntimePort,
  ConnectorService,
  HTTP_WEBHOOK_CONNECTOR_TOKEN,
  type HttpWebhookConnectorPort,
  MCP_CONNECTOR_TOKEN,
  type McpConnectorPort,
} from './domain/connector-runtime.port';
import { LLM_PROVIDER_PORT_TOKEN, type LlmProviderPort } from './domain/llm-provider.port';
import { MockLlmProvider } from './domain/mock-llm.provider';
import { SECRET_VAULT_TOKEN, SecretVault } from './domain/secret-vault';
import type { SsrfGuardOptions } from './domain/ssrf-guard';
import { C3WorkspaceConnectorAdapter } from './infrastructure/c3-workspace-connector.adapter';
import { HttpWebhookConnectorAdapter } from './infrastructure/http-webhook-connector.adapter';
import { LoopbackMcpServer } from './infrastructure/loopback-mcp.server';
import { McpConnectorAdapter } from './infrastructure/mcp-connector.adapter';
import { AgentsController, AgentSettingsController } from './presentation/agent-hq.controllers';
import {
  AgentRunsController,
  AgentThreadsController,
} from './presentation/agent-orchestration.controllers';
import { ConnectorsController } from './presentation/connector.controllers';
import { SkillsController } from './presentation/skill.controllers';
import { ToolApprovalsController } from './presentation/tool-approval.controllers';

export interface AgentHqModuleOptions {
  readonly repository?: AgentHqRepository | undefined;
  readonly llmProvider?: LlmProviderPort | undefined;
  readonly eventBus?: AgentRunEventBus | undefined;
  readonly secretVault: SecretVault;
  readonly defaultLlm: DefaultLlmConfig;
  readonly loopbackMcpServer?: LoopbackMcpServer | undefined;
  readonly connectorSsrfOptions?: SsrfGuardOptions | undefined;
  readonly llmSsrfOptions?: SsrfGuardOptions | undefined;
}

@Module({})
export class AgentHqModule {
  static register(options: AgentHqModuleOptions): DynamicModule {
    const repository = options.repository ?? new InMemoryAgentHqRepository();
    const llmProvider = options.llmProvider ?? new MockLlmProvider();
    const eventBus = options.eventBus ?? new InMemoryAgentRunEventBus();
    const loopbackMcpServer = options.loopbackMcpServer ?? new LoopbackMcpServer();

    return {
      module: AgentHqModule,
      controllers: [
        AgentsController,
        SkillsController,
        ConnectorsController,
        AgentSettingsController,
        AgentThreadsController,
        AgentRunsController,
        ToolApprovalsController,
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
          provide: LoopbackMcpServer,
          useValue: loopbackMcpServer,
        },
        {
          provide: C3_WORKSPACE_CONNECTOR_TOKEN,
          inject: [NoteService, AttachmentService],
          useFactory: (noteService: NoteService, attachmentService: AttachmentService) =>
            new C3WorkspaceConnectorAdapter(noteService, attachmentService),
        },
        {
          provide: MCP_CONNECTOR_TOKEN,
          inject: [LoopbackMcpServer, SECRET_VAULT_TOKEN, APP_LOGGER_TOKEN],
          useFactory: (server: LoopbackMcpServer, vault: SecretVault, log: AppLogger) =>
            new McpConnectorAdapter({
              loopbackServer: server,
              vault,
              log: log.child({ module: 'agent-hq-mcp' }),
              ssrfOptions: options.connectorSsrfOptions,
            }),
        },
        {
          provide: HTTP_WEBHOOK_CONNECTOR_TOKEN,
          inject: [LoopbackMcpServer, SECRET_VAULT_TOKEN, APP_LOGGER_TOKEN],
          useFactory: (server: LoopbackMcpServer, vault: SecretVault, log: AppLogger) =>
            new HttpWebhookConnectorAdapter({
              loopbackServer: server,
              vault,
              log: log.child({ module: 'agent-hq-webhook' }),
              ssrfOptions: options.connectorSsrfOptions,
            }),
        },
        {
          provide: CONNECTOR_RUNTIME_PORT_TOKEN,
          inject: [C3_WORKSPACE_CONNECTOR_TOKEN, MCP_CONNECTOR_TOKEN, HTTP_WEBHOOK_CONNECTOR_TOKEN],
          useFactory: (
            c3Workspace: C3WorkspaceConnectorPort,
            mcp: McpConnectorPort,
            webhook: HttpWebhookConnectorPort,
          ) => new CompositeConnectorRuntime(c3Workspace, mcp, webhook),
        },
        {
          provide: ConnectorService,
          inject: [
            AGENT_HQ_REPOSITORY_TOKEN,
            SECRET_VAULT_TOKEN,
            CONNECTOR_RUNTIME_PORT_TOKEN,
            APP_LOGGER_TOKEN,
          ],
          useFactory: (
            repo: AgentHqRepository,
            vault: SecretVault,
            runtime: ConnectorRuntimePort,
            log: AppLogger,
          ) =>
            new ConnectorService({
              repo,
              vault,
              runtime,
              log: log.child({ module: 'agent-hq-connectors' }),
              ssrfOptions: options.connectorSsrfOptions,
            }),
        },
        {
          provide: AgentHqService,
          inject: [AGENT_HQ_REPOSITORY_TOKEN, SECRET_VAULT_TOKEN, APP_LOGGER_TOKEN],
          useFactory: (repo: AgentHqRepository, vault: SecretVault, log: AppLogger) =>
            new AgentHqService({
              repo,
              vault,
              defaultLlm: options.defaultLlm,
              llmSsrfOptions: options.llmSsrfOptions,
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
            ConnectorService,
            APP_LOGGER_TOKEN,
          ],
          useFactory: (
            repo: AgentHqRepository,
            vault: SecretVault,
            provider: LlmProviderPort,
            bus: AgentRunEventBus,
            connectorService: ConnectorService,
            log: AppLogger,
          ) =>
            new AgentOrchestrationService({
              repo,
              vault,
              defaultLlm: options.defaultLlm,
              llmProvider: provider,
              eventBus: bus,
              toolExecutor: connectorService,
              log: log.child({ module: 'agent-hq-orchestrator' }),
            }),
        },
      ],
      exports: [
        AgentHqService,
        AgentOrchestrationService,
        ConnectorService,
        LoopbackMcpServer,
        AGENT_HQ_REPOSITORY_TOKEN,
        AGENT_RUN_EVENT_BUS_TOKEN,
        LLM_PROVIDER_PORT_TOKEN,
        SECRET_VAULT_TOKEN,
        CONNECTOR_RUNTIME_PORT_TOKEN,
      ],
    };
  }
}
