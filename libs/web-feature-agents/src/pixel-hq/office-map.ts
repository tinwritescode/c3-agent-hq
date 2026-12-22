import type { ConnectorListResponseDto } from '@c3/api-contract';

import type { GridPoint, PathfindingGrid } from './pathfinding';

export type ConnectorStationKind = ConnectorListResponseDto['items'][number]['kind'];

export type OfficeTileKind =
  | 'wall'
  | 'window'
  | 'floor'
  | 'rug'
  | 'hot_desk_mat'
  | 'plant'
  | 'desk'
  | 'meeting_table'
  | 'bookshelf'
  | 'hot_desk'
  | 'connector_c3'
  | 'connector_mcp'
  | 'connector_webhook';

export interface DeskZone {
  readonly slot: number;
  readonly deskTiles: readonly GridPoint[];
  readonly monitorTile: GridPoint;
  readonly seatTile: GridPoint;
}

export interface HotDeskZone {
  readonly index: number;
  readonly deskTile: GridPoint;
  readonly seatTile: GridPoint;
}

export interface ConnectorStationZone {
  readonly kind: ConnectorStationKind;
  readonly tiles: readonly GridPoint[];
  readonly anchorTile: GridPoint;
  readonly interactTile: GridPoint;
}

export interface BookshelfZone {
  readonly tiles: readonly GridPoint[];
  readonly anchorTile: GridPoint;
  readonly interactTile: GridPoint;
}

export interface MeetingTableZone {
  readonly tiles: readonly GridPoint[];
  readonly centerTile: GridPoint;
  readonly huddleTiles: readonly GridPoint[];
}

export const GRID_COLS = 24;
export const GRID_ROWS = 16;
export const TILE_SIZE = 16;
export const PIXEL_SCALE = 2;
export const CANVAS_WIDTH = GRID_COLS * TILE_SIZE * PIXEL_SCALE;
export const CANVAS_HEIGHT = GRID_ROWS * TILE_SIZE * PIXEL_SCALE;

const WALKABLE_TILES: ReadonlySet<OfficeTileKind> = new Set(['floor', 'rug', 'hot_desk_mat']);

export const DIRECTOR_SPAWN_TILE: GridPoint = { col: 11, row: 10 };

export const SPECIALIST_DESKS: readonly DeskZone[] = [
  {
    slot: 0,
    deskTiles: [
      { col: 3, row: 5 },
      { col: 4, row: 5 },
    ],
    monitorTile: { col: 3, row: 5 },
    seatTile: { col: 3, row: 6 },
  },
  {
    slot: 1,
    deskTiles: [
      { col: 3, row: 9 },
      { col: 4, row: 9 },
    ],
    monitorTile: { col: 3, row: 9 },
    seatTile: { col: 3, row: 10 },
  },
  {
    slot: 2,
    deskTiles: [
      { col: 19, row: 5 },
      { col: 20, row: 5 },
    ],
    monitorTile: { col: 20, row: 5 },
    seatTile: { col: 20, row: 6 },
  },
  {
    slot: 3,
    deskTiles: [
      { col: 19, row: 9 },
      { col: 20, row: 9 },
    ],
    monitorTile: { col: 20, row: 9 },
    seatTile: { col: 20, row: 10 },
  },
  {
    slot: 4,
    deskTiles: [
      { col: 3, row: 12 },
      { col: 4, row: 12 },
    ],
    monitorTile: { col: 3, row: 12 },
    seatTile: { col: 3, row: 13 },
  },
  {
    slot: 5,
    deskTiles: [
      { col: 19, row: 12 },
      { col: 20, row: 12 },
    ],
    monitorTile: { col: 20, row: 12 },
    seatTile: { col: 20, row: 13 },
  },
];

export const HOT_DESKS: readonly HotDeskZone[] = [
  { index: 0, deskTile: { col: 9, row: 12 }, seatTile: { col: 9, row: 13 } },
  { index: 1, deskTile: { col: 12, row: 12 }, seatTile: { col: 12, row: 13 } },
  { index: 2, deskTile: { col: 15, row: 12 }, seatTile: { col: 15, row: 13 } },
];

export const SKILL_BOOKSHELF: BookshelfZone = {
  tiles: [
    { col: 2, row: 1 },
    { col: 3, row: 1 },
    { col: 4, row: 1 },
  ],
  anchorTile: { col: 3, row: 1 },
  interactTile: { col: 3, row: 2 },
};

export const MEETING_TABLE: MeetingTableZone = {
  tiles: [
    { col: 10, row: 6 },
    { col: 11, row: 6 },
    { col: 12, row: 6 },
    { col: 13, row: 6 },
    { col: 10, row: 7 },
    { col: 11, row: 7 },
    { col: 12, row: 7 },
    { col: 13, row: 7 },
  ],
  centerTile: { col: 11.5, row: 6.5 },
  huddleTiles: [
    { col: 10, row: 5 },
    { col: 13, row: 5 },
    { col: 10, row: 8 },
    { col: 13, row: 8 },
    { col: 9, row: 6 },
    { col: 14, row: 6 },
  ],
};

export const CONNECTOR_STATIONS: readonly ConnectorStationZone[] = [
  {
    kind: 'c3_workspace',
    tiles: [
      { col: 9, row: 1 },
      { col: 10, row: 1 },
    ],
    anchorTile: { col: 9.5, row: 1 },
    interactTile: { col: 9, row: 2 },
  },
  {
    kind: 'mcp_http',
    tiles: [
      { col: 14, row: 1 },
      { col: 15, row: 1 },
    ],
    anchorTile: { col: 14.5, row: 1 },
    interactTile: { col: 14, row: 2 },
  },
  {
    kind: 'http_webhook',
    tiles: [
      { col: 19, row: 1 },
      { col: 20, row: 1 },
    ],
    anchorTile: { col: 19.5, row: 1 },
    interactTile: { col: 19, row: 2 },
  },
];

export function getConnectorStation(kind: ConnectorStationKind): ConnectorStationZone {
  const found = CONNECTOR_STATIONS.find((station) => station.kind === kind);
  if (found !== undefined) {
    return found;
  }
  const fallback = CONNECTOR_STATIONS[0];
  if (fallback === undefined) {
    throw new Error('CONNECTOR_STATIONS must not be empty');
  }
  return fallback;
}

function buildOfficeTiles(): readonly (readonly OfficeTileKind[])[] {
  const rows: OfficeTileKind[][] = [];
  for (let r = 0; r < GRID_ROWS; r += 1) {
    const row: OfficeTileKind[] = [];
    for (let c = 0; c < GRID_COLS; c += 1) {
      if (r === 0 || r === GRID_ROWS - 1 || c === 0 || c === GRID_COLS - 1) {
        row.push('wall');
      } else if (r === 1) {
        row.push('wall');
      } else {
        row.push('floor');
      }
    }
    rows.push(row);
  }

  const setTile = (col: number, row: number, kind: OfficeTileKind): void => {
    const targetRow = rows[row];
    if (targetRow !== undefined && col >= 0 && col < GRID_COLS) {
      targetRow[col] = kind;
    }
  };

  // Top-wall sunlit office windows
  for (const col of [3, 4, 5, 10, 11, 12, 13, 18, 19, 20]) {
    setTile(col, 0, 'window');
  }

  // Woven central rug beneath the Meeting Table
  for (let r = 4; r <= 9; r += 1) {
    for (let c = 8; c <= 15; c += 1) {
      setTile(c, r, 'rug');
    }
  }

  // Accent floor mat for the Sub-Agent Hot-Desks
  for (let r = 11; r <= 14; r += 1) {
    for (let c = 8; c <= 16; c += 1) {
      setTile(c, r, 'hot_desk_mat');
    }
  }

  // Corner & accent potted plants
  for (const plant of [
    { col: 1, row: 2 },
    { col: 22, row: 2 },
    { col: 1, row: 14 },
    { col: 22, row: 14 },
    { col: 7, row: 1 },
    { col: 17, row: 1 },
  ]) {
    setTile(plant.col, plant.row, 'plant');
  }

  // Skill Bookshelf
  for (const tile of SKILL_BOOKSHELF.tiles) {
    setTile(tile.col, tile.row, 'bookshelf');
  }

  // Three visually distinct Connector Stations
  for (const station of CONNECTOR_STATIONS) {
    const tileKind: OfficeTileKind =
      station.kind === 'c3_workspace'
        ? 'connector_c3'
        : station.kind === 'mcp_http'
          ? 'connector_mcp'
          : 'connector_webhook';
    for (const tile of station.tiles) {
      setTile(tile.col, tile.row, tileKind);
    }
  }

  // Specialist Agent Desks
  for (const desk of SPECIALIST_DESKS) {
    for (const tile of desk.deskTiles) {
      setTile(tile.col, tile.row, 'desk');
    }
  }

  // Central Meeting Table
  for (const tile of MEETING_TABLE.tiles) {
    setTile(tile.col, tile.row, 'meeting_table');
  }

  // Three Hot-Desks for parallel Sub-Agents
  for (const hotDesk of HOT_DESKS) {
    setTile(hotDesk.deskTile.col, hotDesk.deskTile.row, 'hot_desk');
  }

  return rows;
}

export const OFFICE_TILES: readonly (readonly OfficeTileKind[])[] = buildOfficeTiles();

export function getOfficeTile(col: number, row: number): OfficeTileKind {
  const targetRow = OFFICE_TILES[row];
  if (targetRow === undefined) {
    return 'wall';
  }
  return targetRow[col] ?? 'wall';
}

export function isOfficeTileWalkable(col: number, row: number): boolean {
  if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) {
    return false;
  }
  return WALKABLE_TILES.has(getOfficeTile(col, row));
}

export const OFFICE_PATHFINDING_GRID: PathfindingGrid = {
  cols: GRID_COLS,
  rows: GRID_ROWS,
  isWalkable: isOfficeTileWalkable,
};

export function deskForSlot(slot: number): DeskZone {
  const clamped = Math.abs(slot) % SPECIALIST_DESKS.length;
  const desk = SPECIALIST_DESKS[clamped];
  if (desk !== undefined) {
    return desk;
  }
  const fallback = SPECIALIST_DESKS[0];
  if (fallback === undefined) {
    throw new Error('SPECIALIST_DESKS must not be empty');
  }
  return fallback;
}
