import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldDrawHoloCardFrame,
  shouldRenderHoloLive2dForExport,
  shouldRenderHoloLive2dInput,
} from '../src/engine/holoCardMath.ts';
import { resolvePetCameraEndedState } from '../src/bridge/petPlayback.ts';
import {
  createLandmarksOverlayDrawState,
  shouldRedrawLandmarksOverlay,
} from '../src/hooks/renderLoopCore.ts';
import {
  canSyncMiniStagePartStates,
  resolveMiniStageRetryTarget,
} from '../src/bridge/miniStagePip.ts';

test('HoloCard live2d input guard skips Live2D renders when frozen, imported, or facing away', () => {
  // Live animated Live2D front face -> needs Live2D render
  assert.equal(
    shouldRenderHoloLive2dInput({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: false,
    }),
    true
  );

  // Crystal-clear 3D slab viewing from back while live -> still visible through clear acrylic
  assert.equal(
    shouldRenderHoloLive2dInput({
      frontVisible: false,
      clearCrystalSlab: true,
      useLive2d: true,
      usingFrozen: false,
    }),
    true
  );

  // Frozen Live2D snapshot already captured -> zero Live2D renders
  assert.equal(
    shouldRenderHoloLive2dInput({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: true,
    }),
    false
  );

  // Imported character image -> zero Live2D renders
  assert.equal(
    shouldRenderHoloLive2dInput({
      frontVisible: true,
      clearCrystalSlab: true,
      useLive2d: false,
      usingFrozen: false,
    }),
    false
  );

  // Opaque card flipped to back -> zero Live2D renders even in live mode
  assert.equal(
    shouldRenderHoloLive2dInput({
      frontVisible: false,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: false,
    }),
    false
  );
});

test('HoloCard export guard forces a fresh Live2D render when exporting a non-frozen Live2D card', () => {
  // Non-frozen Live2D export (including after switching character while flipped to opaque back) -> must render first
  assert.equal(shouldRenderHoloLive2dForExport({ useLive2d: true, usingFrozen: false }), true);
  // Frozen snapshot already captured -> no fresh Live2D render needed
  assert.equal(shouldRenderHoloLive2dForExport({ useLive2d: true, usingFrozen: true }), false);
  // Imported static character -> never touch Live2D renderer
  assert.equal(shouldRenderHoloLive2dForExport({ useLive2d: false, usingFrozen: false }), false);
  assert.equal(shouldRenderHoloLive2dForExport({ useLive2d: false, usingFrozen: true }), false);
});

test('HoloCard HDR draw guard skips idle frozen/imported redraws while staying responsive to tilt & dirty', () => {
  // Idle frozen Live2D -> skip HDR shader
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: true,
      dirty: false,
      poseChanged: false,
    }),
    false
  );

  // Idle imported character -> skip HDR shader (previously redrew every frame because !usingFrozen was true)
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: false,
      usingFrozen: false,
      dirty: false,
      poseChanged: false,
    }),
    false
  );

  // Tilting/hovering frozen or imported card -> redraw immediately
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: false,
      usingFrozen: false,
      dirty: false,
      poseChanged: true,
    }),
    true
  );
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: true,
      dirty: false,
      poseChanged: true,
    }),
    true
  );

  // Dirty settings/resize/import on frozen or imported card -> redraw once
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: false,
      usingFrozen: false,
      dirty: true,
      poseChanged: false,
    }),
    true
  );

  // Live animated Live2D -> always redraw when visible
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: true,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: false,
      dirty: false,
      poseChanged: false,
    }),
    true
  );

  // Hidden back of opaque card -> skip HDR shader even if dirty or live
  assert.equal(
    shouldDrawHoloCardFrame({
      frontVisible: false,
      clearCrystalSlab: false,
      useLive2d: true,
      usingFrozen: false,
      dirty: true,
      poseChanged: true,
    }),
    false
  );
});

test('resolvePetCameraEndedState clears webcam active, falls back from webcam to cursor, and reports error', () => {
  assert.deepEqual(
    resolvePetCameraEndedState('webcam', 'Camera disconnected'),
    {
      webcamActive: false,
      trackingMode: 'cursor',
      error: 'Camera disconnected',
    }
  );

  // Non-webcam tracking modes (e.g. manual / demo) are preserved
  assert.deepEqual(
    resolvePetCameraEndedState('manual', 'Camera disconnected'),
    {
      webcamActive: false,
      trackingMode: 'manual',
      error: 'Camera disconnected',
    }
  );
});

test('shouldRedrawLandmarksOverlay skips identical frames, clears once on empty/null, and redraws on mode/size/canvas change', () => {
  const state = createLandmarksOverlayDrawState();
  const canvasA = { id: 'a' };
  const canvasB = { id: 'b' };
  const frame1 = [
    { x: 0.1, y: 0.2, z: 0 },
    { x: 0.5, y: 0.5, z: 0 },
    { x: 0.9, y: 0.8, z: 0 },
  ];
  const frame2 = [
    { x: 0.11, y: 0.2, z: 0 },
    { x: 0.5, y: 0.5, z: 0 },
    { x: 0.9, y: 0.8, z: 0 },
  ];

  // First empty call clears once; repeated empty/null calls skip redundant clearRect
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, [], false), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, [], false), false);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, null, true), false);

  // Non-empty frame draws once, repeated identical frame skips
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, frame1, false), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, frame1, false), false);

  // Toggling privacyMode forces redraw
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, frame1, true), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 240, 180, frame1, true), false);

  // Canvas resize forces redraw
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, frame1, true), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, frame1, true), false);

  // New landmarks reference forces redraw
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, frame2, true), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, frame2, true), false);

  // In-place coordinate mutation still triggers redraw
  frame2[0].x = 0.12;
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, frame2, true), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, frame2, true), false);

  // Transitioning from drawn landmarks to empty/null clears ONCE, then skips
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, [], true), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, [], true), false);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasA, 320, 240, null, false), false);

  // Mounting a different canvas instance forces clear/redraw
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasB, 320, 240, [], false), true);
  assert.equal(shouldRedrawLandmarksOverlay(state, canvasB, 320, 240, [], false), false);
});

test('MiniStagePipView retry target and partStates sync guards separate rig retry from renderer recreation', () => {
  // Healthy renderer retries rig load only; missing renderer retries renderer initialization
  assert.equal(resolveMiniStageRetryTarget(true), 'rig');
  assert.equal(resolveMiniStageRetryTarget(false), 'renderer');

  const manifestA = { id: 'a' };
  const manifestB = { id: 'b' };

  // Cannot sync partStates without renderer, while loading, or before active manifest finishes loading
  assert.equal(
    canSyncMiniStagePartStates({
      hasRenderer: false,
      rigLoading: false,
      loadedManifest: manifestA,
      activeManifest: manifestA,
    }),
    false
  );
  assert.equal(
    canSyncMiniStagePartStates({
      hasRenderer: true,
      rigLoading: true,
      loadedManifest: manifestA,
      activeManifest: manifestA,
    }),
    false
  );
  assert.equal(
    canSyncMiniStagePartStates({
      hasRenderer: true,
      rigLoading: false,
      loadedManifest: null,
      activeManifest: manifestA,
    }),
    false
  );
  // Switching from A -> B: do not apply B's partStates onto A's still-loaded rig
  assert.equal(
    canSyncMiniStagePartStates({
      hasRenderer: true,
      rigLoading: false,
      loadedManifest: manifestA,
      activeManifest: manifestB,
    }),
    false
  );
  // Active manifest loaded & ready -> allow real-time partStates sync
  assert.equal(
    canSyncMiniStagePartStates({
      hasRenderer: true,
      rigLoading: false,
      loadedManifest: manifestB,
      activeManifest: manifestB,
    }),
    true
  );
});
