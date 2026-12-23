#!/usr/bin/env node
/**
 * Gemini Starlit Catgirl — Seated Tea-Drinking Pose (`gemini-tea`) Live2D recipe:
 * Combines Nano Banana 3 2K native RGBA seated body/hair/teacup/cushion/tail sheets
 * with exact similarity-registered 2048x2048 face/eyes/mouth/brows/ears from `gemini-front`
 * for 100% facial identity lock across Standing <-> Seated transformations.
 *
 * Usage:
 *   node scripts/recipes/gemini-tea.recipe.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  alphaBounds,
  assertSourcesExist,
  cleanAlphaDust,
  createAtomicPackWriter,
  createEmpty,
  extractLayerAlpha,
  loadRequiredPng,
} from '../rigkit/index.mjs';
import { deriveAnatomyRigPatch } from '../rigkit/anatomy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const TEA_DIR = process.env.GEMINI_TEA_DIR || 'D:/AIDeskTuber/原画/00_Gemini/Live2D_Tea';
const FRONT_DIR = process.env.GEMINI_FRONT_DIR || 'D:/AIDeskTuber/原画/00_Gemini/Live2D';
const TEA_RAW = path.join(TEA_DIR, 'raw');
const FRONT_RAW = path.join(FRONT_DIR, 'raw');
const PACK_ID = 'gemini-tea';

const W = 1152;
const H = 1536;

// --- Premultiplied resampling & geometry helpers ---

function samplePremul(src, sx, sy) {
  const sw = src.width;
  const sh = src.height;
  const d = src.data;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;
  let r = 0, g = 0, b = 0, a = 0;
  const add = (x, y, w) => {
    if (x < 0 || y < 0 || x >= sw || y >= sh) return;
    const i = (y * sw + x) * 4;
    const pa = d[i + 3] / 255;
    r += d[i] * pa * w;
    g += d[i + 1] * pa * w;
    b += d[i + 2] * pa * w;
    a += pa * w;
  };
  add(x0, y0, (1 - fx) * (1 - fy));
  add(x0 + 1, y0, fx * (1 - fy));
  add(x0, y0 + 1, (1 - fx) * fy);
  add(x0 + 1, y0 + 1, fx * fy);
  return [r, g, b, a];
}

function resampleFullCanvas(src, dstW = W, dstH = H) {
  const dst = createEmpty(dstW, dstH);
  const scaleX = src.width / dstW;
  const scaleY = src.height / dstH;
  const taps = 2;
  const invN = 1 / (taps * taps);
  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let ty = 0; ty < taps; ty++) {
        const sy = (y + (ty + 0.5) / taps) * scaleY - 0.5;
        for (let tx = 0; tx < taps; tx++) {
          const sx = (x + (tx + 0.5) / taps) * scaleX - 0.5;
          const [sr, sg, sb, sa] = samplePremul(src, sx, sy);
          r += sr * invN; g += sg * invN; b += sb * invN; a += sa * invN;
        }
      }
      if (a > 1e-4) {
        const i = (y * dstW + x) * 4;
        dst.data[i] = Math.min(255, Math.round(r / a));
        dst.data[i + 1] = Math.min(255, Math.round(g / a));
        dst.data[i + 2] = Math.min(255, Math.round(b / a));
        dst.data[i + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  return dst;
}

/**
 * Place a 2048x2048 close-up crop from `front` into `tea`'s 1152x1536 canvas via exact
 * similarity registration (mapping front eye-midpoint -> tea eye-midpoint with measured scale 1.430).
 */
function placeRegisteredFrontCrop(cropPng, frontBox, masterW, masterH, sim, { shiftX = 0, shiftY = 0 } = {}) {
  // Map frontBox (in front 2K coords) -> tea 2K coords
  const teaBoxX = sim.teaCx + (frontBox.x - sim.frontCx) * sim.scale;
  const teaBoxY = sim.teaCy + (frontBox.y - sim.frontCy) * sim.scale;
  const teaBoxSize = frontBox.size * sim.scale;

  const dst = createEmpty(W, H);
  const sxScale = W / masterW;
  const syScale = H / masterH;
  const dstX0 = teaBoxX * sxScale + shiftX;
  const dstY0 = teaBoxY * syScale + shiftY;
  const dstSizeX = teaBoxSize * sxScale;
  const dstSizeY = teaBoxSize * syScale;

  const ix0 = Math.max(0, Math.floor(dstX0));
  const iy0 = Math.max(0, Math.floor(dstY0));
  const ix1 = Math.min(W - 1, Math.ceil(dstX0 + dstSizeX));
  const iy1 = Math.min(H - 1, Math.ceil(dstY0 + dstSizeY));

  const taps = 4;
  const invN = 1 / (taps * taps);
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let ty = 0; ty < taps; ty++) {
        const v = (y + (ty + 0.5) / taps - dstY0) / dstSizeY;
        if (v < 0 || v >= 1) continue;
        const sy = v * cropPng.height - 0.5;
        for (let tx = 0; tx < taps; tx++) {
          const u = (x + (tx + 0.5) / taps - dstX0) / dstSizeX;
          if (u < 0 || u >= 1) continue;
          const sx = u * cropPng.width - 0.5;
          const [sr, sg, sb, sa] = samplePremul(cropPng, sx, sy);
          r += sr * invN; g += sg * invN; b += sb * invN; a += sa * invN;
        }
      }
      if (a > 1e-4) {
        const i = (y * W + x) * 4;
        dst.data[i] = Math.min(255, Math.round(r / a));
        dst.data[i + 1] = Math.min(255, Math.round(g / a));
        dst.data[i + 2] = Math.min(255, Math.round(b / a));
        dst.data[i + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  return dst;
}

function splitHorizontal(png, splitX) {
  const left = createEmpty(png.width, png.height);
  const right = createEmpty(png.width, png.height);
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      const a = png.data[i + 3];
      if (a === 0) continue;
      const target = x < splitX ? left : right;
      target.data[i] = png.data[i];
      target.data[i + 1] = png.data[i + 1];
      target.data[i + 2] = png.data[i + 2];
      target.data[i + 3] = a;
    }
  }
  return [left, right];
}

function splitVertical(png, splitY, overlap = 0) {
  const top = createEmpty(png.width, png.height);
  const bot = createEmpty(png.width, png.height);
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      const a = png.data[i + 3];
      if (a === 0) continue;
      if (y <= splitY + overlap) {
        top.data[i] = png.data[i]; top.data[i + 1] = png.data[i + 1]; top.data[i + 2] = png.data[i + 2]; top.data[i + 3] = a;
      }
      if (y >= splitY - overlap) {
        bot.data[i] = png.data[i]; bot.data[i + 1] = png.data[i + 1]; bot.data[i + 2] = png.data[i + 2]; bot.data[i + 3] = a;
      }
    }
  }
  return [top, bot];
}

function maskByPredicate(png, pred) {
  const out = createEmpty(png.width, png.height);
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      const a = png.data[i + 3];
      if (a === 0) continue;
      const m = pred(x, y, png.data[i], png.data[i + 1], png.data[i + 2], a);
      if (m <= 0) continue;
      out.data[i] = png.data[i];
      out.data[i + 1] = png.data[i + 1];
      out.data[i + 2] = png.data[i + 2];
      out.data[i + 3] = Math.round(a * Math.min(1, m));
    }
  }
  return out;
}

function splitCreaseAndLash(eyeSidePng) {
  const pw = eyeSidePng.width, ph = eyeSidePng.height, d = eyeSidePng.data;
  const isDarkLash = (idx) => {
    const i = idx * 4;
    return d[i + 3] >= 110 && (d[i] + d[i + 1] + d[i + 2]) / 3 < 92;
  };
  const coreLbl = new Int32Array(pw * ph), q = new Int32Array(pw * ph);
  let nxt = 1, bestLbl = 0, bestCnt = 0;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const idx = y * pw + x;
      if (coreLbl[idx] || !isDarkLash(idx)) continue;
      const lbl = nxt++; let h = 0, t = 0;
      q[t++] = idx; coreLbl[idx] = lbl;
      while (h < t) {
        const c = q[h++], cx = c % pw, cy = (c - cx) / pw;
        for (const nb of [cx > 0 ? c - 1 : -1, cx + 1 < pw ? c + 1 : -1, cy > 0 ? c - pw : -1, cy + 1 < ph ? c + pw : -1]) {
          if (nb >= 0 && !coreLbl[nb] && isDarkLash(nb)) { coreLbl[nb] = lbl; q[t++] = nb; }
        }
      }
      if (t > bestCnt) { bestCnt = t; bestLbl = lbl; }
    }
  }
  const mainMask = new Uint8Array(pw * ph);
  let front = [];
  for (let i = 0; i < pw * ph; i++) if (coreLbl[i] === bestLbl) { mainMask[i] = 1; front.push(i); }
  for (let step = 0; step < 10; step++) {
    const next = [];
    for (const c of front) {
      const cx = c % pw, cy = (c - cx) / pw;
      for (const nb of [cx > 0 ? c - 1 : -1, cx + 1 < pw ? c + 1 : -1, cy > 0 ? c - pw : -1, cy + 1 < ph ? c + pw : -1]) {
        if (nb >= 0 && !mainMask[nb] && d[nb * 4 + 3] > 6) { mainMask[nb] = 1; next.push(nb); }
      }
    }
    front = next;
  }
  const lashOut = createEmpty(pw, ph), creaseOut = createEmpty(pw, ph);
  for (let i = 0; i < pw * ph; i++) {
    const a = d[i * 4 + 3];
    if (a === 0) continue;
    const target = mainMask[i] ? lashOut : creaseOut;
    target.data[i * 4] = d[i * 4]; target.data[i * 4 + 1] = d[i * 4 + 1]; target.data[i * 4 + 2] = d[i * 4 + 2]; target.data[i * 4 + 3] = a;
  }
  return [lashOut, creaseOut];
}

function extendCatEarRoot(earSideCrop, sideSign) {
  const pw = earSideCrop.width, ph = earSideCrop.height, src = earSideCrop.data;
  const out = createEmpty(pw, ph);
  src.copy(out.data);
  const dst = out.data;
  const dirX = -sideSign * 0.58, dirY = 0.81, maxStep = 155;
  const b = alphaBounds(earSideCrop, 20);
  if (!b) return out;
  const xMin = Math.max(0, b.minX - 180), xMax = Math.min(pw - 1, b.maxX + 180);
  const yMin = Math.max(0, b.minY), yMax = Math.min(ph - 1, b.maxY + 180);
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const oi = (y * pw + x) * 4;
      if (src[oi + 3] >= 245) continue;
      let hitDist = -1, hx = 0, hy = 0;
      for (let t = 1; t <= maxStep; t++) {
        const sx = Math.round(x - dirX * t), sy = Math.round(y - dirY * t);
        if (sx < 0 || sy < 0 || sx >= pw || sy >= ph) break;
        if (src[(sy * pw + sx) * 4 + 3] >= 220) { hitDist = t; hx = sx; hy = sy; break; }
      }
      if (hitDist < 0) continue;
      const inX = Math.round(hx - dirX * 14), inY = Math.round(hy - dirY * 14);
      if (inX < 0 || inY < 0 || inX >= pw || inY >= ph) continue;
      if (src[(inY * pw + inX) * 4 + 3] < 220) continue;
      if (hy < b.minY + (b.maxY - b.minY) * 0.20) continue;
      const smpX = Math.round(hx - dirX * 8), smpY = Math.round(hy - dirY * 8);
      const si = (smpY * pw + smpX) * 4;
      const shade = 1 - Math.min(0.18, (hitDist / maxStep) * 0.22);
      const fade = hitDist > maxStep - 28 ? Math.max(0, (maxStep - hitDist) / 28) : 1;
      const newA = Math.round(255 * fade);
      if (newA <= 0) continue;
      const existA = dst[oi + 3] / 255;
      const addA = (newA / 255) * (1 - existA);
      const outA = existA + addA;
      if (outA > 1e-4) {
        dst[oi] = Math.round((dst[oi] * existA + src[si] * shade * addA) / outA);
        dst[oi + 1] = Math.round((dst[oi + 1] * existA + src[si + 1] * shade * addA) / outA);
        dst[oi + 2] = Math.round((dst[oi + 2] * existA + src[si + 2] * shade * addA) / outA);
        dst[oi + 3] = Math.min(255, Math.round(outA * 255));
      }
    }
  }
  return out;
}

/** Extend neck smoothly upward into jawline (+115px in 2K) on seated body_inner so head tilt never shows a gap. */
function extendSeatedNeck(rawBody) {
  const bw = rawBody.width, bh = rawBody.height;
  const out = createEmpty(bw, bh);
  rawBody.data.copy(out.data);
  const d = out.data;

  // Measured on tea body_inner (1752x2336): V-collar top at y=815 [[850,882],[918,954]], center=901
  const neckCenter = 901;
  const neckHalfW = 42;
  const skinR = 250, skinG = 224, skinB = 212;
  const shR = 226, shG = 190, shB = 182;

  for (let y = 700; y <= 832; y++) {
    const capT = y < 718 ? Math.sqrt(Math.max(0, 1 - Math.pow((718 - y) / 18, 2))) : 1;
    const hw = neckHalfW * capT;
    const vertShade = y < 800 ? 0.42 : 0.42 * (832 - y) / 32;
    for (let x = Math.floor(neckCenter - hw - 3); x <= Math.ceil(neckCenter + hw + 3); x++) {
      const dist = Math.abs(x - neckCenter);
      const edge = Math.max(0, Math.min(1, hw + 1.5 - dist));
      if (edge <= 0) continue;
      const i = (y * bw + x) * 4;
      const existingA = d[i + 3] / 255;
      if (existingA >= 0.98) continue;
      const rim = dist > hw - 2.2 ? 1 : 0;
      const sideShade = Math.pow(dist / Math.max(1, hw), 2) * 0.32;
      const mix = Math.min(1, vertShade + sideShade);
      let cr = Math.round(skinR * (1 - mix) + shR * mix);
      let cg = Math.round(skinG * (1 - mix) + shG * mix);
      let cb = Math.round(skinB * (1 - mix) + shB * mix);
      if (rim) { cr = Math.round(cr * 0.58); cg = Math.round(cg * 0.48); cb = Math.round(cb * 0.52); }
      const newA = edge;
      const outA = existingA + newA * (1 - existingA);
      if (outA > 1e-4) {
        d[i] = Math.round((d[i] * existingA + cr * newA * (1 - existingA)) / outA);
        d[i + 1] = Math.round((d[i + 1] * existingA + cg * newA * (1 - existingA)) / outA);
        d[i + 2] = Math.round((d[i + 2] * existingA + cb * newA * (1 - existingA)) / outA);
        d[i + 3] = Math.round(outA * 255);
      }
    }
  }
  return out;
}

function createStarryEyeOverlay(centerX, centerY, radius, isPinkSide) {
  const png = createEmpty(W, H);
  const rOut = radius;
  const x0 = Math.max(0, Math.floor(centerX - rOut - 4));
  const y0 = Math.max(0, Math.floor(centerY - rOut - 4));
  const x1 = Math.min(W - 1, Math.ceil(centerX + rOut + 4));
  const y1 = Math.min(H - 1, Math.ceil(centerY + rOut + 4));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - centerX, dy = y - centerY;
      const starDist = Math.pow(Math.abs(dx) / rOut, 0.58) + Math.pow(Math.abs(dy) / rOut, 0.58);
      const glowDist = Math.hypot(dx, dy) / (rOut * 0.85);
      let alpha = 0, r = 255, g = 255, b = 255;
      if (starDist <= 1.0) {
        alpha = Math.min(1, (1.0 - starDist) * 4.5);
        const tipMix = Math.min(1, starDist * 1.1);
        if (isPinkSide) { r = Math.round(255 * (1 - tipMix * 0.05)); g = Math.round(255 * (1 - tipMix * 0.25)); b = Math.round(255 * (1 - tipMix * 0.02)); }
        else { r = 255; g = Math.round(255 * (1 - tipMix * 0.08)); b = Math.round(255 * (1 - tipMix * 0.35)); }
      } else if (glowDist < 1.0) {
        alpha = Math.pow(1.0 - glowDist, 2.2) * 0.45;
        r = 255; g = isPinkSide ? 225 : 245; b = isPinkSide ? 255 : 200;
      }
      if (alpha > 0.01) {
        const i = (y * W + x) * 4;
        png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = Math.min(255, Math.round(alpha * 255));
      }
    }
  }
  return png;
}

/** Paint soft wispy warm tea steam curling gently above the teacup rim on arm_R. */
function paintWarmTeaSteamOnArm(armPng) {
  const b = alphaBounds(armPng, 20);
  if (!b) return;
  // Teacup rim sits near top-left of arm_R bounds (cup center around x = b.minX + 0.42*w, y = b.minY + 0.05*h)
  const cupCx = b.minX + (b.maxX - b.minX) * 0.46;
  const rimY = b.minY + (b.maxY - b.minY) * 0.06;
  const d = armPng.data;
  const wisps = [
    { ox: -12, h: 66, amp: 7, phase: 0.4, w: 6.5, maxA: 0.24 },
    { ox: 4, h: 78, amp: 8, phase: 2.0, w: 7.5, maxA: 0.28 },
    { ox: 18, h: 56, amp: 6, phase: 3.6, w: 5.5, maxA: 0.20 },
  ];
  for (const ws of wisps) {
    for (let dy = 2; dy <= ws.h; dy++) {
      const t = dy / ws.h;
      const cy = Math.round(rimY - dy);
      if (cy < 4) break;
      const cx = cupCx + ws.ox + Math.sin(t * Math.PI * 2.2 + ws.phase) * ws.amp * Math.sqrt(t);
      const env = Math.sin(t * Math.PI) * (1 - t * 0.35);
      const rad = ws.w * (0.7 + t * 0.8);
      for (let x = Math.floor(cx - rad - 2); x <= Math.ceil(cx + rad + 2); x++) {
        if (x < 0 || x >= W) continue;
        const dist = Math.abs(x - cx) / rad;
        if (dist >= 1) continue;
        const sa = Math.pow(1 - dist * dist, 1.8) * env * ws.maxA;
        if (sa <= 0.005) continue;
        const i = (cy * W + x) * 4;
        const da = d[i + 3] / 255;
        const oa = sa + da * (1 - sa);
        d[i] = Math.round((255 * sa + d[i] * da * (1 - sa)) / oa);
        d[i + 1] = Math.round((252 * sa + d[i + 1] * da * (1 - sa)) / oa);
        d[i + 2] = Math.round((246 * sa + d[i + 2] * da * (1 - sa)) / oa);
        d[i + 3] = Math.min(255, Math.round(oa * 255));
      }
    }
  }
}

function buildSphericalHead9Axis({ headCx, headCy, partBoundsMap }) {
  const POSES = [
    ['center', 0, 0], ['left', -1, 0], ['right', 1, 0],
    ['up', 0, 1], ['down', 0, -1],
    ['upLeft', -1, 1], ['upRight', 1, 1], ['downLeft', -1, -1], ['downRight', 1, -1],
  ];
  function projectSphere(x, y, z, yawNorm, pitchNorm, { yawRadMax = 0.52, pitchRadMax = 0.42, persp = 0.0008 } = {}) {
    const x0 = x - headCx, y0 = y - headCy, z0 = z;
    const p = pitchNorm * pitchRadMax;
    const cp = Math.cos(p), sp = Math.sin(p);
    const y1 = y0 * cp - z0 * sp, z1 = y0 * sp + z0 * cp, x1 = x0;
    const ya = yawNorm * yawRadMax;
    const cy = Math.cos(ya), sy = Math.sin(ya);
    const x2 = x1 * cy + z1 * sy, z2 = -x1 * sy + z1 * cy, y2 = y1;
    const scale = 1 / Math.max(0.72, 1 - z2 * persp);
    return [x2 * scale - x0, y2 * scale - y0];
  }
  function makeWarpDeformer(id, name, parts, bounds, evalDelta) {
    const def = { id, name, parts, bounds };
    for (const [poseKey, yawN, pitchN] of POSES) {
      const dx = [], dy = [];
      for (let row = 0; row < 4; row++) {
        const v = row / 3, py = bounds.y + v * bounds.h;
        for (let col = 0; col < 4; col++) {
          const u = col / 3, px = bounds.x + u * bounds.w;
          const [ddx, ddy] = yawN === 0 && pitchN === 0 ? [0, 0] : evalDelta(px, py, u, v, yawN, pitchN);
          dx.push(Number(ddx.toFixed(2))); dy.push(Number(ddy.toFixed(2)));
        }
      }
      def[poseKey] = { dx, dy };
    }
    return def;
  }
  const expandBounds = (b, pad = 6) => ({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 });
  const deformers = [];

  for (const [partId, label, sideSign] of [['head_fin_R', 'Right Cat Ear 3D', -1], ['head_fin_L', 'Left Cat Ear 3D', 1]]) {
    const b = expandBounds(partBoundsMap.get(partId), 6);
    deformers.push(
      makeWarpDeformer(`def_${partId}`, label, [partId], b, (px, py, u, v, yawN, pitchN) => {
        const tipFactor = 1 - v;
        const outerFactor = sideSign < 0 ? 1 - u : u;
        const z = -12 - tipFactor * 24 - outerFactor * 10;
        const [sx, sy] = projectSphere(px, py, z, yawN, pitchN, { yawRadMax: 0.42, pitchRadMax: 0.34, persp: 0.0008 });
        const isFar = yawN * sideSign > 0;
        const turnMag = Math.abs(yawN);
        let extraX = 0, extraY = 0;
        if (isFar) {
          extraX = -sideSign * turnMag * (6 + outerFactor * 16 + tipFactor * 14);
          extraY = -turnMag * (2 + tipFactor * 9) + (pitchN < 0 ? Math.abs(pitchN) * (7 - tipFactor * 11) : Math.abs(pitchN) * 7);
        } else {
          extraX = sideSign * turnMag * (5 + outerFactor * 12 + tipFactor * 16);
          extraY = turnMag * (6 + outerFactor * 8) + (pitchN < 0 ? Math.abs(pitchN) * (12 - tipFactor * 9) : Math.abs(pitchN) * 12);
        }
        const rootSeatY = pitchN < 0 ? Math.abs(pitchN) * (1 - tipFactor) * 12 : Math.abs(pitchN) * 7;
        return [sx * 0.48 + extraX, sy * 0.40 + extraY + rootSeatY];
      })
    );
  }

  {
    const b = expandBounds(partBoundsMap.get('back_hair'), 8);
    deformers.push(
      makeWarpDeformer('def_back_hair_dome', 'Back Hair 3D Dome', ['back_hair'], b, (px, py, _u, _v, yawN, pitchN) => {
        const dyFromCrown = Math.max(0, py - (headCy - 40));
        const t = dyFromCrown / 420;
        const headWeight = Math.exp(-t * t * 1.35);
        const radial = Math.min(1, Math.abs(px - headCx) / 220);
        const z = -66 + radial * 16;
        const [sx, sy] = projectSphere(px, py, z, yawN, pitchN, { yawRadMax: 0.36, pitchRadMax: 0.28, persp: 0.00035 });
        return [(sx * 0.45 - yawN * 16 * headWeight) * headWeight, (sy * 0.35 - pitchN * 11 * headWeight) * headWeight];
      })
    );
  }

  {
    const b = expandBounds(partBoundsMap.get('hair_bangs'), 6);
    deformers.push(
      makeWarpDeformer('def_hair_bangs_dome', 'Bangs 3D Dome', ['hair_bangs'], b, (_px, _py, u, v, yawN, pitchN) => {
        const turnMag = Math.abs(yawN);
        const farU = yawN < 0 ? 1 - u : u;
        const fringeV = Math.max(0, (v - 0.25) / 0.75);
        const counterX = -yawN * (12 * fringeV + 14 * farU * farU);
        const liftY = pitchN < 0 ? -Math.abs(pitchN) * (5 + 11 * fringeV + 5 * farU * turnMag) : pitchN * (4 * fringeV);
        return [counterX, liftY];
      })
    );
  }

  for (const [partId, label, sideSign] of [['hair_side_R', 'Right Side Hair 3D', -1], ['hair_side_L', 'Left Side Hair 3D', 1]]) {
    const b = expandBounds(partBoundsMap.get(partId), 6);
    deformers.push(
      makeWarpDeformer(`def_${partId}`, label, [partId], b, (_px, _py, _u, v, yawN, pitchN) => {
        const isFar = yawN * sideSign > 0;
        const turnMag = Math.abs(yawN);
        let wrapX = 0;
        if (isFar) {
          const rootTuck = Math.pow(Math.max(0, 1 - v / 0.36), 1.6);
          const cheekOut = Math.pow(Math.min(1, Math.max(0, (v - 0.18) / 0.45)), 1.3) * (1 - Math.max(0, v - 0.65) * 0.3);
          wrapX = -sideSign * turnMag * 10 * rootTuck + sideSign * turnMag * 22 * cheekOut;
        } else {
          wrapX = sideSign * turnMag * 6 * Math.pow(Math.min(1, v / 0.4), 1.2);
        }
        const wrapY = pitchN < 0 ? -Math.abs(pitchN) * 2.5 * Math.min(1, v / 0.4) : 0;
        return [wrapX, wrapY];
      })
    );
  }

  {
    const b = expandBounds(partBoundsMap.get('ahoge'), 6);
    deformers.push(
      makeWarpDeformer('def_ahoge_crown', 'Ahoge 3D Crown', ['ahoge'], b, (px, py, _u, _v, yawN, pitchN) => {
        const [sx, sy] = projectSphere(px, py, -12, yawN, pitchN, { yawRadMax: 0.34, pitchRadMax: 0.30, persp: 0.0005 });
        return [sx * 0.35, sy * 0.35];
      })
    );
  }

  {
    const b = expandBounds(partBoundsMap.get('headdress_main'), 6);
    deformers.push(
      makeWarpDeformer('def_headdress_star', 'Star Ornament 3D', ['headdress_main'], b, (px, py, _u, _v, yawN, pitchN) => {
        const [sx, sy] = projectSphere(px, py, 24, yawN, pitchN, { yawRadMax: 0.28, pitchRadMax: 0.24, persp: 0.0006 });
        return [sx * 0.28, sy * 0.25];
      })
    );
  }

  return { version: 1, parallaxScale: 0.78, deformers };
}

function createSubHighlightOverlay(centerX, centerY, radius, isPinkSide) {
  const png = createEmpty(W, H);
  const cx = centerX + (isPinkSide ? radius * 0.34 : -radius * 0.34);
  const cy = centerY + radius * 0.46;
  const rx = Math.max(2.6, radius * 0.36);
  const ry = Math.max(2.0, radius * 0.24);
  const x0 = Math.max(0, Math.floor(cx - rx - 3)), y0 = Math.max(0, Math.floor(cy - ry - 3));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 3)), y1 = Math.min(H - 1, Math.ceil(cy + ry + 3));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (d >= 1.25) continue;
      const a = Math.max(0, Math.min(1, (1.25 - d) / 0.75));
      const smooth = a * a * (3 - 2 * a);
      const i = (y * W + x) * 4;
      png.data[i] = 255;
      png.data[i + 1] = isPinkSide ? 236 : 248;
      png.data[i + 2] = isPinkSide ? 250 : 216;
      png.data[i + 3] = Math.round(smooth * 215);
    }
  }
  return png;
}

function createCheekBlushOverlay(eyeRx, eyeRy, eyeLx, eyeLy, faceScale = 1.43) {
  const png = createEmpty(W, H);
  const cheeks = [
    [eyeRx - 5 * faceScale, eyeRy + 21 * faceScale],
    [eyeLx + 5 * faceScale, eyeLy + 21 * faceScale],
  ];
  const rx = 20 * faceScale;
  const ry = 10.5 * faceScale;
  for (const [cx, cy] of cheeks) {
    const x0 = Math.max(0, Math.floor(cx - rx - 4)), y0 = Math.max(0, Math.floor(cy - ry - 4));
    const x1 = Math.min(W - 1, Math.ceil(cx + rx + 4)), y1 = Math.min(H - 1, Math.ceil(cy + ry + 4));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rx, dy = (y - cy) / ry;
        const r2 = dx * dx + dy * dy;
        if (r2 >= 1) continue;
        let alpha = Math.pow(1 - r2, 1.8) * 0.62;
        if (r2 < 0.42) {
          const lx = (x - cx) / faceScale, ly = (y - cy) / faceScale;
          for (const off of [-6.5, 0, 6.5]) {
            const distLine = Math.abs((lx - off) + ly * 0.55) / 1.15;
            if (distLine < 1.1 && Math.abs(ly) < 3.6) {
              alpha = Math.min(0.82, alpha + (1 - distLine / 1.1) * 0.24);
            }
          }
        }
        const aByte = Math.min(255, Math.round(alpha * 255));
        if (aByte < 3) continue;
        const i = (y * W + x) * 4;
        png.data[i] = 248; png.data[i + 1] = 128; png.data[i + 2] = 152;
        png.data[i + 3] = Math.max(png.data[i + 3], aByte);
      }
    }
  }
  return png;
}

function compositeOver(dst, src, clipMask = null) {
  const n = dst.width * dst.height;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    let sa = src.data[i + 3] / 255;
    if (clipMask) sa *= clipMask.data[i + 3] / 255;
    if (sa <= 0.001) continue;
    const da = dst.data[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    dst.data[i] = Math.round((src.data[i] * sa + dst.data[i] * da * (1 - sa)) / oa);
    dst.data[i + 1] = Math.round((src.data[i + 1] * sa + dst.data[i + 1] * da * (1 - sa)) / oa);
    dst.data[i + 2] = Math.round((src.data[i + 2] * sa + dst.data[i + 2] * da * (1 - sa)) / oa);
    dst.data[i + 3] = Math.round(oa * 255);
  }
}

function makeAvatar(masterResampled, eyeMidX, eyeMidY) {
  const size = 512, cropW = 540;
  const x0 = Math.round(eyeMidX - cropW / 2), y0 = Math.round(eyeMidY - cropW * 0.42);
  const dst = createEmpty(size, size);
  for (let y = 0; y < size; y++) {
    const sy = y0 + ((y + 0.5) * cropW) / size - 0.5;
    for (let x = 0; x < size; x++) {
      const sx = x0 + ((x + 0.5) * cropW) / size - 0.5;
      const [r, g, b, a] = samplePremul(masterResampled, sx, sy);
      if (a > 1e-4) {
        const i = (y * size + x) * 4;
        dst.data[i] = Math.min(255, Math.round(r / a));
        dst.data[i + 1] = Math.min(255, Math.round(g / a));
        dst.data[i + 2] = Math.min(255, Math.round(b / a));
        dst.data[i + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  return dst;
}

function centerOfBounds(png) {
  const b = alphaBounds(png, 12);
  if (!b) throw new Error('Empty layer encountered while computing pivot');
  return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, b];
}

// ============================================================================
// MAIN BUILD PIPELINE
// ============================================================================

assertSourcesExist(TEA_RAW, [
  'back_hair.png', 'cat_tail.png', 'cushion.png', 'body_inner.png',
  'arm_R.png', 'arm_L.png', 'hair_side.png', 'hair_bangs.png', 'hair_clip.png',
]);
assertSourcesExist(FRONT_RAW, [
  'face_base.png', 'brows.png', 'neck_shadow.png', 'head_ears_crop.png',
  'eyes_sclera.png', 'eyes_iris.png', 'eyes_highlights.png', 'eyes_lashes_upper.png',
  'eyes_lashes_lower.png', 'eyes_closed.png', 'nose_mouth_closed.png', 'mouth_pout.png',
  'mouth_cavity.png', 'mouth_teeth.png', 'mouth_tongue.png', 'mouth_lip_open.png',
]);

const frontCrops = JSON.parse(fs.readFileSync(path.join(FRONT_DIR, 'crops.json'), 'utf8'));
const teaCrops = JSON.parse(fs.readFileSync(path.join(TEA_DIR, 'crops.json'), 'utf8'));
const [MW, MH] = teaCrops.masterSize;

// Exact measured uniform similarity transform from front 2K head -> tea 2K head
const SIM = {
  frontCx: 904,
  frontCy: 564.5,
  teaCx: 901,
  teaCy: 662,
  scale: 1.430,
};

console.log('Loading 9 seated NB3 2K sheets + 16 similarity-registered 2048px face/eye/mouth/ear sheets...');
const loadTea = (f) => extractLayerAlpha(loadRequiredPng(TEA_RAW, f, MW, MH), { mode: 'native', label: `tea/${f}` });
const loadFront = (f) => extractLayerAlpha(loadRequiredPng(FRONT_RAW, f, 2048, 2048), { mode: 'native', label: `front/${f}` });

const teaMasterRaw = extractLayerAlpha(loadRequiredPng(TEA_DIR, 'tea_master.png', MW, MH), { mode: 'native', label: 'tea_master.png' });
const teaMasterCanvas = resampleFullCanvas(teaMasterRaw);

const back_hair = resampleFullCanvas(loadTea('back_hair.png'));
const cat_tail = resampleFullCanvas(loadTea('cat_tail.png'));
const cushion_seat = resampleFullCanvas(loadTea('cushion.png'));
const body_inner = resampleFullCanvas(extendSeatedNeck(loadTea('body_inner.png')));
const arm_R = resampleFullCanvas(loadTea('arm_R.png'));
const arm_L = resampleFullCanvas(loadTea('arm_L.png'));

function createHotTeaSteamLayer(cupX, cupY, scale = 1.38) {
  const out = createEmpty(W, H);
  const blendPixel = (x, y, cr, cg, cb, sa) => {
    if (x < 0 || x >= W || y < 0 || y >= H || sa < 0.006) return;
    const i = (y * W + x) * 4;
    const da = out.data[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    if (oa < 1e-4) return;
    out.data[i] = Math.min(255, Math.round((cr * sa + out.data[i] * da * (1 - sa)) / oa));
    out.data[i + 1] = Math.min(255, Math.round((cg * sa + out.data[i + 1] * da * (1 - sa)) / oa));
    out.data[i + 2] = Math.min(255, Math.round((cb * sa + out.data[i + 2] * da * (1 - sa)) / oa));
    out.data[i + 3] = Math.min(255, Math.round(oa * 255));
  };
  const mistRx = 24 * scale, mistRy = 8.5 * scale;
  for (let y = Math.floor(cupY - mistRy - 2); y <= Math.ceil(cupY + mistRy * 0.6); y++) {
    for (let x = Math.floor(cupX - mistRx - 2); x <= Math.ceil(cupX + mistRx + 2); x++) {
      const d = Math.hypot((x - cupX) / mistRx, (y - (cupY - 1 * scale)) / mistRy);
      if (d >= 1) continue;
      blendPixel(x, y, 255, 240, 214, Math.pow(1 - d * d, 2.0) * 0.56);
    }
  }
  const wisps = [
    { ox: -13 * scale, oy: 0, h: 68 * scale, amp: 8.5 * scale, freq: 0.105 / scale, phase: 0.5, wBase: 3.4 * scale, wTip: 7.5 * scale, maxA: 0.72 },
    { ox: 1 * scale, oy: -2 * scale, h: 86 * scale, amp: 10.5 * scale, freq: 0.088 / scale, phase: 2.3, wBase: 4.2 * scale, wTip: 9.2 * scale, maxA: 0.82 },
    { ox: 14 * scale, oy: 1 * scale, h: 60 * scale, amp: 7.2 * scale, freq: 0.118 / scale, phase: 4.1, wBase: 3.0 * scale, wTip: 6.8 * scale, maxA: 0.66 },
  ];
  for (const w of wisps) {
    for (let dy = 0; dy <= w.h; dy += 0.5) {
      const t = dy / w.h;
      const y = Math.round(cupY + w.oy - dy);
      const env = Math.pow(Math.sin(t * Math.PI), 0.82) * (1 - 0.18 * t);
      const cx = cupX + w.ox + Math.sin(dy * w.freq + w.phase) * w.amp * (0.28 + 0.72 * t) - t * 4 * scale;
      const rHalo = w.wBase + (w.wTip - w.wBase) * Math.pow(t, 0.85);
      const rCore = rHalo * 0.46;
      for (let x = Math.floor(cx - rHalo - 2); x <= Math.ceil(cx + rHalo + 2); x++) {
        const dist = Math.abs(x - cx);
        if (dist >= rHalo) continue;
        const uHalo = dist / rHalo;
        blendPixel(x, y, 255, 224, 186, Math.pow(1 - uHalo * uHalo, 2.2) * env * w.maxA * 0.52);
        if (dist < rCore) {
          const uCore = dist / rCore;
          blendPixel(x, y, 255, 253, 248, Math.pow(1 - uCore * uCore, 1.8) * env * w.maxA * 0.78);
        }
      }
    }
  }
  const puffs = [
    [cupX - 10 * scale, cupY - 76 * scale, 5.5 * scale, 0.44],
    [cupX + 9 * scale, cupY - 88 * scale, 6.2 * scale, 0.38],
  ];
  for (const [px, py, pr, pa] of puffs) {
    for (let y = Math.floor(py - pr - 2); y <= Math.ceil(py + pr + 2); y++) {
      for (let x = Math.floor(px - pr - 2); x <= Math.ceil(px + pr + 2); x++) {
        const d = Math.hypot(x - px, y - py) / pr;
        if (d >= 1) continue;
        blendPixel(x, y, 255, 244, 226, Math.pow(1 - d * d, 2) * pa);
      }
    }
  }
  return out;
}

const teaSteamHook = [383, 586];
const tea_steam = createHotTeaSteamLayer(teaSteamHook[0], teaSteamHook[1], 1.32);

// Fade top hair-parting arch of tea_hair_side smoothly above y=610 (2K) so roots hide cleanly under hair_bangs with <45% overlap
const rawTeaSide = maskByPredicate(loadTea('hair_side.png'), (_x, y) => (y < 575 ? 0 : y < 645 ? (y - 575) / 70 : 1));
const [hair_side_R_2K, hair_side_L_2K] = splitHorizontal(rawTeaSide, Math.round(MW / 2));
const hair_side_R = resampleFullCanvas(hair_side_R_2K);
const hair_side_L = resampleFullCanvas(hair_side_L_2K);

// Split ahoge cleanly at measured stem y=363 (2K)
const [ahoge_2K, hair_bangs_2K] = splitVertical(loadTea('hair_bangs.png'), 363, 4);
const ahoge = resampleFullCanvas(ahoge_2K);
const hair_bangs = resampleFullCanvas(hair_bangs_2K);
const headdressFull = resampleFullCanvas(loadTea('hair_clip.png'));
const pendant_R = maskByPredicate(headdressFull, (x) => (x < 600 ? 1 : 0));
const headdress_main = maskByPredicate(headdressFull, (x, y) => (x >= 600 && y <= 465 ? 1 : 0));
const pendant_L = maskByPredicate(headdressFull, (x, y) => (x >= 600 && y >= 463 ? 1 : 0));

// Similarity-registered head, cat ears, face, eyes, and 6-layer mouth kit
const { headBox, eyesBox } = frontCrops;
const face_base = placeRegisteredFrontCrop(loadFront('face_base.png'), headBox, MW, MH, SIM);

function createJawNeckShadow(faceBasePng, { dropY = 15, padX = 5, topOffset = 80 }) {
  const pw = faceBasePng.width, ph = faceBasePng.height, fd = faceBasePng.data;
  const fb = alphaBounds(faceBasePng, 24);
  if (!fb) throw new Error('Empty face_base while creating jaw neck shadow');
  const jawBot = new Float32Array(pw).fill(-1);
  for (let x = fb.minX; x <= fb.maxX; x++) {
    for (let y = fb.maxY; y >= fb.minY; y--) {
      if (fd[(y * pw + x) * 4 + 3] >= 120) { jawBot[x] = y; break; }
    }
  }
  const expandedBot = new Float32Array(pw).fill(-1);
  const xMin = Math.max(0, fb.minX - padX), xMax = Math.min(pw - 1, fb.maxX + padX);
  for (let x = xMin; x <= xMax; x++) {
    let best = -1;
    for (let dx = -padX; dx <= padX; dx++) {
      const sx = Math.max(fb.minX, Math.min(fb.maxX, x + dx));
      if (jawBot[sx] > best) best = jawBot[sx];
    }
    expandedBot[x] = best;
  }
  const smoothBot = new Float32Array(pw).fill(-1);
  for (let x = xMin; x <= xMax; x++) {
    let sum = 0, wSum = 0;
    for (let dx = -4; dx <= 4; dx++) {
      const sx = x + dx;
      if (sx >= xMin && sx <= xMax && expandedBot[sx] > 0) {
        const w = 5 - Math.abs(dx);
        sum += expandedBot[sx] * w; wSum += w;
      }
    }
    if (wSum > 0) smoothBot[x] = sum / wSum;
  }
  const out = createEmpty(pw, ph);
  const yTop = Math.max(0, Math.round(fb.maxY - topOffset));
  const yBotMax = Math.min(ph - 1, Math.round(fb.maxY + dropY + 8));
  const shR = 212, shG = 168, shB = 172;
  const edgeSoft = 4.2;
  for (let x = xMin; x <= xMax; x++) {
    if (smoothBot[x] < 0) continue;
    const targetBot = smoothBot[x] + dropY;
    const xDistEdge = Math.min(x - xMin, xMax - x);
    const xFade = Math.min(1, (xDistEdge + 1) / 5);
    for (let y = yTop; y <= yBotMax; y++) {
      const distPast = y - targetBot;
      if (distPast > edgeSoft) continue;
      const yFade = distPast <= 0 ? 1 : Math.max(0, 1 - distPast / edgeSoft);
      const topFade = y < yTop + 8 ? (y - yTop + 1) / 8 : 1;
      const a = Math.round(255 * xFade * topFade * (yFade * yFade * (3 - 2 * yFade)));
      if (a < 4) continue;
      const i = (y * pw + x) * 4;
      out.data[i] = shR; out.data[i + 1] = shG; out.data[i + 2] = shB; out.data[i + 3] = a;
    }
  }
  return out;
}

function extractCollarAndCleanNeck(bodyPng, { neckCx, neckHalfW, neckTopY, xMin, xMax, yTop, yMid, yBot }) {
  const pw = bodyPng.width, ph = bodyPng.height, d = bodyPng.data;
  const isSkin = (r, g, b) => r > 184 && g > 136 && b > 124 && (r - b) > 14;
  const isCollarCandidate = (x, y) => {
    if (x < xMin || x > xMax || y < yTop || y > yBot) return false;
    const i = (y * pw + x) * 4;
    if (d[i + 3] < 24) return false;
    return !isSkin(d[i], d[i + 1], d[i + 2]);
  };
  const mask = new Uint8Array(pw * ph);
  const q = [];
  const seedX = Math.round(neckCx);
  for (let sy = yMid - 4; sy <= yMid + 4; sy++) {
    for (let sx = seedX - 8; sx <= seedX + 8; sx++) {
      if (isCollarCandidate(sx, sy)) {
        const idx = sy * pw + sx;
        if (!mask[idx]) { mask[idx] = 1; q.push(idx); }
      }
    }
  }
  for (let h = 0; h < q.length; h++) {
    const c = q[h], cx = c % pw, cy = (c - cx) / pw;
    for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
      if (nx < xMin || nx > xMax || ny < yTop || ny > yBot) continue;
      const ni = ny * pw + nx;
      if (!mask[ni] && isCollarCandidate(nx, ny)) { mask[ni] = 1; q.push(ni); }
    }
  }
  const expanded = new Uint8Array(mask);
  for (let y = yTop; y <= yBot; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const idx = y * pw + x;
      if (mask[idx] || d[idx * 4 + 3] < 16) continue;
      if (
        (x > xMin && mask[idx - 1]) || (x < xMax && mask[idx + 1]) ||
        (y > yTop && mask[idx - pw]) || (y < yBot && mask[idx + pw])
      ) expanded[idx] = 1;
    }
  }
  const collar = createEmpty(pw, ph);
  const fadeStart = yBot - 7;
  for (let y = yTop; y <= yBot; y++) {
    const botFade = y > fadeStart ? Math.max(0, (yBot - y) / 7) : 1;
    for (let x = xMin; x <= xMax; x++) {
      const idx = y * pw + x;
      if (!expanded[idx]) continue;
      const i = idx * 4;
      const cA = Math.round(d[i + 3] * botFade);
      if (cA > 0) {
        collar.data[i] = d[i]; collar.data[i + 1] = d[i + 1]; collar.data[i + 2] = d[i + 2]; collar.data[i + 3] = cA;
      }
      if (y <= fadeStart && mask[idx]) {
        d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 0;
      }
    }
  }

  // Paint 100% clean, shadow-free, anatomically completed neck cylinder behind head & collar_front
  const skinR = 252, skinG = 226, skinB = 214;
  const edgeR = 236, edgeG = 202, edgeB = 192;
  const lineR = 136, lineG = 94, lineB = 98;
  for (let y = neckTopY; y <= fadeStart; y++) {
    const capT = y < neckTopY + 14 ? Math.sqrt(Math.max(0, 1 - Math.pow((neckTopY + 14 - y) / 14, 2))) : 1;
    const baseFlare = y > yTop ? Math.min(3.5, ((y - yTop) / Math.max(1, fadeStart - yTop)) * 3.5) : 0;
    const hw = (neckHalfW + baseFlare) * capT;
    const clearXMin = Math.floor(neckCx - neckHalfW - 8);
    const clearXMax = Math.ceil(neckCx + neckHalfW + 8);
    for (let x = clearXMin; x <= clearXMax; x++) {
      const dist = Math.abs(x - neckCx);
      const i = (y * pw + x) * 4;
      if (dist > hw + 1.8) {
        if (y < yTop) { d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 0; }
        continue;
      }
      const edgeCov = Math.max(0, Math.min(1, hw + 1.3 - dist));
      const normD = Math.min(1, dist / Math.max(1, hw));
      const cylShade = Math.pow(normD, 2.4) * 0.55;
      const isOutline = dist > hw - 1.8 && y >= neckTopY + 10;
      d[i] = isOutline ? lineR : Math.round(skinR * (1 - cylShade) + edgeR * cylShade);
      d[i + 1] = isOutline ? lineG : Math.round(skinG * (1 - cylShade) + edgeG * cylShade);
      d[i + 2] = isOutline ? lineB : Math.round(skinB * (1 - cylShade) + edgeB * cylShade);
      d[i + 3] = Math.round(edgeCov * 255);
    }
  }
  return collar;
}

const neck_shadow = createJawNeckShadow(face_base, { dropY: 15, padX: 5, topOffset: 78 });
const collar_front = extractCollarAndCleanNeck(body_inner, {
  neckCx: 592.5,
  neckHalfW: 27.0,
  neckTopY: 460,
  xMin: 530,
  xMax: 656,
  yTop: 525,
  yMid: 550,
  yBot: 574,
});

const [brow_R_crop, brow_L_crop] = splitHorizontal(loadFront('brows.png'), 1024);
const brow_R = placeRegisteredFrontCrop(brow_R_crop, headBox, MW, MH, SIM);
const brow_L = placeRegisteredFrontCrop(brow_L_crop, headBox, MW, MH, SIM);

const [ear_R_raw, ear_L_raw] = splitHorizontal(loadFront('head_ears_crop.png'), 1024);
const head_fin_R = placeRegisteredFrontCrop(extendCatEarRoot(ear_R_raw, -1), headBox, MW, MH, SIM);
const head_fin_L = placeRegisteredFrontCrop(extendCatEarRoot(ear_L_raw, 1), headBox, MW, MH, SIM);

const [sclera_R_crop, sclera_L_crop] = splitHorizontal(loadFront('eyes_sclera.png'), 1024);
const eye_R_sclera = placeRegisteredFrontCrop(sclera_R_crop, eyesBox, MW, MH, SIM);
const eye_L_sclera = placeRegisteredFrontCrop(sclera_L_crop, eyesBox, MW, MH, SIM);

const [iris_R_crop, iris_L_crop] = splitHorizontal(loadFront('eyes_iris.png'), 1024);
const eye_R_iris = placeRegisteredFrontCrop(iris_R_crop, eyesBox, MW, MH, SIM);
const eye_L_iris = placeRegisteredFrontCrop(iris_L_crop, eyesBox, MW, MH, SIM);

const [hl_R_crop, hl_L_crop] = splitHorizontal(loadFront('eyes_highlights.png'), 1024);
const eye_R_highlight_main = placeRegisteredFrontCrop(hl_R_crop, eyesBox, MW, MH, SIM);
const eye_L_highlight_main = placeRegisteredFrontCrop(hl_L_crop, eyesBox, MW, MH, SIM);

const lowerLashesClean = maskByPredicate(loadFront('eyes_lashes_lower.png'), (_x, y) => (y >= 980 ? 1 : 0));
const [ll_R_crop, ll_L_crop] = splitHorizontal(lowerLashesClean, 1024);
const eye_R_lashes_lower = placeRegisteredFrontCrop(ll_R_crop, eyesBox, MW, MH, SIM);
const eye_L_lashes_lower = placeRegisteredFrontCrop(ll_L_crop, eyesBox, MW, MH, SIM);

const [ul_R_raw, ul_L_raw] = splitHorizontal(loadFront('eyes_lashes_upper.png'), 1024);
const [ul_R_crop, crease_R_crop] = splitCreaseAndLash(ul_R_raw);
const [ul_L_crop, crease_L_crop] = splitCreaseAndLash(ul_L_raw);
const eye_R_lashes_upper = placeRegisteredFrontCrop(ul_R_crop, eyesBox, MW, MH, SIM);
const eye_L_lashes_upper = placeRegisteredFrontCrop(ul_L_crop, eyesBox, MW, MH, SIM);
const eye_R_crease = placeRegisteredFrontCrop(crease_R_crop, eyesBox, MW, MH, SIM);
const eye_L_crease = placeRegisteredFrontCrop(crease_L_crop, eyesBox, MW, MH, SIM);

const [cl_R_raw, cl_L_raw] = splitHorizontal(loadFront('eyes_closed.png'), 1024);
const [cl_R_crop] = splitCreaseAndLash(cl_R_raw);
const [cl_L_crop] = splitCreaseAndLash(cl_L_raw);
const eye_R_closed = placeRegisteredFrontCrop(cl_R_crop, eyesBox, MW, MH, SIM, { shiftY: 6 });
const eye_L_closed = placeRegisteredFrontCrop(cl_L_crop, eyesBox, MW, MH, SIM, { shiftY: 6 });

const [nose_crop, mouth_closed_crop] = splitVertical(loadFront('nose_mouth_closed.png'), 1340, 0);
const nose = placeRegisteredFrontCrop(nose_crop, eyesBox, MW, MH, SIM);
const mouth_closed = placeRegisteredFrontCrop(mouth_closed_crop, eyesBox, MW, MH, SIM);
const mouth_pout = placeRegisteredFrontCrop(loadFront('mouth_pout.png'), eyesBox, MW, MH, SIM);
const mouth_cavity = placeRegisteredFrontCrop(loadFront('mouth_cavity.png'), eyesBox, MW, MH, SIM);
const mouth_teeth = placeRegisteredFrontCrop(loadFront('mouth_teeth.png'), eyesBox, MW, MH, SIM);
const mouth_tongue = placeRegisteredFrontCrop(loadFront('mouth_tongue.png'), eyesBox, MW, MH, SIM);
const mouth_lip_open = placeRegisteredFrontCrop(loadFront('mouth_lip_open.png'), eyesBox, MW, MH, SIM);

const allMap = {
  back_hair, cat_tail, cushion_seat, body_inner, neck_shadow, collar_front, arm_R, arm_L,
  head_fin_R, head_fin_L, face_base, nose,
  eye_R_sclera, eye_R_iris, eye_R_highlight_main, eye_R_lashes_lower, eye_R_lashes_upper, eye_R_crease, eye_R_closed,
  eye_L_sclera, eye_L_iris, eye_L_highlight_main, eye_L_lashes_lower, eye_L_lashes_upper, eye_L_crease, eye_L_closed,
  mouth_cavity, mouth_tongue, mouth_teeth, mouth_lip_open, mouth_pout, mouth_closed,
  brow_R, brow_L, hair_side_R, hair_side_L, hair_bangs, ahoge, headdress_main, pendant_R, pendant_L, tea_steam,
};
for (const png of Object.values(allMap)) cleanAlphaDust(png, 8);

// Verify 100% opaque rear-hair coverage under face_base
let missingRear = 0;
for (let i = 3; i < face_base.data.length; i += 4) {
  if (face_base.data[i] > 128 && back_hair.data[i] < 128) missingRear++;
}
console.log(`Tea rear hair coverage check under face_base: ${missingRear} missing pixels`);
if (missingRear > 0) throw new Error(`Tea back_hair has ${missingRear} missing pixels behind face_base!`);

// Exact anatomical landmarks
const [eyeRx, eyeRy, eyeRBounds] = centerOfBounds(eye_R_iris);
const [eyeLx, eyeLy, eyeLBounds] = centerOfBounds(eye_L_iris);
const eyeMidX = (eyeRx + eyeLx) / 2, eyeMidY = (eyeRy + eyeLy) / 2;
const [mouthX, mouthY] = centerOfBounds(mouth_closed);
const [faceCx, _faceCy, faceB] = centerOfBounds(face_base);

const eye_R_starry = createStarryEyeOverlay(eyeRx, eyeRy + 1, (eyeRBounds.maxX - eyeRBounds.minX) * 0.44, true);
const eye_L_starry = createStarryEyeOverlay(eyeLx, eyeLy + 1, (eyeLBounds.maxX - eyeLBounds.minX) * 0.44, false);
const eye_R_highlight_sub = createSubHighlightOverlay(eyeRx, eyeRy, (eyeRBounds.maxX - eyeRBounds.minX) * 0.45, true);
const eye_L_highlight_sub = createSubHighlightOverlay(eyeLx, eyeLy, (eyeLBounds.maxX - eyeLBounds.minX) * 0.45, false);
const blush = createCheekBlushOverlay(eyeRx, eyeRy, eyeLx, eyeLy, 1.43);

const headPivot = [Number(faceCx.toFixed(2)), Number((faceB.maxY + 6).toFixed(2))];
const neckPivot = [Number(faceCx.toFixed(2)), Number((faceB.maxY + 38).toFixed(2))];
const eyeRCenter = [Number(eyeRx.toFixed(2)), Number(eyeRy.toFixed(2))];
const eyeLCenter = [Number(eyeLx.toFixed(2)), Number(eyeLy.toFixed(2))];
const mouthCenter = [Number(mouthX.toFixed(2)), Number(mouthY.toFixed(2))];

const [, , backHairB] = centerOfBounds(back_hair);
const [, , tailB] = centerOfBounds(cat_tail);
const [, , cushionB] = centerOfBounds(cushion_seat);
const [, , bodyB] = centerOfBounds(body_inner);
const [, , collarB] = centerOfBounds(collar_front);
const [, , armRB] = centerOfBounds(arm_R);
const [, , armLB] = centerOfBounds(arm_L);
const [, , finRB] = centerOfBounds(head_fin_R);
const [, , finLB] = centerOfBounds(head_fin_L);
const [noseX, noseY] = centerOfBounds(nose);
const [browRx, browRy] = centerOfBounds(brow_R);
const [browLx, browLy] = centerOfBounds(brow_L);
const [, , sideRB] = centerOfBounds(hair_side_R);
const [, , sideLB] = centerOfBounds(hair_side_L);
const [, , bangsB] = centerOfBounds(hair_bangs);
const [, , ahogeB] = centerOfBounds(ahoge);
const [clipX, clipY] = centerOfBounds(headdress_main);
const [, , pendRB] = centerOfBounds(pendant_R);
const [, , pendLB] = centerOfBounds(pendant_L);
const pendRHook = [(pendRB.minX + pendRB.maxX) / 2, pendRB.minY + 4];
const pendLHook = [722, 464];

const partSpecs = [
  { id: 'back_hair', name: 'Back Hair', nameZh: '后发', group: 'hair', png: back_hair, pivotPx: [faceCx, backHairB.minY + 135], meshCols: 24, meshRows: 28 },
  { id: 'cat_tail', name: 'Cat Tail', nameZh: '猫尾', group: 'accessory', role: 'tail', png: cat_tail, pivotPx: [tailB.maxX - 36, tailB.minY + 26], meshCols: 14, meshRows: 14 },
  { id: 'cushion_seat', name: 'Starlit Cushion', nameZh: '星空坐垫', group: 'body', png: cushion_seat, pivotPx: [faceCx, cushionB.minY + (cushionB.maxY - cushionB.minY) * 0.55], meshCols: 12, meshRows: 8 },
  { id: 'arm_L', name: 'Left Arm', nameZh: '搭垫左臂', group: 'body', png: arm_L, pivotPx: [armLB.minX + 24, armLB.minY + 34], meshCols: 10, meshRows: 14 },
  { id: 'body_inner', name: 'Seated Body', nameZh: '坐姿身体', group: 'body', png: body_inner, pivotPx: [faceCx, bodyB.minY + (bodyB.maxY - bodyB.minY) * 0.42], meshCols: 16, meshRows: 36 },
  { id: 'neck_shadow', name: 'Neck Shadow', nameZh: '动态下颌颈影', group: 'body', png: neck_shadow, pivotPx: neckPivot, meshCols: 42, meshRows: 26, clipBy: 'body_inner', blend: 'multiply' },
  { id: 'collar_front', name: 'Choker Collar', nameZh: '星空高领', group: 'body', png: collar_front, pivotPx: [faceCx, collarB.minY + (collarB.maxY - collarB.minY) * 0.5], meshCols: 8, meshRows: 6 },
  // Right arm holding teacup sits cleanly in front of torso/hair side so raising ParamArmR brings the teacup smoothly toward her lips!
  { id: 'arm_R', name: 'Right Tea Arm', nameZh: '端茶右臂', group: 'body', png: arm_R, pivotPx: [armRB.maxX - 24, armRB.minY + 40], meshCols: 12, meshRows: 14 },
  { id: 'head_fin_R', name: 'Right Cat Ear', nameZh: '右猫耳', group: 'accessory', png: head_fin_R, pivotPx: [finRB.maxX - 22, finRB.maxY - 14], meshCols: 6, meshRows: 6 },
  { id: 'head_fin_L', name: 'Left Cat Ear', nameZh: '左猫耳', group: 'accessory', png: head_fin_L, pivotPx: [finLB.minX + 22, finLB.maxY - 14], meshCols: 6, meshRows: 6 },
  { id: 'face_base', name: 'Face Base', nameZh: '脸底', group: 'head', png: face_base, pivotPx: headPivot, meshCols: 14, meshRows: 14 },
  { id: 'blush', name: 'Cheek Blush', nameZh: '脸颊红晕', group: 'face', png: blush, pivotPx: [faceCx, eyeMidY + 28], meshCols: 8, meshRows: 4, clipBy: 'face_base', includeInSanity: false },
  { id: 'nose', name: 'Nose', nameZh: '鼻尖', group: 'face', png: nose, pivotPx: [noseX, noseY], meshCols: 2, meshRows: 2 },
  // Right eye (pink)
  { id: 'eye_R_sclera', name: 'Right Sclera', nameZh: '右眼白', group: 'face', png: eye_R_sclera, pivotPx: eyeRCenter, meshCols: 8, meshRows: 4 },
  { id: 'eye_R_iris', name: 'Right Iris', nameZh: '右虹膜', group: 'face', png: eye_R_iris, pivotPx: eyeRCenter, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera' },
  { id: 'eye_R_highlight_sub', name: 'Right Sub Highlight', nameZh: '右眼次高光', group: 'face', png: eye_R_highlight_sub, pivotPx: eyeRCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', includeInSanity: false },
  { id: 'eye_R_highlight_main', name: 'Right Highlight', nameZh: '右高光', group: 'face', png: eye_R_highlight_main, pivotPx: eyeRCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' },
  { id: 'eye_R_starry', name: 'Right Starry Eye', nameZh: '右星星眼', group: 'face', png: eye_R_starry, pivotPx: eyeRCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', includeInSanity: false },
  { id: 'eye_R_lashes_lower', name: 'Right Lower Lashes', nameZh: '右下睫毛', group: 'face', png: eye_R_lashes_lower, pivotPx: eyeRCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_R_lashes_upper', name: 'Right Upper Lashes', nameZh: '右上睫毛', group: 'face', png: eye_R_lashes_upper, pivotPx: eyeRCenter, meshCols: 24, meshRows: 10 },
  { id: 'eye_R_crease', name: 'Right Crease', nameZh: '右双眼皮', group: 'face', png: eye_R_crease, pivotPx: eyeRCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_R_closed', name: 'Right Closed Eye', nameZh: '右闭眼', group: 'face', png: eye_R_closed, pivotPx: eyeRCenter, meshCols: 8, meshRows: 4, includeInSanity: false },
  // Left eye (gold)
  { id: 'eye_L_sclera', name: 'Left Sclera', nameZh: '左眼白', group: 'face', png: eye_L_sclera, pivotPx: eyeLCenter, meshCols: 8, meshRows: 4 },
  { id: 'eye_L_iris', name: 'Left Iris', nameZh: '左虹膜', group: 'face', png: eye_L_iris, pivotPx: eyeLCenter, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera' },
  { id: 'eye_L_highlight_sub', name: 'Left Sub Highlight', nameZh: '左眼次高光', group: 'face', png: eye_L_highlight_sub, pivotPx: eyeLCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', includeInSanity: false },
  { id: 'eye_L_highlight_main', name: 'Left Highlight', nameZh: '左高光', group: 'face', png: eye_L_highlight_main, pivotPx: eyeLCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' },
  { id: 'eye_L_starry', name: 'Left Starry Eye', nameZh: '左星星眼', group: 'face', png: eye_L_starry, pivotPx: eyeLCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', includeInSanity: false },
  { id: 'eye_L_lashes_lower', name: 'Left Lower Lashes', nameZh: '左下睫毛', group: 'face', png: eye_L_lashes_lower, pivotPx: eyeLCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_L_lashes_upper', name: 'Left Upper Lashes', nameZh: '左上睫毛', group: 'face', png: eye_L_lashes_upper, pivotPx: eyeLCenter, meshCols: 24, meshRows: 10 },
  { id: 'eye_L_crease', name: 'Left Crease', nameZh: '左双眼皮', group: 'face', png: eye_L_crease, pivotPx: eyeLCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_L_closed', name: 'Left Closed Eye', nameZh: '左闭眼', group: 'face', png: eye_L_closed, pivotPx: eyeLCenter, meshCols: 8, meshRows: 4, includeInSanity: false },
  // Mouth kit
  { id: 'mouth_cavity', name: 'Mouth Cavity', nameZh: '口腔内壁', group: 'face', png: mouth_cavity, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false },
  { id: 'mouth_tongue', name: 'Tongue', nameZh: '舌头', group: 'face', png: mouth_tongue, pivotPx: mouthCenter, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', includeInSanity: false },
  { id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿', group: 'face', png: mouth_teeth, pivotPx: mouthCenter, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', includeInSanity: false },
  { id: 'mouth_lip_open', name: 'Open Lips', nameZh: '张嘴唇线', group: 'face', png: mouth_lip_open, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false },
  { id: 'mouth_pout', name: 'Pout', nameZh: '嘟嘴吹茶', group: 'face', png: mouth_pout, pivotPx: mouthCenter, meshCols: 6, meshRows: 6, includeInSanity: false },
  { id: 'mouth_closed', name: 'Closed Mouth', nameZh: '闭嘴微笑', group: 'face', png: mouth_closed, pivotPx: mouthCenter, meshCols: 8, meshRows: 4 },
  // Brows
  { id: 'brow_R', name: 'Right Brow', nameZh: '右眉', group: 'face', png: brow_R, pivotPx: [browRx, browRy], meshCols: 8, meshRows: 2 },
  { id: 'brow_L', name: 'Left Brow', nameZh: '左眉', group: 'face', png: brow_L, pivotPx: [browLx, browLy], meshCols: 8, meshRows: 2 },
  // Front hair & star ornament
  { id: 'hair_side_R', name: 'Right Side Hair', nameZh: '右侧发', group: 'hair', png: hair_side_R, pivotPx: [(sideRB.minX + sideRB.maxX) / 2, sideRB.minY + 14], meshCols: 10, meshRows: 14 },
  { id: 'hair_side_L', name: 'Left Side Hair', nameZh: '左侧发', group: 'hair', png: hair_side_L, pivotPx: [(sideLB.minX + sideLB.maxX) / 2, sideLB.minY + 14], meshCols: 10, meshRows: 14 },
  { id: 'hair_bangs', name: 'Bangs', nameZh: '刘海', group: 'hair', png: hair_bangs, pivotPx: [faceCx, bangsB.minY + 24], meshCols: 14, meshRows: 12 },
  { id: 'ahoge', name: 'Ahoge', nameZh: '呆毛', group: 'hair', png: ahoge, pivotPx: [faceCx - 6, ahogeB.maxY - 2], meshCols: 6, meshRows: 6 },
  { id: 'headdress_main', name: 'Star Hair Ornament', nameZh: '星辉发饰', group: 'accessory', png: headdress_main, pivotPx: [clipX, clipY - 14], meshCols: 8, meshRows: 8 },
  { id: 'pendant_R', name: 'Right Star Charm', nameZh: '右垂坠星芒吊饰', group: 'accessory', png: pendant_R, pivotPx: pendRHook, meshCols: 4, meshRows: 6, grip: { part: 'hair_side_R', at: pendRHook, mode: 'pendulum' } },
  { id: 'pendant_L', name: 'Left Hair Chain Pendant', nameZh: '左发饰星链吊坠', group: 'accessory', png: pendant_L, pivotPx: pendLHook, meshCols: 4, meshRows: 6, grip: { part: 'headdress_main', at: pendLHook, mode: 'pendulum' } },
  { id: 'tea_steam', name: 'Hot Tea Steam', nameZh: '热茶蒸汽', group: 'accessory', role: 'prop_float', png: tea_steam, pivotPx: [teaSteamHook[0], teaSteamHook[1] - 42], meshCols: 6, meshRows: 8, grip: { part: 'arm_R', at: teaSteamHook, mode: 'blend' }, includeInSanity: false },
];

const anatomy = {
  schemaVersion: 1,
  proportions: 'standard',
  headTurn: 'keyform',
  physics: { hairWeight: 'medium', clothWeight: 'medium', tailWeight: 'medium', earBounce: 'medium' },
};

const targetDir = path.join(REPO_ROOT, 'public', 'characters', PACK_ID);
const qaDir = path.join(TEA_DIR, 'qa');
fs.mkdirSync(qaDir, { recursive: true });

const writer = createAtomicPackWriter(targetDir, PACK_ID, W, H);
try {
  for (const spec of partSpecs) {
    writer.registerPart({ ...spec, cleanDust: true, dustThreshold: 7, healPinholes: true });
  }
  writer.writeAvatar(makeAvatar(teaMasterCanvas, eyeMidX, eyeMidY));

  const tempRig = {
    schema: 2,
    canvasWidth: W,
    canvasHeight: H,
    headPivot, neckPivot, eyeLCenter, eyeRCenter, mouthCenter,
    parts: partSpecs.map((s, idx) => {
      const b = alphaBounds(s.png, 7);
      return { id: s.id, group: s.group, role: s.role, zIndex: idx, pivot: s.pivotPx, bounds: { x: b.minX, y: b.minY, w: b.maxX - b.minX + 1, h: b.maxY - b.minY + 1 } };
    }),
  };
  const anatomyPatch = deriveAnatomyRigPatch(anatomy, tempRig);
  const partBoundsMap = new Map(tempRig.parts.map((p) => [p.id, p.bounds]));
  const head9Axis = buildSphericalHead9Axis({ headCx: faceCx, headCy: eyeMidY - 12, partBoundsMap });

  writer.commit(
    {
      modelName: 'gemini-tea-nb3-native-rgba',
      version: '1.1.0',
      headPivot, neckPivot, eyeLCenter, eyeRCenter, mouthCenter,
      bust: {
        left: [Number(((faceCx + 48) / W).toFixed(6)), Number((690 / H).toFixed(6))],
        right: [Number(((faceCx - 48) / W).toFixed(6)), Number((690 / H).toFixed(6))],
        radius: [0.048, 0.036],
        amount: 0.42,
      },
      ...anatomyPatch,
      head9Axis,
    },
    path.join(qaDir, 'restack_sanity.png')
  );
} catch (err) {
  writer.abort();
  throw err;
}

const licenseMd = `# License — Gemini Starlit Catgirl · Tea Time (\`gemini-tea\`)

- **Pack Path**: \`public/characters/${PACK_ID}/\`
- **Artwork Source**: Seated tea-drinking variant generated via Nano Banana 3 from \`D:\\AIDeskTuber\\原画\\00_Gemini\\gemini.png\` (based on ZipZipPipe Gemini-chan design, https://www.pixiv.net/artworks/148186519)
- **Usage Terms**: Non-commercial; rights remain with the original character artwork owner. Keep these terms alongside exported files.
`;
fs.writeFileSync(path.join(targetDir, 'LICENSE.md'), licenseMd, 'utf8');

const packJson = {
  schema: 1,
  id: PACK_ID,
  creator: {
    name: 'ZipZipPipe (design) · NB3',
    url: 'https://www.pixiv.net/artworks/148186519',
  },
  order: 107,
  collection: 'ai-girls',
  accent: '#A88CFF',
  assetBase: `./characters/${PACK_ID}`,
  rig: 'rig.json',
  avatar: { candidates: ['avatar.png', 'parts/face_base.png'], badgeStyle: 'portrait' },
  render: {
    bangsShadow: { alpha: 0.1, offsetY: 6 },
    collarTop: Number((528 / H).toFixed(4)),
    lashBend: true,
    eyeGaze: {
      irisX: 11.5,
      irisUpY: 4.6,
      irisDownY: 7.8,
      pupilX: 11.5,
      pupilUpY: 4.6,
      pupilDownY: 7.8,
      highlightMainX: 12.4,
      highlightMainY: 6.0,
      highlightSubX: 10.8,
      highlightSubY: 5.4,
    },
  },
  transform: {
    target: 'gemini-front',
    icon: '✨',
    label: {
      'zh-CN': '站起待机',
      'zh-TW': '站起待機',
      en: 'Stand Up',
      ja: '立ち上がる',
      ko: '일어서기',
    },
    keywords: 'stand up 站起 待机 front pose',
    accent: '#9B8CFF',
    flashColor: '#C5B8FF',
  },
  expressions: [
    {
      id: 'blow_tea',
      name: 'Blow Tea',
      nameZh: '吹吹热茶',
      accent: '#7DD3FC',
      description: 'Lean slightly toward the teacup and blow gently on hot tea',
      keywords: 'blow hot tea 吹茶 嘟嘴',
      params: {
        ParamAngleX: -12,
        ParamAngleY: -16,
        ParamAngleZ: -4,
        ParamArmR: 0.62,
        ParamEyeLOpen: 0.72,
        ParamEyeROpen: 0.72,
        ParamEyeBallX: -0.45,
        ParamEyeBallY: -0.4,
        ParamMouthOpenY: 0.28,
        ParamMouthPucker: 0.9,
        ParamMouthFunnel: 0.6,
        ParamCheek: 0.35,
      },
    },
    {
      id: 'sip_tea',
      name: 'Sip Tea',
      nameZh: '品茶满足',
      accent: '#F59E0B',
      description: 'Raise the teacup and savor a warm sip with a happy smile',
      keywords: 'tea sip drink 喝茶 品茶 满足',
      params: {
        ParamAngleX: -10,
        ParamAngleY: -12,
        ParamAngleZ: -6,
        ParamArmR: 0.82,
        ParamEyeLOpen: 0.08,
        ParamEyeROpen: 0.08,
        ParamEyeLSmile: 1.0,
        ParamEyeRSmile: 1.0,
        ParamMouthOpenY: 0.08,
        ParamMouthForm: 0.85,
        ParamCheek: 0.55,
      },
    },
  ],
  license: 'Original user character artwork (non-commercial)',
  i18n: {
    'zh-CN': {
      name: 'Gemini 星辉猫娘 (坐下喝茶)',
      studioTitle: 'Gemini 喝茶时间 Studio',
      tagline: `NB3 坐姿喝茶 · ${partSpecs.length} 件`,
      featureHint: '坐于星空软垫优雅品茶：支持吹热茶、举杯抿茶、九轴3D转头、猫尾轻晃与一键站起切换',
      keywords: 'Gemini 喝茶 坐下 tea seated catgirl Live2D NB3',
    },
    'zh-TW': {
      name: 'Gemini 星輝貓娘 (坐下喝茶)',
      studioTitle: 'Gemini 喝茶時間 Studio',
      tagline: `NB3 坐姿喝茶 · ${partSpecs.length} 件`,
      featureHint: '坐於星空軟墊優雅品茶：支援吹熱茶、舉杯抿茶、九軸3D轉頭與一鍵站起切換',
      keywords: 'Gemini 喝茶 坐下 tea seated catgirl Live2D NB3',
    },
    en: {
      name: 'Gemini Starlit Catgirl (Tea Time)',
      studioTitle: 'Gemini Tea Time Studio',
      tagline: `NB3 Seated Tea · ${partSpecs.length} Parts`,
      featureHint: 'Cozy seated tea-drinking pose on a starry cushion with sip/blow tea expressions, 9-axis head & one-click stand-up transform',
      keywords: 'Gemini tea seated catgirl cushion Live2D NB3',
    },
    ja: {
      name: 'Gemini 星輝猫娘 (お茶タイム)',
      studioTitle: 'Gemini お茶タイム Studio',
      tagline: `NB3 お座りお茶 · ${partSpecs.length}パーツ`,
      featureHint: '星空クッションでお茶を楽しむ座りポーズ：お茶を吹く・飲む表情、9軸頭部、立ち姿切替に対応',
      keywords: 'Gemini お茶 座り 猫娘 Live2D NB3',
    },
    ko: {
      name: 'Gemini 별빛 고양이 소녀 (티타임)',
      studioTitle: 'Gemini 티타임 Studio',
      tagline: `NB3 앉아 차 마시기 · ${partSpecs.length}파츠`,
      featureHint: '별빛 쿠션에 앉아 차를 마시는 포즈: 차 불기/마시기 표정, 9축 머리 및 일어서기 전환 지원',
      keywords: 'Gemini 티타임 앉기 차 마시기 고양이 소녀 Live2D NB3',
    },
  },
};

const packMetaDir = path.join(REPO_ROOT, 'src', 'characters', PACK_ID);
fs.mkdirSync(packMetaDir, { recursive: true });
fs.writeFileSync(path.join(packMetaDir, 'pack.json'), JSON.stringify(packJson, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(TEA_DIR, 'anatomy.json'), JSON.stringify(anatomy, null, 2) + '\n', 'utf8');

// Side-by-side QA composite: original tea_master | 40-part restack
const restackNeutral = PNG.sync.read(fs.readFileSync(path.join(qaDir, 'restack_sanity.png')));
const comparePng = createEmpty(W * 2, H);
const bgFill = (p) => { for (let i = 0; i < p.data.length; i += 4) { p.data[i] = 242; p.data[i + 1] = 243; p.data[i + 2] = 248; p.data[i + 3] = 255; } };
bgFill(comparePng);
const leftH = createEmpty(W, H), rightH = createEmpty(W, H);
bgFill(leftH); bgFill(rightH);
compositeOver(leftH, teaMasterCanvas);
compositeOver(rightH, restackNeutral);
PNG.bitblt(leftH, comparePng, 0, 0, W, H, 0, 0);
PNG.bitblt(rightH, comparePng, 0, 0, W, H, W, 0);
fs.writeFileSync(path.join(qaDir, 'compare_neutral.png'), PNG.sync.write(comparePng));

// Mirror standalone pack into D:\AIDeskTuber\原画\00_Gemini\Live2D_Tea\pack
const mirrorDir = path.join(TEA_DIR, 'pack');
fs.rmSync(mirrorDir, { recursive: true, force: true });
fs.cpSync(targetDir, mirrorDir, { recursive: true });
fs.copyFileSync(path.join(packMetaDir, 'pack.json'), path.join(mirrorDir, 'pack.json'));

console.log(`SUCCESS! Packed ${partSpecs.length} native RGBA parts -> ${targetDir}`);
