import {
  isEyeRole,
  isMouthRole,
  isRigRole,
  movesWithHead,
  parseRigManifest,
  PART_GROUPS,
  Role,
  ROLE_NAMES,
  roleFromName,
  type PartSide,
  type RigRole,
} from 'banana-live2d-player';
import type { CharacterId, EyeGazeConfig, PackLocale } from '../characters/types.ts';
import type { ZipEntry } from '../export/zipWriter.ts';
import type { LocalPackageFileEntry } from './localZipEntries.ts';
import { PACKAGE_LIMITS } from './packageProtocol.ts';

export const ASSEMBLER_IGNORE_ROLE = '__ignore__' as const;
export type AssemblerRoleChoice = RigRole | typeof ASSEMBLER_IGNORE_ROLE;

export interface LayerRoleAssignment {
  readonly role: AssemblerRoleChoice;
  readonly side: PartSide;
}

export interface DecodedRgbaLayer {
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray | Uint8Array;
  readonly assignment: LayerRoleAssignment;
}

export interface TightBounds {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type LayerAssemblyErrorCode =
  | 'NO_FILES'
  | 'TOO_MANY_PARTS'
  | 'CANVAS_TOO_LARGE'
  | 'CANVAS_MISMATCH'
  | 'EMPTY_LAYER'
  | 'MISSING_BASE_LAYER'
  | 'INVALID_RGBA'
  | 'UNSUPPORTED_FILE'
  | 'DECODE_FAILED';

export class LayerAssemblyError extends Error {
  readonly code: LayerAssemblyErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: LayerAssemblyErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>
  ) {
    super(message);
    this.name = 'LayerAssemblyError';
    this.code = code;
    this.details = details;
  }
}

export type LayerAssemblyWarningCode =
  | 'DUPLICATE_ROLE'
  | 'MISSING_FACE_BASE'
  | 'MULTIPLE_FACE_BASE';

export interface LayerAssemblyWarning {
  readonly code: LayerAssemblyWarningCode;
  readonly role: RigRole;
  readonly partId?: string;
  readonly fileName?: string;
  readonly message: string;
}

export interface RoleOptionGroup {
  readonly key:
    | 'face'
    | 'eyes'
    | 'mouth'
    | 'hair'
    | 'headwear'
    | 'body'
    | 'limbs'
    | 'cloth'
    | 'props';
  readonly roles: readonly RigRole[];
}

/** All 55 canonical player roles organized for UI `<optgroup>` rendering. */
export const ASSEMBLER_ROLE_GROUPS: readonly RoleOptionGroup[] = [
  { key: 'face', roles: ['face_base', 'face_extra', 'blush', 'nose', 'ear', 'brow', 'neck_shadow'] },
  {
    key: 'eyes',
    roles: [
      'eye_sclera',
      'eye_iris',
      'eye_pupil',
      'eye_highlight_main',
      'eye_highlight_sub',
      'eye_starry',
      'eye_lashes_upper',
      'eye_lashes_lower',
      'eye_crease',
      'eye_closed',
      'eye_generic',
    ],
  },
  {
    key: 'mouth',
    roles: [
      'mouth_cavity',
      'mouth_tongue',
      'mouth_teeth',
      'mouth_pout',
      'mouth_closed',
      'mouth_tongue_out',
      'mouth_generic',
    ],
  },
  {
    key: 'hair',
    roles: ['hair_bangs', 'hair_side', 'hair_back_strand', 'back_hair_warp', 'twintail', 'ahoge'],
  },
  { key: 'headwear', roles: ['cat_ear', 'head_fin', 'maid_headdress', 'butterfly', 'glasses'] },
  { key: 'body', roles: ['body_inner', 'body_generic', 'jacket_torso', 'chest_accessory'] },
  { key: 'limbs', roles: ['arm_limb', 'lower_body', 'whale_tail'] },
  {
    key: 'cloth',
    roles: ['skirt_pleated', 'cloth_sway', 'strap', 'hip_pouch', 'waist_ribbon', 'ribbon'],
  },
  {
    key: 'props',
    roles: ['prop_head', 'prop_hand', 'prop_float', 'pendant', 'fallback_head', 'fallback_body'],
  },
];

const DEFAULT_Z_ORDER: Readonly<Record<RigRole, number>> = {
  whale_tail: 0,
  back_hair_warp: 5,
  hair_back_strand: 6,
  twintail: 7,
  arm_limb: 10,
  lower_body: 12,
  body_inner: 15,
  body_generic: 15,
  neck_shadow: 18,
  skirt_pleated: 20,
  cloth_sway: 22,
  waist_ribbon: 24,
  hip_pouch: 25,
  jacket_torso: 26,
  strap: 27,
  chest_accessory: 28,
  ribbon: 29,
  fallback_body: 30,
  ear: 35,
  face_base: 40,
  face_extra: 42,
  blush: 44,
  nose: 46,
  eye_sclera: 50,
  eye_iris: 52,
  eye_pupil: 54,
  eye_highlight_sub: 56,
  eye_highlight_main: 58,
  eye_starry: 60,
  eye_lashes_lower: 62,
  eye_lashes_upper: 64,
  eye_generic: 65,
  eye_crease: 66,
  eye_closed: 68,
  brow: 70,
  mouth_cavity: 72,
  mouth_tongue: 74,
  mouth_teeth: 76,
  mouth_pout: 78,
  mouth_closed: 80,
  mouth_generic: 80,
  mouth_tongue_out: 81,
  glasses: 84,
  hair_side: 88,
  fallback_head: 90,
  hair_bangs: 92,
  ahoge: 94,
  cat_ear: 96,
  head_fin: 96,
  maid_headdress: 98,
  butterfly: 99,
  prop_head: 102,
  prop_hand: 104,
  prop_float: 106,
  pendant: 108,
};

type PartGroup = (typeof PART_GROUPS)[number];

const DEFAULT_PART_GROUP: Readonly<Record<RigRole, PartGroup>> = {
  face_base: 'head',
  face_extra: 'face',
  blush: 'face',
  nose: 'face',
  ear: 'head',
  brow: 'face',
  eye_sclera: 'face',
  eye_iris: 'face',
  eye_pupil: 'face',
  eye_highlight_main: 'face',
  eye_highlight_sub: 'face',
  eye_starry: 'face',
  eye_lashes_upper: 'face',
  eye_lashes_lower: 'face',
  eye_crease: 'face',
  eye_closed: 'face',
  eye_generic: 'face',
  mouth_closed: 'face',
  mouth_pout: 'face',
  mouth_cavity: 'face',
  mouth_teeth: 'face',
  mouth_tongue: 'face',
  mouth_tongue_out: 'face',
  mouth_generic: 'face',
  hair_bangs: 'hair',
  hair_side: 'hair',
  hair_back_strand: 'hair',
  back_hair_warp: 'hair',
  twintail: 'hair',
  ahoge: 'hair',
  cat_ear: 'head',
  head_fin: 'head',
  maid_headdress: 'accessory',
  butterfly: 'accessory',
  glasses: 'accessory',
  body_inner: 'body',
  body_generic: 'body',
  jacket_torso: 'body',
  chest_accessory: 'accessory',
  neck_shadow: 'body',
  arm_limb: 'body',
  lower_body: 'body',
  whale_tail: 'body',
  skirt_pleated: 'body',
  cloth_sway: 'body',
  strap: 'accessory',
  hip_pouch: 'accessory',
  waist_ribbon: 'accessory',
  ribbon: 'accessory',
  prop_head: 'accessory',
  prop_hand: 'accessory',
  prop_float: 'accessory',
  pendant: 'accessory',
  fallback_head: 'head',
  fallback_body: 'body',
};

const BASE_LAYER_ROLES: ReadonlySet<RigRole> = new Set([
  Role.FACE_BASE,
  Role.BODY_INNER,
  Role.BODY_GENERIC,
]);

const EYE_CLIP_ROLES: ReadonlySet<RigRole> = new Set([
  Role.EYE_IRIS,
  Role.EYE_PUPIL,
  Role.EYE_HIGHLIGHT_MAIN,
  Role.EYE_HIGHLIGHT_SUB,
  Role.EYE_STARRY,
]);

const MOUTH_CLIP_ROLES: ReadonlySet<RigRole> = new Set([
  Role.MOUTH_TEETH,
  Role.MOUTH_TONGUE,
]);

const SAFE_PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const PACK_LOCALES: readonly PackLocale[] = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min <= 0 && max >= 0 ? 0 : min;
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function shortFnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function defaultZOrderForRole(role: RigRole): number {
  return DEFAULT_Z_ORDER[role];
}

export function defaultGroupForRole(role: RigRole): PartGroup {
  return DEFAULT_PART_GROUP[role];
}

/** Ensures a valid ASCII pack ID matching `SAFE_PACK_ID_RE` while keeping Unicode display names intact. */
export function sanitizePackId(characterName: string): string {
  const trimmed = characterName.trim();
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48)
    .replace(/^[_-]+|[_-]+$/g, '');
  if (slug && SAFE_PACK_ID_RE.test(slug)) {
    return slug;
  }
  return `custom-${shortFnv1aHex(trimmed || 'character')}`;
}

function stripFileStem(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '');
  const noExt = base.replace(/\.(?:png|webp)$/i, '');
  return noExt
    .replace(/^(?:layer|part)[_\s#-]*\d+[_\s.-]*/i, '')
    .replace(/^#?\d+[_\s.-]+/, '')
    .trim();
}

function detectExplicitSide(stem: string): PartSide {
  const lower = stem.toLowerCase();
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok === 'left') return 'L';
    if (tok === 'right') return 'R';
  }
  for (const tok of tokens) {
    if (tok === 'l') return 'L';
    if (tok === 'r') return 'R';
  }
  return 'C';
}

function sideFromNumber(side: -1 | 0 | 1): PartSide {
  if (side === 1) return 'L';
  if (side === -1) return 'R';
  return 'C';
}

function matchSynonymRole(stem: string): RigRole | null {
  const lower = stem.toLowerCase();
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  const compact = tokens.join('');
  const has = (word: string) => tokens.includes(word);
  const hasAny = (words: readonly string[]) => words.some((w) => has(w));
  const compactHas = (sub: string) => compact.includes(sub);

  // Order matters: match specific compound parts before generic nouns.
  if (compactHas('neckshadow') || (has('neck') && has('shadow'))) return Role.NECK_SHADOW;
  if (has('neck')) return Role.NECK_SHADOW;

  if (compactHas('eyewhite') || has('sclera')) return Role.EYE_SCLERA;
  if (has('iris')) return Role.EYE_IRIS;
  if (has('pupil')) return Role.EYE_PUPIL;
  if (compactHas('upperlash') || compactHas('lashupper') || (hasAny(['upper', 'top']) && hasAny(['lash', 'lashes', 'eyelash', 'eyelashes']))) {
    return Role.EYE_LASHES_UPPER;
  }
  if (compactHas('lowerlash') || compactHas('lashlower') || (hasAny(['lower', 'bottom']) && hasAny(['lash', 'lashes', 'eyelash', 'eyelashes']))) {
    return Role.EYE_LASHES_LOWER;
  }
  if (compactHas('eyeclosed') || compactHas('closedeye') || has('blink') || (has('closed') && hasAny(['eye', 'eyes']))) {
    return Role.EYE_CLOSED;
  }
  if (hasAny(['eyebrow', 'eyebrows', 'brow', 'brows'])) return Role.BROW;
  if (hasAny(['eye', 'eyes'])) return Role.EYE_GENERIC;

  if (compactHas('tongueout') || has('blep')) return Role.MOUTH_TONGUE_OUT;
  if (has('tongue')) return Role.MOUTH_TONGUE;
  if (hasAny(['teeth', 'tooth', 'fang', 'fangs'])) return Role.MOUTH_TEETH;
  if (compactHas('mouthopen') || compactHas('openmouth') || compactHas('lipopen') || (has('open') && hasAny(['mouth', 'lip', 'lips']))) {
    return Role.MOUTH_CAVITY;
  }
  if (has('cavity')) return Role.MOUTH_CAVITY;
  if (
    compactHas('mouthsmile') ||
    compactHas('mouthclosed') ||
    compactHas('closedmouth') ||
    has('smile') ||
    (has('closed') && hasAny(['mouth', 'lip', 'lips']))
  ) {
    return Role.MOUTH_CLOSED;
  }
  if (hasAny(['mouth', 'lip', 'lips'])) return Role.MOUTH_GENERIC;

  if (compactHas('fronthair') || hasAny(['bangs', 'fringe'])) return Role.HAIR_BANGS;
  if (compactHas('sidehair') || compactHas('sidelock') || compactHas('sidelocks') || has('locks')) {
    return Role.HAIR_SIDE;
  }
  if (compactHas('backhair') || compactHas('rearhair') || compactHas('hairrear') || compactHas('hairback') || has('hood')) {
    return Role.BACK_HAIR_WARP;
  }

  if (hasAny(['glasses', 'spectacles', 'eyewear', 'goggles'])) return Role.GLASSES;
  if (hasAny(['hat', 'cap', 'helmet', 'beret', 'crown'])) return Role.PROP_HEAD;
  if (hasAny(['ribbon', 'bow'])) return Role.RIBBON;
  if (has('tail')) return Role.WHALE_TAIL;

  if (hasAny(['face', 'head', 'skin']) || compactHas('facebase') || compactHas('headbase')) {
    return Role.FACE_BASE;
  }
  if (hasAny(['jacket', 'coat', 'hoodie', 'sweater', 'cardigan', 'outerwear']) || (has('top') && !has('dress'))) {
    return Role.JACKET_TORSO;
  }
  if (hasAny(['body', 'torso', 'shirt', 'undershirt']) || compactHas('dresstop')) {
    return Role.BODY_INNER;
  }
  if (hasAny(['arm', 'arms', 'sleeve', 'sleeves', 'hand', 'hands'])) return Role.ARM_LIMB;
  if (hasAny(['skirt', 'dress'])) return Role.SKIRT_PLEATED;
  if (hasAny(['leg', 'legs', 'pants', 'shoe', 'shoes', 'boot', 'boots', 'shorts', 'thigh', 'foot', 'feet'])) {
    return Role.LOWER_BODY;
  }
  if (hasAny(['accessory', 'prop'])) {
    return hasAny(['head', 'hair']) ? Role.FALLBACK_HEAD : Role.FALLBACK_BODY;
  }

  return null;
}

/** Guesses a canonical role and side from an artist or NB3 layer filename. */
export function guessPartRoleFromFilename(fileName: string): LayerRoleAssignment {
  const stem = stripFileStem(fileName);
  const explicitSide = detectExplicitSide(stem);

  // Delegate standard Live2D/NB3 naming directly to banana-live2d-player.
  const normalizedForPlayer = stem.replace(/[\s-]+/g, '_');
  const fromPlayer = roleFromName(normalizedForPlayer, undefined);
  const playerSide = sideFromNumber(fromPlayer.side);

  const isGenericFromPlayer =
    fromPlayer.role === Role.FALLBACK_BODY ||
    fromPlayer.role === Role.FALLBACK_HEAD ||
    fromPlayer.role === Role.EYE_GENERIC ||
    fromPlayer.role === Role.MOUTH_GENERIC;

  if (!isGenericFromPlayer) {
    return {
      role: fromPlayer.role,
      side: playerSide !== 'C' ? playerSide : explicitSide,
    };
  }

  const synonym = matchSynonymRole(stem);
  if (synonym) {
    const canRefine =
      fromPlayer.role === Role.FALLBACK_BODY ||
      fromPlayer.role === Role.FALLBACK_HEAD ||
      (fromPlayer.role === Role.EYE_GENERIC && isEyeRole(synonym)) ||
      (fromPlayer.role === Role.MOUTH_GENERIC && isMouthRole(synonym));
    if (canRefine) {
      return {
        role: synonym,
        side: playerSide !== 'C' ? playerSide : explicitSide,
      };
    }
  }

  return {
    role: fromPlayer.role,
    side: playerSide !== 'C' ? playerSide : explicitSide,
  };
}

/** Returns tight alpha bounding box ignoring faint anti-alias dust (`alpha <= alphaThreshold`). */
export function computeTightAlphaBounds(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  alphaThreshold = 8
): TightBounds | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return null;
  }
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const alpha = rgba[rowOffset + x * 4 + 3];
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export interface IncludedAssemblyLayer {
  readonly id: string;
  readonly role: RigRole;
  readonly side: PartSide;
  readonly zIndex: number;
  readonly group: PartGroup;
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray | Uint8Array;
  readonly bounds: TightBounds;
}

export interface ValidatedAssemblyLayers {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly included: readonly IncludedAssemblyLayer[];
  readonly warnings: readonly LayerAssemblyWarning[];
}

function basePartIdForRole(role: RigRole, side: PartSide): string {
  if (side === 'L' || side === 'R') {
    if (role.startsWith('eye_')) {
      return `eye_${side}_${role.slice(4)}`;
    }
    if (role.startsWith('mouth_')) {
      return `mouth_${side}_${role.slice(6)}`;
    }
    return `${role}_${side}`;
  }
  return role;
}

function sideSortKey(side: PartSide): number {
  if (side === 'C') return 0;
  if (side === 'R') return 1;
  return 2;
}

/** Validates layer inputs strictly without silently resizing or dropping broken layers. */
export function validateAssemblyLayers(
  layers: readonly DecodedRgbaLayer[],
  alphaThreshold = 8
): ValidatedAssemblyLayers {
  if (layers.length === 0) {
    throw new LayerAssemblyError('NO_FILES', 'Add at least one PNG or WebP layer image.');
  }

  const active = layers
    .map((layer, originalIndex) => ({ layer, originalIndex }))
    .filter(({ layer }) => layer.assignment.role !== ASSEMBLER_IGNORE_ROLE);

  if (active.length === 0) {
    throw new LayerAssemblyError(
      'NO_FILES',
      'All layers are ignored. Assign a role to at least one layer.'
    );
  }

  if (active.length > PACKAGE_LIMITS.maxRemoteRigParts) {
    throw new LayerAssemblyError(
      'TOO_MANY_PARTS',
      `Too many layers (${active.length}). The maximum allowed is ${PACKAGE_LIMITS.maxRemoteRigParts}.`,
      { count: active.length, limit: PACKAGE_LIMITS.maxRemoteRigParts }
    );
  }

  for (const { layer } of active) {
    assertCanvasDimensions(layer.fileName, layer.width, layer.height);
  }

  const canvasWidth = active[0].layer.width;
  const canvasHeight = active[0].layer.height;
  const hasMismatch = active.some(
    ({ layer }) => layer.width !== canvasWidth || layer.height !== canvasHeight
  );
  if (hasMismatch) {
    const summary = active
      .map(({ layer }) => `${layer.fileName} (${layer.width}×${layer.height})`)
      .join(', ');
    throw new LayerAssemblyError(
      'CANVAS_MISMATCH',
      `All layers must share the same canvas size. Found: ${summary}.`,
      {
        expected: `${canvasWidth}×${canvasHeight}`,
        layers: active.map(({ layer }) => ({
          fileName: layer.fileName,
          width: layer.width,
          height: layer.height,
        })),
      }
    );
  }

  const expectedByteLength = canvasWidth * canvasHeight * 4;
  const withBounds: Array<{
    layer: DecodedRgbaLayer;
    role: RigRole;
    side: PartSide;
    bounds: TightBounds;
    originalIndex: number;
  }> = [];

  for (const { layer, originalIndex } of active) {
    if (!isRigRole(layer.assignment.role)) {
      throw new LayerAssemblyError(
        'NO_FILES',
        `Unsupported role "${String(layer.assignment.role)}" for "${layer.fileName}".`
      );
    }
    if (layer.rgba.length !== expectedByteLength || layer.rgba.byteLength !== expectedByteLength) {
      throw new LayerAssemblyError(
        'INVALID_RGBA',
        `"${layer.fileName}" has invalid RGBA buffer length (expected ${expectedByteLength} bytes, got ${layer.rgba.byteLength}).`,
        {
          fileName: layer.fileName,
          expectedBytes: expectedByteLength,
          actualBytes: layer.rgba.byteLength,
        }
      );
    }
    const bounds = computeTightAlphaBounds(layer.rgba, canvasWidth, canvasHeight, alphaThreshold);
    if (!bounds) {
      throw new LayerAssemblyError(
        'EMPTY_LAYER',
        `"${layer.fileName}" is completely transparent and contains no visible pixels.`,
        { fileName: layer.fileName }
      );
    }
    withBounds.push({
      layer,
      role: layer.assignment.role,
      side: layer.assignment.side,
      bounds,
      originalIndex,
    });
  }

  const hasBase = withBounds.some((item) => BASE_LAYER_ROLES.has(item.role));
  if (!hasBase) {
    throw new LayerAssemblyError(
      'MISSING_BASE_LAYER',
      'Missing base layer. Assign at least one layer to face_base, body_inner, or body_generic.'
    );
  }

  withBounds.sort((a, b) => {
    const zDiff = defaultZOrderForRole(a.role) - defaultZOrderForRole(b.role);
    if (zDiff !== 0) return zDiff;
    const sDiff = sideSortKey(a.side) - sideSortKey(b.side);
    if (sDiff !== 0) return sDiff;
    return a.originalIndex - b.originalIndex;
  });

  const usedIds = new Map<string, number>();
  const warnings: LayerAssemblyWarning[] = [];
  const included: IncludedAssemblyLayer[] = withBounds.map((item, zIndex) => {
    const baseId = basePartIdForRole(item.role, item.side);
    const seen = (usedIds.get(baseId) ?? 0) + 1;
    usedIds.set(baseId, seen);
    const id = seen === 1 ? baseId : `${baseId}_${seen}`;
    if (seen > 1) {
      warnings.push({
        code: item.role === Role.FACE_BASE ? 'MULTIPLE_FACE_BASE' : 'DUPLICATE_ROLE',
        role: item.role,
        partId: id,
        fileName: item.layer.fileName,
        message: `Duplicate role "${baseId}" assigned to "${item.layer.fileName}"; renamed to "${id}".`,
      });
    }
    return {
      id,
      role: item.role,
      side: item.side,
      zIndex,
      group: defaultGroupForRole(item.role),
      fileName: item.layer.fileName,
      width: canvasWidth,
      height: canvasHeight,
      rgba: item.layer.rgba,
      bounds: item.bounds,
    };
  });

  if (!included.some((item) => item.role === Role.FACE_BASE)) {
    warnings.push({
      code: 'MISSING_FACE_BASE',
      role: Role.FACE_BASE,
      message: 'No face_base layer assigned; head anchors were estimated from the body layer.',
    });
  }

  return { canvasWidth, canvasHeight, included, warnings };
}

export interface EstimatedRigAnchors {
  readonly headPivot: readonly [number, number];
  readonly neckPivot: readonly [number, number];
  readonly eyeLCenter: readonly [number, number];
  readonly eyeRCenter: readonly [number, number];
  readonly mouthCenter: readonly [number, number];
  readonly clipByMap: ReadonlyMap<string, string>;
  readonly eyeGaze?: EyeGazeConfig;
  readonly bangsShadow: { readonly alpha: number; readonly offsetY: number };
}

function centerOf(b: TightBounds): [number, number] {
  return [b.x + b.w * 0.5, b.y + b.h * 0.5];
}

function roundPoint(pt: readonly [number, number], w: number, h: number): [number, number] {
  return [
    round1(clamp(pt[0], 0, w)),
    round1(clamp(pt[1], 0, h)),
  ];
}

/** Computes pivots, auto `clipBy`, `eyeGaze`, and `bangsShadow` purely from painted alpha boxes. */
export function estimateRigAnchors(
  parts: readonly Pick<IncludedAssemblyLayer, 'id' | 'role' | 'side' | 'bounds'>[],
  canvasWidth: number,
  canvasHeight: number
): EstimatedRigAnchors {
  const face = parts.find((p) => p.role === Role.FACE_BASE);
  const body =
    parts.find((p) => p.role === Role.BODY_INNER) ??
    parts.find((p) => p.role === Role.BODY_GENERIC);
  const neckShadow = parts.find((p) => p.role === Role.NECK_SHADOW);
  const bangs = parts.find((p) => p.role === Role.HAIR_BANGS);

  const rawHeadPivot: [number, number] = face
    ? [face.bounds.x + face.bounds.w * 0.5, face.bounds.y + face.bounds.h * 0.94]
    : body
      ? [body.bounds.x + body.bounds.w * 0.5, body.bounds.y + body.bounds.h * 0.12]
      : [canvasWidth * 0.5, canvasHeight * 0.45];
  const headPivot = roundPoint(rawHeadPivot, canvasWidth, canvasHeight);

  let rawNeckPivot: [number, number];
  if (neckShadow) {
    rawNeckPivot = [
      neckShadow.bounds.x + neckShadow.bounds.w * 0.5,
      neckShadow.bounds.y + neckShadow.bounds.h * 0.6,
    ];
  } else if (face && body) {
    const targetY = face.bounds.y + face.bounds.h * 1.04;
    const boundA = face.bounds.y + face.bounds.h * 0.95;
    const boundB = body.bounds.y + body.bounds.h * 0.25;
    rawNeckPivot = [
      face.bounds.x + face.bounds.w * 0.5,
      clamp(targetY, Math.min(boundA, boundB), Math.max(boundA, boundB)),
    ];
  } else {
    rawNeckPivot = [
      headPivot[0],
      clamp(
        headPivot[1] + Math.max(16, (face?.bounds.h ?? canvasHeight * 0.2) * 0.12),
        1,
        Math.max(1, canvasHeight - 1)
      ),
    ];
  }
  const neckPivot = roundPoint(rawNeckPivot, canvasWidth, canvasHeight);

  const findEye = (side: 'L' | 'R') =>
    parts.find((p) => p.role === Role.EYE_SCLERA && p.side === side) ??
    parts.find((p) => isEyeRole(p.role) && p.side === side);

  const eyeLPart = findEye('L');
  const eyeRPart = findEye('R');
  const faceCx = face ? face.bounds.x + face.bounds.w * 0.5 : headPivot[0];

  // Live2D convention: character's left eye (L) sits on viewer's right (+x).
  let rawEyeL: [number, number];
  let rawEyeR: [number, number];
  if (eyeLPart && eyeRPart) {
    rawEyeL = centerOf(eyeLPart.bounds);
    rawEyeR = centerOf(eyeRPart.bounds);
  } else if (eyeLPart) {
    rawEyeL = centerOf(eyeLPart.bounds);
    rawEyeR = [faceCx * 2 - rawEyeL[0], rawEyeL[1]];
  } else if (eyeRPart) {
    rawEyeR = centerOf(eyeRPart.bounds);
    rawEyeL = [faceCx * 2 - rawEyeR[0], rawEyeR[1]];
  } else if (face) {
    rawEyeL = [faceCx + face.bounds.w * 0.22, face.bounds.y + face.bounds.h * 0.52];
    rawEyeR = [faceCx - face.bounds.w * 0.22, face.bounds.y + face.bounds.h * 0.52];
  } else {
    const fallbackSpan = Math.max(24, canvasWidth * 0.08);
    rawEyeL = [headPivot[0] + fallbackSpan * 0.5, headPivot[1] - fallbackSpan * 0.8];
    rawEyeR = [headPivot[0] - fallbackSpan * 0.5, headPivot[1] - fallbackSpan * 0.8];
  }
  let eyeLCenter = roundPoint(rawEyeL, canvasWidth, canvasHeight);
  let eyeRCenter = roundPoint(rawEyeR, canvasWidth, canvasHeight);
  if (eyeLCenter[0] < eyeRCenter[0]) {
    [eyeLCenter, eyeRCenter] = [eyeRCenter, eyeLCenter];
  }

  const mouthPart =
    parts.find((p) => p.role === Role.MOUTH_CAVITY) ??
    parts.find((p) => p.role === Role.MOUTH_CLOSED) ??
    parts.find((p) => isMouthRole(p.role));
  const rawMouth: [number, number] = mouthPart
    ? centerOf(mouthPart.bounds)
    : face
      ? [faceCx, face.bounds.y + face.bounds.h * 0.78]
      : [headPivot[0], headPivot[1] - Math.max(12, canvasHeight * 0.03)];
  const mouthCenter = roundPoint(rawMouth, canvasWidth, canvasHeight);

  // Auto clipBy wiring (only when the target mask layer actually exists).
  const clipByMap = new Map<string, string>();
  const scleraBySide = new Map<PartSide, typeof parts[number]>();
  const irisBySide = new Map<PartSide, typeof parts[number]>();
  for (const part of parts) {
    if (part.role === Role.EYE_SCLERA && !scleraBySide.has(part.side)) {
      scleraBySide.set(part.side, part);
    }
    if (part.role === Role.EYE_IRIS && !irisBySide.has(part.side)) {
      irisBySide.set(part.side, part);
    }
  }
  const mouthCavity = parts.find((p) => p.role === Role.MOUTH_CAVITY);
  const bodyInner = parts.find((p) => p.role === Role.BODY_INNER);

  for (const part of parts) {
    if (EYE_CLIP_ROLES.has(part.role)) {
      const mask = scleraBySide.get(part.side);
      if (mask) clipByMap.set(part.id, mask.id);
    } else if (MOUTH_CLIP_ROLES.has(part.role) && mouthCavity) {
      clipByMap.set(part.id, mouthCavity.id);
    } else if (part.role === Role.NECK_SHADOW && bodyInner) {
      clipByMap.set(part.id, bodyInner.id);
    }
  }

  // Auto conservative eyeGaze measured from sclera/iris clearance.
  const dxSamples: number[] = [];
  const dySamples: number[] = [];
  for (const side of ['L', 'R', 'C'] as const) {
    const sclera = scleraBySide.get(side);
    const iris = irisBySide.get(side);
    if (!sclera || !iris) continue;
    const clearW = sclera.bounds.w - iris.bounds.w;
    const clearH = sclera.bounds.h - iris.bounds.h;
    dxSamples.push(clearW <= 0 ? 0 : clamp(clearW * 0.45, 2, 14));
    dySamples.push(clearH <= 0 ? 0 : clamp(clearH * 0.35, 1.5, 10));
  }
  let eyeGaze: EyeGazeConfig | undefined;
  if (dxSamples.length > 0 && dySamples.length > 0) {
    const dx = dxSamples.reduce((a, b) => a + b, 0) / dxSamples.length;
    const dy = dySamples.reduce((a, b) => a + b, 0) / dySamples.length;
    eyeGaze = {
      irisX: round1(dx),
      irisUpY: round1(dy),
      irisDownY: round1(dy * 0.8),
      pupilX: round1(dx * 1.1),
      pupilUpY: round1(dy * 1.1),
      pupilDownY: round1(dy * 0.9),
      highlightMainX: round1(dx * 0.35),
      highlightMainY: round1(dy * 0.35),
      highlightSubX: round1(dx * 0.45),
      highlightSubY: round1(dy * 0.45),
    };
  }

  const eyeSpan = Math.hypot(eyeLCenter[0] - eyeRCenter[0], eyeLCenter[1] - eyeRCenter[1]);
  const bangsShadow = bangs
    ? { alpha: 0.14, offsetY: Math.max(4, Math.round(eyeSpan * 0.08)) }
    : { alpha: 0, offsetY: 0 };

  return {
    headPivot,
    neckPivot,
    eyeLCenter,
    eyeRCenter,
    mouthCenter,
    clipByMap,
    ...(eyeGaze ? { eyeGaze } : {}),
    bangsShadow,
  };
}

function estimatePartPivot(
  part: IncludedAssemblyLayer,
  anchors: EstimatedRigAnchors
): [number, number] {
  const { bounds, role } = part;
  const cx = round1(bounds.x + bounds.w * 0.5);
  const cy = round1(bounds.y + bounds.h * 0.5);
  if (isEyeRole(role) || isMouthRole(role) || role === Role.BROW || role === Role.NOSE || role === Role.BLUSH) {
    return [cx, cy];
  }
  if (
    role === Role.HAIR_BANGS ||
    role === Role.HAIR_SIDE ||
    role === Role.HAIR_BACK_STRAND ||
    role === Role.BACK_HAIR_WARP ||
    role === Role.TWINTAIL
  ) {
    return [cx, round1(bounds.y)];
  }
  if (role === Role.NECK_SHADOW) {
    return [anchors.neckPivot[0], anchors.neckPivot[1]];
  }
  if (movesWithHead(role)) {
    return [anchors.headPivot[0], anchors.headPivot[1]];
  }
  return [cx, cy];
}

function meshDensity(dim: number): number {
  return clamp(Math.round(dim / 48), 4, 24);
}

export interface AssembledPackJson {
  readonly schema: 1;
  readonly id: string;
  readonly order: number;
  readonly accent: string;
  readonly assetBase: string;
  readonly rig: string;
  readonly avatar: { readonly candidates: readonly string[]; readonly badgeStyle: 'portrait' };
  readonly render: {
    readonly bangsShadow: { readonly alpha: number; readonly offsetY: number };
    readonly eyeGaze?: EyeGazeConfig;
  };
  readonly props: readonly [];
  readonly license: string;
  readonly i18n: Record<
    PackLocale,
    {
      readonly name: string;
      readonly studioTitle: string;
      readonly tagline: string;
      readonly featureHint: string;
      readonly keywords: string;
    }
  >;
}

export interface AssembledRigPart {
  readonly id: string;
  readonly name: string;
  readonly group: PartGroup;
  readonly role: RigRole;
  readonly side: PartSide;
  readonly zIndex: number;
  readonly pivot: readonly [number, number];
  readonly bounds: TightBounds;
  readonly meshCols: number;
  readonly meshRows: number;
  readonly src: string;
  readonly clipBy?: string;
  readonly visible: true;
  readonly opacity: 1;
}

export interface AssembledRigJson {
  readonly schema: 2;
  readonly modelName: string;
  readonly version: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly headPivot: readonly [number, number];
  readonly neckPivot: readonly [number, number];
  readonly eyeLCenter: readonly [number, number];
  readonly eyeRCenter: readonly [number, number];
  readonly mouthCenter: readonly [number, number];
  readonly bust: false;
  readonly parts: readonly AssembledRigPart[];
}

export interface AssembleRigInput {
  readonly characterName: string;
  readonly layers: readonly DecodedRgbaLayer[];
  readonly alphaThreshold?: number;
  readonly encodeCrop: (
    rgba: Uint8ClampedArray | Uint8Array,
    srcW: number,
    srcH: number,
    bounds: TightBounds
  ) => Uint8Array | Promise<Uint8Array>;
  readonly encodeAvatar?: (
    rgba: Uint8ClampedArray | Uint8Array,
    srcW: number,
    srcH: number,
    bounds: TightBounds
  ) => Uint8Array | Promise<Uint8Array>;
}

export interface AssembledRigSummary {
  readonly packId: string;
  readonly displayName: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly partCount: number;
  readonly clippedPartCount: number;
  readonly hasAvatar: boolean;
}

export interface AssembledRigResult {
  readonly packJson: AssembledPackJson;
  readonly rigJson: AssembledRigJson;
  readonly entries: ZipEntry[];
  readonly warnings: readonly LayerAssemblyWarning[];
  readonly summary: AssembledRigSummary;
}

function buildLocalizedPackCopy(displayName: string, packId: string): AssembledPackJson['i18n'] {
  const keywords = `${displayName} ${packId} local assembled`;
  const template: Record<PackLocale, AssembledPackJson['i18n'][PackLocale]> = {
    'zh-CN': {
      name: displayName,
      studioTitle: `${displayName} Studio`,
      tagline: '本地图层拼装角色',
      featureHint: '离线 RGBA 图层拼装',
      keywords,
    },
    'zh-TW': {
      name: displayName,
      studioTitle: `${displayName} Studio`,
      tagline: '本地圖層拼裝角色',
      featureHint: '離線 RGBA 圖層拼裝',
      keywords,
    },
    en: {
      name: displayName,
      studioTitle: `${displayName} Studio`,
      tagline: 'Assembled local character',
      featureHint: 'Offline RGBA layer assembly',
      keywords,
    },
    ja: {
      name: displayName,
      studioTitle: `${displayName} Studio`,
      tagline: 'ローカルレイヤー組立てキャラ',
      featureHint: 'オフライン RGBA レイヤー組立て',
      keywords,
    },
    ko: {
      name: displayName,
      studioTitle: `${displayName} Studio`,
      tagline: '로컬 레이어 조립 캐릭터',
      featureHint: '오프라인 RGBA 레이어 조립',
      keywords,
    },
  };
  const out = {} as AssembledPackJson['i18n'];
  for (const locale of PACK_LOCALES) {
    out[locale] = template[locale];
  }
  return out;
}

/** Enforces integer canvas dimensions within the player limit before pixel allocation. */
export function assertCanvasDimensions(
  fileName: string,
  width: number,
  height: number,
  limit: number = PACKAGE_LIMITS.maxRemoteCanvasDim
): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > limit ||
    height > limit
  ) {
    throw new LayerAssemblyError(
      'CANVAS_TOO_LARGE',
      `"${fileName}" has invalid dimensions ${width}×${height} (max ${limit}×${limit}).`,
      { fileName, width, height, limit }
    );
  }
}

/**
 * Commits parsed preview packs only if the assembler dialog is still mounted.
 * If cancelled/unmounted while async work was in flight, revokes every allocated
 * local pack immediately without mutating active Studio state.
 */
export function commitPreviewPacksIfMounted<
  T extends { readonly localSource?: { readonly revoke: () => void } },
>(
  isMounted: () => boolean,
  packs: readonly T[],
  onCommit: (packs: readonly T[]) => void,
  onClose: () => void
): boolean {
  if (!isMounted()) {
    for (const pack of packs) {
      try {
        pack.localSource?.revoke();
      } catch {
        // Ignore teardown revoke errors
      }
    }
    return false;
  }
  onCommit(packs);
  onClose();
  return true;
}

/** Converts `writeZip` entries to `parseLocalCharacterFiles` entries without copying bytes. */
export function zipEntriesToLocalFiles(entries: readonly ZipEntry[]): LocalPackageFileEntry[] {
  return entries.map(({ path, data }) => ({ path, bytes: data }));
}

/** Assembles validated RGBA layers into a single canonical `ZipEntry[]` list for both preview and ZIP export. */
export async function assembleRigFromLayers(
  input: AssembleRigInput
): Promise<AssembledRigResult> {
  const displayName = input.characterName.trim() || 'Custom Character';
  const packId = sanitizePackId(displayName);
  const validated = validateAssemblyLayers(input.layers, input.alphaThreshold ?? 8);
  const { canvasWidth, canvasHeight, included, warnings } = validated;
  const anchors = estimateRigAnchors(included, canvasWidth, canvasHeight);

  const parts: AssembledRigPart[] = included.map((part) => {
    const clipBy = anchors.clipByMap.get(part.id);
    return {
      id: part.id,
      name: part.id,
      group: part.group,
      role: part.role,
      side: part.side,
      zIndex: part.zIndex,
      pivot: estimatePartPivot(part, anchors),
      bounds: part.bounds,
      meshCols: meshDensity(part.bounds.w),
      meshRows: meshDensity(part.bounds.h),
      src: `./parts/${part.id}.png`,
      ...(clipBy ? { clipBy } : {}),
      visible: true,
      opacity: 1,
    };
  });

  const rigJson: AssembledRigJson = {
    schema: 2,
    modelName: displayName,
    version: '1.0.0-assembled',
    canvasWidth,
    canvasHeight,
    headPivot: anchors.headPivot,
    neckPivot: anchors.neckPivot,
    eyeLCenter: anchors.eyeLCenter,
    eyeRCenter: anchors.eyeRCenter,
    mouthCenter: anchors.mouthCenter,
    bust: false,
    parts,
  };

  // Validate against the real player boundary before emitting any archive bytes.
  parseRigManifest(rigJson, packId as CharacterId, {
    maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
    maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
  });

  const packJson: AssembledPackJson = {
    schema: 1,
    id: packId,
    order: 900,
    accent: '#0284C7',
    assetBase: './',
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    render: {
      bangsShadow: anchors.bangsShadow,
      ...(anchors.eyeGaze ? { eyeGaze: anchors.eyeGaze } : {}),
    },
    props: [],
    license: 'Local Private Asset',
    i18n: buildLocalizedPackCopy(displayName, packId),
  };

  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [
    { path: 'pack.json', data: encoder.encode(JSON.stringify(packJson, null, 2)) },
    { path: 'rig.json', data: encoder.encode(JSON.stringify(rigJson, null, 2)) },
  ];

  for (const part of included) {
    const pngBytes = await input.encodeCrop(part.rgba, canvasWidth, canvasHeight, part.bounds);
    entries.push({ path: `parts/${part.id}.png`, data: pngBytes });
  }

  let hasAvatar = false;
  if (input.encodeAvatar) {
    const avatarSource = included.find((p) => p.role === Role.FACE_BASE) ?? included[0];
    const avatarBytes = await input.encodeAvatar(
      avatarSource.rgba,
      canvasWidth,
      canvasHeight,
      avatarSource.bounds
    );
    entries.push({ path: 'avatar.png', data: avatarBytes });
    hasAvatar = true;
  }

  // Keep reference to ROLE_NAMES so role completeness checks stay anchored to SDK exports.
  if (ROLE_NAMES.length === 0) {
    throw new LayerAssemblyError('NO_FILES', 'Player role vocabulary is empty.');
  }

  return {
    packJson,
    rigJson,
    entries,
    warnings,
    summary: {
      packId,
      displayName,
      canvasWidth,
      canvasHeight,
      partCount: parts.length,
      clippedPartCount: anchors.clipByMap.size,
      hasAvatar,
    },
  };
}
