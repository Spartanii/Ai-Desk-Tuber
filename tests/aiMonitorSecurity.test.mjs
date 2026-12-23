import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  createAiMonitorService,
  loadOrCreateMonitorToken,
} = require('../electron/aiMonitor.cjs');

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HOOK_SCRIPT = path.join(ROOT, 'scripts', 'ai-monitor-hook.mjs');
const ALLOWED_ORIGIN = 'http://127.0.0.1:5179';

function tempDir(t, prefix = 'pet-ai-security-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeSecretStore() {
  return {
    isAvailable: () => true,
    encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
    decryptString: (encrypted) => {
      const value = encrypted.toString('utf8');
      if (!value.startsWith('sealed:')) throw new Error('Unexpected test cipher text');
      return value.slice('sealed:'.length);
    },
  };
}

function request(port, { method = 'GET', urlPath = '/status', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined
      ? null
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const nextHeaders = { ...headers };
    if (payload) nextHeaders['Content-Length'] = String(payload.length);
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method, headers: nextHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            // Keep raw text for non-JSON diagnostics.
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function startService(t, options = {}) {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'ai-monitor-token');
  const service = createAiMonitorService({
    storageDir: dir,
    tokenPath,
    allowedOrigins: [ALLOWED_ORIGIN],
    ...options,
    // Always use an ephemeral port so tests never collide with the running desktop pet.
    port: 0,
  });
  t.after(() => service.dispose());
  let port = 0;
  for (let i = 0; i < 100 && !(port = service.getHttpPort()); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(port > 0, 'AI monitor test server did not start listening');
  const token = fs.readFileSync(tokenPath, 'utf8').trim();
  return { service, port, dir, tokenPath, token };
}

test('AI monitor creates and reuses a per-user random token file', (t) => {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'nested', 'ai-monitor-token');
  const first = loadOrCreateMonitorToken(tokenPath);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(loadOrCreateMonitorToken(tokenPath), first);

  // An invalid stale file is replaced rather than re-used.
  fs.writeFileSync(tokenPath, 'not-a-valid-token\n', 'utf8');
  const replaced = loadOrCreateMonitorToken(tokenPath);
  assert.match(replaced, /^[a-f0-9]{64}$/);
  assert.notEqual(replaced, first);
  assert.equal(fs.readFileSync(tokenPath, 'utf8').trim(), replaced);
});

test('local AI monitor requires the token, removes wildcard CORS, and guards state-changing routes', async (t) => {
  const { service, port, token } = await startService(t);
  const authHeaders = { 'X-Pet-Monitor-Token': token };

  const anonymousStatus = await request(port, {
    headers: { Origin: ALLOWED_ORIGIN },
  });
  assert.equal(anonymousStatus.status, 401);
  assert.equal(anonymousStatus.headers['access-control-allow-origin'], ALLOWED_ORIGIN);
  assert.notEqual(anonymousStatus.headers['access-control-allow-origin'], '*');
  assert.equal(anonymousStatus.json?.snapshot, undefined);

  const anonymousEvilOrigin = await request(port, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(anonymousEvilOrigin.status, 401);
  assert.equal(anonymousEvilOrigin.headers['access-control-allow-origin'], undefined);

  const wrongToken = await request(port, {
    headers: { ...authHeaders, 'X-Pet-Monitor-Token': '0'.repeat(64) },
  });
  assert.equal(wrongToken.status, 401);

  const allowedStatus = await request(port, {
    headers: { ...authHeaders, Origin: ALLOWED_ORIGIN },
  });
  assert.equal(allowedStatus.status, 200);
  assert.equal(allowedStatus.headers['access-control-allow-origin'], ALLOWED_ORIGIN);
  assert.match(String(allowedStatus.headers.vary || ''), /Origin/);
  assert.equal(allowedStatus.json?.snapshot?.deepseekConfigured, false);
  assert.equal(JSON.stringify(allowedStatus.json).includes('sk-'), false);

  const disallowedPreflight = await request(port, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(disallowedPreflight.status, 403);
  assert.equal(disallowedPreflight.headers['access-control-allow-origin'], undefined);

  const allowedPreflight = await request(port, {
    method: 'OPTIONS',
    headers: {
      Origin: ALLOWED_ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-pet-monitor-token',
    },
  });
  assert.equal(allowedPreflight.status, 204);
  assert.equal(allowedPreflight.headers['access-control-allow-origin'], ALLOWED_ORIGIN);
  assert.match(String(allowedPreflight.headers['access-control-allow-headers']), /X-Pet-Monitor-Token/i);

  const anonymousEvent = await request(port, {
    method: 'POST',
    urlPath: '/event',
    headers: { 'Content-Type': 'application/json' },
    body: { event: 'Error', detail: 'must not be accepted' },
  });
  assert.equal(anonymousEvent.status, 401);
  assert.equal(service.getSnapshot().state, 'idle');

  const authenticatedEvent = await request(port, {
    method: 'POST',
    urlPath: '/event',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: { event: 'PreInvocation', modelName: 'chatgpt', detail: 'authorized test' },
  });
  assert.equal(authenticatedEvent.status, 200);
  assert.equal(service.getSnapshot().state, 'thinking');

  const anonymousConfig = await request(port, {
    method: 'POST',
    urlPath: '/config/deepseek',
    headers: { 'Content-Type': 'application/json' },
    body: { apiKey: 'sk-attacker', budgetCny: 9999 },
  });
  assert.equal(anonymousConfig.status, 401);
  assert.equal(service.getSnapshot().deepseekConfigured, false);
  assert.equal(service.getSnapshot().deepseekBudgetCny, 50);

  const wrongContentType = await request(port, {
    method: 'POST',
    urlPath: '/quota',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: { modelId: 'chatgpt', fiveHourRemainingPct: 5 },
  });
  assert.equal(wrongContentType.status, 415);
});

test('manual token rotation invalidates the old token and the new file value is accepted', async (t) => {
  const { service, port, tokenPath, token } = await startService(t);
  assert.equal(
    (await request(port, { headers: { 'X-Pet-Monitor-Token': token } })).status,
    200
  );

  assert.equal(service.rotateToken(), true);
  const nextToken = fs.readFileSync(tokenPath, 'utf8').trim();
  assert.match(nextToken, /^[a-f0-9]{64}$/);
  assert.notEqual(nextToken, token);

  const oldTokenStatus = await request(port, { headers: { 'X-Pet-Monitor-Token': token } });
  assert.equal(oldTokenStatus.status, 401);
  const newTokenStatus = await request(port, { headers: { 'X-Pet-Monitor-Token': nextToken } });
  assert.equal(newTokenStatus.status, 200);
  assert.equal(newTokenStatus.json?.snapshot?.enabled, true);
  assert.equal(fs.readdirSync(path.dirname(tokenPath)).some((name) => name.endsWith('.tmp')), false);
});

test('DeepSeek keys migrate to injected OS encryption, reload without plaintext, and can be cleared', (t) => {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'ai-monitor-token');
  const statePath = path.join(dir, 'ai-monitor-state.json');
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      enabled: false,
      bottlesVisible: false,
      activeModelId: 'deepseek',
      deepseekConfig: { apiKey: 'sk-legacy-plaintext-value', budgetCny: 88 },
      models: [],
    }),
    'utf8'
  );

  let service = createAiMonitorService({
    storageDir: dir,
    tokenPath,
    allowedOrigins: [ALLOWED_ORIGIN],
    port: 0,
    secretStore: fakeSecretStore(),
  });
  assert.equal(service.getSnapshot().deepseekConfigured, true);
  assert.equal(service.getSnapshot().deepseekKeyPersisted, false);
  service.dispose();

  let raw = fs.readFileSync(statePath, 'utf8');
  assert.equal(raw.includes('sk-legacy-plaintext-value'), false, 'plaintext key must not be written back');
  let saved = JSON.parse(raw);
  assert.equal(saved.deepseekConfig.apiKey, undefined);
  assert.equal(saved.deepseekConfig.keyProtection, 'safeStorage');
  assert.equal(saved.deepseekConfig.budgetCny, 88);
  assert.equal(
    Buffer.from(saved.deepseekConfig.apiKeyEncrypted, 'base64').toString('utf8'),
    'sealed:sk-legacy-plaintext-value'
  );

  service = createAiMonitorService({
    storageDir: dir,
    tokenPath,
    allowedOrigins: [ALLOWED_ORIGIN],
    port: 0,
    secretStore: fakeSecretStore(),
  });
  assert.equal(service.getSnapshot().deepseekConfigured, true);
  assert.equal(service.getSnapshot().deepseekKeyPersisted, true);
  assert.equal(service.getSnapshot().deepseekBudgetCny, 88);

  service.setDeepSeekConfig({ clearApiKey: true });
  assert.equal(service.getSnapshot().deepseekConfigured, false);
  assert.equal(service.getSnapshot().deepseekKeyPersisted, false);
  service.dispose();

  raw = fs.readFileSync(statePath, 'utf8');
  assert.equal(raw.includes('sk-legacy-plaintext-value'), false);
  saved = JSON.parse(raw);
  assert.equal(saved.deepseekConfig.apiKey, undefined);
  assert.equal(saved.deepseekConfig.apiKeyEncrypted, undefined);
  assert.equal(saved.deepseekConfig.budgetCny, 88);
});

test('DeepSeek key stays memory-only and never falls back to plaintext when OS encryption is unavailable', (t) => {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'ai-monitor-token');
  const statePath = path.join(dir, 'ai-monitor-state.json');
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      deepseekConfig: { apiKey: 'sk-memory-only-value', budgetCny: 50 },
      models: [],
    }),
    'utf8'
  );
  const service = createAiMonitorService({
    storageDir: dir,
    tokenPath,
    allowedOrigins: [ALLOWED_ORIGIN],
    port: 0,
    secretStore: {
      isAvailable: () => false,
      encryptString: () => {
        throw new Error('must not be called');
      },
      decryptString: () => {
        throw new Error('must not be called');
      },
    },
  });
  assert.equal(service.getSnapshot().deepseekConfigured, true);
  assert.equal(service.getSnapshot().deepseekKeyPersisted, false);
  service.dispose();

  const raw = fs.readFileSync(statePath, 'utf8');
  assert.equal(raw.includes('sk-memory-only-value'), false);
  const saved = JSON.parse(raw).deepseekConfig;
  assert.equal(saved.apiKey, undefined);
  assert.equal(saved.apiKeyEncrypted, undefined);
  assert.equal(saved.keyProtection, undefined);
});

test('CLI hook reads the token file and sends the authenticated event header', async (t) => {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'ai-monitor-token');
  const token = loadOrCreateMonitorToken(tokenPath);
  let captured = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      captured = {
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const child = spawn(
    process.execPath,
    [HOOK_SCRIPT, '--source=antigravity', '--event=PreInvocation', '--model=chatgpt', '--detail=hook-test'],
    {
      env: {
        ...process.env,
        PET_AI_MONITOR_PORT: String(port),
        PET_AI_MONITOR_TOKEN_FILE: tokenPath,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );
  child.stdin.end();
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  assert.equal(exitCode, 0, stderr);
  assert.equal(stdout.trim(), '{}');
  assert.ok(captured, 'hook did not reach the local monitor');
  assert.equal(captured.headers['x-pet-monitor-token'], token);
  assert.match(String(captured.headers['content-type']), /^application\/json/);
  assert.equal(captured.body.event, 'PreInvocation');
  assert.equal(captured.body.detail, 'hook-test');
});
