import type {
  ParamId,
  ParamValues,
  RenderOptions,
  TrackingTelemetry,
} from '../types/live2d.ts';
import type { AgentKeyframe } from '../types/agentDriver.ts';
import {
  applyCursorGazeParams,
  computeCursorGazeTargets,
  stepCursorGaze,
  type EyeGazeAnchor,
  type Point2D,
} from '../engine/cursorGaze.ts';
import { evaluateAgentKeyframes } from '../engine/agentTimeline.ts';

export const MAX_FRAME_DT_SEC = 0.05;
export const EXPRESSION_BLEND_RATE = 11;
export const EXPRESSION_SETTLE_EPSILON = 0.004;
export const STUDIO_UI_SYNC_INTERVAL_SEC = 0.066;

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Clamp frame delta seconds to [0, maxDtSec], guarding against non-monotonic rAF timestamps and tab hitches. */
export function clampFrameDt(
  nowMs: number,
  lastTimeMs: number,
  maxDtSec = MAX_FRAME_DT_SEC
): number {
  return Math.max(0, Math.min((nowMs - lastTimeMs) / 1000, maxDtSec));
}

/**
 * Exponentially interpolate `manualParams` toward `targetExpr` in-place.
 * Returns true once every targeted channel has settled within `EXPRESSION_SETTLE_EPSILON`
 * and been snapped to its exact target value.
 */
export function stepExpressionTarget(
  manualParams: ParamValues,
  targetExpr: Partial<ParamValues>,
  dt: number
): boolean {
  const alpha = 1 - Math.exp(-EXPRESSION_BLEND_RATE * dt);
  let maxDiff = 0;
  for (const k in targetExpr) {
    const targetVal = targetExpr[k as ParamId];
    if (typeof targetVal !== 'number') continue;
    const id = k as ParamId;
    const next = lerp(manualParams[id], targetVal, alpha);
    manualParams[id] = next;
    const diff = Math.abs(next - targetVal);
    if (diff > maxDiff) maxDiff = diff;
  }
  if (maxDiff < EXPRESSION_SETTLE_EPSILON) {
    for (const k in targetExpr) {
      const targetVal = targetExpr[k as ParamId];
      if (typeof targetVal !== 'number') continue;
      manualParams[k as ParamId] = targetVal;
    }
    return true;
  }
  return false;
}

/** Apply the shared Demo mode procedural idle & 5 Hz conversational syllable wave in-place. */
export function applyDemoMotionParams(working: ParamValues, nowMs: number): void {
  const tSec = nowMs / 1000;
  working.ParamAngleX = Math.sin(tSec * 0.92) * 16 + Math.sin(tSec * 0.37) * 4;
  working.ParamAngleY = Math.sin(tSec * 1.2) * 8;
  working.ParamAngleZ = Math.cos(tSec * 0.78) * 7.5;
  working.ParamBodyAngleX = Math.sin(tSec * 0.92 - 0.35) * 7.5;
  working.ParamBodyAngleY = Math.sin(tSec * 1.2 - 0.4) * 3.5;
  working.ParamBodyAngleZ = Math.cos(tSec * 0.78 - 0.32) * 5.2;
  working.ParamArmL = Math.sin(tSec * 1.15) * 0.2;
  working.ParamArmR = Math.sin(tSec * 1.15 + 0.6) * 0.2;
  working.ParamEyeBallX = Math.sin(tSec * 1.35) * 0.7;
  working.ParamEyeBallY = Math.sin(tSec * 0.85) * 0.32;
  const talkGate = Math.max(0, Math.sin(tSec * 0.85));
  // 5 Hz: conversational syllable rate (~4-5 per second); 5.2 rad/s was only 0.83 Hz.
  const syllable = Math.max(0, Math.sin(tSec * Math.PI * 10) * 0.5 + 0.5) * talkGate;
  working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
  working.ParamMouthFunnel = Math.max(
    working.ParamMouthFunnel,
    Math.max(0, Math.cos(tSec * 2.1)) * 0.4 * talkGate
  );
  working.ParamMouthForm = lerp(
    working.ParamMouthForm,
    0.35 + Math.sin(tSec * 1.7) * 0.5,
    talkGate * 0.6
  );
}

/** Resolve cursor gaze targets, smooth eye & head states, and apply onto `working`. */
export function stepCursorGazeInto(
  working: ParamValues,
  input: {
    cursorTarget: Point2D;
    pointerClient: Point2D | null;
    eyeAnchor: EyeGazeAnchor | null;
    eyesOnly: boolean;
  },
  eyeSmooth: Point2D,
  headSmooth: Point2D,
  dt: number
): void {
  const targets = computeCursorGazeTargets(input);
  stepCursorGaze(eyeSmooth, headSmooth, targets, dt);
  applyCursorGazeParams(working, eyeSmooth, headSmooth);
}

export interface ManualMouthValues {
  ParamMouthOpenY: number;
  ParamMouthForm: number;
  ParamMouthFunnel: number;
  ParamMouthPucker: number;
  ParamMouthTongueOut: number;
  ParamMouthPress: number;
  ParamMouthShrug: number;
  ParamMouthUpperUp: number;
  ParamMouthLowerDown: number;
}

function pickFurtherFromRest(current: number, target: number | undefined, rest: number): number {
  if (typeof target !== 'number') return current;
  return Math.abs(target - rest) > Math.abs(current - rest) ? target : current;
}

/**
 * Merge manual mouth parameters with any pending expression target (choosing whichever value
 * departs further from rest) so singing lip-sync yields immediately on early blend frames.
 */
export function resolveEffectiveManualMouth(
  manual: ParamValues,
  targetExpr: Partial<ParamValues> | null,
  out: ManualMouthValues
): ManualMouthValues {
  out.ParamMouthOpenY = pickFurtherFromRest(manual.ParamMouthOpenY, targetExpr?.ParamMouthOpenY, 0);
  out.ParamMouthForm = pickFurtherFromRest(manual.ParamMouthForm, targetExpr?.ParamMouthForm, 0.25);
  out.ParamMouthFunnel = pickFurtherFromRest(manual.ParamMouthFunnel, targetExpr?.ParamMouthFunnel, 0);
  out.ParamMouthPucker = pickFurtherFromRest(manual.ParamMouthPucker, targetExpr?.ParamMouthPucker, 0);
  out.ParamMouthTongueOut = pickFurtherFromRest(manual.ParamMouthTongueOut, targetExpr?.ParamMouthTongueOut, 0);
  out.ParamMouthPress = pickFurtherFromRest(manual.ParamMouthPress, targetExpr?.ParamMouthPress, 0);
  out.ParamMouthShrug = pickFurtherFromRest(manual.ParamMouthShrug, targetExpr?.ParamMouthShrug, 0);
  out.ParamMouthUpperUp = pickFurtherFromRest(manual.ParamMouthUpperUp, targetExpr?.ParamMouthUpperUp, 0);
  out.ParamMouthLowerDown = pickFurtherFromRest(manual.ParamMouthLowerDown, targetExpr?.ParamMouthLowerDown, 0);
  return out;
}

export interface SpeechMouthSnapshot {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

/** Apply active speech synthesis viseme values and clear secondary fine-mouth channels. */
export function applySpeechMouthOverride(
  working: ParamValues,
  mouth: SpeechMouthSnapshot
): void {
  working.ParamMouthOpenY = mouth.open;
  working.ParamMouthForm = mouth.form;
  working.ParamMouthFunnel = mouth.funnel;
  working.ParamMouthPucker = mouth.pucker;
  working.ParamMouthTongueOut = 0;
  working.ParamMouthPress = 0;
  working.ParamMouthShrug = 0;
  working.ParamMouthUpperUp = 0;
  working.ParamMouthLowerDown = 0;
}

export interface AgentDriverFrameSource {
  sample(working: ParamValues, dt: number): boolean;
  isControllingEyes(): boolean;
}

/**
 * Sample autonomous AI Agent driver onto `working`.
 * Returns true when the driver is actively controlling eyes (suppressing auto-blink).
 */
export function stepAgentDriverInto(
  working: ParamValues,
  driver: AgentDriverFrameSource | null | undefined,
  dt: number
): boolean {
  if (driver?.sample(working, dt)) {
    return driver.isControllingEyes();
  }
  return false;
}

export interface ActivePluginMotionState {
  key: string;
  keyframes: AgentKeyframe[];
  durationSec: number;
  loop: boolean;
  elapsed: number;
}

/**
 * Advance a declarative / sandbox plugin motion timeline and apply sampled parameters onto `working`.
 * Returns true when a non-looping motion has completed.
 */
export function stepPluginMotionInto(
  working: ParamValues,
  pluginMotion: ActivePluginMotionState,
  dt: number
): boolean {
  pluginMotion.elapsed += dt;
  const tSample = pluginMotion.loop
    ? pluginMotion.elapsed % Math.max(0.05, pluginMotion.durationSec)
    : pluginMotion.elapsed;
  const sampled = evaluateAgentKeyframes(pluginMotion.keyframes, tSample);
  for (const k in sampled) {
    const v = sampled[k as ParamId];
    if (typeof v === 'number') {
      working[k as ParamId] = v;
    }
  }
  return !pluginMotion.loop && pluginMotion.elapsed >= pluginMotion.durationSec;
}

/** Apply approved sandbox plugin parameter overrides onto `working` in-place. */
export function applySandboxParamOverrides(
  working: ParamValues,
  overrides: ReadonlyMap<string, Partial<Record<ParamId, number>>>
): void {
  if (overrides.size === 0) return;
  for (const patch of overrides.values()) {
    for (const k in patch) {
      const v = patch[k as ParamId];
      if (typeof v === 'number') {
        working[k as ParamId] = v;
      }
    }
  }
}

export interface StudioUiSyncState {
  accum: number;
  lastDetected: boolean;
  hadLiveTelemetry: boolean;
}

export interface StudioUiSyncAction {
  syncLiveParams: boolean;
  telemetryAction: 'none' | 'set' | 'clear';
}

/**
 * Advance Studio UI state sync accumulator and decide whether to push live params
 * and/or update/clear telemetry in React state, writing into `outAction` without allocating.
 */
export function stepStudioUiSyncState(
  state: StudioUiSyncState,
  dt: number,
  latestTelemetry: TrackingTelemetry | null,
  outAction: StudioUiSyncAction,
  intervalSec = STUDIO_UI_SYNC_INTERVAL_SEC
): StudioUiSyncAction {
  outAction.syncLiveParams = false;
  outAction.telemetryAction = 'none';

  state.accum += dt;
  const detectedChanged =
    latestTelemetry !== null && latestTelemetry.faceDetected !== state.lastDetected;
  const telemetryDropped = latestTelemetry === null && state.hadLiveTelemetry;

  if (state.accum >= intervalSec || detectedChanged || telemetryDropped) {
    if (state.accum >= intervalSec) {
      state.accum = 0;
      outAction.syncLiveParams = true;
    }
    if (latestTelemetry) {
      state.hadLiveTelemetry = true;
      state.lastDetected = latestTelemetry.faceDetected;
      outAction.telemetryAction = 'set';
    } else if (state.hadLiveTelemetry) {
      state.hadLiveTelemetry = false;
      state.lastDetected = false;
      outAction.telemetryAction = 'clear';
    }
  }

  return outAction;
}

export function createDefaultRenderOptions(
  backgroundStyle: RenderOptions['backgroundStyle'] = 'studio'
): RenderOptions {
  return {
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    head9AxisEnabled: true,
    backgroundStyle,
    zoom: 1,
    panX: 0,
    panY: 0,
  };
}

function copyRenderOptionsInto(src: RenderOptions, dst: RenderOptions): void {
  dst.showMeshWireframe = src.showMeshWireframe;
  dst.showPivots = src.showPivots;
  dst.showBounds = src.showBounds;
  dst.head9AxisEnabled = src.head9AxisEnabled;
  dst.backgroundStyle = src.backgroundStyle;
  dst.backgroundImageUrl = src.backgroundImageUrl;
  dst.backgroundColorId = src.backgroundColorId;
  dst.zoom = src.zoom;
  dst.panX = src.panX;
  dst.panY = src.panY;
  dst.timeSec = src.timeSec;
}

/**
 * Smoothly interpolate mobile-sheet vertical camera offset and fill `scratchOpts` in-place
 * when an offset is active; returns `baseOpts` directly when settled at zero.
 */
export function stepMobileSheetRenderOptions(
  baseOpts: RenderOptions,
  sheetOpen: boolean,
  targetPanYOffset: number,
  sheetOffset: { panY: number; zoomAdd: number },
  dt: number,
  scratchOpts: RenderOptions
): RenderOptions {
  const camAlpha = 1 - Math.exp(-9 * dt);
  sheetOffset.panY = lerp(sheetOffset.panY, targetPanYOffset, camAlpha);
  if (sheetOpen || Math.abs(sheetOffset.panY) > 0.002) {
    copyRenderOptionsInto(baseOpts, scratchOpts);
    scratchOpts.zoom = baseOpts.zoom + sheetOffset.zoomAdd;
    scratchOpts.panY = baseOpts.panY + sheetOffset.panY;
    return scratchOpts;
  }
  return baseOpts;
}

/** Fill `scratchOpts` in-place with Holo Card stage framing overrides (zero per-frame spread). */
export function fillHoloCardRenderOptions(
  effectiveOpts: RenderOptions,
  scratchOpts: RenderOptions
): RenderOptions {
  copyRenderOptionsInto(effectiveOpts, scratchOpts);
  scratchOpts.backgroundStyle = 'transparent';
  scratchOpts.zoom = 0.94;
  scratchOpts.panX = 0;
  scratchOpts.panY = 0;
  return scratchOpts;
}

export interface FrameLoopWindow {
  requestAnimationFrame(cb: (now: number) => void): number;
  cancelAnimationFrame(id: number): void;
  performance: { now(): number };
}

export interface LoopSchedulerOptions {
  targetWindow: FrameLoopWindow;
  maxDtSec?: number;
  /**
   * Optional pacing gate evaluated BEFORE `dt` computation and `lastTime` advancement.
   * Returning `true` skips the tick without advancing the frame clock so the next accepted
   * frame receives the true elapsed interval (clamped to `maxDtSec`).
   */
  shouldSkipFrame?: (now: number, isBackgroundTick: boolean) => boolean;
  onFrame: (now: number, dt: number, isBackgroundTick: boolean) => void;
  setupBackground?: (triggerBackgroundFrame: () => void) => (() => void) | void;
}

export interface LoopScheduler {
  start(): void;
  stop(): void;
  isRunning(): boolean;
}

/**
 * Pure requestAnimationFrame + optional background ticker driver shared by Studio and Desktop Pet.
 * Maintains a monotonic frame clock and clamped dt without relying on React or DOM globals.
 */
export function createLoopScheduler(options: LoopSchedulerOptions): LoopScheduler {
  const {
    targetWindow,
    shouldSkipFrame,
    onFrame,
    setupBackground,
    maxDtSec = MAX_FRAME_DT_SEC,
  } = options;
  let running = false;
  let rafId = 0;
  let lastTime = 0;
  let bgCleanup: (() => void) | null = null;

  const step = (now: number, isBackgroundTick: boolean) => {
    if (shouldSkipFrame?.(now, isBackgroundTick)) {
      return;
    }
    const dt = clampFrameDt(now, lastTime, maxDtSec);
    lastTime = Math.max(lastTime, now);
    onFrame(now, dt, isBackgroundTick);
  };

  const rafTick = (now: number) => {
    if (!running) return;
    rafId = targetWindow.requestAnimationFrame(rafTick);
    step(now, false);
  };

  const triggerBackgroundFrame = () => {
    if (!running) return;
    step(targetWindow.performance.now(), true);
  };

  return {
    start() {
      if (running) return;
      running = true;
      lastTime = targetWindow.performance.now();
      const cleanup = setupBackground?.(triggerBackgroundFrame);
      bgCleanup = typeof cleanup === 'function' ? cleanup : null;
      rafId = targetWindow.requestAnimationFrame(rafTick);
    },
    stop() {
      if (!running) return;
      running = false;
      const cleanup = bgCleanup;
      bgCleanup = null;
      cleanup?.();
      try {
        targetWindow.cancelAnimationFrame(rafId);
      } catch {
        // Ignore if PiP window was already torn down
      }
    },
    isRunning() {
      return running;
    },
  };
}

export interface LandmarksOverlayPoint {
  x: number;
  y: number;
  z: number;
}

export interface LandmarksOverlayDrawState {
  canvas: unknown;
  width: number;
  height: number;
  privacyMode: boolean;
  landmarks: readonly LandmarksOverlayPoint[] | null;
  empty: boolean;
  length: number;
  sig0x: number;
  sig0y: number;
  sigMidX: number;
  sigMidY: number;
}

export function createLandmarksOverlayDrawState(): LandmarksOverlayDrawState {
  return {
    canvas: null,
    width: -1,
    height: -1,
    privacyMode: false,
    landmarks: null,
    empty: false,
    length: 0,
    sig0x: Number.NaN,
    sig0y: Number.NaN,
    sigMidX: Number.NaN,
    sigMidY: Number.NaN,
  };
}

/**
 * Tracks the last painted face-landmarks overlay state and returns false when
 * the canvas element, size, privacy mode, and landmarks are unchanged.
 * Transitioning to empty/null landmarks returns true once so the canvas clears,
 * then skips subsequent redundant clears.
 */
export function shouldRedrawLandmarksOverlay(
  state: LandmarksOverlayDrawState,
  canvas: unknown,
  width: number,
  height: number,
  landmarks: readonly LandmarksOverlayPoint[] | null | undefined,
  privacyMode: boolean
): boolean {
  const len = landmarks?.length ?? 0;
  if (len === 0) {
    if (
      state.empty &&
      state.canvas === canvas &&
      state.width === width &&
      state.height === height
    ) {
      return false;
    }
    state.canvas = canvas;
    state.width = width;
    state.height = height;
    state.privacyMode = privacyMode;
    state.landmarks = null;
    state.empty = true;
    state.length = 0;
    state.sig0x = Number.NaN;
    state.sig0y = Number.NaN;
    state.sigMidX = Number.NaN;
    state.sigMidY = Number.NaN;
    return true;
  }

  const pts = landmarks!;
  const p0 = pts[0];
  const pMid = pts[len >> 1];
  const sig0x = p0 ? p0.x : Number.NaN;
  const sig0y = p0 ? p0.y : Number.NaN;
  const sigMidX = pMid ? pMid.x : Number.NaN;
  const sigMidY = pMid ? pMid.y : Number.NaN;

  if (
    !state.empty &&
    state.canvas === canvas &&
    state.width === width &&
    state.height === height &&
    state.privacyMode === privacyMode &&
    state.landmarks === pts &&
    state.length === len &&
    state.sig0x === sig0x &&
    state.sig0y === sig0y &&
    state.sigMidX === sigMidX &&
    state.sigMidY === sigMidY
  ) {
    return false;
  }

  state.canvas = canvas;
  state.width = width;
  state.height = height;
  state.privacyMode = privacyMode;
  state.landmarks = pts;
  state.empty = false;
  state.length = len;
  state.sig0x = sig0x;
  state.sig0y = sig0y;
  state.sigMidX = sigMidX;
  state.sigMidY = sigMidY;
  return true;
}

export interface ObsPrimaryEpochTransitionInput {
  prevEpoch: number | null;
  nextEpoch: number | undefined;
}

export interface ObsPrimaryEpochTransitionResult {
  nextEpoch: number | null;
  changed: boolean;
}

/**
 * Tracks the server-issued `primaryEpoch` on OBS clients so same-character Studio failover
 * clears stale frames and resets local mirror physics reset tracking cleanly.
 */
export function resolveObsPrimaryEpochTransition(
  input: ObsPrimaryEpochTransitionInput
): ObsPrimaryEpochTransitionResult {
  if (typeof input.nextEpoch !== 'number' || !Number.isFinite(input.nextEpoch)) {
    return { nextEpoch: input.prevEpoch, changed: false };
  }
  return {
    nextEpoch: input.nextEpoch,
    changed: input.prevEpoch !== input.nextEpoch,
  };
}

export interface ObsMirrorEpochState {
  appliedMirrorEpoch: number;
  mirrorResetSeq: number;
  mirrorNeedsPhysicsReset: boolean;
}

/**
 * Records a new `primaryEpoch` without clearing `obsWasMirroring`, so disconnect transitions
 * still run their smooth pose blend while the next primary's first mirrored frame resets physics.
 */
export function syncObsMirrorEpoch(state: ObsMirrorEpochState, mirrorEpoch: number): void {
  if (state.appliedMirrorEpoch !== mirrorEpoch) {
    state.appliedMirrorEpoch = mirrorEpoch;
    state.mirrorResetSeq = 0;
    state.mirrorNeedsPhysicsReset = true;
  }
}

export function consumeObsMirrorPhysicsReset(
  state: ObsMirrorEpochState,
  baseShouldReset: boolean
): boolean {
  const shouldReset = state.mirrorNeedsPhysicsReset || baseShouldReset;
  state.mirrorNeedsPhysicsReset = false;
  return shouldReset;
}
