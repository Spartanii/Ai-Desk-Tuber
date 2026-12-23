import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  toLoopbackHttpOrigin,
  isExactAllowedOrigin,
  isAuthorizedRendererEvent,
} = require('../electron/petSecurity.cjs');

test('loopback origin normalization rejects LAN, lookalike and non-HTTP origins', () => {
  assert.equal(toLoopbackHttpOrigin('http://127.0.0.1:5179/?mode=pet'), 'http://127.0.0.1:5179');
  assert.equal(toLoopbackHttpOrigin('https://localhost:8443/path'), 'https://localhost:8443');
  assert.equal(toLoopbackHttpOrigin('http://[::1]:6000/'), 'http://[::1]:6000');
  assert.equal(toLoopbackHttpOrigin('http://192.168.1.5:5179/'), '');
  assert.equal(toLoopbackHttpOrigin('http://localhost.evil.example:5179/'), '');
  assert.equal(toLoopbackHttpOrigin('http://127.0.0.1:5179@evil.example/'), '');
  assert.equal(toLoopbackHttpOrigin('file:///C:/tmp/index.html'), '');
  assert.equal(toLoopbackHttpOrigin('javascript:alert(1)'), '');
  assert.equal(toLoopbackHttpOrigin(''), '');
});

test('exact origin matching requires the same scheme, loopback host, and port', () => {
  const allowed = 'http://127.0.0.1:5179';
  assert.equal(isExactAllowedOrigin('http://127.0.0.1:5179/?mode=pet&character=gemini-front', allowed), true);
  assert.equal(isExactAllowedOrigin('http://127.0.0.1:5179/pet/route', allowed), true);
  assert.equal(isExactAllowedOrigin('http://127.0.0.1:5180/', allowed), false);
  assert.equal(isExactAllowedOrigin('http://localhost:5179/', allowed), false);
  assert.equal(isExactAllowedOrigin('https://127.0.0.1:5179/', allowed), false);
  assert.equal(isExactAllowedOrigin('http://127.0.0.1:5179.evil.example/', allowed), false);
  assert.equal(isExactAllowedOrigin('about:blank', allowed), false);
  assert.equal(isExactAllowedOrigin('http://127.0.0.1:5179/', ''), false);
  assert.equal(isExactAllowedOrigin('http://127.0.0.1:5179/', 'http://192.168.0.2:5179'), false);
});

test('renderer IPC authorization checks webContents, main frame and exact frame URL', () => {
  const allowed = 'http://127.0.0.1:5179';
  const mainFrame = { parent: null, url: 'http://127.0.0.1:5179/?mode=pet' };
  const otherFrame = { parent: mainFrame, url: 'http://127.0.0.1:5179/?mode=pet' };
  const webContents = { mainFrame };
  const event = { sender: webContents, senderFrame: mainFrame };

  assert.equal(isAuthorizedRendererEvent(event, webContents, allowed), true);
  assert.equal(isAuthorizedRendererEvent(event, {}, allowed), false);
  assert.equal(isAuthorizedRendererEvent({ sender: webContents }, webContents, allowed), false);
  assert.equal(isAuthorizedRendererEvent({ sender: webContents, senderFrame: otherFrame }, webContents, allowed), false);
  assert.equal(
    isAuthorizedRendererEvent({ sender: webContents, senderFrame: { parent: null, url: 'http://127.0.0.1:5180/' } }, webContents, allowed),
    false
  );
  assert.equal(
    isAuthorizedRendererEvent({ sender: webContents, senderFrame: { parent: null, url: 'https://evil.example/' } }, webContents, allowed),
    false
  );
  assert.equal(
    isAuthorizedRendererEvent({ sender: webContents, senderFrame: { parent: null, url: 'http://127.0.0.1:5179/' } }, { mainFrame: otherFrame }, allowed),
    false
  );
  assert.equal(isAuthorizedRendererEvent(event, webContents, 'http://127.0.0.1:5180'), false);
});

test('pet-main navigation and IPC guards use the exact-origin security helpers', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../electron/pet-main.cjs', import.meta.url), 'utf8');
  assert.match(source, /isExactAllowedOrigin\(urlString, ALLOWED_APP_ORIGIN\)/);
  assert.match(source, /isAuthorizedRendererEvent\(event, win\.webContents, ALLOWED_APP_ORIGIN\)/);
  assert.match(source, /isAuthorizedRendererEvent\(event, radialWin\.webContents, ALLOWED_APP_ORIGIN\)/);
  assert.equal(source.includes('isAllowedLocalOrigin'), false);
});
