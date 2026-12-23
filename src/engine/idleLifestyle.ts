import type { CharacterPack } from '../characters/types';
import type { ParamValues } from '../types/live2d';

export type IdleBeatKind =
  | 'calm'
  | 'curious_tilt'
  | 'happy_hum'
  | 'look_around'
  | 'shy_blush'
  | 'stretch_sigh'
  | 'daydream'
  | 'doze_nap'
  | 'tea_break';

export interface IdleLifestyleState {
  kind: IdleBeatKind;
  elapsedSec: number;
  durationSec: number;
  cycleCount: number;
  lastNonTeaIndex: number;
  activeTeaExprId: string | null;
}

export interface IdleLifestyleResult {
  /** Multiplier for cursor head/eye follow during this idle beat (0..1). */
  cursorFollowScale: number;
  /** Desired expression ID if a tea-break sequence is playing; null otherwise. */
  desiredExpressionId: string | null;
  /** Whether auto-blink should be suppressed (e.g. during a brief cozy catnap). */
  suppressAutoBlink?: boolean;
}

const DAILY_BEATS: Array<{ kind: Exclude<IdleBeatKind, 'calm' | 'tea_break' | 'doze_nap'>; durationSec: number }> = [
  { kind: 'daydream', durationSec: 6.2 },
  { kind: 'curious_tilt', durationSec: 4.4 },
  { kind: 'happy_hum', durationSec: 5.0 },
  { kind: 'look_around', durationSec: 4.6 },
  { kind: 'shy_blush', durationSec: 4.2 },
  { kind: 'stretch_sigh', durationSec: 4.2 },
];

export function createIdleLifestyleState(): IdleLifestyleState {
  return {
    kind: 'calm',
    elapsedSec: 0,
    durationSec: 12.0,
    cycleCount: 0,
    lastNonTeaIndex: -1,
    activeTeaExprId: null,
  };
}

function blend(current: number, target: number, alpha: number): number {
  return current + (target - current) * alpha;
}

function envelope(elapsed: number, duration: number, fadeSec = 0.65): number {
  if (duration <= 0) return 0;
  const fadeIn = Math.min(1, elapsed / fadeSec);
  const fadeOut = Math.min(1, Math.max(0, duration - elapsed) / fadeSec);
  const w = Math.min(fadeIn, fadeOut);
  return w * w * (3 - 2 * w);
}

function findPackExpr(pack: CharacterPack | undefined, patterns: RegExp[]): string | null {
  const exprs = pack?.expressions;
  if (!exprs || exprs.length === 0) return null;
  for (const pat of patterns) {
    const found = exprs.find((e) =>
      pat.test(`${e.id} ${e.name} ${e.nameZh ?? ''} ${e.keywords ?? ''}`.toLowerCase())
    );
    if (found) return found.id;
  }
  return null;
}

function resolveTeaSequenceExpr(elapsedSec: number, pack: CharacterPack | undefined): string | null {
  // Full 3-beat tea break (~9.4s): blow hot tea -> lift & drink -> satisfied smile
  if (elapsedSec < 3.4) {
    return findPackExpr(pack, [/blow/, /吹/]);
  }
  if (elapsedSec < 6.4) {
    return findPackExpr(pack, [/drink/, /抿茶/, /小口喝茶/]) ?? findPackExpr(pack, [/blow/, /吹/]);
  }
  return findPackExpr(pack, [/sip/, /品茶/, /满足/]) ?? findPackExpr(pack, [/blow/, /吹/]);
}

/**
 * Advances the character-agnostic idle lifestyle engine:
 * Mostly relaxed standing + varied daily micro-behaviors (curious tilt, happy hum,
 * look around, shy blush, gentle stretch), with an occasional full 3-beat tea break
 * roughly once every ~5-6 cycles (~90-110 seconds).
 */
export function stepIdleLifestyleInto(
  working: ParamValues,
  state: IdleLifestyleState,
  dt: number,
  nowSec: number,
  pack: CharacterPack | undefined
): IdleLifestyleResult {
  state.elapsedSec += dt;

  if (state.elapsedSec >= state.durationSec) {
    state.elapsedSec = 0;
    if (state.kind !== 'calm') {
      // Return to relaxed standing for 13..20 seconds before next idle micro-behavior
      state.kind = 'calm';
      state.durationSec = 13 + Math.random() * 7;
    } else {
      state.cycleCount += 1;
      const hasTea = Boolean(findPackExpr(pack, [/blow|drink|sip|tea|茶/]));
      // Occasional tea break every 5th cycle (~95-115s), occasional short catnap every 8th cycle (~150s)
      if (hasTea && state.cycleCount % 5 === 0) {
        state.kind = 'tea_break';
        state.durationSec = 9.4;
      } else if (state.cycleCount % 8 === 0) {
        state.kind = 'doze_nap';
        state.durationSec = 7.6;
      } else {
        // Pick a fresh daily idle micro-behavior (avoid immediate repeat)
        let idx = Math.floor(Math.random() * DAILY_BEATS.length);
        if (idx === state.lastNonTeaIndex) {
          idx = (idx + 1) % DAILY_BEATS.length;
        }
        state.lastNonTeaIndex = idx;
        state.kind = DAILY_BEATS[idx].kind;
        state.durationSec = DAILY_BEATS[idx].durationSec;
      }
    }
  }

  if (state.kind === 'calm') {
    return { cursorFollowScale: 1, desiredExpressionId: null };
  }

  if (state.kind === 'tea_break') {
    const exprId = resolveTeaSequenceExpr(state.elapsedSec, pack);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, Math.sin(nowSec * 1.1) * 1.6, 0.45);
    return {
      cursorFollowScale: 0.14,
      desiredExpressionId: exprId,
    };
  }

  const w = envelope(state.elapsedSec, state.durationSec, 0.7);

  if (state.kind === 'curious_tilt') {
    // Playful head tilt + raised brows + soft smile
    const dir = state.cycleCount % 2 === 0 ? 1 : -1;
    working.ParamAngleZ = blend(working.ParamAngleZ, dir * 12.5, 0.85 * w);
    working.ParamAngleX = blend(working.ParamAngleX, dir * 6.5, 0.75 * w);
    working.ParamAngleY = blend(working.ParamAngleY, 4.5, 0.75 * w);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, dir * 3.2, 0.65 * w);
    working.ParamBrowLY = blend(working.ParamBrowLY, 0.35, 0.75 * w);
    working.ParamBrowRY = blend(working.ParamBrowRY, 0.35, 0.75 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.45, 0.7 * w);
    return { cursorFollowScale: 0.45, desiredExpressionId: null };
  }

  if (state.kind === 'happy_hum') {
    // Gentle joyful sway left-right with a rosy smile
    const sway = Math.sin(state.elapsedSec * 2.3);
    working.ParamAngleZ = blend(working.ParamAngleZ, sway * 8.5, 0.82 * w);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, sway * 4.2, 0.75 * w);
    working.ParamAngleY = blend(working.ParamAngleY, 2.5 + Math.abs(sway) * 2.5, 0.75 * w);
    working.ParamEyeLSmile = blend(working.ParamEyeLSmile, 0.55, 0.7 * w);
    working.ParamEyeRSmile = blend(working.ParamEyeRSmile, 0.55, 0.7 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.78, 0.8 * w);
    working.ParamCheek = blend(working.ParamCheek, 0.32, 0.7 * w);
    return { cursorFollowScale: 0.35, desiredExpressionId: null };
  }

  if (state.kind === 'look_around') {
    // Curious glance left then right, perked posture
    const p = state.elapsedSec / state.durationSec;
    const lookX = p < 0.5 ? -0.58 : 0.58;
    const headX = p < 0.5 ? -10 : 10;
    working.ParamAngleX = blend(working.ParamAngleX, headX, 0.8 * w);
    working.ParamAngleY = blend(working.ParamAngleY, 5.5, 0.75 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, lookX, 0.85 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, 0.25, 0.8 * w);
    working.ParamBrowLY = blend(working.ParamBrowLY, 0.22, 0.65 * w);
    working.ParamBrowRY = blend(working.ParamBrowRY, 0.22, 0.65 * w);
    return { cursorFollowScale: 0.15, desiredExpressionId: null };
  }

  if (state.kind === 'shy_blush') {
    // Cute bashful glance + rosy cheek blush
    working.ParamAngleY = blend(working.ParamAngleY, -6.5, 0.8 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, -6.0, 0.8 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, 0.35, 0.7 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, 0.25, 0.7 * w);
    working.ParamCheek = blend(working.ParamCheek, 0.68, 0.85 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.52, 0.75 * w);
    return { cursorFollowScale: 0.4, desiredExpressionId: null };
  }

  if (state.kind === 'daydream') {
    // Spacey daydreaming: soft gaze drifting up-sideways, dreamy relaxed eyelids, gentle sway
    const dir = state.cycleCount % 2 === 0 ? 1 : -1;
    const drift = Math.sin(state.elapsedSec * 0.85);
    working.ParamAngleX = blend(working.ParamAngleX, dir * 8.5 + drift * 2.2, 0.78 * w);
    working.ParamAngleY = blend(working.ParamAngleY, 6.5 + Math.cos(state.elapsedSec * 0.7) * 1.8, 0.78 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, dir * 7.0 + drift * 1.6, 0.75 * w);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, dir * 2.2 + drift * 1.2, 0.65 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, dir * 0.48, 0.82 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, 0.36, 0.82 * w);
    working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 0.78, 0.7 * w);
    working.ParamEyeROpen = blend(working.ParamEyeROpen, 0.78, 0.7 * w);
    working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.09, 0.65 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.18, 0.65 * w);
    return { cursorFollowScale: 0.12, desiredExpressionId: null };
  }

  if (state.kind === 'doze_nap') {
    // Short cozy catnap: heavy drooping eyelids + slow head nod, then a cute little wake-up perk
    const p = state.elapsedSec / state.durationSec;
    if (p < 0.84) {
      const nod = Math.sin((p / 0.84) * Math.PI * 1.5);
      const droopY = -5 - Math.max(0, nod) * 10;
      working.ParamAngleY = blend(working.ParamAngleY, droopY, 0.85 * w);
      working.ParamAngleZ = blend(working.ParamAngleZ, -6.5 + Math.sin(nowSec * 0.9) * 2.2, 0.8 * w);
      working.ParamBodyAngleY = blend(working.ParamBodyAngleY, -3.5, 0.7 * w);
      working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 0.12, 0.9 * w);
      working.ParamEyeROpen = blend(working.ParamEyeROpen, 0.12, 0.9 * w);
      working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.06, 0.7 * w);
      working.ParamMouthForm = blend(working.ParamMouthForm, 0.28, 0.7 * w);
      return { cursorFollowScale: 0.05, desiredExpressionId: null, suppressAutoBlink: true };
    }
    // Cute brief wake-up perk at the end of the nap
    const wake = (p - 0.84) / 0.16;
    const perk = Math.sin(wake * Math.PI);
    working.ParamAngleY = blend(working.ParamAngleY, 5.0 * perk, 0.8);
    working.ParamBrowLY = blend(working.ParamBrowLY, 0.35 * perk, 0.8);
    working.ParamBrowRY = blend(working.ParamBrowRY, 0.35 * perk, 0.8);
    return { cursorFollowScale: 0.5, desiredExpressionId: null };
  }

  // 'stretch_sigh': light relaxing breath & gentle arm stretch
  const lift = Math.sin((state.elapsedSec / state.durationSec) * Math.PI);
  working.ParamAngleY = blend(working.ParamAngleY, 8.5 * lift, 0.8 * w);
  working.ParamBodyAngleY = blend(working.ParamBodyAngleY, 4.5 * lift, 0.75 * w);
  working.ParamArmL = blend(working.ParamArmL, 0.32 * lift, 0.8 * w);
  working.ParamArmR = blend(working.ParamArmR, 0.32 * lift, 0.8 * w);
  working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 1 - 0.55 * lift, 0.75 * w);
  working.ParamEyeROpen = blend(working.ParamEyeROpen, 1 - 0.55 * lift, 0.75 * w);
  working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.14 * lift, 0.7 * w);
  working.ParamMouthForm = blend(working.ParamMouthForm, 0.55, 0.7 * w);
  return { cursorFollowScale: 0.25, desiredExpressionId: null };
}
