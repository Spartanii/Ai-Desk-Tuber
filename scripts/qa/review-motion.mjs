#!/usr/bin/env node
// Review bundle + optional model verdict for one capture-motion.mjs clip.
//   node scripts/qa/review-motion.mjs --clip <dir>/<scenario>.mp4 [--master <master.png>] [--rig <rig.json>]
//     [--out <dir>] [--model gemini-4-neon-high] [--timeout 600s] [--sheet-fps 15] [--crop w:h:x:y]
//     [--video-only] [--dry-run]
// Bundle (always): clip copy, optional master copy, contact sheets, motion.json (per-frame motion energy + spikes),
// prompt.txt, schema.json.
// Reviewer: env MOTION_REVIEW_CMD (default `agy`, called with agy's flags, cwd = the bundle dir). When it is not on
// PATH or is set to false/none/off/0, the bundle is left for a human or another model and the script exits 0.
// Output: verdict.json in the bundle and on stdout; --out defaults to a new dir under the OS temp dir. Needs ffmpeg.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePackAssetPaths } from './capture-motion.mjs';
import { buildReviewSchema } from './review-schema.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const WIN = process.platform === 'win32';

function onPath(name) {
  if (/[\\/]/.test(name)) return existsSync(name) ? name : null;
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of WIN ? ['.exe', '.cmd', ''] : ['']) if (existsSync(join(dir, name + ext))) return join(dir, name + ext);
  }
  return null;
}

export function parseReviewArgs(argv) {
  const a = { model: 'gemini-4-neon-high', timeout: '600s', sheets: true, sheetFps: 15, crop: null, dry: false, master: null, rig: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--clip') a.clip = resolve(argv[++i]);
    else if (k === '--master') a.master = resolve(argv[++i]);
    else if (k === '--rig') a.rig = resolve(argv[++i]);
    else if (k === '--model') a.model = argv[++i];
    else if (k === '--timeout') a.timeout = argv[++i];
    else if (k === '--video-only') a.sheets = false;
    else if (k === '--sheet-fps') a.sheetFps = Number(argv[++i]);
    else if (k === '--crop') a.crop = argv[++i];
    else if (k === '--dry-run') a.dry = true;
    else if (k === '--out') a.out = resolve(argv[++i]);
    else throw new Error(`unknown arg ${k}`);
  }
  if (!a.clip || !existsSync(a.clip)) throw new Error('usage: --clip <path/to/scenario.mp4> [--master <master.png>]');
  if (a.master && !existsSync(a.master)) throw new Error(`master reference image not found: ${a.master}`);
  if (a.rig && !existsSync(a.rig)) throw new Error(`rig file not found: ${a.rig}`);
  return a;
}

export function loadRigPartIds({ rigPath = null, pack = null, repo = REPO } = {}) {
  let file = rigPath;
  if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'rig.json');
  if (!file && pack) {
    try {
      const info = resolvePackAssetPaths(repo, pack);
      const candidate = join(info.publicDir, info.rigFile);
      if (existsSync(candidate)) file = candidate;
    } catch {}
  }
  if (!file || !existsSync(file)) return null;
  try {
    const rig = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(rig.parts)) return null;
    const ids = [...new Set(rig.parts.map((p) => p?.id).filter((id) => typeof id === 'string' && id.trim().length > 0))];
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

export function buildReviewPrompt({ clip, master = null, meta = {}, scenario, fps, sheetNote = '', energyText = '', spikeText = 'none' }) {
  const hashTag = typeof meta.packHash === 'string' && meta.packHash ? `, packHash ${meta.packHash.slice(0, 12)}` : '';
  const blocks = [
    `You are a strict animation and visual-fidelity QA reviewer for a 2D Live2D-style character rig rendered by a custom WebGL2 engine.`,
    `Watch the video file at this absolute path: ${clip} (${meta.durationSec ?? '?'} s, ${fps} fps, ${meta.size ?? ''}, ` +
      `character "${meta.pack ?? '?'}"${hashTag}, scenario "${scenario}").${sheetNote}`,
  ];
  if (master) {
    blocks.push(
      `Master Reference Sheet: ${master}. Compare the rendered WebGL2 frames and contact sheets against this Master ` +
        `Reference Sheet for visual fidelity. Report any visual mismatch as kind "art_defect": wrong or missing colors ` +
        `or shading, mismatched lineart or style, flat/synthetic placeholder shapes, missing or duplicated features, ` +
        `visible holes/seams, or misaligned/cropped parts compared to the master.`
    );
  }
  blocks.push(
    `The black bar at the bottom is a HUD added by the capture tool: it prints the exact clip time t=...s and frame ` +
      `number f.... Use it for timestamps. It is not part of the character.`,
    `Objective motion-energy signal computed from the exact ${fps} fps frames (mean absolute luma difference between ` +
      `frame k and k-1, 0-255 scale, HUD excluded; value i is for frame i+1): ${energyText}. Isolated spikes much larger ` +
      `than their neighbours are candidate pops or flicker; sustained alternating ups and downs at the frame rate are ` +
      `candidate jitter. Locally detected spikes (>3x local median): ${spikeText}. Smooth rises that follow the drive ` +
      `script are expected motion, not glitches. Correlate the numbers with what you see before reporting.`,
    `What drives the rig in this clip (ground truth, the only intended motion): ${meta.drive ?? 'unknown'}`,
    `Find motion glitches ("uncanny / jittery"): popping (a part jumps between consecutive frames), jitter, flicker ` +
      `(a layer blinking in/out), tearing (layers separating, gaps or seams opening between parts), interpenetration ` +
      `(hair/ears/limbs clipping through each other in a visibly wrong order), vertex explosions (spiky stretched ` +
      `triangles), unnatural oscillation frequency, wrong phase order (secondary motion before its driver, e.g. hair ` +
      `moving before the head), and stiffness (parts that should follow the driver but stay rigid or move as one block).`,
    `Judge against real-world physics: hair, ears' soft parts, ribbons and cloth lag behind the head/body and settle ` +
      `with damped decay (amplitude shrinking each cycle). Secondary-motion frequency follows a hanging strand, ` +
      `f = 1.2 * sqrt(9.8 / L) / (2 * pi) for length L in metres: on a 1.6 m figure a 0.2 m bob swings about 1.3 Hz, ` +
      `0.5 m hair or a skirt about 0.85 Hz, 1.2 m hair about 0.55 Hz, and short tufts 1.5-2.5 Hz. Slower than this for ` +
      `its length is too floaty, faster is too stiff. Nothing moves before its driver. No part pops between ` +
      `frames. Breathing is ~0.2-0.35 Hz. A blink lasts 100-400 ms. Apply stylized-anime tolerance: exaggerated but ` +
      `smooth and plausible motion is fine; flat 2D layering tricks are fine if they do not visibly break.`,
    `Report only what you can actually see in the media, each with t_start_s/t_end_s from the HUD and concrete ` +
      `visual evidence. Do not invent issues; an empty issues list with verdict "pass" is a valid answer. For every ` +
      `issue, fill "part_ids" with the rig part ID(s) responsible (empty array only if no specific part applies), ` +
      `set "remedy" to "repaint" when part artwork needs NB3 regeneration, "rig" when rig.json/layering/clipping/motion ` +
      `needs adjustment, or "none" if advisory only, and provide a concise actionable NB3 prompt in "repaint_prompt" ` +
      `when remedy is "repaint" (otherwise null). Severity: high = a viewer would notice at normal speed; med = ` +
      `noticeable when watching closely; low = only frame-by-frame. verdict: fail if any high, warn if any med, else ` +
      `pass. In frequencies_observed, estimate oscillation rates you can count (hair, ears, skirt, breath, mouth) and ` +
      `whether they are plausible.`,
    `Start "summary" with "MEDIA: video" if you watched the video, "MEDIA: frames" if you only saw images, or ` +
      `"MEDIA: none" if you could not open any media (then return verdict "warn" and no issues). Do not read or ` +
      `modify any other file. Do not run any commands.`
  );
  return blocks.join('\n\n');
}

function main() {
  const FFMPEG = onPath('ffmpeg');
  if (!FFMPEG) { console.error('ffmpeg not found on PATH. Install ffmpeg (brew/apt/winget install ffmpeg).'); process.exit(2); }
  const REVIEWER = (process.env.MOTION_REVIEW_CMD ?? 'agy').trim();
  const reviewer = ['', 'false', 'none', 'off', '0'].includes(REVIEWER.toLowerCase()) ? null : onPath(REVIEWER);

  const a = parseReviewArgs(process.argv.slice(2));

  const scenario = basename(a.clip).replace(/\.mp4$/, '');
  const metaPath = join(dirname(a.clip), `${scenario}.json`);
  const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : {};
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${meta.head ?? 'clip'}-${meta.pack ?? 'pack'}-${scenario}-${stamp}`;
  const dir = a.out ? join(a.out, name) : mkdtempSync(join(tmpdir(), `motion-review-${name}-`));
  mkdirSync(dir, { recursive: true });
  const clip = join(dir, basename(a.clip));
  copyFileSync(a.clip, clip);

  let masterCopy = null;
  if (a.master) {
    masterCopy = join(dir, `master${extname(a.master) || '.png'}`);
    copyFileSync(a.master, masterCopy);
  }

  const fps = meta.fps ?? 60;
  const HUD_H = 28;
  const [W, H] = (meta.size ?? '720x960').split('x').map(Number);
  const crop = a.crop ?? `${W}:${H - HUD_H}:0:0`;
  const [cw, ch, cx, cy] = crop.split(':').map(Number);

  // Frame-to-frame motion energy on the exact capture frames (HUD band excluded): mean |f[k]-f[k-1]| luma, 0-255.
  const framesDir = join(dirname(a.clip), 'frames', scenario);
  const src = existsSync(framesDir) ? ['-framerate', String(fps), '-i', join(framesDir, 'f%05d.png')] : ['-i', a.clip];
  // Print stats to stdout: a Windows path inside a filtergraph needs its own escaping.
  const stats = execFileSync(FFMPEG, ['-y', '-loglevel', 'error', ...src, '-vf',
    `crop=${W}:${H - HUD_H}:0:0,format=gray,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const energy = stats.split('\n').filter((l) => l.includes('YAVG')).map((l) => Number(l.split('=')[1]));
  const median = (xs) => { const s = [...xs].sort((p, q) => p - q); return s[s.length >> 1] ?? 0; };
  const spikes = [];
  for (let k = 0; k < energy.length; k++) {
    const win = [...energy.slice(Math.max(0, k - 6), k), ...energy.slice(k + 1, k + 7)];
    const m = median(win);
    if (energy[k] > 0.05 && energy[k] > 3 * Math.max(m, 0.01)) spikes.push({ frame: k + 1, t: (k + 1) / fps, e: energy[k], localMedian: m });
  }
  writeFileSync(join(dir, 'motion.json'), JSON.stringify({ energy, spikes }, null, 1));
  const energyText = energy.map((v) => v.toFixed(2)).join(' ');
  const spikeText = spikes.length
    ? spikes.slice(0, 20).map((x) => `t=${x.t.toFixed(3)}s (f${x.frame}) e=${x.e.toFixed(2)} vs local median ${x.localMedian.toFixed(2)}`).join('; ')
    : 'none';

  let sheetNote = '';
  if (a.sheets) {
    const cols = 6, rows = 4, perSheet = cols * rows;
    const tileW = 240;
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', ...src, '-vf',
      `fps=${a.sheetFps},crop=${crop},scale=${tileW}:-2,tile=${cols}x${rows}:padding=2:color=white`,
      join(dir, 'sheet_%02d.png')]);
    const sec = perSheet / a.sheetFps;
    sheetNote = ` Contact sheets sheet_01.png, sheet_02.png, ... in the same directory show the clip at ${a.sheetFps} fps, ` +
      `cropped to the region x=${cx}..${cx + cw}, y=${cy}..${cy + ch} of the ${W}x${H} frame. Each sheet is ${cols} columns x ` +
      `${rows} rows = ${perSheet} tiles = ${sec.toFixed(2)} s, read left-to-right then top-to-bottom. Tile i (0-based, ` +
      `counted across all sheets) is at t = i / ${a.sheetFps} s, so sheet_NN starts at t = (NN-1)*${sec.toFixed(2)} s. ` +
      `The video itself is only decoded at about 1 fps for you, so use the sheets for anything sub-second.`;
  }

  const partIds = loadRigPartIds({ rigPath: a.rig, pack: meta.pack });
  const schema = buildReviewSchema(partIds);
  const prompt = buildReviewPrompt({ clip, master: masterCopy, meta, scenario, fps, sheetNote, energyText, spikeText });
  writeFileSync(join(dir, 'prompt.txt'), prompt);
  writeFileSync(join(dir, 'schema.json'), JSON.stringify(schema, null, 2));

  const cliArgs = ['-p', prompt, '--model', a.model, '--output-format', 'json', '--json-schema', join(dir, 'schema.json'),
    '--add-dir', dir, '--mode', 'plan', '--print-timeout', a.timeout];
  if (a.dry) {
    console.log(JSON.stringify({ dir, master: masterCopy, partIdsCount: partIds?.length ?? 0, cliArgs: cliArgs.map((x) => (x === prompt ? '<prompt.txt>' : x)) }, null, 2));
    process.exit(0);
  }
  if (!reviewer) {
    console.error(`reviewer CLI ${JSON.stringify(REVIEWER)} not available; review the bundle by hand or with another model ` +
      `(prompt.txt asks for JSON matching schema.json)`);
    console.log(JSON.stringify({ dir, reviewer: null, spikes: spikes.length, files: readdirSync(dir).sort() }, null, 2));
    process.exit(0);
  }
  const r = spawnSync(reviewer, cliArgs, { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20, shell: WIN && /\.cmd$/i.test(reviewer) });
  writeFileSync(join(dir, 'review.stdout.txt'), r.stdout ?? '');
  writeFileSync(join(dir, 'review.stderr.txt'), r.stderr ?? '');
  if (r.status !== 0) {
    console.error(`${REVIEWER} exited ${r.status}; see ${join(dir, 'review.stderr.txt')}`);
    console.error((r.stderr ?? '').slice(-2000));
    process.exit(1);
  }

  // The CLI's json envelope shape is not documented; find the first object carrying `verdict`, parsing nested strings.
  function findVerdict(x, depth = 0) {
    if (depth > 6 || x == null) return null;
    if (typeof x === 'string') {
      const s = x.trim();
      const m = s.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try { return findVerdict(JSON.parse(m[0]), depth + 1); } catch { return null; }
    }
    if (Array.isArray(x)) { for (const v of x) { const f = findVerdict(v, depth + 1); if (f) return f; } return null; }
    if (typeof x === 'object') {
      if (typeof x.verdict === 'string' && Array.isArray(x.issues)) return x;
      for (const v of Object.values(x)) { const f = findVerdict(v, depth + 1); if (f) return f; }
    }
    return null;
  }
  let verdict = null;
  try { const env = JSON.parse(r.stdout); if (env.structured_output?.verdict) verdict = env.structured_output; } catch {}
  verdict ??= findVerdict(r.stdout);
  if (!verdict) {
    console.error(`no verdict JSON found in ${REVIEWER} output; see ${join(dir, 'review.stdout.txt')}`);
    process.exit(1);
  }
  writeFileSync(join(dir, 'verdict.json'), JSON.stringify(verdict, null, 2));
  console.log(JSON.stringify(verdict, null, 2));
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)); }
}

if (isDirectRun()) {
  main();
}
