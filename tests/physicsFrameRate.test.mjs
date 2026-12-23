import test from 'node:test';
import assert from 'node:assert/strict';
import { Live2DPhysicsEngine } from 'banana-live2d-player';
import { createDefaultParams } from '../src/types/live2d.ts';

// App defaults, with the stochastic and time-driven extras (blink, breath, LED) off.
const CONFIG = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: false,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: false,
  blinkInterval: 3.4,
  ledPulse: false,
};

const RENDER_RATES = [60, 144, 240];

// A webcam tracker delivers a new pose every 1/30 s; the app renders faster and holds the last pose.
function heldTrackerRms(renderHz, drive, channels, seconds = 8, trackerHz = 30) {
  const engine = new Live2DPhysicsEngine();
  const base = createDefaultParams();
  const input = { ...base };
  const sums = Object.fromEntries(channels.map((c) => [c, 0]));
  let samples = 0;
  for (let i = 1; i <= renderHz * seconds; i++) {
    const t = i / renderHz;
    const heldT = Math.floor(t * trackerHz + 1e-9) / trackerHz;
    for (const [key, fn] of Object.entries(drive)) input[key] = base[key] + fn(heldT);
    const out = engine.update(1 / renderHz, input, CONFIG, false);
    if (t > 2) {
      for (const c of channels) sums[c] += out[c] * out[c];
      samples++;
    }
  }
  return Object.fromEntries(channels.map((c) => [c, Math.sqrt(sums[c] / samples)]));
}

function assertWithinSpread(valuesByRate, label, tolerance = 0.05) {
  const max = Math.max(...valuesByRate);
  const min = Math.min(...valuesByRate);
  assert.ok(max > 0.01, `${label}: expected visible motion, got ${valuesByRate.join(' / ')}`);
  assert.ok(
    (max - min) / max <= tolerance,
    `${label}: amplitude varies with render rate ${RENDER_RATES.join('/')} Hz: ${valuesByRate.map((v) => v.toFixed(3)).join(' / ')}`
  );
}

test('30 Hz held body translation moves hair, skirt and bust the same at 60, 144 and 240 Hz', () => {
  const channels = ['ParamHairSide2', 'ParamSkirtSway', 'ParamBustX'];
  const drive = { ParamBodyPosX: (t) => 0.5 * Math.sin(2 * Math.PI * t) };
  const runs = RENDER_RATES.map((hz) => heldTrackerRms(hz, drive, channels));
  for (const c of channels) assertWithinSpread(runs.map((r) => r[c]), c);
});

test('30 Hz held body sway and bob drive the bust the same at 60, 144 and 240 Hz', () => {
  const sway = RENDER_RATES.map((hz) =>
    heldTrackerRms(hz, { ParamBodyAngleX: (t) => 10 * Math.sin(2 * Math.PI * t) }, ['ParamBustX'])
  );
  assertWithinSpread(sway.map((r) => r.ParamBustX), 'ParamBustX under body sway');
  const bob = RENDER_RATES.map((hz) =>
    heldTrackerRms(hz, { ParamBodyAngleY: (t) => 5 * Math.sin(2 * Math.PI * 2 * t) }, ['ParamBustY'])
  );
  assertWithinSpread(bob.map((r) => r.ParamBustY), 'ParamBustY under body bob');
});

test('a body-turn step makes the same bust jiggle at 60, 144 and 240 Hz', () => {
  const peakExcursion = (renderHz, key, value, channel) => {
    const engine = new Live2DPhysicsEngine();
    const base = createDefaultParams();
    for (let i = 0; i < renderHz / 2; i++) engine.update(1 / renderHz, base, CONFIG, false);
    const stepped = { ...base, [key]: value };
    let peak = 0;
    for (let i = 0; i < renderHz * 2; i++) {
      const out = engine.update(1 / renderHz, stepped, CONFIG, false);
      peak = Math.max(peak, Math.abs(out[channel]));
    }
    return peak;
  };
  assertWithinSpread(
    RENDER_RATES.map((hz) => peakExcursion(hz, 'ParamBodyAngleX', 10, 'ParamBustX')),
    'ParamBustX after a 10 deg body turn'
  );
  assertWithinSpread(
    RENDER_RATES.map((hz) => peakExcursion(hz, 'ParamBodyAngleY', 8, 'ParamBustY')),
    'ParamBustY after an 8 deg body lean'
  );
});
