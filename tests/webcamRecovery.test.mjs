import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import {
  hasLiveVideoTrack,
  inspectForegroundWebcamState,
  resolveStartupWebcamCommit,
  shouldEscalateAttachError,
} from '../src/hooks/webcamRecovery.ts';
import { resolvePetCameraEndedState } from '../src/bridge/petPlayback.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { createDefaultRenderOptions } from '../src/hooks/renderLoopCore.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

function makeStream(tracks) {
  return {
    getVideoTracks: () => tracks,
  };
}

function makeVideo(overrides = {}) {
  return {
    srcObject: makeStream([{ readyState: 'live', muted: false }]),
    paused: false,
    ended: false,
    play: async () => undefined,
    ...overrides,
  };
}

test('hasLiveVideoTrack handles live, muted-but-live, ended, mixed, and invalid streams', () => {
  assert.equal(hasLiveVideoTrack(null), false);
  assert.equal(hasLiveVideoTrack(undefined), false);
  assert.equal(hasLiveVideoTrack('not-a-stream'), false);
  assert.equal(hasLiveVideoTrack({}), false);
  assert.equal(hasLiveVideoTrack({ getVideoTracks: () => null }), false);
  assert.equal(hasLiveVideoTrack(makeStream([])), false);

  assert.equal(hasLiveVideoTrack(makeStream([{ readyState: 'live', muted: false }])), true);
  // Muted tracks (hardware shutter / OS interruption) stay live and can unmute without restart.
  assert.equal(hasLiveVideoTrack(makeStream([{ readyState: 'live', muted: true }])), true);
  assert.equal(
    hasLiveVideoTrack(
      makeStream([
        { readyState: 'ended', muted: false },
        { readyState: 'live', muted: false },
      ])
    ),
    true
  );
  assert.equal(
    hasLiveVideoTrack(
      makeStream([
        { readyState: 'ended', muted: false },
        { readyState: 'ended', muted: true },
      ])
    ),
    false
  );
});

test('inspectForegroundWebcamState detects dead, detached, paused, and healthy streams', () => {
  const liveVideo = makeVideo();
  const mutedLiveVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'live', muted: true }]),
    paused: false,
  });
  const mutedPausedVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'live', muted: true }]),
    paused: true,
  });
  const pausedLiveVideo = makeVideo({ paused: true });
  const endedTrackVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'ended', muted: false }]),
    paused: true,
  });
  const nullStreamVideo = makeVideo({ srcObject: null, paused: false });
  const endedElementVideo = makeVideo({ ended: true });

  // Healthy foreground live track -> ok
  assert.equal(
    inspectForegroundWebcamState({ running: true, starting: false, hidden: false, video: liveVideo }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: mutedLiveVideo,
    }),
    'ok'
  );

  // Paused live track (including muted-but-live) -> resume-video
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: pausedLiveVideo,
    }),
    'resume-video'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: mutedPausedVideo,
    }),
    'resume-video'
  );

  // All tracks ended, null stream, or video.ended -> track-ended
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: endedTrackVideo,
    }),
    'track-ended'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: nullStreamVideo,
    }),
    'track-ended'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: endedElementVideo,
    }),
    'track-ended'
  );

  // Idle, starting, hidden, unmounted video, or unattached swap target guards -> ok
  assert.equal(
    inspectForegroundWebcamState({
      running: false,
      starting: false,
      hidden: false,
      video: endedTrackVideo,
    }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: true,
      hidden: false,
      video: nullStreamVideo,
    }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: true,
      video: endedTrackVideo,
    }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: null,
    }),
    'ok'
  );
  // Video element swap (PiP open/close or mobile/HoloCard remount) has srcObject === null before attachVideo runs.
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: nullStreamVideo,
      attached: false,
    }),
    'ok'
  );
  // Already-attached element whose srcObject was silently detached IS caught as track-ended.
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: nullStreamVideo,
      attached: true,
    }),
    'track-ended'
  );
});

test('PetApp foreground dead-track recovery transitions cleanly to restartable cursor state', () => {
  const deadVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'ended' }]),
  });
  const fgState = inspectForegroundWebcamState({
    running: true,
    starting: false,
    hidden: false,
    video: deadVideo,
  });
  assert.equal(fgState, 'track-ended');

  const recovered = resolvePetCameraEndedState('webcam', 'Camera interrupted');
  assert.deepEqual(recovered, {
    webcamActive: false,
    trackingMode: 'cursor',
    error: 'Camera interrupted',
  });

  // Non-webcam modes (e.g. demo) are preserved when a backgrounded webcam dies
  const demoRecovered = resolvePetCameraEndedState('demo', 'Camera interrupted');
  assert.deepEqual(demoRecovered, {
    webcamActive: false,
    trackingMode: 'demo',
    error: 'Camera interrupted',
  });
});

test('shouldEscalateAttachError ignores stale targets, intentional stops, and live swap play rejections', () => {
  const liveVideo = makeVideo();
  const endedVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'ended' }]),
  });
  const nullStreamVideo = makeVideo({ srcObject: null });

  // Stale target from an earlier layout swap -> never tear down active camera
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: false,
      running: true,
      starting: false,
      video: endedVideo,
    }),
    false
  );

  // Intentional stopWebcam() cleared both running and starting -> no spurious error
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: false,
      starting: false,
      video: nullStreamVideo,
    }),
    false
  );

  // Transient video.play() rejection during swap on a live stream -> keep stream alive
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: true,
      starting: false,
      video: liveVideo,
    }),
    false
  );

  // Track actually died or detached while active/starting -> escalate error
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: true,
      starting: false,
      video: endedVideo,
    }),
    true
  );
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: false,
      starting: true,
      video: nullStreamVideo,
    }),
    true
  );
});

test('resolveStartupWebcamCommit preserves live stream across mid-startup PiP/layout swaps', () => {
  const liveMain = makeVideo();
  const livePip = makeVideo();
  const unattachedPip = makeVideo({ srcObject: null });
  const deadMain = makeVideo({ srcObject: makeStream([{ readyState: 'ended' }]) });
  const deadPip = makeVideo({ srcObject: makeStream([{ readyState: 'ended' }]) });

  // Normal startup with live track -> ok and attaches immediately
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: liveMain, currentTarget: liveMain }),
    { ok: true, attachedTarget: liveMain }
  );

  // Normal startup whose track died while awaiting -> fail
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: deadMain, currentTarget: deadMain }),
    { ok: false, attachedTarget: null }
  );

  // PiP toggled mid-startup before passive attachVideo ran -> keep stream alive, defer attachedTarget
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: liveMain, currentTarget: unattachedPip }),
    { ok: true, attachedTarget: null }
  );

  // Target transiently null during swap while original video is live -> keep stream alive
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: liveMain, currentTarget: null }),
    { ok: true, attachedTarget: null }
  );

  // PiP toggled mid-startup and already attached with a live track -> ok and attaches PiP target
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: unattachedPip, currentTarget: livePip }),
    { ok: true, attachedTarget: livePip }
  );

  // Both original and swap target are dead -> fail
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: deadMain, currentTarget: deadPip }),
    { ok: false, attachedTarget: null }
  );

  // Rapid PiP open -> attach moved live stream to pip (clearing startedVideo.srcObject) -> PiP close
  // (so currentTarget === startedVideo): keeps session alive with attachedTarget: null so attachVideo re-attaches.
  const detachedMain = makeVideo({ srcObject: null });
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: detachedMain,
      previouslyAttached: livePip,
    }),
    { ok: true, attachedTarget: null }
  );

  // If previouslyAttached also lacks a live track, fail cleanly.
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: detachedMain,
      previouslyAttached: deadPip,
    }),
    { ok: false, attachedTarget: null }
  );
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: deadMain,
      currentTarget: deadMain,
      previouslyAttached: deadPip,
    }),
    { ok: false, attachedTarget: null }
  );

  // Mid-attach race: attachVideo synchronously moved srcObject onto pendingAttachTarget (e.g. main2/pip)
  // while play()/landmarker is still pending, so attachedVideoRef (previouslyAttached) is still null.
  // Swapping currentTarget before attachVideo resolves keeps the live stream alive for re-attach.
  const liveSecondary = makeVideo();
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: unattachedPip,
      previouslyAttached: null,
      pendingAttachTarget: liveSecondary,
    }),
    { ok: true, attachedTarget: null }
  );
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: detachedMain,
      previouslyAttached: null,
      pendingAttachTarget: livePip,
    }),
    { ok: true, attachedTarget: null }
  );
  // If pendingAttachTarget also lacks a live track, fail cleanly.
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: unattachedPip,
      previouslyAttached: null,
      pendingAttachTarget: deadPip,
    }),
    { ok: false, attachedTarget: null }
  );
});

// ---------------------------------------------------------------------------
// GuestActorRuntime multi-actor step + WebGL context restore lifecycle
// ---------------------------------------------------------------------------

function createMockCanvas() {
  const listeners = new Map();
  let lost = false;
  let nextId = 0;
  let drawCalls = 0;
  let texUploads = 0;
  const makeObj = (kind) => (lost ? null : { kind, id: ++nextId });
  const glOverrides = {
    TEXTURE0: 0x84c0,
    isContextLost: () => lost,
    createShader: () => makeObj('shader'),
    createProgram: () => makeObj('program'),
    createBuffer: () => makeObj('buffer'),
    createVertexArray: () => makeObj('vao'),
    createTexture: () => makeObj('texture'),
    createFramebuffer: () => makeObj('fbo'),
    getShaderParameter: () => !lost,
    getProgramParameter: () => !lost,
    getUniformLocation: (program, name) => (lost || !program ? null : { name }),
    texImage2D: () => {
      if (!lost) texUploads++;
    },
    drawElements: () => {
      if (!lost) drawCalls++;
    },
    drawArrays: () => {
      if (!lost) drawCalls++;
    },
    getParameter: (pname) => (pname === 0x0d33 ? 4096 : 0),
  };
  const gl = new Proxy(glOverrides, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 1;
      return () => undefined;
    },
  });
  return {
    width: 512,
    height: 512,
    clientWidth: 512,
    clientHeight: 512,
    ownerDocument: { defaultView: globalThis },
    getContext: (kind) => (kind === 'webgl2' ? gl : null),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 512 }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      const event = {
        type,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      return event;
    },
    lose() {
      lost = true;
    },
    restore() {
      lost = false;
    },
    get drawCalls() {
      return drawCalls;
    },
    get texUploads() {
      return texUploads;
    },
    resetDrawCalls() {
      drawCalls = 0;
    },
  };
}

function makeMinimalLocalPack(id) {
  return {
    id,
    rigUrl: '',
    assetBase: '',
    avatar: { candidates: [] },
    i18n: {
      en: { name: id, subtitle: '' },
      'zh-CN': { name: id, subtitle: '' },
      'zh-TW': { name: id, subtitle: '' },
      ja: { name: id, subtitle: '' },
      ko: { name: id, subtitle: '' },
    },
    license: 'CC0-1.0',
    props: [],
    render: {},
    localSource: {
      rigJson: {
        schema: 2,
        modelName: id,
        version: '1.0.0',
        canvasWidth: 1024,
        canvasHeight: 1536,
        headPivot: [512, 480],
        neckPivot: [512, 560],
        eyeLCenter: [430, 440],
        eyeRCenter: [594, 440],
        mouthCenter: [512, 510],
        parts: [
          {
            id: 'face_base',
            name: 'Face',
            group: 'face',
            zIndex: 10,
            pivot: [512, 480],
            meshCols: 4,
            meshRows: 4,
            src: 'parts/face_base.png',
            bounds: { x: 350, y: 300, w: 320, h: 320 },
          },
        ],
      },
      assetUrls: new Map([['parts/face_base.png', 'blob:face_base']]),
    },
  };
}

let vite;
let GuestActorRuntime;
const origImage = globalThis.Image;
const origDpr = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');

before(async () => {
  globalThis.Image = class MockImage {
    width = 128;
    height = 128;
    naturalWidth = 128;
    naturalHeight = 128;
    onload = null;
    onerror = null;
    set src(_url) {
      queueMicrotask(() => this.onload?.());
    }
    decode() {
      return Promise.resolve();
    }
  };
  Object.defineProperty(globalThis, 'devicePixelRatio', { value: 1, configurable: true });
  vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  ({ GuestActorRuntime } = await vite.ssrLoadModule('/src/stage/guestRuntime.ts'));
});

after(async () => {
  await vite?.close();
  if (origImage === undefined) delete globalThis.Image;
  else globalThis.Image = origImage;
  if (origDpr) Object.defineProperty(globalThis, 'devicePixelRatio', origDpr);
  else delete globalThis.devicePixelRatio;
});

const PHYSICS_OFF = {
  enabled: false,
  hairStiffness: 1,
  hairDamping: 0.7,
  eyeJellyIntensity: 1,
  clothIntensity: 1,
  earBounce: 1,
  bustIntensity: 1,
  bustSoftness: 1,
  breathEnabled: false,
  breathSpeed: 1,
  breathAmp: 1,
  autoBlink: false,
  blinkInterval: 3.4,
  ledPulse: false,
};

test('GuestActorRuntime clears ready state on context restore and handles linked/unlinked 4-actor steps', async () => {
  const canvases = [createMockCanvas(), createMockCanvas(), createMockCanvas()];
  const restores = [0, 0, 0];
  const runtimes = canvases.map(
    (canvas, i) =>
      new GuestActorRuntime(canvas, () => {
        restores[i]++;
      })
  );

  // Before load completes, step() is a no-op and isReady() is false.
  const actors = [
    { key: 'g1', characterId: 'c1', offsetX: -0.3, offsetY: 0, scale: 0.9, linked: true, mirror: false, front: false },
    { key: 'g2', characterId: 'c2', offsetX: 0.3, offsetY: 0, scale: 0.9, linked: true, mirror: true, front: false },
    { key: 'g3', characterId: 'c3', offsetX: 0.6, offsetY: 0, scale: 0.85, linked: false, mirror: false, front: true },
  ];
  const stageView = createDefaultRenderOptions('transparent');
  const frame = { ...createDefaultParams(), ParamAngleX: 15, ParamEyeBallX: 0.5 };
  const frameSnapshot = { ...frame };

  for (let i = 0; i < runtimes.length; i++) {
    assert.equal(runtimes[i].isReady(), false);
    runtimes[i].step(0.016, frame, actors[i], stageView, PHYSICS_OFF, false, undefined, true);
    assert.equal(canvases[i].drawCalls, 0);
  }

  // Load all 3 guests (simulating a 4-actor stage alongside the main actor).
  await Promise.all(runtimes.map((rt, i) => rt.load(makeMinimalLocalPack(`c${i + 1}`))));
  for (let i = 0; i < runtimes.length; i++) {
    assert.equal(runtimes[i].isReady(), true);
  }

  // Stepping mutates nothing on the caller's live frame and renders every ready guest.
  for (let i = 0; i < runtimes.length; i++) {
    runtimes[i].step(0.016, frame, actors[i], stageView, PHYSICS_OFF, false, undefined, true);
    assert.ok(canvases[i].drawCalls > 0, `guest ${i + 1} renders after load`);
  }
  assert.deepEqual(frame, frameSnapshot, 'caller control frame is never mutated');

  // Context loss + restore on guest 2 immediately clears isReady() so step() pauses until reload.
  canvases[1].dispatchEvent('webglcontextlost');
  canvases[1].lose();
  canvases[1].restore();
  canvases[1].dispatchEvent('webglcontextrestored');
  assert.equal(restores[1], 1);
  assert.equal(runtimes[1].isReady(), false, 'isReady() resets before React flushes reload effect');

  canvases[1].resetDrawCalls();
  runtimes[1].step(0.016, frame, actors[1], stageView, PHYSICS_OFF, false, undefined, true);
  assert.equal(canvases[1].drawCalls, 0, 'step() skips rendering on empty restored context');

  // Reloading restores rendering and ready state.
  await runtimes[1].load(makeMinimalLocalPack('c2'));
  assert.equal(runtimes[1].isReady(), true);
  runtimes[1].step(0.016, frame, actors[1], stageView, PHYSICS_OFF, false, undefined, true);
  assert.ok(canvases[1].drawCalls > 0, 'guest 2 resumes rendering after reload');

  // An in-flight load() interrupted by webglcontextrestored must NOT flip isReady() to true.
  const inflightLoad = runtimes[1].load(makeMinimalLocalPack('c2'));
  canvases[1].dispatchEvent('webglcontextlost');
  canvases[1].lose();
  canvases[1].restore();
  canvases[1].dispatchEvent('webglcontextrestored');
  await inflightLoad;
  assert.equal(restores[1], 2);
  assert.equal(runtimes[1].isReady(), false, 'aborted in-flight load cannot mark restored context ready');
  canvases[1].resetDrawCalls();
  runtimes[1].step(0.016, frame, actors[1], stageView, PHYSICS_OFF, false, undefined, true);
  assert.equal(canvases[1].drawCalls, 0, 'step() remains paused after interrupted load');

  // Disposing clears isReady(), keeps it false if load() resolves after dispose, and prevents further draws.
  for (const rt of runtimes) rt.dispose();
  await runtimes[0].load(makeMinimalLocalPack('c1'));
  for (let i = 0; i < runtimes.length; i++) {
    assert.equal(runtimes[i].isReady(), false);
    canvases[i].resetDrawCalls();
    runtimes[i].step(0.016, frame, actors[i], stageView, PHYSICS_OFF, false, undefined, true);
    assert.equal(canvases[i].drawCalls, 0);
  }
});
