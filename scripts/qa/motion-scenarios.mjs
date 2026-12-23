// Motion scenarios for capture-motion.mjs: params(t) -> Partial<ParamValues> driven through
// window.__studioDemo.setMockTracking, or null for manual mode (auto-blink + breath + physics only).
// `script` is the plain-language drive description that review-motion.mjs gives the reviewer.
// Add a scenario by adding an entry; `smoke` is excluded from `--scenario all`.

const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)); // smoothstep
const seg = (s, t0, t1, a, b) => a + (b - a) * ease((s - t0) / (t1 - t0));

// Copy of VISEME_SHAPES in src/engine/speech.ts so the drive matches the app's own lip-sync.
const VISEME = {
  A: { open: 0.95, form: 0.45, funnel: 0.15, pucker: 0 },
  I: { open: 0.34, form: 1.0, funnel: 0, pucker: 0 },
  U: { open: 0.42, form: -0.45, funnel: 0.55, pucker: 0.92 },
  E: { open: 0.62, form: 0.65, funnel: 0.05, pucker: 0 },
  O: { open: 0.82, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

const MOUTH_ZERO = {
  ParamMouthOpenY: 0, ParamMouthForm: 0, ParamMouthFunnel: 0, ParamMouthPucker: 0,
  ParamMouthPress: 0, ParamMouthLowerDown: 0, ParamMouthUpperUp: 0, ParamMouthShrug: 0,
};

export const SCENARIOS = {
  idle: {
    duration: 5,
    params: null,
    script:
      'No external driver. Manual mode with the app\'s own idle: breathing (~0.29 Hz), auto-blink ' +
      '(first blink expected ~1.2 s into the clip, 190 ms long, occasional double blink), physics settling at rest.',
  },
  headturn: {
    duration: 5.5,
    params: (s) => {
      let x = 0;
      if (s < 0.3) x = 0;
      else if (s < 1.3) x = seg(s, 0.3, 1.3, 0, -30);
      else if (s < 2.5) x = seg(s, 1.3, 2.5, -30, 30);
      else if (s < 3.3) x = seg(s, 2.5, 3.3, 30, 0);
      else if (s < 3.8) x = 0;
      else x = seg(s, 3.8, 3.95, 0, 30);
      return { ParamAngleX: x, ParamAngleY: 0, ParamAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1 };
    },
    script:
      'Head yaw ParamAngleX (deg): hold 0 until 0.30 s; smoothstep 0 -> -30 over 0.30-1.30 s; -30 -> +30 over ' +
      '1.30-2.50 s; +30 -> 0 over 2.50-3.30 s; hold 0 until 3.80 s; SNAP 0 -> +30 in 0.15 s (3.80-3.95 s); hold +30 ' +
      'to the end (5.5 s) so the hair/ear/accessory settle after the snap is visible. Eyes held open, auto-blink off.',
  },
  speech: {
    duration: 4.5,
    params: (s) => {
      const seq = 'AIUEO';
      const rate = 5; // syllables per second
      const talkEnd = 3.0;
      if (s >= talkEnd) return { ...MOUTH_ZERO };
      const k = Math.floor(s * rate);
      const ph = s * rate - k;
      const v = VISEME[seq[k % seq.length]];
      const env = Math.pow(Math.sin(Math.PI * ph), 0.7);
      return {
        ...MOUTH_ZERO,
        ParamMouthOpenY: v.open * env,
        ParamMouthForm: v.form,
        ParamMouthFunnel: v.funnel * env,
        ParamMouthPucker: v.pucker * env,
      };
    },
    script:
      'Vowel cycle A I U E O repeating at 5 syllables/s (each syllable 0.20 s, mouth opens and closes once per ' +
      'syllable) from 0.0 to 3.0 s, then silence (mouth closed, neutral) until 4.5 s. Head still. Auto-blink off.',
  },
  'mouth-extremes': {
    duration: 5.4,
    params: (s) => {
      const poses = [
        ['neutral', {}],
        ['open', { ParamMouthOpenY: 1 }],
        ['O', { ParamMouthOpenY: 0.75, ParamMouthFunnel: 1, ParamMouthForm: -0.35 }],
        ['U', { ParamMouthOpenY: 0.2, ParamMouthPucker: 1, ParamMouthFunnel: 0.6, ParamMouthForm: -0.45 }],
        ['smile', { ParamMouthForm: 1, ParamMouthOpenY: 0.15 }],
        ['press', { ParamMouthPress: 1 }],
        ['jawDrop', { ParamMouthOpenY: 1, ParamMouthLowerDown: 1 }],
        ['neutral', {}],
      ];
      const hold = 0.675; // 8 poses * 0.675 s = 5.4 s, first 0.15 s of each pose is the transition
      const i = Math.min(poses.length - 1, Math.floor(s / hold));
      const prev = i > 0 ? poses[i - 1][1] : {};
      const cur = poses[i][1];
      const a = ease((s - i * hold) / 0.15);
      const out = { ...MOUTH_ZERO };
      for (const k of Object.keys(out)) out[k] = (prev[k] ?? 0) + ((cur[k] ?? 0) - (prev[k] ?? 0)) * a;
      return out;
    },
    script:
      'Mouth poses, each held 0.675 s with a 0.15 s smoothstep transition at its start: neutral (0.00), open ' +
      '(0.675), O (1.35), U (2.025), smile (2.70), press (3.375), jawDrop = open + lower lip down (4.05), neutral ' +
      '(4.725). Head still. Auto-blink off.',
  },
  'body-sway': {
    duration: 6,
    params: (s) => {
      const on = s < 4;
      const w = Math.sin(2 * Math.PI * 0.5 * s);
      return {
        ParamBodyAngleX: on ? 10 * w : 0,
        ParamBodyAngleZ: on ? 6 * w : 0,
        ParamAngleX: 0,
        ParamEyeLOpen: 1,
        ParamEyeROpen: 1,
      };
    },
    script:
      'Body sway: ParamBodyAngleX = 10*sin(2*pi*0.5*t) deg and ParamBodyAngleZ = 6*sin(2*pi*0.5*t) deg (0.5 Hz, in ' +
      'phase) for 0.0-4.0 s (two full cycles), then held at 0 until 6.0 s. At 4.0 s the body passes through 0 at peak ' +
      'velocity and stops, so skirt/hair/ears/tail should overshoot and settle with damped decay. Head yaw 0, auto-blink off.',
  },
  smoke: {
    duration: 2,
    params: (s) => ({ ParamAngleX: seg(s, 0.2, 0.7, 0, -25) + seg(s, 1.0, 1.15, 0, 25) }),
    script:
      'Short smoke clip: head yaw ParamAngleX smoothstep 0 -> -25 deg over 0.20-0.70 s, hold, then snap -25 -> 0 ' +
      'over 1.00-1.15 s and hold to 2.0 s.',
  },
};
