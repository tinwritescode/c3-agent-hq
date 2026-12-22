export interface GridPoint {
  readonly col: number;
  readonly row: number;
}

export interface PathfindingGrid {
  readonly cols: number;
  readonly rows: number;
  readonly isWalkable: (col: number, row: number) => boolean;
}

const CARDINAL_DIRS: readonly GridPoint[] = [
  { col: 0, row: -1 },
  { col: 1, row: 0 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
];

export function pointKey(point: GridPoint): string {
  return `${point.col},${point.row}`;
}

export function samePoint(a: GridPoint, b: GridPoint): boolean {
  return a.col === b.col && a.row === b.row;
}

export function manhattanDistance(a: GridPoint, b: GridPoint): number {
  return Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
}

function inBounds(grid: PathfindingGrid, col: number, row: number): boolean {
  return col >= 0 && col < grid.cols && row >= 0 && row < grid.rows;
}

function isPassable(
  grid: PathfindingGrid,
  point: GridPoint,
  startKey: string,
  occupied: ReadonlySet<string> | undefined,
): boolean {
  if (!inBounds(grid, point.col, point.row)) {
    return false;
  }
  if (!grid.isWalkable(point.col, point.row)) {
    return false;
  }
  const key = pointKey(point);
  if (key === startKey) {
    return true;
  }
  return occupied === undefined || !occupied.has(key);
}

function reconstructPath(
  cameFrom: ReadonlyMap<string, GridPoint>,
  current: GridPoint,
): GridPoint[] {
  const reversed: GridPoint[] = [current];
  let cursor = current;
  while (true) {
    const parent = cameFrom.get(pointKey(cursor));
    if (parent === undefined) {
      break;
    }
    reversed.push(parent);
    cursor = parent;
  }
  reversed.reverse();
  return reversed;
}

/**
 * Finds the nearest reachable walkable unoccupied tile closest to `goal` using BFS from `start`.
 * Guarantees graceful fallback when the target tile is occupied, solid, or walled off.
 */
function findFallbackGoal(
  grid: PathfindingGrid,
  start: GridPoint,
  goal: GridPoint,
  occupied: ReadonlySet<string> | undefined,
): GridPoint {
  const startKey = pointKey(start);
  const visited = new Set<string>([startKey]);
  const queue: Array<{ readonly point: GridPoint; readonly steps: number }> = [
    { point: start, steps: 0 },
  ];

  let bestPoint = start;
  let bestDist = manhattanDistance(start, goal);
  let bestSteps = 0;

  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }

    const dist = manhattanDistance(current.point, goal);
    const isStart = samePoint(current.point, start);
    const isFree = !isStart || occupied === undefined || !occupied.has(startKey) || bestSteps === 0;
    if (isFree && (dist < bestDist || (dist === bestDist && current.steps < bestSteps))) {
      bestPoint = current.point;
      bestDist = dist;
      bestSteps = current.steps;
    }

    for (const dir of CARDINAL_DIRS) {
      const next: GridPoint = {
        col: current.point.col + dir.col,
        row: current.point.row + dir.row,
      };
      const key = pointKey(next);
      if (visited.has(key) || !isPassable(grid, next, startKey, occupied)) {
        continue;
      }
      visited.add(key);
      queue.push({ point: next, steps: current.steps + 1 });
    }
  }

  return bestPoint;
}

/**
 * Pure 4-directional A* pathfinder with Manhattan heuristic and automatic fallback to the nearest
 * reachable unoccupied tile when `goal` is solid, occupied, or completely unreachable.
 */
export function findPath(
  grid: PathfindingGrid,
  start: GridPoint,
  goal: GridPoint,
  occupied?: ReadonlySet<string>,
): GridPoint[] {
  const startPoint: GridPoint = {
    col: Math.round(start.col),
    row: Math.round(start.row),
  };
  const requestedGoal: GridPoint = {
    col: Math.round(goal.col),
    row: Math.round(goal.row),
  };

  if (!inBounds(grid, startPoint.col, startPoint.row)) {
    return [startPoint];
  }

  const startKey = pointKey(startPoint);
  const effectiveGoal = isPassable(grid, requestedGoal, startKey, occupied)
    ? requestedGoal
    : findFallbackGoal(grid, startPoint, requestedGoal, occupied);

  if (samePoint(startPoint, effectiveGoal)) {
    return [startPoint];
  }

  const openList: GridPoint[] = [startPoint];
  const openSet = new Set<string>([startKey]);
  const closedSet = new Set<string>();
  const cameFrom = new Map<string, GridPoint>();
  const gScore = new Map<string, number>([[startKey, 0]]);
  const fScore = new Map<string, number>([
    [startKey, manhattanDistance(startPoint, effectiveGoal)],
  ]);

  let closestNode = startPoint;
  let closestDist = manhattanDistance(startPoint, effectiveGoal);

  while (openList.length > 0) {
    let bestIdx = 0;
    let bestPoint = openList[0];
    if (bestPoint === undefined) {
      break;
    }
    let bestKey = pointKey(bestPoint);
    let bestF = fScore.get(bestKey) ?? Number.POSITIVE_INFINITY;
    let bestH = manhattanDistance(bestPoint, effectiveGoal);

    for (let i = 1; i < openList.length; i += 1) {
      const candidate = openList[i];
      if (candidate === undefined) {
        continue;
      }
      const key = pointKey(candidate);
      const candF = fScore.get(key) ?? Number.POSITIVE_INFINITY;
      const candH = manhattanDistance(candidate, effectiveGoal);
      if (candF < bestF || (candF === bestF && candH < bestH)) {
        bestIdx = i;
        bestPoint = candidate;
        bestKey = key;
        bestF = candF;
        bestH = candH;
      }
    }

    if (samePoint(bestPoint, effectiveGoal)) {
      return reconstructPath(cameFrom, bestPoint);
    }

    openList.splice(bestIdx, 1);
    openSet.delete(bestKey);
    closedSet.add(bestKey);

    if (bestH < closestDist) {
      closestDist = bestH;
      closestNode = bestPoint;
    }

    const currentG = gScore.get(bestKey) ?? Number.POSITIVE_INFINITY;

    for (const dir of CARDINAL_DIRS) {
      const neighbor: GridPoint = {
        col: bestPoint.col + dir.col,
        row: bestPoint.row + dir.row,
      };
      const neighborKey = pointKey(neighbor);
      if (closedSet.has(neighborKey) || !isPassable(grid, neighbor, startKey, occupied)) {
        continue;
      }

      const tentativeG = currentG + 1;
      const previousG = gScore.get(neighborKey);
      if (previousG !== undefined && tentativeG >= previousG) {
        continue;
      }

      cameFrom.set(neighborKey, bestPoint);
      gScore.set(neighborKey, tentativeG);
      fScore.set(neighborKey, tentativeG + manhattanDistance(neighbor, effectiveGoal));
      if (!openSet.has(neighborKey)) {
        openSet.add(neighborKey);
        openList.push(neighbor);
      }
    }
  }

  // If effectiveGoal was still walled off from start, walk to the closest reachable tile.
  return reconstructPath(cameFrom, closestNode);
}
