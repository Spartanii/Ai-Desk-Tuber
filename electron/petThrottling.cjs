'use strict';

/**
 * Resolves the Electron `webContents.setBackgroundThrottling(allowed)` setting
 * for the Desktop Pet window: throttle while hidden, unthrottled while visible.
 */
function resolvePetBackgroundThrottling(visible) {
  return !visible;
}

/**
 * Safely toggles Electron background throttling on a BrowserWindow's webContents.
 * Returns the applied boolean flag, or null when the window/webContents is unavailable.
 */
function applyPetBackgroundThrottling(targetWin, visible) {
  if (!targetWin || (typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())) {
    return null;
  }
  const wc = targetWin.webContents;
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) {
    return null;
  }
  if (typeof wc.setBackgroundThrottling !== 'function') {
    return null;
  }
  const throttle = resolvePetBackgroundThrottling(Boolean(visible));
  // On Electron 35, repeating the setter in the native hide event can wake the
  // hidden render widget and keep requestAnimationFrame running at full speed.
  if (typeof wc.getBackgroundThrottling !== 'function' || wc.getBackgroundThrottling() !== throttle) {
    wc.setBackgroundThrottling(throttle);
  }
  return throttle;
}

module.exports = {
  resolvePetBackgroundThrottling,
  applyPetBackgroundThrottling,
};
