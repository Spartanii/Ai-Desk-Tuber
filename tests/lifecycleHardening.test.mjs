import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

function makeMockCanvas(options = {}) {
  const listeners = new Map();
  let lost = false;
  let nextId = 0;
  let drawCalls = 0;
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
      options.onTexUpload?.();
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
    resetDrawCalls() {
      drawCalls = 0;
    },
  };
}

function makeLocalPack(id, onRevoke, sourceId = `src-${id}`) {
  return {
    schema: 1,
    id,
    order: 999,
    accent: '#4f8cff',
    assetBase: '',
    rigUrl: '',
    avatar: { candidates: [], badgeStyle: 'portrait' },
    render: {},
    props: [],
    license: 'CC0-1.0',
    i18n: {
      'zh-CN': { name: id, studioTitle: id, tagline: '', featureHint: '', keywords: '' },
      en: { name: id, studioTitle: id, tagline: '', featureHint: '', keywords: '' },
    },
    localSource: {
      sourceId,
      label: id,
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
      assetUrls: new Map([['parts/face_base.png', `blob:${sourceId}/face_base`]]),
      revoke: onRevoke,
    },
  };
}

let vite;
let registry;
let GuestActorRuntime;
let isRendererManifestActive;
let isRendererPackActive;
let createDefaultParams;
let createDefaultRenderOptions;
let onImageLoadHook = null;
const origImage = globalThis.Image;
const origDpr = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');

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

before(async () => {
  globalThis.Image = class MockImage {
    width = 128;
    height = 128;
    naturalWidth = 128;
    naturalHeight = 128;
    onload = null;
    onerror = null;
    set src(_url) {
      queueMicrotask(() => {
        onImageLoadHook?.();
        this.onload?.();
      });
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
  registry = await vite.ssrLoadModule('/src/characters/registry.ts');
  ({ GuestActorRuntime, isRendererManifestActive, isRendererPackActive } =
    await vite.ssrLoadModule('/src/stage/guestRuntime.ts'));
  ({ createDefaultParams } = await vite.ssrLoadModule('/src/types/live2d.ts'));
  ({ createDefaultRenderOptions } = await vite.ssrLoadModule('/src/hooks/renderLoopCore.ts'));
});

after(async () => {
  onImageLoadHook = null;
  await vite?.close();
  if (origImage === undefined) delete globalThis.Image;
  else globalThis.Image = origImage;
  if (origDpr) Object.defineProperty(globalThis, 'devicePixelRatio', origDpr);
  else delete globalThis.devicePixelRatio;
});

test('registerRemoteCharacterPacks revokes local blob URLs on built-in collision and overwrite', () => {
  const builtinId = registry.CHARACTER_PACKS[0].id;
  let builtinCollisionRevokes = 0;
  const collidingPack = makeLocalPack(builtinId, () => {
    builtinCollisionRevokes++;
  }, 'colliding');

  registry.registerRemoteCharacterPacks([collidingPack]);
  assert.equal(builtinCollisionRevokes, 1, 'skipped local pack colliding with built-in is revoked');
  assert.equal(registry.findCharacterPack(builtinId), registry.CHARACTER_PACKS[0]);

  const id = 'test-local-lifecycle-overwrite';
  let firstRevokes = 0;
  let secondRevokes = 0;
  const first = makeLocalPack(id, () => {
    firstRevokes++;
  }, 'first');
  const second = makeLocalPack(id, () => {
    secondRevokes++;
  }, 'second');

  try {
    registry.registerRemoteCharacterPacks([first]);
    assert.equal(firstRevokes, 0);
    assert.equal(registry.findCharacterPack(id), first);

    // Re-registering the exact same instance must NOT revoke its own blob URLs.
    registry.registerRemoteCharacterPacks([first]);
    assert.equal(firstRevokes, 0);

    // Replacing with a distinct pack & localSource MUST revoke the displaced entry.
    registry.registerRemoteCharacterPacks([second]);
    assert.equal(firstRevokes, 1, 'overwritten local pack is revoked');
    assert.equal(secondRevokes, 0, 'replacement local pack stays live');
    assert.equal(registry.findCharacterPack(id), second);
  } finally {
    registry.unregisterLocalCharacterPack(id);
  }
  assert.equal(secondRevokes, 1, 'unregisterLocalCharacterPack revokes active pack');
});

test('deduplicateLocalCharacterPacks avoids live registry and intra-batch ID collisions', () => {
  const builtinId = registry.CHARACTER_PACKS[0].id;
  const takenLocalId = `local:${builtinId}`;
  const seeded = makeLocalPack(takenLocalId, () => {}, 'seeded');
  const freshId = 'test-fresh-dedup-id';

  try {
    registry.registerRemoteCharacterPacks([seeded]);

    const pBuiltin = makeLocalPack(builtinId, () => {}, 'b1');
    const pFresh1 = makeLocalPack(freshId, () => {}, 'f1');
    const pFresh2 = makeLocalPack(freshId, () => {}, 'f2');
    const deduped = registry.deduplicateLocalCharacterPacks([pBuiltin, pFresh1, pFresh2]);

    assert.equal(deduped[0].id, `local:${builtinId}-2`);
    assert.equal(deduped[1], pFresh1, 'non-colliding pack keeps reference identity');
    assert.equal(deduped[2].id, `local:${freshId}`);
    assert.equal(deduped[0].localSource, pBuiltin.localSource);
    assert.equal(deduped[2].localSource, pFresh2.localSource);
  } finally {
    registry.unregisterLocalCharacterPack(takenLocalId);
  }
});

test('GuestActorRuntime keeps ready=false when context is lost mid-load before restore', async () => {
  const canvas = makeMockCanvas();
  const runtime = new GuestActorRuntime(canvas, () => {});
  const pack = makeLocalPack('guest-ctx-lost', () => {}, 'g-ctx');

  // Lose context while image loads, without firing webglcontextrestored yet so loadSeq stays equal.
  onImageLoadHook = () => {
    onImageLoadHook = null;
    canvas.dispatchEvent('webglcontextlost');
    canvas.lose();
  };

  try {
    await runtime.load(pack);
    assert.equal(runtime.isReady(), false, 'empty renderer manifest must never be marked ready');
    canvas.resetDrawCalls();
    runtime.step(
      0.016,
      createDefaultParams(),
      { key: 'g1', characterId: pack.id, offsetX: 0, offsetY: 0, scale: 1, linked: true, mirror: false, front: false },
      createDefaultRenderOptions('transparent'),
      PHYSICS_OFF,
      false,
      undefined,
      false
    );
    assert.equal(canvas.drawCalls, 0);
  } finally {
    onImageLoadHook = null;
    runtime.dispose();
  }
});

test('GuestActorRuntime loadSeq invalidates stale loads on context restore, supersede, and dispose', async () => {
  const canvas = makeMockCanvas();
  const runtime = new GuestActorRuntime(canvas, () => {});
  const pack = makeLocalPack('guest-seq', () => {}, 'g-seq');

  try {
    const seq1 = runtime.getLoadSeq() + 1;
    const p1 = runtime.load(pack);
    assert.equal(runtime.isLoadCurrent(seq1), true);

    // Context restore bumps loadSeq synchronously before React cleanup runs.
    canvas.dispatchEvent('webglcontextlost');
    canvas.lose();
    canvas.restore();
    canvas.dispatchEvent('webglcontextrestored');
    assert.equal(runtime.isLoadCurrent(seq1), false);
    await p1;

    // Superseding load invalidates previous expected sequence.
    const seq2 = runtime.getLoadSeq() + 1;
    const p2 = runtime.load(pack);
    const seq3 = runtime.getLoadSeq() + 1;
    const p3 = runtime.load(pack);
    assert.equal(runtime.isLoadCurrent(seq2), false);
    assert.equal(runtime.isLoadCurrent(seq3), true);
    await Promise.all([p2, p3]);
    assert.equal(runtime.isReady(), true);

    // Dispose invalidates current sequence.
    runtime.dispose();
    assert.equal(runtime.isLoadCurrent(seq3), false);
  } finally {
    runtime.dispose();
  }
});

test('OBS monotonic reset sequence never repeats or moves backward', () => {
  const nextSeq = (prev, now) => Math.max(prev + 1, now);
  let seq = 0;

  seq = nextSeq(seq, 1_700_000_000_000);
  assert.equal(seq, 1_700_000_000_000);

  // Same-millisecond burst still strictly advances.
  const sameMs = nextSeq(seq, 1_700_000_000_000);
  assert.equal(sameMs, 1_700_000_000_001);
  seq = sameMs;

  // Backward NTP clock skew still strictly advances.
  const skewed = nextSeq(seq, 1_699_999_990_000);
  assert.equal(skewed, 1_700_000_000_002);
  seq = skewed;

  // Normal forward clock jump adopts wall clock time.
  const jumped = nextSeq(seq, 1_700_000_005_000);
  assert.equal(jumped, 1_700_000_005_000);
});

test('isRendererManifestActive and isRendererPackActive reject stale manifest with cleared parts', () => {
  const manifest = { packId: 'pack-a', parts: [{ id: 'face_base' }] };
  const otherManifest = { packId: 'pack-a', parts: [{ id: 'face_base' }] };
  const emptyManifest = { packId: 'pack-empty', parts: [] };

  const healthyRenderer = {
    getManifest: () => manifest,
    getPartBasePositions: (id) => (id === 'face_base' ? new Float32Array(8) : null),
  };
  assert.equal(isRendererManifestActive(healthyRenderer, manifest), true);
  assert.equal(isRendererManifestActive(healthyRenderer, otherManifest), false);
  assert.equal(isRendererPackActive(healthyRenderer, 'pack-a'), true);
  assert.equal(isRendererPackActive(healthyRenderer, 'pack-b'), false);

  // Simulates context loss where getManifest() still returns the old object but partMap was cleared.
  const lostWithStaleManifest = {
    getManifest: () => manifest,
    getPartBasePositions: () => null,
  };
  assert.equal(isRendererManifestActive(lostWithStaleManifest, manifest), false);
  assert.equal(isRendererPackActive(lostWithStaleManifest, 'pack-a'), false);

  // Zero-part manifest only requires reference/packId match.
  const emptyRenderer = {
    getManifest: () => emptyManifest,
    getPartBasePositions: () => null,
  };
  assert.equal(isRendererManifestActive(emptyRenderer, emptyManifest), true);
  assert.equal(isRendererPackActive(emptyRenderer, 'pack-empty'), true);
});

test('GuestActorRuntime stays not-ready when context is lost on an already-loaded renderer', async () => {
  const canvas = makeMockCanvas();
  const runtime = new GuestActorRuntime(canvas, () => {});
  const pack = makeLocalPack('guest-already-loaded-loss', () => {}, 'g-loaded-loss');

  try {
    // First load succeeds so renderer.getManifest() holds a loaded manifest reference.
    await runtime.load(pack);
    assert.equal(runtime.isReady(), true);

    // Lose context without firing webglcontextrestored, then retry load() with the same pack.
    canvas.dispatchEvent('webglcontextlost');
    canvas.lose();
    await runtime.load(pack);
    assert.equal(
      runtime.isReady(),
      false,
      'retried load on context-lost renderer must not mark stale manifest ready'
    );
  } finally {
    runtime.dispose();
  }
});

test('GuestActorRuntime invalidates and aborts in-flight load on webglcontextlost and removes listener on dispose', async () => {
  const baseCanvas = makeMockCanvas();
  const added = [];
  const removed = [];
  const canvas = {
    ...baseCanvas,
    addEventListener(type, fn) {
      added.push({ type, fn });
      baseCanvas.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      removed.push({ type, fn });
      baseCanvas.removeEventListener(type, fn);
    },
    dispatchEvent(type) {
      return baseCanvas.dispatchEvent(type);
    },
  };

  const runtime = new GuestActorRuntime(canvas, () => {});
  const pack = makeLocalPack('guest-abort-on-lost', () => {}, 'g-abort-lost');
  const lostListener = added.find((e) => e.type === 'webglcontextlost')?.fn;
  assert.equal(typeof lostListener, 'function', 'registers webglcontextlost listener on guest canvas');

  const origAbort = AbortController.prototype.abort;
  let abortCalls = 0;
  AbortController.prototype.abort = function abort(...args) {
    abortCalls++;
    return origAbort.apply(this, args);
  };

  try {
    const seq = runtime.getLoadSeq() + 1;
    const inflight = runtime.load(pack);
    assert.equal(runtime.isLoadCurrent(seq), true);

    // Fire webglcontextlost BEFORE webglcontextrestored ever runs.
    canvas.dispatchEvent('webglcontextlost');
    assert.equal(runtime.isLoadCurrent(seq), false, 'webglcontextlost immediately invalidates loadSeq');
    assert.equal(abortCalls, 1, 'webglcontextlost aborts the in-flight load controller');
    assert.equal(runtime.isReady(), false);

    await inflight;
    assert.equal(runtime.isReady(), false);

    const seqAfterDispose = (() => {
      runtime.dispose();
      return runtime.getLoadSeq();
    })();
    assert.ok(
      removed.some((e) => e.type === 'webglcontextlost' && e.fn === lostListener),
      'dispose() removes the webglcontextlost listener'
    );
    canvas.dispatchEvent('webglcontextlost');
    assert.equal(runtime.getLoadSeq(), seqAfterDispose, 'disposed runtime ignores subsequent webglcontextlost');
  } finally {
    AbortController.prototype.abort = origAbort;
    runtime.dispose();
  }
});
