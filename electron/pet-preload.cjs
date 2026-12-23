'use strict';

const { contextBridge, ipcRenderer } = require('electron');
let playbackSeq = 0;
let activePlaybackUnsub = null;

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('petAPI', {
  schedulePlaybackCheck(callback, delay) {
    if (activePlaybackUnsub) {
      activePlaybackUnsub();
      activePlaybackUnsub = null;
    }
    const id = ++playbackSeq;
    const unsubscribe = subscribe('pet:playback-due', (due) => {
      if (due !== id) return;
      unsubscribe();
      if (activePlaybackUnsub === unsubscribe) {
        activePlaybackUnsub = null;
      }
      callback();
    });
    activePlaybackUnsub = unsubscribe;
    ipcRenderer.send('pet:playback-deadline', id, delay);
    return () => {
      unsubscribe();
      if (activePlaybackUnsub === unsubscribe) {
        activePlaybackUnsub = null;
      }
      if (id === playbackSeq) ipcRenderer.send('pet:playback-deadline', id, null);
    };
  },
  setMousePassthrough(passthrough, ctrlUnlockArmed) {
    ipcRenderer.send('pet:set-passthrough', Boolean(passthrough), Boolean(ctrlUnlockArmed));
  },
  startDrag() {
    ipcRenderer.send('pet:drag-start');
  },
  dragMove() {
    ipcRenderer.send('pet:drag-move');
  },
  endDrag() {
    ipcRenderer.send('pet:drag-end');
  },
  wheelZoom(deltaY) {
    ipcRenderer.send('pet:wheel-zoom', Number(deltaY) || 0);
  },
  startMiddleZoom() {
    ipcRenderer.send('pet:middle-zoom-start');
  },
  middleZoomMove() {
    ipcRenderer.send('pet:middle-zoom-move');
  },
  endMiddleZoom() {
    ipcRenderer.send('pet:middle-zoom-end');
  },
  startResize() {
    ipcRenderer.send('pet:resize-start');
  },
  resizeMove() {
    ipcRenderer.send('pet:resize-move');
  },
  endResize() {
    ipcRenderer.send('pet:resize-end');
  },
  resetBounds() {
    ipcRenderer.send('pet:reset-bounds');
  },
  setVisible(visible) {
    ipcRenderer.send('pet:set-visible', Boolean(visible));
  },
  setClickThroughLocked(locked) {
    ipcRenderer.send('pet:set-locked', Boolean(locked));
  },
  toggleAlwaysOnTop() {
    ipcRenderer.send('pet:toggle-always-on-top');
  },
  toggleTaskbarLean() {
    ipcRenderer.send('pet:toggle-taskbar-lean');
  },
  setCharacterVisible(visible) {
    ipcRenderer.send('pet:set-character-visible', Boolean(visible));
  },
  runNetworkCheck() {
    return ipcRenderer.invoke('pet:run-network-check');
  },
  copyText(text) {
    ipcRenderer.send('pet:copy-text', String(text ?? ''));
  },
  readClipboardText() {
    return ipcRenderer.invoke('pet:read-clipboard-text');
  },
  openRadialMenu() {
    ipcRenderer.send('pet:radial-open');
  },
  notifyRadialRmbUp() {
    ipcRenderer.send('pet:radial-rmb-up');
  },
  notifyRadialReady() {
    ipcRenderer.send('pet:radial-ready');
  },
  executeRadialAction(actionId) {
    ipcRenderer.send('pet:radial-execute', String(actionId ?? ''));
  },
  closeRadialMenu() {
    ipcRenderer.send('pet:radial-close');
  },
  onRadialSession(cb) {
    return subscribe('pet:radial-session', cb);
  },
  onRadialPointer(cb) {
    return subscribe('pet:radial-pointer', cb);
  },
  captureScreenToClipboard() {
    ipcRenderer.send('pet:capture-screen-to-clipboard');
  },
  getMainState() {
    return ipcRenderer.invoke('pet:get-main-state');
  },
  showContextMenu() {
    ipcRenderer.send('pet:show-context-menu');
  },
  closePet() {
    ipcRenderer.send('pet:close');
  },
  syncTrayState(payload) {
    ipcRenderer.send('pet:sync-tray', payload);
  },
  onCursorTick(cb) {
    return subscribe('pet:cursor-tick', cb);
  },
  onMainAction(cb) {
    return subscribe('pet:main-action', cb);
  },
  getAiMonitorState() {
    return ipcRenderer.invoke('pet:ai-monitor-get');
  },
  onAiMonitorUpdate(cb) {
    return subscribe('pet:ai-monitor-update', cb);
  },
  patchAiQuota(patch) {
    ipcRenderer.send('pet:ai-monitor-patch-quota', patch);
  },
  setAiMonitorState(state, detail) {
    ipcRenderer.send('pet:ai-monitor-set-state', state, detail);
  },
  setDeepSeekConfig(config) {
    ipcRenderer.send('pet:ai-monitor-set-deepseek-config', config);
  },
  refreshAllAiQuotas() {
    ipcRenderer.send('pet:ai-monitor-refresh-all');
  },
});
