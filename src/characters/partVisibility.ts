import type { CharacterPropSpec } from './types.ts';

export interface ResolveEffectivePartVisibilityInput {
  /** Manifest default visibility per part ID (`part.visible`). */
  rigDefaults: Readonly<Record<string, boolean>>;
  /** Pure user base visibility overrides (manual layer toggles, prop toggles, outfit accessories). */
  baseVisibility: Readonly<Record<string, boolean>>;
  /** Active expression's declarative `partVisibility` map, if any. */
  expressionVisibility?: Readonly<Record<string, boolean>> | null;
  /**
   * Post-expression manual visibility overrides (e.g. toggling off an expression-forced prop
   * while that expression remains active). Cleared whenever `activeExpressionId` changes.
   */
  exprPartOverrides?: Readonly<Record<string, boolean>> | null;
  /** Active character pack's prop declarations (`attach` and `hidesParts`). */
  props?: readonly Pick<CharacterPropSpec, 'id' | 'attach' | 'hidesParts'>[];
}

export type PartStateMap = Record<string, { visible: boolean; opacity: number }>;

export interface ComputePartVisibilityPatchInput {
  partStates: Readonly<PartStateMap>;
  entries: Readonly<Record<string, boolean>>;
  expressionVisibility?: Readonly<Record<string, boolean>> | null;
  exprPartOverrides: Readonly<Record<string, boolean>>;
  fallbackVisible?: boolean;
}

export interface ComputePartVisibilityPatchResult {
  nextBase: PartStateMap;
  nextOverrides: Record<string, boolean>;
  overridesChanged: boolean;
}

const UNSAFE_PART_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Pure helper applying one or more base visibility toggles while recording post-expression
 * overrides for any part controlled by the active expression preset.
 */
export function computePartVisibilityPatch({
  partStates,
  entries,
  expressionVisibility,
  exprPartOverrides,
  fallbackVisible = true,
}: ComputePartVisibilityPatchInput): ComputePartVisibilityPatchResult {
  const nextBase: PartStateMap = { ...partStates };
  let nextOverrides: Record<string, boolean> = exprPartOverrides as Record<string, boolean>;
  let overridesChanged = false;
  for (const [id, visible] of Object.entries(entries)) {
    if (UNSAFE_PART_KEYS.has(id)) continue;
    const existing = Object.prototype.hasOwnProperty.call(nextBase, id) ? nextBase[id] : undefined;
    nextBase[id] = { ...(existing ?? { visible: fallbackVisible, opacity: 1 }), visible };
    if (
      expressionVisibility &&
      Object.prototype.hasOwnProperty.call(expressionVisibility, id)
    ) {
      if (!overridesChanged) {
        nextOverrides = { ...nextOverrides };
        overridesChanged = true;
      }
      nextOverrides[id] = visible;
    }
  }
  return { nextBase, nextOverrides, overridesChanged };
}

/**
 * Pure, order-independent declarative visibility composer.
 *
 * Evaluation order:
 * 1. Start from `baseVisibility[id] ?? rigDefaults[id] ?? true`.
 * 2. Overlay active `expressionVisibility` for known rig parts.
 * 3. Overlay `exprPartOverrides` (post-expression manual toggles) for known rig parts.
 * 4. Kinematic parent suppression: if an active prop has `attach: 'hand_R'` (`'hand_L'`) and its
 *    anchor limb `arm_R` (`arm_L`) exists in `rigDefaults` and is currently hidden, hide the prop
 *    so a held prop never floats detached from a hidden arm.
 * 5. For every effectively visible prop declaring `hidesParts`, hide each referenced part.
 */
export function resolveEffectivePartVisibility({
  rigDefaults,
  baseVisibility,
  expressionVisibility,
  exprPartOverrides,
  props,
}: ResolveEffectivePartVisibilityInput): Record<string, boolean> {
  const effective: Record<string, boolean> = {};
  const knownIds = new Set<string>([
    ...Object.keys(rigDefaults),
    ...Object.keys(baseVisibility),
  ]);

  for (const id of knownIds) {
    effective[id] = baseVisibility[id] ?? rigDefaults[id] ?? true;
  }

  if (expressionVisibility) {
    for (const [id, vis] of Object.entries(expressionVisibility)) {
      if (knownIds.has(id)) {
        effective[id] = vis;
      }
    }
  }

  if (exprPartOverrides) {
    for (const [id, vis] of Object.entries(exprPartOverrides)) {
      if (knownIds.has(id)) {
        effective[id] = vis;
      }
    }
  }

  if (props && props.length > 0) {
    // Pass 4: kinematic parent suppression for hand-held props
    for (const prop of props) {
      if (effective[prop.id] !== true) continue;
      const anchorLimb =
        prop.attach === 'hand_R' ? 'arm_R' : prop.attach === 'hand_L' ? 'arm_L' : null;
      if (
        anchorLimb &&
        Object.prototype.hasOwnProperty.call(rigDefaults, anchorLimb) &&
        effective[anchorLimb] === false
      ) {
        effective[prop.id] = false;
      }
    }

    // Pass 5: hidesParts suppression for every prop that remains effectively visible
    for (const prop of props) {
      if (effective[prop.id] !== true || !prop.hidesParts?.length) continue;
      for (const hiddenId of prop.hidesParts) {
        if (knownIds.has(hiddenId)) {
          effective[hiddenId] = false;
        }
      }
    }
  }

  return effective;
}

/**
 * Projects an effective visibility map onto a base `{ visible, opacity }` map without mutating
 * user-controlled base states or opacities.
 */
export function composePartStates(
  basePartStates: Readonly<PartStateMap>,
  effectiveVisibility: Readonly<Record<string, boolean>>,
  defaultOpacities?: Readonly<Record<string, number>>
): PartStateMap {
  const next: PartStateMap = {};
  const ids = new Set<string>([
    ...Object.keys(basePartStates),
    ...Object.keys(effectiveVisibility),
  ]);
  for (const id of ids) {
    const base = basePartStates[id];
    const visible = effectiveVisibility[id] ?? base?.visible ?? true;
    const opacity = base?.opacity ?? defaultOpacities?.[id] ?? 1;
    next[id] = { visible, opacity };
  }
  return next;
}
