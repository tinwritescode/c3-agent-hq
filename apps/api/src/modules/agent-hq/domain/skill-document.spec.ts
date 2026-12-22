import { describe, expect, test } from 'bun:test';

import { createSilentLogger } from '../../../platform/logger/logger';
import { parseOwnerId } from '../../note/domain/note.model';

import { InvalidSkillDocumentError, parseSkillId, type SkillRecord } from './agent-hq.model';
import { InMemoryAgentHqRepository } from './agent-hq.repository';
import { AgentHqService } from './agent-hq.service';
import { AgentOrchestrationService, type ToolExecutionPort } from './agent-orchestration.service';
import { InMemoryAgentRunEventBus } from './agent-run-event.bus';
import type { LlmProviderPort, LlmToolDefinition } from './llm-provider.port';
import { SecretVault } from './secret-vault';
import {
  buildSkillDocumentFromFields,
  buildSkillPromptSection,
  extractSkillMarkdownBody,
  filterToolsBySkillScope,
  isToolAllowedBySkillScope,
  normalizeSkillHandle,
  parseSkillMarkdown,
  resolveEffectiveSkillScope,
  serializeSkillMarkdown,
} from './skill-document';

describe('skill-document SKILL.md parser, serializer, and validator', () => {
  test('parses inline YAML lists, multiline YAML lists, and round-trips losslessly', () => {
    const raw = [
      '---',
      'handle: /security-audit',
      'name: "Security: Audit & Review"',
      'description: Audit endpoints for Owner isolation and secret safety.',
      'allowedConnectors:',
      '  - c3-workspace',
      '  - ops-mcp',
      'allowedTools: [list_notes, get_note, get_service_status]',
      '---',
      '',
      '# Security Audit',
      '',
      '1. Verify Bearer auth and Owner scoping.',
      '2. Ensure secrets stay encrypted at rest.',
    ].join('\n');

    const parsed = parseSkillMarkdown(raw);
    expect(String(parsed.handle)).toBe('security-audit');
    expect(parsed.name).toBe('Security: Audit & Review');
    expect(parsed.description).toBe('Audit endpoints for Owner isolation and secret safety.');
    expect(parsed.allowedConnectors).toEqual(['c3-workspace', 'ops-mcp']);
    expect(parsed.allowedTools).toEqual(['list_notes', 'get_note', 'get_service_status']);
    expect(parsed.instructions).toContain('# Security Audit');

    const reparsed = parseSkillMarkdown(parsed.skillMd);
    expect(reparsed).toEqual(parsed);
  });

  test('accepts snake_case frontmatter aliases and builds canonical SKILL.md from structured fields', () => {
    const raw = [
      '---',
      'handle: release-gate',
      'name: Release Gate',
      'description: Pre-deploy verification checklist.',
      'allowed_connectors: [c3-workspace]',
      'allowed_tools: [list_notes]',
      '---',
      '',
      'Verify migrations are forward-only.',
    ].join('\n');

    const parsed = parseSkillMarkdown(raw);
    expect(parsed.allowedConnectors).toEqual(['c3-workspace']);
    expect(parsed.allowedTools).toEqual(['list_notes']);

    const fromFields = buildSkillDocumentFromFields({
      handle: 'release-gate',
      name: 'Release Gate',
      description: 'Pre-deploy verification checklist.',
      allowedConnectors: ['c3-workspace'],
      allowedTools: ['list_notes'],
      instructions: 'Verify migrations are forward-only.',
    });
    expect(fromFields.skillMd).toBe(parsed.skillMd);
  });

  test('rejects invalid frontmatter, unknown fields, invalid handles, invalid tool names, and empty body', () => {
    expect(() => parseSkillMarkdown('# No frontmatter')).toThrow(InvalidSkillDocumentError);
    expect(() => parseSkillMarkdown('---\nhandle: test\nname: Test\n')).toThrow(
      InvalidSkillDocumentError,
    );
    expect(() =>
      parseSkillMarkdown('---\nhandle: bad handle!\nname: Bad\ndescription: Desc\n---\n\n# Body'),
    ).toThrow(InvalidSkillDocumentError);
    expect(() =>
      parseSkillMarkdown(
        '---\nhandle: valid-slug\nname: Valid\ndescription: Desc\nunknownKey: foo\n---\n\n# Body',
      ),
    ).toThrow(InvalidSkillDocumentError);
    expect(() =>
      parseSkillMarkdown(
        '---\nhandle: valid-slug\nname: Valid\ndescription: Desc\nallowedTools: [123invalid]\n---\n\n# Body',
      ),
    ).toThrow(InvalidSkillDocumentError);
    expect(() =>
      parseSkillMarkdown(
        '---\nhandle: valid-slug\nname: Valid\ndescription: Desc\nallowedConnectors: [Bad Connector]\n---\n\n# Body',
      ),
    ).toThrow(InvalidSkillDocumentError);
    expect(() =>
      parseSkillMarkdown('---\nhandle: valid-slug\nname: Valid\ndescription: Desc\n---\n\n   '),
    ).toThrow(InvalidSkillDocumentError);
  });

  test('strips legacy frontmatter cleanly when serializing stored instructions', () => {
    const legacy = '---\nname: old\n---\n\n# Real Body\nStep 1.';
    expect(extractSkillMarkdownBody(legacy)).toBe('# Real Body\nStep 1.');
    const md = serializeSkillMarkdown({
      handle: 'my-skill',
      name: 'My Skill',
      description: 'Short desc',
      allowedConnectors: [],
      allowedTools: [],
      instructions: legacy,
    });
    expect(md).toContain('handle: my-skill');
    expect(md).not.toContain('name: old');
    expect(md).toContain('# Real Body');
  });
});

describe('Skill prompt injection and tool-scoping enforcement', () => {
  test('computes effective Skill scope and filters disallowed tools and connectors', () => {
    const readOnlySkill: SkillRecord = {
      id: parseSkillId('33333333-3333-4333-8333-333333333333'),
      ownerId: parseOwnerId('alice'),
      handle: normalizeSkillHandle('read-only-audit'),
      name: 'Read-Only Audit',
      description: 'Inspect notes without modifying anything.',
      instructions: '# Read-Only Audit\n\nNever mutate state.',
      allowedConnectors: ['c3-workspace'],
      allowedTools: ['list_notes', 'get_note'],
      isStarter: false,
      equippedAgentIds: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const scope = resolveEffectiveSkillScope([readOnlySkill]);
    expect(scope.restrictedConnectors).toEqual(['c3-workspace']);
    expect(scope.restrictedTools).toEqual(['get_note', 'list_notes']);

    const allTools: LlmToolDefinition[] = [
      {
        name: 'list_notes',
        description: 'List notes',
        parametersSchema: {},
        connectorSlug: 'c3-workspace',
      },
      {
        name: 'delete_note',
        description: 'Delete note',
        parametersSchema: {},
        connectorSlug: 'c3-workspace',
      },
      {
        name: 'get_service_status',
        description: 'Service status',
        parametersSchema: {},
        connectorSlug: 'ops-mcp',
      },
    ];

    const filtered = filterToolsBySkillScope(allTools, scope);
    expect(filtered.map((t) => t.name)).toEqual(['list_notes']);
    expect(
      isToolAllowedBySkillScope({ name: 'delete_note', connectorSlug: 'c3-workspace' }, scope),
    ).toBe(false);
    expect(
      isToolAllowedBySkillScope({ name: 'get_service_status', connectorSlug: 'ops-mcp' }, scope),
    ).toBe(false);

    const promptSection = buildSkillPromptSection([readOnlySkill], scope);
    expect(promptSection).toContain('/read-only-audit');
    expect(promptSection).toContain('Allowed Connectors: c3-workspace');
    expect(promptSection).toContain('Allowed Tools: get_note, list_notes');
    expect(promptSection).toContain('Never mutate state.');
  });

  test('enforces Skill tool scoping during orchestrated runs (filters advertised tools AND blocks disallowed calls)', async () => {
    const repo = new InMemoryAgentHqRepository();
    const vault = new SecretVault('skill-scope-test-key-32-bytes!!!!');
    const eventBus = new InMemoryAgentRunEventBus();
    const log = createSilentLogger();
    const alice = parseOwnerId('alice');

    const hqService = new AgentHqService({
      repo,
      vault,
      defaultLlm: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
      log,
    });

    // Create a custom Skill allowing ONLY `list_notes` on `c3-workspace` and equip it onto a fresh Agent.
    const restrictedSkill = await hqService.createSkill({
      ownerId: alice,
      skillMd: [
        '---',
        'handle: notes-readonly',
        'name: Notes Read-Only',
        'description: Allows reading notes only.',
        'allowedConnectors: [c3-workspace]',
        'allowedTools: [list_notes]',
        '---',
        '',
        '# Notes Read-Only',
        '',
        'Only list notes; never delete or call webhooks.',
      ].join('\n'),
    });

    const auditor = await hqService.createAgent({
      ownerId: alice,
      handle: 'scoped-auditor',
      name: 'Scoped Auditor',
      role: 'Runs strictly scoped checks.',
      skillIds: [restrictedSkill.id],
    });

    const advertisedToolNames: string[][] = [];
    const executedToolNames: string[] = [];

    const toolExecutor: ToolExecutionPort = {
      async listAvailableTools() {
        return [
          {
            name: 'list_notes',
            description: 'List notes',
            parametersSchema: {},
            connectorSlug: 'c3-workspace',
          },
          {
            name: 'delete_note',
            description: 'Delete note',
            parametersSchema: {},
            connectorSlug: 'c3-workspace',
          },
          {
            name: 'trigger_webhook',
            description: 'Trigger webhook',
            parametersSchema: {},
            connectorSlug: 'pagerduty',
          },
        ];
      },
      async executeToolCall(ctx) {
        executedToolNames.push(ctx.toolCall.toolName);
        return {
          status: 'completed',
          connectorSlug: 'c3-workspace',
          connectorId: null,
          output: { ok: true },
          summary: `Executed ${ctx.toolCall.toolName}`,
        };
      },
      async executeApprovedToolCall() {
        return { ok: true, output: {}, summary: 'Approved' };
      },
    };

    const probingLlm: LlmProviderPort = {
      async streamAgentTurn(req) {
        if (req.toolResults !== undefined && req.toolResults.length > 0) {
          return {
            text: `Synthesized ${req.toolResults.length} tool outcome(s) with ${req.activeSkills.map((s) => `/${s.handle}`).join(', ')}.`,
            tokenCount: 16,
          };
        }
        advertisedToolNames.push((req.externalTools ?? []).map((t) => t.name));
        // Even if the model tries to call a disallowed tool (`delete_note`), the orchestrator must block it!
        return {
          text: `Checked with ${req.activeSkills.map((s) => `/${s.handle}`).join(', ')}.`,
          tokenCount: 24,
          toolCalls: [
            { toolName: 'list_notes', args: {} },
            { toolName: 'delete_note', args: { id: 'note-1' } },
          ],
        };
      },
      async runSubAgentTask() {
        return { resultText: '', tokenCount: 0, metadata: {} };
      },
    };

    const scopedOrch = new AgentOrchestrationService({
      repo,
      vault,
      defaultLlm: { provider: 'mock', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' },
      llmProvider: probingLlm,
      eventBus,
      toolExecutor,
      log,
    });

    const thread = await scopedOrch.createThread({ ownerId: alice, title: 'Scope Test' });
    const { run } = await scopedOrch.startRun({
      ownerId: alice,
      threadId: thread.id,
      content: `@${auditor.handle} inspect workspace notes`,
    });
    await scopedOrch.waitForRun(run.id);

    // Only `list_notes` was advertised to the LLM and only `list_notes` executed!
    expect(advertisedToolNames).toEqual([['list_notes']]);
    expect(executedToolNames).toEqual(['list_notes']);

    const detail = await scopedOrch.getRunDetail({ ownerId: alice, runId: run.id });
    const blockedStep = detail.steps.find(
      (s) => s.stepType === 'tool_call' && s.toolName === 'delete_note',
    );
    expect(blockedStep).toBeDefined();
    expect(blockedStep?.status).toBe('failed');
    expect(blockedStep?.outputJson['blocked_by_skill_scope']).toBe(true);

    const events = eventBus.getBufferedEvents(alice, run.id);
    const blockedEvent = events.find(
      (e) => e.type === 'tool_call' && e.tool_name === 'delete_note',
    );
    expect(blockedEvent?.type).toBe('tool_call');
    if (blockedEvent?.type === 'tool_call') {
      expect(blockedEvent.status).toBe('failed');
      expect(blockedEvent.summary).toContain('Blocked by active Skill scope');
    }
  });
});
