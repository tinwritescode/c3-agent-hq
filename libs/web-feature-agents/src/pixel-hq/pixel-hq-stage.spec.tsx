import type { AgentResponseDto } from '@c3/api-contract';
import { setTestLocale } from '@c3/web-i18n/testing';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';

import type { SubAgentSpanItem, ToolApprovalItem } from '../use-agent-run-stream';

import { CANVAS_HEIGHT, CANVAS_WIDTH, type ConnectorStationKind } from './office-map';
import type { ConnectorItem } from './office-simulation';
import { PixelHqStageHost } from './pixel-hq-stage-host';

const NOW = '2026-12-22T09:00:00Z';

const AGENTS: readonly AgentResponseDto[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    owner_id: 'demo',
    handle: 'lead',
    name: 'Engineering Lead',
    role: 'Coordinates missions',
    instructions: 'Lead',
    avatar_key: 'lead',
    desk_slot: 0,
    is_seeded: true,
    skill_ids: [],
    skill_handles: ['architecture-review'],
    connector_slugs: ['c3-workspace'],
    created_at: NOW,
    updated_at: NOW,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    owner_id: 'demo',
    handle: 'researcher',
    name: 'Research Analyst',
    role: 'Investigates Notes',
    instructions: 'Research',
    avatar_key: 'researcher',
    desk_slot: 1,
    is_seeded: true,
    skill_ids: [],
    skill_handles: ['deep-research'],
    connector_slugs: ['ops-mcp'],
    created_at: NOW,
    updated_at: NOW,
  },
];

const CONNECTORS: readonly ConnectorItem[] = [
  {
    id: '44444444-4444-4444-8444-444444444444',
    owner_id: 'demo',
    slug: 'c3-workspace',
    name: 'C3 Workspace',
    kind: 'c3_workspace',
    description: 'Notes & Attachments',
    config: {},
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
    description: 'MCP server',
    config: {},
    header_keys: [],
    approval_policy: 'auto',
    enabled: true,
    is_builtin: true,
    created_at: NOW,
    updated_at: NOW,
  },
];

describe('PixelHqStageHost', () => {
  it('lazy-loads the pixel canvas, handles SSE transitions, approval alert, station selection, and Director controls', async () => {
    setTestLocale('en');
    const onSelectAgent = vi.fn<(agent: AgentResponseDto) => void>();
    const onSelectSubAgent = vi.fn<(spanId: string) => void>();
    const onSelectSkills = vi.fn<() => void>();
    const onSelectConnector = vi.fn<(kind: ConnectorStationKind) => void>();
    const onFocusApproval = vi.fn<(approval: ToolApprovalItem) => void>();

    const activeSpan: SubAgentSpanItem = {
      id: 'span-hot-1',
      run_id: 'run-1',
      owner_id: 'demo',
      parent_agent_id: AGENTS[0]?.id ?? null,
      parent_agent_handle: 'lead',
      label: 'Parallel Audit Worker',
      task: 'Inspect security headers',
      status: 'running',
      result_text: '',
      metadata: {},
      started_at: NOW,
      completed_at: null,
      created_at: NOW,
    };

    const pendingApproval: ToolApprovalItem = {
      id: 'approval-pending-1',
      run_id: 'run-1',
      owner_id: 'demo',
      agent_id: AGENTS[0]?.id ?? null,
      agent_handle: AGENTS[0]?.handle ?? null,
      connector_id: CONNECTORS[0]?.id ?? null,
      connector_slug: CONNECTORS[0]?.slug ?? null,
      connector_name: CONNECTORS[0]?.name ?? null,
      tool_name: 'create_note',
      arguments: { title: 'Postmortem' },
      status: 'pending',
      decision_note: '',
      result: {},
      created_at: NOW,
      decided_at: null,
    };

    const screen = await render(
      <PixelHqStageHost
        agents={AGENTS}
        connectors={CONNECTORS}
        skillsCount={3}
        activeSkillHandles={['deep-research']}
        isStreaming={true}
        agentStates={{
          researcher: { state: 'thinking', detail: 'Analyzing' },
        }}
        activeHandoff={undefined}
        activeToolCall={undefined}
        subAgentSpans={[activeSpan]}
        toolApprovals={[pendingApproval]}
        onSelectAgent={onSelectAgent}
        onSelectSubAgent={onSelectSubAgent}
        onSelectSkills={onSelectSkills}
        onSelectConnector={onSelectConnector}
        onFocusApproval={onFocusApproval}
      />,
    );

    // Canvas mounts cleanly with integer pixel dimensions
    await expect.element(screen.getByText('Live Agent HQ Floor')).toBeVisible();
    const canvas = screen.container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas?.width).toBe(CANVAS_WIDTH);
    expect(canvas?.height).toBe(CANVAS_HEIGHT);

    // Pending amber Tool Approval banner & station alert badge appear
    await expect.element(screen.getByText('Tool Approval pending: create_note')).toBeVisible();
    await screen.getByRole('button', { name: 'Review Tool Approval' }).click();
    expect(onFocusApproval).toHaveBeenCalledWith(pendingApproval);

    // Accessible HUD reflects live Agent state, active Hot-Desk Sub-Agent, and interactive stations
    await expect.element(screen.getByText('Thinking…')).toBeVisible();
    await expect.element(screen.getByText('Waiting approval')).toBeVisible();
    await expect.element(screen.getByText('1/3')).toBeVisible();

    await screen
      .getByRole('region', { name: 'Agent stations' })
      .getByRole('button', { name: /@researcher/i })
      .click();
    expect(onSelectAgent).toHaveBeenCalledWith(AGENTS[1]);

    await screen.getByRole('button', { name: 'Parallel Audit Worker' }).click();
    expect(onSelectSubAgent).toHaveBeenCalledWith('span-hot-1');

    await screen.getByRole('button', { name: /Skill Bookshelf/i }).click();
    expect(onSelectSkills).toHaveBeenCalledTimes(1);

    await screen.getByRole('button', { name: /MCP Server Rack/i }).click();
    expect(onSelectConnector).toHaveBeenCalledWith('mcp_http');

    // Director controls move & reset Director coordinates
    await expect.element(screen.getByText('Director (11, 10)')).toBeVisible();
    await screen.getByRole('button', { name: 'Move Director right' }).click();
    await expect.element(screen.getByText('Director (12, 10)')).toBeVisible();

    // Keyboard steering when stage is focused
    const stageButton = screen.getByRole('button', {
      name: 'Interactive Agent HQ top-down pixel office',
    });
    const stageEl = stageButton.element();
    if (!(stageEl instanceof HTMLElement)) {
      throw new Error('Expected stage button to be an HTMLElement');
    }
    stageEl.focus();
    stageEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
    await expect.element(screen.getByText('Director (12, 9)')).toBeVisible();

    // Reset brings Director back to spawn
    await screen.getByRole('button', { name: 'Center Director' }).click();
    await expect.element(screen.getByText('Director (11, 10)')).toBeVisible();
  });

  it('supports direct canvas hit-testing on Agents and floor tiles without hijacking textarea typing', async () => {
    setTestLocale('en');
    const onSelectAgent = vi.fn<(agent: AgentResponseDto) => void>();

    const screen = await render(
      <div>
        <textarea aria-label="Chat input" />
        <PixelHqStageHost
          agents={AGENTS}
          connectors={CONNECTORS}
          skillsCount={2}
          activeSkillHandles={[]}
          isStreaming={false}
          agentStates={{}}
          activeHandoff={undefined}
          activeToolCall={undefined}
          subAgentSpans={[]}
          toolApprovals={[]}
          onSelectAgent={onSelectAgent}
        />
      </div>,
    );

    await expect.element(screen.getByText('Director (11, 10)')).toBeVisible();

    // Typing WASD inside an external textarea must not steer the Director.
    const textarea = screen.getByLabelText('Chat input');
    await textarea.fill('wasd');
    await expect.element(screen.getByText('Director (11, 10)')).toBeVisible();

    // Direct canvas click over @lead's desk seat tile (3, 6) in the 24x16 grid selects @lead.
    const stageButton = screen.getByRole('button', {
      name: 'Interactive Agent HQ top-down pixel office',
    });
    const buttonEl = stageButton.element();
    const canvas = screen.container.querySelector('canvas');
    if (!(buttonEl instanceof HTMLElement) || canvas === null) {
      throw new Error('Expected stage button and canvas');
    }
    const rect = canvas.getBoundingClientRect();
    const leadClientX = rect.left + (3.5 / 24) * rect.width;
    const leadClientY = rect.top + (6.5 / 16) * rect.height;
    buttonEl.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        detail: 1,
        clientX: leadClientX,
        clientY: leadClientY,
      }),
    );
    expect(onSelectAgent).toHaveBeenCalledWith(AGENTS[0]);
  });

  it('renders Vietnamese station labels when locale is vi', async () => {
    setTestLocale('vi');

    const screen = await render(
      <PixelHqStageHost
        agents={AGENTS}
        connectors={CONNECTORS}
        skillsCount={2}
        activeSkillHandles={[]}
        isStreaming={false}
        agentStates={{}}
        activeHandoff={undefined}
        activeToolCall={undefined}
        subAgentSpans={[]}
        toolApprovals={[]}
        onSelectAgent={() => {}}
      />,
    );

    await expect.element(screen.getByText('Sàn văn phòng Agent HQ trực tiếp')).toBeVisible();
    await expect.element(screen.getByText('Kệ sách Skill')).toBeVisible();
    await expect.element(screen.getByText('Kho lưu trữ ghi chú C3')).toBeVisible();
    await expect.element(screen.getByText('Tủ máy chủ MCP')).toBeVisible();
    await expect.element(screen.getByText('Trạm đầu cuối Webhook')).toBeVisible();
  });
});
