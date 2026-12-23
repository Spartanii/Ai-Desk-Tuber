import type { ParamValues } from '../types/live2d.ts';

export interface MicLipFrameLike {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
  activity: number;
}

export interface MicLipSampleOptionsLike {
  dtSec?: number;
  smoothing?: number;
  sensitivity?: number;
  lipSpeed?: number;
}

export interface MicLipAudioSource {
  getMouthOpen(options?: MicLipSampleOptionsLike): number;
  getMouthStateInto?: (
    out: MicLipFrameLike,
    options?: MicLipSampleOptionsLike
  ) => MicLipFrameLike;
}

export interface MicLipEnvelopeState {
  envVol: number;
  smoothVol: number;
  holdTimer: number;
  readonly frameScratch: MicLipFrameLike;
  readonly optionsScratch: MicLipSampleOptionsLike;
}

export const DEFAULT_MIC_LIP_SPEED = 0.75;
export const MIN_MIC_LIP_SPEED = 0.3;
export const MAX_MIC_LIP_SPEED = 1.5;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo <= 0 && hi >= 0 ? 0 : lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export function clampMicLipSpeed(value: unknown, fallback = DEFAULT_MIC_LIP_SPEED): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return clamp(value, MIN_MIC_LIP_SPEED, MAX_MIC_LIP_SPEED);
  }
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : DEFAULT_MIC_LIP_SPEED;
  return clamp(safeFallback, MIN_MIC_LIP_SPEED, MAX_MIC_LIP_SPEED);
}

export function createMicLipEnvelopeState(): MicLipEnvelopeState {
  return {
    envVol: 0,
    smoothVol: 0,
    holdTimer: 0,
    frameScratch: { open: 0, form: 0, funnel: 0, pucker: 0, activity: 0 },
    optionsScratch: { dtSec: 1 / 60, smoothing: 0.35, sensitivity: 1, lipSpeed: DEFAULT_MIC_LIP_SPEED },
  };
}

export function resetMicLipEnvelopeState(state: MicLipEnvelopeState): void {
  state.envVol = 0;
  state.smoothVol = 0;
  state.holdTimer = 0;
}

/**
 * Applies microphone lip-sync with an independent dt-invariant transition speed cap (`lipSpeed`).
 * Delegates directly to `audio.getMouthStateInto` when the player package provides native formant
 * and slew-rate limiting; otherwise shapes `audio.getMouthOpen()` through the matching two-stage
 * syllable-hold + open/close velocity limiter.
 */
export function stepMicLipSpeed(
  working: ParamValues,
  audio: MicLipAudioSource,
  state: MicLipEnvelopeState,
  dtSec: number,
  smoothing: number,
  sensitivity: number,
  lipSpeed = DEFAULT_MIC_LIP_SPEED
): number {
  const dt = clamp(dtSec, 0.001, 0.08);
  const sm = clamp(smoothing, 0.05, 0.85);
  const sens = clamp(sensitivity, 0.35, 2.0);
  const speed = clampMicLipSpeed(lipSpeed);

  if (typeof audio.getMouthStateInto === 'function') {
    const opts = state.optionsScratch;
    opts.dtSec = dt;
    opts.smoothing = sm;
    opts.sensitivity = sens;
    opts.lipSpeed = speed;
    const lip = audio.getMouthStateInto(state.frameScratch, opts);
    const open = clamp(lip.open, 0, 1);
    const activity = clamp(lip.activity, 0, 1);
    const funnel = clamp(lip.funnel, 0, 1);
    const pucker = clamp(lip.pucker, 0, 1);
    const form = clamp(lip.form, -1, 1);
    if (open > 0.001) {
      working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, open);
    }
    if (activity > 0.01) {
      const blend = activity * 0.82;
      working.ParamMouthForm = clamp(
        working.ParamMouthForm + (form - working.ParamMouthForm * 0.32) * blend,
        -1,
        1
      );
      working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, funnel);
      working.ParamMouthPucker = Math.max(working.ParamMouthPucker, pucker);
    }
    state.smoothVol = open;
    return open;
  }

  const target = clamp(audio.getMouthOpen() * sens, 0, 1);
  const smBase = 0.55 + (sm / 0.35) * 0.45;
  const smScale = smBase * (1 + Math.max(0, sm - 0.35) * 0.85);
  const invSpeed = 1 / speed;
  const speedPow85 = Math.pow(invSpeed, 0.85);
  const tauAttack = 0.036 * smScale * speedPow85;
  const tauRelease = 0.105 * smScale * Math.pow(invSpeed, 0.9);
  const tauMuscle = 0.032 * smScale * speedPow85;
  const holdDur = 0.036 * smScale * Math.pow(invSpeed, 0.7);
  const maxOpenDelta = ((10.5 * speed) / smScale) * dt;
  const maxCloseDelta = ((5.2 * speed) / smScale) * dt;

  if (target >= state.envVol) {
    state.envVol += (target - state.envVol) * (1 - Math.exp(-dt / tauAttack));
    if (state.envVol > 0.08) {
      state.holdTimer = holdDur;
    }
  } else if (state.holdTimer > 0) {
    state.holdTimer = Math.max(0, state.holdTimer - dt);
    state.envVol += (target - state.envVol) * (1 - Math.exp(-dt / (tauRelease * 2.2)));
  } else {
    state.envVol += (target - state.envVol) * (1 - Math.exp(-dt / tauRelease));
  }

  const nextSmooth =
    state.smoothVol + (state.envVol - state.smoothVol) * (1 - Math.exp(-dt / tauMuscle));
  const deltaSmooth = nextSmooth - state.smoothVol;
  if (deltaSmooth > maxOpenDelta) {
    state.smoothVol += maxOpenDelta;
  } else if (deltaSmooth < -maxCloseDelta) {
    state.smoothVol -= maxCloseDelta;
  } else {
    state.smoothVol = nextSmooth;
  }

  if (state.smoothVol < 0.002 && target === 0) {
    state.smoothVol = 0;
  }

  if (state.smoothVol > 0.001) {
    working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, state.smoothVol);
  }
  return state.smoothVol;
}
