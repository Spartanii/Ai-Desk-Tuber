import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

let vite;
let createSarRenderer;
let createSarContextRecovery;
let createOffscreenActorRenderer;
let disposeOffscreenActorRenderer;

before(async () => {
  vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  ({
    createSarRenderer,
    createSarContextRecovery,
    createOffscreenActorRenderer,
    disposeOffscreenActorRenderer,
  } = await vite.ssrLoadModule('/src/sarCard/sarRenderer.ts'));
});

after(async () => {
  await vite?.close();
});

const SAMPLE_LOOK = {
  cardWidth: 0.66,
  aspect: 1174 / 824,
  charRect: [0.15, 0.1, 0.7, 0.8],
  glints: [[0.2, 0.3, 0.04, -0.3]],
  motif: 1,
  lighting: 3,
  edgeBase: [0.1, 0.2, 0.3],
  edgeSpec: [0.9, 0.9, 1.0],
  metalTint: [0.8, 0.85, 1.0],
  aura: [0.3, 0.6, 1.0],
  sand1: [0.2, 0.4, 0.8],
  sand2: [0.7, 0.8, 1.0],
  studio: [0.05, 0.08, 0.17],
  astro: [0.5, 0.34],
  part1: [0.4, 0.7, 1.0],
  part2: [0.9, 0.5, 0.8],
  sequins: [
    [1, 0.5, 0.5],
    [0.5, 1, 0.5],
    [0.5, 0.5, 1],
    [1, 1, 0.5],
  ],
};

const SAMPLE_FRAME = {
  time: 0.5,
  yaw: 8,
  pitch: -4,
  pull: 0.2,
  pullX: 0.1,
  pullY: -0.05,
  scale: 1,
  pattern: 0,
  material: 0,
  bgMode: 0,
  holo: 0.8,
  glass: 0.6,
  sand: 0.5,
  glint: 0.5,
  depth: 0.7,
  face: [0.2, 0.2, 0.8, 0.6],
  arm: [0.1, -0.1],
};

function createEventTargetCanvas(getContextImpl) {
  const listeners = new Map();
  const canvas = {
    width: 1000,
    height: 1400,
    ownerDocument: { defaultView: null },
    getContext: getContextImpl,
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
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event);
      }
      return event;
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return canvas;
}

function createMockWebGLContext({
  emitLostOnLoseContext = false,
  attribLocation = 0,
  failLinkCount = 0,
  loseOnPixelStore = false,
} = {}) {
  let lost = false;
  let nextProgramId = 0;
  let nextBufferId = 0;
  let nextTextureId = 0;
  let nextShaderId = 0;
  let activeProgram = null;
  let canvasRef = null;
  let remainingLinkFailures = failLinkCount;

  const stats = {
    programsCreated: 0,
    programsDeleted: 0,
    shadersDeleted: 0,
    buffersCreated: 0,
    buffersDeleted: 0,
    texturesCreated: 0,
    texturesDeleted: 0,
    texImage2DCalls: 0,
    texImage2DSourceCalls: 0,
    drawArraysCalls: 0,
    uniformCalls: 0,
    staleUniformLocations: 0,
    loseContextCalls: 0,
    boundTextureByUnit: new Map(),
  };

  let activeTexUnit = 0;

  const checkLoc = (loc) => {
    stats.uniformCalls++;
    if (!loc || !activeProgram || loc.programId !== activeProgram.id) {
      stats.staleUniformLocations++;
    }
  };

  const loseContextExt = {
    loseContext() {
      stats.loseContextCalls++;
      lost = true;
      if (emitLostOnLoseContext && canvasRef) {
        assert.equal(canvasRef.listenerCount('webglcontextlost'), 0, 'detach the loss listener before releasing GL');
        assert.equal(canvasRef.listenerCount('webglcontextrestored'), 0, 'detach the restore listener before releasing GL');
        canvasRef.dispatchEvent('webglcontextlost');
      }
    },
  };

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    TRIANGLE_STRIP: 0x0005,

    isContextLost() {
      return lost;
    },
    createShader(type) {
      if (lost) return null;
      return { id: ++nextShaderId, type };
    },
    shaderSource() {},
    compileShader() {},
    getShaderParameter() {
      return !lost;
    },
    getShaderInfoLog() {
      return '';
    },
    deleteShader() {
      stats.shadersDeleted++;
    },
    createProgram() {
      if (lost) return null;
      stats.programsCreated++;
      return { id: ++nextProgramId };
    },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() {
      if (lost) return false;
      if (remainingLinkFailures > 0) {
        remainingLinkFailures--;
        return false;
      }
      return true;
    },
    getProgramInfoLog() {
      return 'mock link failure';
    },
    useProgram(p) {
      activeProgram = p;
    },
    deleteProgram() {
      stats.programsDeleted++;
    },
    createBuffer() {
      if (lost) return null;
      stats.buffersCreated++;
      return { id: ++nextBufferId };
    },
    bindBuffer() {},
    bufferData() {},
    deleteBuffer() {
      stats.buffersDeleted++;
    },
    bindVertexArray() {},
    getAttribLocation() {
      return attribLocation;
    },
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    getUniformLocation(program, name) {
      if (lost || !program) return null;
      return { programId: program.id, name };
    },
    uniform1i(loc) {
      checkLoc(loc);
    },
    uniform1f(loc) {
      checkLoc(loc);
    },
    uniform2f(loc) {
      checkLoc(loc);
    },
    uniform3f(loc) {
      checkLoc(loc);
    },
    uniform4f(loc) {
      checkLoc(loc);
    },
    uniform4fv(loc) {
      checkLoc(loc);
    },
    uniformMatrix3fv(loc) {
      checkLoc(loc);
    },
    createTexture() {
      if (lost) return null;
      stats.texturesCreated++;
      return { id: ++nextTextureId };
    },
    activeTexture(unit) {
      activeTexUnit = unit - gl.TEXTURE0;
    },
    bindTexture(_target, texture) {
      stats.boundTextureByUnit.set(activeTexUnit, texture);
    },
    texParameteri() {},
    texImage2D(...args) {
      stats.texImage2DCalls++;
      // 6-arg overload uploads an external TexImageSource (upload()), 9-arg is 1x1 placeholder init
      if (args.length === 6) stats.texImage2DSourceCalls++;
    },
    deleteTexture() {
      stats.texturesDeleted++;
    },
    deleteFramebuffer() {},
    pixelStorei() {
      if (loseOnPixelStore) lost = true;
    },
    viewport() {},
    drawArrays() {
      stats.drawArraysCalls++;
    },
    getExtension(name) {
      return name === 'WEBGL_lose_context' ? loseContextExt : null;
    },
  };

  return {
    gl,
    stats,
    attachCanvas(c) {
      canvasRef = c;
    },
    setLost(next) {
      lost = next;
    },
    setFailLinkCount(count) {
      remainingLinkFailures = count;
    },
    getActiveProgramId() {
      return activeProgram?.id ?? null;
    },
  };
}

test('createSarRenderer recovers cleanly across webglcontextlost and webglcontextrestored', () => {
  const mock = createMockWebGLContext();
  const canvas = createEventTargetCanvas((kind) => {
    assert.equal(kind, 'webgl');
    return mock.gl;
  });
  mock.attachCanvas(canvas);

  let restoredCalls = 0;
  const renderer = createSarRenderer(canvas, SAMPLE_LOOK, {
    onContextRestored: () => {
      restoredCalls++;
    },
  });

  assert.equal(renderer.isContextLost(), false);
  assert.equal(mock.stats.programsCreated, 1);
  assert.equal(mock.stats.buffersCreated, 1);
  assert.equal(mock.stats.texturesCreated, 5);
  assert.equal(mock.stats.staleUniformLocations, 0);
  assert.equal(canvas.listenerCount('webglcontextlost'), 1);
  assert.equal(canvas.listenerCount('webglcontextrestored'), 1);

  // Spurious webglcontextrestored while context is NOT lost must be ignored (no resource leak).
  canvas.dispatchEvent('webglcontextrestored');
  assert.equal(restoredCalls, 0);
  assert.equal(mock.stats.programsCreated, 1);
  assert.equal(mock.stats.texturesCreated, 5);

  renderer.upload('u_bg', {});
  renderer.draw(SAMPLE_FRAME);
  assert.equal(mock.stats.texImage2DSourceCalls, 1);
  assert.equal(mock.stats.drawArraysCalls, 1);

  // Zero-sized canvas draw safely no-ops.
  canvas.width = 0;
  renderer.draw(SAMPLE_FRAME);
  assert.equal(mock.stats.drawArraysCalls, 1);
  canvas.width = 1000;

  // Simulate GPU context loss.
  mock.setLost(true);
  const lostEv = canvas.dispatchEvent('webglcontextlost');
  assert.equal(lostEv.defaultPrevented, true, 'webglcontextlost must call preventDefault() so restoration can occur');
  assert.equal(renderer.isContextLost(), true);

  // Calls while lost must be guarded no-ops.
  const uploadsBefore = mock.stats.texImage2DSourceCalls;
  const drawsBefore = mock.stats.drawArraysCalls;
  const uniformsBefore = mock.stats.uniformCalls;
  renderer.upload('u_bg', {});
  renderer.draw(SAMPLE_FRAME);
  assert.equal(mock.stats.texImage2DSourceCalls, uploadsBefore);
  assert.equal(mock.stats.drawArraysCalls, drawsBefore);
  assert.equal(mock.stats.uniformCalls, uniformsBefore);

  // Spurious restore while gl.isContextLost() is still true must be ignored.
  canvas.dispatchEvent('webglcontextrestored');
  assert.equal(restoredCalls, 0);
  assert.equal(renderer.isContextLost(), true);

  // Failed initGl during restore keeps contextLost = true, cleans up partial program, and allows a later retry.
  mock.setLost(false);
  mock.setFailLinkCount(1);
  const prevError = console.error;
  console.error = () => {};
  try {
    canvas.dispatchEvent('webglcontextrestored');
  } finally {
    console.error = prevError;
  }
  assert.equal(restoredCalls, 0);
  assert.equal(renderer.isContextLost(), true);
  assert.equal(mock.stats.programsDeleted, 1, 'failed restore must delete its partial program');

  // Subsequent valid restore succeeds and rebuilds program, VBO, textures, and uniform locations.
  canvas.dispatchEvent('webglcontextrestored');
  assert.equal(restoredCalls, 1);
  assert.equal(renderer.isContextLost(), false);
  assert.equal(mock.stats.programsCreated, 3);
  assert.equal(mock.stats.buffersCreated, 2);
  assert.equal(mock.stats.texturesCreated, 10);
  assert.equal(mock.getActiveProgramId(), 3);

  renderer.upload('u_bg', {});
  renderer.draw(SAMPLE_FRAME);
  assert.equal(mock.stats.texImage2DSourceCalls, uploadsBefore + 1);
  assert.equal(mock.stats.drawArraysCalls, drawsBefore + 1);
  assert.equal(mock.stats.staleUniformLocations, 0, 'restored renderer must not use stale uniform locations');

  renderer.dispose();
});

test('createSarRenderer cleans up partial GL objects and releases context on initial initGl failure', () => {
  // Missing a_pos attribute (-1)
  const attrMock = createMockWebGLContext({ attribLocation: -1 });
  const attrCanvas = createEventTargetCanvas(() => attrMock.gl);
  assert.throws(() => createSarRenderer(attrCanvas, SAMPLE_LOOK), /a_pos attribute unavailable/);
  assert.equal(attrMock.stats.programsDeleted, 1);
  assert.equal(attrMock.stats.buffersDeleted, 1);
  assert.equal(attrMock.stats.loseContextCalls, 1, 'failed initial init must release the WebGL1 context');
  assert.equal(attrCanvas.listenerCount('webglcontextlost'), 0);
  assert.equal(attrCanvas.listenerCount('webglcontextrestored'), 0);

  // Context lost right at end of initial initGl
  const lostMidInitMock = createMockWebGLContext({ loseOnPixelStore: true });
  const lostMidInitCanvas = createEventTargetCanvas(() => lostMidInitMock.gl);
  assert.throws(() => createSarRenderer(lostMidInitCanvas, SAMPLE_LOOK), /context lost during initialization/i);
  assert.equal(lostMidInitMock.stats.loseContextCalls, 0, 'must not call loseContext if already lost');
  assert.equal(lostMidInitCanvas.listenerCount('webglcontextlost'), 0);
});

test('createSarRenderer.dispose removes listeners before losing context and guards lost/double disposal', () => {
  // Active context disposal
  const mock = createMockWebGLContext({ emitLostOnLoseContext: true });
  const canvas = createEventTargetCanvas(() => mock.gl);
  mock.attachCanvas(canvas);

  let restoredCalls = 0;
  const renderer = createSarRenderer(canvas, SAMPLE_LOOK, {
    onContextRestored: () => {
      restoredCalls++;
    },
  });

  renderer.dispose();
  assert.equal(canvas.listenerCount('webglcontextlost'), 0);
  assert.equal(canvas.listenerCount('webglcontextrestored'), 0);
  assert.equal(mock.stats.texturesDeleted, 5);
  assert.equal(mock.stats.buffersDeleted, 1);
  assert.equal(mock.stats.programsDeleted, 1);
  assert.equal(mock.stats.loseContextCalls, 1);
  assert.equal(renderer.isContextLost(), true);

  // Double dispose & post-dispose events/calls are no-ops.
  renderer.dispose();
  mock.setLost(false);
  canvas.dispatchEvent('webglcontextrestored');
  renderer.upload('u_bg', {});
  renderer.draw(SAMPLE_FRAME);
  assert.equal(mock.stats.loseContextCalls, 1);
  assert.equal(restoredCalls, 0);
  assert.equal(mock.stats.drawArraysCalls, 0);

  // Disposal while already context-lost must skip GL deletes and loseContext().
  const lostMock = createMockWebGLContext();
  const lostCanvas = createEventTargetCanvas(() => lostMock.gl);
  lostMock.attachCanvas(lostCanvas);
  const lostRenderer = createSarRenderer(lostCanvas, SAMPLE_LOOK);
  lostMock.setLost(true);
  lostCanvas.dispatchEvent('webglcontextlost');
  lostRenderer.dispose();
  assert.equal(lostCanvas.listenerCount('webglcontextlost'), 0);
  assert.equal(lostCanvas.listenerCount('webglcontextrestored'), 0);
  assert.equal(lostMock.stats.texturesDeleted, 0);
  assert.equal(lostMock.stats.buffersDeleted, 0);
  assert.equal(lostMock.stats.programsDeleted, 0);
  assert.equal(lostMock.stats.loseContextCalls, 0);
});

test('display renderer releases the restored context when closed immediately after a link failure', (t) => {
  const mock = createMockWebGLContext();
  const canvas = createEventTargetCanvas(() => mock.gl);
  const renderer = createSarRenderer(canvas, SAMPLE_LOOK);
  mock.setLost(true);
  canvas.dispatchEvent('webglcontextlost');
  mock.setLost(false);
  mock.setFailLinkCount(1);
  const error = t.mock.method(console, 'error', () => {});
  canvas.dispatchEvent('webglcontextrestored');
  assert.match(error.mock.calls[0].arguments[0].message, /mock link failure/);
  assert.equal(mock.gl.isContextLost(), false);

  renderer.dispose();
  renderer.dispose();
  assert.equal(mock.stats.loseContextCalls, 1);
  assert.equal(mock.gl.isContextLost(), true);
});

test('offscreen actor helpers delegate WebGL2 release to banana-live2d-player@0.11.0+ on dispose and init failure', () => {
  // 1. Disposing null renderer is a safe no-op.
  assert.doesNotThrow(() => disposeOffscreenActorRenderer(null));

  // 2. Passes releaseContextOnInitFailure + onContextRestored on init and { releaseContext: true } on dispose.
  const modernMock = createMockWebGLContext();
  const modernCanvas = createEventTargetCanvas((kind) => {
    assert.equal(kind, 'webgl2');
    return modernMock.gl;
  });
  let receivedInitOpts;
  let receivedDisposeOpts;
  class ModernPlayer {
    constructor(canvas, opts) {
      receivedInitOpts = opts;
      this.gl = canvas.getContext('webgl2');
    }
    dispose(opts) {
      receivedDisposeOpts = opts;
      if (opts?.releaseContext && !this.gl.isContextLost()) {
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
  }
  const onRestored = () => {};
  const modernActor = createOffscreenActorRenderer(ModernPlayer, modernCanvas, onRestored);
  assert.equal(receivedInitOpts.releaseContextOnInitFailure, true);
  assert.equal(receivedInitOpts.onContextRestored, onRestored);

  disposeOffscreenActorRenderer(modernActor);
  assert.deepEqual(receivedDisposeOpts, { releaseContext: true });
  assert.equal(modernMock.stats.loseContextCalls, 1);
  assert.equal(modernMock.gl.isContextLost(), true);

  // Repeated dispose must not double-release an already-lost context.
  disposeOffscreenActorRenderer(modernActor);
  assert.equal(modernMock.stats.loseContextCalls, 1);

  // 3. Constructor init failure propagates while passing releaseContextOnInitFailure: true.
  const failModernMock = createMockWebGLContext();
  const failModernCanvas = createEventTargetCanvas(() => failModernMock.gl);
  class FailingModernPlayer {
    constructor(canvas, opts) {
      const gl = canvas.getContext('webgl2');
      if (opts?.releaseContextOnInitFailure) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
      throw new Error('shader link failed');
    }
    dispose() {}
  }
  assert.throws(
    () => createOffscreenActorRenderer(FailingModernPlayer, failModernCanvas, onRestored),
    /shader link failed/
  );
  assert.equal(failModernMock.stats.loseContextCalls, 1);
  assert.equal(failModernMock.gl.isContextLost(), true);
});

test('createSarContextRecovery forces static-character re-upload, deduplicates actor reloads, and aborts cleanly on dispose', async () => {
  let busy = false;
  let redrawCount = 0;
  const errors = [];
  const uploads = [];
  const fakeLayers = { bg: { id: 'bg' }, fg: { id: 'fg' }, spec: { id: 'spec' } };
  let displayLost = false;
  const fakeSar = {
    isContextLost: () => displayLost,
    upload: (name, src) => uploads.push([name, src]),
    draw: () => {},
    dispose: () => {},
  };

  const recovery = createSarContextRecovery({
    isBusy: () => busy,
    redraw: () => {
      redrawCount++;
      // Simulate SarCardStage.frame() with a static custom character (art.fresh === false)
      if (!fakeSar.isContextLost() && recovery.shouldUploadChar(false)) {
        fakeSar.upload('u_mid', { id: 'static-char' });
        fakeSar.upload('u_map', { id: 'static-map' });
        recovery.markCharUploaded();
      }
    },
    onError: (err) => errors.push(err),
  });

  // Before any restore, static custom character (fresh=false) does not re-upload.
  assert.equal(recovery.shouldUploadChar(false), false);
  assert.equal(recovery.shouldUploadChar(true), true);

  // 1. Display restore re-uploads bg/fg/spec and forces static character u_mid/u_map re-upload + redraw.
  recovery.handleDisplayRestored(fakeSar, fakeLayers);
  assert.equal(redrawCount, 1);
  assert.deepEqual(
    uploads.map(([name]) => name),
    ['u_bg', 'u_fg', 'u_spec', 'u_mid', 'u_map']
  );
  assert.equal(recovery.shouldUploadChar(false), false, 'markCharUploaded clears forced upload after active frame');

  // 2. Display restore while busy uploads bg/fg/spec and keeps forced upload pending without drawing immediately.
  uploads.length = 0;
  busy = true;
  recovery.handleDisplayRestored(fakeSar, fakeLayers);
  assert.equal(redrawCount, 1);
  assert.deepEqual(
    uploads.map(([name]) => name),
    ['u_bg', 'u_fg', 'u_spec']
  );
  assert.equal(recovery.shouldUploadChar(false), true, 'static char upload must stay pending until busy clears');
  recovery.markCharUploaded();
  busy = false;

  // 3. Concurrent actor restores abort the superseded reload so only the latest triggers a redraw.
  const signals = [];
  const resolvers = [];
  const makeDeferredReload = (signal) => {
    signals.push(signal);
    return new Promise((resolve) => resolvers.push(resolve));
  };
  recovery.handleActorRestored(makeDeferredReload);
  recovery.handleActorRestored(makeDeferredReload);
  assert.equal(signals[0].aborted, true, 'earlier actor reload must be aborted when a newer restore arrives');
  assert.equal(signals[1].aborted, false);

  // Resolve superseded first reload -> must NOT trigger redraw or set forceCharUpload.
  resolvers[0]();
  await Promise.resolve();
  assert.equal(redrawCount, 1);
  assert.equal(recovery.shouldUploadChar(false), false);

  // Resolve latest second reload -> triggers redraw and re-uploads character textures.
  uploads.length = 0;
  resolvers[1]();
  await Promise.resolve();
  assert.equal(redrawCount, 2);
  assert.deepEqual(
    uploads.map(([name]) => name),
    ['u_mid', 'u_map']
  );

  // 4. Actor restore error is forwarded to onError when active.
  recovery.handleActorRestored(() => Promise.reject(new Error('network blip')));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /network blip/);

  // 5. Actor restore while display is lost keeps forceCharUpload pending until display recovers.
  displayLost = true;
  recovery.handleActorRestored(() => Promise.resolve());
  await Promise.resolve();
  assert.equal(recovery.shouldUploadChar(false), true);
  displayLost = false;

  // 6. Dispose aborts in-flight reload and suppresses late resolution/rejection and further restores.
  let lateSignal;
  let rejectLate;
  recovery.handleActorRestored((signal) => {
    lateSignal = signal;
    return new Promise((_resolve, reject) => {
      rejectLate = reject;
    });
  });
  recovery.dispose();
  assert.equal(lateSignal.aborted, true);
  rejectLate(new Error('late failure after unmount'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(errors.length, 1, 'disposed recovery must ignore late reload errors');

  const redrawsBefore = redrawCount;
  recovery.handleDisplayRestored(fakeSar, fakeLayers);
  assert.equal(redrawCount, redrawsBefore);
});

test('SarCardStage wires dual-canvas context recovery, error-path disposal, and offscreen actor release', () => {
  const stageSrc = fs.readFileSync(path.join(WORKSPACE, 'src/sarCard/SarCardStage.tsx'), 'utf8');
  assert.match(stageSrc, /createSarContextRecovery\(/);
  assert.match(stageSrc, /createOffscreenActorRenderer\(Live2DWebGLRenderer,\s*actor,/);
  assert.match(stageSrc, /recovery\.handleActorRestored\(/);
  assert.match(stageSrc, /createSarRenderer\([\s\S]*?onContextRestored:[\s\S]*?recovery\.handleDisplayRestored\(/);
  assert.match(stageSrc, /sar\.isContextLost\(\)/);
  assert.match(stageSrc, /recovery\.shouldUploadChar\(art\.fresh\)/);
  assert.match(stageSrc, /recovery\?\.markCharUploaded\(\)/);
  assert.match(stageSrc, /buildEffectCoverConfig\(DEFAULTS,\s*e\)/);
  // Both init failure (.catch) and unmount cleanup must release the offscreen actor WebGL2 context.
  const releaseCalls = stageSrc.match(/disposeOffscreenActorRenderer\(renderer\)/g) ?? [];
  assert.equal(releaseCalls.length, 2, 'both init failure catch and unmount cleanup must release actor WebGL2 context');
  assert.match(stageSrc, /actor\.width\s*=\s*0;\s*\n\s*actor\.height\s*=\s*0;/);
  assert.match(stageSrc, /canvas\.width\s*=\s*0;\s*\n\s*canvas\.height\s*=\s*0;/);
});
