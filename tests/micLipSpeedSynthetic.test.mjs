import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createDefaultParams,
  createDefaultTrackingConfig,
  DEFAULT_FACE_TRACKING_CONFIG,
  mergeTrackingConfig,
} from '../src/types/live2d.ts';
import {
  DEFAULT_MIC_LIP_SPEED,
  MIN_MIC_LIP_SPEED,
  MAX_MIC_LIP_SPEED,
  clampMicLipSpeed,
  createMicLipEnvelopeState,
  resetMicLipEnvelopeState,
  stepMicLipSpeed,
} from '../src/engine/micLipEnvelope.ts';

/**
 * Pure-math 5.5s synthetic multi-syllable speech envelope (zero recorded audio):
 * [0.00..0.45] ambient silence -> [0.45..2.05] 4 voiced vowel syllables with 45ms plosive dips
 * -> [2.05..2.60] mid-phrase breath pause -> [2.60..4.50] rapid 6.5 syl/s burst
 * -> [4.50..5.50] trailing silence.
 */
function syntheticUtteranceLevelAt(tSec) {
  if (tSec < 0.45 || tSec >= 4.5) return 0;
  if (tSec >= 2.05 && tSec < 2.6) return 0;
  if (tSec < 2.05) {
    const local = (tSec - 0.45) % 0.4;
    return local < 0.355 ? 0.82 * Math.sin((local / 0.355) * Math.PI) : 0;
  }
  const local = (tSec - 2.6) % 0.155;
  return local < 0.11 ? 0.92 * Math.sin((local / 0.11) * Math.PI) : 0;
}

function runSyntheticSpeech(fps, lipSpeed) {
  let rawLevel = 0;
  const audio = { getMouthOpen: () => rawLevel };
  const state = createMicLipEnvelopeState();
  const working = createDefaultParams();
  const dt = 1 / fps;
  const total = Math.round(5.5 * fps);
  const trace = [];
  for (let k = 0; k < total; k++) {
    rawLevel = syntheticUtteranceLevelAt(k * dt);
    working.ParamMouthOpenY = 0;
    trace.push(stepMicLipSpeed(working, audio, state, dt, 0.35, 1.15, lipSpeed));
  }
  let tv = 0;
  let maxVel = 0;
  for (let i = 1; i < trace.length; i++) {
    const d = Math.abs(trace[i] - trace[i - 1]);
    tv += d;
    maxVel = Math.max(maxVel, d / dt);
  }
  return {
    tv,
    maxVel,
    peak: Math.max(...trace),
    plosiveValley: trace[Math.round(0.83 * fps)],
    breathEnd: trace[Math.round(2.58 * fps)],
    trailEnd: trace[Math.round(5.45 * fps)],
  };
}

test('FaceTrackingConfig.micLipSpeed defaults to 0.75 and clamps to [0.3, 1.5]', () => {
  assert.equal(DEFAULT_FACE_TRACKING_CONFIG.micLipSpeed, 0.75);
  assert.equal(createDefaultTrackingConfig().micLipSpeed, 0.75);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: 0.1 }).micLipSpeed, 0.3);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: 3.5 }).micLipSpeed, 1.5);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: Number.NaN }).micLipSpeed, 0.75);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: 0.45 }).micLipSpeed, 0.45);
});

test('stepMicLipSpeed bridges 45ms plosive dips, closes cleanly in pauses, and caps velocity consistently across 60Hz and 144Hz', () => {
  const fast60 = runSyntheticSpeech(60, 1.0);
  const def60 = runSyntheticSpeech(60, 0.75);
  const def144 = runSyntheticSpeech(144, 0.75);
  const slow60 = runSyntheticSpeech(60, 0.35);

  assert.ok(def60.peak > 0.45, `default lipSpeed should open naturally, got ${def60.peak}`);
  assert.ok(def60.plosiveValley > 0.1, `45ms plosive valley should bridge smoothly, got ${def60.plosiveValley}`);
  assert.ok(def60.breathEnd < 0.08, `mid-phrase breath pause should close cleanly, got ${def60.breathEnd}`);
  assert.equal(def60.trailEnd, 0, `trailing silence should settle to exact 0, got ${def60.trailEnd}`);
  assert.ok(slow60.maxVel < fast60.maxVel * 0.55, `slow lipSpeed should cap max velocity`);
  assert.ok(slow60.tv < fast60.tv * 0.55, `slow lipSpeed should reduce total mouth jitter`);
  assert.ok(Math.abs(def60.tv - def144.tv) < 0.25, `60Hz (${def60.tv.toFixed(2)}) and 144Hz (${def144.tv.toFixed(2)}) TV should match`);
});

test('stepMicLipSpeed delegates directly to native getMouthStateInto when provided and resets cleanly', () => {
  const calls = [];
  const audio = {
    getMouthOpen: () => 0,
    getMouthStateInto(out, opts) {
      calls.push({ ...opts });
      out.open = 0.62;
      out.form = 0.35;
      out.funnel = 0.24;
      out.pucker = 0.12;
      out.activity = 0.9;
      return out;
    },
  };
  const state = createMicLipEnvelopeState();
  const working = createDefaultParams();
  const open = stepMicLipSpeed(working, audio, state, 1 / 60, 0.35, 1.15, 0.45);
  assert.equal(open, 0.62);
  assert.equal(working.ParamMouthOpenY, 0.62);
  assert.equal(working.ParamMouthFunnel, 0.24);
  assert.equal(working.ParamMouthPucker, 0.12);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lipSpeed, 0.45);

  resetMicLipEnvelopeState(state);
  assert.equal(state.smoothVol, 0);
  assert.equal(state.envVol, 0);
  assert.equal(state.holdTimer, 0);

  // Non-finite lipSpeed falls back to DEFAULT_MIC_LIP_SPEED (0.75), not 1.0
  stepMicLipSpeed(working, audio, state, 1 / 60, 0.35, 1.15, Number.NaN);
  assert.equal(calls[calls.length - 1].lipSpeed, DEFAULT_MIC_LIP_SPEED);
  assert.deepEqual(runSyntheticSpeech(60, Number.NaN), runSyntheticSpeech(60, DEFAULT_MIC_LIP_SPEED));
});

test('micLipSpeed UI label is defined across all 5 locales', () => {
  const src = readFileSync(new URL('../src/i18n/translations.tsx', import.meta.url), 'utf8');
  const matches = src.match(/micLipSpeed:\s*'/g) ?? [];
  assert.equal(matches.length, 5, `expected 5 locale translations for micLipSpeed, found ${matches.length}`);
});

test('clampMicLipSpeed clamps fallback and getMouthStateInto fast path clamps non-finite/out-of-range outputs', () => {
  assert.equal(clampMicLipSpeed(undefined, 99), MAX_MIC_LIP_SPEED);
  assert.equal(clampMicLipSpeed(undefined, -5), MIN_MIC_LIP_SPEED);
  assert.equal(clampMicLipSpeed(undefined, Number.NaN), DEFAULT_MIC_LIP_SPEED);

  const state = createMicLipEnvelopeState();
  const working = createDefaultParams();
  working.ParamMouthOpenY = 0;
  working.ParamMouthFunnel = 0;
  working.ParamMouthPucker = 0;
  working.ParamMouthForm = 0.25;

  const outOfRangeAudio = {
    getMouthOpen: () => 0,
    getMouthStateInto(out) {
      out.open = 2.5;
      out.form = 4.0;
      out.funnel = -0.3;
      out.pucker = 1.9;
      out.activity = 5.0;
      return out;
    },
  };
  assert.equal(stepMicLipSpeed(working, outOfRangeAudio, state, 1 / 60, 0.35, 1, 0.75), 1);
  assert.equal(working.ParamMouthOpenY, 1);
  assert.equal(working.ParamMouthForm, 1);
  assert.equal(working.ParamMouthFunnel, 0);
  assert.equal(working.ParamMouthPucker, 1);
  assert.equal(state.smoothVol, 1);

  const nanAudio = {
    getMouthOpen: () => 0,
    getMouthStateInto(out) {
      out.open = Number.NaN;
      out.form = Number.NaN;
      out.funnel = Number.NaN;
      out.pucker = Number.NaN;
      out.activity = Number.NaN;
      return out;
    },
  };
  assert.equal(stepMicLipSpeed(working, nanAudio, state, 1 / 60, 0.35, 1, 0.75), 0);
  assert.equal(state.smoothVol, 0);
});
