import type { AgentResponseDto } from '@c3/api-contract';
import { describe, expect, it } from 'vitest';

import type { SubAgentSpanItem, ToolApprovalItem } from '../use-agent-run-stream';

import {
  DIRECTOR_SPAWN_TILE,
  getConnectorStation,
  HOT_DESKS,
  MEETING_TABLE,
  SKILL_BOOKSHELF,
  SPECIALIST_DESKS,
} from './office-map';
import {
  commandDirectorStep,
  commandDirectorWalkTo,
  type ConnectorItem,
  createOfficeSimulation,
  hitTestSimulation,
  type OfficeSyncInput,
  resetDirectorPosition,
  stepOfficeSimulation,
  syncOfficeSimulation,
} from './office-simulation';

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
    role: 'Investigates Notes',
    instructions: 'Research',
    avatar_key: 'researcher',
    desk_slot: 1,
    is_seeded: true,
    skill_ids: [],
    skill_handles: ['deep-research'],
    connector_slugs: ['c3-workspace', 'ops-mcp', 'release-webhook'],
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
  {
    id: '66666666-6666-4666-8666-666666666666',
    owner_id: 'demo',
    slug: 'release-webhook',
    name: 'Release Webhook',
    kind: 'http_webhook',
    description: 'Webhook relay',
    config: {},
    header_keys: [],
    approval_policy: 'require_approval',
    enabled: true,
    is_builtin: false,
    created_at: NOW,
    updated_at: NOW,
  },
];

function baseInput(overrides: Partial<OfficeSyncInput> = {}): OfficeSyncInput {
  return {
    agents: AGENTS,
    connectors: CONNECTORS,
    activeSkillHandles: [],
    agentStates: {},
    activeHandoff: undefined,
    activeToolCall: undefined,
    subAgentSpans: [],
    toolApprovals: [],
    ...overrides,
  };
}

describe('office simulation SSE synchronization', () => {
  it('places Agents at their home desk seats and animates @mention handoff huddles at the Meeting Table', () => {
    let sim = createOfficeSimulation(baseInput());
    expect(sim.agents).toHaveLength(2);
    expect(sim.agents[0]?.homeTile).toEqual(SPECIALIST_DESKS[0]?.seatTile);
    expect(sim.agents[0]?.activity).toBe('idle');

    // Trigger @mention handoff from @lead -> @researcher
    sim = syncOfficeSimulation(
      sim,
      baseInput({
        activeHandoff: {
          fromHandle: 'lead',
          toHandle: 'researcher',
          reason: 'Inspect telemetry',
          hopCount: 1,
        },
      }),
    );

    expect(sim.isHuddleActive).toBe(true);
    const lead = sim.agents.find((a) => a.handle === 'lead');
    const researcher = sim.agents.find((a) => a.handle === 'researcher');
    expect(lead?.path.length).toBeGreaterThan(0);
    expect(lead?.activity).toBe('walking');
    expect(lead?.speechBubble).toEqual({ kind: 'handoff', toHandle: 'researcher' });
    expect(lead?.targetTile).toEqual(MEETING_TABLE.huddleTiles[0]);
    expect(researcher?.targetTile).toEqual(MEETING_TABLE.huddleTiles[1]);

    // Step simulation until both arrive at the Meeting Table
    for (let i = 0; i < 80; i += 1) {
      sim = stepOfficeSimulation(sim, 0.08, false);
    }

    const arrivedLead = sim.agents.find((a) => a.handle === 'lead');
    const arrivedResearcher = sim.agents.find((a) => a.handle === 'researcher');
    expect(arrivedLead?.x).toBe(MEETING_TABLE.huddleTiles[0]?.col);
    expect(arrivedLead?.y).toBe(MEETING_TABLE.huddleTiles[0]?.row);
    expect(arrivedLead?.activity).toBe('delegating');
    expect(arrivedResearcher?.activity).toBe('thinking');
  });

  it('spawns mini Sub-Agents at Hot-Desks during parallel fan-out and fades them out on completion', () => {
    const runningSpan: SubAgentSpanItem = {
      id: 'span-1',
      run_id: 'run-1',
      owner_id: 'demo',
      parent_agent_id: AGENTS[0]?.id ?? null,
      parent_agent_handle: 'lead',
      label: 'Security Worker',
      task: 'Audit auth',
      status: 'running',
      result_text: '',
      metadata: {},
      started_at: NOW,
      completed_at: null,
      created_at: NOW,
    };

    let sim = createOfficeSimulation(baseInput({ subAgentSpans: [runningSpan] }));
    expect(sim.subAgents).toHaveLength(1);
    expect(sim.subAgents[0]?.x).toBe(HOT_DESKS[0]?.seatTile.col);
    expect(sim.subAgents[0]?.y).toBe(HOT_DESKS[0]?.seatTile.row);
    expect(sim.agents[0]?.activity).toBe('delegating');

    // Mark span completed and advance simulation until faded out
    sim = syncOfficeSimulation(
      sim,
      baseInput({ subAgentSpans: [{ ...runningSpan, status: 'completed' }] }),
    );
    expect(sim.subAgents).toHaveLength(1);
    expect(sim.subAgents[0]?.status).toBe('completed');

    for (let i = 0; i < 40; i += 1) {
      sim = stepOfficeSimulation(sim, 0.1, false);
    }
    expect(sim.subAgents).toHaveLength(0);
  });

  it('walks an Agent to the matching Connector Station with packets and raises amber alert on pending Tool Approval', () => {
    let sim = createOfficeSimulation(baseInput());

    // Active MCP tool call
    sim = syncOfficeSimulation(
      sim,
      baseInput({
        activeToolCall: {
          agentHandle: 'researcher',
          connectorSlug: 'ops-mcp',
          toolName: 'search_metrics',
          status: 'running',
          summary: 'Querying metrics',
        },
      }),
    );

    const researcher = sim.agents.find((a) => a.handle === 'researcher');
    expect(researcher?.connectorKind).toBe('mcp_http');
    expect(researcher?.targetTile).toEqual(getConnectorStation('mcp_http').interactTile);
    expect(sim.connectorStations.mcp_http.isActive).toBe(true);

    // Step simulation -> animated packets are emitted
    sim = stepOfficeSimulation(sim, 0.05, false);
    expect(sim.packets.length).toBeGreaterThan(0);
    expect(sim.packets[0]?.connectorKind).toBe('mcp_http');

    // Pending Tool Approval on C3 Notes Archive
    const pendingApproval: ToolApprovalItem = {
      id: 'approval-1',
      run_id: 'run-1',
      owner_id: 'demo',
      agent_id: AGENTS[0]?.id ?? null,
      agent_handle: AGENTS[0]?.handle ?? null,
      connector_id: CONNECTORS[0]?.id ?? null,
      connector_slug: CONNECTORS[0]?.slug ?? null,
      connector_name: CONNECTORS[0]?.name ?? null,
      tool_name: 'create_note',
      arguments: { title: 'Audit' },
      status: 'pending',
      decision_note: '',
      result: {},
      created_at: NOW,
      decided_at: null,
    };

    sim = syncOfficeSimulation(sim, baseInput({ toolApprovals: [pendingApproval] }));
    const lead = sim.agents.find((a) => a.handle === 'lead');
    expect(lead?.activity).toBe('waiting_approval');
    expect(lead?.connectorKind).toBe('c3_workspace');
    expect(sim.connectorStations.c3_workspace.pendingCount).toBe(1);
    expect(sim.connectorStations.c3_workspace.pendingApprovalId).toBe('approval-1');
  });

  it('steers the Director via keyboard steps and A* click-to-walk, and hit-tests all stations', () => {
    let sim = createOfficeSimulation(baseInput());
    expect(sim.director.x).toBe(DIRECTOR_SPAWN_TILE.col);
    expect(sim.director.y).toBe(DIRECTOR_SPAWN_TILE.row);

    // Step right into open floor
    sim = commandDirectorStep(sim, 1, 0);
    expect(sim.director.x).toBe(DIRECTOR_SPAWN_TILE.col + 1);
    expect(sim.director.facing).toBe('right');

    // Reset returns to center spawn
    sim = resetDirectorPosition(sim);
    expect(sim.director.x).toBe(DIRECTOR_SPAWN_TILE.col);

    // Click-to-walk on walkable corridor tile
    sim = commandDirectorWalkTo(sim, { col: 11, row: 3 });
    expect(sim.director.path.length).toBeGreaterThan(0);
    sim = stepOfficeSimulation(sim, 0.05, true); // reducedMotion snaps to destination
    expect(sim.director.x).toBe(11);
    expect(sim.director.y).toBe(3);

    // Hit testing agents, bookshelf, connector stations, and open floor
    const leadSeat = SPECIALIST_DESKS[0]?.seatTile ?? { col: 3, row: 6 };
    expect(hitTestSimulation(sim, leadSeat.col + 0.5, leadSeat.row + 0.5)).toEqual({
      kind: 'agent',
      handle: 'lead',
      agentId: AGENTS[0]?.id,
    });
    expect(
      hitTestSimulation(
        sim,
        (SKILL_BOOKSHELF.tiles[0]?.col ?? 2) + 0.5,
        (SKILL_BOOKSHELF.tiles[0]?.row ?? 1) + 0.5,
      ),
    ).toEqual({ kind: 'skills' });
    const webhookTile = getConnectorStation('http_webhook').tiles[0] ?? { col: 19, row: 1 };
    expect(hitTestSimulation(sim, webhookTile.col + 0.5, webhookTile.row + 0.5)).toEqual({
      kind: 'connector',
      connectorKind: 'http_webhook',
    });
    expect(hitTestSimulation(sim, 11.5, 10.5)).toEqual({
      kind: 'floor',
      tile: { col: 11, row: 10 },
    });
  });
});
