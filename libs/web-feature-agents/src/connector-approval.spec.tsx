import type {
  AgentResponseDto,
  AgentRunEventDto,
  AgentRunResponseDto,
  AgentThreadDetailResponseDto,
  AgentThreadResponseDto,
  ConnectorListResponseDto,
  ConnectorResponseDto,
  OwnerLlmSettingsResponseDto,
  SkillListResponseDto,
  ToolApprovalResponseDto,
} from '@c3/api-contract';
import {
  handleApproveToolApproval,
  handleCreateConnector,
  handleDeleteConnector,
  handleGetAgentRun,
  handleGetAgentThread,
  handleGetOwnerLlmSettings,
  handleListAgents,
  handleListAgentThreads,
  handleListConnectors,
  handleListSkills,
  handleRejectToolApproval,
  handleStreamAgentRunEvents,
  handleTestConnector,
  handleUpdateConnector,
} from '@c3/api-contract/msw';
import {
  zCreateConnectorBody,
  zDecideToolApprovalDto,
  zUpdateConnectorBody,
} from '@c3/api-contract/zod';
import { renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { AgentHqWorkspaceHost } from './agent-hq-workspace-host';

const NOW = '2026-12-22T09:00:00Z';
const THREAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const APPROVAL_ID = '88888888-8888-4888-8888-888888888888';
const AGENT_MSG_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const C3_CONNECTOR_ID = '44444444-4444-4444-8444-444444444444';
const MCP_CONNECTOR_ID = '55555555-5555-4555-8555-555555555555';
const CUSTOM_CONNECTOR_ID = '77777777-7777-4777-8777-777777777777';

function encodeSse(events: readonly AgentRunEventDto[]): string {
  return events
    .map((event) => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
}

function seedAgents(): AgentResponseDto[] {
  return [
    {
      id: '11111111-1111-4111-8111-111111111111',
      owner_id: 'demo',
      handle: 'builder',
      name: 'Systems Builder',
      role: 'Creates structured Notes and runs Connector tools.',
      instructions: 'Ask for approval before mutating Notes.',
      avatar_key: 'builder',
      desk_slot: 0,
      is_seeded: true,
      skill_ids: ['33333333-3333-4333-8333-333333333333'],
      skill_handles: ['note-synthesizer'],
      connector_slugs: ['c3-workspace', 'ops-mcp'],
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedSkills(): SkillListResponseDto['items'] {
  return [
    {
      id: '33333333-3333-4333-8333-333333333333',
      owner_id: 'demo',
      handle: 'note-synthesizer',
      name: 'Note Synthesizer',
      description: 'Saves research into C3 Notes.',
      instructions: '# Note Synthesizer',
      skill_md:
        '---\nhandle: note-synthesizer\nname: Note Synthesizer\ndescription: Saves research into C3 Notes.\nallowedConnectors: [c3-workspace]\nallowedTools: [notes_list, notes_create]\n---\n\n# Note Synthesizer',
      allowed_connectors: ['c3-workspace'],
      allowed_tools: ['notes_list', 'notes_create'],
      is_starter: true,
      equipped_agent_ids: ['11111111-1111-4111-8111-111111111111'],
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedConnectors(): ConnectorListResponseDto['items'] {
  return [
    {
      id: C3_CONNECTOR_ID,
      owner_id: 'demo',
      slug: 'c3-workspace',
      name: 'C3 Workspace',
      kind: 'c3_workspace',
      description: 'Owner-scoped access to C3 Notes and Attachments.',
      config: { write_tools_require_approval: true },
      header_keys: [],
      approval_policy: 'require_approval',
      enabled: true,
      is_builtin: true,
      created_at: NOW,
      updated_at: NOW,
    },
    {
      id: MCP_CONNECTOR_ID,
      owner_id: 'demo',
      slug: 'ops-mcp',
      name: 'Ops MCP Server',
      kind: 'mcp_http',
      description: 'Built-in loopback MCP server.',
      config: { mode: 'loopback' },
      header_keys: [],
      approval_policy: 'auto',
      enabled: true,
      is_builtin: true,
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedLlmSettings(): OwnerLlmSettingsResponseDto {
  return {
    provider: 'mock',
    base_url: '',
    model: 'gpt-4o-mini',
    has_api_key: false,
    masked_api_key: null,
    updated_at: NOW,
  };
}

test('Connector Drawer creates custom webhook, tests live discovery, toggles approval policy, and deletes custom connector', async ({
  api,
}) => {
  setTestLocale('en');
  let connectors: ConnectorResponseDto[] = seedConnectors();

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors(() => HttpResponse.json({ items: connectors })),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads({ body: { items: [] } }),
    handleCreateConnector(async ({ request }) => {
      const payload = zCreateConnectorBody.parse(await request.json());
      const created: ConnectorResponseDto = {
        id: CUSTOM_CONNECTOR_ID,
        owner_id: 'demo',
        slug: payload.slug,
        name: payload.name,
        kind: payload.kind,
        description: payload.description ?? '',
        config: payload.config,
        header_keys: payload.headers ? Object.keys(payload.headers) : [],
        approval_policy: payload.approval_policy ?? 'require_approval',
        enabled: true,
        is_builtin: false,
        created_at: NOW,
        updated_at: NOW,
      };
      connectors = [...connectors, created];
      return HttpResponse.json(created, { status: 201 });
    }),
    handleUpdateConnector(async ({ params, request }) => {
      const payload = zUpdateConnectorBody.parse(await request.json());
      connectors = connectors.map((c) =>
        c.id === params.connectorId
          ? {
              ...c,
              approval_policy: payload.approval_policy ?? c.approval_policy,
              enabled: payload.enabled ?? c.enabled,
            }
          : c,
      );
      const updated = connectors.find((c) => c.id === params.connectorId);
      return HttpResponse.json(updated);
    }),
    handleTestConnector(({ params }) =>
      HttpResponse.json({
        ok: true,
        connector_id: params.connectorId,
        status_code: 200,
        latency_ms: 12,
        message: 'Connected to MCP server and discovered 2 tool(s).',
        tools: [
          {
            name: 'service_health_check',
            description: 'Check live service health.',
            mutating: false,
            parameters_schema: { type: 'object' },
          },
          {
            name: 'trigger_cache_flush',
            description: 'Flush cache region.',
            mutating: true,
            parameters_schema: { type: 'object' },
          },
        ],
      }),
    ),
    handleDeleteConnector(({ params }) => {
      connectors = connectors.filter((c) => c.id !== params.connectorId);
      return new HttpResponse(null, { status: 204 });
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  // Test connection on Ops MCP Server shows discovered tools and Read-only/Mutating badges.
  await screen.getByRole('button', { name: 'Test connection' }).nth(1).click();
  await expect.element(screen.getByText('Connected (12 ms)')).toBeVisible();
  await expect.element(screen.getByText('service_health_check')).toBeVisible();
  await expect.element(screen.getByText('trigger_cache_flush')).toBeVisible();

  // Toggle C3 Workspace policy from Require approval -> Auto approve.
  await screen.getByRole('button', { name: 'Switch to auto' }).click();
  await expect.element(screen.getByText('Auto approve').first()).toBeVisible();

  // Create a custom HTTP Webhook Connector with write-only encrypted auth header.
  await screen.getByRole('button', { name: 'New Connector' }).click();
  await screen.getByLabelText('Slug').fill('deploy-hook');
  await screen.getByLabelText('Connector name').fill('Deploy Hook');
  await screen.getByLabelText('Endpoint URL').fill('https://hooks.example.com/deploy');
  await screen.getByLabelText('Auth header name (write-only)').fill('Authorization');
  await screen.getByLabelText('Auth header value (write-only)').fill('Bearer secret-123');
  await screen.getByRole('button', { name: 'Create Connector' }).click();

  await expect.element(screen.getByText('Deploy Hook')).toBeVisible();
  await expect.element(screen.getByText('1 encrypted headers')).toBeVisible();

  // Delete the custom connector cleanly.
  await screen.getByRole('button', { name: 'Delete Connector Deploy Hook' }).click();
  await expect.element(screen.getByText('Deploy Hook')).not.toBeInTheDocument();
});

test('Tool Approval card approves a paused tool call with Idempotency-Key and hydrates resumed completion', async ({
  api,
}) => {
  setTestLocale('en');
  let capturedIdempotencyKey: string | null = null;
  let capturedNote: string | undefined;

  const thread: AgentThreadResponseDto = {
    id: THREAD_ID,
    owner_id: 'demo',
    title: 'Note Approval Mission',
    created_at: NOW,
    updated_at: NOW,
  };

  const pausedRun: AgentRunResponseDto = {
    id: RUN_ID,
    thread_id: THREAD_ID,
    owner_id: 'demo',
    root_agent_id: '11111111-1111-4111-8111-111111111111',
    status: 'awaiting_approval',
    active_skill_handles: [],
    max_hops: 3,
    max_steps: 12,
    hop_count: 0,
    step_count: 1,
    error_message: '',
    started_at: NOW,
    completed_at: null,
    created_at: NOW,
    updated_at: NOW,
  };

  const pendingApproval: ToolApprovalResponseDto = {
    id: APPROVAL_ID,
    run_id: RUN_ID,
    owner_id: 'demo',
    agent_id: '11111111-1111-4111-8111-111111111111',
    agent_handle: 'builder',
    connector_id: C3_CONNECTOR_ID,
    connector_slug: 'c3-workspace',
    connector_name: 'C3 Workspace',
    tool_name: 'notes_create',
    arguments: { title: 'Launch Plan', body: 'Ready for review' },
    status: 'pending',
    decision_note: '',
    result: {},
    decided_at: null,
    created_at: NOW,
  };

  let currentApproval = pendingApproval;
  let currentRun = pausedRun;

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads({ body: { items: [thread] } }),
    handleGetAgentThread(() => {
      const detail: AgentThreadDetailResponseDto = {
        thread,
        messages: [],
        runs: [currentRun],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [currentApproval],
      };
      return HttpResponse.json(detail);
    }),
    handleGetAgentRun(() =>
      HttpResponse.json({
        run: currentRun,
        messages: [],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [currentApproval],
      }),
    ),
    handleStreamAgentRunEvents(({ request }) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              encodeSse([
                {
                  seq: 1,
                  run_id: RUN_ID,
                  thread_id: THREAD_ID,
                  timestamp: NOW,
                  type: 'approval_requested',
                  approval: pendingApproval,
                },
              ]),
            ),
          );
          request.signal.addEventListener('abort', () => {
            try {
              controller.close();
            } catch {
              // Ignore closed controller.
            }
          });
        },
      });
      return new HttpResponse(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }),
    handleApproveToolApproval(async ({ request }) => {
      const payload = zDecideToolApprovalDto.parse(await request.json());
      capturedNote = payload.note;
      capturedIdempotencyKey = request.headers.get('idempotency-key');
      currentApproval = {
        ...pendingApproval,
        status: 'approved',
        decision_note: payload.note ?? '',
        result: { note: { title: 'Launch Plan' } },
        decided_at: NOW,
      };
      currentRun = { ...pausedRun, status: 'completed', completed_at: NOW };
      return HttpResponse.json(currentApproval);
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByText('Pending approval').first()).toBeVisible();
  await expect.element(screen.getByText('notes_create').first()).toBeVisible();

  await screen.getByLabelText('Decision note (optional)').first().fill('Verified note title');
  await screen.getByRole('button', { name: 'Approve & run' }).first().click();

  await expect.poll(() => capturedIdempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
  expect(capturedNote).toBe('Verified note title');
  await expect.element(screen.getByText('Approved').first()).toBeVisible();
});

test('Tool Approval card rejects a paused tool call with Idempotency-Key', async ({ api }) => {
  setTestLocale('en');
  let capturedRejectKey: string | null = null;

  const thread: AgentThreadResponseDto = {
    id: THREAD_ID,
    owner_id: 'demo',
    title: 'Reject Mission',
    created_at: NOW,
    updated_at: NOW,
  };

  const pausedRun: AgentRunResponseDto = {
    id: RUN_ID,
    thread_id: THREAD_ID,
    owner_id: 'demo',
    root_agent_id: '11111111-1111-4111-8111-111111111111',
    status: 'awaiting_approval',
    active_skill_handles: [],
    max_hops: 3,
    max_steps: 12,
    hop_count: 0,
    step_count: 1,
    error_message: '',
    started_at: NOW,
    completed_at: null,
    created_at: NOW,
    updated_at: NOW,
  };

  const pendingApproval: ToolApprovalResponseDto = {
    id: APPROVAL_ID,
    run_id: RUN_ID,
    owner_id: 'demo',
    agent_id: '11111111-1111-4111-8111-111111111111',
    agent_handle: 'builder',
    connector_id: MCP_CONNECTOR_ID,
    connector_slug: 'ops-mcp',
    connector_name: 'Ops MCP Server',
    tool_name: 'trigger_cache_flush',
    arguments: { region: 'edge-notes' },
    status: 'pending',
    decision_note: '',
    result: {},
    decided_at: null,
    created_at: NOW,
  };

  let currentApproval = pendingApproval;
  let currentRun = pausedRun;

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads({ body: { items: [thread] } }),
    handleGetAgentThread(() =>
      HttpResponse.json({
        thread,
        messages: [],
        runs: [currentRun],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [currentApproval],
      }),
    ),
    handleGetAgentRun(() =>
      HttpResponse.json({
        run: currentRun,
        messages: [
          {
            id: AGENT_MSG_ID,
            thread_id: THREAD_ID,
            run_id: RUN_ID,
            owner_id: 'demo',
            role: 'agent',
            agent_id: '11111111-1111-4111-8111-111111111111',
            target_agent_id: null,
            agent_handle: 'builder',
            target_agent_handle: null,
            content: 'Respected Owner decision — cache flush skipped.',
            metadata: {},
            created_at: NOW,
          },
        ],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [currentApproval],
      }),
    ),
    handleStreamAgentRunEvents(({ request }) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              encodeSse([
                {
                  seq: 1,
                  run_id: RUN_ID,
                  thread_id: THREAD_ID,
                  timestamp: NOW,
                  type: 'approval_requested',
                  approval: pendingApproval,
                },
              ]),
            ),
          );
          request.signal.addEventListener('abort', () => {
            try {
              controller.close();
            } catch {
              // Ignore closed controller.
            }
          });
        },
      });
      return new HttpResponse(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }),
    handleRejectToolApproval(async ({ request }) => {
      capturedRejectKey = request.headers.get('idempotency-key');
      currentApproval = {
        ...pendingApproval,
        status: 'rejected',
        decision_note: 'Skip cache flush during peak traffic',
        result: { declined: true },
        decided_at: NOW,
      };
      currentRun = { ...pausedRun, status: 'completed', completed_at: NOW };
      return HttpResponse.json(currentApproval);
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByText('trigger_cache_flush').first()).toBeVisible();
  await screen.getByRole('button', { name: 'Reject' }).first().click();

  await expect.poll(() => capturedRejectKey).toMatch(/^[0-9a-f-]{36}$/i);
  await expect.element(screen.getByText('Rejected').first()).toBeVisible();
});

test('ToolApprovalCard rotates Idempotency-Key when note changes after 422 error, renders Live Trace step I/O, and renders safe Markdown in Mission Chat', async ({
  api,
}) => {
  setTestLocale('en');
  const seenKeys: string[] = [];

  const thread: AgentThreadResponseDto = {
    id: THREAD_ID,
    owner_id: 'demo',
    title: 'Markdown & Trace I/O',
    created_at: NOW,
    updated_at: NOW,
  };

  const pausedRun: AgentRunResponseDto = {
    id: RUN_ID,
    thread_id: THREAD_ID,
    owner_id: 'demo',
    root_agent_id: '11111111-1111-4111-8111-111111111111',
    status: 'awaiting_approval',
    active_skill_handles: [],
    max_hops: 3,
    max_steps: 12,
    hop_count: 0,
    step_count: 1,
    error_message: '',
    started_at: NOW,
    completed_at: null,
    created_at: NOW,
    updated_at: NOW,
  };

  const pendingApproval: ToolApprovalResponseDto = {
    id: APPROVAL_ID,
    run_id: RUN_ID,
    owner_id: 'demo',
    agent_id: '11111111-1111-4111-8111-111111111111',
    agent_handle: 'builder',
    connector_id: C3_CONNECTOR_ID,
    connector_slug: 'c3-workspace',
    connector_name: 'C3 Workspace',
    tool_name: 'notes_create',
    arguments: { title: 'Audit Plan' },
    status: 'pending',
    decision_note: '',
    result: {},
    decided_at: null,
    created_at: NOW,
  };

  let currentApproval = pendingApproval;
  let currentRun = pausedRun;

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads({ body: { items: [thread] } }),
    handleGetAgentThread(() =>
      HttpResponse.json({
        thread,
        messages: [
          {
            id: AGENT_MSG_ID,
            thread_id: THREAD_ID,
            run_id: RUN_ID,
            owner_id: 'demo',
            role: 'agent',
            agent_id: '11111111-1111-4111-8111-111111111111',
            target_agent_id: null,
            agent_handle: 'builder',
            target_agent_handle: null,
            content:
              '## Audit Summary\n\n- Verified **strict isolation** via `service_health_check`\n- Handing off to @builder using /note-synthesizer',
            metadata: {},
            created_at: NOW,
          },
        ],
        runs: [currentRun],
        steps: [
          {
            id: '99999999-9999-4999-8999-999999999999',
            run_id: RUN_ID,
            owner_id: 'demo',
            sequence: 0,
            step_type: 'tool_call',
            agent_id: '11111111-1111-4111-8111-111111111111',
            target_agent_id: null,
            agent_handle: 'builder',
            target_agent_handle: null,
            connector_id: MCP_CONNECTOR_ID,
            tool_name: 'service_health_check',
            input: { connector_slug: 'ops-mcp', arguments: { service: 'all' } },
            output: { healthy: true, latency_ms: 14 },
            latency_ms: 14,
            token_count: 0,
            status: 'completed',
            created_at: NOW,
          },
        ],
        sub_agent_spans: [],
        tool_approvals: [currentApproval],
      }),
    ),
    handleGetAgentRun(() =>
      HttpResponse.json({
        run: currentRun,
        messages: [],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [currentApproval],
      }),
    ),
    handleStreamAgentRunEvents(({ request }) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              encodeSse([
                {
                  seq: 1,
                  run_id: RUN_ID,
                  thread_id: THREAD_ID,
                  timestamp: NOW,
                  type: 'approval_requested',
                  approval: pendingApproval,
                },
              ]),
            ),
          );
          request.signal.addEventListener('abort', () => {
            try {
              controller.close();
            } catch {
              // Ignore closed controller.
            }
          });
        },
      });
      return new HttpResponse(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }),
    handleApproveToolApproval(async ({ request }) => {
      const key = request.headers.get('idempotency-key') ?? '';
      seenKeys.push(key);
      const payload = zDecideToolApprovalDto.parse(await request.json());
      if (payload.note === 'bad-note') {
        return HttpResponse.json(
          {
            type: 'about:blank',
            title: 'Unprocessable Entity',
            status: 422,
            detail: 'Validation failed',
          },
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        );
      }
      currentApproval = {
        ...pendingApproval,
        status: 'approved',
        decision_note: payload.note ?? '',
        result: { ok: true },
        decided_at: NOW,
      };
      currentRun = { ...pausedRun, status: 'completed', completed_at: NOW };
      return HttpResponse.json(currentApproval);
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  // 1. Safe Markdown rendered in Mission Chat (bold, code, heading, list, @mention, /skill).
  await expect.element(screen.getByText('Audit Summary')).toBeVisible();
  await expect.element(screen.getByText('strict isolation')).toBeVisible();
  await expect.element(screen.getByText('service_health_check').first()).toBeVisible();

  // 2. Live Trace step shows collapsible Input / Output inspector with formatted JSON.
  await screen.getByText('Inspect input / output').first().click();
  await expect.element(screen.getByText(/"healthy": true/)).toBeVisible();

  // 3. First approve attempt returns 422; editing note sends a brand-new UUID Idempotency-Key and succeeds!
  const noteInput = screen.getByLabelText('Decision note (optional)').first();
  await noteInput.fill('bad-note');
  await screen.getByRole('button', { name: 'Approve & run' }).first().click();
  await expect
    .element(screen.getByText('Please check the highlighted fields and try again.').first())
    .toBeVisible();

  await noteInput.fill('valid-note');
  await screen.getByRole('button', { name: 'Approve & run' }).first().click();

  await expect.poll(() => seenKeys.length).toBe(2);
  expect(seenKeys[0]).not.toBe(seenKeys[1]);
  await expect.element(screen.getByText('Approved').first()).toBeVisible();
});
