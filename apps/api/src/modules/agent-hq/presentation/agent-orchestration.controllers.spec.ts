import { afterEach, describe, expect, test } from 'bun:test';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../../test/http-test-helper';
import type { LlmProviderPort } from '../domain/llm-provider.port';
import { MockLlmProvider } from '../domain/mock-llm.provider';

import {
  agentRunDetailResponseSchema,
  agentRunEventSchema,
  agentRunResponseSchema,
  agentThreadDetailResponseSchema,
  agentThreadListResponseSchema,
  agentThreadResponseSchema,
  startAgentRunResponseSchema,
} from './agent-orchestration.dto';

type ParsedRunEvent = z.infer<typeof agentRunEventSchema>;

async function consumeSseEvents(res: Response): Promise<ParsedRunEvent[]> {
  const text = await res.text();
  const events: ParsedRunEvent[] = [];
  const blocks = text.split('\n\n');
  for (const block of blocks) {
    const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
    if (dataLine === undefined) {
      continue;
    }
    const raw: unknown = JSON.parse(dataLine.slice('data: '.length));
    events.push(agentRunEventSchema.parse(raw));
  }
  return events;
}

describe('Agent HQ Orchestration HTTP & SSE endpoints', () => {
  let server: RunningTestServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  async function bootWithUsers(llmProvider?: LlmProviderPort) {
    const cfg = createTestConfig({
      jwtSecret: 'agent-hq-orch-http-test-secret-32b!',
      jwtIssuer: 'c3-agent-hq-orch-test',
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    server = await startTestServer({
      cfg,
      tokenManager,
      agentLlmProvider: llmProvider ?? new MockLlmProvider({ chunkDelayMs: 2, subAgentDelayMs: 5 }),
    });
    const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
    const bobToken = `Bearer ${(await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken}`;
    return { baseUrl: server.baseUrl, aliceToken, bobToken };
  }

  test('manages threads, streams handoffs & parallel Sub-Agents over SSE, hydrates on reconnect, and enforces Owner isolation', async () => {
    const { baseUrl, aliceToken, bobToken } = await bootWithUsers();

    // 1. Create thread.
    const createRes = await fetch(`${baseUrl}/api/v1/agent-threads`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Architecture Audit Mission' }),
    });
    expect(createRes.status).toBe(201);
    const thread = await parseJsonResponse(createRes, agentThreadResponseSchema);
    expect(thread.title).toBe('Architecture Audit Mission');

    // 2. List threads for Alice vs Bob (Owner isolation).
    const aliceListRes = await fetch(`${baseUrl}/api/v1/agent-threads`, {
      headers: { Authorization: aliceToken },
    });
    const aliceList = await parseJsonResponse(aliceListRes, agentThreadListResponseSchema);
    expect(aliceList.items.map((t) => t.id)).toEqual([thread.id]);

    const bobListRes = await fetch(`${baseUrl}/api/v1/agent-threads`, {
      headers: { Authorization: bobToken },
    });
    const bobList = await parseJsonResponse(bobListRes, agentThreadListResponseSchema);
    expect(bobList.items).toEqual([]);

    // Bob receives 404 on Alice's thread.
    const bobThreadRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}`, {
      headers: { Authorization: bobToken },
    });
    expect(bobThreadRes.status).toBe(404);

    // 3. Launch an orchestrated run with parallel Sub-Agents + handoff to @reviewer.
    const startRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@lead Run a parallel architecture audit and hand off for review sign-off',
        max_hops: 3,
        max_steps: 12,
      }),
    });
    expect(startRes.status).toBe(201);
    const started = await parseJsonResponse(startRes, startAgentRunResponseSchema);
    expect(started.owner_message.role).toBe('owner');

    // 4. Consume SSE stream to terminal event.
    const sseRes = await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/events`, {
      headers: { Authorization: aliceToken, Accept: 'text/event-stream' },
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const events = await consumeSseEvents(sseRes);
    expect(events.some((e) => e.type === 'run_started')).toBe(true);
    expect(events.some((e) => e.type === 'token_delta')).toBe(true);
    expect(events.some((e) => e.type === 'sub_agent_spawned')).toBe(true);
    expect(events.some((e) => e.type === 'sub_agent_updated')).toBe(true);
    expect(events.some((e) => e.type === 'handoff')).toBe(true);
    expect(events.at(-1)?.type).toBe('run_completed');

    // 5. Reconnect hydration via GET /api/v1/agent-runs/:runId and GET /api/v1/agent-threads/:threadId.
    const runRes = await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}`, {
      headers: { Authorization: aliceToken },
    });
    expect(runRes.status).toBe(200);
    const hydratedRun = await parseJsonResponse(runRes, agentRunDetailResponseSchema);
    expect(hydratedRun.run.status).toBe('completed');
    expect(hydratedRun.sub_agent_spans).toHaveLength(3);
    expect(hydratedRun.steps.some((s) => s.step_type === 'sub_agent_fanout')).toBe(true);
    expect(hydratedRun.steps.some((s) => s.step_type === 'handoff')).toBe(true);

    const threadDetailRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}`, {
      headers: { Authorization: aliceToken },
    });
    const threadDetail = await parseJsonResponse(threadDetailRes, agentThreadDetailResponseSchema);
    expect(threadDetail.messages.length).toBeGreaterThanOrEqual(3);
    expect(threadDetail.runs[0]?.id).toBe(started.run.id);

    // 6. Re-opening SSE stream on a completed run replays/terminates cleanly without hanging.
    const replayRes = await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/events`, {
      headers: { Authorization: aliceToken, Accept: 'text/event-stream' },
    });
    expect(replayRes.status).toBe(200);
    const replayed = await consumeSseEvents(replayRes);
    expect(replayed.at(-1)?.type).toBe('run_completed');

    // 7. Bob cannot hydrate, cancel, or stream Alice's run (404).
    expect(
      (
        await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}`, {
          headers: { Authorization: bobToken },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/events`, {
          headers: { Authorization: bobToken, Accept: 'text/event-stream' },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/cancel`, {
          method: 'POST',
          headers: { Authorization: bobToken },
        })
      ).status,
    ).toBe(404);

    // 8. Delete thread cleanly.
    const deleteRes = await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}`, {
      method: 'DELETE',
      headers: { Authorization: aliceToken },
    });
    expect(deleteRes.status).toBe(204);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}`, {
          headers: { Authorization: aliceToken },
        })
      ).status,
    ).toBe(404);
  });

  test('POST /cancel aborts an active run and emits run_cancelled over SSE', async () => {
    let signalRunning: (() => void) | undefined;
    const runningPromise = new Promise<void>((resolve) => {
      signalRunning = resolve;
    });

    const controllableProvider: LlmProviderPort = {
      async streamAgentTurn(req) {
        req.onTokenDelta('Starting long mission...');
        signalRunning?.();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 10_000);
          req.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        });
        return { text: 'unreachable', tokenCount: 1 };
      },
      async runSubAgentTask() {
        return { resultText: '', tokenCount: 0, metadata: {} };
      },
    };

    const { baseUrl, aliceToken } = await bootWithUsers(controllableProvider);

    const thread = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Cancel Mission' }),
      }),
      agentThreadResponseSchema,
    );

    const started = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '@lead run slow mission' }),
      }),
      startAgentRunResponseSchema,
    );

    await runningPromise;

    const ssePromise = fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/events`, {
      headers: { Authorization: aliceToken, Accept: 'text/event-stream' },
    }).then(consumeSseEvents);

    const cancelRes = await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/cancel`, {
      method: 'POST',
      headers: { Authorization: aliceToken },
    });
    expect(cancelRes.status).toBe(200);
    const cancelledRun = await parseJsonResponse(cancelRes, agentRunResponseSchema);
    expect(cancelledRun.status).toBe('cancelled');

    const events = await ssePromise;
    expect(events.at(-1)?.type).toBe('run_cancelled');
  });
});
