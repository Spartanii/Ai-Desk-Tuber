import type { CharacterPack } from '../characters/types';
import type { ParamValues } from '../types/live2d';
import type { AiActivityState } from '../types/aiMonitor';

export interface AiMonitorMotionResult {
  /** Whether the monitor is actively overriding idle/cursor pose this frame. */
  active: boolean;
  /** Whether auto-blink should be suppressed (e.g., sleepy half-closed or sip smile). */
  suppressAutoBlink: boolean;
  /** Multiplier for cursor head/eye follow while this state is active (0..1). */
  cursorFollowScale: number;
  /** Optional pack expression ID to activate when this state is entered (character-agnostic). */
  desiredExpressionId: string | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function blend(current: number, target: number, alpha: number): number {
  return current + (target - current) * alpha;
}

/**
 * Character-agnostic lookup for a pack's tea/relax expressions (e.g. blow_tea / sip_tea)
 * without ever hardcoding a character ID.
 */
function findExpressionByKeywords(
  pack: CharacterPack | undefined,
  patterns: RegExp[]
): string | null {
  const exprs = pack?.expressions;
  if (!exprs || exprs.length === 0) return null;
  for (const pat of patterns) {
    const matched = exprs.find((e) => {
      const hay = `${e.id} ${e.name} ${e.nameZh ?? ''} ${e.keywords ?? ''}`.toLowerCase();
      return pat.test(hay);
    });
    if (matched) return matched.id;
  }
  return null;
}

export function resolveMonitorExpressionId(
  state: AiActivityState,
  elapsedSec: number,
  pack: CharacterPack | undefined
): string | null {
  if (state === 'thinking') {
    return findExpressionByKeywords(pack, [/think/, /思考/, /轻点/]);
  }
  if (state === 'reading') {
    return findExpressionByKeywords(pack, [/read/, /查看/, /文档/, /file/]);
  }
  if (state === 'working') {
    return (
      findExpressionByKeywords(pack, [/work/, /执行/, /工作/, /任务/]) ??
      findExpressionByKeywords(pack, [/read/, /查看/, /文档/, /file/])
    );
  }
  if (state === 'error') {
    return findExpressionByKeywords(pack, [/error/, /cross/, /出错/, /报错/, /交叉/]);
  }
  if (state !== 'done_waiting') return null;
  // 3-beat tea sequence: blow hot tea (0..5.5s) -> lift & drink (5.5..9s) -> satisfied smile (9..14s)
  if (elapsedSec >= 5.5 && elapsedSec < 9.0) {
    return (
      findExpressionByKeywords(pack, [/drink/, /抿茶/, /小口喝茶/]) ??
      findExpressionByKeywords(pack, [/blow/, /吹/])
    );
  }
  if (elapsedSec >= 9.0 && elapsedSec < 14.5) {
    return (
      findExpressionByKeywords(pack, [/sip/, /品茶/, /满足/]) ??
      findExpressionByKeywords(pack, [/blow/, /吹/])
    );
  }
  return findExpressionByKeywords(pack, [/blow/, /吹/, /tea|茶/]);
}

/**
 * Applies smooth, procedural Live2D motion for the active AI monitor state.
 * Works generically on any character pack's standard Live2D parameter set.
 */
export function applyAiMonitorMotionInto(
  working: ParamValues,
  state: AiActivityState,
  elapsedSec: number,
  nowSec: number,
  pack: CharacterPack | undefined
): AiMonitorMotionResult {
  const desiredExpressionId = resolveMonitorExpressionId(state, elapsedSec, pack);

  if (state === 'idle') {
    return {
      active: false,
      suppressAutoBlink: false,
      cursorFollowScale: 1,
      desiredExpressionId: null,
    };
  }

  // Smooth fade-in over 0.45s so transitions never snap abruptly
  const w = clamp(elapsedSec / 0.45, 0, 1);

  if (state === 'done_waiting') {
    // When pack provides a dedicated tea expression, let the expression preset drive the pose
    // and only add a gentle breathing sway.
    if (desiredExpressionId) {
      working.ParamBodyAngleZ = blend(
        working.ParamBodyAngleZ,
        Math.sin(nowSec * 1.1) * 1.8,
        0.5 * w
      );
      return {
        active: true,
        suppressAutoBlink: false,
        cursorFollowScale: 0.14,
        desiredExpressionId,
      };
    }
    // Generic fallback for packs without a tea expression
    working.ParamAngleZ = blend(working.ParamAngleZ, -5 + Math.sin(nowSec * 1.2) * 2.2, 0.7 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.7, 0.7 * w);
    working.ParamCheek = blend(working.ParamCheek, 0.35, 0.7 * w);
    return {
      active: true,
      suppressAutoBlink: false,
      cursorFollowScale: 0.35,
      desiredExpressionId: null,
    };
  }

  if (state === 'thinking') {
    // Head tilted contemplatively, eyes gazing upper-right, right arm slightly raised
    const slowWave = Math.sin(nowSec * 1.15);
    const microNod = Math.sin(nowSec * 0.65) * 2.4;
    working.ParamAngleX = blend(working.ParamAngleX, 11 + slowWave * 2.5, 0.85 * w);
    working.ParamAngleY = blend(working.ParamAngleY, 8.5 + microNod, 0.85 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, -11.5 + slowWave * 1.8, 0.85 * w);
    working.ParamBodyAngleX = blend(working.ParamBodyAngleX, 2.5, 0.6 * w);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, -2.8 + slowWave * 1.2, 0.6 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, 0.52 + Math.sin(nowSec * 0.7) * 0.12, 0.88 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, 0.44 + Math.cos(nowSec * 0.9) * 0.08, 0.88 * w);
    working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 0.86, 0.65 * w);
    working.ParamEyeROpen = blend(working.ParamEyeROpen, 0.86, 0.65 * w);
    working.ParamBrowLY = blend(working.ParamBrowLY, -0.18, 0.7 * w);
    working.ParamBrowRY = blend(working.ParamBrowRY, 0.22, 0.7 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, -0.15, 0.7 * w);
    working.ParamMouthPucker = blend(working.ParamMouthPucker, 0.42, 0.7 * w);
    if (!desiredExpressionId) {
      working.ParamArmR = blend(working.ParamArmR, 0.56 + Math.sin(nowSec * 2.2) * 0.05, 0.85 * w);
    } else {
      working.ParamArmR = blend(working.ParamArmR, Math.sin(nowSec * 1.8) * 0.04, 0.7 * w);
    }
    return {
      active: true,
      suppressAutoBlink: false,
      cursorFollowScale: 0.12,
      desiredExpressionId,
    };
  }

  if (state === 'reading') {
    // Focused downward/sideways gaze with realistic line-by-line eye scanning
    const linePhase = (nowSec * 0.72) % 1;
    // Smooth ramp left -> right, quick return to left margin
    const scanX =
      linePhase < 0.82
        ? -0.55 + (linePhase / 0.82) * 1.1
        : 0.55 - ((linePhase - 0.82) / 0.18) * 1.1;
    const lineRow = Math.floor((nowSec * 0.72) % 3);
    const scanY = -0.22 - lineRow * 0.12;

    working.ParamAngleX = blend(working.ParamAngleX, 10 + scanX * 4.0, 0.82 * w);
    working.ParamAngleY = blend(working.ParamAngleY, -8.5 - lineRow * 1.2, 0.82 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, 4.5 + Math.sin(nowSec * 0.9) * 1.4, 0.75 * w);
    working.ParamBodyAngleY = blend(working.ParamBodyAngleY, -2.5, 0.6 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, 0.35 + scanX * 0.35, 0.9 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, scanY, 0.9 * w);
    working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 0.92, 0.65 * w);
    working.ParamEyeROpen = blend(working.ParamEyeROpen, 0.92, 0.65 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.15, 0.6 * w);
    working.ParamArmL = blend(working.ParamArmL, 0.15 + Math.sin(nowSec * 1.5) * 0.04, 0.75 * w);
    return {
      active: true,
      suppressAutoBlink: false,
      cursorFollowScale: 0.08,
      desiredExpressionId,
    };
  }

  if (state === 'working') {
    // Holding starlight tablet in left hand + right hand tapping cheek in serious focused concentration
    const beat = Math.sin(nowSec * 2.4);
    const sway = Math.sin(nowSec * 1.35);
    working.ParamAngleX = blend(working.ParamAngleX, 10 + sway * 3.0, 0.8 * w);
    working.ParamAngleY = blend(working.ParamAngleY, -5.0 + beat * 1.6, 0.8 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, -4.5 + sway * 2.0, 0.8 * w);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, sway * 1.8, 0.65 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, 0.36 + Math.sin(nowSec * 2.0) * 0.18, 0.78 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, -0.22 + Math.cos(nowSec * 2.2) * 0.06, 0.78 * w);
    working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 0.86, 0.75 * w);
    working.ParamEyeROpen = blend(working.ParamEyeROpen, 0.86, 0.75 * w);
    working.ParamBrowLY = blend(working.ParamBrowLY, -0.32, 0.78 * w);
    working.ParamBrowRY = blend(working.ParamBrowRY, -0.32, 0.78 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, -0.08, 0.78 * w);
    working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.02, 0.75 * w);
    working.ParamArmL = blend(working.ParamArmL, 0.15 + Math.cos(nowSec * 2.6) * 0.04, 0.75 * w);
    if (!desiredExpressionId) {
      working.ParamArmR = blend(working.ParamArmR, 0.32 + Math.sin(nowSec * 4.2) * 0.08, 0.75 * w);
    } else {
      working.ParamArmR = blend(working.ParamArmR, Math.sin(nowSec * 1.8) * 0.03, 0.7 * w);
    }
    return {
      active: true,
      suppressAutoBlink: false,
      cursorFollowScale: 0.14,
      desiredExpressionId,
    };
  }

  if (state === 'waiting_approval') {
    // Looks straight at user with bright eyes and gentle beckoning sway
    const beckon = Math.sin(nowSec * 2.4);
    working.ParamAngleX = blend(working.ParamAngleX, beckon * 3.5, 0.85 * w);
    working.ParamAngleY = blend(working.ParamAngleY, 4.5 + Math.sin(nowSec * 1.8) * 2.0, 0.85 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, 7.5 + beckon * 3.0, 0.85 * w);
    working.ParamBodyAngleZ = blend(working.ParamBodyAngleZ, beckon * 3.2, 0.7 * w);
    working.ParamEyeBallX = blend(working.ParamEyeBallX, 0, 0.8 * w);
    working.ParamEyeBallY = blend(working.ParamEyeBallY, 0.05, 0.8 * w);
    working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 1.08, 0.75 * w);
    working.ParamEyeROpen = blend(working.ParamEyeROpen, 1.08, 0.75 * w);
    working.ParamBrowLY = blend(working.ParamBrowLY, 0.38, 0.75 * w);
    working.ParamBrowRY = blend(working.ParamBrowRY, 0.38, 0.75 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, 0.65, 0.75 * w);
    working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.16, 0.7 * w);
    working.ParamCheek = blend(working.ParamCheek, 0.3, 0.7 * w);
    working.ParamArmR = blend(working.ParamArmR, 0.62 + Math.sin(nowSec * 5.0) * 0.14, 0.85 * w);
    return {
      active: true,
      suppressAutoBlink: false,
      cursorFollowScale: 0.35,
      desiredExpressionId: null,
    };
  }

  if (state === 'error') {
    // Serious stern face with crossed-arms X gesture
    const firmPulse = Math.sin(nowSec * 4.5) * 0.7;
    working.ParamAngleX = blend(working.ParamAngleX, firmPulse, 0.85 * w);
    working.ParamAngleY = blend(working.ParamAngleY, -2.5, 0.85 * w);
    working.ParamAngleZ = blend(working.ParamAngleZ, -2.0 + Math.sin(nowSec * 1.6) * 1.0, 0.85 * w);
    working.ParamEyeLOpen = blend(working.ParamEyeLOpen, 0.82, 0.85 * w);
    working.ParamEyeROpen = blend(working.ParamEyeROpen, 0.82, 0.85 * w);
    working.ParamBrowLY = blend(working.ParamBrowLY, -0.82, 0.88 * w);
    working.ParamBrowRY = blend(working.ParamBrowRY, -0.82, 0.88 * w);
    working.ParamMouthForm = blend(working.ParamMouthForm, -0.58, 0.88 * w);
    working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.04, 0.8 * w);
    return {
      active: true,
      suppressAutoBlink: false,
      cursorFollowScale: 0.18,
      desiredExpressionId,
    };
  }

  // 'sleepy': heavy eyelids, slow drowsy head bobbing
  const nodCycle = (nowSec * 0.28) % 1;
  // Gradually droop down, then brief gentle lift
  const droopY = nodCycle < 0.84 ? -4 - (nodCycle / 0.84) * 12 : -16 + ((nodCycle - 0.84) / 0.16) * 12;
  const eyeOpen = nodCycle > 0.88 ? 0.34 : 0.14;
  working.ParamAngleX = blend(working.ParamAngleX, Math.sin(nowSec * 0.5) * 4.0, 0.85 * w);
  working.ParamAngleY = blend(working.ParamAngleY, droopY, 0.85 * w);
  working.ParamAngleZ = blend(working.ParamAngleZ, -8 + Math.sin(nowSec * 0.45) * 3.5, 0.85 * w);
  working.ParamBodyAngleY = blend(working.ParamBodyAngleY, -3.5, 0.7 * w);
  working.ParamEyeLOpen = blend(working.ParamEyeLOpen, eyeOpen, 0.9 * w);
  working.ParamEyeROpen = blend(working.ParamEyeROpen, eyeOpen, 0.9 * w);
  working.ParamMouthOpenY = blend(working.ParamMouthOpenY, 0.1, 0.7 * w);
  working.ParamMouthForm = blend(working.ParamMouthForm, 0.15, 0.7 * w);
  return {
    active: true,
    suppressAutoBlink: true,
    cursorFollowScale: 0.05,
    desiredExpressionId: null,
  };
}
