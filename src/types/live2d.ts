import type { ExpressionPreset as PlayerExpressionPreset } from 'banana-live2d-player';
import type { SharedStudioControl as PlayerSharedStudioControl } from 'banana-live2d-player/tracking';

export {
  EXPRESSION_PRESETS,
  PARAM_DEFINITIONS,
  PART_GROUPS,
  VOWEL_PRESETS,
  createDefaultParams,
  type CharacterId,
  type CharacterRenderConfig,
  type EyeGazeConfig,
  type HeadTurnConfig,
  type Live2DPartMeta,
  type ParamDefinition,
  type ParamGroupId,
  type ParamId,
  type ParamValues,
  type PartRect,
  type PhysicsConfig,
  type PhysicsExternalForce,
  type RenderOptions,
  type RigBustConfig,
  type RigCapabilities,
  type RigManifest,
  type RigMouthProfile,
  type VowelPreset,
} from 'banana-live2d-player';

export {
  DEFAULT_FACE_TRACKING_CONFIG,
  createDefaultTrackingConfig,
  mergeTrackingConfig,
  type FaceTrackingConfig,
  type IPhoneBridgeStatus,
  type TrackingMode,
  type TrackingSource,
  type TrackingTelemetry,
  type WebcamFpsLimit,
} from 'banana-live2d-player/tracking';

export type { CharacterPack, RigHead9AxisConfig } from '../characters/types.ts';

export interface ExpressionPreset extends PlayerExpressionPreset {
  partVisibility?: Record<string, boolean>;
  keywords?: string;
}

export interface SharedStudioControl extends PlayerSharedStudioControl {
  basePartVisibility?: Record<string, boolean>;
  exprPartOverrides?: Record<string, boolean>;
}

export type HoloCardBgPreset =
  | 'crystal_clear'
  | 'prism_cosmos'
  | 'sakura_shrine'
  | 'cyber_holo'
  | 'custom';
export type HoloCardFrameStyle = 'ssr' | 'cyber' | 'minimal' | 'none';
export type HoloCardSubjectMode = 'live2d' | 'imported';
export type HoloCardDisplayMode = 'flat' | 'slab';

export interface HoloCardSettings {
  /** Card physical presentation: classic ultra-thin 2.5D holo card vs 6-sided 3D crystal slab. */
  displayMode: HoloCardDisplayMode;
  /** Signed parallax depth (-3 recessed inside card frame .. +3 pop-out outside card frame). */
  depth: number;
  /** Physical 3D acrylic slab / shadowbox thickness in mm (8..48 in slab mode). */
  thickness: number;
  /** Structural contour glow intensity (0 = off .. 3 = intense HDR bloom). */
  contourGlow: number;
  /** Holographic rainbow foil & sparkle intensity (0 .. 1.5). */
  foilPower: number;
  bgPreset: HoloCardBgPreset;
  frameStyle: HoloCardFrameStyle;
  subjectMode: HoloCardSubjectMode;
  /** When true (default), freezes the character pose cleanly inside the card/acrylic brick. */
  freezeSubject: boolean;
  immersive: boolean;
}
