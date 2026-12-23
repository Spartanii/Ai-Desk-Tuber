#!/usr/bin/env node
/**
 * One-click installer / uninstaller for local 0-token AI Monitor hooks.
 * Safely merges into:
 *   1. Antigravity global hooks: ~/.gemini/config/hooks.json
 *   2. Gemini CLI global settings: ~/.gemini/settings.json
 *
 * Existing files are backed up before changes; malformed JSON aborts without
 * overwriting user configuration. Writes use a temp file + atomic rename.
 *
 * Usage:
 *   node scripts/install-ai-monitor-hooks.mjs [--hook-script=<abs-path>] [--uninstall]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_HOOK_SCRIPT = path.join(__dirname, 'ai-monitor-hook.mjs');

const GEMINI_CLI_EVENT_MAP = [
  ['BeforeModel', 'PreInvocation'],
  ['BeforeTool', 'PreToolUse'],
  ['AfterTool', 'PostToolUse'],
  ['AfterAgent', 'Stop'],
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeHookScriptPath(value) {
  const resolved = path.resolve(value || DEFAULT_HOOK_SCRIPT);
  return resolved.replace(/\\/g, '/');
}

export function readJsonConfigFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, data: {} };
    throw new Error(`无法读取配置文件 ${filePath}: ${err && err.message ? err.message : String(err)}`);
  }
  if (!raw.trim()) {
    throw new Error(`配置文件为空，已中止且未写入任何更改: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`配置文件不是有效 JSON，已中止且未写入任何更改: ${filePath} (${err.message})`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`配置文件顶层必须是 JSON 对象，已中止且未写入任何更改: ${filePath}`);
  }
  return { exists: true, data: parsed };
}

function createBackup(filePath) {
  if (!fs.existsSync(filePath)) return '';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let backupPath = `${filePath}.bak-${stamp}`;
  let suffix = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = `${filePath}.bak-${stamp}-${suffix++}`;
  }
  fs.copyFileSync(filePath, backupPath, fs.constants.COPYFILE_EXCL);
  return backupPath;
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  );
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore cleanup failure */ }
    }
    try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup failure */ }
    throw err;
  }
}

export function buildAntigravityHookEntry(hookScript) {
  const cmd = `node "${hookScript}" --source=antigravity`;
  return {
    enabled: true,
    SessionStart: [{ type: 'command', command: cmd, timeout: 3 }],
    PreInvocation: [{ type: 'command', command: cmd, timeout: 3 }],
    PreToolUse: [
      {
        matcher: '*',
        hooks: [{ type: 'command', command: cmd, timeout: 3 }],
      },
    ],
    PostToolUse: [
      {
        matcher: '*',
        hooks: [{ type: 'command', command: cmd, timeout: 3 }],
      },
    ],
    Stop: [{ type: 'command', command: cmd, timeout: 3 }],
  };
}

export function applyAntigravityHookSettings(existing, { hookScript, uninstall = false }) {
  const next = { ...existing };
  if (uninstall) {
    delete next['pet-ai-monitor'];
  } else {
    next['pet-ai-monitor'] = buildAntigravityHookEntry(hookScript);
  }
  return next;
}

export function applyGeminiCliHookSettings(existing, { hookScript, uninstall = false }) {
  const next = { ...existing };
  if (existing.hooks !== undefined && !isPlainObject(existing.hooks)) {
    throw new Error('Gemini CLI 配置的 hooks 字段格式无效，已中止且未写入任何更改');
  }
  const hooks = { ...(existing.hooks || {}) };
  const tag = 'ai-monitor-hook.mjs';
  const cmd = `node "${hookScript}" --source=gemini`;

  for (const [geminiEvent, monitorEvent] of GEMINI_CLI_EVENT_MAP) {
    const prevList = hooks[geminiEvent];
    if (prevList !== undefined && !Array.isArray(prevList)) {
      throw new Error(`Gemini CLI 配置的 hooks.${geminiEvent} 必须是数组，已中止且未写入任何更改`);
    }
    const cleaned = (prevList || []).filter((entry) => !JSON.stringify(entry).includes(tag));
    if (!uninstall) {
      cleaned.push({
        matcher: '*',
        hooks: [
          {
            name: 'pet-ai-monitor',
            type: 'command',
            command: `${cmd} --event=${monitorEvent}`,
            timeout: 3000,
          },
        ],
      });
    }
    if (cleaned.length > 0) {
      hooks[geminiEvent] = cleaned;
    } else {
      delete hooks[geminiEvent];
    }
  }

  if (Object.keys(hooks).length > 0) {
    next.hooks = hooks;
  } else {
    delete next.hooks;
  }
  return next;
}

/**
 * Validates both configuration files first, then backs up each existing file and
 * atomically writes only the files whose content actually changed.
 */
export function installMonitorHooks({
  homeDir = os.homedir(),
  hookScript = DEFAULT_HOOK_SCRIPT,
  uninstall = false,
  log = console.log,
} = {}) {
  const normalizedScript = normalizeHookScriptPath(hookScript);
  const antigravityPath = path.join(homeDir, '.gemini', 'config', 'hooks.json');
  const geminiPath = path.join(homeDir, '.gemini', 'settings.json');

  // Read + transform both configs before touching either file (no partial write on malformed input).
  const antigravityRead = readJsonConfigFile(antigravityPath);
  const geminiRead = readJsonConfigFile(geminiPath);
  const nextAntigravity = applyAntigravityHookSettings(antigravityRead.data, {
    hookScript: normalizedScript,
    uninstall,
  });
  const nextGemini = applyGeminiCliHookSettings(geminiRead.data, {
    hookScript: normalizedScript,
    uninstall,
  });

  const result = {
    antigravityPath,
    geminiPath,
    backups: [],
    changed: [],
  };

  const antigravityChanged = JSON.stringify(nextAntigravity) !== JSON.stringify(antigravityRead.data) ||
    (!uninstall && !antigravityRead.exists);
  if (antigravityChanged) {
    const backup = createBackup(antigravityPath);
    writeJsonAtomic(antigravityPath, nextAntigravity);
    if (backup) result.backups.push(backup);
    result.changed.push(antigravityPath);
    log(
      uninstall
        ? `[OK] Removed pet-ai-monitor from ${antigravityPath}${backup ? ` (backup: ${backup})` : ''}`
        : `[OK] Installed Antigravity 0-token hooks -> ${antigravityPath}${backup ? ` (backup: ${backup})` : ''}`
    );
  } else if (uninstall) {
    log(`[SKIP] Not installed in ${antigravityPath}`);
  } else {
    log(`[OK] Antigravity hooks already up to date -> ${antigravityPath}`);
  }

  const geminiChanged = JSON.stringify(nextGemini) !== JSON.stringify(geminiRead.data) ||
    (!uninstall && !geminiRead.exists);
  if (geminiChanged) {
    const backup = createBackup(geminiPath);
    writeJsonAtomic(geminiPath, nextGemini);
    if (backup) result.backups.push(backup);
    result.changed.push(geminiPath);
    log(
      uninstall
        ? `[OK] Removed Gemini CLI hooks from ${geminiPath}${backup ? ` (backup: ${backup})` : ''}`
        : `[OK] Installed Gemini CLI 0-token hooks -> ${geminiPath}${backup ? ` (backup: ${backup})` : ''}`
    );
  } else if (uninstall) {
    log(`[SKIP] Not installed in ${geminiPath}`);
  } else {
    log(`[OK] Gemini CLI hooks already up to date -> ${geminiPath}`);
  }

  return result;
}

export function runCli(argv = process.argv.slice(2)) {
  const uninstall = argv.includes('--uninstall');
  const customScriptArg = argv.find((arg) => arg.startsWith('--hook-script='));
  const hookScript = customScriptArg
    ? customScriptArg.slice('--hook-script='.length)
    : DEFAULT_HOOK_SCRIPT;
  try {
    installMonitorHooks({ hookScript, uninstall });
  } catch (err) {
    console.error(`[ERROR] ${err && err.message ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

const invokedDirectly = Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);
if (invokedDirectly) runCli();
