import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { z } from 'zod';

import { runMigrations } from '../../../platform/database/migrator';
import { PrismaService } from '../../../platform/database/prisma.service';
import { createSilentLogger } from '../../../platform/logger/logger';
import { MemoryAttachmentRepository } from '../../attachment/domain/attachment.repository';
import { AttachmentService } from '../../attachment/domain/attachment.service';
import { MemoryObjectStorage } from '../../attachment/domain/object-storage.port';
import { parseOwnerId } from '../../note/domain/note.model';
import { MemoryNoteRepository } from '../../note/domain/note.repository';
import { NoteService } from '../../note/domain/note.service';
import {
  AgentHandleConflictError,
  AgentNotFoundError,
  BuiltinConnectorProtectedError,
  ConnectorNotFoundError,
  ConnectorSlugConflictError,
  SkillHandleConflictError,
  SkillNotFoundError,
  StarterSkillProtectedError,
  ToolApprovalNotFoundError,
} from '../domain/agent-hq.model';
import { AgentHqService } from '../domain/agent-hq.service';
import {
  AgentRunNotFoundError,
  AgentThreadNotFoundError,
  parseToolApprovalId,
} from '../domain/agent-orchestration.model';
import { AgentOrchestrationService } from '../domain/agent-orchestration.service';
import { InMemoryAgentRunEventBus } from '../domain/agent-run-event.bus';
import { CompositeConnectorRuntime, ConnectorService } from '../domain/connector-runtime.port';
import { MockLlmProvider } from '../domain/mock-llm.provider';
import { SecretVault } from '../domain/secret-vault';

import { C3WorkspaceConnectorAdapter } from './c3-workspace-connector.adapter';
import { HttpWebhookConnectorAdapter } from './http-webhook-connector.adapter';
import { LoopbackMcpServer } from './loopback-mcp.server';
import { McpConnectorAdapter } from './mcp-connector.adapter';
import { PrismaAgentHqRepository } from './prisma-agent-hq.repository';

describe('PrismaAgentHqRepository PostgreSQL integration', () => {
  test('idempotent concurrent seeding, Owner isolation, Agent CRUD, and encrypted secret persistence', async () => {
    const dbUrl = process.env['TEST_DATABASE_URL'];
    if (!dbUrl) {
      return;
    }

    const prisma = new PrismaService({
      databaseUrl: dbUrl,
      dbMaxConns: 5,
      dbMinConns: 0,
      dbMaxConnLifetimeMs: 5 * 60 * 1000,
      dbMaxConnIdleTimeMs: 60 * 1000,
      dbConnectTimeoutMs: 5_000,
    });
    await prisma.connect();

    const suffix = randomUUID().slice(0, 8);
    const alice = parseOwnerId(`agent-hq-alice-${suffix}`);
    const bob = parseOwnerId(`agent-hq-bob-${suffix}`);

    try {
      const migrationsDir = resolve(process.cwd(), 'prisma', 'migrations');
      await runMigrations({ pool: prisma.pool, migrationsDir });

      const repo = new PrismaAgentHqRepository(prisma);
      const vault = new SecretVault('pg-integration-master-key-32bytes');
      const service = new AgentHqService({
        repo,
        vault,
        defaultLlm: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
        log: createSilentLogger(),
      });

      // 1. Concurrent first reads idempotently seed exactly 4 Agents, 4 Skills, 3 Connectors.
      const [listA, listB] = await Promise.all([
        service.listAgents({ ownerId: alice }),
        service.listAgents({ ownerId: alice }),
      ]);
      expect(listA.map((a) => String(a.handle))).toEqual([
        'lead',
        'researcher',
        'builder',
        'reviewer',
      ]);
      expect(listB.map((a) => String(a.handle))).toEqual([
        'lead',
        'researcher',
        'builder',
        'reviewer',
      ]);
      expect(listA[0]?.skillHandles).toEqual(['architecture-review', 'incident-triage']);
      expect(listA[0]?.connectorSlugs).toEqual(['c3-workspace', 'incident-webhook', 'ops-mcp']);

      const skills = await service.listSkills({ ownerId: alice });
      expect(skills).toHaveLength(4);
      const connectors = await repo.listConnectors({ ownerId: alice });
      expect(connectors).toHaveLength(3);

      // 2. Agent CRUD + duplicate handle conflict + strict Owner isolation.
      const created = await service.createAgent({
        ownerId: alice,
        handle: 'pg-analyst',
        name: 'PG Analyst',
        role: 'Queries PostgreSQL safely.',
        instructions: 'Always scope by owner_id.',
        avatarKey: 'architect',
      });
      expect(String(created.handle)).toBe('pg-analyst');
      expect(created.deskSlot).toBe(4);

      await expect(
        service.createAgent({
          ownerId: alice,
          handle: 'pg-analyst',
          name: 'Dup',
          role: 'Dup',
        }),
      ).rejects.toBeInstanceOf(AgentHandleConflictError);

      // Bob cannot read, update, or delete Alice's Agent.
      await expect(repo.getAgentById({ ownerId: bob, agentId: created.id })).rejects.toBeInstanceOf(
        AgentNotFoundError,
      );
      await expect(
        service.deleteAgent({ ownerId: bob, agentId: created.id }),
      ).rejects.toBeInstanceOf(AgentNotFoundError);

      // Bob can use the same handle in his own Owner scope.
      const bobAgent = await service.createAgent({
        ownerId: bob,
        handle: 'pg-analyst',
        name: 'Bob PG Analyst',
        role: 'Bob scoped',
      });
      expect(bobAgent.ownerId).toBe(bob);

      const updated = await service.updateAgent({
        ownerId: alice,
        agentId: created.id,
        name: 'Senior PG Analyst',
      });
      expect(updated.name).toBe('Senior PG Analyst');

      // 3. Encrypted BYOK API key persistence: DB stores ciphertext, never plaintext.
      const plaintextKey = 'sk-pg-secret-token-4321';
      const savedLlm = await service.updateOwnerLlmSettings({
        ownerId: alice,
        provider: 'openai_compatible',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: plaintextKey,
      });
      expect(savedLlm.hasApiKey).toBe(true);
      expect(savedLlm.maskedApiKey).toBe('••••4321');

      const rawDbRow = await prisma.pool.query<{ encrypted_api_key: string | null }>(
        `SELECT encrypted_api_key FROM owner_llm_settings WHERE owner_id = $1`,
        [alice],
      );
      const storedCiphertext = rawDbRow.rows[0]?.encrypted_api_key ?? '';
      expect(storedCiphertext).toStartWith('v1:');
      expect(storedCiphertext).not.toContain(plaintextKey);
      expect(vault.decrypt(storedCiphertext, alice)).toBe(plaintextKey);

      // 4. Encrypted connector headers only expose header keys, never values.
      const c3Connector = connectors[0];
      expect(c3Connector).toBeDefined();
      if (c3Connector) {
        const encryptedHeaders = vault.encrypt(
          JSON.stringify({ 'X-Api-Token': 'super-secret-header', Authorization: 'Bearer xyz' }),
          alice,
        );
        await prisma.pool.query(
          `UPDATE connectors SET encrypted_headers = $1 WHERE id = $2::uuid AND owner_id = $3`,
          [encryptedHeaders, c3Connector.id, alice],
        );
        const reloadedConnector = await repo.getConnectorById({
          ownerId: alice,
          connectorId: c3Connector.id,
        });
        expect(reloadedConnector.encryptedHeaders).toBe(encryptedHeaders);
        const decryptedHeaders = z
          .record(z.string(), z.string())
          .parse(JSON.parse(vault.decrypt(reloadedConnector.encryptedHeaders ?? '', alice)));
        expect(Object.keys(decryptedHeaders).toSorted()).toEqual(['Authorization', 'X-Api-Token']);
      }

      // 5. Skill CRUD, starter protection/reset, Owner isolation, and persistent Agent Skill equipping.
      const customSkill = await service.createSkill({
        ownerId: alice,
        skillMd: [
          '---',
          'handle: pg-release-audit',
          'name: PG Release Audit',
          'description: Audits PostgreSQL migrations and indexes before release.',
          'allowedConnectors: [c3-workspace]',
          'allowedTools: [list_notes, get_note]',
          '---',
          '',
          '# PG Release Audit',
          '',
          '1. Verify forward-only SQL migrations.',
        ].join('\n'),
      });
      expect(String(customSkill.handle)).toBe('pg-release-audit');
      expect(customSkill.isStarter).toBe(false);

      await expect(
        service.createSkill({
          ownerId: alice,
          handle: 'pg-release-audit',
          name: 'Dup',
          description: 'Dup',
          instructions: '# Dup',
        }),
      ).rejects.toBeInstanceOf(SkillHandleConflictError);

      await expect(
        service.getSkill({ ownerId: bob, skillId: customSkill.id }),
      ).rejects.toBeInstanceOf(SkillNotFoundError);
      await expect(
        service.deleteSkill({ ownerId: bob, skillId: customSkill.id }),
      ).rejects.toBeInstanceOf(SkillNotFoundError);

      const starterSkill = skills.find((s) => String(s.handle) === 'architecture-review');
      expect(starterSkill).toBeDefined();
      if (starterSkill) {
        await expect(
          service.deleteSkill({ ownerId: alice, skillId: starterSkill.id }),
        ).rejects.toBeInstanceOf(StarterSkillProtectedError);

        const editedStarter = await service.updateSkill({
          ownerId: alice,
          skillId: starterSkill.id,
          name: 'Edited Starter Review',
        });
        expect(editedStarter.name).toBe('Edited Starter Review');

        const resetStarter = await service.resetStarterSkill({
          ownerId: alice,
          skillId: starterSkill.id,
        });
        expect(resetStarter.name).toBe('Architecture & Code Review');
      }

      // Equip custom Skill persistently onto Alice's custom Agent and verify reload on both sides.
      const equippedAgent = await service.equipAgentSkill({
        ownerId: alice,
        agentId: created.id,
        skillId: customSkill.id,
      });
      expect(equippedAgent.skillIds).toEqual([customSkill.id]);
      expect(equippedAgent.skillHandles).toEqual(['pg-release-audit']);

      const reloadedSkill = await service.getSkill({ ownerId: alice, skillId: customSkill.id });
      expect(reloadedSkill.equippedAgentIds).toEqual([created.id]);

      const unequippedAgent = await service.unequipAgentSkill({
        ownerId: alice,
        agentId: created.id,
        skillId: customSkill.id,
      });
      expect(unequippedAgent.skillIds).toEqual([]);

      const replacedSkillsAgent = await service.setAgentSkills({
        ownerId: alice,
        agentId: created.id,
        skillIds: [customSkill.id],
      });
      expect(replacedSkillsAgent.skillHandles).toEqual(['pg-release-audit']);

      await service.deleteSkill({ ownerId: alice, skillId: customSkill.id });
      await expect(
        service.getSkill({ ownerId: alice, skillId: customSkill.id }),
      ).rejects.toBeInstanceOf(SkillNotFoundError);

      // 6. Delete custom Agent cleanly.
      await service.deleteAgent({ ownerId: alice, agentId: created.id });
      await expect(
        service.deleteAgent({ ownerId: alice, agentId: created.id }),
      ).rejects.toBeInstanceOf(AgentNotFoundError);

      // 6. Persisted Agent Threads, Agent Runs, messages, steps, and parallel Sub-Agent Spans with Owner isolation.
      const orchestration = new AgentOrchestrationService({
        repo,
        vault,
        defaultLlm: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
        llmProvider: new MockLlmProvider({ chunkDelayMs: 0, subAgentDelayMs: 5 }),
        eventBus: new InMemoryAgentRunEventBus(),
        log: createSilentLogger(),
      });

      const thread = await orchestration.createThread({
        ownerId: alice,
        title: 'PostgreSQL Parallel Audit',
      });
      const { run } = await orchestration.startRun({
        ownerId: alice,
        threadId: thread.id,
        content: '@lead Run a parallel architecture audit and hand off for review sign-off',
        maxHops: 3,
        maxSteps: 12,
      });
      await orchestration.waitForRun(run.id);

      const persistedRun = await orchestration.getRunDetail({ ownerId: alice, runId: run.id });
      expect(persistedRun.run.status).toBe('completed');
      expect(persistedRun.messages.length).toBeGreaterThanOrEqual(3);
      expect(persistedRun.subAgentSpans).toHaveLength(3);
      expect(persistedRun.subAgentSpans.every((s) => s.status === 'completed')).toBe(true);
      expect(persistedRun.steps.some((s) => s.stepType === 'sub_agent_fanout')).toBe(true);
      expect(persistedRun.steps.some((s) => s.stepType === 'handoff')).toBe(true);

      const persistedThread = await orchestration.getThreadDetail({
        ownerId: alice,
        threadId: thread.id,
      });
      expect(persistedThread.runs[0]?.id).toBe(run.id);
      expect(persistedThread.subAgentSpans).toHaveLength(3);

      // Bob cannot read or delete Alice's thread or read/cancel Alice's run.
      await expect(
        orchestration.getThreadDetail({ ownerId: bob, threadId: thread.id }),
      ).rejects.toBeInstanceOf(AgentThreadNotFoundError);
      await expect(
        orchestration.deleteThread({ ownerId: bob, threadId: thread.id }),
      ).rejects.toBeInstanceOf(AgentThreadNotFoundError);
      await expect(
        orchestration.getRunDetail({ ownerId: bob, runId: run.id }),
      ).rejects.toBeInstanceOf(AgentRunNotFoundError);
      await expect(orchestration.cancelRun({ ownerId: bob, runId: run.id })).rejects.toBeInstanceOf(
        AgentRunNotFoundError,
      );

      // 7. Connector CRUD, encrypted headers in PostgreSQL, built-in protection, and ToolApproval persistence + Owner isolation.
      const noteRepo = new MemoryNoteRepository();
      const noteService = new NoteService({ repo: noteRepo });
      const attachmentService = new AttachmentService({
        attachmentRepo: new MemoryAttachmentRepository(),
        noteRepo,
        storage: new MemoryObjectStorage(),
      });
      const loopbackMcp = new LoopbackMcpServer();
      const connectorService = new ConnectorService({
        repo,
        vault,
        runtime: new CompositeConnectorRuntime(
          new C3WorkspaceConnectorAdapter(noteService, attachmentService),
          new McpConnectorAdapter({
            loopbackServer: loopbackMcp,
            vault,
            log: createSilentLogger(),
          }),
          new HttpWebhookConnectorAdapter({ vault, log: createSilentLogger() }),
        ),
        log: createSilentLogger(),
      });

      try {
        const customConn = await connectorService.createConnector({
          ownerId: alice,
          slug: 'pg-webhook',
          name: 'PG Webhook',
          kind: 'http_webhook',
          description: 'PostgreSQL persisted webhook',
          config: { url: 'https://hooks.example.com/pg-test', method: 'POST' },
          headers: { 'X-Pg-Secret': 'pg-top-secret-header-value' },
          approvalPolicy: 'require_approval',
        });
        expect(customConn.headerKeys).toEqual(['X-Pg-Secret']);

        // Confirm encrypted ciphertext in PostgreSQL (never plaintext).
        const rawConnRow = await prisma.pool.query<{ encrypted_headers: string | null }>(
          `SELECT encrypted_headers FROM connectors WHERE id = $1::uuid AND owner_id = $2`,
          [customConn.connector.id, alice],
        );
        const connCipher = rawConnRow.rows[0]?.encrypted_headers ?? '';
        expect(connCipher).toStartWith('v1:');
        expect(connCipher).not.toContain('pg-top-secret-header-value');

        // Duplicate slug conflict for same Owner; Bob cannot access or delete Alice's connector.
        await expect(
          connectorService.createConnector({
            ownerId: alice,
            slug: 'pg-webhook',
            name: 'Dup',
            kind: 'http_webhook',
            config: { url: 'https://hooks.example.com/dup' },
          }),
        ).rejects.toBeInstanceOf(ConnectorSlugConflictError);
        await expect(
          repo.getConnectorById({ ownerId: bob, connectorId: customConn.connector.id }),
        ).rejects.toBeInstanceOf(ConnectorNotFoundError);

        // Built-in connectors are protected from deletion.
        if (c3Connector) {
          await expect(
            connectorService.deleteConnector({ ownerId: alice, connectorId: c3Connector.id }),
          ).rejects.toBeInstanceOf(BuiltinConnectorProtectedError);
        }

        // Persist & update a ToolApproval row in PostgreSQL with joined handle/connector fields and Owner isolation.
        const approvalThread = await orchestration.createThread({
          ownerId: alice,
          title: 'PG Approval Thread',
        });
        const { run: approvalRun } = await orchestration.startRun({
          ownerId: alice,
          threadId: approvalThread.id,
          content: '@builder draft quick note',
        });
        await orchestration.waitForRun(approvalRun.id);

        const seededAgents = await service.listAgents({ ownerId: alice });
        const builderAgent = seededAgents.find((a) => String(a.handle) === 'builder');
        const createdApproval = await repo.createToolApproval({
          ownerId: alice,
          id: parseToolApprovalId(randomUUID()),
          runId: approvalRun.id,
          agentId: builderAgent?.id ?? null,
          agentHandle: 'builder',
          connectorId: c3Connector?.id ?? null,
          connectorSlug: 'c3-workspace',
          connectorName: 'C3 Workspace',
          toolName: 'notes_create',
          argumentsJson: { title: 'PG Persisted Note', body: 'Hello Postgres' },
          now: new Date(),
        });
        expect(createdApproval.status).toBe('pending');
        expect(createdApproval.agentHandle).toBe('builder');
        expect(createdApproval.connectorSlug).toBe('c3-workspace');
        expect(createdApproval.connectorName).toBe('C3 Workspace');

        const updatedApproval = await repo.updateToolApproval({
          ownerId: alice,
          approvalId: createdApproval.id,
          status: 'approved',
          decisionNote: 'Verified in PG test',
          resultJson: { note_id: 'note-1' },
          decidedAt: new Date(),
        });
        expect(updatedApproval.status).toBe('approved');
        expect(updatedApproval.decisionNote).toBe('Verified in PG test');
        expect(updatedApproval.resultJson).toEqual({ note_id: 'note-1' });

        // Bob cannot read Alice's ToolApproval.
        await expect(
          repo.getToolApprovalById({ ownerId: bob, approvalId: createdApproval.id }),
        ).rejects.toBeInstanceOf(ToolApprovalNotFoundError);

        await connectorService.deleteConnector({
          ownerId: alice,
          connectorId: customConn.connector.id,
        });
        await orchestration.deleteThread({ ownerId: alice, threadId: approvalThread.id });
      } finally {
        await loopbackMcp.close();
      }

      // Deleting Alice's thread cascades cleanly.
      await orchestration.deleteThread({ ownerId: alice, threadId: thread.id });
      await expect(
        orchestration.getThreadDetail({ ownerId: alice, threadId: thread.id }),
      ).rejects.toBeInstanceOf(AgentThreadNotFoundError);
      await expect(
        orchestration.getRunDetail({ ownerId: alice, runId: run.id }),
      ).rejects.toBeInstanceOf(AgentRunNotFoundError);
    } finally {
      await prisma.pool
        .query(`DELETE FROM agent_threads WHERE owner_id IN ($1, $2)`, [alice, bob])
        .catch(() => {});
      await prisma.pool
        .query(`DELETE FROM agent_workspace_seeds WHERE owner_id IN ($1, $2)`, [alice, bob])
        .catch(() => {});
      await prisma.pool
        .query(`DELETE FROM owner_llm_settings WHERE owner_id IN ($1, $2)`, [alice, bob])
        .catch(() => {});
      await prisma.pool
        .query(`DELETE FROM agents WHERE owner_id IN ($1, $2)`, [alice, bob])
        .catch(() => {});
      await prisma.pool
        .query(`DELETE FROM skills WHERE owner_id IN ($1, $2)`, [alice, bob])
        .catch(() => {});
      await prisma.pool
        .query(`DELETE FROM connectors WHERE owner_id IN ($1, $2)`, [alice, bob])
        .catch(() => {});
      await prisma.disconnect();
    }
  });
});
