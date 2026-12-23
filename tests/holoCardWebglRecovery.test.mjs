import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

let vite;
let HoloCardWebGLRenderer;
const hadImageElement = 'HTMLImageElement' in globalThis;

before(async () => {
  if (!hadImageElement) globalThis.HTMLImageElement = class HTMLImageElement {};
  vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  ({ HoloCardWebGLRenderer } = await vite.ssrLoadModule('/src/engine/holoCardRenderer.ts'));
});

after(async () => {
  await vite?.close();
  if (!hadImageElement) delete globalThis.HTMLImageElement;
});

function createCanvas(gl) {
  const listeners = new Map();
  return {
    width: 0,
    height: 0,
    getContext: (kind) => (kind === 'webgl2' ? gl : null),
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
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

// A WebGL2 stand-in: objects created before a loss are stale afterwards, like a real context.
function createMockGl() {
  const state = {
    lost: false,
    generation: 0,
    nextId: 0,
    programsCreated: 0,
    framebuffersCreated: 0,
    sourceUploads: [],
    draws: [],
    boundTextures: new Map(),
    uniform1f: new Map(),
    activeUnit: 0,
    activeProgram: null,
  };
  const make = (kind) => (state.lost ? null : { kind, id: ++state.nextId, generation: state.generation });
  const overrides = {
    TEXTURE0: 0x84c0,
    isContextLost: () => state.lost,
    createShader: () => make('shader'),
    createProgram: () => {
      const p = make('program');
      if (p) state.programsCreated++;
      return p;
    },
    createBuffer: () => make('buffer'),
    createVertexArray: () => make('vao'),
    createTexture: () => make('texture'),
    createFramebuffer: () => {
      const fbo = make('fbo');
      if (fbo) state.framebuffersCreated++;
      return fbo;
    },
    uniform1f: (loc, value) => {
      if (loc && typeof loc.name === 'string') state.uniform1f.set(loc.name, value);
    },
    getShaderParameter: () => !state.lost,
    getProgramParameter: () => !state.lost,
    getUniformLocation: (program, name) => (state.lost || !program ? null : { program, name }),
    useProgram: (p) => {
      state.activeProgram = p;
    },
    activeTexture: (unit) => {
      state.activeUnit = unit - 0x84c0;
    },
    bindTexture: (_target, tex) => {
      state.boundTextures.set(state.activeUnit, tex);
    },
    texImage2D: (...args) => {
      if (args.length === 6) state.sourceUploads.push({ source: args[5], texture: state.boundTextures.get(state.activeUnit) });
    },
    drawArrays: () => {
      if (state.lost) return;
      state.draws.push({ program: state.activeProgram, textures: [...state.boundTextures.values()] });
    },
  };
  const gl = new Proxy(overrides, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 1;
      return () => undefined;
    },
  });
  return {
    gl,
    state,
    lose() {
      state.lost = true;
      state.generation++;
    },
    restore() {
      state.lost = false;
    },
  };
}

const DRAW = {
  rotXDeg: 0,
  rotYDeg: 0,
  depth: 0.5,
  contourGlow: 1,
  foilPower: 1,
  live2dCanvas: null,
  importedCharacter: null,
  useLive2dSubject: false,
};

test('HoloCardWebGLRenderer rebuilds GPU state and re-uploads card textures after a context restore', () => {
  const mock = createMockGl();
  const canvas = createCanvas(mock.gl);
  const bg = { width: 1000, height: 1400 };
  const ui = { width: 1000, height: 1400 };
  const character = { width: 800, height: 1200 };
  let renderer;
  let restoredCalls = 0;
  const uploadCardTextures = () => {
    restoredCalls++;
    renderer.setBackgroundSource(bg);
    renderer.setUiSource(ui);
  };
  renderer = new HoloCardWebGLRenderer(canvas, 1.4, uploadCardTextures);
  renderer.setBackgroundSource(bg);
  renderer.setUiSource(ui);
  renderer.draw({ ...DRAW, importedCharacter: character });
  assert.ok(mock.state.draws.length > 0, 'draws before any loss');
  assert.equal(mock.state.sourceUploads.filter((u) => u.source === character).length, 1);

  const lost = canvas.dispatchEvent('webglcontextlost');
  mock.lose();
  assert.equal(lost.defaultPrevented, true, 'preventDefault() so the browser may restore the context');
  const programsBefore = mock.state.programsCreated;

  canvas.dispatchEvent('webglcontextrestored');
  assert.equal(restoredCalls, 0, 'a restore event while the GL context is still lost changes nothing');
  assert.equal(mock.state.programsCreated, programsBefore);

  mock.restore();
  mock.state.sourceUploads.length = 0;
  mock.state.draws.length = 0;
  canvas.dispatchEvent('webglcontextrestored');
  assert.equal(restoredCalls, 1, 'the stage is asked to re-upload its card textures once');
  assert.equal(mock.state.programsCreated, programsBefore + 2, 'card and blur programs are rebuilt');
  for (const source of [bg, ui]) {
    const upload = mock.state.sourceUploads.find((u) => u.source === source);
    assert.ok(upload, 'card texture re-uploaded');
    assert.equal(upload.texture.generation, 1, 'into a texture created on the restored context');
  }

  renderer.draw({ ...DRAW, importedCharacter: character });
  assert.equal(
    mock.state.sourceUploads.filter((u) => u.source === character).length,
    1,
    'the cached subject image is uploaded again, not assumed resident',
  );
  assert.ok(mock.state.draws.length > 0, 'draws resume after restore');
  for (const draw of mock.state.draws) {
    assert.equal(draw.program.generation, 1, 'draws use the rebuilt program');
    for (const tex of draw.textures) assert.equal(tex.generation, 1, 'draws sample only restored textures');
  }

  canvas.dispatchEvent('webglcontextrestored');
  assert.equal(restoredCalls, 1, 'a duplicate restore event is ignored');

  renderer.dispose();
  assert.equal(canvas.listenerCount('webglcontextlost'), 0);
  assert.equal(canvas.listenerCount('webglcontextrestored'), 0);
});

test('HoloCardWebGLRenderer resets hasCustomStructure on restore and guards setCardAspect during context loss and disposal', () => {
  const mock = createMockGl();
  const canvas = createCanvas(mock.gl);
  const structureImg = { width: 512, height: 512 };
  const renderer = new HoloCardWebGLRenderer(canvas, 1.4);

  renderer.setStructureSource(structureImg);
  renderer.draw(DRAW);
  assert.equal(mock.state.uniform1f.get('u_hasStructure'), 1, 'custom structure is active before context loss');

  canvas.dispatchEvent('webglcontextlost');
  mock.lose();
  const fbosBeforeAspect = mock.state.framebuffersCreated;
  const heightBeforeAspect = canvas.height;
  renderer.setCardAspect(1.6);
  assert.notEqual(canvas.height, heightBeforeAspect, 'canvas backing buffer updates while context is lost');
  assert.equal(mock.state.framebuffersCreated, fbosBeforeAspect, 'bloom FBOs are not rebuilt while context is lost');

  mock.restore();
  canvas.dispatchEvent('webglcontextrestored');
  renderer.draw(DRAW);
  assert.equal(
    mock.state.uniform1f.get('u_hasStructure'),
    0,
    'hasCustomStructure resets to false after restore so blank 1x1 structureTex is not sampled'
  );

  renderer.dispose();
  const fbosAfterDispose = mock.state.framebuffersCreated;
  const heightAfterDispose = canvas.height;
  renderer.setCardAspect(1.2);
  assert.equal(canvas.height, heightAfterDispose, 'setCardAspect is a no-op after dispose');
  assert.equal(mock.state.framebuffersCreated, fbosAfterDispose, 'no FBOs created after dispose');
});
