import test from 'node:test';
import assert from 'node:assert/strict';

import {
  acquireMediaAudioGraph,
  ensureMidSideBranch,
} from '../src/engine/mediaAudioGraph.ts';
import {
  applySingingLipSyncToParams,
  DEFAULT_SINGING_LIP_SYNC_SETTINGS,
  isDefaultSingingLipSyncSettings,
  normalizeSingingLipSyncSettings,
  resolveSingingMouthPriority,
  SingingLipSyncController,
  SingingLipSyncProcessor,
  ZERO_SINGING_LIP_SYNC_SAMPLE,
} from '../src/engine/singingLipSync.ts';
import { MusicBeatGrooveController } from '../src/engine/musicBeatGroove.ts';

const SAMPLE_RATE = 48000;
const FFT_SIZE = 2048;
const BIN_COUNT = FFT_SIZE / 2;
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;
const DB_RANGE = 67;

function ampToByte(amp) {
  if (amp <= 0) return 0;
  const clamped = Math.min(1, amp);
  const norm = 1 + (20 * Math.log10(clamped)) / DB_RANGE;
  return Math.max(0, Math.min(255, Math.round(norm * 255)));
}

function addBand(spec, loHz, hiHz, amp) {
  const lo = Math.max(1, Math.floor(loHz / BIN_HZ));
  const hi = Math.min(BIN_COUNT - 1, Math.ceil(hiHz / BIN_HZ));
  const b = ampToByte(amp);
  for (let i = lo; i <= hi; i++) {
    if (b > spec[i]) spec[i] = b;
  }
}

function addGaussianPeak(spec, centerHz, widthHz, amp) {
  const lo = Math.max(1, Math.floor((centerHz - widthHz * 2.5) / BIN_HZ));
  const hi = Math.min(BIN_COUNT - 1, Math.ceil((centerHz + widthHz * 2.5) / BIN_HZ));
  for (let i = lo; i <= hi; i++) {
    const f = i * BIN_HZ;
    const g = Math.exp(-Math.pow((f - centerHz) / widthHz, 2));
    const b = ampToByte(amp * g);
    if (b > spec[i]) spec[i] = b;
  }
}

/** Synthesize a pitched vocal harmonic spectrum with F1 and F2 formant peaks. */
function makeVocalSpectrum(f1Hz, f2Hz, f0Hz = 240, level = 0.72, sideFloor = 0.04) {
  const mid = new Uint8Array(BIN_COUNT);
  const side = new Uint8Array(BIN_COUNT);

  for (let h = 1; h * f0Hz <= 4000; h++) {
    const f = h * f0Hz;
    const e1 = Math.exp(-Math.pow((f - f1Hz) / 115, 2));
    const e2 = 0.88 * Math.exp(-Math.pow((f - f2Hz) / 150, 2));
    const e3 = 0.25 * Math.exp(-Math.pow((f - 3100) / 220, 2));
    const amp = level * Math.min(1, 0.05 + e1 + e2 + e3);
    if (amp > 0.015) {
      addGaussianPeak(mid, f, 22, amp);
    }
  }

  if (sideFloor > 0) {
    addBand(side, 180, 4000, sideFloor);
  }
  return { mid, side };
}

/** Synthesize a kick drum burst (sub-bass dominant) + broadband snare transient. */
function makeDrumSpectrum(phase) {
  const mid = new Uint8Array(BIN_COUNT);
  const side = new Uint8Array(BIN_COUNT);
  if (phase % 2 === 0) {
    // Kick hit: heavy 45-145 Hz energy, minimal harmonic vocal formants
    addBand(mid, 45, 145, 0.92);
    addBand(mid, 180, 900, 0.06);
    addBand(side, 60, 140, 0.05);
  } else {
    // Snare/clap hit: flat broadband burst across vocal + high frequencies
    addBand(mid, 160, 8800, 0.45);
    addBand(side, 180, 8500, 0.36);
  }
  return { mid, side };
}

/** Synthesize wide-panned stereo accompaniment (high Side energy ~ equal to or exceeding Mid). */
function makeWideAccompanimentSpectrum() {
  const mid = new Uint8Array(BIN_COUNT);
  const side = new Uint8Array(BIN_COUNT);
  const chordHz = [261.6, 329.6, 392.0, 523.3, 659.3, 784.0, 1046.5, 1318.5, 1568.0];
  for (const f of chordHz) {
    addGaussianPeak(mid, f, 32, 0.42);
    addGaussianPeak(side, f, 32, 0.56);
  }
  addBand(mid, 200, 3500, 0.08);
  addBand(side, 200, 3500, 0.14);
  return { mid, side };
}

function runFrames(proc, frames, fn, settings = DEFAULT_SINGING_LIP_SYNC_SETTINGS, dt = 1 / 60) {
  let maxOpen = 0;
  let maxConf = 0;
  let last = ZERO_SINGING_LIP_SYNC_SAMPLE;
  for (let i = 0; i < frames; i++) {
    const { mid, side } = fn(i);
    last = proc.step(mid, side, SAMPLE_RATE, FFT_SIZE, dt, true, settings);
    if (last.mouthOpenY > maxOpen) maxOpen = last.mouthOpenY;
    if (last.confidence > maxConf) maxConf = last.confidence;
  }
  return { last, maxOpen, maxConf };
}

function createZeroWorkingParams() {
  return {
    ParamMouthOpenY: 0,
    ParamMouthForm: 0.25,
    ParamMouthFunnel: 0,
    ParamMouthPucker: 0,
    ParamMouthTongueOut: 0.4,
    ParamMouthPress: 0.2,
    ParamMouthShrug: 0.1,
    ParamMouthUpperUp: 0.1,
    ParamMouthLowerDown: 0.1,
  };
}

function createSharedMockAudioContextClass({ initialState = 'running', failCreateSource = false } = {}) {
  const instances = [];
  class MockAudioContext {
    constructor() {
      this.state = initialState;
      this.sampleRate = SAMPLE_RATE;
      this.destination = { id: 'dest' };
      this.createSourceCalls = 0;
      this.createSplitterCalls = 0;
      this.getByteFrequencyDataCalls = 0;
      this.resumeCalls = 0;
      this.midFill = null;
      this.sideFill = null;
      this.mainFill = null;
      instances.push(this);
    }
    createAnalyser() {
      const ctx = this;
      const node = {
        id: `analyser-${Math.random()}`,
        fftSize: FFT_SIZE,
        frequencyBinCount: BIN_COUNT,
        smoothingTimeConstant: 0.5,
        minDecibels: -85,
        maxDecibels: -18,
        role: 'main',
        connect() {},
        getByteFrequencyData(arr) {
          ctx.getByteFrequencyDataCalls++;
          if (node.role === 'mid' && ctx.midFill) ctx.midFill(arr);
          else if (node.role === 'side' && ctx.sideFill) ctx.sideFill(arr);
          else if (ctx.mainFill) ctx.mainFill(arr);
          else arr.fill(0);
        },
      };
      return node;
    }
    createChannelSplitter() {
      this.createSplitterCalls++;
      return {
        connect(target, outputIndex) {
          if (target && target._role) target._inputChannel = outputIndex;
        },
      };
    }
    createGain() {
      const gainNode = {
        gain: { value: 1 },
        _role: 'gain',
        connect(target) {
          if (target && target.getByteFrequencyData) {
            target.role = gainNode.gain.value === 0.5 ? (gainNode._isSide ? 'side' : 'mid') : 'main';
          }
          if (gainNode.gain.value === -1 && target) {
            target._isSide = true;
          }
        },
      };
      return gainNode;
    }
    createMediaElementSource() {
      if (failCreateSource) throw new Error('Audio graph blocked');
      this.createSourceCalls++;
      return { connect() {} };
    }
    resume() {
      this.resumeCalls++;
      this.state = 'running';
      return Promise.resolve();
    }
  }
  return { MockAudioContext, instances };
}

function createMockAudioEl(overrides = {}) {
  return {
    paused: false,
    ended: false,
    readyState: 4,
    error: null,
    ...overrides,
  };
}

test('synthetic contrast: drums and wide accompaniment stay suppressed while vocals & mono sing', () => {
  const drumProc = new SingingLipSyncProcessor();
  const drums = runFrames(drumProc, 45, (i) => makeDrumSpectrum(Math.floor(i / 4) % 2));

  const accProc = new SingingLipSyncProcessor();
  const acc = runFrames(accProc, 45, () => makeWideAccompanimentSpectrum());

  const monoProc = new SingingLipSyncProcessor();
  const mono = runFrames(monoProc, 45, () => makeVocalSpectrum(740, 1280, 240, 0.72, 0));

  const stereoVocalProc = new SingingLipSyncProcessor();
  const stereo = runFrames(stereoVocalProc, 45, () => makeVocalSpectrum(740, 1280, 240, 0.72, 0.04));

  // Drums & wide stereo accompaniment stay suppressed (< 0.08)
  assert.ok(
    drums.maxOpen < 0.08,
    `Expected percussion to stay suppressed (<0.08), got maxOpen=${drums.maxOpen.toFixed(3)}`
  );
  assert.ok(
    acc.maxOpen < 0.08,
    `Expected wide-panned accompaniment to stay suppressed (<0.08), got maxOpen=${acc.maxOpen.toFixed(3)}`
  );

  // Mono vocal (L === R, Side = 0) and centered stereo vocal open cleanly with high confidence
  assert.ok(
    mono.last.mouthOpenY > 0.35 && mono.last.confidence > 0.5,
    `Expected mono vocal to sing cleanly, got open=${mono.last.mouthOpenY.toFixed(3)} conf=${mono.last.confidence.toFixed(3)}`
  );
  assert.ok(
    stereo.last.mouthOpenY > 0.4 && stereo.last.confidence > 0.6,
    `Expected stereo vocal to sing cleanly, got open=${stereo.last.mouthOpenY.toFixed(3)} conf=${stereo.last.confidence.toFixed(3)}`
  );

  console.log(
    `[singing-contrast] drumsMax=${drums.maxOpen.toFixed(3)} accMax=${acc.maxOpen.toFixed(3)} monoOpen=${mono.last.mouthOpenY.toFixed(3)}(conf=${mono.last.confidence.toFixed(3)}) stereoOpen=${stereo.last.mouthOpenY.toFixed(3)}(conf=${stereo.last.confidence.toFixed(3)})`
  );
});

test('formant classification distinguishes A, I, U, E, O with distinct mouth parameters', () => {
  const vowels = [
    { expected: 'A', f1: 740, f2: 1280 },
    { expected: 'I', f1: 330, f2: 2350 },
    { expected: 'U', f1: 340, f2: 880 },
    { expected: 'E', f1: 550, f2: 1920 },
    { expected: 'O', f1: 520, f2: 960 },
  ];

  const results = {};
  for (const v of vowels) {
    const proc = new SingingLipSyncProcessor();
    const { last } = runFrames(proc, 40, () => makeVocalSpectrum(v.f1, v.f2, 220, 0.78, 0.03));
    assert.equal(
      last.viseme,
      v.expected,
      `Expected formant (${v.f1}, ${v.f2}) to classify as ${v.expected}, got ${last.viseme}`
    );
    results[v.expected] = last;
  }

  // Verify distinct canonical Live2D mouth axes
  assert.ok(results.A.mouthOpenY > results.I.mouthOpenY + 0.15, 'A should open wider than I');
  assert.ok(results.I.mouthForm > results.U.mouthForm + 0.5, 'I should spread wider than U');
  assert.ok(results.U.mouthPucker > results.A.mouthPucker + 0.3, 'U should pucker more than A');
  assert.ok(results.O.mouthFunnel > results.I.mouthFunnel + 0.3, 'O should funnel more than I');
  assert.ok(results.E.mouthForm > results.O.mouthForm + 0.3, 'E should spread wider than O');
  console.log(
    '[singing-vowels]',
    Object.entries(results)
      .map(([k, r]) => `${k}(o=${r.mouthOpenY.toFixed(2)},f=${r.mouthForm.toFixed(2)},fn=${r.mouthFunnel.toFixed(2)},pk=${r.mouthPucker.toFixed(2)})`)
      .join(' ')
  );
});

test('silence transition decays cleanly to zero idle and low-confidence spectrum degrades conservatively', () => {
  const proc = new SingingLipSyncProcessor();
  const active = runFrames(proc, 35, () => makeVocalSpectrum(740, 1280, 240, 0.75, 0.03));
  assert.ok(active.last.mouthOpenY > 0.35);

  const silence = new Uint8Array(BIN_COUNT);
  let last = active.last;
  for (let i = 0; i < 60; i++) {
    last = proc.step(silence, silence, SAMPLE_RATE, FFT_SIZE, 1 / 60, true);
  }
  assert.equal(last.active, false);
  assert.equal(last.viseme, 'REST');
  assert.ok(last.mouthOpenY < 0.01, `Expected silence decay to <0.01, got ${last.mouthOpenY}`);

  // Ambiguous harmonic comb with weak formant separation (single strong 240Hz fundamental + flat harmonics)
  // should either stay suppressed or degrade conservatively without wild funnel/pucker guesses.
  const ambigProc = new SingingLipSyncProcessor();
  const mid = new Uint8Array(BIN_COUNT);
  const side = new Uint8Array(BIN_COUNT);
  for (let h = 1; h * 260 <= 3800; h++) {
    addGaussianPeak(mid, h * 260, 18, 0.42);
  }
  const ambig = runFrames(ambigProc, 40, () => ({ mid, side }));
  if (ambig.last.viseme === 'REST') {
    assert.ok(ambig.last.mouthFunnel < 0.05 && ambig.last.mouthPucker < 0.05);
  } else {
    assert.ok(ambig.last.confidence >= 0.3);
  }
});

test('A/V offset positive delays mouth output via pre-allocated ring buffer', () => {
  const instantProc = new SingingLipSyncProcessor();
  const delayedProc = new SingingLipSyncProcessor();
  const vocal = makeVocalSpectrum(740, 1280, 240, 0.78, 0.03);

  const instantRes = runFrames(
    instantProc,
    12,
    () => vocal,
    normalizeSingingLipSyncSettings({ avOffsetMs: 0, smoothing: 0.2 })
  );
  const delayedRes = runFrames(
    delayedProc,
    12,
    () => vocal,
    normalizeSingingLipSyncSettings({ avOffsetMs: 250, smoothing: 0.2 })
  );

  // 12 frames = 200 ms < 250 ms delay: delayed mouth must still be far below instant mouth
  assert.ok(instantRes.last.mouthOpenY > 0.2);
  assert.ok(
    delayedRes.last.mouthOpenY < instantRes.last.mouthOpenY * 0.25,
    `Expected +250ms offset to delay mouth: delayed=${delayedRes.last.mouthOpenY.toFixed(3)} instant=${instantRes.last.mouthOpenY.toFixed(3)}`
  );

  // After another 25 frames (~417 ms more), delayed mouth catches up cleanly
  const caughtUp = runFrames(
    delayedProc,
    25,
    () => vocal,
    normalizeSingingLipSyncSettings({ avOffsetMs: 250, smoothing: 0.2 })
  );
  assert.ok(caughtUp.last.mouthOpenY > 0.35);
});

test('arbitration matrix enforces TTS > Mic > Manual > Webcam (opt-in) > Singing', () => {
  // TTS overrides everything
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: true,
      micActive: true,
      mode: 'manual',
      manualMouthOpenY: 0.8,
      faceTrackingActive: true,
      allowDuringFaceTracking: true,
    }),
    'tts'
  );

  // Mic overrides Manual, Webcam, and Singing
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: true,
      mode: 'manual',
      manualMouthOpenY: 0.8,
      faceTrackingActive: true,
      allowDuringFaceTracking: true,
    }),
    'mic'
  );

  // Manual non-zero mouth overrides Webcam and Singing in manual mode
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: false,
      mode: 'manual',
      manualMouthOpenY: 0.5,
      faceTrackingActive: false,
      allowDuringFaceTracking: false,
    }),
    'manual'
  );

  // Neutral mouth in manual mode allows Singing
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: false,
      mode: 'manual',
      manualMouthOpenY: 0.01,
      faceTrackingActive: false,
      allowDuringFaceTracking: false,
    }),
    null
  );

  // Webcam overrides Singing when allowDuringFaceTracking=false, yields when true
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: false,
      mode: 'webcam',
      manualMouthOpenY: 0.6,
      faceTrackingActive: true,
      allowDuringFaceTracking: false,
    }),
    'webcam'
  );
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: false,
      mode: 'webcam',
      manualMouthOpenY: 0.6,
      faceTrackingActive: true,
      allowDuringFaceTracking: true,
    }),
    null
  );

  // applySingingLipSyncToParams makes zero writes when yielded
  const working = createZeroWorkingParams();
  const snapshot = { ...working };
  const sample = {
    mouthOpenY: 0.8,
    mouthForm: 0.4,
    mouthFunnel: 0.2,
    mouthPucker: 0.1,
    active: true,
    confidence: 0.9,
    viseme: 'A',
  };
  assert.equal(applySingingLipSyncToParams(working, sample, 'tts'), false);
  assert.deepEqual(working, snapshot);

  assert.equal(applySingingLipSyncToParams(working, sample, null), true);
  assert.equal(working.ParamMouthOpenY, 0.8);
  assert.equal(working.ParamMouthTongueOut, 0);
});

test('shared audio graph calls createMediaElementSource only ONCE across beat groove & singing', () => {
  const prevAudioContext = globalThis.AudioContext;
  const { MockAudioContext, instances } = createSharedMockAudioContextClass({ initialState: 'running' });
  globalThis.AudioContext = MockAudioContext;

  try {
    const audioEl = createMockAudioEl();
    const groove = new MusicBeatGrooveController();
    const singing = new SingingLipSyncController();

    assert.equal(groove.attach(audioEl), true);
    assert.equal(instances.length, 1);
    assert.equal(instances[0].createSourceCalls, 1);
    // Mid/Side side-chain is NOT created until singing lip sync actually attaches!
    assert.equal(instances[0].createSplitterCalls, 0);

    assert.equal(singing.attach(audioEl), true);
    assert.equal(instances.length, 1, 'Expected shared AudioContext via WeakMap');
    assert.equal(instances[0].createSourceCalls, 1, 'createMediaElementSource must run ONLY ONCE');
    assert.equal(instances[0].createSplitterCalls, 1, 'Mid/Side splitter attaches lazily once');
    assert.equal(singing.getAnalysisStats().midSideAttached, true);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('controller performs ZERO spectrum reads across disabled, paused, ended, errored, unloaded & reset', () => {
  const prevAudioContext = globalThis.AudioContext;
  const { MockAudioContext, instances } = createSharedMockAudioContextClass({ initialState: 'running' });
  globalThis.AudioContext = MockAudioContext;

  try {
    const unattached = new SingingLipSyncController();
    for (let i = 0; i < 15; i++) {
      assert.equal(unattached.sample(1 / 60, true), ZERO_SINGING_LIP_SYNC_SAMPLE);
    }
    assert.equal(unattached.getAnalysisStats().spectrumReads, 0);

    const singing = new SingingLipSyncController();
    const audioEl = createMockAudioEl();
    singing.attach(audioEl);
    const vocal = makeVocalSpectrum(740, 1280, 240, 0.78, 0.03);
    instances[0].midFill = (arr) => arr.set(vocal.mid);
    instances[0].sideFill = (arr) => arr.set(vocal.side);

    // Active playback reads spectrum and opens mouth
    for (let i = 0; i < 20; i++) singing.sample(1 / 60, true);
    assert.ok(singing.getAnalysisStats().spectrumReads === 20);

    // Pause/seek/stop reset clears state immediately to settled idle
    singing.resetTrack(false);
    const idleMutations = [
      () => { audioEl.paused = true; },
      () => { audioEl.paused = false; audioEl.ended = true; },
      () => { audioEl.ended = false; audioEl.error = { code: 4 }; },
      () => { audioEl.error = null; audioEl.readyState = 0; },
    ];
    for (const mutate of idleMutations) {
      mutate();
      singing.resetAnalysisStats();
      for (let i = 0; i < 20; i++) {
        assert.equal(singing.sample(1 / 60, true), ZERO_SINGING_LIP_SYNC_SAMPLE);
      }
      assert.equal(singing.getAnalysisStats().spectrumReads, 0);
    }

    // Disabled while playing also performs strictly zero reads
    audioEl.readyState = 4;
    singing.resetAnalysisStats();
    for (let i = 0; i < 20; i++) {
      assert.equal(singing.sample(1 / 60, false), ZERO_SINGING_LIP_SYNC_SAMPLE);
    }
    assert.equal(singing.getAnalysisStats().spectrumReads, 0);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('settings normalization clamps bounds and detects defaults cleanly', () => {
  assert.equal(isDefaultSingingLipSyncSettings(DEFAULT_SINGING_LIP_SYNC_SETTINGS), true);
  assert.equal(DEFAULT_SINGING_LIP_SYNC_SETTINGS.allowDuringFaceTracking, false);

  const clamped = normalizeSingingLipSyncSettings({
    amplitude: 99,
    sensitivity: -2,
    smoothing: 5,
    avOffsetMs: 412,
    allowDuringFaceTracking: true,
  });
  assert.deepEqual(clamped, {
    amplitude: 1.6,
    sensitivity: 0.4,
    smoothing: 0.9,
    avOffsetMs: 300,
    allowDuringFaceTracking: true,
  });
  assert.equal(isDefaultSingingLipSyncSettings(clamped), false);
});

test('Mid/Side branch inserts explicit stereo speaker up-mix before splitter for mono tracks', () => {
  const prevAudioContext = globalThis.AudioContext;
  const connections = [];
  const disconnected = [];

  class TopologyMockAudioContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = SAMPLE_RATE;
      this.destination = { kind: 'dest' };
      this.failOnNthGain = 0;
      this.gainCount = 0;
      this.nodes = [];
    }
    createAnalyser() {
      const node = {
        kind: 'analyser',
        fftSize: FFT_SIZE,
        frequencyBinCount: BIN_COUNT,
        smoothingTimeConstant: 0.5,
        minDecibels: -85,
        maxDecibels: -18,
        connect(target) {
          connections.push({ from: node, to: target });
        },
        disconnect() {
          disconnected.push(node);
        },
        getByteFrequencyData(arr) {
          arr.fill(0);
        },
      };
      this.nodes.push(node);
      return node;
    }
    createChannelSplitter(numOutputs) {
      const node = {
        kind: 'splitter',
        numOutputs,
        connect(target, outputIndex) {
          connections.push({ from: node, to: target, outputIndex });
        },
        disconnect() {
          disconnected.push(node);
        },
      };
      this.nodes.push(node);
      return node;
    }
    createGain() {
      this.gainCount++;
      if (this.failOnNthGain > 0 && this.gainCount === this.failOnNthGain) {
        throw new Error('Gain creation failed');
      }
      const node = {
        kind: 'gain',
        gain: { value: 1 },
        channelCount: 2,
        channelCountMode: 'max',
        channelInterpretation: 'speakers',
        connect(target) {
          connections.push({ from: node, to: target });
        },
        disconnect() {
          disconnected.push(node);
        },
      };
      this.nodes.push(node);
      return node;
    }
    createMediaElementSource() {
      const node = {
        kind: 'source',
        connect(target) {
          connections.push({ from: node, to: target });
        },
      };
      this.nodes.push(node);
      return node;
    }
    resume() {
      return Promise.resolve();
    }
  }

  globalThis.AudioContext = TopologyMockAudioContext;
  try {
    const audioEl = createMockAudioEl();
    const graph = acquireMediaAudioGraph(audioEl);
    assert.ok(graph);
    const branch = ensureMidSideBranch(graph);
    assert.ok(branch);

    // Explicit 2-channel speaker up-mix sits between source and splitter
    assert.equal(branch.upmix.gain.value, 1);
    assert.equal(branch.upmix.channelCount, 2);
    assert.equal(branch.upmix.channelCountMode, 'explicit');
    assert.equal(branch.upmix.channelInterpretation, 'speakers');
    assert.ok(connections.some((c) => c.from === graph.source && c.to === branch.upmix));
    assert.ok(connections.some((c) => c.from === branch.upmix && c.to === branch.splitter));
    assert.ok(
      !connections.some((c) => c.from === graph.source && c.to === branch.splitter),
      'source must route through upmix before splitter so 1-ch mono becomes (L=M, R=M)'
    );

    // Confirm 1-channel mono through speaker up-mix yields Mid = M, Side = 0 and sings cleanly
    const monoVocal = makeVocalSpectrum(740, 1280, 240, 0.72, 0);
    const upL = monoVocal.mid;
    const upR = monoVocal.mid;
    const mid = new Uint8Array(BIN_COUNT);
    const side = new Uint8Array(BIN_COUNT);
    for (let i = 0; i < BIN_COUNT; i++) {
      mid[i] = Math.round(0.5 * (upL[i] + upR[i]));
      side[i] = Math.round(0.5 * Math.abs(upL[i] - upR[i]));
    }
    const proc = new SingingLipSyncProcessor();
    const res = runFrames(proc, 40, () => ({ mid, side }));
    assert.ok(res.last.mouthOpenY > 0.35 && res.last.confidence > 0.5);

    // Partial setup failure disconnects already-created Mid/Side nodes
    const failingEl = createMockAudioEl();
    const failGraph = acquireMediaAudioGraph(failingEl);
    assert.ok(failGraph);
    failGraph.ctx.failOnNthGain = 3; // fails after upmix, splitter, and midSum exist
    disconnected.length = 0;
    assert.equal(ensureMidSideBranch(failGraph), null);
    assert.equal(failGraph.midSideFailed, true);
    assert.ok(disconnected.length >= 3, `Expected partial nodes disconnected, got ${disconnected.length}`);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('ensureMidSideBranch disconnects only source->upmix (keeping source->analyser) on partial failure', () => {
  const prevAudioContext = globalThis.AudioContext;
  const sourceDisconnectTargets = [];

  class PartialFailContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = SAMPLE_RATE;
      this.destination = { kind: 'dest' };
      this.splitterConnectCalls = 0;
    }
    createAnalyser() {
      return {
        fftSize: FFT_SIZE,
        frequencyBinCount: BIN_COUNT,
        smoothingTimeConstant: 0.5,
        minDecibels: -85,
        maxDecibels: -18,
        connect() {},
        disconnect() {},
      };
    }
    createChannelSplitter() {
      const ctx = this;
      return {
        connect() {
          ctx.splitterConnectCalls++;
          if (ctx.splitterConnectCalls === 2) {
            throw new Error('splitter connect failed');
          }
        },
        disconnect() {},
      };
    }
    createGain() {
      return {
        gain: { value: 1 },
        channelCount: 2,
        channelCountMode: 'max',
        channelInterpretation: 'speakers',
        connect() {},
        disconnect() {},
      };
    }
    createMediaElementSource() {
      return {
        connect() {},
        disconnect(target) {
          sourceDisconnectTargets.push(target);
        },
      };
    }
    resume() {
      return Promise.resolve();
    }
  }

  globalThis.AudioContext = PartialFailContext;
  try {
    const graph = acquireMediaAudioGraph(createMockAudioEl());
    assert.ok(graph);
    assert.equal(ensureMidSideBranch(graph), null);
    assert.equal(graph.midSideFailed, true);
    assert.equal(sourceDisconnectTargets.length, 1);
    assert.ok(sourceDisconnectTargets[0], 'must disconnect specific upmix node, not main analyser');
    assert.notEqual(sourceDisconnectTargets[0], graph.analyser);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('resolveSingingMouthPriority yields to manual mouth form delta and all 5 fine mouth channels', () => {
  const base = {
    ttsActive: false,
    micActive: false,
    mode: 'manual',
    manualMouthOpenY: 0,
    manualMouthForm: 0.25,
    manualMouthFunnel: 0,
    manualMouthPucker: 0,
    manualMouthTongueOut: 0,
    manualMouthPress: 0,
    manualMouthShrug: 0,
    manualMouthUpperUp: 0,
    manualMouthLowerDown: 0,
    faceTrackingActive: false,
    allowDuringFaceTracking: false,
  };
  assert.equal(resolveSingingMouthPriority(base), null);

  for (const [label, patch] of [
    ['frown form', { manualMouthForm: -0.4 }],
    ['wide smile form', { manualMouthForm: 0.8 }],
    ['tongueOut', { manualMouthTongueOut: 0.3 }],
    ['press', { manualMouthPress: 0.3 }],
    ['shrug', { manualMouthShrug: 0.3 }],
    ['upperUp', { manualMouthUpperUp: 0.3 }],
    ['lowerDown', { manualMouthLowerDown: 0.3 }],
  ]) {
    assert.equal(resolveSingingMouthPriority({ ...base, ...patch }), 'manual', `expected manual yield for ${label}`);
  }
});

test('SingingLipSyncProcessor clears A/V ring buffer on valid->invalid transition and guards bad audio metadata', () => {
  const proc = new SingingLipSyncProcessor();
  const vocal = makeVocalSpectrum(740, 1280, 240, 0.8, 0.03);
  const delayed = normalizeSingingLipSyncSettings({ avOffsetMs: 250, smoothing: 0.15 });

  // Fill ring buffer with active vocal shapes (~450 ms)
  runFrames(proc, 27, () => vocal, delayed);

  // Brief invalid input (e.g. buffering drop) clears ring buffer indices
  let prevOpen = proc.step(null, null, SAMPLE_RATE, FFT_SIZE, 1 / 60, true, delayed).mouthOpenY;

  // Resuming with silence must decay monotonically to rest and NOT replay stale vocal shapes
  const silence = new Uint8Array(BIN_COUNT);
  let frame15 = ZERO_SINGING_LIP_SYNC_SAMPLE;
  for (let i = 0; i < 30; i++) {
    const out = proc.step(silence, silence, SAMPLE_RATE, FFT_SIZE, 1 / 60, true, delayed);
    assert.ok(out.mouthOpenY <= prevOpen + 1e-6, `expected monotonic decay after ring reset at frame ${i}: ${out.mouthOpenY} > ${prevOpen}`);
    assert.equal(out.viseme, 'REST', `expected REST viseme (no stale replay) at frame ${i}, got ${out.viseme}`);
    prevOpen = out.mouthOpenY;
    if (i === 14) frame15 = out;
  }
  assert.ok(frame15.mouthOpenY < 0.05, `expected decayed mouth after 250ms silence, got ${frame15.mouthOpenY.toFixed(3)}`);

  // Invalid sampleRate / fftSize produce finite outputs and never throw
  for (const [sr, fft] of [
    [0, FFT_SIZE],
    [-48000, FFT_SIZE],
    [Number.NaN, FFT_SIZE],
    [SAMPLE_RATE, 0],
    [SAMPLE_RATE, Number.POSITIVE_INFINITY],
  ]) {
    const out = proc.step(vocal.mid, vocal.side, sr, fft, 1 / 60, true, DEFAULT_SINGING_LIP_SYNC_SETTINGS);
    assert.equal(Number.isFinite(out.mouthOpenY), true);
    assert.equal(Number.isFinite(out.mouthForm), true);
    assert.equal(Number.isFinite(out.confidence), true);
  }
});
