import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { parseRigManifest } from 'banana-live2d-player';
import {
  cleanAlphaDust,
  createAtomicPackWriter,
  deriveAnatomyRigPatch,
  healScleraPinholes,
  saveNativePart,
  validateAnatomy,
} from '../scripts/rigkit/index.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';
import { resolvePartFile } from '../scripts/packPaths.mjs';
import { writeZip } from '../src/export/zipWriter.ts';

function makePng(w, h, paint) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = paint(x, y);
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return png;
}

function readPixel(png, x, y) {
  const i = (y * png.width + x) * 4;
  return Array.from(png.data.subarray(i, i + 4));
}

function writeSyntheticRig(dir, rig, partFiles) {
  const partsDir = path.join(dir, 'parts');
  fs.mkdirSync(partsDir, { recursive: true });
  for (const [filename, content] of Object.entries(partFiles)) {
    const buf = Buffer.isBuffer(content) ? content : PNG.sync.write(content);
    fs.writeFileSync(path.join(partsDir, filename), buf);
  }
  fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify(rig, null, 2));
}

function makeCleanSyntheticRigFixture(dir) {
  const W = 256;
  const H = 320;
  const facePng = makePng(80, 80, (x, y) => {
    const dx = x - 40;
    const dy = y - 40;
    return dx * dx + dy * dy <= 34 * 34 ? [245, 215, 195, 255] : [0, 0, 0, 0];
  });
  const scleraPng = makePng(32, 20, (x, y) => {
    const dx = (x - 16) / 13;
    const dy = (y - 10) / 7;
    return dx * dx + dy * dy <= 1 ? [250, 250, 252, 255] : [0, 0, 0, 0];
  });
  const irisPng = makePng(16, 16, (x, y) => {
    const dx = x - 8;
    const dy = y - 8;
    return dx * dx + dy * dy <= 6 * 6 ? [60, 120, 210, 255] : [0, 0, 0, 0];
  });
  const bodyInnerPng = makePng(96, 140, (x, y) =>
    x >= 8 && x < 88 && y >= 8 && y < 132 ? [235, 205, 190, 255] : [0, 0, 0, 0]
  );
  const jacketPng = makePng(96, 120, (x, y) =>
    x >= 6 && x < 90 && y >= 6 && y < 114 ? [55, 70, 110, 255] : [0, 0, 0, 0]
  );
  // Minimal valid RIFF/WEBP header bytes to assert .webp part tolerance without decoding pixel data
  const minimalWebp = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8L\x0e\x00\x00\x00\x2f\x00\x00\x00\x00\x00\x00\x00\x00\x00', 'binary');

  const rig = {
    schema: 2,
    modelName: 'Synthetic Clean Rig',
    version: '1.0.0',
    canvasWidth: W,
    canvasHeight: H,
    headPivot: [128, 102],
    neckPivot: [128, 120],
    eyeLCenter: [148, 86],
    eyeRCenter: [108, 86],
    mouthCenter: [128, 108],
    parts: [
      {
        id: 'body_inner',
        name: 'Body Inner',
        nameZh: 'Body Inner',
        group: 'body',
        zIndex: 0,
        pivot: [128, 130],
        meshCols: 8,
        meshRows: 8,
        src: './parts/body_inner.png',
        bounds: { x: 80, y: 120, w: 96, h: 140 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'jacket_torso',
        name: 'Jacket Torso',
        nameZh: 'Jacket Torso',
        group: 'body',
        zIndex: 1,
        pivot: [128, 135],
        meshCols: 8,
        meshRows: 8,
        src: './parts/jacket_torso.png',
        bounds: { x: 80, y: 125, w: 96, h: 120 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: 'Face Base',
        group: 'head',
        zIndex: 2,
        pivot: [128, 92],
        meshCols: 8,
        meshRows: 8,
        src: './parts/face_base.png',
        bounds: { x: 88, y: 52, w: 80, h: 80 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'eye_L_sclera',
        name: 'Left Sclera',
        nameZh: 'Left Sclera',
        group: 'face',
        zIndex: 3,
        pivot: [148, 86],
        meshCols: 4,
        meshRows: 4,
        src: './parts/eye_L_sclera.png',
        bounds: { x: 132, y: 76, w: 32, h: 20 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'eye_L_iris',
        name: 'Left Iris',
        nameZh: 'Left Iris',
        group: 'face',
        zIndex: 4,
        pivot: [148, 86],
        meshCols: 4,
        meshRows: 4,
        clipBy: 'eye_L_sclera',
        src: './parts/eye_L_iris.png',
        bounds: { x: 140, y: 78, w: 16, h: 16 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'prop_badge_L',
        name: 'WebP Badge',
        nameZh: 'WebP Badge',
        group: 'accessory',
        zIndex: 5,
        pivot: [152, 160],
        meshCols: 4,
        meshRows: 4,
        src: './parts/prop_badge_L.webp',
        bounds: { x: 144, y: 152, w: 16, h: 16 },
        visible: true,
        opacity: 1,
      },
    ],
  };

  writeSyntheticRig(dir, rig, {
    'body_inner.png': bodyInnerPng,
    'jacket_torso.png': jacketPng,
    'face_base.png': facePng,
    'eye_L_sclera.png': scleraPng,
    'eye_L_iris.png': irisPng,
    'prop_badge_L.webp': minimalWebp,
  });
}

test('cleanAlphaDust zeroes alpha <= 7 while preserving alpha >= 8', () => {
  const png = makePng(4, 2, (x, y) => {
    if (y === 0) {
      // alphas 0, 1, 7, 8
      const alphas = [0, 1, 7, 8];
      return [120, 140, 160, alphas[x]];
    }
    // alphas 3, 6, 9, 255
    const alphas = [3, 6, 9, 255];
    return [50, 90, 200, alphas[x]];
  });

  const cleaned = cleanAlphaDust(png, 7);
  assert.equal(cleaned, 4);

  // Zeroed pixels (alpha <= 7)
  assert.deepEqual(readPixel(png, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 1, 0), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 2, 0), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 0, 1), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 1, 1), [0, 0, 0, 0]);

  // Preserved pixels (alpha >= 8)
  assert.deepEqual(readPixel(png, 3, 0), [120, 140, 160, 8]);
  assert.deepEqual(readPixel(png, 2, 1), [50, 90, 200, 9]);
  assert.deepEqual(readPixel(png, 3, 1), [50, 90, 200, 255]);
});

test('createAtomicPackWriter preserves native resolution, live rig part fields, and drops dead 0.9 writers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-native-'));
  try {
    const targetDir = path.join(root, 'pack');
    const sanityPath = path.join(root, 'sanity.png');
    const writer = createAtomicPackWriter(targetDir, 'synthetic', 256, 320);

    // 4x native crop (128x96 pixels) mapped onto 32x24 logical bounds
    const nativeEye = makePng(128, 96, (x, y) =>
      x >= 16 && x < 112 && y >= 12 && y < 84 ? [40, 110, 230, 255] : [0, 0, 0, 0]
    );
    const angleOpacity = { x: { minOpacity: 0, maxOpacity: 1, fadeInStart: -15, fadeInEnd: -5 } };
    const drape = { cols: 1, rows: 1, weights: [0, 0, 1, 1], amp: 24 };
    const swing = { amp: 0.65, follow: 0.2, bend: 0.3 };
    const strand = { path: [[140, 80], [140, 104]], outer: 0.5, amp: 0.4 };

    writer.registerPart({
      id: 'hair_side_L',
      name: 'Left Side Hair Native',
      nameZh: 'Left Side Hair Native',
      group: 'hair',
      nativePng: nativeEye,
      bounds: { x: 140, y: 80, w: 32, h: 24 },
      pivotPx: [156, 92],
      // Live 0.11-0.13 fields
      role: 'hair_side',
      side: 'L',
      ledGlow: false,
      clipBy: 'face_base',
      clipInvert: true,
      maskOnly: false,
      blend: 'multiply',
      drape,
      followBody: 0.5,
      swing,
      strand,
      hairMode: 'tuft',
      grip: { part: 'face_base', at: [148.126, 86.789], mode: 'rigid', at2: [160.5, 92.25], part2: 'ribbon_L' },
      angleOpacity,
      // Dead 0.9 fields must NOT be persisted
      physicsScale: 0.75,
      attach: 'head',
      overBangs: false,
      zShiftByAngleX: { neg: -2, pos: 2, threshold: 10 },
      glowOverlay: true,
      glowPhase: 1.5,
    });

    // Legacy full-canvas part without declarative extras keeps minimal schema
    const legacySheet = makePng(256, 320, (x, y) =>
      x >= 40 && x < 80 && y >= 140 && y < 200 ? [200, 120, 90, 255] : [0, 0, 0, 0]
    );
    writer.registerPart({
      id: 'ribbon_L',
      name: 'Left Ribbon',
      nameZh: 'Left Ribbon',
      group: 'accessory',
      png: legacySheet,
      pivotPx: [60, 145],
    });

    // Native part with autoCropNative + cleanDust
    const nativeDusty = makePng(100, 100, (x, y) => {
      if (x === 0 && y === 0) return [200, 200, 200, 4]; // stray dust
      if (x >= 25 && x < 75 && y >= 25 && y < 75) return [180, 60, 120, 255];
      return [0, 0, 0, 0];
    });
    writer.registerPart({
      id: 'hair_tuft_L',
      name: 'Hair Tuft',
      nameZh: 'Hair Tuft',
      group: 'hair',
      nativePng: nativeDusty,
      bounds: { x: 50, y: 20, w: 50, h: 50 },
      pivotPx: [75, 45],
      cleanDust: true,
      autoCropNative: true,
      hairMode: 'tuft',
    });

    // Native sclera with a small enclosed 5px pinhole: auto-healed inside registerPart
    const pinholeSclera = makePng(40, 28, (x, y) => {
      if ((x === 20 && y === 14) || (x === 19 && y === 14) || (x === 21 && y === 14) || (x === 20 && y === 13) || (x === 20 && y === 15)) {
        return [0, 0, 0, 0];
      }
      const dx = (x - 20) / 16;
      const dy = (y - 14) / 10;
      const d = dx * dx + dy * dy;
      if (d <= 0.85) return [248, 246, 252, 255];
      if (d <= 1.0) return [210, 205, 220, 120];
      return [0, 0, 0, 0];
    });
    const scleraSnapshot = Buffer.from(pinholeSclera.data);
    writer.registerPart({
      id: 'eye_L_sclera',
      name: 'Left Sclera',
      nameZh: 'Left Sclera',
      group: 'face',
      nativePng: pinholeSclera,
      bounds: { x: 132, y: 76, w: 32, h: 20 },
      pivotPx: [148, 86],
    });

    const rig = writer.commit(
      {
        modelName: 'Synthetic Pack',
        version: '1.0.0',
        headPivot: [128, 100],
        neckPivot: [128, 120],
        eyeLCenter: [156, 92],
        eyeRCenter: [100, 92],
        mouthCenter: [128, 110],
      },
      sanityPath
    );

    const hairMeta = rig.parts.find((p) => p.id === 'hair_side_L');
    assert.ok(hairMeta);
    assert.deepEqual(hairMeta.bounds, { x: 140, y: 80, w: 32, h: 24 });
    assert.equal(hairMeta.role, 'hair_side');
    assert.equal(hairMeta.side, 'L');
    assert.equal(hairMeta.ledGlow, false);
    assert.equal(hairMeta.clipInvert, true);
    assert.equal(hairMeta.maskOnly, false);
    assert.equal(hairMeta.blend, 'multiply');
    assert.deepEqual(hairMeta.drape, drape);
    assert.equal(hairMeta.followBody, 0.5);
    assert.deepEqual(hairMeta.swing, swing);
    assert.deepEqual(hairMeta.strand, strand);
    assert.equal(hairMeta.hairMode, 'tuft');
    assert.deepEqual(hairMeta.grip, {
      part: 'face_base',
      at: [148.13, 86.79],
      mode: 'rigid',
      at2: [160.5, 92.25],
      part2: 'ribbon_L',
    });
    assert.deepEqual(hairMeta.angleOpacity, angleOpacity);

    // Dead 0.9 keys must never be written
    for (const deadKey of ['physicsScale', 'attach', 'overBangs', 'zShiftByAngleX', 'glowOverlay', 'glowPhase']) {
      assert.equal(deadKey in hairMeta, false, `dead 0.9 key "${deadKey}" must not be written`);
    }

    // Written PNG stays at full 128x96 native resolution
    const writtenHair = PNG.sync.read(fs.readFileSync(path.join(targetDir, 'parts', 'hair_side_L.png')));
    assert.equal(writtenHair.width, 128);
    assert.equal(writtenHair.height, 96);

    // Sclera pinhole was healed on disk without mutating caller buffer
    assert.equal(Buffer.compare(pinholeSclera.data, scleraSnapshot), 0, 'caller sclera buffer must remain untouched');
    const writtenSclera = PNG.sync.read(fs.readFileSync(path.join(targetDir, 'parts', 'eye_L_sclera.png')));
    assert.equal(readPixel(writtenSclera, 20, 14)[3], 255, 'interior pinhole must be healed to opaque');

    // Legacy part omits undefined declarative fields
    const ribbonMeta = rig.parts.find((p) => p.id === 'ribbon_L');
    assert.ok(ribbonMeta);
    assert.equal('hairMode' in ribbonMeta, false);
    assert.equal('role' in ribbonMeta, false);
    assert.equal('drape' in ribbonMeta, false);

    // autoCropNative + cleanDust removed corner dust and mapped bounds proportionally
    const tuftMeta = rig.parts.find((p) => p.id === 'hair_tuft_L');
    assert.ok(tuftMeta);
    const writtenTuft = PNG.sync.read(fs.readFileSync(path.join(targetDir, 'parts', 'hair_tuft_L.png')));
    assert.equal(writtenTuft.width, 54); // 50px + 2px pad on both sides
    assert.equal(writtenTuft.height, 54);
    assert.equal(tuftMeta.bounds.x, 61.5); // 50 + (23 / 100) * 50
    assert.equal(tuftMeta.bounds.y, 31.5); // 20 + (23 / 100) * 50
    assert.equal(tuftMeta.bounds.w, 27);   // (54 / 100) * 50
    assert.equal(tuftMeta.bounds.h, 27);

    // Sanity composite was written and contains native pixels
    assert.equal(fs.existsSync(sanityPath), true);
    const sanityPng = PNG.sync.read(fs.readFileSync(sanityPath));
    assert.equal(readPixel(sanityPng, 156, 92)[3], 255);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('healScleraPinholes seals 5px interior hole with bit-identical outer AA and refuses 20% gross tear', () => {
  // 1. Small 5px interior hole surrounded by opaque sclera + semi-transparent outer AA fringe
  const smallHolePng = makePng(48, 36, (x, y) => {
    const isHole =
      (x === 24 && y === 18) ||
      (x === 23 && y === 18) ||
      (x === 25 && y === 18) ||
      (x === 24 && y === 17) ||
      (x === 24 && y === 19);
    if (isHole) return [0, 0, 0, 0];
    const dx = (x - 24) / 18;
    const dy = (y - 18) / 12;
    const d = dx * dx + dy * dy;
    if (d <= 0.78) return [246, 244, 250, 255];
    if (d <= 1.0) return [190, 185, 200, 110]; // outer AA silhouette (alpha < 200, exterior-reachable)
    return [0, 0, 0, 0];
  });
  const beforeSmall = Buffer.from(smallHolePng.data);
  const resSmall = healScleraPinholes(smallHolePng.data, smallHolePng.width, smallHolePng.height);
  assert.equal(resSmall.healed, true);
  assert.equal(resSmall.reason, 'healed');
  assert.equal(resSmall.holePixels, 5);
  assert.ok(resSmall.holeRatio <= 0.02);

  // Every interior hole pixel is now opaque with sclera RGB
  for (const [hx, hy] of [[24, 18], [23, 18], [25, 18], [24, 17], [24, 19]]) {
    assert.deepEqual(readPixel(smallHolePng, hx, hy), [246, 244, 250, 255]);
  }
  // Every non-hole pixel (including outer AA silhouette!) is bit-for-bit identical
  for (let y = 0; y < smallHolePng.height; y++) {
    for (let x = 0; x < smallHolePng.width; x++) {
      const isHole =
        (x === 24 && y === 18) ||
        (x === 23 && y === 18) ||
        (x === 25 && y === 18) ||
        (x === 24 && y === 17) ||
        (x === 24 && y === 19);
      if (isHole) continue;
      const i = (y * smallHolePng.width + x) * 4;
      assert.deepEqual(
        Array.from(smallHolePng.data.subarray(i, i + 4)),
        Array.from(beforeSmall.subarray(i, i + 4)),
        `non-hole pixel (${x},${y}) must remain bit-for-bit identical`
      );
    }
  }

  // 2. Gross 20% interior tear must be refused untouched
  const tearPng = makePng(48, 36, (x, y) => {
    const dx = (x - 24) / 18;
    const dy = (y - 18) / 12;
    const d = dx * dx + dy * dy;
    if (d <= 0.22) return [0, 0, 0, 0]; // ~28% interior tear (> 2% maxHoleRatio)
    if (d <= 1.0) return [250, 250, 255, 255];
    return [0, 0, 0, 0];
  });
  const beforeTear = Buffer.from(tearPng.data);
  const resTear = healScleraPinholes(tearPng.data, tearPng.width, tearPng.height);
  assert.equal(resTear.healed, false);
  assert.equal(resTear.reason, 'tear_exceeds_limit');
  assert.ok(resTear.holeRatio > 0.2, `expected >20% hole ratio, got ${resTear.holeRatio}`);
  assert.ok(resTear.holePixels > 100);
  assert.equal(Buffer.compare(tearPng.data, beforeTear), 0, 'gross tear buffer must be left bit-for-bit untouched');
});

test('anatomy.mjs derives player-native numeric patches that parse cleanly via parseRigManifest', () => {
  const baseRig = {
    schema: 2,
    modelName: 'Anatomy Test Rig',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 300],
    neckPivot: [432, 360],
    eyeLCenter: [480, 270],
    eyeRCenter: [384, 270],
    mouthCenter: [432, 332],
    parts: [
      {
        id: 'back_hair',
        name: 'Back Hair',
        nameZh: '后发',
        group: 'hair',
        zIndex: 0,
        pivot: [432, 260],
        meshCols: 8,
        meshRows: 8,
        src: './parts/back_hair.png',
        bounds: { x: 250, y: 120, w: 364, h: 720 }, // V = (840 - 270) / 96 = 5.94 > 1.6
        visible: true,
        opacity: 1,
      },
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸',
        group: 'head',
        zIndex: 1,
        pivot: [432, 290],
        meshCols: 8,
        meshRows: 8,
        src: './parts/face_base.png',
        bounds: { x: 344, y: 185, w: 176, h: 192 },
        visible: true,
        opacity: 1,
      },
    ],
  };

  const anatomy = {
    schemaVersion: 1,
    proportions: 'chibi',
    headTurn: 'analytic',
    jaw: { style: 'articulated' },
    mouth: { style: 'wide', hingeV: 0.28, mouthBlepClosed: true },
    physics: { hairWeight: 'heavy', clothWeight: 'light', chainMix: { tail: 0.7 }, fps: 60 },
  };

  const check = validateAnatomy(anatomy);
  assert.equal(check.ok, true);
  assert.ok(check.warnings.some((w) => w.code === 'DEPRECATED_MOUTH_BLEP_CLOSED'));

  const patch = deriveAnatomyRigPatch(anatomy, baseRig);
  assert.deepEqual(patch.headRange, { x: 0.72, y: 0.75, z: 0.72 });
  assert.equal(patch.hairHang, 0.82);
  assert.equal(patch.faceTurn.hairModel, 'analytic');
  assert.ok(patch.faceTurn.chinHeight >= 0.5 && patch.faceTurn.chinHeight <= 1.5);
  assert.ok(patch.jawMesh.dropPx > 0 && patch.jawMesh.width >= 20);
  assert.equal('mouthBlepClosed' in patch, false);
  assert.equal('mouthBlepClosed' in patch.mouth, false);
  assert.equal(Array.isArray(patch.physics.chains), true, 'physics.chains must be an array');
  assert.ok(patch.physics.chains.some((c) => c.id === 'skirt' && c.outputs.some((o) => o.param === 'ParamSkirtSway2')));

  // Must parse cleanly through banana-live2d-player parseRigManifest
  const merged = { ...baseRig, ...patch };
  const parsed = parseRigManifest(merged, 'anatomy-test');
  assert.deepEqual(parsed.headRange, patch.headRange);
  assert.equal(parsed.hairHang, patch.hairHang);
  assert.equal(parsed.faceTurn?.hairModel, 'analytic');
  assert.ok(Array.isArray(parsed.physics) && parsed.physics.length === patch.physics.chains.length);
});

test('saveNativePart validates inputs and leaves caller buffer untouched when cleanDust is true', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-save-native-'));
  try {
    const src = makePng(16, 16, (x, y) => (x === 0 && y === 0 ? [100, 100, 100, 5] : [200, 80, 90, 255]));
    const res = saveNativePart(dir, 'sample', src, { x: 10, y: 20, w: 8, h: 8 }, { cleanDust: true });
    assert.equal(res.cleanedPixels, 1);
    assert.equal(res.width, 16);
    assert.equal(res.height, 16);
    assert.deepEqual(res.bounds, { x: 10, y: 20, w: 8, h: 8 });
    // Caller PNG was not mutated
    assert.equal(readPixel(src, 0, 0)[3], 5);
    // Saved PNG has dust cleaned
    const saved = PNG.sync.read(fs.readFileSync(path.join(dir, 'sample.png')));
    assert.equal(readPixel(saved, 0, 0)[3], 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory returns 0 errors and 0 warnings on a clean synthetic rig (including .webp)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-clean-'));
  try {
    makeCleanSyntheticRigFixture(dir);
    const result = auditRigDirectory(dir);
    assert.equal(result.ok, true);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.metrics.webpPartCount, 1);
    assert.equal(result.metrics.pngPartCount, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory catches duplicate overlap, alpha dust, sclera pinhole, and semantic pitfalls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-issues-'));
  try {
    // 1. Two nearly identical overlapping body/accessory ribbons
    const ribbonA = makePng(64, 96, (x, y) =>
      x >= 8 && x < 56 && y >= 8 && y < 88 ? [210, 60, 90, 255] : [0, 0, 0, 0]
    );
    const ribbonB = makePng(64, 96, (x, y) =>
      x >= 10 && x < 58 && y >= 8 && y < 88 ? [215, 65, 92, 255] : [0, 0, 0, 0]
    );

    // 2. Part with stray corner alpha dust inflating bounds by 12px
    const dustyPart = makePng(48, 48, (x, y) => {
      if (x === 0 && y === 0) return [180, 180, 180, 4];
      if (x >= 12 && x < 36 && y >= 12 && y < 36) return [100, 160, 200, 255];
      return [0, 0, 0, 0];
    });

    // 3. Sclera with an enclosed 3x3 interior pinhole (alpha = 0 inside opaque oval)
    const pinholeSclera = makePng(40, 28, (x, y) => {
      if (x >= 18 && x <= 20 && y >= 12 && y <= 14) return [0, 0, 0, 0];
      const dx = (x - 20) / 16;
      const dy = (y - 14) / 10;
      return dx * dx + dy * dy <= 1 ? [252, 252, 255, 255] : [0, 0, 0, 0];
    });

    const tinySolid = makePng(16, 16, () => [240, 240, 240, 255]);

    const rig = {
      schema: 2,
      modelName: 'Synthetic Faulty Rig',
      version: '1.0.0',
      canvasWidth: 256,
      canvasHeight: 320,
      headPivot: [128, 100],
      neckPivot: [128, 120],
      eyeLCenter: [148, 48], // ratio 0.15 < 0.20 -> framing warning
      eyeRCenter: [108, 48],
      mouthCenter: [128, 108],
      expressionAxes: { legacy: true }, // dead root key -> UNKNOWN_ROOT_KEY
      parts: [
        {
          id: 'mouth_cavity',
          name: 'Mouth Cavity',
          nameZh: 'Mouth Cavity',
          group: 'face',
          zIndex: 0,
          pivot: [128, 108],
          meshCols: 4,
          meshRows: 4,
          src: './parts/mouth_cavity.png',
          bounds: { x: 120, y: 100, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'back_hair',
          name: 'Long Back Hair',
          nameZh: 'Long Back Hair',
          group: 'hair',
          zIndex: 0,
          pivot: [128, 60],
          meshCols: 4,
          meshRows: 4,
          src: './parts/back_hair.png',
          bounds: { x: 60, y: 40, w: 136, h: 160 }, // bottom 200 -> V = (200 - 48) / 40 = 3.8 > 1.6
          visible: true,
          opacity: 1,
          tipSwing: 0.5, // dead part key -> UNKNOWN_PART_KEY
        },
        {
          id: 'dragon_tail',
          name: 'Dragon Tail',
          nameZh: 'Dragon Tail',
          group: 'body',
          zIndex: 0,
          pivot: [128, 200],
          meshCols: 4,
          meshRows: 4,
          src: './parts/dragon_tail.png',
          bounds: { x: 140, y: 180, w: 40, h: 40 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'ribbon_front_L',
          name: 'Ribbon Front',
          nameZh: 'Ribbon Front',
          group: 'accessory',
          zIndex: 0,
          pivot: [128, 160],
          meshCols: 4,
          meshRows: 4,
          src: './parts/ribbon_front_L.png',
          bounds: { x: 96, y: 150, w: 64, h: 96 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'bodice_ribbon_dup',
          name: 'Bodice Ribbon Dup',
          nameZh: 'Bodice Ribbon Dup',
          group: 'body',
          zIndex: 1,
          pivot: [128, 160],
          meshCols: 4,
          meshRows: 4,
          src: './parts/bodice_ribbon_dup.png',
          bounds: { x: 96, y: 150, w: 64, h: 96 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'hair_dusty_tuft',
          name: 'Dusty Tuft',
          nameZh: 'Dusty Tuft',
          group: 'hair',
          zIndex: 2,
          pivot: [40, 40],
          meshCols: 4,
          meshRows: 4,
          src: './parts/hair_dusty_tuft.png',
          bounds: { x: 16, y: 16, w: 48, h: 48 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'eye_L_sclera',
          name: 'Left Sclera',
          nameZh: 'Left Sclera',
          group: 'face',
          zIndex: 3,
          pivot: [148, 86],
          meshCols: 4,
          meshRows: 4,
          src: './parts/eye_L_sclera.png',
          bounds: { x: 128, y: 72, w: 40, h: 28 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'mouth_cavity_fang',
          name: 'Mouth Fang',
          nameZh: 'Mouth Fang',
          group: 'face',
          zIndex: 4,
          pivot: [128, 108],
          meshCols: 4,
          meshRows: 2,
          clipBy: 'mouth_cavity',
          src: './parts/mouth_cavity_fang.png',
          bounds: { x: 120, y: 100, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_chat_bubble',
          name: 'Chat Bubble',
          nameZh: 'Chat Bubble',
          group: 'accessory',
          zIndex: 5,
          pivot: [220, 60],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_chat_bubble.png',
          bounds: { x: 210, y: 50, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_price_tag',
          name: 'Price Tag',
          nameZh: 'Price Tag',
          group: 'accessory',
          zIndex: 6,
          pivot: [220, 80],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_price_tag.png',
          bounds: { x: 210, y: 70, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_handbag',
          name: 'Handbag',
          nameZh: 'Handbag',
          group: 'accessory',
          zIndex: 6,
          pivot: [220, 85],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_handbag.png',
          bounds: { x: 210, y: 75, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_handbag_explicit',
          name: 'Handbag Explicit',
          nameZh: 'Handbag Explicit',
          group: 'accessory',
          role: 'prop_float',
          zIndex: 7,
          pivot: [220, 100],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_handbag_explicit.png',
          bounds: { x: 210, y: 90, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_legacy_attach',
          name: 'Legacy Attach',
          nameZh: 'Legacy Attach',
          group: 'accessory',
          attach: 'head',
          zIndex: 8,
          pivot: [220, 120],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_legacy_attach.png',
          bounds: { x: 210, y: 110, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'cat_ear_L',
          name: 'Cat Ear L',
          nameZh: 'Cat Ear L',
          group: 'accessory',
          zIndex: 9,
          pivot: [170, 30],
          meshCols: 4,
          meshRows: 4,
          src: './parts/cat_ear_L.png',
          bounds: { x: 162, y: 22, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'cat_ear_R',
          name: 'Cat Ear R',
          nameZh: 'Cat Ear R',
          group: 'accessory',
          ledGlow: false,
          glowOverlay: false,
          zIndex: 10,
          pivot: [90, 30],
          meshCols: 4,
          meshRows: 4,
          src: './parts/cat_ear_R.png',
          bounds: { x: 82, y: 22, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
      ],
    };

    writeSyntheticRig(dir, rig, {
      'mouth_cavity.png': tinySolid,
      'back_hair.png': tinySolid,
      'dragon_tail.png': tinySolid,
      'ribbon_front_L.png': ribbonA,
      'bodice_ribbon_dup.png': ribbonB,
      'hair_dusty_tuft.png': dustyPart,
      'eye_L_sclera.png': pinholeSclera,
      'mouth_cavity_fang.png': tinySolid,
      'prop_chat_bubble.png': tinySolid,
      'prop_price_tag.png': tinySolid,
      'prop_handbag.png': tinySolid,
      'prop_handbag_explicit.png': tinySolid,
      'prop_legacy_attach.png': tinySolid,
      'cat_ear_L.png': tinySolid,
      'cat_ear_R.png': tinySolid,
    });

    const result = auditRigDirectory(dir);
    assert.equal(result.ok, true);

    const warnCodes = new Set(result.warnings.map((w) => w.code));
    assert.ok(warnCodes.has('DUPLICATE_OVERLAP_PAIR'), 'expected DUPLICATE_OVERLAP_PAIR warning');
    assert.ok(warnCodes.has('ALPHA_DUST'), 'expected ALPHA_DUST warning');
    assert.ok(warnCodes.has('SCLERA_PINHOLE'), 'expected SCLERA_PINHOLE warning');
    assert.ok(warnCodes.has('TEETH_UPPER_CLIPPED'), 'expected TEETH_UPPER_CLIPPED warning for mouth_cavity_fang');
    assert.ok(warnCodes.has('UNKNOWN_ROOT_KEY'), 'expected UNKNOWN_ROOT_KEY warning for expressionAxes');
    assert.ok(warnCodes.has('UNKNOWN_PART_KEY'), 'expected UNKNOWN_PART_KEY warning for tipSwing/glowOverlay');
    assert.ok(warnCodes.has('TAIL_UNCLASSIFIED'), 'expected TAIL_UNCLASSIFIED warning for dragon_tail');
    assert.ok(warnCodes.has('HAIR_HANG_RECOMMENDED'), 'expected HAIR_HANG_RECOMMENDED warning for long back_hair');
    assert.ok(warnCodes.has('PROP_HAND_SUBSTRING'), 'expected PROP_HAND_SUBSTRING warning for prop_handbag');
    assert.ok(warnCodes.has('DEPRECATED_PART_ATTACH'), 'expected DEPRECATED_PART_ATTACH warning');
    assert.ok(warnCodes.has('DEPRECATED_GLOW_OVERLAY'), 'expected DEPRECATED_GLOW_OVERLAY warning');
    assert.ok(warnCodes.has('EYE_FRAMING_OUT_OF_RANGE'), 'expected EYE_FRAMING_OUT_OF_RANGE warning');
    assert.equal(
      result.warnings.some((w) => w.partId === 'prop_chat_bubble'),
      false,
      'prop_chat_bubble must not falsely trigger a prop_head warning under banana-live2d-player 0.11+'
    );
    assert.equal(
      result.warnings.some((w) => w.partId === 'prop_price_tag'),
      false,
      'prop_price_tag must not falsely trigger PROP_HAND_SUBSTRING under 0.11+ word-boundary matching'
    );
    assert.equal(
      result.warnings.some((w) => w.partId === 'prop_handbag_explicit'),
      false,
      'explicit role: "prop_float" must suppress PROP_HAND_SUBSTRING warning'
    );
    const handWarn = result.warnings.find((w) => w.code === 'PROP_HAND_SUBSTRING');
    assert.equal(handWarn.partId, 'prop_handbag');
    assert.match(handWarn.message, /"role"/);
    assert.doesNotMatch(handWarn.message, /rice|basin/);

    const pinhole = result.warnings.find((w) => w.code === 'SCLERA_PINHOLE');
    assert.equal(pinhole.details.pinholeCount, 9);

    assert.ok(
      result.notes.some((n) => n.includes('cat_ear_L') && n.includes('ledGlow')),
      'expected cat_ear_L ledGlow note'
    );
    assert.equal(
      result.notes.some((n) => n.includes('glowOverlay')),
      false,
      'notes must reference ledGlow instead of removed glowOverlay'
    );
    assert.equal(
      result.notes.some((n) => n.includes('cat_ear_R')),
      false,
      'explicit ledGlow: false must suppress the cat_ear_R note'
    );

    // CLI --json & --overlap-warn smoke test (CWD-independent path)
    const auditCliPath = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
    const stdout = execFileSync(
      process.execPath,
      [auditCliPath, dir, '--json', '--overlap-warn', '0.35'],
      { encoding: 'utf-8' }
    );
    const cliReport = JSON.parse(stdout);
    assert.equal(cliReport.ok, true);
    assert.ok(cliReport.warnings.some((w) => w.code === 'DUPLICATE_OVERLAP_PAIR'));

    // Dimension hard limit and VRAM budget hard/warn thresholds
    const budgetFail = auditRigDirectory(dir, { maxPartDimHard: 60, packVramHardBytes: 1024 });
    assert.equal(budgetFail.ok, false);
    const errCodes = new Set(budgetFail.errors.map((e) => e.code));
    assert.ok(errCodes.has('PART_DIM_EXCEEDED'));
    assert.ok(errCodes.has('PACK_VRAM_HARD'));

    const budgetWarn = auditRigDirectory(dir, { packVramWarnBytes: 1024, packVramHardBytes: 1024 * 1024 * 64 });
    assert.equal(budgetWarn.ok, true);
    assert.ok(budgetWarn.warnings.some((w) => w.code === 'PACK_VRAM_WARN'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory enforces hard errors for missing clipBy/grip targets, invalid hairMode role, legacy physics object, and --anatomy contract', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-errors-'));
  try {
    const tiny = makePng(16, 16, () => [200, 200, 200, 255]);
    const rig = {
      schema: 2,
      modelName: 'Broken Contract Rig',
      version: '1.0.0',
      canvasWidth: 256,
      canvasHeight: 320,
      headPivot: [128, 100],
      neckPivot: [128, 120],
      eyeLCenter: [148, 86],
      eyeRCenter: [108, 86],
      mouthCenter: [128, 108],
      physics: {
        chains: { hair_front: { frequencyHz: 2.0, dampingRatio: 0.5 } }, // legacy object map -> hard error
      },
      parts: [
        {
          id: 'eye_L_iris',
          name: 'Iris',
          nameZh: 'Iris',
          group: 'face',
          zIndex: 0,
          pivot: [148, 86],
          meshCols: 4,
          meshRows: 4,
          clipBy: 'missing_sclera',
          src: './parts/eye_L_iris.png',
          bounds: { x: 140, y: 78, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'arm_L',
          name: 'Arm L',
          nameZh: 'Arm L',
          group: 'body',
          zIndex: 1,
          pivot: [160, 140],
          meshCols: 4,
          meshRows: 4,
          grip: { part: 'missing_prop', at: [160, 180], mode: 'rigid', at2: [165, 190], part2: 'missing_prop2' },
          hairMode: 'tuft', // invalid role for hairMode -> hard error
          src: './parts/arm_L.png',
          bounds: { x: 150, y: 135, w: 20, h: 60 },
          visible: true,
          opacity: 1,
        },
      ],
    };

    writeSyntheticRig(dir, rig, {
      'eye_L_iris.png': tiny,
      'arm_L.png': tiny,
    });

    const anatomyPath = path.join(dir, 'anatomy.json');
    fs.writeFileSync(
      anatomyPath,
      JSON.stringify({ schemaVersion: 1, proportions: 'chibi', headTurn: 'analytic' }, null, 2)
    );

    const res = auditRigDirectory(dir, { anatomyPath });
    assert.equal(res.ok, false);
    const errCodes = new Set(res.errors.map((e) => e.code));
    assert.ok(errCodes.has('LEGACY_PHYSICS_CHAINS_OBJECT'), 'expected LEGACY_PHYSICS_CHAINS_OBJECT');
    assert.ok(errCodes.has('CLIPBY_TARGET_MISSING'), 'expected CLIPBY_TARGET_MISSING');
    assert.ok(errCodes.has('GRIP_TARGET_MISSING'), 'expected GRIP_TARGET_MISSING');
    assert.ok(errCodes.has('INVALID_HAIR_MODE_ROLE'), 'expected INVALID_HAIR_MODE_ROLE');
    assert.ok(
      res.errors.filter((e) => e.code === 'GRIP_TARGET_MISSING').length === 2,
      'expected GRIP_TARGET_MISSING for both grip.part and grip.part2'
    );
    assert.ok(
      res.warnings.some((w) => w.code === 'ANATOMY_CONTRACT_DRIFT' && w.field === 'headRange'),
      'expected ANATOMY_CONTRACT_DRIFT for missing headRange'
    );
    assert.ok(
      res.warnings.some((w) => w.code === 'ANATOMY_CONTRACT_DRIFT' && w.field === 'faceTurn'),
      'expected ANATOMY_CONTRACT_DRIFT for missing faceTurn'
    );

    // CLI --anatomy flag exits non-zero on hard errors and emits valid JSON
    const auditCliPath = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
    let cliStderr = '';
    let cliStdout = '';
    try {
      execFileSync(process.execPath, [auditCliPath, dir, '--json', '--anatomy', anatomyPath], {
        encoding: 'utf-8',
      });
      assert.fail('expected audit-layers CLI to exit non-zero on hard errors');
    } catch (err) {
      cliStdout = String(err.stdout ?? '');
      cliStderr = String(err.stderr ?? '');
    }
    assert.equal(cliStderr, '');
    const parsed = JSON.parse(cliStdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.errors.some((e) => e.code === 'LEGACY_PHYSICS_CHAINS_OBJECT'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory reports INVALID_PART_ENTRY instead of throwing on null or non-object rig.parts entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-null-part-'));
  try {
    writeSyntheticRig(dir, {
      schema: 2,
      modelName: 'Null Part Rig',
      version: '1.0.0',
      canvasWidth: 256,
      canvasHeight: 320,
      headPivot: [128, 100],
      neckPivot: [128, 120],
      eyeLCenter: [148, 86],
      eyeRCenter: [108, 86],
      mouthCenter: [128, 108],
      parts: [null, 'bad-string', ['nested-array']],
    }, {});

    const res = auditRigDirectory(dir);
    assert.equal(res.ok, false);
    const invalidEntries = res.errors.filter((e) => e.code === 'INVALID_PART_ENTRY');
    assert.equal(invalidEntries.length, 3);
    assert.match(invalidEntries[0].message, /null/);
    assert.match(invalidEntries[1].message, /string/);
    assert.match(invalidEntries[2].message, /array/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeZip enforces entry count/name limits and clamps DOS years to [1980, 2107]', async () => {
  const tooMany = Array.from({ length: 0x10000 }, (_, i) => ({
    path: `f${i}`,
    data: new Uint8Array(0),
  }));
  assert.throws(() => writeZip(tooMany), /Too many ZIP entries/);

  assert.throws(
    () => writeZip([{ path: 'a'.repeat(0x10000), data: new Uint8Array(0) }]),
    /path is too long/
  );

  const oldZip = new Uint8Array(await writeZip([{ path: 'a.txt', data: new Uint8Array([1]) }], new Date(1970, 0, 1)).arrayBuffer());
  const oldDosDate = new DataView(oldZip.buffer).getUint16(12, true);
  assert.equal((oldDosDate >> 9) + 1980, 1980);

  const futureZip = new Uint8Array(await writeZip([{ path: 'a.txt', data: new Uint8Array([1]) }], new Date(2150, 0, 1)).arrayBuffer());
  const futureDosDate = new DataView(futureZip.buffer).getUint16(12, true);
  assert.equal((futureDosDate >> 9) + 1980, 2107);
});

test('resolvePartFile checks raw src before stripping query/hash and rejects directory paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-paths-hard-'));
  try {
    const partsDir = path.join(dir, 'parts');
    fs.mkdirSync(partsDir, { recursive: true });
    fs.writeFileSync(path.join(partsDir, 'a.png'), Buffer.from([1, 2, 3]));
    const rigFile = path.join(dir, 'rig.json');

    assert.equal(resolvePartFile({ rigFile, src: 'parts/a.png?v=1' }).kind, 'local');
    assert.equal(resolvePartFile({ rigFile, src: 'parts/a.png?x=1\n' }).kind, 'unsafe');
    assert.equal(resolvePartFile({ rigFile, src: 'parts/a.png#x=..\\y' }).kind, 'unsafe');
    assert.equal(resolvePartFile({ rigFile, src: 'parts/a.png?redirect=http://evil' }).kind, 'unsafe');
    assert.equal(resolvePartFile({ rigFile, src: 'parts/' }).kind, 'missing');

    // Nested /parts/ prefixes use the last segment boundary (matching localCharacterPack.ts)
    assert.deepEqual(
      resolvePartFile({ rigFile, src: './foo/parts/bar/parts/a.png' }),
      {
        kind: 'local',
        cleanSrc: './foo/parts/bar/parts/a.png',
        filePath: path.join(partsDir, 'a.png'),
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory rejects pre-strip unsafe paths and symlink escapes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-paths-hard-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-paths-out-'));
  try {
    const partsDir = path.join(dir, 'parts');
    fs.mkdirSync(partsDir, { recursive: true });
    const tiny = makePng(8, 8, () => [200, 100, 100, 255]);
    const tinyBuf = PNG.sync.write(tiny);
    fs.writeFileSync(path.join(partsDir, 'safe.png'), tinyBuf);
    fs.writeFileSync(path.join(outside, 'secret.png'), tinyBuf);
    let symlinkCreated = false;
    try {
      fs.symlinkSync(path.join(outside, 'secret.png'), path.join(partsDir, 'escape.png'));
      symlinkCreated = true;
    } catch (err) {
      // Unprivileged Windows accounts without Developer Mode cannot create file symlinks.
      if (!(err?.code === 'EPERM' && process.platform === 'win32')) throw err;
    }

    const rig = {
      schema: 2,
      modelName: 'Audit Path Security Test',
      version: '1.0.0',
      canvasWidth: 64,
      canvasHeight: 64,
      headPivot: [32, 32],
      neckPivot: [32, 48],
      eyeLCenter: [40, 24],
      eyeRCenter: [24, 24],
      mouthCenter: [32, 40],
      parts: [
        {
          id: 'bad_query',
          name: 'Bad Query',
          nameZh: 'Bad Query',
          group: 'head',
          zIndex: 0,
          pivot: [32, 32],
          meshCols: 2,
          meshRows: 2,
          src: './parts/safe.png?x=1\n',
          bounds: { x: 0, y: 0, w: 8, h: 8 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'bad_symlink',
          name: 'Bad Symlink',
          nameZh: 'Bad Symlink',
          group: 'head',
          zIndex: 1,
          pivot: [32, 32],
          meshCols: 2,
          meshRows: 2,
          src: './parts/escape.png',
          bounds: { x: 0, y: 0, w: 8, h: 8 },
          visible: true,
          opacity: 1,
        },
      ],
    };
    fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify(rig));

    const result = auditRigDirectory(dir);
    assert.equal(result.ok, false);
    const unsafeIds = result.errors.filter((e) => e.code === 'INVALID_PART_SRC').map((e) => e.partId);
    assert.ok(unsafeIds.includes('bad_query'), `expected bad_query INVALID_PART_SRC, got ${JSON.stringify(result.errors)}`);
    if (symlinkCreated) {
      assert.ok(unsafeIds.includes('bad_symlink'), `expected bad_symlink INVALID_PART_SRC, got ${JSON.stringify(result.errors)}`);
    } else {
      t.diagnostic('file symlink escape check skipped: current Windows account cannot create file symlinks');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
