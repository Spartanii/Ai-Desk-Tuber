import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  installMonitorHooks,
  readJsonConfigFile,
} from '../scripts/install-ai-monitor-hooks.mjs';

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-hook-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const silentLog = () => {};

test('hook installer preserves user settings, creates backups, and is idempotent', (t) => {
  const home = tempHome(t);
  const agHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
  const settingsPath = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(agHooksPath), { recursive: true });
  const originalAg = { customHook: { enabled: true, Stop: [] } };
  const originalSettings = {
    theme: 'dark',
    hooks: {
      BeforeTool: [{ matcher: 'custom', hooks: [{ type: 'command', command: 'echo custom' }] }],
    },
  };
  fs.writeFileSync(agHooksPath, JSON.stringify(originalAg, null, 2));
  fs.writeFileSync(settingsPath, JSON.stringify(originalSettings, null, 2));
  const backupFiles = () => fs.readdirSync(path.join(home, '.gemini'), { recursive: true })
    .filter((name) => String(name).includes('.bak-'));

  const script = 'C:\\Temp\\pet scripts\\ai-monitor-hook.mjs';
  const first = installMonitorHooks({ homeDir: home, hookScript: script, log: silentLog });
  assert.equal(first.changed.length, 2);
  assert.equal(first.backups.length, 2);
  assert.equal(backupFiles().length, 2);
  for (const backup of first.backups) {
    const original = fs.readFileSync(backup, 'utf8');
    assert.ok(original.includes('custom') || original.includes('echo custom'));
  }

  const ag = JSON.parse(fs.readFileSync(agHooksPath, 'utf8'));
  assert.deepEqual(ag.customHook, originalAg.customHook);
  assert.equal(ag['pet-ai-monitor'].enabled, true);
  assert.match(ag['pet-ai-monitor'].PreToolUse[0].hooks[0].command, /C:\/Temp\/pet scripts\/ai-monitor-hook\.mjs/);
  assert.equal(ag['pet-ai-monitor'].Stop[0].timeout, 3);

  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(settings.theme, 'dark');
  assert.deepEqual(settings.hooks.BeforeTool[0], originalSettings.hooks.BeforeTool[0]);
  assert.equal(settings.hooks.BeforeTool.length, 2);
  assert.equal(settings.hooks.BeforeModel.length, 1);
  assert.equal(settings.hooks.BeforeModel[0].hooks[0].name, 'pet-ai-monitor');
  assert.match(settings.hooks.BeforeModel[0].hooks[0].command, /--event=PreInvocation/);
  assert.equal(settings.hooks.BeforeTool.at(-1).hooks[0].command, `node "C:/Temp/pet scripts/ai-monitor-hook.mjs" --source=gemini --event=PreToolUse`);

  const leftovers = fs.readdirSync(path.join(home, '.gemini'), { recursive: true })
    .filter((name) => String(name).endsWith('.tmp'));
  assert.deepEqual(leftovers, []);

  const second = installMonitorHooks({ homeDir: home, hookScript: script, log: silentLog });
  assert.equal(second.changed.length, 0);
  assert.equal(second.backups.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).hooks.BeforeTool.length, 2);

  const removed = installMonitorHooks({ homeDir: home, hookScript: script, uninstall: true, log: silentLog });
  assert.equal(removed.changed.length, 2);
  const afterAg = JSON.parse(fs.readFileSync(agHooksPath, 'utf8'));
  assert.deepEqual(afterAg, originalAg);
  const afterSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(afterSettings, originalSettings);
});

test('hook installer refuses malformed JSON and leaves both existing files untouched', (t) => {
  const home = tempHome(t);
  const agHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
  const settingsPath = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(agHooksPath), { recursive: true });
  const originalAg = '{\n  "customHook": {"enabled": true}\n}\n';
  const brokenSettings = '{"theme": "dark", "hooks": {'; // deliberately truncated
  fs.writeFileSync(agHooksPath, originalAg);
  fs.writeFileSync(settingsPath, brokenSettings);

  assert.throws(
    () => installMonitorHooks({ homeDir: home, hookScript: 'node-hook.mjs', log: silentLog }),
    /不是有效 JSON|未写入/
  );
  assert.equal(fs.readFileSync(agHooksPath, 'utf8'), originalAg);
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), brokenSettings);
  const names = fs.readdirSync(path.join(home, '.gemini'), { recursive: true }).map(String);
  assert.equal(names.some((name) => name.includes('.bak-') || name.endsWith('.tmp')), false);
  assert.equal(readJsonConfigFile(agHooksPath).data.customHook.enabled, true);
});

test('hook installer rejects invalid existing hook shapes without overwriting settings', (t) => {
  const home = tempHome(t);
  const settingsPath = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const brokenShape = JSON.stringify({ theme: 'dark', hooks: { BeforeModel: 'not-an-array' } });
  fs.writeFileSync(settingsPath, brokenShape);
  assert.throws(
    () => installMonitorHooks({ homeDir: home, hookScript: 'node-hook.mjs', log: silentLog }),
    /必须是数组/
  );
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), brokenShape);
});

test('hook installer CLI entry point runs automatically and targets the supplied user home', (t) => {
  const home = tempHome(t);
  const scriptPath = fileURLToPath(new URL('../scripts/install-ai-monitor-hooks.mjs', import.meta.url));
  const output = execFileSync(
    process.execPath,
    [scriptPath, '--hook-script=C:/Temp/pet/ai-monitor-hook.mjs'],
    {
      env: { ...process.env, USERPROFILE: home, HOME: home },
      encoding: 'utf8',
    }
  );
  assert.match(output, /Installed Antigravity 0-token hooks/);
  assert.match(output, /Installed Gemini CLI 0-token hooks/);
  const hooks = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'));
  assert.ok(hooks['pet-ai-monitor']);
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.ok(settings.hooks.BeforeTool);
});
