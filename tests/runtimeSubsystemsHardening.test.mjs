import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { createServer } from 'vite';

import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { createServerContentProcessor } from '../scripts/agent-gemini-live.mjs';
import { createObsBridgeCore } from '../server/obsBridgeCore.ts';
import {
  clearObsReceivedAccessoryCache,
  restoreAccessoriesFromObsSync,
} from '../src/bridge/obsBridgeClient.ts';
import { openMiniStageWindow } from '../src/bridge/miniStagePip.ts';
import { applyPetRemoteLiveFrame } from '../src/bridge/petPlayback.ts';
import { createLiveParamStore } from '../src/engine/liveParamStore.ts';
import { validateMedia } from '../src/hooks/validateMedia.ts';
import {
  accessoryPartId,
  generateLocalAccessoryKey,
} from '../src/accessories/userAccessories.ts';
import { loadLocalAvatarPacks } from '../src/packages/localAvatarsFolder.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

async function withViteSsr(fn) {
  const vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await fn(vite);
  } finally {
    await vite.close();
  }
}
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';

class MockWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
  }
  addEventListener(type, listener) {
    this.on(type, listener);
  }
  removeEventListener(type, listener) {
    this.off(type, listener);
  }
  send(raw) {
    this.sent.push(JSON.parse(String(raw)));
  }
  close() {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit('close');
  }
}

class MockObsWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
  }
  send(data) {
    this.sent.push(JSON.parse(String(data)));
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

function makeObsSnapshot(characterId) {
  return {
    characterId,
    packageRepos: [],
    activeExpressionId: 'default',
    partStates: {},
    physicsConfig: { enabled: true, hairElasticity: 1, bodySway: 1, eyeBlinkAuto: true },
    view: { zoom: 1, panX: 0, panY: 0 },
  };
}

function createAgentDriver(wsHolder) {
  const prevWs = globalThis.WebSocket;
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      wsHolder.push(this);
    }
  };
  const engine = new AgentDriverEngine({
    role: 'studio',
    getCanvas: () => null,
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'demo',
      characters: ['demo'],
      expressions: ['default'],
      props: [],
      paused: false,
    }),
  });
  return {
    engine,
    restore: () => {
      engine.dispose();
      globalThis.WebSocket = prevWs;
    },
  };
}

test('AgentDriver emits active clip id on mode=interrupt and emits interrupted for dropped queue entries', async () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'clip-A',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });
    await new Promise((r) => setTimeout(r, 0));

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'clip-Q1',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'clip-B',
        mode: 'interrupt',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });
    await new Promise((r) => setTimeout(r, 0));

    const interruptedIds = ws.sent
      .filter((m) => m.type === 'event' && m.event === 'interrupted')
      .map((m) => m.requestId);
    assert.deepEqual(interruptedIds, ['clip-A', 'clip-Q1']);
  } finally {
    restore();
  }
});

test('AgentDriver stale WebSocket close does not schedule reconnect', () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  const origSetTimeout = globalThis.setTimeout;
  const scheduled = [];
  globalThis.setTimeout = (fn, ms) => {
    scheduled.push(ms);
    return origSetTimeout(() => {}, 100000);
  };
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws1 = sockets[0];
    ws1.readyState = MockWebSocket.CLOSING;

    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws2 = sockets[1];
    assert.ok(ws2 && ws2 !== ws1);

    ws1.emit('close');
    assert.equal(scheduled.length, 0);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    restore();
  }
});

test('AgentDriver emits interrupted when playback queue overflows', async () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'active-0',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });
    await new Promise((r) => setTimeout(r, 0));

    for (let i = 1; i <= 65; i++) {
      ws.emit('message', {
        data: JSON.stringify({
          type: 'perform',
          requestId: `q-${i}`,
          mode: 'queue',
          allowAudio: true,
          allowRecord: false,
          payload: { durationSec: 10 },
        }),
      });
    }

    const overflowInterrupted = ws.sent
      .filter((m) => m.type === 'event' && m.event === 'interrupted')
      .map((m) => m.requestId);
    assert.deepEqual(overflowInterrupted, ['q-1']);
  } finally {
    restore();
  }
});

test('Gemini Live content processor bounds PCM and transcript buffers', async () => {
  let performed = null;
  let finished = 0;
  const warnings = [];
  const processor = createServerContentProcessor({
    maxPcmBytes: 10,
    maxTranscriptChars: 8,
    log: (msg) => warnings.push(msg),
    onFinishTurn: () => {
      finished += 1;
    },
    sendBridge: async (_method, pathname, body) => {
      if (pathname === '/api/agent/perform') performed = body;
      return { ok: true, status: 200, data: {} };
    },
  });

  await processor.handleServerContent({
    modelTurn: {
      parts: [{ inlineData: { data: Buffer.alloc(16, 1).toString('base64') } }],
    },
    outputTranscription: { text: '1234567890abcdef' },
    turnComplete: true,
  });

  assert.equal(finished, 1);
  assert.ok(performed);
  assert.equal(performed.speech.text, '12345678');
  const wavBuf = Buffer.from(performed.speech.audioBase64, 'base64');
  assert.equal(wavBuf.length, 44 + 10);
  assert.ok(warnings.some((w) => w.includes('PCM')));
  assert.ok(warnings.some((w) => w.includes('Transcript')));
});

test('obsBridgeCore clears cachedFrame whenever primaryStudio changes', () => {
  const core = createObsBridgeCore();
  const s1 = new MockObsWs();
  const s2 = new MockObsWs();
  const obs = new MockObsWs();

  core.handleWsConnection(s1, 'studio');
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a') }));
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 100, params: [1, 2] } }));

  // Studio 2 connecting takes primary and clears studio 1's cached frame.
  core.handleWsConnection(s2, 'studio');
  s2.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-b') }));
  core.handleWsConnection(obs, 'obs');
  assert.equal(
    obs.sent.some((m) => m.type === 'frame:params'),
    false
  );

  // Studio 1 promotes itself via state:sync after studio 2 sent a frame.
  s2.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 200, params: [3, 4] } }));
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a-2') }));
  const obs2 = new MockObsWs();
  core.handleWsConnection(obs2, 'obs');
  assert.equal(
    obs2.sent.some((m) => m.type === 'frame:params'),
    false
  );

  // Primary disconnects with fallback studio still connected -> clears cachedFrame.
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 300, params: [5, 6] } }));
  s1.close();
  const obs3 = new MockObsWs();
  core.handleWsConnection(obs3, 'obs');
  assert.equal(
    obs3.sent.some((m) => m.type === 'frame:params'),
    false
  );
  core.dispose();
});

test('restoreAccessoriesFromObsSync revokes blob URL when cache clears mid-await', async () => {
  const origFetch = globalThis.fetch;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const revoked = [];
  let releaseFetch;
  const item = {
    key: '0123456789abcdef',
    libraryId: null,
    name: 'hat',
    anchor: 'head',
    placement: { x: 0, y: 0, size: 1 },
    src: 'data:image/png;base64,AAAA',
    width: 32,
    height: 32,
  };

  // Pre-createObjectURL clear returns empty without allocating or revoking a blob URL.
  globalThis.fetch = () =>
    new Promise((resolve) => {
      releaseFetch = () =>
        resolve({
          blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
        });
    });
  URL.createObjectURL = () => 'blob:stale-obs-accessory-pre';
  URL.revokeObjectURL = (url) => revoked.push(url);

  try {
    const pendingPre = restoreAccessoriesFromObsSync([item]);
    clearObsReceivedAccessoryCache();
    releaseFetch();
    assert.deepEqual(await pendingPre, []);
    assert.deepEqual(revoked, []);

    // Post-createObjectURL clear immediately revokes the newly minted blob URL.
    globalThis.fetch = async () => ({
      blob: async () => new Blob([new Uint8Array([4, 5, 6])], { type: 'image/png' }),
    });
    URL.createObjectURL = () => {
      clearObsReceivedAccessoryCache();
      return 'blob:stale-obs-accessory-post';
    };
    assert.deepEqual(await restoreAccessoriesFromObsSync([item]), []);
    assert.deepEqual(revoked, ['blob:stale-obs-accessory-post']);
  } finally {
    globalThis.fetch = origFetch;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    clearObsReceivedAccessoryCache();
  }
});

test('AgentDriver emits interrupted for startingClipReq awaiting visemes', () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'starting-viseme-1',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { speech: { text: 'hello world' }, durationSec: 2 },
      }),
    });
    engine.interrupt(undefined, false);

    const interruptedIds = ws.sent
      .filter((m) => m.type === 'event' && m.event === 'interrupted')
      .map((m) => m.requestId);
    assert.deepEqual(interruptedIds, ['starting-viseme-1']);
  } finally {
    restore();
  }
});

test('HoloCardWebGLRenderer dispose releases handles without calling loseContext and allows same-canvas re-init', async () => {
  await withViteSsr(async (vite) => {
    const hadImageElement = 'HTMLImageElement' in globalThis;
    if (!hadImageElement) globalThis.HTMLImageElement = class HTMLImageElement {};
    try {
      const { HoloCardWebGLRenderer } = await vite.ssrLoadModule('/src/engine/holoCardRenderer.ts');
      let loseContextCalls = 0;
      let deleteCalls = 0;
      let nextHandle = 1;
      const gl = {
        LINEAR: 0x2601,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812f,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        isContextLost: () => loseContextCalls > 0,
        getExtension: (name) =>
          name === 'WEBGL_lose_context'
            ? {
                loseContext: () => {
                  loseContextCalls += 1;
                },
              }
            : null,
        createShader: () => ({ id: nextHandle++ }),
        shaderSource: () => {},
        compileShader: () => {},
        getShaderParameter: () => true,
        getShaderInfoLog: () => '',
        deleteShader: () => {
          deleteCalls += 1;
        },
        createProgram: () => ({ id: nextHandle++ }),
        deleteProgram: () => {
          deleteCalls += 1;
        },
        attachShader: () => {},
        linkProgram: () => {},
        getProgramParameter: () => true,
        getProgramInfoLog: () => '',
        useProgram: () => {},
        getUniformLocation: () => ({ id: nextHandle++ }),
        uniform1i: () => {},
        createVertexArray: () => ({ id: nextHandle++ }),
        bindVertexArray: () => {},
        deleteVertexArray: () => {
          deleteCalls += 1;
        },
        createBuffer: () => ({ id: nextHandle++ }),
        bindBuffer: () => {},
        bufferData: () => {},
        deleteBuffer: () => {
          deleteCalls += 1;
        },
        enableVertexAttribArray: () => {},
        vertexAttribPointer: () => {},
        createTexture: () => ({ id: nextHandle++ }),
        bindTexture: () => {},
        texParameteri: () => {},
        texImage2D: () => {},
        deleteTexture: () => {
          deleteCalls += 1;
        },
        createFramebuffer: () => ({ id: nextHandle++ }),
        bindFramebuffer: () => {},
        framebufferTexture2D: () => {},
        deleteFramebuffer: () => {
          deleteCalls += 1;
        },
      };
      const listeners = new Map();
      const canvas = {
        width: 0,
        height: 0,
        getContext: (kind) => (kind === 'webgl2' ? gl : null),
        addEventListener: (type, fn) => listeners.set(type, fn),
        removeEventListener: (type, fn) => {
          if (listeners.get(type) === fn) listeners.delete(type);
        },
      };

      const first = new HoloCardWebGLRenderer(canvas, 1.4);
      first.dispose();
      assert.equal(loseContextCalls, 0);
      assert.ok(deleteCalls > 0);
      assert.equal(listeners.size, 0);

      // Calling dispose twice is a no-op and re-init on the same canvas succeeds.
      const deletesAfterFirst = deleteCalls;
      first.dispose();
      assert.equal(deleteCalls, deletesAfterFirst);

      const second = new HoloCardWebGLRenderer(canvas, 1.4);
      second.dispose();
      assert.equal(loseContextCalls, 0);
    } finally {
      if (!hadImageElement) delete globalThis.HTMLImageElement;
    }
  });
});

test('sarWorkshopStore closes late IDBDatabase arriving after onblocked rejection', async () => {
  await withViteSsr(async (vite) => {
    const { listItems } = await vite.ssrLoadModule('/src/sarCard/sarWorkshopStore.ts');
    const origIdb = globalThis.indexedDB;
    let closed = false;
    let req;
    globalThis.indexedDB = {
      open: () => {
        req = {
          result: {
            objectStoreNames: { contains: () => true },
            close: () => {
              closed = true;
            },
          },
          onupgradeneeded: null,
          onblocked: null,
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => {
          req.onblocked?.();
          req.onsuccess?.();
        });
        return req;
      },
    };
    try {
      await assert.rejects(() => listItems(), /blocked/i);
      assert.equal(closed, true);
    } finally {
      globalThis.indexedDB = origIdb;
    }
  });
});

test('openMiniStageWindow closes pipWindow if setup throws after requestWindow resolves', async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  let closed = false;

  const fakePipWindow = {
    closed: false,
    close() {
      closed = true;
      this.closed = true;
    },
    document: {
      head: { appendChild() {} },
      documentElement: {
        setAttribute() {
          throw new Error('setup boom');
        },
        style: {},
        lang: 'en',
      },
      body: { style: {} },
      createElement: () => ({}),
      title: '',
    },
  };

  globalThis.window = {
    documentPictureInPicture: {
      requestWindow: async () => fakePipWindow,
    },
  };
  globalThis.document = {
    title: 'Studio',
    head: { querySelectorAll: () => [] },
    documentElement: { lang: 'en' },
  };

  try {
    await assert.rejects(() => openMiniStageWindow({ theme: 'dark' }), /setup boom/);
    assert.equal(closed, true);
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test('applyPetRemoteLiveFrame filters out non-finite values in mouthOnly and full modes', () => {
  const working = {
    ParamMouthOpenY: 0.25,
    ParamAngleX: 5,
    ParamEyeLOpen: 1,
  };
  applyPetRemoteLiveFrame(
    working,
    {
      ts: 1000,
      mouthOnly: true,
      params: { ParamMouthOpenY: Number.NaN, ParamMouthForm: Number.POSITIVE_INFINITY },
    },
    1050
  );
  assert.equal(working.ParamMouthOpenY, 0.25);
  assert.equal('ParamMouthForm' in working, false);

  applyPetRemoteLiveFrame(
    working,
    {
      ts: 1000,
      mouthOnly: false,
      params: {
        ParamAngleX: Number.NaN,
        ParamEyeLOpen: 0.4,
        ParamMouthOpenY: Number.NEGATIVE_INFINITY,
      },
    },
    1050
  );
  assert.equal(working.ParamAngleX, 5);
  assert.equal(working.ParamEyeLOpen, 0.4);
  assert.equal(working.ParamMouthOpenY, 0.25);
});

test('liveParamStore skips sibling listener unsubscribed during flush', () => {
  const store = createLiveParamStore({ ParamAngleX: 0 });
  const calls = [];
  let unsub2 = () => {};
  store.subscribe('ParamAngleX', () => {
    calls.push('l1');
    unsub2();
  });
  unsub2 = store.subscribe('ParamAngleX', () => {
    calls.push('l2');
  });

  store.patch({ ParamAngleX: 10 });
  assert.deepEqual(calls, ['l1']);
});

test('validateMedia clears image src on abort and resolves false immediately', async () => {
  const controller = new AbortController();
  const fakeImg = {
    src: '',
    onload: null,
    onerror: null,
    naturalWidth: 0,
    naturalHeight: 0,
  };
  const pending = validateMedia('blob:img', 'image', () => fakeImg, controller.signal);
  assert.equal(fakeImg.src, 'blob:img');
  controller.abort();
  assert.equal(await pending, false);
  assert.equal(fakeImg.src, '');
  assert.equal(fakeImg.onload, null);
  assert.equal(fakeImg.onerror, null);
});

test('generateLocalAccessoryKey emits distinct valid 16-hex-char keys', () => {
  const k1 = generateLocalAccessoryKey();
  const k2 = generateLocalAccessoryKey();
  assert.match(k1, /^[0-9a-f]{16}$/);
  assert.match(k2, /^[0-9a-f]{16}$/);
  assert.notEqual(k1, k2);
  assert.equal(accessoryPartId('head', k1), `prop_user_hat_${k1}`);
  assert.notEqual(accessoryPartId('head', k1), accessoryPartId('head', k2));
});

test('loadLocalAvatarPacks normalizes reservedIds and enforces response byte caps', async () => {
  const resReserved = await loadLocalAvatarPacks({
    indexUrl: 'https://example.test/avatars/index.json',
    reservedIds: new Set(['DemoHero']),
    fetch: async (url) => {
      if (url.endsWith('/index.json')) {
        return new Response(JSON.stringify({ packs: ['hero'] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/pack.json')) {
        return new Response(JSON.stringify({ id: 'demohero', name: 'Demo' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.equal(resReserved.packs.length, 0);
  assert.match(resReserved.failures[0].reason, /duplicate character id/i);

  const resOversized = await loadLocalAvatarPacks({
    indexUrl: 'https://example.test/avatars/index.json',
    reservedIds: new Set(),
    fetch: async () =>
      new Response('{}', {
        headers: {
          'content-type': 'application/json',
          'content-length': String(10 * 1024 * 1024),
        },
      }),
  });
  assert.equal(resOversized.packs.length, 0);
  assert.match(resOversized.failures[0].reason, /maximum allowed size/i);
});

test('obsBridgeCore ignores frames from a newly promoted primary until it sends state:sync', () => {
  const core = createObsBridgeCore();
  const s1 = new MockObsWs();
  const s2 = new MockObsWs();
  const obs = new MockObsWs();

  // Before any state:sync has ever been sent, frames from primary relay normally.
  core.handleWsConnection(obs, 'obs');
  core.handleWsConnection(s1, 'studio');
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 10, params: [1] } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { ts: 10, params: [1] } });

  // Once s1 publishes state:sync, connecting s2 must NOT let s2 stream onto s1's cachedState before syncing.
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a') }));
  core.handleWsConnection(s2, 'studio');
  const countAfterConnect = obs.sent.length;
  s2.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 20, params: [2] } }));
  assert.equal(obs.sent.length, countAfterConnect);

  // After s2 sends state:sync, its frames relay normally.
  s2.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-b') }));
  s2.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 30, params: [3] } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { ts: 30, params: [3] } });

  // Closing s2 promotes s1 back; s1's frames stay blocked until s1 sends a fresh state:sync.
  s2.close();
  const countAfterPromote = obs.sent.length;
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 40, params: [4] } }));
  assert.equal(obs.sent.length, countAfterPromote);
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a') }));
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 50, params: [5] } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { ts: 50, params: [5] } });
  core.dispose();
});

test('AgentDriver falls back to viseme-only when audioEl.play() hangs past the start timeout', async () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  const origAudio = globalThis.Audio;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  let pausedCalls = 0;

  globalThis.Audio = class HangingAudio {
    constructor() {
      this.crossOrigin = '';
      this.preload = '';
      this.src = '';
      this.ended = false;
      this.paused = true;
      this.error = null;
      this.currentTime = 0;
      this.duration = 0.5;
    }
    addEventListener() {}
    removeEventListener() {}
    play() {
      return new Promise(() => {});
    }
    pause() {
      pausedCalls += 1;
    }
  };
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 8000) {
      const handle = { id: scheduled.length + 1, fn, ms, cleared: false };
      scheduled.push(handle);
      return handle;
    }
    return origSetTimeout(fn, ms, ...args);
  };
  globalThis.clearTimeout = (handle) => {
    if (handle && typeof handle === 'object' && 'cleared' in handle) {
      handle.cleared = true;
      return;
    }
    return origClearTimeout(handle);
  };

  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'hang-play-1',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: {
          durationSec: 0.5,
          speech: { audioUrl: 'https://example.test/hang.wav', text: 'hi' },
        },
      }),
    });

    await new Promise((r) => origSetTimeout(r, 20));
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].ms, 8000);
    assert.equal(ws.sent.some((m) => m.type === 'event' && m.event === 'started'), false);

    scheduled[0].fn();
    await new Promise((r) => origSetTimeout(r, 20));

    const started = ws.sent.find((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'hang-play-1');
    assert.ok(started, 'clip should emit started after play() timeout fallback');
    assert.match(started.detail, /timed out/i);
    assert.ok(pausedCalls >= 1);

    // Second hanging clip interrupted before timeout must clear its timer cleanly.
    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'hang-play-2',
        mode: 'interrupt',
        allowAudio: true,
        allowRecord: false,
        payload: {
          durationSec: 0.5,
          speech: { audioUrl: 'https://example.test/hang2.wav', text: 'bye' },
        },
      }),
    });
    await new Promise((r) => origSetTimeout(r, 20));
    assert.equal(scheduled.length, 2);
    engine.interrupt(undefined, false);
    assert.equal(scheduled[1].cleared, true);
  } finally {
    globalThis.Audio = origAudio;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    restore();
  }
});

test('loadCharacterRigWithFallback returns null when local prepareManifest throws after abort', async () => {
  const controller = new AbortController();
  const res = await loadCharacterRigWithFallback({
    pack: {
      id: 'local-demo',
      name: 'Local',
      nameZh: '本地',
      subtitle: '',
      subtitleZh: '',
      order: 1,
      rigUrl: '',
      avatarCandidates: [],
      expressions: [],
      localSource: {
        sourceId: 'local:test',
        label: 'test',
        rigJson: {
          schema: 2,
          modelName: 'Local Demo',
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
        assetUrls: new Map([['parts/face_base.png', 'blob:face']]),
        revoke() {},
      },
    },
    signal: controller.signal,
    prepareManifest: async () => {
      controller.abort();
      throw new Error('aborted during prepare');
    },
    loadIntoRenderer: async () => {},
  });
  assert.equal(res, null);
});
