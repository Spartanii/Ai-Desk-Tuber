#!/usr/bin/env node
// Physics conformance gate for banana-live2d-player's physics.ts (Node only, no browser, no character pack).
//   node scripts/qa/check-physics.mjs [--json] [--root <repo>] [--baseline <base.json>] [--tol 5]
// Steps head/body inputs at 30/60/120/144/240 Hz and drives a 30 Hz sample-and-hold tracker at 60/144/240 Hz.
// Fails (exit 1) when, per channel, frequency, damping ratio, step amplitude or held-tracker RMS shifts by
// >= tol % between 60 and 144 Hz, when a channel is unstable at 30 Hz, or when it moves before its driver.
// --baseline: failures already present in a JSON report from the base commit are reported as known, not failed.
// --root: check another checkout's physics implementation (for example the PR base worktree). Exit 2 = usage error.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = { json: false, root: fileURLToPath(new URL('../..', import.meta.url)), baseline: null, tol: 5 };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === '--json') args.json = true;
  else if (k === '--root') args.root = resolve(argv[++i] ?? '');
  else if (k === '--baseline') args.baseline = resolve(argv[++i] ?? '');
  else if (k === '--tol') args.tol = Number(argv[++i]);
  else {
    console.error(`unknown arg ${k}\nusage: check-physics.mjs [--json] [--root <repo>] [--baseline <base.json>] [--tol 5]`);
    process.exit(2);
  }
}
if (!(args.tol > 0)) { console.error('--tol must be a positive percentage'); process.exit(2); }

const src = (p) => pathToFileURL(resolve(args.root, p)).href;
const { Live2DPhysicsEngine } = existsSync(resolve(args.root, 'src/engine/physics.ts'))
  ? await import(src('src/engine/physics.ts'))
  : await import('banana-live2d-player');
const { createDefaultParams } = await import(src('src/types/live2d.ts'));

// DEFAULT_PHYSICS_CONFIG in src/App.tsx with the stochastic and non-physical drivers off.
const CFG = { enabled: true, hairStiffness: 1.0, hairDamping: 0.72, eyeJellyIntensity: 1.15, clothIntensity: 1.15,
  earBounce: 1.1, bustIntensity: 1.0, bustSoftness: 1.0, breathEnabled: false, breathSpeed: 1, breathAmp: 1,
  autoBlink: false, blinkInterval: 3.4, ledPulse: false };
const CHANNELS = ['ParamHairFront', 'ParamHairSide1', 'ParamHairSide2', 'ParamHairBack1', 'ParamHairBack2', 'ParamAhoge',
  'ParamCatEarBounce', 'ParamEyeJellyX', 'ParamEyeJellyY', 'ParamLashWiggle', 'ParamSkirtSway', 'ParamSkirtSway2', 'ParamRibbonSway',
  'ParamTailSway', 'ParamBustX', 'ParamBustY'];
const RATES = [30, 60, 120, 144, 240];
const REF_HZ = 60, CMP_HZ = 144, LOW_HZ = 30;
const MIN_AMP = 0.01; // channels whose 60 Hz response is below this are not driven by the probe
const T0 = 0.5, T = 3.0; // settle at rest, step at T0, record T seconds
const STEPS = { angleX: { ParamAngleX: 30 }, angleY: { ParamAngleY: 30 }, angleZ: { ParamAngleZ: 30 },
  bodyX: { ParamBodyAngleX: 10 } };
const TRACKER_HZ = 30, TRACKER_SEC = 8, TRACKER_SKIP = 2, TRACKER_RATES = [60, 144, 240];
const DRIVES = {
  bodyAngleX: { ParamBodyAngleX: (t) => 10 * Math.sin(2 * Math.PI * t) },
  headAndBody: { ParamAngleX: (t) => 25 * Math.sin(2 * Math.PI * 0.8 * t),
    ParamBodyAngleX: (t) => 8 * Math.sin(2 * Math.PI * 0.8 * t - 0.4) },
  bodyPosX: { ParamBodyPosX: (t) => 0.5 * Math.sin(2 * Math.PI * t) },
  bodyAngleY: { ParamBodyAngleY: (t) => 5 * Math.sin(2 * Math.PI * 2 * t) },
};

// Step response minus the no-step run, so gravity settling cancels. Rows: [t - T0, ...channels].
function stepRun(hz, step) {
  const sim = (on) => {
    const engine = new Live2DPhysicsEngine();
    const base = createDefaultParams();
    const input = { ...base };
    const rows = [];
    const n = Math.round((T0 + T) * hz);
    for (let i = 1; i <= n; i++) {
      const t = i / hz;
      const s = on && t >= T0 - 1e-9 ? 1 : 0;
      for (const [k, v] of Object.entries(step)) input[k] = base[k] + v * s;
      const o = engine.update(1 / hz, input, CFG, false);
      rows.push([t - T0, ...CHANNELS.map((c) => o[c])]);
    }
    return rows;
  };
  const a = sim(true), b = sim(false);
  return a.map((r, i) => r.map((v, c) => (c === 0 ? v : v - b[i][c])));
}

// Linear resample of the post-step part onto a 1 ms grid.
function resample(rows, col) {
  const post = rows.filter((r) => r[0] >= -1e-9);
  const g = new Float64Array(Math.floor(T * 1000) + 1);
  let j = 0;
  for (let k = 0; k < g.length; k++) {
    const t = k / 1000;
    while (j < post.length - 2 && post[j + 1][0] < t) j++;
    const [t0, t1] = [post[j][0], post[j + 1][0]];
    const a = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    g[k] = post[j][col] + (post[j + 1][col] - post[j][col]) * a;
  }
  return g;
}

// Amplitude, damped frequency (zero crossings), damping ratio (log decrement), overshoot, 5 % settle time.
function metrics(y) {
  const N = y.length;
  let fin = 0;
  for (let k = N - 500; k < N; k++) fin += y[k] / 500;
  const e = Array.from(y, (v) => v - fin);
  let peak = 0, peakAt = 0;
  for (let k = 0; k < N; k++) if (Math.abs(e[k]) > Math.abs(peak)) { peak = e[k]; peakAt = k; }
  const amp = Math.abs(peak);
  const finite = y.every(Number.isFinite);
  const out = { amp, f: null, zeta: null, overshootPct: 0, settleS: 0, unstable: !finite };
  if (!finite || amp < 1e-4) return out;
  const zc = [];
  for (let k = Math.max(1, peakAt); k < N; k++) {
    if ((e[k - 1] < 0) !== (e[k] < 0) && e[k - 1] !== e[k]) zc.push(k - 1 + e[k - 1] / (e[k - 1] - e[k]));
  }
  const ext = [];
  const bounds = [peakAt, ...zc.map(Math.ceil)];
  for (let b = 0; b < bounds.length - 1; b++) {
    let best = 0;
    for (let k = bounds[b]; k < bounds[b + 1]; k++) if (Math.abs(e[k]) > Math.abs(best)) best = e[k];
    ext.push(Math.abs(best));
  }
  const use = zc.slice(0, 6);
  const half = use.slice(1).map((z, i) => z - use[i]);
  if (half.length) out.f = 1000 / (2 * (half.reduce((p, q) => p + q, 0) / half.length));
  let d = null;
  if (ext.length >= 3 && ext[1] > amp * 0.01) d = Math.log(ext[0] / ext[2]);
  else if (ext.length >= 2 && ext[1] > amp * 0.005) d = 2 * Math.log(ext[0] / ext[1]);
  if (d != null) out.zeta = d / Math.sqrt(4 * Math.PI * Math.PI + d * d);
  out.overshootPct = ext.length >= 2 ? (100 * ext[1]) / amp : 0;
  for (let k = N - 1; k >= 0; k--) if (Math.abs(e[k]) > 0.05 * amp) { out.settleS = (k + 1) / 1000; break; }
  out.unstable = Math.abs(e[N - 1]) > amp;
  return out;
}

// Frames before the driver changes in which the channel already deviates, and the onset lag after it.
function causality(rows, col, hz, amp) {
  let leadFrames = 0, onsetLagMs = null;
  for (const r of rows) {
    if (r[0] < -1e-9) { if (r[col] !== 0) leadFrames++; }
    else if (onsetLagMs == null && Math.abs(r[col]) > 0.01 * amp) onsetLagMs = Math.round(r[0] * 1000 * 100) / 100;
  }
  return { leadFrames, onsetLagMs, hz };
}

function trackerRms(hz, trk, drive) {
  const engine = new Live2DPhysicsEngine();
  const input = createDefaultParams();
  const base = { ...input };
  const sum = Object.fromEntries(CHANNELS.map((c) => [c, 0]));
  let n = 0;
  for (let i = 1; i <= hz * TRACKER_SEC; i++) {
    const t = i / hz;
    const ts = trk ? Math.floor(t * trk + 1e-9) / trk : t;
    for (const [k, f] of Object.entries(drive)) input[k] = base[k] + f(ts);
    const o = engine.update(1 / hz, input, CFG, false);
    if (t > TRACKER_SKIP) { for (const c of CHANNELS) sum[c] += o[c] * o[c]; n++; }
  }
  return Object.fromEntries(CHANNELS.map((c) => [c, Math.sqrt(sum[c] / n)]));
}

// Breathing rate and blink duration with the app's idle drivers on (seeded, informational only).
function reference() {
  const random = Math.random;
  let seed = 42;
  Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  try {
    const hz = 60, sec = 120;
    const engine = new Live2DPhysicsEngine();
    const input = createDefaultParams();
    const cfg = { ...CFG, enabled: false, breathEnabled: true, autoBlink: true };
    let blinks = 0, closed = false, tStart = 0, prevB = 0;
    const durs = [], peaks = [];
    for (let i = 1; i <= hz * sec; i++) {
      const t = i / hz;
      const o = engine.update(1 / hz, input, cfg, true);
      if (!closed && o.ParamEyeLOpen < 0.5) { closed = true; blinks++; tStart = t; }
      else if (closed && o.ParamEyeLOpen >= 0.5) { closed = false; durs.push(t - tStart); }
      if (o.ParamBreath > 0.5 && prevB <= 0.5) peaks.push(t);
      prevB = o.ParamBreath;
    }
    const blinkHalfClosedMs = durs.length ? (1000 * durs.reduce((p, q) => p + q, 0)) / durs.length : null;
    return { hz, seconds: sec, breathsPerMin: (peaks.length * 60) / sec, blinksPerMin: (blinks * 60) / sec,
      blinkHalfClosedMs, humanRange: { breathsPerMin: [12, 20], blinkMs: [100, 400] } };
  } finally {
    Math.random = random;
  }
}

const pct = (a, b) => (a != null && b != null && b !== 0 ? (100 * (a - b)) / Math.abs(b) : null);
const round = (x, d = 6) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
const checks = [];
const check = (id, value, limit, pass, note) => checks.push({ id, value: round(value, 3), limit, pass, ...(note ? { note } : {}) });

const step = {};
for (const [name, drive] of Object.entries(STEPS)) {
  const runs = Object.fromEntries(RATES.map((hz) => [hz, stepRun(hz, drive)]));
  step[name] = {};
  CHANNELS.forEach((ch, i) => {
    const per = Object.fromEntries(RATES.map((hz) => [hz, metrics(resample(runs[hz], i + 1))]));
    const ref = per[REF_HZ];
    if (ref.amp < MIN_AMP) return;
    const lead = RATES.map((hz) => causality(runs[hz], i + 1, hz, ref.amp));
    const row = {
      amp: {}, f: {}, zeta: {}, overshootPct60: round(ref.overshootPct, 2), settleS60: ref.settleS,
      unstableAt: RATES.filter((hz) => per[hz].unstable),
      leadFrames: lead.reduce((p, q) => p + q.leadFrames, 0),
      onsetLagMs: Object.fromEntries(lead.map((q) => [q.hz, q.onsetLagMs])),
    };
    for (const hz of RATES) { row.amp[hz] = round(per[hz].amp); row.f[hz] = round(per[hz].f, 4); row.zeta[hz] = round(per[hz].zeta, 4); }
    step[name][ch] = row;
    const tag = `${name}:${ch}`;
    const df = pct(per[CMP_HZ].f, ref.f), dz = pct(per[CMP_HZ].zeta, ref.zeta), da = pct(per[CMP_HZ].amp, ref.amp);
    // Zero-crossing frequency is only meaningful for a decaying oscillation, i.e. when damping is measurable.
    if (dz != null) {
      check(`freq:${tag}`, df, args.tol, Math.abs(df) < args.tol);
      check(`damping:${tag}`, dz, args.tol, Math.abs(dz) < args.tol);
    }
    check(`amplitude:${tag}`, da, args.tol, Math.abs(da) < args.tol);
    check(`stable${LOW_HZ}:${tag}`, per[LOW_HZ].unstable ? 1 : 0, 0, !per[LOW_HZ].unstable);
    check(`lead:${tag}`, row.leadFrames, 0, row.leadFrames === 0);
  });
}

const tracker = {};
for (const [name, drive] of Object.entries(DRIVES)) {
  const hold = Object.fromEntries(TRACKER_RATES.map((hz) => [hz, trackerRms(hz, TRACKER_HZ, drive)]));
  const cont = Object.fromEntries(TRACKER_RATES.map((hz) => [hz, trackerRms(hz, 0, drive)]));
  tracker[name] = {};
  for (const ch of CHANNELS) {
    if (hold[REF_HZ][ch] < MIN_AMP) continue;
    tracker[name][ch] = {
      holdRms: Object.fromEntries(TRACKER_RATES.map((hz) => [hz, round(hold[hz][ch])])),
      continuousRms: Object.fromEntries(TRACKER_RATES.map((hz) => [hz, round(cont[hz][ch])])),
    };
    const d = pct(hold[CMP_HZ][ch], hold[REF_HZ][ch]);
    check(`trackerRms:${name}:${ch}`, d, args.tol, Math.abs(d) < args.tol);
  }
}

let baselineFailures = new Set();
if (args.baseline) {
  const base = JSON.parse(readFileSync(args.baseline, 'utf8'));
  baselineFailures = new Set(base.failures ?? []);
}
const failed = checks.filter((c) => !c.pass).map((c) => c.id);
const failures = failed.filter((id) => !baselineFailures.has(id));
const known = failed.filter((id) => baselineFailures.has(id));
const report = {
  tool: 'check-physics', schema: 1,
  config: { rates: RATES, refHz: REF_HZ, cmpHz: CMP_HZ, lowHz: LOW_HZ, tolerancePct: args.tol, minAmp: MIN_AMP,
    stepAt: T0, recordSec: T, steps: STEPS, trackerHz: TRACKER_HZ, trackerRates: TRACKER_RATES },
  step, tracker, reference: reference(), checks,
  summary: { checks: checks.length, failed: failed.length, newFailures: failures.length, known: known.length },
  failures: failed, newFailures: failures, known, pass: failures.length === 0,
};

if (args.json) {
  console.log(JSON.stringify(report, null, 1));
} else {
  const kinds = {};
  for (const c of checks) {
    const k = c.id.split(':')[0];
    kinds[k] ??= { checks: 0, failed: 0 };
    kinds[k].checks++;
    if (!c.pass) kinds[k].failed++;
  }
  console.log(`physics gate (60 vs ${CMP_HZ} Hz, tol ${args.tol} %): ${report.pass ? 'PASS' : 'FAIL'}`);
  for (const [k, v] of Object.entries(kinds)) console.log(`  ${k.padEnd(11)} ${v.checks - v.failed}/${v.checks} pass`);
  const byId = new Map(checks.map((c) => [c.id, c]));
  for (const id of failures) console.log(`  FAIL ${id}  ${byId.get(id).value} (limit ${byId.get(id).limit})`);
  for (const id of known) console.log(`  known ${id}  ${byId.get(id).value}`);
  const r = report.reference;
  console.log(`  reference: ${r.breathsPerMin.toFixed(1)} breaths/min, blink ${r.blinkHalfClosedMs?.toFixed(0)} ms half-closed`);
}
process.exit(report.pass ? 0 : 1);
