import type { AgentResponseDto } from '@c3/api-contract';
import { getLocale, m } from '@c3/web-i18n';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@c3/web-ui/card';
import { AlertIcon } from '@c3/web-ui/icon';
import { useMemo, useState } from 'react';

import type {
  AgentLiveHandoff,
  AgentLiveStatus,
  AgentLiveToolCall,
  SubAgentSpanItem,
  ToolApprovalItem,
} from '../use-agent-run-stream';

import { CONNECTOR_STATIONS, type ConnectorStationKind, DIRECTOR_SPAWN_TILE } from './office-map';
import {
  type AgentVisualActivity,
  type ConnectorItem,
  createOfficeSimulation,
  type OfficeSyncInput,
  type PixelHqHitResult,
  type PixelHqSelection,
} from './office-simulation';
import type { GridPoint } from './pathfinding';
import { type DirectorCommand, PixelHqCanvas } from './pixel-hq-canvas';
import type { PixelHqCanvasLabels } from './pixel-sprites';

export interface PixelHqStageProps {
  readonly agents: readonly AgentResponseDto[];
  readonly connectors: readonly ConnectorItem[];
  readonly skillsCount: number;
  readonly activeSkillHandles: readonly string[];
  readonly isStreaming: boolean;
  readonly agentStates: Readonly<Record<string, AgentLiveStatus>>;
  readonly activeHandoff: AgentLiveHandoff | undefined;
  readonly activeToolCall: AgentLiveToolCall | undefined;
  readonly subAgentSpans: readonly SubAgentSpanItem[];
  readonly toolApprovals: readonly ToolApprovalItem[];
  readonly selectedEntity?: PixelHqSelection | undefined;
  readonly onSelectAgent: (agent: AgentResponseDto) => void;
  readonly onSelectSubAgent?: ((spanId: string) => void) | undefined;
  readonly onSelectSkills?: (() => void) | undefined;
  readonly onSelectConnector?: ((kind: ConnectorStationKind) => void) | undefined;
  readonly onFocusApproval?: ((approval: ToolApprovalItem) => void) | undefined;
}

function activityLabel(activity: AgentVisualActivity): string {
  switch (activity) {
    case 'idle':
      return m.agents_hq_state_idle();
    case 'thinking':
      return m.agents_hq_state_thinking();
    case 'walking':
      return m.agents_hq_state_walking();
    case 'delegating':
      return m.agents_hq_state_delegating();
    case 'using_connector':
      return m.agents_hq_state_using_connector();
    case 'waiting_approval':
      return m.agents_hq_state_waiting_approval();
    case 'completed':
      return m.agents_hq_state_completed();
    case 'error':
      return m.agents_hq_state_error();
    default: {
      const _exhaustive: never = activity;
      return _exhaustive;
    }
  }
}

function activityBadgeVariant(
  activity: AgentVisualActivity,
): 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' {
  switch (activity) {
    case 'idle':
      return 'outline';
    case 'thinking':
    case 'walking':
    case 'delegating':
    case 'using_connector':
      return 'default';
    case 'waiting_approval':
      return 'warning';
    case 'completed':
      return 'success';
    case 'error':
      return 'destructive';
    default: {
      const _exhaustive: never = activity;
      return _exhaustive;
    }
  }
}

function connectorStationTitle(kind: ConnectorStationKind): string {
  switch (kind) {
    case 'c3_workspace':
      return m.agents_hq_station_c3_workspace();
    case 'mcp_http':
      return m.agents_hq_station_mcp_http();
    case 'http_webhook':
      return m.agents_hq_station_http_webhook();
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export default function PixelHqStage({
  agents,
  connectors,
  skillsCount,
  activeSkillHandles,
  isStreaming,
  agentStates,
  activeHandoff,
  activeToolCall,
  subAgentSpans,
  toolApprovals,
  selectedEntity,
  onSelectAgent,
  onSelectSubAgent,
  onSelectSkills,
  onSelectConnector,
  onFocusApproval,
}: PixelHqStageProps) {
  const [internalSelection, setInternalSelection] = useState<PixelHqSelection | undefined>(
    undefined,
  );
  const [directorPos, setDirectorPos] = useState<GridPoint>(DIRECTOR_SPAWN_TILE);
  const [directorCommand, setDirectorCommand] = useState<DirectorCommand | undefined>(undefined);

  const selection = selectedEntity ?? internalSelection;

  const syncInput = useMemo<OfficeSyncInput>(
    () => ({
      agents,
      connectors,
      activeSkillHandles,
      agentStates,
      activeHandoff,
      activeToolCall,
      subAgentSpans,
      toolApprovals,
    }),
    [
      agents,
      connectors,
      activeSkillHandles,
      agentStates,
      activeHandoff,
      activeToolCall,
      subAgentSpans,
      toolApprovals,
    ],
  );

  // Derive a deterministic snapshot for the accessible keyboard/text HUD.
  const hudSnapshot = useMemo(() => createOfficeSimulation(syncInput), [syncInput]);

  const pendingApprovals = useMemo(
    () => toolApprovals.filter((approval) => approval.status === 'pending'),
    [toolApprovals],
  );

  const activeSubAgents = useMemo(
    () => subAgentSpans.filter((span) => span.status === 'queued' || span.status === 'running'),
    [subAgentSpans],
  );

  const locale = getLocale();
  const labels = useMemo<PixelHqCanvasLabels>(() => {
    const opts = { locale };
    return {
      stationSkills: m.agents_hq_station_skills({}, opts),
      stationMeeting: m.agents_hq_station_meeting({}, opts),
      stationHotDesks: m.agents_hq_station_hot_desks({}, opts),
      stationC3Workspace: m.agents_hq_station_c3_workspace({}, opts),
      stationMcpHttp: m.agents_hq_station_mcp_http({}, opts),
      stationHttpWebhook: m.agents_hq_station_http_webhook({}, opts),
      bubbleThinking: m.agents_hq_state_thinking({}, opts),
      bubbleDelegating: m.agents_hq_state_delegating({}, opts),
      bubbleUsingC3: m.agents_hq_bubble_using_c3({}, opts),
      bubbleUsingMcp: m.agents_hq_bubble_using_mcp({}, opts),
      bubbleUsingWebhook: m.agents_hq_bubble_using_webhook({}, opts),
      bubbleApprovalAlert: m.agents_hq_bubble_approval_alert({}, opts),
      bubbleCompleted: m.agents_hq_state_completed({}, opts),
      bubbleError: m.agents_hq_state_error({}, opts),
      formatHandoffBubble: (toHandle: string) => m.agents_hq_bubble_handoff({ to: toHandle }, opts),
    };
  }, [locale]);

  function handleCanvasHit(hit: PixelHqHitResult): void {
    if (hit.kind === 'agent') {
      setInternalSelection(hit);
      const matched = agents.find((a) => a.id === hit.agentId || a.handle === hit.handle);
      if (matched !== undefined) {
        onSelectAgent(matched);
      }
      return;
    }
    if (hit.kind === 'sub_agent') {
      setInternalSelection(hit);
      onSelectSubAgent?.(hit.spanId);
      return;
    }
    if (hit.kind === 'skills') {
      setInternalSelection(hit);
      onSelectSkills?.();
      return;
    }
    if (hit.kind === 'connector') {
      setInternalSelection(hit);
      const stationState = hudSnapshot.connectorStations[hit.connectorKind];
      const pending =
        stationState.pendingApprovalId !== undefined
          ? pendingApprovals.find((item) => item.id === stationState.pendingApprovalId)
          : undefined;
      if (pending !== undefined && onFocusApproval !== undefined) {
        onFocusApproval(pending);
      } else {
        onSelectConnector?.(hit.connectorKind);
      }
      return;
    }
    if (hit.kind === 'meeting_table') {
      setInternalSelection(hit);
    }
  }

  function stepDirector(dCol: number, dRow: number): void {
    setDirectorCommand((prev) => ({
      nonce: (prev?.nonce ?? 0) + 1,
      action: 'step',
      dCol,
      dRow,
    }));
  }

  function centerDirector(): void {
    setDirectorCommand((prev) => ({
      nonce: (prev?.nonce ?? 0) + 1,
      action: 'reset',
    }));
  }

  const firstPendingApproval = pendingApprovals[0];

  const liveAnnouncement = (() => {
    if (firstPendingApproval !== undefined) {
      const station = CONNECTOR_STATIONS.find(
        (s) => hudSnapshot.connectorStations[s.kind].pendingCount > 0,
      );
      return m.agents_hq_live_announcement_approval({
        tool: firstPendingApproval.tool_name,
        station: connectorStationTitle(station?.kind ?? 'c3_workspace'),
      });
    }
    if (activeHandoff !== undefined) {
      return m.agents_hq_live_announcement_handoff({
        from: activeHandoff.fromHandle,
        to: activeHandoff.toHandle,
      });
    }
    if (activeSubAgents.length > 0) {
      return m.agents_hq_live_announcement_subagents({ count: activeSubAgents.length });
    }
    const busyAgent = hudSnapshot.agents.find((agent) => agent.activity !== 'idle');
    if (busyAgent !== undefined) {
      return m.agents_hq_live_announcement_agent({
        handle: busyAgent.handle,
        state: activityLabel(busyAgent.activity),
      });
    }
    return '';
  })();

  return (
    <Card className="overflow-hidden">
      <CardHeader className="gap-2 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>{m.agents_hq_stage_heading()}</CardTitle>
            <Badge variant={isStreaming ? 'success' : 'secondary'} dot>
              {isStreaming ? m.agents_hq_live_badge() : m.agents_hq_standby_badge()}
            </Badge>
            <Badge variant="outline" className="font-mono text-xs">
              {m.agents_hq_director_position({ col: directorPos.col, row: directorPos.row })}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={m.agents_hq_director_move_up()}
              onClick={() => stepDirector(0, -1)}
              className="h-7 px-2 font-mono text-xs"
            >
              ↑
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={m.agents_hq_director_move_left()}
              onClick={() => stepDirector(-1, 0)}
              className="h-7 px-2 font-mono text-xs"
            >
              ←
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={m.agents_hq_director_move_down()}
              onClick={() => stepDirector(0, 1)}
              className="h-7 px-2 font-mono text-xs"
            >
              ↓
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={m.agents_hq_director_move_right()}
              onClick={() => stepDirector(1, 0)}
              className="h-7 px-2 font-mono text-xs"
            >
              →
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={centerDirector}
              className="h-7 px-2 text-xs"
            >
              {m.agents_hq_director_reset()}
            </Button>
          </div>
        </div>
        <CardDescription>{m.agents_hq_stage_description()}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {firstPendingApproval !== undefined ? (
          <output className="border-warning/50 bg-warning/10 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs">
            <div className="flex items-center gap-2 font-medium">
              <AlertIcon />
              <span>
                {pendingApprovals.length > 1
                  ? m.agents_hq_approval_banner_count({ count: pendingApprovals.length })
                  : m.agents_hq_approval_banner({ tool: firstPendingApproval.tool_name })}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (onFocusApproval !== undefined) {
                  onFocusApproval(firstPendingApproval);
                } else {
                  const station = CONNECTOR_STATIONS.find(
                    (s) => hudSnapshot.connectorStations[s.kind].pendingCount > 0,
                  );
                  onSelectConnector?.(station?.kind ?? 'c3_workspace');
                }
              }}
            >
              {m.agents_hq_approval_jump_button()}
            </Button>
          </output>
        ) : null}

        <PixelHqCanvas
          syncInput={syncInput}
          selection={selection}
          labels={labels}
          directorCommand={directorCommand}
          onHit={handleCanvasHit}
          onDirectorPositionChange={setDirectorPos}
        />

        {/* Accessible screen-reader live region & keyboard-navigable station HUD */}
        <output aria-live="polite" className="sr-only">
          {liveAnnouncement}
        </output>

        <div className="grid gap-3 md:grid-cols-3">
          {/* Specialist Agent status controls */}
          <section
            aria-label={m.agents_hq_hud_agents_label()}
            className="border-border/70 flex flex-col gap-2 rounded-xl border p-3"
          >
            <span className="text-muted-foreground text-xs font-medium">
              {m.agents_hq_hud_agents_label()}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {hudSnapshot.agents.map((simAgent) => {
                const isSelected =
                  selection?.kind === 'agent' && selection.handle === simAgent.handle;
                const dto = agents.find((a) => a.id === simAgent.id);
                return (
                  <Button
                    key={simAgent.id}
                    type="button"
                    size="sm"
                    variant={isSelected ? 'secondary' : 'outline'}
                    aria-pressed={isSelected}
                    title={m.agents_hq_hud_target_agent_hint({ handle: simAgent.handle })}
                    onClick={() => {
                      setInternalSelection({
                        kind: 'agent',
                        handle: simAgent.handle,
                        agentId: simAgent.id,
                      });
                      if (dto !== undefined) {
                        onSelectAgent(dto);
                      }
                    }}
                    className="h-auto gap-1.5 px-2 py-1 text-xs"
                  >
                    <span className="font-mono font-semibold">@{simAgent.handle}</span>
                    <Badge variant={activityBadgeVariant(simAgent.activity)} dot>
                      {activityLabel(simAgent.activity)}
                    </Badge>
                  </Button>
                );
              })}
            </div>
          </section>

          {/* Hot-Desk Sub-Agents */}
          <section
            aria-label={m.agents_hq_hud_subagents_label()}
            className="border-border/70 flex flex-col gap-2 rounded-xl border p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground text-xs font-medium">
                {m.agents_hq_hud_subagents_label()}
              </span>
              <Badge variant="secondary" className="text-xs">
                {activeSubAgents.length}/3
              </Badge>
            </div>
            {activeSubAgents.length === 0 ? (
              <p className="text-muted-foreground text-xs">{m.agents_hq_hud_no_subagents()}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {activeSubAgents.map((span) => {
                  const isSelected =
                    selection?.kind === 'sub_agent' && selection.spanId === span.id;
                  return (
                    <Button
                      key={span.id}
                      type="button"
                      size="sm"
                      variant={isSelected ? 'secondary' : 'outline'}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setInternalSelection({ kind: 'sub_agent', spanId: span.id });
                        onSelectSubAgent?.(span.id);
                      }}
                      className="h-auto max-w-full gap-1.5 px-2 py-1 text-xs"
                    >
                      <span className="truncate">{span.label}</span>
                    </Button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Skill Bookshelf & 3 Connector Stations */}
          <section
            aria-label={m.agents_hq_hud_stations_label()}
            className="border-border/70 flex flex-col gap-2 rounded-xl border p-3"
          >
            <span className="text-muted-foreground text-xs font-medium">
              {m.agents_hq_hud_stations_label()}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={selection?.kind === 'skills' ? 'secondary' : 'outline'}
                aria-pressed={selection?.kind === 'skills'}
                onClick={() => {
                  setInternalSelection({ kind: 'skills' });
                  onSelectSkills?.();
                }}
                className="h-auto gap-1.5 px-2 py-1 text-xs"
              >
                <span>{m.agents_hq_station_skills()}</span>
                <Badge variant="secondary">{skillsCount}</Badge>
              </Button>

              {CONNECTOR_STATIONS.map((station) => {
                const st = hudSnapshot.connectorStations[station.kind];
                const isSelected =
                  selection?.kind === 'connector' && selection.connectorKind === station.kind;
                return (
                  <Button
                    key={station.kind}
                    type="button"
                    size="sm"
                    variant={isSelected ? 'secondary' : 'outline'}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setInternalSelection({ kind: 'connector', connectorKind: station.kind });
                      const pending =
                        st.pendingApprovalId !== undefined
                          ? pendingApprovals.find((item) => item.id === st.pendingApprovalId)
                          : undefined;
                      if (pending !== undefined && onFocusApproval !== undefined) {
                        onFocusApproval(pending);
                      } else {
                        onSelectConnector?.(station.kind);
                      }
                    }}
                    className="h-auto gap-1.5 px-2 py-1 text-xs"
                  >
                    <span>{connectorStationTitle(station.kind)}</span>
                    {st.pendingCount > 0 ? (
                      <Badge variant="warning" dot>
                        {m.agents_hq_bubble_approval_alert()}
                      </Badge>
                    ) : st.isActive ? (
                      <Badge variant="default" dot>
                        {m.agents_hq_live_badge()}
                      </Badge>
                    ) : null}
                  </Button>
                );
              })}
            </div>
          </section>
        </div>
      </CardContent>
    </Card>
  );
}
