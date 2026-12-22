import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Injectable } from '@nestjs/common';

import type { AppLogger } from '../../../platform/logger/logger';
import type { OwnerId } from '../../note/domain/note.model';
import type { ConnectorRecord } from '../domain/agent-hq.model';
import type {
  ConnectorTestResult,
  ConnectorToolDescriptor,
  ConnectorToolInvocationResult,
  McpConnectorPort,
} from '../domain/connector-runtime.port';
import type { SecretVault } from '../domain/secret-vault';
import { assertSsrfSafeUrl, SsrfBlockedError, type SsrfGuardOptions } from '../domain/ssrf-guard';

import type { LoopbackMcpServer } from './loopback-mcp.server';

const DEFAULT_MCP_TIMEOUT_MS = 10_000;
const MUTATING_NAME_PATTERN =
  /(create|update|delete|remove|write|flush|trigger|restart|deploy|mutate|exec|run)/i;

export interface McpConnectorAdapterDeps {
  readonly loopbackServer: LoopbackMcpServer;
  readonly vault: SecretVault;
  readonly log: AppLogger;
  readonly ssrfOptions?: SsrfGuardOptions | undefined;
  readonly timeoutMs?: number | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decryptHeaders(
  connector: ConnectorRecord,
  ownerId: OwnerId,
  vault: SecretVault,
  log: AppLogger,
): Record<string, string> {
  if (connector.encryptedHeaders === null || connector.encryptedHeaders === '') {
    return {};
  }
  try {
    const raw = vault.decrypt(connector.encryptedHeaders, ownerId);
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return {};
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') {
        headers[key] = value;
      }
    }
    return headers;
  } catch (err) {
    log.warn(
      { err, ownerId, connectorId: connector.id },
      'failed to decrypt MCP connector headers',
    );
    return {};
  }
}

function inferMutating(tool: {
  readonly name: string;
  readonly annotations?:
    | {
        readonly readOnlyHint?: boolean | undefined;
        readonly destructiveHint?: boolean | undefined;
      }
    | undefined;
}): boolean {
  if (tool.annotations?.destructiveHint === true) {
    return true;
  }
  if (tool.annotations?.readOnlyHint === false) {
    return true;
  }
  if (tool.annotations?.readOnlyHint === true) {
    return false;
  }
  return MUTATING_NAME_PATTERN.test(tool.name);
}

function combineSignals(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`MCP request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();

  const onParentAbort = (): void => {
    controller.abort(parent?.reason);
  };
  if (parent !== undefined) {
    if (parent.aborted) {
      controller.abort(parent.reason);
    } else {
      parent.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

function parseMcpToolContent(rawContent: unknown): {
  readonly output: Record<string, unknown>;
  readonly summary: string;
} {
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    return { output: {}, summary: 'MCP tool returned empty output' };
  }

  const textParts: string[] = [];
  for (const item of rawContent) {
    if (isRecord(item) && item['type'] === 'text' && typeof item['text'] === 'string') {
      textParts.push(item['text']);
    }
  }

  const joined = textParts.join('\n').trim();
  if (joined === '') {
    return { output: { content: rawContent }, summary: 'MCP tool completed' };
  }

  try {
    const parsed: unknown = JSON.parse(joined);
    if (isRecord(parsed)) {
      return {
        output: parsed,
        summary: joined.slice(0, 220),
      };
    }
  } catch {
    // Plain text response from MCP tool.
  }

  return {
    output: { text: joined },
    summary: joined.slice(0, 220),
  };
}

/**
 * Tier 2 — Real Streamable HTTP MCP Client adapter built on `@modelcontextprotocol/sdk`.
 * Connects to both the built-in loopback MCP server (`ops-mcp`) and Owner-registered
 * external Streamable HTTP MCP servers (enforcing SSRF protection on external URLs).
 */
@Injectable()
export class McpConnectorAdapter implements McpConnectorPort {
  private readonly loopbackServer: LoopbackMcpServer;
  private readonly vault: SecretVault;
  private readonly log: AppLogger;
  private readonly ssrfOptions: SsrfGuardOptions | undefined;
  private readonly timeoutMs: number;

  constructor(deps: McpConnectorAdapterDeps) {
    this.loopbackServer = deps.loopbackServer;
    this.vault = deps.vault;
    this.log = deps.log;
    this.ssrfOptions = deps.ssrfOptions;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  }

  private async resolveEndpoint(connector: ConnectorRecord): Promise<URL> {
    if (connector.isBuiltin && connector.configJson['mode'] === 'loopback') {
      const loopbackUrl = await this.loopbackServer.ensureStarted();
      return new URL(loopbackUrl);
    }

    const rawUrl = connector.configJson['url'];
    if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
      throw new Error('MCP Connector requires config.url');
    }

    const validated = await assertSsrfSafeUrl(rawUrl, this.ssrfOptions);
    return validated.url;
  }

  private async withClient<T>(
    params: {
      readonly ownerId: OwnerId;
      readonly connector: ConnectorRecord;
      readonly signal?: AbortSignal | undefined;
    },
    fn: (client: Client, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const endpoint = await this.resolveEndpoint(params.connector);
    const headers = decryptHeaders(params.connector, params.ownerId, this.vault, this.log);
    const { signal, cleanup } = combineSignals(params.signal, this.timeoutMs);

    const transport = new StreamableHTTPClientTransport(endpoint, {
      ...(Object.keys(headers).length > 0 ? { requestInit: { headers } } : {}),
      redirectPolicy: 'same-origin',
      reconnectionOptions: {
        maxReconnectionDelay: 1000,
        initialReconnectionDelay: 250,
        reconnectionDelayGrowFactor: 1.5,
        maxRetries: 0,
      },
    });
    const client = new Client(
      {
        name: 'c3-agent-hq-client',
        version: '1.0.0',
      },
      {
        capabilities: {},
      },
    );

    try {
      await client.connect(transport, { signal, timeout: this.timeoutMs });
      return await fn(client, signal);
    } finally {
      cleanup();
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    }
  }

  async listTools(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<readonly ConnectorToolDescriptor[]> {
    return this.withClient(params, async (client, signal) => {
      const response = await client.listTools(undefined, { signal, timeout: this.timeoutMs });
      return response.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? `MCP tool ${tool.name}`,
        mutating: inferMutating(tool),
        parametersSchema: isRecord(tool.inputSchema) ? tool.inputSchema : { type: 'object' },
      }));
    });
  }

  async testConnection(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult> {
    const startMs = Date.now();
    try {
      const tools = await this.listTools(params);
      return {
        ok: true,
        connectorId: params.connector.id,
        statusCode: 200,
        latencyMs: Math.max(1, Date.now() - startMs),
        message: `Connected to MCP server and discovered ${tools.length} tool(s).`,
        tools,
      };
    } catch (err) {
      const message =
        err instanceof SsrfBlockedError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to connect to MCP server';
      return {
        ok: false,
        connectorId: params.connector.id,
        statusCode: null,
        latencyMs: Math.max(1, Date.now() - startMs),
        message,
        tools: [],
      };
    }
  }

  async invokeTool(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult> {
    try {
      return await this.withClient(params, async (client, signal) => {
        const result = await client.callTool(
          {
            name: params.toolName,
            arguments: { ...params.args },
          },
          undefined,
          { signal, timeout: this.timeoutMs },
        );

        const parsed = parseMcpToolContent(result.content);
        if (result.isError === true) {
          return {
            ok: false,
            output: parsed.output,
            summary: `MCP tool "${params.toolName}" returned an error`,
            errorMessage: parsed.summary,
          };
        }
        return {
          ok: true,
          output: parsed.output,
          summary: `MCP ${params.toolName}: ${parsed.summary}`,
        };
      });
    } catch (err) {
      const message =
        err instanceof SsrfBlockedError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'MCP tool call failed';
      return {
        ok: false,
        output: { error: message },
        summary: `MCP ${params.toolName} failed: ${message}`,
        errorMessage: message,
      };
    }
  }
}
