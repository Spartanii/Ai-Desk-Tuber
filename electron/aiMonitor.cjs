'use strict';

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const DEFAULT_PORT = Number(process.env.PET_AI_MONITOR_PORT) || 17643;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const AGY_POLL_INTERVAL_MS = 60_000;
const CODEX_POLL_INTERVAL_MS = 60_000;
const DEEPSEEK_POLL_INTERVAL_MS = 5 * 60 * 1000;
const DONE_WAITING_HOLD_MS = 18_000;
const ERROR_HOLD_MS = 12_000;
const ACTIVE_STALE_MS = 95_000;
const AFK_SLEEPY_MS = 15 * 60 * 1000;
const MONITOR_TOKEN_HEADER = 'x-pet-monitor-token';
const MONITOR_TOKEN_RE = /^[a-f0-9]{64}$/;
const MONITOR_TOKEN_RELATIVE_PATH = path.join('.gemini-desk-pet', 'ai-monitor-token');

const VALID_STATES = new Set([
  'idle',
  'thinking',
  'reading',
  'working',
  'waiting_approval',
  'done_waiting',
  'error',
  'sleepy',
]);

function resolveAiMonitorTokenPath() {
  const override = String(process.env.PET_AI_MONITOR_TOKEN_FILE || '').trim();
  return override || path.join(os.homedir(), MONITOR_TOKEN_RELATIVE_PATH);
}

function readValidMonitorToken(tokenPath) {
  try {
    const value = fs.readFileSync(tokenPath, 'utf8').trim();
    return MONITOR_TOKEN_RE.test(value) ? value : '';
  } catch {
    return '';
  }
}

/**
 * Creates a per-user random token once and reuses it across restarts. Only local
 * CLI hooks and the opt-in Tampermonkey reporter read this file; browser pages
 * cannot read it and cannot obtain the token through CORS.
 */
function loadOrCreateMonitorToken(tokenPath = resolveAiMonitorTokenPath(), warnLog) {
  const existing = readValidMonitorToken(tokenPath);
  if (existing) return existing;

  const token = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try {
      fs.chmodSync(tokenPath, 0o600);
    } catch {
      // Windows profile ACLs already restrict access; chmod is best effort there.
    }
    return token;
  } catch (err) {
    // A concurrent launch may have created the file first, or an invalid stale file may exist.
    const raced = readValidMonitorToken(tokenPath);
    if (raced) return raced;
    try {
      fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(tokenPath, 0o600);
      } catch {
        // Best effort on Windows.
      }
      return token;
    } catch (writeErr) {
      if (typeof warnLog === 'function') {
        warnLog(
          `[ai-monitor] token file unavailable (${writeErr.code || writeErr.message || 'write failed'}); hook authentication will fail until storage is writable\n`
        );
      }
      return token;
    }
  }
}

function monitorTokensEqual(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Replaces the shared token atomically. Existing hooks pick up the new value on
 * their next invocation; the Tampermonkey reporter needs the new value pasted.
 */
function rotateMonitorToken(tokenPath = resolveAiMonitorTokenPath(), warnLog) {
  const token = crypto.randomBytes(32).toString('hex');
  const tmpPath = `${tokenPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmpPath, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmpPath, tokenPath);
    try {
      fs.chmodSync(tokenPath, 0o600);
    } catch {
      // Best effort on Windows.
    }
    return token;
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures.
    }
    if (typeof warnLog === 'function') {
      warnLog(`[ai-monitor] token rotation failed: ${err && err.message ? err.message : String(err)}\n`);
    }
    return '';
  }
}

function normalizeAllowedOrigins(input) {
  const origins = new Set();
  if (!Array.isArray(input)) return origins;
  for (const raw of input) {
    if (typeof raw !== 'string' || !raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origins.add(parsed.origin);
    } catch {
      // Ignore malformed origins; they are simply not allowed.
    }
  }
  return origins;
}

function clampPct(value, fallback = 100) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function createDefaultModels(now = Date.now()) {
  return [
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      icon: 'chatgpt',
      accent: '#10B981',
      accentSecondary: '#34D399',
      fiveHour: {
        remainingPct: 100,
        resetAtMs: now + FIVE_HOURS_MS,
        usedCount: 0,
        limitCount: 80,
      },
      weekly: {
        remainingPct: 100,
        resetAtMs: now + ONE_WEEK_MS,
        usedCount: 0,
        limitCount: 500,
      },
      active: false,
    },
    {
      id: 'agy_gemini',
      label: 'AGY · Gemini',
      icon: 'gemini',
      accent: '#7C6BFF',
      accentSecondary: '#38BDF8',
      fiveHour: {
        remainingPct: 100,
        resetAtMs: now + FIVE_HOURS_MS,
        usedCount: 0,
        limitCount: 80,
      },
      weekly: {
        remainingPct: 100,
        resetAtMs: now + ONE_WEEK_MS,
        usedCount: 0,
        limitCount: 600,
      },
      active: true,
    },
    {
      id: 'agy_partner',
      label: 'AGY · GPT/Claude',
      icon: 'gpt',
      accent: '#F59E0B',
      accentSecondary: '#FB923C',
      fiveHour: {
        remainingPct: 100,
        resetAtMs: now + FIVE_HOURS_MS,
        usedCount: 0,
        limitCount: 50,
      },
      weekly: {
        remainingPct: 100,
        resetAtMs: now + ONE_WEEK_MS,
        usedCount: 0,
        limitCount: 350,
      },
      active: false,
    },
    {
      id: 'gemini_cli',
      label: 'Gemini CLI',
      icon: 'cli',
      accent: '#0EA5E9',
      accentSecondary: '#A855F7',
      fiveHour: {
        remainingPct: 100,
        resetAtMs: now + FIVE_HOURS_MS,
        usedCount: 0,
        limitCount: 100,
      },
      weekly: {
        remainingPct: 100,
        resetAtMs: now + ONE_WEEK_MS,
        usedCount: 0,
        limitCount: 1000,
      },
      active: false,
    },
    {
      id: 'deepseek',
      label: 'DeepSeek',
      icon: 'deepseek',
      accent: '#2563EB',
      accentSecondary: '#60A5FA',
      fiveHour: {
        remainingPct: 100,
        resetAtMs: now + FIVE_HOURS_MS,
        usedCount: 0,
        limitCount: 100,
      },
      weekly: {
        remainingPct: 100,
        resetAtMs: now + ONE_WEEK_MS,
        usedCount: 0,
        limitCount: 800,
      },
      active: false,
    },
  ];
}

function inferModelId(modelName, fallback = 'agy_gemini', source = 'antigravity') {
  if (source === 'gemini') return 'gemini_cli';
  if (typeof modelName !== 'string' || !modelName.trim()) return fallback;
  const lower = modelName.toLowerCase();
  if (
    lower === 'chatgpt' ||
    lower === 'agy_gemini' ||
    lower === 'agy_partner' ||
    lower === 'gemini_cli' ||
    lower === 'deepseek'
  ) {
    return lower;
  }
  if (/(deepseek|r1|v3)/.test(lower)) return 'deepseek';
  if (/(chatgpt)/.test(lower)) return 'chatgpt';
  if (/(gemini[-_\s]?cli|cli)/.test(lower)) return 'gemini_cli';
  if (/(gpt|openai|codex|\bo1\b|\bo3\b|\bo4\b|claude|sonnet|opus|haiku|anthropic|3p|partner)/.test(lower)) {
    return 'agy_partner';
  }
  if (/(gemini|neon|carbon|helium|hydrogen|flash|pro|auto)/.test(lower)) return 'agy_gemini';
  return fallback;
}

function inferStateFromTool(toolName) {
  const lower = String(toolName || '').toLowerCase();
  if (/(ask_question|notify_user|confirm|approval|permission)/.test(lower)) {
    return 'waiting_approval';
  }
  if (
    /(read_file|view_file|grep|find_by_name|list_dir|search|inspect|outline|code_item|read_url)/.test(
      lower
    )
  ) {
    return 'reading';
  }
  return 'working';
}

function sanitizeDetail(value, maxLen = 48) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function findAgyBinary() {
  const candidates = [];
  if (process.env.AGY_BIN_PATH) candidates.push(process.env.AGY_BIN_PATH);
  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || os.homedir();
  if (localAppData) {
    candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
  }
  if (userProfile) {
    candidates.push(path.join(userProfile, '.local', 'bin', 'agy.exe'));
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

function parseIsoMs(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    const ms = val > 1e12 ? val : val * 1000;
    return ms > Date.UTC(1972, 0, 1) ? ms : null;
  }
  if (typeof val === 'string') {
    const ms = Date.parse(val.trim());
    if (Number.isFinite(ms) && ms > Date.UTC(1972, 0, 1)) return ms;
  }
  return null;
}

function extractFraction(item) {
  if (!item || typeof item !== 'object') return null;
  for (const key of ['remaining_fraction', 'remainingFraction', 'fraction_remaining', 'fractionRemaining']) {
    if (typeof item[key] === 'number' && Number.isFinite(item[key])) {
      return Math.max(0, Math.min(1, item[key]));
    }
  }
  for (const key of ['remaining_percent', 'remainingPercent', 'percent_remaining', 'percentRemaining', 'remaining']) {
    if (typeof item[key] === 'number' && Number.isFinite(item[key])) {
      const f = item[key] > 1 ? item[key] / 100 : item[key];
      return Math.max(0, Math.min(1, f));
    }
  }
  for (const key of ['used_fraction', 'usedFraction']) {
    if (typeof item[key] === 'number' && Number.isFinite(item[key])) {
      return Math.max(0, Math.min(1, 1 - item[key]));
    }
  }
  for (const key of ['used_percent', 'usedPercent', 'utilization']) {
    if (typeof item[key] === 'number' && Number.isFinite(item[key])) {
      const f = item[key] > 1 ? item[key] / 100 : item[key];
      return Math.max(0, Math.min(1, 1 - f));
    }
  }
  return null;
}

function extractResetMs(item) {
  if (!item || typeof item !== 'object') return null;
  for (const key of ['reset_time', 'resetTime', 'resets_at', 'resetsAt', 'reset_at', 'resetAt', 'next_reset', 'nextReset']) {
    if (item[key] !== undefined && item[key] !== null && item[key] !== '') {
      const parsed = parseIsoMs(item[key]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function extractJsonObject(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // try NDJSON / slice fallback
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let best = null;
  for (const ln of lines) {
    if (!ln.startsWith('{')) continue;
    try {
      const obj = JSON.parse(ln);
      if (obj && typeof obj === 'object') {
        best = obj;
        if ('data' in obj || 'groups' in obj || 'buckets' in obj || 'command' in obj) return obj;
      }
    } catch {
      // ignore non-json line
    }
  }
  if (best) return best;
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s !== -1 && e > s) {
    try {
      return JSON.parse(text.slice(s, e + 1));
    } catch {
      return null;
    }
  }
  return null;
}

function parseAgyUsageToModelUpdates(payload) {
  let root = payload;
  if (root && typeof root.command === 'object') root = root.command;
  for (const key of ['command_result', 'result', 'data']) {
    if (root && typeof root[key] === 'object') root = root[key];
  }
  if (!root || typeof root !== 'object') return [];

  const groups = root.groups || root.model_groups || root.modelGroups;
  const updates = new Map();

  function recordWindow(targetIds, isWeekly, pct, resetAtMs) {
    for (const id of targetIds) {
      const entry = updates.get(id) || { modelId: id };
      if (isWeekly) {
        if (entry.weeklyRemainingPct === undefined || pct < entry.weeklyRemainingPct) {
          entry.weeklyRemainingPct = pct;
        }
        if (resetAtMs) entry.weeklyResetAtMs = resetAtMs;
      } else {
        if (entry.fiveHourRemainingPct === undefined || pct < entry.fiveHourRemainingPct) {
          entry.fiveHourRemainingPct = pct;
        }
        if (resetAtMs) entry.fiveHourResetAtMs = resetAtMs;
      }
      updates.set(id, entry);
    }
  }

  function classifyGroupTargets(text) {
    const low = String(text || '').toLowerCase();
    if (/(claude|gpt|openai|codex|anthropic|3p|partner|third)/.test(low)) return ['agy_partner'];
    if (/(gemini|neon|carbon|helium|hydrogen|flash|pro)/.test(low)) return ['agy_gemini'];
    return ['agy_gemini'];
  }

  function isWeeklyBucket(bucketText, groupText) {
    const low = `${bucketText} ${groupText}`.toLowerCase();
    return /(weekly|week|每周|7d)/.test(low);
  }

  if (Array.isArray(groups)) {
    for (const g of groups) {
      if (!g || typeof g !== 'object') continue;
      const gText = `${g.id || ''} ${g.name || ''} ${g.title || ''} ${g.label || ''} ${g.description || ''}`;
      const gTargets = classifyGroupTargets(gText);
      const rawBuckets = g.buckets || g.models || g.items;
      const bucketList = Array.isArray(rawBuckets) && rawBuckets.length > 0 ? rawBuckets : [g];
      for (const b of bucketList) {
        if (!b || typeof b !== 'object') continue;
        const frac = extractFraction(b);
        if (frac === null) continue;
        const bText = `${b.id || ''} ${b.window || ''} ${b.display_name || ''} ${b.displayName || ''} ${b.label || ''} ${b.name || ''}`;
        const pct = clampPct(frac * 100, 100);
        const resetMs = extractResetMs(b);
        const bSpecific = /(gpt|openai|codex|claude|anthropic|sonnet|opus|3p|partner)/.test(bText.toLowerCase())
          ? ['agy_partner']
          : /(gemini|neon|carbon|helium|hydrogen)/.test(bText.toLowerCase())
            ? ['agy_gemini']
            : gTargets;
        recordWindow(bSpecific, isWeeklyBucket(bText, gText), pct, resetMs);
      }
    }
  }

  return Array.from(updates.values());
}

function collectRecentJsonlFiles(rootDir, maxDepth = 4) {
  const results = [];
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(full);
          results.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  walk(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

function readTailUtf8(filePath, maxBytes = 96 * 1024) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    const len = Math.min(st.size, maxBytes);
    if (len <= 0) return '';
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function readLatestCodexRateLimits() {
  const userProfile = process.env.USERPROFILE || os.homedir();
  const codexHome = process.env.CODEX_HOME || path.join(userProfile, '.codex');
  const sessionsDir = path.join(codexHome, 'sessions');
  if (!fs.existsSync(sessionsDir)) return null;

  const files = collectRecentJsonlFiles(sessionsDir, 4).slice(0, 6);
  for (const file of files) {
    const tail = readTailUtf8(file.path, 128 * 1024);
    if (!tail) continue;
    const lines = tail.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const ln = lines[i].trim();
      if (!ln || !ln.includes('rate_limits')) continue;
      try {
        const obj = JSON.parse(ln);
        const rl = obj?.payload?.rate_limits || obj?.rate_limits || obj?.info?.rate_limits;
        if (!rl || typeof rl !== 'object') continue;
        const primary = rl.primary;
        const secondary = rl.secondary;
        const nowMs = Date.now();
        const out = { modelId: 'chatgpt' };
        let hasData = false;
        if (primary && typeof primary === 'object') {
          const resetMs = extractResetMs(primary);
          if (resetMs && resetMs <= nowMs) {
            // The recorded 5-hour window has already expired -> quota is reset to 100%
            out.fiveHourRemainingPct = 100;
            hasData = true;
          } else {
            if (typeof primary.used_percent === 'number' && Number.isFinite(primary.used_percent)) {
              out.fiveHourRemainingPct = clampPct(100 - primary.used_percent, 100);
              hasData = true;
            } else {
              const frac = extractFraction(primary);
              if (frac !== null) {
                out.fiveHourRemainingPct = clampPct(frac * 100, 100);
                hasData = true;
              }
            }
            if (resetMs) out.fiveHourResetAtMs = resetMs;
          }
        }
        if (secondary && typeof secondary === 'object') {
          const resetMs = extractResetMs(secondary);
          if (resetMs && resetMs <= nowMs) {
            // The recorded weekly window has already expired -> quota is reset to 100%
            out.weeklyRemainingPct = 100;
            hasData = true;
          } else {
            if (typeof secondary.used_percent === 'number' && Number.isFinite(secondary.used_percent)) {
              out.weeklyRemainingPct = clampPct(100 - secondary.used_percent, 100);
              hasData = true;
            } else {
              const frac = extractFraction(secondary);
              if (frac !== null) {
                out.weeklyRemainingPct = clampPct(frac * 100, 100);
                hasData = true;
              }
            }
            if (resetMs) out.weeklyResetAtMs = resetMs;
          }
        }
        if (hasData) return out;
      } catch {
        // ignore partial/invalid line
      }
    }
  }
  return null;
}

function createAiMonitorService(options = {}) {
  const {
    storageDir,
    onUpdate,
    warnLog,
    secretStore = null,
    allowedOrigins = [],
    tokenPath = resolveAiMonitorTokenPath(),
    token: suppliedToken,
    port: requestedPort,
  } = options;
  const statePath = path.join(storageDir, 'ai-monitor-state.json');
  const now = Date.now();
  let server = null;
  let tickTimer = null;
  let agyPollTimer = null;
  let agyPollInFlight = false;
  let codexPollTimer = null;
  let deepseekPollTimer = null;
  let deepseekPollInFlight = false;
  let saveTimer = null;
  let httpPort =
    Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535
      ? requestedPort
      : DEFAULT_PORT;
  let authToken = MONITOR_TOKEN_RE.test(String(suppliedToken || ''))
    ? String(suppliedToken)
    : loadOrCreateMonitorToken(tokenPath, warnLog);
  const allowedOriginSet = normalizeAllowedOrigins(allowedOrigins);
  const startupTimers = [];
  let deepseekKeyPersisted = false;
  let legacyPlaintextKeyNeedsMigration = false;
  let warnedCryptoFailure = false;

  const deepseekConfig = {
    apiKey: (process.env.DEEPSEEK_API_KEY || '').trim(),
    budgetCny: Math.max(1, Number(process.env.DEEPSEEK_BUDGET) || 50),
  };

  const snapshot = {
    enabled: true,
    bottlesVisible: true,
    state: 'idle',
    source: 'antigravity',
    activeModelId: 'agy_gemini',
    toolName: undefined,
    detail: undefined,
    updatedAtMs: now,
    stateEnteredAtMs: now,
    httpPort,
    models: createDefaultModels(now),
  };

  function warnCryptoOnce(message) {
    if (warnedCryptoFailure) return;
    warnedCryptoFailure = true;
    if (typeof warnLog === 'function') warnLog(`[ai-monitor] ${message}\n`);
  }

  function encryptDeepSeekKey(plainKey) {
    if (!plainKey || !secretStore || typeof secretStore.encryptString !== 'function') return '';
    try {
      if (
        typeof secretStore.isAvailable === 'function' &&
        !secretStore.isAvailable()
      ) {
        return '';
      }
      const encrypted = secretStore.encryptString(plainKey);
      if (Buffer.isBuffer(encrypted) && encrypted.length > 0) {
        return encrypted.toString('base64');
      }
      if (encrypted instanceof Uint8Array && encrypted.length > 0) {
        return Buffer.from(encrypted).toString('base64');
      }
    } catch (err) {
      warnCryptoOnce(`DeepSeek API key encryption failed: ${err && err.message ? err.message : String(err)}`);
    }
    return '';
  }

  function decryptDeepSeekKey(encoded) {
    if (!encoded || !secretStore || typeof secretStore.decryptString !== 'function') return '';
    try {
      if (
        typeof secretStore.isAvailable === 'function' &&
        !secretStore.isAvailable()
      ) {
        return '';
      }
      const decrypted = secretStore.decryptString(Buffer.from(encoded, 'base64'));
      return typeof decrypted === 'string' ? decrypted.trim() : '';
    } catch (err) {
      warnCryptoOnce(`DeepSeek API key decryption failed: ${err && err.message ? err.message : String(err)}`);
      return '';
    }
  }

  function loadPersistedState() {
    try {
      const raw = fs.readFileSync(statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed.enabled === 'boolean') snapshot.enabled = parsed.enabled;
      if (typeof parsed.bottlesVisible === 'boolean') {
        snapshot.bottlesVisible = parsed.bottlesVisible;
      }
      if (typeof parsed.activeModelId === 'string' && parsed.activeModelId) {
        snapshot.activeModelId = inferModelId(parsed.activeModelId, 'agy_gemini');
      }
      if (parsed.deepseekConfig && typeof parsed.deepseekConfig === 'object') {
        let loadedEncryptedKey = false;
        if (typeof parsed.deepseekConfig.apiKeyEncrypted === 'string' && parsed.deepseekConfig.apiKeyEncrypted) {
          const decrypted = decryptDeepSeekKey(parsed.deepseekConfig.apiKeyEncrypted);
          if (decrypted) {
            deepseekConfig.apiKey = decrypted;
            deepseekKeyPersisted = true;
            loadedEncryptedKey = true;
          }
        }
        // Legacy plaintext state is loaded only so it can be migrated to OS encryption and removed.
        if (
          !loadedEncryptedKey &&
          typeof parsed.deepseekConfig.apiKey === 'string' &&
          parsed.deepseekConfig.apiKey.trim()
        ) {
          deepseekConfig.apiKey = parsed.deepseekConfig.apiKey.trim();
          deepseekKeyPersisted = false;
          legacyPlaintextKeyNeedsMigration = true;
        }
        if (Number.isFinite(parsed.deepseekConfig.budgetCny) && parsed.deepseekConfig.budgetCny > 0) {
          deepseekConfig.budgetCny = Math.max(1, Number(parsed.deepseekConfig.budgetCny));
        }
      }
      if (Array.isArray(parsed.models) && parsed.models.length > 0) {
        const defaults = createDefaultModels(Date.now());
        snapshot.models = defaults.map((def) => {
          const saved = parsed.models.find((m) => m && m.id === def.id);
          if (!saved) return def;
          return {
            ...def,
            active: def.id === snapshot.activeModelId,
            ...(typeof saved.balanceText === 'string' ? { balanceText: saved.balanceText } : {}),
            fiveHour: {
              ...def.fiveHour,
              ...(saved.fiveHour || {}),
              remainingPct: clampPct(saved.fiveHour?.remainingPct, def.fiveHour.remainingPct),
              resetAtMs:
                Number.isFinite(saved.fiveHour?.resetAtMs) && saved.fiveHour.resetAtMs > 0
                  ? saved.fiveHour.resetAtMs
                  : def.fiveHour.resetAtMs,
            },
            weekly: {
              ...def.weekly,
              ...(saved.weekly || {}),
              remainingPct: clampPct(saved.weekly?.remainingPct, def.weekly.remainingPct),
              resetAtMs:
                Number.isFinite(saved.weekly?.resetAtMs) && saved.weekly.resetAtMs > 0
                  ? saved.weekly.resetAtMs
                  : def.weekly.resetAtMs,
            },
          };
        });
      }
    } catch {
      // First run or unreadable file; keep defaults
    }
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveStateNow();
    }, 350);
  }

  function saveStateNow() {
    try {
      const persistedDeepseek = { budgetCny: deepseekConfig.budgetCny };
      let nextKeyPersisted = false;
      if (deepseekConfig.apiKey) {
        const encrypted = encryptDeepSeekKey(deepseekConfig.apiKey);
        if (encrypted) {
          persistedDeepseek.apiKeyEncrypted = encrypted;
          persistedDeepseek.keyProtection = 'safeStorage';
          nextKeyPersisted = true;
        }
      }
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      fs.writeFileSync(
        statePath,
        JSON.stringify(
          {
            enabled: snapshot.enabled,
            bottlesVisible: snapshot.bottlesVisible,
            activeModelId: snapshot.activeModelId,
            deepseekConfig: persistedDeepseek,
            models: snapshot.models,
          },
          null,
          2
        ),
        { encoding: 'utf8', mode: 0o600 }
      );
      legacyPlaintextKeyNeedsMigration = false;
      const persistedChanged = nextKeyPersisted !== deepseekKeyPersisted;
      deepseekKeyPersisted = nextKeyPersisted;
      if (persistedChanged) emitUpdate();
    } catch {
      // Ignore persistence failures; the in-memory key remains available for this run.
    }
  }

  function emitUpdate() {
    snapshot.httpPort = httpPort;
    if (typeof onUpdate === 'function') {
      onUpdate(getSnapshot());
    }
  }

  function getSnapshot() {
    return {
      ...snapshot,
      deepseekConfigured: Boolean(deepseekConfig.apiKey),
      deepseekKeyPersisted: Boolean(deepseekConfig.apiKey && deepseekKeyPersisted),
      deepseekBudgetCny: deepseekConfig.budgetCny,
      models: snapshot.models.map((m) => ({
        ...m,
        fiveHour: { ...m.fiveHour },
        weekly: { ...m.weekly },
      })),
    };
  }

  function setState(nextState, opts = {}) {
    if (!VALID_STATES.has(nextState)) return;
    const ts = Date.now();
    const changedState = snapshot.state !== nextState;
    snapshot.state = nextState;
    if (opts.source) snapshot.source = opts.source;
    snapshot.toolName = opts.toolName;
    snapshot.detail = sanitizeDetail(opts.detail);
    snapshot.updatedAtMs = ts;
    if (changedState) {
      snapshot.stateEnteredAtMs = ts;
    }
    emitUpdate();
  }

  function activateModel(modelId, consumeInvocation = false) {
    const target = snapshot.models.find((m) => m.id === modelId);
    if (!target) return;
    snapshot.activeModelId = target.id;
    for (const m of snapshot.models) {
      m.active = m.id === target.id;
    }
    if (consumeInvocation) {
      const fiveCap = Math.max(10, Number(target.fiveHour.limitCount) || 60);
      const weekCap = Math.max(50, Number(target.weekly.limitCount) || 400);
      target.fiveHour.usedCount = (Number(target.fiveHour.usedCount) || 0) + 1;
      target.weekly.usedCount = (Number(target.weekly.usedCount) || 0) + 1;
      target.fiveHour.remainingPct = clampPct(
        target.fiveHour.remainingPct - 100 / fiveCap,
        target.fiveHour.remainingPct
      );
      target.weekly.remainingPct = clampPct(
        target.weekly.remainingPct - 100 / weekCap,
        target.weekly.remainingPct
      );
      scheduleSave();
    }
  }

  let focusedSessionId = null;
  let focusedSessionUpdatedAtMs = 0;
  const FOCUS_STALE_MS = 45 * 1000;

  function extractSessionMeta(payload, source) {
    const rawId =
      payload.conversationId ||
      payload.conversation_id ||
      payload.sessionId ||
      payload.session_id ||
      payload.cascadeId ||
      payload.cascade_id ||
      payload.trajectoryId ||
      payload.trajectory_id ||
      payload.threadId ||
      payload.thread_id ||
      '';
    const sessionId = typeof rawId === 'string' && rawId.trim() ? `${source}:${rawId.trim()}` : '';
    const isSubagent = Boolean(
      payload.isSubagent ||
        payload.is_subagent ||
        payload.subagent ||
        payload.parentConversationId ||
        payload.parent_conversation_id ||
        payload.parentSessionId ||
        payload.parent_session_id
    );
    return { sessionId, isSubagent };
  }

  function shouldSyncVisualState(sessionId, isSubagent, isUserTurnStart) {
    // Subagents run in the background and should never hijack the foreground conversation's animation
    if (isSubagent) return false;
    // Payloads without any session identifier fall back to normal behavior
    if (!sessionId) return true;

    const now = Date.now();
    // Explicit new user turn / session focus always claims foreground focus
    if (isUserTurnStart) {
      focusedSessionId = sessionId;
      focusedSessionUpdatedAtMs = now;
      return true;
    }

    // No focused session yet, or same session -> sync
    if (!focusedSessionId || focusedSessionId === sessionId) {
      focusedSessionId = sessionId;
      focusedSessionUpdatedAtMs = now;
      return true;
    }

    // Different session sending mid-turn / stop events: only yield focus if the current focused
    // conversation is already idle/done or has gone quiet for > 45s.
    const focusBusy =
      snapshot.state === 'thinking' ||
      snapshot.state === 'reading' ||
      snapshot.state === 'working' ||
      snapshot.state === 'waiting_approval';
    const focusStale = now - focusedSessionUpdatedAtMs >= FOCUS_STALE_MS;
    if (!focusBusy || focusStale) {
      focusedSessionId = sessionId;
      focusedSessionUpdatedAtMs = now;
      return true;
    }

    // Background parallel conversation while current conversation is active -> ignore visual state change
    return false;
  }

  function handleHookPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    const source =
      payload.source === 'gemini' || payload.source === 'other' ? payload.source : 'antigravity';
    const rawEvent = String(payload.hookEventName || payload.event || '').trim();
    const modelId = inferModelId(payload.modelName || payload.model, snapshot.activeModelId, source);
    const { sessionId, isSubagent } = extractSessionMeta(payload, source);

    // Explicit direct state override
    if (typeof payload.state === 'string' && VALID_STATES.has(payload.state)) {
      activateModel(modelId, false);
      if (shouldSyncVisualState(sessionId, isSubagent, false)) {
        setState(payload.state, {
          source,
          toolName: payload.toolName,
          detail: payload.detail,
        });
      }
      return;
    }

    if (rawEvent === 'SessionStart') {
      activateModel(modelId, false);
      if (shouldSyncVisualState(sessionId, isSubagent, true)) {
        setState('idle', { source, detail: '会话已就绪' });
      }
      return;
    }

    if (rawEvent === 'PreInvocation') {
      // Always track quota usage across all tasks, but only animate the focused conversation
      activateModel(modelId, true);
      if (shouldSyncVisualState(sessionId, isSubagent, true)) {
        setState('thinking', {
          source,
          detail: sanitizeDetail(payload.detail) || '深度思考中…',
        });
      }
      return;
    }

    if (rawEvent === 'PreToolUse') {
      const toolName = String(payload.toolCall?.name || payload.toolName || 'tool');
      const nextState = inferStateFromTool(toolName);
      activateModel(modelId, false);
      if (!shouldSyncVisualState(sessionId, isSubagent, false)) return;
      const argHint =
        payload.toolCall?.args?.Path ||
        payload.toolCall?.args?.TargetFile ||
        payload.toolCall?.args?.CommandLine ||
        payload.detail;
      const shortArg =
        typeof argHint === 'string' ? path.basename(argHint.split(/\s+/)[0] || argHint) : '';
      const detail =
        nextState === 'reading'
          ? `查看 ${shortArg || toolName}`
          : nextState === 'waiting_approval'
            ? '等待你的回复或确认'
            : `执行 ${shortArg || toolName}`;
      setState(nextState, { source, toolName, detail });
      return;
    }

    if (rawEvent === 'PostToolUse' || rawEvent === 'PostInvocation') {
      activateModel(modelId, false);
      if (!shouldSyncVisualState(sessionId, isSubagent, false)) return;
      setState('thinking', { source, detail: '整理结果中…' });
      return;
    }

    if (rawEvent === 'Stop') {
      activateModel(modelId, false);
      if (!shouldSyncVisualState(sessionId, isSubagent, false)) return;
      setState('done_waiting', { source, detail: '完成啦 · 吹吹热茶等你' });
      return;
    }

    if (rawEvent === 'Error' || rawEvent === 'RateLimit') {
      activateModel(modelId, false);
      if (!shouldSyncVisualState(sessionId, isSubagent, false)) return;
      setState('error', {
        source,
        detail: sanitizeDetail(payload.detail) || (rawEvent === 'RateLimit' ? '触发限流提醒' : '任务异常中断'),
      });
    }
  }

  function patchQuota(patch) {
    if (!patch || typeof patch !== 'object') return false;
    const modelId = inferModelId(patch.modelId || patch.id, '');
    const target = snapshot.models.find((m) => m.id === modelId);
    if (!target) return false;
    const ts = Date.now();

    if (patch.resetFiveHour) {
      target.fiveHour.remainingPct = 100;
      target.fiveHour.usedCount = 0;
      target.fiveHour.resetAtMs = ts + FIVE_HOURS_MS;
    }
    if (patch.resetWeekly) {
      target.weekly.remainingPct = 100;
      target.weekly.usedCount = 0;
      target.weekly.resetAtMs = ts + ONE_WEEK_MS;
    }
    if (typeof patch.consume === 'number' && Number.isFinite(patch.consume) && patch.consume > 0) {
      const steps = Math.round(patch.consume);
      const fiveCap = Math.max(10, Number(target.fiveHour.limitCount) || 60);
      const weekCap = Math.max(50, Number(target.weekly.limitCount) || 400);
      target.fiveHour.usedCount = (Number(target.fiveHour.usedCount) || 0) + steps;
      target.weekly.usedCount = (Number(target.weekly.usedCount) || 0) + steps;
      target.fiveHour.remainingPct = clampPct(
        target.fiveHour.remainingPct - (100 * steps) / fiveCap,
        target.fiveHour.remainingPct
      );
      target.weekly.remainingPct = clampPct(
        target.weekly.remainingPct - (100 * steps) / weekCap,
        target.weekly.remainingPct
      );
    }
    if (typeof patch.fiveHourRemainingPct === 'number') {
      target.fiveHour.remainingPct = clampPct(patch.fiveHourRemainingPct, target.fiveHour.remainingPct);
    }
    if (typeof patch.deltaFiveHourPct === 'number') {
      target.fiveHour.remainingPct = clampPct(
        target.fiveHour.remainingPct + patch.deltaFiveHourPct,
        target.fiveHour.remainingPct
      );
    }
    if (typeof patch.weeklyRemainingPct === 'number') {
      target.weekly.remainingPct = clampPct(patch.weeklyRemainingPct, target.weekly.remainingPct);
    }
    if (typeof patch.deltaWeeklyPct === 'number') {
      target.weekly.remainingPct = clampPct(
        target.weekly.remainingPct + patch.deltaWeeklyPct,
        target.weekly.remainingPct
      );
    }
    if (Number.isFinite(patch.fiveHourResetAtMs) && patch.fiveHourResetAtMs > ts) {
      target.fiveHour.resetAtMs = patch.fiveHourResetAtMs;
    }
    if (Number.isFinite(patch.weeklyResetAtMs) && patch.weeklyResetAtMs > ts) {
      target.weekly.resetAtMs = patch.weeklyResetAtMs;
    }
    if (typeof patch.balanceText === 'string') {
      target.balanceText = patch.balanceText;
    }

    snapshot.updatedAtMs = ts;
    scheduleSave();
    emitUpdate();
    return true;
  }

  function resetAllWindows(scope) {
    const ts = Date.now();
    for (const m of snapshot.models) {
      if (scope === 'fiveHour' || scope === 'all') {
        m.fiveHour.remainingPct = 100;
        m.fiveHour.usedCount = 0;
        m.fiveHour.resetAtMs = ts + FIVE_HOURS_MS;
      }
      if (scope === 'weekly' || scope === 'all') {
        m.weekly.remainingPct = 100;
        m.weekly.usedCount = 0;
        m.weekly.resetAtMs = ts + ONE_WEEK_MS;
      }
    }
    snapshot.updatedAtMs = ts;
    scheduleSave();
    emitUpdate();
  }

  function stepTimers() {
    const ts = Date.now();
    let dirty = false;

    // 1. Roll over expired 5h / weekly quota windows automatically
    for (const m of snapshot.models) {
      if (ts >= m.fiveHour.resetAtMs) {
        m.fiveHour.remainingPct = 100;
        m.fiveHour.usedCount = 0;
        m.fiveHour.resetAtMs = ts + FIVE_HOURS_MS;
        dirty = true;
      }
      if (ts >= m.weekly.resetAtMs) {
        m.weekly.remainingPct = 100;
        m.weekly.usedCount = 0;
        m.weekly.resetAtMs = ts + ONE_WEEK_MS;
        dirty = true;
      }
    }
    if (dirty) scheduleSave();

    // 2. Automatic state timeouts
    const sinceUpdate = ts - snapshot.updatedAtMs;
    const sinceEntered = ts - snapshot.stateEnteredAtMs;
    if (snapshot.state === 'done_waiting' && sinceEntered >= DONE_WAITING_HOLD_MS) {
      snapshot.state = 'idle';
      snapshot.detail = undefined;
      snapshot.toolName = undefined;
      snapshot.stateEnteredAtMs = ts;
      dirty = true;
    } else if (snapshot.state === 'error' && sinceEntered >= ERROR_HOLD_MS) {
      snapshot.state = 'idle';
      snapshot.detail = undefined;
      snapshot.stateEnteredAtMs = ts;
      dirty = true;
    } else if (
      (snapshot.state === 'thinking' ||
        snapshot.state === 'reading' ||
        snapshot.state === 'working') &&
      sinceUpdate >= ACTIVE_STALE_MS
    ) {
      snapshot.state = 'idle';
      snapshot.detail = undefined;
      snapshot.toolName = undefined;
      snapshot.stateEnteredAtMs = ts;
      dirty = true;
    }
    // Note: when Antigravity/Gemini are closed, stay in relaxed 'idle' (handled by idleLifestyle:
    // daily micro-behaviors, daydreaming, occasional tea & short catnaps). Full 'sleepy' mode is
    // triggered only by actual desktop mouse inactivity (setDesktopSleepy) or manual preview.

    if (dirty) emitUpdate();
  }

  function readJsonBody(req, maxBytes = 64 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new Error('Body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          resolve(text ? JSON.parse(text) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function startHttpServer() {
    server = http.createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      const originAllowed = Boolean(requestOrigin && allowedOriginSet.has(requestOrigin));
      if (originAllowed) {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Pet-Monitor-Token');
        res.setHeader('Access-Control-Max-Age', '600');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        if (!originAllowed) {
          res.writeHead(403);
          res.end(JSON.stringify({ ok: false, error: 'origin_not_allowed' }));
          return;
        }
        res.writeHead(204);
        res.end();
        return;
      }
      if (!monitorTokensEqual(req.headers[MONITOR_TOKEN_HEADER], authToken)) {
        res.setHeader('WWW-Authenticate', 'PetMonitorToken realm="ai-monitor"');
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        return;
      }
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (req.method === 'GET' && url.pathname === '/status') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, snapshot: getSnapshot() }));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/event') {
          if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
            res.writeHead(415);
            res.end(JSON.stringify({ ok: false, error: 'application_json_required' }));
            return;
          }
          const body = await readJsonBody(req);
          handleHookPayload(body);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, state: snapshot.state }));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/quota') {
          if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
            res.writeHead(415);
            res.end(JSON.stringify({ ok: false, error: 'application_json_required' }));
            return;
          }
          const body = await readJsonBody(req);
          const updated = Array.isArray(body.models)
            ? body.models.some((p) => patchQuota(p))
            : patchQuota(body);
          res.writeHead(updated ? 200 : 400);
          res.end(JSON.stringify({ ok: updated, snapshot: getSnapshot() }));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/config/deepseek') {
          if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
            res.writeHead(415);
            res.end(JSON.stringify({ ok: false, error: 'application_json_required' }));
            return;
          }
          const body = await readJsonBody(req);
          setDeepSeekConfig(body);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, snapshot: getSnapshot() }));
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'not_found' }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: err && err.message ? err.message : 'bad_request' }));
      }
    });

    server.on('error', (err) => {
      if (typeof warnLog === 'function') {
        warnLog(
          `[ai-monitor] local bridge unavailable on 127.0.0.1:${httpPort}: ${err && err.message ? err.message : String(err)}\n`
        );
      }
    });

    try {
      server.listen(httpPort, '127.0.0.1', () => {
        const address = server && typeof server.address === 'function' ? server.address() : null;
        if (address && typeof address === 'object' && Number.isInteger(address.port) && address.port > 0) {
          httpPort = address.port;
          snapshot.httpPort = httpPort;
          emitUpdate();
        }
      });
    } catch {
      // Ignore listen failures
    }
  }

  function refreshAgyQuota() {
    if (agyPollInFlight) return;
    agyPollInFlight = true;
    const agyBin = findAgyBinary();
    execFile(
      agyBin,
      ['usage', '--json'],
      { timeout: 20_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        agyPollInFlight = false;
        if (err || !stdout) return;
        const payload = extractJsonObject(stdout);
        if (!payload) return;
        const updates = parseAgyUsageToModelUpdates(payload);
        if (updates.length === 0) return;
        let changed = false;
        for (const u of updates) {
          if (patchQuota(u)) changed = true;
        }
        if (changed) {
          snapshot.updatedAtMs = Date.now();
          emitUpdate();
        }
      }
    );
  }

  function refreshCodexQuota() {
    const update = readLatestCodexRateLimits();
    if (!update) return;
    if (patchQuota(update)) {
      snapshot.updatedAtMs = Date.now();
      emitUpdate();
    }
  }

  function refreshDeepSeekBalance() {
    const apiKey = (deepseekConfig.apiKey || process.env.DEEPSEEK_API_KEY || '').trim();
    if (!apiKey || deepseekPollInFlight) return;
    deepseekPollInFlight = true;

    const req = https.request(
      {
        hostname: 'api.deepseek.com',
        path: '/user/balance',
        method: 'GET',
        timeout: 15_000,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          deepseekPollInFlight = false;
          if (res.statusCode !== 200) return;
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const infos = Array.isArray(data.balance_infos) ? data.balance_infos : [];
            const primary = infos.find((i) => i.currency === 'CNY') || infos[0];
            if (!primary) return;
            const totalBalance = Number(primary.total_balance);
            if (!Number.isFinite(totalBalance)) return;
            const budget = Math.max(1, Number(deepseekConfig.budgetCny) || 50);
            const pct = clampPct((totalBalance / budget) * 100, 100);
            const sym = primary.currency === 'USD' ? '$' : '¥';
            patchQuota({
              modelId: 'deepseek',
              fiveHourRemainingPct: pct,
              weeklyRemainingPct: pct,
              balanceText: `${sym}${totalBalance.toFixed(2)}`,
            });
          } catch {
            // ignore parse errors
          }
        });
      }
    );
    req.on('timeout', () => {
      deepseekPollInFlight = false;
      req.destroy();
    });
    req.on('error', () => {
      deepseekPollInFlight = false;
    });
    req.end();
  }

  function setDeepSeekConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.clearApiKey === true) {
      deepseekConfig.apiKey = '';
      deepseekKeyPersisted = false;
    } else if (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) {
      deepseekConfig.apiKey = cfg.apiKey.trim();
      deepseekKeyPersisted = false;
    }
    if (Number.isFinite(cfg.budgetCny) && Number(cfg.budgetCny) > 0) {
      deepseekConfig.budgetCny = Math.max(1, Number(cfg.budgetCny));
    }
    scheduleSave();
    emitUpdate();
    if (deepseekConfig.apiKey) {
      refreshDeepSeekBalance();
    }
  }

  function refreshAllQuotas() {
    refreshAgyQuota();
    refreshCodexQuota();
    refreshDeepSeekBalance();
  }

  loadPersistedState();
  if (legacyPlaintextKeyNeedsMigration) scheduleSave();
  startHttpServer();
  tickTimer = setInterval(stepTimers, 2000);
  // Sync live Antigravity, Codex, and DeepSeek quotas on startup and periodically
  startupTimers.push(setTimeout(refreshAgyQuota, 800));
  startupTimers.push(setTimeout(refreshCodexQuota, 1100));
  startupTimers.push(setTimeout(refreshDeepSeekBalance, 1500));
  agyPollTimer = setInterval(refreshAgyQuota, AGY_POLL_INTERVAL_MS);
  codexPollTimer = setInterval(refreshCodexQuota, CODEX_POLL_INTERVAL_MS);
  deepseekPollTimer = setInterval(refreshDeepSeekBalance, DEEPSEEK_POLL_INTERVAL_MS);

  return {
    getSnapshot,
    getHttpPort: () => httpPort,
    refreshAgyQuota,
    refreshCodexQuota,
    refreshDeepSeekBalance,
    refreshAllQuotas,
    setDeepSeekConfig,
    rotateToken() {
      const nextToken = rotateMonitorToken(tokenPath, warnLog);
      if (!nextToken) return false;
      authToken = nextToken;
      emitUpdate();
      return true;
    },
    setEnabled(next) {
      snapshot.enabled = Boolean(next);
      scheduleSave();
      emitUpdate();
    },
    setBottlesVisible(next) {
      snapshot.bottlesVisible = Boolean(next);
      scheduleSave();
      emitUpdate();
    },
    setManualState(state, detail) {
      setState(state, { source: 'antigravity', detail });
    },
    setDesktopSleepy(isSleepy) {
      if (isSleepy) {
        if (snapshot.state === 'idle') {
          setState('sleepy', { source: snapshot.source, detail: 'Zzz… 休息中' });
        }
      } else if (snapshot.state === 'sleepy') {
        setState('idle', { source: snapshot.source, detail: undefined });
      }
    },
    patchQuota,
    resetAllWindows,
    dispose() {
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      if (agyPollTimer) {
        clearInterval(agyPollTimer);
        agyPollTimer = null;
      }
      if (codexPollTimer) {
        clearInterval(codexPollTimer);
        codexPollTimer = null;
      }
      if (deepseekPollTimer) {
        clearInterval(deepseekPollTimer);
        deepseekPollTimer = null;
      }
      for (const timer of startupTimers) clearTimeout(timer);
      startupTimers.length = 0;
      const hadPendingSave = Boolean(saveTimer);
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (hadPendingSave || legacyPlaintextKeyNeedsMigration) saveStateNow();
      if (server) {
        try {
          server.close();
        } catch {
          // ignore
        }
        server = null;
      }
    },
  };
}

module.exports = {
  createAiMonitorService,
  resolveAiMonitorTokenPath,
  loadOrCreateMonitorToken,
  rotateMonitorToken,
  monitorTokensEqual,
};
