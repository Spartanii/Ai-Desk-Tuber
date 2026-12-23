import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { zipSync } from 'fflate';
import { acquireMediaAudioGraph } from '../src/engine/mediaAudioGraph.ts';
import {
  ObsBridgeSocket,
  clearObsSentAccessoryCache,
  prepareAccessoriesForObsSync,
} from '../src/bridge/obsBridgeClient.ts';
import { MAX_OBS_ACCESSORY_DATA_URL_BYTES } from '../src/types/obsBridge.ts';
import { fetchGitHubPackage, fetchSandboxPluginSource } from '../src/packages/githubPackageRepo.ts';
import { loadLocalCharacterZip } from '../src/packages/localCharacterPack.ts';
import { LocalPackLimitError } from '../src/packages/localZipEntries.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { buildStandaloneHoloCardHtml } from '../src/engine/holoCardExport.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

async function withViteSsr(fn, define) {
  const vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    ...(define ? { define } : {}),
  });
  try {
    return await fn(vite);
  } finally {
    await vite.close();
  }
}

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
    this.sent.push(raw);
  }

  close() {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit('close');
  }
}

function installMockDocument(t) {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const doc = {
    hidden: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });
  return doc;
}

function installMockWindow(t) {
  const prevWin = globalThis.window;
  globalThis.window = {
    location: { protocol: 'http:', host: '127.0.0.1:5173' },
  };
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });
}

function makeFakeAudioEl() {
  return { paused: true, ended: false, error: null };
}

test('mediaAudioGraph does not blacklist audioEl on pre-bind errors, blacklists on post-bind errors', (t) => {
  const prevAudioCtx = globalThis.AudioContext;
  const prevWebkitCtx = globalThis.webkitAudioContext;
  t.after(() => {
    if (prevAudioCtx === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = prevAudioCtx;
    if (prevWebkitCtx === undefined) delete globalThis.webkitAudioContext;
    else globalThis.webkitAudioContext = prevWebkitCtx;
  });
  delete globalThis.webkitAudioContext;

  // 1. Pre-bind failure (createAnalyser throws) remains recoverable.
  const recoverableEl = makeFakeAudioEl();
  let calls = 0;
  let createAnalyserFails = true;
  globalThis.AudioContext = class {
    constructor() {
      calls += 1;
      this.state = 'running';
      this.destination = {};
    }
    createAnalyser() {
      if (createAnalyserFails) throw new Error('transient analyser failure');
      return {
        fftSize: 0,
        smoothingTimeConstant: 0,
        minDecibels: 0,
        maxDecibels: 0,
        connect() {},
        disconnect() {},
      };
    }
    createMediaElementSource() {
      return { connect() {}, disconnect() {} };
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  };

  assert.equal(acquireMediaAudioGraph(recoverableEl), null);
  assert.equal(calls, 1);

  createAnalyserFails = false;
  const recovered = acquireMediaAudioGraph(recoverableEl);
  assert.ok(recovered, 'element must remain usable after pre-bind AudioContext failure');
  assert.equal(calls, 2);

  // 2. Post-bind failure (createMediaElementSource throws) blacklists permanently.
  const poisonedEl = makeFakeAudioEl();
  let bindCalls = 0;
  globalThis.AudioContext = class {
    constructor() {
      bindCalls += 1;
      this.state = 'running';
      this.destination = {};
    }
    createAnalyser() {
      return {
        fftSize: 0,
        smoothingTimeConstant: 0,
        minDecibels: 0,
        maxDecibels: 0,
        connect() {},
        disconnect() {},
      };
    }
    createMediaElementSource() {
      throw new Error('InvalidStateError: already bound');
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  };

  assert.equal(acquireMediaAudioGraph(poisonedEl), null);
  assert.equal(bindCalls, 1);
  assert.equal(acquireMediaAudioGraph(poisonedEl), null);
  assert.equal(bindCalls, 1, 'blacklisted element must not construct another AudioContext');
});

test('obsBridgeClient retries transient blob errors and caches deterministic oversize rejections', async (t) => {
  clearObsSentAccessoryCache();
  t.after(() => clearObsSentAccessoryCache());

  const prevFileReader = globalThis.FileReader;
  let readerResult = 'data:image/png;base64,AAAA';
  let readerShouldFail = false;
  globalThis.FileReader = class {
    readAsDataURL() {
      queueMicrotask(() => {
        if (readerShouldFail) {
          this.onerror?.();
        } else {
          this.result = readerResult;
          this.onload?.();
        }
      });
    }
  };
  t.after(() => {
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
  });

  const transientItem = { key: 'a', anchor: 'head', src: 'blob:transient-1', x: 0, y: 0, scale: 1 };
  let transientHits = 0;
  const oversizeItem = { key: 'b', anchor: 'head', src: 'blob:oversize-1', x: 0, y: 0, scale: 1 };
  let oversizeHits = 0;

  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === transientItem.src) {
      transientHits += 1;
      if (transientHits === 1) return new Response(null, { status: 503 });
      if (transientHits === 2) throw new Error('temporary read failure');
      if (transientHits === 3) {
        readerShouldFail = true;
        return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
      }
      readerShouldFail = false;
      return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    }
    if (url === oversizeItem.src) {
      oversizeHits += 1;
      return new Response(
        new Blob([new Uint8Array(MAX_OBS_ACCESSORY_DATA_URL_BYTES + 1)], { type: 'image/png' })
      );
    }
    throw new Error(`unexpected url ${url}`);
  });

  assert.deepEqual(await prepareAccessoriesForObsSync([transientItem]), []);
  assert.deepEqual(await prepareAccessoriesForObsSync([transientItem]), []);
  assert.deepEqual(await prepareAccessoriesForObsSync([transientItem]), []);
  const recovered = await prepareAccessoriesForObsSync([transientItem]);
  assert.equal(transientHits, 4);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].src, readerResult);

  assert.deepEqual(await prepareAccessoriesForObsSync([oversizeItem]), []);
  assert.deepEqual(await prepareAccessoriesForObsSync([oversizeItem]), []);
  assert.equal(oversizeHits, 1, 'oversize blob rejection must be memoized');
});

test('petBridgeClient guards non-DEV POST helpers and recovers from sync WS throw with bounded cooldown', async (t) => {
  installMockWindow(t);
  const doc = installMockDocument(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected fetch outside DEV'));

  await withViteSsr(
    async (vite) => {
      const { requestOpenPet, requestClosePet, requestPetCommand } = await vite.ssrLoadModule(
        '/src/bridge/petBridgeClient.ts'
      );
      assert.deepEqual(await requestOpenPet({}), { ok: false, error: 'DEV_ONLY' });
      assert.deepEqual(await requestClosePet(), { ok: false, error: 'DEV_ONLY' });
      assert.deepEqual(await requestPetCommand('toggle-lock'), { ok: false, error: 'DEV_ONLY' });
    },
    { 'import.meta.env.DEV': 'false' }
  );
  assert.equal(fetchMock.mock.callCount(), 0);

  await withViteSsr(async (vite) => {
    const { PetBridgeSocket } = await vite.ssrLoadModule('/src/bridge/petBridgeClient.ts');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const prevWs = globalThis.WebSocket;
    t.after(() => {
      globalThis.WebSocket = prevWs;
    });

    const attempts = [];
    let failSync = true;
    globalThis.WebSocket = class extends MockWebSocket {
      constructor(url) {
        super(url);
        attempts.push(this);
        if (failSync) {
          throw new Error('sync ws failure');
        }
      }
    };

    const connChanges = [];
    const sock = new PetBridgeSocket('studio', () => {}, (connected) => connChanges.push(connected));
    t.after(() => sock.dispose());

    assert.equal(attempts.length, 1);
    assert.deepEqual(connChanges, [false]);

    // Exhaust 6 scheduled retries; further timer ticks must pause instead of looping forever.
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(5000);
    }
    assert.equal(attempts.length, 7, 'initial attempt + 6 bounded retries before pausing');

    // visibilitychange resumes reconnect after pause.
    failSync = false;
    doc.hidden = false;
    doc.emit('visibilitychange');
    assert.equal(attempts.length, 8);
    attempts[7].readyState = MockWebSocket.OPEN;
    attempts[7].emit('open');
    assert.equal(connChanges.at(-1), true);

    // A stale CLOSED socket followed by a sync throw in reconnect() clears this.ws so visibilitychange resumes.
    attempts[7].readyState = MockWebSocket.CLOSED;
    failSync = true;
    sock.reconnect();
    assert.equal(attempts.length, 9);
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(5000);
    }
    assert.equal(attempts.length, 15, 'second burst pauses after 6 bounded retries');
    failSync = false;
    doc.hidden = false;
    doc.emit('visibilitychange');
    assert.equal(attempts.length, 16, 'visibilitychange resumes after stale CLOSED socket + sync throw');
  });
});

test('obsBridgeClient pauses reconnect after consecutive failures and resumes on visibilitychange', (t) => {
  installMockWindow(t);
  const doc = installMockDocument(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevWs = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = prevWs;
  });

  const attempts = [];
  let refuse = true;
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      attempts.push(this);
      if (refuse) throw new Error('refused');
    }
  };

  const sock = new ObsBridgeSocket('studio', () => {});
  t.after(() => sock.dispose());

  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(6000);
  }
  assert.equal(attempts.length, 7, 'initial attempt + 6 bounded retries before pausing');

  refuse = false;
  doc.hidden = false;
  doc.emit('visibilitychange');
  assert.equal(attempts.length, 8, 'visibilitychange must resume paused reconnect');
  attempts[7].readyState = MockWebSocket.OPEN;
  attempts[7].emit('open');

  // Stale CLOSED socket + sync throw inside reconnect() must clear this.ws so visibilitychange resumes.
  attempts[7].readyState = MockWebSocket.CLOSED;
  refuse = true;
  sock.reconnect();
  assert.equal(attempts.length, 9);
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(6000);
  }
  assert.equal(attempts.length, 15, 'second burst pauses after 6 bounded retries');
  refuse = false;
  doc.hidden = false;
  doc.emit('visibilitychange');
  assert.equal(attempts.length, 16, 'visibilitychange resumes after stale CLOSED socket + sync throw');
});

test('bridgeDiscovery clears transient HEAD failure instead of caching advertised([])', async (t) => {
  const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts?transient-retry-test');
  const prevWin = globalThis.window;
  globalThis.window = { performance: { getEntriesByType: () => [{ serverTiming: undefined }] } };
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });

  let callCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    callCount += 1;
    if (callCount === 1) throw new Error('network blip');
    return new Response(null, { headers: { 'Server-Timing': 'langcore-obs' } });
  });

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const firstReports = [];
  discoverBridges((result) => firstReports.push(result));
  await flush();
  assert.deepEqual(firstReports, [{ iphone: false, obs: false }]);
  assert.equal(callCount, 1, 'transient error must not storm an immediate second probe');

  const secondReports = [];
  discoverBridges((result) => secondReports.push(result));
  await flush();
  assert.equal(callCount, 2, 'subsequent discovery must retry after transient failure');
  assert.deepEqual(secondReports, [{ iphone: false, obs: true }]);
});

test('githubPackageRepo times out a hung mirror and falls over to the alternate CDN', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pinnedSpec = 'demo/pkg@1111111111111111111111111111111111111111';
  const requestedJsonUrls = [];
  const jsonFetch = (url, init) => {
    requestedJsonUrls.push(url);
    if (requestedJsonUrls.length === 1) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return Promise.resolve(
      new Response(JSON.stringify({ schema: 1, name: 'Demo Pkg' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  };

  const pendingPkg = fetchGitHubPackage(pinnedSpec, jsonFetch);
  await Promise.resolve();
  assert.equal(requestedJsonUrls.length, 1);
  // Advance past the 15s per-attempt timeout so mirror #1 aborts and mirror #2 runs.
  t.mock.timers.tick(15_001);
  const pkg = await pendingPkg;
  assert.equal(requestedJsonUrls.length, 2);
  assert.equal(pkg.name, 'Demo Pkg');

  const requestedTextUrls = [];
  const textFetch = (url, init) => {
    requestedTextUrls.push(url);
    if (requestedTextUrls.length === 1) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return Promise.resolve(new Response('export default 1;', { status: 200 }));
  };

  const pendingText = fetchSandboxPluginSource(
    {
      kind: 'sandbox',
      id: 'demo-plugin',
      key: `${pinnedSpec}:plugin:demo-plugin`,
      name: 'Demo Plugin',
      names: {},
      description: '',
      repoSpec: pinnedSpec,
      repoUrl: 'https://github.com/demo/pkg',
      entryPath: 'plugin/index.js',
      entryUrl: 'https://cdn.jsdelivr.net/gh/demo/pkg@1111111111111111111111111111111111111111/plugin/index.js',
      sourceUrl: 'https://github.com/demo/pkg/blob/1111111111111111111111111111111111111111/plugin/index.js',
      uiMode: 'headless',
      widgetWidth: 280,
      widgetHeight: 180,
      permissions: [],
    },
    textFetch
  );
  await Promise.resolve();
  assert.equal(requestedTextUrls.length, 1);
  t.mock.timers.tick(15_001);
  const source = await pendingText;
  assert.equal(requestedTextUrls.length, 2);
  assert.equal(source, 'export default 1;');
});

test('localCharacterPack falls back to main thread on sync Worker throw without swallowing worker limit errors', async (t) => {
  const prevWorker = globalThis.Worker;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  t.after(() => {
    if (prevWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = prevWorker;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  });

  URL.createObjectURL = () => 'blob:mock-local-part';
  URL.revokeObjectURL = () => {};

  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const validZip = new Blob([
    zipSync({
      'demo/pack.json': new TextEncoder().encode(
        JSON.stringify({
          schema: 1,
          id: 'demo',
          render: { bangsShadow: { alpha: 0.2, offsetY: 11 }, lashBend: true, mouthLine: true },
          i18n: {
            'zh-CN': { name: 'Demo', studioTitle: 'Demo', tagline: 't', featureHint: 'h', keywords: 'k' },
            en: { name: 'Demo', studioTitle: 'Demo', tagline: 't', featureHint: 'h', keywords: 'k' },
          },
        })
      ),
      'demo/rig.json': new TextEncoder().encode(
        JSON.stringify({
          schema: 2,
          modelName: 'demo',
          canvasWidth: 1200,
          canvasHeight: 1600,
          headPivot: [600, 620],
          neckPivot: [600, 740],
          eyeLCenter: [660, 450],
          eyeRCenter: [520, 450],
          mouthCenter: [590, 580],
          parts: [
            {
              id: 'tail_base',
              name: 'Tail',
              nameZh: '尾巴',
              group: 'body',
              zIndex: 0,
              pivot: [585, 965],
              meshCols: 8,
              meshRows: 8,
              src: './parts/tail_base.png',
              bounds: { x: 160, y: 780, w: 880, h: 420 },
              visible: true,
              opacity: 1,
            },
          ],
        })
      ),
      'demo/parts/tail_base.png': fakePng,
    }),
  ]);

  globalThis.Worker = class {
    constructor() {
      throw new Error('CSP blocked module worker');
    }
  };
  const packs = await loadLocalCharacterZip(validZip);
  assert.equal(packs.length, 1);
  assert.equal(packs[0].id, 'demo');

  globalThis.Worker = class {
    postMessage() {
      queueMicrotask(() => {
        this.onmessage?.({
          data: { limit: { kind: 'totalBytes', limit: 1024 } },
        });
      });
    }
    terminate() {}
  };
  await assert.rejects(
    loadLocalCharacterZip(validZip),
    (err) => err instanceof LocalPackLimitError && err.kind === 'totalBytes'
  );
});

test('agentDriver blocks partial upload on recorder.onerror, emits on stop throw, bounds upload timeout & disposed check, and pauses reconnect', async (t) => {
  const doc = installMockDocument(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevWs = globalThis.WebSocket;
  const prevRecorder = globalThis.MediaRecorder;
  t.after(() => {
    globalThis.WebSocket = prevWs;
    if (prevRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = prevRecorder;
  });

  // Part 1: Bounded reconnect + visibilitychange recovery
  const sockets = [];
  let refuseWs = true;
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
      if (refuseWs) throw new Error('ws refused');
    }
  };
  const reconnectEngine = new AgentDriverEngine({
    role: 'studio',
    getCanvas: () => ({ captureStream: () => ({}) }),
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'demo',
      availableCharacters: ['demo'],
      expressions: ['default'],
      props: [],
      canRecord: false,
    }),
  });
  reconnectEngine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(10_000);
  }
  assert.equal(sockets.length, 7, 'initial attempt + 6 bounded retries before pausing');
  refuseWs = false;
  doc.hidden = false;
  doc.emit('visibilitychange');
  assert.equal(sockets.length, 8, 'visibilitychange must resume agentDriver reconnect');
  const activeWs = sockets[7];
  activeWs.readyState = MockWebSocket.OPEN;
  activeWs.emit('open');

  // Part 2: recorder.onerror clears chunks and prevents partial upload in onstop
  let resolveLateFetch = null;
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    fetchCalls += 1;
    if (fetchCalls === 2) {
      return new Promise((resolve) => {
        resolveLateFetch = resolve;
      });
    }
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });

  let lastRecorder = null;
  let stopShouldThrow = false;
  globalThis.MediaRecorder = class {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      this.state = 'inactive';
      this.mimeType = 'video/webm';
      this.ondataavailable = null;
      this.onerror = null;
      this.onstop = null;
      lastRecorder = this;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      if (stopShouldThrow) throw new Error('stop boom');
      this.state = 'inactive';
      this.onstop?.();
    }
  };

  const sentEvents = () =>
    activeWs.sent.map((raw) => JSON.parse(raw)).filter((m) => m.type === 'event');

  const makeClipStub = (requestId, outputPath) => ({
    requestId,
    payload: { durationSec: 1 },
    allowAudio: false,
    allowRecord: true,
    audioEl: null,
    audioCtx: null,
    audioSource: null,
    audioCtxStateListener: null,
    analyser: null,
    analyserBuf: null,
    audioObjectUrl: null,
    audioPlayTimer: null,
    cancelPlayStart: null,
    audioEventListeners: [],
    recordSpec: { outputPath },
    recordChunks: [],
    recorder: null,
  });

  const recClip = makeClipStub('rec-err', 'err.webm');
  reconnectEngine.startRecording(recClip, { outputPath: 'err.webm' });
  lastRecorder.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) });
  lastRecorder.onerror?.({ error: new Error('encoder died') });
  assert.equal(lastRecorder.state, 'recording');
  recClip.recordSpec = { outputPath: 'err.webm' };
  reconnectEngine.teardownClipResources(recClip, true);
  assert.equal(fetchCalls, 0, 'partial upload must not run after recorder.onerror');
  assert.ok(sentEvents().some((e) => e.event === 'error' && e.requestId === 'rec-err'));

  // Part 3: recorder.stop() throw emits error event
  stopShouldThrow = true;
  const stopClip = makeClipStub('rec-stop-err', 'stop.webm');
  reconnectEngine.startRecording(stopClip, { outputPath: 'stop.webm' });
  stopClip.recordChunks = [new Blob([new Uint8Array([4, 5])])];
  stopClip.recordSpec = { outputPath: 'stop.webm' };
  reconnectEngine.teardownClipResources(stopClip, true);
  assert.ok(sentEvents().some((e) => e.event === 'error' && e.requestId === 'rec-stop-err'));

  // Part 4: uploadExportBlob timeout emits error
  const uploadPromise = reconnectEngine.uploadExportBlob(
    'upload-timeout',
    'timeout.webm',
    new Blob([new Uint8Array([1])], { type: 'video/webm' })
  );
  t.mock.timers.tick(30_001);
  await uploadPromise;
  assert.ok(
    sentEvents().some(
      (e) => e.event === 'error' && e.requestId === 'upload-timeout' && e.detail?.includes('timed out')
    )
  );

  // Part 5: post-await disposed guard suppresses late emitEvent on resolved response
  const beforeDisposeCount = sentEvents().length;
  const lateUpload = reconnectEngine.uploadExportBlob(
    'upload-disposed',
    'late.webm',
    new Blob([new Uint8Array([1])], { type: 'video/webm' })
  );
  reconnectEngine.dispose();
  resolveLateFetch?.(
    new Response(JSON.stringify({ outputPath: 'late.webm' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  );
  await lateUpload;
  assert.equal(sentEvents().length, beforeDisposeCount, 'no events emitted after dispose()');
});

test('holoCardExport standalone HTML registers WebGL context-loss and restore handlers', () => {
  const html = buildStandaloneHoloCardHtml({
    name: 'Test Card',
    aspect: 1.4,
    depth: 0,
    contourGlow: 0.4,
    foilPower: 1,
    characterDataUrl: 'data:image/png;base64,AAAA',
  });
  assert.match(html, /addEventListener\('webglcontextlost'/);
  assert.match(html, /e\.preventDefault\(\)/);
  assert.match(html, /addEventListener\('webglcontextrestored'/);
  assert.match(html, /buildGpu\(\)/);
});

test('main.tsx wraps lazy App and PetApp inside RootErrorBoundary with retry and reload', () => {
  const src = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  assert.match(src, /class\s+RootErrorBoundary\s+extends\s+Component/);
  assert.match(src, /getDerivedStateFromError/);
  assert.match(src, /componentDidCatch/);
  assert.match(src, /window\.location\.reload\(\)/);
  assert.match(src, /<RootErrorBoundary[\s\S]*<PetApp \/>[\s\S]*<App \/>[\s\S]*<\/RootErrorBoundary>/);
});
