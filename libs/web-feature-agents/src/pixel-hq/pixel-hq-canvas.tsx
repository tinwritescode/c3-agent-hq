import { m } from '@c3/web-i18n';
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useRef } from 'react';

import { CANVAS_HEIGHT, CANVAS_WIDTH, GRID_COLS, GRID_ROWS } from './office-map';
import {
  commandDirectorStep,
  commandDirectorWalkTo,
  createOfficeSimulation,
  hitTestSimulation,
  type OfficeSimulationState,
  type OfficeSyncInput,
  type PixelHqHitResult,
  type PixelHqSelection,
  resetDirectorPosition,
  stepOfficeSimulation,
  syncOfficeSimulation,
} from './office-simulation';
import type { GridPoint } from './pathfinding';
import { type PixelHqCanvasLabels, renderOfficeScene } from './pixel-sprites';

export interface DirectorCommand {
  readonly nonce: number;
  readonly action: 'step' | 'reset';
  readonly dCol?: number | undefined;
  readonly dRow?: number | undefined;
}

export interface PixelHqCanvasProps {
  readonly syncInput: OfficeSyncInput;
  readonly selection: PixelHqSelection | undefined;
  readonly labels: PixelHqCanvasLabels;
  readonly directorCommand?: DirectorCommand | undefined;
  readonly onHit: (hit: PixelHqHitResult) => void;
  readonly onDirectorPositionChange?: ((pos: GridPoint) => void) | undefined;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function PixelHqCanvas({
  syncInput,
  selection,
  labels,
  directorCommand,
  onHit,
  onDirectorPositionChange,
}: PixelHqCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simRef = useRef<OfficeSimulationState | undefined>(undefined);
  const selectionRef = useRef<PixelHqSelection | undefined>(selection);
  const labelsRef = useRef<PixelHqCanvasLabels>(labels);
  const lastReportedPosRef = useRef<GridPoint | undefined>(undefined);
  const onDirectorPosRef = useRef(onDirectorPositionChange);

  const reportDirectorIfMoved = useCallback((next: OfficeSimulationState): void => {
    const col = Math.round(next.director.x);
    const row = Math.round(next.director.y);
    const prev = lastReportedPosRef.current;
    if (prev !== undefined && prev.col === col && prev.row === row) {
      return;
    }
    const nextPoint: GridPoint = { col, row };
    lastReportedPosRef.current = nextPoint;
    onDirectorPosRef.current?.(nextPoint);
  }, []);

  const drawNow = useCallback((): void => {
    const canvas = canvasRef.current;
    const sim = simRef.current;
    if (canvas === null || sim === undefined) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      return;
    }
    renderOfficeScene(ctx, sim, selectionRef.current, labelsRef.current);
  }, []);

  // Keep latest callback ref synced outside render.
  useEffect(() => {
    onDirectorPosRef.current = onDirectorPositionChange;
  }, [onDirectorPositionChange]);

  // Keep latest selection & localized labels synced and redraw immediately.
  useEffect(() => {
    selectionRef.current = selection;
    labelsRef.current = labels;
    drawNow();
  }, [selection, labels, drawNow]);

  // Reconcile SSE snapshot updates into simulation state immediately.
  useEffect(() => {
    const current = simRef.current ?? createOfficeSimulation(syncInput);
    simRef.current = syncOfficeSimulation(current, syncInput);
    drawNow();
  }, [syncInput, drawNow]);

  // Apply external accessible Director D-Pad / Reset commands.
  useEffect(() => {
    if (directorCommand === undefined || simRef.current === undefined) {
      return;
    }
    const next =
      directorCommand.action === 'reset'
        ? resetDirectorPosition(simRef.current)
        : commandDirectorStep(simRef.current, directorCommand.dCol ?? 0, directorCommand.dRow ?? 0);
    simRef.current = next;
    reportDirectorIfMoved(next);
    drawNow();
  }, [directorCommand, reportDirectorIfMoved, drawNow]);

  // Smooth requestAnimationFrame loop respecting prefers-reduced-motion and visibility.
  useEffect(() => {
    let rafId = 0;
    let lastTimestamp = 0;
    let cancelled = false;

    const tick = (timestamp: number): void => {
      if (cancelled) {
        return;
      }
      if (!document.hidden && simRef.current !== undefined) {
        const dt = lastTimestamp === 0 ? 0.016 : (timestamp - lastTimestamp) / 1000;
        const reduced = prefersReducedMotion();
        const next = stepOfficeSimulation(simRef.current, dt, reduced);
        simRef.current = next;
        reportDirectorIfMoved(next);
        drawNow();
      }
      lastTimestamp = timestamp;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [reportDirectorIfMoved, drawNow]);

  function handleCanvasClick(event: MouseEvent<HTMLButtonElement>): void {
    // Ignore keyboard-synthesized clicks (Enter/Space) which have detail === 0.
    if (event.detail === 0) {
      return;
    }
    const canvas = canvasRef.current;
    const sim = simRef.current;
    if (canvas === null || sim === undefined) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const tileX = ((event.clientX - rect.left) / rect.width) * GRID_COLS;
    const tileY = ((event.clientY - rect.top) / rect.height) * GRID_ROWS;
    const hit = hitTestSimulation(sim, tileX, tileY);
    if (hit.kind === 'floor') {
      const next = commandDirectorWalkTo(sim, hit.tile);
      simRef.current = next;
      if (prefersReducedMotion()) {
        const snapped = stepOfficeSimulation(next, 0.016, true);
        simRef.current = snapped;
        reportDirectorIfMoved(snapped);
      }
      drawNow();
    }
    onHit(hit);
  }

  function handleStageKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (isEditableElement(event.target) || simRef.current === undefined) {
      return;
    }
    let dCol = 0;
    let dRow = 0;
    switch (event.key) {
      case 'ArrowUp':
      case 'w':
      case 'W':
        dRow = -1;
        break;
      case 'ArrowDown':
      case 's':
      case 'S':
        dRow = 1;
        break;
      case 'ArrowLeft':
      case 'a':
      case 'A':
        dCol = -1;
        break;
      case 'ArrowRight':
      case 'd':
      case 'D':
        dCol = 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = commandDirectorStep(simRef.current, dCol, dRow);
    simRef.current = next;
    reportDirectorIfMoved(next);
    drawNow();
  }

  return (
    <button
      type="button"
      aria-label={m.agents_hq_canvas_label()}
      onClick={handleCanvasClick}
      onKeyDown={handleStageKeyDown}
      className="border-border focus-visible:ring-ring relative block w-full cursor-pointer overflow-hidden rounded-xl border bg-slate-950 p-0 text-left outline-none focus-visible:ring-2"
    >
      <canvas
        ref={canvasRef}
        width={CANVAS_WIDTH}
        height={CANVAS_HEIGHT}
        className="block aspect-[3/2] w-full [image-rendering:pixelated]"
      />
    </button>
  );
}
