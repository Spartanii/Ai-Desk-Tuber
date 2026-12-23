import test from 'node:test';
import assert from 'node:assert/strict';

import { createDefaultParams } from '../src/types/live2d.ts';
import {
  createWebcamFramePacer,
  shouldPaceWebcamFrame,
} from 'banana-live2d-player/tracking';
import {
  applyDemoMotionParams,
  applySandboxParamOverrides,
  applySpeechMouthOverride,
  clampFrameDt,
  createDefaultRenderOptions,
  createLoopScheduler,
  fillHoloCardRenderOptions,
  stepAgentDriverInto,
  stepCursorGazeInto,
  stepExpressionTarget,
  stepMobileSheetRenderOptions,
  stepPluginMotionInto,
  stepStudioUiSyncState,
} from '../src/hooks/renderLoopCore.ts';
import { applyPetRemoteLiveFrame } from '../src/bridge/petPlayback.ts';

function makeMockWindow(startMs = 1000) {
  let nowMs = startMs;
  let nextId = 1;
  const callbacks = new Map();
  const canceledIds = [];
  return {
    setNow(ms) {
      nowMs = ms;
    },
    canceledIds,
    pendingCount() {
      return callbacks.size;
    },
    flushNext(frameNowMs) {
      const first = callbacks.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      callbacks.delete(id);
      cb(frameNowMs);
      return true;
    },
    win: {
      performance: {
        now: () => nowMs,
      },
      requestAnimationFrame(cb) {
        const id = nextId++;
        callbacks.set(id, cb);
        return id;
      },
      cancelAnimationFrame(id) {
        canceledIds.push(id);
        callbacks.delete(id);
      },
    },
  };
}

test('clampFrameDt bounds negative timestamps to 0 and tab hitches to 0.05s', () => {
  assert.equal(clampFrameDt(995, 1000), 0);
  assert.equal(clampFrameDt(1016, 1000), 0.016);
  assert.equal(clampFrameDt(2500, 1000), 0.05);
  assert.equal(clampFrameDt(2500, 1000, 0.1), 0.1);
});

test('createLoopScheduler drives monotonic rAF ticks, background ticks, and safe cleanup', () => {
  const mock = makeMockWindow(1000);
  const frames = [];
  let triggerBg = null;
  let bgDisposed = 0;

  const scheduler = createLoopScheduler({
    targetWindow: mock.win,
    onFrame: (now, dt, isBg) => frames.push({ now, dt, isBg }),
    setupBackground: (trigger) => {
      triggerBg = trigger;
      return () => {
        bgDisposed += 1;
      };
    },
  });

  scheduler.start();
  assert.equal(scheduler.isRunning(), true);
  assert.equal(mock.pendingCount(), 1);

  // Frame 0 timestamp slightly earlier than start performance.now() clamps dt to 0 without rewinding clock
  mock.flushNext(995);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], { now: 995, dt: 0, isBg: false });

  // Next frame at 1016ms measures dt from monotonic 1000ms -> 0.016s
  mock.flushNext(1016);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].isBg, false);
  assert.ok(Math.abs(frames[1].dt - 0.016) < 1e-9);

  // Large pause clamps dt to 0.05s
  mock.flushNext(1400);
  assert.equal(frames[2].dt, 0.05);

  // Background tick uses window.performance.now() and marks isBackgroundTick = true
  mock.setNow(1420);
  triggerBg();
  assert.equal(frames.length, 4);
  assert.equal(frames[3].isBg, true);
  assert.ok(Math.abs(frames[3].dt - 0.02) < 1e-9);

  // Stop cancels active rAF, disposes background ticker, and ignores late triggers
  scheduler.stop();
  assert.equal(scheduler.isRunning(), false);
  assert.equal(bgDisposed, 1);
  assert.equal(mock.canceledIds.length, 1);

  mock.setNow(1450);
  triggerBg();
  assert.equal(frames.length, 4);
});

test('createLoopScheduler tolerates cancelAnimationFrame throwing on torn-down PiP window', () => {
  let scheduledCb = null;
  const scheduler = createLoopScheduler({
    targetWindow: {
      performance: { now: () => 500 },
      requestAnimationFrame(cb) {
        scheduledCb = cb;
        return 7;
      },
      cancelAnimationFrame() {
        throw new Error('PiP window already closed');
      },
    },
    onFrame: () => {
      throw new Error('should not run after stop');
    },
  });

  scheduler.start();
  assert.doesNotThrow(() => scheduler.stop());
  // Late rAF callback after stop is ignored cleanly
  assert.doesNotThrow(() => scheduledCb(516));
});

test('createLoopScheduler evaluates shouldSkipFrame before advancing lastTime so 30 FPS webcam cap on 120 Hz preserves real dt', () => {
  const tickMs = 1000 / 120; // 8.3333... ms
  const mock = makeMockWindow(1000);
  const pacer = createWebcamFramePacer();
  const accepted = [];

  const scheduler = createLoopScheduler({
    targetWindow: mock.win,
    shouldSkipFrame: (now) => !shouldPaceWebcamFrame(pacer, now, 30),
    onFrame: (now, dt) => accepted.push({ now, dt }),
  });

  scheduler.start();

  // Feed 1 second of 120 Hz ticks (120 ticks)
  let now = 1000;
  for (let i = 0; i < 120; i++) {
    now += tickMs;
    mock.flushNext(now);
  }
  scheduler.stop();

  // ~30 frames should be accepted across 1 second
  assert.ok(
    accepted.length >= 29 && accepted.length <= 31,
    `expected ~30 accepted frames, got ${accepted.length}`
  );
  // Every steady-state accepted frame (after initial frame 0) must receive ~1/30s (33.33ms),
  // NOT one monitor tick (~8.33ms).
  for (let i = 1; i < accepted.length; i++) {
    const dt = accepted[i].dt;
    assert.ok(
      Math.abs(dt - 1 / 30) < 0.002,
      `frame ${i} received dt=${dt.toFixed(5)}s instead of ~0.03333s`
    );
  }
});

test('stepExpressionTarget exponentially blends targeted keys and snaps once settled', () => {
  const manual = createDefaultParams();
  manual.ParamAngleX = 12;
  const target = {
    ParamMouthForm: 1.0,
    ParamCheek: 0.8,
    ParamEyeLOpen: undefined,
  };

  const settledEarly = stepExpressionTarget(manual, target, 1 / 60);
  assert.equal(settledEarly, false);
  assert.ok(manual.ParamMouthForm > 0 && manual.ParamMouthForm < 1);
  assert.ok(manual.ParamCheek > 0 && manual.ParamCheek < 0.8);
  // Untargeted channels remain untouched
  assert.equal(manual.ParamAngleX, 12);

  let settled = false;
  for (let i = 0; i < 60 && !settled; i++) {
    settled = stepExpressionTarget(manual, target, 1 / 60);
  }
  assert.equal(settled, true);
  assert.equal(manual.ParamMouthForm, 1.0);
  assert.equal(manual.ParamCheek, 0.8);
  assert.equal(manual.ParamAngleX, 12);
});

test('applyDemoMotionParams produces 5 Hz syllable modulation and preserves higher manual mouth opening', () => {
  const working = createDefaultParams();
  working.ParamMouthOpenY = 0.9;
  working.ParamMouthFunnel = 0.7;

  const nowMs = 1050; // tSec = 1.05 -> sin(1.05 * 0.85) > 0, sin(1.05 * 10 * pi) = 1
  applyDemoMotionParams(working, nowMs);

  const tSec = nowMs / 1000;
  assert.ok(
    Math.abs(working.ParamAngleX - (Math.sin(tSec * 0.92) * 16 + Math.sin(tSec * 0.37) * 4)) < 1e-9
  );
  assert.equal(working.ParamMouthOpenY, 0.9);
  assert.equal(working.ParamMouthFunnel, 0.7);

  // Neutral mouth picks up the 5 Hz syllable peak
  const neutral = createDefaultParams();
  applyDemoMotionParams(neutral, nowMs);
  const expectedTalkGate = Math.max(0, Math.sin(tSec * 0.85));
  assert.ok(Math.abs(neutral.ParamMouthOpenY - expectedTalkGate * 0.68) < 1e-9);
});

test('stepCursorGazeInto updates smoothers in-place and respects eyesOnly', () => {
  const working = createDefaultParams();
  const eyeSmooth = { x: 0, y: 0 };
  const headSmooth = { x: 0, y: 0 };

  stepCursorGazeInto(
    working,
    {
      cursorTarget: { x: 1, y: 0.5 },
      pointerClient: null,
      eyeAnchor: null,
      eyesOnly: true,
    },
    eyeSmooth,
    headSmooth,
    0.05
  );

  assert.ok(working.ParamEyeBallX > 0.2);
  assert.equal(working.ParamAngleX, 0);
  assert.equal(working.ParamBodyAngleX, 0);

  // With eyesOnly false, head and body follow cursor target
  stepCursorGazeInto(
    working,
    {
      cursorTarget: { x: 1, y: 0.5 },
      pointerClient: null,
      eyeAnchor: null,
      eyesOnly: false,
    },
    eyeSmooth,
    headSmooth,
    0.05
  );
  assert.ok(working.ParamAngleX > 1);
  assert.ok(working.ParamBodyAngleX > 0.5);
});

test('applySpeechMouthOverride writes viseme channels and clears fine mouth params', () => {
  const working = createDefaultParams();
  working.ParamMouthTongueOut = 0.8;
  working.ParamMouthPress = 0.6;
  working.ParamMouthShrug = 0.5;
  working.ParamMouthUpperUp = 0.4;
  working.ParamMouthLowerDown = 0.3;

  applySpeechMouthOverride(working, { open: 0.75, form: -0.2, funnel: 0.4, pucker: 0.15 });

  assert.equal(working.ParamMouthOpenY, 0.75);
  assert.equal(working.ParamMouthForm, -0.2);
  assert.equal(working.ParamMouthFunnel, 0.4);
  assert.equal(working.ParamMouthPucker, 0.15);
  assert.equal(working.ParamMouthTongueOut, 0);
  assert.equal(working.ParamMouthPress, 0);
  assert.equal(working.ParamMouthShrug, 0);
  assert.equal(working.ParamMouthUpperUp, 0);
  assert.equal(working.ParamMouthLowerDown, 0);
});

test('applyPetRemoteLiveFrame enforces 250ms TTL and mouthOnly parameter mask', () => {
  const working = createDefaultParams();
  working.ParamAngleX = 14;

  // Expired frame (> 250ms) is ignored
  const appliedExpired = applyPetRemoteLiveFrame(
    working,
    { ts: 1000, mouthOnly: false, params: { ParamAngleX: -10, ParamMouthOpenY: 0.9 } },
    1251
  );
  assert.equal(appliedExpired, false);
  assert.equal(working.ParamAngleX, 14);
  assert.equal(working.ParamMouthOpenY, 0);

  // Fresh mouthOnly frame overwrites only numeric mouth channels and leaves head angle intact
  const appliedMouth = applyPetRemoteLiveFrame(
    working,
    {
      ts: 1100,
      mouthOnly: true,
      params: {
        ParamAngleX: -20,
        ParamMouthOpenY: 0.8,
        ParamMouthPucker: 0.35,
        ParamMouthForm: undefined,
      },
    },
    1350
  );
  assert.equal(appliedMouth, true);
  assert.equal(working.ParamAngleX, 14);
  assert.equal(working.ParamMouthOpenY, 0.8);
  assert.equal(working.ParamMouthPucker, 0.35);

  // Fresh full frame overwrites non-mouth params too
  const appliedFull = applyPetRemoteLiveFrame(
    working,
    { ts: 1300, mouthOnly: false, params: { ParamAngleX: -15 } },
    1350
  );
  assert.equal(appliedFull, true);
  assert.equal(working.ParamAngleX, -15);
});

test('stepAgentDriverInto suppresses auto-blink only when driver samples and controls eyes', () => {
  const working = createDefaultParams();
  assert.equal(stepAgentDriverInto(working, null, 0.016), false);

  const idleDriver = { sample: () => false, isControllingEyes: () => true };
  assert.equal(stepAgentDriverInto(working, idleDriver, 0.016), false);

  const mouthOnlyDriver = {
    sample: (w) => {
      w.ParamMouthOpenY = 0.5;
      return true;
    },
    isControllingEyes: () => false,
  };
  assert.equal(stepAgentDriverInto(working, mouthOnlyDriver, 0.016), false);
  assert.equal(working.ParamMouthOpenY, 0.5);

  const eyeDriver = { sample: () => true, isControllingEyes: () => true };
  assert.equal(stepAgentDriverInto(working, eyeDriver, 0.016), true);
});

test('stepPluginMotionInto handles one-shot completion and looping, and applySandboxParamOverrides layers patches', () => {
  const working = createDefaultParams();
  const oneShot = {
    key: 'wave',
    keyframes: [
      { t: 0, params: { ParamArmL: 0 } },
      { t: 1, params: { ParamArmL: 1 } },
    ],
    durationSec: 1,
    loop: false,
    elapsed: 0,
  };

  assert.equal(stepPluginMotionInto(working, oneShot, 0.5), false);
  assert.ok(Math.abs(working.ParamArmL - 0.5) < 1e-6);

  assert.equal(stepPluginMotionInto(working, oneShot, 0.5), true);
  assert.ok(Math.abs(working.ParamArmL - 1.0) < 1e-6);

  const looping = { ...oneShot, loop: true, elapsed: 0.75 };
  assert.equal(stepPluginMotionInto(working, looping, 0.5), false);
  assert.ok(working.ParamArmL > 0 && working.ParamArmL < 0.5);

  const overrides = new Map([
    ['plugin-a', { ParamCheek: 0.4, ParamAngleZ: 6 }],
    ['plugin-b', { ParamAngleZ: -4 }],
  ]);
  applySandboxParamOverrides(working, overrides);
  assert.equal(working.ParamCheek, 0.4);
  assert.equal(working.ParamAngleZ, -4);
});

test('stepStudioUiSyncState throttles live params to 0.066s while immediately emitting face detection edges', () => {
  const state = { accum: 0, lastDetected: false, hadLiveTelemetry: false };
  const action = { syncLiveParams: false, telemetryAction: 'none' };
  const detectedTel = {
    active: true,
    fps: 30,
    faceDetected: true,
    confidence: 0.9,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  };

  // Immediate emit on faceDetected false -> true without triggering liveParam sync yet
  stepStudioUiSyncState(state, 0.016, detectedTel, action);
  assert.equal(action.syncLiveParams, false);
  assert.equal(action.telemetryAction, 'set');
  assert.equal(state.hadLiveTelemetry, true);
  assert.equal(state.lastDetected, true);

  // Quiet frame before 0.066s threshold emits nothing
  stepStudioUiSyncState(state, 0.016, detectedTel, action);
  assert.equal(action.syncLiveParams, false);
  assert.equal(action.telemetryAction, 'none');

  // Crossing 0.066s triggers both liveParam sync and telemetry refresh
  stepStudioUiSyncState(state, 0.04, detectedTel, action);
  assert.equal(action.syncLiveParams, true);
  assert.equal(action.telemetryAction, 'set');
  assert.equal(state.accum, 0);

  // Dropping telemetry to null emits 'clear' once, then stays 'none'
  stepStudioUiSyncState(state, 0.016, null, action);
  assert.equal(action.telemetryAction, 'clear');
  assert.equal(state.hadLiveTelemetry, false);

  stepStudioUiSyncState(state, 0.016, null, action);
  assert.equal(action.telemetryAction, 'none');
});

test('stepMobileSheetRenderOptions and fillHoloCardRenderOptions reuse scratch buffers without leaking stale optional fields', () => {
  const scratch = createDefaultRenderOptions('studio');
  const baseWithOptionals = {
    ...createDefaultRenderOptions('md3'),
    timeSec: 12.5,
    backgroundColorId: 'mint',
    backgroundImageUrl: 'blob:bg',
    zoom: 1.2,
    panX: 0.1,
    panY: 0.05,
  };
  const sheetOffset = { panY: 0, zoomAdd: 0 };

  // Closed & settled returns baseOpts directly (zero copy)
  const settled = stepMobileSheetRenderOptions(
    baseWithOptionals,
    false,
    0,
    sheetOffset,
    0.016,
    scratch
  );
  assert.equal(settled, baseWithOptionals);

  // Open sheet fills scratch with smoothed panY offset and copies optional fields including timeSec
  const openOpts = stepMobileSheetRenderOptions(
    baseWithOptionals,
    true,
    0.1,
    sheetOffset,
    0.05,
    scratch
  );
  assert.equal(openOpts, scratch);
  assert.ok(openOpts.panY > baseWithOptionals.panY);
  assert.equal(openOpts.backgroundColorId, 'mint');
  assert.equal(openOpts.timeSec, 12.5);

  // Next frame with omitted optional fields clears stale values on scratch
  const plainBase = createDefaultRenderOptions('dark');
  const openPlain = stepMobileSheetRenderOptions(plainBase, true, 0.1, sheetOffset, 0.05, scratch);
  assert.equal(openPlain, scratch);
  assert.equal(openPlain.backgroundColorId, undefined);
  assert.equal(openPlain.timeSec, undefined);
  assert.equal(openPlain.backgroundImageUrl, undefined);

  // Holo Card framing overrides background/zoom/pan in-place while preserving wireframe/head9Axis/timeSec
  const holoScratch = createDefaultRenderOptions('transparent');
  const cardOpts = fillHoloCardRenderOptions(
    { ...baseWithOptionals, showMeshWireframe: true, head9AxisEnabled: false },
    holoScratch
  );
  assert.equal(cardOpts, holoScratch);
  assert.equal(cardOpts.backgroundStyle, 'transparent');
  assert.equal(cardOpts.zoom, 0.94);
  assert.equal(cardOpts.panX, 0);
  assert.equal(cardOpts.panY, 0);
  assert.equal(cardOpts.showMeshWireframe, true);
  assert.equal(cardOpts.head9AxisEnabled, false);
  assert.equal(cardOpts.timeSec, 12.5);
});
