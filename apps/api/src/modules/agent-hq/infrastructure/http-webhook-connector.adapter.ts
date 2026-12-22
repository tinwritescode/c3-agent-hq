import { Injectable } from '@nestjs/common';

import type { AppLogger } from '../../../platform/logger/logger';
import type { OwnerId } from '../../note/domain/note.model';
import type { ConnectorRecord } from '../domain/agent-hq.model';
import type {
  ConnectorTestResult,
  ConnectorToolDescriptor,
  ConnectorToolInvocationResult,
  HttpWebhookConnectorPort,
} from '../domain/connector-runtime.port';
import type { SecretVault } from '../domain/secret-vault';
import { assertSsrfSafeUrl, SsrfBlockedError, type SsrfGuardOptions } from '../domain/ssrf-guard';

import type { LoopbackMcpServer } from './loopback-mcp.server';

export const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;
const MAX_REDIRECT_HOPS = 3;

export interface HttpWebhookConnectorAdapterDeps {
  readonly loopbackServer?: LoopbackMcpServer | undefined;
  readonly vault: SecretVault;
  readonly log: AppLogger;
  readonly ssrfOptions?: SsrfGuardOptions | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly maxResponseBytes?: number | undefined;
}

function isBuiltInLoopbackWebhook(connector: ConnectorRecord): boolean {
  return connector.isBuiltin && connector.configJson['mode'] === 'loopback';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultWebhookToolName(connector: ConnectorRecord): string {
  const configured = connector.configJson['tool_name'];
  if (typeof configured === 'string' && configured.trim() !== '') {
    return configured.trim();
  }
  return `webhook_${String(connector.slug).replaceAll('-', '_')}`;
}

function decryptWebhookHeaders(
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
    log.warn({ err, ownerId, connectorId: connector.id }, 'failed to decrypt webhook headers');
    return {};
  }
}

function readWebhookConfig(connector: ConnectorRecord): {
  readonly url: string;
  readonly method: string;
  readonly timeoutMs: number;
} {
  const rawUrl = connector.configJson['url'];
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new Error('HTTP Webhook Connector requires config.url');
  }
  const rawMethod = connector.configJson['method'];
  const method =
    typeof rawMethod === 'string' && rawMethod.trim() !== ''
      ? rawMethod.trim().toUpperCase()
      : 'POST';
  const rawTimeout = connector.configJson['timeout_ms'];
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isInteger(rawTimeout) && rawTimeout >= 1000
      ? Math.min(30_000, rawTimeout)
      : DEFAULT_WEBHOOK_TIMEOUT_MS;

  return { url: rawUrl.trim(), method, timeoutMs };
}

async function readBoundedResponseText(
  res: Response,
  maxBytes: number,
): Promise<{ readonly text: string; readonly bytesRead: number; readonly truncated: boolean }> {
  if (res.body === null) {
    return { text: '', bytesRead: 0, truncated: false };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      const rawValue: unknown = next.value;
      if (!(rawValue instanceof Uint8Array)) {
        continue;
      }
      const remaining = maxBytes - totalBytes;
      if (rawValue.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(rawValue.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(rawValue);
      totalBytes += rawValue.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder().decode(combined),
    bytesRead: totalBytes,
    truncated,
  };
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Tier 3 — Custom HTTP/Webhook Connector with strict SSRF validation (initial URL + every
 * redirect hop), timeout enforcement, 64 KB response body cap, and write-only encrypted headers
 * that are never logged or echoed back in API responses or execution traces.
 */
@Injectable()
export class HttpWebhookConnectorAdapter implements HttpWebhookConnectorPort {
  private readonly loopbackServer: LoopbackMcpServer | undefined;
  private readonly vault: SecretVault;
  private readonly log: AppLogger;
  private readonly ssrfOptions: SsrfGuardOptions | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly maxResponseBytes: number;

  constructor(deps: HttpWebhookConnectorAdapterDeps) {
    this.loopbackServer = deps.loopbackServer;
    this.vault = deps.vault;
    this.log = deps.log;
    this.ssrfOptions = deps.ssrfOptions;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.maxResponseBytes = deps.maxResponseBytes ?? MAX_WEBHOOK_RESPONSE_BYTES;
  }

  listTools(connector: ConnectorRecord): readonly ConnectorToolDescriptor[] {
    const toolName = defaultWebhookToolName(connector);
    const configuredDesc = connector.configJson['tool_description'];
    const description =
      typeof configuredDesc === 'string' && configuredDesc.trim() !== ''
        ? configuredDesc.trim()
        : connector.description || `Invoke HTTP Webhook "${connector.name}"`;

    return [
      {
        name: toolName,
        description,
        mutating: true,
        parametersSchema: {
          type: 'object',
          properties: {
            payload: {
              type: 'object',
              description: 'Optional JSON payload to send to the HTTP Webhook endpoint.',
            },
            query: {
              type: 'object',
              description: 'Optional URL query parameters.',
            },
          },
        },
      },
    ];
  }

  async testConnection(params: {
    readonly ownerId: OwnerId;
    readonly connector: ConnectorRecord;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult> {
    const startMs = Date.now();
    const tools = this.listTools(params.connector);
    try {
      if (isBuiltInLoopbackWebhook(params.connector)) {
        if (this.loopbackServer === undefined) {
          throw new Error('Loopback webhook receiver is not configured');
        }
        const loopbackUrl = await this.loopbackServer.ensureWebhookEndpointStarted();
        const response = await this.fetchImpl(loopbackUrl, {
          method: 'HEAD',
          ...(params.signal !== undefined ? { signal: params.signal } : {}),
        });
        await readBoundedResponseText(response, 4096);
        const ok = response.status >= 200 && response.status < 400;
        return {
          ok,
          connectorId: params.connector.id,
          statusCode: response.status,
          latencyMs: Math.max(1, Date.now() - startMs),
          message: ok
            ? `Built-in loopback HTTP Webhook reachable (HTTP ${response.status}).`
            : `Built-in loopback HTTP Webhook responded with HTTP ${response.status}.`,
          tools,
        };
      }

      const cfg = readWebhookConfig(params.connector);
      const headers = decryptWebhookHeaders(params.connector, params.ownerId, this.vault, this.log);
      const response = await this.fetchWithSsrfGuard({
        url: cfg.url,
        method: cfg.method === 'GET' ? 'GET' : 'HEAD',
        headers,
        timeoutMs: cfg.timeoutMs,
        signal: params.signal,
      });
      // Drain bounded response body cleanly.
      await readBoundedResponseText(response, 4096);

      const ok = response.status >= 200 && response.status < 400;
      return {
        ok,
        connectorId: params.connector.id,
        statusCode: response.status,
        latencyMs: Math.max(1, Date.now() - startMs),
        message: ok
          ? `HTTP Webhook reachable (HTTP ${response.status}).`
          : `HTTP Webhook responded with HTTP ${response.status}.`,
        tools,
      };
    } catch (err) {
      const message =
        err instanceof SsrfBlockedError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'HTTP Webhook probe failed';
      return {
        ok: false,
        connectorId: params.connector.id,
        statusCode: null,
        latencyMs: Math.max(1, Date.now() - startMs),
        message,
        tools,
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
      const bodyPayload =
        params.args['payload'] !== undefined ? params.args['payload'] : params.args;

      let response: Response;
      if (isBuiltInLoopbackWebhook(params.connector)) {
        if (this.loopbackServer === undefined) {
          throw new Error('Loopback webhook receiver is not configured');
        }
        const loopbackUrl = await this.loopbackServer.ensureWebhookEndpointStarted();
        response = await this.fetchImpl(loopbackUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
          ...(params.signal !== undefined ? { signal: params.signal } : {}),
        });
      } else {
        const cfg = readWebhookConfig(params.connector);
        const decryptedHeaders = decryptWebhookHeaders(
          params.connector,
          params.ownerId,
          this.vault,
          this.log,
        );

        const targetUrl = new URL(cfg.url);
        if (isRecord(params.args['query'])) {
          for (const [k, v] of Object.entries(params.args['query'])) {
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
              targetUrl.searchParams.set(k, String(v));
            }
          }
        }

        const sendBody = cfg.method !== 'GET' && cfg.method !== 'HEAD';

        const requestHeaders: Record<string, string> = {
          Accept: 'application/json, text/plain;q=0.9',
          ...(sendBody ? { 'Content-Type': 'application/json' } : {}),
          ...decryptedHeaders,
        };

        response = await this.fetchWithSsrfGuard({
          url: targetUrl.toString(),
          method: cfg.method,
          headers: requestHeaders,
          body: sendBody ? JSON.stringify(bodyPayload) : undefined,
          timeoutMs: cfg.timeoutMs,
          signal: params.signal,
        });
      }

      const { text, bytesRead, truncated } = await readBoundedResponseText(
        response,
        this.maxResponseBytes,
      );

      let parsedBody: unknown = text;
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('json') && text.trim() !== '') {
        try {
          parsedBody = JSON.parse(text);
        } catch {
          parsedBody = text;
        }
      }

      const output: Record<string, unknown> = {
        status_code: response.status,
        ok: response.ok,
        bytes_read: bytesRead,
        truncated,
        body: parsedBody,
      };

      if (!response.ok) {
        return {
          ok: false,
          output,
          summary: `HTTP Webhook "${params.connector.name}" returned HTTP ${response.status}`,
          errorMessage: `Webhook endpoint returned HTTP ${response.status}`,
        };
      }

      return {
        ok: true,
        output,
        summary: `HTTP Webhook "${params.connector.name}" succeeded (HTTP ${response.status}, ${bytesRead} bytes)`,
      };
    } catch (err) {
      const message =
        err instanceof SsrfBlockedError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'HTTP Webhook call failed';
      return {
        ok: false,
        output: { error: message },
        summary: `HTTP Webhook "${params.connector.name}" failed: ${message}`,
        errorMessage: message,
      };
    }
  }

  private async fetchWithSsrfGuard(params: {
    readonly url: string;
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string | undefined;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal | undefined;
  }): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Webhook request timed out after ${params.timeoutMs}ms`));
    }, params.timeoutMs);
    timer.unref?.();

    const onParentAbort = (): void => {
      controller.abort(params.signal?.reason);
    };
    if (params.signal !== undefined) {
      if (params.signal.aborted) {
        controller.abort(params.signal.reason);
      } else {
        params.signal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    try {
      let currentUrl = params.url;
      let currentMethod = params.method;
      let currentBody = params.body;
      let currentHeaders: Record<string, string> = { ...params.headers };

      for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
        const validated = await assertSsrfSafeUrl(currentUrl, this.ssrfOptions);

        const res = await this.fetchImpl(validated.url.toString(), {
          method: currentMethod,
          headers: currentHeaders,
          ...(currentBody !== undefined ? { body: currentBody } : {}),
          redirect: 'manual',
          signal: controller.signal,
        });

        if (!isRedirectStatus(res.status)) {
          return res;
        }

        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error(`HTTP Webhook exceeded maximum redirect limit (${MAX_REDIRECT_HOPS})`);
        }

        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (location === null || location.trim() === '') {
          return res;
        }

        const nextUrl = new URL(location, validated.url);
        // Strip sensitive auth headers when crossing origins on redirect.
        if (nextUrl.origin !== validated.url.origin) {
          currentHeaders = {};
        }
        if (
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) && currentMethod === 'POST')
        ) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        currentUrl = nextUrl.toString();
      }

      throw new Error('HTTP Webhook redirect loop');
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onParentAbort);
    }
  }
}
