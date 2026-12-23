import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAiMonitorService } = require('../electron/aiMonitor.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-ai-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function request(port, headers, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/event',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, ...headers },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function startService(t, options = {}) {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'ai-monitor-token');
  const service = createAiMonitorService({
    storageDir: dir,
    tokenPath,
    allowedOrigins: [],
    port: 0,
    ...options,
  });
  t.after(() => service.dispose());
  let port = 0;
  for (let i = 0; i < 100 && !(port = service.getHttpPort()); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(port > 0);
  return { service, port, dir, tokenPath, token: fs.readFileSync(tokenPath, 'utf8').trim() };
}

test('AI monitor follows only the foreground conversation and ignores subagent/parallel chatter', async (t) => {
  const { service, port, token } = await startService(t);
  const headers = { 'X-Pet-Monitor-Token': token };
  const event = (payload) => request(port, headers, payload);

  let response = await event({
    hookEventName: 'PreInvocation',
    sessionId: 'conversation-A',
    modelName: 'gemini-3-pro',
    detail: '分析中',
  });
  assert.equal(response.status, 200);
  let snapshot = service.getSnapshot();
  assert.equal(snapshot.state, 'thinking');
  assert.equal(snapshot.activeModelId, 'agy_gemini');
  assert.equal(snapshot.detail, '分析中');

  response = await event({
    hookEventName: 'PreToolUse',
    sessionId: 'conversation-A',
    toolName: 'read_file',
    toolCall: { args: { Path: '/tmp/example/important.ts' } },
  });
  assert.equal(response.status, 200);
  snapshot = service.getSnapshot();
  assert.equal(snapshot.state, 'reading');
  assert.equal(snapshot.toolName, 'read_file');
  assert.equal(snapshot.detail, '查看 important.ts');

  // Background conversation and subagent events must not steal the active foreground pose.
  await event({ hookEventName: 'Stop', sessionId: 'conversation-B' });
  await event({ hookEventName: 'PreToolUse', sessionId: 'sub-1', isSubagent: true, toolName: 'ask_question' });
  snapshot = service.getSnapshot();
  assert.equal(snapshot.state, 'reading');
  assert.equal(snapshot.detail, '查看 important.ts');

  // An explicit new user turn claims focus even while the previous conversation was busy.
  await event({ hookEventName: 'SessionStart', sessionId: 'conversation-B', modelName: 'gpt-5' });
  snapshot = service.getSnapshot();
  assert.equal(snapshot.state, 'idle');
  assert.equal(snapshot.activeModelId, 'agy_partner');

  await event({ hookEventName: 'PreInvocation', sessionId: 'conversation-B', detail: '处理 B 任务' });
  await event({ hookEventName: 'Stop', sessionId: 'conversation-A' });
  snapshot = service.getSnapshot();
  assert.equal(snapshot.state, 'thinking');
  assert.equal(snapshot.detail, '处理 B 任务');

  await event({ hookEventName: 'Stop', sessionId: 'conversation-B' });
  snapshot = service.getSnapshot();
  assert.equal(snapshot.state, 'done_waiting');
  assert.equal(snapshot.activeModelId, 'agy_partner');
});

test('AI monitor clamps quota patches, resets windows, and persists user toggles on dispose', async (t) => {
  const dir = tempDir(t);
  const tokenPath = path.join(dir, 'ai-monitor-token');
  const options = { storageDir: dir, tokenPath, allowedOrigins: [], port: 0 };
  let service = createAiMonitorService(options);
  t.after(() => service.dispose());
  for (let i = 0; i < 100 && !service.getHttpPort(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(service.getHttpPort() > 0);

  assert.equal(service.patchQuota({ modelId: 'chatgpt', fiveHourRemainingPct: 150, weeklyRemainingPct: -5 }), true);
  let snapshot = service.getSnapshot();
  let chatgpt = snapshot.models.find((model) => model.id === 'chatgpt');
  assert.equal(chatgpt.fiveHour.remainingPct, 100);
  assert.equal(chatgpt.weekly.remainingPct, 0);
  assert.equal(service.patchQuota({ modelId: 'not-a-model', fiveHourRemainingPct: 12 }), false);

  assert.equal(service.patchQuota({ modelId: 'chatgpt', deltaFiveHourPct: -25 }), true);
  chatgpt = service.getSnapshot().models.find((model) => model.id === 'chatgpt');
  assert.equal(chatgpt.fiveHour.remainingPct, 75);

  service.resetAllWindows('fiveHour');
  snapshot = service.getSnapshot();
  assert.ok(snapshot.models.every((model) => model.fiveHour.remainingPct === 100));
  assert.equal(snapshot.models.find((model) => model.id === 'chatgpt').weekly.remainingPct, 0);

  service.setEnabled(false);
  service.setBottlesVisible(false);
  service.setManualState('error', '测试报错');
  assert.equal(service.getSnapshot().state, 'error');
  service.dispose();

  service = createAiMonitorService(options);
  for (let i = 0; i < 100 && !service.getHttpPort(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(service.getHttpPort() > 0);
  snapshot = service.getSnapshot();
  assert.equal(snapshot.enabled, false);
  assert.equal(snapshot.bottlesVisible, false);
  assert.equal(snapshot.state, 'idle');
  assert.equal(snapshot.models.find((model) => model.id === 'chatgpt').weekly.remainingPct, 0);
});
