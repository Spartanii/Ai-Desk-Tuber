import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAudioBuffer,
  sampleAudioFrame,
} from 'banana-live2d-player/lipsync';
import { SpeechEngine, hasAudibleEnergy } from '../src/engine/speech.ts';

function makeAudioBufferFromFrameRms(rmsPerFrame, hopMs = 10, sampleRate = 16000) {
  const hopSamples = Math.max(1, Math.round((sampleRate * hopMs) / 1000));
  const data = new Float32Array(rmsPerFrame.length * hopSamples);
  for (let f = 0; f < rmsPerFrame.length; f++) {
    const amp = rmsPerFrame[f] * Math.SQRT2;
    const base = f * hopSamples;
    for (let i = 0; i < hopSamples; i++) {
      data[base + i] = amp * Math.sin((2 * Math.PI * 300 * (base + i)) / sampleRate);
    }
  }
  return {
    duration: data.length / sampleRate,
    length: data.length,
    numberOfChannels: 1,
    sampleRate,
    getChannelData: () => data,
  };
}

function createCloudHarness(audioBuffer) {
  const instances = [];

  class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.sampleRate = audioBuffer.sampleRate;
      this.destination = { kind: 'destination' };
      this.startedSources = [];
      instances.push(this);
    }

    resume() {
      this.state = 'running';
      return Promise.resolve();
    }

    close() {
      this.state = 'closed';
      return Promise.resolve();
    }

    decodeAudioData() {
      return Promise.resolve(audioBuffer);
    }

    createBufferSource() {
      const ctx = this;
      const source = {
        buffer: null,
        onended: null,
        connect() {},
        start(when = 0) {
          ctx.startedSources.push({ source, when });
        },
        stop() {},
      };
      return source;
    }

    createAnalyser() {
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.45,
        frequencyBinCount: 1024,
        connect() {},
        getFloatFrequencyData(arr) {
          arr.fill(-100);
        },
      };
    }
  }

  const engine = new SpeechEngine({
    cloudTimeoutMs: 120,
    audioResumeTimeoutMs: 50,
    audioContextCtor: MockAudioContext,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(16),
    }),
  });
  engine.updateSettings({
    engine: 'cloud',
    cloudBaseUrl: 'https://mock-tts.example/v1',
    cloudApiKey: 'test-key',
    cloudModel: 'tts-1',
    cloudVoice: 'alloy',
  });

  return { engine, instances };
}

function sampleMouthPeak(engine, ctx, durationSec, stepSec = 0.02) {
  const mouth = { open: 0, form: 0, funnel: 0, pucker: 0, energy: 0 };
  let peakOpen = 0;
  for (let t = 0; t < durationSec; t += stepSec) {
    ctx.currentTime = t;
    engine.sampleMouth(mouth, stepSec);
    if (mouth.open > peakOpen) peakOpen = mouth.open;
  }
  return { peakOpen, lastMouth: mouth };
}

test('detects speech islands on compact cloud TTS utterances with < 12% silence', () => {
  // 500ms utterance: 30ms leading + 20ms trailing silence (10% < 12%), steady compressed voiced RMS 0.15-0.19
  const frames = [
    0,
    0,
    0,
    ...Array.from({ length: 45 }, (_, i) => 0.15 + 0.04 * Math.abs(Math.sin(i * 0.5))),
    0,
    0,
  ];
  const analysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(frames), 10);

  assert.equal(analysis.islands.length, 1);
  assert.ok(analysis.islands[0].endMs - analysis.islands[0].startMs >= 420);
  assert.equal(sampleAudioFrame(analysis, 5).voiced, false);
  assert.ok(sampleAudioFrame(analysis, 250).energy > 0.7);
});

test('still gates real pauses, noisy room hiss, digital silence, and steady hum to 0', () => {
  // Speech with 20% noisy room hiss (0.016) between two clauses
  const noisySpeech = [
    ...Array(8).fill(0.016),
    ...Array(20).fill(0.2),
    ...Array(16).fill(0.016),
    ...Array(20).fill(0.18),
    ...Array(8).fill(0.016),
  ];
  const noisyAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(noisySpeech), 10);
  assert.equal(noisyAnalysis.islands.length, 2);
  assert.equal(sampleAudioFrame(noisyAnalysis, 360).voiced, false);
  assert.equal(sampleAudioFrame(noisyAnalysis, 360).energy, 0);

  // Speech with louder ambient hiss (0.024, ~-32.4 dBFS) well below strong speech peaks (0.25)
  const louderHissSpeech = [
    ...Array(8).fill(0.024),
    ...Array(20).fill(0.25),
    ...Array(16).fill(0.024),
    ...Array(20).fill(0.24),
    ...Array(8).fill(0.024),
  ];
  const louderHissAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(louderHissSpeech), 10);
  assert.equal(louderHissAnalysis.islands.length, 2);
  assert.equal(sampleAudioFrame(louderHissAnalysis, 360).voiced, false);
  assert.equal(sampleAudioFrame(louderHissAnalysis, 360).energy, 0);

  // Scattered 1-frame noise spikes in a quiet clip must not satisfy contiguous hasAudibleEnergy
  const scattered = {
    durationMs: 200,
    hopMs: 10,
    energy: new Float32Array([0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0, 0, 0, 0, 0, 0]),
    sibilant: new Float32Array(20),
    voiced: new Uint8Array(20),
    islands: [],
  };
  assert.equal(hasAudibleEnergy(scattered), false);
  assert.equal(hasAudibleEnergy({ ...scattered, hopMs: Number.NaN }), false);

  // Digital silence / faint codec noise
  const silent = Array(60).fill(0.001);
  const silentAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(silent), 10);
  assert.equal(silentAnalysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(silentAnalysis), false);

  // Pure steady ambient hum with no speech
  const steadyHum = Array.from({ length: 60 }, (_, i) => 0.015 + 0.002 * Math.sin(i * 0.3));
  const humAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(steadyHum), 10);
  assert.equal(humAnalysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(humAnalysis), false);

  // Long silent clip with a single stray 10ms soft click (below VAD island duration / coverage)
  const strayClick = Array(120).fill(0);
  strayClick[50] = 0.008;
  const clickAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(strayClick), 10);
  assert.equal(clickAnalysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(clickAnalysis), false);
});

test('SpeechEngine falls back to scaled viseme timeline when audible audio yields 0 VAD islands, and closes after duration', async () => {
  // Very quiet audible whisper with silent padding (RMS 0.005): energy (~0.052) stays below both
  // the 0.11 VAD onset (islands = []) and the 0.055 live voiceEnv gate, yet hasAudibleEnergy() is true
  // so the scaled fallback timeline must animate the mouth rather than locking shut.
  const frames = [
    ...Array(5).fill(0),
    ...Array(40).fill(0.005),
    ...Array(5).fill(0),
  ];
  const buf = makeAudioBufferFromFrameRms(frames);
  const analysis = analyzeAudioBuffer(buf, 10);
  assert.equal(analysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(analysis), true);

  const { engine, instances } = createCloudHarness(buf);
  await engine.speak('Hello');
  const ctx = instances[0];

  const { peakOpen } = sampleMouthPeak(engine, ctx, buf.duration);
  assert.ok(peakOpen > 0.2, `expected fallback timeline to open mouth, got ${peakOpen}`);

  // Once playback passes total duration (before onended fires), mouth should release toward closed rather than looping
  const mouth = { open: 0, form: 0, funnel: 0, pucker: 0, energy: 0 };
  for (let i = 0; i < 20; i++) {
    ctx.currentTime = buf.duration + 0.05 + i * 0.02;
    engine.sampleMouth(mouth, 0.02);
  }
  assert.ok(mouth.open < 0.03, `expected mouth to close after audio ends, got ${mouth.open}`);

  engine.stop();
});

test('SpeechEngine keeps mouth closed on genuinely silent cloud audio', async () => {
  const buf = makeAudioBufferFromFrameRms(Array(50).fill(0.0005));
  const { engine, instances } = createCloudHarness(buf);

  await engine.speak('Hello');
  const ctx = instances[0];
  const { peakOpen } = sampleMouthPeak(engine, ctx, buf.duration);
  assert.equal(peakOpen, 0);

  engine.stop();
});
