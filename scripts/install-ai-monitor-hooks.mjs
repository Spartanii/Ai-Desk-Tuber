#!/usr/bin/env node
/**
 * One-click installer / uninstaller for local 0-token AI Monitor hooks.
 * Safely merges into:
 *   1. Antigravity global hooks: ~/.gemini/config/hooks.json
 *   2. Gemini CLI global settings: ~/.gemini/settings.json
 *
 * Usage:
 *   node scripts/install-ai-monitor-hooks.mjs [--hook-script=<abs-path>] [--uninstall]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const UNINSTALL = args.includes('--uninstall');
const customScriptArg = args.find((a) => a.startsWith('--hook-script='));
const HOOK_SCRIPT = path
  .resolve(
    customScriptArg ? customScriptArg.slice('--hook-script='.length) : path.join(__dirname, 'ai-monitor-hook.mjs')
  )
  .replace(/\\/g, '/');

const HOME = os.homedir();
const ANTIGRAVITY_HOOKS_PATH = path.join(HOME, '.gemini', 'config', 'hooks.json');
const GEMINI_SETTINGS_PATH = path.join(HOME, '.gemini', 'settings.json');

function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function buildAntigravityHookEntry() {
  const cmd = `node "${HOOK_SCRIPT}" --source=antigravity`;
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

function updateAntigravityHooks() {
  const existing = readJsonSafe(ANTIGRAVITY_HOOKS_PATH);
  if (UNINSTALL) {
    if ('pet-ai-monitor' in existing) {
      delete existing['pet-ai-monitor'];
      writeJsonSafe(ANTIGRAVITY_HOOKS_PATH, existing);
      console.log(`[OK] Removed pet-ai-monitor from ${ANTIGRAVITY_HOOKS_PATH}`);
    } else {
      console.log(`[SKIP] Not installed in ${ANTIGRAVITY_HOOKS_PATH}`);
    }
    return;
  }
  existing['pet-ai-monitor'] = buildAntigravityHookEntry();
  writeJsonSafe(ANTIGRAVITY_HOOKS_PATH, existing);
  console.log(`[OK] Installed Antigravity 0-token hooks -> ${ANTIGRAVITY_HOOKS_PATH}`);
}

function updateGeminiCliSettings() {
  const existing = readJsonSafe(GEMINI_SETTINGS_PATH);
  const hooks = existing.hooks && typeof existing.hooks === 'object' ? { ...existing.hooks } : {};
  const tag = 'ai-monitor-hook.mjs';
  const cmd = `node "${HOOK_SCRIPT}" --source=gemini`;

  const eventMap = [
    ['BeforeModel', 'PreInvocation'],
    ['BeforeTool', 'PreToolUse'],
    ['AfterTool', 'PostToolUse'],
    ['AfterAgent', 'Stop'],
  ];

  for (const [geminiEvent, monitorEvent] of eventMap) {
    const prevList = Array.isArray(hooks[geminiEvent]) ? hooks[geminiEvent] : [];
    const cleaned = prevList.filter((entry) => !JSON.stringify(entry).includes(tag));
    if (!UNINSTALL) {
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
    existing.hooks = hooks;
  } else {
    delete existing.hooks;
  }
  writeJsonSafe(GEMINI_SETTINGS_PATH, existing);
  console.log(
    UNINSTALL
      ? `[OK] Removed Gemini CLI hooks from ${GEMINI_SETTINGS_PATH}`
      : `[OK] Installed Gemini CLI 0-token hooks -> ${GEMINI_SETTINGS_PATH}`
  );
}

updateAntigravityHooks();
updateGeminiCliSettings();
