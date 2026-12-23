// Pure interaction, keyboard, initial-load, cover-generation, and video-export lifecycle helpers for SarCardStage.
import { COLOR_KEYS, LIMITS, type SarEffect, type SarItem } from './sarPresets.ts';

function clampGain(value: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(LIMITS.gain, Math.max(0, value));
}

/**
 * Builds the renderer config for capturing an effect swatch using that effect's own
 * saved gains (`holo`, `glass`, `sand`, `depth`) instead of flat defaults.
 */
export function buildEffectCoverConfig<
  T extends { holo: number; glass: number; sand: number; depth: number },
>(base: T, effect: Pick<SarEffect, 'holo' | 'glass' | 'sand' | 'depth'>): T {
  return {
    ...base,
    holo: clampGain(effect.holo, base.holo),
    glass: clampGain(effect.glass, base.glass),
    sand: clampGain(effect.sand, base.sand),
    depth: clampGain(effect.depth, base.depth),
  };
}

/**
 * Deterministic visual fingerprint for a coverless effect swatch so re-synced or edited
 * effects with the same `id` invalidate cached auto-covers when gains, finishes, or colors change.
 */
export function effectCoverSignature(effect: SarEffect, defaultGain = 100): string {
  const palette = COLOR_KEYS.map((key) => effect.colors[key]).join(',');
  const sequins = effect.colors.sequins.join(',');
  return [
    effect.pattern,
    effect.material,
    effect.lighting,
    effect.motif,
    clampGain(effect.holo, defaultGain),
    clampGain(effect.glass, defaultGain),
    clampGain(effect.sand, defaultGain),
    clampGain(effect.depth, defaultGain),
    palette,
    sequins,
  ].join('|');
}

export interface CachedEffectCover {
  sig: string;
  url: string;
}

export interface PendingEffectCover {
  id: string;
  effect: SarEffect;
  sig: string;
}

/**
 * Selects coverless effect items that need a (re-)rendered fallback swatch, preserving
 * first-seen precedence (e.g. `mine` over `remote` on colliding IDs) and invalidating
 * cached swatches whenever an item's effect signature changes.
 */
export function collectMissingEffectCovers(
  items: readonly SarItem[],
  cached: Readonly<Record<string, CachedEffectCover | undefined>>
): PendingEffectCover[] {
  const seen = new Set<string>();
  const missing: PendingEffectCover[] = [];
  for (const it of items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    if (it.kind !== 'effect' || !it.effect || it.cover) continue;
    const sig = effectCoverSignature(it.effect);
    if (cached[it.id]?.sig === sig) continue;
    missing.push({ id: it.id, effect: it.effect, sig });
  }
  return missing;
}

/**
 * Defer fallback cover generation whenever the shared WebGL canvas is owned by an active
 * video export or frozen behind a video preview dialog.
 */
export function canGenerateSarCovers(input: {
  ready: boolean;
  busy: boolean;
  hasVideo: boolean;
  exporting?: boolean;
}): boolean {
  return Boolean(input.ready && !input.busy && !input.hasVideo && !input.exporting);
}

export interface SarPointerState {
  hovering: boolean;
  dragging: boolean;
  pointerId: number | null;
  down: [number, number, number] | null;
  pressed: number;
}

export function createSarPointerState(): SarPointerState {
  return { hovering: false, dragging: false, pointerId: null, down: null, pressed: -9 };
}

export function resetSarPointerState(state: SarPointerState): void {
  state.dragging = false;
  state.hovering = false;
  state.pointerId = null;
  state.down = null;
}

export function applySarPointerDown(
  state: SarPointerState,
  pointerId: number,
  clientX: number,
  clientY: number,
  nowMs: number,
  pointerType = 'mouse',
  button = 0
): boolean {
  if (pointerType === 'mouse' && button !== 0) {
    return false;
  }
  if (state.dragging && state.pointerId !== null && state.pointerId !== pointerId) {
    return false;
  }
  state.dragging = true;
  state.hovering = true;
  state.pointerId = pointerId;
  state.down = [clientX, clientY, nowMs];
  return true;
}

export function applySarPointerMove(
  state: SarPointerState,
  pointerId: number,
  pointerType: string
): boolean {
  if (state.dragging && state.pointerId !== null && state.pointerId !== pointerId) {
    return false;
  }
  if (pointerType !== 'touch' || state.dragging) {
    state.hovering = true;
    return true;
  }
  return false;
}

export function applySarPointerUp(
  state: SarPointerState,
  pointerId: number,
  pointerType: string,
  clientX: number,
  clientY: number,
  nowMs: number
): { handled: boolean; isTap: boolean } {
  if (!state.dragging) return { handled: false, isTap: false };
  if (state.pointerId !== null && state.pointerId !== pointerId) {
    return { handled: false, isTap: false };
  }
  const isTap = Boolean(
    state.down &&
      Math.hypot(clientX - state.down[0], clientY - state.down[1]) < 8 &&
      nowMs - state.down[2] < 280
  );
  state.dragging = false;
  state.pointerId = null;
  state.down = null;
  if (isTap) {
    state.pressed = nowMs / 1000;
  }
  if (pointerType === 'touch') {
    state.hovering = false;
  }
  return { handled: true, isTap };
}

export function applySarPointerCancel(state: SarPointerState, pointerId?: number): boolean {
  if (pointerId !== undefined && state.pointerId !== null && state.pointerId !== pointerId) {
    return false;
  }
  const changed = state.dragging || state.hovering || state.down !== null || state.pointerId !== null;
  resetSarPointerState(state);
  return changed;
}

export function applySarLostPointerCapture(state: SarPointerState, pointerId?: number): boolean {
  if (!state.dragging) return false;
  if (pointerId !== undefined && state.pointerId !== null && state.pointerId !== pointerId) {
    return false;
  }
  resetSarPointerState(state);
  return true;
}

export function applySarPointerLeave(state: SarPointerState): void {
  if (!state.dragging) state.hovering = false;
}

export type SarKeyAction =
  | 'ignore'
  | 'block'
  | 'close-video'
  | 'exit-clean'
  | 'cancel-panel'
  | 'close-library'
  | 'close-stage'
  | 'toggle-play';

export interface SarKeyInput {
  key: string;
  code: string;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
  hasModifier?: boolean;
  hasNestedDialog?: boolean;
  busy: boolean;
  hasVideo: boolean;
  hasPanel: boolean;
  hasNarrowLibrary?: boolean;
  isClean: boolean;
  isStageKeyTarget: boolean;
}

/**
 * Resolves global keyboard handling while SarCardStage is mounted.
 * - Never intercepts IME composition (`isComposing` / `keyCode === 229`) or nested `<dialog open>`.
 * - Ignores modified Space combos (`Ctrl+Space` IME toggle, `Cmd+Space`, `Alt+Space`).
 * - Swallows held key repeats (`repeat`) and blocks Escape & stage-target Space while exporting (`busy`).
 */
export function resolveSarKeyAction(input: SarKeyInput): SarKeyAction {
  if (input.isComposing || input.keyCode === 229) return 'ignore';
  if (input.hasNestedDialog) return 'ignore';
  if (input.key === 'Escape') {
    if (input.busy || input.repeat) return 'block';
    if (input.hasVideo) return 'close-video';
    if (input.isClean) return 'exit-clean';
    if (input.hasPanel) return 'cancel-panel';
    if (input.hasNarrowLibrary) return 'close-library';
    return 'close-stage';
  }
  if (input.code === 'Space' && !input.hasModifier && input.isStageKeyTarget) {
    if (input.busy || input.hasVideo || input.repeat) return 'block';
    return 'toggle-play';
  }
  return 'ignore';
}

export function shouldApplyInitialSarItem(input: {
  ready: boolean;
  openItemId?: string;
  appliedItemId: string | null;
}): boolean {
  return Boolean(input.ready && input.openItemId && input.appliedItemId !== input.openItemId);
}

export interface SarExportSession {
  ext: string;
  frameCount: number;
  addFrame: (frameIndex: number) => Promise<void>;
  finalize: () => Promise<ArrayBuffer | null | undefined>;
  cancel: () => Promise<void>;
}

export interface SarExportLabels {
  preparing: string;
  rendering: (percent: number) => string;
  muxing: string;
}

export interface RunSarVideoExportOptions {
  isAborted: () => boolean;
  labels: SarExportLabels;
  startSession: () => Promise<SarExportSession | null>;
  renderFrame: (normalizedTime: number) => void;
  createObjectUrl: (buffer: ArrayBuffer, ext: string) => string;
  onBusy: (label: string) => void;
  onComplete: (url: string, ext: string) => void;
  onError: (error: unknown) => void;
  onFinally: () => void;
  yieldFrame?: () => Promise<void>;
}

export type SarExportOutcome = 'completed' | 'aborted' | 'failed';

async function safeCancel(session: SarExportSession | null): Promise<void> {
  if (!session) return;
  try {
    await session.cancel();
  } catch {
    /* already closed */
  }
}

/**
 * Runs a SAR card video export with full `try/finally` recovery (including dynamic module import)
 * and cooperative abort/unmount checks so failed loads never lock the overlay and unmounts never
 * leak WebCodecs encoders or multi-MB video Blob URLs.
 */
export async function runSarVideoExport(options: RunSarVideoExportOptions): Promise<SarExportOutcome> {
  const {
    isAborted,
    labels,
    startSession,
    renderFrame,
    createObjectUrl,
    onBusy,
    onComplete,
    onError,
    onFinally,
    yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
  } = options;

  let session: SarExportSession | null = null;
  let finalized = false;

  try {
    if (isAborted()) return 'aborted';
    onBusy(labels.preparing);
    session = await startSession();
    if (!session || isAborted()) {
      await safeCancel(session);
      return 'aborted';
    }

    const totalFrames = Math.max(1, session.frameCount);
    for (let i = 0; i < totalFrames; i++) {
      if (isAborted()) {
        await safeCancel(session);
        return 'aborted';
      }
      renderFrame(i / totalFrames);
      await session.addFrame(i);
      if (isAborted()) {
        await safeCancel(session);
        return 'aborted';
      }
      if (i % 4 === 0) {
        onBusy(labels.rendering(Math.round((i / totalFrames) * 100)));
        await yieldFrame();
      }
    }

    if (isAborted()) {
      await safeCancel(session);
      return 'aborted';
    }
    onBusy(labels.muxing);
    const buffer = await session.finalize();
    finalized = true;
    if (isAborted()) return 'aborted';
    if (!buffer) throw new Error('empty output');

    const url = createObjectUrl(buffer, session.ext);
    onComplete(url, session.ext);
    return 'completed';
  } catch (error) {
    if (!finalized) {
      await safeCancel(session);
    }
    if (!isAborted()) {
      onError(error);
    }
    return isAborted() ? 'aborted' : 'failed';
  } finally {
    onFinally();
  }
}
