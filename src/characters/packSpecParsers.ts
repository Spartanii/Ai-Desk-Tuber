import { refineRender } from 'banana-live2d-player';
import { PARAM_DEFINITIONS, type ParamValues } from '../types/live2d.ts';
import type {
  CharacterExpressionSpec,
  CharacterPropSpec,
  CharacterRenderConfig,
  CharacterTransformSpec,
  EyeGazeConfig,
  PackLocale,
  PropAttachAnchor,
} from './types.ts';

export const VALID_PARAM_IDS = new Set<string>(PARAM_DEFINITIONS.map((d) => d.id));

export const VALID_PROP_ANCHORS = new Set<PropAttachAnchor>([
  'head',
  'head_float',
  'hand_R',
  'hand_L',
  'shoulder_R',
  'shoulder_L',
]);

const OPTIONAL_LOCALES = ['zh-TW', 'ja', 'ko'] as const;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(`Invalid character pack field "${field}"`);
  }
  return v;
}

export function cleanControlChars(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

/** Slices by Unicode code points so surrogate-pair emoji never tear mid-surrogate. */
export function cleanCodePoints(raw: unknown, maxCodePoints: number): string {
  const cleaned = cleanControlChars(raw);
  if (!cleaned) return '';
  return [...cleaned].slice(0, maxCodePoints).join('');
}

export function parseKeywordsText(raw: unknown, fallback: string, maxCodePoints?: number): string {
  let joined = '';
  if (typeof raw === 'string') {
    joined = maxCodePoints !== undefined ? cleanCodePoints(raw, maxCodePoints) : raw;
  } else if (Array.isArray(raw)) {
    const tokens = raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => (maxCodePoints !== undefined ? cleanControlChars(item) : item.trim()))
      .filter((item) => item.length > 0);
    if (tokens.length > 0) {
      const combined = tokens.join(' ');
      joined = maxCodePoints !== undefined ? [...combined].slice(0, maxCodePoints).join('') : combined;
    }
  }
  return joined || fallback;
}

function parseLocalizedLabelStrict(
  raw: unknown,
  field: string
): Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } {
  if (!isRecord(raw)) throw new Error(`Missing label in ${field}`);
  const label: Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } = {
    'zh-CN': asNonEmptyString(raw['zh-CN'], `${field}.zh-CN`),
    en: asNonEmptyString(raw.en, `${field}.en`),
  };
  for (const loc of OPTIONAL_LOCALES) {
    if (typeof raw[loc] === 'string' && raw[loc].trim().length > 0) {
      label[loc] = raw[loc];
    }
  }
  return label;
}

function sanitizeLocalizedLabel(
  raw: unknown,
  fallbackId: string,
  maxCodePoints = 32
): (Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string }) | null {
  if (!isRecord(raw)) return null;
  const rawZh = cleanCodePoints(raw['zh-CN'], maxCodePoints);
  const rawEn = cleanCodePoints(raw.en, maxCodePoints);
  const zh = rawZh || rawEn || fallbackId;
  const en = rawEn || rawZh || fallbackId;
  const label: Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } = {
    'zh-CN': zh,
    en,
  };
  for (const loc of OPTIONAL_LOCALES) {
    const val = cleanCodePoints(raw[loc], maxCodePoints);
    if (val) {
      label[loc] = val;
    }
  }
  return label;
}

const EYE_GAZE_KEYS: readonly (keyof EyeGazeConfig)[] = [
  'irisX',
  'irisUpY',
  'irisDownY',
  'pupilX',
  'pupilUpY',
  'pupilDownY',
  'highlightMainX',
  'highlightMainY',
  'highlightSubX',
  'highlightSubY',
];

const DEFAULT_BANGS_SHADOW = Object.freeze({ alpha: 0.2, offsetY: 11 });
const VALID_HAIR_ROOT_PIN_KINDS = new Set<
  NonNullable<CharacterRenderConfig['hairRootPin']>['kind']
>(['bangs', 'side', 'back', 'headwear']);

function renderError(context: string, field: string, expected: string): Error {
  return new Error(`Invalid render.${field} in ${context}: expected ${expected}`);
}

function renderNumber(v: unknown, context: string, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw renderError(context, field, 'a finite number');
  return v;
}

function renderUnitInterval(v: unknown, context: string, field: string): number {
  const n = renderNumber(v, context, field);
  if (!(n >= 0 && n <= 1)) throw renderError(context, field, 'a number between 0 and 1');
  return n;
}

function renderNonNegative(v: unknown, context: string, field: string): number {
  const n = renderNumber(v, context, field);
  if (!(n >= 0)) throw renderError(context, field, 'a non-negative finite number');
  return n;
}

function renderFinitePair(v: unknown, context: string, field: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2) {
    throw renderError(context, field, 'a [x, y] pair of finite numbers');
  }
  return [
    renderNumber(v[0], context, `${field}[0]`),
    renderNumber(v[1], context, `${field}[1]`),
  ];
}

function renderFiniteTriple(v: unknown, context: string, field: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) {
    throw renderError(context, field, 'a [x, y, z] triple of finite numbers');
  }
  return [
    renderNumber(v[0], context, `${field}[0]`),
    renderNumber(v[1], context, `${field}[1]`),
    renderNumber(v[2], context, `${field}[2]`),
  ];
}

function renderFlag(v: unknown, context: string, field: string): boolean {
  if (v !== undefined && typeof v !== 'boolean') throw renderError(context, field, 'a boolean');
  return v === true;
}

/**
 * Unified parser for pack.json `render`, shared by bundled, remote, and local packs.
 * Validates base fields (`bangsShadow`, `eyeGaze`, `collarTop`, `shoulderLift`,
 * flags, `hairPhysics`, `hairHang`, `torsoTurn`, and base shapes of `light`,
 * `hairRootPin`, `neckShadow`, `backHairShadow`), then delegates extended fields
 * (`bangsShadow` tint/soft/inset, `light`/`hairRootPin`/shadow extensions,
 * `headSolid`, `backHairGlobe`, `sampling`, `lipSeam`, `bodice`, `skirtDrape`,
 * `cordBridge`, `cheekCurve`, `sideHairThrough`) to `banana-live2d-player`'s
 * `refineRender`. Malformed values throw; omitted fields keep renderer defaults.
 */
export function parseRenderConfig(raw: unknown, context: string): CharacterRenderConfig {
  if (raw === undefined) {
    return { bangsShadow: { ...DEFAULT_BANGS_SHADOW } };
  }
  if (!isRecord(raw)) {
    throw new Error(`Invalid render in ${context}: expected an object`);
  }

  let bangsShadow: CharacterRenderConfig['bangsShadow'];
  if (raw.bangsShadow === undefined) {
    bangsShadow = { ...DEFAULT_BANGS_SHADOW };
  } else {
    if (!isRecord(raw.bangsShadow)) throw renderError(context, 'bangsShadow', 'an object');
    renderFlag(raw.bangsShadow.singleLayer, context, 'bangsShadow.singleLayer');
    const alpha = renderUnitInterval(raw.bangsShadow.alpha, context, 'bangsShadow.alpha');
    const offsetY = renderNumber(raw.bangsShadow.offsetY, context, 'bangsShadow.offsetY');
    const depth =
      raw.bangsShadow.depth === undefined
        ? undefined
        : renderNonNegative(raw.bangsShadow.depth, context, 'bangsShadow.depth');
    bangsShadow = {
      alpha,
      offsetY,
      ...(depth !== undefined ? { depth } : {}),
    };
  }

  const base: CharacterRenderConfig = { bangsShadow };

  if (raw.eyeGaze !== undefined) {
    if (!isRecord(raw.eyeGaze)) throw renderError(context, 'eyeGaze', 'an object');
    const gaze = {} as Record<keyof EyeGazeConfig, number>;
    for (const k of EYE_GAZE_KEYS) {
      gaze[k] = renderNumber(raw.eyeGaze[k], context, `eyeGaze.${k}`);
    }
    base.eyeGaze = gaze;
  }

  if (raw.collarTop !== undefined) {
    const collarTop = renderNumber(raw.collarTop, context, 'collarTop');
    if (!(collarTop > 0 && collarTop < 1)) {
      throw renderError(context, 'collarTop', 'a canvas fraction between 0 and 1');
    }
    base.collarTop = collarTop;
  }

  if (raw.shoulderLift !== undefined) {
    const shoulderLift = renderNumber(raw.shoulderLift, context, 'shoulderLift');
    if (!(shoulderLift >= 0 && shoulderLift <= 2)) {
      throw renderError(context, 'shoulderLift', 'a multiplier between 0 and 2');
    }
    base.shoulderLift = shoulderLift;
  }

  if (renderFlag(raw.lashBend, context, 'lashBend')) base.lashBend = true;
  if (renderFlag(raw.smileBend, context, 'smileBend') && base.lashBend) base.smileBend = true;
  if (renderFlag(raw.mouthLine, context, 'mouthLine')) base.mouthLine = true;
  if (renderFlag(raw.frontHairUnified, context, 'frontHairUnified')) base.frontHairUnified = true;

  if (raw.hairPhysics !== undefined) {
    if (!isRecord(raw.hairPhysics)) throw renderError(context, 'hairPhysics', 'an object');
    const damping = renderNumber(raw.hairPhysics.damping, context, 'hairPhysics.damping');
    const impulse = renderNumber(raw.hairPhysics.impulse, context, 'hairPhysics.impulse');
    if (!(damping > 0 && impulse >= 0)) {
      throw renderError(context, 'hairPhysics', 'positive damping and non-negative impulse');
    }
    base.hairPhysics = { damping, impulse };
  }

  if (raw.hairHang !== undefined) {
    base.hairHang = renderUnitInterval(raw.hairHang, context, 'hairHang');
  }

  if (raw.sideHairThrough !== undefined) {
    base.sideHairThrough = renderUnitInterval(raw.sideHairThrough, context, 'sideHairThrough');
  }

  if (raw.cheekCurve !== undefined) {
    const cheekCurve = renderNumber(raw.cheekCurve, context, 'cheekCurve');
    if (!(cheekCurve >= 0.5 && cheekCurve <= 4)) {
      throw renderError(context, 'cheekCurve', 'a number between 0.5 and 4');
    }
    base.cheekCurve = cheekCurve;
  }

  if (raw.eyeJelly !== undefined) {
    if (!isRecord(raw.eyeJelly)) throw renderError(context, 'eyeJelly', 'an object');
    const gain = renderNumber(raw.eyeJelly.gain, context, 'eyeJelly.gain');
    if (!(gain >= 0 && gain <= 4)) {
      throw renderError(context, 'eyeJelly.gain', 'a number between 0 and 4');
    }
    base.eyeJelly = { gain };
  }

  if (raw.lashWiggle !== undefined) {
    base.lashWiggle = renderUnitInterval(raw.lashWiggle, context, 'lashWiggle');
  }

  if (raw.noseProfile !== undefined) {
    base.noseProfile = renderFlag(raw.noseProfile, context, 'noseProfile');
  }

  if (raw.torsoTurn !== undefined) {
    if (!isRecord(raw.torsoTurn)) throw renderError(context, 'torsoTurn', 'an object');
    base.torsoTurn = {
      front: renderNumber(raw.torsoTurn.front, context, 'torsoTurn.front'),
      clavicle: renderNumber(raw.torsoTurn.clavicle, context, 'torsoTurn.clavicle'),
    };
  }

  if (raw.light !== undefined) {
    if (!isRecord(raw.light)) throw renderError(context, 'light', 'an object');
    const dir = renderFiniteTriple(raw.light.dir, context, 'light.dir');
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (!(dir[2] > 0 && len > 0 && dir[2] / len > 0.05)) {
      throw renderError(context, 'light.dir', 'a front-facing direction vector with positive z');
    }
    base.light = { dir };
  }

  if (raw.hairRootPin !== undefined) {
    if (!isRecord(raw.hairRootPin)) throw renderError(context, 'hairRootPin', 'an object');
    const at = renderFinitePair(raw.hairRootPin.at, context, 'hairRootPin.at');
    const kind = raw.hairRootPin.kind as NonNullable<CharacterRenderConfig['hairRootPin']>['kind'];
    if (typeof kind !== 'string' || !VALID_HAIR_ROOT_PIN_KINDS.has(kind)) {
      throw renderError(context, 'hairRootPin.kind', 'one of bangs, side, back, headwear');
    }
    const band = renderNumber(raw.hairRootPin.band, context, 'hairRootPin.band');
    if (!(band > 0)) {
      throw renderError(context, 'hairRootPin.band', 'a positive finite number');
    }
    base.hairRootPin = { at, kind, band };
  }

  if (raw.neckShadow !== undefined) {
    if (!isRecord(raw.neckShadow)) throw renderError(context, 'neckShadow', 'an object');
    const alpha = renderUnitInterval(raw.neckShadow.alpha, context, 'neckShadow.alpha');
    const soft = renderNonNegative(raw.neckShadow.soft, context, 'neckShadow.soft');
    if (!isRecord(raw.neckShadow.depth)) throw renderError(context, 'neckShadow.depth', 'an object');
    const depth = {
      face: renderNonNegative(raw.neckShadow.depth.face, context, 'neckShadow.depth.face'),
      side: renderNonNegative(raw.neckShadow.depth.side, context, 'neckShadow.depth.side'),
    };
    base.neckShadow = { alpha, soft, depth };
  }

  if (raw.backHairShadow !== undefined) {
    if (!isRecord(raw.backHairShadow)) throw renderError(context, 'backHairShadow', 'an object');
    const alpha = renderUnitInterval(raw.backHairShadow.alpha, context, 'backHairShadow.alpha');
    const offsetX = renderNumber(raw.backHairShadow.offsetX, context, 'backHairShadow.offsetX');
    const offsetY = renderNumber(raw.backHairShadow.offsetY, context, 'backHairShadow.offsetY');
    const soft = renderNonNegative(raw.backHairShadow.soft, context, 'backHairShadow.soft');
    let depth: NonNullable<CharacterRenderConfig['backHairShadow']>['depth'];
    if (raw.backHairShadow.depth !== undefined) {
      if (!isRecord(raw.backHairShadow.depth)) {
        throw renderError(context, 'backHairShadow.depth', 'an object');
      }
      depth = {
        face: renderNonNegative(raw.backHairShadow.depth.face, context, 'backHairShadow.depth.face'),
        side: renderNonNegative(raw.backHairShadow.depth.side, context, 'backHairShadow.depth.side'),
        bangs: renderNonNegative(raw.backHairShadow.depth.bangs, context, 'backHairShadow.depth.bangs'),
      };
    }
    base.backHairShadow = {
      alpha,
      offsetX,
      offsetY,
      soft,
      ...(depth ? { depth } : {}),
    };
  }

  const refineInput: Record<string, unknown> =
    raw.bangsShadow === undefined ? { ...raw, bangsShadow: base.bangsShadow } : raw;
  return refineRender(base, refineInput, context);
}

export function parsePropSpec(raw: unknown, field: string): CharacterPropSpec {
  if (!isRecord(raw)) throw new Error(`Invalid prop spec "${field}"`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const icon = asNonEmptyString(raw.icon, `${field}.icon`);
  const attachRaw = asNonEmptyString(raw.attach, `${field}.attach`) as PropAttachAnchor;
  if (!VALID_PROP_ANCHORS.has(attachRaw)) {
    throw new Error(`Invalid prop attach "${attachRaw}" in ${field}`);
  }
  const label = parseLocalizedLabelStrict(raw.label, `${field}.label`);
  const keywords = parseKeywordsText(raw.keywords, id);
  let hidesParts: string[] | undefined;
  if (raw.hidesParts !== undefined) {
    if (!Array.isArray(raw.hidesParts)) {
      throw new Error(`Invalid prop hidesParts in ${field}: expected string array`);
    }
    hidesParts = raw.hidesParts.map((s, idx) => asNonEmptyString(s, `${field}.hidesParts[${idx}]`));
  }
  return {
    id,
    icon,
    attach: attachRaw,
    label,
    keywords,
    ...(hidesParts && hidesParts.length > 0 ? { hidesParts } : {}),
  };
}

export function sanitizePropSpec(raw: unknown): CharacterPropSpec | null {
  if (!isRecord(raw)) return null;
  const id = cleanCodePoints(raw.id, 64);
  const attach = raw.attach as PropAttachAnchor;
  if (!id || !VALID_PROP_ANCHORS.has(attach)) return null;
  const label = sanitizeLocalizedLabel(raw.label, id, 32);
  if (!label) return null;
  const icon = cleanCodePoints(raw.icon, 4) || '✨';
  const keywords = parseKeywordsText(raw.keywords, id, 160);
  let hidesParts: string[] | undefined;
  if (Array.isArray(raw.hidesParts)) {
    const cleaned: string[] = [];
    for (const item of raw.hidesParts) {
      if (cleaned.length >= 32) break;
      const partId = cleanCodePoints(item, 64);
      if (partId && !cleaned.includes(partId)) {
        cleaned.push(partId);
      }
    }
    if (cleaned.length > 0) hidesParts = cleaned;
  }
  return {
    id,
    icon,
    attach,
    label,
    keywords,
    ...(hidesParts ? { hidesParts } : {}),
  };
}

export function parseTransformSpec(raw: unknown, field: string): CharacterTransformSpec {
  if (!isRecord(raw)) throw new Error(`Invalid transform spec "${field}"`);
  const rawTarget = raw.target !== undefined ? raw.target : raw.targetId;
  const target = asNonEmptyString(rawTarget, `${field}.target`);
  const icon = typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon : '✨';
  const label = parseLocalizedLabelStrict(raw.label, `${field}.label`);
  const keywords = parseKeywordsText(raw.keywords, target);
  const accent = typeof raw.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : undefined;
  const flashColor =
    typeof raw.flashColor === 'string' && raw.flashColor.trim() ? raw.flashColor.trim() : undefined;
  return {
    target,
    icon,
    label,
    keywords,
    ...(accent ? { accent } : {}),
    ...(flashColor ? { flashColor } : {}),
  };
}

export function sanitizeTransformSpec(
  raw: unknown,
  resolveTarget?: (rawTarget: string) => string
): CharacterTransformSpec | null {
  if (!isRecord(raw)) return null;
  const rawTarget = raw.target !== undefined ? raw.target : raw.targetId;
  const cleanedTarget = cleanCodePoints(rawTarget, 128);
  if (!cleanedTarget) return null;
  const label = sanitizeLocalizedLabel(raw.label, cleanedTarget, 36);
  if (!label) return null;
  const target = resolveTarget ? resolveTarget(cleanedTarget) : cleanedTarget;
  const icon = cleanCodePoints(raw.icon, 4) || '✨';
  const keywords = parseKeywordsText(raw.keywords, cleanedTarget, 160);
  const accentRaw = cleanControlChars(raw.accent);
  const accent = HEX_COLOR_RE.test(accentRaw) ? accentRaw : undefined;
  const flashRaw = cleanControlChars(raw.flashColor);
  const flashColor = HEX_COLOR_RE.test(flashRaw) ? flashRaw : undefined;
  return {
    target,
    icon,
    label,
    keywords,
    ...(accent ? { accent } : {}),
    ...(flashColor ? { flashColor } : {}),
  };
}

export function parseExpressionSpec(raw: unknown, field: string): CharacterExpressionSpec {
  if (!isRecord(raw)) throw new Error(`Invalid expression spec "${field}"`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const name = asNonEmptyString(raw.name, `${field}.name`);
  const nameZh = typeof raw.nameZh === 'string' && raw.nameZh.trim() ? raw.nameZh : name;
  const accent = typeof raw.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : '#EC4899';
  const description = typeof raw.description === 'string' ? raw.description : nameZh;
  const params: Partial<ParamValues> = {};
  if (raw.params !== undefined) {
    if (!isRecord(raw.params)) {
      throw new Error(`Invalid expression params in ${field}`);
    }
    for (const [k, v] of Object.entries(raw.params)) {
      if (!VALID_PARAM_IDS.has(k)) {
        throw new Error(`Unknown ParamId "${k}" in ${field}.params`);
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`Invalid numeric param "${k}" in ${field}.params`);
      }
      (params as Record<string, number>)[k] = v;
    }
  }
  let partVisibility: Record<string, boolean> | undefined;
  if (raw.partVisibility !== undefined) {
    if (!isRecord(raw.partVisibility)) {
      throw new Error(`Invalid expression partVisibility in ${field}`);
    }
    partVisibility = {};
    for (const [k, v] of Object.entries(raw.partVisibility)) {
      if (typeof v !== 'boolean') {
        throw new Error(`Invalid boolean partVisibility "${k}" in ${field}`);
      }
      partVisibility[k] = v;
    }
  }
  const keywords = raw.keywords !== undefined ? parseKeywordsText(raw.keywords, '') : undefined;
  return {
    id,
    name,
    nameZh,
    accent,
    description,
    params,
    ...(partVisibility && Object.keys(partVisibility).length > 0 ? { partVisibility } : {}),
    ...(keywords && keywords.length > 0 ? { keywords } : {}),
  };
}

export function sanitizeExpressionSpec(raw: unknown): CharacterExpressionSpec | null {
  if (!isRecord(raw)) return null;
  const id = cleanCodePoints(raw.id, 48);
  if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) return null;
  const name = cleanCodePoints(raw.name, 40) || id;
  const nameZh = cleanCodePoints(raw.nameZh, 40) || name;
  const accentRaw = cleanControlChars(raw.accent);
  const accent = HEX_COLOR_RE.test(accentRaw) ? accentRaw : '#EC4899';
  const description = cleanCodePoints(raw.description, 120) || nameZh;

  const params: Partial<ParamValues> = {};
  if (isRecord(raw.params)) {
    for (const [k, v] of Object.entries(raw.params)) {
      if (!VALID_PARAM_IDS.has(k)) continue;
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      (params as Record<string, number>)[k] = v;
    }
  }

  let partVisibility: Record<string, boolean> | undefined;
  if (isRecord(raw.partVisibility)) {
    const pv: Record<string, boolean> = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw.partVisibility)) {
      if (count >= 64) break;
      const partId = cleanCodePoints(k, 64);
      if (!partId || typeof v !== 'boolean') continue;
      pv[partId] = v;
      count++;
    }
    if (count > 0) partVisibility = pv;
  }

  const keywords = raw.keywords !== undefined ? parseKeywordsText(raw.keywords, '', 160) : '';
  return {
    id,
    name,
    nameZh,
    accent,
    description,
    params,
    ...(partVisibility ? { partVisibility } : {}),
    ...(keywords ? { keywords } : {}),
  };
}

export function sanitizeExpressionList(
  raw: unknown,
  maxExpressions: number
): CharacterExpressionSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CharacterExpressionSpec[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= maxExpressions) break;
    const spec = sanitizeExpressionSpec(item);
    if (!spec || seen.has(spec.id)) continue;
    seen.add(spec.id);
    out.push(spec);
  }
  return out.length > 0 ? out : undefined;
}
