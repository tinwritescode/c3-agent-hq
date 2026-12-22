import type {
  AgentResponseDto,
  AgentRunEventDto,
  AgentRunResponseDto,
  AgentThreadDetailResponseDto,
  AgentThreadResponseDto,
  ConnectorListResponseDto,
  OwnerLlmSettingsResponseDto,
  SkillListResponseDto,
} from '@c3/api-contract';
import {
  handleCancelAgentRun,
  handleCreateAgent,
  handleCreateAgentThread,
  handleDeleteAgent,
  handleDeleteAgentThread,
  handleGetAgentRun,
  handleGetAgentThread,
  handleGetOwnerLlmSettings,
  handleListAgents,
  handleListAgentThreads,
  handleListConnectors,
  handleListSkills,
  handleStartAgentRun,
  handleStreamAgentRunEvents,
  handleUpdateOwnerLlmSettings,
  problemResponse,
} from '@c3/api-contract/msw';
import {
  zCreateAgentBody,
  zStartAgentRunBody,
  zUpdateOwnerLlmSettingsBody,
} from '@c3/api-contract/zod';
import { renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { AgentHqWorkspaceHost } from './agent-hq-workspace-host';

const NOW = '2026-12-21T12:00:00Z';
const THREAD_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THREAD_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RUN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OWNER_MSG_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const AGENT_MSG_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SPAN_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const STEP_ID = '99999999-9999-4999-8999-999999999999';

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
      handle: 'lead',
      name: 'Engineering Lead',
      role: 'Coordinates multi-agent missions.',
      instructions: 'Coordinate team.',
      avatar_key: 'lead',
      desk_slot: 0,
      is_seeded: true,
      skill_handles: ['architecture-review', 'incident-triage'],
      connector_slugs: ['c3-workspace', 'ops-mcp'],
      created_at: NOW,
      updated_at: NOW,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      owner_id: 'demo',
      handle: 'researcher',
      name: 'Research Analyst',
      role: 'Investigates Notes and telemetry.',
      instructions: 'Research deeply.',
      avatar_key: 'researcher',
      desk_slot: 1,
      is_seeded: true,
      skill_handles: ['deep-research'],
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
      handle: 'deep-research',
      name: 'Deep Research',
      description: 'Multi-source investigation with parallel checks.',
      instructions: '# Deep Research',
      allowed_connectors: ['c3-workspace', 'ops-mcp'],
      allowed_tools: ['list_notes', 'get_note'],
      is_starter: true,
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedConnectors(): ConnectorListResponseDto['items'] {
  return [
    {
      id: '44444444-4444-4444-8444-444444444444',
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
      id: '55555555-5555-4555-8555-555555555555',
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

test('renders seeded Agent Roster, Skill Shelf, Connector Stations, and handles Agent creation and conflict', async ({
  api,
}) => {
  setTestLocale('en');
  let agents = seedAgents();

  api.use(
    handleListAgents(() => HttpResponse.json({ items: agents })),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads({ body: { items: [] } }),
    handleCreateAgent(async ({ request }) => {
      const payload = zCreateAgentBody.parse(await request.json());
      if (agents.some((a) => a.handle === payload.handle)) {
        return problemResponse({
          title: 'Conflict',
          status: 409,
          detail: 'duplicate handle',
        });
      }
      const created: AgentResponseDto = {
        id: '66666666-6666-4666-8666-666666666666',
        owner_id: 'demo',
        handle: payload.handle,
        name: payload.name,
        role: payload.role,
        instructions: payload.instructions ?? '',
        avatar_key: payload.avatar_key ?? 'operator',
        desk_slot: 2,
        is_seeded: false,
        skill_handles: [],
        connector_slugs: [],
        created_at: NOW,
        updated_at: NOW,
      };
      agents = [...agents, created];
      return HttpResponse.json(created, { status: 201 });
    }),
    handleDeleteAgent(({ params }) => {
      agents = agents.filter((a) => a.id !== params.agentId);
      return new HttpResponse(null, { status: 204 });
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByRole('heading', { name: 'Agent HQ' })).toBeVisible();
  await expect.element(screen.getByText('Engineering Lead')).toBeVisible();
  await expect.element(screen.getByText('@lead').first()).toBeVisible();
  await expect.element(screen.getByText('Research Analyst')).toBeVisible();
  await expect.element(screen.getByText('Deep Research')).toBeVisible();
  await expect.element(screen.getByText('C3 Workspace').first()).toBeVisible();
  await expect.element(screen.getByText('Require approval')).toBeVisible();
  await expect.element(screen.getByText('Ops MCP Server')).toBeVisible();
  await expect.element(screen.getByText('Auto approve')).toBeVisible();

  await screen.getByRole('button', { name: 'New Agent' }).click();
  await screen.getByLabelText('Handle').fill('lead');
  await screen.getByLabelText('Name').fill('Duplicate Lead');
  await screen.getByLabelText('Role').fill('Duplicate test');
  await screen.getByRole('button', { name: 'Create Agent' }).click();
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/already exists/i);

  await screen.getByLabelText('Handle').fill('security-auditor');
  await screen.getByLabelText('Name').fill('Security Auditor');
  await screen.getByLabelText('Role').fill('Reviews authorization boundaries.');
  await screen.getByRole('button', { name: 'Create Agent' }).click();

  await expect.element(screen.getByText('Security Auditor')).toBeVisible();
  await expect.element(screen.getByText('@security-auditor').first()).toBeVisible();

  // Clicking an Agent in the Pixel HQ HUD targets it and pre-fills @handle in Mission Chat.
  await screen.getByRole('button', { name: 'Target @researcher in Mission Chat' }).click();
  await expect.element(screen.getByLabelText('Mission prompt')).toHaveValue('@researcher ');
});

test('updates Owner LLM settings and shows masked BYOK key without exposing plaintext', async ({
  api,
}) => {
  setTestLocale('en');
  let settings = seedLlmSettings();

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings(() => HttpResponse.json(settings)),
    handleListAgentThreads({ body: { items: [] } }),
    handleUpdateOwnerLlmSettings(async ({ request }) => {
      const payload = zUpdateOwnerLlmSettingsBody.parse(await request.json());
      const hasKey =
        payload.clear_api_key === true
          ? false
          : payload.api_key !== undefined && payload.api_key.length > 0
            ? true
            : settings.has_api_key;
      settings = {
        provider: payload.provider,
        base_url: payload.base_url ?? '',
        model: payload.model,
        has_api_key: hasKey,
        masked_api_key: hasKey ? '••••7890' : null,
        updated_at: '2026-12-21T12:05:00Z',
      };
      return HttpResponse.json(settings);
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByText('Mock provider')).toBeVisible();
  await screen.getByRole('button', { name: 'HQ Settings' }).click();

  await screen.getByLabelText('Provider').selectOptions('openai_compatible');
  await screen.getByLabelText('Base URL').fill('https://api.openai.com/v1');
  await screen.getByLabelText('Model').fill('gpt-4.1-mini');
  await screen.getByLabelText('BYOK API Key (write-only)').fill('sk-secret-key-7890');
  await screen.getByRole('button', { name: 'Save model settings' }).click();

  await expect.element(screen.getByText('Stored key: ••••7890')).toBeVisible();
  await expect.element(screen.getByText('gpt-4.1-mini')).toBeVisible();
  await expect.element(screen.getByLabelText('BYOK API Key (write-only)')).toHaveValue('');
});

test('supports thread switching, @handle autocomplete, SSE streaming chat, and collapsible Sub-Agent Tree', async ({
  api,
}) => {
  setTestLocale('en');

  const initialThread: AgentThreadResponseDto = {
    id: THREAD_A_ID,
    owner_id: 'demo',
    title: 'Existing Thread',
    created_at: NOW,
    updated_at: NOW,
  };
  let threads: AgentThreadResponseDto[] = [initialThread];

  const completedRun: AgentRunResponseDto = {
    id: RUN_ID,
    thread_id: THREAD_B_ID,
    owner_id: 'demo',
    root_agent_id: '11111111-1111-4111-8111-111111111111',
    status: 'completed',
    active_skill_handles: ['deep-research'],
    max_hops: 3,
    max_steps: 12,
    hop_count: 1,
    step_count: 2,
    error_message: '',
    started_at: NOW,
    completed_at: NOW,
    created_at: NOW,
    updated_at: NOW,
  };

  const completedSpan: AgentThreadDetailResponseDto['sub_agent_spans'][number] = {
    id: SPAN_ID,
    run_id: RUN_ID,
    owner_id: 'demo',
    parent_agent_id: '11111111-1111-4111-8111-111111111111',
    parent_agent_handle: 'lead',
    label: 'Security & Isolation Worker',
    task: 'Verify Owner isolation on every endpoint',
    status: 'completed',
    result_text: 'Zero cross-Owner leaks detected across Agent HQ tables.',
    metadata: {},
    started_at: NOW,
    completed_at: NOW,
    created_at: NOW,
  };

  const recordedStep: AgentThreadDetailResponseDto['steps'][number] = {
    id: STEP_ID,
    run_id: RUN_ID,
    owner_id: 'demo',
    sequence: 0,
    step_type: 'handoff',
    agent_id: '11111111-1111-4111-8111-111111111111',
    target_agent_id: '22222222-2222-4222-8222-222222222222',
    agent_handle: 'lead',
    target_agent_handle: 'researcher',
    connector_id: null,
    tool_name: 'handoff_to_agent',
    input: {},
    output: {},
    latency_ms: 42,
    token_count: 128,
    status: 'completed',
    created_at: NOW,
  };

  const detailsByThread = new Map<string, AgentThreadDetailResponseDto>([
    [
      THREAD_A_ID,
      {
        thread: initialThread,
        messages: [
          {
            id: '12121212-1212-4121-8121-121212121212',
            thread_id: THREAD_A_ID,
            run_id: null,
            owner_id: 'demo',
            role: 'owner',
            agent_id: null,
            target_agent_id: null,
            agent_handle: null,
            target_agent_handle: 'lead',
            content: 'Hello from existing thread',
            metadata: {},
            created_at: NOW,
          },
        ],
        runs: [],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [],
      },
    ],
  ]);

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads(() => HttpResponse.json({ items: threads })),
    handleCreateAgentThread(() => {
      const created: AgentThreadResponseDto = {
        id: THREAD_B_ID,
        owner_id: 'demo',
        title: '',
        created_at: NOW,
        updated_at: NOW,
      };
      threads = [created, ...threads];
      detailsByThread.set(THREAD_B_ID, {
        thread: created,
        messages: [],
        runs: [],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [],
      });
      return HttpResponse.json(created, { status: 201 });
    }),
    handleGetAgentThread(({ params }) => {
      const detail = detailsByThread.get(params.threadId);
      if (!detail) {
        return problemResponse({ title: 'Not Found', status: 404, detail: 'missing' });
      }
      return HttpResponse.json(detail);
    }),
    handleDeleteAgentThread(({ params }) => {
      threads = threads.filter((t) => t.id !== params.threadId);
      detailsByThread.delete(params.threadId);
      return new HttpResponse(null, { status: 204 });
    }),
    handleStartAgentRun(async ({ params, request }) => {
      const payload = zStartAgentRunBody.parse(await request.json());
      const ownerMessage: AgentThreadDetailResponseDto['messages'][number] = {
        id: OWNER_MSG_ID,
        thread_id: params.threadId,
        run_id: RUN_ID,
        owner_id: 'demo',
        role: 'owner',
        agent_id: null,
        target_agent_id: '22222222-2222-4222-8222-222222222222',
        agent_handle: null,
        target_agent_handle: 'researcher',
        content: payload.content,
        metadata: {},
        created_at: NOW,
      };
      const agentMessage: AgentThreadDetailResponseDto['messages'][number] = {
        id: AGENT_MSG_ID,
        thread_id: params.threadId,
        run_id: RUN_ID,
        owner_id: 'demo',
        role: 'agent',
        agent_id: '22222222-2222-4222-8222-222222222222',
        target_agent_id: null,
        agent_handle: 'researcher',
        target_agent_handle: null,
        content: 'Parallel Sub-Agent audit complete with zero regressions.',
        metadata: {},
        created_at: NOW,
      };
      const existing = detailsByThread.get(params.threadId);
      if (existing) {
        detailsByThread.set(params.threadId, {
          ...existing,
          messages: [...existing.messages, ownerMessage, agentMessage],
          runs: [completedRun],
          steps: [recordedStep],
          sub_agent_spans: [completedSpan],
        });
      }
      return HttpResponse.json(
        {
          run: { ...completedRun, status: 'queued' },
          owner_message: ownerMessage,
        },
        { status: 201 },
      );
    }),
    handleStreamAgentRunEvents(() => {
      const sseBody = encodeSse([
        {
          seq: 1,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'run_started',
          root_agent_handle: 'lead',
          active_skill_handles: ['deep-research'],
          max_hops: 3,
          max_steps: 12,
        },
        {
          seq: 2,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'sub_agent_spawned',
          span: { ...completedSpan, status: 'running', result_text: '' },
        },
        {
          seq: 3,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'sub_agent_updated',
          span: completedSpan,
        },
        {
          seq: 4,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'step_recorded',
          step: recordedStep,
        },
        {
          seq: 5,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'token_delta',
          agent_handle: 'researcher',
          message_id: AGENT_MSG_ID,
          delta: 'Parallel Sub-Agent audit complete with zero regressions.',
        },
        {
          seq: 6,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'message_created',
          message: {
            id: AGENT_MSG_ID,
            thread_id: THREAD_B_ID,
            run_id: RUN_ID,
            owner_id: 'demo',
            role: 'agent',
            agent_id: '22222222-2222-4222-8222-222222222222',
            target_agent_id: null,
            agent_handle: 'researcher',
            target_agent_handle: null,
            content: 'Parallel Sub-Agent audit complete with zero regressions.',
            metadata: {},
            created_at: NOW,
          },
        },
        {
          seq: 7,
          run_id: RUN_ID,
          thread_id: THREAD_B_ID,
          timestamp: NOW,
          type: 'run_completed',
          run: completedRun,
        },
      ]);
      return new HttpResponse(sseBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }),
    handleGetAgentRun({
      body: {
        run: completedRun,
        messages: [],
        steps: [recordedStep],
        sub_agent_spans: [completedSpan],
        tool_approvals: [],
      },
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  // Existing thread message is hydrated immediately.
  await expect.element(screen.getByText('Hello from existing thread')).toBeVisible();

  // Create a fresh thread and verify empty chat state.
  await screen.getByRole('button', { name: 'New Thread' }).click();
  await expect.element(screen.getByText(/No messages yet/i)).toBeVisible();

  // Typing `@res` opens @handle autocomplete and clicking inserts `@researcher `.
  const composer = screen.getByLabelText('Mission prompt');
  await composer.fill('@res');
  await expect
    .element(screen.getByRole('list', { name: 'Agent @handle suggestions' }))
    .toBeVisible();
  await screen.getByRole('button', { name: /@researcher.*Research Analyst/i }).click();
  await expect.element(composer).toHaveValue('@researcher ');

  // Send mission and verify streamed SSE message, Live Trace counters, and collapsible Sub-Agent span.
  await composer.fill('@researcher run parallel audit');
  await screen.getByRole('button', { name: 'Send mission' }).click();

  await expect
    .element(screen.getByText('Parallel Sub-Agent audit complete with zero regressions.'))
    .toBeVisible();
  await expect.element(screen.getByText('Hops: 1/3')).toBeVisible();
  await expect.element(screen.getByText('Steps: 2/12')).toBeVisible();
  await expect.element(screen.getByText('Security & Isolation Worker')).toBeVisible();

  // Expand the Sub-Agent Span to verify isolated task and rolled-up result.
  await screen.getByRole('button', { name: 'Show details' }).click();
  await expect
    .element(screen.getByText('Zero cross-Owner leaks detected across Agent HQ tables.'))
    .toBeVisible();
});

test('cancels an active streaming Agent Run when Stop run is clicked', async ({ api }) => {
  setTestLocale('en');
  let cancelCalled = false;

  const thread: AgentThreadResponseDto = {
    id: THREAD_A_ID,
    owner_id: 'demo',
    title: 'Long Mission',
    created_at: NOW,
    updated_at: NOW,
  };

  const runningRun: AgentRunResponseDto = {
    id: RUN_ID,
    thread_id: THREAD_A_ID,
    owner_id: 'demo',
    root_agent_id: '11111111-1111-4111-8111-111111111111',
    status: 'running',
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

  const cancelledRun: AgentRunResponseDto = {
    ...runningRun,
    status: 'cancelled',
    error_message: 'Cancelled by Owner',
    completed_at: NOW,
  };

  let currentRun = runningRun;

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
        tool_approvals: [],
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
                  thread_id: THREAD_A_ID,
                  timestamp: NOW,
                  type: 'run_started',
                  root_agent_handle: 'lead',
                  active_skill_handles: [],
                  max_hops: 3,
                  max_steps: 12,
                },
                {
                  seq: 2,
                  run_id: RUN_ID,
                  thread_id: THREAD_A_ID,
                  timestamp: NOW,
                  type: 'token_delta',
                  agent_handle: 'lead',
                  message_id: AGENT_MSG_ID,
                  delta: 'Streaming partial output…',
                },
              ]),
            ),
          );
          request.signal.addEventListener('abort', () => {
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          });
        },
      });
      return new HttpResponse(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }),
    handleCancelAgentRun(() => {
      cancelCalled = true;
      currentRun = cancelledRun;
      return HttpResponse.json(cancelledRun);
    }),
    handleGetAgentRun(() =>
      HttpResponse.json({
        run: currentRun,
        messages: [],
        steps: [],
        sub_agent_spans: [],
        tool_approvals: [],
      }),
    ),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByText('Streaming partial output…')).toBeVisible();
  const stopButton = screen.getByRole('button', { name: 'Stop run' });
  await expect.element(stopButton).toBeVisible();
  await stopButton.click();

  await expect.poll(() => cancelCalled).toBe(true);
  await expect.element(screen.getByText('Cancelled')).toBeVisible();
});

test('renders Vietnamese labels when locale is vi', async ({ api }) => {
  setTestLocale('vi');

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleListAgentThreads({ body: { items: [] } }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByText('Trò chuyện Nhiệm vụ')).toBeVisible();
  await expect.element(screen.getByText('Nhật ký Trực tiếp & Cây Sub-Agent')).toBeVisible();
  await expect.element(screen.getByRole('heading', { name: 'Đội ngũ Agent' })).toBeVisible();
  await expect.element(screen.getByText('Kệ Skill')).toBeVisible();
  await expect.element(screen.getByText('Trạm Connector')).toBeVisible();
  await expect.element(screen.getByText('Cần phê duyệt')).toBeVisible();
});
