import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { connect, createServer } from 'node:http2';
import test from 'node:test';
import { createBridgeController, isAllowedBridgeOrigin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { obsBridgePlugin } from '../server/obsBridgePlugin.ts';

// Use the headers emitted by both Vite middlewares for an HTML navigation.
function documentMetrics(host, { localIps = [], allowLan = false, remoteAddress = '127.0.0.1' } = {}) {
  const iphone = createBridgeController({ getLocalLanIps: () => localIps });
  const middlewares = [iphone.middleware];
  const old = process.env.OBS_BRIDGE_ALLOW_LAN;
  try {
    process.env.OBS_BRIDGE_ALLOW_LAN = allowLan ? '1' : '0';
    obsBridgePlugin().configurePreviewServer({ middlewares: { use: fn => middlewares.push(fn) } });
    const req = { method: 'GET', url: '/?obs=1', headers: { host, accept: 'text/html' }, socket: { remoteAddress } };
    const headers = new Headers();
    const res = { appendHeader: (key, value) => headers.append(key, value) };
    for (const middleware of middlewares) middleware(req, res, () => {});
    return headers.get('server-timing')?.split(',').map(name => ({ name: name.trim() })) ?? [];
  } finally {
    iphone.close();
    if (old === undefined) delete process.env.OBS_BRIDGE_ALLOW_LAN;
    else process.env.OBS_BRIDGE_ALLOW_LAN = old;
  }
}

function mockNavigation(t, serverTiming) {
  const prev = globalThis.window;
  globalThis.window = { performance: { getEntriesByType: () => [{ serverTiming }] } };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
}

test('static pages skip probes and Vite advertises only permitted bridges', async t => {
  const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts');
  mockNavigation(t, []);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected static probe'));
  for (const [metrics, iphone, obs] of [
    [[], false, false],
    [[{ name: 'cdn-cache' }], false, false],
    [documentMetrics('localhost:5179'), true, true],
    [documentMetrics('[::1]:5179'), true, true],
    [documentMetrics('192.168.1.42'), true, false],
    [documentMetrics('192.168.1.42', { allowLan: true }), true, true],
    [documentMetrics('198.18.0.1', { localIps: ['198.18.0.1'] }), true, false],
    [documentMetrics('example.org'), false, false],
  ]) {
    window.performance.getEntriesByType = () => [{ serverTiming: metrics }];
    const reports = [];
    discoverBridges(result => reports.push(result));
    assert.deepEqual(reports, [{ iphone, obs }]);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const scenario of ['static', 'offline', 'recovery', 'timeout']) {
  test('legacy bridge discovery shares a bounded document check: ' + scenario, async t => {
    // Each import has a separate document cache.
    const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts?' + scenario);
    mockNavigation(t, undefined);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const calls = [], reports = [];
    const flush = () => new Promise(resolve => setImmediate(resolve));
    t.mock.method(globalThis, 'fetch', (url, init) => new Promise((resolve, reject) => {
      calls.push({ url, ...init, reject, finish: markers =>
        resolve(new Response(null, { headers: { 'Server-Timing': markers } })) });
    }));
    const unmount = discoverBridges(() => reports.push('unmounted'));
    unmount();
    discoverBridges(result => reports.push(result));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, './index.html');
    assert.equal(calls[0].method, 'HEAD');
    if (scenario === 'static') calls[0].finish('cdn-cache');
    else if (scenario === 'offline') calls[0].reject(new Error('offline'));
    else {
      t.mock.timers.tick(999);
      await flush();
      assert.deepEqual(reports, []);
      t.mock.timers.tick(1);
    }
    await flush();
    assert.deepEqual(reports, [{ iphone: false, obs: false }]);
    if (scenario === 'static' || scenario === 'offline') {
      assert.equal(calls.length, 1);
      return;
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0].signal.aborted, true);
    calls[0].finish('langcore-obs');
    if (scenario === 'timeout') t.mock.timers.tick(3000);
    calls[1].finish('cdn-cache, langcore-iphone');
    await flush();
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].signal.aborted, scenario === 'timeout');
    assert.deepEqual(reports.slice(1), scenario === 'timeout' ? [] : [{ iphone: true, obs: false }]);
  });
}

test('legacy HEAD Server-Timing parsing strips optional ;dur= and ;desc= parameters', async t => {
  const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts?server-timing-params');
  mockNavigation(t, undefined);
  const reports = [];
  t.mock.method(globalThis, 'fetch', async () =>
    new Response(null, {
      headers: {
        'Server-Timing': 'cdn-cache;desc=HIT, langcore-obs;dur=0.4;desc="OBS bridge", langcore-iphone;dur=0',
      },
    })
  );
  discoverBridges(result => reports.push(result));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports, [{ iphone: true, obs: true }]);
});

test('HTTP/2 advertises both bridges and validates controls using :authority without Host', async t => {
  const bridge = createBridgeController({ getLocalLanIps: () => ['198.18.0.1'] });
  const obsMiddlewares = [];
  obsBridgePlugin().configurePreviewServer({ middlewares: { use: fn => obsMiddlewares.push(fn) } });
  const server = createServer((req, res) => {
    bridge.middleware(req, res, () => {
      obsMiddlewares[0](req, res, () => res.end());
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = connect(`http://127.0.0.1:${server.address().port}`);
  t.after(() => {
    client.close();
    server.close();
    bridge.close();
  });

  async function request(method, authority, { path = '/index.html', origin, body } = {}) {
    const stream = client.request({
      ':method': method,
      ':authority': authority,
      ':path': path,
      ...(origin ? { origin } : { accept: 'text/html' }),
    });
    if (body !== undefined) stream.end(body);
    stream.resume();
    const [headers] = await once(stream, 'response');
    return headers;
  }

  const lan = '192.168.1.10:5179';
  const loopbackTiming = (await request('GET', '127.0.0.1:5179'))['server-timing'];
  assert.match(String(loopbackTiming), /langcore-iphone/);
  assert.match(String(loopbackTiming), /langcore-obs/);
  assert.equal((await request('GET', '127.0.0.1:5179', { path: '/api/obs/status' }))[':status'], 200);
  assert.equal((await request('GET', 'example.org', { path: '/api/obs/status' }))[':status'], 403);
  assert.equal((await request('HEAD', '198.18.0.1:5179'))['server-timing'], 'langcore-iphone');
  assert.equal((await request('GET', 'example.org'))['server-timing'], undefined);
  assert.equal((await request('POST', lan, { path: '/api/iphone/control', origin: `http://${lan}`, body: '{}' }))[':status'], 200);
  assert.equal((await request('POST', lan, { path: '/api/iphone/control', origin: 'http://192.168.1.11:5179', body: '{}' }))[':status'], 403);
  assert.equal((await request('POST', 'example.org', { path: '/api/iphone/control', origin: 'http://example.org', body: '{}' }))[':status'], 403);

  const events = client.request({ ':path': '/api/iphone/stream', ':authority': lan });
  try {
    const [headers] = await once(events, 'response');
    assert.equal(headers[':status'], 200);
    assert.match(headers['content-type'], /^text\/event-stream/);
    const [first] = await once(events, 'data');
    assert.match(first.toString(), /^event: status/);
  } finally {
    events.close();
  }
});

test('iPhone bridge rejects malformed, duplicate or conflicting HTTP/2 authorities', () => {
  const host = '192.168.1.10:5179';
  const origin = `https://${host}`;
  for (const headers of [
    { origin, ':authority': host + '/path' },
    { origin, ':authority': [host, 'example.org'] },
    { origin, host, ':authority': 'example.org' },
    { origin, host: 'example.org', ':authority': host },
  ]) {
    assert.equal(isAllowedBridgeOrigin({ headers }), false);
  }
});

test('iPhone SSE omits default characterId until Studio explicitly selects a pack', async t => {
  const bridge = createBridgeController();
  t.after(() => bridge.close());

  function attachSse() {
    const req = new EventEmitter();
    req.method = 'GET';
    req.url = '/api/iphone/stream';
    req.headers = { host: '127.0.0.1:5179' };
    const events = [];
    const res = new EventEmitter();
    res.setHeader = () => {};
    res.writeHead = () => {};
    res.write = chunk => {
      const m = String(chunk).match(/^event: (\S+)\ndata: (.+)\n\n$/s);
      if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
    };
    res.end = () => {};
    bridge.middleware(req, res, () => {});
    return { events };
  }

  async function postControl(payload) {
    const req = new EventEmitter();
    req.method = 'POST';
    req.url = '/api/iphone/control';
    req.headers = { host: '127.0.0.1:5179', origin: 'http://127.0.0.1:5179' };
    const done = new Promise(resolve => {
      const res = {
        statusCode: 200,
        setHeader() {},
        end(body = '') { resolve({ statusCode: this.statusCode, body }); },
      };
      bridge.middleware(req, res, () => {});
    });
    req.emit('data', Buffer.from(JSON.stringify(payload)));
    req.emit('end');
    return done;
  }

  const sse = attachSse();
  const latest = client => client.events.findLast(e => e.event === 'control').data;
  assert.equal(latest(sse).characterId, undefined);

  await postControl({ basePartVisibility: { hat: false } });
  assert.equal(latest(sse).characterId, undefined);
  assert.equal(latest(attachSse()).characterId, undefined);

  await postControl({ characterId: 'langcore' });
  assert.equal(latest(attachSse()).characterId, 'langcore');
  assert.deepEqual(latest(sse).basePartVisibility, { hat: false });
});
