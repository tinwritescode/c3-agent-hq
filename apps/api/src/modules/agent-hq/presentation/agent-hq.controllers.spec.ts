import { afterEach, describe, expect, test } from 'bun:test';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../../test/http-test-helper';

import {
  agentListResponseSchema,
  agentResponseSchema,
  connectorListResponseSchema,
  ownerLlmSettingsResponseSchema,
  skillListResponseSchema,
} from './agent-hq.dto';

const problemSchema = z.object({
  status: z.number(),
  detail: z.string(),
});

describe('Agent HQ HTTP endpoints', () => {
  let server: RunningTestServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  async function bootWithUsers() {
    const cfg = createTestConfig({
      jwtSecret: 'agent-hq-http-test-secret-32bytes!',
      jwtIssuer: 'c3-agent-hq-test',
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    server = await startTestServer({ cfg, tokenManager });
    const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
    const bobToken = `Bearer ${(await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken}`;
    return { baseUrl: server.baseUrl, aliceToken, bobToken };
  }

  test('idempotently seeds 4 specialist Agents, 4 starter Skills, and 3 built-in Connectors with strict Owner isolation', async () => {
    const { baseUrl, aliceToken, bobToken } = await bootWithUsers();

    // Unauthenticated requests are rejected with 401.
    const unauth = await fetch(`${baseUrl}/api/v1/agents`);
    expect(unauth.status).toBe(401);

    const agentsRes = await fetch(`${baseUrl}/api/v1/agents`, {
      headers: { Authorization: aliceToken },
    });
    expect(agentsRes.status).toBe(200);
    const agents = await parseJsonResponse(agentsRes, agentListResponseSchema);
    expect(agents.items.map((a) => a.handle)).toEqual([
      'lead',
      'researcher',
      'builder',
      'reviewer',
    ]);
    expect(agents.items[0]?.skill_handles).toEqual(['architecture-review', 'incident-triage']);
    expect(agents.items[0]?.connector_slugs).toEqual([
      'c3-workspace',
      'incident-webhook',
      'ops-mcp',
    ]);

    const skillsRes = await fetch(`${baseUrl}/api/v1/skills`, {
      headers: { Authorization: aliceToken },
    });
    expect(skillsRes.status).toBe(200);
    const skills = await parseJsonResponse(skillsRes, skillListResponseSchema);
    expect(skills.items.map((s) => s.handle)).toEqual([
      'deep-research',
      'architecture-review',
      'note-synthesizer',
      'incident-triage',
    ]);

    const connectorsRes = await fetch(`${baseUrl}/api/v1/connectors`, {
      headers: { Authorization: aliceToken },
    });
    expect(connectorsRes.status).toBe(200);
    const connectors = await parseJsonResponse(connectorsRes, connectorListResponseSchema);
    expect(connectors.items.map((c) => c.slug)).toEqual([
      'c3-workspace',
      'ops-mcp',
      'incident-webhook',
    ]);
    expect(connectors.items[0]?.approval_policy).toBe('require_approval');
    expect(connectors.items[1]?.approval_policy).toBe('require_approval');
    expect(connectors.items[2]?.approval_policy).toBe('require_approval');
    expect(connectors.items[0]?.header_keys).toEqual([]);

    // Alice creates a custom Agent; Bob cannot see, update, or delete it, and Bob can reuse the same handle.
    const createRes = await fetch(`${baseUrl}/api/v1/agents`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: '@ops-bot',
        name: 'Ops Specialist',
        role: 'Monitors service latency and incidents.',
        instructions: 'Check service health first.',
        avatar_key: 'operator',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await parseJsonResponse(createRes, agentResponseSchema);
    expect(created.handle).toBe('ops-bot');
    expect(created.is_seeded).toBe(false);

    // Duplicate handle for Alice -> 409 Conflict.
    const dupRes = await fetch(`${baseUrl}/api/v1/agents`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'ops-bot',
        name: 'Duplicate',
        role: 'Duplicate handle',
      }),
    });
    expect(dupRes.status).toBe(409);
    const dupProblem = await parseJsonResponse(dupRes, problemSchema);
    expect(dupProblem.detail).toContain('@ops-bot');

    // Bob cannot patch or delete Alice's Agent (404).
    const bobPatch = await fetch(`${baseUrl}/api/v1/agents/${created.id}`, {
      method: 'PATCH',
      headers: { Authorization: bobToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect(bobPatch.status).toBe(404);

    const bobDelete = await fetch(`${baseUrl}/api/v1/agents/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: bobToken },
    });
    expect(bobDelete.status).toBe(404);

    // Bob can create his own @ops-bot without conflicting with Alice.
    const bobCreate = await fetch(`${baseUrl}/api/v1/agents`, {
      method: 'POST',
      headers: { Authorization: bobToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'ops-bot',
        name: 'Bob Ops',
        role: 'Bob scoped agent',
      }),
    });
    expect(bobCreate.status).toBe(201);

    // Alice updates and deletes her custom Agent.
    const patchRes = await fetch(`${baseUrl}/api/v1/agents/${created.id}`, {
      method: 'PATCH',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Principal Ops Specialist', avatar_key: 'architect' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = await parseJsonResponse(patchRes, agentResponseSchema);
    expect(patched.name).toBe('Principal Ops Specialist');
    expect(patched.avatar_key).toBe('architect');

    const deleteRes = await fetch(`${baseUrl}/api/v1/agents/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: aliceToken },
    });
    expect(deleteRes.status).toBe(204);
  });

  test('encrypts BYOK LLM API keys, preserves them across metadata updates, clears on demand, and never leaks plaintext', async () => {
    const { baseUrl, aliceToken, bobToken } = await bootWithUsers();

    // Default settings start in mock mode without an API key.
    const initialRes = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
      headers: { Authorization: aliceToken },
    });
    expect(initialRes.status).toBe(200);
    const initial = await parseJsonResponse(initialRes, ownerLlmSettingsResponseSchema);
    expect(initial.provider).toBe('mock');
    expect(initial.has_api_key).toBe(false);
    expect(initial.masked_api_key).toBeNull();

    // Save OpenAI-compatible settings with a BYOK key.
    const secretKey = 'sk-live-super-secret-value-7890';
    const putRes = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
      method: 'PUT',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai_compatible',
        base_url: 'https://api.openai.com/v1/',
        model: 'gpt-4.1-mini',
        api_key: secretKey,
      }),
    });
    expect(putRes.status).toBe(200);
    const rawPutText = await putRes.clone().text();
    expect(rawPutText).not.toContain(secretKey);
    const updated = await parseJsonResponse(putRes, ownerLlmSettingsResponseSchema);
    expect(updated.provider).toBe('openai_compatible');
    expect(updated.base_url).toBe('https://api.openai.com/v1');
    expect(updated.model).toBe('gpt-4.1-mini');
    expect(updated.has_api_key).toBe(true);
    expect(updated.masked_api_key).toBe('••••7890');

    // Updating model without supplying api_key preserves the encrypted key.
    const preserveRes = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
      method: 'PUT',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai_compatible',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4o',
      }),
    });
    expect(preserveRes.status).toBe(200);
    const preserved = await parseJsonResponse(preserveRes, ownerLlmSettingsResponseSchema);
    expect(preserved.model).toBe('gpt-4o');
    expect(preserved.has_api_key).toBe(true);
    expect(preserved.masked_api_key).toBe('••••7890');

    // Bob's LLM settings remain isolated in default mock mode.
    const bobRes = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
      headers: { Authorization: bobToken },
    });
    expect(bobRes.status).toBe(200);
    const bobSettings = await parseJsonResponse(bobRes, ownerLlmSettingsResponseSchema);
    expect(bobSettings.provider).toBe('mock');
    expect(bobSettings.has_api_key).toBe(false);

    // Clearing the API key removes it.
    const clearRes = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
      method: 'PUT',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'mock',
        base_url: '',
        model: 'gpt-4o-mini',
        clear_api_key: true,
      }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = await parseJsonResponse(clearRes, ownerLlmSettingsResponseSchema);
    expect(cleared.provider).toBe('mock');
    expect(cleared.has_api_key).toBe(false);
    expect(cleared.masked_api_key).toBeNull();
  });

  test('rejects SSRF targets on BYOK LLM base_url with 422 and blocks loopback in production', async () => {
    const { baseUrl, aliceToken } = await bootWithUsers();

    // Cloud metadata and RFC1918 private networks are rejected even in development mode.
    for (const blockedUrl of [
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1:8080/v1',
      'http://192.168.1.50:11434/v1',
      'http://metadata.google.internal/computeMetadata/v1',
    ]) {
      const res = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
        method: 'PUT',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          base_url: blockedUrl,
          model: 'gpt-4o-mini',
        }),
      });
      expect(res.status).toBe(422);
      const problem = await parseJsonResponse(res, problemSchema);
      expect(problem.detail).toContain('SSRF');
    }

    // Loopback (e.g. local Ollama) is allowed in non-production development mode.
    const devLoopbackRes = await fetch(`${baseUrl}/api/v1/agent-settings/llm`, {
      method: 'PUT',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai_compatible',
        base_url: 'http://127.0.0.1:11434/v1',
        model: 'llama3.2',
      }),
    });
    expect(devLoopbackRes.status).toBe(200);

    // In production mode, loopback base_url is also blocked!
    await server?.close();
    const prodCfg = createTestConfig({
      appEnv: 'production',
      jwtSecret: 'prod-agent-hq-jwt-secret-32-bytes!',
      agentEncryptionKey: 'prod-agent-hq-enc-secret-32-bytes!',
    });
    const prodTokenManager = new LocalTokenManager({
      secret: prodCfg.jwtSecret,
      issuer: prodCfg.jwtIssuer,
      ttlMs: prodCfg.jwtTtlMs,
    });
    server = await startTestServer({ cfg: prodCfg, tokenManager: prodTokenManager });
    const prodToken = `Bearer ${(await prodTokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;

    const prodLoopbackRes = await fetch(`${server.baseUrl}/api/v1/agent-settings/llm`, {
      method: 'PUT',
      headers: { Authorization: prodToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai_compatible',
        base_url: 'http://127.0.0.1:11434/v1',
        model: 'llama3.2',
      }),
    });
    expect(prodLoopbackRes.status).toBe(422);
    const prodProblem = await parseJsonResponse(prodLoopbackRes, problemSchema);
    expect(prodProblem.detail).toContain('SSRF');
  });
});
