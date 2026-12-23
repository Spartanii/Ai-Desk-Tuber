/**
 * Accessory protocol — shared pure data types and validation helpers.
 */

export const ACCESSORY_LIMITS = {
  /** Longest side in pixels. */
  maxDimension: 512,
  minDimension: 8,
  maxNameLength: 24,
} as const;

export type AccessoryAnchor = 'head' | 'body' | 'float';
export const ACCESSORY_ANCHORS: readonly AccessoryAnchor[] = ['head', 'body', 'float'];

/**
 * Placement relative to the anchor origin. All three values are in "eye units" (the distance
 * between the rig's eye centres), so one placement fits rigs of any canvas size.
 * `size` is the accessory's width.
 */
export interface AccessoryPlacement {
  x: number;
  y: number;
  size: number;
}

export const PLACEMENT_RANGE = {
  offset: 8,
  minSize: 0.2,
  maxSize: 10,
  defaultSize: 1.6,
} as const;

export interface AccessoryItem {
  id: string;
  name: string;
  anchor: AccessoryAnchor;
  placement: AccessoryPlacement;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
  likes: number;
}

/** Control, zero-width, bidi-override and markup characters that must never reach a public name. */
function isUnsafeNameChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    (code >= 0x2060 && code <= 0x206f) ||
    code === 0xfeff ||
    ch === '<' ||
    ch === '>'
  );
}

/** Trims, collapses whitespace and strips control / markup characters. Null when nothing usable is left. */
export function sanitizeAccessoryName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = Array.from(raw.normalize('NFKC'), (ch) => (isUnsafeNameChar(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  if (chars.length === 0 || chars.length > ACCESSORY_LIMITS.maxNameLength) return null;
  return cleaned;
}

export function parseAccessoryAnchor(raw: unknown): AccessoryAnchor | null {
  return ACCESSORY_ANCHORS.includes(raw as AccessoryAnchor) ? (raw as AccessoryAnchor) : null;
}

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

export function normalizePlacement(raw: unknown): AccessoryPlacement {
  const src = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const round = (v: number) => Math.round(v * 1_000) / 1_000;
  return {
    x: round(clampNumber(src.x, -PLACEMENT_RANGE.offset, PLACEMENT_RANGE.offset, 0)),
    y: round(clampNumber(src.y, -PLACEMENT_RANGE.offset, PLACEMENT_RANGE.offset, 0)),
    size: round(clampNumber(src.size, PLACEMENT_RANGE.minSize, PLACEMENT_RANGE.maxSize, PLACEMENT_RANGE.defaultSize)),
  };
}
