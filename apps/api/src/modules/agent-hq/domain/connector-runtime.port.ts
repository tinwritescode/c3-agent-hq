import { randomUUID } from 'node:crypto';

import type { AppLogger } from '../../../platform/logger/logger';
import type { OwnerId } from '../../note/domain/note.model';

import {
  type AgentHqCancellation,
  type AgentRecord,
  type ApprovalPolicy,
  BuiltinConnectorConfigProtectedError,
  type ConnectorId,
  type ConnectorKind,
  type ConnectorRecord,
  type ConnectorSummary,
  InvalidConnectorError,
  isApprovalPolicy,
  isConnectorKind,
  MAX_CONNECTOR_URL_RUNES,
  normalizeConnectorSlug,
  parseConnectorId,
  type SkillRecord,
  validateConnectorDescription,
  validateConnectorHeaders,
  validateConnectorName,
} from './agent-hq.model';
import type { AgentHqRepository } from './agent-hq.repository';
import { SEED_AGENTS, SEED_CONNECTORS, SEED_SKILLS } from './agent-hq.seed';
import { parseToolApprovalId, type ToolApprovalRecord } from './agent-orchestration.model';
import type {
  ToolExecutionContext,
  ToolExecutionOutcome,
  ToolExecutionPort,
} from './agent-orchestration.service';
import type { LlmToolDefinition } from './llm-provider.port';
import type { SecretVault } from './secret-vault';
import { SsrfBlockedError, type SsrfGuardOptions, validateStaticConnectorUrl } from './ssrf-guard';

export interface ConnectorToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly mutating: boolean;
  readonly parametersSchema: Readonly<Record<string, unknown>>;
}

export interface ConnectorToolDescriptorJson {
  readonly name: string;
  readonly description: string;
  readonly mutating: boolean;
  readonly parameters_schema: Record<string, unknown>;
}

export function toConnectorToolDescriptorJson(
  tool: ConnectorToolDescriptor,
): ConnectorToolDescriptorJson {
  return {
    name: tool.name,
    description: tool.description,
    mutating: tool.mutating,
    parameters_schema: { ...tool.parametersSchema },
  };
}

export interface ConnectorTestResult {
  readonly ok: boolean;
  readonly connectorId: ConnectorId;
  readonly statusCode: number | null;
  readonly latencyMs: number;
  readonly message: string;
  readonly tools: readonly ConnectorToolDescriptor[];
}

export interface ConnectorTestResultJson {
  readonly ok: boolean;
  readonly connector_id: string;
  readonly status_code: number | null;
  readonly latency_ms: number;
  readonly message: string;
  readonly tools: ConnectorToolDescriptorJson[];
}

export function toConnectorTestResultJson(result: ConnectorTestResult): ConnectorTestResultJson {
  return {
    ok: result.ok,
    connector_id: result.connectorId,
    status_code: result.statusCode,
    latency_ms: result.latencyMs,
    message: result.message,
    tools: result.tools.map(toConnectorToolDescriptorJson),
  };
}

export interface ConnectorToolInvocationResult {
  readonly ok: boolean;
  readonly output: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly errorMessage?: string | undefined;
}

export interface C3WorkspaceConnectorPort {
  listTools(): readonly ConnectorToolDescriptor[];
  testConnection(params: {
    readonly ownerId: OwnerId;
    readonly connectorId: ConnectorId;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult>;
  invokeTool(params: {
    readonly ownerId: OwnerId;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult>;
}

export interface McpConnectorPort {
  listTools(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<readonly ConnectorToolDescriptor[]>;
  testConnection(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult>;
  invokeTool(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult>;
}

export interface HttpWebhookConnectorPort {
  listTools(connector: ConnectorRecord): readonly ConnectorToolDescriptor[];
  testConnection(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult>;
  invokeTool(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult>;
}

export interface ConnectorRuntimePort {
  listToolsForConnector(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<readonly ConnectorToolDescriptor[]>;
  testConnector(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult>;
  invokeConnectorTool(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult>;
}

export const C3_WORKSPACE_CONNECTOR_TOKEN = Symbol('C3_WORKSPACE_CONNECTOR');
export const MCP_CONNECTOR_TOKEN = Symbol('MCP_CONNECTOR');
export const HTTP_WEBHOOK_CONNECTOR_TOKEN = Symbol('HTTP_WEBHOOK_CONNECTOR');
export const CONNECTOR_RUNTIME_PORT_TOKEN = Symbol('CONNECTOR_RUNTIME_PORT');

const ALLOWED_WEBHOOK_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export function validateCustomConnectorConfig(
  kind: ConnectorKind,
  rawConfig: Readonly<Record<string, unknown>>,
  ssrfOptions?: SsrfGuardOptions,
): Record<string, unknown> {
  if (kind === 'c3_workspace') {
    return { ...rawConfig };
  }

  const rawUrl = rawConfig['url'];
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new InvalidConnectorError(`connector of kind "${kind}" requires a non-empty config.url`);
  }
  const trimmedUrl = rawUrl.trim();
  if (trimmedUrl.length > MAX_CONNECTOR_URL_RUNES) {
    throw new InvalidConnectorError(
      `connector url must be at most ${MAX_CONNECTOR_URL_RUNES} characters`,
    );
  }
  try {
    validateStaticConnectorUrl(trimmedUrl, ssrfOptions);
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      throw new InvalidConnectorError(err.message);
    }
    throw new InvalidConnectorError('connector url must be a valid http or https URL');
  }

  if (kind === 'http_webhook') {
    const rawMethod = rawConfig['method'];
    const method =
      typeof rawMethod === 'string' && rawMethod.trim() !== ''
        ? rawMethod.trim().toUpperCase()
        : 'POST';
    if (!ALLOWED_WEBHOOK_METHODS.has(method)) {
      throw new InvalidConnectorError(
        `unsupported webhook HTTP method "${String(rawMethod)}"; expected GET, POST, PUT, PATCH, or DELETE`,
      );
    }

    const rawTimeout = rawConfig['timeout_ms'];
    let timeoutMs = 10_000;
    if (rawTimeout !== undefined) {
      if (
        typeof rawTimeout !== 'number' ||
        !Number.isInteger(rawTimeout) ||
        rawTimeout < 1000 ||
        rawTimeout > 30_000
      ) {
        throw new InvalidConnectorError(
          'config.timeout_ms must be an integer between 1000 and 30000',
        );
      }
      timeoutMs = rawTimeout;
    }

    const next: Record<string, unknown> = {
      ...rawConfig,
      url: trimmedUrl,
      method,
      timeout_ms: timeoutMs,
    };
    if (typeof rawConfig['tool_name'] === 'string' && rawConfig['tool_name'].trim() !== '') {
      next['tool_name'] = rawConfig['tool_name'].trim();
    }
    if (
      typeof rawConfig['tool_description'] === 'string' &&
      rawConfig['tool_description'].trim() !== ''
    ) {
      next['tool_description'] = rawConfig['tool_description'].trim();
    }
    return next;
  }

  // mcp_http custom connector
  return {
    ...rawConfig,
    url: trimmedUrl,
    transport: 'streamable_http',
  };
}

/**
 * Pure-domain composite runtime dispatching across all three Connector tiers:
 * Tier 1 (C3 Workspace), Tier 2 (Streamable HTTP MCP), and Tier 3 (HTTP Webhook).
 */
export class CompositeConnectorRuntime implements ConnectorRuntimePort {
  constructor(
    private readonly c3Workspace: C3WorkspaceConnectorPort,
    private readonly mcp: McpConnectorPort,
    private readonly webhook: HttpWebhookConnectorPort,
  ) {}

  async listToolsForConnector(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<readonly ConnectorToolDescriptor[]> {
    switch (params.connector.kind) {
      case 'c3_workspace':
        return this.c3Workspace.listTools();
      case 'mcp_http':
        return this.mcp.listTools(params);
      case 'http_webhook':
        return this.webhook.listTools(params.connector);
      default: {
        const _exhaustive: never = params.connector.kind;
        throw new Error(`unhandled connector kind: ${String(_exhaustive)}`);
      }
    }
  }

  async testConnector(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult> {
    switch (params.connector.kind) {
      case 'c3_workspace':
        return this.c3Workspace.testConnection({
          ownerId: params.ownerId,
          connectorId: params.connector.id,
          signal: params.signal,
        });
      case 'mcp_http':
        return this.mcp.testConnection(params);
      case 'http_webhook':
        return this.webhook.testConnection(params);
      default: {
        const _exhaustive: never = params.connector.kind;
        throw new Error(`unhandled connector kind: ${String(_exhaustive)}`);
      }
    }
  }

  async invokeConnectorTool(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult> {
    switch (params.connector.kind) {
      case 'c3_workspace':
        return this.c3Workspace.invokeTool({
          ownerId: params.ownerId,
          toolName: params.toolName,
          args: params.args,
          signal: params.signal,
        });
      case 'mcp_http':
        return this.mcp.invokeTool(params);
      case 'http_webhook':
        return this.webhook.invokeTool(params);
      default: {
        const _exhaustive: never = params.connector.kind;
        throw new Error(`unhandled connector kind: ${String(_exhaustive)}`);
      }
    }
  }
}

export interface CreateConnectorCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly slug: string;
  readonly name: string;
  readonly kind: string;
  readonly description?: string | undefined;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly approvalPolicy?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface UpdateConnectorCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly connectorId: ConnectorId;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly clearHeaders?: boolean | undefined;
  readonly approvalPolicy?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface DeleteConnectorCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly connectorId: ConnectorId;
}

export interface TestConnectorCommand extends AgentHqCancellation {
  readonly ownerId: OwnerId;
  readonly connectorId: ConnectorId;
}

function extractEncryptedHeaderKeys(
  encryptedHeaders: string | null,
  ownerId: OwnerId,
  vault: SecretVault,
  log: AppLogger,
): string[] {
  if (encryptedHeaders === null || encryptedHeaders === '') {
    return [];
  }
  try {
    const raw = vault.decrypt(encryptedHeaders, ownerId);
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return [];
    }
    return Object.keys(parsed).toSorted();
  } catch (err) {
    log.warn({ err, ownerId }, 'failed to inspect encrypted connector header keys');
    return [];
  }
}

export interface ConnectorServiceDeps {
  readonly repo: AgentHqRepository;
  readonly vault: SecretVault;
  readonly runtime: ConnectorRuntimePort;
  readonly log: AppLogger;
  readonly ssrfOptions?: SsrfGuardOptions | undefined;
  readonly now?: (() => Date) | undefined;
}

/**
 * Domain service managing Owner-scoped Connector CRUD, encrypted auth headers,
 * live connection testing, and HITL Tool Approval enforcement during Agent Runs.
 */
export class ConnectorService implements ToolExecutionPort {
  private readonly repo: AgentHqRepository;
  private readonly vault: SecretVault;
  private readonly runtime: ConnectorRuntimePort;
  private readonly log: AppLogger;
  private readonly ssrfOptions: SsrfGuardOptions | undefined;
  private readonly now: () => Date;

  constructor(deps: ConnectorServiceDeps) {
    this.repo = deps.repo;
    this.vault = deps.vault;
    this.runtime = deps.runtime;
    this.log = deps.log;
    this.ssrfOptions = deps.ssrfOptions;
    this.now = deps.now ?? (() => new Date());
  }

  private async ensureSeeded(ownerId: OwnerId, cancellation?: AgentHqCancellation): Promise<void> {
    await this.repo.ensureOwnerSeeded({
      ownerId,
      agents: SEED_AGENTS,
      skills: SEED_SKILLS,
      connectors: SEED_CONNECTORS,
      signal: cancellation?.signal,
      timeoutMs: cancellation?.timeoutMs,
    });
  }

  private summarize(connector: ConnectorRecord): ConnectorSummary {
    return {
      connector,
      headerKeys: extractEncryptedHeaderKeys(
        connector.encryptedHeaders,
        connector.ownerId,
        this.vault,
        this.log,
      ),
    };
  }

  async listConnectors(
    params: { readonly ownerId: OwnerId } & AgentHqCancellation,
  ): Promise<ConnectorSummary[]> {
    await this.ensureSeeded(params.ownerId, params);
    const connectors = await this.repo.listConnectors(params);
    return connectors.map((connector) => this.summarize(connector));
  }

  async createConnector(cmd: CreateConnectorCommand): Promise<ConnectorSummary> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const slug = normalizeConnectorSlug(cmd.slug);
    const name = validateConnectorName(cmd.name);
    const description = validateConnectorDescription(cmd.description ?? '');

    if (!isConnectorKind(cmd.kind) || cmd.kind === 'c3_workspace') {
      throw new InvalidConnectorError(
        `custom connectors must use kind "mcp_http" or "http_webhook" (received "${cmd.kind}")`,
      );
    }
    const kind: ConnectorKind = cmd.kind;

    const policyRaw = cmd.approvalPolicy ?? 'require_approval';
    if (!isApprovalPolicy(policyRaw)) {
      throw new InvalidConnectorError(`unsupported approval policy "${policyRaw}"`);
    }
    const approvalPolicy: ApprovalPolicy = policyRaw;

    const configJson = validateCustomConnectorConfig(kind, cmd.config ?? {}, this.ssrfOptions);

    let encryptedHeaders: string | null = null;
    if (cmd.headers !== undefined && Object.keys(cmd.headers).length > 0) {
      const normalizedHeaders = validateConnectorHeaders(cmd.headers);
      encryptedHeaders = this.vault.encrypt(JSON.stringify(normalizedHeaders), cmd.ownerId);
    }

    const created = await this.repo.createConnector({
      ownerId: cmd.ownerId,
      id: parseConnectorId(randomUUID()),
      slug,
      name,
      kind,
      description,
      configJson,
      encryptedHeaders,
      approvalPolicy,
      enabled: cmd.enabled ?? true,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    this.log.info(
      {
        ownerId: cmd.ownerId,
        connectorId: created.id,
        slug: created.slug,
        kind: created.kind,
        approvalPolicy: created.approvalPolicy,
      },
      'connector created',
    );
    return this.summarize(created);
  }

  async updateConnector(cmd: UpdateConnectorCommand): Promise<ConnectorSummary> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const existing = await this.repo.getConnectorById({
      ownerId: cmd.ownerId,
      connectorId: cmd.connectorId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    const hasChanges =
      cmd.name !== undefined ||
      cmd.description !== undefined ||
      cmd.config !== undefined ||
      cmd.headers !== undefined ||
      cmd.clearHeaders === true ||
      cmd.approvalPolicy !== undefined ||
      cmd.enabled !== undefined;
    if (!hasChanges) {
      throw new InvalidConnectorError('at least one connector field must be provided to update');
    }

    const name = cmd.name !== undefined ? validateConnectorName(cmd.name) : undefined;
    const description =
      cmd.description !== undefined ? validateConnectorDescription(cmd.description) : undefined;

    let approvalPolicy: ApprovalPolicy | undefined;
    if (cmd.approvalPolicy !== undefined) {
      if (!isApprovalPolicy(cmd.approvalPolicy)) {
        throw new InvalidConnectorError(`unsupported approval policy "${cmd.approvalPolicy}"`);
      }
      approvalPolicy = cmd.approvalPolicy;
    }

    let configJson: Record<string, unknown> | undefined;
    if (cmd.config !== undefined) {
      if (existing.isBuiltin) {
        throw new BuiltinConnectorConfigProtectedError();
      }
      configJson = validateCustomConnectorConfig(
        existing.kind,
        { ...existing.configJson, ...cmd.config },
        this.ssrfOptions,
      );
    }

    let encryptedHeaders: string | null | undefined;
    if (cmd.clearHeaders === true) {
      encryptedHeaders = null;
    } else if (cmd.headers !== undefined) {
      if (Object.keys(cmd.headers).length === 0) {
        encryptedHeaders = null;
      } else {
        const normalizedHeaders = validateConnectorHeaders(cmd.headers);
        encryptedHeaders = this.vault.encrypt(JSON.stringify(normalizedHeaders), cmd.ownerId);
      }
    }

    const updated = await this.repo.updateConnector({
      ownerId: cmd.ownerId,
      connectorId: existing.id,
      name,
      description,
      configJson,
      encryptedHeaders,
      approvalPolicy,
      enabled: cmd.enabled,
      now: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    this.log.info(
      {
        ownerId: cmd.ownerId,
        connectorId: updated.id,
        approvalPolicy: updated.approvalPolicy,
        enabled: updated.enabled,
      },
      'connector updated',
    );
    return this.summarize(updated);
  }

  async deleteConnector(cmd: DeleteConnectorCommand): Promise<void> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    await this.repo.deleteConnector({
      ownerId: cmd.ownerId,
      connectorId: cmd.connectorId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    this.log.info({ ownerId: cmd.ownerId, connectorId: cmd.connectorId }, 'connector deleted');
  }

  async testConnector(cmd: TestConnectorCommand): Promise<ConnectorTestResult> {
    await this.ensureSeeded(cmd.ownerId, cmd);
    const connector = await this.repo.getConnectorById({
      ownerId: cmd.ownerId,
      connectorId: cmd.connectorId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    return this.runtime.testConnector({
      ownerId: cmd.ownerId,
      connector,
      signal: cmd.signal,
    });
  }

  async listAvailableTools(params: {
    readonly ownerId: OwnerId;
    readonly agent: AgentRecord;
    readonly activeSkills: readonly SkillRecord[];
  }): Promise<readonly LlmToolDefinition[]> {
    const allowedSlugs = new Set(params.agent.connectorSlugs.map((slug) => slug.toLowerCase()));
    if (allowedSlugs.size === 0) {
      return [];
    }
    const connectors = await this.repo.listConnectors({ ownerId: params.ownerId });
    const enabledConnectors = connectors.filter(
      (c) => c.enabled && allowedSlugs.has(String(c.slug).toLowerCase()),
    );

    const results: LlmToolDefinition[] = [];
    for (const connector of enabledConnectors) {
      try {
        const tools = await this.runtime.listToolsForConnector({
          ownerId: params.ownerId,
          connector,
        });
        for (const tool of tools) {
          results.push({
            name: tool.name,
            description: tool.description,
            parametersSchema: tool.parametersSchema,
            connectorSlug: String(connector.slug),
            connectorKind: connector.kind,
          });
        }
      } catch (err) {
        this.log.warn(
          { err, ownerId: params.ownerId, connectorSlug: connector.slug },
          'failed to list tools for connector; skipping during turn',
        );
      }
    }
    return results;
  }

  async executeToolCall(ctx: ToolExecutionContext): Promise<ToolExecutionOutcome> {
    const allowedSlugs = new Set(ctx.agent.connectorSlugs.map((slug) => slug.toLowerCase()));
    const connectors = await this.repo.listConnectors({ ownerId: ctx.ownerId });
    const enabledConnectors = connectors.filter(
      (c) => c.enabled && allowedSlugs.has(String(c.slug).toLowerCase()),
    );

    let matchedConnector: ConnectorRecord | undefined;
    let matchedTool: ConnectorToolDescriptor | undefined;

    for (const connector of enabledConnectors) {
      try {
        const tools = await this.runtime.listToolsForConnector({
          ownerId: ctx.ownerId,
          connector,
          signal: ctx.signal,
        });
        const found = tools.find((t) => t.name === ctx.toolCall.toolName);
        if (found !== undefined) {
          matchedConnector = connector;
          matchedTool = found;
          break;
        }
      } catch (err) {
        this.log.warn(
          { err, ownerId: ctx.ownerId, connectorSlug: connector.slug },
          'failed to inspect connector tools during execution lookup',
        );
      }
    }

    if (matchedConnector === undefined || matchedTool === undefined) {
      return {
        status: 'failed',
        connectorSlug: 'unknown',
        connectorId: null,
        errorMessage: `No enabled Connector assigned to @${ctx.agent.handle} provides tool "${ctx.toolCall.toolName}"`,
      };
    }

    const requiresApproval =
      matchedConnector.approvalPolicy === 'require_approval' &&
      (matchedTool.mutating || matchedConnector.kind === 'http_webhook');

    if (requiresApproval) {
      if (ctx.signal.aborted) {
        return {
          status: 'failed',
          connectorSlug: String(matchedConnector.slug),
          connectorKind: matchedConnector.kind,
          connectorId: matchedConnector.id,
          errorMessage: 'Run was cancelled before Tool Approval could be requested',
        };
      }
      const now = this.now();
      await this.repo.updateRun({
        ownerId: ctx.ownerId,
        runId: ctx.runId,
        status: 'awaiting_approval',
        now,
        signal: ctx.signal,
      });
      const approval = await this.repo.createToolApproval({
        ownerId: ctx.ownerId,
        id: parseToolApprovalId(randomUUID()),
        runId: ctx.runId,
        agentId: ctx.agent.id,
        agentHandle: String(ctx.agent.handle),
        connectorId: matchedConnector.id,
        connectorSlug: String(matchedConnector.slug),
        connectorName: matchedConnector.name,
        toolName: matchedTool.name,
        argumentsJson: ctx.toolCall.args,
        now,
      });

      return {
        status: 'awaiting_approval',
        connectorSlug: String(matchedConnector.slug),
        connectorKind: matchedConnector.kind,
        connectorId: matchedConnector.id,
        approval,
        summary: `Awaiting Owner Tool Approval for ${matchedConnector.name}.${matchedTool.name}`,
      };
    }

    const invocation = await this.runtime.invokeConnectorTool({
      ownerId: ctx.ownerId,
      connector: matchedConnector,
      toolName: matchedTool.name,
      args: ctx.toolCall.args,
      signal: ctx.signal,
    });

    if (!invocation.ok) {
      return {
        status: 'failed',
        connectorSlug: String(matchedConnector.slug),
        connectorKind: matchedConnector.kind,
        connectorId: matchedConnector.id,
        errorMessage: invocation.errorMessage ?? invocation.summary,
      };
    }

    return {
      status: 'completed',
      connectorSlug: String(matchedConnector.slug),
      connectorKind: matchedConnector.kind,
      connectorId: matchedConnector.id,
      output: invocation.output,
      summary: invocation.summary,
    };
  }

  /**
   * Executes a previously paused Tool Approval after Owner approval.
   */
  async executeApprovedToolCall(params: {
    readonly ownerId: OwnerId;
    readonly approval: ToolApprovalRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult> {
    if (params.approval.connectorId === null) {
      return {
        ok: false,
        output: { error: 'Tool Approval is not linked to a Connector' },
        summary: 'Missing Connector reference',
        errorMessage: 'Tool Approval is not linked to a Connector',
      };
    }

    let connector: ConnectorRecord;
    try {
      connector = await this.repo.getConnectorById({
        ownerId: params.ownerId,
        connectorId: parseConnectorId(params.approval.connectorId),
        signal: params.signal,
      });
    } catch {
      return {
        ok: false,
        output: { error: 'Target Connector no longer exists' },
        summary: 'Target Connector not found',
        errorMessage: 'Target Connector no longer exists',
      };
    }

    if (!connector.enabled) {
      return {
        ok: false,
        output: { error: `Connector "${connector.name}" is disabled` },
        summary: `Connector "${connector.name}" is disabled`,
        errorMessage: `Connector "${connector.name}" is disabled`,
      };
    }

    return this.runtime.invokeConnectorTool({
      ownerId: params.ownerId,
      connector,
      toolName: params.approval.toolName,
      args: params.approval.argumentsJson,
      signal: params.signal,
    });
  }
}
