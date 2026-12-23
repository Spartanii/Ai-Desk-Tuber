#!/usr/bin/env node
// Frame-exact motion clip of the real Studio WebGL2 renderer (headless Chrome over CDP, virtual clock, seeded random).
//   node scripts/qa/capture-motion.mjs --scenario <name|a,b|all> [--pack <id>] [--repo <checkout>] [--out <dir>]
//     [--duration <s>] [--fps 60] [--size 720x960] [--warmup 1] [--query "zoom=1.3"] [--gl gpu|swiftshader]
//     [--compare <checkoutB> [--compose-only]] [--no-hud] [--label A]
// Defaults: --repo = this checkout, --pack = the default pack, --out = a new dir under the OS temp dir.
// Needs Chrome (env CHROME_PATH or auto-detected) and ffmpeg on PATH. Builds dist/ if missing.
// Output per scenario: <scenario>.mp4, <scenario>.json (meta + per-frame sha256), frames/<scenario>/*.png.
// --compare: A and B clips plus <scenario>.compare.mp4 (A | B | diff heat) and <scenario>.diff.csv.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePartFile } from '../packPaths.mjs';
import { SCENARIOS } from './motion-scenarios.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const WIN = process.platform === 'win32';
const HUD_H = 28; // bottom band holding the HUD; excluded from compare diffs

// Localized display names of an enabled pack. The app falls back to the default character for any other id.
function packNames(repo, id) {
  const file = join(repo, 'src', 'characters', id, 'pack.json');
  if (!existsSync(file)) throw new Error(`unknown pack "${id}" in ${repo}`);
  const pack = JSON.parse(readFileSync(file, 'utf8'));
  if (pack.disabled) throw new Error(`pack "${id}" is disabled in ${repo}`);
  return Object.values(pack.i18n ?? {}).map((copy) => copy?.name).filter(Boolean);
}

function parseArgs(argv) {
  const a = { repo: REPO, fps: 60, size: '720x960', warmup: 1, query: '', hud: true, gl: 'gpu' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    if (k === '--repo') a.repo = resolve(next());
    else if (k === '--pack') a.pack = next();
    else if (k === '--scenario') a.scenario = next();
    else if (k === '--out') a.out = resolve(next());
    else if (k === '--fps') a.fps = Number(next());
    else if (k === '--duration') a.duration = Number(next());
    else if (k === '--size') a.size = next();
    else if (k === '--warmup') a.warmup = Number(next());
    else if (k === '--query') a.query = next();
    else if (k === '--compare') a.compare = resolve(next());
    else if (k === '--label') a.label = next();
    else if (k === '--gl') a.gl = next(); // gpu | swiftshader
    else if (k === '--no-hud') a.hud = false;
    else if (k === '--compose-only') a.composeOnly = true; // reuse <out>/A,<out>/B frames
    else throw new Error(`unknown arg ${k}`);
  }
  if (!a.scenario) throw new Error('usage: --scenario <name|all> [--pack <id>] [--repo <checkout>] [--out <dir>]');
  a.out ??= mkdtempSync(join(tmpdir(), 'motion-capture-'));
  for (const r of [a.repo, a.compare].filter(Boolean)) {
    const rel = relative(r, a.out);
    if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error(`--out must be outside the checkout ${r}`);
  }
  if (a.pack) for (const r of [a.repo, a.compare].filter(Boolean)) packNames(r, a.pack);
  if (a.duration != null && !(a.duration > 0)) throw new Error('--duration must be > 0 seconds');
  const [w, h] = a.size.split('x').map(Number);
  a.width = w;
  a.height = h;
  if (w % 2 || h % 2) throw new Error('--size must be even for yuv420p');
  return a;
}

function onPath(names) {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const n of names) for (const ext of WIN ? ['.exe', '.cmd', ''] : ['']) {
      if (existsSync(join(dir, n + ext))) return join(dir, n + ext);
    }
  }
  return null;
}
function findChrome() {
  if (process.env.CHROME_PATH) {
    if (existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    throw new Error(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`);
  }
  const pf = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      join(process.env.HOME ?? '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')],
    win32: pf.flatMap((d) => [join(d, 'Google/Chrome/Application/chrome.exe'), join(d, 'Chromium/Application/chrome.exe')]),
  }[process.platform] ?? [];
  const found = candidates.find((c) => existsSync(c))
    ?? onPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']);
  if (found) return found;
  console.error('[capture] Chrome/Chromium not found. Install it or set CHROME_PATH to the browser executable.');
  process.exit(2);
}
function findFfmpeg() {
  const f = onPath(['ffmpeg']);
  if (f) return f;
  console.error('[capture] ffmpeg not found on PATH. Install ffmpeg (brew/apt/winget install ffmpeg).');
  process.exit(2);
}
let CHROME, FFMPEG;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const log = (...m) => console.error('[capture]', ...m);

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

// Every process we start runs in its own process group; cleanup kills only those groups.
const started = [];
function startProc(cmd, args, opts) {
  const p = spawn(cmd, args, { ...opts, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(p);
  p.stdout.on('data', () => {});
  p.stderr.on('data', () => {});
  return p;
}
function killTree(p, signal) {
  if (WIN) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(-p.pid, signal);
}
async function stopProc(p) {
  if (p.exitCode !== null || p.signalCode !== null) return;
  try { killTree(p, 'SIGTERM'); } catch {}
  for (let i = 0; i < 30 && p.exitCode === null && p.signalCode === null; i++) await sleep(100);
  if (p.exitCode === null && p.signalCode === null) { try { killTree(p, 'SIGKILL'); } catch {} }
}
function killAllSync() {
  for (const p of started) {
    if (p.exitCode === null && p.signalCode === null) { try { killTree(p, 'SIGKILL'); } catch {} }
  }
}

async function waitHttp(url, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.ok) return await r.text(); } catch {}
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${url}`);
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
  }
  open() {
    return new Promise((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = (e) => rej(new Error(`cdp ws error ${e.message ?? ''}`));
      this.ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          if (m.error) p.rej(new Error(`${p.method}: ${JSON.stringify(m.error)}`));
          else p.res(m.result);
        } else for (const l of this.listeners) l(m);
      };
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej, method }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(`page eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

// Injected before any app script: virtual clock (rAF / performance.now / Date.now), seeded Math.random,
// texture-upload counter for readiness, HUD element. Real time keeps flowing for fetch/decode/setTimeout.
function vclockSource(fps) {
  return `(() => {
  const FPS = ${fps};
  const realNow = performance.now.bind(performance);
  const nativeRAF = window.requestAnimationFrame.bind(window);
  let t = 0;
  let q = new Map(); let nextId = 1;
  window.requestAnimationFrame = (cb) => { const id = nextId++; q.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { q.delete(id); };
  performance.now = () => t;
  const EPOCH = 1767225600000;
  Date.now = () => EPOCH + Math.floor(t);
  let seed = 1;
  const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  Math.random = rnd;
  const st = { tex: 0, lastTex: 0 };
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    for (const fn of ['texImage2D', 'texSubImage2D', 'texStorage2D']) {
      const orig = C.prototype[fn]; if (!orig) continue;
      C.prototype[fn] = function (...args) { st.tex++; st.lastTex = realNow(); return orig.apply(this, args); };
    }
  }
  const twoFrames = () => new Promise((r) => nativeRAF(() => nativeRAF(() => r())));
  let hud = null;
  window.__vis = {
    params: {},
    st, realNow,
    now: () => t,
    pending: () => q.size,
    reseed: (s) => { seed = s | 0; },
    hud(text) {
      if (!hud) {
        hud = document.createElement('div');
        hud.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:${HUD_H}px;z-index:2147483647;' +
          'background:#000;color:#fff;font:14px/28px Menlo,Consolas,monospace;padding-left:8px;pointer-events:none;white-space:pre';
        document.documentElement.appendChild(hud);
      }
      hud.textContent = text;
    },
    async step(paramsPatch, hudText) {
      if (paramsPatch) Object.assign(window.__vis.params, paramsPatch);
      t += 1000 / FPS;
      const cbs = [...q.values()]; q = new Map();
      for (const cb of cbs) cb(t);
      if (hudText != null) window.__vis.hud(hudText);
      await twoFrames();
      return cbs.length;
    },
    glInfo() {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      if (!gl) return { webgl2: false };
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return { webgl2: true, vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        version: gl.getParameter(gl.VERSION) };
    },
  };
})();`;
}

export function resolvePackAssetPaths(repo, pack) {
  const packId = !pack || pack === 'default' ? 'langcore' : pack;
  let assetBase = packId === 'langcore' ? './model' : `./characters/${packId}`;
  let rigFile = 'rig.json';
  const packJsonPath = join(repo, 'src', 'characters', packId, 'pack.json');
  if (existsSync(packJsonPath)) {
    try {
      const spec = JSON.parse(readFileSync(packJsonPath, 'utf8'));
      if (typeof spec.assetBase === 'string' && spec.assetBase.trim()) assetBase = spec.assetBase.trim();
      if (typeof spec.rig === 'string' && spec.rig.trim()) rigFile = spec.rig.trim();
    } catch {}
  }
  const relAssetDir = assetBase.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '');
  if (!relAssetDir || relAssetDir.split('/').includes('..')) {
    throw new Error(`unsafe pack assetBase for "${packId}": ${assetBase}`);
  }
  return {
    packId,
    relAssetDir,
    rigFile,
    publicDir: join(repo, 'public', relAssetDir),
    distDir: join(repo, 'dist', relAssetDir),
  };
}

export function computePackHash(rigDir, { rigFile = 'rig.json', rootDir } = {}) {
  const rigPath = join(rigDir, rigFile);
  if (!existsSync(rigPath)) return null;
  const rigBytes = readFileSync(rigPath);
  const hash = createHash('sha256');
  hash.update('rig.json\0');
  hash.update(rigBytes);
  hash.update('\0');
  const rig = JSON.parse(rigBytes.toString('utf8'));
  const files = new Map();
  for (const part of Array.isArray(rig.parts) ? rig.parts : []) {
    if (!part?.src) continue;
    const res = resolvePartFile({ rigFile: rigPath, src: part.src, publicDir: rootDir });
    if (res.kind === 'local') {
      const key = relative(rigDir, res.filePath).replaceAll('\\', '/');
      files.set(key, { missing: false, filePath: res.filePath });
    } else if (res.kind === 'missing') {
      files.set(`missing:${res.cleanSrc}`, { missing: true });
    }
  }
  for (const key of [...files.keys()].sort()) {
    const entry = files.get(key);
    hash.update(key);
    hash.update('\0');
    if (!entry.missing) hash.update(readFileSync(entry.filePath));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function isPackRegisteredInDist(repo, pack) {
  if (!existsSync(join(repo, 'dist', 'index.html'))) return false;
  const info = resolvePackAssetPaths(repo, pack);
  if (info.packId === 'langcore') return true;
  const assetsDir = join(repo, 'dist', 'assets');
  if (!existsSync(assetsDir)) return false;
  const escaped = info.relAssetDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactAssetRe = new RegExp(`["'](?:\\./|/)?${escaped}["']`);
  for (const name of readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue;
    const text = readFileSync(join(assetsDir, name), 'utf8');
    if (exactAssetRe.test(text)) return true;
  }
  return false;
}

export function syncPackToDist(repo, pack) {
  const info = resolvePackAssetPaths(repo, pack);
  if (!existsSync(info.publicDir)) throw new Error(`pack asset directory not found: ${info.publicDir}`);
  mkdirSync(dirname(info.distDir), { recursive: true });
  rmSync(info.distDir, { recursive: true, force: true });
  cpSync(info.publicDir, info.distDir, { recursive: true });
  const packHash = computePackHash(info.distDir, { rigFile: info.rigFile, rootDir: join(repo, 'dist') });
  return { ...info, rigPath: join(info.distDir, info.rigFile), packHash };
}

function ensureDist(repo, pack) {
  const distExists = existsSync(join(repo, 'dist', 'index.html'));
  if (!distExists || !isPackRegisteredInDist(repo, pack)) {
    log(`building ${repo} (${distExists ? `pack "${pack}" not in dist` : 'dist missing'})`);
    const pm = existsSync(join(repo, 'pnpm-lock.yaml')) ? 'pnpm' : 'npm';
  execFileSync(pm, ['run', 'build'], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'], shell: WIN });
    const info = resolvePackAssetPaths(repo, pack);
    const packHash = computePackHash(info.distDir, { rigFile: info.rigFile, rootDir: join(repo, 'dist') });
    return { ...info, rigPath: join(info.distDir, info.rigFile), packHash };
  }
  const synced = syncPackToDist(repo, pack);
  log(`synced ${synced.relAssetDir} -> dist (packHash=${synced.packHash?.slice(0, 12) ?? 'none'})`);
  return synced;
}

function gitHead(repo) {
  try { return execFileSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD']).toString().trim(); } catch { return 'nogit'; }
}

// One server + one Chrome per repo, reused across scenarios. Fresh page load per scenario.
async function openSession(repo, args) {
  const synced = ensureDist(repo, args.pack);
  const port = await freePort();
  const vite = join(repo, 'node_modules', 'vite', 'bin', 'vite.js');
  const installHint = existsSync(join(repo, 'pnpm-lock.yaml')) ? 'pnpm install --frozen-lockfile' : 'npm ci';
  if (!existsSync(vite)) throw new Error(`vite not installed in ${repo} (run ${installHint} there)`);
  const server = startProc(process.execPath, [vite, 'preview', '--config', 'config/vite.config.ts', '--port', String(port),
    '--strictPort', '--host', '127.0.0.1'], { cwd: repo });
  const base = `http://127.0.0.1:${port}/`;
  await waitHttp(base, 30000);
  const dport = await freePort();
  const profile = mkdtempSync(join(tmpdir(), 'vis-chrome-'));
  const angle = { darwin: 'metal', win32: 'd3d11' }[process.platform] ?? 'gl';
  const glFlags = args.gl === 'swiftshader'
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : [`--use-angle=${angle}`, '--enable-gpu', '--ignore-gpu-blocklist'];
  const chrome = startProc(CHROME, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${profile}`,
    ...glFlags, `--window-size=${args.width},${args.height}`, '--hide-scrollbars', '--mute-audio', '--no-first-run',
    '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--force-color-profile=srgb', '--deny-permission-prompts',
    'about:blank'], {});
  const ver = JSON.parse(await waitHttp(`http://127.0.0.1:${dport}/json/version`, 20000));
  log(`chrome ${ver.Browser} pid=${chrome.pid}; vite preview pid=${server.pid} ${base}`);
  return { repo, base, server, chrome, dport, profile, head: gitHead(repo), packHash: synced.packHash };
}

async function closeSession(s) {
  await stopProc(s.chrome);
  await stopProc(s.server);
  rmSync(s.profile, { recursive: true, force: true });
}

async function newPage(s) {
  const r = await fetch(`http://127.0.0.1:${s.dport}/json/new?about:blank`, { method: 'PUT' });
  const t = await r.json();
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.open();
  cdp.targetId = t.id;
  return cdp;
}

async function captureScenario(s, args, name, outDir, label) {
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`unknown scenario ${name}; have ${Object.keys(SCENARIOS).join(', ')}`);
  const framesDir = join(outDir, 'frames', name);
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const cdp = await newPage(s);
  const inflight = new Map();
  let lastNet = Date.now();
  const consoleErrors = [];
  cdp.listeners.add((m) => {
    if (m.method === 'Network.requestWillBeSent' && m.params.type !== 'EventSource') { inflight.set(m.params.requestId, m.params.request.url); lastNet = Date.now(); }
    else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
      inflight.delete(m.params.requestId); lastNet = Date.now();
    } else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.text);
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: args.width, height: args.height, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 64, g: 64, b: 68, a: 1 } });
  await cdp.send('Browser.grantPermissions', { permissions: [] }).catch(() => {});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: vclockSource(args.fps) });
  const q = new URLSearchParams(args.query);
  q.set('obs', '1');
  q.set('mode', 'manual');
  if (args.pack) q.set('char', args.pack);
  // OBS mode follows the server's shared control state, which overrides ?char=. Seed it with the pack.
  if (args.pack) {
    const res = await fetch(new URL('/api/iphone/control', s.base), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ characterId: args.pack }),
    });
    if (!res.ok) throw new Error(`could not select pack "${args.pack}" (HTTP ${res.status})`);
  }
  const url = `${s.base}?${q.toString()}`;
  await cdp.send('Page.navigate', { url });

  // Readiness: document complete, network idle >= 1.5 s, texture uploads idle >= 1 s. rAF is frozen meanwhile,
  // so no physics/render step runs before frame 0 of warm-up.
  const t0 = Date.now();
  let st;
  for (;;) {
    st = await cdp.eval(`({ rs: document.readyState, tex: window.__vis?.st.tex ?? -1,
      texIdle: window.__vis ? window.__vis.realNow() - window.__vis.st.lastTex : 0, demo: !!window.__studioDemo,
      pending: window.__vis?.pending() ?? 0 })`).catch(() => null);
    const netIdle = inflight.size === 0 && Date.now() - lastNet > 1500;
    if (st && st.rs === 'complete' && st.demo && netIdle && st.tex > 0 && st.texIdle > 1000) break;
    if (Date.now() - t0 > (Number(process.env.VIS_READY_MS) || 60000)) throw new Error(`page not ready: ${JSON.stringify(st)} inflight=${JSON.stringify([...inflight.values()])}`);
    await sleep(250);
  }
  if (args.pack) {
    const title = await cdp.eval('document.title');
    if (!packNames(s.repo, args.pack).some((packName) => title.endsWith(` \u00b7 ${packName}`))) {
      throw new Error(`pack "${args.pack}" was not loaded; the page shows "${title}"`);
    }
  }
  const glInfo = await cdp.eval('window.__vis.glInfo()');
  const hasDriver = typeof sc.params === 'function';
  if (hasDriver) {
    await cdp.eval(`(window.__vis.params = ${JSON.stringify(sc.params(0))},
      window.__studioDemo.setMockTracking({ enabled: true, params: window.__vis.params }), true)`);
    await sleep(500); // let React commit the tracking-mode state change (scheduler is not rAF-driven)
  }
  await cdp.eval('window.__vis.reseed(1)');
  const warmFrames = Math.round(args.warmup * args.fps);
  for (let i = 0; i < warmFrames; i++) {
    await cdp.eval(`window.__vis.step(${hasDriver ? JSON.stringify(sc.params(0)) : 'null'}, null)`);
  }
  const duration = Math.min(sc.duration, args.duration ?? Infinity);
  const n = Math.round(duration * args.fps);
  const hashes = [];
  const tag = label ?? `${s.head}`;
  for (let k = 0; k < n; k++) {
    const tSec = k / args.fps;
    const patch = hasDriver ? JSON.stringify(sc.params(tSec)) : 'null';
    const hud = args.hud ? JSON.stringify(`${tag}  ${args.pack ?? 'default'}  ${name}  t=${tSec.toFixed(3)}s  f${String(k).padStart(4, '0')}`) : 'null';
    const ran = await cdp.eval(`window.__vis.step(${patch}, ${hud})`);
    if (ran === 0) throw new Error(`frame ${k}: app main loop did not request a frame`);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const buf = Buffer.from(shot.data, 'base64');
    writeFileSync(join(framesDir, `f${String(k).padStart(5, '0')}.png`), buf);
    hashes.push(sha(buf));
  }
  // Drive check: the app's live (post-physics) params must reflect the driver.
  const live = await cdp.eval('window.__studioDemo.getMusicStats()');
  const lastDrive = hasDriver ? sc.params((n - 1) / args.fps) : null;
  await cdp.send('Target.closeTarget', { targetId: cdp.targetId }).catch(() => {});
  cdp.close();

  const mp4 = join(outDir, `${name}.mp4`);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(args.fps), '-i', join(framesDir, 'f%05d.png'),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', mp4]);
  const meta = {
    head: s.head, pack: args.pack ?? 'default', packHash: s.packHash, scenario: name, fps: args.fps, size: args.size, frames: n,
    durationSec: duration, warmupSec: args.warmup, url, glInfo,
    drive: duration < sc.duration ? `${sc.script} This clip stops at ${duration} s.` : sc.script,
    driveCheck: { live, lastDrive }, consoleErrors, mp4,
    frameSha256: hashes,
  };
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(meta, null, 2));
  log(`${name}: ${n} frames -> ${mp4} | GL: ${glInfo.renderer}`);
  log(`  sha f0=${hashes[0].slice(0, 12)} mid=${hashes[n >> 1].slice(0, 12)} last=${hashes[n - 1].slice(0, 12)}`);
  return meta;
}

// Per-frame mean |A-B| luma (HUD band cropped), heat strip PPM, then A | B | diff-heat over the strip.
function compose(args, name, outA, outB, out) {
  const W = args.width, H = args.height, Hc = H - HUD_H;
  const fa = join(outA, 'frames', name, 'f%05d.png');
  const fb = join(outB, 'frames', name, 'f%05d.png');
  // Print stats to stdout: a Windows path inside a filtergraph needs its own escaping.
  const stats = execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(args.fps), '-i', fa, '-framerate', String(args.fps), '-i', fb,
    '-lavfi', `[0]crop=${W}:${Hc}:0:0,format=gbrp[a];[1]crop=${W}:${Hc}:0:0,format=gbrp[b];[a][b]blend=all_mode=difference,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const yavg = stats.split('\n').filter((l) => l.includes('YAVG')).map((l) => Number(l.split('=')[1]));
  writeFileSync(join(out, `${name}.diff.csv`), 'frame,t_s,mean_abs_luma_diff\n' +
    yavg.map((v, i) => `${i},${(i / args.fps).toFixed(3)},${v.toFixed(4)}`).join('\n') + '\n');
  const SW = 3 * W, SH = 32;
  const maxV = Math.max(1e-6, ...yavg);
  const px = Buffer.alloc(SW * SH * 3);
  for (let x = 0; x < SW; x++) {
    const v = yavg[Math.min(yavg.length - 1, Math.floor((x / SW) * yavg.length))] / maxV; // normalised to clip max
    const r = Math.round(255 * Math.min(1, v * 2)), g = Math.round(255 * Math.max(0, v * 2 - 1)), b = v === 0 ? 40 : 0;
    for (let y = 0; y < SH; y++) { const o = (y * SW + x) * 3; px[o] = r; px[o + 1] = g; px[o + 2] = b; }
  }
  const strip = join(out, `${name}.strip.ppm`);
  writeFileSync(strip, Buffer.concat([Buffer.from(`P6\n${SW} ${SH}\n255\n`), px]));
  const n = yavg.length;
  const mp4 = join(out, `${name}.compare.mp4`);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error',
    '-framerate', String(args.fps), '-i', fa, '-framerate', String(args.fps), '-i', fb,
    '-loop', '1', '-framerate', String(args.fps), '-i', strip,
    '-f', 'lavfi', '-i', `color=c=white:s=3x${SH}:r=${args.fps}`,
    '-filter_complex',
    `[0]split[a0][a1];[1]split[b0][b1];` +
    `[a1]format=gbrp[ag];[b1]format=gbrp[bg];[ag][bg]blend=all_mode=difference,format=gray,format=yuv444p,lutyuv=y='clip((val-16)*4,0,255)':u=128:v=128,pseudocolor=p=turbo,drawbox=x=0:y=ih-${HUD_H}:w=iw:h=${HUD_H}:color=black:t=fill,format=yuv420p[d];` +
    `[a0]format=yuv420p[A];[b0]format=yuv420p[B];[A][B][d]hstack=inputs=3[top];` +
    `[2][3]overlay=x='n*${SW}/${n}':y=0:eval=frame:shortest=1[st];[top][st]vstack,format=yuv420p[v]`,
    '-map', '[v]', '-frames:v', String(n), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', mp4]);
  rmSync(strip, { force: true });
  const top = yavg.map((v, i) => [i, v]).sort((p, q) => q[1] - p[1]).slice(0, 5);
  log(`compare ${name}: ${mp4}  (layout: A | B | |A-B|x4 turbo heat; bottom strip = per-frame mean diff, playhead white)`);
  log(`  max mean|A-B| ${maxV.toFixed(3)} at frames ${top.map(([i, v]) => `${i}(${(i / args.fps).toFixed(2)}s:${v.toFixed(2)})`).join(' ')}`);
  return mp4;
}

async function main() {
  process.on('exit', killAllSync);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killAllSync(); process.exit(130); });
  const args = parseArgs(process.argv.slice(2));
  CHROME = findChrome();
  FFMPEG = findFfmpeg();
  const names = args.scenario === 'all'
    ? Object.keys(SCENARIOS).filter((k) => k !== 'smoke')
    : args.scenario.split(',');
  mkdirSync(args.out, { recursive: true });
  const runRepo = async (repo, outDir, label) => {
    mkdirSync(outDir, { recursive: true });
    const s = await openSession(repo, args);
    try {
      const metas = [];
      for (const n of names) metas.push(await captureScenario(s, args, n, outDir, label));
      return metas;
    } finally {
      await closeSession(s);
    }
  };
  if (!args.compare) {
    const metas = await runRepo(args.repo, args.out, args.label);
    console.log(JSON.stringify({ out: args.out, clips: metas.map(({ frameSha256, driveCheck, ...m }) => m) }, null, 2));
    return;
  }
  // Sequential (not parallel): the vite preview config binds fixed bridge ports.
  const outA = join(args.out, 'A'), outB = join(args.out, 'B');
  if (!args.composeOnly) {
    await runRepo(args.repo, outA, `A ${gitHead(args.repo)}`);
    await runRepo(args.compare, outB, `B ${gitHead(args.compare)}`);
  }
  const res = names.map((n) => compose(args, n, outA, outB, args.out));
  console.log(JSON.stringify({ out: args.out, compare: res, A: outA, B: outB }, null, 2));
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)); }
}

if (isDirectRun()) {
  main().catch((e) => { console.error(e.stack ?? String(e)); killAllSync(); process.exit(1); });
}
