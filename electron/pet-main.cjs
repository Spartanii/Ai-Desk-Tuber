'use strict';

const { app, BrowserWindow, Menu, Tray, clipboard, ipcMain, nativeImage, net, safeStorage, screen, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runNetworkDiagnostics } = require('./networkDoctor.cjs');
const { buildRadialMenuTree } = require('./petRadialMenu.cjs');
const {
  clampBoundsToDisplays,
  getDefaultBounds,
  getTaskbarLeanY,
  scaleBoundsFromBottomCenter,
  scaleBoundsFromTopLeft,
  validateBoundsOnDisplays,
} = require('./petBounds.cjs');
const {
  createPlatformInput,
  resolveLockedPassthroughState,
  shouldForwardLockedMouseEvents,
} = require('./petInput.cjs');
const { applyPetBackgroundThrottling } = require('./petThrottling.cjs');
const { createAiMonitorService } = require('./aiMonitor.cjs');
const {
  toLoopbackHttpOrigin,
  isExactAllowedOrigin,
  isAuthorizedRendererEvent,
} = require('./petSecurity.cjs');

let platformInput = null;
let win32Api = null;
let lockedForwardFallback = false;

/**
 * Strip Windows 11 DWM non-client caption bar / border / rounded-corner artifacts
 * on transparent frameless Electron windows (forces WS_POPUP + DWMNCRP_DISABLED).
 */
function applyWin32FramelessFix(targetWin, forceDwm = false) {
  if (!win32Api || !targetWin || targetWin.isDestroyed()) return;
  try {
    const hwndBuf = targetWin.getNativeWindowHandle();
    const hwnd =
      hwndBuf.length === 8 ? hwndBuf.readBigUInt64LE(0) : BigInt(hwndBuf.readUInt32LE(0));

    const GWL_STYLE = -16;
    const GWL_EXSTYLE = -20;
    const WS_POPUP = 0x80000000;
    const REMOVE_STYLE = 0x00cf0000; // WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
    const WS_EX_TOOLWINDOW = 0x00000080;
    const WS_EX_APPWINDOW = 0x00040000;
    const WS_EX_NOACTIVATE = 0x08000000;

    const curStyle = win32Api.GetWindowLongW(hwnd, GWL_STYLE) >>> 0;
    const desiredStyle = ((curStyle & ~REMOVE_STYLE) | WS_POPUP) >>> 0;
    let styleChanged = false;
    if (curStyle !== desiredStyle) {
      win32Api.SetWindowLongW(hwnd, GWL_STYLE, desiredStyle | 0);
      styleChanged = true;
    }

    const curEx = win32Api.GetWindowLongW(hwnd, GWL_EXSTYLE) >>> 0;
    const desiredEx = ((curEx & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) >>> 0;
    if (curEx !== desiredEx) {
      win32Api.SetWindowLongW(hwnd, GWL_EXSTYLE, desiredEx | 0);
      styleChanged = true;
    }

    if (forceDwm || styleChanged) {
      win32Api.DwmSetWindowAttribute(hwnd, 2, [1], 4); // DWMWA_NCRENDERING_POLICY = DWMNCRP_DISABLED
      win32Api.DwmSetWindowAttribute(hwnd, 33, [1], 4); // DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND
      win32Api.DwmSetWindowAttribute(hwnd, 34, [0xfffffffe], 4); // DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE
      win32Api.SetWindowPos(
        hwnd,
        0n,
        0,
        0,
        0,
        0,
        0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010 // SWP_FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE
      );
    }
  } catch {
    // Ignore Win32 interop failures on unsupported platforms
  }
}

function getArgValue(prefix, fallback = '') {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const TARGET_URL = getArgValue('--url=', 'http://127.0.0.1:5179/?mode=pet');
const ALLOWED_ORIGIN = getArgValue('--origin=', 'http://127.0.0.1:5179');
const ALLOWED_APP_ORIGIN =
  toLoopbackHttpOrigin(ALLOWED_ORIGIN) || toLoopbackHttpOrigin(TARGET_URL) || '';
const INITIAL_CHARACTER = getArgValue('--character=', 'langcore');
const ENV_PROJECT_DIR =
  process.env && typeof process.env.PET_PROJECT_DIR === 'string' ? process.env.PET_PROJECT_DIR : '';
const PROJECT_DIR = path.resolve(
  getArgValue('--project-dir=', ENV_PROJECT_DIR || path.resolve(__dirname, '..'))
);
const CAPTURE_PROTECTION_SUPPORTED =
  process.platform === 'win32' || process.platform === 'darwin';
const MAX_RENDERER_RELOADS = 4;
const RELOAD_BACKOFF_BASE_MS = 1000;
const RELOAD_BACKOFF_MAX_MS = 15000;
const loggedWarnings = new Set();
let captureProtectionDisabled = false;

function warnLog(message) {
  if (typeof process !== 'undefined' && process.stderr && typeof process.stderr.write === 'function') {
    process.stderr.write(message);
  }
}

function warnOnce(key, message) {
  if (loggedWarnings.has(key)) return;
  loggedWarnings.add(key);
  warnLog(message);
}

function isCaptureProtectionAvailable() {
  return CAPTURE_PROTECTION_SUPPORTED && !captureProtectionDisabled;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

// Cross-platform optional FFI via koffi (Win32 user32/dwmapi, macOS CoreGraphics, Linux X11)
platformInput = createPlatformInput();
win32Api = platformInput.win32Api;
lockedForwardFallback = shouldForwardLockedMouseEvents({
  platform: process.platform,
  hasNativeControlPolling: platformInput.hasControlPolling,
});

let win = null;
let radialWin = null;
let radialWinReady = false;
let pendingRadialSession = null;
let radialPollTimer = null;
let radialSessionId = 0;
let radialSessionActive = false;
let radialFallbackRmbDown = false;
let radialDisplayBounds = { x: 0, y: 0, width: 1920, height: 1080 };
let lastNetworkReport = null;
let tray = null;
let aiMonitor = null;
let cursorTimer = null;
let playbackTimer = null;
let gestureTimer = null;
let saveBoundsTimer = null;
let reloadTimer = null;
let reloadAttempts = 0;
let mainFrameLoadFailed = false;
let isQuitting = false;
let currentPassthrough = true;
let currentForward = true;
let lastCtrlUnlockArmed = false;

let dragState = null;
let resizeState = null;
let middleZoomState = null;

const trayState = {
  visible: true,
  characterVisible: true,
  alwaysOnTop: true,
  taskbarLean: false,
  clickThroughLocked: false,
  captureProtected: false,
  characterId: INITIAL_CHARACTER,
  characters: [],
  transform: null,
  expressions: [],
  activeExpressionId: 'default',
  autoLeisureActive: true,
  webcamActive: false,
  audioActive: false,
};

function getBoundsFilePath() {
  return path.join(app.getPath('userData'), 'pet-bounds.json');
}

function getAllWorkAreas() {
  return screen.getAllDisplays().map((d) => d.workArea);
}

let modeBounds = {
  full: null,
  lean: null,
  hidden: null,
};

function getCurrentModeKey() {
  if (!trayState.characterVisible) return 'hidden';
  if (trayState.taskbarLean) return 'lean';
  return 'full';
}

function recordCurrentModeBounds(boundsOverride) {
  if (!win || win.isDestroyed()) return;
  const b = boundsOverride || win.getBounds();
  if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
  modeBounds[getCurrentModeKey()] = { x: Math.round(b.x), y: Math.round(b.y) };
}

function loadValidatedBounds() {
  const primaryArea = screen.getPrimaryDisplay().workArea;
  try {
    const raw = fs.readFileSync(getBoundsFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.modes && typeof parsed.modes === 'object') {
      for (const k of ['full', 'lean', 'hidden']) {
        const m = parsed.modes[k];
        if (m && Number.isFinite(m.x) && Number.isFinite(m.y)) {
          modeBounds[k] = { x: Math.round(m.x), y: Math.round(m.y) };
        }
      }
    }
    return validateBoundsOnDisplays(parsed, getAllWorkAreas(), primaryArea);
  } catch {
    return getDefaultBounds(primaryArea);
  }
}

function clearSaveBoundsTimer() {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
}

function flushSaveBoundsNow() {
  clearSaveBoundsTimer();
  if (!win || win.isDestroyed()) return;
  try {
    const bounds = win.getBounds();
    recordCurrentModeBounds(bounds);
    fs.writeFileSync(
      getBoundsFilePath(),
      JSON.stringify({ ...bounds, modes: modeBounds }, null, 2),
      'utf8'
    );
  } catch {
    // Ignore disk write failures on restricted paths
  }
}

function scheduleSaveBounds() {
  if (isQuitting || !win || win.isDestroyed()) return;
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    flushSaveBoundsNow();
  }, 300);
}

function applyWindowShape(targetWin, boundsOverride) {
  if (!targetWin || targetWin.isDestroyed()) return;
  try {
    const b = boundsOverride || targetWin.getBounds();
    // Setting an explicit rectangular SetWindowRgn disables Win11 DWM inactive caption bar artifacts
    targetWin.setShape([{ x: 0, y: 0, width: b.width, height: b.height }]);
  } catch {
    // Ignore on platforms where setShape is unavailable
  }
}

function sendMainAction(action) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('pet:main-action', action);
}

function sendAiMonitorUpdate(snapshot) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('pet:ai-monitor-update', snapshot);
}

function stopGestureLoop(shouldSave = false) {
  if (gestureTimer) {
    clearInterval(gestureTimer);
    gestureTimer = null;
  }
  const hadGesture = Boolean(dragState || resizeState || middleZoomState);
  dragState = null;
  resizeState = null;
  middleZoomState = null;
  if (shouldSave && hadGesture) {
    scheduleSaveBounds();
  }
}

let lastGlobalCursorX = null;
let lastGlobalCursorY = null;
let lastDesktopActivityMs = Date.now();
let desktopSleepActive = false;
let demoTourTimers = [];
let demoTourActive = false;
let hydrationTimer = null;
let systemGuardTimer = null;
let lastCpuSample = null;
let highCpuStreak = 0;
let lastMemAlertMs = 0;
let lastCpuAlertMs = 0;

const petPrefs = {
  hydrationReminderEnabled: false,
  systemGuardEnabled: true,
};

function getPrefsFilePath() {
  return path.join(app.getPath('userData'), 'pet-prefs.json');
}

function loadPetPrefs() {
  try {
    const raw = fs.readFileSync(getPrefsFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed.hydrationReminderEnabled === 'boolean') {
      petPrefs.hydrationReminderEnabled = parsed.hydrationReminderEnabled;
    }
    if (typeof parsed.systemGuardEnabled === 'boolean') {
      petPrefs.systemGuardEnabled = parsed.systemGuardEnabled;
    }
  } catch {
    // Use defaults
  }
}

function savePetPrefs() {
  try {
    fs.writeFileSync(getPrefsFilePath(), JSON.stringify(petPrefs, null, 2), 'utf8');
  } catch {
    // Ignore write failure
  }
}

function syncHydrationTimer() {
  if (hydrationTimer) {
    clearInterval(hydrationTimer);
    hydrationTimer = null;
  }
  if (!petPrefs.hydrationReminderEnabled) return;
  const FORTY_FIVE_MIN_MS = 45 * 60 * 1000;
  hydrationTimer = setInterval(() => {
    if (isQuitting || !win || win.isDestroyed()) return;
    sendMainAction({
      type: 'pet-reminder',
      kind: 'hydration',
      text: '☕ 专注 45 分钟啦，起来喝口水活动一下吧~',
    });
  }, FORTY_FIVE_MIN_MS);
}

function sampleCpuUsagePct() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  if (!lastCpuSample) {
    lastCpuSample = { idle, total };
    return 0;
  }
  const dIdle = idle - lastCpuSample.idle;
  const dTotal = total - lastCpuSample.total;
  lastCpuSample = { idle, total };
  if (dTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
}

function syncSystemGuardTimer() {
  if (systemGuardTimer) {
    clearInterval(systemGuardTimer);
    systemGuardTimer = null;
  }
  lastCpuSample = null;
  highCpuStreak = 0;
  if (!petPrefs.systemGuardEnabled) return;
  sampleCpuUsagePct();
  systemGuardTimer = setInterval(() => {
    if (isQuitting || !win || win.isDestroyed()) return;
    const now = Date.now();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;
    const cpuPct = sampleCpuUsagePct();
    if (cpuPct >= 92) highCpuStreak += 1;
    else highCpuStreak = 0;

    if (memPct >= 90 && now - lastMemAlertMs >= 10 * 60 * 1000) {
      lastMemAlertMs = now;
      sendMainAction({
        type: 'pet-reminder',
        kind: 'system',
        text: `⚠ 内存占用已达 ${memPct}%，注意清理后台哦~`,
      });
    } else if (highCpuStreak >= 2 && now - lastCpuAlertMs >= 10 * 60 * 1000) {
      lastCpuAlertMs = now;
      highCpuStreak = 0;
      sendMainAction({
        type: 'pet-reminder',
        kind: 'system',
        text: `⚠ CPU 持续满载 (${cpuPct}%)，电脑有点热啦~`,
      });
    }
  }, 30_000);
}

function launchDetachedTool(cmd, args, cwd, options = {}) {
  try {
    const child = spawn(cmd, args, {
      cwd: cwd || undefined,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      shell: options.shell ?? process.platform === 'win32',
    });
    child.on('error', (err) => {
      warnLog(`[pet-main] launchDetachedTool failed: ${err && err.message ? err.message : String(err)}\n`);
    });
    child.unref();
  } catch (err) {
    warnLog(`[pet-main] launchDetachedTool failed: ${err && err.message ? err.message : String(err)}\n`);
  }
}

function openGeminiCliTerminal() {
  const quotedDir = PROJECT_DIR.replace(/'/g, "''");
  launchDetachedTool(
    'powershell.exe',
    ['-NoProfile', '-NoExit', '-Command', `Set-Location -LiteralPath '${quotedDir}'; gemini`],
    PROJECT_DIR,
    { shell: false }
  );
}

function stopStateDemoTour() {
  for (const t of demoTourTimers) clearTimeout(t);
  demoTourTimers = [];
  if (demoTourActive) {
    demoTourActive = false;
    rebuildTrayMenu();
  }
}

function startStateDemoTour() {
  if (!aiMonitor) return;
  stopStateDemoTour();
  demoTourActive = true;
  rebuildTrayMenu();
  const sequence = [
    { state: 'thinking', detail: '深度思考中...', durationMs: 3600 },
    { state: 'reading', detail: '查看 PetApp.tsx', durationMs: 3600 },
    { state: 'working', detail: '执行构建任务', durationMs: 3600 },
    { state: 'waiting_approval', detail: '等待你的确认', durationMs: 3200 },
    { state: 'done_waiting', detail: '好啦，喝口茶~', durationMs: 11500 },
    { state: 'error', detail: '命令执行失败', durationMs: 3800 },
    { state: 'sleepy', detail: '打盹中…', durationMs: 4200 },
    { state: 'idle', detail: '', durationMs: 0 },
  ];
  let offset = 0;
  for (let i = 0; i < sequence.length; i++) {
    const step = sequence[i];
    const isLast = i === sequence.length - 1;
    const t = setTimeout(() => {
      if (!demoTourActive || isQuitting) return;
      aiMonitor.setManualState(step.state, step.detail);
      if (isLast) {
        stopStateDemoTour();
      }
    }, offset);
    demoTourTimers.push(t);
    offset += step.durationMs;
  }
}
const DESKTOP_SLEEP_IDLE_MS = 5 * 60 * 1000;

function getActiveClampOptions(forDrag = false) {
  if (trayState.taskbarLean) {
    return { bottomOverhangRatio: 0.56, sideOverhangRatio: 0.06, topOverhangRatio: 0, snapBottomPx: 0 };
  }
  if (!trayState.characterVisible) {
    // Keep all 5 bottles + 4 docked quick orbs 100% inside the visible workArea (never occluded by taskbar on any edge)
    return { bottomOverhangRatio: 0, sideOverhangRatio: 0, topOverhangRatio: 0, snapBottomPx: 0 };
  }
  // Full-body standing mode: feet stop cleanly at the taskbar upper edge (workArea handles bottom/top/left/right taskbars)
  return {
    bottomOverhangRatio: 0.03,
    sideOverhangRatio: 0.06,
    topOverhangRatio: 0,
    snapBottomPx: forDrag ? 14 : 0,
  };
}

function stepDragNow() {
  if (isQuitting || !win || win.isDestroyed() || !dragState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === dragState.lastCursorX && cursor.y === dragState.lastCursorY) return;
  dragState.lastCursorX = cursor.x;
  dragState.lastCursorY = cursor.y;
  const dx = cursor.x - dragState.startCursorX;
  const dy = cursor.y - dragState.startCursorY;
  const displays = getAllWorkAreas();
  let nextX = Math.round(dragState.startWinX + dx);
  let nextY = Math.round(dragState.startWinY + dy);
  const nowMs = Date.now();
  const canFlipMode = nowMs - (dragState.modeSwitchedAtMs || 0) >= 480;

  // 1. Edge auto-lean / auto-stand gesture while dragging
  if (!trayState.taskbarLean && trayState.characterVisible && canFlipMode) {
    const activeDisplay = screen.getDisplayNearestPoint({
      x: nextX + Math.round(dragState.startWidth / 2),
      y: cursor.y,
    });
    const area = activeDisplay.workArea;
    const maxFullY = Math.round(area.y + area.height - dragState.startHeight + Math.round(dragState.startHeight * 0.03));
    if (nextY - maxFullY >= 42) {
      trayState.taskbarLean = true;
      nextY = getTaskbarLeanY(dragState.startHeight, area);
      dragState.startCursorY = cursor.y;
      dragState.startWinY = nextY;
      dragState.modeSwitchedAtMs = nowMs;
      rebuildTrayMenu();
      sendMainAction({ type: 'taskbar-lean-changed', taskbarLean: true });
    }
  } else if (trayState.taskbarLean && canFlipMode) {
    if (dragState.startCursorY - cursor.y >= 48) {
      const activeDisplay = screen.getDisplayNearestPoint({
        x: nextX + Math.round(dragState.startWidth / 2),
        y: cursor.y,
      });
      const area = activeDisplay.workArea;
      trayState.taskbarLean = false;
      nextY = Math.round(area.y + area.height - dragState.startHeight - 16);
      dragState.startCursorY = cursor.y;
      dragState.startWinY = nextY;
      dragState.modeSwitchedAtMs = nowMs;
      rebuildTrayMenu();
      sendMainAction({ type: 'taskbar-lean-changed', taskbarLean: false });
    }
  }

  if (trayState.taskbarLean) {
    // Horizontal-only dragging in Taskbar-Lean half-body mode (snaps to active display's taskbar)
    const activeDisplay = screen.getDisplayNearestPoint({ x: nextX + Math.round(dragState.startWidth / 2), y: cursor.y });
    nextY = getTaskbarLeanY(dragState.startHeight, activeDisplay.workArea);
  }

  const clamped = clampBoundsToDisplays(
    { x: nextX, y: nextY, width: dragState.startWidth, height: dragState.startHeight },
    displays,
    getActiveClampOptions(true)
  );
  if (trayState.taskbarLean) {
    const activeDisplay = screen.getDisplayNearestPoint({ x: clamped.x + Math.round(clamped.width / 2), y: cursor.y });
    clamped.y = getTaskbarLeanY(clamped.height, activeDisplay.workArea);
  }
  win.setBounds(clamped, false);
}

function stepResizeNow() {
  if (isQuitting || !win || win.isDestroyed() || !resizeState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === resizeState.lastCursorX && cursor.y === resizeState.lastCursorY) return;
  resizeState.lastCursorX = cursor.x;
  resizeState.lastCursorY = cursor.y;
  const dx = cursor.x - resizeState.startCursorX;
  const dy = cursor.y - resizeState.startCursorY;
  const deltaWidth = Math.abs(dx) >= Math.abs(dy) ? dx : dy * (340 / 460);
  const rawNext = scaleBoundsFromTopLeft(
    resizeState.startBounds,
    resizeState.startBounds.width + deltaWidth
  );
  const displays = getAllWorkAreas();
  const next = clampBoundsToDisplays(rawNext, displays, getActiveClampOptions(false));
  if (trayState.taskbarLean) {
    const activeDisplay = screen.getDisplayNearestPoint({ x: next.x + Math.round(next.width / 2), y: next.y + Math.round(next.height / 2) });
    next.y = getTaskbarLeanY(next.height, activeDisplay.workArea);
  }
  win.setBounds(next, false);
  applyWindowShape(win, next);
}

function stepMiddleZoomNow() {
  if (isQuitting || !win || win.isDestroyed() || !middleZoomState) return;
  if (platformInput.hasMiddleMousePolling && !platformInput.isMiddleMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.y === middleZoomState.lastCursorY) return;
  middleZoomState.lastCursorY = cursor.y;
  // Drag up (dy < 0) => grow larger; drag down (dy > 0) => shrink smaller
  const dy = cursor.y - middleZoomState.startCursorY;
  const factor = Math.exp(-dy / 220);
  const rawNext = scaleBoundsFromBottomCenter(middleZoomState.startBounds, factor);
  const displays = getAllWorkAreas();
  const next = clampBoundsToDisplays(rawNext, displays, getActiveClampOptions(false));
  if (trayState.taskbarLean) {
    const activeDisplay = screen.getDisplayNearestPoint({ x: next.x + Math.round(next.width / 2), y: next.y + Math.round(next.height / 2) });
    next.y = getTaskbarLeanY(next.height, activeDisplay.workArea);
  }
  win.setBounds(next, false);
  applyWindowShape(win, next);
}

function clearReloadTimer() {
  if (reloadTimer) {
    clearTimeout(reloadTimer);
    reloadTimer = null;
  }
}

function reloadPetWindow(manual = false) {
  if (isQuitting || !win || win.isDestroyed()) return;
  clearReloadTimer();
  mainFrameLoadFailed = false;
  if (manual) {
    reloadAttempts = 0;
  }
  try {
    const res = win.loadURL(TARGET_URL);
    if (res && typeof res.catch === 'function') {
      res.catch((err) => {
        warnLog(`[pet-main] loadURL failed: ${err && err.message ? err.message : String(err)}\n`);
      });
    }
  } catch (err) {
    warnLog(`[pet-main] loadURL failed: ${err && err.message ? err.message : String(err)}\n`);
  }
}

function scheduleRendererRecovery(reason) {
  if (isQuitting || !win || win.isDestroyed() || reloadTimer) return;
  if (reloadAttempts >= MAX_RENDERER_RELOADS) {
    warnOnce(
      'reload-exhausted',
      `[pet-main] renderer recovery halted after ${MAX_RENDERER_RELOADS} attempts (${reason})\n`
    );
    return;
  }
  const delay = Math.min(RELOAD_BACKOFF_BASE_MS * (2 ** reloadAttempts), RELOAD_BACKOFF_MAX_MS);
  reloadAttempts += 1;
  warnLog(
    `[pet-main] scheduling renderer reload ${reloadAttempts}/${MAX_RENDERER_RELOADS} in ${delay}ms (${reason})\n`
  );
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    reloadPetWindow(false);
  }, delay);
}

function safeSetIgnoreMouseEvents(targetWin, passthrough, forward) {
  if (!targetWin || targetWin.isDestroyed()) return false;
  try {
    if (passthrough) {
      if (forward) {
        targetWin.setIgnoreMouseEvents(true, { forward: true });
      } else {
        targetWin.setIgnoreMouseEvents(true);
      }
    } else {
      targetWin.setIgnoreMouseEvents(false);
    }
    return true;
  } catch (err) {
    warnOnce(
      'ignore-mouse-events',
      `[pet-main] setIgnoreMouseEvents unavailable: ${err && err.message ? err.message : String(err)}\n`
    );
    return false;
  }
}

function safeSetAlwaysOnTop(targetWin, flag, level) {
  if (!targetWin || targetWin.isDestroyed()) return false;
  try {
    targetWin.setAlwaysOnTop(flag, level);
    return true;
  } catch (err) {
    warnOnce(
      'always-on-top',
      `[pet-main] setAlwaysOnTop unavailable: ${err && err.message ? err.message : String(err)}\n`
    );
    return false;
  }
}

function setWindowIgnoreMouseEvents(passthrough, forward) {
  if (isQuitting || !win || win.isDestroyed()) return;
  if (passthrough === currentPassthrough && forward === currentForward) return;
  currentPassthrough = passthrough;
  currentForward = forward;
  safeSetIgnoreMouseEvents(win, passthrough, forward);
}

function applyPassthrough(passthrough, rendererCtrlArmed = false) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = resolveLockedPassthroughState({
    clickThroughLocked: trayState.clickThroughLocked,
    hasNativeControlPolling: platformInput.hasControlPolling,
    nativeCtrlArmed: lastCtrlUnlockArmed,
    rendererCtrlArmed,
    allowForwardFallback: lockedForwardFallback,
    requestedPassthrough: passthrough,
  });
  setWindowIgnoreMouseEvents(next.passthrough, next.forward);
}

function setClickThroughLocked(locked) {
  if (isQuitting) return;
  const next = Boolean(locked);
  trayState.clickThroughLocked = next;
  if (next) {
    stopGestureLoop(false);
    lastCtrlUnlockArmed = false;
  }
  if (win && !win.isDestroyed()) {
    const forward = next ? lockedForwardFallback : true;
    currentPassthrough = true;
    currentForward = forward;
    safeSetIgnoreMouseEvents(win, true, forward);
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'lock-changed', locked: next });
}

function applyContentProtection(targetWin, enabled) {
  if (!isCaptureProtectionAvailable() || !targetWin || targetWin.isDestroyed()) return false;
  try {
    targetWin.setContentProtection(Boolean(enabled));
    return true;
  } catch (err) {
    captureProtectionDisabled = true;
    trayState.captureProtected = false;
    warnOnce(
      'content-protection',
      `[pet-main] setContentProtection unavailable: ${err && err.message ? err.message : String(err)}\n`
    );
    return false;
  }
}

function setCaptureProtected(protectedState) {
  if (isQuitting) return;
  if (!isCaptureProtectionAvailable()) {
    trayState.captureProtected = false;
    rebuildTrayMenu();
    sendMainAction({ type: 'capture-protection-changed', captureProtected: false });
    return;
  }
  const next = Boolean(protectedState);
  const applied = applyContentProtection(win, next);
  trayState.captureProtected = applied && next;
  rebuildTrayMenu();
  sendMainAction({ type: 'capture-protection-changed', captureProtected: trayState.captureProtected });
}

function resetLockedInputOnHide() {
  stopGestureLoop(false);
  lastCtrlUnlockArmed = false;
  if (trayState.clickThroughLocked) {
    setWindowIgnoreMouseEvents(true, lockedForwardFallback);
  }
}

function setAlwaysOnTopEnabled(enabled) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = Boolean(enabled);
  trayState.alwaysOnTop = next;
  safeSetAlwaysOnTop(win, next, 'screen-saver');
  rebuildTrayMenu();
  sendMainAction({ type: 'always-on-top-changed', alwaysOnTop: next });
}

function setTaskbarLeanEnabled(enabled) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = Boolean(enabled);
  const cur = win.getBounds();
  recordCurrentModeBounds(cur);
  trayState.taskbarLean = next;
  if (next) {
    trayState.characterVisible = true;
  }
  const targetMode = getCurrentModeKey();
  const savedPos = modeBounds[targetMode];
  const baseX = savedPos ? savedPos.x : cur.x;
  const display = screen.getDisplayNearestPoint({ x: baseX + Math.round(cur.width / 2), y: (savedPos ? savedPos.y : cur.y) + Math.round(cur.height / 2) });
  const area = display.workArea;
  const targetY = next
    ? getTaskbarLeanY(cur.height, area)
    : savedPos
      ? savedPos.y
      : Math.round(area.y + area.height - cur.height + Math.round(cur.height * 0.03));
  const clamped = clampBoundsToDisplays(
    { x: baseX, y: targetY, width: cur.width, height: cur.height },
    getAllWorkAreas(),
    getActiveClampOptions(false)
  );
  if (next) clamped.y = getTaskbarLeanY(clamped.height, area);
  win.setBounds(clamped, false);
  applyWindowShape(win, clamped);
  scheduleSaveBounds();
  rebuildTrayMenu();
  sendMainAction({ type: 'taskbar-lean-changed', taskbarLean: next });
}

function setCharacterVisible(visible) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = Boolean(visible);
  const cur = win.getBounds();
  recordCurrentModeBounds(cur);
  trayState.characterVisible = next;
  let unlockedLean = false;
  if (!next && trayState.taskbarLean) {
    trayState.taskbarLean = false;
    unlockedLean = true;
  }
  const targetMode = getCurrentModeKey();
  const savedPos = modeBounds[targetMode];
  const targetBounds = savedPos
    ? { x: savedPos.x, y: savedPos.y, width: cur.width, height: cur.height }
    : cur;
  // Lift & clamp window cleanly inside workArea so hidden-mode bottles+4 orbs are never clipped by any taskbar,
  // and full-body standing mode never drops shoes below the taskbar.
  const clamped = clampBoundsToDisplays(targetBounds, getAllWorkAreas(), getActiveClampOptions(false));
  if (clamped.x !== cur.x || clamped.y !== cur.y || clamped.width !== cur.width || clamped.height !== cur.height) {
    win.setBounds(clamped, false);
    applyWindowShape(win, clamped);
    scheduleSaveBounds();
  }
  if (unlockedLean) {
    rebuildTrayMenu();
    sendMainAction({ type: 'taskbar-lean-changed', taskbarLean: false });
  }
}

function setWindowVisible(visible) {
  if (isQuitting || !win || win.isDestroyed()) return;
  const next = Boolean(visible);
  trayState.visible = next;
  if (next) {
    applyPetBackgroundThrottling(win, true);
    applyWin32FramelessFix(win, true);
    applyWindowShape(win);
    applyContentProtection(win, trayState.captureProtected);
    win.showInactive();
    safeSetAlwaysOnTop(win, trayState.alwaysOnTop, 'screen-saver');
    applyWin32FramelessFix(win, false);
    if (trayState.captureProtected) {
      applyContentProtection(win, true);
    }
    startCursorPolling();
  } else {
    resetLockedInputOnHide();
    // Chromium ignores the widget's hide transition while throttling is disabled.
    applyPetBackgroundThrottling(win, false);
    win.hide();
    stopCursorPolling();
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'visibility-changed', visible: next });
}

function resetWindowBounds() {
  if (isQuitting || !win || win.isDestroyed()) return;
  stopGestureLoop(false);
  const def = getDefaultBounds(screen.getPrimaryDisplay().workArea);
  win.setBounds(def, false);
  applyWindowShape(win, def);
  scheduleSaveBounds();
}

function startCursorPolling() {
  if (isQuitting || cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (isQuitting || !win || win.isDestroyed() || !win.isVisible() || win.webContents.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const nowMs = Date.now();
    if (
      lastGlobalCursorX === null ||
      Math.abs(cursor.x - lastGlobalCursorX) >= 2 ||
      Math.abs(cursor.y - lastGlobalCursorY) >= 2
    ) {
      lastGlobalCursorX = cursor.x;
      lastGlobalCursorY = cursor.y;
      lastDesktopActivityMs = nowMs;
      if (desktopSleepActive) {
        desktopSleepActive = false;
        aiMonitor?.setDesktopSleepy?.(false);
      }
    } else if (!desktopSleepActive && nowMs - lastDesktopActivityMs >= DESKTOP_SLEEP_IDLE_MS) {
      desktopSleepActive = true;
      aiMonitor?.setDesktopSleepy?.(true);
    }

    const bounds = win.getBounds();
    const display = screen.getDisplayNearestPoint(cursor);
    const radius = Math.max(display.bounds.width * 0.42, 480);

    const centerX = bounds.x + bounds.width * 0.5;
    const centerY = bounds.y + bounds.height * 0.42;
    const nx = Math.max(-1, Math.min(1, (cursor.x - centerX) / radius));
    const ny = Math.max(-1, Math.min(1, -(cursor.y - centerY) / (radius * 0.78)));

    const localX = cursor.x - bounds.x;
    const localY = cursor.y - bounds.y;
    const insideBounds =
      localX >= 0 && localY >= 0 && localX < bounds.width && localY < bounds.height;

    // Only poll Ctrl when cursor is inside the pet window bounds (zero interference elsewhere)
    let ctrlPressed = false;
    if (platformInput.hasControlPolling) {
      ctrlPressed = insideBounds && platformInput.isControlPressed();
      const ctrlUnlockArmed = trayState.clickThroughLocked && ctrlPressed;
      if (lastCtrlUnlockArmed && !ctrlUnlockArmed && trayState.clickThroughLocked) {
        // Ctrl released or cursor left while locked -> immediately restore pure click-through
        setWindowIgnoreMouseEvents(true, lockedForwardFallback);
      }
      lastCtrlUnlockArmed = ctrlUnlockArmed;
    } else if (!insideBounds && trayState.clickThroughLocked) {
      setWindowIgnoreMouseEvents(true, lockedForwardFallback);
    }

    win.webContents.send('pet:cursor-tick', {
      normalized: { x: nx, y: ny },
      local: { x: localX, y: localY, insideBounds },
      ctrlPressed,
      ctrlPollingAvailable: platformInput.hasControlPolling,
    });
  }, 33);
}

function stopCursorPolling() {
  if (!cursorTimer) return;
  clearInterval(cursorTimer);
  cursorTimer = null;
}

function gracefulQuit() {
  if (isQuitting) return;
  isQuitting = true;
  try {
    process.send?.({ type: 'quitting' });
  } catch {
    // Ignore disconnected parent IPC channel
  }
  stopGestureLoop(false);
  stopCursorPolling();
  clearReloadTimer();
  flushSaveBoundsNow();
  aiMonitor?.dispose();
  aiMonitor = null;
  sendMainAction({ type: 'before-quit' });
  setTimeout(() => {
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore tray cleanup failures
    }
    tray = null;
  }
  if (radialWin && !radialWin.isDestroyed()) {
    radialWin.destroy();
  }
  if (win && !win.isDestroyed()) {
    win.destroy();
  }
    app.quit();
  }, 80);
}

function getOpenAtLoginEnabled() {
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch {
    return false;
  }
}

function setOpenAtLoginEnabled(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
    });
  } catch (err) {
    warnLog(`[pet-main] setLoginItemSettings failed: ${err && err.message ? err.message : String(err)}\n`);
  }
  rebuildTrayMenu();
}

function buildPetContextMenu() {
  const hasTransform =
    Boolean(trayState.transform) &&
    typeof trayState.transform.target === 'string' &&
    trayState.transform.target.length > 0 &&
    typeof trayState.transform.label === 'string' &&
    trayState.transform.label.length > 0;

  return Menu.buildFromTemplate([
    {
      label: trayState.visible ? '隐藏桌宠' : '显示桌宠',
      click: () => setWindowVisible(!trayState.visible),
    },
    { type: 'separator' },
    ...(hasTransform
      ? [
          {
            label: `${trayState.transform.icon ? `${trayState.transform.icon} ` : ''}${trayState.transform.label}`,
            click: () => {
              const targetId = trayState.transform.target;
              trayState.characterId = targetId;
              rebuildTrayMenu();
              sendMainAction({ type: 'select-character', characterId: targetId });
            },
          },
        ]
      : []),
    ...(aiMonitor
      ? (() => {
          const mon = aiMonitor.getSnapshot();
          return [
            {
              label: 'AI 状态与用量水瓶',
              submenu: [
                {
                  label: '启用 AI 状态联动',
                  type: 'checkbox',
                  checked: Boolean(mon.enabled),
                  click: () => {
                    aiMonitor.setEnabled(!mon.enabled);
                    rebuildTrayMenu();
                  },
                },
                {
                  label: '显示悬浮用量水瓶',
                  type: 'checkbox',
                  checked: Boolean(mon.bottlesVisible),
                  click: () => {
                    aiMonitor.setBottlesVisible(!mon.bottlesVisible);
                    rebuildTrayMenu();
                  },
                },
                { type: 'separator' },
                {
                  label: '立即刷新所有配额 (AGY/Codex/DeepSeek)',
                  click: () => aiMonitor.refreshAllQuotas(),
                },
                {
                  label: '重置所有 5 小时水位',
                  click: () => aiMonitor.resetAllWindows('fiveHour'),
                },
                {
                  label: '重置所有周用量水位',
                  click: () => aiMonitor.resetAllWindows('weekly'),
                },
                { type: 'separator' },
                {
                  label: '🔑 轮换本地监控令牌（需更新油猴脚本）',
                  click: () => rotateLocalMonitorToken(),
                },
              ],
            },
            {
              label: demoTourActive ? '测试状态与动作 (轮播中…)' : '测试状态与动作',
              submenu: [
                {
                  label: demoTourActive ? '⏹ 停止一键轮播' : '▶ 一键轮播测试全部状态',
                  click: () => {
                    if (demoTourActive) {
                      stopStateDemoTour();
                      aiMonitor.setManualState('idle', '');
                    } else {
                      startStateDemoTour();
                    }
                  },
                },
                { type: 'separator' },
                {
                  label: '💭 思考中 (轻点脸颊 + 思考气泡)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('thinking', '深度思考中...');
                  },
                },
                {
                  label: '📄 查看文件 (星光平板 + 文件气泡)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('reading', '查看 PetApp.tsx');
                  },
                },
                {
                  label: '💻 执行工作 (平板+思考 + 认真表情)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('working', '执行构建任务');
                  },
                },
                {
                  label: '⚡ 等待确认 (期待云朵气泡)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('waiting_approval', '等待你的确认');
                  },
                },
                {
                  label: '☕ 完成喝茶 (吹/喝/满足三段)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('done_waiting', '好啦，喝口茶~');
                  },
                },
                {
                  label: '❗ 出错提醒 (严肃叉臂 + 红感叹号)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('error', '命令执行失败');
                  },
                },
                {
                  label: '💤 久置打盹 (酣眠特效 + Zzz)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('sleepy', '打盹中…');
                  },
                },
                { type: 'separator' },
                {
                  label: '✨ 恢复空闲 (日常闲适)',
                  click: () => {
                    stopStateDemoTour();
                    aiMonitor.setManualState('idle', '');
                  },
                },
              ],
            },
            {
              label: '🌐 网络与 IP 纯净度体检',
              click: () => sendMainAction({ type: 'open-network-check' }),
            },
            {
              label: '🛡️ 实用小守护',
              submenu: [
                {
                  label: '☕ 45 分钟护眼喝水提醒',
                  type: 'checkbox',
                  checked: Boolean(petPrefs.hydrationReminderEnabled),
                  click: () => {
                    petPrefs.hydrationReminderEnabled = !petPrefs.hydrationReminderEnabled;
                    savePetPrefs();
                    syncHydrationTimer();
                    rebuildTrayMenu();
                    if (petPrefs.hydrationReminderEnabled) {
                      sendMainAction({
                        type: 'pet-reminder',
                        kind: 'hydration',
                        text: '☕ 已开启 45 分钟护眼喝水提醒~',
                      });
                    }
                  },
                },
                {
                  label: '💻 系统内存/CPU 过高提醒',
                  type: 'checkbox',
                  checked: Boolean(petPrefs.systemGuardEnabled),
                  click: () => {
                    petPrefs.systemGuardEnabled = !petPrefs.systemGuardEnabled;
                    savePetPrefs();
                    syncSystemGuardTimer();
                    rebuildTrayMenu();
                  },
                },
              ],
            },
            {
              label: '🚀 快捷启动',
              submenu: [
                {
                  label: '✨ 启动 Antigravity',
                  click: () => launchDetachedTool('agy', [], undefined),
                },
                {
                  label: '💻 打开 Gemini CLI 终端',
                  click: () => openGeminiCliTerminal(),
                },
                { type: 'separator' },
                {
                  label: `📂 打开项目目录 (${PROJECT_DIR})`,
                  click: () => void shell.openPath(PROJECT_DIR),
                },
                {
                  label: '📂 打开桌宠所在目录',
                  click: () => void shell.openPath(path.dirname(process.execPath)),
                },
              ],
            },
          ];
        })()
      : []),
    { type: 'separator' },
    {
      label: '摄像头面捕',
      type: 'checkbox',
      checked: Boolean(trayState.webcamActive),
      click: () => sendMainAction({ type: 'toggle-webcam' }),
    },
    {
      label: '校准面捕直视',
      enabled: Boolean(trayState.webcamActive),
      click: () => sendMainAction({ type: 'calibrate' }),
    },
    {
      label: '麦克风口型',
      type: 'checkbox',
      checked: Boolean(trayState.audioActive),
      click: () => sendMainAction({ type: 'toggle-audio' }),
    },
    { type: 'separator' },
    {
      label: '半身趴任务栏模式',
      type: 'checkbox',
      checked: Boolean(trayState.taskbarLean),
      click: () => setTaskbarLeanEnabled(!trayState.taskbarLean),
    },
    {
      label: '窗口始终置顶',
      type: 'checkbox',
      checked: Boolean(trayState.alwaysOnTop),
      click: () => setAlwaysOnTopEnabled(!trayState.alwaysOnTop),
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: getOpenAtLoginEnabled(),
      click: () => setOpenAtLoginEnabled(!getOpenAtLoginEnabled()),
    },
    {
      label: '鼠标穿透 (Ctrl + 左键)',
      type: 'checkbox',
      checked: Boolean(trayState.clickThroughLocked),
      click: () => setClickThroughLocked(!trayState.clickThroughLocked),
    },
    ...(isCaptureProtectionAvailable()
      ? [
          {
            label: '录屏/共享时隐藏桌宠',
            type: 'checkbox',
            checked: Boolean(trayState.captureProtected),
            click: () => setCaptureProtected(!trayState.captureProtected),
          },
        ]
      : []),
    {
      label: '重置位置与大小',
      click: () => resetWindowBounds(),
    },
    {
      label: '重载桌宠',
      click: () => reloadPetWindow(true),
    },
    { type: 'separator' },
    {
      label: '召回并关闭桌宠',
      click: () => gracefulQuit(),
    },
  ]);
}

function rebuildTrayMenu() {
  if (!tray) return;
  try {
    tray.setContextMenu(buildPetContextMenu());
  } catch (err) {
    warnOnce(
      'tray-menu',
      `[pet-main] tray context menu update failed: ${err && err.message ? err.message : String(err)}\n`
    );
  }
}

function setupTray() {
  const iconPath = path.join(__dirname, 'tray-icon.png');
  try {
    let icon = nativeImage.createFromPath(
      fs.existsSync(iconPath) ? iconPath : path.join(__dirname, '../public/model/avatar.png')
    );
    if (icon.isEmpty()) {
      icon = nativeImage.createEmpty();
    }
    tray = new Tray(icon);
    tray.setToolTip('Live2D Desktop Pet');
    tray.on('click', () => {
      setWindowVisible(!trayState.visible);
    });
    rebuildTrayMenu();
  } catch (err) {
    if (tray) {
      try {
        tray.destroy();
      } catch {
        // ignore tray cleanup failures
      }
      tray = null;
    }
    warnOnce(
      'tray-init',
      `[pet-main] tray unavailable, continuing without tray icon: ${err && err.message ? err.message : String(err)}\n`
    );
  }
}

function isAllowedAppOrigin(urlString) {
  return isExactAllowedOrigin(urlString, ALLOWED_APP_ORIGIN);
}

function isTrustedAppContents(webContents) {
  if (!webContents) return false;
  return Boolean(
    (win && !win.isDestroyed() && webContents === win.webContents) ||
      (radialWin && !radialWin.isDestroyed() && webContents === radialWin.webContents)
  );
}

function setupMediaPermissions() {
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    if (
      (permission === 'media' || permission === 'mediaKeySystem') &&
      isTrustedAppContents(wc) &&
      isAllowedAppOrigin(requestingOrigin)
    ) {
      return true;
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const url = wc ? wc.getURL() : '';
    if (
      (permission === 'media' || permission === 'audioCapture' || permission === 'videoCapture') &&
      isTrustedAppContents(wc) &&
      isAllowedAppOrigin(url)
    ) {
      callback(true);
      return;
    }
    callback(false);
  });
}

function isPetSender(event) {
  return Boolean(
    win &&
      !win.isDestroyed() &&
      isAuthorizedRendererEvent(event, win.webContents, ALLOWED_APP_ORIGIN)
  );
}

function isRadialSender(event) {
  return Boolean(
    radialWin &&
      !radialWin.isDestroyed() &&
      isAuthorizedRendererEvent(event, radialWin.webContents, ALLOWED_APP_ORIGIN)
  );
}

function buildRadialOverlayUrl() {
  try {
    const u = new URL(TARGET_URL);
    u.searchParams.set('mode', 'radial');
    return u.toString();
  } catch {
    return TARGET_URL.includes('mode=pet')
      ? TARGET_URL.replace('mode=pet', 'mode=radial')
      : `${TARGET_URL}${TARGET_URL.includes('?') ? '&' : '?'}mode=radial`;
  }
}

function stopRadialPolling() {
  if (radialPollTimer) {
    clearInterval(radialPollTimer);
    radialPollTimer = null;
  }
}

function closeRadialOverlay() {
  radialSessionActive = false;
  radialFallbackRmbDown = false;
  pendingRadialSession = null;
  stopRadialPolling();
  if (radialWin && !radialWin.isDestroyed() && radialWin.isVisible()) {
    applyPetBackgroundThrottling(radialWin, false);
    radialWin.hide();
  }
}

function rotateLocalMonitorToken() {
  const ok = Boolean(
    aiMonitor &&
      typeof aiMonitor.rotateToken === 'function' &&
      aiMonitor.rotateToken()
  );
  sendMainAction({
    type: 'pet-toast',
    text: ok
      ? '本地监控令牌已轮换；请更新油猴脚本的 API_TOKEN'
      : '令牌轮换失败：无法写入本地令牌文件',
  });
  rebuildTrayMenu();
  return ok;
}

function executeRadialMenuAction(actionId) {
  if (isQuitting || !actionId) return;
  switch (actionId) {
    case 'pose:transform': {
      if (trayState.transform && trayState.transform.target) {
        const targetId = trayState.transform.target;
        trayState.characterId = targetId;
        rebuildTrayMenu();
        sendMainAction({ type: 'select-character', characterId: targetId });
      }
      break;
    }
    case 'pose:taskbar-lean':
      setTaskbarLeanEnabled(!trayState.taskbarLean);
      break;
    case 'pose:toggle-char-visible': {
      const next = !trayState.characterVisible;
      setCharacterVisible(next);
      sendMainAction({ type: 'character-visible-changed', characterVisible: next });
      break;
    }
    case 'pose:reset-bounds':
      resetWindowBounds();
      break;
    case 'ai:toggle-enabled':
      if (aiMonitor) {
        const next = !aiMonitor.getSnapshot().enabled;
        aiMonitor.setEnabled(next);
        rebuildTrayMenu();
        sendMainAction({ type: 'pet-toast', text: next ? '已开启 AI 状态联动' : '已暂停 AI 状态联动' });
      }
      break;
    case 'ai:toggle-bottles':
      if (aiMonitor) {
        const next = !aiMonitor.getSnapshot().bottlesVisible;
        aiMonitor.setBottlesVisible(next);
        rebuildTrayMenu();
        sendMainAction({ type: 'pet-toast', text: next ? '已显示悬浮用量水瓶' : '已隐藏悬浮用量水瓶' });
      }
      break;
    case 'ai:refresh-quotas':
      if (aiMonitor) {
        aiMonitor.refreshAllQuotas();
        sendMainAction({ type: 'pet-toast', text: '正在刷新全部模型配额…' });
      }
      break;
    case 'ai:rotate-token':
      rotateLocalMonitorToken();
      break;
    case 'ai:reset-5h':
      if (aiMonitor) {
        aiMonitor.resetAllWindows('fiveHour');
        sendMainAction({ type: 'pet-toast', text: '已重置所有 5h 水位' });
      }
      break;
    case 'ai:reset-weekly':
      if (aiMonitor) {
        aiMonitor.resetAllWindows('weekly');
        sendMainAction({ type: 'pet-toast', text: '已重置所有周水位' });
      }
      break;
    case 'test:tour':
      if (aiMonitor) {
        if (demoTourActive) {
          stopStateDemoTour();
          aiMonitor.setManualState('idle', '');
        } else {
          startStateDemoTour();
        }
      }
      break;
    case 'test:thinking':
      stopStateDemoTour();
      aiMonitor?.setManualState('thinking', '深度思考中...');
      break;
    case 'test:reading':
      stopStateDemoTour();
      aiMonitor?.setManualState('reading', '查看 PetApp.tsx');
      break;
    case 'test:working':
      stopStateDemoTour();
      aiMonitor?.setManualState('working', '执行构建任务');
      break;
    case 'test:waiting_approval':
      stopStateDemoTour();
      aiMonitor?.setManualState('waiting_approval', '等待你的确认');
      break;
    case 'test:done_waiting':
      stopStateDemoTour();
      aiMonitor?.setManualState('done_waiting', '好啦，喝口茶~');
      break;
    case 'test:error':
      stopStateDemoTour();
      aiMonitor?.setManualState('error', '命令执行失败');
      break;
    case 'test:sleepy':
      stopStateDemoTour();
      aiMonitor?.setManualState('sleepy', '打盹中…');
      break;
    case 'test:idle':
      stopStateDemoTour();
      aiMonitor?.setManualState('idle', '');
      break;
    case 'tool:screenshot':
      if (process.platform === 'win32') {
        void shell.openExternal('ms-screenclip:').catch(() => {});
        sendMainAction({ type: 'pet-toast', text: '已启动截图（松手自动复制到剪贴板）' });
      }
      break;
    case 'tool:network-check':
      sendMainAction({ type: 'open-network-check' });
      break;
    case 'tool:copy-net-report':
      if (lastNetworkReport) {
        const lines = [
          '[GeminiDeskPet 网络与 IP 纯净度体检]',
          `反重力结论: ${lastNetworkReport.agyVerdictText}`,
          `出口 IP: ${lastNetworkReport.ipInfo?.ip || '未知'} (${lastNetworkReport.ipInfo?.countryCode || '?'} · ${lastNetworkReport.ipInfo?.city || ''})`,
          `运营商: ${lastNetworkReport.ipInfo?.isp || '未知'}`,
          `IP 纯净度: ${lastNetworkReport.purity?.score || 0}分 (${lastNetworkReport.purity?.label || ''})`,
          ...(Array.isArray(lastNetworkReport.endpoints)
            ? lastNetworkReport.endpoints.map((ep) => `- ${ep.label}: ${ep.note}`)
            : []),
        ];
        try {
          clipboard.writeText(lines.join('\n'));
          sendMainAction({ type: 'pet-toast', text: '体检报告已复制到剪贴板' });
        } catch {
          // ignore
        }
      }
      break;
    case 'launch:agy':
      launchDetachedTool('agy', [], undefined);
      break;
    case 'launch:gemini-cli':
      openGeminiCliTerminal();
      break;
    case 'launch:project-dir':
      void shell.openPath(PROJECT_DIR);
      break;
    case 'launch:pet-dir':
      void shell.openPath(path.dirname(process.execPath));
      break;
    case 'sys:auto-start': {
      const next = !getOpenAtLoginEnabled();
      setOpenAtLoginEnabled(next);
      sendMainAction({ type: 'pet-toast', text: next ? '已开启开机自动启动' : '已关闭开机自动启动' });
      break;
    }
    case 'sys:reload':
      reloadPetWindow(true);
      break;
    case 'sys:hide-window':
      setWindowVisible(false);
      break;
    case 'sys:quit':
      gracefulQuit();
      break;
    case 'guard:hydration': {
      petPrefs.hydrationReminderEnabled = !petPrefs.hydrationReminderEnabled;
      savePetPrefs();
      syncHydrationTimer();
      rebuildTrayMenu();
      sendMainAction({
        type: 'pet-toast',
        text: petPrefs.hydrationReminderEnabled
          ? '☕ 已开启 45 分钟护眼喝水提醒'
          : '已关闭 45 分钟护眼喝水提醒',
      });
      break;
    }
    case 'guard:sys-load': {
      petPrefs.systemGuardEnabled = !petPrefs.systemGuardEnabled;
      savePetPrefs();
      syncSystemGuardTimer();
      rebuildTrayMenu();
      sendMainAction({
        type: 'pet-toast',
        text: petPrefs.systemGuardEnabled ? '已开启系统内存/CPU 守护' : '已关闭系统内存/CPU 守护',
      });
      break;
    }
    case 'win:always-on-top':
      setAlwaysOnTopEnabled(!trayState.alwaysOnTop);
      break;
    case 'win:click-through':
      setClickThroughLocked(!trayState.clickThroughLocked);
      break;
    case 'win:capture-protect':
      setCaptureProtected(!trayState.captureProtected);
      break;
    case 'media:webcam':
      sendMainAction({ type: 'toggle-webcam' });
      break;
    case 'media:calibrate':
      sendMainAction({ type: 'calibrate' });
      break;
    case 'media:audio':
      sendMainAction({ type: 'toggle-audio' });
      break;
    default:
      break;
  }
}

function createRadialOverlayWindow() {
  if (radialWin && !radialWin.isDestroyed()) return;
  const primary = screen.getPrimaryDisplay().bounds;
  radialDisplayBounds = { ...primary };
  radialWinReady = false;

  radialWin = new BrowserWindow({
    show: false,
    x: primary.x,
    y: primary.y,
    width: primary.width,
    height: primary.height,
    title: '',
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    autoHideMenuBar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'pet-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  applyWin32FramelessFix(radialWin, true);
  applyWindowShape(radialWin, primary);
  safeSetAlwaysOnTop(radialWin, true, 'screen-saver');
  // Pure click-through: main process streams 100Hz global cursor + RMB state so OS capture never breaks
  safeSetIgnoreMouseEvents(radialWin, true, false);
  applyPetBackgroundThrottling(radialWin, false);

  radialWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  radialWin.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppOrigin(url)) event.preventDefault();
  });
  radialWin.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedAppOrigin(url)) event.preventDefault();
  });
  radialWin.on('closed', () => {
    stopRadialPolling();
    radialWin = null;
    radialWinReady = false;
  });

  try {
    const res = radialWin.loadURL(buildRadialOverlayUrl());
    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  } catch {
    // ignore load failures
  }
}

function openRadialOverlay() {
  if (isQuitting || trayState.clickThroughLocked) return;
  if (!radialWin || radialWin.isDestroyed()) {
    createRadialOverlayWindow();
  }
  if (!radialWin || radialWin.isDestroyed()) return;

  stopGestureLoop(false);
  stopRadialPolling();

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const dBounds = display.bounds;
  radialDisplayBounds = { ...dBounds };

  radialSessionId += 1;
  const sessionId = radialSessionId;
  radialSessionActive = true;
  radialFallbackRmbDown = true;

  const nodes = buildRadialMenuTree({
    trayState,
    aiMonitor,
    demoTourActive,
    petPrefs,
    openAtLogin: getOpenAtLoginEnabled(),
    captureProtectionAvailable: isCaptureProtectionAvailable(),
    hasLastNetworkReport: Boolean(lastNetworkReport),
  });

  const payload = {
    sessionId,
    anchorX: cursor.x - dBounds.x,
    anchorY: cursor.y - dBounds.y,
    screenWidth: dBounds.width,
    screenHeight: dBounds.height,
    nodes,
  };

  applyPetBackgroundThrottling(radialWin, true);
  radialWin.setBounds(dBounds, false);
  applyWin32FramelessFix(radialWin, true);
  applyWindowShape(radialWin, dBounds);
  applyContentProtection(radialWin, trayState.captureProtected);
  radialWin.showInactive();
  safeSetAlwaysOnTop(radialWin, true, 'screen-saver');
  safeSetIgnoreMouseEvents(radialWin, true, false);
  applyWin32FramelessFix(radialWin, false);

  if (radialWinReady && !radialWin.webContents.isDestroyed()) {
    radialWin.webContents.send('pet:radial-session', payload);
  } else {
    pendingRadialSession = payload;
  }

  let lastSentX = -99999;
  let lastSentY = -99999;
  let lastSentRmb = null;
  let lastSentEsc = false;

  radialPollTimer = setInterval(() => {
    if (
      isQuitting ||
      !radialSessionActive ||
      !radialWin ||
      radialWin.isDestroyed() ||
      radialWin.webContents.isDestroyed()
    ) {
      stopRadialPolling();
      return;
    }
    const pt = screen.getCursorScreenPoint();
    const lx = pt.x - radialDisplayBounds.x;
    const ly = pt.y - radialDisplayBounds.y;
    const rmbPressed = platformInput.hasRightMousePolling
      ? platformInput.isRightMousePressed()
      : radialFallbackRmbDown;
    const escPressed =
      typeof platformInput.isEscapePressed === 'function' ? platformInput.isEscapePressed() : false;

    if (
      lx !== lastSentX ||
      ly !== lastSentY ||
      rmbPressed !== lastSentRmb ||
      escPressed !== lastSentEsc
    ) {
      lastSentX = lx;
      lastSentY = ly;
      lastSentRmb = rmbPressed;
      lastSentEsc = escPressed;
      radialWin.webContents.send('pet:radial-pointer', {
        sessionId,
        x: lx,
        y: ly,
        rmbPressed,
        escPressed,
      });
    }
  }, 10);
}

function setupIpc() {
  // Chromium coalesces hidden page timers to seconds. Only wake the renderer
  // when its current clip is due, never run a background animation clock.
  ipcMain.on('pet:playback-deadline', (event, id, delay) => {
    if (isQuitting || !isPetSender(event)) return;
    clearTimeout(playbackTimer);
    playbackTimer = null;
    if (delay === null || !Number.isFinite(delay) || !Number.isSafeInteger(id)) return;
    playbackTimer = setTimeout(() => {
      playbackTimer = null;
      if (!isQuitting && !event.sender.isDestroyed()) event.sender.send('pet:playback-due', id);
    }, Math.max(1, Math.min(delay, 2_147_483_647)));
  });

  ipcMain.on('pet:set-passthrough', (event, passthrough, ctrlUnlockArmed) => {
    if (isQuitting || !isPetSender(event)) return;
    applyPassthrough(passthrough, Boolean(ctrlUnlockArmed));
  });

  ipcMain.on('pet:drag-start', (event) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    const cursor = screen.getCursorScreenPoint();
    const nowMs = Date.now();
    if (
      lastGlobalCursorX === null ||
      Math.abs(cursor.x - lastGlobalCursorX) >= 2 ||
      Math.abs(cursor.y - lastGlobalCursorY) >= 2
    ) {
      lastGlobalCursorX = cursor.x;
      lastGlobalCursorY = cursor.y;
      lastDesktopActivityMs = nowMs;
      if (desktopSleepActive) {
        desktopSleepActive = false;
        aiMonitor?.setDesktopSleepy?.(false);
      }
    } else if (!desktopSleepActive && nowMs - lastDesktopActivityMs >= DESKTOP_SLEEP_IDLE_MS) {
      desktopSleepActive = true;
      aiMonitor?.setDesktopSleepy?.(true);
    }

    const bounds = win.getBounds();
    dragState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startWinX: bounds.x,
      startWinY: bounds.y,
      startWidth: bounds.width,
      startHeight: bounds.height,
    };
    gestureTimer = setInterval(stepDragNow, 8);
  });

  ipcMain.on('pet:drag-move', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stepDragNow();
  });

  ipcMain.on('pet:drag-end', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(true);
  });

  ipcMain.on('pet:wheel-zoom', (event, deltaY) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    const factor = deltaY < 0 ? 1.08 : 1 / 1.08;
    const next = scaleBoundsFromBottomCenter(win.getBounds(), factor);
    win.setBounds(next, false);
    applyWindowShape(win, next);
    scheduleSaveBounds();
  });

  ipcMain.on('pet:middle-zoom-start', (event) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    const cursor = screen.getCursorScreenPoint();
    const nowMs = Date.now();
    if (
      lastGlobalCursorX === null ||
      Math.abs(cursor.x - lastGlobalCursorX) >= 2 ||
      Math.abs(cursor.y - lastGlobalCursorY) >= 2
    ) {
      lastGlobalCursorX = cursor.x;
      lastGlobalCursorY = cursor.y;
      lastDesktopActivityMs = nowMs;
      if (desktopSleepActive) {
        desktopSleepActive = false;
        aiMonitor?.setDesktopSleepy?.(false);
      }
    } else if (!desktopSleepActive && nowMs - lastDesktopActivityMs >= DESKTOP_SLEEP_IDLE_MS) {
      desktopSleepActive = true;
      aiMonitor?.setDesktopSleepy?.(true);
    }

    const bounds = win.getBounds();
    middleZoomState = {
      startCursorY: cursor.y,
      lastCursorY: cursor.y,
      startBounds: bounds,
    };
    gestureTimer = setInterval(stepMiddleZoomNow, 8);
  });

  ipcMain.on('pet:middle-zoom-move', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stepMiddleZoomNow();
  });

  ipcMain.on('pet:middle-zoom-end', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(true);
  });

  ipcMain.on('pet:resize-start', (event) => {
    if (isQuitting || !isPetSender(event) || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    const cursor = screen.getCursorScreenPoint();
    const nowMs = Date.now();
    if (
      lastGlobalCursorX === null ||
      Math.abs(cursor.x - lastGlobalCursorX) >= 2 ||
      Math.abs(cursor.y - lastGlobalCursorY) >= 2
    ) {
      lastGlobalCursorX = cursor.x;
      lastGlobalCursorY = cursor.y;
      lastDesktopActivityMs = nowMs;
      if (desktopSleepActive) {
        desktopSleepActive = false;
        aiMonitor?.setDesktopSleepy?.(false);
      }
    } else if (!desktopSleepActive && nowMs - lastDesktopActivityMs >= DESKTOP_SLEEP_IDLE_MS) {
      desktopSleepActive = true;
      aiMonitor?.setDesktopSleepy?.(true);
    }

    const bounds = win.getBounds();
    resizeState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startBounds: bounds,
    };
    gestureTimer = setInterval(stepResizeNow, 8);
  });

  ipcMain.on('pet:resize-move', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stepResizeNow();
  });

  ipcMain.on('pet:resize-end', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(true);
  });

  ipcMain.on('pet:reset-bounds', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    resetWindowBounds();
  });

  ipcMain.on('pet:set-visible', (event, visible) => {
    if (isQuitting || !isPetSender(event)) return;
    setWindowVisible(visible);
  });

  ipcMain.handle('pet:get-main-state', (event) => {
    if (!isPetSender(event)) return null;
    return {
      visible: trayState.visible,
      alwaysOnTop: trayState.alwaysOnTop,
      taskbarLean: trayState.taskbarLean,
      clickThroughLocked: trayState.clickThroughLocked,
      captureProtected: trayState.captureProtected,
      captureProtectionSupported: isCaptureProtectionAvailable(),
    };
  });

  ipcMain.on('pet:toggle-always-on-top', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    setAlwaysOnTopEnabled(!trayState.alwaysOnTop);
  });

  ipcMain.on('pet:toggle-taskbar-lean', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    setTaskbarLeanEnabled(!trayState.taskbarLean);
  });

  ipcMain.on('pet:set-character-visible', (event, visible) => {
    if (isQuitting || !isPetSender(event)) return;
    setCharacterVisible(visible);
  });

  ipcMain.handle('pet:run-network-check', async (event) => {
    if (isQuitting || !isPetSender(event)) return null;
    try {
      const rep = await runNetworkDiagnostics((url, opts) => net.fetch(url, opts));
      if (rep) lastNetworkReport = rep;
      return rep;
    } catch {
      return null;
    }
  });

  ipcMain.on('pet:radial-open', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    openRadialOverlay();
  });

  ipcMain.on('pet:radial-rmb-up', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    radialFallbackRmbDown = false;
  });

  ipcMain.on('pet:radial-ready', (event) => {
    if (isQuitting || !isRadialSender(event)) return;
    radialWinReady = true;
    if (pendingRadialSession && radialWin && !radialWin.isDestroyed()) {
      radialWin.webContents.send('pet:radial-session', pendingRadialSession);
      pendingRadialSession = null;
    }
  });

  ipcMain.on('pet:radial-execute', (event, actionId) => {
    if (isQuitting || !isRadialSender(event)) return;
    executeRadialMenuAction(String(actionId || ''));
  });

  ipcMain.on('pet:radial-close', (event) => {
    if (isQuitting || (!isRadialSender(event) && !isPetSender(event))) return;
    closeRadialOverlay();
  });

  ipcMain.on('pet:copy-text', (event, text) => {
    if (isQuitting || !isPetSender(event)) return;
    try {
      clipboard.writeText(String(text || ''));
    } catch {
      // ignore clipboard errors
    }
  });

  ipcMain.handle('pet:read-clipboard-text', (event) => {
    if (isQuitting || !isPetSender(event)) return '';
    try {
      return clipboard.readText();
    } catch {
      return '';
    }
  });

  ipcMain.on('pet:capture-screen-to-clipboard', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    if (process.platform === 'win32') {
      void shell.openExternal('ms-screenclip:').catch(() => {});
    }
  });

  ipcMain.handle('pet:ai-monitor-get', (event) => {
    if (!isPetSender(event) || !aiMonitor) return null;
    return aiMonitor.getSnapshot();
  });

  ipcMain.on('pet:ai-monitor-patch-quota', (event, patch) => {
    if (isQuitting || !isPetSender(event) || !aiMonitor) return;
    aiMonitor.patchQuota(patch);
  });

  ipcMain.on('pet:ai-monitor-set-state', (event, state, detail) => {
    if (isQuitting || !isPetSender(event) || !aiMonitor) return;
    aiMonitor.setManualState(state, detail);
    rebuildTrayMenu();
  });

  ipcMain.on('pet:ai-monitor-set-deepseek-config', (event, config) => {
    if (isQuitting || !isPetSender(event) || !aiMonitor) return;
    aiMonitor.setDeepSeekConfig(config);
  });

  ipcMain.on('pet:ai-monitor-refresh-all', (event) => {
    if (isQuitting || !isPetSender(event) || !aiMonitor) return;
    aiMonitor.refreshAllQuotas();
  });

  ipcMain.on('pet:set-locked', (event, locked) => {
    if (isQuitting || !isPetSender(event)) return;
    setClickThroughLocked(locked);
  });

  ipcMain.on('pet:show-context-menu', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    stopGestureLoop(false);
    const menu = buildPetContextMenu();
    menu.popup({ window: win });
  });

  ipcMain.on('pet:close', (event) => {
    if (isQuitting || !isPetSender(event)) return;
    gracefulQuit();
  });

  ipcMain.on('pet:sync-tray', (event, payload) => {
    if (isQuitting || !isPetSender(event)) return;
    if (!payload || typeof payload !== 'object') return;
    // visible, clickThroughLocked, and captureProtected are owned strictly by main process
    if (typeof payload.characterId === 'string') trayState.characterId = payload.characterId;
    if (Array.isArray(payload.characters)) trayState.characters = payload.characters;
    if (payload.transform === null || (payload.transform && typeof payload.transform === 'object')) {
      trayState.transform = payload.transform;
    }
    if (Array.isArray(payload.expressions)) trayState.expressions = payload.expressions;
    if (typeof payload.activeExpressionId === 'string') {
      trayState.activeExpressionId = payload.activeExpressionId;
    }
    if (typeof payload.autoLeisureActive === 'boolean') {
      trayState.autoLeisureActive = payload.autoLeisureActive;
    }
    if (typeof payload.webcamActive === 'boolean') trayState.webcamActive = payload.webcamActive;
    if (typeof payload.audioActive === 'boolean') trayState.audioActive = payload.audioActive;
    rebuildTrayMenu();
  });
}

function setupParentIpcBridge() {
  process.on('message', (msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'quit' || (msg.type === 'command' && msg.action === 'quit')) {
      gracefulQuit();
      return;
    }
    if (isQuitting) return;
    if (msg.type === 'show') {
      setWindowVisible(true);
    } else if (msg.type === 'command') {
      if (msg.action === 'toggle-visible') {
        setWindowVisible(!trayState.visible);
      } else if (msg.action === 'toggle-lock') {
        setClickThroughLocked(!trayState.clickThroughLocked);
      } else if (msg.action === 'toggle-capture-protection') {
        setCaptureProtected(!trayState.captureProtected);
      } else if (msg.action === 'reset-bounds') {
        resetWindowBounds();
      } else if (msg.action === 'show') {
        setWindowVisible(true);
      }
    }
  });

  // Fires only when parent Vite dev server exits/disconnects (safe on Windows GUI Electron)
  process.on('disconnect', () => {
    gracefulQuit();
  });
}

function createPetWindow() {
  const initialBounds = loadValidatedBounds();
  Menu.setApplicationMenu(null);

  win = new BrowserWindow({
    show: false,
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    title: '',
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    autoHideMenuBar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'pet-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  applyWin32FramelessFix(win, true);
  applyWindowShape(win, initialBounds);
  safeSetAlwaysOnTop(win, true, 'screen-saver');
  safeSetIgnoreMouseEvents(win, true, true);
  currentPassthrough = true;
  currentForward = true;

  win.once('ready-to-show', () => {
    if (isQuitting || !win || win.isDestroyed()) return;
    if (!trayState.visible) {
      applyPetBackgroundThrottling(win, false);
      return;
    }
    applyPetBackgroundThrottling(win, true);
    applyWin32FramelessFix(win, true);
    applyWindowShape(win);
    applyContentProtection(win, trayState.captureProtected);
    win.showInactive();
    safeSetAlwaysOnTop(win, true, 'screen-saver');
    applyWin32FramelessFix(win, false);
    if (trayState.captureProtected) {
      applyContentProtection(win, true);
    }
    startCursorPolling();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppOrigin(url)) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedAppOrigin(url)) event.preventDefault();
  });
  win.webContents.on('did-start-loading', () => {
    mainFrameLoadFailed = false;
  });
  win.webContents.on('did-finish-load', () => {
    const currentUrl =
      typeof win?.webContents?.getURL === 'function' ? String(win.webContents.getURL() || '') : '';
    if (mainFrameLoadFailed || currentUrl.startsWith('chrome-error:')) {
      return;
    }
    reloadAttempts = 0;
    clearReloadTimer();
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    warnLog(`[pet-main] did-fail-load ${errorCode} ${errorDescription} (${validatedURL})\n`);
    if (isMainFrame !== false && errorCode !== -3) {
      mainFrameLoadFailed = true;
      scheduleRendererRecovery(`did-fail-load ${errorCode}`);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    stopGestureLoop(false);
    const reason = details && details.reason ? details.reason : 'unknown';
    warnLog(`[pet-main] render-process-gone: ${reason}\n`);
    if (reason !== 'clean-exit') {
      scheduleRendererRecovery(`render-process-gone: ${reason}`);
    }
  });

  // A native app hide can leave document.hidden false on macOS. Keep the
  // renderer and cursor polling in sync even when the tray wasn't involved.
  const onVisibility = (visible) => {
    applyPetBackgroundThrottling(win, visible);
    if (isQuitting) return;
    if (!visible) {
      resetLockedInputOnHide();
      stopCursorPolling();
    }
    if (trayState.visible === visible) return;
    trayState.visible = visible;
    if (visible) startCursorPolling();
    rebuildTrayMenu();
    sendMainAction({ type: 'visibility-changed', visible });
  };
  win.on('show', () => onVisibility(true));
  win.on('hide', () => onVisibility(false));
  win.on('moved', scheduleSaveBounds);
  win.on('resized', scheduleSaveBounds);
  win.on('close', () => flushSaveBoundsNow());
  win.on('closed', () => {
    clearSaveBoundsTimer();
    clearReloadTimer();
    mainFrameLoadFailed = false;
    clearTimeout(playbackTimer);
    playbackTimer = null;
    stopGestureLoop(false);
    stopCursorPolling();
    win = null;
  });

  reloadPetWindow(true);
}

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    setWindowVisible(true);
  }
});

const readyChain = app.whenReady().then(() => {
  loadPetPrefs();
  aiMonitor = createAiMonitorService({
    storageDir: app.getPath('userData'),
    allowedOrigins: ALLOWED_APP_ORIGIN ? [ALLOWED_APP_ORIGIN] : [],
    secretStore: {
      isAvailable: () => {
        try {
          return Boolean(
            safeStorage &&
            typeof safeStorage.isEncryptionAvailable === 'function' &&
            safeStorage.isEncryptionAvailable()
          );
        } catch {
          return false;
        }
      },
      encryptString: (plainText) => safeStorage.encryptString(plainText),
      decryptString: (encrypted) => safeStorage.decryptString(encrypted),
    },
    onUpdate: (snap) => {
      sendAiMonitorUpdate(snap);
      rebuildTrayMenu();
    },
    warnLog,
  });
  setupMediaPermissions();
  setupIpc();
  setupTray();
  createPetWindow();
  createRadialOverlayWindow();
  setupParentIpcBridge();
  syncHydrationTimer();
  syncSystemGuardTimer();
});
if (readyChain && typeof readyChain.catch === 'function') {
  readyChain.catch((err) => {
    warnLog(`[pet-main] startup failed: ${err && err.message ? err.message : String(err)}\n`);
    app.quit();
  });
}

app.on('before-quit', () => {
  clearReloadTimer();
  stopRadialPolling();
  stopStateDemoTour();
  if (hydrationTimer) {
    clearInterval(hydrationTimer);
    hydrationTimer = null;
  }
  if (systemGuardTimer) {
    clearInterval(systemGuardTimer);
    systemGuardTimer = null;
  }
  stopGestureLoop(false);
  stopCursorPolling();
  flushSaveBoundsNow();
  aiMonitor?.dispose();
  aiMonitor = null;
  platformInput?.dispose();
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore tray cleanup failures
    }
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore tray cleanup failures
    }
    tray = null;
  }
  app.quit();
});
