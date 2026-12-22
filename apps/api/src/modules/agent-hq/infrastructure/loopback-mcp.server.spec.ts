import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import { createSilentLogger } from '../../../platform/logger/logger';
import { parseOwnerId } from '../../note/domain/note.model';
import {
  type ConnectorRecord,
  normalizeConnectorSlug,
  parseConnectorId,
} from '../domain/agent-hq.model';
import { SecretVault } from '../domain/secret-vault';

import { LoopbackMcpServer } from './loopback-mcp.server';
import { McpConnectorAdapter } from './mcp-connector.adapter';

function makeMcpConnector(overrides: Partial<ConnectorRecord>): ConnectorRecord {
  const now = new Date();
  return {
    id: parseConnectorId(randomUUID()),
    ownerId: parseOwnerId('alice'),
    slug: normalizeConnectorSlug('ops-mcp'),
    name: 'Ops MCP Server',
    kind: 'mcp_http',
    description: 'Loopback MCP test server',
    configJson: { transport: 'streamable_http', mode: 'loopback' },
    encryptedHeaders: null,
    approvalPolicy: 'auto',
    enabled: true,
    isBuiltin: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('LoopbackMcpServer + McpConnectorAdapter (real @modelcontextprotocol/sdk on port 0)', () => {
  let server: LoopbackMcpServer | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
  });

  test('dynamically discovers tools and invokes read-only and mutating ops tools over Streamable HTTP MCP', async () => {
    server = new LoopbackMcpServer();
    const vault = new SecretVault('mcp-test-encryption-key-32-bytes!');
    const adapter = new McpConnectorAdapter({
      loopbackServer: server,
      vault,
      log: createSilentLogger(),
    });

    const ownerId = parseOwnerId('alice');
    const connector = makeMcpConnector({});

    const probe = await adapter.testConnection({ ownerId, connector });
    expect(probe.ok).toBe(true);
    expect(probe.statusCode).toBe(200);
    expect(server.getEndpointUrl()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

    const toolNames = probe.tools.map((t) => t.name).toSorted();
    expect(toolNames).toEqual([
      'inspect_incident_logs',
      'list_deployment_metrics',
      'service_health_check',
      'trigger_cache_flush',
    ]);

    const flushDescriptor = probe.tools.find((t) => t.name === 'trigger_cache_flush');
    const healthDescriptor = probe.tools.find((t) => t.name === 'service_health_check');
    expect(flushDescriptor?.mutating).toBe(true);
    expect(healthDescriptor?.mutating).toBe(false);

    const healthResult = await adapter.invokeTool({
      ownerId,
      connector,
      toolName: 'service_health_check',
      args: { service: 'api' },
    });
    expect(healthResult.ok).toBe(true);
    expect(healthResult.output['overall_status']).toBe('healthy');
    expect(healthResult.output['service']).toBe('api');

    const logsResult = await adapter.invokeTool({
      ownerId,
      connector,
      toolName: 'inspect_incident_logs',
      args: { severity: 'error' },
    });
    expect(logsResult.ok).toBe(true);
    expect(logsResult.output['count']).toBe(1);

    const flushResult = await adapter.invokeTool({
      ownerId,
      connector,
      toolName: 'trigger_cache_flush',
      args: { region: 'edge-notes', reason: 'mcp-spec-check' },
    });
    expect(flushResult.ok).toBe(true);
    expect(flushResult.output['flushed']).toBe(true);
    expect(flushResult.output['region']).toBe('edge-notes');
    expect(server.getFlushHistory()).toHaveLength(1);
  });

  test('blocks SSRF targets for custom MCP servers and reports unreachable endpoints cleanly', async () => {
    server = new LoopbackMcpServer();
    const vault = new SecretVault('mcp-test-encryption-key-32-bytes!');
    const adapter = new McpConnectorAdapter({
      loopbackServer: server,
      vault,
      log: createSilentLogger(),
      timeoutMs: 1500,
    });
    const ownerId = parseOwnerId('alice');

    // External custom MCP pointing to AWS IMDS metadata IP is blocked by SSRF guard.
    const ssrfConnector = makeMcpConnector({
      slug: normalizeConnectorSlug('evil-mcp'),
      isBuiltin: false,
      configJson: { url: 'http://169.254.169.254/mcp' },
    });
    const ssrfProbe = await adapter.testConnection({ ownerId, connector: ssrfConnector });
    expect(ssrfProbe.ok).toBe(false);
    expect(ssrfProbe.message).toContain('SSRF');

    // Unreachable custom MCP server fails cleanly without crashing.
    const unreachableAdapter = new McpConnectorAdapter({
      loopbackServer: server,
      vault,
      log: createSilentLogger(),
      ssrfOptions: { allowLoopback: true },
      timeoutMs: 1500,
    });
    const unreachableConnector = makeMcpConnector({
      slug: normalizeConnectorSlug('dead-mcp'),
      isBuiltin: false,
      configJson: { url: 'http://127.0.0.1:1/mcp' },
    });
    const deadProbe = await unreachableAdapter.testConnection({
      ownerId,
      connector: unreachableConnector,
    });
    expect(deadProbe.ok).toBe(false);
    expect(deadProbe.tools).toEqual([]);
  });
});
