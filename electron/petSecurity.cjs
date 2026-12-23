'use strict';

/** Normalizes only local loopback HTTP(S) origins; wildcard or LAN origins are rejected. */
function toLoopbackHttpOrigin(urlString) {
  if (typeof urlString !== 'string' || !urlString) return '';
  try {
    const parsed = new URL(urlString);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (host === 'localhost' || host === '127.0.0.1' || host === '::1')
    ) {
      return parsed.origin;
    }
  } catch {
    // Malformed URLs never match.
  }
  return '';
}

/** Exact scheme + loopback host + port match; a different localhost port is not allowed. */
function isExactAllowedOrigin(urlString, allowedOrigin) {
  const expected = toLoopbackHttpOrigin(allowedOrigin);
  if (!expected) return false;
  try {
    const parsed = new URL(urlString);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin === expected
    );
  } catch {
    return false;
  }
}

/**
 * Accepts IPC only from the expected webContents, its main frame, and the exact UI origin.
 * This closes navigation/subframe gaps that an identity-only event.sender check leaves open.
 */
function isAuthorizedRendererEvent(event, webContents, allowedOrigin) {
  if (!event || !webContents || event.sender !== webContents) return false;
  const frame = event.senderFrame;
  if (!frame || typeof frame.url !== 'string' || !frame.url) return false;
  // WebFrameMain.parent is null only for the top-level frame; subframes are never trusted.
  if (frame.parent !== null) return false;
  return isExactAllowedOrigin(frame.url, allowedOrigin);
}

module.exports = {
  toLoopbackHttpOrigin,
  isExactAllowedOrigin,
  isAuthorizedRendererEvent,
};
