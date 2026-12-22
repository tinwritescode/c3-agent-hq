import type { AgentResponseDto, ConnectorListResponseDto } from '@c3/api-contract';

import type {
  AgentLiveHandoff,
  AgentLiveStatus,
  AgentLiveToolCall,
  SubAgentSpanItem,
  ToolApprovalItem,
} from '../use-agent-run-stream';

import {
  CONNECTOR_STATIONS,
  type ConnectorStationKind,
  deskForSlot,
  DIRECTOR_SPAWN_TILE,
  getConnectorStation,
  HOT_DESKS,
  isOfficeTileWalkable,
  MEETING_TABLE,
  OFFICE_PATHFINDING_GRID,
  SKILL_BOOKSHELF,
  SPECIALIST_DESKS,
} from './office-map';
import { findPath, type GridPoint, pointKey, samePoint } from './pathfinding';

export type ConnectorItem = ConnectorListResponseDto['items'][number];
export type AvatarKey = AgentResponseDto['avatar_key'];

export type AgentVisualActivity =
  | 'idle'
  | 'thinking'
  | 'walking'
  | 'delegating'
  | 'using_connector'
  | 'waiting_approval'
  | 'completed'
  | 'error';

export type FacingDirection = 'up' | 'down' | 'left' | 'right';

export type SpeechBubbleSpec =
  | { readonly kind: 'thinking' }
  | { readonly kind: 'handoff'; readonly toHandle: string }
  | { readonly kind: 'delegating' }
  | { readonly kind: 'using_connector'; readonly connectorKind: ConnectorStationKind }
  | { readonly kind: 'waiting_approval' }
  | { readonly kind: 'completed' }
  | { readonly kind: 'error' };

export type PixelHqSelection =
  | { readonly kind: 'agent'; readonly handle: string; readonly agentId: string }
  | { readonly kind: 'sub_agent'; readonly spanId: string }
  | { readonly kind: 'skills' }
  | { readonly kind: 'connector'; readonly connectorKind: ConnectorStationKind }
  | { readonly kind: 'meeting_table' };

export type PixelHqHitResult =
  | PixelHqSelection
  | { readonly kind: 'floor'; readonly tile: GridPoint }
  | { readonly kind: 'none' };

export interface SimulatedAgent {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatarKey: AvatarKey;
  readonly deskSlot: number;
  readonly homeTile: GridPoint;
  readonly x: number;
  readonly y: number;
  readonly targetTile: GridPoint;
  readonly path: readonly GridPoint[];
  readonly facing: FacingDirection;
  readonly activity: AgentVisualActivity;
  readonly targetActivity: AgentVisualActivity;
  readonly speechBubble: SpeechBubbleSpec | undefined;
  readonly connectorKind: ConnectorStationKind | undefined;
  readonly skillBadgeCount: number;
  readonly walkCycle: number;
}

export interface SimulatedSubAgent {
  readonly id: string;
  readonly label: string;
  readonly parentHandle: string | undefined;
  readonly hotDeskIndex: number;
  readonly x: number;
  readonly y: number;
  readonly status: SubAgentSpanItem['status'];
  readonly opacity: number;
  readonly fadeOutRemaining: number;
}

export interface SimulatedPacket {
  readonly id: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly progress: number;
  readonly connectorKind: ConnectorStationKind;
}

export interface SimulatedDirector {
  readonly x: number;
  readonly y: number;
  readonly targetTile: GridPoint;
  readonly path: readonly GridPoint[];
  readonly facing: FacingDirection;
  readonly walkCycle: number;
  readonly isMoving: boolean;
}

export interface ConnectorStationState {
  readonly kind: ConnectorStationKind;
  readonly isActive: boolean;
  readonly pendingApprovalId: string | undefined;
  readonly pendingToolName: string | undefined;
  readonly pendingCount: number;
}

export interface OfficeSimulationState {
  readonly agents: readonly SimulatedAgent[];
  readonly subAgents: readonly SimulatedSubAgent[];
  readonly packets: readonly SimulatedPacket[];
  readonly director: SimulatedDirector;
  readonly connectorStations: Readonly<Record<ConnectorStationKind, ConnectorStationState>>;
  readonly activeSkillCount: number;
  readonly isHuddleActive: boolean;
  readonly huddleLabel: string | undefined;
  readonly clock: number;
  readonly packetCooldown: number;
  readonly packetSeq: number;
}

export interface OfficeSyncInput {
  readonly agents: readonly AgentResponseDto[];
  readonly connectors: readonly ConnectorItem[];
  readonly activeSkillHandles: readonly string[];
  readonly agentStates: Readonly<Record<string, AgentLiveStatus>>;
  readonly activeHandoff: AgentLiveHandoff | undefined;
  readonly activeToolCall: AgentLiveToolCall | undefined;
  readonly subAgentSpans: readonly SubAgentSpanItem[];
  readonly toolApprovals: readonly ToolApprovalItem[];
}

const AGENT_SPEED_TILES_PER_SEC = 4.5;
const DIRECTOR_SPEED_TILES_PER_SEC = 5.4;
const PACKET_SPEED_PER_SEC = 1.6;
const PACKET_INTERVAL_SEC = 0.48;
const SUB_AGENT_FADE_SEC = 2.4;

function resolveConnectorKindBySlug(
  slug: string | undefined,
  connectors: readonly ConnectorItem[],
): ConnectorStationKind {
  if (slug !== undefined) {
    const found = connectors.find((item) => item.slug === slug);
    if (found !== undefined) {
      return found.kind;
    }
    const lower = slug.toLowerCase();
    if (lower.includes('mcp')) {
      return 'mcp_http';
    }
    if (lower.includes('webhook') || lower.includes('http')) {
      return 'http_webhook';
    }
  }
  return 'c3_workspace';
}

function resolveConnectorKindById(
  connectorId: string | null,
  connectors: readonly ConnectorItem[],
): ConnectorStationKind {
  if (connectorId !== null) {
    const found = connectors.find((item) => item.id === connectorId);
    if (found !== undefined) {
      return found.kind;
    }
  }
  return 'c3_workspace';
}

function directionBetween(fromX: number, fromY: number, toX: number, toY: number): FacingDirection {
  const dx = toX - fromX;
  const dy = toY - fromY;
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx >= 0 ? 'right' : 'left';
  }
  return dy >= 0 ? 'down' : 'up';
}

function emptyConnectorStations(): Record<ConnectorStationKind, ConnectorStationState> {
  return {
    c3_workspace: {
      kind: 'c3_workspace',
      isActive: false,
      pendingApprovalId: undefined,
      pendingToolName: undefined,
      pendingCount: 0,
    },
    mcp_http: {
      kind: 'mcp_http',
      isActive: false,
      pendingApprovalId: undefined,
      pendingToolName: undefined,
      pendingCount: 0,
    },
    http_webhook: {
      kind: 'http_webhook',
      isActive: false,
      pendingApprovalId: undefined,
      pendingToolName: undefined,
      pendingCount: 0,
    },
  };
}

function createInitialDirector(): SimulatedDirector {
  return {
    x: DIRECTOR_SPAWN_TILE.col,
    y: DIRECTOR_SPAWN_TILE.row,
    targetTile: DIRECTOR_SPAWN_TILE,
    path: [],
    facing: 'up',
    walkCycle: 0,
    isMoving: false,
  };
}

export function createOfficeSimulation(input: OfficeSyncInput): OfficeSimulationState {
  const initial: OfficeSimulationState = {
    agents: [],
    subAgents: [],
    packets: [],
    director: createInitialDirector(),
    connectorStations: emptyConnectorStations(),
    activeSkillCount: 0,
    isHuddleActive: false,
    huddleLabel: undefined,
    clock: 0,
    packetCooldown: 0,
    packetSeq: 0,
  };
  return syncOfficeSimulation(initial, input);
}

/**
 * Reconciles live SSE snapshot state (agents, handoffs, sub-agents, tool calls, pending approvals)
 * with the current office simulation, computing A* paths whenever an Agent's destination changes.
 */
export function syncOfficeSimulation(
  prev: OfficeSimulationState,
  input: OfficeSyncInput,
): OfficeSimulationState {
  const prevAgentsById = new Map<string, SimulatedAgent>(
    prev.agents.map((agent) => [agent.id, agent]),
  );

  const pendingApprovals = input.toolApprovals.filter((approval) => approval.status === 'pending');
  const stations = emptyConnectorStations();

  for (const approval of pendingApprovals) {
    const kind = resolveConnectorKindById(approval.connector_id, input.connectors);
    const current = stations[kind];
    stations[kind] = {
      ...current,
      pendingApprovalId: current.pendingApprovalId ?? approval.id,
      pendingToolName: current.pendingToolName ?? approval.tool_name,
      pendingCount: current.pendingCount + 1,
    };
  }

  const activeSubAgentParents = new Set<string>();
  for (const span of input.subAgentSpans) {
    if (
      (span.status === 'queued' || span.status === 'running') &&
      span.parent_agent_handle !== null
    ) {
      activeSubAgentParents.add(span.parent_agent_handle);
    }
  }

  const claimedDestinations = new Set<string>();
  const nextAgents: SimulatedAgent[] = [];

  for (let index = 0; index < input.agents.length; index += 1) {
    const dto = input.agents[index];
    if (dto === undefined) {
      continue;
    }
    const existing = prevAgentsById.get(dto.id);
    const desk = deskForSlot(dto.desk_slot >= 0 ? dto.desk_slot : index);
    const homeTile = desk.seatTile;
    const liveStatus = input.agentStates[dto.handle];
    const phase = liveStatus?.state;

    const agentPendingApproval = pendingApprovals.find((approval) => approval.agent_id === dto.id);
    const isToolCallAgent =
      input.activeToolCall !== undefined && input.activeToolCall.agentHandle === dto.handle;
    const isHandoffSource =
      input.activeHandoff !== undefined && input.activeHandoff.fromHandle === dto.handle;
    const isHandoffTarget =
      input.activeHandoff !== undefined && input.activeHandoff.toHandle === dto.handle;

    let desiredTile: GridPoint = homeTile;
    let targetActivity: AgentVisualActivity = 'idle';
    let speechBubble: SpeechBubbleSpec | undefined;
    let connectorKind: ConnectorStationKind | undefined;

    if (
      agentPendingApproval !== undefined ||
      phase === 'awaiting_approval' ||
      (isToolCallAgent && input.activeToolCall?.status === 'awaiting_approval')
    ) {
      connectorKind =
        agentPendingApproval !== undefined
          ? resolveConnectorKindById(agentPendingApproval.connector_id, input.connectors)
          : isToolCallAgent
            ? (input.activeToolCall?.connectorKind ??
              resolveConnectorKindBySlug(input.activeToolCall?.connectorSlug, input.connectors))
            : resolveConnectorKindBySlug(dto.connector_slugs[0], input.connectors);
      desiredTile = getConnectorStation(connectorKind).interactTile;
      targetActivity = 'waiting_approval';
      speechBubble = { kind: 'waiting_approval' };
      stations[connectorKind] = { ...stations[connectorKind], isActive: true };
    } else if (
      (isToolCallAgent && input.activeToolCall?.status === 'running') ||
      phase === 'using_tool'
    ) {
      connectorKind = isToolCallAgent
        ? (input.activeToolCall?.connectorKind ??
          resolveConnectorKindBySlug(input.activeToolCall?.connectorSlug, input.connectors))
        : resolveConnectorKindBySlug(dto.connector_slugs[0], input.connectors);
      desiredTile = getConnectorStation(connectorKind).interactTile;
      targetActivity = 'using_connector';
      speechBubble = { kind: 'using_connector', connectorKind };
      stations[connectorKind] = { ...stations[connectorKind], isActive: true };
    } else if (isHandoffSource && input.activeHandoff !== undefined) {
      desiredTile = MEETING_TABLE.huddleTiles[0] ?? homeTile;
      targetActivity = 'delegating';
      speechBubble = { kind: 'handoff', toHandle: input.activeHandoff.toHandle };
    } else if (isHandoffTarget) {
      desiredTile = MEETING_TABLE.huddleTiles[1] ?? homeTile;
      targetActivity = 'thinking';
      speechBubble = { kind: 'thinking' };
    } else if (phase === 'delegating' || activeSubAgentParents.has(dto.handle)) {
      desiredTile = homeTile;
      targetActivity = 'delegating';
      speechBubble = { kind: 'delegating' };
    } else if (phase === 'thinking' || phase === 'responding' || phase === 'handoff') {
      desiredTile = homeTile;
      targetActivity = 'thinking';
      speechBubble = { kind: 'thinking' };
    } else if (phase === 'done') {
      desiredTile = homeTile;
      targetActivity = 'completed';
      speechBubble = { kind: 'completed' };
    } else if (phase === 'error') {
      desiredTile = homeTile;
      targetActivity = 'error';
      speechBubble = { kind: 'error' };
    }

    const curX = existing?.x ?? homeTile.col;
    const curY = existing?.y ?? homeTile.row;
    const curGrid: GridPoint = { col: Math.round(curX), row: Math.round(curY) };

    const destinationChanged =
      existing === undefined || !samePoint(existing.targetTile, desiredTile);

    let nextPath: readonly GridPoint[] = existing?.path ?? [];
    let resolvedTarget = desiredTile;

    if (destinationChanged || (nextPath.length === 0 && !samePoint(curGrid, desiredTile))) {
      const fullPath = findPath(OFFICE_PATHFINDING_GRID, curGrid, desiredTile, claimedDestinations);
      nextPath = fullPath.slice(1);
      const lastPoint = fullPath[fullPath.length - 1];
      if (lastPoint !== undefined) {
        resolvedTarget = lastPoint;
      }
    }

    claimedDestinations.add(pointKey(resolvedTarget));

    const isEnRoute = nextPath.length > 0;
    const effectiveActivity: AgentVisualActivity =
      isEnRoute && targetActivity !== 'waiting_approval' ? 'walking' : targetActivity;

    nextAgents.push({
      id: dto.id,
      handle: dto.handle,
      name: dto.name,
      avatarKey: dto.avatar_key,
      deskSlot: desk.slot,
      homeTile,
      x: curX,
      y: curY,
      targetTile: resolvedTarget,
      path: nextPath,
      facing: existing?.facing ?? 'up',
      activity: effectiveActivity,
      targetActivity,
      speechBubble,
      connectorKind,
      skillBadgeCount: dto.skill_handles.length,
      walkCycle: existing?.walkCycle ?? 0,
    });
  }

  // Reconcile Sub-Agents at the 3 Hot-Desks.
  const prevSubById = new Map<string, SimulatedSubAgent>(
    prev.subAgents.map((sub) => [sub.id, sub]),
  );
  const nextSubAgents: SimulatedSubAgent[] = [];
  const usedHotDeskIndices = new Set<number>();

  const activeSpans = input.subAgentSpans.filter(
    (span) => span.status === 'queued' || span.status === 'running',
  );

  for (let i = 0; i < activeSpans.length && i < HOT_DESKS.length; i += 1) {
    const span = activeSpans[i];
    if (span === undefined) {
      continue;
    }
    const existing = prevSubById.get(span.id);
    const hotDeskIndex =
      existing !== undefined && !usedHotDeskIndices.has(existing.hotDeskIndex)
        ? existing.hotDeskIndex
        : (HOT_DESKS.find((hd) => !usedHotDeskIndices.has(hd.index))?.index ?? i);
    usedHotDeskIndices.add(hotDeskIndex);
    const zone = HOT_DESKS[hotDeskIndex] ?? HOT_DESKS[0];
    if (zone === undefined) {
      continue;
    }
    nextSubAgents.push({
      id: span.id,
      label: span.label,
      parentHandle: span.parent_agent_handle ?? undefined,
      hotDeskIndex,
      x: zone.seatTile.col,
      y: zone.seatTile.row,
      status: span.status,
      opacity: 1,
      fadeOutRemaining: SUB_AGENT_FADE_SEC,
    });
  }

  // Keep recently finished Sub-Agents fading out smoothly at their Hot-Desk.
  for (const prevSub of prev.subAgents) {
    if (nextSubAgents.some((item) => item.id === prevSub.id)) {
      continue;
    }
    if (usedHotDeskIndices.has(prevSub.hotDeskIndex)) {
      continue;
    }
    const updatedSpan = input.subAgentSpans.find((span) => span.id === prevSub.id);
    if (updatedSpan !== undefined && prevSub.fadeOutRemaining > 0) {
      usedHotDeskIndices.add(prevSub.hotDeskIndex);
      nextSubAgents.push({
        ...prevSub,
        status: updatedSpan.status,
      });
    }
  }

  const isHuddleActive = input.activeHandoff !== undefined;
  const huddleLabel =
    input.activeHandoff !== undefined
      ? `@${input.activeHandoff.fromHandle} → @${input.activeHandoff.toHandle}`
      : undefined;

  return {
    ...prev,
    agents: nextAgents,
    subAgents: nextSubAgents,
    connectorStations: stations,
    activeSkillCount: input.activeSkillHandles.length,
    isHuddleActive,
    huddleLabel,
  };
}

function advanceMover(
  x: number,
  y: number,
  path: readonly GridPoint[],
  facing: FacingDirection,
  walkCycle: number,
  speed: number,
  dtSeconds: number,
  reducedMotion: boolean,
): {
  readonly x: number;
  readonly y: number;
  readonly path: readonly GridPoint[];
  readonly facing: FacingDirection;
  readonly walkCycle: number;
  readonly moved: boolean;
} {
  if (path.length === 0) {
    return { x, y, path, facing, walkCycle: 0, moved: false };
  }

  if (reducedMotion) {
    const dest = path[path.length - 1];
    if (dest === undefined) {
      return { x, y, path: [], facing, walkCycle: 0, moved: false };
    }
    return {
      x: dest.col,
      y: dest.row,
      path: [],
      facing: directionBetween(x, y, dest.col, dest.row),
      walkCycle: 0,
      moved: true,
    };
  }

  let curX = x;
  let curY = y;
  let curFacing = facing;
  let remainingMove = speed * dtSeconds;
  let pathIndex = 0;

  while (pathIndex < path.length && remainingMove > 0) {
    const waypoint = path[pathIndex];
    if (waypoint === undefined) {
      break;
    }
    const dx = waypoint.col - curX;
    const dy = waypoint.row - curY;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.001) {
      curFacing = directionBetween(curX, curY, waypoint.col, waypoint.row);
    }
    if (dist <= remainingMove) {
      curX = waypoint.col;
      curY = waypoint.row;
      remainingMove -= dist;
      pathIndex += 1;
    } else {
      const ratio = remainingMove / dist;
      curX += dx * ratio;
      curY += dy * ratio;
      remainingMove = 0;
    }
  }

  const remainingPath = pathIndex > 0 ? path.slice(pathIndex) : path;
  return {
    x: curX,
    y: curY,
    path: remainingPath,
    facing: curFacing,
    walkCycle: (walkCycle + dtSeconds * 8) % (Math.PI * 2),
    moved: true,
  };
}

/**
 * Advances simulation clocks, walks Agents & Director along their A* paths, animates Connector
 * data packets, and fades completed Sub-Agents off Hot-Desks.
 */
export function stepOfficeSimulation(
  state: OfficeSimulationState,
  rawDtSeconds: number,
  reducedMotion: boolean,
): OfficeSimulationState {
  const dtSeconds = Math.min(Math.max(rawDtSeconds, 0), 0.1);
  const nextClock = state.clock + dtSeconds;

  const nextAgents: SimulatedAgent[] = state.agents.map((agent) => {
    const moved = advanceMover(
      agent.x,
      agent.y,
      agent.path,
      agent.facing,
      agent.walkCycle,
      AGENT_SPEED_TILES_PER_SEC,
      dtSeconds,
      reducedMotion,
    );
    const arrived = moved.path.length === 0;
    const nextFacing = arrived
      ? agent.targetActivity === 'using_connector' || agent.targetActivity === 'waiting_approval'
        ? 'up'
        : samePoint({ col: Math.round(moved.x), row: Math.round(moved.y) }, agent.homeTile)
          ? 'up'
          : moved.facing
      : moved.facing;
    const nextActivity: AgentVisualActivity = arrived
      ? agent.targetActivity
      : agent.targetActivity === 'waiting_approval'
        ? 'waiting_approval'
        : 'walking';

    return {
      ...agent,
      x: moved.x,
      y: moved.y,
      path: moved.path,
      facing: nextFacing,
      walkCycle: moved.walkCycle,
      activity: nextActivity,
    };
  });

  const dirMoved = advanceMover(
    state.director.x,
    state.director.y,
    state.director.path,
    state.director.facing,
    state.director.walkCycle,
    DIRECTOR_SPEED_TILES_PER_SEC,
    dtSeconds,
    reducedMotion,
  );
  const nextDirector: SimulatedDirector = {
    ...state.director,
    x: dirMoved.x,
    y: dirMoved.y,
    path: dirMoved.path,
    facing: dirMoved.facing,
    walkCycle: dirMoved.walkCycle,
    isMoving: dirMoved.path.length > 0,
  };

  // Fade out finished Sub-Agents cleanly.
  const nextSubAgents: SimulatedSubAgent[] = [];
  for (const sub of state.subAgents) {
    if (sub.status === 'queued' || sub.status === 'running') {
      nextSubAgents.push(sub);
      continue;
    }
    const nextRemaining = sub.fadeOutRemaining - dtSeconds;
    if (nextRemaining > 0) {
      nextSubAgents.push({
        ...sub,
        fadeOutRemaining: nextRemaining,
        opacity: Math.max(0, Math.min(1, nextRemaining / SUB_AGENT_FADE_SEC)),
      });
    }
  }

  // Advance & spawn animated Connector data packets.
  const advancedPackets: SimulatedPacket[] = [];
  for (const packet of state.packets) {
    const nextProgress = packet.progress + dtSeconds * PACKET_SPEED_PER_SEC;
    if (nextProgress < 1) {
      advancedPackets.push({ ...packet, progress: nextProgress });
    }
  }

  let nextCooldown = state.packetCooldown - dtSeconds;
  let nextPacketSeq = state.packetSeq;

  if (!reducedMotion && nextCooldown <= 0) {
    const activeToolAgents = nextAgents.filter(
      (agent) =>
        agent.connectorKind !== undefined &&
        (agent.targetActivity === 'using_connector' || agent.targetActivity === 'waiting_approval'),
    );
    if (activeToolAgents.length > 0) {
      for (const agent of activeToolAgents) {
        if (agent.connectorKind === undefined) {
          continue;
        }
        const station = getConnectorStation(agent.connectorKind);
        nextPacketSeq += 1;
        advancedPackets.push({
          id: `pkt-${nextPacketSeq}`,
          fromX: agent.x + 0.5,
          fromY: agent.y + 0.35,
          toX: station.anchorTile.col + 0.5,
          toY: station.anchorTile.row + 0.5,
          progress: 0,
          connectorKind: agent.connectorKind,
        });
      }
      nextCooldown = PACKET_INTERVAL_SEC;
    }
  }

  return {
    ...state,
    agents: nextAgents,
    subAgents: nextSubAgents,
    packets: advancedPackets,
    director: nextDirector,
    clock: nextClock,
    packetCooldown: Math.max(0, nextCooldown),
    packetSeq: nextPacketSeq,
  };
}

export function commandDirectorWalkTo(
  state: OfficeSimulationState,
  target: GridPoint,
): OfficeSimulationState {
  const start: GridPoint = {
    col: Math.round(state.director.x),
    row: Math.round(state.director.y),
  };
  const path = findPath(OFFICE_PATHFINDING_GRID, start, target);
  const steps = path.slice(1);
  const last = path[path.length - 1] ?? start;
  return {
    ...state,
    director: {
      ...state.director,
      targetTile: last,
      path: steps,
      isMoving: steps.length > 0,
    },
  };
}

export function commandDirectorStep(
  state: OfficeSimulationState,
  dCol: number,
  dRow: number,
): OfficeSimulationState {
  const curCol = Math.round(state.director.x);
  const curRow = Math.round(state.director.y);
  const nextCol = curCol + dCol;
  const nextRow = curRow + dRow;
  const facing = directionBetween(curCol, curRow, nextCol, nextRow);

  if (!isOfficeTileWalkable(nextCol, nextRow)) {
    return {
      ...state,
      director: {
        ...state.director,
        facing,
        path: [],
        isMoving: false,
      },
    };
  }

  const dest: GridPoint = { col: nextCol, row: nextRow };
  return {
    ...state,
    director: {
      ...state.director,
      x: dest.col,
      y: dest.row,
      targetTile: dest,
      path: [],
      facing,
      walkCycle: (state.director.walkCycle + 1.4) % (Math.PI * 2),
      isMoving: false,
    },
  };
}

export function resetDirectorPosition(state: OfficeSimulationState): OfficeSimulationState {
  return {
    ...state,
    director: createInitialDirector(),
  };
}

/**
 * Hit-tests fractional tile coordinates `(tileX, tileY)` against live Agents, Sub-Agents,
 * Connector Stations, Skill Bookshelf, Meeting Table, Desks, and walkable floor tiles.
 */
export function hitTestSimulation(
  state: OfficeSimulationState,
  tileX: number,
  tileY: number,
): PixelHqHitResult {
  // 1. Live Agents (check sprite bounds with generous click radius)
  for (const agent of state.agents) {
    if (
      tileX >= agent.x - 0.15 &&
      tileX <= agent.x + 1.15 &&
      tileY >= agent.y - 0.35 &&
      tileY <= agent.y + 1.15
    ) {
      return { kind: 'agent', handle: agent.handle, agentId: agent.id };
    }
  }

  // 2. Active Sub-Agents at Hot-Desks
  for (const sub of state.subAgents) {
    if (
      tileX >= sub.x - 0.15 &&
      tileX <= sub.x + 1.15 &&
      tileY >= sub.y - 0.3 &&
      tileY <= sub.y + 1.1
    ) {
      return { kind: 'sub_agent', spanId: sub.id };
    }
  }

  const col = Math.floor(tileX);
  const row = Math.floor(tileY);

  // 3. Skill Bookshelf
  if (SKILL_BOOKSHELF.tiles.some((tile) => tile.col === col && tile.row === row)) {
    return { kind: 'skills' };
  }

  // 4. Three Connector Stations
  for (const station of CONNECTOR_STATIONS) {
    if (station.tiles.some((tile) => tile.col === col && tile.row === row)) {
      return { kind: 'connector', connectorKind: station.kind };
    }
  }

  // 5. Meeting Table
  if (MEETING_TABLE.tiles.some((tile) => tile.col === col && tile.row === row)) {
    return { kind: 'meeting_table' };
  }

  // 6. Specialist Desk tiles select the assigned Agent if present
  for (const desk of SPECIALIST_DESKS) {
    if (desk.deskTiles.some((tile) => tile.col === col && tile.row === row)) {
      const assigned = state.agents.find((agent) => agent.deskSlot === desk.slot);
      if (assigned !== undefined) {
        return { kind: 'agent', handle: assigned.handle, agentId: assigned.id };
      }
    }
  }

  // 7. Walkable floor tile -> Director walk target
  if (isOfficeTileWalkable(col, row)) {
    return { kind: 'floor', tile: { col, row } };
  }

  return { kind: 'none' };
}
