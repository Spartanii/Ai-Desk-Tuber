import { useEffect, useRef } from 'react';
import { createDefaultParams, type ParamValues } from '../types/live2d.ts';
import type { Point2D } from '../engine/cursorGaze.ts';
import {
  createLoopScheduler,
  type FrameLoopWindow,
} from './renderLoopCore.ts';

export interface StudioLoopScratch {
  readonly workingParams: ParamValues;
  readonly cursorSmooth: Point2D;
  readonly cursorEyeSmooth: Point2D;
}

export interface UseStudioRenderLoopOptions {
  /** Whether the animation loop should run. Defaults to true. */
  enabled?: boolean;
  /** Window driving requestAnimationFrame (e.g., Document PiP window). Defaults to global window. */
  targetWindow?: FrameLoopWindow | null;
  /** Called when the loop is suspended (`enabled === false`). */
  onSuspend?: () => void;
  /** Called right before starting the loop when `enabled` becomes true or `targetWindow` changes. */
  onResume?: () => void;
  /** Optional pacing gate checked before advancing the frame clock (`lastTime`). */
  shouldSkipFrame?: (now: number, isBackgroundTick: boolean) => boolean;
  /** Optional installer for a background fallback ticker; receives a background-tick callback and returns cleanup. */
  setupBackground?: (
    triggerBackgroundFrame: () => void,
    activeWin: FrameLoopWindow
  ) => (() => void) | void;
  /** Per-frame callback with monotonic timestamp, clamped dt (<= 0.05s), background flag, and preallocated scratch buffers. */
  onFrame: (
    now: number,
    dt: number,
    isBackgroundTick: boolean,
    scratch: StudioLoopScratch
  ) => void;
}

const UNINIT = Symbol('uninitialized');

/**
 * Shared 60-120 FPS requestAnimationFrame loop hook used by both Studio (`App`) and Desktop Pet (`PetApp`).
 * Owns preallocated per-frame scratch buffers so neither caller allocates working frames during animation,
 * while keeping chunk dependencies strictly limited to modules already shared by both entry points.
 */
export function useStudioRenderLoop(options: UseStudioRenderLoopOptions): void {
  const enabled = options.enabled ?? true;
  const targetWindow = options.targetWindow ?? null;

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const scratchRef = useRef<StudioLoopScratch | typeof UNINIT>(UNINIT);
  if (scratchRef.current === UNINIT) {
    scratchRef.current = {
      workingParams: createDefaultParams(),
      cursorSmooth: { x: 0, y: 0 },
      cursorEyeSmooth: { x: 0, y: 0 },
    };
  }

  useEffect(() => {
    const scratch = scratchRef.current as StudioLoopScratch;
    if (!enabled) {
      optionsRef.current.onSuspend?.();
      return;
    }
    optionsRef.current.onResume?.();

    const activeWin: FrameLoopWindow = targetWindow ?? window;
    const scheduler = createLoopScheduler({
      targetWindow: activeWin,
      shouldSkipFrame: (now, isBackgroundTick) =>
        optionsRef.current.shouldSkipFrame?.(now, isBackgroundTick) === true,
      onFrame: (now, dt, isBackgroundTick) => {
        optionsRef.current.onFrame(now, dt, isBackgroundTick, scratch);
      },
      setupBackground: optionsRef.current.setupBackground
        ? (triggerBg) => optionsRef.current.setupBackground?.(triggerBg, activeWin)
        : undefined,
    });
    scheduler.start();
    return () => {
      scheduler.stop();
    };
  }, [enabled, targetWindow]);
}
