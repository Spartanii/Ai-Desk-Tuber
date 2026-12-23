import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { resolveRole } from 'banana-live2d-player';
import {
  MAX_PART_DIM_HARD,
  PACK_VRAM_HARD_BYTES,
  PACK_VRAM_WARN_BYTES,
} from '../perf-budget-config.mjs';
import { resolvePartFile } from '../packPaths.mjs';
import { auditAnatomyContract, measureRigGeometry } from './anatomy.mjs';

const MiB = 1024 * 1024;

export const KNOWN_ROOT_KEYS = new Set([
  'schema',
  'format',
  'modelName',
  'version',
  'canvasWidth',
  'canvasHeight',
  'headPivot',
  'neckPivot',
  'eyeLCenter',
  'eyeRCenter',
  'mouthCenter',
  'parts',
  'bust',
  'faceTurn',
  'headRange',
  'hairHang',
  'jawMesh',
  'mouth',
  'head9Axis',
  'deformers',
  'mirrorAxisX',
  'physics',
  'expressions',
  'visemes',
  'blends',
  'glue',
  'armSwing',
]);

export const KNOWN_PART_KEYS = new Set([
  'id',
  'name',
  'nameZh',
  'group',
  'zIndex',
  'zAnchor',
  'pivot',
  'meshCols',
  'meshRows',
  'src',
  'bounds',
  'visible',
  'opacity',
  'clipBy',
  'clipInvert',
  'maskOnly',
  'ledGlow',
  'blend',
  'rideHead',
  'roleAs',
  'grip',
  'angleOpacity',
  'role',
  'side',
  'mesh',
  'drape',
  'followBody',
  'hairMode',
  'swing',
  'strandGroup',
  'strand',
  'globeLayer',
  'headAnchor',
]);

const VALID_HAIR_MODE_ROLES = new Set(['hair_bangs', 'hair_side']);
const VALID_HAIR_MODES = new Set(['hang', 'tuft']);
const PROP_HAND_TOKEN_RE = /(?:^|[_-])hand\d*(?:[_-]|$)/;

export const DEFAULT_AUDIT_OPTIONS = {
  gridWidth: 256,
  overlapWarn: 0.45,
  rgbDiffMax: 28,
  alphaMaskThreshold: 48,
  dustThreshold: 7,
  dustPixelWarn: 32,
  dustRatioWarn: 0.05,
  dustInflateWarnPx: 4,
  scleraAlphaThreshold: 200,
  eyeYMinRatio: 0.2,
  eyeYMaxRatio: 0.36,
  maxPartDimHard: MAX_PART_DIM_HARD,
  packVramWarnBytes: PACK_VRAM_WARN_BYTES,
  packVramHardBytes: PACK_VRAM_HARD_BYTES,
};

function formatMiB(bytes) {
  return `${(bytes / MiB).toFixed(2)} MiB`;
}

function isWithinDir(parentAbs, childAbs) {
  const rel = path.relative(parentAbs, childAbs);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolvePartFilePath(rigDirAbs, rawSrc) {
  const raw = String(rawSrc || '');
  const cleanSrc = raw.split(/[?#]/, 1)[0].trim();
  if (!cleanSrc) return { kind: 'invalid', cleanSrc };
  const resolved = resolvePartFile({ rigFile: path.join(rigDirAbs, 'rig.json'), src: raw });
  if (resolved.kind === 'remote') return { kind: 'remote', cleanSrc: resolved.cleanSrc };
  if (resolved.kind === 'unsafe') return { kind: 'unsafe', cleanSrc: resolved.cleanSrc };
  if (resolved.kind === 'local') {
    return {
      kind: 'local',
      cleanSrc: resolved.cleanSrc,
      filePath: resolved.filePath,
      ext: path.extname(resolved.filePath).toLowerCase(),
    };
  }
  const stripped = resolved.cleanSrc.replace(/^(?:\.\/)+/, '');
  const fallback = path.resolve(rigDirAbs, 'parts', path.basename(stripped));
  if (isWithinDir(rigDirAbs, fallback) && fs.existsSync(fallback)) {
    try {
      if (isWithinDir(fs.realpathSync(rigDirAbs), fs.realpathSync(fallback)) && fs.statSync(fallback).isFile()) {
        return {
          kind: 'local',
          cleanSrc: resolved.cleanSrc,
          filePath: fallback,
          ext: path.extname(fallback).toLowerCase(),
        };
      }
    } catch {
      return { kind: 'unsafe', cleanSrc: resolved.cleanSrc };
    }
  }
  return { kind: 'missing', cleanSrc: resolved.cleanSrc, ext: path.extname(resolved.cleanSrc).toLowerCase() };
}

function resolveCanvasY(pair, schema, canvasHeight) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const y = Number(pair[1]);
  if (!Number.isFinite(y)) return null;
  if (schema === 2 || y > 1.5) return y;
  return y * canvasHeight;
}

function isBackHairId(id) {
  return /^(?:back_hair|hair_back|rear_hair|hair_rear)(?:_|$)/i.test(id);
}

function isFrontOrSideHairId(id) {
  return /^(?:hair_side|hair_bangs|bangs|ahoge|hair_front|hair_top|hair_tuft)/i.test(id);
}

function isFaceOverlayId(id) {
  return /^(?:eye_|brow_|mouth_|blush_|nose(?:_|$)|ear_|lips?|teeth|tongue)/i.test(id);
}

function isAlternateStatePartId(id) {
  return /(?:_closed|_pout|_happy|_smile|_sad|_angry|_starry|_shock|_lip_open)(?:_|$)/i.test(id);
}

function isBodyBaseId(id) {
  return id === 'body_inner' || id === 'body_base';
}

function isShadowOrGlowOverlayId(id) {
  return /(?:_shadow|_glow|_highlight)(?:_|$)/i.test(id);
}

function shouldCompareOverlapPair(partA, partB) {
  if (partA.clipBy === partB.id || partB.clipBy === partA.id) return false;
  if (partA.clipBy && partB.clipBy && partA.clipBy === partB.clipBy) return false;
  if (isAlternateStatePartId(partA.id) || isAlternateStatePartId(partB.id)) return false;
  if (isShadowOrGlowOverlayId(partA.id) || isShadowOrGlowOverlayId(partB.id)) return false;

  const gA = partA.group;
  const gB = partB.group;

  if (gA === 'hair' && gB === 'hair') {
    if (
      (isBackHairId(partA.id) && isFrontOrSideHairId(partB.id)) ||
      (isBackHairId(partB.id) && isFrontOrSideHairId(partA.id))
    ) {
      return false;
    }
    return true;
  }

  const isBodyClothingA = gA === 'body' || gA === 'accessory';
  const isBodyClothingB = gB === 'body' || gB === 'accessory';
  if (isBodyClothingA && isBodyClothingB) {
    if (isBodyBaseId(partA.id) || isBodyBaseId(partB.id)) return false;
    return true;
  }

  if (gA === gB && (gA === 'head' || gA === 'face')) {
    if (
      (partA.id === 'face_base' && isFaceOverlayId(partB.id)) ||
      (partB.id === 'face_base' && isFaceOverlayId(partA.id))
    ) {
      return false;
    }
    return true;
  }

  return false;
}

function projectPartToGrid(png, bounds, canvasWidth, canvasHeight, gridW, gridH, alphaMaskThreshold) {
  const gx0 = Math.max(0, Math.floor((bounds.x / canvasWidth) * gridW));
  const gy0 = Math.max(0, Math.floor((bounds.y / canvasHeight) * gridH));
  const gx1 = Math.min(gridW - 1, Math.ceil(((bounds.x + bounds.w) / canvasWidth) * gridW) - 1);
  const gy1 = Math.min(gridH - 1, Math.ceil(((bounds.y + bounds.h) / canvasHeight) * gridH) - 1);
  if (gx1 < gx0 || gy1 < gy0) return null;

  const gw = gx1 - gx0 + 1;
  const gh = gy1 - gy0 + 1;
  const mask = new Uint8Array(gw * gh);
  const rgb = new Uint8Array(gw * gh * 3);
  let area = 0;

  for (let gy = gy0; gy <= gy1; gy++) {
    const ly = ((gy + 0.5) / gridH) * canvasHeight;
    const v = (ly - bounds.y) / bounds.h;
    if (v < 0 || v >= 1) continue;
    const py = Math.min(png.height - 1, Math.floor(v * png.height));
    const rowOut = (gy - gy0) * gw;

    for (let gx = gx0; gx <= gx1; gx++) {
      const lx = ((gx + 0.5) / gridW) * canvasWidth;
      const u = (lx - bounds.x) / bounds.w;
      if (u < 0 || u >= 1) continue;
      const px = Math.min(png.width - 1, Math.floor(u * png.width));
      const si = (py * png.width + px) * 4;
      if (png.data[si + 3] >= alphaMaskThreshold) {
        const cell = rowOut + (gx - gx0);
        mask[cell] = 1;
        rgb[cell * 3] = png.data[si];
        rgb[cell * 3 + 1] = png.data[si + 1];
        rgb[cell * 3 + 2] = png.data[si + 2];
        area++;
      }
    }
  }

  return area > 0 ? { gx0, gy0, gx1, gy1, gw, gh, mask, rgb, area } : null;
}

function measureGridOverlap(projA, projB) {
  const ix0 = Math.max(projA.gx0, projB.gx0);
  const iy0 = Math.max(projA.gy0, projB.gy0);
  const ix1 = Math.min(projA.gx1, projB.gx1);
  const iy1 = Math.min(projA.gy1, projB.gy1);
  if (ix1 < ix0 || iy1 < iy0) return null;

  let intersection = 0;
  let sumDiff = 0;

  for (let gy = iy0; gy <= iy1; gy++) {
    const rowA = (gy - projA.gy0) * projA.gw;
    const rowB = (gy - projB.gy0) * projB.gw;
    for (let gx = ix0; gx <= ix1; gx++) {
      const idxA = rowA + (gx - projA.gx0);
      if (!projA.mask[idxA]) continue;
      const idxB = rowB + (gx - projB.gx0);
      if (!projB.mask[idxB]) continue;
      intersection++;
      const cA = idxA * 3;
      const cB = idxB * 3;
      sumDiff +=
        (Math.abs(projA.rgb[cA] - projB.rgb[cB]) +
          Math.abs(projA.rgb[cA + 1] - projB.rgb[cB + 1]) +
          Math.abs(projA.rgb[cA + 2] - projB.rgb[cB + 2])) /
        3;
    }
  }

  if (intersection === 0) return null;
  const minArea = Math.min(projA.area, projB.area);
  return {
    intersection,
    minArea,
    overlapRatio: intersection / minArea,
    meanRgbDiff: sumDiff / intersection,
  };
}

function inspectAlphaDust(png, dustThreshold) {
  const { width: W, height: H, data } = png;
  let dustCount = 0;
  let rawMinX = W, rawMinY = H, rawMaxX = -1, rawMaxY = -1;
  let cleanMinX = W, cleanMinY = H, cleanMaxX = -1, cleanMaxY = -1;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const a = data[(y * W + x) * 4 + 3];
      if (a === 0) continue;
      if (x < rawMinX) rawMinX = x;
      if (x > rawMaxX) rawMaxX = x;
      if (y < rawMinY) rawMinY = y;
      if (y > rawMaxY) rawMaxY = y;

      if (a <= dustThreshold) {
        dustCount++;
      } else {
        if (x < cleanMinX) cleanMinX = x;
        if (x > cleanMaxX) cleanMaxX = x;
        if (y < cleanMinY) cleanMinY = y;
        if (y > cleanMaxY) cleanMaxY = y;
      }
    }
  }

  const hasRaw = rawMaxX >= rawMinX;
  const hasClean = cleanMaxX >= cleanMinX;
  const totalPixels = W * H;
  const dustRatio = totalPixels > 0 ? dustCount / totalPixels : 0;
  let inflatePx = 0;
  if (hasRaw && hasClean) {
    inflatePx = Math.max(
      cleanMinX - rawMinX,
      rawMaxX - cleanMaxX,
      cleanMinY - rawMinY,
      rawMaxY - cleanMaxY
    );
  }
  return { dustCount, dustRatio, hasRaw, hasClean, inflatePx };
}

function countEnclosedScleraPinholes(png, alphaThreshold) {
  const { width: W, height: H, data } = png;
  const n = W * H;
  if (n === 0) return 0;

  const transparent = new Uint8Array(n);
  let transparentTotal = 0;
  for (let p = 0; p < n; p++) {
    if (data[p * 4 + 3] < alphaThreshold) {
      transparent[p] = 1;
      transparentTotal++;
    }
  }
  if (transparentTotal === 0 || transparentTotal === n) return 0;

  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  const enqueue = (p) => {
    if (transparent[p] && !visited[p]) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < W; x++) {
    enqueue(x);
    enqueue((H - 1) * W + x);
  }
  for (let y = 1; y < H - 1; y++) {
    enqueue(y * W);
    enqueue(y * W + (W - 1));
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % W;
    const y = (p - x) / W;
    if (x > 0) enqueue(p - 1);
    if (x + 1 < W) enqueue(p + 1);
    if (y > 0) enqueue(p - W);
    if (y + 1 < H) enqueue(p + W);
  }

  return transparentTotal - tail;
}

/**
 * Audit a Live2D rig directory (`rig.json` + referenced part textures) for layer overlap,
 * alpha dust, sclera interior pinholes, semantic naming/clipping pitfalls, framing, and VRAM/dimension budgets.
 */
export function auditRigDirectory(rigDir, opts = {}) {
  const cfg = { ...DEFAULT_AUDIT_OPTIONS, ...opts };
  const rigDirAbs = path.resolve(rigDir);
  const rigJsonPath = path.join(rigDirAbs, 'rig.json');

  const errors = [];
  const warnings = [];
  const notes = [];
  const metrics = {
    canvasWidth: 0,
    canvasHeight: 0,
    partCount: 0,
    pngPartCount: 0,
    webpPartCount: 0,
    remotePartCount: 0,
    maxDim: 0,
    vramMipBytes: 0,
    eyeYRatio: null,
    overlapPairsChecked: 0,
  };

  if (!fs.existsSync(rigJsonPath)) {
    errors.push({
      code: 'MISSING_RIG_JSON',
      message: 'Missing rig.json in target directory',
    });
    return { ok: false, errors, warnings, notes, metrics };
  }

  let rig;
  try {
    rig = JSON.parse(fs.readFileSync(rigJsonPath, 'utf-8'));
  } catch (err) {
    errors.push({
      code: 'INVALID_RIG_JSON',
      message: `Invalid JSON in rig.json: ${err.message}`,
    });
    return { ok: false, errors, warnings, notes, metrics };
  }

  const schema = rig.schema === 2 ? 2 : 1;
  const canvasWidth = Number(rig.canvasWidth);
  const canvasHeight = Number(rig.canvasHeight);
  if (!Number.isFinite(canvasWidth) || canvasWidth <= 0 || !Number.isFinite(canvasHeight) || canvasHeight <= 0) {
    errors.push({
      code: 'INVALID_CANVAS_DIMENSIONS',
      message: `Invalid canvas dimensions in rig.json (${rig.canvasWidth}x${rig.canvasHeight})`,
    });
    return { ok: false, errors, warnings, notes, metrics };
  }

  if (!Array.isArray(rig.parts)) {
    errors.push({
      code: 'INVALID_RIG_PARTS',
      message: 'rig.json is missing a parts array',
    });
    return { ok: false, errors, warnings, notes, metrics };
  }

  metrics.canvasWidth = canvasWidth;
  metrics.canvasHeight = canvasHeight;
  metrics.partCount = rig.parts.length;

  // Root-level schema hygiene checks against banana-live2d-player
  const unknownRootKeys = Object.keys(rig).filter((k) => !KNOWN_ROOT_KEYS.has(k));
  if (unknownRootKeys.length > 0) {
    warnings.push({
      code: 'UNKNOWN_ROOT_KEY',
      message:
        `rig.json contains unknown/ignored root key(s) under banana-live2d-player: ${unknownRootKeys.join(', ')}`,
      details: { keys: unknownRootKeys },
    });
  }

  if (
    rig.physics !== undefined &&
    rig.physics !== null &&
    typeof rig.physics === 'object' &&
    rig.physics.chains !== undefined &&
    !Array.isArray(rig.physics.chains)
  ) {
    errors.push({
      code: 'LEGACY_PHYSICS_CHAINS_OBJECT',
      message:
        'rig.json "physics.chains" must be an array of PhysicsChainSpec entries (banana-live2d-player@0.11+ rejects legacy object-keyed maps)',
    });
  }

  // Eye vertical framing check (mobile drawer clearance advisory)
  const eyeLY = resolveCanvasY(rig.eyeLCenter, schema, canvasHeight);
  const eyeRY = resolveCanvasY(rig.eyeRCenter, schema, canvasHeight);
  if (eyeLY !== null && eyeRY !== null) {
    const eyeYRatio = ((eyeLY + eyeRY) * 0.5) / canvasHeight;
    metrics.eyeYRatio = Number(eyeYRatio.toFixed(4));
    if (eyeYRatio < cfg.eyeYMinRatio || eyeYRatio > cfg.eyeYMaxRatio) {
      warnings.push({
        code: 'EYE_FRAMING_OUT_OF_RANGE',
        message:
          `Eye vertical framing ratio ${eyeYRatio.toFixed(3)} is outside [${cfg.eyeYMinRatio.toFixed(2)}, ${cfg.eyeYMaxRatio.toFixed(2)}] ` +
          '(may clip head or sink behind mobile drawer)',
        details: { eyeYRatio: metrics.eyeYRatio, min: cfg.eyeYMinRatio, max: cfg.eyeYMaxRatio },
      });
    }
  }

  // Long hair gravity recommendation (visible hair extending past V > 1.6 eye spans without hairHang / faceTurn)
  const geom = measureRigGeometry(rig);
  metrics.maxHairV = geom.maxHairV;
  if (geom.maxHairV > 1.6 && rig.hairHang === undefined && !rig.faceTurn) {
    warnings.push({
      code: 'HAIR_HANG_RECOMMENDED',
      message:
        `Visible hair reaches V=${geom.maxHairV.toFixed(2)} (> 1.6 eye spans) without "hairHang" or "faceTurn"; ` +
        'declare "hairHang" (e.g. 0.65..0.92) or "faceTurn": { "chinHeight": ..., "hairModel": "analytic" } so long hair hangs naturally on head tilt',
      details: {
        maxHairV: geom.maxHairV,
        longHairParts: geom.longHairParts,
      },
    });
  }

  const partIds = new Set(
    rig.parts
      .map((p) => (typeof p?.id === 'string' && p.id ? p.id : null))
      .filter(Boolean)
  );

  const gridW = Math.max(16, Math.min(cfg.gridWidth, Math.round(canvasWidth)));
  const gridH = Math.max(16, Math.round((canvasHeight / canvasWidth) * gridW));
  const minOverlapArea = Math.max(4, Math.floor(gridW * gridH * 0.0002));

  const seenPngFiles = new Set();
  const decodedCache = new Map();
  const projectedParts = [];
  let rawVramMipBytes = 0;

  for (const part of rig.parts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      const kind = part === null ? 'null' : Array.isArray(part) ? 'array' : typeof part;
      errors.push({
        code: 'INVALID_PART_ENTRY',
        message: `rig.parts entry must be a non-null object (got ${kind})`,
      });
      continue;
    }
    const partId = typeof part.id === 'string' && part.id ? part.id : '<unknown>';
    const resolvedRoleInfo =
      part && typeof part === 'object' && partId !== '<unknown>'
        ? resolveRole({
            id: partId,
            group: part.group,
            role: part.role,
            side: part.side,
            roleAs: part.roleAs,
          })
        : { role: 'fallback_body', side: 0, borrowed: false, named: true };
    const resolvedRole = resolvedRoleInfo.role;

    // Part-level schema hygiene checks
    if (part && typeof part === 'object') {
      const unknownPartKeys = Object.keys(part).filter((k) => !KNOWN_PART_KEYS.has(k));
      if (unknownPartKeys.length > 0) {
        warnings.push({
          code: 'UNKNOWN_PART_KEY',
          partId,
          message:
            `Part "${partId}" contains unknown/ignored key(s) under banana-live2d-player: ${unknownPartKeys.join(', ')}`,
          details: { keys: unknownPartKeys },
        });
      }
    }

    if (typeof part?.clipBy === 'string' && part.clipBy.length > 0 && !partIds.has(part.clipBy)) {
      errors.push({
        code: 'CLIPBY_TARGET_MISSING',
        partId,
        message: `Part "${partId}" sets clipBy="${part.clipBy}", which does not match any part id in rig.json`,
        details: { targetId: part.clipBy },
      });
    }

    if (part?.grip && typeof part.grip === 'object') {
      if (typeof part.grip.part === 'string' && part.grip.part.length > 0 && !partIds.has(part.grip.part)) {
        errors.push({
          code: 'GRIP_TARGET_MISSING',
          partId,
          message: `Part "${partId}" sets grip.part="${part.grip.part}", which does not match any part id in rig.json`,
          details: { targetId: part.grip.part, field: 'grip.part' },
        });
      }
      if (typeof part.grip.part2 === 'string' && part.grip.part2.length > 0 && !partIds.has(part.grip.part2)) {
        errors.push({
          code: 'GRIP_TARGET_MISSING',
          partId,
          message: `Part "${partId}" sets grip.part2="${part.grip.part2}", which does not match any part id in rig.json`,
          details: { targetId: part.grip.part2, field: 'grip.part2' },
        });
      }
    }

    if (part?.hairMode !== undefined) {
      if (!VALID_HAIR_MODES.has(part.hairMode) || !VALID_HAIR_MODE_ROLES.has(resolvedRole)) {
        errors.push({
          code: 'INVALID_HAIR_MODE_ROLE',
          partId,
          message:
            `Part "${partId}" sets hairMode=${JSON.stringify(part.hairMode)} with resolved role "${resolvedRole}"; ` +
            'hairMode ("hang" | "tuft") is only valid on hair_bangs or hair_side roles',
          details: { hairMode: part.hairMode, resolvedRole },
        });
      }
    }

    // Semantic checks on metadata (independent of texture format)
    if (/(?:teeth_upper|fang|canine)/i.test(partId) && typeof part.clipBy === 'string' && part.clipBy.includes('mouth_cavity')) {
      warnings.push({
        code: 'TEETH_UPPER_CLIPPED',
        partId,
        message:
          `Part "${partId}" is clipped by "${part.clipBy}"; overhanging upper teeth or fangs will be clipped — ` +
          'leave overhanging fangs/upper teeth unclipped and z-ordered above mouth_cavity',
      });
    }

    if (
      /(?:^|_)tail(?:$|_)/i.test(partId) &&
      !part.role &&
      !part.roleAs &&
      (resolvedRole === 'fallback_body' || resolvedRole === 'body_generic')
    ) {
      warnings.push({
        code: 'TAIL_UNCLASSIFIED',
        partId,
        message:
          `Part "${partId}" resolved to "${resolvedRole}" without explicit role (only whale_tail* auto-matches tail physics); ` +
          'add explicit "role": "tail" so it receives 3-stage tail physics',
        details: { resolvedRole },
      });
    }

    if (part.attach !== undefined) {
      warnings.push({
        code: 'DEPRECATED_PART_ATTACH',
        partId,
        message: `Part "${partId}" uses removed "attach" field (ignored by banana-live2d-player@0.10.0+); declare explicit "role" (e.g. "prop_head", "prop_hand", "prop_float") instead`,
      });
    }

    if (part.glowOverlay !== undefined) {
      warnings.push({
        code: 'DEPRECATED_GLOW_OVERLAY',
        partId,
        message: `Part "${partId}" uses removed "glowOverlay" field (ignored by banana-live2d-player@0.10.0+); use boolean "ledGlow" instead`,
      });
    }

    if (
      partId.startsWith('prop_') &&
      !part.role &&
      !part.roleAs &&
      partId.includes('hand') &&
      !PROP_HAND_TOKEN_RE.test(partId)
    ) {
      warnings.push({
        code: 'PROP_HAND_SUBSTRING',
        partId,
        message:
          `Prop "${partId}" contains non-word-boundary "hand" substring; in banana-live2d-player@0.11+ only word-boundary "hand" tokens ` +
          '(e.g. prop_hand_*) auto-match "prop_hand", so this resolves to "prop_float" — rename or set explicit "role" ("prop_hand" or "prop_float")',
      });
    }

    const isCatEarRole =
      part.role === 'cat_ear' ||
      (!part.role &&
        !part.roleAs &&
        (partId.startsWith('cat_ear_L') || partId.startsWith('cat_ear_R')));
    if (isCatEarRole && part.ledGlow === undefined) {
      notes.push(
        `Part "${partId}" omits ledGlow; procedural cat-ear LED glow follows rig/preset ParamCatEarGlow unless ledGlow: true/false or role: "head_fin" (head_fin_*) is set.`
      );
    }

    const resolved = resolvePartFilePath(rigDirAbs, part.src);
    if (resolved.kind === 'remote') {
      metrics.remotePartCount++;
      continue;
    }
    if (resolved.kind === 'invalid' || resolved.kind === 'unsafe') {
      errors.push({
        code: 'INVALID_PART_SRC',
        partId,
        message: `Invalid or unsafe part src on "${partId}": ${String(part.src)}`,
      });
      continue;
    }
    if (resolved.kind === 'missing') {
      errors.push({
        code: 'MISSING_PART_FILE',
        partId,
        message: `Missing texture file for part "${partId}": ${resolved.cleanSrc}`,
      });
      continue;
    }

    if (resolved.ext === '.webp') {
      metrics.webpPartCount++;
      continue;
    }

    if (resolved.ext !== '.png') {
      notes.push(`Skipped pixel inspection for non-PNG part "${partId}" (${resolved.ext || 'no extension'}).`);
      continue;
    }

    let png = decodedCache.get(resolved.filePath);
    if (!png) {
      try {
        png = PNG.sync.read(fs.readFileSync(resolved.filePath));
        decodedCache.set(resolved.filePath, png);
      } catch (err) {
        errors.push({
          code: 'CORRUPT_PNG',
          partId,
          message: `Failed to decode PNG for part "${partId}": ${err.message}`,
        });
        continue;
      }
    }

    metrics.pngPartCount++;

    if (!seenPngFiles.has(resolved.filePath)) {
      seenPngFiles.add(resolved.filePath);
      const partMaxDim = Math.max(png.width, png.height);
      if (partMaxDim > metrics.maxDim) metrics.maxDim = partMaxDim;

      if (png.width > cfg.maxPartDimHard || png.height > cfg.maxPartDimHard) {
        errors.push({
          code: 'PART_DIM_EXCEEDED',
          partId,
          message: `Part "${partId}" texture is ${png.width}x${png.height} (hard limit: ${cfg.maxPartDimHard}px)`,
          details: { width: png.width, height: png.height, limit: cfg.maxPartDimHard },
        });
      }

      rawVramMipBytes += (png.width * png.height * 4 * 4) / 3;
    }

    // Stray alpha dust check
    const dust = inspectAlphaDust(png, cfg.dustThreshold);
    const hasDenseDust = dust.dustCount >= cfg.dustPixelWarn && dust.dustRatio >= cfg.dustRatioWarn;
    if ((dust.dustCount > 0 && !dust.hasClean) || dust.inflatePx >= cfg.dustInflateWarnPx || hasDenseDust) {
      warnings.push({
        code: 'ALPHA_DUST',
        partId,
        message:
          `Part "${partId}" has ${dust.dustCount} stray alpha-dust pixel(s) (${(dust.dustRatio * 100).toFixed(1)}%, alpha 1..${cfg.dustThreshold})` +
          (dust.inflatePx > 0 ? ` inflating bounds by ${dust.inflatePx}px` : ''),
        details: {
          dustCount: dust.dustCount,
          dustRatio: Number(dust.dustRatio.toFixed(4)),
          inflatePx: dust.inflatePx,
          threshold: cfg.dustThreshold,
        },
      });
    }

    // Sclera interior pinhole check
    if (/(?:^|_)sclera(?:$|_)/i.test(partId)) {
      const pinholeCount = countEnclosedScleraPinholes(png, cfg.scleraAlphaThreshold);
      if (pinholeCount > 0) {
        warnings.push({
          code: 'SCLERA_PINHOLE',
          partId,
          message:
            `Sclera part "${partId}" has ${pinholeCount} enclosed interior transparent pixel(s) ` +
            `(alpha < ${cfg.scleraAlphaThreshold}) that can punch holes through clipBy iris/highlight layers`,
          remediation:
            `Regenerate "${partId}" via NB3 so the sclera interior stays opaque with no pinholes (alpha >= ${cfg.scleraAlphaThreshold}): ` +
            `uv run scripts/nb3-batch-split/batch_split.py <master> --out <dir> --part ${partId} ` +
            '--prompt "Complete solid opaque sclera with no interior holes; match original shading."',
          details: { pinholeCount, threshold: cfg.scleraAlphaThreshold },
        });
      }
    }

    // Project visible part into comparison grid for duplicate-overlap audit
    const isVisible = part.visible !== false && (part.opacity === undefined || Number(part.opacity) > 0);
    if (
      isVisible &&
      part.bounds &&
      Number.isFinite(part.bounds.x) &&
      Number.isFinite(part.bounds.y) &&
      Number.isFinite(part.bounds.w) &&
      Number.isFinite(part.bounds.h) &&
      part.bounds.w > 0 &&
      part.bounds.h > 0
    ) {
      const proj = projectPartToGrid(
        png,
        part.bounds,
        canvasWidth,
        canvasHeight,
        gridW,
        gridH,
        cfg.alphaMaskThreshold
      );
      if (proj && proj.area >= minOverlapArea) {
        projectedParts.push({ part, proj });
      }
    }
  }

  // Pairwise duplicate / unseparated overlap check
  for (let i = 0; i < projectedParts.length; i++) {
    const a = projectedParts[i];
    for (let j = i + 1; j < projectedParts.length; j++) {
      const b = projectedParts[j];
      if (!shouldCompareOverlapPair(a.part, b.part)) continue;
      metrics.overlapPairsChecked++;

      const overlap = measureGridOverlap(a.proj, b.proj);
      if (!overlap) continue;
      if (overlap.overlapRatio >= cfg.overlapWarn && overlap.meanRgbDiff < cfg.rgbDiffMax) {
        const lower = (Number(a.part.zIndex) || 0) <= (Number(b.part.zIndex) || 0) ? a.part.id : b.part.id;
        const upper = lower === a.part.id ? b.part.id : a.part.id;
        warnings.push({
          code: 'DUPLICATE_OVERLAP_PAIR',
          pair: [a.part.id, b.part.id],
          message:
            `High-overlap similar layer pair "${a.part.id}" <-> "${b.part.id}": ` +
            `${(overlap.overlapRatio * 100).toFixed(1)}% overlap, mean RGB diff ${overlap.meanRgbDiff.toFixed(1)} ` +
            '(possible unseparated duplicate causing ghosting during sway)',
          remediation:
            `Regenerate "${lower}" via NB3 with "${upper}" removed (or delete one part if both are the same element): ` +
            `uv run scripts/nb3-batch-split/batch_split.py <master> --out <dir> --part ${lower} ` +
            `--prompt "Remove ${upper} completely and paint continuous ${lower} texture underneath."`,
          details: {
            overlapRatio: Number(overlap.overlapRatio.toFixed(4)),
            meanRgbDiff: Number(overlap.meanRgbDiff.toFixed(2)),
            intersection: overlap.intersection,
            minArea: overlap.minArea,
          },
        });
      }
    }
  }

  // Pack VRAM budget check
  metrics.vramMipBytes = Math.round(rawVramMipBytes);
  if (metrics.vramMipBytes > cfg.packVramHardBytes) {
    errors.push({
      code: 'PACK_VRAM_HARD',
      message: `Estimated mipmapped VRAM ${formatMiB(metrics.vramMipBytes)} exceeds hard limit ${formatMiB(cfg.packVramHardBytes)}`,
      details: { vramMipBytes: metrics.vramMipBytes, limit: cfg.packVramHardBytes },
    });
  } else if (metrics.vramMipBytes > cfg.packVramWarnBytes) {
    warnings.push({
      code: 'PACK_VRAM_WARN',
      message: `Estimated mipmapped VRAM ${formatMiB(metrics.vramMipBytes)} exceeds advisory threshold ${formatMiB(cfg.packVramWarnBytes)}`,
      details: { vramMipBytes: metrics.vramMipBytes, threshold: cfg.packVramWarnBytes },
    });
  }

  // Optional Phase 0 anatomy.json contract validation
  if (cfg.anatomy !== undefined || cfg.anatomyPath) {
    let anatomyObj = cfg.anatomy;
    if (anatomyObj === undefined && cfg.anatomyPath) {
      const anatomyAbs = path.resolve(cfg.anatomyPath);
      if (!fs.existsSync(anatomyAbs)) {
        errors.push({
          code: 'MISSING_ANATOMY_FILE',
          message: `Missing anatomy contract file: ${cfg.anatomyPath}`,
        });
      } else {
        try {
          anatomyObj = JSON.parse(fs.readFileSync(anatomyAbs, 'utf-8'));
        } catch (err) {
          errors.push({
            code: 'INVALID_ANATOMY_JSON',
            message: `Invalid JSON in anatomy file "${cfg.anatomyPath}": ${err.message}`,
          });
        }
      }
    }
    if (anatomyObj !== undefined) {
      const contract = auditAnatomyContract(anatomyObj, rig);
      errors.push(...contract.errors);
      warnings.push(...contract.warnings);
      notes.push(...contract.notes);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    notes,
    metrics,
  };
}

function parseCliArgs(argv) {
  let rigDir = null;
  let jsonMode = false;
  let overlapWarn;
  let anatomyPath;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      jsonMode = true;
    } else if (arg === '--overlap-warn') {
      const next = argv[++i];
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0 || val > 1) {
        throw new Error(`Invalid --overlap-warn value "${next}": expected number in (0, 1]`);
      }
      overlapWarn = val;
    } else if (arg === '--anatomy') {
      const next = argv[++i];
      if (!next) {
        throw new Error('Missing path after --anatomy');
      }
      anatomyPath = next;
    } else if (!arg.startsWith('-') && !rigDir) {
      rigDir = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!rigDir) {
    throw new Error('Usage: node scripts/rigkit/audit-layers.mjs <rigDir> [--json] [--overlap-warn 0.35] [--anatomy <path>]');
  }
  return { rigDir, jsonMode, overlapWarn, anatomyPath };
}

function runCli() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const opts = {
    ...(parsed.overlapWarn !== undefined ? { overlapWarn: parsed.overlapWarn } : {}),
    ...(parsed.anatomyPath !== undefined ? { anatomyPath: parsed.anatomyPath } : {}),
  };
  const result = auditRigDirectory(parsed.rigDir, opts);

  if (parsed.jsonMode) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  const { metrics } = result;
  console.log(
    `Layer audit (${parsed.rigDir}): ${metrics.partCount} part(s) ` +
      `(${metrics.pngPartCount} PNG, ${metrics.webpPartCount} WebP), ` +
      `canvas ${metrics.canvasWidth}x${metrics.canvasHeight}, ` +
      `maxDim ${metrics.maxDim}px, VRAM(mip) ${formatMiB(metrics.vramMipBytes)}, ` +
      `eyeYRatio ${metrics.eyeYRatio ?? 'n/a'}.`
  );
  for (const note of result.notes) {
    console.log(`NOTE: ${note}`);
  }
  for (const w of result.warnings) {
    console.warn(`WARN [${w.code}]: ${w.message}`);
  }
  for (const e of result.errors) {
    console.error(`FAIL [${e.code}]: ${e.message}`);
  }
  if (!result.ok) {
    console.error(`Layer audit FAILED (${result.errors.length} error(s), ${result.warnings.length} warning(s)).`);
    process.exit(1);
  }
  console.log(`PASS: Layer audit passed (0 errors, ${result.warnings.length} warning(s), ${result.notes.length} note(s)).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
