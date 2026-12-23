import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import {
  MAX_PNG_BYTES,
  MAX_TEXTURE_DIM,
  VIEWER_SCOPES,
  filterPartsByScope,
  hasPngSignature,
  planMouthDraw,
  planPartsDraw,
} from './model.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const DEFAULT_CHARS_SRC_DIR = path.join(REPO_ROOT, 'src', 'characters');
const HTML_PATH = path.join(__dirname, 'index.html');
const MODEL_PATH = path.join(__dirname, 'model.mjs');
const DEFAULT_PORT = Number(process.env.TEXTURE_VIEWER_PORT || 5174);
const DEFAULT_STUDIO_URL = (process.env.STUDIO_URL || 'http://localhost:5179').replace(/\/+$/, '');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/**
 * Resolves symlinks for an existing path, or walks up to the nearest existing ancestor when
 * the target has not been created yet (e.g. backup directories). Returns null for dangling
 * symlinks or unresolvable filesystem errors so callers fail closed.
 */
function resolveRealPath(targetPath) {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  const suffix = [];
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return suffix.length ? path.join(real, ...suffix.reverse()) : real;
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
        return null;
      }
      try {
        if (fs.lstatSync(current).isSymbolicLink()) {
          return null;
        }
      } catch {
        // Segment truly does not exist yet; continue walking to nearest existing ancestor
      }
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

/** Strict directory containment check (immune to sibling prefix collisions and symlink escapes). */
export function isInsideDir(parentDir, targetPath) {
  const realParent = resolveRealPath(parentDir);
  const realTarget = resolveRealPath(targetPath);
  if (!realParent || !realTarget) return false;
  const rel = path.relative(realParent, realTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Validate Host & Origin headers on POST endpoints to block DNS rebinding & cross-site POSTs. */
function isAllowedLocalOrigin(req, expectedPort) {
  const host = String(req.headers.host || '').toLowerCase();
  const validHosts = new Set([`127.0.0.1:${expectedPort}`, `localhost:${expectedPort}`]);
  if (!validHosts.has(host)) return false;

  const origin = req.headers.origin;
  if (origin) {
    const norm = String(origin).toLowerCase();
    const validOrigins = new Set([`http://127.0.0.1:${expectedPort}`, `http://localhost:${expectedPort}`]);
    if (!validOrigins.has(norm)) return false;
  }
  return true;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_PNG_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    let ended = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(err);
    };
    req.on('data', (c) => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        const err = new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`);
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      ended = true;
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => {
      const err = new Error('Request aborted');
      err.statusCode = 400;
      fail(err);
    });
    req.on('close', () => {
      if (!ended && !req.complete) {
        const err = new Error('Request closed prematurely');
        err.statusCode = 400;
        fail(err);
      }
    });
    req.on('error', (err) => fail(err));
  });
}

/**
 * Full server-side PNG validation: checks size, 8-byte signature, full pngjs decode
 * (rejecting truncated streams & corrupted CRCs), and WebGL max dimension guard.
 */
export function validatePngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: 'Empty payload: expected a valid PNG file.' };
  }
  if (buf.length > MAX_PNG_BYTES) {
    return { ok: false, error: `PNG exceeds ${Math.round(MAX_PNG_BYTES / (1024 * 1024))} MB limit.` };
  }
  if (!hasPngSignature(buf)) {
    return { ok: false, error: 'Invalid PNG signature.' };
  }
  let decoded;
  try {
    decoded = PNG.sync.read(buf);
  } catch (err) {
    return {
      ok: false,
      error: `Corrupted or truncated PNG: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!(decoded.width > 0) || !(decoded.height > 0)) {
    return { ok: false, error: 'PNG has invalid zero dimensions.' };
  }
  if (decoded.width > MAX_TEXTURE_DIM || decoded.height > MAX_TEXTURE_DIM) {
    return {
      ok: false,
      error: `PNG dimensions (${decoded.width}x${decoded.height}) exceed ${MAX_TEXTURE_DIM}x${MAX_TEXTURE_DIM} WebGL limit.`,
    };
  }
  const colorType = buf.length > 25 ? buf[25] : -1;
  return {
    ok: true,
    width: decoded.width,
    height: decoded.height,
    bytes: buf.length,
    colorType,
  };
}

function readPngStats(filePath) {
  const buf = fs.readFileSync(filePath);
  const stat = fs.statSync(filePath);
  let width = 0;
  let height = 0;
  let colorType = -1;
  if (buf.length >= 26 && hasPngSignature(buf)) {
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
    colorType = buf[25];
  } else {
    const png = PNG.sync.read(buf);
    width = png.width;
    height = png.height;
  }
  return { width, height, bytes: stat.size, colorType };
}

/**
 * Backup original PNG, then write replacement atomically (temp file + rename,
 * with Windows EPERM/EBUSY retry & safe fallback).
 */
export function atomicWriteWithBackup(targetPath, backupDir, partId, buf) {
  fs.mkdirSync(backupDir, { recursive: true });
  const safePartId = path.basename(String(partId || 'part')).replace(/[^a-zA-Z0-9._-]/g, '_');
  const backupPath = path.join(backupDir, `${safePartId}.${Date.now()}.png`);
  if (!isInsideDir(backupDir, backupPath)) {
    throw new Error(`Invalid backup path for part: ${partId}`);
  }
  fs.copyFileSync(targetPath, backupPath);

  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    let renamed = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
          continue;
        }
        throw err;
      }
    }
    if (!renamed) {
      if (lastErr && (lastErr.code === 'EPERM' || lastErr.code === 'EBUSY')) {
        fs.copyFileSync(tmpPath, targetPath);
      } else {
        throw lastErr;
      }
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup
      }
    }
  }
  return backupPath;
}

export function createTextureViewerServer({
  repoRoot = REPO_ROOT,
  publicDir = DEFAULT_PUBLIC_DIR,
  charsSrcDir = DEFAULT_CHARS_SRC_DIR,
  studioUrl = DEFAULT_STUDIO_URL,
} = {}) {
  function listCharacterPacks() {
    if (!fs.existsSync(charsSrcDir)) return [];
    const dirs = fs
      .readdirSync(charsSrcDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    const packs = [];
    for (const dir of dirs) {
      const pJson = path.join(charsSrcDir, dir, 'pack.json');
      if (!fs.existsSync(pJson)) continue;
      const raw = JSON.parse(fs.readFileSync(pJson, 'utf-8'));
      const assetBaseRel = String(raw.assetBase || `./characters/${raw.id}`)
        .replace(/^\.\//, '')
        .replace(/\/+$/, '');
      const rigFile = typeof raw.rig === 'string' && raw.rig ? raw.rig : 'rig.json';
      const rigPath = path.resolve(publicDir, assetBaseRel, rigFile);
      if (!isInsideDir(publicDir, rigPath) || !fs.existsSync(rigPath)) continue;
      const rig = JSON.parse(fs.readFileSync(rigPath, 'utf-8'));
      const allParts = filterPartsByScope(rig, 'all');
      if (allParts.length === 0) continue;
      packs.push({
        id: String(raw.id),
        order: raw.order ?? 99,
        name: raw.i18n?.en?.name || raw.i18n?.['zh-CN']?.name || String(raw.id),
        assetBaseRel,
        rigPath,
        partCount: allParts.length,
        mouthCount: filterPartsByScope(rig, 'mouth').length,
        eyeCount: filterPartsByScope(rig, 'eyes').length,
      });
    }
    return packs.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  function resolvePack(charId) {
    const packs = listCharacterPacks();
    if (!packs.length) throw new Error('No character packs with texture layers found');
    if (!charId) return packs[0];
    const found = packs.find((p) => p.id === charId);
    if (!found) {
      const err = new Error(`Unknown character pack: ${charId}`);
      err.statusCode = 404;
      throw err;
    }
    return found;
  }

  function resolvePartFile(rig, partId) {
    if (typeof partId !== 'string' || !partId.trim()) {
      const err = new Error('Missing or invalid part ID.');
      err.statusCode = 400;
      throw err;
    }
    const part = filterPartsByScope(rig, 'all').find((p) => p.id === partId);
    if (!part) {
      const err = new Error(`Layer not found in rig: ${partId}`);
      err.statusCode = 404;
      throw err;
    }
    const rel = String(part.src || '').replace(/^\.\//, '');
    const full = path.resolve(publicDir, rel);
    if (!isInsideDir(publicDir, full) || !fs.existsSync(full)) {
      const err = new Error(`Invalid part path: ${rel}`);
      err.statusCode = 400;
      throw err;
    }
    return { part, full, rel };
  }

  function enrichDrawPlan(drawPlan) {
    return drawPlan.map((entry) => {
      const rel = String(entry.src || '').replace(/^\.\//, '');
      const full = path.resolve(publicDir, rel);
      const canSavePng = path.extname(full).toLowerCase() === '.png';
      const stats = canSavePng && isInsideDir(publicDir, full) && fs.existsSync(full)
        ? { ...readPngStats(full), relPath: rel }
        : null;
      return { ...entry, stats, canSavePng };
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const addr = server.address();
      const activePort = typeof addr === 'object' && addr ? addr.port : DEFAULT_PORT;
      const url = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
      const pathname = url.pathname;

      if (req.method === 'POST' && !isAllowedLocalOrigin(req, activePort)) {
        sendJson(res, 403, { error: 'Forbidden: cross-origin or non-loopback POST blocked.' });
        return;
      }

      if (req.method === 'GET' && pathname === '/') {
        const html = fs.readFileSync(HTML_PATH, 'utf-8');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/model.mjs') {
        const js = fs.readFileSync(MODEL_PATH, 'utf-8');
        res.writeHead(200, { 'Content-Type': MIME['.mjs'], 'Cache-Control': 'no-store' });
        res.end(js);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/packs') {
        const packs = listCharacterPacks().map(({ id, name, order, assetBaseRel, partCount, mouthCount, eyeCount }) => ({
          id,
          name,
          order,
          assetBaseRel,
          partCount,
          mouthCount,
          eyeCount,
        }));
        sendJson(res, 200, { packs, studioUrl });
        return;
      }

      if (req.method === 'GET' && (pathname === '/api/parts' || pathname === '/api/mouth')) {
        const pack = resolvePack(url.searchParams.get('char'));
        const reqScope = pathname === '/api/mouth' ? 'mouth' : (url.searchParams.get('scope') || 'all');
        const scope = VIEWER_SCOPES.includes(reqScope) ? reqScope : 'all';
        const rig = JSON.parse(fs.readFileSync(pack.rigPath, 'utf-8'));
        const drawPlan = scope === 'mouth' ? planMouthDraw(rig) : planPartsDraw(rig, scope);
        const parts = enrichDrawPlan(drawPlan);
        sendJson(res, 200, {
          pack: { id: pack.id, name: pack.name, assetBaseRel: pack.assetBaseRel },
          schema: rig.schema === 2 ? 2 : 1,
          scope,
          canvas: {
            width: Number(rig.canvasWidth) || 864,
            height: Number(rig.canvasHeight) || 1152,
          },
          parts,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/save-part') {
        const pack = resolvePack(url.searchParams.get('char'));
        const partId = url.searchParams.get('part');
        const rig = JSON.parse(fs.readFileSync(pack.rigPath, 'utf-8'));
        const { full } = resolvePartFile(rig, partId);

        if (path.extname(full).toLowerCase() !== '.png') {
          sendJson(res, 415, { error: 'Preview only. Saving a PNG would change the texture format.' });
          return;
        }
        const pngBuf = await readBody(req);
        const validation = validatePngBuffer(pngBuf);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error });
          return;
        }

        const backupRoot = path.resolve(repoRoot, 'assets-src');
        const backupDir = path.resolve(backupRoot, pack.id, '.part-backups');
        if (
          !pack.id ||
          pack.id.includes('/') ||
          pack.id.includes('\\') ||
          pack.id === '.' ||
          pack.id === '..' ||
          !isInsideDir(backupRoot, backupDir)
        ) {
          sendJson(res, 400, { error: `Invalid backup directory for pack: ${pack.id}` });
          return;
        }
        atomicWriteWithBackup(full, backupDir, partId, pngBuf);

        const stats = readPngStats(full);
        sendJson(res, 200, { ok: true, partId, stats });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/assets/')) {
        let rel;
        try {
          rel = decodeURIComponent(pathname.slice('/assets/'.length));
        } catch {
          sendJson(res, 400, { error: 'Invalid URL encoding in asset path.' });
          return;
        }
        const full = path.resolve(publicDir, rel);
        if (!isInsideDir(publicDir, full) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(full).pipe(res);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      const status = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
      sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createTextureViewerServer();
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(
        `Texture Viewer port ${DEFAULT_PORT} is already in use. Set TEXTURE_VIEWER_PORT to choose another port.`
      );
    } else {
      console.error(
        `Texture Viewer failed to start: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    process.exitCode = 1;
  });
  server.listen(DEFAULT_PORT, '127.0.0.1', () => {
    console.log(`Texture Viewer ready at http://127.0.0.1:${DEFAULT_PORT}/`);
  });
}
