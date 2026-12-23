import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRigManifest } from 'banana-live2d-player';
import {
  formatExpressionLabel,
  listExpressionPresets,
  resolveExpressionPreset,
} from '../src/characters/expressions.ts';

function createSyntheticRig() {
  return {
    schema: 2,
    modelName: 'Synthetic Contract Rig',
    version: '1.0.0',
    canvasWidth: 1024,
    canvasHeight: 1536,
    headPivot: [512, 540],
    neckPivot: [512, 590],
    eyeLCenter: [576, 448],
    eyeRCenter: [448, 448],
    mouthCenter: [512, 520],
    parts: [
      {
        id: 'back_hair',
        name: 'Back Hair',
        nameZh: '后发',
        group: 'hair',
        src: './parts/back_hair.png',
        zIndex: 10,
        pivot: [512, 360],
        bounds: { x: 260, y: 200, w: 504, h: 600 },
        meshCols: 8,
        meshRows: 10,
        visible: true,
        opacity: 1,
      },
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸部',
        group: 'face',
        src: './parts/face_base.png',
        zIndex: 30,
        pivot: [512, 460],
        bounds: { x: 360, y: 310, w: 304, h: 290 },
        meshCols: 8,
        meshRows: 8,
        visible: true,
        opacity: 1,
      },
      {
        id: 'cat_ear_R',
        name: 'Right Ear',
        nameZh: '右耳',
        group: 'accessory',
        src: './parts/cat_ear_R.png',
        zIndex: 50,
        pivot: [440, 260],
        bounds: { x: 380, y: 200, w: 120, h: 120 },
        meshCols: 4,
        meshRows: 4,
        visible: true,
        opacity: 1,
      },
    ],
  };
}

test('mutating rig.json ledGlow or faceTurn updates contentHash and capabilities', () => {
  const base = parseRigManifest(createSyntheticRig(), 'synthetic');
  assert.equal(base.capabilities.ledGlow, false);

  const glowingRig = createSyntheticRig();
  glowingRig.parts[2].ledGlow = true;
  const glowing = parseRigManifest(glowingRig, 'synthetic');
  assert.equal(glowing.capabilities.ledGlow, true);
  assert.notEqual(glowing.contentHash, base.contentHash);

  const turnedRig = createSyntheticRig();
  turnedRig.faceTurn = { chinHeight: 1.0 };
  const turned = parseRigManifest(turnedRig, 'synthetic');
  assert.notEqual(turned.contentHash, base.contentHash);
});

test('expression gateway lists, resolves, and formats built-in + pack expressions cleanly', () => {
  const builtIn = listExpressionPresets(null);
  assert.ok(builtIn.length >= 8);

  const syntheticPack = {
    expressions: [
      {
        id: 'pack_wink_peace',
        name: 'Wink + Peace',
        nameZh: '招牌 Wink',
        accent: '#F472B6',
        description: 'Synthetic pack expression',
        params: { ParamEyeROpen: 0, ParamMouthOpenY: 0.7 },
        partVisibility: { arm_R: false, hand_R_peace: true },
        keywords: 'wink peace',
      },
    ],
  };

  const combined = listExpressionPresets(syntheticPack);
  assert.equal(combined.length, builtIn.length + 1);
  assert.equal(resolveExpressionPreset('pack_wink_peace', syntheticPack)?.name, 'Wink + Peace');
  assert.equal(resolveExpressionPreset('pack_wink_peace', null), undefined);
  assert.equal(resolveExpressionPreset('happy', syntheticPack)?.id, 'happy');

  const packExpr = resolveExpressionPreset('pack_wink_peace', syntheticPack);
  assert.equal(formatExpressionLabel(packExpr, 'en', {}), 'Wink + Peace');
  assert.equal(formatExpressionLabel(packExpr, 'zh-CN', {}), '招牌 Wink');
  assert.equal(formatExpressionLabel(packExpr, 'en', { pack_wink_peace: 'Custom' }), 'Custom');
});

test('expression gateway normalizes sparse pack expression params onto neutral defaults and resets pack-touched pose channels', () => {
  const syntheticPack = {
    expressions: [
      {
        id: 'pack_wink_tilt',
        name: 'Wink Tilt',
        nameZh: '歪头 Wink',
        accent: '#F472B6',
        description: 'Sparse wink expression with head roll',
        params: { ParamEyeROpen: 0, ParamMouthOpenY: 0.72, ParamAngleZ: 6.5 },
      },
    ],
  };

  const wink = resolveExpressionPreset('pack_wink_tilt', syntheticPack);
  assert.ok(wink);
  assert.equal(wink.params.ParamEyeLOpen, 1);
  assert.equal(wink.params.ParamEyeROpen, 0);
  assert.equal(wink.params.ParamMouthOpenY, 0.72);
  assert.equal(wink.params.ParamCheekPuff, 0);
  assert.equal(wink.params.ParamMouthPucker, 0);
  assert.equal(wink.params.ParamAngleZ, 6.5);

  const neutralForPack = resolveExpressionPreset('default', syntheticPack);
  assert.equal(neutralForPack?.params.ParamAngleZ, 0);
  const happyForPack = resolveExpressionPreset('happy', syntheticPack);
  assert.equal(happyForPack?.params.ParamAngleZ, 0);

  const plainNeutral = resolveExpressionPreset('default', null);
  assert.equal(plainNeutral?.params.ParamAngleZ, undefined);
});
