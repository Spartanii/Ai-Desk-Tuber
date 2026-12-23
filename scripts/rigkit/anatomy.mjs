import {
  DEFAULT_PHYSICS_CHAINS,
  MOUTH_PROFILE_RANGES,
  resolveRole,
} from 'banana-live2d-player';

export const ANATOMY_SCHEMA_VERSION = 1;

const VALID_PROPORTIONS = new Set(['standard', 'chibi', 'petite', 'tall']);
const VALID_HEAD_TURNS = new Set(['none', 'analytic', 'keyform']);
const VALID_JAW_STYLES = new Set(['standard', 'articulated', 'muzzle']);
const VALID_MOUTH_STYLES = new Set(['standard', 'wide', 'small', 'visor', 'muzzle']);
const VALID_WEIGHTS = new Set(['light', 'medium', 'heavy']);

const PROPORTION_HEAD_RANGE = {
  standard: { x: 1, y: 1, z: 1 },
  chibi: { x: 0.72, y: 0.75, z: 0.72 },
  petite: { x: 0.85, y: 0.88, z: 0.85 },
  tall: { x: 1.05, y: 1.05, z: 1 },
};

const MOUTH_STYLE_PRESETS = {
  standard: {},
  wide: { pxScale: 1.25, formGain: 1.15 },
  small: { pxScale: 0.8, openGain: 0.9 },
  visor: { openGain: 0, fallbackJawGain: 0 },
  muzzle: { hingeV: 0.3, fallbackJawGain: 0.5 },
};

const WEIGHT_MULTIPLIERS = {
  light: { stiffness: 1.15, damping: 0.9 },
  medium: { stiffness: 1, damping: 1 },
  heavy: { stiffness: 0.8, damping: 1.15 },
};

const LONG_HAIR_ROLES = new Set([
  'back_hair_warp',
  'hair_back_strand',
  'hair_side',
  'twintail',
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round2(v) {
  return Number(v.toFixed(2));
}

function round3(v) {
  return Number(v.toFixed(3));
}

function resolveCanvasPoint(pair, schema, canvasWidth, canvasHeight) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const x = Number(pair[0]);
  const y = Number(pair[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (schema === 2 || x > 1.5 || y > 1.5) return [x, y];
  return [x * canvasWidth, y * canvasHeight];
}

function clampToMouthRange(key, value) {
  const spec = MOUTH_PROFILE_RANGES[key];
  if (!spec || typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const eps = 0.01;
  const lo = spec.minExclusive ? spec.min + eps : spec.min;
  const hi = spec.maxExclusive ? spec.max - eps : spec.max;
  return round3(clamp(value, lo, hi));
}

/**
 * Validates a Phase 0 `anatomy.json` declaration.
 * Returns `{ ok, errors, warnings }` with machine-readable codes.
 */
export function validateAnatomy(anatomy) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(anatomy)) {
    errors.push({
      code: 'INVALID_ANATOMY_SCHEMA',
      message: 'Anatomy declaration must be a plain JSON object',
    });
    return { ok: false, errors, warnings };
  }

  if (anatomy.schemaVersion !== undefined && anatomy.schemaVersion !== ANATOMY_SCHEMA_VERSION) {
    errors.push({
      code: 'INVALID_ANATOMY_VERSION',
      message: `Unsupported anatomy schemaVersion ${JSON.stringify(anatomy.schemaVersion)} (expected ${ANATOMY_SCHEMA_VERSION})`,
    });
  }

  if (anatomy.proportions !== undefined && !VALID_PROPORTIONS.has(anatomy.proportions)) {
    errors.push({
      code: 'INVALID_ANATOMY_PROPORTIONS',
      message: `Invalid anatomy.proportions ${JSON.stringify(anatomy.proportions)} (expected standard, chibi, petite, or tall)`,
    });
  }

  if (anatomy.headTurn !== undefined && !VALID_HEAD_TURNS.has(anatomy.headTurn)) {
    errors.push({
      code: 'INVALID_ANATOMY_HEAD_TURN',
      message: `Invalid anatomy.headTurn ${JSON.stringify(anatomy.headTurn)} (expected none, analytic, or keyform)`,
    });
  }

  if (anatomy.headRange !== undefined) {
    if (!isPlainObject(anatomy.headRange)) {
      errors.push({ code: 'INVALID_ANATOMY_HEAD_RANGE', message: 'anatomy.headRange must be an object with x/y/z numbers' });
    } else {
      for (const axis of ['x', 'y', 'z']) {
        const v = anatomy.headRange[axis];
        if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0.1 || v > 1.5)) {
          errors.push({
            code: 'INVALID_ANATOMY_HEAD_RANGE',
            message: `anatomy.headRange.${axis} must be a number in [0.1, 1.5]`,
          });
        }
      }
    }
  }

  if (anatomy.hairHang !== undefined && typeof anatomy.hairHang !== 'boolean') {
    if (typeof anatomy.hairHang !== 'number' || !Number.isFinite(anatomy.hairHang) || anatomy.hairHang < 0 || anatomy.hairHang > 1) {
      errors.push({
        code: 'INVALID_ANATOMY_HAIR_HANG',
        message: 'anatomy.hairHang must be a boolean or number in [0, 1]',
      });
    }
  }

  if (anatomy.jaw !== undefined) {
    if (!isPlainObject(anatomy.jaw)) {
      errors.push({ code: 'INVALID_ANATOMY_JAW', message: 'anatomy.jaw must be an object' });
    } else if (anatomy.jaw.style !== undefined && !VALID_JAW_STYLES.has(anatomy.jaw.style)) {
      errors.push({
        code: 'INVALID_ANATOMY_JAW',
        message: `Invalid anatomy.jaw.style ${JSON.stringify(anatomy.jaw.style)}`,
      });
    }
  }

  if (anatomy.mouthBlepClosed !== undefined || (isPlainObject(anatomy.mouth) && anatomy.mouth.mouthBlepClosed !== undefined)) {
    warnings.push({
      code: 'DEPRECATED_MOUTH_BLEP_CLOSED',
      message:
        'mouthBlepClosed is obsolete in banana-live2d-player and is never emitted to rig.json; ' +
        'closed-mouth blep activates automatically when a visible mouth_tongue_out layer is present',
    });
  }

  if (anatomy.mouth !== undefined) {
    if (!isPlainObject(anatomy.mouth)) {
      errors.push({ code: 'INVALID_ANATOMY_MOUTH', message: 'anatomy.mouth must be an object' });
    } else if (anatomy.mouth.style !== undefined && !VALID_MOUTH_STYLES.has(anatomy.mouth.style)) {
      errors.push({
        code: 'INVALID_ANATOMY_MOUTH',
        message: `Invalid anatomy.mouth.style ${JSON.stringify(anatomy.mouth.style)}`,
      });
    }
  }

  if (anatomy.physics !== undefined) {
    if (!isPlainObject(anatomy.physics)) {
      errors.push({ code: 'INVALID_ANATOMY_PHYSICS', message: 'anatomy.physics must be an object' });
    } else {
      for (const k of ['hairWeight', 'clothWeight', 'tailWeight']) {
        if (anatomy.physics[k] !== undefined && !VALID_WEIGHTS.has(anatomy.physics[k])) {
          errors.push({
            code: 'INVALID_ANATOMY_PHYSICS',
            message: `Invalid anatomy.physics.${k} ${JSON.stringify(anatomy.physics[k])} (expected light, medium, or heavy)`,
          });
        }
      }
      if (anatomy.physics.fps !== undefined) {
        const fps = anatomy.physics.fps;
        if (typeof fps !== 'number' || !Number.isFinite(fps) || fps < 30 || fps > 120) {
          errors.push({
            code: 'INVALID_ANATOMY_PHYSICS',
            message: 'anatomy.physics.fps must be a number in [30, 120]',
          });
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Pure geometric measurements derived from a rig manifest (no species names).
 */
export function measureRigGeometry(rig) {
  const schema = rig?.schema === 2 ? 2 : 1;
  const canvasWidth = Number(rig?.canvasWidth) || 0;
  const canvasHeight = Number(rig?.canvasHeight) || 0;
  const eyeL = resolveCanvasPoint(rig?.eyeLCenter, schema, canvasWidth, canvasHeight);
  const eyeR = resolveCanvasPoint(rig?.eyeRCenter, schema, canvasWidth, canvasHeight);
  const mouthCenter = resolveCanvasPoint(rig?.mouthCenter, schema, canvasWidth, canvasHeight);

  const eyeSpan =
    eyeL && eyeR ? Math.hypot(eyeL[0] - eyeR[0], eyeL[1] - eyeR[1]) : canvasWidth * 0.14;
  const clampedEyeSpan = clamp(eyeSpan, 40, 120);
  const eyeMidY = eyeL && eyeR ? (eyeL[1] + eyeR[1]) * 0.5 : canvasHeight * 0.28;

  const parts = Array.isArray(rig?.parts) ? rig.parts : [];
  let faceBase = null;
  let maxHairV = 0;
  const longHairParts = [];

  for (const part of parts) {
    if (!part || typeof part.id !== 'string' || !isPlainObject(part.bounds)) continue;
    const { x, y, w, h } = part.bounds;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      continue;
    }
    const resolved = resolveRole({
      id: part.id,
      group: part.group,
      role: part.role,
      side: part.side,
      roleAs: part.roleAs,
    }).role;

    if (!faceBase && (part.id === 'face_base' || resolved === 'face_base')) {
      faceBase = part;
    }

    const isVisible = part.visible !== false && (part.opacity === undefined || Number(part.opacity) > 0);
    if (isVisible && LONG_HAIR_ROLES.has(resolved)) {
      const v = (y + h - eyeMidY) / clampedEyeSpan;
      if (v > maxHairV) maxHairV = v;
      if (v > 1.6) {
        longHairParts.push({ id: part.id, role: resolved, v: round2(v) });
      }
    }
  }

  const faceHeightRatio = faceBase && canvasHeight > 0 ? faceBase.bounds.h / canvasHeight : null;
  const chinHeight = faceBase
    ? round3(clamp((faceBase.bounds.y + faceBase.bounds.h - eyeMidY) / clampedEyeSpan, 0.5, 1.5))
    : 1.05;

  return {
    canvasWidth,
    canvasHeight,
    eyeSpan: round2(eyeSpan),
    clampedEyeSpan: round2(clampedEyeSpan),
    eyeMidY: round2(eyeMidY),
    mouthCenter,
    faceBase,
    faceHeightRatio: faceHeightRatio !== null ? round3(faceHeightRatio) : null,
    chinHeight,
    maxHairV: round2(maxHairV),
    longHairParts,
  };
}

function buildPhysicsPatch(physicsDecl) {
  const chains = DEFAULT_PHYSICS_CHAINS.map((chain) => ({
    ...chain,
    nodes: chain.nodes.map((node) => ({ ...node })),
    angle: chain.angle.map((term) => ({ ...term })),
    move: chain.move.map((term) => ({ ...term })),
    outputs: chain.outputs.map((out) => ({ ...out })),
  }));

  const applyWeight = (ids, weightName) => {
    const mult = WEIGHT_MULTIPLIERS[weightName];
    if (!mult) return;
    for (const chain of chains) {
      if (!ids.has(chain.id)) continue;
      chain.stiffness = round3(clamp(chain.stiffness * mult.stiffness, 0.1, 4));
      chain.damping = round3(clamp(chain.damping * mult.damping, 0.1, 4));
    }
  };

  if (physicsDecl.hairWeight) {
    applyWeight(new Set(['hair_front', 'hair_side', 'hair_back', 'ahoge']), physicsDecl.hairWeight);
  }
  if (physicsDecl.clothWeight) {
    applyWeight(new Set(['skirt', 'ribbon']), physicsDecl.clothWeight);
  }
  if (physicsDecl.tailWeight) {
    applyWeight(new Set(['tail']), physicsDecl.tailWeight);
  }
  if (typeof physicsDecl.earBounce === 'number' && Number.isFinite(physicsDecl.earBounce)) {
    const ear = chains.find((c) => c.id === 'cat_ear');
    if (ear) {
      ear.mix = round3(clamp(physicsDecl.earBounce, 0, 1));
    }
  }
  if (isPlainObject(physicsDecl.chainMix)) {
    for (const [id, mixVal] of Object.entries(physicsDecl.chainMix)) {
      if (typeof mixVal !== 'number' || !Number.isFinite(mixVal)) continue;
      const chain = chains.find((c) => c.id === id);
      if (chain) {
        chain.mix = round3(clamp(mixVal, 0, 1));
      }
    }
  }

  const out = { chains };
  if (typeof physicsDecl.fps === 'number' && Number.isFinite(physicsDecl.fps)) {
    out.fps = Math.round(clamp(physicsDecl.fps, 30, 120));
  }
  return out;
}

/**
 * Derives a clean `banana-live2d-player`-native numeric `rig.json` patch from a
 * Phase 0 `anatomy` declaration and rig geometry.
 *
 * Guarantees:
 * - Zero species names in the emitted patch.
 * - Never emits legacy `mouthBlepClosed` or object-keyed `physics.chains`.
 * - Every emitted field validates cleanly under `parseRigManifest`.
 */
export function deriveAnatomyRigPatch(anatomy = {}, rig = {}) {
  const check = validateAnatomy(anatomy);
  if (!check.ok) {
    throw new Error(`Invalid anatomy declaration: ${check.errors.map((e) => e.message).join('; ')}`);
  }

  const geom = measureRigGeometry(rig);
  const patch = {};

  // 1. headRange
  const autoChibi = anatomy.proportions === undefined && geom.faceHeightRatio !== null && geom.faceHeightRatio >= 0.28;
  const propKey = anatomy.proportions ?? (autoChibi ? 'chibi' : 'standard');
  if (anatomy.headRange !== undefined || propKey !== 'standard') {
    const base = PROPORTION_HEAD_RANGE[propKey] ?? PROPORTION_HEAD_RANGE.standard;
    patch.headRange = {
      x: round3(clamp(anatomy.headRange?.x ?? base.x, 0.1, 1.5)),
      y: round3(clamp(anatomy.headRange?.y ?? base.y, 0.1, 1.5)),
      z: round3(clamp(anatomy.headRange?.z ?? base.z, 0.1, 1.5)),
    };
  }

  // 2. hairHang (auto when visible hair V > 1.6 unless explicitly disabled)
  if (typeof anatomy.hairHang === 'number') {
    patch.hairHang = round3(clamp(anatomy.hairHang, 0, 1));
  } else if (anatomy.hairHang !== false && geom.maxHairV > 1.6) {
    patch.hairHang = geom.maxHairV > 7.0 ? 0.92 : geom.maxHairV > 4.0 ? 0.82 : 0.65;
  }

  // 3. faceTurn (analytic by default when requested)
  const wantFaceTurn =
    anatomy.headTurn === 'analytic' ||
    anatomy.headTurn === 'keyform' ||
    anatomy.faceTurn === true ||
    (isPlainObject(anatomy.faceTurn) && anatomy.faceTurn.enabled !== false);
  if (wantFaceTurn) {
    const rawFt = isPlainObject(anatomy.faceTurn) ? anatomy.faceTurn : {};
    const chinHeight = round3(clamp(rawFt.chinHeight ?? geom.chinHeight, 0.5, 1.5));
    const hairModel = rawFt.hairModel ?? (anatomy.headTurn === 'keyform' ? 'keyform' : 'analytic');
    const faceTurn = { chinHeight, hairModel };
    if (typeof rawFt.fairOutline === 'number' && Number.isFinite(rawFt.fairOutline) && rawFt.fairOutline > 0) {
      faceTurn.fairOutline = round3(Math.min(1, rawFt.fairOutline));
    }
    patch.faceTurn = faceTurn;
  }

  // 4. jawMesh (numeric bounds strictly within canvasWidth/canvasHeight)
  if (isPlainObject(anatomy.jaw) && anatomy.jaw.enabled !== false && geom.canvasWidth > 0 && geom.canvasHeight > 0) {
    const style = anatomy.jaw.style ?? 'standard';
    const defaultDropFactor = style === 'muzzle' ? 0.22 : style === 'articulated' ? 0.16 : 0.12;
    const dropPx = round2(clamp(anatomy.jaw.dropPx ?? geom.clampedEyeSpan * defaultDropFactor, 0, 80));
    const mouthY = geom.mouthCenter ? geom.mouthCenter[1] : geom.eyeMidY + geom.clampedEyeSpan * 0.65;
    const pivotY = round2(clamp(anatomy.jaw.pivotY ?? mouthY - geom.clampedEyeSpan * 0.08, 0, Math.max(0, geom.canvasHeight - 2)));
    const defaultWidth = geom.faceBase ? geom.faceBase.bounds.w * 0.72 : geom.clampedEyeSpan * 1.4;
    const minW = Math.min(20, geom.canvasWidth);
    const width = round2(clamp(anatomy.jaw.width ?? defaultWidth, minW, geom.canvasWidth));
    const jawMesh = { dropPx, pivotY, width };
    const defaultBottom = geom.faceBase ? geom.faceBase.bounds.y + geom.faceBase.bounds.h : pivotY + geom.clampedEyeSpan * 0.75;
    const bottomRaw = anatomy.jaw.bottomY ?? defaultBottom;
    if (typeof bottomRaw === 'number' && Number.isFinite(bottomRaw)) {
      const bottomY = round2(clamp(bottomRaw, pivotY + 1, geom.canvasHeight));
      if (bottomY > pivotY) jawMesh.bottomY = bottomY;
    }
    patch.jawMesh = jawMesh;
  }

  // 5. mouth (RigMouthProfile only — NEVER mouthBlepClosed)
  if (isPlainObject(anatomy.mouth)) {
    const preset = MOUTH_STYLE_PRESETS[anatomy.mouth.style ?? 'standard'] ?? {};
    const merged = { ...preset };
    for (const key of Object.keys(MOUTH_PROFILE_RANGES)) {
      if (anatomy.mouth[key] !== undefined) {
        const val = clampToMouthRange(key, anatomy.mouth[key]);
        if (val !== undefined) merged[key] = val;
      }
    }
    if (Object.keys(merged).length > 0) {
      patch.mouth = merged;
    }
  }

  // 6. physics.chains (ALWAYS a valid PhysicsChainSpec[] array)
  if (isPlainObject(anatomy.physics)) {
    const hasTuning =
      anatomy.physics.hairWeight !== undefined ||
      anatomy.physics.clothWeight !== undefined ||
      anatomy.physics.tailWeight !== undefined ||
      anatomy.physics.earBounce !== undefined ||
      anatomy.physics.fps !== undefined ||
      (isPlainObject(anatomy.physics.chainMix) && Object.keys(anatomy.physics.chainMix).length > 0);
    if (hasTuning) {
      patch.physics = buildPhysicsPatch(anatomy.physics);
    }
  }

  return patch;
}

/**
 * Validates that a rig manifest satisfies its Phase 0 `anatomy.json` contract.
 */
export function auditAnatomyContract(anatomy, rig) {
  const validation = validateAnatomy(anatomy);
  const errors = [...validation.errors];
  const warnings = [...validation.warnings];
  const notes = [];

  if (!validation.ok) {
    return { ok: false, errors, warnings, notes };
  }

  if (rig?.mouthBlepClosed !== undefined || rig?.mouth?.mouthBlepClosed !== undefined) {
    warnings.push({
      code: 'DEPRECATED_MOUTH_BLEP_CLOSED',
      message: 'rig.json contains obsolete mouthBlepClosed; remove it and rely on visible mouth_tongue_out in banana-live2d-player',
    });
  }

  if (rig?.physics && typeof rig.physics === 'object' && rig.physics.chains !== undefined && !Array.isArray(rig.physics.chains)) {
    errors.push({
      code: 'LEGACY_PHYSICS_CHAINS_OBJECT',
      message: 'rig.json physics.chains must be an array of PhysicsChainSpec entries, not an object map',
    });
  }

  const expected = deriveAnatomyRigPatch(anatomy, rig);

  if (expected.hairHang !== undefined && rig?.hairHang === undefined && !rig?.faceTurn) {
    warnings.push({
      code: 'ANATOMY_CONTRACT_DRIFT',
      field: 'hairHang',
      message: `Anatomy expects hairHang (${expected.hairHang}) for long hair, but rig.json omits hairHang and faceTurn`,
      details: { expected: expected.hairHang },
    });
  }

  if (expected.faceTurn !== undefined) {
    if (!rig?.faceTurn) {
      warnings.push({
        code: 'ANATOMY_CONTRACT_DRIFT',
        field: 'faceTurn',
        message: `Anatomy expects faceTurn (${JSON.stringify(expected.faceTurn)}), but rig.json omits faceTurn`,
        details: { expected: expected.faceTurn },
      });
    } else if (expected.faceTurn.hairModel && rig.faceTurn.hairModel !== expected.faceTurn.hairModel) {
      warnings.push({
        code: 'ANATOMY_CONTRACT_DRIFT',
        field: 'faceTurn.hairModel',
        message: `Anatomy expects faceTurn.hairModel="${expected.faceTurn.hairModel}", got ${JSON.stringify(rig.faceTurn.hairModel)}`,
        details: { expected: expected.faceTurn.hairModel, actual: rig.faceTurn.hairModel },
      });
    }
  }

  if (expected.headRange !== undefined && !rig?.headRange) {
    warnings.push({
      code: 'ANATOMY_CONTRACT_DRIFT',
      field: 'headRange',
      message: `Anatomy expects headRange (${JSON.stringify(expected.headRange)}), but rig.json omits headRange`,
      details: { expected: expected.headRange },
    });
  }

  if (expected.jawMesh !== undefined && !rig?.jawMesh) {
    warnings.push({
      code: 'ANATOMY_CONTRACT_DRIFT',
      field: 'jawMesh',
      message: `Anatomy expects jawMesh, but rig.json omits jawMesh`,
      details: { expected: expected.jawMesh },
    });
  }

  if (expected.mouth !== undefined && !rig?.mouth) {
    warnings.push({
      code: 'ANATOMY_CONTRACT_DRIFT',
      field: 'mouth',
      message: `Anatomy expects mouth profile (${JSON.stringify(expected.mouth)}), but rig.json omits mouth`,
      details: { expected: expected.mouth },
    });
  }

  return { ok: errors.length === 0, errors, warnings, notes };
}
