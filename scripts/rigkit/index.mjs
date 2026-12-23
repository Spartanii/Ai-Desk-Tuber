import fs from 'fs';
import path from 'path';
import { PNG } from 'pngjs';

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

export function interpPiecewise(y, pts) {
  if (y <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][0]) {
      const t = (y - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}

export function createEmpty(w, h) {
  const p = new PNG({ width: w, height: h });
  p.data.fill(0);
  return p;
}

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];

/** True when the buffer is JPEG data, whatever its file extension says. */
export function isJpegBuffer(buf) {
  return buf.length >= 3 && JPEG_SIGNATURE.every((b, i) => buf[i] === b);
}

export function loadRequiredPng(dir, filename, expectedW, expectedH) {
  const full = path.join(dir, filename);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required source sheet: ${full}`);
  }
  const buf = fs.readFileSync(full);
  if (isJpegBuffer(buf)) {
    throw new Error(
      `${filename} is JPEG data (no alpha channel, 4:2:0 chroma smear). Regenerate it with the Nano Banana 3 ` +
        'transparent-PNG prompt (see nb3-part-decomposition.md), or convert a #00FF00 sheet to PNG before keying.'
    );
  }
  const png = PNG.sync.read(buf);
  if (expectedW && expectedH && (png.width !== expectedW || png.height !== expectedH)) {
    throw new Error(`Expected ${expectedW}x${expectedH} for ${filename}, got ${png.width}x${png.height}`);
  }
  return png;
}

/**
 * Validate all required source files BEFORE touching any output directory.
 * Guarantees idempotent, non-destructive runs (P0 fix: never delete published parts on missing input).
 */
export function assertSourcesExist(srcDir, requiredFiles) {
  const missing = requiredFiles.filter((f) => !fs.existsSync(path.join(srcDir, f)));
  if (missing.length > 0) {
    throw new Error(
      `Source directory "${srcDir}" is missing ${missing.length} required sheet(s): ${missing.join(', ')}. Existing published assets were NOT modified.`
    );
  }
}

/**
 * Tight bounding box of pixels whose alpha is above `threshold`, or null when the sheet is empty.
 * Use it to compare a layer sheet against the master sheet before rigging.
 */
export function alphaBounds(png, threshold = 6) {
  const { width: W, height: H, data } = png;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * 4 + 3] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < minX ? null : { minX, minY, maxX, maxY };
}

/**
 * Zero RGBA of pixels whose alpha is at or below `threshold` so stray faint dust
 * does not inflate tight bounding boxes. Returns the number of dust pixels cleared
 * (pixels with 1 <= alpha <= threshold).
 */
export function cleanAlphaDust(png, threshold = 7) {
  const { data } = png;
  let cleaned = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a <= threshold) {
      if (a > 0) cleaned++;
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    }
  }
  return cleaned;
}

/**
 * Seals small enclosed interior alpha pinholes inside opaque sclera artwork without touching
 * the outer anti-aliased silhouette.
 *
 * Uses a 4-connected BFS seeded from the image border to mark all exterior pixels with
 * `alpha < alphaThreshold`. Any remaining pixel with `alpha < alphaThreshold` is strictly
 * enclosed inside the sclera:
 * - If `holePixels <= maxHoleRatio * opaqueCount`, fills ONLY those enclosed interior pixels
 *   with `alpha = 255` and RGB averaged from neighboring opaque sclera texels (inward wavefront),
 *   leaving outer AA pixels bit-for-bit identical.
 * - If `holePixels > maxHoleRatio * opaqueCount`, leaves `rgba` completely untouched and returns
 *   `{ healed: false, reason: 'tear_exceeds_limit', holeRatio, holePixels, opaquePixels }` so
 *   gross NB3 tears trigger `--part` regeneration instead of silent papering over.
 */
export function healScleraPinholes(
  rgba,
  width,
  height,
  { alphaThreshold = 200, maxHoleRatio = 0.02 } = {}
) {
  const n = width * height;
  if (!rgba || rgba.length < n * 4) {
    throw new Error(`healScleraPinholes: expected rgba buffer of at least ${n * 4} bytes`);
  }
  if (n === 0) {
    return { healed: false, reason: 'no_opaque_pixels', holeRatio: 0, holePixels: 0, opaquePixels: 0 };
  }

  const transparent = new Uint8Array(n);
  let opaquePixels = 0;
  for (let p = 0; p < n; p++) {
    if (rgba[p * 4 + 3] < alphaThreshold) {
      transparent[p] = 1;
    } else {
      opaquePixels++;
    }
  }
  if (opaquePixels === 0) {
    return { healed: false, reason: 'no_opaque_pixels', holeRatio: 0, holePixels: 0, opaquePixels: 0 };
  }

  const exterior = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const enqueue = (p) => {
    if (transparent[p] && !exterior[p]) {
      exterior[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < width; x++) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(y * width);
    enqueue(y * width + (width - 1));
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) enqueue(p - 1);
    if (x + 1 < width) enqueue(p + 1);
    if (y > 0) enqueue(p - width);
    if (y + 1 < height) enqueue(p + width);
  }

  const holes = [];
  for (let p = 0; p < n; p++) {
    if (transparent[p] && !exterior[p]) {
      holes.push(p);
    }
  }

  const holePixels = holes.length;
  const holeRatio = holePixels / opaquePixels;
  if (holePixels === 0) {
    return { healed: false, reason: 'no_holes', holeRatio: 0, holePixels: 0, opaquePixels };
  }
  if (holeRatio > maxHoleRatio) {
    return { healed: false, reason: 'tear_exceeds_limit', holeRatio, holePixels, opaquePixels };
  }

  // Wavefront fill from adjacent solid sclera texels so multi-pixel pinholes fill smoothly
  // without ever touching exterior or already-opaque pixels.
  const solid = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (!transparent[p]) solid[p] = 1;
  }

  let remaining = holes;
  while (remaining.length > 0) {
    const staged = [];
    const nextRemaining = [];
    for (let k = 0; k < remaining.length; k++) {
      const p = remaining[k];
      const x = p % width;
      const y = (p - x) / width;
      let sumR = 0, sumG = 0, sumB = 0, cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const q = yy * width + xx;
          if (!solid[q]) continue;
          const qi = q * 4;
          sumR += rgba[qi];
          sumG += rgba[qi + 1];
          sumB += rgba[qi + 2];
          cnt++;
        }
      }
      if (cnt > 0) {
        staged.push([p, Math.round(sumR / cnt), Math.round(sumG / cnt), Math.round(sumB / cnt)]);
      } else {
        nextRemaining.push(p);
      }
    }
    if (staged.length === 0) break;
    for (let k = 0; k < staged.length; k++) {
      const [p, r, g, b] = staged[k];
      const pi = p * 4;
      rgba[pi] = r;
      rgba[pi + 1] = g;
      rgba[pi + 2] = b;
      rgba[pi + 3] = 255;
      solid[p] = 1;
    }
    remaining = nextRemaining;
  }

  return { healed: true, reason: 'healed', holeRatio, holePixels, opaquePixels };
}

function clonePng(src) {
  const copy = new PNG({ width: src.width, height: src.height });
  src.data.copy(copy.data);
  return copy;
}

function validateLogicalBounds(bounds, id) {
  if (
    !bounds ||
    typeof bounds !== 'object' ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.w) ||
    !Number.isFinite(bounds.h) ||
    bounds.w <= 0 ||
    bounds.h <= 0
  ) {
    throw new Error(`Invalid logical bounds for part "${id}": expected finite { x, y, w > 0, h > 0 }`);
  }
}

/**
 * Save a native-resolution part crop to `stagePartsDir/<id>.png` without downsampling to logical canvas resolution.
 * When `autoCropNative` is true, tight-crops native pixels and maps the cropped rectangle proportionally onto `logicalBounds`.
 */
export function saveNativePart(
  stagePartsDir,
  id,
  nativePng,
  logicalBounds,
  { cleanDust = false, dustThreshold = 7, autoCropNative = false, pad = 2 } = {}
) {
  if (!nativePng || !nativePng.data || nativePng.width <= 0 || nativePng.height <= 0) {
    throw new Error(`Invalid nativePng for part "${id}"`);
  }
  validateLogicalBounds(logicalBounds, id);

  let workPng = nativePng;
  let cleanedPixels = 0;
  if (cleanDust) {
    workPng = clonePng(nativePng);
    cleanedPixels = cleanAlphaDust(workPng, dustThreshold);
  }

  let outPng = workPng;
  let outBounds = {
    x: Number(logicalBounds.x),
    y: Number(logicalBounds.y),
    w: Number(logicalBounds.w),
    h: Number(logicalBounds.h),
  };

  if (autoCropNative) {
    const ab = alphaBounds(workPng, cleanDust ? dustThreshold : 6);
    if (ab) {
      const nx0 = Math.max(0, ab.minX - pad);
      const ny0 = Math.max(0, ab.minY - pad);
      const nx1 = Math.min(workPng.width - 1, ab.maxX + pad);
      const ny1 = Math.min(workPng.height - 1, ab.maxY + pad);
      const srcW = Math.max(1, nx1 - nx0 + 1);
      const srcH = Math.max(1, ny1 - ny0 + 1);
      const ncw = Math.max(2, srcW);
      const nch = Math.max(2, srcH);
      const cropped = new PNG({ width: ncw, height: nch });
      for (let y = 0; y < srcH; y++) {
        const sy = ny0 + y;
        if (sy >= workPng.height) continue;
        for (let x = 0; x < srcW; x++) {
          const sx = nx0 + x;
          if (sx >= workPng.width) continue;
          const si = (sy * workPng.width + sx) * 4;
          const di = (y * ncw + x) * 4;
          cropped.data[di] = workPng.data[si];
          cropped.data[di + 1] = workPng.data[si + 1];
          cropped.data[di + 2] = workPng.data[si + 2];
          cropped.data[di + 3] = workPng.data[si + 3];
        }
      }
      const scaleX = logicalBounds.w / workPng.width;
      const scaleY = logicalBounds.h / workPng.height;
      outPng = cropped;
      outBounds = {
        x: Number((logicalBounds.x + nx0 * scaleX).toFixed(2)),
        y: Number((logicalBounds.y + ny0 * scaleY).toFixed(2)),
        w: Number(Math.max(1, srcW * scaleX).toFixed(2)),
        h: Number(Math.max(1, srcH * scaleY).toFixed(2)),
      };
    }
  }

  fs.mkdirSync(stagePartsDir, { recursive: true });
  fs.writeFileSync(path.join(stagePartsDir, `${id}.png`), PNG.sync.write(outPng));
  return {
    bounds: outBounds,
    width: outPng.width,
    height: outPng.height,
    cleanedPixels,
  };
}

/**
 * True when the sheet carries real transparency: at least `minTransparentRatio` of its pixels
 * have alpha 0. pngjs decodes RGB PNGs with alpha 255 everywhere, so those return false.
 */
export function hasNativeAlpha(src, { minTransparentRatio = 0.01 } = {}) {
  const NPX = src.width * src.height;
  if (!NPX) return false;
  let transparent = 0;
  for (let i = 3; i < src.data.length; i += 4) {
    if (src.data[i] === 0) transparent++;
  }
  return transparent / NPX >= minTransparentRatio;
}

/**
 * True when an opaque sheet has a painted grey/white checkerboard instead of real alpha,
 * the usual failure when a prompt says "transparent" and the model draws the editor grid.
 * Looks at the outer border: it must be almost all light neutral pixels in two distinct tones.
 */
export function detectFakeCheckerboard(src) {
  const { width: W, height: H, data } = src;
  if (W < 8 || H < 8) return false;
  let total = 0, neutral = 0, light = 0, mid = 0, transitions = 0;
  let prevTone = -1;
  const visit = (x, y) => {
    const i = (y * W + x) * 4;
    if (data[i + 3] < 250) return;
    total++;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    if (hi - lo > 12 || lo < 150) { prevTone = -1; return; }
    neutral++;
    const tone = lo >= 244 ? 1 : 0;
    if (tone) light++; else mid++;
    if (prevTone !== -1 && tone !== prevTone) transitions++;
    prevTone = tone;
  };
  for (let x = 0; x < W; x++) visit(x, 0);
  prevTone = -1;
  for (let x = 0; x < W; x++) visit(x, H - 1);
  prevTone = -1;
  for (let y = 0; y < H; y++) visit(0, y);
  prevTone = -1;
  for (let y = 0; y < H; y++) visit(W - 1, y);
  if (total === 0) return false;
  return (
    neutral / total >= 0.9 &&
    light / total >= 0.2 &&
    mid / total >= 0.2 &&
    transitions >= 8
  );
}

function computeEdgeDistanceMap(rgba, width, height, edgeRing, transparentThreshold) {
  const NPX = width * height;
  const dist = new Uint8Array(NPX).fill(255);
  let frontier = [];
  for (let p = 0; p < NPX; p++) {
    if (rgba[p * 4 + 3] <= transparentThreshold) {
      dist[p] = 0;
      frontier.push(p);
    }
  }
  for (let d = 1; d <= edgeRing && frontier.length; d++) {
    const next = [];
    for (const p of frontier) {
      const x = p % width;
      const y = (p - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const q = yy * width + xx;
          if (dist[q] === 255) {
            dist[q] = d;
            next.push(q);
          }
        }
      }
    }
    frontier = next;
  }
  return dist;
}

/**
 * Generalized edge color decontamination (foreground color estimation + matte unmixing).
 *
 * Estimates the local interior foreground color `F` from nearby opaque interior pixels, projects
 * each edge pixel `C` onto the `keyRgb -> F` segment, and removes key-color bleed (e.g. white-matte
 * halos `[255, 255, 255]` around dark contours or chroma-key JPEG fringes `[0, 255, 0]`).
 *
 * By default (`updateAlpha: false`, `maxAlpha: 250`), only semi-transparent edge pixels within
 * `edgeRing` of transparent pixels have their straight RGB unmixed, leaving interior opaque pixels
 * bit-for-bit untouched. Pass `updateAlpha: true` and `maxAlpha: 255` for opaque chroma-key fringes.
 */
export function decontaminateEdges(
  rgba,
  width,
  height,
  {
    keyRgb = [255, 255, 255],
    edgeRing = 3,
    fgRadius = edgeRing + 2,
    transparentThreshold = 4,
    minAlpha = 1,
    maxAlpha = 250,
    interiorAlpha = 250,
    minKeyDist = 60,
    maxProjection = 0.97,
    residualRatio = 0.35,
    residualBias = 12,
    minUnmixDenom = 0.35,
    updateAlpha = false,
    inPlace = true,
    dist: precomputedDist = null,
  } = {}
) {
  const NPX = width * height;
  if (!rgba || rgba.length < NPX * 4) {
    throw new Error(`decontaminateEdges: expected rgba buffer of at least ${NPX * 4} bytes`);
  }
  const out = inPlace ? rgba : new Uint8Array(rgba);
  const dist =
    precomputedDist ?? computeEdgeDistanceMap(out, width, height, edgeRing, transparentThreshold);
  const kR = keyRgb[0];
  const kG = keyRgb[1];
  const kB = keyRgb[2];
  const minKeyDistSq = minKeyDist * minKeyDist;

  for (let p = 0; p < NPX; p++) {
    const d = dist[p];
    if (d === 0 || d > edgeRing) continue;
    const i = p * 4;
    let a = out[i + 3];
    if (a < minAlpha || a > maxAlpha) continue;
    let r = out[i];
    let g = out[i + 1];
    let b = out[i + 2];

    const x = p % width;
    const y = (p - x) / width;
    let fr = 0, fg = 0, fb = 0, fn = 0;
    let fbR = 0, fbG = 0, fbB = 0, fbN = 0;

    for (let dy = -fgRadius; dy <= fgRadius; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -fgRadius; dx <= fgRadius; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= width) continue;
        const q = yy * width + xx;
        const qa = out[q * 4 + 3];
        if (qa < interiorAlpha) continue;
        if (dist[q] === 255) {
          fr += out[q * 4];
          fg += out[q * 4 + 1];
          fb += out[q * 4 + 2];
          fn++;
        } else if (!updateAlpha && dist[q] > d) {
          fbR += out[q * 4];
          fbG += out[q * 4 + 1];
          fbB += out[q * 4 + 2];
          fbN++;
        }
      }
    }

    if (fn === 0 && fbN > 0) {
      fr = fbR;
      fg = fbG;
      fb = fbB;
      fn = fbN;
    }
    if (!fn) continue;

    fr /= fn;
    fg /= fn;
    fb /= fn;
    const vr = fr - kR;
    const vg = fg - kG;
    const vb = fb - kB;
    const len2 = vr * vr + vg * vg + vb * vb;
    if (len2 <= minKeyDistSq) continue;

    const cr = r - kR;
    const cg = g - kG;
    const cb = b - kB;
    const t = (cr * vr + cg * vg + cb * vb) / len2;
    const er = cr - t * vr;
    const eg = cg - t * vg;
    const eb = cb - t * vb;
    const residual = Math.sqrt(er * er + eg * eg + eb * eb);

    // Only trust the projection when C really lies near the K->F segment.
    if (t >= maxProjection || residual >= residualRatio * Math.sqrt(len2) + residualBias) {
      continue;
    }

    const af = clamp(t, 0, 1);
    if (updateAlpha) {
      const na = Math.round(255 * af);
      if (na < a) {
        a = na;
        if (af > 0.02) {
          r = clamp(Math.round((r - (1 - af) * kR) / af), 0, 255);
          g = clamp(Math.round((g - (1 - af) * kG) / af), 0, 255);
          b = clamp(Math.round((b - (1 - af) * kB) / af), 0, 255);
        }
      }
    } else {
      const denom = Math.max(af, minUnmixDenom);
      r = clamp(Math.round(fr + er / denom), 0, 255);
      g = clamp(Math.round(fg + eg / denom), 0, 255);
      b = clamp(Math.round(fb + eb / denom), 0, 255);
    }

    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }

  return out;
}

/**
 * Pure Chroma-Green Key (#00FF00) with smooth anti-aliased alpha, green despill, and
 * edge decontamination for JPEG 4:2:0 sheets.
 *
 * Pass 1 keys clear background and gives anti-aliased pixels a soft alpha.
 * Pass 2 measures the distance (up to 3px) from the keyed background, so it also reaches
 * the pixels that JPEG 4:2:0 chroma subsampling smears into lineart (dark olive, dark teal).
 * Pass 3 estimates the local foreground color from pixels further inside, unmixes each edge
 * pixel against it and the measured key color (green share becomes transparency, green removed),
 * then despills whatever green tint is left, strongest next to the background.
 */
export function chromaKeyGreen(src) {
  const W = src.width;
  const H = src.height;
  const NPX = W * H;
  const out = createEmpty(W, H);
  const keyMask = new Uint8Array(NPX);
  let keyR = 0, keyG = 0, keyB = 0, keyN = 0;

  for (let p = 0; p < NPX; p++) {
    const i = p * 4;
    let r = src.data[i];
    let g = src.data[i + 1];
    let b = src.data[i + 2];
    const maxRB = r > b ? r : b;
    const greenness = g - maxRB;
    if (greenness >= 58 && g >= 135) {
      keyMask[p] = 1;
      keyR += r; keyG += g; keyB += b; keyN++;
      continue;
    }
    let a = 255;
    if (greenness > 14 && g > 70) {
      const k = smoothstep(14, 58, greenness);
      a = Math.round(255 * (1 - k));
      if (a <= 4) {
        keyMask[p] = 1;
        continue;
      }
      const limitG = Math.min(g, Math.round(maxRB * 0.98 + 4));
      g = Math.round(g * (1 - k * 0.92) + limitG * (k * 0.92));
      if (a < 235) {
        const af = a / 255;
        g = clamp(Math.round((g - 255 * (1 - af) * 0.55) / Math.max(0.25, af)), 0, maxRB + 6);
      }
    }
    out.data[i] = r;
    out.data[i + 1] = g;
    out.data[i + 2] = b;
    out.data[i + 3] = a;
  }

  // Chebyshev distance from keyed background, capped at EDGE_RING (0 = background, 255 = far).
  const EDGE_RING = 3;
  const dist = new Uint8Array(NPX).fill(255);
  let frontier = [];
  for (let p = 0; p < NPX; p++) {
    if (keyMask[p]) {
      dist[p] = 0;
      frontier.push(p);
    }
  }
  for (let d = 1; d <= EDGE_RING && frontier.length; d++) {
    const next = [];
    for (const p of frontier) {
      const x = p % W;
      const y = (p - x) / W;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const q = yy * W + xx;
          if (dist[q] === 255) {
            dist[q] = d;
            next.push(q);
          }
        }
      }
    }
    frontier = next;
  }

  const kR = keyN ? keyR / keyN : 0;
  const kG = keyN ? keyG / keyN : 255;
  const kB = keyN ? keyB / keyN : 0;
  const DESPILL_KEEP = [0, 0.25, 0.5, 0.75];

  decontaminateEdges(out.data, W, H, {
    keyRgb: [kR, kG, kB],
    edgeRing: 2,
    fgRadius: EDGE_RING + 2,
    minAlpha: 1,
    maxAlpha: 255,
    interiorAlpha: 255,
    updateAlpha: true,
    inPlace: true,
    dist,
  });

  for (let p = 0; p < NPX; p++) {
    const d = dist[p];
    if (d === 0 || d > EDGE_RING) continue;
    const i = p * 4;
    if (out.data[i + 3] === 0) continue;
    const r = out.data[i];
    let g = out.data[i + 1];
    const b = out.data[i + 2];
    const maxRB = r > b ? r : b;
    if (g > maxRB + 4) {
      g = Math.round(maxRB + (g - maxRB) * DESPILL_KEEP[d]);
      out.data[i + 1] = g;
    }
  }
  return out;
}

/**
 * Turn one Nano Banana 3 layer sheet into an RGBA layer.
 *
 * mode 'auto' (default): sheets with real alpha pass through untouched (a copy, never re-keyed);
 *   opaque sheets go through chromaKeyGreen. A painted checkerboard throws, because keying it
 *   would bake the grid into the part.
 * mode 'native': require real alpha, throw otherwise.
 * mode 'chroma': always chroma-key (the previous behaviour).
 */
export function extractLayerAlpha(src, { mode = 'auto', minTransparentRatio = 0.01, label = 'sheet' } = {}) {
  if (mode === 'chroma') return chromaKeyGreen(src);
  if (hasNativeAlpha(src, { minTransparentRatio })) {
    const out = new PNG({ width: src.width, height: src.height });
    src.data.copy(out.data);
    return out;
  }
  if (detectFakeCheckerboard(src)) {
    throw new Error(
      `${label} has a painted checkerboard instead of real transparency. Regenerate it with the ` +
        '"true alpha channel, no checkerboard grid" prompt, or fall back to a #00FF00 sheet.'
    );
  }
  if (mode === 'native') {
    throw new Error(`${label} has no native alpha (fewer than ${minTransparentRatio * 100}% transparent pixels).`);
  }
  return chromaKeyGreen(src);
}

/**
 * Atomic pack writer: stages parts, avatar, and schema:2 rig.json into a temporary directory,
 * verifies every referenced PNG exists, and swaps into targetDir atomically.
 */
export function createAtomicPackWriter(targetDir, packId, width, height) {
  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = path.join(parentDir, `.${packId}.staging.${process.pid}.${Date.now()}`);
  const stagePartsDir = path.join(stageDir, 'parts');
  fs.mkdirSync(stagePartsDir, { recursive: true });

  const partsMeta = [];
  const compositePng = createEmpty(width, height);
  let nextZ = 0;

  function cropAndSave(png, id, pad = 2) {
    let { minX, minY, maxX, maxY } = alphaBounds(png, 6) ?? { minX: 0, minY: 0, maxX: -1, maxY: -1 };
    if (maxX < minX || maxY < minY) {
      minX = Math.floor(width / 2) - 1;
      minY = Math.floor(height / 4) - 1;
      maxX = minX + 3;
      maxY = minY + 3;
    }
    const x0 = Math.max(0, minX - pad);
    const y0 = Math.max(0, minY - pad);
    const x1 = Math.min(width - 1, maxX + pad);
    const y1 = Math.min(height - 1, maxY + pad);
    const srcW = Math.max(1, x1 - x0 + 1);
    const srcH = Math.max(1, y1 - y0 + 1);
    const cw = Math.max(2, srcW);
    const ch = Math.max(2, srcH);
    const cropped = new PNG({ width: cw, height: ch });
    for (let y = 0; y < srcH; y++) {
      const sy = y0 + y;
      if (sy >= height) continue;
      for (let x = 0; x < srcW; x++) {
        const sx = x0 + x;
        if (sx >= width) continue;
        const si = (sy * width + sx) * 4;
        const di = (y * cw + x) * 4;
        cropped.data[di] = png.data[si];
        cropped.data[di + 1] = png.data[si + 1];
        cropped.data[di + 2] = png.data[si + 2];
        cropped.data[di + 3] = png.data[si + 3];
      }
    }
    fs.writeFileSync(path.join(stagePartsDir, `${id}.png`), PNG.sync.write(cropped));
    return { x: x0, y: y0, w: srcW, h: srcH };
  }

  function compositeBounded(srcPng, dstBounds, opacity) {
    const x0 = Math.max(0, Math.floor(dstBounds.x));
    const y0 = Math.max(0, Math.floor(dstBounds.y));
    const x1 = Math.min(width - 1, Math.ceil(dstBounds.x + dstBounds.w) - 1);
    const y1 = Math.min(height - 1, Math.ceil(dstBounds.y + dstBounds.h) - 1);
    for (let y = y0; y <= y1; y++) {
      const v = (y + 0.5 - dstBounds.y) / dstBounds.h;
      if (v < 0 || v >= 1) continue;
      const sy = Math.min(srcPng.height - 1, Math.floor(v * srcPng.height));
      for (let x = x0; x <= x1; x++) {
        const u = (x + 0.5 - dstBounds.x) / dstBounds.w;
        if (u < 0 || u >= 1) continue;
        const sx = Math.min(srcPng.width - 1, Math.floor(u * srcPng.width));
        const si = (sy * srcPng.width + sx) * 4;
        const sa = (srcPng.data[si + 3] / 255) * opacity;
        if (sa <= 0.001) continue;
        const di = (y * width + x) * 4;
        const da = compositePng.data[di + 3] / 255;
        const oa = sa + da * (1 - sa);
        compositePng.data[di] = Math.round((srcPng.data[si] * sa + compositePng.data[di] * da * (1 - sa)) / oa);
        compositePng.data[di + 1] = Math.round((srcPng.data[si + 1] * sa + compositePng.data[di + 1] * da * (1 - sa)) / oa);
        compositePng.data[di + 2] = Math.round((srcPng.data[si + 2] * sa + compositePng.data[di + 2] * da * (1 - sa)) / oa);
        compositePng.data[di + 3] = Math.round(oa * 255);
      }
    }
  }

  function registerPart({
    id,
    name,
    nameZh,
    group,
    png,
    nativePng,
    bounds: logicalBounds,
    pivotPx,
    meshCols = 8,
    meshRows = 8,
    clipBy,
    clipInvert,
    maskOnly,
    ledGlow,
    blend,
    role,
    side,
    roleAs,
    rideHead,
    grip,
    drape,
    followBody,
    swing,
    strand,
    strandGroup,
    globeLayer,
    headAnchor,
    hairMode,
    angleOpacity,
    zAnchor,
    mesh,
    opacity = 1,
    visible = true,
    includeInSanity = true,
    cleanDust = false,
    dustThreshold = 7,
    autoCropNative = false,
    healPinholes = true,
  }) {
    let bounds;
    let sanitySheet = null;
    let sanityNative = null;

    if (nativePng !== undefined) {
      if (logicalBounds === undefined) {
        throw new Error(`registerPart("${id}"): nativePng requires logical bounds { x, y, w, h }`);
      }
      let workNative = nativePng;
      if (healPinholes !== false && /(?:^|_)sclera(?:$|_)/i.test(id)) {
        workNative = clonePng(nativePng);
        healScleraPinholes(workNative.data, workNative.width, workNative.height);
      }
      const saved = saveNativePart(stagePartsDir, id, workNative, logicalBounds, {
        cleanDust,
        dustThreshold,
        autoCropNative,
      });
      bounds = saved.bounds;
      if (png !== undefined) {
        sanitySheet = png;
      } else {
        sanityNative = workNative;
      }
    } else if (png !== undefined) {
      let workPng = png;
      if (cleanDust) {
        workPng = clonePng(png);
        cleanAlphaDust(workPng, dustThreshold);
      }
      bounds = cropAndSave(workPng, id, 2);
      sanitySheet = workPng;
    } else {
      throw new Error(`registerPart("${id}"): expected either png or nativePng + bounds`);
    }

    const meta = {
      id,
      name,
      nameZh,
      group,
      zIndex: nextZ++,
      pivot: [Number(pivotPx[0].toFixed(2)), Number(pivotPx[1].toFixed(2))],
      meshCols,
      meshRows,
      src: `./characters/${packId}/parts/${id}.png`,
      bounds,
      visible,
      opacity,
    };
    if (zAnchor !== undefined) meta.zAnchor = zAnchor;
    if (clipBy) meta.clipBy = clipBy;
    if (clipInvert !== undefined) meta.clipInvert = clipInvert;
    if (maskOnly !== undefined) meta.maskOnly = maskOnly;
    if (ledGlow !== undefined) meta.ledGlow = ledGlow;
    if (blend !== undefined) meta.blend = blend;
    if (role !== undefined) meta.role = role;
    if (side !== undefined) meta.side = side;
    if (roleAs !== undefined) meta.roleAs = roleAs;
    if (rideHead !== undefined) meta.rideHead = rideHead;
    if (grip) {
      const formattedGrip = {
        part: grip.part,
        at: [Number(grip.at[0].toFixed(2)), Number(grip.at[1].toFixed(2))],
      };
      if (grip.mode !== undefined) formattedGrip.mode = grip.mode;
      if (grip.at2 !== undefined) {
        formattedGrip.at2 = [Number(grip.at2[0].toFixed(2)), Number(grip.at2[1].toFixed(2))];
      }
      if (grip.part2 !== undefined) formattedGrip.part2 = grip.part2;
      meta.grip = formattedGrip;
    }
    if (drape !== undefined) meta.drape = drape;
    if (followBody !== undefined) meta.followBody = followBody;
    if (swing !== undefined) meta.swing = swing;
    if (strand !== undefined) meta.strand = strand;
    if (strandGroup !== undefined) meta.strandGroup = strandGroup;
    if (globeLayer !== undefined) meta.globeLayer = globeLayer;
    if (headAnchor !== undefined) meta.headAnchor = headAnchor;
    if (hairMode !== undefined) meta.hairMode = hairMode;
    if (angleOpacity !== undefined) meta.angleOpacity = angleOpacity;
    if (mesh !== undefined) meta.mesh = mesh;

    partsMeta.push(meta);
    if (includeInSanity && visible && opacity > 0) {
      if (sanitySheet) {
        for (let i = 0; i < width * height * 4; i += 4) {
          const sa = (sanitySheet.data[i + 3] / 255) * opacity;
          if (sa <= 0.001) continue;
          const da = compositePng.data[i + 3] / 255;
          const oa = sa + da * (1 - sa);
          compositePng.data[i] = Math.round((sanitySheet.data[i] * sa + compositePng.data[i] * da * (1 - sa)) / oa);
          compositePng.data[i + 1] = Math.round((sanitySheet.data[i + 1] * sa + compositePng.data[i + 1] * da * (1 - sa)) / oa);
          compositePng.data[i + 2] = Math.round((sanitySheet.data[i + 2] * sa + compositePng.data[i + 2] * da * (1 - sa)) / oa);
          compositePng.data[i + 3] = Math.round(oa * 255);
        }
      } else if (sanityNative) {
        compositeBounded(sanityNative, logicalBounds, opacity);
      }
    }
  }

  function writeAvatar(avatarPng) {
    fs.writeFileSync(path.join(stageDir, 'avatar.png'), PNG.sync.write(avatarPng));
  }

  function commit(manifestHeader, sanityOutPath = null) {
    const sortedParts = [...partsMeta].sort((a, b) => a.zIndex - b.zIndex);
    const rig = {
      schema: 2,
      ...manifestHeader,
      canvasWidth: width,
      canvasHeight: height,
      parts: sortedParts,
    };
    fs.writeFileSync(path.join(stageDir, 'rig.json'), JSON.stringify(rig, null, 2));

    // Verify all parts exist before swapping
    for (const p of sortedParts) {
      const f = path.join(stagePartsDir, `${p.id}.png`);
      if (!fs.existsSync(f)) throw new Error(`Staging verification failed: missing ${f}`);
    }

    if (fs.existsSync(targetDir)) {
      const backupDir = path.join(parentDir, `.${packId}.backup.${process.pid}.${Date.now()}`);
      fs.renameSync(targetDir, backupDir);
      try {
        fs.renameSync(stageDir, targetDir);
      } catch (err) {
        fs.renameSync(backupDir, targetDir);
        throw err;
      }
      fs.rmSync(backupDir, { recursive: true, force: true });
    } else {
      fs.renameSync(stageDir, targetDir);
    }

    if (sanityOutPath) {
      fs.writeFileSync(sanityOutPath, PNG.sync.write(compositePng));
    }
    return rig;
  }

  function abort() {
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  return { registerPart, writeAvatar, commit, abort };
}

export {
  ANATOMY_SCHEMA_VERSION,
  auditAnatomyContract,
  deriveAnatomyRigPatch,
  measureRigGeometry,
  validateAnatomy,
} from './anatomy.mjs';
