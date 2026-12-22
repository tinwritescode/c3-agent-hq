import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:http';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../../test/http-test-helper';
import { MockLlmProvider } from '../domain/mock-llm.provider';

import {
  agentListResponseSchema,
  agentResponseSchema,
  connectorListResponseSchema,
  connectorResponseSchema,
  skillListResponseSchema,
} from './agent-hq.dto';
import {
  agentRunDetailResponseSchema,
  agentRunEventSchema,
  agentThreadResponseSchema,
  startAgentRunResponseSchema,
  toolApprovalResponseSchema,
} from './agent-orchestration.dto';
import { connectorTestResponseSchema } from './connector.controllers';
import { toolApprovalListResponseSchema } from './tool-approval.controllers';

type ParsedRunEvent = z.infer<typeof agentRunEventSchema>;

async function consumeSseEvents(res: Response): Promise<ParsedRunEvent[]> {
  const text = await res.text();
  const events: ParsedRunEvent[] = [];
  for (const block of text.split('\n\n')) {
    const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
    if (dataLine === undefined) {
      continue;
    }
    const raw: unknown = JSON.parse(dataLine.slice('data: '.length));
    events.push(agentRunEventSchema.parse(raw));
  }
  return events;
}

async function waitForPendingApproval(
  baseUrl: string,
  token: string,
  runId: string,
): Promise<z.infer<typeof toolApprovalResponseSchema>> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const res = await fetch(`${baseUrl}/api/v1/tool-approvals?run_id=${runId}&status=pending`, {
      headers: { Authorization: token },
    });
    const list = await parseJsonResponse(res, toolApprovalListResponseSchema);
    if (list.items[0] !== undefined) {
      return list.items[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for pending ToolApproval on run ${runId}`);
}

async function waitForTerminalRun(
  baseUrl: string,
  token: string,
  runId: string,
): Promise<z.infer<typeof agentRunDetailResponseSchema>> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const res = await fetch(`${baseUrl}/api/v1/agent-runs/${runId}`, {
      headers: { Authorization: token },
    });
    const detail = await parseJsonResponse(res, agentRunDetailResponseSchema);
    if (
      detail.run.status === 'completed' ||
      detail.run.status === 'failed' ||
      detail.run.status === 'cancelled'
    ) {
      return detail;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for run ${runId} to finish`);
}

describe('Three-tier Connectors & Idempotent HITL Tool Approvals HTTP + SSE tests', () => {
  let server: RunningTestServer | undefined;
  let webhookReceiver: Server | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (webhookReceiver !== undefined) {
      const srv = webhookReceiver;
      webhookReceiver = undefined;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function bootServer(options?: { readonly allowedLoopbackHosts?: readonly string[] }) {
    const cfg = createTestConfig({
      jwtSecret: 'connector-approval-http-test-secret-32b!',
      jwtIssuer: 'c3-connector-test',
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    server = await startTestServer({
      cfg,
      tokenManager,
      agentLlmProvider: new MockLlmProvider({ chunkDelayMs: 1, subAgentDelayMs: 5 }),
      connectorSsrfOptions:
        options?.allowedLoopbackHosts !== undefined
          ? { allowedLoopbackHosts: options.allowedLoopbackHosts }
          : undefined,
    });
    const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
    const bobToken = `Bearer ${(await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken}`;
    return { baseUrl: server.baseUrl, aliceToken, bobToken };
  }

  test('C3 Workspace read tools execute automatically; notes_create pauses for HITL approval, persists a real Note on approve, replays idempotently without duplicating, and rejects cleanly', async () => {
    const { baseUrl, aliceToken, bobToken } = await bootServer();

    // Seed one real C3 Note for Alice and one for Bob to verify strict Owner scoping.
    const seedAliceNote = await fetch(`${baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Q4 Architecture Brief', body: 'Owner Alice secret note' }),
    });
    expect(seedAliceNote.status).toBe(201);

    const seedBobNote = await fetch(`${baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: { Authorization: bobToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bob Private Note', body: 'Must never leak to Alice' }),
    });
    expect(seedBobNote.status).toBe(201);

    // Create thread.
    const threadRes = await fetch(`${baseUrl}/api/v1/agent-threads`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'C3 Workspace Tools' }),
    });
    const thread = await parseJsonResponse(threadRes, agentThreadResponseSchema);

    // 1. Read-only tool (`notes_search`) executes automatically without pausing.
    const searchRunRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '@researcher search my notes for "Architecture"' }),
    });
    const searchRun = await parseJsonResponse(searchRunRes, startAgentRunResponseSchema);
    const searchDetail = await waitForTerminalRun(baseUrl, aliceToken, searchRun.run.id);
    expect(searchDetail.run.status).toBe('completed');
    const searchStep = searchDetail.steps.find((s) => s.step_type === 'tool_call');
    expect(searchStep?.tool_name).toBe('notes_search');
    expect(searchStep?.output['count']).toBe(1);
    expect(JSON.stringify(searchStep?.output)).toContain('Q4 Architecture Brief');
    expect(JSON.stringify(searchStep?.output)).not.toContain('Bob Private Note');

    // 2. Mutating tool (`notes_create`) pauses for HITL Tool Approval by default.
    const createRunRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content:
          '@builder create a note titled "Approved Launch Checklist" with body "Ship Ticket 5"',
      }),
    });
    const createRun = await parseJsonResponse(createRunRes, startAgentRunResponseSchema);

    // Open SSE stream BEFORE approval so we prove approval_requested, approval_resolved, tool_call, and run_completed arrive on the live stream!
    const ssePromise = fetch(`${baseUrl}/api/v1/agent-runs/${createRun.run.id}/events`, {
      headers: { Authorization: aliceToken, Accept: 'text/event-stream' },
    }).then((res) => consumeSseEvents(res));

    const pending = await waitForPendingApproval(baseUrl, aliceToken, createRun.run.id);
    expect(pending.tool_name).toBe('notes_create');
    expect(pending.agent_handle).toBe('builder');
    expect(pending.connector_slug).toBe('c3-workspace');
    expect(pending.status).toBe('pending');

    // Verify Note has NOT been created yet while pending!
    const notesBefore = z
      .object({ items: z.array(z.object({ title: z.string() })) })
      .parse(
        await (
          await fetch(`${baseUrl}/api/v1/notes`, { headers: { Authorization: aliceToken } })
        ).json(),
      );
    expect(notesBefore.items.some((n) => n.title === 'Approved Launch Checklist')).toBe(false);

    // Missing Idempotency-Key returns RFC 9457 400 Bad Request.
    const missingKeyRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pending.id}/approve`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Missing key' }),
    });
    expect(missingKeyRes.status).toBe(400);

    // Bob cannot approve Alice's Tool Approval (404 Owner isolation).
    const bobApproveRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pending.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: bobToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'bob-attempt-1',
      },
      body: JSON.stringify({}),
    });
    expect(bobApproveRes.status).toBe(404);

    // Approve with Idempotency-Key -> creates REAL C3 Note and resumes run!
    const approveRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pending.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'approve-note-create-1',
      },
      body: JSON.stringify({ note: 'Looks good to save' }),
    });
    expect(approveRes.status).toBe(200);
    const approved = await parseJsonResponse(approveRes, toolApprovalResponseSchema);
    expect(approved.status).toBe('approved');
    expect(approved.decision_note).toBe('Looks good to save');
    expect(JSON.stringify(approved.result)).toContain('Approved Launch Checklist');

    // Duplicate retry with SAME Idempotency-Key replays cached decision WITHOUT creating a second Note!
    const replayRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pending.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'approve-note-create-1',
      },
      body: JSON.stringify({ note: 'Looks good to save' }),
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get('idempotency-replayed')).toBe('true');

    // Live SSE stream finishes cleanly with approval_requested -> approval_resolved -> tool_call -> run_completed!
    const events = await ssePromise;
    expect(events.some((e) => e.type === 'approval_requested')).toBe(true);
    expect(events.some((e) => e.type === 'approval_resolved')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call')).toBe(true);
    expect(events.at(-1)?.type).toBe('run_completed');

    // Exactly ONE real C3 Note with that title exists on /api/v1/notes!
    const notesAfter = z
      .object({ items: z.array(z.object({ title: z.string(), body: z.string() })) })
      .parse(
        await (
          await fetch(`${baseUrl}/api/v1/notes`, { headers: { Authorization: aliceToken } })
        ).json(),
      );
    const createdNotes = notesAfter.items.filter((n) => n.title === 'Approved Launch Checklist');
    expect(createdNotes).toHaveLength(1);
    expect(createdNotes[0]?.body).toBe('Ship Ticket 5');

    // 3. Rejection flow: rejects cleanly with Idempotency-Key, creates NO Note, and resumes run to completed.
    const rejectRunRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@builder create a note titled "Should Not Exist" with body "Declined"',
      }),
    });
    const rejectRun = await parseJsonResponse(rejectRunRes, startAgentRunResponseSchema);
    const pendingReject = await waitForPendingApproval(baseUrl, aliceToken, rejectRun.run.id);

    const rejectRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pendingReject.id}/reject`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'reject-note-create-1',
      },
      body: JSON.stringify({ note: 'Not needed right now' }),
    });
    expect(rejectRes.status).toBe(200);
    const rejected = await parseJsonResponse(rejectRes, toolApprovalResponseSchema);
    expect(rejected.status).toBe('rejected');

    const resumedReject = await waitForTerminalRun(baseUrl, aliceToken, rejectRun.run.id);
    expect(resumedReject.run.status).toBe('completed');
    expect(
      resumedReject.messages.some((m) => m.role === 'agent' && m.content.includes('declined')),
    ).toBe(true);

    const notesFinal = z
      .object({ items: z.array(z.object({ title: z.string() })) })
      .parse(
        await (
          await fetch(`${baseUrl}/api/v1/notes`, { headers: { Authorization: aliceToken } })
        ).json(),
      );
    expect(notesFinal.items.some((n) => n.title === 'Should Not Exist')).toBe(false);
  });

  test('Ops MCP Connector discovers real loopback tools, auto-runs read-only tools, and pauses for HITL approval on mutating tools by default', async () => {
    const { baseUrl, aliceToken } = await bootServer();

    const listRes = await fetch(`${baseUrl}/api/v1/connectors`, {
      headers: { Authorization: aliceToken },
    });
    const connectors = await parseJsonResponse(listRes, connectorListResponseSchema);
    const opsMcp = connectors.items.find((c) => c.slug === 'ops-mcp');
    expect(opsMcp).toBeDefined();
    if (opsMcp === undefined) {
      return;
    }
    // Seeded with require_approval by default so mutating MCP tools pause while read-only tools auto-run.
    expect(opsMcp.approval_policy).toBe('require_approval');

    // Built-in Connector rejects config mutations (400) while allowing metadata/policy updates (200).
    const badConfigPatch = await fetch(`${baseUrl}/api/v1/connectors/${opsMcp.id}`, {
      method: 'PATCH',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { url: 'http://169.254.169.254/' } }),
    });
    expect(badConfigPatch.status).toBe(400);

    const okMetadataPatch = await fetch(`${baseUrl}/api/v1/connectors/${opsMcp.id}`, {
      method: 'PATCH',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'Loopback Ops MCP server' }),
    });
    expect(okMetadataPatch.status).toBe(200);

    // Live MCP discovery test over real Streamable HTTP MCP protocol.
    const testRes = await fetch(`${baseUrl}/api/v1/connectors/${opsMcp.id}/test`, {
      method: 'POST',
      headers: { Authorization: aliceToken },
    });
    expect(testRes.status).toBe(200);
    const probe = await parseJsonResponse(testRes, connectorTestResponseSchema);
    expect(probe.ok).toBe(true);
    expect(probe.tools.map((t) => t.name)).toContain('service_health_check');
    expect(probe.tools.map((t) => t.name)).toContain('trigger_cache_flush');

    const threadRes = await fetch(`${baseUrl}/api/v1/agent-threads`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Ops MCP Mission' }),
    });
    const thread = await parseJsonResponse(threadRes, agentThreadResponseSchema);

    // Read-only MCP tool (service_health_check) auto-executes AND emits running tool_call SSE event with connector_kind!
    const healthRunRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '@builder run service_health_check via ops-mcp' }),
    });
    const healthRun = await parseJsonResponse(healthRunRes, startAgentRunResponseSchema);
    const healthEvents = await consumeSseEvents(
      await fetch(`${baseUrl}/api/v1/agent-runs/${healthRun.run.id}/events`, {
        headers: { Authorization: aliceToken, Accept: 'text/event-stream' },
      }),
    );
    const runningToolEvent = healthEvents.find(
      (e) => e.type === 'tool_call' && e.status === 'running',
    );
    expect(runningToolEvent).toBeDefined();
    if (runningToolEvent?.type === 'tool_call') {
      expect(runningToolEvent.agent_handle).toBe('builder');
      expect(runningToolEvent.connector_slug).toBe('ops-mcp');
      expect(runningToolEvent.connector_kind).toBe('mcp_http');
      expect(runningToolEvent.tool_name).toBe('service_health_check');
    }
    const healthDetail = await waitForTerminalRun(baseUrl, aliceToken, healthRun.run.id);
    expect(healthDetail.run.status).toBe('completed');
    expect(healthDetail.tool_approvals).toHaveLength(0);

    // Mutating MCP tool (trigger_cache_flush) pauses for HITL approval by default without patching policy!
    const flushRunRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '@lead flush the cache on edge-notes' }),
    });
    const flushRun = await parseJsonResponse(flushRunRes, startAgentRunResponseSchema);
    const pending = await waitForPendingApproval(baseUrl, aliceToken, flushRun.run.id);
    expect(pending.tool_name).toBe('trigger_cache_flush');

    const approveRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pending.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'approve-mcp-flush-1',
      },
      body: JSON.stringify({}),
    });
    expect(approveRes.status).toBe(200);
    const approved = await parseJsonResponse(approveRes, toolApprovalResponseSchema);
    expect(approved.result['flushed']).toBe(true);
    expect(approved.result['region']).toBe('edge-notes');

    const settled = await waitForTerminalRun(baseUrl, aliceToken, flushRun.run.id);
    expect(settled.run.status).toBe('completed');
  });

  test('HTTP Webhook Connector transmits decrypted auth headers, never leaks secrets in responses/traces, and enforces SSRF protection', async () => {
    let observedSecretHeader: string | undefined;
    let observedBody = '';

    webhookReceiver = createServer((req, res) => {
      if (req.url === '/redirect-ssrf') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
        return;
      }
      if (req.method === 'HEAD') {
        res.statusCode = 200;
        res.end();
        return;
      }
      observedSecretHeader =
        typeof req.headers['x-webhook-secret'] === 'string'
          ? req.headers['x-webhook-secret']
          : undefined;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        observedBody = Buffer.concat(chunks).toString('utf8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ accepted: true, received_len: observedBody.length }));
      });
    });

    await new Promise<void>((resolve) => webhookReceiver?.listen(0, '127.0.0.1', () => resolve()));
    const address = webhookReceiver.address();
    if (address === null || typeof address === 'string') {
      throw new Error('failed to bind test webhook receiver');
    }
    const allowedHost = `127.0.0.1:${address.port}`;
    const secretValue = 'super-secret-webhook-token-999';

    const { baseUrl, aliceToken } = await bootServer({ allowedLoopbackHosts: [allowedHost] });

    // SSRF target (cloud metadata) is rejected even when our single test fixture host is allowlisted.
    const ssrfRes = await fetch(`${baseUrl}/api/v1/connectors`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'evil-imds',
        name: 'Blocked IMDS',
        kind: 'http_webhook',
        config: { url: 'http://169.254.169.254/latest/meta-data/' },
      }),
    });
    expect(ssrfRes.status).toBe(422);

    // Create custom HTTP Webhook Connector with write-only encrypted auth header.
    const createRes = await fetch(`${baseUrl}/api/v1/connectors`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'deploy-hook',
        name: 'Deploy Hook',
        kind: 'http_webhook',
        description: 'Notifies deployment pipeline',
        config: { url: `http://${allowedHost}/notify`, method: 'POST' },
        headers: { 'X-Webhook-Secret': secretValue },
        approval_policy: 'require_approval',
      }),
    });
    expect(createRes.status).toBe(201);
    const createdText = await createRes.clone().text();
    expect(createdText).not.toContain(secretValue);
    const created = await parseJsonResponse(createRes, connectorResponseSchema);
    expect(created.header_keys).toEqual(['X-Webhook-Secret']);

    // Test connection succeeds cleanly.
    const probeRes = await fetch(`${baseUrl}/api/v1/connectors/${created.id}/test`, {
      method: 'POST',
      headers: { Authorization: aliceToken },
    });
    const probe = await parseJsonResponse(probeRes, connectorTestResponseSchema);
    expect(probe.ok).toBe(true);
    expect(probe.status_code).toBe(200);

    // Assign deploy-hook to a dedicated Agent so Per-Agent Allowed Connectors is explicitly granted.
    const hookAgentRes = await fetch(`${baseUrl}/api/v1/agents`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'deploy-bot',
        name: 'Deploy Bot',
        role: 'Dispatches deployment webhooks.',
        connector_ids: [created.id],
      }),
    });
    expect(hookAgentRes.status).toBe(201);
    const hookAgent = await parseJsonResponse(hookAgentRes, agentResponseSchema);
    expect(hookAgent.connector_slugs).toEqual(['deploy-hook']);

    // Trigger webhook through an Agent Run -> pauses for approval -> approve -> real HTTP request sent!
    const threadRes = await fetch(`${baseUrl}/api/v1/agent-threads`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Webhook Mission' }),
    });
    const thread = await parseJsonResponse(threadRes, agentThreadResponseSchema);

    const runRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '@deploy-bot call the deploy-hook webhook now' }),
    });
    const started = await parseJsonResponse(runRes, startAgentRunResponseSchema);
    const pending = await waitForPendingApproval(baseUrl, aliceToken, started.run.id);
    expect(pending.tool_name).toBe('webhook_deploy_hook');

    const approveRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${pending.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'approve-webhook-1',
      },
      body: JSON.stringify({}),
    });
    expect(approveRes.status).toBe(200);
    expect(observedSecretHeader).toBe(secretValue);

    const detail = await waitForTerminalRun(baseUrl, aliceToken, started.run.id);
    expect(detail.run.status).toBe('completed');
    // Secret header value must NEVER appear anywhere in run detail, steps, messages, or approvals!
    expect(JSON.stringify(detail)).not.toContain(secretValue);

    // Redirect to SSRF target (169.254.169.254) is blocked during live probe!
    const redirectConnectorRes = await fetch(`${baseUrl}/api/v1/connectors`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'redirect-trap',
        name: 'Redirect Trap',
        kind: 'http_webhook',
        config: { url: `http://${allowedHost}/redirect-ssrf`, method: 'GET' },
      }),
    });
    const redirectConnector = await parseJsonResponse(
      redirectConnectorRes,
      connectorResponseSchema,
    );
    const redirectProbeRes = await fetch(
      `${baseUrl}/api/v1/connectors/${redirectConnector.id}/test`,
      {
        method: 'POST',
        headers: { Authorization: aliceToken },
      },
    );
    const redirectProbe = await parseJsonResponse(redirectProbeRes, connectorTestResponseSchema);
    expect(redirectProbe.ok).toBe(false);
    expect(redirectProbe.message).toContain('SSRF');

    // Cleanly delete custom connectors.
    expect(
      (
        await fetch(`${baseUrl}/api/v1/connectors/${created.id}`, {
          method: 'DELETE',
          headers: { Authorization: aliceToken },
        })
      ).status,
    ).toBe(204);
  });

  test('executes all 3 Interview Demo Scenarios end-to-end (Research & Note Synthesis, Parallel Sub-Agent Audit, Live MCP + Webhook Incident Triage)', async () => {
    const { baseUrl, aliceToken } = await bootServer();

    // Seed an Owner C3 Note for Scenario 1 to discover via @researcher -> notes_list.
    const seedRes = await fetch(`${baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API Gateway Latency Baseline',
        body: 'p95 sits at 38ms across PostgreSQL 16 and Bun API.',
      }),
    });
    expect(seedRes.status).toBe(201);

    // Scenario 1: @lead -> @researcher (notes_list) -> @reviewer (notes_create HITL -> real Note persisted)
    const t1 = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Research & Note Synthesis' }),
      }),
      agentThreadResponseSchema,
    );
    const s1Run = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${t1.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content:
            '@lead Delegate to @researcher to list my C3 Notes and gather findings, then hand off to @reviewer to audit findings and save a synthesized C3 Note titled "Agent HQ Architecture Synthesis" via notes_create.',
        }),
      }),
      startAgentRunResponseSchema,
    );

    const s1Approval = await waitForPendingApproval(baseUrl, aliceToken, s1Run.run.id);
    expect(s1Approval.tool_name).toBe('notes_create');
    expect(s1Approval.agent_handle).toBe('reviewer');
    expect(s1Approval.connector_slug).toBe('c3-workspace');

    const s1ApproveRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${s1Approval.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'demo-scenario-1-approve',
      },
      body: JSON.stringify({ note: 'Approved synthesis note' }),
    });
    expect(s1ApproveRes.status).toBe(200);

    const s1Detail = await waitForTerminalRun(baseUrl, aliceToken, s1Run.run.id);
    expect(s1Detail.run.status).toBe('completed');
    expect(
      s1Detail.steps.some((s) => s.step_type === 'tool_call' && s.tool_name === 'notes_list'),
    ).toBe(true);
    expect(
      s1Detail.steps.some(
        (s) => s.step_type === 'handoff' && s.target_agent_handle === 'researcher',
      ),
    ).toBe(true);
    expect(
      s1Detail.steps.some((s) => s.step_type === 'handoff' && s.target_agent_handle === 'reviewer'),
    ).toBe(true);

    const notesAfterS1 = z
      .object({ items: z.array(z.object({ title: z.string(), body: z.string() })) })
      .parse(
        await (
          await fetch(`${baseUrl}/api/v1/notes`, { headers: { Authorization: aliceToken } })
        ).json(),
      );
    const synthesized = notesAfterS1.items.find(
      (n) => n.title === 'Agent HQ Architecture Synthesis',
    );
    expect(synthesized).toBeDefined();
    expect(synthesized?.body).toContain('API Gateway Latency Baseline');

    // Scenario 2: /architecture-review @lead spawns 3 parallel ephemeral Sub-Agents and consolidates
    const t2 = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Parallel Architecture Audit' }),
      }),
      agentThreadResponseSchema,
    );
    const s2Run = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${t2.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content:
            '/architecture-review @lead Run a parallel Sub-Agent architecture audit covering Owner isolation, SSE resilience, and bundle budgets, then roll up a consolidated report.',
        }),
      }),
      startAgentRunResponseSchema,
    );
    const s2Detail = await waitForTerminalRun(baseUrl, aliceToken, s2Run.run.id);
    expect(s2Detail.run.status).toBe('completed');
    expect(s2Detail.run.active_skill_handles).toContain('architecture-review');
    expect(s2Detail.sub_agent_spans).toHaveLength(3);
    expect(s2Detail.sub_agent_spans.every((span) => span.status === 'completed')).toBe(true);

    // Scenario 3: /incident-triage @lead -> @builder -> loopback ops-mcp + loopback incident-webhook HITL
    const t3 = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'MCP + Webhook Incident Triage' }),
      }),
      agentThreadResponseSchema,
    );
    const s3Run = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${t3.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content:
            '/incident-triage @lead Hand off to @builder to run Ops MCP service_health_check diagnostics and dispatch an incident-webhook escalation alert for approval.',
        }),
      }),
      startAgentRunResponseSchema,
    );
    const s3Approval = await waitForPendingApproval(baseUrl, aliceToken, s3Run.run.id);
    expect(s3Approval.tool_name).toBe('webhook_incident_webhook');
    expect(s3Approval.connector_slug).toBe('incident-webhook');
    expect(s3Approval.agent_handle).toBe('builder');

    // Approve hits built-in loopback /webhook/incident cleanly without internet dependency!
    const s3ApproveRes = await fetch(`${baseUrl}/api/v1/tool-approvals/${s3Approval.id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: aliceToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'demo-scenario-3-approve',
      },
      body: JSON.stringify({ note: 'Dispatch incident alert' }),
    });
    expect(s3ApproveRes.status).toBe(200);
    const s3Approved = await parseJsonResponse(s3ApproveRes, toolApprovalResponseSchema);
    expect(s3Approved.result['ok']).toBe(true);

    const s3Detail = await waitForTerminalRun(baseUrl, aliceToken, s3Run.run.id);
    expect(s3Detail.run.status).toBe('completed');
    expect(s3Detail.run.active_skill_handles).toContain('incident-triage');
    expect(
      s3Detail.steps.some(
        (s) => s.step_type === 'tool_call' && s.tool_name === 'service_health_check',
      ),
    ).toBe(true);
    expect(
      s3Detail.steps.some(
        (s) => s.step_type === 'tool_call' && s.tool_name === 'webhook_incident_webhook',
      ),
    ).toBe(true);
  });

  test('enforces Per-Agent Allowed Connectors and equipped starter Skill tool/connector constraints', async () => {
    const { baseUrl, aliceToken } = await bootServer();

    const [agentsRes, connectorsRes, skillsRes] = await Promise.all([
      fetch(`${baseUrl}/api/v1/agents`, { headers: { Authorization: aliceToken } }),
      fetch(`${baseUrl}/api/v1/connectors`, { headers: { Authorization: aliceToken } }),
      fetch(`${baseUrl}/api/v1/skills`, { headers: { Authorization: aliceToken } }),
    ]);
    const [agents, connectors, skills] = await Promise.all([
      parseJsonResponse(agentsRes, agentListResponseSchema),
      parseJsonResponse(connectorsRes, connectorListResponseSchema),
      parseJsonResponse(skillsRes, skillListResponseSchema),
    ]);

    // 1. @researcher only has c3-workspace assigned — it cannot invoke ops-mcp or incident-webhook!
    const researcher = agents.items.find((a) => a.handle === 'researcher');
    expect(researcher?.connector_slugs).toEqual(['c3-workspace']);

    const thread = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Connector & Skill Scope Guard' }),
      }),
      agentThreadResponseSchema,
    );

    const unallowedMcpRun = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@researcher run service_health_check via ops-mcp',
        }),
      }),
      startAgentRunResponseSchema,
    );
    const unallowedMcpDetail = await waitForTerminalRun(
      baseUrl,
      aliceToken,
      unallowedMcpRun.run.id,
    );
    expect(unallowedMcpDetail.run.status).toBe('completed');
    expect(
      unallowedMcpDetail.steps.some(
        (s) => s.step_type === 'tool_call' && s.tool_name === 'service_health_check',
      ),
    ).toBe(false);

    // 2. Equipping starter Skill `note-synthesizer` onto an Agent with BOTH c3-workspace and ops-mcp
    //    restricts its effective tools to c3-workspace and prevents calling service_health_check!
    const c3Conn = connectors.items.find((c) => c.slug === 'c3-workspace');
    const opsConn = connectors.items.find((c) => c.slug === 'ops-mcp');
    const noteSynthSkill = skills.items.find((s) => s.handle === 'note-synthesizer');
    expect(c3Conn).toBeDefined();
    expect(opsConn).toBeDefined();
    expect(noteSynthSkill).toBeDefined();

    const scopedAgentRes = await fetch(`${baseUrl}/api/v1/agents`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'scoped-writer',
        name: 'Scoped Writer',
        role: 'Writes notes only.',
        connector_ids: [c3Conn?.id ?? '', opsConn?.id ?? ''],
        skill_ids: [noteSynthSkill?.id ?? ''],
      }),
    });
    expect(scopedAgentRes.status).toBe(201);

    const skillBlockedRun = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@scoped-writer run service_health_check via ops-mcp',
        }),
      }),
      startAgentRunResponseSchema,
    );
    const skillBlockedDetail = await waitForTerminalRun(
      baseUrl,
      aliceToken,
      skillBlockedRun.run.id,
    );
    expect(skillBlockedDetail.run.status).toBe('completed');
    expect(
      skillBlockedDetail.steps.some(
        (s) => s.step_type === 'tool_call' && s.tool_name === 'service_health_check',
      ),
    ).toBe(false);
    const turnStep = skillBlockedDetail.steps.find((s) => s.step_type === 'agent_turn');
    expect(turnStep?.input['allowed_connectors']).toEqual(['c3-workspace']);
  });

  test('prevents concurrent Tool Approval double-execution (409) and blocks approving a cancelled run', async () => {
    const { baseUrl, aliceToken } = await bootServer();

    const thread = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Approval Concurrency & Cancel' }),
      }),
      agentThreadResponseSchema,
    );

    // 1. Concurrent approval race with two DIFFERENT Idempotency-Keys -> exactly one succeeds (200),
    //    the second receives 409 Conflict, and ONLY ONE Note is persisted!
    const raceRun = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@builder create a note titled "Single Atomic Note" with body "Once only"',
        }),
      }),
      startAgentRunResponseSchema,
    );
    const racePending = await waitForPendingApproval(baseUrl, aliceToken, raceRun.run.id);

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/v1/tool-approvals/${racePending.id}/approve`, {
        method: 'POST',
        headers: {
          Authorization: aliceToken,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'race-key-a',
        },
        body: JSON.stringify({ note: 'First caller' }),
      }),
      fetch(`${baseUrl}/api/v1/tool-approvals/${racePending.id}/approve`, {
        method: 'POST',
        headers: {
          Authorization: aliceToken,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'race-key-b',
        },
        body: JSON.stringify({ note: 'Second caller' }),
      }),
    ]);

    const statuses = [resA.status, resB.status].toSorted((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    await waitForTerminalRun(baseUrl, aliceToken, raceRun.run.id);

    const notesAfterRace = z
      .object({ items: z.array(z.object({ title: z.string() })) })
      .parse(
        await (
          await fetch(`${baseUrl}/api/v1/notes`, { headers: { Authorization: aliceToken } })
        ).json(),
      );
    expect(notesAfterRace.items.filter((n) => n.title === 'Single Atomic Note')).toHaveLength(1);

    // 2. Cancelling a paused run rejects its pending Tool Approval and blocks subsequent approval!
    const cancelRun = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@builder create a note titled "Cancelled Run Note" with body "Never saved"',
        }),
      }),
      startAgentRunResponseSchema,
    );
    const cancelPending = await waitForPendingApproval(baseUrl, aliceToken, cancelRun.run.id);

    const cancelRes = await fetch(`${baseUrl}/api/v1/agent-runs/${cancelRun.run.id}/cancel`, {
      method: 'POST',
      headers: { Authorization: aliceToken },
    });
    expect(cancelRes.status).toBe(200);

    // Verify pending approval was transitioned to rejected with decision_note 'Run cancelled'.
    const approvalsAfterCancel = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/tool-approvals?run_id=${cancelRun.run.id}`, {
        headers: { Authorization: aliceToken },
      }),
      toolApprovalListResponseSchema,
    );
    expect(approvalsAfterCancel.items[0]?.status).toBe('rejected');
    expect(approvalsAfterCancel.items[0]?.decision_note).toBe('Run cancelled');

    // Attempting to approve the cancelled run's approval returns 409 and NEVER creates the Note!
    const staleApproveRes = await fetch(
      `${baseUrl}/api/v1/tool-approvals/${cancelPending.id}/approve`,
      {
        method: 'POST',
        headers: {
          Authorization: aliceToken,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'stale-approve-after-cancel',
        },
        body: JSON.stringify({}),
      },
    );
    expect(staleApproveRes.status).toBe(409);

    const notesAfterCancel = z
      .object({ items: z.array(z.object({ title: z.string() })) })
      .parse(
        await (
          await fetch(`${baseUrl}/api/v1/notes`, { headers: { Authorization: aliceToken } })
        ).json(),
      );
    expect(notesAfterCancel.items.some((n) => n.title === 'Cancelled Run Note')).toBe(false);
  });
});
