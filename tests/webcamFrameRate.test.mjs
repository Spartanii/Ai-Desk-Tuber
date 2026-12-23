import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createWebcamFramePacer,
  normalizeWebcamFpsLimit,
  shouldPaceWebcamFrame,
} from 'banana-live2d-player/tracking';
import { WebcamFaceTracker } from 'banana-live2d-player/tracking';
import {
  createDefaultTrackingConfig,
  mergeTrackingConfig,
} from '../src/types/live2d.ts';

function createIdentityMatrix() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, -40, 1,
  ]);
}

function createDetectionResult() {
  return {
    faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
    faceBlendshapes: [{ categories: [] }],
    facialTransformationMatrixes: [{ rows: 4, columns: 4, data: createIdentityMatrix() }],
  };
}

function countPassedFrames(refreshHz, limitFps, seconds = 2) {
  const perFrameMs = 1000 / refreshHz;
  const totalFrames = Math.round(seconds * refreshHz);
  const pacer = createWebcamFramePacer();
  let passed = 0;
  let now = 0;
  for (let i = 0; i < totalFrames; i += 1) {
    now += perFrameMs;
    if (shouldPaceWebcamFrame(pacer, now, limitFps)) passed += 1;
  }
  return passed;
}

function createRvfcVideo() {
  let nextId = 1;
  const pending = new Map();
  const cancelled = [];
  const video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    currentTime: 0,
    srcObject: null,
    async play() {},
    requestVideoFrameCallback(cb) {
      const id = nextId;
      nextId += 1;
      pending.set(id, cb);
      return id;
    },
    cancelVideoFrameCallback(id) {
      cancelled.push(id);
      pending.delete(id);
    },
    emitFrame() {
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, cb] of entries) {
        cb(performance.now(), { presentedFrames: 1, mediaTime: video.currentTime });
      }
    },
    pendingCount() {
      return pending.size;
    },
    cancelledIds: cancelled,
  };
  return video;
}

test('webcam FPS config defaults to unlimited and sanitizes patch values', () => {
  const base = createDefaultTrackingConfig();
  assert.equal(base.webcamFpsLimit, 0);

  assert.equal(mergeTrackingConfig(base, { webcamFpsLimit: 30 }).webcamFpsLimit, 30);
  assert.equal(mergeTrackingConfig(base, { webcamFpsLimit: 60 }).webcamFpsLimit, 60);
  assert.equal(mergeTrackingConfig(base, { webcamFpsLimit: 0 }).webcamFpsLimit, 0);

  const with60 = mergeTrackingConfig(base, { webcamFpsLimit: 60 });
  for (const invalid of [45, -1, Number.NaN, '60', null, undefined]) {
    assert.equal(mergeTrackingConfig(with60, { webcamFpsLimit: invalid }).webcamFpsLimit, 60);
  }
  assert.equal(normalizeWebcamFpsLimit(30), 30);
  assert.equal(normalizeWebcamFpsLimit(60), 60);
  assert.equal(normalizeWebcamFpsLimit(0), 0);
  assert.equal(normalizeWebcamFpsLimit(120), 0);
});

test('webcam FPS pacing averages to the selected cap on high-refresh displays', () => {
  // Unlimited always runs.
  assert.equal(countPassedFrames(144, 0, 1), 144);

  // 60 Hz displays must keep every frame instead of losing frames to rounding.
  assert.equal(countPassedFrames(60, 60, 2), 120);
  assert.equal(countPassedFrames(60, 30, 2), 60);

  // 120 / 144 / 240 Hz displays average to 60 or 30 steps per second.
  for (const hz of [120, 144, 240]) {
    const fps60 = countPassedFrames(hz, 60, 2);
    assert.ok(fps60 >= 118 && fps60 <= 122, `${hz}Hz cap60 produced ${fps60}`);
    const fps30 = countPassedFrames(hz, 30, 2);
    assert.ok(fps30 >= 58 && fps30 <= 62, `${hz}Hz cap30 produced ${fps30}`);
  }
});

test('webcam FPS pacer resets when disabled, re-enabled, or cap changes, and does not burst after stalls', () => {
  const pacer = createWebcamFramePacer();
  assert.equal(shouldPaceWebcamFrame(pacer, 0, 0), true);
  assert.equal(shouldPaceWebcamFrame(pacer, 10, 30), true); // first active frame passes immediately
  assert.equal(shouldPaceWebcamFrame(pacer, 20, 30), false);
  assert.equal(shouldPaceWebcamFrame(pacer, 20, 0), true); // disabling clears state
  assert.equal(shouldPaceWebcamFrame(pacer, 21, 30), true);
  assert.equal(shouldPaceWebcamFrame(pacer, 30, 30), false);
  assert.equal(shouldPaceWebcamFrame(pacer, 45, 60), true); // limit change resets the accumulator

  // A long stall grants a single catch-up frame, never a burst.
  const stalled = createWebcamFramePacer();
  assert.equal(shouldPaceWebcamFrame(stalled, 0, 30), true);
  assert.equal(shouldPaceWebcamFrame(stalled, 5000, 30), true);
  assert.equal(shouldPaceWebcamFrame(stalled, 5001, 30), false);
});

test('WebcamFaceTracker dedupes inference by requestVideoFrameCallback frames even when currentTime advances continuously', async () => {
  const tracker = new WebcamFaceTracker();
  const video = createRvfcVideo();
  let detectCalls = 0;
  const fakeStream = () => ({ getTracks: () => [{ stop() {}, addEventListener() {} }] });
  Object.assign(tracker, {
    stream: fakeStream(),
    landmarker: {
      detectForVideo() {
        detectCalls += 1;
        return createDetectionResult();
      },
    },
  });
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });

  await tracker.attachVideo(video);
  tracker.running = true;
  assert.equal(video.pendingCount(), 1);

  video.currentTime = 0.1;
  video.emitFrame();
  const first = tracker.step(cfg);
  assert.equal(detectCalls, 1);
  assert.ok(first.params);

  // Simulated continuous playback clock: currentTime changes every tick while
  // no new camera frame has been presented (the old dedupe failed here).
  for (let i = 0; i < 12; i += 1) {
    video.currentTime += 0.005;
    const cached = tracker.step(cfg);
    assert.ok(cached.params);
    assert.equal(detectCalls, 1);
  }

  // One presented frame triggers one inference regardless of how many rAF ticks pass.
  video.currentTime += 0.033;
  video.emitFrame();
  tracker.step(cfg);
  assert.equal(detectCalls, 2);
  tracker.step(cfg);
  assert.equal(detectCalls, 2);

  // Multiple video frame callbacks coalesce into a single inference on the next step.
  video.emitFrame();
  video.emitFrame();
  tracker.step(cfg);
  assert.equal(detectCalls, 3);

  // stop() cancels the callback watcher; re-attaching clears dedupe and resumes.
  const callsBeforeStop = detectCalls;
  tracker.stop();
  assert.equal(video.pendingCount(), 0);
  assert.ok(video.cancelledIds.length >= 1);
  video.emitFrame();
  assert.equal(detectCalls, callsBeforeStop);

  tracker.stream = fakeStream();
  tracker.landmarker = {
    detectForVideo() {
      detectCalls += 1;
      return createDetectionResult();
    },
  };
  await tracker.attachVideo(video);
  tracker.running = true;
  video.emitFrame();
  const resumed = tracker.step(cfg);
  assert.equal(detectCalls, callsBeforeStop + 1);
  assert.ok(resumed.params);
});

test('WebcamFaceTracker clears the old video frame watcher when switching video elements', async () => {
  const tracker = new WebcamFaceTracker();
  const firstVideo = createRvfcVideo();
  const secondVideo = createRvfcVideo();
  let detectCalls = 0;
  const fakeStream = () => ({ getTracks: () => [{ stop() {}, addEventListener() {} }] });
  Object.assign(tracker, {
    stream: fakeStream(),
    landmarker: {
      detectForVideo() {
        detectCalls += 1;
        return createDetectionResult();
      },
    },
  });
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });

  await tracker.attachVideo(firstVideo);
  tracker.running = true;
  firstVideo.currentTime = 0.1;
  firstVideo.emitFrame();
  tracker.step(cfg);
  assert.equal(detectCalls, 1);

  await tracker.attachVideo(secondVideo);
  tracker.running = true;
  assert.equal(firstVideo.pendingCount(), 0);
  assert.equal(secondVideo.pendingCount(), 1);
  firstVideo.emitFrame();
  secondVideo.emitFrame();
  tracker.step(cfg);
  assert.equal(detectCalls, 2);
});

test('WebcamFaceTracker falls back to currentTime dedupe when requestVideoFrameCallback is unsupported', () => {
  const tracker = new WebcamFaceTracker();
  let detectCalls = 0;
  tracker.running = true;
  tracker.video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    currentTime: 1,
  };
  tracker.landmarker = {
    detectForVideo() {
      detectCalls += 1;
      return createDetectionResult();
    },
  };
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });

  tracker.step(cfg);
  assert.equal(detectCalls, 1);
  tracker.step(cfg);
  assert.equal(detectCalls, 1);
  tracker.video.currentTime = 1.033;
  tracker.step(cfg);
  assert.equal(detectCalls, 2);
});

test('studio and desktop pet hand the FPS cap to the camera, not only to the render loop', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const pet = readFileSync(new URL('../src/PetApp.tsx', import.meta.url), 'utf8');
  assert.match(app, /trackerRef\.current\.setCaptureFpsLimit\(limit === 0 && isPhone \? 30 : limit\)/);
  assert.match(app, /if \(patch\.webcamFpsLimit !== undefined\)\s*\{\s*syncCaptureFpsLimit\(next\.webcamFpsLimit\);/);
  assert.match(app, /\}, \[trackingConfig\.webcamFpsLimit, syncCaptureFpsLimit\]\);/);
  assert.doesNotMatch(app, /\}, \[trackingConfig, trackerRef\]\);/);
  assert.match(pet, /trackerRef\.current\.setCaptureFpsLimit\(trackingConfigRef\.current\.webcamFpsLimit\)/);
  assert.match(pet, /!captureFpsSyncedRef\.current \|\|\s*trackingConfigRef\.current\.webcamFpsLimit !== prevLimit/);
});
