import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  CONNECTOR_STATIONS,
  type ConnectorStationKind,
  GRID_COLS,
  GRID_ROWS,
  HOT_DESKS,
  MEETING_TABLE,
  OFFICE_TILES,
  PIXEL_SCALE,
  SKILL_BOOKSHELF,
  SPECIALIST_DESKS,
  TILE_SIZE,
} from './office-map';
import type {
  AvatarKey,
  OfficeSimulationState,
  PixelHqSelection,
  SimulatedAgent,
  SimulatedDirector,
  SimulatedSubAgent,
  SpeechBubbleSpec,
} from './office-simulation';

export interface PixelHqCanvasLabels {
  readonly stationSkills: string;
  readonly stationMeeting: string;
  readonly stationHotDesks: string;
  readonly stationC3Workspace: string;
  readonly stationMcpHttp: string;
  readonly stationHttpWebhook: string;
  readonly bubbleThinking: string;
  readonly bubbleDelegating: string;
  readonly bubbleUsingC3: string;
  readonly bubbleUsingMcp: string;
  readonly bubbleUsingWebhook: string;
  readonly bubbleApprovalAlert: string;
  readonly bubbleCompleted: string;
  readonly bubbleError: string;
  readonly formatHandoffBubble: (toHandle: string) => string;
}

interface CharacterPalette {
  readonly hair: string;
  readonly skin: string;
  readonly shirt: string;
  readonly accent: string;
  readonly pants: string;
}

const AVATAR_PALETTES: Readonly<Record<AvatarKey, CharacterPalette>> = {
  lead: {
    hair: '#f59e0b',
    skin: '#f6cfa6',
    shirt: '#4f46e5',
    accent: '#fbbf24',
    pants: '#1e1b4b',
  },
  researcher: {
    hair: '#1e293b',
    skin: '#f2c79d',
    shirt: '#059669',
    accent: '#6ee7b7',
    pants: '#134e4a',
  },
  builder: {
    hair: '#78350f',
    skin: '#e7b589',
    shirt: '#d97706',
    accent: '#fde68a',
    pants: '#334155',
  },
  reviewer: {
    hair: '#3b0764',
    skin: '#f6d2b4',
    shirt: '#be123c',
    accent: '#fda4af',
    pants: '#1f2937',
  },
  operator: {
    hair: '#0f172a',
    skin: '#deb087',
    shirt: '#0284c7',
    accent: '#7dd3fc',
    pants: '#1e293b',
  },
  architect: {
    hair: '#cbd5e1',
    skin: '#f1c7a4',
    shirt: '#7c3aed',
    accent: '#ddd6fe',
    pants: '#312e81',
  },
};

const DIRECTOR_PALETTE: CharacterPalette = {
  hair: '#1f2937',
  skin: '#f7d3b0',
  shirt: '#f97316',
  accent: '#fef08a',
  pants: '#0f172a',
};

const SKILL_PIP_COLORS: readonly string[] = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185'];

const UNIT = TILE_SIZE * PIXEL_SCALE;
const PX = PIXEL_SCALE;

function fillPx(
  ctx: CanvasRenderingContext2D,
  lx: number,
  ly: number,
  lw: number,
  lh: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(lx * PX), Math.round(ly * PX), Math.round(lw * PX), Math.round(lh * PX));
}

function connectorAccent(kind: ConnectorStationKind): string {
  switch (kind) {
    case 'c3_workspace':
      return '#f59e0b';
    case 'mcp_http':
      return '#22d3ee';
    case 'http_webhook':
      return '#e879f9';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function drawFloorAndWalls(ctx: CanvasRenderingContext2D, clock: number): void {
  for (let row = 0; row < GRID_ROWS; row += 1) {
    const rowTiles = OFFICE_TILES[row];
    if (rowTiles === undefined) {
      continue;
    }
    for (let col = 0; col < GRID_COLS; col += 1) {
      const tile = rowTiles[col];
      const ox = col * TILE_SIZE;
      const oy = row * TILE_SIZE;

      if (tile === 'wall') {
        fillPx(ctx, ox, oy, 16, 16, row <= 1 ? '#1e2433' : '#171c28');
        fillPx(ctx, ox, oy + 14, 16, 2, '#111520');
        if (row === 1) {
          fillPx(ctx, ox, oy, 16, 2, '#2d3548');
          fillPx(ctx, ox, oy + 12, 16, 2, '#3b445b');
        }
      } else if (tile === 'window') {
        fillPx(ctx, ox, oy, 16, 16, '#1e2433');
        fillPx(ctx, ox + 1, oy + 2, 14, 11, '#38bdf8');
        fillPx(ctx, ox + 2, oy + 3, 12, 9, '#0ea5e9');
        // Subtle sunlit window shimmer & skyline pixels
        fillPx(ctx, ox + 3, oy + 4, 4, 2, '#bae6fd');
        fillPx(ctx, ox + 9, oy + 6, 3, 2, '#7dd3fc');
        fillPx(ctx, ox + 2, oy + 10, 12, 2, '#0369a1');
        fillPx(ctx, ox + 7, oy + 2, 2, 11, '#1e2433');
      } else if (tile === 'rug') {
        fillPx(ctx, ox, oy, 16, 16, '#273549');
        fillPx(ctx, ox + 1, oy + 1, 14, 14, '#2d3f58');
        if ((col + row) % 2 === 0) {
          fillPx(ctx, ox + 4, oy + 4, 8, 8, '#334866');
        }
        // Woven border accents
        if (col === 8) fillPx(ctx, ox, oy, 2, 16, '#475569');
        if (col === 15) fillPx(ctx, ox + 14, oy, 2, 16, '#475569');
        if (row === 4) fillPx(ctx, ox, oy, 16, 2, '#475569');
        if (row === 9) fillPx(ctx, ox, oy + 14, 16, 2, '#475569');
      } else if (tile === 'hot_desk_mat') {
        fillPx(ctx, ox, oy, 16, 16, '#1c2a3a');
        fillPx(ctx, ox + 1, oy + 1, 14, 14, '#223347');
        if (row === 11) {
          const glow = Math.sin(clock * 3) > 0 ? '#0ea5e9' : '#0284c7';
          fillPx(ctx, ox, oy, 16, 1, glow);
        }
      } else {
        // Warm slate-oak tiled floor
        const alt = (col + row) % 2 === 0;
        fillPx(ctx, ox, oy, 16, 16, alt ? '#2a303f' : '#262c3a');
        fillPx(ctx, ox, oy + 15, 16, 1, '#202532');
        fillPx(ctx, ox + 15, oy, 1, 16, '#202532');
        fillPx(ctx, ox + 3, oy + 6, 6, 1, alt ? '#31384a' : '#2c3344');
      }

      if (tile === 'plant') {
        fillPx(ctx, ox, oy, 16, 16, '#2a303f');
        // Terracotta pot
        fillPx(ctx, ox + 4, oy + 10, 8, 5, '#b45309');
        fillPx(ctx, ox + 3, oy + 9, 10, 2, '#d97706');
        // Lush foliage
        fillPx(ctx, ox + 4, oy + 4, 8, 6, '#15803d');
        fillPx(ctx, ox + 2, oy + 6, 4, 4, '#16a34a');
        fillPx(ctx, ox + 10, oy + 5, 4, 4, '#22c55e');
        fillPx(ctx, ox + 6, oy + 2, 4, 4, '#4ade80');
      }
    }
  }
}

function drawSkillBookshelf(
  ctx: CanvasRenderingContext2D,
  activeSkillCount: number,
  clock: number,
  selected: boolean,
): void {
  const startCol = SKILL_BOOKSHELF.tiles[0]?.col ?? 2;
  const row = SKILL_BOOKSHELF.tiles[0]?.row ?? 1;
  const ox = startCol * TILE_SIZE;
  const oy = row * TILE_SIZE;
  const width = SKILL_BOOKSHELF.tiles.length * TILE_SIZE;

  // Mahogany bookcase frame
  fillPx(ctx, ox + 1, oy + 1, width - 2, 14, '#5c3a21');
  fillPx(ctx, ox + 2, oy + 2, width - 4, 12, '#3d2514');
  // Shelves
  fillPx(ctx, ox + 2, oy + 7, width - 4, 1, '#7c4f2d');
  fillPx(ctx, ox + 2, oy + 12, width - 4, 2, '#7c4f2d');

  // Colorful SKILL.md book spines
  const bookColors = ['#38bdf8', '#f59e0b', '#34d399', '#a78bfa', '#fb7185', '#facc15', '#60a5fa'];
  for (let i = 0; i < 12; i += 1) {
    const bx = ox + 3 + i * 3.5;
    const color = bookColors[i % bookColors.length] ?? '#38bdf8';
    fillPx(ctx, bx, oy + 3, 2.5, 4, color);
    const bottomColor = bookColors[(i + 3) % bookColors.length] ?? '#a78bfa';
    fillPx(ctx, bx, oy + 8, 2.5, 4, bottomColor);
  }

  // Active Skill shimmer pip
  if (activeSkillCount > 0) {
    const pulse = Math.sin(clock * 6) > 0 ? '#fef08a' : '#38bdf8';
    fillPx(ctx, ox + width - 6, oy + 2, 3, 3, pulse);
  }

  if (selected) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.strokeRect(ox * PX + 1, oy * PX + 1, width * PX - 2, TILE_SIZE * PX - 2);
  }
}

function drawConnectorStations(
  ctx: CanvasRenderingContext2D,
  state: OfficeSimulationState,
  selection: PixelHqSelection | undefined,
): void {
  const blink = Math.floor(state.clock * 4) % 2 === 0;

  for (const station of CONNECTOR_STATIONS) {
    const first = station.tiles[0];
    if (first === undefined) {
      continue;
    }
    const ox = first.col * TILE_SIZE;
    const oy = first.row * TILE_SIZE;
    const w = station.tiles.length * TILE_SIZE;
    const st = state.connectorStations[station.kind];
    const selected = selection?.kind === 'connector' && selection.connectorKind === station.kind;

    if (station.kind === 'c3_workspace') {
      // C3 Notes Archive: warm oak & brass filing cabinet + glowing ledger display
      fillPx(ctx, ox + 1, oy + 1, w - 2, 14, '#78350f');
      fillPx(ctx, ox + 2, oy + 2, w - 4, 12, '#92400e');
      // File drawers
      fillPx(ctx, ox + 3, oy + 3, 12, 4, '#b45309');
      fillPx(ctx, ox + 7, oy + 4, 4, 1, '#fde68a');
      fillPx(ctx, ox + 3, oy + 8, 12, 4, '#b45309');
      fillPx(ctx, ox + 7, oy + 9, 4, 1, '#fde68a');
      // Glowing C3 Notes ledger screen
      fillPx(ctx, ox + 17, oy + 3, 11, 9, '#1e293b');
      fillPx(ctx, ox + 18, oy + 4, 9, 7, st.isActive ? '#fbbf24' : '#f59e0b');
      fillPx(ctx, ox + 19, oy + 5, 6, 1, '#fffbeb');
      fillPx(ctx, ox + 19, oy + 7, 7, 1, '#fef3c7');
      fillPx(ctx, ox + 19, oy + 9, 4, 1, '#fef3c7');
    } else if (station.kind === 'mcp_http') {
      // MCP Server Rack: dark steel rack with blinking cyan/emerald LEDs
      fillPx(ctx, ox + 1, oy + 1, w - 2, 14, '#0f172a');
      fillPx(ctx, ox + 2, oy + 2, 13, 12, '#1e293b');
      fillPx(ctx, ox + 17, oy + 2, 13, 12, '#1e293b');
      for (let slot = 0; slot < 3; slot += 1) {
        const sy = oy + 3 + slot * 3.5;
        fillPx(ctx, ox + 3, sy, 11, 2.5, '#334155');
        fillPx(ctx, ox + 18, sy, 11, 2.5, '#334155');
        const ledA = st.isActive && blink ? '#22d3ee' : '#10b981';
        const ledB = st.isActive && !blink ? '#38bdf8' : '#06b6d4';
        fillPx(ctx, ox + 4, sy + 0.5, 1.5, 1.5, slot % 2 === 0 ? ledA : ledB);
        fillPx(ctx, ox + 19, sy + 0.5, 1.5, 1.5, slot % 2 === 0 ? ledB : ledA);
      }
    } else {
      // Webhook Terminal: retro relay CRT console + antenna dish
      fillPx(ctx, ox + 1, oy + 1, w - 2, 14, '#2e1065');
      fillPx(ctx, ox + 2, oy + 2, 16, 12, '#1e1b4b');
      // CRT screen with waveform
      fillPx(ctx, ox + 4, oy + 3, 12, 8, st.isActive ? '#a855f7' : '#581c87');
      fillPx(ctx, ox + 5, oy + 6, 3, 1, '#f0abfc');
      fillPx(ctx, ox + 8, oy + 5, 2, 3, '#e879f9');
      fillPx(ctx, ox + 10, oy + 6, 5, 1, '#f0abfc');
      // Signal dish
      fillPx(ctx, ox + 21, oy + 4, 7, 7, '#4c1d95');
      fillPx(ctx, ox + 22, oy + 5, 5, 5, '#c084fc');
      fillPx(ctx, ox + 24, oy + 2, 1, 3, st.isActive && blink ? '#f0abfc' : '#a855f7');
    }

    if (selected) {
      ctx.strokeStyle = connectorAccent(station.kind);
      ctx.lineWidth = 2;
      ctx.strokeRect(ox * PX + 1, oy * PX + 1, w * PX - 2, TILE_SIZE * PX - 2);
    }
  }
}

function drawMeetingTable(
  ctx: CanvasRenderingContext2D,
  isHuddleActive: boolean,
  clock: number,
  selected: boolean,
): void {
  const ox = 10 * TILE_SIZE;
  const oy = 6 * TILE_SIZE;
  const w = 4 * TILE_SIZE;
  const h = 2 * TILE_SIZE;

  // Table shadow
  fillPx(ctx, ox + 1, oy + h, w - 2, 2, '#111827');
  // Table surface
  fillPx(ctx, ox + 1, oy + 1, w - 2, h - 2, '#475569');
  fillPx(ctx, ox + 2, oy + 2, w - 4, h - 4, '#64748b');
  fillPx(ctx, ox + 3, oy + 3, w - 6, h - 6, '#52627a');

  // Center blueprint / mission board on table
  fillPx(ctx, ox + 14, oy + 7, 36, 18, '#1e3a5f');
  fillPx(ctx, ox + 16, oy + 9, 32, 14, isHuddleActive ? '#0284c7' : '#1d4ed8');
  // Blueprint lines
  fillPx(ctx, ox + 18, oy + 11, 14, 2, '#bae6fd');
  fillPx(ctx, ox + 18, oy + 15, 22, 1, '#7dd3fc');
  fillPx(ctx, ox + 18, oy + 18, 16, 1, '#7dd3fc');

  // Corner status beacons when a @mention huddle is active
  if (isHuddleActive) {
    const beacon = Math.sin(clock * 7) > 0 ? '#fde047' : '#38bdf8';
    fillPx(ctx, ox + 5, oy + 5, 3, 3, beacon);
    fillPx(ctx, ox + w - 8, oy + 5, 3, 3, beacon);
    fillPx(ctx, ox + 5, oy + h - 8, 3, 3, beacon);
    fillPx(ctx, ox + w - 8, oy + h - 8, 3, 3, beacon);
  }

  if (selected) {
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.strokeRect(ox * PX + 1, oy * PX + 1, w * PX - 2, h * PX - 2);
  }
}

function drawSpecialistDesks(
  ctx: CanvasRenderingContext2D,
  agents: readonly SimulatedAgent[],
  clock: number,
): void {
  const bySlot = new Map<number, SimulatedAgent>(agents.map((a) => [a.deskSlot, a]));
  const flicker = Math.floor(clock * 5) % 2 === 0;

  for (const desk of SPECIALIST_DESKS) {
    const first = desk.deskTiles[0];
    if (first === undefined) {
      continue;
    }
    const ox = first.col * TILE_SIZE;
    const oy = first.row * TILE_SIZE;
    const assigned = bySlot.get(desk.slot);
    const isWorking =
      assigned !== undefined &&
      (assigned.activity === 'thinking' ||
        assigned.activity === 'delegating' ||
        assigned.activity === 'using_connector');

    // Desk shadow & wood top
    fillPx(ctx, ox + 1, oy + 15, 30, 2, '#111827');
    fillPx(ctx, ox + 1, oy + 2, 30, 13, '#7c5333');
    fillPx(ctx, ox + 2, oy + 3, 28, 10, '#9a6b44');

    // Monitor (CRT/LCD)
    const mx = desk.monitorTile.col * TILE_SIZE + 3;
    const my = oy + 3;
    fillPx(ctx, mx, my, 10, 7, '#0f172a');
    const screenColor =
      assigned === undefined
        ? '#1e293b'
        : assigned.activity === 'error'
          ? '#ef4444'
          : assigned.activity === 'waiting_approval'
            ? '#f59e0b'
            : isWorking
              ? '#22d3ee'
              : '#1e3a5f';
    fillPx(ctx, mx + 1, my + 1, 8, 5, screenColor);
    if (isWorking) {
      fillPx(ctx, mx + 2, my + 2, flicker ? 5 : 3, 1, '#ecfeff');
      fillPx(ctx, mx + 2, my + 4, flicker ? 3 : 6, 1, '#a5f3fc');
    }

    // Keyboard & coffee mug
    const kx = (desk.monitorTile.col === first.col ? first.col + 1 : first.col) * TILE_SIZE + 3;
    fillPx(ctx, kx, oy + 8, 8, 3, '#334155');
    fillPx(ctx, kx + 9, oy + 4, 3, 3, '#f8fafc');
    fillPx(ctx, kx + 10, oy + 5, 1, 1, '#92400e');

    // Equipped Skill badge pips along desk front edge
    const pipCount = Math.min(assigned?.skillBadgeCount ?? 0, 5);
    for (let i = 0; i < pipCount; i += 1) {
      const pipColor = SKILL_PIP_COLORS[i % SKILL_PIP_COLORS.length] ?? '#38bdf8';
      fillPx(ctx, ox + 3 + i * 4, oy + 12, 3, 2, pipColor);
    }

    // Office chair at seat tile
    const sx = desk.seatTile.col * TILE_SIZE;
    const sy = desk.seatTile.row * TILE_SIZE;
    fillPx(ctx, sx + 4, sy + 5, 8, 7, '#1e293b');
    fillPx(ctx, sx + 5, sy + 6, 6, 5, '#334155');
  }
}

function drawHotDesks(
  ctx: CanvasRenderingContext2D,
  subAgents: readonly SimulatedSubAgent[],
  clock: number,
): void {
  const byHotDesk = new Map<number, SimulatedSubAgent>(
    subAgents.map((sub) => [sub.hotDeskIndex, sub]),
  );

  for (const hd of HOT_DESKS) {
    const ox = hd.deskTile.col * TILE_SIZE;
    const oy = hd.deskTile.row * TILE_SIZE;
    const active = byHotDesk.get(hd.index);
    const isRunning =
      active !== undefined && (active.status === 'running' || active.status === 'queued');

    // Compact tech hot-desk
    fillPx(ctx, ox + 1, oy + 2, 14, 12, '#334155');
    fillPx(ctx, ox + 2, oy + 3, 12, 10, '#475569');
    // Mini terminal screen
    const glow = isRunning
      ? Math.sin(clock * 8 + hd.index) > 0
        ? '#34d399'
        : '#22d3ee'
      : '#1e293b';
    fillPx(ctx, ox + 4, oy + 4, 8, 5, '#0f172a');
    fillPx(ctx, ox + 5, oy + 5, 6, 3, glow);

    // Seat stool
    const sx = hd.seatTile.col * TILE_SIZE;
    const sy = hd.seatTile.row * TILE_SIZE;
    fillPx(ctx, sx + 5, sy + 6, 6, 5, '#1e293b');
  }
}

function drawCharacterSprite(
  ctx: CanvasRenderingContext2D,
  tileX: number,
  tileY: number,
  palette: CharacterPalette,
  walkCycle: number,
  isWalking: boolean,
  isWorking: boolean,
  clock: number,
  isDirector: boolean,
): void {
  const ox = tileX * TILE_SIZE;
  const bob = isWalking ? Math.round(Math.abs(Math.sin(walkCycle)) * 1.4) : 0;
  const oy = tileY * TILE_SIZE - bob;

  // Ground shadow
  fillPx(ctx, ox + 3, tileY * TILE_SIZE + 13, 10, 2, 'rgba(0,0,0,0.4)');

  // Feet (alternating stride when walking)
  const stride = isWalking ? (Math.sin(walkCycle) > 0 ? 1 : -1) : 0;
  fillPx(ctx, ox + 4, oy + 12 + (stride > 0 ? 1 : 0), 3, 2, palette.pants);
  fillPx(ctx, ox + 9, oy + 12 + (stride < 0 ? 1 : 0), 3, 2, palette.pants);

  // Body / Torso
  fillPx(ctx, ox + 4, oy + 7, 8, 5, palette.shirt);
  fillPx(ctx, ox + 6, oy + 8, 4, 2, palette.accent);

  // Arms (animated typing when working)
  const armOffset = isWorking && Math.floor(clock * 7) % 2 === 0 ? -1 : 0;
  fillPx(ctx, ox + 2, oy + 7 + armOffset, 2, 4, palette.shirt);
  fillPx(ctx, ox + 12, oy + 7 - armOffset, 2, 4, palette.shirt);

  // Head & Hair
  fillPx(ctx, ox + 4, oy + 2, 8, 5, palette.skin);
  fillPx(ctx, ox + 3, oy + 1, 10, 3, palette.hair);

  // Eyes
  fillPx(ctx, ox + 5, oy + 4, 1.5, 1.5, '#0f172a');
  fillPx(ctx, ox + 9.5, oy + 4, 1.5, 1.5, '#0f172a');

  // Director gold star pip above hair
  if (isDirector) {
    fillPx(ctx, ox + 7, oy - 1, 2, 2, '#facc15');
  }
}

function drawSubAgentSprite(
  ctx: CanvasRenderingContext2D,
  sub: SimulatedSubAgent,
  clock: number,
): void {
  ctx.save();
  ctx.globalAlpha = sub.opacity;

  const ox = sub.x * TILE_SIZE;
  const hover = sub.status === 'running' ? Math.round(Math.sin(clock * 8 + sub.hotDeskIndex)) : 0;
  const oy = sub.y * TILE_SIZE + hover;

  // Mini glowing pixel drone/worker
  fillPx(ctx, ox + 4, oy + 12, 8, 2, 'rgba(0,0,0,0.35)');
  fillPx(ctx, ox + 4, oy + 5, 8, 7, '#0f172a');
  fillPx(ctx, ox + 5, oy + 6, 6, 5, '#06b6d4');
  // Visor eyes
  fillPx(ctx, ox + 6, oy + 7, 1.5, 1.5, '#ecfeff');
  fillPx(ctx, ox + 8.5, oy + 7, 1.5, 1.5, '#ecfeff');
  // Antenna status pip
  fillPx(ctx, ox + 7.5, oy + 3, 1, 2, '#94a3b8');
  const statusColor =
    sub.status === 'completed' ? '#4ade80' : sub.status === 'failed' ? '#f87171' : '#fbbf24';
  fillPx(ctx, ox + 7, oy + 2, 2, 2, statusColor);

  ctx.restore();
}

function resolveSpeechText(spec: SpeechBubbleSpec, labels: PixelHqCanvasLabels): string {
  switch (spec.kind) {
    case 'thinking':
      return labels.bubbleThinking;
    case 'handoff':
      return labels.formatHandoffBubble(spec.toHandle);
    case 'delegating':
      return labels.bubbleDelegating;
    case 'using_connector':
      return spec.connectorKind === 'c3_workspace'
        ? labels.bubbleUsingC3
        : spec.connectorKind === 'mcp_http'
          ? labels.bubbleUsingMcp
          : labels.bubbleUsingWebhook;
    case 'waiting_approval':
      return labels.bubbleApprovalAlert;
    case 'completed':
      return labels.bubbleCompleted;
    case 'error':
      return labels.bubbleError;
    default: {
      const _exhaustive: never = spec;
      return _exhaustive;
    }
  }
}

function drawSpeechBubble(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  topY: number,
  text: string,
  tone: 'default' | 'amber' | 'error' | 'success',
): void {
  ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const paddingX = 6;
  const textWidth = Math.ceil(ctx.measureText(text).width);
  const boxW = Math.max(36, textWidth + paddingX * 2);
  const boxH = 18;

  const clampedX = Math.max(6, Math.min(CANVAS_WIDTH - boxW - 6, Math.round(centerX - boxW / 2)));
  const clampedY = Math.max(4, Math.round(topY - boxH - 5));

  const bg =
    tone === 'amber'
      ? '#fef3c7'
      : tone === 'error'
        ? '#fee2e2'
        : tone === 'success'
          ? '#dcfce7'
          : '#f8fafc';
  const border =
    tone === 'amber'
      ? '#d97706'
      : tone === 'error'
        ? '#dc2626'
        : tone === 'success'
          ? '#16a34a'
          : '#334155';
  const fg =
    tone === 'amber'
      ? '#78350f'
      : tone === 'error'
        ? '#7f1d1d'
        : tone === 'success'
          ? '#14532d'
          : '#0f172a';

  ctx.fillStyle = border;
  ctx.fillRect(clampedX - 1, clampedY - 1, boxW + 2, boxH + 2);
  ctx.fillStyle = bg;
  ctx.fillRect(clampedX, clampedY, boxW, boxH);

  // Tail triangle
  const tailX = Math.max(clampedX + 6, Math.min(clampedX + boxW - 8, Math.round(centerX)));
  ctx.fillStyle = border;
  ctx.fillRect(tailX - 2, clampedY + boxH + 1, 5, 3);
  ctx.fillStyle = bg;
  ctx.fillRect(tailX - 1, clampedY + boxH, 3, 2);

  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, clampedX + boxW / 2, clampedY + boxH / 2 + 0.5);
}

function drawStationLabels(ctx: CanvasRenderingContext2D, labels: PixelHqCanvasLabels): void {
  ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const drawTag = (tileX: number, tileY: number, text: string, accent: string): void => {
    const cx = Math.round(tileX * UNIT);
    const cy = Math.round(tileY * UNIT);
    const w = Math.ceil(ctx.measureText(text).width) + 10;
    const x = Math.max(4, Math.min(CANVAS_WIDTH - w - 4, Math.round(cx - w / 2)));
    const y = Math.round(cy - 7);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fillRect(x, y, w, 14);
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 2, 14);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(text, x + w / 2 + 1, cy);
  };

  drawTag(3.5, 0.5, labels.stationSkills, '#a78bfa');
  drawTag(10, 0.5, labels.stationC3Workspace, '#f59e0b');
  drawTag(15, 0.5, labels.stationMcpHttp, '#22d3ee');
  drawTag(20, 0.5, labels.stationHttpWebhook, '#e879f9');
  drawTag(MEETING_TABLE.centerTile.col + 0.5, 4.35, labels.stationMeeting, '#38bdf8');
  drawTag(12.5, 11.4, labels.stationHotDesks, '#34d399');
}

function drawPackets(ctx: CanvasRenderingContext2D, state: OfficeSimulationState): void {
  for (const packet of state.packets) {
    const t = packet.progress;
    const x = packet.fromX + (packet.toX - packet.fromX) * t;
    const arcLift = Math.sin(t * Math.PI) * 0.6;
    const y = packet.fromY + (packet.toY - packet.fromY) * t - arcLift;
    const px = Math.round(x * UNIT);
    const py = Math.round(y * UNIT);
    const color = connectorAccent(packet.connectorKind);

    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(px - 3, py - 3, 6, 6);
    ctx.fillStyle = color;
    ctx.fillRect(px - 2, py - 2, 4, 4);
  }
}

function drawApprovalAlerts(ctx: CanvasRenderingContext2D, state: OfficeSimulationState): void {
  const bounce = Math.round(Math.sin(state.clock * 7) * 2.5);
  const bright = Math.sin(state.clock * 9) > 0;

  for (const station of CONNECTOR_STATIONS) {
    const st = state.connectorStations[station.kind];
    if (st.pendingCount === 0) {
      continue;
    }
    const cx = Math.round((station.anchorTile.col + 0.5) * UNIT);
    const cy = Math.round(station.anchorTile.row * UNIT) - 2 + bounce;

    // Prominent pulsing amber `!` alert bubble
    ctx.fillStyle = '#78350f';
    ctx.fillRect(cx - 11, cy - 11, 22, 22);
    ctx.fillStyle = bright ? '#f59e0b' : '#fbbf24';
    ctx.fillRect(cx - 9, cy - 9, 18, 18);
    ctx.fillStyle = '#fffbeb';
    ctx.fillRect(cx - 2, cy - 6, 4, 8);
    ctx.fillRect(cx - 2, cy + 4, 4, 3);
  }
}

function drawDirectorWaypoint(ctx: CanvasRenderingContext2D, director: SimulatedDirector): void {
  if (!director.isMoving) {
    return;
  }
  const wx = director.targetTile.col * UNIT;
  const wy = director.targetTile.row * UNIT;
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.8)';
  ctx.lineWidth = 2;
  ctx.strokeRect(wx + 6, wy + 6, UNIT - 12, UNIT - 12);
}

function drawAgentTagAndSelection(
  ctx: CanvasRenderingContext2D,
  agent: SimulatedAgent,
  selected: boolean,
): void {
  const cx = Math.round((agent.x + 0.5) * UNIT);
  const bottomY = Math.round((agent.y + 1) * UNIT) + 3;

  if (selected) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.strokeRect(
      Math.round(agent.x * UNIT) + 2,
      Math.round(agent.y * UNIT) + 2,
      UNIT - 4,
      UNIT - 4,
    );
  }

  const label = `@${agent.handle}`;
  ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  const w = Math.ceil(ctx.measureText(label).width) + 6;
  const x = Math.max(2, Math.min(CANVAS_WIDTH - w - 2, Math.round(cx - w / 2)));
  ctx.fillStyle = selected ? '#0284c7' : 'rgba(15, 23, 42, 0.85)';
  ctx.fillRect(x, bottomY - 6, w, 12);
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w / 2, bottomY);
}

/**
 * Renders the full 24x16 top-down Pixel Agent HQ office at crisp integer scale.
 */
export function renderOfficeScene(
  ctx: CanvasRenderingContext2D,
  state: OfficeSimulationState,
  selection: PixelHqSelection | undefined,
  labels: PixelHqCanvasLabels,
): void {
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  drawFloorAndWalls(ctx, state.clock);
  drawSkillBookshelf(ctx, state.activeSkillCount, state.clock, selection?.kind === 'skills');
  drawConnectorStations(ctx, state, selection);
  drawMeetingTable(ctx, state.isHuddleActive, state.clock, selection?.kind === 'meeting_table');
  drawSpecialistDesks(ctx, state.agents, state.clock);
  drawHotDesks(ctx, state.subAgents, state.clock);
  drawDirectorWaypoint(ctx, state.director);

  // Depth-sort characters by Y coordinate so foreground characters cleanly overlap background ones.
  type Drawable =
    | { readonly y: number; readonly kind: 'agent'; readonly agent: SimulatedAgent }
    | { readonly y: number; readonly kind: 'sub'; readonly sub: SimulatedSubAgent }
    | { readonly y: number; readonly kind: 'director'; readonly director: SimulatedDirector };

  const drawables: Drawable[] = [
    ...state.agents.map((agent) => ({ y: agent.y, kind: 'agent' as const, agent })),
    ...state.subAgents.map((sub) => ({ y: sub.y, kind: 'sub' as const, sub })),
    { y: state.director.y, kind: 'director' as const, director: state.director },
  ].toSorted((a, b) => a.y - b.y);

  for (const item of drawables) {
    if (item.kind === 'agent') {
      const palette = AVATAR_PALETTES[item.agent.avatarKey];
      const isWorking =
        item.agent.activity === 'thinking' ||
        item.agent.activity === 'delegating' ||
        item.agent.activity === 'using_connector';
      drawCharacterSprite(
        ctx,
        item.agent.x,
        item.agent.y,
        palette,
        item.agent.walkCycle,
        item.agent.activity === 'walking',
        isWorking,
        state.clock,
        false,
      );
      const selected = selection?.kind === 'agent' && selection.handle === item.agent.handle;
      drawAgentTagAndSelection(ctx, item.agent, selected);
    } else if (item.kind === 'sub') {
      drawSubAgentSprite(ctx, item.sub, state.clock);
      if (selection?.kind === 'sub_agent' && selection.spanId === item.sub.id) {
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.strokeRect(
          Math.round(item.sub.x * UNIT) + 3,
          Math.round(item.sub.y * UNIT) + 3,
          UNIT - 6,
          UNIT - 6,
        );
      }
    } else {
      drawCharacterSprite(
        ctx,
        item.director.x,
        item.director.y,
        DIRECTOR_PALETTE,
        item.director.walkCycle,
        item.director.isMoving,
        false,
        state.clock,
        true,
      );
    }
  }

  drawPackets(ctx, state);
  drawStationLabels(ctx, labels);
  drawApprovalAlerts(ctx, state);

  // Draw speech bubbles on top of everything so they stay sharp & readable.
  for (const agent of state.agents) {
    if (agent.speechBubble === undefined) {
      continue;
    }
    const text = resolveSpeechText(agent.speechBubble, labels);
    const tone =
      agent.activity === 'waiting_approval'
        ? 'amber'
        : agent.activity === 'error'
          ? 'error'
          : agent.activity === 'completed'
            ? 'success'
            : 'default';
    drawSpeechBubble(ctx, (agent.x + 0.5) * UNIT, agent.y * UNIT, text, tone);
  }
}
