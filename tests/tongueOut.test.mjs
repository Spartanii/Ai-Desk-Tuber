import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRigManifest } from 'banana-live2d-player';
import { mouthOpenWithTongue, tongueFromTracking } from 'banana-live2d-player/tracking';
import {
  EXPRESSION_PRESETS,
  VOWEL_PRESETS,
  createDefaultParams,
} from '../src/types/live2d.ts';
import { mirrorParams } from '../src/stage/castCore.ts';

function createMinimalRig(parts) {
  return {
    schema: 2,
    modelName: 'Tongue Test Rig',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 340],
    neckPivot: [432, 410],
    eyeLCenter: [485, 290],
    eyeRCenter: [379, 290],
    mouthCenter: [432, 338],
    parts,
  };
}

function makePart(id, zIndex, opacity = 1, visible = true, clipBy = undefined) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'face',
    zIndex,
    pivot: [432, 338],
    meshCols: 6,
    meshRows: 4,
    src: `./parts/${id}.png`,
    bounds: { x: 410, y: 326, w: 44, h: 33 },
    visible,
    opacity,
    ...(clipBy ? { clipBy } : {}),
  };
}

test('parseRigManifest normalizes opacity: 0 on mouth_tongue_out without affecting inner mouth_tongue', () => {
  const manifest = parseRigManifest(
    createMinimalRig([
      makePart('mouth_cavity', 35, 1),
      makePart('mouth_tongue', 36, 0, true, 'mouth_cavity'),
      makePart('mouth_lip_open', 38, 1),
      makePart('mouth_tongue_out', 39, 0, true),
      makePart('mouth_tongue_out_alt', 40, 0, false),
    ]),
    'tongue-test'
  );
  const byId = new Map(manifest.parts.map((p) => [p.id, p]));
  assert.equal(byId.get('mouth_tongue')?.opacity, 0);
  assert.equal(byId.get('mouth_tongue_out')?.opacity, 1);
  assert.equal(byId.get('mouth_tongue_out')?.visible, true);
  assert.equal(byId.get('mouth_tongue_out_alt')?.opacity, 1);
  assert.equal(byId.get('mouth_tongue_out_alt')?.visible, false);
});

test('tongueFromTracking and mouthOpenWithTongue enforce deadzone, clamping, and mouth coupling', () => {
  assert.equal(tongueFromTracking(0.02, 1), 0);
  const mid = tongueFromTracking(0.5, 1);
  assert.ok(mid > 0 && mid < 1);
  assert.equal(tongueFromTracking(2.0, 2), 1);
  assert.ok(mouthOpenWithTongue(0, 0.8) > 0);
  assert.equal(mouthOpenWithTongue(0.9, 0.5), 0.9);
});

test('all VOWEL_PRESETS and EXPRESSION_PRESETS explicitly reset ParamMouthTongueOut to 0', () => {
  for (const vowel of VOWEL_PRESETS) {
    assert.equal(
      vowel.params.ParamMouthTongueOut,
      0,
      `VOWEL_PRESETS[${vowel.id}] should reset ParamMouthTongueOut to 0`
    );
  }
  for (const expr of EXPRESSION_PRESETS) {
    assert.equal(
      expr.params.ParamMouthTongueOut,
      0,
      `EXPRESSION_PRESETS[${expr.id}] should reset ParamMouthTongueOut to 0`
    );
  }
});

test('mirrorParams preserves symmetric ParamMouthTongueOut across mirrored stage actors', () => {
  const src = createDefaultParams();
  src.ParamMouthTongueOut = 0.78;
  src.ParamMouthX = 0.4;
  const out = createDefaultParams();
  mirrorParams(src, out);
  assert.equal(out.ParamMouthTongueOut, 0.78);
  assert.equal(out.ParamMouthX, -0.4);
});
