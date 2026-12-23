#!/usr/bin/env node
/**
 * Gemini Starlit Catgirl (Front A-Pose) Live2D recipe:
 * Nano Banana 3 native RGBA 2K layers -> Schema-2 Live2D Studio pack (`gemini-front`).
 *
 * Usage:
 *   node scripts/recipes/gemini-front.recipe.mjs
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
const WORK_DIR = process.env.GEMINI_FRONT_DIR || 'D:/AIDeskTuber/原画/00_Gemini/Live2D';
const RAW_DIR = path.join(WORK_DIR, 'raw');
const TEA_RAW = path.join(process.env.GEMINI_TEA_DIR || 'D:/AIDeskTuber/原画/00_Gemini/Live2D_Tea', 'raw');
const PACK_ID = 'gemini-front';

const W = 1152;
const H = 1536;

// --- Premultiplied box/bilinear resampling helpers ---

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

/** Downsample full-canvas source (e.g. 1752x2336) onto target (W x H) with 2x2 premultiplied box supersampling. */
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
          r += sr * invN;
          g += sg * invN;
          b += sb * invN;
          a += sa * invN;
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

/** Place a square close-up crop (2048x2048) back onto the logical W x H canvas using exact crops.json box + optional dx/dy shift in logical px. */
function placeCropOnCanvas(cropPng, box, masterW, masterH, { shiftX = 0, shiftY = 0 } = {}) {
  const dst = createEmpty(W, H);
  const sxScale = W / masterW;
  const syScale = H / masterH;
  const dstX0 = box.x * sxScale + shiftX;
  const dstY0 = box.y * syScale + shiftY;
  const dstSizeX = box.size * sxScale;
  const dstSizeY = box.size * syScale;

  const ix0 = Math.max(0, Math.floor(dstX0));
  const iy0 = Math.max(0, Math.floor(dstY0));
  const ix1 = Math.min(W - 1, Math.ceil(dstX0 + dstSizeX));
  const iy1 = Math.min(H - 1, Math.ceil(dstY0 + dstSizeY));

  const taps = 4; // 4x4 box supersampling for ultra-crisp 2048->160-360px downscale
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
          r += sr * invN;
          g += sg * invN;
          b += sb * invN;
          a += sa * invN;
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
  return [left, right]; // [viewer's left = _R, viewer's right = _L]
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
        top.data[i] = png.data[i];
        top.data[i + 1] = png.data[i + 1];
        top.data[i + 2] = png.data[i + 2];
        top.data[i + 3] = a;
      }
      if (y >= splitY - overlap) {
        bot.data[i] = png.data[i];
        bot.data[i + 1] = png.data[i + 1];
        bot.data[i + 2] = png.data[i + 2];
        bot.data[i + 3] = a;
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

/**
 * Split an eye-lash image (single side, 2048x2048) into:
 *   main (largest connected component = thick upper eyelash arch)
 *   crease (smaller component sitting strictly above the main arch centroid)
 */
function splitCreaseAndLash(eyeSidePng) {
  const pw = eyeSidePng.width;
  const ph = eyeSidePng.height;
  const d = eyeSidePng.data;
  // Detect thick dark eyelash core (very dark & high opacity) so thin lighter crease tips never bridge into it
  const isDarkLash = (idx) => {
    const i = idx * 4;
    const a = d[i + 3];
    if (a < 110) return false;
    const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
    return lum < 92;
  };
  // Find largest connected component of dark lash core
  const coreLbl = new Int32Array(pw * ph);
  const q = new Int32Array(pw * ph);
  let nxt = 1, bestLbl = 0, bestCnt = 0;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const idx = y * pw + x;
      if (coreLbl[idx] || !isDarkLash(idx)) continue;
      const lbl = nxt++;
      let h = 0, t = 0;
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
  // Dilate main dark lash core by 10px to absorb its own anti-aliased reddish fringe, without crossing into the floating crease above
  const mainMask = new Uint8Array(pw * ph);
  let front = [];
  for (let i = 0; i < pw * ph; i++) {
    if (coreLbl[i] === bestLbl) { mainMask[i] = 1; front.push(i); }
  }
  for (let step = 0; step < 10; step++) {
    const next = [];
    for (const c of front) {
      const cx = c % pw, cy = (c - cx) / pw;
      for (const nb of [cx > 0 ? c - 1 : -1, cx + 1 < pw ? c + 1 : -1, cy > 0 ? c - pw : -1, cy + 1 < ph ? c + pw : -1]) {
        if (nb >= 0 && !mainMask[nb] && d[nb * 4 + 3] > 6) {
          mainMask[nb] = 1;
          next.push(nb);
        }
      }
    }
    front = next;
  }

  const lashOut = createEmpty(pw, ph);
  const creaseOut = createEmpty(pw, ph);
  for (let i = 0; i < pw * ph; i++) {
    const a = d[i * 4 + 3];
    if (a === 0) continue;
    const target = mainMask[i] ? lashOut : creaseOut;
    target.data[i * 4] = d[i * 4];
    target.data[i * 4 + 1] = d[i * 4 + 1];
    target.data[i * 4 + 2] = d[i * 4 + 2];
    target.data[i * 4 + 3] = a;
  }
  return [lashOut, creaseOut];
}

/**
 * Clean body_inner at 1752x2336:
 * 1) Trim disconnected bare upper-arm stubs (below shoulder-torso curve) so arm_R / arm_L never show duplicate stubs.
 * 2) Extend the neck smoothly upward (+70px into chin/head) using actual skin gradient at the collar top.
 */
function prepareBodyInner(rawBody) {
  const bw = rawBody.width;
  const bh = rawBody.height;
  const out = createEmpty(bw, bh);
  rawBody.data.copy(out.data);
  const d = out.data;

  // 1) Trim upper-arm stubs smoothly outside the shoulder-to-armpit curve:
  // Measured on 1752x2336:
  //   y=710: shoulder span [826..983]
  //   y=730: [757..1049] (outer edge of deltoid)
  //   y=780: arm starts separating around x=778 / x=1032
  //   y=850..990: torso is [795..1012], arm stubs are [676..768] & [1038..1128]
  for (let y = 735; y <= 1015; y++) {
    let leftCut, rightCut;
    if (y < 840) {
      const t = (y - 735) / (840 - 735);
      leftCut = 755 + t * (786 - 755);
      rightCut = 1052 - t * (1052 - 1020);
    } else {
      leftCut = 786;
      rightCut = 1020;
    }
    const feather = 6;
    for (let x = 650; x <= 1180; x++) {
      const i = (y * bw + x) * 4;
      const a = d[i + 3];
      if (a === 0) continue;
      if (x < leftCut) {
        const dist = leftCut - x;
        const keep = dist >= feather ? 0 : 1 - dist / feather;
        d[i + 3] = Math.round(a * keep);
      } else if (x > rightCut) {
        const dist = x - rightCut;
        const keep = dist >= feather ? 0 : 1 - dist / feather;
        d[i + 3] = Math.round(a * keep);
      }
    }
  }

  // 2) Extend the neck smoothly upward from y=664 up to y=580 (+84px in 2K = ~55px in 1152x1536, ~3.6% of H!)
  // Sample the skin row around y=656..668 across x=874..936 (skipping dark navy collar if any)
  const neckCenter = 905;
  const neckHalfW = 30;
  // Average warm anime skin color from bare collarbone/neck pixels in body_inner (y=715..735, x=835..870)
  let sr = 0, sg = 0, sb = 0, sc = 0;
  for (let y = 718; y <= 738; y++) {
    for (let x = 835; x <= 875; x++) {
      const i = (y * bw + x) * 4;
      if (d[i + 3] > 230 && d[i] > 220 && d[i + 1] > 180 && d[i + 2] > 170) {
        sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; sc++;
      }
    }
  }
  const skinR = sc ? sr / sc : 248;
  const skinG = sc ? sg / sc : 220;
  const skinB = sc ? sb / sc : 208;
  // Subtle warm neck shadow tone
  const shR = Math.round(skinR * 0.90);
  const shG = Math.round(skinG * 0.85);
  const shB = Math.round(skinB * 0.86);

  for (let y = 582; y <= 676; y++) {
    // Taper slightly at very top cap (y < 596) so it rounds smoothly inside head
    const capT = y < 596 ? Math.sqrt(Math.max(0, 1 - Math.pow((596 - y) / 14, 2))) : 1;
    const hw = neckHalfW * capT;
    const vertShade = y < 650 ? 0.45 : 0.45 * (676 - y) / 26; // soft under-chin shadow gradient
    for (let x = Math.floor(neckCenter - hw - 3); x <= Math.ceil(neckCenter + hw + 3); x++) {
      const dist = Math.abs(x - neckCenter);
      const edge = Math.max(0, Math.min(1, hw + 1.5 - dist));
      if (edge <= 0) continue;
      const i = (y * bw + x) * 4;
      // Only paint BEHIND existing opaque pixels (never overwrite the collar!)
      const existingA = d[i + 3] / 255;
      if (existingA >= 0.98) continue;
      // Subtle cylindrical edge shading + dark-brown anime outline on outer 2px
      const rim = dist > hw - 2.0 ? 1 : 0;
      const sideShade = Math.pow(dist / Math.max(1, hw), 2) * 0.35;
      const mix = Math.min(1, vertShade + sideShade);
      let cr = Math.round(skinR * (1 - mix) + shR * mix);
      let cg = Math.round(skinG * (1 - mix) + shG * mix);
      let cb = Math.round(skinB * (1 - mix) + shB * mix);
      if (rim) {
        cr = Math.round(cr * 0.58);
        cg = Math.round(cg * 0.48);
        cb = Math.round(cb * 0.52);
      }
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

/**
 * Extract the two long hanging star-pendant waist ribbons cleanly from raw/arms.png
 * (everything in raw/arms.png NOT belonging to raw/arms_clean.png, plus a smooth tucked
 * upper continuation behind the sleeves/coat tails from raw/skirt_ribbons.png).
 */
/**
 * Build true 3D spherical 9-axis (3x3 ParamAngleX x ParamAngleY) cubic Bézier warp deformers
 * so the skull dome, cat ears, twin hair buns, star ornament, bangs, side locks, and ahoge
 * exhibit authentic 3D spherical volume and perspective foreshortening (additive over SkullSurface
 * at parallaxScale = 0.78 so the calibrated 3/4 face & eye projection stays intact).
 */
function buildSphericalHead9Axis({
  headCx,
  headCy,
  partBoundsMap,
}) {
  const POSES = [
    ['center', 0, 0],
    ['left', -1, 0],
    ['right', 1, 0],
    ['up', 0, 1],
    ['down', 0, -1],
    ['upLeft', -1, 1],
    ['upRight', 1, 1],
    ['downLeft', -1, -1],
    ['downRight', 1, -1],
  ];

  // Spherical rigid rotation projection at (x, y) given local depth z (z > 0 = front, z < 0 = back)
  // yawNorm in [-1, 1] (-1 = look viewer's left), pitchNorm in [-1, 1] (-1 = look down, +1 = look up)
  function projectSphere(x, y, z, yawNorm, pitchNorm, {
    yawRadMax = 0.56,
    pitchRadMax = 0.46,
    persp = 0.00085,
  } = {}) {
    const x0 = x - headCx;
    const y0 = y - headCy;
    const z0 = z;

    // 1) Pitch around horizontal X axis (y downward, z toward viewer):
    // looking down (pitchNorm < 0) moves front (z>0) DOWN (+y) and top (y<0) FORWARD (+z)
    const p = pitchNorm * pitchRadMax;
    const cp = Math.cos(p), sp = Math.sin(p);
    const y1 = y0 * cp - z0 * sp;
    const z1 = y0 * sp + z0 * cp;
    const x1 = x0;

    // 2) Yaw around vertical Y axis:
    // looking left (yawNorm < 0) moves front (z>0) LEFT (-x) and back (z<0) RIGHT (+x)
    const ya = yawNorm * yawRadMax;
    const cy = Math.cos(ya), sy = Math.sin(ya);
    const x2 = x1 * cy + z1 * sy;
    const z2 = -x1 * sy + z1 * cy;
    const y2 = y1;

    // 3) Subtle perspective scaling so near side expands slightly and far side foreshortens cleanly
    const scale = 1 / Math.max(0.72, 1 - z2 * persp);
    return [x2 * scale - x0, y2 * scale - y0];
  }

  function makeWarpDeformer(id, name, parts, bounds, evalPointDelta) {
    const def = { id, name, parts, bounds };
    for (const [poseKey, yawN, pitchN] of POSES) {
      const dx = [];
      const dy = [];
      for (let row = 0; row < 4; row++) {
        const v = row / 3;
        const py = bounds.y + v * bounds.h;
        for (let col = 0; col < 4; col++) {
          const u = col / 3;
          const px = bounds.x + u * bounds.w;
          const [ddx, ddy] = yawN === 0 && pitchN === 0 ? [0, 0] : evalPointDelta(px, py, u, v, yawN, pitchN);
          dx.push(Number(ddx.toFixed(2)));
          dy.push(Number(ddy.toFixed(2)));
        }
      }
      def[poseKey] = { dx, dy };
    }
    return def;
  }

  const expandBounds = (b, pad = 6) => ({
    x: b.x - pad,
    y: b.y - pad,
    w: b.w + pad * 2,
    h: b.h + pad * 2,
  });

  const deformers = [];

  // 1) Cat ears (head_fin_R = viewer's left, head_fin_L = viewer's right):
  // Keep the ear ROOT (v = 1) firmly planted onto the hair crown so it NEVER detaches or reveals a gap,
  // while the ear BODY & TIP (tipFactor = 1 - v) rotate, tilt, and foreshorten cleanly in 3D spherical perspective!
  for (const [partId, label, sideSign] of [
    ['head_fin_R', 'Right Cat Ear 3D', -1],
    ['head_fin_L', 'Left Cat Ear 3D', 1],
  ]) {
    const b = expandBounds(partBoundsMap.get(partId), 6);
    deformers.push(
      makeWarpDeformer(`def_${partId}`, label, [partId], b, (px, py, u, v, yawN, pitchN) => {
        // v=0 is ear tip, v=1 is ear root tucked deeply into skull crown; outer edge is u=0 (R) or u=1 (L)
        const tipFactor = 1 - v;
        const outerFactor = sideSign < 0 ? 1 - u : u;
        // Depth: root sits slightly behind bangs (z ≈ -10), tip extends slightly back/out (z ≈ -30)
        const z = -10 - tipFactor * 20 - outerFactor * 8;
        const [sx, sy] = projectSphere(px, py, z, yawN, pitchN, { yawRadMax: 0.42, pitchRadMax: 0.34, persp: 0.0008 });

        // isFar = true when turning TOWARD this ear's side (this ear becomes the far ear behind the dome)
        const isFar = yawN * sideSign > 0;
        const turnMag = Math.abs(yawN);
        let extraX = 0;
        let extraY = 0;
        if (isFar) {
          // Far ear: slides slightly inward at root (staying embedded in crown), tip tilts inward & foreshortens narrower
          extraX = -sideSign * turnMag * (5 + outerFactor * 14 + tipFactor * 12);
          extraY = -turnMag * (2 + tipFactor * 8) + (pitchN < 0 ? Math.abs(pitchN) * (6 - tipFactor * 10) : Math.abs(pitchN) * 6);
        } else {
          // Near ear: root stays tightly anchored inside the crown hair behind bangs/clip (+6px downward seating on pitch-down!),
          // while the upper ear & tip sweep outward-sideways into a natural 3/4 ear silhouette!
          extraX = sideSign * turnMag * (4 + outerFactor * 10 + tipFactor * 14);
          extraY = turnMag * (5 + outerFactor * 7) + (pitchN < 0 ? Math.abs(pitchN) * (10 - tipFactor * 8) : Math.abs(pitchN) * 10);
        }
        // Subtle pitch seating: at root (v=1), follow crown DOWN when pitching down so ear root NEVER floats above bangs!
        const rootSeatY = pitchN < 0 ? Math.abs(pitchN) * (1 - tipFactor) * 10 : Math.abs(pitchN) * 6;
        return [sx * 0.48 + extraX, sy * 0.40 + extraY + rootSeatY];
      })
    );
  }

  // 2) Back hair dome & twin side buns (back_hair):
  // Smooth C-infinity Gaussian decay from skull/buns down to hair tips (ZERO step discontinuities or kinks!).
  {
    const b = expandBounds(partBoundsMap.get('back_hair'), 8);
    deformers.push(
      makeWarpDeformer('def_back_hair_dome', 'Back Hair 3D Dome', ['back_hair'], b, (px, py, _u, _v, yawN, pitchN) => {
        // Gentle C-infinity rolloff starting at crown (headCy - 30) with wide 380px sigma so no row ever pinches
        const dyFromCrown = Math.max(0, py - (headCy - 30));
        const t = dyFromCrown / 380;
        const headWeight = Math.exp(-t * t * 1.35);
        // Smooth radial depth across skull width (z ≈ -58 at center, -44 at outer locks)
        const radial = Math.min(1, Math.abs(px - headCx) / 180);
        const z = -58 + radial * 14;
        const [sx, sy] = projectSphere(px, py, z, yawN, pitchN, { yawRadMax: 0.36, pitchRadMax: 0.28, persp: 0.00035 });
        // Continuous counter-parallax shift of rear skull dome & twin buns opposite face turn
        const counterX = -yawN * 14 * headWeight;
        const domeY = -pitchN * 10 * headWeight;
        return [(sx * 0.45 + counterX) * headWeight, (sy * 0.35 + domeY) * headWeight];
      })
    );
  }

  // 3) Front bangs & crown hair (hair_bangs):
  // Under `hairModel: "keyform"`, the engine already applies strong forward bangs lead (BANGS_LEAD_X/Y).
  // Here we gently counter-balance excessive lower-fringe drift so the far eye stays 100% clear at ±30°/±30°
  // and tuck the far outer edge inward to hug the spherical 3/4 skull silhouette cleanly!
  {
    const b = expandBounds(partBoundsMap.get('hair_bangs'), 6);
    deformers.push(
      makeWarpDeformer('def_hair_bangs_dome', 'Bangs 3D Dome', ['hair_bangs'], b, (_px, _py, u, v, yawN, pitchN) => {
        const turnMag = Math.abs(yawN);
        // Far side of bangs (u near 0 when turning left yawN<0; u near 1 when turning right yawN>0)
        const farU = yawN < 0 ? 1 - u : u;
        const fringeV = Math.max(0, (v - 0.25) / 0.75); // 0 at crown, 1 at bang tips
        // Counter-pull excess horizontal over-shift on lower bangs + tuck far outer temple inward around skull
        const counterX = -yawN * (10 * fringeV + 12 * farU * farU);
        // On pitch-down (pitchN < 0), gently lift bang tips back up slightly so bangs never drop over the far eye
        const liftY = pitchN < 0 ? -Math.abs(pitchN) * (4 + 9 * fringeV + 4 * farU * turnMag) : pitchN * (3 * fringeV);
        return [counterX, liftY];
      })
    );
  }

  // 4) Side framing hair locks (hair_side_R & hair_side_L):
  // Counter-balance keyform's inward far-side drift so the far side lock stays cleanly framing
  // the OUTER cheek & shoulder contour (matching the natural 3/4 silhouette, never crossing the far eye or collarbone!)
  for (const [partId, label, sideSign] of [
    ['hair_side_R', 'Right Side Hair 3D', -1],
    ['hair_side_L', 'Left Side Hair 3D', 1],
  ]) {
    const b = expandBounds(partBoundsMap.get(partId), 6);
    deformers.push(
      makeWarpDeformer(`def_${partId}`, label, [partId], b, (_px, _py, _u, v, yawN, pitchN) => {
        // Tuck top root (v <= 0.15) firmly INWARD underneath hair_bangs so the soft root fade NEVER floats out,
        // while curving the cheek & shoulder strand (v = 0.35..1.0) smoothly outward along the cheek rim!
        const isFar = yawN * sideSign > 0;
        const turnMag = Math.abs(yawN);
        let wrapX = 0;
        if (isFar) {
          // v=0: +8px inward under bangs; v=0.33: -6px; v=0.67: -16px; v=1.0: -14px (smooth continuous curve!)
          const rootTuck = Math.pow(Math.max(0, 1 - v / 0.36), 1.6);
          const cheekOut = Math.pow(Math.min(1, Math.max(0, (v - 0.18) / 0.45)), 1.3) * (1 - Math.max(0, v - 0.65) * 0.3);
          wrapX = -sideSign * turnMag * 8 * rootTuck + sideSign * turnMag * 18 * cheekOut;
        } else {
          const lowerW = Math.pow(Math.min(1, v / 0.4), 1.2);
          wrapX = sideSign * turnMag * 5 * lowerW;
        }
        const wrapY = pitchN < 0 ? -Math.abs(pitchN) * 2 * Math.min(1, v / 0.4) : 0;
        return [wrapX, wrapY];
      })
    );
  }

  // 5) Ahoge on top crown (ahoge): rides the top of the 3D skull dome cleanly
  {
    const b = expandBounds(partBoundsMap.get('ahoge'), 6);
    deformers.push(
      makeWarpDeformer('def_ahoge_crown', 'Ahoge 3D Crown', ['ahoge'], b, (px, py, _u, _v, yawN, pitchN) => {
        const z = -10;
        const [sx, sy] = projectSphere(px, py, z, yawN, pitchN, { yawRadMax: 0.34, pitchRadMax: 0.30, persp: 0.0005 });
        return [sx * 0.35, sy * 0.35];
      })
    );
  }

  // 6) Star hair ornament (headdress_main): proud temple 3D projection (pendant_R & pendant_L ride via declarative pendulum grips!)
  {
    const b = expandBounds(partBoundsMap.get('headdress_main'), 6);
    deformers.push(
      makeWarpDeformer('def_headdress_star', 'Star Ornament 3D', ['headdress_main'], b, (px, py, _u, _v, yawN, pitchN) => {
        const z = 20;
        const [sx, sy] = projectSphere(px, py, z, yawN, pitchN, { yawRadMax: 0.28, pitchRadMax: 0.24, persp: 0.0006 });
        return [sx * 0.28, sy * 0.25];
      })
    );
  }

  return {
    version: 1,
    parallaxScale: 0.78,
    deformers,
  };
}

/** Paint a crisp iridescent 4-pointed Gemini star sparkle overlay centered on each eye iris (for Starry Eyes expression). */
function createStarryEyeOverlay(centerX, centerY, radius, isPinkSide) {
  const png = createEmpty(W, H);
  const rOut = radius;
  const rIn = radius * 0.28;
  const x0 = Math.max(0, Math.floor(centerX - rOut - 4));
  const y0 = Math.max(0, Math.floor(centerY - rOut - 4));
  const x1 = Math.min(W - 1, Math.ceil(centerX + rOut + 4));
  const y1 = Math.min(H - 1, Math.ceil(centerY + rOut + 4));

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - centerX;
      const dy = y - centerY;
      // 4-pointed diamond-star implicit function: |dx|^0.62 + |dy|^0.62
      const ax = Math.abs(dx) / rOut;
      const ay = Math.abs(dy) / rOut;
      const starDist = Math.pow(ax, 0.58) + Math.pow(ay, 0.58);
      const glowDist = Math.hypot(dx, dy) / (rOut * 0.85);

      let alpha = 0;
      let r = 255, g = 255, b = 255;
      if (starDist <= 1.0) {
        alpha = Math.min(1, (1.0 - starDist) * 4.5);
        // Core pure white, tips iridescent cyan/lavender/gold
        const tipMix = Math.min(1, starDist * 1.1);
        if (isPinkSide) {
          r = Math.round(255 * (1 - tipMix * 0.05));
          g = Math.round(255 * (1 - tipMix * 0.25));
          b = Math.round(255 * (1 - tipMix * 0.02));
        } else {
          r = 255;
          g = Math.round(255 * (1 - tipMix * 0.08));
          b = Math.round(255 * (1 - tipMix * 0.35));
        }
      } else if (glowDist < 1.0) {
        alpha = Math.pow(1.0 - glowDist, 2.2) * 0.45;
        r = 255;
        g = isPinkSide ? 225 : 245;
        b = isPinkSide ? 255 : 200;
      }
      if (alpha > 0.01) {
        const i = (y * W + x) * 4;
        png.data[i] = r;
        png.data[i + 1] = g;
        png.data[i + 2] = b;
        png.data[i + 3] = Math.min(255, Math.round(alpha * 255));
      }
    }
  }
  return png;
}

/** Paint delicate secondary lower-iris sparkle highlight (matches langcore's dual-layer jelly eye parallax). */
function createSubHighlightOverlay(centerX, centerY, radius, isPinkSide) {
  const png = createEmpty(W, H);
  const cx = centerX + (isPinkSide ? radius * 0.34 : -radius * 0.34);
  const cy = centerY + radius * 0.46;
  const rx = Math.max(2.2, radius * 0.36);
  const ry = Math.max(1.8, radius * 0.24);
  const x0 = Math.max(0, Math.floor(cx - rx - 3));
  const y0 = Math.max(0, Math.floor(cy - ry - 3));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 3));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + 3));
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

/** Paint soft anime cheek blush ovals + subtle diagonal blush hatches driven live by ParamCheek. */
function createCheekBlushOverlay(eyeRx, eyeRy, eyeLx, eyeLy, faceScale = 1) {
  const png = createEmpty(W, H);
  const cheeks = [
    [eyeRx - 5 * faceScale, eyeRy + 21 * faceScale],
    [eyeLx + 5 * faceScale, eyeLy + 21 * faceScale],
  ];
  const rx = 20 * faceScale;
  const ry = 10.5 * faceScale;
  for (const [cx, cy] of cheeks) {
    const x0 = Math.max(0, Math.floor(cx - rx - 4));
    const y0 = Math.max(0, Math.floor(cy - ry - 4));
    const x1 = Math.min(W - 1, Math.ceil(cx + rx + 4));
    const y1 = Math.min(H - 1, Math.ceil(cy + ry + 4));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const r2 = dx * dx + dy * dy;
        if (r2 >= 1) continue;
        let alpha = Math.pow(1 - r2, 1.8) * 0.62;
        // Subtle anime diagonal blush lines inside the oval core
        if (r2 < 0.42) {
          const lx = (x - cx) / faceScale;
          const ly = (y - cy) / faceScale;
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
        png.data[i] = 248;
        png.data[i + 1] = 128;
        png.data[i + 2] = 152;
        png.data[i + 3] = Math.max(png.data[i + 3], aByte);
      }
    }
  }
  return png;
}

/** Composite helper for QA renders (supports optional stencil mask). */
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
  const size = 512;
  const cropW = 410;
  const x0 = Math.round(eyeMidX - cropW / 2);
  const y0 = Math.round(eyeMidY - cropW * 0.44);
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

const REQUIRED_RAW = [
  'back_hair.png',
  'cat_tail.png',
  'body_inner.png',
  'skirt_pleated.png',
  'coat_tails.png',
  'waist_ribbons_full.png',
  'arms_clean.png',
  'hair_side.png',
  'hair_bangs.png',
  'hair_clip.png',
  'face_base.png',
  'brows.png',
  'neck_shadow.png',
  'head_ears_crop.png',
  'eyes_sclera.png',
  'eyes_iris.png',
  'eyes_highlights.png',
  'eyes_lashes_upper.png',
  'eyes_lashes_lower.png',
  'eyes_closed.png',
  'nose_mouth_closed.png',
  'mouth_pout.png',
  'mouth_cavity.png',
  'mouth_teeth.png',
  'mouth_tongue.png',
  'mouth_lip_open.png',
];

assertSourcesExist(RAW_DIR, REQUIRED_RAW);
const crops = JSON.parse(fs.readFileSync(path.join(WORK_DIR, 'crops.json'), 'utf8'));
const [MW, MH] = crops.masterSize;
const { headBox, eyesBox } = crops;

console.log('Loading and validating 27 native-alpha NB3 source sheets...');
const loadNative = (file, expW, expH) =>
  extractLayerAlpha(loadRequiredPng(RAW_DIR, file, expW, expH), { mode: 'native', label: file });

const masterRaw = extractLayerAlpha(loadRequiredPng(WORK_DIR, 'master_front.png', MW, MH), {
  mode: 'native',
  label: 'master_front.png',
});
const masterCanvas = resampleFullCanvas(masterRaw);

// Full-body 3:4 sheets (1752x2336)
const rawBackHair = loadNative('back_hair.png', MW, MH);
const rawCatTail = loadNative('cat_tail.png', MW, MH);
const rawBodyInner = loadNative('body_inner.png', MW, MH);
const rawSkirtPleated = loadNative('skirt_pleated.png', MW, MH);
const rawCoatTails = loadNative('coat_tails.png', MW, MH);
const rawWaistRibbonsFull = loadNative('waist_ribbons_full.png', MW, MH);
const rawArmsClean = loadNative('arms_clean.png', MW, MH);
const rawHairSide = loadNative('hair_side.png', MW, MH);
const rawHairBangs = loadNative('hair_bangs.png', MW, MH);
const rawHairClip = loadNative('hair_clip.png', MW, MH);

// Head-crop 1:1 sheets (2048x2048)
const rawFaceBase = loadNative('face_base.png', 2048, 2048);
const rawBrows = loadNative('brows.png', 2048, 2048);
const rawNeckShadow = loadNative('neck_shadow.png', 2048, 2048);
const rawHeadEars = loadNative('head_ears_crop.png', 2048, 2048);

// Eyes-crop 1:1 sheets (2048x2048)
const rawEyesSclera = loadNative('eyes_sclera.png', 2048, 2048);
const rawEyesIris = loadNative('eyes_iris.png', 2048, 2048);
const rawEyesHighlights = loadNative('eyes_highlights.png', 2048, 2048);
const rawEyesLashesUpper = loadNative('eyes_lashes_upper.png', 2048, 2048);
const rawEyesLashesLower = loadNative('eyes_lashes_lower.png', 2048, 2048);
const rawEyesClosed = loadNative('eyes_closed.png', 2048, 2048);
const rawNoseMouthClosed = loadNative('nose_mouth_closed.png', 2048, 2048);
const rawMouthPout = loadNative('mouth_pout.png', 2048, 2048);
const rawMouthCavity = loadNative('mouth_cavity.png', 2048, 2048);
const rawMouthTeeth = loadNative('mouth_teeth.png', 2048, 2048);
const rawMouthTongue = loadNative('mouth_tongue.png', 2048, 2048);
const rawMouthLipOpen = loadNative('mouth_lip_open.png', 2048, 2048);

// --- Clean & separate parts onto canonical 1152x1536 canvas ---
const midX2K = Math.round(MW / 2);

const back_hair = resampleFullCanvas(rawBackHair);
const cat_tail = resampleFullCanvas(rawCatTail);

const bodyPrepared2K = prepareBodyInner(rawBodyInner);
const body_inner = resampleFullCanvas(bodyPrepared2K);

function keepLargestComponent(png, alphaThr = 12) {
  const pw = png.width, ph = png.height, d = png.data;
  const labels = new Int32Array(pw * ph), q = new Int32Array(pw * ph);
  let nxt = 1, bestLbl = 0, bestCnt = 0;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const idx = y * pw + x;
      if (labels[idx] || d[idx * 4 + 3] < alphaThr) continue;
      const lbl = nxt++; let h = 0, t = 0;
      q[t++] = idx; labels[idx] = lbl;
      while (h < t) {
        const c = q[h++], cx = c % pw, cy = (c - cx) / pw;
        for (const nb of [cx > 0 ? c - 1 : -1, cx + 1 < pw ? c + 1 : -1, cy > 0 ? c - pw : -1, cy + 1 < ph ? c + pw : -1]) {
          if (nb >= 0 && !labels[nb] && d[nb * 4 + 3] >= alphaThr) { labels[nb] = lbl; q[t++] = nb; }
        }
      }
      if (t > bestCnt) { bestCnt = t; bestLbl = lbl; }
    }
  }
  const out = createEmpty(pw, ph);
  for (let i = 0; i < pw * ph; i++) {
    if (labels[i] === bestLbl) {
      out.data[i * 4] = d[i * 4];
      out.data[i * 4 + 1] = d[i * 4 + 1];
      out.data[i * 4 + 2] = d[i * 4 + 2];
      out.data[i * 4 + 3] = d[i * 4 + 3];
    }
  }
  return out;
}

const [ribbon_R_raw2K, ribbon_L_raw2K] = splitHorizontal(rawWaistRibbonsFull, midX2K);
const ribbon_R = resampleFullCanvas(keepLargestComponent(ribbon_R_raw2K));
const ribbon_L = resampleFullCanvas(keepLargestComponent(ribbon_L_raw2K));

const [arm_R_2K, arm_L_2K] = splitHorizontal(rawArmsClean, midX2K);
const arm_R = resampleFullCanvas(arm_R_2K);
const arm_L = resampleFullCanvas(arm_L_2K);

/**
 * Build an optional swap-in right arm holding the starry teacup (`arm_R_tea`, hidden by default)
 * by scaling `Live2D_Tea/raw/arm_R.png` cleanly onto the standing right shoulder joint, tucking
 * a small skin bridge behind the bare right shoulder, and adding wispy warm rising tea steam.
 */
function buildStandingTeaArm(teaArm2K, bodyPng, targetPivot) {
  const teaArmCanvas = resampleFullCanvas(teaArm2K);
  const tb = alphaBounds(teaArmCanvas, 12);
  const srcPivotX = tb.maxX - 24;
  const srcPivotY = tb.minY + 40;
  const scale = 0.72;
  // Align arm_R_tea's outer upper-arm contour directly onto body_inner's bare right shoulder (x=495 at y=486)
  const dstPivotX = targetPivot[0] + 10;
  const dstPivotY = targetPivot[1] - 4;

  const out = createEmpty(W, H);
  for (let y = 0; y < H; y++) {
    const sy = (y - dstPivotY) / scale + srcPivotY;
    if (sy < 0 || sy >= H - 1) continue;
    for (let x = 0; x < W; x++) {
      const sx = (x - dstPivotX) / scale + srcPivotX;
      if (sx < 0 || sx >= W - 1) continue;
      const [r, g, b, a] = samplePremul(teaArmCanvas, sx, sy);
      if (a > 0.015) {
        const i = (y * W + x) * 4;
        out.data[i] = Math.min(255, Math.round(r / a));
        out.data[i + 1] = Math.min(255, Math.round(g / a));
        out.data[i + 2] = Math.min(255, Math.round(b / a));
        out.data[i + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }

  // Trace body_inner's exact top shoulder silhouette (x >= 499) so arm_R_tea NEVER pokes above
  // body_inner's bare shoulder top, while keeping the outer shoulder corner (x=493..498, y>=483) 100% intact!
  for (let x = 494; x <= 555; x++) {
    let bodyTopY = -1;
    for (let y = 450; y <= 530; y++) {
      if (bodyPng.data[(y * W + x) * 4 + 3] >= 180) {
        bodyTopY = y;
        break;
      }
    }
    if (bodyTopY < 0) continue;
    const clearY = x < 499 ? Math.min(bodyTopY, 483) : bodyTopY + 2;
    for (let y = 440; y < clearY; y++) {
      const i = (y * W + x) * 4;
      out.data[i] = 0; out.data[i + 1] = 0; out.data[i + 2] = 0; out.data[i + 3] = 0;
    }
  }

  return out;
}

/**
 * Paint a luminous, anime-styled rising hot-tea steam plume (`tea_steam`, role: `prop_float`)
 * anchored directly to the hot tea surface so it continuously rises, curls, and sways in real time.
 */
function createHotTeaSteamLayer(cupX, cupY, scale = 1.0) {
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

  // 1) Soft warm golden-cream mist hugging the hot tea surface (also ensures grip point [cupX, cupY] is inside bounds)
  const mistRx = 24 * scale;
  const mistRy = 8.5 * scale;
  for (let y = Math.floor(cupY - mistRy - 2); y <= Math.ceil(cupY + mistRy * 0.6); y++) {
    for (let x = Math.floor(cupX - mistRx - 2); x <= Math.ceil(cupX + mistRx + 2); x++) {
      const d = Math.hypot((x - cupX) / mistRx, (y - (cupY - 1 * scale)) / mistRy);
      if (d >= 1) continue;
      const sa = Math.pow(1 - d * d, 2.0) * 0.56;
      blendPixel(x, y, 255, 240, 214, sa);
    }
  }

  // 2) Three graceful anime S-curve curling steam ribbons (warm peach-amber outer halo + bright cream-white inner core)
  const wisps = [
    { ox: -13 * scale, oy: 0, h: 68 * scale, amp: 8.5 * scale, freq: 0.105 / scale, phase: 0.5, wBase: 3.4 * scale, wTip: 7.5 * scale, maxA: 0.72 },
    { ox: 1 * scale, oy: -2 * scale, h: 86 * scale, amp: 10.5 * scale, freq: 0.088 / scale, phase: 2.3, wBase: 4.2 * scale, wTip: 9.2 * scale, maxA: 0.82 },
    { ox: 14 * scale, oy: 1 * scale, h: 60 * scale, amp: 7.2 * scale, freq: 0.118 / scale, phase: 4.1, wBase: 3.0 * scale, wTip: 6.8 * scale, maxA: 0.66 },
  ];
  for (const w of wisps) {
    for (let dy = 0; dy <= w.h; dy += 0.5) {
      const t = dy / w.h;
      const y = Math.round(cupY + w.oy - dy);
      // Smooth envelope: rises clearly from rim, peaks in lower-mid curl, tapers delicately to a wispy tip
      const env = Math.pow(Math.sin(t * Math.PI), 0.82) * (1 - 0.18 * t);
      const cx = cupX + w.ox + Math.sin(dy * w.freq + w.phase) * w.amp * (0.28 + 0.72 * t) - t * 4 * scale;
      const rHalo = w.wBase + (w.wTip - w.wBase) * Math.pow(t, 0.85);
      const rCore = rHalo * 0.46;
      for (let x = Math.floor(cx - rHalo - 2); x <= Math.ceil(cx + rHalo + 2); x++) {
        const dist = Math.abs(x - cx);
        if (dist >= rHalo) continue;
        // Soft warm peach-gold halo (reads cleanly against both light and dark backgrounds!)
        const uHalo = dist / rHalo;
        const aHalo = Math.pow(1 - uHalo * uHalo, 2.2) * env * w.maxA * 0.52;
        blendPixel(x, y, 255, 224, 186, aHalo);
        // Luminous warm-white inner steam ribbon
        if (dist < rCore) {
          const uCore = dist / rCore;
          const aCore = Math.pow(1 - uCore * uCore, 1.8) * env * w.maxA * 0.78;
          blendPixel(x, y, 255, 253, 248, aCore);
        }
      }
    }
  }

  // 3) Subtle rising warm vapor puffs near the top curl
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

const armRInitB = alphaBounds(arm_R, 12);
const armLInitB = alphaBounds(arm_L, 12);
const arm_R_tea = buildStandingTeaArm(
  extractLayerAlpha(loadRequiredPng(TEA_RAW, 'arm_R.png', MW, MH), { mode: 'native', label: 'tea/arm_R.png' }),
  body_inner,
  [armRInitB.maxX - 20, armRInitB.minY + 26]
);
const teaSteamHook = [447, 476];
const tea_steam = createHotTeaSteamLayer(teaSteamHook[0], teaSteamHook[1], 1.0);

/**
 * Place a bespoke isolated swap-in arm PNG (864x1152 native RGBA) onto the standing shoulder joint,
 * trimming any pixels that poke above body_inner's bare shoulder top for a seamless join.
 */
function buildBespokeSwapArm(srcPng, bodyPng, { srcPivot, dstPivot, scale, side }) {
  const out = createEmpty(W, H);
  const sw = srcPng.width;
  const sh = srcPng.height;
  for (let y = 0; y < H; y++) {
    const sy = (y - dstPivot[1]) / scale + srcPivot[1];
    if (sy < 0 || sy >= sh - 1) continue;
    for (let x = 0; x < W; x++) {
      const sx = (x - dstPivot[0]) / scale + srcPivot[0];
      if (sx < 0 || sx >= sw - 1) continue;
      const [r, g, b, a] = samplePremul(srcPng, sx, sy);
      if (a > 0.015) {
        const i = (y * W + x) * 4;
        out.data[i] = Math.min(255, Math.round(r / a));
        out.data[i + 1] = Math.min(255, Math.round(g / a));
        out.data[i + 2] = Math.min(255, Math.round(b / a));
        out.data[i + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  // Trim any upper-shoulder edge that pokes above body_inner's top shoulder silhouette
  const xStart = side === 'R' ? 494 : 635;
  const xEnd = side === 'R' ? 555 : 696;
  for (let x = xStart; x <= xEnd; x++) {
    let bodyTopY = -1;
    for (let y = 450; y <= 530; y++) {
      if (bodyPng.data[(y * W + x) * 4 + 3] >= 180) {
        bodyTopY = y;
        break;
      }
    }
    if (bodyTopY < 0) continue;
    const clearY = bodyTopY + 2;
    for (let y = 440; y < clearY; y++) {
      const i = (y * W + x) * 4;
      out.data[i] = 0; out.data[i + 1] = 0; out.data[i + 2] = 0; out.data[i + 3] = 0;
    }
  }
  return out;
}

const arm_R_think = resampleFullCanvas(
  extractLayerAlpha(
    loadRequiredPng(RAW_DIR, 'arm_R_think_nb3_clean.png', MW, MH),
    { mode: 'native', label: 'arm_R_think_nb3_clean.png' }
  )
);

const arm_L_read = resampleFullCanvas(
  extractLayerAlpha(
    loadRequiredPng(RAW_DIR, 'arm_L_read_nb3.png', MW, MH),
    { mode: 'native', label: 'arm_L_read_nb3.png' }
  )
);

// Clear the tiny horizontal waist bridge across the bare midriff (x=820..985, y<1045) in rawCoatTails
const coatTailsClean2K = maskByPredicate(rawCoatTails, (x, y) => (y < 1045 && x > 820 && x < 985 ? 0 : 1));
const skirt_ribbons = resampleFullCanvas(coatTailsClean2K);
const skirt_pleated = resampleFullCanvas(rawSkirtPleated);

const [hair_side_R_2K, hair_side_L_2K] = splitHorizontal(rawHairSide, midX2K);
const hair_side_R = resampleFullCanvas(hair_side_R_2K);
const hair_side_L = resampleFullCanvas(hair_side_L_2K);

// Keep arm_R_think as one unbroken front part while letting hair_side_R drape naturally over her bare shoulder
for (let y = 468; y <= 542; y++) {
  for (let x = 495; x <= 546; x++) {
    const i = (y * W + x) * 4;
    const aa = arm_R_think.data[i + 3];
    if (aa === 0) continue;
    const ha = hair_side_R.data[i + 3] / 255;
    if (ha <= 0.05) continue;
    const rr = arm_R_think.data[i], gg = arm_R_think.data[i + 1], bb = arm_R_think.data[i + 2];
    if (rr > 175 && gg > 125 && bb > 115 && rr - bb > 12) {
      arm_R_think.data[i + 3] = Math.round(aa * (1 - ha));
    }
  }
}

const [ahoge_2K, hair_bangs_2K] = splitVertical(rawHairBangs, 358, 4);
const ahoge = resampleFullCanvas(ahoge_2K);
const hair_bangs = resampleFullCanvas(hair_bangs_2K);

// Split rawHairClip into 3 independent pieces (like langcore's fine decomposition):
// - headdress_main: main star clip + small accent star + draped gold U-chain (x >= 600, y <= 377)
// - pendant_L: dangling vertical gold chain + bottom star charm (x >= 600, y >= 377), gripped as a real pendulum
// - pendant_R: left-side dangling star earring/hair charm (x < 600), swinging independently
const headdressFull = resampleFullCanvas(rawHairClip);
const pendant_R = maskByPredicate(headdressFull, (x) => (x < 600 ? 1 : 0));
const headdress_main = maskByPredicate(headdressFull, (x, y) => (x >= 600 && y <= 378 ? 1 : 0));
const pendant_L = maskByPredicate(headdressFull, (x, y) => (x >= 600 && y >= 376 ? 1 : 0));

// Head-crop parts
const face_base = placeCropOnCanvas(rawFaceBase, headBox, MW, MH);

/**
 * Synthesize a full jaw-contour dynamic multiply neck shadow directly from `face_base`
 * (matching langcore's 42x26 jaw shadow architecture): spans the ENTIRE lower jawline width
 * so ±30° yaw turns NEVER expose a vertical cutoff edge, and uses pure multiply tint so it
 * never brightens skin outlines or dark fabrics.
 */
function createJawNeckShadow(faceBasePng, { dropY = 11, padX = 4, topOffset = 58 }) {
  const pw = faceBasePng.width, ph = faceBasePng.height, fd = faceBasePng.data;
  const fb = alphaBounds(faceBasePng, 24);
  if (!fb) throw new Error('Empty face_base while creating jaw neck shadow');

  // Compute lowest opaque Y (jawline silhouette) for each column X of face_base
  const jawBot = new Float32Array(pw).fill(-1);
  for (let x = fb.minX; x <= fb.maxX; x++) {
    for (let y = fb.maxY; y >= fb.minY; y--) {
      if (fd[(y * pw + x) * 4 + 3] >= 120) {
        jawBot[x] = y;
        break;
      }
    }
  }
  // Lightly smooth & expand horizontally by ±padX so wide yaw turns stay completely covered
  const expandedBot = new Float32Array(pw).fill(-1);
  const xMin = Math.max(0, fb.minX - padX);
  const xMax = Math.min(pw - 1, fb.maxX + padX);
  for (let x = xMin; x <= xMax; x++) {
    let best = -1;
    for (let dx = -padX; dx <= padX; dx++) {
      const sx = Math.max(fb.minX, Math.min(fb.maxX, x + dx));
      if (jawBot[sx] > best) best = jawBot[sx];
    }
    expandedBot[x] = best;
  }
  // 5-tap horizontal smoothing on the jawline contour for silky anime cel edge
  const smoothBot = new Float32Array(pw).fill(-1);
  for (let x = xMin; x <= xMax; x++) {
    let sum = 0, wSum = 0;
    for (let dx = -3; dx <= 3; dx++) {
      const sx = x + dx;
      if (sx >= xMin && sx <= xMax && expandedBot[sx] > 0) {
        const w = 4 - Math.abs(dx);
        sum += expandedBot[sx] * w;
        wSum += w;
      }
    }
    if (wSum > 0) smoothBot[x] = sum / wSum;
  }

  const out = createEmpty(pw, ph);
  const yTop = Math.max(0, Math.round(fb.maxY - topOffset));
  const yBotMax = Math.min(ph - 1, Math.round(fb.maxY + dropY + 6));
  // Multiply shadow color (under WebGL DST_COLOR / ONE_MINUS_SRC_ALPHA):
  // [212, 168, 172] * clean skin [252, 226, 214] -> [209, 149, 144] (exact anime cel chin shadow)
  const shR = 212, shG = 168, shB = 172;
  const edgeSoft = 3.2;

  for (let x = xMin; x <= xMax; x++) {
    if (smoothBot[x] < 0) continue;
    const targetBot = smoothBot[x] + dropY;
    const xDistEdge = Math.min(x - xMin, xMax - x);
    const xFade = Math.min(1, (xDistEdge + 1) / 4);
    for (let y = yTop; y <= yBotMax; y++) {
      const distPast = y - targetBot;
      if (distPast > edgeSoft) continue;
      const yFade = distPast <= 0 ? 1 : Math.max(0, 1 - distPast / edgeSoft);
      const topFade = y < yTop + 6 ? (y - yTop + 1) / 6 : 1;
      const a = Math.round(255 * xFade * topFade * (yFade * yFade * (3 - 2 * yFade)));
      if (a < 4) continue;
      const i = (y * pw + x) * 4;
      out.data[i] = shR;
      out.data[i + 1] = shG;
      out.data[i + 2] = shB;
      out.data[i + 3] = a;
    }
  }
  return out;
}

/**
 * Separate the dark high choker/collar (`collar_front`) from `body_inner` AND rebuild a 100% clean,
 * shadow-free, anatomically completed neck cylinder on `body_inner` (extending behind BOTH the head
 * and the collar with ZERO baked-in chin shadow, matching langcore's clean neck architecture).
 */
function extractCollarAndCleanNeck(bodyPng, { neckCx, neckHalfW, neckTopY, xMin, xMax, yTop, yMid, yBot }) {
  const pw = bodyPng.width, ph = bodyPng.height, d = bodyPng.data;
  const isSkin = (r, g, b) => r > 184 && g > 136 && b > 124 && (r - b) > 14;
  const isCollarCandidate = (x, y) => {
    if (x < xMin || x > xMax || y < yTop || y > yBot) return false;
    const i = (y * pw + x) * 4;
    if (d[i + 3] < 24) return false;
    return !isSkin(d[i], d[i + 1], d[i + 2]);
  };

  // 1) BFS-capture 100% of dark navy choker + outline + gold trim into `collar_front`
  const mask = new Uint8Array(pw * ph);
  const q = [];
  const seedX = Math.round(neckCx);
  for (let sy = yMid - 3; sy <= yMid + 3; sy++) {
    for (let sx = seedX - 6; sx <= seedX + 6; sx++) {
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
      if (!mask[ni] && isCollarCandidate(nx, ny)) {
        mask[ni] = 1;
        q.push(ni);
      }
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
      ) {
        expanded[idx] = 1;
      }
    }
  }

  const collar = createEmpty(pw, ph);
  const fadeStart = yBot - 6;
  for (let y = yTop; y <= yBot; y++) {
    const botFade = y > fadeStart ? Math.max(0, (yBot - y) / 6) : 1;
    for (let x = xMin; x <= xMax; x++) {
      const idx = y * pw + x;
      if (!expanded[idx]) continue;
      const i = idx * 4;
      const cA = Math.round(d[i + 3] * botFade);
      if (cA > 0) {
        collar.data[i] = d[i];
        collar.data[i + 1] = d[i + 1];
        collar.data[i + 2] = d[i + 2];
        collar.data[i + 3] = cA;
      }
      // Clear overhanging choker wings above fadeStart from body_inner
      if (y <= fadeStart && mask[idx]) {
        d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 0;
      }
    }
  }

  // 2) Paint a 100% clean, shadow-free, anatomically completed neck cylinder on body_inner
  // from neckTopY (behind head) all the way down to fadeStart (behind collar_front), erasing any baked chin shadow!
  const skinR = 252, skinG = 226, skinB = 214;
  const edgeR = 236, edgeG = 202, edgeB = 192;
  const lineR = 136, lineG = 94, lineB = 98;
  for (let y = neckTopY; y <= fadeStart; y++) {
    const capT = y < neckTopY + 12 ? Math.sqrt(Math.max(0, 1 - Math.pow((neckTopY + 12 - y) / 12, 2))) : 1;
    // Slight natural anatomical widening near base of neck behind collar
    const baseFlare = y > yTop ? Math.min(2.5, ((y - yTop) / Math.max(1, fadeStart - yTop)) * 2.5) : 0;
    const hw = (neckHalfW + baseFlare) * capT;
    const clearXMin = Math.floor(neckCx - neckHalfW - 6);
    const clearXMax = Math.ceil(neckCx + neckHalfW + 6);
    for (let x = clearXMin; x <= clearXMax; x++) {
      const dist = Math.abs(x - neckCx);
      const i = (y * pw + x) * 4;
      if (dist > hw + 1.5) {
        // Above the collar shoulders, keep the sides of the neck crisp & free of leftover fringes
        if (y < yTop) {
          d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 0;
        }
        continue;
      }
      const edgeCov = Math.max(0, Math.min(1, hw + 1.2 - dist));
      const normD = Math.min(1, dist / Math.max(1, hw));
      const cylShade = Math.pow(normD, 2.4) * 0.55;
      const isOutline = dist > hw - 1.5 && y >= neckTopY + 8;
      const r = isOutline ? lineR : Math.round(skinR * (1 - cylShade) + edgeR * cylShade);
      const g = isOutline ? lineG : Math.round(skinG * (1 - cylShade) + edgeG * cylShade);
      const b = isOutline ? lineB : Math.round(skinB * (1 - cylShade) + edgeB * cylShade);
      d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = Math.round(edgeCov * 255);
    }
  }
  return collar;
}

const neck_shadow = createJawNeckShadow(face_base, { dropY: 11, padX: 4, topOffset: 56 });
const collar_front = extractCollarAndCleanNeck(body_inner, {
  neckCx: 594.5,
  neckHalfW: 19.2,
  neckTopY: 382,
  xMin: 552,
  xMax: 638,
  yTop: 435,
  yMid: 452,
  yBot: 472,
});

const [brow_R_crop, brow_L_crop] = splitHorizontal(rawBrows, 1024);
const brow_R = placeCropOnCanvas(brow_R_crop, headBox, MW, MH);
const brow_L = placeCropOnCanvas(brow_L_crop, headBox, MW, MH);

/**
 * Extend the hidden root base of each cat ear (in 2048x2048 head_crop space) smoothly
 * inward & downward along the ear's lower edge so the ear base tucks ~45px deeper behind
 * `hair_bangs` and `back_hair` — guaranteeing zero cut-out notches during 9-axis turns or ear bounce.
 */
function extendCatEarRoot(earSideCrop, sideSign) {
  const pw = earSideCrop.width;
  const ph = earSideCrop.height;
  const src = earSideCrop.data;
  const out = createEmpty(pw, ph);
  src.copy(out.data);
  const dst = out.data;

  // Direction into the skull crown center:
  // Viewer's left ear (sideSign = -1): extend right (+dx) and down (+dy) toward skull center
  // Viewer's right ear (sideSign = +1): extend left (-dx) and down (+dy) toward skull center
  const dirX = -sideSign * 0.58;
  const dirY = 0.81;
  const maxStep = 155; // ~42px on 1152x1536 canvas!

  // For each opaque pixel along the bottom-inner cut boundary, extrude its color smoothly inward along (dirX, dirY)
  // First find the bottom-most opaque pixel along each ray perpendicular to (dirX, dirY)
  // Simpler & artifact-free: for every transparent target pixel (x, y), march backward along -(dirX, dirY) up to maxStep.
  // If we hit an opaque ear pixel whose own forward neighbor (+3px along dir) is transparent (i.e. it's on the inner cut edge!),
  // sample from 6px INSIDE the ear along -(dirX, dirY) so we smoothly carry fur/fluff color (not dark border AA) deeper into the head!
  const b = alphaBounds(earSideCrop, 20);
  if (!b) return out;
  const xMin = Math.max(0, b.minX - 180);
  const xMax = Math.min(pw - 1, b.maxX + 180);
  const yMin = Math.max(0, b.minY);
  const yMax = Math.min(ph - 1, b.maxY + 180);

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const oi = (y * pw + x) * 4;
      if (src[oi + 3] >= 245) continue;
      // March backward along -(dirX, dirY) to find nearest opaque ear edge
      let hitDist = -1;
      let hx = 0, hy = 0;
      for (let t = 1; t <= maxStep; t++) {
        const sx = Math.round(x - dirX * t);
        const sy = Math.round(y - dirY * t);
        if (sx < 0 || sy < 0 || sx >= pw || sy >= ph) break;
        if (src[(sy * pw + sx) * 4 + 3] >= 220) {
          hitDist = t;
          hx = sx;
          hy = sy;
          break;
        }
      }
      if (hitDist < 0) continue;

      // Verify this hit pixel is on the LOWER-INNER cut edge (not the outer tip edge!):
      // On the outer top/side edge, moving +12px in -(dirX, dirY) would exit the ear; on the root cut edge,
      // moving 14px further INSIDE the ear along -(dirX, dirY) is still solidly opaque!
      const inX = Math.round(hx - dirX * 14);
      const inY = Math.round(hy - dirY * 14);
      if (inX < 0 || inY < 0 || inX >= pw || inY >= ph) continue;
      if (src[(inY * pw + inX) * 4 + 3] < 220) continue;

      // Also skip the very top tip region so we never extend outward past the ear apex
      if (hy < b.minY + (b.maxY - b.minY) * 0.20) continue;

      // Sample clean interior color ~8px inside from the cut edge (avoids anti-alias seam)
      const smpX = Math.round(hx - dirX * 8);
      const smpY = Math.round(hy - dirY * 8);
      const si = (smpY * pw + smpX) * 4;
      // Gently darken slightly as it tucks deeper into the crown hair shadow + fade cleanly at the very end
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

const [ear_R_crop_raw, ear_L_crop_raw] = splitHorizontal(rawHeadEars, 1024);
const ear_R_crop = extendCatEarRoot(ear_R_crop_raw, -1);
const ear_L_crop = extendCatEarRoot(ear_L_crop_raw, 1);
const head_fin_R = placeCropOnCanvas(ear_R_crop, headBox, MW, MH);
const head_fin_L = placeCropOnCanvas(ear_L_crop, headBox, MW, MH);

// Eye-crop parts
const [sclera_R_crop, sclera_L_crop] = splitHorizontal(rawEyesSclera, 1024);
const eye_R_sclera = placeCropOnCanvas(sclera_R_crop, eyesBox, MW, MH);
const eye_L_sclera = placeCropOnCanvas(sclera_L_crop, eyesBox, MW, MH);

const [iris_R_crop, iris_L_crop] = splitHorizontal(rawEyesIris, 1024);
const eye_R_iris = placeCropOnCanvas(iris_R_crop, eyesBox, MW, MH);
const eye_L_iris = placeCropOnCanvas(iris_L_crop, eyesBox, MW, MH);

const [hl_R_crop, hl_L_crop] = splitHorizontal(rawEyesHighlights, 1024);
const eye_R_highlight_main = placeCropOnCanvas(hl_R_crop, eyesBox, MW, MH);
const eye_L_highlight_main = placeCropOnCanvas(hl_L_crop, eyesBox, MW, MH);

// Filter lower lashes to strictly below y=980 in eyes_crop so inner upper-lid corner doesn't double up
const lowerLashesClean = maskByPredicate(rawEyesLashesLower, (_x, y) => (y >= 980 ? 1 : 0));
const [ll_R_crop, ll_L_crop] = splitHorizontal(lowerLashesClean, 1024);
const eye_R_lashes_lower = placeCropOnCanvas(ll_R_crop, eyesBox, MW, MH);
const eye_L_lashes_lower = placeCropOnCanvas(ll_L_crop, eyesBox, MW, MH);

const [ul_R_raw, ul_L_raw] = splitHorizontal(rawEyesLashesUpper, 1024);
const [ul_R_crop, crease_R_crop] = splitCreaseAndLash(ul_R_raw);
const [ul_L_crop, crease_L_crop] = splitCreaseAndLash(ul_L_raw);
const eye_R_lashes_upper = placeCropOnCanvas(ul_R_crop, eyesBox, MW, MH);
const eye_L_lashes_upper = placeCropOnCanvas(ul_L_crop, eyesBox, MW, MH);
const eye_R_crease = placeCropOnCanvas(crease_R_crop, eyesBox, MW, MH);
const eye_L_crease = placeCropOnCanvas(crease_L_crop, eyesBox, MW, MH);

const [cl_R_raw, cl_L_raw] = splitHorizontal(rawEyesClosed, 1024);
const [cl_R_crop] = splitCreaseAndLash(cl_R_raw); // drop floating crease from closed smile eye
const [cl_L_crop] = splitCreaseAndLash(cl_L_raw);
// Shift closed eyes +4.5px downward onto middle height of open eye
const eye_R_closed = placeCropOnCanvas(cl_R_crop, eyesBox, MW, MH, { shiftY: 4.5 });
const eye_L_closed = placeCropOnCanvas(cl_L_crop, eyesBox, MW, MH, { shiftY: 4.5 });

// Nose & mouth kit
const [nose_crop, mouth_closed_crop] = splitVertical(rawNoseMouthClosed, 1340, 0);
const nose = placeCropOnCanvas(nose_crop, eyesBox, MW, MH);
const mouth_closed = placeCropOnCanvas(mouth_closed_crop, eyesBox, MW, MH);
const mouth_pout = placeCropOnCanvas(rawMouthPout, eyesBox, MW, MH);
const mouth_cavity = placeCropOnCanvas(rawMouthCavity, eyesBox, MW, MH);
const mouth_teeth = placeCropOnCanvas(rawMouthTeeth, eyesBox, MW, MH);
const mouth_tongue = placeCropOnCanvas(rawMouthTongue, eyesBox, MW, MH);
const mouth_lip_open = placeCropOnCanvas(rawMouthLipOpen, eyesBox, MW, MH);

// Clean faint alpha dust across all layers before computing bounds/pivots
const allPartsMap = {
  back_hair, cat_tail, ribbon_R, ribbon_L, arm_R, arm_R_tea, arm_R_think, arm_L, arm_L_read, body_inner, neck_shadow, collar_front,
  skirt_ribbons, skirt_pleated, head_fin_R, head_fin_L, face_base, nose,
  eye_R_sclera, eye_R_iris, eye_R_highlight_main, eye_R_lashes_lower, eye_R_lashes_upper, eye_R_crease, eye_R_closed,
  eye_L_sclera, eye_L_iris, eye_L_highlight_main, eye_L_lashes_lower, eye_L_lashes_upper, eye_L_crease, eye_L_closed,
  mouth_cavity, mouth_tongue, mouth_teeth, mouth_lip_open, mouth_pout, mouth_closed,
  brow_R, brow_L, hair_side_R, hair_side_L, hair_bangs, ahoge, headdress_main, pendant_R, pendant_L, tea_steam,
};
for (const png of Object.values(allPartsMap)) {
  cleanAlphaDust(png, 8);
}

// Verify 100% rear-hair opaque coverage behind face_base!
let missingRear = 0;
for (let i = 3; i < face_base.data.length; i += 4) {
  if (face_base.data[i] > 128 && back_hair.data[i] < 128) missingRear++;
}
console.log(`Rear hair coverage check under face_base: ${missingRear} missing pixels`);
if (missingRear > 0) {
  throw new Error(`Rear hair has ${missingRear} transparent pixels behind face_base!`);
}

// Compute exact anatomical landmarks from the placed parts
const [eyeRx, eyeRy, eyeRBounds] = centerOfBounds(eye_R_iris);
const [eyeLx, eyeLy, eyeLBounds] = centerOfBounds(eye_L_iris);
const eyeMidX = (eyeRx + eyeLx) / 2;
const eyeMidY = (eyeRy + eyeLy) / 2;
const [mouthX, mouthY] = centerOfBounds(mouth_closed);
const [faceCx, faceCy, faceB] = centerOfBounds(face_base);

// Generate crisp iridescent Gemini 4-pointed starry eye overlays + secondary jelly highlights + cheek blush
const eye_R_starry = createStarryEyeOverlay(eyeRx, eyeRy + 1, (eyeRBounds.maxX - eyeRBounds.minX) * 0.44, true);
const eye_L_starry = createStarryEyeOverlay(eyeLx, eyeLy + 1, (eyeLBounds.maxX - eyeLBounds.minX) * 0.44, false);
const eye_R_highlight_sub = createSubHighlightOverlay(eyeRx, eyeRy, (eyeRBounds.maxX - eyeRBounds.minX) * 0.45, true);
const eye_L_highlight_sub = createSubHighlightOverlay(eyeLx, eyeLy, (eyeLBounds.maxX - eyeLBounds.minX) * 0.45, false);
const blush = createCheekBlushOverlay(eyeRx, eyeRy, eyeLx, eyeLy, 1.0);

// Anatomical pivots (all in logical 1152x1536 pixels)
const headPivot = [Number(faceCx.toFixed(2)), Number((faceB.maxY + 4).toFixed(2))];
const neckPivot = [Number(faceCx.toFixed(2)), Number((faceB.maxY + 28).toFixed(2))];
const eyeRCenter = [Number(eyeRx.toFixed(2)), Number(eyeRy.toFixed(2))];
const eyeLCenter = [Number(eyeLx.toFixed(2)), Number(eyeLy.toFixed(2))];
const mouthCenter = [Number(mouthX.toFixed(2)), Number(mouthY.toFixed(2))];

const [, , backHairB] = centerOfBounds(back_hair);
const [, , tailB] = centerOfBounds(cat_tail);
const [, , bodyB] = centerOfBounds(body_inner);
const [, , collarB] = centerOfBounds(collar_front);
const [, , armRB] = centerOfBounds(arm_R);
const [, , armLB] = centerOfBounds(arm_L);
const [, , ribRB] = centerOfBounds(ribbon_R);
const [, , ribLB] = centerOfBounds(ribbon_L);
const [, , coatB] = centerOfBounds(skirt_ribbons);
const [, , skirtB] = centerOfBounds(skirt_pleated);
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
const pendRHook = [(pendRB.minX + pendRB.maxX) / 2, pendRB.minY + 3];
const pendLHook = [687, 377];

const partSpecs = [
  { id: 'back_hair', name: 'Back Hair', nameZh: '后发', group: 'hair', png: back_hair, pivotPx: [faceCx, backHairB.minY + 110], meshCols: 24, meshRows: 28 },
  { id: 'cat_tail', name: 'Cat Tail', nameZh: '猫尾', group: 'accessory', role: 'tail', png: cat_tail, pivotPx: [tailB.maxX - 30, tailB.minY + 26], meshCols: 14, meshRows: 14 },
  { id: 'ribbon_R', name: 'Right Waist Ribbon', nameZh: '右腰飘带', group: 'accessory', png: ribbon_R, pivotPx: [ribRB.maxX - 10, ribRB.minY + 14], meshCols: 8, meshRows: 16 },
  { id: 'ribbon_L', name: 'Left Waist Ribbon', nameZh: '左腰飘带', group: 'accessory', png: ribbon_L, pivotPx: [ribLB.minX + 10, ribLB.minY + 14], meshCols: 8, meshRows: 16 },
  { id: 'skirt_ribbons', name: 'Coat Tails', nameZh: '星辉衣摆', group: 'accessory', png: skirt_ribbons, pivotPx: [faceCx, coatB.minY + 18], meshCols: 16, meshRows: 14 },
  { id: 'arm_R', name: 'Right Arm', nameZh: '右臂', group: 'body', png: arm_R, pivotPx: [armRB.maxX - 20, armRB.minY + 26], meshCols: 10, meshRows: 14 },
  { id: 'arm_R_tea', name: 'Right Tea Arm', nameZh: '端茶右臂', group: 'body', role: 'arm_limb', side: 'R', png: arm_R_tea, pivotPx: [armRB.maxX - 20, armRB.minY + 26], meshCols: 12, meshRows: 14, visible: false, includeInSanity: false },
  { id: 'arm_L', name: 'Left Arm', nameZh: '左臂', group: 'body', png: arm_L, pivotPx: [armLB.minX + 20, armLB.minY + 26], meshCols: 10, meshRows: 14 },
  { id: 'arm_L_read', name: 'Left Reading Arm', nameZh: '捧文档左臂', group: 'body', role: 'arm_limb', side: 'L', png: arm_L_read, pivotPx: [armLB.minX + 20, armLB.minY + 26], meshCols: 12, meshRows: 14, visible: false, includeInSanity: false },
  { id: 'body_inner', name: 'Body Inner', nameZh: '内搭身体', group: 'body', png: body_inner, pivotPx: [faceCx, bodyB.minY + (bodyB.maxY - bodyB.minY) * 0.34], meshCols: 16, meshRows: 36 },
  { id: 'neck_shadow', name: 'Neck Shadow', nameZh: '动态下颌颈影', group: 'body', png: neck_shadow, pivotPx: neckPivot, meshCols: 42, meshRows: 26, clipBy: 'body_inner', blend: 'multiply' },
  { id: 'collar_front', name: 'Choker Collar', nameZh: '星空高领', group: 'body', png: collar_front, pivotPx: [faceCx, collarB.minY + (collarB.maxY - collarB.minY) * 0.5], meshCols: 8, meshRows: 6 },
  { id: 'skirt_pleated', name: 'Pleated Skirt', nameZh: '百褶裙摆', group: 'body', png: skirt_pleated, pivotPx: [faceCx, skirtB.minY + 20], meshCols: 16, meshRows: 14 },
  { id: 'head_fin_R', name: 'Right Cat Ear', nameZh: '右猫耳', group: 'accessory', png: head_fin_R, pivotPx: [finRB.maxX - 18, finRB.maxY - 12], meshCols: 6, meshRows: 6 },
  { id: 'head_fin_L', name: 'Left Cat Ear', nameZh: '左猫耳', group: 'accessory', png: head_fin_L, pivotPx: [finLB.minX + 18, finLB.maxY - 12], meshCols: 6, meshRows: 6 },
  { id: 'face_base', name: 'Face Base', nameZh: '脸底', group: 'head', png: face_base, pivotPx: headPivot, meshCols: 14, meshRows: 14 },
  { id: 'blush', name: 'Cheek Blush', nameZh: '脸颊红晕', group: 'face', png: blush, pivotPx: [faceCx, eyeMidY + 20], meshCols: 8, meshRows: 4, clipBy: 'face_base', includeInSanity: false },
  { id: 'nose', name: 'Nose', nameZh: '鼻尖', group: 'face', png: nose, pivotPx: [noseX, noseY], meshCols: 2, meshRows: 2 },
  // Right Eye (viewer's left, pink)
  { id: 'eye_R_sclera', name: 'Right Sclera', nameZh: '右眼白', group: 'face', png: eye_R_sclera, pivotPx: eyeRCenter, meshCols: 8, meshRows: 4 },
  { id: 'eye_R_iris', name: 'Right Iris', nameZh: '右虹膜', group: 'face', png: eye_R_iris, pivotPx: eyeRCenter, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera' },
  { id: 'eye_R_highlight_sub', name: 'Right Sub Highlight', nameZh: '右眼次高光', group: 'face', png: eye_R_highlight_sub, pivotPx: eyeRCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', includeInSanity: false },
  { id: 'eye_R_highlight_main', name: 'Right Highlight', nameZh: '右高光', group: 'face', png: eye_R_highlight_main, pivotPx: eyeRCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera' },
  { id: 'eye_R_starry', name: 'Right Starry Eye', nameZh: '右星星眼', group: 'face', png: eye_R_starry, pivotPx: eyeRCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', includeInSanity: false },
  { id: 'eye_R_lashes_lower', name: 'Right Lower Lashes', nameZh: '右下睫毛', group: 'face', png: eye_R_lashes_lower, pivotPx: eyeRCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_R_lashes_upper', name: 'Right Upper Lashes', nameZh: '右上睫毛', group: 'face', png: eye_R_lashes_upper, pivotPx: eyeRCenter, meshCols: 24, meshRows: 10 },
  { id: 'eye_R_crease', name: 'Right Crease', nameZh: '右双眼皮', group: 'face', png: eye_R_crease, pivotPx: eyeRCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_R_closed', name: 'Right Closed Eye', nameZh: '右闭眼', group: 'face', png: eye_R_closed, pivotPx: eyeRCenter, meshCols: 8, meshRows: 4, includeInSanity: false },
  // Left Eye (viewer's right, amber gold)
  { id: 'eye_L_sclera', name: 'Left Sclera', nameZh: '左眼白', group: 'face', png: eye_L_sclera, pivotPx: eyeLCenter, meshCols: 8, meshRows: 4 },
  { id: 'eye_L_iris', name: 'Left Iris', nameZh: '左虹膜', group: 'face', png: eye_L_iris, pivotPx: eyeLCenter, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera' },
  { id: 'eye_L_highlight_sub', name: 'Left Sub Highlight', nameZh: '左眼次高光', group: 'face', png: eye_L_highlight_sub, pivotPx: eyeLCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', includeInSanity: false },
  { id: 'eye_L_highlight_main', name: 'Left Highlight', nameZh: '左高光', group: 'face', png: eye_L_highlight_main, pivotPx: eyeLCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera' },
  { id: 'eye_L_starry', name: 'Left Starry Eye', nameZh: '左星星眼', group: 'face', png: eye_L_starry, pivotPx: eyeLCenter, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', includeInSanity: false },
  { id: 'eye_L_lashes_lower', name: 'Left Lower Lashes', nameZh: '左下睫毛', group: 'face', png: eye_L_lashes_lower, pivotPx: eyeLCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_L_lashes_upper', name: 'Left Upper Lashes', nameZh: '左上睫毛', group: 'face', png: eye_L_lashes_upper, pivotPx: eyeLCenter, meshCols: 24, meshRows: 10 },
  { id: 'eye_L_crease', name: 'Left Crease', nameZh: '左双眼皮', group: 'face', png: eye_L_crease, pivotPx: eyeLCenter, meshCols: 6, meshRows: 2 },
  { id: 'eye_L_closed', name: 'Left Closed Eye', nameZh: '左闭眼', group: 'face', png: eye_L_closed, pivotPx: eyeLCenter, meshCols: 8, meshRows: 4, includeInSanity: false },
  // Mouth kit (AIUEO + VBridger)
  { id: 'mouth_cavity', name: 'Mouth Cavity', nameZh: '口腔内壁', group: 'face', png: mouth_cavity, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false },
  { id: 'mouth_tongue', name: 'Tongue', nameZh: '舌头', group: 'face', png: mouth_tongue, pivotPx: mouthCenter, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', includeInSanity: false },
  { id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿', group: 'face', png: mouth_teeth, pivotPx: mouthCenter, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', includeInSanity: false },
  { id: 'mouth_lip_open', name: 'Open Lips', nameZh: '张嘴唇线', group: 'face', png: mouth_lip_open, pivotPx: mouthCenter, meshCols: 8, meshRows: 6, includeInSanity: false },
  { id: 'mouth_pout', name: 'Pout', nameZh: '嘟嘴', group: 'face', png: mouth_pout, pivotPx: mouthCenter, meshCols: 6, meshRows: 6, includeInSanity: false },
  { id: 'mouth_closed', name: 'Closed Mouth', nameZh: '闭嘴微笑', group: 'face', png: mouth_closed, pivotPx: mouthCenter, meshCols: 8, meshRows: 4 },
  // Brows
  { id: 'brow_R', name: 'Right Brow', nameZh: '右眉', group: 'face', png: brow_R, pivotPx: [browRx, browRy], meshCols: 8, meshRows: 2 },
  { id: 'brow_L', name: 'Left Brow', nameZh: '左眉', group: 'face', png: brow_L, pivotPx: [browLx, browLy], meshCols: 8, meshRows: 2 },
  // Front hair & star hair ornament
  { id: 'hair_side_R', name: 'Right Side Hair', nameZh: '右侧发', group: 'hair', png: hair_side_R, pivotPx: [(sideRB.minX + sideRB.maxX) / 2, sideRB.minY + 12], meshCols: 10, meshRows: 14 },
  { id: 'hair_side_L', name: 'Left Side Hair', nameZh: '左侧发', group: 'hair', png: hair_side_L, pivotPx: [(sideLB.minX + sideLB.maxX) / 2, sideLB.minY + 12], meshCols: 10, meshRows: 14 },
  { id: 'hair_bangs', name: 'Bangs', nameZh: '刘海', group: 'hair', png: hair_bangs, pivotPx: [faceCx, bangsB.minY + 20], meshCols: 14, meshRows: 12 },
  { id: 'ahoge', name: 'Ahoge', nameZh: '呆毛', group: 'hair', png: ahoge, pivotPx: [faceCx - 4, ahogeB.maxY - 2], meshCols: 6, meshRows: 6 },
  { id: 'headdress_main', name: 'Star Hair Ornament', nameZh: '星辉发饰', group: 'accessory', png: headdress_main, pivotPx: [clipX, clipY - 12], meshCols: 8, meshRows: 8 },
  { id: 'pendant_R', name: 'Right Star Charm', nameZh: '右垂坠星芒吊饰', group: 'accessory', png: pendant_R, pivotPx: pendRHook, meshCols: 4, meshRows: 6, grip: { part: 'hair_side_R', at: pendRHook, mode: 'pendulum' } },
  { id: 'pendant_L', name: 'Left Hair Chain Pendant', nameZh: '左发饰星链吊坠', group: 'accessory', png: pendant_L, pivotPx: pendLHook, meshCols: 4, meshRows: 6, grip: { part: 'headdress_main', at: pendLHook, mode: 'pendulum' } },
  { id: 'arm_R_think', name: 'Right Thinking Arm', nameZh: '思考轻点右臂', group: 'body', role: 'arm_limb', side: 'R', png: arm_R_think, pivotPx: [armRB.maxX - 20, armRB.minY + 26], meshCols: 12, meshRows: 14, visible: false, includeInSanity: false },
  { id: 'tea_steam', name: 'Hot Tea Steam', nameZh: '热茶蒸汽', group: 'accessory', role: 'prop_float', png: tea_steam, pivotPx: [teaSteamHook[0], teaSteamHook[1] - 32], meshCols: 6, meshRows: 8, grip: { part: 'arm_R_tea', at: teaSteamHook, mode: 'blend' }, visible: false, includeInSanity: false },
];

// Anatomy declaration for deterministic physics & faceTurn derivation
// Use `headTurn: 'keyform'` so `back_hair` uses the smooth Cubism keyform curve (avoiding the narrow 31px
// ANALYTIC_CROWN_BLEND transition right below the twin hair buns) combined with our C-infinity 9-axis dome deformers.
const anatomy = {
  schemaVersion: 1,
  proportions: 'standard',
  headTurn: 'keyform',
  physics: {
    hairWeight: 'medium',
    clothWeight: 'medium',
    tailWeight: 'medium',
    earBounce: 'medium',
  },
};

// Write to Studio pack directory atomically
const targetDir = path.join(REPO_ROOT, 'public', 'characters', PACK_ID);
const qaDir = path.join(WORK_DIR, 'qa');
fs.mkdirSync(qaDir, { recursive: true });

const writer = createAtomicPackWriter(targetDir, PACK_ID, W, H);
try {
  for (const spec of partSpecs) {
    writer.registerPart({
      ...spec,
      cleanDust: true,
      dustThreshold: 7,
      healPinholes: true,
    });
  }
  const avatarPng = makeAvatar(masterCanvas, eyeMidX, eyeMidY);
  writer.writeAvatar(avatarPng);

  // Build preliminary rig object to let anatomy.mjs derive exact numeric faceTurn / hairHang / physics
  const tempRig = {
    schema: 2,
    canvasWidth: W,
    canvasHeight: H,
    headPivot,
    neckPivot,
    eyeLCenter,
    eyeRCenter,
    mouthCenter,
    parts: partSpecs.map((s, idx) => {
      const b = alphaBounds(s.png, 7);
      return {
        id: s.id,
        group: s.group,
        role: s.role,
        zIndex: idx,
        pivot: s.pivotPx,
        bounds: { x: b.minX, y: b.minY, w: b.maxX - b.minX + 1, h: b.maxY - b.minY + 1 },
      };
    }),
  };
  const anatomyPatch = deriveAnatomyRigPatch(anatomy, tempRig);
  console.log('Derived anatomy patch:', JSON.stringify(anatomyPatch));

  const partBoundsMap = new Map(
    tempRig.parts.map((p) => [p.id, p.bounds])
  );
  const head9Axis = buildSphericalHead9Axis({
    headCx: faceCx,
    headCy: eyeMidY - 10,
    partBoundsMap,
  });

  const manifestHeader = {
    modelName: 'gemini-front-nb3-native-rgba',
    version: '1.3.0',
    headPivot,
    neckPivot,
    eyeLCenter,
    eyeRCenter,
    mouthCenter,
    bust: {
      left: [Number(((faceCx + 34) / W).toFixed(6)), Number((536 / H).toFixed(6))],
      right: [Number(((faceCx - 34) / W).toFixed(6)), Number((536 / H).toFixed(6))],
      radius: [0.036, 0.028],
      amount: 0.42,
    },
    ...anatomyPatch,
    head9Axis,
  };

  writer.commit(manifestHeader, path.join(qaDir, 'restack_sanity.png'));
} catch (err) {
  writer.abort();
  throw err;
}

// Write LICENSE.md AFTER commit() (which swaps the directory)
const licenseMd = `# License — Gemini Starlit Catgirl (\`gemini-front\`)

- **Pack Path**: \`public/characters/${PACK_ID}/\`
- **Artwork Source**: Original character sheet provided in \`D:\\AIDeskTuber\\原画\\00_Gemini\\gemini.png\` (based on ZipZipPipe Gemini-chan design, https://www.pixiv.net/artworks/148186519)
- **Layer Decomposition**: Generated via Nano Banana 3 native RGBA decomposition following the \`langcore-live2d-studio\` 47-part specification.
- **Usage Terms**: Non-commercial; rights remain with the original character artwork owner. Keep these terms alongside exported files.
`;
fs.writeFileSync(path.join(targetDir, 'LICENSE.md'), licenseMd, 'utf8');

// Write src/characters/gemini-front/pack.json with all 5 locales synced
const packJson = {
  schema: 1,
  id: PACK_ID,
  creator: {
    name: 'ZipZipPipe (design) · NB3',
    url: 'https://www.pixiv.net/artworks/148186519',
  },
  order: 106,
  collection: 'ai-girls',
  accent: '#9B8CFF',
  assetBase: `./characters/${PACK_ID}`,
  rig: 'rig.json',
  avatar: {
    candidates: ['avatar.png', 'parts/face_base.png'],
    badgeStyle: 'portrait',
  },
  render: {
    bangsShadow: {
      alpha: 0.1,
      offsetY: 6,
    },
    collarTop: Number((438 / H).toFixed(4)),
    lashBend: true,
    eyeGaze: {
      irisX: 8.5,
      irisUpY: 3.4,
      irisDownY: 5.8,
      pupilX: 8.5,
      pupilUpY: 3.4,
      pupilDownY: 5.8,
      highlightMainX: 9.2,
      highlightMainY: 4.5,
      highlightSubX: 8.0,
      highlightSubY: 4.1,
    },
  },
  props: [
    {
      id: 'arm_R_tea',
      icon: '☕',
      attach: 'shoulder_R',
      label: {
        'zh-CN': '端起热茶',
        'zh-TW': '端起熱茶',
        en: 'Hold Teacup',
        ja: 'ティーカップを持つ',
        ko: '찻잔 들기',
      },
      keywords: 'tea cup drink 茶杯 喝茶 热茶 举杯',
      hidesParts: ['arm_R', 'arm_R_think'],
    },
    {
      id: 'arm_R_think',
      icon: '💭',
      attach: 'shoulder_R',
      label: {
        'zh-CN': '轻点思考',
        'zh-TW': '輕點思考',
        en: 'Thinking Finger',
        ja: '考えるポーズ',
        ko: '생각 포즈',
      },
      keywords: 'think ponders finger 思考 轻点 沉思',
      hidesParts: ['arm_R', 'arm_R_tea'],
    },
    {
      id: 'arm_L_read',
      icon: '📜',
      attach: 'shoulder_L',
      label: {
        'zh-CN': '手捧星辉文档',
        'zh-TW': '手捧星輝文檔',
        en: 'Hold Starlight Tablet',
        ja: '星輝タブレット',
        ko: '별빛 태블릿',
      },
      keywords: 'read file tablet doc 查看 文件 文档 阅读',
      hidesParts: ['arm_L'],
    },
  ],
  expressions: [
    {
      id: 'blow_tea',
      name: 'Blow Tea',
      nameZh: '吹吹热茶',
      accent: '#7DD3FC',
      description: 'Lift the starry teacup in standing pose and gently blow on hot tea',
      keywords: 'blow hot tea 吹茶 嘟嘴 喝茶',
      partVisibility: {
        arm_R: false,
        arm_R_tea: true,
        arm_R_think: false,
        arm_L: true,
        arm_L_read: false,
        tea_steam: true,
      },
      params: {
        ParamAngleX: -12,
        ParamAngleY: -15,
        ParamAngleZ: -4,
        ParamArmR: 0.6,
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
      id: 'drink_tea',
      name: 'Drink Tea',
      nameZh: '小口喝茶',
      accent: '#A78BFA',
      description: 'Bring the starry teacup right up to her lips and take a gentle warm sip',
      keywords: 'drink tea sipping 喝茶 抿茶 饮茶',
      partVisibility: {
        arm_R: false,
        arm_R_tea: true,
        arm_R_think: false,
        arm_L: true,
        arm_L_read: false,
        tea_steam: true,
      },
      params: {
        ParamAngleX: -14,
        ParamAngleY: -5,
        ParamAngleZ: -7,
        ParamArmR: 0.98,
        ParamEyeLOpen: 0.32,
        ParamEyeROpen: 0.32,
        ParamEyeBallX: -0.35,
        ParamEyeBallY: -0.25,
        ParamMouthOpenY: 0.14,
        ParamMouthPucker: 0.58,
        ParamMouthFunnel: 0.28,
        ParamCheek: 0.48,
      },
    },
    {
      id: 'sip_tea',
      name: 'Sip Tea',
      nameZh: '品茶满足',
      accent: '#F59E0B',
      description: 'Lower the teacup slightly after sipping and savor the warmth with a rosy smile',
      keywords: 'tea sip finish savor 品茶 满足 回味',
      partVisibility: {
        arm_R: false,
        arm_R_tea: true,
        arm_R_think: false,
        arm_L: true,
        arm_L_read: false,
        tea_steam: true,
      },
      params: {
        ParamAngleX: -8,
        ParamAngleY: -10,
        ParamAngleZ: -5,
        ParamArmR: 0.52,
        ParamEyeLOpen: 0.08,
        ParamEyeROpen: 0.08,
        ParamEyeLSmile: 1.0,
        ParamEyeRSmile: 1.0,
        ParamMouthOpenY: 0.08,
        ParamMouthForm: 0.88,
        ParamCheek: 0.66,
      },
    },
    {
      id: 'think_pose',
      name: 'Thinking',
      nameZh: '轻点思考',
      accent: '#A78BFA',
      description: 'Raise index finger gracefully near cheek while pondering deeply',
      keywords: 'think ponder 思考 轻点 推理',
      partVisibility: {
        arm_R: false,
        arm_R_tea: false,
        arm_R_think: true,
        arm_L: true,
        arm_L_read: false,
        tea_steam: false,
      },
      params: {
        ParamAngleX: 10,
        ParamAngleY: 8,
        ParamAngleZ: -10,
        ParamArmR: 0,
        ParamEyeLOpen: 0.88,
        ParamEyeROpen: 0.88,
        ParamEyeBallX: 0.45,
        ParamEyeBallY: 0.4,
        ParamMouthForm: -0.1,
        ParamMouthPucker: 0.35,
      },
    },
    {
      id: 'read_file',
      name: 'Read Starlight File',
      nameZh: '查看文件',
      accent: '#38BDF8',
      description: 'Hold up the luminous starlight holographic tablet and scan files intently',
      keywords: 'read file doc 查看 文件 文档 代码',
      partVisibility: {
        arm_R: true,
        arm_R_tea: false,
        arm_R_think: false,
        arm_L: false,
        arm_L_read: true,
        tea_steam: false,
      },
      params: {
        ParamAngleX: 11,
        ParamAngleY: -8,
        ParamAngleZ: 4,
        ParamArmL: 0.15,
        ParamEyeLOpen: 0.92,
        ParamEyeROpen: 0.92,
        ParamEyeBallX: 0.38,
        ParamEyeBallY: -0.25,
        ParamMouthForm: 0.15,
      },
    },
  ],
  transform: {
    target: 'gemini-tea',
    icon: '☕',
    label: {
      'zh-CN': '坐下喝茶',
      'zh-TW': '坐下喝茶',
      en: 'Sit & Drink Tea',
      ja: '座ってお茶',
      ko: '앉아서 차 마시기',
    },
    keywords: 'tea sit drink 坐下 喝茶 休息',
    accent: '#A88CFF',
    flashColor: '#D4C6FF',
  },
  license: 'Original user character artwork (all rights reserved by owner)',
  i18n: {
    'zh-CN': {
      name: 'Gemini 星辉猫娘 (正面A-Pose)',
      studioTitle: 'Gemini 星辉猫娘 Studio',
      tagline: `NB3 原生透明 · ${partSpecs.length} 件`,
      featureHint: '正面 A-Pose 异瞳星辉猫娘：独立腰带飘带、有机猫耳、猫尾三段摆动、果冻异瞳与 AIUEO 口型',
      keywords: 'Gemini 星辉猫娘 gemini front A-pose 异瞳 猫耳 猫尾 Live2D NB3',
    },
    'zh-TW': {
      name: 'Gemini 星輝貓娘 (正面A-Pose)',
      studioTitle: 'Gemini 星輝貓娘 Studio',
      tagline: `NB3 原生透明 · ${partSpecs.length} 件`,
      featureHint: '正面 A-Pose 異瞳星輝貓娘：獨立腰帶飄帶、有機貓耳、貓尾三段擺動、果凍異瞳與 AIUEO 口型',
      keywords: 'Gemini 星輝貓娘 gemini front A-pose 異瞳 貓耳 貓尾 Live2D NB3',
    },
    en: {
      name: 'Gemini Starlit Catgirl (Front)',
      studioTitle: 'Gemini Starlit Catgirl Studio',
      tagline: `NB3 Native RGBA · ${partSpecs.length} Parts`,
      featureHint: 'Symmetrical A-pose heterochromia catgirl with independent waist ribbons, organic cat ears, tail physics, jelly eyes and AIUEO lip-sync',
      keywords: 'Gemini Starlit Catgirl front A-pose heterochromia cat ears tail Live2D NB3',
    },
    ja: {
      name: 'Gemini 星輝猫娘 (正面)',
      studioTitle: 'Gemini 星輝猫娘 Studio',
      tagline: `NB3 ネイティブ透過 · ${partSpecs.length}パーツ`,
      featureHint: '正面Aポーズのオッドアイ猫娘：独立リボン・猫耳・尻尾物理・ぷるぷる目・AIUEOリップシンク対応',
      keywords: 'Gemini 星輝猫娘 正面 オッドアイ 猫耳 尻尾 Live2D NB3',
    },
    ko: {
      name: 'Gemini 별빛 고양이 소녀 (정면)',
      studioTitle: 'Gemini 별빛 고양이 소녀 Studio',
      tagline: `NB3 네이티브 투명 · ${partSpecs.length}파츠`,
      featureHint: '정면 A포즈 오드아이 고양이 소녀: 독립 허리 리본, 고양이 귀, 꼬리 물리, 젤리 눈 및 AIUEO 립싱크 지원',
      keywords: 'Gemini 별빛 고양이 소녀 정면 오드아이 고양이귀 꼬리 Live2D NB3',
    },
  },
};
const packMetaDir = path.join(REPO_ROOT, 'src', 'characters', PACK_ID);
fs.mkdirSync(packMetaDir, { recursive: true });
fs.writeFileSync(path.join(packMetaDir, 'pack.json'), JSON.stringify(packJson, null, 2) + '\n', 'utf8');

// Save anatomy.json for audit-layers.mjs --anatomy
fs.writeFileSync(path.join(WORK_DIR, 'anatomy.json'), JSON.stringify(anatomy, null, 2) + '\n', 'utf8');

// --- Generate rich QA composite sheets in D:\AIDeskTuber\原画\00_Gemini\Live2D\qa\ ---
function saveQa(name, png) {
  fs.writeFileSync(path.join(qaDir, name), PNG.sync.write(png));
}

// 1) Side-by-side comparison: original master | restacked neutral
const restackNeutral = PNG.sync.read(fs.readFileSync(path.join(qaDir, 'restack_sanity.png')));
const comparePng = createEmpty(W * 2, H);
// Fill soft neutral grey-white background so edges & highlights pop
for (let i = 0; i < comparePng.data.length; i += 4) {
  comparePng.data[i] = 242; comparePng.data[i + 1] = 243; comparePng.data[i + 2] = 248; comparePng.data[i + 3] = 255;
}
const leftHalf = createEmpty(W, H);
for (let i = 0; i < leftHalf.data.length; i += 4) {
  leftHalf.data[i] = 242; leftHalf.data[i + 1] = 243; leftHalf.data[i + 2] = 248; leftHalf.data[i + 3] = 255;
}
compositeOver(leftHalf, masterCanvas);
const rightHalf = createEmpty(W, H);
for (let i = 0; i < rightHalf.data.length; i += 4) {
  rightHalf.data[i] = 242; rightHalf.data[i + 1] = 243; rightHalf.data[i + 2] = 248; rightHalf.data[i + 3] = 255;
}
compositeOver(rightHalf, restackNeutral);
PNG.bitblt(leftHalf, comparePng, 0, 0, W, H, 0, 0);
PNG.bitblt(rightHalf, comparePng, 0, 0, W, H, W, 0);
saveQa('compare_neutral.png', comparePng);

// 2) Close-up face QA: [neutral | open mouth | blink + starry eyes]
function renderFaceComposite({ openMouth = false, blink = false, starry = false }) {
  const c = createEmpty(W, H);
  for (let i = 0; i < c.data.length; i += 4) {
    c.data[i] = 245; c.data[i + 1] = 245; c.data[i + 2] = 250; c.data[i + 3] = 255;
  }
  compositeOver(c, back_hair);
  compositeOver(c, body_inner);
  compositeOver(c, neck_shadow, body_inner);
  compositeOver(c, collar_front);
  compositeOver(c, head_fin_R);
  compositeOver(c, head_fin_L);
  compositeOver(c, face_base);
  compositeOver(c, nose);
  if (blink) {
    compositeOver(c, eye_R_closed);
    compositeOver(c, eye_L_closed);
  } else {
    compositeOver(c, eye_R_sclera);
    compositeOver(c, eye_R_iris, eye_R_sclera);
    compositeOver(c, eye_R_highlight_main, eye_R_sclera);
    if (starry) compositeOver(c, eye_R_starry, eye_R_sclera);
    compositeOver(c, eye_R_lashes_lower);
    compositeOver(c, eye_R_lashes_upper);
    compositeOver(c, eye_R_crease);
    compositeOver(c, eye_L_sclera);
    compositeOver(c, eye_L_iris, eye_L_sclera);
    compositeOver(c, eye_L_highlight_main, eye_L_sclera);
    if (starry) compositeOver(c, eye_L_starry, eye_L_sclera);
    compositeOver(c, eye_L_lashes_lower);
    compositeOver(c, eye_L_lashes_upper);
    compositeOver(c, eye_L_crease);
  }
  if (openMouth) {
    compositeOver(c, mouth_cavity);
    compositeOver(c, mouth_tongue, mouth_cavity);
    compositeOver(c, mouth_teeth, mouth_cavity);
    compositeOver(c, mouth_lip_open);
  } else {
    compositeOver(c, mouth_closed);
  }
  compositeOver(c, brow_R);
  compositeOver(c, brow_L);
  compositeOver(c, hair_side_R);
  compositeOver(c, hair_side_L);
  compositeOver(c, hair_bangs);
  compositeOver(c, ahoge);
  compositeOver(c, headdress_main);
  return c;
}

const fBoxX = Math.max(0, Math.round(faceCx - 220));
const fBoxY = Math.max(0, Math.round(eyeMidY - 210));
const fSize = 440;
const faceStrip = createEmpty(fSize * 3, fSize);
const fNeutral = renderFaceComposite({});
const fOpen = renderFaceComposite({ openMouth: true, starry: true });
const fBlink = renderFaceComposite({ blink: true });
PNG.bitblt(fNeutral, faceStrip, fBoxX, fBoxY, fSize, fSize, 0, 0);
PNG.bitblt(fOpen, faceStrip, fBoxX, fBoxY, fSize, fSize, fSize, 0);
PNG.bitblt(fBlink, faceStrip, fBoxX, fBoxY, fSize, fSize, fSize * 2, 0);
saveQa('face_expressions_qa.png', faceStrip);

// 3) Rear hair & body/ribbons/arms anatomy QA on magenta background
const anatQa = createEmpty(W * 2, H);
for (let i = 0; i < anatQa.data.length; i += 4) {
  anatQa.data[i] = 255; anatQa.data[i + 1] = 0; anatQa.data[i + 2] = 200; anatQa.data[i + 3] = 255;
}
const rearOnly = createEmpty(W, H);
for (let i = 0; i < rearOnly.data.length; i += 4) {
  rearOnly.data[i] = 255; rearOnly.data[i + 1] = 0; rearOnly.data[i + 2] = 200; rearOnly.data[i + 3] = 255;
}
compositeOver(rearOnly, back_hair);
const bodyArmsOnly = createEmpty(W, H);
for (let i = 0; i < bodyArmsOnly.data.length; i += 4) {
  bodyArmsOnly.data[i] = 255; bodyArmsOnly.data[i + 1] = 0; bodyArmsOnly.data[i + 2] = 200; bodyArmsOnly.data[i + 3] = 255;
}
compositeOver(bodyArmsOnly, cat_tail);
compositeOver(bodyArmsOnly, ribbon_R);
compositeOver(bodyArmsOnly, ribbon_L);
compositeOver(bodyArmsOnly, body_inner);
PNG.bitblt(rearOnly, anatQa, 0, 0, W, H, 0, 0);
PNG.bitblt(bodyArmsOnly, anatQa, 0, 0, W, H, W, 0);
saveQa('anatomy_rear_body_qa.png', anatQa);

// Mirror final pack cleanly to D:\AIDeskTuber\原画\00_Gemini\Live2D\pack\
const mirrorDir = path.join(WORK_DIR, 'pack');
fs.rmSync(mirrorDir, { recursive: true, force: true });
fs.cpSync(targetDir, mirrorDir, { recursive: true });
fs.copyFileSync(path.join(packMetaDir, 'pack.json'), path.join(mirrorDir, 'pack.json'));

console.log(`SUCCESS! Packed ${partSpecs.length} native RGBA parts -> ${targetDir}`);
console.log(`Mirrored standalone pack -> ${mirrorDir}`);
console.log(`QA images -> ${qaDir}`);
