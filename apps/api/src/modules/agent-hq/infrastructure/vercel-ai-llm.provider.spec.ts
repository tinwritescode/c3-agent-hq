import { describe, expect, test } from 'bun:test';

import { parseOwnerId } from '../../note/domain/note.model';
import { type AgentRecord, normalizeAgentHandle, parseAgentId } from '../domain/agent-hq.model';
import { MockLlmProvider } from '../domain/mock-llm.provider';
import { SsrfBlockedError } from '../domain/ssrf-guard';

import { VercelAiLlmProvider } from './vercel-ai-llm.provider';

function makeAgent(): AgentRecord {
  const now = new Date();
  return {
    id: parseAgentId('11111111-1111-4111-8111-111111111111'),
    ownerId: parseOwnerId('demo'),
    handle: normalizeAgentHandle('lead'),
    name: 'Engineering Lead',
    role: 'Coordinates missions.',
    instructions: 'Be concise.',
    avatarKey: 'lead',
    deskSlot: 0,
    isSeeded: true,
    skillIds: [],
    skillHandles: [],
    connectorSlugs: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe('VercelAiLlmProvider', () => {
  test('delegates mock provider requests cleanly with zero network calls', async () => {
    const provider = new VercelAiLlmProvider(new MockLlmProvider({ chunkDelayMs: 0 }));
    const deltas: string[] = [];
    const agent = makeAgent();

    const result = await provider.streamAgentTurn({
      config: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
      agent,
      availableAgents: [agent],
      activeSkills: [],
      conversation: [{ role: 'user', content: '@lead summarize status' }],
      allowHandoff: false,
      allowSubAgents: false,
      hopCount: 0,
      stepCount: 1,
      visitedHandles: ['lead'],
      onTokenDelta: (d) => deltas.push(d),
    });

    expect(result.text).toContain('@lead');
    expect(deltas.join('')).toBe(result.text);
  });

  test('streams live openai_compatible responses via Vercel AI SDK against a loopback OpenAI-compatible server', async () => {
    const observedAuthHeaders: Array<string | null> = [];

    const fakeServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        observedAuthHeaders.push(req.headers.get('authorization'));
        const chunks = [
          `data: ${JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1_735_000_000,
            model: 'gpt-4o-mini',
            choices: [
              { index: 0, delta: { role: 'assistant', content: 'Hello ' }, finish_reason: null },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1_735_000_000,
            model: 'gpt-4o-mini',
            choices: [
              { index: 0, delta: { content: 'from OpenAI-compatible!' }, finish_reason: 'stop' },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1_735_000_000,
            model: 'gpt-4o-mini',
            choices: [],
            usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
          })}\n\n`,
          'data: [DONE]\n\n',
        ];
        return new Response(chunks.join(''), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    });

    try {
      const provider = new VercelAiLlmProvider(undefined, { allowLoopback: true });
      const agent = makeAgent();
      const deltas: string[] = [];

      const result = await provider.streamAgentTurn({
        config: {
          provider: 'openai_compatible',
          baseUrl: `http://127.0.0.1:${fakeServer.port}/v1`,
          model: 'gpt-4o-mini',
          apiKey: 'sk-byok-test-1234',
        },
        agent,
        availableAgents: [agent],
        activeSkills: [],
        conversation: [{ role: 'user', content: 'Say hello' }],
        allowHandoff: false,
        allowSubAgents: false,
        hopCount: 0,
        stepCount: 1,
        visitedHandles: ['lead'],
        onTokenDelta: (delta) => deltas.push(delta),
      });

      expect(observedAuthHeaders).toEqual(['Bearer sk-byok-test-1234']);
      expect(result.text).toBe('Hello from OpenAI-compatible!');
      expect(deltas.join('')).toBe('Hello from OpenAI-compatible!');
      expect(result.tokenCount).toBe(18);
    } finally {
      await fakeServer.stop(true);
    }
  });

  test('blocks SSRF targets on BYOK base_url including cloud metadata, RFC1918, and loopback in production mode', async () => {
    const prodProvider = new VercelAiLlmProvider(undefined, { allowLoopback: false });
    const agent = makeAgent();

    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1:8080/v1',
      'http://127.0.0.1:11434/v1',
      'http://[::1]:11434/v1',
    ]) {
      await expect(
        prodProvider.streamAgentTurn({
          config: {
            provider: 'openai_compatible',
            baseUrl: badUrl,
            model: 'gpt-4o-mini',
            apiKey: 'sk-test',
          },
          agent,
          availableAgents: [agent],
          activeSkills: [],
          conversation: [{ role: 'user', content: 'hi' }],
          allowHandoff: false,
          allowSubAgents: false,
          hopCount: 0,
          stepCount: 1,
          visitedHandles: ['lead'],
          onTokenDelta: () => {},
        }),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    }

    await expect(
      prodProvider.runSubAgentTask({
        config: {
          provider: 'openai_compatible',
          baseUrl: 'http://169.254.169.254/latest/meta-data',
          model: 'gpt-4o-mini',
          apiKey: 'sk-test',
        },
        parentAgent: agent,
        label: 'Worker',
        task: 'Check',
        contextSummary: 'Test',
        activeSkills: [],
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });
});
