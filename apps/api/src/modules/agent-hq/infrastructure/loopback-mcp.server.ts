import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { z } from 'zod';

const MAX_BODY_BYTES = 256 * 1024;

interface CacheFlushRecord {
  readonly region: string;
  readonly evictedEntries: number;
  readonly flushedAt: string;
}

export interface LoopbackWebhookDispatchRecord {
  readonly alertId: string;
  readonly channel: string;
  readonly dispatchedAt: string;
  readonly payload: unknown;
}

const INCIDENT_LOGS = [
  {
    id: 'inc-2041',
    service: 'api',
    severity: 'warn',
    message: 'Elevated SSE reconnect burst during blue-green rollout',
    timestamp: '2026-12-22T08:10:00Z',
  },
  {
    id: 'inc-2042',
    service: 'postgres',
    severity: 'info',
    message: 'Checkpoint completed in 142ms with zero lock contention',
    timestamp: '2026-12-22T08:14:00Z',
  },
  {
    id: 'inc-2043',
    service: 'go-engine',
    severity: 'error',
    message: 'Transient CSV export worker retry succeeded on attempt 2',
    timestamp: '2026-12-22T08:18:00Z',
  },
  {
    id: 'inc-2044',
    service: 'web',
    severity: 'info',
    message: 'Route bundle budget verified under 213 kB gzipped across all routes',
    timestamp: '2026-12-22T08:21:00Z',
  },
] as const;

const SERVICE_METRICS = {
  api: { status: 'healthy', p50_ms: 11, p95_ms: 38, error_rate_pct: 0.04, memory_mb: 164 },
  postgres: { status: 'healthy', p50_ms: 3, p95_ms: 14, error_rate_pct: 0.0, memory_mb: 512 },
  'go-engine': { status: 'healthy', p50_ms: 9, p95_ms: 27, error_rate_pct: 0.01, memory_mb: 72 },
  web: { status: 'healthy', p50_ms: 16, p95_ms: 49, error_rate_pct: 0.02, memory_mb: 128 },
} as const;

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('MCP request body exceeded 256 KB limit'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw === '') {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * In-process Streamable HTTP MCP server bound to `127.0.0.1:0` on demand, exposing
 * realistic ops/diagnostic tools over real MCP protocol (`@modelcontextprotocol/sdk`)
 * so Tier 2 MCP Connectors work out of the box with zero external dependencies.
 */
@Injectable()
export class LoopbackMcpServer implements OnModuleDestroy {
  private server: Server | undefined;
  private startPromise: Promise<string> | undefined;
  private endpointUrl: string | undefined;
  private webhookEndpointUrl: string | undefined;
  private readonly flushHistory: CacheFlushRecord[] = [];
  private readonly webhookHistory: LoopbackWebhookDispatchRecord[] = [];
  private readonly startedAtMs = Date.now();

  getEndpointUrl(): string | undefined {
    return this.endpointUrl;
  }

  getWebhookEndpointUrl(): string | undefined {
    return this.webhookEndpointUrl;
  }

  getFlushHistory(): readonly CacheFlushRecord[] {
    return [...this.flushHistory];
  }

  getWebhookHistory(): readonly LoopbackWebhookDispatchRecord[] {
    return [...this.webhookHistory];
  }

  async ensureWebhookEndpointStarted(): Promise<string> {
    await this.ensureStarted();
    if (this.webhookEndpointUrl === undefined) {
      throw new Error('loopback webhook endpoint failed to initialize');
    }
    return this.webhookEndpointUrl;
  }

  async ensureStarted(): Promise<string> {
    if (this.endpointUrl !== undefined) {
      return this.endpointUrl;
    }
    if (this.startPromise !== undefined) {
      return this.startPromise;
    }

    this.startPromise = new Promise<string>((resolve, reject) => {
      const httpServer = createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
      httpServer.once('error', (err) => {
        this.startPromise = undefined;
        reject(err);
      });
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        if (addr === null || typeof addr === 'string') {
          this.startPromise = undefined;
          reject(new Error('loopback MCP server failed to bind TCP port'));
          return;
        }
        this.server = httpServer;
        this.endpointUrl = `http://127.0.0.1:${addr.port}/mcp`;
        this.webhookEndpointUrl = `http://127.0.0.1:${addr.port}/webhook/incident`;
        resolve(this.endpointUrl);
      });
    });

    return this.startPromise;
  }

  async close(): Promise<void> {
    const srv = this.server;
    this.server = undefined;
    this.endpointUrl = undefined;
    this.webhookEndpointUrl = undefined;
    this.startPromise = undefined;
    if (srv === undefined) {
      return;
    }
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  private createMcpServerInstance(): McpServer {
    const mcp = new McpServer({
      name: 'c3-ops-loopback-mcp',
      version: '1.0.0',
    });

    mcp.registerTool(
      'service_health_check',
      {
        title: 'Service Health Check',
        description:
          'Check live health status, latency, and uptime for C3 services (api, postgres, go-engine, web, or all).',
        inputSchema: {
          service: z
            .enum(['all', 'api', 'postgres', 'go-engine', 'web'])
            .optional()
            .describe('Target service name or "all" (default "all").'),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      async (args) => {
        const service = args.service ?? 'all';
        const uptimeSeconds = Math.max(1, Math.floor((Date.now() - this.startedAtMs) / 1000));
        const services =
          service === 'all' ? SERVICE_METRICS : { [service]: SERVICE_METRICS[service] };
        const payload = {
          service,
          overall_status: 'healthy',
          uptime_seconds: uptimeSeconds,
          checked_at: new Date().toISOString(),
          services,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        };
      },
    );

    mcp.registerTool(
      'inspect_incident_logs',
      {
        title: 'Inspect Incident Logs',
        description:
          'Inspect recent structured operational incident logs filtered by service or severity.',
        inputSchema: {
          service: z
            .enum(['api', 'postgres', 'go-engine', 'web'])
            .optional()
            .describe('Optional service filter.'),
          severity: z
            .enum(['info', 'warn', 'error'])
            .optional()
            .describe('Optional severity filter.'),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      async (args) => {
        const entries = INCIDENT_LOGS.filter((entry) => {
          if (args.service !== undefined && entry.service !== args.service) {
            return false;
          }
          if (args.severity !== undefined && entry.severity !== args.severity) {
            return false;
          }
          return true;
        });
        const payload = {
          count: entries.length,
          entries,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        };
      },
    );

    mcp.registerTool(
      'list_deployment_metrics',
      {
        title: 'List Deployment Metrics',
        description:
          'Return p50/p95 latency, error rate, and memory footprint metrics across deployed C3 services.',
        inputSchema: {
          window_minutes: z
            .number()
            .int()
            .min(5)
            .max(1440)
            .optional()
            .describe('Lookback window in minutes (default 60).'),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      async (args) => {
        const windowMinutes = args.window_minutes ?? 60;
        const payload = {
          window_minutes: windowMinutes,
          release_channel: 'c3-agent-hq',
          services: SERVICE_METRICS,
          cache_flushes_recorded: this.flushHistory.length,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        };
      },
    );

    mcp.registerTool(
      'trigger_cache_flush',
      {
        title: 'Trigger Cache Flush',
        description:
          'Mutating ops action that evicts cached entries for a named C3 cache region (edge-notes, session-cache, or mcp-tools).',
        inputSchema: {
          region: z
            .enum(['edge-notes', 'session-cache', 'mcp-tools'])
            .describe('Cache region to flush.'),
          reason: z.string().max(200).optional().describe('Optional audit reason for the flush.'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
        },
      },
      async (args) => {
        const record: CacheFlushRecord = {
          region: args.region,
          evictedEntries:
            args.region === 'edge-notes' ? 142 : args.region === 'session-cache' ? 38 : 12,
          flushedAt: new Date().toISOString(),
        };
        this.flushHistory.push(record);
        const payload = {
          flushed: true,
          region: record.region,
          evicted_entries: record.evictedEntries,
          flush_count: this.flushHistory.length,
          reason: args.reason ?? 'operator-requested',
          flushed_at: record.flushedAt,
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        };
      },
    );

    return mcp;
  }

  private async handleWebhookRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'HEAD') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Allow', 'HEAD, POST');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = await readJsonBody(req);
    } catch (err) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : 'Invalid JSON payload',
        }),
      );
      return;
    }

    const record: LoopbackWebhookDispatchRecord = {
      alertId: `inc-alert-${this.webhookHistory.length + 1}`,
      channel: 'incident-pager',
      dispatchedAt: new Date().toISOString(),
      payload: parsedBody ?? {},
    };
    this.webhookHistory.push(record);

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        accepted: true,
        alert_id: record.alertId,
        channel: record.channel,
        dispatched_at: record.dispatchedAt,
        dispatch_count: this.webhookHistory.length,
      }),
    );
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const urlPath = (req.url ?? '/').split('?')[0];
    if (urlPath === '/webhook/incident') {
      await this.handleWebhookRequest(req, res);
      return;
    }
    if (urlPath !== '/mcp') {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Allow', 'POST');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = await readJsonBody(req);
    } catch (err) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: {
            code: -32700,
            message: err instanceof Error ? err.message : 'Invalid JSON payload',
          },
          id: null,
        }),
      );
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const mcp = this.createMcpServerInstance();

    res.once('close', () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    });

    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : 'Internal MCP error',
            },
            id: null,
          }),
        );
      }
    }
  }
}
