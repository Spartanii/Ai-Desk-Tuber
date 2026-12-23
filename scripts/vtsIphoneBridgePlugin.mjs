import dgram from 'node:dgram';
import { isIPv4, isIPv6 } from 'node:net';
import os from 'node:os';

const DEFAULT_IPHONE_PORT = 21412;
const PREFERRED_LISTEN_PORT = 11125;
const MAX_PART_VISIBILITY_KEYS = 512;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TRACKING_MODES = new Set(['cursor', 'gyro', 'demo', 'webcam', 'manual']);
const BOOLEAN_TRACKING_CONFIG_KEYS = ['mirror', 'privacyMode', 'showLandmarks', 'audioLipSync'];
const NUMERIC_TRACKING_CONFIG_KEYS = [
  'smoothing',
  'headSensitivity',
  'eyeSensitivity',
  'mouthSensitivity',
];

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createBridgeError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isLoopbackHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '[::1]') {
    return true;
  }
  return isIPv4(host) && host.startsWith('127.');
}

function isPrivateIpv4(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 || // 10.0.0.0/8 (RFC 1918)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC 1918)
    (a === 192 && b === 168) || // 192.168.0.0/16 (RFC 1918)
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (RFC 6598 CGNAT / Tailscale)
    (a === 169 && b === 254) // 169.254.0.0/16 (RFC 3927 link-local)
  );
}

function isPrivateIpHostname(hostname) {
  const raw = String(hostname || '').trim().toLowerCase();
  const bare = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (isPrivateIpv4(bare)) {
    return true;
  }
  if (!isIPv6(bare)) {
    return false;
  }
  // IPv4-mapped IPv6 (WHATWG URL normalizes ::ffff:a.b.c.d to ::ffff:hhhh:hhhh)
  const v4MappedHex = bare.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    const mappedIpv4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    return isPrivateIpv4(mappedIpv4) || mappedIpv4.startsWith('127.');
  }
  if (bare.startsWith('::ffff:')) {
    const mapped = bare.slice(7);
    return isPrivateIpv4(mapped) || (isIPv4(mapped) && mapped.startsWith('127.'));
  }
  // Leading "::" means first 16-bit group is 0x0000 (not ULA or link-local).
  if (bare.startsWith(':')) {
    return false;
  }
  const firstGroup = bare.split(':', 1)[0];
  if (!/^[0-9a-f]{1,4}$/.test(firstGroup)) {
    return false;
  }
  const h0 = parseInt(firstGroup, 16);
  // fc00::/7 (ULA: fc00..fdff) or fe80::/10 (link-local: fe80..febf)
  return (h0 & 0xfe00) === 0xfc00 || (h0 & 0xffc0) === 0xfe80;
}

// HTTP/2 normally supplies only :authority. Use the same host for discovery
// and control requests, and never choose between conflicting headers.
function bridgeAuthority(headers) {
  const host = Array.isArray(headers.host) && headers.host.length === 1 ? headers.host[0] : headers.host;
  const authority = headers[':authority'];
  if (authority !== undefined && host !== undefined && authority !== host) return null;
  const value = authority ?? host;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && !/[\s/\\@?#]/.test(trimmed) ? trimmed : null;
}

function normalizeRemoteIpv4(addr) {
  if (typeof addr !== 'string') return '';
  const trimmed = addr.trim().toLowerCase();
  if (trimmed.startsWith('::ffff:')) {
    const tail = trimmed.slice(7);
    if (isIPv4(tail)) return tail;
    const v4MappedHex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (v4MappedHex) {
      const hi = parseInt(v4MappedHex[1], 16);
      const lo = parseInt(v4MappedHex[2], 16);
      return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    }
  }
  return trimmed;
}

export function isAllowedBridgeOrigin(req, localLanIps = []) {
  const headers = req?.headers ?? {};
  const host = bridgeAuthority(headers);
  if (headers[':authority'] !== undefined && !host) return false;
  if (Array.isArray(headers.origin) && headers.origin.length > 1) {
    return false;
  }
  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
  const secFetchSites = Array.isArray(headers['sec-fetch-site'])
    ? headers['sec-fetch-site']
    : headers['sec-fetch-site'] === undefined
      ? []
      : [headers['sec-fetch-site']];
  const isCrossSiteFetch = secFetchSites.some((val) =>
    String(val || '')
      .split(',')
      .some((part) => part.trim().toLowerCase() === 'cross-site')
  );

  // Reject browser cross-site fetches unconditionally, even with missing or loopback Origin.
  if (isCrossSiteFetch) {
    return false;
  }

  // Non-browser clients (curl, local scripts) omit Origin.
  if (rawOrigin === undefined) {
    return true;
  }
  if (typeof rawOrigin !== 'string') {
    return false;
  }
  const trimmedOrigin = rawOrigin.trim();
  if (!trimmedOrigin || /\s/.test(trimmedOrigin)) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(trimmedOrigin);
  } catch {
    return false;
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    return false;
  }

  // Require Origin host === Host (including port) for both loopback and private/LAN IPs
  // so another local web app/port or cross-site LAN page cannot POST to control endpoints.
  if (!host) return false;
  let parsedHost;
  try {
    parsedHost = new URL(`${parsed.protocol}//${host}`);
  } catch {
    return false;
  }
  if (
    parsedHost.username ||
    parsedHost.password ||
    parsedHost.pathname !== '/' ||
    parsedHost.search ||
    parsedHost.hash
  ) {
    return false;
  }
  if (parsed.host.toLowerCase() !== parsedHost.host.toLowerCase()) {
    return false;
  }
  if (isLoopbackHostname(parsed.hostname)) {
    return true;
  }
  return localLanIps.includes(parsed.hostname) || isPrivateIpHostname(parsed.hostname);
}

function sanitizeTrackingConfigPatch(raw) {
  if (raw === null) return null;
  if (!isPlainObject(raw)) return undefined;
  const clean = {};
  let hasField = false;
  if (typeof raw.mode === 'string' && VALID_TRACKING_MODES.has(raw.mode)) {
    clean.mode = raw.mode;
    hasField = true;
  }
  for (const key of BOOLEAN_TRACKING_CONFIG_KEYS) {
    if (typeof raw[key] === 'boolean') {
      clean[key] = raw[key];
      hasField = true;
    }
  }
  for (const key of NUMERIC_TRACKING_CONFIG_KEYS) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) {
      clean[key] = raw[key];
      hasField = true;
    }
  }
  return hasField ? clean : undefined;
}

function sanitizeBooleanMap(raw, { allowEmpty = false } = {}) {
  if (!isPlainObject(raw)) return undefined;
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    return allowEmpty ? {} : undefined;
  }
  const clean = {};
  let count = 0;
  for (const [key, val] of entries) {
    if (count >= MAX_PART_VISIBILITY_KEYS) break;
    if (
      !key ||
      key.length > 128 ||
      FORBIDDEN_KEYS.has(key) ||
      typeof val !== 'boolean'
    ) {
      continue;
    }
    clean[key] = val;
    count++;
  }
  return count > 0 ? clean : undefined;
}

function mergeCappedBooleanMap(prev, next) {
  if (!next) return prev;
  const merged = { ...prev, ...next };
  const entries = Object.entries(merged);
  return entries.length > MAX_PART_VISIBILITY_KEYS
    ? Object.fromEntries(entries.slice(-MAX_PART_VISIBILITY_KEYS))
    : merged;
}

export function sanitizeControlPatch(raw) {
  if (!isPlainObject(raw)) return null;
  const clean = {};
  let hasField = false;

  if (typeof raw.characterId === 'string') {
    const id = raw.characterId.trim();
    if (id.length > 0 && id.length <= 200) {
      clean.characterId = id;
      hasField = true;
    }
  }

  if (typeof raw.expressionId === 'string') {
    const id = raw.expressionId.trim();
    if (id.length > 0 && id.length <= 100) {
      clean.expressionId = id;
      hasField = true;
    }
  }

  if (typeof raw.calibrateSeq === 'number' && Number.isFinite(raw.calibrateSeq)) {
    clean.calibrateSeq = raw.calibrateSeq;
    hasField = true;
  }

  const partVis = sanitizeBooleanMap(raw.partVisibility);
  if (partVis) {
    clean.partVisibility = partVis;
    hasField = true;
  }

  const basePartVis = sanitizeBooleanMap(raw.basePartVisibility);
  if (basePartVis) {
    clean.basePartVisibility = basePartVis;
    hasField = true;
  }

  const exprOverrides = sanitizeBooleanMap(raw.exprPartOverrides, { allowEmpty: true });
  if (exprOverrides !== undefined) {
    clean.exprPartOverrides = exprOverrides;
    hasField = true;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'trackingConfig')) {
    const cfg = sanitizeTrackingConfigPatch(raw.trackingConfig);
    if (cfg !== undefined) {
      clean.trackingConfig = cfg;
      hasField = true;
    }
  }

  return hasField ? clean : null;
}

function getLocalLanIps() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  const rank = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    if (ip.startsWith('198.18.') || ip.startsWith('169.254.')) return 9;
    return 5;
  };
  return ips.sort((a, b) => rank(a) - rank(b));
}

const MAX_JSON_BODY_BYTES = 65536;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    let ended = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        req.pause?.();
        fail(createBridgeError('BODY_TOO_LARGE', 413));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      ended = true;
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks, totalBytes).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(createBridgeError('INVALID_JSON', 400));
      }
    });
    req.on('aborted', () => fail(createBridgeError('REQUEST_ABORTED', 400)));
    req.on('close', () => {
      if (!ended && !req.complete) {
        fail(createBridgeError('REQUEST_ABORTED', 400));
      }
    });
    req.on('error', () => fail(createBridgeError('INVALID_REQUEST_BODY', 400)));
  });
}

function normalizeTrackingPayload(raw) {
  const faceFound = Boolean(raw.FaceFound ?? raw.faceFound ?? false);
  const rot = raw.Rotation ?? raw.rotation ?? { x: 0, y: 0, z: 0 };
  const pos = raw.Position ?? raw.position ?? { x: 0, y: 0, z: 0 };
  const eyeL = raw.EyeLeft ?? raw.eyeLeft ?? { x: 0, y: 0, z: 0 };
  const eyeR = raw.EyeRight ?? raw.eyeRight ?? { x: 0, y: 0, z: 0 };
  const hotkey = typeof (raw.Hotkey ?? raw.hotkey) === 'number' ? (raw.Hotkey ?? raw.hotkey) : -1;
  const timestamp = Number(raw.Timestamp ?? raw.timestamp ?? Date.now());

  const blendShapes = {};
  const rawBs = raw.BlendShapes ?? raw.blendShapes;
  if (Array.isArray(rawBs)) {
    for (const item of rawBs) {
      if (!item || typeof item.k !== 'string') continue;
      const key = item.k.charAt(0).toLowerCase() + item.k.slice(1);
      blendShapes[key] = Number(item.v) || 0;
    }
  } else if (rawBs && typeof rawBs === 'object') {
    for (const [k, v] of Object.entries(rawBs)) {
      const key = k.charAt(0).toLowerCase() + k.slice(1);
      blendShapes[key] = Number(v) || 0;
    }
  }

  return {
    timestamp,
    hotkey,
    faceFound,
    rotation: {
      x: Number(rot.x ?? rot.yaw ?? 0) || 0,
      y: Number(rot.y ?? rot.pitch ?? 0) || 0,
      z: Number(rot.z ?? rot.roll ?? 0) || 0,
    },
    position: {
      x: Number(pos.x ?? 0) || 0,
      y: Number(pos.y ?? 0) || 0,
      z: Number(pos.z ?? 0) || 0,
    },
    eyeLeft: {
      x: Number(eyeL.x ?? 0) || 0,
      y: Number(eyeL.y ?? 0) || 0,
      z: Number(eyeL.z ?? 0) || 0,
    },
    eyeRight: {
      x: Number(eyeR.x ?? 0) || 0,
      y: Number(eyeR.y ?? 0) || 0,
      z: Number(eyeR.z ?? 0) || 0,
    },
    blendShapes,
  };
}

export function createBridgeController(deps = {}) {
  const createSocket = deps.createSocket ?? ((type) => dgram.createSocket(type));
  const setIntervalImpl = deps.setInterval ?? setInterval;
  const clearIntervalImpl = deps.clearInterval ?? clearInterval;
  const now = deps.now ?? (() => Date.now());
  const getLanIps = deps.getLocalLanIps ?? getLocalLanIps;

  let udpSocket = null;
  let pendingSocketPromise = null;
  let listenPort = 0;
  let keepaliveTimer = null;
  let statusTimer = null;
  let connectionSeq = 0;
  let statusSeq = 0;
  let closed = false;

  let connected = false;
  let iphoneIp = '';
  let iphonePort = DEFAULT_IPHONE_PORT;
  let lastPacketAt = 0;
  let packetsInWindow = 0;
  let pps = 0;
  let lastError = null;

  const sseClients = new Map();

  let characterSelected = false;
  let controlState = {
    characterId: 'langcore',
    expressionId: 'default',
    partVisibility: {},
    basePartVisibility: {},
    exprPartOverrides: {},
    calibrateSeq: 0,
    trackingConfig: null,
  };

  function getStatus() {
    const ts = now();
    const receiving = connected && lastPacketAt > 0 && ts - lastPacketAt < 1800;
    return {
      statusSeq,
      connected,
      receiving,
      iphoneIp,
      iphonePort,
      listenPort,
      pps: receiving ? pps : 0,
      pcIps: getLanIps(),
      lastError,
      controlState,
    };
  }

  function nextStatus() {
    statusSeq += 1;
    return getStatus();
  }

  function removeSseClient(res) {
    const heartbeat = sseClients.get(res);
    if (heartbeat) {
      clearIntervalImpl(heartbeat);
    }
    sseClients.delete(res);
  }

  function broadcastEvent(eventName, payload) {
    if (sseClients.size === 0) return;
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...sseClients.keys()]) {
      try {
        res.write(msg);
      } catch {
        removeSseClient(res);
      }
    }
  }

  function ensureUdpSocket() {
    if (closed) {
      return Promise.reject(createBridgeError('BRIDGE_CLOSED', 503));
    }
    if (udpSocket && listenPort > 0) {
      return Promise.resolve(listenPort);
    }
    if (pendingSocketPromise) {
      return pendingSocketPromise;
    }
    pendingSocketPromise = new Promise((resolve, reject) => {
      const tryBind = (portToBind, allowFallback) => {
        const sock = createSocket('udp4');
        let bound = false;
        let failed = false;

        sock.on('message', (msg, rinfo) => {
          if (!connected || sock !== udpSocket) return;
          if (!iphoneIp || normalizeRemoteIpv4(rinfo?.address) !== iphoneIp) return;
          try {
            const parsed = JSON.parse(msg.toString('utf8'));
            const normalized = normalizeTrackingPayload(parsed);
            lastPacketAt = now();
            packetsInWindow++;
            lastError = null;
            broadcastEvent('tracking', { ...normalized, pps });
          } catch {
            // Ignore malformed packets
          }
        });

        sock.on('error', (err) => {
          if (!bound) {
            if (failed) return;
            failed = true;
            try {
              sock.close();
            } catch {
              // ignore
            }
            if (allowFallback && err.code === 'EADDRINUSE') {
              if (closed) {
                pendingSocketPromise = null;
                reject(createBridgeError('BRIDGE_CLOSED', 503));
                return;
              }
              tryBind(0, false);
              return;
            }
            pendingSocketPromise = null;
            reject(err);
            if (!closed) {
              lastError = err.message;
              broadcastEvent('status', nextStatus());
            }
            return;
          }
          if (!closed && sock === udpSocket) {
            lastError = err.message;
            broadcastEvent('status', nextStatus());
          }
        });

        sock.bind(portToBind, '0.0.0.0', () => {
          if (failed) {
            try {
              sock.close();
            } catch {
              // ignore
            }
            return;
          }
          bound = true;
          pendingSocketPromise = null;
          if (closed) {
            try {
              sock.close();
            } catch {
              // ignore
            }
            reject(createBridgeError('BRIDGE_CLOSED', 503));
            return;
          }
          udpSocket = sock;
          listenPort = sock.address().port;
          resolve(listenPort);
        });
      };

      tryBind(PREFERRED_LISTEN_PORT, true);
    });
    return pendingSocketPromise;
  }

  function sendKeepalive() {
    if (!connected || !udpSocket || !iphoneIp || listenPort <= 0) return;
    const sendSeq = connectionSeq;
    const reqPayload = JSON.stringify({
      messageType: 'iOSTrackingDataRequest',
      time: 4.5,
      sentBy: 'LangCoreLive2DStudio',
      ports: [listenPort],
    });
    const buf = Buffer.from(reqPayload, 'ascii');
    udpSocket.send(buf, 0, buf.length, iphonePort, iphoneIp, (err) => {
      if (err && connected && sendSeq === connectionSeq) {
        lastError = err.message;
      }
    });
  }

  async function connect(ip, port = DEFAULT_IPHONE_PORT) {
    const cleanIp = String(ip || '').trim();
    const parts = cleanIp.split('.');
    const validIpv4 =
      parts.length === 4 &&
      parts.every((seg) => /^\d{1,3}$/.test(seg) && Number(seg) >= 0 && Number(seg) <= 255);
    if (!validIpv4) {
      throw new Error('INVALID_IPV4');
    }
    const cleanPort = Number(port) || DEFAULT_IPHONE_PORT;
    const seq = ++connectionSeq;
    await ensureUdpSocket();
    if (closed) {
      throw createBridgeError('BRIDGE_CLOSED', 503);
    }
    if (seq !== connectionSeq) {
      throw createBridgeError('CONNECT_CANCELLED', 409);
    }

    iphoneIp = cleanIp;
    iphonePort = Math.max(1, Math.min(65535, cleanPort));
    connected = true;
    lastPacketAt = 0;
    packetsInWindow = 0;
    pps = 0;
    lastError = null;

    if (keepaliveTimer) clearIntervalImpl(keepaliveTimer);
    sendKeepalive();
    keepaliveTimer = setIntervalImpl(sendKeepalive, 1000);

    if (statusTimer) clearIntervalImpl(statusTimer);
    statusTimer = setIntervalImpl(() => {
      if (!connected) return;
      pps = packetsInWindow;
      packetsInWindow = 0;
      broadcastEvent('status', nextStatus());
    }, 1000);

    const st = nextStatus();
    broadcastEvent('status', st);
    return st;
  }

  function disconnect() {
    connectionSeq++;
    connected = false;
    if (keepaliveTimer) {
      clearIntervalImpl(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (statusTimer) {
      clearIntervalImpl(statusTimer);
      statusTimer = null;
    }
    lastPacketAt = 0;
    pps = 0;
    packetsInWindow = 0;
    lastError = null;
    const st = nextStatus();
    broadcastEvent('status', st);
    return st;
  }

  // A late SSE subscription must not replace the OBS URL's ?pkg= or ?char=
  // with the bridge's implicit default before Studio actually selects a pack.
  function streamControl() {
    return characterSelected ? controlState : { ...controlState, characterId: undefined };
  }

  function updateControl(patch) {
    const clean = sanitizeControlPatch(patch);
    if (!clean) {
      return controlState;
    }
    if (clean.characterId !== undefined) characterSelected = true;
    const charChanged =
      clean.characterId !== undefined && clean.characterId !== controlState.characterId;
    const exprChanged =
      clean.expressionId !== undefined && clean.expressionId !== controlState.expressionId;
    const prevPartVis = charChanged ? {} : controlState.partVisibility;
    const prevBaseVis = charChanged ? {} : controlState.basePartVisibility;
    const nextPartVisibility = mergeCappedBooleanMap(prevPartVis, clean.partVisibility);
    const nextBasePartVisibility = mergeCappedBooleanMap(prevBaseVis, clean.basePartVisibility);
    const nextExprPartOverrides = clean.exprPartOverrides
      ? clean.exprPartOverrides
      : charChanged || exprChanged
        ? {}
        : controlState.exprPartOverrides;
    let nextTrackingConfig = controlState.trackingConfig;
    if (Object.prototype.hasOwnProperty.call(clean, 'trackingConfig')) {
      nextTrackingConfig =
        clean.trackingConfig === null
          ? null
          : { ...(controlState.trackingConfig ?? {}), ...clean.trackingConfig };
    }
    controlState = {
      characterId: clean.characterId ?? controlState.characterId,
      expressionId: clean.expressionId ?? controlState.expressionId,
      partVisibility: nextPartVisibility,
      basePartVisibility: nextBasePartVisibility,
      exprPartOverrides: nextExprPartOverrides,
      calibrateSeq: clean.calibrateSeq ?? controlState.calibrateSeq,
      trackingConfig: nextTrackingConfig,
    };
    broadcastEvent('control', streamControl());
    return controlState;
  }

  function rejectForbiddenOrigin(req, res) {
    if (isAllowedBridgeOrigin(req, getLanIps())) {
      return false;
    }
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN_ORIGIN' }));
    return true;
  }

  function middleware(req, res, next) {
    const urlPath = (req.url || '').split('?')[0];
    if (!urlPath.startsWith('/api/iphone/')) {
      // A navigation normally omits Origin. Check the same-origin POST that the
      // iPhone controls will send, including addresses assigned to this machine.
      if ((req.method === 'GET' || req.method === 'HEAD') && req.headers?.accept?.includes('text/html')) {
        const host = bridgeAuthority(req.headers);
        const protocol = req.socket?.encrypted ? 'https://' : 'http://';
        if (host && isAllowedBridgeOrigin({ headers: { host, origin: protocol + host } }, getLanIps())) {
          res.appendHeader('Server-Timing', 'langcore-iphone');
        }
      }
      next();
      return;
    }

    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

    if (urlPath === '/api/iphone/status' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(getStatus()));
      return;
    }

    function sendBodyError(req, res, err, includeStatus = false) {
      const statusCode =
        err && typeof err === 'object' && typeof err.statusCode === 'number'
          ? err.statusCode
          : 400;
      res.statusCode = statusCode;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (statusCode === 413 && req.httpVersionMajor !== 2) {
        res.setHeader('Connection', 'close');
      }
      const payload = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        ...(includeStatus ? { status: getStatus() } : {}),
      };
      res.end(JSON.stringify(payload), () => {
        if (statusCode === 413) {
          setImmediate(() => {
            try {
              req.destroy?.();
            } catch {
              // ignore
            }
          });
        }
      });
    }

    if (urlPath === '/api/iphone/connect' && req.method === 'POST') {
      if (rejectForbiddenOrigin(req, res)) return;
      readJsonBody(req)
        .then(async (body) => {
          const st = await connect(body?.ip, body?.port);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: true, status: st }));
        })
        .catch((err) => sendBodyError(req, res, err, true));
      return;
    }

    if (urlPath === '/api/iphone/disconnect' && req.method === 'POST') {
      if (rejectForbiddenOrigin(req, res)) return;
      const st = disconnect();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true, status: st }));
      return;
    }

    if (urlPath === '/api/iphone/control' && req.method === 'POST') {
      if (rejectForbiddenOrigin(req, res)) return;
      readJsonBody(req)
        .then((body) => {
          const nextCtrl = updateControl(body);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: true, controlState: nextCtrl }));
        })
        .catch((err) => sendBodyError(req, res, err, false));
      return;
    }

    if (urlPath === '/api/iphone/stream' && req.method === 'GET') {
      if (closed) {
        res.statusCode = 503;
        res.end('Bridge closed');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        ...(req.httpVersionMajor === 2 ? {} : { Connection: 'keep-alive' }),
        'X-Accel-Buffering': 'no',
      });
      if (req.httpVersionMajor !== 2 && typeof req.socket?.setNoDelay === 'function') {
        req.socket.setNoDelay(true);
      }
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      const heartbeat = setIntervalImpl(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          removeSseClient(res);
        }
      }, 15000);
      sseClients.set(res, heartbeat);
      try {
        res.write(`event: status\ndata: ${JSON.stringify(getStatus())}\n\n`);
        res.write(`event: control\ndata: ${JSON.stringify(streamControl())}\n\n`);
      } catch {
        removeSseClient(res);
        return;
      }

      const cleanup = () => removeSseClient(res);
      req.on('close', cleanup);
      if (typeof res.on === 'function') {
        res.on('close', cleanup);
      }
      return;
    }

    res.statusCode = 404;
    res.end('Not found');
  }

  function close() {
    closed = true;
    pendingSocketPromise = null;
    disconnect();
    if (udpSocket) {
      try {
        udpSocket.close();
      } catch {
        // ignore
      }
      udpSocket = null;
      listenPort = 0;
    }
    for (const res of [...sseClients.keys()]) {
      removeSseClient(res);
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  }

  return { middleware, close, connect, disconnect, getStatus };
}

export function vtsIphoneBridgePlugin() {
  return {
    name: 'vts-iphone-udp-bridge',
    configureServer(server) {
      const bridge = createBridgeController();
      server.middlewares.use(bridge.middleware);
      server.httpServer?.once('close', () => bridge.close());
    },
    configurePreviewServer(server) {
      const bridge = createBridgeController();
      server.middlewares.use(bridge.middleware);
      server.httpServer?.once('close', () => bridge.close());
    },
  };
}
