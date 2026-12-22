import { describe, expect, test } from 'bun:test';

import { createSilentLogger } from '../../../platform/logger/logger';
import { parseOwnerId } from '../../note/domain/note.model';

import { InMemoryAgentHqRepository } from './agent-hq.repository';
import { type AgentRunEvent, parseAgentThreadId } from './agent-orchestration.model';
import { AgentOrchestrationService } from './agent-orchestration.service';
import { InMemoryAgentRunEventBus } from './agent-run-event.bus';
import type { LlmProviderPort } from './llm-provider.port';
import { detectImplicitHandoff, parseAgentMentions, parseSkillInvocations } from './mention-parser';
import { MockLlmProvider } from './mock-llm.provider';
import { SecretVault } from './secret-vault';

function createHarness(llmProvider?: LlmProviderPort) {
  const repo = new InMemoryAgentHqRepository();
  const vault = new SecretVault('unit-test-encryption-key-32-bytes!');
  const eventBus = new InMemoryAgentRunEventBus();
  const service = new AgentOrchestrationService({
    repo,
    vault,
    defaultLlm: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
    llmProvider: llmProvider ?? new MockLlmProvider({ chunkDelayMs: 0, subAgentDelayMs: 5 }),
    eventBus,
    log: createSilentLogger(),
  });
  return { repo, vault, eventBus, service };
}

describe('mention-parser', () => {
  test('extracts unique @agent mentions while ignoring email addresses', () => {
    expect(
      parseAgentMentions(
        'Hi @Lead, check with @researcher and user@example.com then @builder and @lead',
      ),
    ).toEqual(['lead', 'researcher', 'builder']);
  });

  test('extracts unique /skill invocations while ignoring URL paths', () => {
    expect(
      parseSkillInvocations(
        'Run /deep-research and https://example.com/not-a-skill then (/architecture-review) /deep-research',
      ),
    ).toEqual(['deep-research', 'architecture-review']);
  });

  test('detects implicit Agent-to-Agent handoff mentions', () => {
    const available = new Set(['lead', 'researcher', 'builder', 'reviewer']);
    expect(
      detectImplicitHandoff(
        'Findings complete. Handing off to @builder to draft the checklist.',
        'researcher',
        available,
      ),
    ).toBe('builder');
    expect(
      detectImplicitHandoff('All done by @researcher.', 'researcher', available),
    ).toBeUndefined();
  });
});

describe('AgentOrchestrationService', () => {
  const alice = parseOwnerId('alice');

  test('routes Owner message via @mention and records Agent-to-Agent handoffs', async () => {
    const { service, eventBus } = createHarness();
    const thread = await service.createThread({ ownerId: alice, title: '' });

    const { run } = await service.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: '@lead research telemetry and build a concise rollout plan /deep-research',
    });

    await service.waitForRun(run.id);

    const detail = await service.getRunDetail({ ownerId: alice, runId: run.id });
    expect(detail.run.status).toBe('completed');
    expect(detail.run.hopCount).toBeGreaterThanOrEqual(2);
    expect(detail.run.activeSkillHandles).toEqual(['deep-research']);

    const handoffSteps = detail.steps.filter((s) => s.stepType === 'handoff');
    expect(handoffSteps.length).toBeGreaterThanOrEqual(2);
    expect(handoffSteps[0]?.agentHandle).toBe('lead');
    expect(handoffSteps[0]?.targetAgentHandle).toBe('researcher');

    const events = eventBus.getBufferedEvents(alice, run.id);
    expect(events.some((e) => e.type === 'run_started')).toBe(true);
    expect(events.some((e) => e.type === 'handoff')).toBe(true);
    expect(events.some((e) => e.type === 'token_delta')).toBe(true);
    expect(events.at(-1)?.type).toBe('run_completed');

    // Thread title auto-populated from first Owner message.
    const threadDetail = await service.getThreadDetail({ ownerId: alice, threadId: thread.id });
    expect(threadDetail.thread.title).toContain('@lead research telemetry');
  });

  test('spawns parallel isolated Sub-Agents concurrently and rolls results into parent synthesis', async () => {
    const { service, eventBus } = createHarness();
    const thread = await service.createThread({ ownerId: alice, title: 'Parallel Audit' });

    const { run } = await service.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: '@lead Run a parallel architecture audit with sub-agents and review sign-off',
    });

    await service.waitForRun(run.id);

    const detail = await service.getRunDetail({ ownerId: alice, runId: run.id });
    expect(detail.run.status).toBe('completed');
    expect(detail.subAgentSpans).toHaveLength(3);
    for (const span of detail.subAgentSpans) {
      expect(span.status).toBe('completed');
      expect(span.parentAgentHandle).toBe('lead');
      expect(span.resultText.length).toBeGreaterThan(10);
      expect(span.startedAt).not.toBeNull();
      expect(span.completedAt).not.toBeNull();
    }

    const fanoutStep = detail.steps.find((s) => s.stepType === 'sub_agent_fanout');
    expect(fanoutStep).toBeDefined();
    expect(fanoutStep?.toolName).toBe('spawn_subagents');

    const events = eventBus.getBufferedEvents(alice, run.id);
    expect(events.filter((e) => e.type === 'sub_agent_spawned')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'sub_agent_updated').length).toBeGreaterThanOrEqual(6);
  });

  test('enforces max hop depth guardrail cleanly without hanging', async () => {
    const { service, eventBus } = createHarness();
    const thread = await service.createThread({ ownerId: alice, title: 'Max Hops' });

    const { run } = await service.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: '@lead chain all agents through the full pipeline',
      maxHops: 1,
    });

    await service.waitForRun(run.id);

    const detail = await service.getRunDetail({ ownerId: alice, runId: run.id });
    expect(detail.run.status).toBe('failed');
    expect(detail.run.hopCount).toBe(1);
    expect(detail.run.errorMessage).toContain('max hop depth (1)');
    expect(detail.steps.some((s) => s.stepType === 'guardrail')).toBe(true);

    const terminal = eventBus.getBufferedEvents(alice, run.id).at(-1);
    expect(terminal?.type).toBe('run_failed');
    if (terminal?.type === 'run_failed') {
      expect(terminal.guardrail_triggered).toBe(true);
    }
  });

  test('enforces max steps guardrail cleanly without hanging', async () => {
    const { service, eventBus } = createHarness();
    const thread = await service.createThread({ ownerId: alice, title: 'Max Steps' });

    const { run } = await service.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: '@lead chain all agents through the full pipeline',
      maxSteps: 1,
    });

    await service.waitForRun(run.id);

    const detail = await service.getRunDetail({ ownerId: alice, runId: run.id });
    expect(detail.run.status).toBe('failed');
    expect(detail.run.stepCount).toBe(1);
    expect(detail.run.errorMessage).toContain('max steps (1)');

    const terminal = eventBus.getBufferedEvents(alice, run.id).at(-1);
    expect(terminal?.type).toBe('run_failed');
    if (terminal?.type === 'run_failed') {
      expect(terminal.guardrail_triggered).toBe(true);
    }
  });

  test('detects Agent Handoff ping-pong cycle and halts deterministically', async () => {
    const { service, eventBus } = createHarness();
    const thread = await service.createThread({ ownerId: alice, title: 'Cycle Guard' });

    const { run } = await service.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: '@lead trigger ping-pong bounce loop with @researcher',
      maxHops: 5,
    });

    await service.waitForRun(run.id);

    const detail = await service.getRunDetail({ ownerId: alice, runId: run.id });
    expect(detail.run.status).toBe('failed');
    expect(detail.run.errorMessage).toContain('cycle detected');
    expect(detail.run.errorMessage).toContain('@lead -> @researcher -> @lead');

    const terminal = eventBus.getBufferedEvents(alice, run.id).at(-1);
    expect(terminal?.type).toBe('run_failed');
    if (terminal?.type === 'run_failed') {
      expect(terminal.guardrail_triggered).toBe(true);
    }
  });

  test('cooperatively cancels an in-flight run and emits run_cancelled without hanging', async () => {
    let releaseStarted: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      releaseStarted = resolve;
    });

    const slowProvider: LlmProviderPort = {
      async streamAgentTurn(req) {
        req.onTokenDelta('Working...');
        releaseStarted?.();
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
        return { text: 'Never reached', tokenCount: 5 };
      },
      async runSubAgentTask() {
        return { resultText: '', tokenCount: 0, metadata: {} };
      },
    };

    const { service, eventBus } = createHarness(slowProvider);
    const thread = await service.createThread({ ownerId: alice, title: 'Cancel Run' });

    const received: AgentRunEvent[] = [];
    const { run } = await service.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: '@lead run long task',
    });

    eventBus.subscribe(alice, run.id, {
      onEvent: (event) => received.push(event),
    });

    await startedPromise;
    const cancelled = await service.cancelRun({
      ownerId: alice,
      runId: run.id,
      reason: 'Operator clicked Stop',
    });

    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.errorMessage).toBe('Operator clicked Stop');

    const buffered = eventBus.getBufferedEvents(alice, run.id);
    const terminal = buffered.at(-1);
    expect(terminal?.type).toBe('run_cancelled');
    expect(received.some((e) => e.type === 'run_cancelled')).toBe(true);
  });

  test('rejects unknown threadId cleanly', async () => {
    const { service } = createHarness();
    await expect(
      service.getThreadDetail({
        ownerId: alice,
        threadId: parseAgentThreadId('00000000-0000-4000-8000-000000000000'),
      }),
    ).rejects.toThrow('agent thread not found');
  });
});
