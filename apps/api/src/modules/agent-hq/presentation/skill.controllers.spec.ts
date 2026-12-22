import { afterEach, describe, expect, test } from 'bun:test';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../../test/http-test-helper';
import { MockLlmProvider } from '../domain/mock-llm.provider';

import { agentListResponseSchema, agentResponseSchema } from './agent-hq.dto';
import {
  agentRunDetailResponseSchema,
  agentThreadResponseSchema,
  startAgentRunResponseSchema,
} from './agent-orchestration.dto';
import { skillListResponseSchema, skillResponseSchema } from './skill.dto';

const problemSchema = z.object({
  status: z.number(),
  detail: z.string(),
});

describe('Agent HQ SKILL.md Registry, Equipping, and /skill Invocation HTTP endpoints', () => {
  let server: RunningTestServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  async function bootWithUsers() {
    const cfg = createTestConfig({
      jwtSecret: 'agent-hq-skill-http-test-secret-32!',
      jwtIssuer: 'c3-agent-hq-skill-test',
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    server = await startTestServer({
      cfg,
      tokenManager,
      agentLlmProvider: new MockLlmProvider({ chunkDelayMs: 0, subAgentDelayMs: 5 }),
    });
    const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
    const bobToken = `Bearer ${(await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken}`;
    return { baseUrl: server.baseUrl, aliceToken, bobToken };
  }

  test('supports SKILL.md CRUD, validation 422, duplicate handle 409, Owner isolation 404, and starter Skill protection/reset', async () => {
    const { baseUrl, aliceToken, bobToken } = await bootWithUsers();

    // 1. Seeded starter Skills include canonical `skill_md` and `equipped_agent_ids`.
    const listRes = await fetch(`${baseUrl}/api/v1/skills`, {
      headers: { Authorization: aliceToken },
    });
    expect(listRes.status).toBe(200);
    const list = await parseJsonResponse(listRes, skillListResponseSchema);
    expect(list.items.map((s) => s.handle)).toEqual([
      'deep-research',
      'architecture-review',
      'note-synthesizer',
      'incident-triage',
    ]);
    const archSkill = list.items.find((s) => s.handle === 'architecture-review');
    expect(archSkill).toBeDefined();
    expect(archSkill?.is_starter).toBe(true);
    expect(archSkill?.skill_md).toContain('handle: architecture-review');
    expect(archSkill?.equipped_agent_ids.length).toBeGreaterThanOrEqual(1);

    // 2. Invalid SKILL.md frontmatter returns RFC 9457 422.
    const badMdRes = await fetch(`${baseUrl}/api/v1/skills`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skill_md: '---\nhandle: INVALID HANDLE!\nname: Bad\ndescription: Bad\n---\n\n# Body',
      }),
    });
    expect(badMdRes.status).toBe(422);
    const badProblem = await parseJsonResponse(badMdRes, problemSchema);
    expect(badProblem.detail.length).toBeGreaterThan(0);

    // 3. Create custom Skill from raw SKILL.md document.
    const createRes = await fetch(`${baseUrl}/api/v1/skills`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skill_md: [
          '---',
          'handle: release-checklist',
          'name: Release Checklist',
          'description: Verify forward-only migrations and contract parity before shipping.',
          'allowedConnectors: [c3-workspace, ops-mcp]',
          'allowedTools: [list_notes, get_note, get_service_status]',
          '---',
          '',
          '# Release Checklist',
          '',
          '1. Confirm migration guard passes.',
          '2. Verify OpenAPI contract drift is zero.',
        ].join('\n'),
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await parseJsonResponse(createRes, skillResponseSchema);
    expect(created.handle).toBe('release-checklist');
    expect(created.is_starter).toBe(false);
    expect(created.allowed_connectors).toEqual(['c3-workspace', 'ops-mcp']);
    expect(created.allowed_tools).toEqual(['list_notes', 'get_note', 'get_service_status']);
    expect(created.skill_md).toContain('handle: release-checklist');
    expect(created.equipped_agent_ids).toEqual([]);

    // 4. Duplicate handle for Alice -> 409 Conflict; Bob can create the same handle in his own Owner scope.
    const dupRes = await fetch(`${baseUrl}/api/v1/skills`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'release-checklist',
        name: 'Duplicate',
        description: 'Duplicate handle check',
        instructions: '# Duplicate',
      }),
    });
    expect(dupRes.status).toBe(409);

    const bobCreateRes = await fetch(`${baseUrl}/api/v1/skills`, {
      method: 'POST',
      headers: { Authorization: bobToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'release-checklist',
        name: 'Bob Release Checklist',
        description: 'Bob scoped skill',
        instructions: '# Bob Release Checklist\n\nCheck staging.',
      }),
    });
    expect(bobCreateRes.status).toBe(201);

    // 5. Bob cannot read, update, reset, or delete Alice's Skill (404).
    expect(
      (
        await fetch(`${baseUrl}/api/v1/skills/${created.id}`, {
          headers: { Authorization: bobToken },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/skills/${created.id}`, {
          method: 'PATCH',
          headers: { Authorization: bobToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Hijacked' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/skills/${created.id}`, {
          method: 'DELETE',
          headers: { Authorization: bobToken },
        })
      ).status,
    ).toBe(404);

    // 6. Starter Skill cannot be deleted (409), can be edited, and can be reset to defaults!
    const deleteStarterRes = await fetch(`${baseUrl}/api/v1/skills/${archSkill?.id ?? ''}`, {
      method: 'DELETE',
      headers: { Authorization: aliceToken },
    });
    expect(deleteStarterRes.status).toBe(409);

    const editStarterRes = await fetch(`${baseUrl}/api/v1/skills/${archSkill?.id ?? ''}`, {
      method: 'PATCH',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Custom Edited Architecture Review',
        allowed_tools: ['list_notes'],
      }),
    });
    expect(editStarterRes.status).toBe(200);
    const editedStarter = await parseJsonResponse(editStarterRes, skillResponseSchema);
    expect(editedStarter.name).toBe('Custom Edited Architecture Review');
    expect(editedStarter.allowed_tools).toEqual(['list_notes']);

    const resetStarterRes = await fetch(`${baseUrl}/api/v1/skills/${archSkill?.id ?? ''}/reset`, {
      method: 'POST',
      headers: { Authorization: aliceToken },
    });
    expect(resetStarterRes.status).toBe(200);
    const restoredStarter = await parseJsonResponse(resetStarterRes, skillResponseSchema);
    expect(restoredStarter.name).toBe('Architecture & Code Review');
    expect(restoredStarter.allowed_tools).toEqual([
      'notes_list',
      'notes_get',
      'inspect_incident_logs',
    ]);

    // 7. Edit & delete custom Skill cleanly.
    const patchCustomRes = await fetch(`${baseUrl}/api/v1/skills/${created.id}`, {
      method: 'PATCH',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ship Readiness Checklist',
        allowed_tools: ['list_notes', 'get_note'],
      }),
    });
    expect(patchCustomRes.status).toBe(200);
    const patchedCustom = await parseJsonResponse(patchCustomRes, skillResponseSchema);
    expect(patchedCustom.name).toBe('Ship Readiness Checklist');
    expect(patchedCustom.allowed_tools).toEqual(['list_notes', 'get_note']);

    const deleteCustomRes = await fetch(`${baseUrl}/api/v1/skills/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: aliceToken },
    });
    expect(deleteCustomRes.status).toBe(204);
  });

  test('equips/unequips Skills persistently on Agents and invokes /skill-handle in Mission Chat runs', async () => {
    const { baseUrl, aliceToken } = await bootWithUsers();

    // Create a custom Skill.
    const customSkill = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/skills`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: 'api-contract-audit',
          name: 'API Contract Audit',
          description: 'Audits OpenAPI 3.1 fidelity and RFC 9457 error responses.',
          instructions:
            '# API Contract Audit\n\n1. Check every @TsExtension route has OpenAPI coverage.',
          allowed_connectors: ['c3-workspace'],
          allowed_tools: ['list_notes', 'get_note'],
        }),
      }),
      skillResponseSchema,
    );

    const agents = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agents`, { headers: { Authorization: aliceToken } }),
      agentListResponseSchema,
    );
    const builder = agents.items.find((a) => a.handle === 'builder');
    expect(builder).toBeDefined();
    const builderId = builder?.id ?? '';

    // 1. Equip via POST /api/v1/agents/:agentId/skills/:skillId.
    const equipRes = await fetch(`${baseUrl}/api/v1/agents/${builderId}/skills/${customSkill.id}`, {
      method: 'POST',
      headers: { Authorization: aliceToken },
    });
    expect(equipRes.status).toBe(200);
    const equippedBuilder = await parseJsonResponse(equipRes, agentResponseSchema);
    expect(equippedBuilder.skill_handles).toContain('api-contract-audit');
    expect(equippedBuilder.skill_ids).toContain(customSkill.id);

    // Verify Skill reflects equipped_agent_ids.
    const hydratedSkill = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/skills/${customSkill.id}`, {
        headers: { Authorization: aliceToken },
      }),
      skillResponseSchema,
    );
    expect(hydratedSkill.equipped_agent_ids).toContain(builderId);

    // 2. Update via PUT /api/v1/agents/:agentId/skills and PATCH /api/v1/agents/:agentId.
    const putSkillsRes = await fetch(`${baseUrl}/api/v1/agents/${builderId}/skills`, {
      method: 'PUT',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ids: [customSkill.id] }),
    });
    expect(putSkillsRes.status).toBe(200);
    const replacedBuilder = await parseJsonResponse(putSkillsRes, agentResponseSchema);
    expect(replacedBuilder.skill_handles).toEqual(['api-contract-audit']);

    // 3. Start a run targeting @builder with an on-demand `/architecture-review` invocation!
    const thread = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Skill Invocation Test' }),
      }),
      agentThreadResponseSchema,
    );

    const started = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-threads/${thread.id}/runs`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '/architecture-review @builder inspect the contract checklist',
        }),
      }),
      startAgentRunResponseSchema,
    );
    expect(started.run.active_skill_handles).toEqual(['architecture-review']);
    expect(started.owner_message.metadata['skills']).toEqual(['architecture-review']);

    // Consume SSE to completion.
    const sseRes = await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}/events`, {
      headers: { Authorization: aliceToken, Accept: 'text/event-stream' },
    });
    await sseRes.text();

    const runDetail = await parseJsonResponse(
      await fetch(`${baseUrl}/api/v1/agent-runs/${started.run.id}`, {
        headers: { Authorization: aliceToken },
      }),
      agentRunDetailResponseSchema,
    );
    expect(runDetail.run.status).toBe('completed');
    expect(runDetail.run.active_skill_handles).toEqual(['architecture-review']);

    const agentMsg = runDetail.messages.find((m) => m.role === 'agent');
    expect(agentMsg).toBeDefined();
    expect(agentMsg?.content).toContain('/architecture-review');
    expect(agentMsg?.content).toContain('/api-contract-audit');
    expect(agentMsg?.metadata['active_skills']).toContain('architecture-review');
    expect(agentMsg?.metadata['active_skills']).toContain('api-contract-audit');

    const turnStep = runDetail.steps.find((s) => s.step_type === 'agent_turn');
    expect(turnStep?.input['skills']).toContain('architecture-review');
    expect(turnStep?.input['skills']).toContain('api-contract-audit');

    // 4. Unequip via DELETE /api/v1/agents/:agentId/skills/:skillId and verify PATCH skill_ids.
    const unequipRes = await fetch(
      `${baseUrl}/api/v1/agents/${builderId}/skills/${customSkill.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: aliceToken },
      },
    );
    expect(unequipRes.status).toBe(200);
    const unequipped = await parseJsonResponse(unequipRes, agentResponseSchema);
    expect(unequipped.skill_handles).toEqual([]);

    const patchSkillIdsRes = await fetch(`${baseUrl}/api/v1/agents/${builderId}`, {
      method: 'PATCH',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ids: [customSkill.id] }),
    });
    expect(patchSkillIdsRes.status).toBe(200);
    const reEquipped = await parseJsonResponse(patchSkillIdsRes, agentResponseSchema);
    expect(reEquipped.skill_handles).toEqual(['api-contract-audit']);
  });
});
