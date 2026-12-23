import { resolveExpressionPreset } from '../characters/expressions.ts';
import type { CharacterPack } from '../characters/types';
import type { ParamId, ParamValues, TrackingMode } from '../types/live2d';

/** Immediate edits consume the latest target, even if no frame has run since the last sync. */
export function applyPetManualPatch(
  current: ParamValues,
  pending: ParamValues | null,
  patch: Partial<ParamValues>
): ParamValues {
  const pose = pending ?? current;
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value === 'number' && Number.isFinite(value)) pose[key as ParamId] = value;
  }
  return pose;
}

export function switchPetCharacterPose(
  current: ParamValues,
  pending: ParamValues | null,
  previousPack: Pick<CharacterPack, 'expressions'>,
  nextPack: Pick<CharacterPack, 'expressions'>
): ParamValues {
  return applyPetManualPatch(current, pending, {
    ...resolveExpressionPreset('default', previousPack)?.params,
    ...resolveExpressionPreset('default', nextPack)?.params,
  });
}

/** Retarget the transition without changing the pose currently being interpolated. */
export function buildPetExpressionTarget(
  current: ParamValues,
  pending: ParamValues | null,
  params: Partial<ParamValues>
): ParamValues {
  return { ...(pending ?? current), ...params };
}

export const PET_REMOTE_FRAME_TTL_MS = 250;

const PET_MOUTH_OVERRIDE_PARAM_IDS: readonly ParamId[] = [
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamMouthFunnel',
  'ParamMouthPucker',
  'ParamMouthTongueOut',
  'ParamMouthPress',
  'ParamMouthShrug',
  'ParamMouthUpperUp',
  'ParamMouthLowerDown',
];

export interface PetRemoteFrameLike {
  ts: number;
  mouthOnly?: boolean;
  params: Partial<ParamValues>;
}

/**
 * Apply a remote live frame from the Studio WebUI bridge when still within TTL.
 * In `mouthOnly` mode, only numeric mouth channels overwrite `working`.
 */
export function applyPetRemoteLiveFrame(
  working: ParamValues,
  remote: PetRemoteFrameLike | null,
  nowWallMs: number,
  ttlMs = PET_REMOTE_FRAME_TTL_MS
): boolean {
  if (!remote || nowWallMs - remote.ts > ttlMs) {
    return false;
  }
  if (remote.mouthOnly) {
    for (let i = 0; i < PET_MOUTH_OVERRIDE_PARAM_IDS.length; i++) {
      const id = PET_MOUTH_OVERRIDE_PARAM_IDS[i];
      const val = remote.params[id];
      if (typeof val === 'number' && Number.isFinite(val)) {
        working[id] = val;
      }
    }
  } else {
    for (const [key, val] of Object.entries(remote.params)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        working[key as ParamId] = val;
      }
    }
  }
  return true;
}

export interface PetCameraEndedState {
  webcamActive: false;
  trackingMode: TrackingMode;
  error: string;
}

/**
 * Resolves the state transition when Desktop Pet's webcam MediaStreamTrack ends
 * unexpectedly (unplugged device or revoked permission).
 */
export function resolvePetCameraEndedState(
  currentTrackingMode: TrackingMode,
  interruptedMessage: string
): PetCameraEndedState {
  return {
    webcamActive: false,
    trackingMode: currentTrackingMode === 'webcam' ? 'cursor' : currentTrackingMode,
    error: interruptedMessage,
  };
}
