import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PNG } from 'pngjs';
import { isAllowedGitHubCdnUrl } from '../src/packages/packageProtocol.ts';
import {
  isAllowedRemoteAccessoryUrl,
  parseGitHubRepoSpec,
  probeImageDimensions,
} from '../src/accessories/githubAccessoryRepo.ts';
import {
  PLUGIN_RPC_PROTOCOL,
  buildSandboxedPluginSrcdoc,
  createPluginRpcDispatcher,
} from '../src/plugins/pluginSandboxBridge.ts';
import { parseDeclarativePluginManifest } from '../src/plugins/declarativePlugins.ts';
import {
  createBridgeController,
  isAllowedBridgeOrigin,
} from '../scripts/vtsIphoneBridgePlugin.mjs';
import {
  createPetBridgeCore,
  isAuthorizedPetRequest,
} from '../server/petBridgeCore.ts';
import { ByteWriter } from '../src/export/binary.ts';
import { writePsd } from '../src/export/psdWriter.ts';
import { stepCursorGaze, applyCursorGazeParams } from '../src/engine/cursorGaze.ts';
import {
  computeCardTiltFromTracking,
  computeParallaxLayerZOffsets,
  computeSubjectAutoFitRect,
  computeVolumetricSlabLayout,
} from '../src/engine/holoCardMath.ts';
import { itemFromFile, FILE_FORMAT } from '../src/sarCard/sarPresets.ts';
import { stageHome } from '../src/stage/stageLayout.ts';
import {
  applyLookShift,
  clampCastValue,
  createSoloCast,
  patchActor,
} from '../src/stage/castCore.ts';
import { fitLookToRig, parsePreset, serializePreset } from '../src/engine/lookPresetIo.ts';
import { saveNativePart } from '../scripts/rigkit/index.mjs';
import { validateCloudflareHeaders } from '../scripts/deploy/cfHeaders.mjs';
import { createDefaultParams } from '../src/types/live2d.ts';

const require = createRequire(import.meta.url);
const petBounds = require('../electron/petBounds.cjs');

test('CDN URL validators reject percent-encoded traversal, userinfo, custom ports, and non-normalized dot segments', () => {
  const validJsdelivr = 'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/part.png';
  const validRaw = 'https://raw.githubusercontent.com/owner/repo/main/assets/part.png';
  assert.equal(isAllowedGitHubCdnUrl(validJsdelivr, ['.png']), true);
  assert.equal(isAllowedGitHubCdnUrl(validRaw, ['.png']), true);
  assert.equal(isAllowedRemoteAccessoryUrl(validJsdelivr), true);
  assert.equal(isAllowedRemoteAccessoryUrl(validRaw), true);

  // Rejects explicit non-default port, accepts valid default-normalized URLs
  const badPortUrls = [
    'https://raw.githubusercontent.com:8443/owner/repo/main/assets/x.png',
  ];
  for (const url of badPortUrls) {
    assert.equal(isAllowedGitHubCdnUrl(url, ['.png']), false);
    assert.equal(isAllowedRemoteAccessoryUrl(url), false);
  }
  const validUnicodeUrls = [
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/caf%C3%A9.png',
    'https://raw.githubusercontent.com/owner/repo/main/assets/%E4%B8%AD%E6%96%87.png',
  ];
  for (const url of validUnicodeUrls) {
    assert.equal(isAllowedGitHubCdnUrl(url, ['.png']), true, `expected Unicode allow (packageProtocol): ${url}`);
    assert.equal(isAllowedRemoteAccessoryUrl(url), true, `expected Unicode allow (accessoryRepo): ${url}`);
  }
  const badUrls = [
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/%2e%2e/%2e%2e/npm/evil/x.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/%2E%2E/other.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/%252e%252e/other.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/%252f/other.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/%255c/other.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/a%2fb.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/a%5cb.png',
    'https://cdn.jsdelivr.net/gh/owner/repo@main/assets/./x.png',
    'https://raw.githubusercontent.com/owner/repo/main/%2e%2e/%2e%2e/other/repo/main/x.png',
    'https://raw.githubusercontent.com/owner/repo/main/%252e%252e/other/repo/main/x.png',
    'https://raw.githubusercontent.com/owner/repo/main/assets/%252f.png',
    'https://raw.githubusercontent.com/owner/repo/main/assets/%255c.png',
    'https://user:pass@raw.githubusercontent.com/owner/repo/main/assets/x.png',
    'https://user@cdn.jsdelivr.net/gh/owner/repo@main/assets/x.png',
  ];
  for (const url of badUrls) {
    assert.equal(isAllowedGitHubCdnUrl(url, ['.png']), false, `expected reject (packageProtocol): ${url}`);
    assert.equal(isAllowedRemoteAccessoryUrl(url), false, `expected reject (accessoryRepo): ${url}`);
  }
});

test('parseGitHubRepoSpec rejects // and /./ inside refs', () => {
  assert.equal(parseGitHubRepoSpec('owner/repo@main')?.ref, 'main');
  assert.equal(parseGitHubRepoSpec('owner/repo@v1.0.0')?.ref, 'v1.0.0');
  assert.equal(parseGitHubRepoSpec('owner/repo@feat/sub')?.ref, 'feat/sub');
  assert.equal(parseGitHubRepoSpec('owner/repo@a//b'), null);
  assert.equal(parseGitHubRepoSpec('owner/repo@a/./b'), null);
  assert.equal(parseGitHubRepoSpec('owner/repo@./a'), null);
  assert.equal(parseGitHubRepoSpec('owner/repo@a/.'), null);
  assert.equal(parseGitHubRepoSpec('owner/repo@.'), null);
});

test('probeImageDimensions rejects on abort and timeout and clears src', async (t) => {
  const prevImage = globalThis.Image;
  let lastImg = null;
  globalThis.Image = class FakeImage {
    constructor() {
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.onload = null;
      this.onerror = null;
      this.src = '';
      lastImg = this;
    }
  };
  t.after(() => {
    globalThis.Image = prevImage;
  });

  const controller = new AbortController();
  const abortedPromise = probeImageDimensions('https://raw.githubusercontent.com/a/b/main/assets/x.png', {
    signal: controller.signal,
    timeoutMs: 5000,
  });
  controller.abort();
  await assert.rejects(abortedPromise, /aborted/i);
  assert.equal(lastImg?.src, '');

  await assert.rejects(
    probeImageDimensions('https://raw.githubusercontent.com/a/b/main/assets/x.png', { timeoutMs: 15 }),
    /timed out/i
  );
  assert.equal(lastImg?.src, '');
});

test('plugin sandbox bootstrap sends sessionId, sets timeout, rejects pending on pagehide, and skips shadow quota when backing store enforces it', () => {
  const srcdoc = buildSandboxedPluginSrcdoc('<div>ok</div>', 'plugin.html', 'dark', 'sb_test_123');
  assert.match(srcdoc, /sessionId:\s*SESSION_ID/);
  assert.match(srcdoc, /RPC_TIMEOUT_MS/);
  assert.match(srcdoc, /rejectAllPending/);

  const store = new Map();
  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'owner/repo:plugin:ext',
      repoSpec: 'owner/repo',
      id: 'ext',
      permissions: ['storage:scoped'],
    },
    {
      getParams: () => ({}),
      setParams: () => {},
      clearParams: () => {},
      triggerExpression: () => true,
      playTimeline: () => {},
      storageEnforcesQuota: true,
      storageGet: (p, k) => store.get(p + k) ?? null,
      storageSet: (p, k, v) => {
        if (v === null) store.delete(p + k);
        else store.set(p + k, v);
        return { ok: true };
      },
    }
  );

  // Fill with a value that would trip the shadow map if it weren't bypassed after external clear
  const r1 = dispatcher.handleMessage({
    protocol: PLUGIN_RPC_PROTOCOL,
    id: '1',
    method: 'storage.set',
    payload: { key: 'a', value: 'x'.repeat(20_000) },
  });
  assert.equal(r1?.ok, true);
  // External wipe (simulates clearRepoPluginStorage or another tab)
  store.clear();
  const r2 = dispatcher.handleMessage({
    protocol: PLUGIN_RPC_PROTOCOL,
    id: '2',
    method: 'storage.set',
    payload: { key: 'b', value: 'x'.repeat(20_000) },
  });
  assert.equal(r2?.ok, true);
});

test('declarative plugin sourceUrl uses pinned ref inferred from assetBaseUrl or explicit sourceRef', () => {
  const repo = parseGitHubRepoSpec('owner/repo@main');
  assert.ok(repo);
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const inferred = parseDeclarativePluginManifest(
    { schema: 1, name: 'Test', expressions: [] },
    {
      repo,
      pluginId: 'p1',
      pluginDir: 'plugins/p1',
      entryPath: 'plugins/p1/manifest.json',
      assetBaseUrl: `https://cdn.jsdelivr.net/gh/owner/repo@${sha}`,
    }
  );
  assert.equal(inferred.sourceUrl, `https://github.com/owner/repo/blob/${sha}/plugins/p1/manifest.json`);

  const explicit = parseDeclarativePluginManifest(
    { schema: 1, name: 'Test', expressions: [] },
    {
      repo,
      sourceRef: 'deadbeef',
      pluginId: 'p1',
      pluginDir: 'plugins/p1',
      entryPath: 'plugins/p1/manifest.json',
      assetBaseUrl: 'https://raw.githubusercontent.com/owner/repo/main',
    }
  );
  assert.equal(explicit.sourceUrl, 'https://github.com/owner/repo/blob/deadbeef/plugins/p1/manifest.json');
});

test('vtsIphoneBridgePlugin enforces cross-site & loopback port matching, rejects spoofed UDP, latches EADDRINUSE, rejects oversized bodies with 413, and emits monotonic statusSeq', async (t) => {
  assert.equal(
    isAllowedBridgeOrigin({
      headers: { host: '127.0.0.1:5179', origin: 'http://127.0.0.1:9999' },
    }),
    false
  );
  assert.equal(
    isAllowedBridgeOrigin({
      headers: {
        host: '127.0.0.1:5179',
        origin: 'http://127.0.0.1:5179',
        'sec-fetch-site': 'cross-site',
      },
    }),
    false
  );
  assert.equal(
    isAllowedBridgeOrigin({
      headers: { host: '127.0.0.1:5179', origin: 'http://127.0.0.1:5179' },
    }),
    true
  );

  // Mock UDP sockets to verify double EADDRINUSE latch & rinfo source IP filtering
  const createdSockets = [];
  const bridge = createBridgeController({
    createSocket: () => {
      const sock = new EventEmitter();
      sock.closed = false;
      sock.close = () => {
        sock.closed = true;
      };
      sock.send = (_buf, _off, _len, _port, _ip, cb) => cb?.(null);
      sock.address = () => ({ port: 22222 });
      sock.bind = (port, _host, cb) => {
        if (createdSockets.length === 1) {
          // Emit EADDRINUSE twice before bound=true
          process.nextTick(() => {
            const err = Object.assign(new Error('in use'), { code: 'EADDRINUSE' });
            sock.emit('error', err);
            sock.emit('error', err);
          });
          return;
        }
        process.nextTick(() => cb());
      };
      createdSockets.push(sock);
      return sock;
    },
    setInterval: () => 1,
    clearInterval: () => {},
  });
  t.after(() => bridge.close());

  const s0 = bridge.getStatus();
  assert.equal(Number.isInteger(s0.statusSeq), true);
  const s1 = await bridge.connect('192.168.1.50', 21412);
  assert.equal(createdSockets.length, 2, 'double EADDRINUSE must spawn exactly one fallback socket');
  assert.equal(createdSockets[0].closed, true);
  assert.ok(s1.statusSeq > s0.statusSeq);

  // Attach SSE client to inspect tracking & status events
  const events = [];
  const sseReq = new EventEmitter();
  sseReq.method = 'GET';
  sseReq.url = '/api/iphone/stream';
  sseReq.headers = { host: '127.0.0.1:5179' };
  const sseRes = new EventEmitter();
  sseRes.setHeader = () => {};
  sseRes.writeHead = () => {};
  sseRes.write = (chunk) => {
    const m = String(chunk).match(/^event: (\S+)\ndata: (.+)\n\n$/s);
    if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
  };
  sseRes.end = () => {};
  bridge.middleware(sseReq, sseRes, () => {});
  assert.equal(events.find((e) => e.event === 'status')?.data.statusSeq, s1.statusSeq);

  const activeSock = createdSockets[1];
  // Spoofed LAN IP must be ignored
  activeSock.emit('message', Buffer.from(JSON.stringify({ FaceFound: true })), { address: '192.168.1.99' });
  assert.equal(events.filter((e) => e.event === 'tracking').length, 0);
  // Real IP (and IPv4-mapped form) accepted
  activeSock.emit('message', Buffer.from(JSON.stringify({ FaceFound: true })), { address: '::ffff:192.168.1.50' });
  assert.equal(events.filter((e) => e.event === 'tracking').length, 1);

  const s2 = bridge.disconnect();
  assert.ok(s2.statusSeq > s1.statusSeq);

  // Oversized body must return real HTTP 413 over a live http.createServer socket without ECONNRESET
  const server = http.createServer((req, res) => {
    bridge.middleware(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const bigBody = JSON.stringify({ pad: 'a'.repeat(70_000) });

  const httpRes = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/iphone/control',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bigBody),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode, body: JSON.parse(data) });
        });
      }
    );
    req.on('error', reject);
    req.end(bigBody);
  });
  assert.equal(httpRes.statusCode, 413);
  assert.equal(httpRes.body.error, 'BODY_TOO_LARGE');

  const fetchRes = await fetch(`http://127.0.0.1:${port}/api/iphone/control`, {
    method: 'POST',
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      'Content-Type': 'application/json',
    },
    body: bigBody,
  });
  assert.equal(fetchRes.status, 413);
  assert.equal((await fetchRes.json()).error, 'BODY_TOO_LARGE');
});

test('petBridgeCore rejects non-loopback, cross-origin, conflicting authority, and cross-site requests and clears handoff flags on exit', async () => {
  assert.equal(
    isAuthorizedPetRequest({ headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '192.168.1.5' } }),
    false
  );
  assert.equal(
    isAuthorizedPetRequest({
      headers: { host: '127.0.0.1:5173', origin: 'https://evil.example' },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    false
  );
  assert.equal(
    isAuthorizedPetRequest({
      headers: { host: '127.0.0.1:5173', ':authority': 'evil.example' },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    false
  );
  assert.equal(
    isAuthorizedPetRequest({
      headers: { host: '127.0.0.1:5173', 'sec-fetch-site': 'cross-site' },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    false
  );

  let running = false;
  const bridge = createPetBridgeCore({
    isElectronAvailable: () => true,
    isRunning: () => running,
    open: async () => {
      running = true;
    },
    close: async () => {
      running = false;
    },
    sendCommand: () => {},
  });

  const openReq = new EventEmitter();
  openReq.method = 'POST';
  openReq.url = '/api/pet/open';
  openReq.headers = { host: '127.0.0.1:5173' };
  openReq.socket = { remoteAddress: '127.0.0.1' };
  const openRes = { statusCode: 200, setHeader() {}, end() {} };
  const openPromise = bridge.handleHttpRequest(openReq, openRes, 'http://127.0.0.1:5173');
  openReq.emit(
    'data',
    Buffer.from(
      JSON.stringify({
        state: {
          characterId: 'langcore',
          webcamEnabled: true,
          audioLipSyncEnabled: true,
        },
      })
    )
  );
  openReq.emit('end');
  await openPromise;

  // Simulate process exit -> one-shot handoff flags must be cleared before a new pet connects
  running = false;
  bridge.notifyProcessExited();

  const sent = [];
  const petWs = new EventEmitter();
  petWs.readyState = 1;
  petWs.send = (d) => sent.push(JSON.parse(String(d)));
  bridge.handleWsConnection(petWs, 'pet');
  const sync = sent.find((m) => m.type === 'state:sync');
  assert.equal(sync?.state.webcamEnabled, false);
  assert.equal(sync?.state.audioLipSyncEnabled, false);
});

test('ByteWriter and writePsd enforce capacity, zeros, dimensions, buffer lengths, layer count, and finite opacity', () => {
  const zeroWriter = new ByteWriter(0);
  zeroWriter.u8(42);
  assert.deepEqual([...zeroWriter.finish()], [42]);
  assert.throws(() => zeroWriter.zeros(-1), RangeError);
  assert.throws(() => zeroWriter.zeros(1.5), RangeError);

  assert.throws(
    () =>
      writePsd({
        width: 1,
        height: 1,
        composite: new Uint8Array(4),
        layers: [
          {
            name: 'bad',
            left: 0,
            top: 0,
            width: 30001,
            height: 1,
            rgba: new Uint8Array(30001 * 4),
            visible: true,
            opacity: 1,
          },
        ],
      }),
    RangeError
  );
  assert.throws(
    () =>
      writePsd({
        width: 2,
        height: 2,
        composite: new Uint8Array(4),
        layers: [],
      }),
    RangeError
  );
  const psd = writePsd({
    width: 1,
    height: 1,
    composite: new Uint8Array(4),
    layers: [
      {
        name: 'nan-opacity',
        left: 0,
        top: 0,
        width: 1,
        height: 1,
        rgba: new Uint8Array([1, 2, 3, 255]),
        visible: true,
        opacity: Number.NaN,
      },
    ],
  });
  assert.ok(psd.length > 0);
  assert.throws(
    () =>
      writePsd({
        width: 1,
        height: 1,
        composite: new Uint8Array(4),
        layers: Array.from({ length: 32768 }, (_, i) => ({
          name: `L${i}`,
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          rgba: new Uint8Array(0),
          visible: true,
          opacity: 1,
        })),
      }),
    RangeError
  );
});

test('stepCursorGaze recovers from NaN dt/state without permanent latch', () => {
  const eye = { x: 0.2, y: -0.3 };
  const head = { x: 0.1, y: 0.4 };
  const targets = { eyeTargetX: 0.8, eyeTargetY: -0.5, headTargetX: 0.6, headTargetY: 0.2 };
  stepCursorGaze(eye, head, targets, Number.NaN);
  assert.ok(Number.isFinite(eye.x) && Number.isFinite(eye.y));
  assert.ok(Number.isFinite(head.x) && Number.isFinite(head.y));

  eye.x = Number.NaN;
  head.y = Number.NaN;
  stepCursorGaze(eye, head, targets, 0.016);
  assert.ok(Number.isFinite(eye.x) && Number.isFinite(head.y));
  const params = createDefaultParams();
  applyCursorGazeParams(params, eye, head);
  assert.ok(Number.isFinite(params.ParamEyeBallX) && Number.isFinite(params.ParamAngleX));
});

test('holoCardMath, sarPresets, stageLayout, castCore, and lookPresetIo reject or sanitize degenerate inputs', () => {
  const thin = computeVolumetricSlabLayout({ thicknessMm: 3, depth: -3, cardWidthPx: 290 });
  assert.ok(thin.volumetric);
  assert.ok(thin.characterZ > thin.backdropZ && thin.backdropZ > thin.backPlateZ);

  const offsets = computeParallaxLayerZOffsets(1.5, 10);
  assert.equal(offsets.length, 1);
  assert.ok(offsets[0] >= -10 && offsets[0] <= 10);

  const gyroTilt = computeCardTiltFromTracking({
    mode: 'gyro',
    timeSec: Number.NaN,
    pointerNormX: 0,
    pointerNormY: 0,
    headYawDeg: Number.NaN,
    headPitchDeg: Number.NaN,
  });
  assert.deepEqual(gyroTilt, { tiltX: 0, tiltY: 0 });

  const fit = computeSubjectAutoFitRect(
    { minX: Number.NaN, minY: 0, maxX: 100, maxY: 100, srcW: 0, srcH: 100 },
    0,
    0
  );
  assert.ok(Number.isFinite(fit.dx) && fit.dx >= 0);

  assert.throws(() => itemFromFile({ format: FILE_FORMAT, version: 0, kind: 'effect', effect: {} }));
  assert.throws(() => itemFromFile({ format: FILE_FORMAT, version: -1, kind: 'effect', effect: {} }));
  assert.throws(() => itemFromFile({ format: FILE_FORMAT, version: Number.NaN, kind: 'effect', effect: {} }));

  const deg = stageHome(800, 0, 0, { canvasWidth: -10, canvasHeight: 0 });
  assert.ok(Number.isFinite(deg.zoom) && deg.zoom > 0 && Number.isFinite(deg.panY));

  assert.ok(Number.isFinite(clampCastValue(Number.NaN, -1, 1)));
  const cast = patchActor(createSoloCast(), null, { offsetX: Number.NaN, scale: Number.NaN });
  assert.equal(cast.main.offsetX, 0);
  assert.equal(cast.main.scale, 1);
  const p = createDefaultParams();
  applyLookShift(p, Number.NaN);
  assert.equal(p.ParamAngleX, 0);

  const rawPreset = serializePreset({
    label: 'Test',
    params: { ...createDefaultParams(), constructor: 99, prototype: 12 },
    activeExpressionId: 'default',
    activeVowelId: null,
    partStates: {},
    physicsConfig: {
      enabled: true,
      hairStiffness: 1,
      hairDamping: 0.7,
      eyeJellyIntensity: 1,
      clothIntensity: 1,
      earBounce: 1,
      bustIntensity: 1,
      bustSoftness: 1,
      breathEnabled: true,
      breathSpeed: 1,
      breathAmp: 1,
      autoBlink: true,
      blinkInterval: 4,
      ledPulse: false,
    },
  });
  const parsed = parsePreset(rawPreset);
  assert.equal(Object.hasOwn(parsed.params, 'constructor'), false);
  assert.equal(Object.hasOwn(parsed.params, 'prototype'), false);

  // Oversized UTF-8 byte length (> 512 KiB even though UTF-16 length < 512k)
  const multibyte = 'é'.repeat(300_000);
  assert.throws(() => parsePreset(multibyte), /too large/i);

  const current = parsePreset(
    serializePreset({
      ...parsed,
      params: { ParamAngleX: 5 },
    })
  );
  const fitted = fitLookToRig(
    { ...parsed, params: { ParamAngleX: Number.NaN } },
    current,
    [{ id: 'ParamAngleX', label: 'X', labelZh: 'X', group: 'head', min: -30, max: 30, defaultValue: 0 }]
  );
  assert.equal(fitted.preset.params.ParamAngleX, 5);
});

test('petBounds computes true union area on mirrored displays, clamps default y, and respects workArea on resize', () => {
  const m = { x: 0, y: 0, width: 1920, height: 1080 };
  const candidate = { x: 1850, y: 100, width: 340, height: 460 };
  const resolved = petBounds.validateBoundsOnDisplays(candidate, [m, m], m);
  assert.deepEqual(resolved, petBounds.getDefaultBounds(m));

  const small = { x: 0, y: 0, width: 640, height: 360 };
  const defSmall = petBounds.getDefaultBounds(small);
  assert.ok(defSmall.y >= small.y);

  const resized = petBounds.scaleBoundsFromTopLeft({ x: 0, y: 0, width: 340, height: 460 }, 900, small);
  assert.ok(resized.height <= small.height);
});

test('rigkit saveNativePart does not bleed or read OOB on 1x3 native PNG', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-1x3-'));
  try {
    const src = new PNG({ width: 1, height: 3 });
    // Row 0 red, Row 1 green, Row 2 blue
    src.data.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
    const res = saveNativePart(dir, 'strip', src, { x: 10, y: 20, w: 1, h: 3 }, { autoCropNative: true });
    assert.equal(res.bounds.w, 1);
    const out = PNG.sync.read(fs.readFileSync(path.join(dir, 'strip.png')));
    assert.equal(out.data[0], 255);
    assert.equal(out.data[1], 0);
    // Padded column (1, 0) must remain transparent, never bleeding row-1 green
    assert.equal(out.data[4 + 3], 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateCloudflareHeaders catches cross-:param Cache-Control collisions without splats', () => {
  const headers = [
    '/a/:x/c',
    '  Cache-Control: max-age=60',
    '/a/b/:y',
    '  Cache-Control: max-age=120',
    '/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
  ].join('\n');
  const result = validateCloudflareHeaders(headers);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('/a/b/c')));
});
