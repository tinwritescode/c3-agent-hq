import { describe, expect, it } from 'vitest';

import {
  getConnectorStation,
  MEETING_TABLE,
  OFFICE_PATHFINDING_GRID,
  SPECIALIST_DESKS,
} from './office-map';
import {
  findPath,
  type GridPoint,
  manhattanDistance,
  type PathfindingGrid,
  pointKey,
} from './pathfinding';

function gridFromAscii(lines: readonly string[]): PathfindingGrid {
  const rows = lines.length;
  const cols = lines[0]?.length ?? 0;
  return {
    cols,
    rows,
    isWalkable: (col, row) => {
      const ch = lines[row]?.[col];
      return ch === '.';
    },
  };
}

describe('A* pathfinding', () => {
  it('finds the shortest cardinal path around obstacles on a grid', () => {
    const grid = gridFromAscii(['.......', '..###..', '....#..', '..#.#..', '.......']);

    const start: GridPoint = { col: 1, row: 1 };
    const goal: GridPoint = { col: 5, row: 1 };
    const path = findPath(grid, start, goal);

    expect(path[0]).toEqual(start);
    expect(path[path.length - 1]).toEqual(goal);
    // Shortest path goes up to row 0 (6 steps -> 7 nodes) rather than down around row 4.
    expect(path.length).toBe(7);

    expect(path.every((step) => grid.isWalkable(step.col, step.row))).toBe(true);
    const stepDistances = path.slice(1).map((step, index) => {
      const prev = path[index] ?? step;
      return manhattanDistance(prev, step);
    });
    expect(stepDistances.every((distance) => distance === 1)).toBe(true);
  });

  it('routes cleanly across the Agent HQ office map around desks and the Meeting Table', () => {
    const leadSeat = SPECIALIST_DESKS[0]?.seatTile ?? { col: 3, row: 6 };
    const mcpStation = getConnectorStation('mcp_http').interactTile;

    const path = findPath(OFFICE_PATHFINDING_GRID, leadSeat, mcpStation);
    expect(path[0]).toEqual(leadSeat);
    expect(path[path.length - 1]).toEqual(mcpStation);
    expect(path.length).toBeGreaterThan(5);

    for (const tile of path) {
      expect(OFFICE_PATHFINDING_GRID.isWalkable(tile.col, tile.row)).toBe(true);
    }
  });

  it('falls back to the nearest reachable unoccupied adjacent tile when goal is occupied', () => {
    const start: GridPoint = { col: 10, row: 5 };
    const occupiedGoal: GridPoint = { col: 13, row: 5 };
    const occupied = new Set<string>([pointKey(occupiedGoal)]);

    const path = findPath(OFFICE_PATHFINDING_GRID, start, occupiedGoal, occupied);
    const dest = path[path.length - 1];
    expect(dest).toBeDefined();
    if (dest === undefined) return;

    expect(dest).not.toEqual(occupiedGoal);
    expect(occupied.has(pointKey(dest))).toBe(false);
    expect(OFFICE_PATHFINDING_GRID.isWalkable(dest.col, dest.row)).toBe(true);
    expect(manhattanDistance(dest, occupiedGoal)).toBe(1);
  });

  it('falls back to the nearest walkable tile when clicking an unwalkable solid obstacle', () => {
    const start: GridPoint = { col: 8, row: 6 };
    const solidTableTile = MEETING_TABLE.tiles[0] ?? { col: 10, row: 6 };

    const path = findPath(OFFICE_PATHFINDING_GRID, start, solidTableTile);
    const dest = path[path.length - 1];
    expect(dest).toBeDefined();
    if (dest === undefined) return;

    expect(OFFICE_PATHFINDING_GRID.isWalkable(dest.col, dest.row)).toBe(true);
    expect(manhattanDistance(dest, solidTableTile)).toBe(1);
  });

  it('gracefully stops at the closest reachable tile when the goal is completely walled off', () => {
    const grid = gridFromAscii(['..#..', '..#..', '..#..']);
    const start: GridPoint = { col: 0, row: 1 };
    const walledGoal: GridPoint = { col: 4, row: 1 };

    const path = findPath(grid, start, walledGoal);
    const dest = path[path.length - 1];
    expect(dest).toEqual({ col: 1, row: 1 });
    for (const step of path) {
      expect(grid.isWalkable(step.col, step.row)).toBe(true);
    }
  });

  it('returns a single-point path when start already equals goal', () => {
    const start: GridPoint = { col: 11, row: 10 };
    expect(findPath(OFFICE_PATHFINDING_GRID, start, start)).toEqual([start]);
  });
});
