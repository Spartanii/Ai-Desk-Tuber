/**
 * Real-Time Vocal Singing Lip Sync Engine (Stage 2).
 *
 * Pure client-side Web Audio DSP (zero runtime dependencies, zero external models/network):
 * - Reuses the shared per-`<audio>` MediaElementAudioSourceNode via `mediaAudioGraph.ts`
 *   with a lazy parallel stereo Mid/Side side-chain (`Mid = 0.5*(L+R)`, `Side = 0.5*(L-R)`)
 * - 4-factor Singing VAD (160–4200 Hz vocal band):
 *   1. Stereo center ratio `Mid / (Mid + Side)` (gracefully neutral on mono tracks where Side ~ 0)
 *   2. Spectral harmonicity (spectral flatness + peak-to-mean crest tonality)
 *   3. Percussion transient rejection (low-band kick dominance + broadband flux & high-band burst)
 *   4. Hysteresis gate (open > close + hold + exponential decay to idle)
 * - Conservative F1/F2 formant classification mapping to `REST | A | I | U | E | O`
 *   and canonical `ParamMouthOpenY / ParamMouthForm / ParamMouthFunnel / ParamMouthPucker`
 *   (degrades gracefully to neutral vocal open/close when formant confidence is low)
 * - Fixed-size pre-allocated A/V offset ring buffer (`-300..+300 ms`, step 25 ms, zero per-frame GC)
 * - Strict mouth-source arbitration: `TTS > Mic > Manual mouth > Webcam (opt-in) > Singing`
 * - Strictly zero spectrum reads when disabled, paused, ended, errored, idle, or yielded
 */

import type { ParamValues } from '../types/live2d.ts';
import {
  acquireMediaAudioGraph,
  ensureMidSideBranch,
  resumeMediaAudioGraph,
  type CachedMediaAudioGraph,
} from './mediaAudioGraph.ts';

export type SingingViseme = 'REST' | 'A' | 'I' | 'U' | 'E' | 'O';
export type SingingYieldSource = 'tts' | 'mic' | 'manual' | 'webcam' | null;

export interface SingingLipSyncSettings {
  /** Mouth opening amplitude multiplier (0.3..1.6, default 1.0). */
  amplitude: number;
  /** Vocal gate sensitivity multiplier (0.4..1.8, default 1.0). */
  sensitivity: number;
  /** Mouth transition smoothing (0.1..0.9, default 0.45). */
  smoothing: number;
  /** A/V offset in ms (-300..+300, step 25, default 0; positive delays mouth). */
  avOffsetMs: number;
  /** Whether singing lip sync may take over mouth parameters during webcam/iPhone face tracking. */
  allowDuringFaceTracking: boolean;
}

export const DEFAULT_SINGING_LIP_SYNC_SETTINGS: Readonly<SingingLipSyncSettings> = Object.freeze({
  amplitude: 1.0,
  sensitivity: 1.0,
  smoothing: 0.45,
  avOffsetMs: 0,
  allowDuringFaceTracking: false,
});

export interface SingingLipSyncStatus {
  active: boolean;
  confidence: number;
  viseme: SingingViseme;
  yieldedTo: SingingYieldSource;
}

export const IDLE_SINGING_STATUS: Readonly<SingingLipSyncStatus> = Object.freeze({
  active: false,
  confidence: 0,
  viseme: 'REST',
  yieldedTo: null,
});

export interface SingingLipSyncSample {
  mouthOpenY: number;
  mouthForm: number;
  mouthFunnel: number;
  mouthPucker: number;
  active: boolean;
  confidence: number;
  viseme: SingingViseme;
}

export const ZERO_SINGING_LIP_SYNC_SAMPLE: Readonly<SingingLipSyncSample> = Object.freeze({
  mouthOpenY: 0,
  mouthForm: 0.25,
  mouthFunnel: 0,
  mouthPucker: 0,
  active: false,
  confidence: 0,
  viseme: 'REST',
});

export interface SingingLipSyncAnalysisStats {
  spectrumReads: number;
  processorFrames: number;
  attached: boolean;
  midSideAttached: boolean;
  ctxState: string;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo <= 0 && hi >= 0 ? 0 : lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function roundStep(v: number, step: number): number {
  return Math.round(v / step) * step;
}

export function normalizeSingingLipSyncSettings(
  raw?: Partial<SingingLipSyncSettings> | null
): SingingLipSyncSettings {
  const d = DEFAULT_SINGING_LIP_SYNC_SETTINGS;
  return {
    amplitude:
      typeof raw?.amplitude === 'number' && Number.isFinite(raw.amplitude)
        ? Math.round(roundStep(clamp(raw.amplitude, 0.3, 1.6), 0.05) * 100) / 100
        : d.amplitude,
    sensitivity:
      typeof raw?.sensitivity === 'number' && Number.isFinite(raw.sensitivity)
        ? Math.round(roundStep(clamp(raw.sensitivity, 0.4, 1.8), 0.05) * 100) / 100
        : d.sensitivity,
    smoothing:
      typeof raw?.smoothing === 'number' && Number.isFinite(raw.smoothing)
        ? Math.round(roundStep(clamp(raw.smoothing, 0.1, 0.9), 0.05) * 100) / 100
        : d.smoothing,
    avOffsetMs:
      typeof raw?.avOffsetMs === 'number' && Number.isFinite(raw.avOffsetMs)
        ? Math.round(roundStep(clamp(raw.avOffsetMs, -300, 300), 25))
        : d.avOffsetMs,
    allowDuringFaceTracking:
      typeof raw?.allowDuringFaceTracking === 'boolean'
        ? raw.allowDuringFaceTracking
        : d.allowDuringFaceTracking,
  };
}

export function isDefaultSingingLipSyncSettings(s: SingingLipSyncSettings): boolean {
  const d = DEFAULT_SINGING_LIP_SYNC_SETTINGS;
  return (
    Math.abs(s.amplitude - d.amplitude) < 0.01 &&
    Math.abs(s.sensitivity - d.sensitivity) < 0.01 &&
    Math.abs(s.smoothing - d.smoothing) < 0.01 &&
    Math.abs(s.avOffsetMs - d.avOffsetMs) < 1 &&
    s.allowDuringFaceTracking === d.allowDuringFaceTracking
  );
}

/**
 * Strict mouth-source arbitration:
 * `TTS > Mic > Manual mouth (> threshold in manual mode) > Webcam (unless opted in) > Singing`.
 */
export function resolveSingingMouthPriority(input: {
  ttsActive: boolean;
  micActive: boolean;
  mode: string;
  manualMouthOpenY: number;
  manualMouthForm?: number;
  manualMouthFunnel?: number;
  manualMouthPucker?: number;
  manualMouthTongueOut?: number;
  manualMouthPress?: number;
  manualMouthShrug?: number;
  manualMouthUpperUp?: number;
  manualMouthLowerDown?: number;
  faceTrackingActive: boolean;
  allowDuringFaceTracking: boolean;
}): SingingYieldSource {
  if (input.ttsActive) return 'tts';
  if (input.micActive) return 'mic';
  if (
    input.mode === 'manual' &&
    (Math.abs(input.manualMouthOpenY) > 0.05 ||
      (input.manualMouthForm !== undefined && Math.abs(input.manualMouthForm - 0.25) > 0.08) ||
      Math.abs(input.manualMouthFunnel ?? 0) > 0.08 ||
      Math.abs(input.manualMouthPucker ?? 0) > 0.08 ||
      Math.abs(input.manualMouthTongueOut ?? 0) > 0.08 ||
      Math.abs(input.manualMouthPress ?? 0) > 0.08 ||
      Math.abs(input.manualMouthShrug ?? 0) > 0.08 ||
      Math.abs(input.manualMouthUpperUp ?? 0) > 0.08 ||
      Math.abs(input.manualMouthLowerDown ?? 0) > 0.08)
  ) {
    return 'manual';
  }
  if (input.faceTrackingActive && !input.allowDuringFaceTracking) {
    return 'webcam';
  }
  return null;
}

/**
 * Apply a singing lip-sync sample onto `working`.
 * Returns `false` and makes zero writes when yielded or settled at rest.
 */
export function applySingingLipSyncToParams(
  working: ParamValues,
  sample: SingingLipSyncSample,
  yieldedTo: SingingYieldSource
): boolean {
  if (yieldedTo !== null) return false;
  if (!sample.active && sample.mouthOpenY < 0.001) return false;

  working.ParamMouthOpenY = clamp(sample.mouthOpenY, 0, 1);
  working.ParamMouthForm = clamp(sample.mouthForm, -1, 1);
  working.ParamMouthFunnel = clamp(sample.mouthFunnel, 0, 1);
  working.ParamMouthPucker = clamp(sample.mouthPucker, 0, 1);
  working.ParamMouthTongueOut = 0;
  working.ParamMouthPress = 0;
  working.ParamMouthShrug = 0;
  working.ParamMouthUpperUp = 0;
  working.ParamMouthLowerDown = 0;
  return true;
}

interface MouthPreset {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

const VISEME_CODES: readonly SingingViseme[] = ['REST', 'A', 'I', 'U', 'E', 'O'];

const VISEME_SHAPES: Record<SingingViseme, MouthPreset> = {
  REST: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
  A: { open: 0.94, form: 0.42, funnel: 0.14, pucker: 0 },
  I: { open: 0.34, form: 0.98, funnel: 0, pucker: 0 },
  U: { open: 0.40, form: -0.45, funnel: 0.56, pucker: 0.92 },
  E: { open: 0.62, form: 0.64, funnel: 0.06, pucker: 0 },
  O: { open: 0.80, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

// Typical vocal F1/F2 formant anchors (Hz) covering sung female/anime & unisex ranges.
const VOWEL_FORMANTS: ReadonlyArray<{
  code: number; // index into VISEME_CODES (1..5)
  viseme: SingingViseme;
  logF1: number;
  logF2: number;
}> = [
  { code: 1, viseme: 'A', logF1: Math.log2(740), logF2: Math.log2(1280) },
  { code: 2, viseme: 'I', logF1: Math.log2(330), logF2: Math.log2(2350) },
  { code: 3, viseme: 'U', logF1: Math.log2(340), logF2: Math.log2(880) },
  { code: 4, viseme: 'E', logF1: Math.log2(550), logF2: Math.log2(1920) },
  { code: 5, viseme: 'O', logF1: Math.log2(520), logF2: Math.log2(960) },
];

const RING_STEP_SEC = 0.01; // 10 ms fixed ring-buffer step (frame-rate independent)
const RING_LEN = 48; // 480 ms delay capacity (> +300 ms max offset)
const DB_RANGE = 67; // matches AnalyserNode maxDecibels (-18) - minDecibels (-85)
const VOCAL_MIN_HZ = 160;
const VOCAL_MAX_HZ = 4200;
const KICK_MIN_HZ = 40;
const KICK_MAX_HZ = 160;
const HIGH_MIN_HZ = 4200;
const HIGH_MAX_HZ = 9500;
const F1_MIN_HZ = 250;
const F2_MAX_HZ = 2700;

function byteToLinearAmp(byteVal: number): number {
  if (byteVal <= 0) return 0;
  const v = byteVal / 255;
  return Math.pow(10, ((v - 1) * DB_RANGE) / 20);
}

function computeBandEnv(
  masked: Float32Array,
  idx: number,
  vocalLo: number,
  vocalHi: number,
  envHalfBins: number
): number {
  const lo = Math.max(vocalLo, idx - envHalfBins);
  const hi = Math.min(vocalHi, idx + envHalfBins);
  let s = 0;
  let c = 0;
  for (let k = lo; k <= hi; k++) {
    const a = masked[k];
    s += a * a;
    c++;
  }
  return c > 0 ? s / c : 0;
}

/**
 * Pure DSP + hysteresis + formant + A/V ring-buffer processor.
 * Decoupled from DOM & Web Audio so unit tests can drive deterministic synthetic spectra.
 */
export class SingingLipSyncProcessor {
  private prevByteSpec: Float32Array | null = null;
  private maskedScratch: Float32Array | null = null;

  // Pre-allocated fixed-size A/V delay ring buffer (zero per-frame GC).
  private readonly ringOpen = new Float32Array(RING_LEN);
  private readonly ringForm = new Float32Array(RING_LEN);
  private readonly ringFunnel = new Float32Array(RING_LEN);
  private readonly ringPucker = new Float32Array(RING_LEN);
  private readonly ringConf = new Float32Array(RING_LEN);
  private readonly ringViseme = new Uint8Array(RING_LEN);
  private ringHead = 0;
  private ringFilled = 0;
  private ringAccumSec = 0;
  private hadValidInput = false;

  private gateOpen = false;
  private holdSec = 0;
  private transientSuppressSec = 0;
  private confidenceEnv = 0;

  private currentTargetOpen = 0;
  private currentTargetForm = VISEME_SHAPES.REST.form;
  private currentTargetFunnel = 0;
  private currentTargetPucker = 0;
  private currentTargetVisemeCode = 0;
  private candidateVisemeCode = 0;
  private candidateVisemeSec = 0;

  private smoothOpen = 0;
  private smoothForm = VISEME_SHAPES.REST.form;
  private smoothFunnel = 0;
  private smoothPucker = 0;
  private displayVisemeCode = 0;

  private processorFrames = 0;

  public reset(preserveMotionDecay = false): void {
    this.prevByteSpec = null;
    this.ringOpen.fill(0);
    this.ringForm.fill(VISEME_SHAPES.REST.form);
    this.ringFunnel.fill(0);
    this.ringPucker.fill(0);
    this.ringConf.fill(0);
    this.ringViseme.fill(0);
    this.ringHead = 0;
    this.ringFilled = 0;
    this.ringAccumSec = 0;
    this.hadValidInput = false;

    this.gateOpen = false;
    this.holdSec = 0;
    this.transientSuppressSec = 0;
    this.confidenceEnv = 0;

    this.currentTargetOpen = 0;
    this.currentTargetForm = VISEME_SHAPES.REST.form;
    this.currentTargetFunnel = 0;
    this.currentTargetPucker = 0;
    this.currentTargetVisemeCode = 0;
    this.candidateVisemeCode = 0;
    this.candidateVisemeSec = 0;

    if (!preserveMotionDecay) {
      this.smoothOpen = 0;
      this.smoothForm = VISEME_SHAPES.REST.form;
      this.smoothFunnel = 0;
      this.smoothPucker = 0;
      this.displayVisemeCode = 0;
    }
  }

  public isSettledIdle(): boolean {
    return (
      !this.gateOpen &&
      this.confidenceEnv < 0.002 &&
      this.smoothOpen < 0.002 &&
      this.smoothFunnel < 0.002 &&
      this.smoothPucker < 0.002 &&
      this.displayVisemeCode === 0
    );
  }

  public getProcessorFrameCount(): number {
    return this.processorFrames;
  }

  public resetCounters(): void {
    this.processorFrames = 0;
  }

  private pushRingSlot(
    open: number,
    form: number,
    funnel: number,
    pucker: number,
    conf: number,
    visemeCode: number
  ): void {
    this.ringOpen[this.ringHead] = open;
    this.ringForm[this.ringHead] = form;
    this.ringFunnel[this.ringHead] = funnel;
    this.ringPucker[this.ringHead] = pucker;
    this.ringConf[this.ringHead] = conf;
    this.ringViseme[this.ringHead] = visemeCode;
    this.ringHead = (this.ringHead + 1) % RING_LEN;
    if (this.ringFilled < RING_LEN) this.ringFilled++;
  }

  private readRingIndex(delayMs: number): number {
    if (this.ringFilled === 0) return -1;
    const rawSlots = delayMs > 0 ? Math.round(delayMs / (RING_STEP_SEC * 1000)) : 0;
    if (rawSlots >= this.ringFilled) return -1;
    const clampedSlots = Math.min(RING_LEN - 1, Math.max(0, rawSlots));
    return (this.ringHead - 1 - clampedSlots + RING_LEN) % RING_LEN;
  }

  private analyzeSpectrum(
    midByte: Uint8Array,
    sideByte: Uint8Array | null,
    sampleRate: number,
    fftSize: number,
    dt: number,
    settings: SingingLipSyncSettings
  ): void {
    this.processorFrames++;
    const n = midByte.length;
    const binHz = sampleRate / Math.max(256, fftSize);

    if (!this.prevByteSpec || this.prevByteSpec.length !== n) {
      this.prevByteSpec = new Float32Array(n);
      for (let i = 0; i < n; i++) this.prevByteSpec[i] = midByte[i] / 255;
    }
    if (!this.maskedScratch || this.maskedScratch.length !== n) {
      this.maskedScratch = new Float32Array(n);
    }
    const masked = this.maskedScratch;

    const kickLo = Math.max(1, Math.floor(KICK_MIN_HZ / binHz));
    const kickHi = Math.min(n - 1, Math.ceil(KICK_MAX_HZ / binHz));
    const vocalLo = Math.max(1, Math.floor(VOCAL_MIN_HZ / binHz));
    const vocalHi = Math.min(n - 1, Math.ceil(VOCAL_MAX_HZ / binHz));
    const highLo = Math.max(vocalHi + 1, Math.floor(HIGH_MIN_HZ / binHz));
    const highHi = Math.min(n - 1, Math.ceil(HIGH_MAX_HZ / binHz));
    const hasSide = Boolean(sideByte && sideByte.length >= n);

    let kickSqSum = 0;
    let kickCount = 0;
    for (let i = kickLo; i <= kickHi; i++) {
      const m = byteToLinearAmp(midByte[i]);
      kickSqSum += m * m;
      kickCount++;
    }

    let midVocalSqSum = 0;
    let sideVocalSqSum = 0;
    let maskedSum = 0;
    let maskedLogSum = 0;
    let maskedPeak = 0;
    let vocalCount = 0;
    let fluxJumpBins = 0;
    let vocalFluxSum = 0;
    const eps = 1e-6;

    for (let i = vocalLo; i <= vocalHi; i++) {
      const mByteNorm = midByte[i] / 255;
      const mAmp = byteToLinearAmp(midByte[i]);
      const sAmp = hasSide ? byteToLinearAmp(sideByte![i]) : 0;

      midVocalSqSum += mAmp * mAmp;
      sideVocalSqSum += sAmp * sAmp;

      // Subtract wide-panned accompaniment from vocal band (no effect on mono where sAmp == 0).
      const mv = mAmp - sAmp * 0.85;
      const maskedAmp = mv > 0 ? mv : 0;
      masked[i] = maskedAmp;

      maskedSum += maskedAmp;
      maskedLogSum += Math.log(maskedAmp + eps);
      if (maskedAmp > maskedPeak) maskedPeak = maskedAmp;

      const diff = mByteNorm - this.prevByteSpec[i];
      if (diff > 0) {
        vocalFluxSum += diff;
        if (diff > 0.12) fluxJumpBins++;
      }
      this.prevByteSpec[i] = mByteNorm;
      vocalCount++;
    }

    let highSqSum = 0;
    let highCount = 0;
    let highJumpBins = 0;
    for (let i = highLo; i <= highHi; i++) {
      const mByteNorm = midByte[i] / 255;
      const mAmp = byteToLinearAmp(midByte[i]);
      highSqSum += mAmp * mAmp;
      const diff = mByteNorm - this.prevByteSpec[i];
      if (diff > 0.12) highJumpBins++;
      this.prevByteSpec[i] = mByteNorm;
      highCount++;
    }

    const kickRms = kickCount > 0 ? Math.sqrt(kickSqSum / kickCount) : 0;
    const midVocalRms = vocalCount > 0 ? Math.sqrt(midVocalSqSum / vocalCount) : 0;
    const sideVocalRms = vocalCount > 0 ? Math.sqrt(sideVocalSqSum / vocalCount) : 0;
    const highRms = highCount > 0 ? Math.sqrt(highSqSum / highCount) : 0;
    const maskedMean = vocalCount > 0 ? maskedSum / vocalCount : 0;

    // Factor 1: Stereo center ratio Mid / (Mid + Side) with mono neutral fallback.
    const totalVocalRms = midVocalRms + sideVocalRms;
    const sideFraction = totalVocalRms > 1e-7 ? sideVocalRms / totalVocalRms : 0;
    const centerRatio = totalVocalRms > 1e-7 ? midVocalRms / totalVocalRms : 0;
    const stereoCenterScore = clamp((centerRatio - 0.45) / 0.25, 0, 1);
    const stereoWeight = hasSide ? clamp((sideFraction - 0.02) / 0.06, 0, 1) : 0;
    const centerScore = 0.85 * (1 - stereoWeight) + stereoCenterScore * stereoWeight;

    // Factor 2: Spectral harmonicity (flatness + peak-to-mean crest).
    const geomMean = vocalCount > 0 ? Math.exp(maskedLogSum / vocalCount) : 0;
    const flatness = maskedMean > 1e-6 ? clamp(geomMean / maskedMean, 0, 1) : 1;
    const peakToMean = maskedMean > 1e-6 ? maskedPeak / maskedMean : 0;
    const flatnessScore = clamp((0.68 - flatness) / 0.45, 0, 1);
    const crestScore = clamp((peakToMean - 1.8) / 3.2, 0, 1);
    const harmonicity = clamp(flatnessScore * 0.65 + crestScore * 0.35, 0, 1);

    // Factor 3: Percussion transient rejection (kick dominance, broadband onset burst, hi-hat wash).
    const kickRatio = kickRms / Math.max(1e-7, kickRms + midVocalRms);
    const kickKeep = clamp((0.72 - kickRatio) / 0.25, 0, 1);

    const highRatio = highRms / Math.max(1e-7, midVocalRms + highRms);
    const highKeep = clamp((0.72 - highRatio) / 0.24, 0, 1);

    const totalAnalyzedBins = Math.max(1, vocalCount + highCount);
    const fluxJumpFraction = (fluxJumpBins + highJumpBins) / totalAnalyzedBins;
    const meanVocalFlux = vocalCount > 0 ? vocalFluxSum / vocalCount : 0;
    if (
      (fluxJumpFraction > 0.34 && flatness > 0.40) ||
      (meanVocalFlux > 0.16 && flatness > 0.45) ||
      kickRatio > 0.68
    ) {
      this.transientSuppressSec = Math.max(this.transientSuppressSec, 0.13);
    } else if (this.transientSuppressSec > 0) {
      this.transientSuppressSec = Math.max(0, this.transientSuppressSec - dt);
    }
    const transientKeep = this.transientSuppressSec > 0 ? 0.15 : 1.0;

    // Loudness score on masked vocal spectrum (suppresses silence & faint bleed).
    const vocalEnergyPresent = maskedPeak > 0.018 || maskedMean > 0.004;
    const loudnessScore = vocalEnergyPresent
      ? clamp((Math.log10(Math.max(maskedPeak, 1e-5)) + 2.15) / 1.75, 0, 1)
      : 0;

    const rawConf = vocalEnergyPresent
      ? clamp(
          centerScore * harmonicity * kickKeep * highKeep * transientKeep * (0.4 + 0.6 * loudnessScore),
          0,
          1
        )
      : 0;

    // Smooth confidence gently to reduce single-frame jitter.
    const confTau = rawConf > this.confidenceEnv ? 0.025 : 0.065;
    this.confidenceEnv += (rawConf - this.confidenceEnv) * (1 - Math.exp(-dt / confTau));
    if (this.confidenceEnv < 0.002 && rawConf === 0) this.confidenceEnv = 0;

    // Factor 4: Hysteresis gate scaled inversely by sensitivity.
    const sensScale = 1 / clamp(settings.sensitivity, 0.4, 1.8);
    const openThresh = clamp(0.32 * sensScale, 0.16, 0.65);
    const closeThresh = clamp(0.20 * sensScale, 0.08, 0.48);

    if (!this.gateOpen) {
      if (this.confidenceEnv >= openThresh) {
        this.gateOpen = true;
        this.holdSec = 0.085;
      }
    } else if (this.confidenceEnv >= closeThresh) {
      this.holdSec = 0.085;
    } else {
      this.holdSec = Math.max(0, this.holdSec - dt);
      if (this.holdSec <= 0) {
        this.gateOpen = false;
      }
    }

    if (!this.gateOpen || !vocalEnergyPresent) {
      this.currentTargetOpen = 0;
      this.currentTargetForm = VISEME_SHAPES.REST.form;
      this.currentTargetFunnel = 0;
      this.currentTargetPucker = 0;
      this.currentTargetVisemeCode = 0;
      this.candidateVisemeCode = 0;
      this.candidateVisemeSec = 0;
      return;
    }

    // Conservative F1/F2 formant peak classification on the vocal-masked spectrum.
    // Pick the two strongest separated envelope peaks across 250..2700 Hz and order them
    // F1 < F2 so back vowels (U/O) remain accurate even when F2 sits below 1 kHz and is
    // taller than F1 (which happens whenever a sung harmonic hits F2 dead-on).
    const scanLo = Math.max(vocalLo, Math.floor(F1_MIN_HZ / binHz));
    const scanHi = Math.min(vocalHi, Math.ceil(F2_MAX_HZ / binHz));
    const envHalfBins = Math.max(2, Math.round(100 / binHz));
    const sepBins = Math.max(4, Math.round(320 / binHz));

    let p1Idx = scanLo;
    let p1Env = 0;
    let envSum = 0;
    let envCount = 0;
    for (let i = scanLo; i <= scanHi; i++) {
      const e = computeBandEnv(masked, i, vocalLo, vocalHi, envHalfBins);
      envSum += e;
      envCount++;
      if (e > p1Env) {
        p1Env = e;
        p1Idx = i;
      }
    }

    let p2Idx = -1;
    let p2Env = 0;
    for (let i = scanLo; i <= scanHi; i++) {
      if (Math.abs(i - p1Idx) < sepBins) continue;
      const e = computeBandEnv(masked, i, vocalLo, vocalHi, envHalfBins);
      if (e > p2Env) {
        p2Env = e;
        p2Idx = i;
      }
    }

    const f1Idx = p2Idx >= 0 ? Math.min(p1Idx, p2Idx) : p1Idx;
    const f2Idx = p2Idx >= 0 ? Math.max(p1Idx, p2Idx) : p1Idx;
    const f1BestEnv = p2Idx >= 0 ? (p1Idx <= p2Idx ? p1Env : p2Env) : p1Env;
    const f2BestEnv = p2Idx >= 0 ? (p1Idx <= p2Idx ? p2Env : p1Env) : 0;

    // Refine each peak within a non-overlapping local window.
    const refineHalf = Math.max(2, Math.round(130 / binHz));
    const midSplitIdx = p2Idx >= 0 ? Math.floor((f1Idx + f2Idx) / 2) : scanHi;
    const f1RefLo = Math.max(scanLo, f1Idx - refineHalf);
    const f1RefHi = Math.min(midSplitIdx, f1Idx + refineHalf);
    const f2RefLo = Math.max(midSplitIdx + 1, f2Idx - refineHalf);
    const f2RefHi = Math.min(scanHi, f2Idx + refineHalf);

    let f1W = 0;
    let f1FreqSum = 0;
    for (let i = f1RefLo; i <= f1RefHi; i++) {
      const w = masked[i] * masked[i];
      f1W += w;
      f1FreqSum += w * (i * binHz);
    }

    let f2W = 0;
    let f2FreqSum = 0;
    for (let i = f2RefLo; i <= f2RefHi; i++) {
      const w = masked[i] * masked[i];
      f2W += w;
      f2FreqSum += w * (i * binHz);
    }

    const avgEnv = envCount > 0 ? envSum / envCount : 0;
    const f1PeakRatio = avgEnv > 1e-9 ? f1BestEnv / avgEnv : 0;
    const f2PeakRatio = avgEnv > 1e-9 ? f2BestEnv / avgEnv : 0;

    let formantConf = 0;
    let bestCode = 0;
    if (p2Idx >= 0 && f1W > 1e-5 && f2W > 1e-5) {
      const f1Hz = f1FreqSum / f1W;
      const f2Hz = f2FreqSum / f2W;
      const logF1 = Math.log2(clamp(f1Hz, 200, 1100));
      const logF2 = Math.log2(clamp(f2Hz, 700, 3200));

      let bestDist = Infinity;
      let secondDist = Infinity;
      for (let v = 0; v < VOWEL_FORMANTS.length; v++) {
        const anchor = VOWEL_FORMANTS[v];
        const d1 = (logF1 - anchor.logF1) / 0.36;
        const d2 = (logF2 - anchor.logF2) / 0.42;
        const dist = d1 * d1 + d2 * d2;
        if (dist < bestDist) {
          secondDist = bestDist;
          bestDist = dist;
          bestCode = anchor.code;
        } else if (dist < secondDist) {
          secondDist = dist;
        }
      }

      const proximity = clamp(1 - bestDist / 2.2, 0, 1);
      const margin = clamp((secondDist - bestDist) / 0.75, 0, 1);
      const sharpness = clamp((Math.min(f1PeakRatio, f2PeakRatio) - 1.15) / 2.4, 0, 1);
      formantConf = clamp(proximity * 0.45 + sharpness * 0.35 + margin * 0.2, 0, 1);
    }

    const loudOpen = clamp(loudnessScore * (0.55 + 0.45 * this.confidenceEnv), 0, 1);
    const amp = clamp(settings.amplitude, 0.3, 1.6);

    if (formantConf >= 0.38 && bestCode >= 1) {
      // Anti-jitter dwell before flipping the discrete viseme classification.
      if (bestCode === this.currentTargetVisemeCode) {
        this.candidateVisemeCode = bestCode;
        this.candidateVisemeSec = 0;
      } else if (bestCode === this.candidateVisemeCode) {
        this.candidateVisemeSec += dt;
        if (this.candidateVisemeSec >= 0.05) {
          this.currentTargetVisemeCode = bestCode;
          this.candidateVisemeSec = 0;
        }
      } else {
        this.candidateVisemeCode = bestCode;
        this.candidateVisemeSec = dt;
      }

      const activeCode = this.currentTargetVisemeCode >= 1 ? this.currentTargetVisemeCode : bestCode;
      const shape = VISEME_SHAPES[VISEME_CODES[activeCode]];
      const blend = clamp((formantConf - 0.25) / 0.5, 0.25, 1.0);
      this.currentTargetOpen = clamp((0.28 + 0.72 * shape.open) * loudOpen * amp, 0, 1);
      this.currentTargetForm = shape.form * blend;
      this.currentTargetFunnel = shape.funnel * blend * clamp(0.45 + 0.55 * loudOpen, 0, 1);
      this.currentTargetPucker = shape.pucker * blend * clamp(0.45 + 0.55 * loudOpen, 0, 1);
      this.currentTargetVisemeCode = activeCode;
    } else {
      // Conservative fallback: natural neutral vocal open/close without erratic vowel guesses.
      this.currentTargetOpen = clamp(loudOpen * 0.58 * amp, 0, 0.85);
      this.currentTargetForm = 0.08;
      this.currentTargetFunnel = 0;
      this.currentTargetPucker = 0;
      this.currentTargetVisemeCode = 0;
      this.candidateVisemeCode = 0;
      this.candidateVisemeSec = 0;
    }
  }

  public step(
    midByte: Uint8Array | null,
    sideByte: Uint8Array | null,
    sampleRate: number,
    fftSize: number,
    dt: number,
    enabled: boolean,
    settings: SingingLipSyncSettings = DEFAULT_SINGING_LIP_SYNC_SETTINGS
  ): SingingLipSyncSample {
    const stepDt = clamp(Number.isFinite(dt) && dt > 0 ? dt : 1 / 60, 0.001, 0.12);
    const hasValidInput = Boolean(
      enabled &&
        midByte &&
        midByte.length > 16 &&
        Number.isFinite(sampleRate) &&
        sampleRate > 0 &&
        Number.isFinite(fftSize) &&
        fftSize > 0
    );

    if (hasValidInput && midByte) {
      this.hadValidInput = true;
      this.analyzeSpectrum(midByte, sideByte, sampleRate, fftSize, stepDt, settings);
    } else {
      if (this.hadValidInput) {
        this.ringHead = 0;
        this.ringFilled = 0;
        this.ringAccumSec = 0;
        this.hadValidInput = false;
      }
      this.gateOpen = false;
      this.holdSec = 0;
      this.transientSuppressSec = 0;
      this.confidenceEnv *= Math.exp(-stepDt * 18);
      if (this.confidenceEnv < 0.002) this.confidenceEnv = 0;
      this.currentTargetOpen = 0;
      this.currentTargetForm = VISEME_SHAPES.REST.form;
      this.currentTargetFunnel = 0;
      this.currentTargetPucker = 0;
      this.currentTargetVisemeCode = 0;
      this.candidateVisemeCode = 0;
      this.candidateVisemeSec = 0;
    }

    // Advance fixed-step A/V offset ring buffer (zero allocations).
    if (hasValidInput) {
      this.ringAccumSec += stepDt;
      const slots = Math.min(8, Math.floor(this.ringAccumSec / RING_STEP_SEC));
      if (slots > 0) {
        this.ringAccumSec -= slots * RING_STEP_SEC;
        for (let i = 0; i < slots; i++) {
          this.pushRingSlot(
            this.currentTargetOpen,
            this.currentTargetForm,
            this.currentTargetFunnel,
            this.currentTargetPucker,
            this.confidenceEnv,
            this.currentTargetVisemeCode
          );
        }
      } else if (this.ringFilled === 0) {
        this.pushRingSlot(
          this.currentTargetOpen,
          this.currentTargetForm,
          this.currentTargetFunnel,
          this.currentTargetPucker,
          this.confidenceEnv,
          this.currentTargetVisemeCode
        );
      }
    }

    const offsetMs = clamp(settings.avOffsetMs, -300, 300);
    let tOpen = this.currentTargetOpen;
    let tForm = this.currentTargetForm;
    let tFunnel = this.currentTargetFunnel;
    let tPucker = this.currentTargetPucker;
    let tConf = this.confidenceEnv;
    let tVisemeCode = this.currentTargetVisemeCode;

    if (hasValidInput && offsetMs > 0) {
      const idx = this.readRingIndex(offsetMs);
      if (idx >= 0) {
        tOpen = this.ringOpen[idx];
        tForm = this.ringForm[idx];
        tFunnel = this.ringFunnel[idx];
        tPucker = this.ringPucker[idx];
        tConf = this.ringConf[idx];
        tVisemeCode = this.ringViseme[idx];
      } else {
        // Delay line has not filled past offsetMs yet: hold at rest instead of leaking future samples.
        tOpen = 0;
        tForm = VISEME_SHAPES.REST.form;
        tFunnel = 0;
        tPucker = 0;
        tConf = 0;
        tVisemeCode = 0;
      }
    }

    // Exponential muscle smoothing scaled by `settings.smoothing`; negative offset tightens lag.
    const sm = clamp(settings.smoothing, 0.1, 0.9);
    const negativeLeadScale = offsetMs < 0 ? 1 - (Math.abs(offsetMs) / 300) * 0.48 : 1;
    const tauOpen = (0.018 + sm * 0.065) * negativeLeadScale;
    const tauClose = (0.042 + sm * 0.095) * negativeLeadScale;
    const tauShape = (0.028 + sm * 0.085) * negativeLeadScale;

    const aOpen = 1 - Math.exp(-stepDt / (tOpen >= this.smoothOpen ? tauOpen : tauClose));
    const aShape = 1 - Math.exp(-stepDt / tauShape);

    this.smoothOpen += (tOpen - this.smoothOpen) * aOpen;
    this.smoothForm += (tForm - this.smoothForm) * aShape;
    this.smoothFunnel += (tFunnel - this.smoothFunnel) * aShape;
    this.smoothPucker += (tPucker - this.smoothPucker) * aShape;
    this.displayVisemeCode = tOpen > 0.04 ? tVisemeCode : 0;

    if (!hasValidInput && this.smoothOpen < 0.002 && this.smoothFunnel < 0.002 && this.smoothPucker < 0.002) {
      this.smoothOpen = 0;
      this.smoothForm = VISEME_SHAPES.REST.form;
      this.smoothFunnel = 0;
      this.smoothPucker = 0;
      this.displayVisemeCode = 0;
      return ZERO_SINGING_LIP_SYNC_SAMPLE;
    }

    return {
      mouthOpenY: clamp(this.smoothOpen, 0, 1),
      mouthForm: clamp(this.smoothForm, -1, 1),
      mouthFunnel: clamp(this.smoothFunnel, 0, 1),
      mouthPucker: clamp(this.smoothPucker, 0, 1),
      active: this.smoothOpen > 0.02 || tOpen > 0.02,
      confidence: clamp(tConf, 0, 1),
      viseme: VISEME_CODES[this.displayVisemeCode] ?? 'REST',
    };
  }
}

/**
 * Browser Web Audio adapter sharing the cached `MediaElementAudioSourceNode`
 * with `MusicBeatGrooveController` and lazily enabling the Mid/Side side-chain.
 */
export class SingingLipSyncController {
  private graph: CachedMediaAudioGraph | null = null;
  private midSpectrum: Uint8Array<ArrayBuffer> | null = null;
  private sideSpectrum: Uint8Array<ArrayBuffer> | null = null;
  private readonly processor = new SingingLipSyncProcessor();
  private spectrumReadCount = 0;

  public attach(audioEl: HTMLAudioElement): boolean {
    const graph = acquireMediaAudioGraph(audioEl);
    if (!graph) {
      this.graph = null;
      this.midSpectrum = null;
      this.sideSpectrum = null;
      return false;
    }

    this.graph = graph;
    const branch = ensureMidSideBranch(graph);
    if (branch) {
      const bins = branch.midAnalyser.frequencyBinCount;
      if (!this.midSpectrum || this.midSpectrum.length !== bins) {
        this.midSpectrum = new Uint8Array(new ArrayBuffer(bins));
      }
      if (!this.sideSpectrum || this.sideSpectrum.length !== bins) {
        this.sideSpectrum = new Uint8Array(new ArrayBuffer(bins));
      }
    } else {
      // Fallback to mono main analyser if ChannelSplitter/Gain is unavailable.
      const bins = graph.analyser.frequencyBinCount;
      if (!this.midSpectrum || this.midSpectrum.length !== bins) {
        this.midSpectrum = new Uint8Array(new ArrayBuffer(bins));
      }
      this.sideSpectrum = null;
    }

    resumeMediaAudioGraph(graph);
    return true;
  }

  public resumeIfNeeded(): void {
    resumeMediaAudioGraph(this.graph);
  }

  public resetTrack(preserveMotionDecay = false): void {
    this.processor.reset(preserveMotionDecay);
  }

  public suppressImmediate(): void {
    this.processor.reset(false);
  }

  public sample(
    dt: number,
    enabled: boolean,
    settings: SingingLipSyncSettings = DEFAULT_SINGING_LIP_SYNC_SETTINGS
  ): SingingLipSyncSample {
    const graph = this.graph;
    const el = graph?.audioEl ?? null;
    const canAnalyze = Boolean(
      enabled &&
        graph &&
        el &&
        !el.paused &&
        !el.ended &&
        el.readyState >= 2 &&
        !el.error &&
        this.midSpectrum &&
        graph.ctx.state === 'running'
    );

    if (canAnalyze && graph && this.midSpectrum) {
      const branch = graph.midSide;
      if (branch && this.sideSpectrum) {
        branch.midAnalyser.getByteFrequencyData(this.midSpectrum);
        branch.sideAnalyser.getByteFrequencyData(this.sideSpectrum);
        this.spectrumReadCount++;
        return this.processor.step(
          this.midSpectrum,
          this.sideSpectrum,
          graph.ctx.sampleRate,
          branch.midAnalyser.fftSize,
          dt,
          true,
          settings
        );
      }

      graph.analyser.getByteFrequencyData(this.midSpectrum);
      this.spectrumReadCount++;
      return this.processor.step(
        this.midSpectrum,
        null,
        graph.ctx.sampleRate,
        graph.analyser.fftSize,
        dt,
        true,
        settings
      );
    }

    if (this.processor.isSettledIdle()) {
      return ZERO_SINGING_LIP_SYNC_SAMPLE;
    }

    return this.processor.step(null, null, 48000, 2048, dt, false, settings);
  }

  public getAnalysisStats(): SingingLipSyncAnalysisStats {
    return {
      spectrumReads: this.spectrumReadCount,
      processorFrames: this.processor.getProcessorFrameCount(),
      attached: Boolean(this.graph && this.graph.ctx.state !== 'closed'),
      midSideAttached: Boolean(this.graph?.midSide),
      ctxState: this.graph?.ctx.state ?? 'unattached',
    };
  }

  public resetAnalysisStats(): void {
    this.spectrumReadCount = 0;
    this.processor.resetCounters();
  }

  public dispose(): void {
    this.graph = null;
    this.midSpectrum = null;
    this.sideSpectrum = null;
    this.processor.reset(false);
  }
}
