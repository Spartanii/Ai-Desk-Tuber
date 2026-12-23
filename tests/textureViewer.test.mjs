import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import {
  MOUTH_LAYER_IDS,
  checkAspectAndScale,
  createStagingStore,
  filterMouthParts,
  filterPartsByScope,
  hasPngSignature,
  isEyeLayerId,
  isMouthLayerId,
  planMouthDraw,
  planPartsDraw,
} from '../scripts/texture-viewer/model.mjs';
import {
  createTextureViewerServer,
  isInsideDir,
  validatePngBuffer,
} from '../scripts/texture-viewer/server.mjs';

function makePng(width, height, rgba = [220, 80, 100, 255]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createFixtureWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mouth-tex-viewer-'));
  const publicDir = path.join(root, 'public');
  const charsSrcDir = path.join(root, 'src', 'characters');
  const partsDir = path.join(publicDir, 'model', 'parts');
  fs.mkdirSync(partsDir, { recursive: true });
  fs.mkdirSync(path.join(charsSrcDir, 'demo'), { recursive: true });

  fs.writeFileSync(
    path.join(charsSrcDir, 'demo', 'pack.json'),
    JSON.stringify({
      schema: 1,
      id: 'demo',
      order: 0,
      assetBase: './model',
      rig: 'rig.json',
      i18n: { en: { name: 'Demo Character' } },
    })
  );

  const partSpecs = [
    { id: 'face_base', zIndex: 10, bounds: { x: 300, y: 100, w: 200, h: 250 }, w: 32, h: 40 },
    { id: 'eye_R_sclera', zIndex: 19, bounds: { x: 356, y: 196, w: 32, h: 28 }, w: 32, h: 28 },
    { id: 'eye_R_iris', zIndex: 20, bounds: { x: 360, y: 200, w: 24, h: 24 }, w: 24, h: 24, clipBy: 'eye_R_sclera' },
    { id: 'eye_R_lashes_upper', zIndex: 21, bounds: { x: 354, y: 190, w: 38, h: 20 }, w: 38, h: 20 },
    { id: 'mouth_cavity', zIndex: 35, bounds: { x: 410, y: 270, w: 40, h: 24 }, w: 40, h: 24 },
    { id: 'mouth_tongue', zIndex: 36, bounds: { x: 414, y: 280, w: 32, h: 14 }, w: 32, h: 14, clipBy: 'mouth_cavity' },
    { id: 'mouth_teeth', zIndex: 37, bounds: { x: 412, y: 270, w: 36, h: 10 }, w: 36, h: 10, clipBy: 'mouth_cavity' },
    { id: 'mouth_lip_open', zIndex: 38, bounds: { x: 410, y: 270, w: 40, h: 24 }, w: 40, h: 24 },
    { id: 'mouth_pout', zIndex: 39, bounds: { x: 420, y: 272, w: 20, h: 20 }, w: 20, h: 20 },
    { id: 'mouth_closed', zIndex: 40, bounds: { x: 416, y: 275, w: 28, h: 8 }, w: 28, h: 8 },
  ];

  for (const s of partSpecs) {
    fs.writeFileSync(path.join(partsDir, `${s.id}.png`), makePng(s.w, s.h));
  }

  const rigPath = path.join(publicDir, 'model', 'rig.json');
  fs.writeFileSync(
    rigPath,
    JSON.stringify(
      {
        schema: 1,
        canvasWidth: 864,
        canvasHeight: 1152,
        parts: partSpecs.map((s) => ({
          id: s.id,
          name: s.id,
          zIndex: s.zIndex,
          pivot: [0.5, 0.25],
          src: `./model/parts/${s.id}.png`,
          bounds: s.bounds,
          visible: true,
          opacity: 1,
          ...(s.clipBy ? { clipBy: s.clipBy } : {}),
        })),
      },
      null,
      2
    )
  );

  return { root, publicDir, charsSrcDir, partsDir, rigPath };
}

test('model: staging store keeps replacements in memory, supports discard, and respects optional allowedIds', () => {
  const revoked = [];
  const store = createStagingStore({ onRevoke: (u) => revoked.push(u) });

  assert.equal(isMouthLayerId('mouth_pout'), true);
  assert.equal(isMouthLayerId('face_base'), false);
  assert.equal(isEyeLayerId('eye_R_iris'), true);
  assert.equal(isEyeLayerId('mouth_pout'), false);

  const restricted = createStagingStore({ allowedIds: MOUTH_LAYER_IDS });
  assert.throws(() => restricted.stage('face_base', { width: 10, height: 10, url: 'blob:1' }));

  store.stage('eye_R_iris', { width: 96, height: 96, url: 'blob:eye-1', bytes: new Uint8Array([3]) });
  assert.equal(store.has('eye_R_iris'), true);
  assert.equal(store.discard('eye_R_iris'), true);

  store.stage('mouth_pout', { width: 80, height: 80, url: 'blob:pout-1', bytes: new Uint8Array([1]) });
  assert.equal(store.count(), 1);
  assert.equal(store.has('mouth_pout'), true);

  // Replacing a staged entry revokes the previous blob URL
  store.stage('mouth_pout', { width: 80, height: 80, url: 'blob:pout-2', bytes: new Uint8Array([2]) });
  assert.deepEqual(revoked, ['blob:eye-1', 'blob:pout-1']);
  assert.equal(store.get('mouth_pout').url, 'blob:pout-2');

  // Invalid stage attempt throws and preserves existing staged entry
  assert.throws(() => store.stage('mouth_pout', { width: 5000, height: 80, url: 'blob:too-big' }));
  assert.equal(store.get('mouth_pout').url, 'blob:pout-2');

  // Discard restores Clean state and revokes blob URL
  assert.equal(store.discard('mouth_pout'), true);
  assert.equal(store.count(), 0);
  assert.deepEqual(revoked, ['blob:eye-1', 'blob:pout-1', 'blob:pout-2']);
});

test('model: aspect-ratio check computes effective scale and flags >2% mismatch', () => {
  const exact4x = checkAspectAndScale(80, 80, { w: 20, h: 20 });
  assert.equal(exact4x.scaleX, 4);
  assert.equal(exact4x.scaleY, 4);
  assert.equal(exact4x.aspectWarning, false);

  const stretched = checkAspectAndScale(100, 80, { w: 20, h: 20 });
  assert.equal(stretched.aspectWarning, true);
  assert.ok(stretched.aspectDelta > 0.02);
});

test('server: validatePngBuffer rejects non-PNG, truncated PNG, and bad-CRC PNG', () => {
  const valid = makePng(20, 20);
  assert.equal(hasPngSignature(valid), true);
  assert.equal(validatePngBuffer(valid).ok, true);

  // 1. Not a PNG
  const notPng = Buffer.from('not a png image at all');
  assert.equal(validatePngBuffer(notPng).ok, false);

  // 2. Valid 8-byte signature + IHDR start, but truncated stream
  const truncated = valid.subarray(0, 32);
  assert.equal(hasPngSignature(truncated), true);
  assert.equal(validatePngBuffer(truncated).ok, false);

  // 3. Valid length PNG with corrupted CRC byte in IHDR chunk (bytes 29..32)
  const badCrc = Buffer.from(valid);
  badCrc[30] ^= 0xff;
  assert.equal(hasPngSignature(badCrc), true);
  assert.equal(validatePngBuffer(badCrc).ok, false);
});

const DIR_SYMLINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function trySymlinkFile(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' && process.platform === 'win32') {
      return false;
    }
    throw err;
  }
}

test('server: isInsideDir blocks traversal, sibling prefix collisions, and symlink escapes', () => {
  const base = path.resolve(os.tmpdir(), 'viewer-base');
  assert.equal(isInsideDir(base, path.join(base, 'model', 'parts', 'mouth_pout.png')), true);
  assert.equal(isInsideDir(base, path.join(base, '..', 'viewer-base2', 'a.png')), false);
  assert.equal(isInsideDir(base, base), false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-symlink-'));
  try {
    const inside = path.join(root, 'public');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(inside, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const secretFile = path.join(outside, 'secret.png');
    fs.writeFileSync(secretFile, 'secret');

    const dirLink = path.join(inside, 'escape-dir');
    fs.symlinkSync(outside, dirLink, DIR_SYMLINK_TYPE);
    assert.equal(isInsideDir(inside, path.join(dirLink, 'future-backup.png')), false);

    const fileLink = path.join(inside, 'escape.png');
    if (trySymlinkFile(secretFile, fileLink)) {
      assert.equal(isInsideDir(inside, fileLink), false);
    }

    const danglingLink = path.join(inside, 'dangling.png');
    if (trySymlinkFile(path.join(outside, 'missing.png'), danglingLink)) {
      assert.equal(isInsideDir(inside, danglingLink), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('server: blocks symlink escapes on /assets and untrusted pack.id backup directory escapes', async () => {
  const fx = createFixtureWorkspace();
  let server = null;
  try {
    const outsideDir = path.join(fx.root, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const secretPath = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(secretPath, makePng(12, 12));
    fs.symlinkSync(outsideDir, path.join(fx.publicDir, 'model', 'parts', 'symlink_dir'), DIR_SYMLINK_TYPE);
    const hasFileSymlink = trySymlinkFile(
      secretPath,
      path.join(fx.publicDir, 'model', 'parts', 'symlink_escape.png')
    );

    // Add a pack whose pack.json declares a path-traversing id
    const evilPackDir = path.join(fx.charsSrcDir, 'evil');
    fs.mkdirSync(evilPackDir, { recursive: true });
    fs.writeFileSync(
      path.join(evilPackDir, 'pack.json'),
      JSON.stringify({
        schema: 1,
        id: '../../outside-escape',
        order: 1,
        assetBase: './model',
        rig: 'rig.json',
        i18n: { en: { name: 'Evil Pack' } },
      })
    );

    // Also add a symlinked/junctioned assets-src/demo directory escaping outside assets-src
    const assetsSrc = path.join(fx.root, 'assets-src');
    fs.mkdirSync(assetsSrc, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(assetsSrc, 'demo'), DIR_SYMLINK_TYPE);

    server = createTextureViewerServer({
      repoRoot: fx.root,
      publicDir: fx.publicDir,
      charsSrcDir: fx.charsSrcDir,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const symDirAsset = await fetch(`${base}/assets/model/parts/symlink_dir/secret.png`);
    assert.equal(symDirAsset.status, 404);
    if (hasFileSymlink) {
      const symAsset = await fetch(`${base}/assets/model/parts/symlink_escape.png`);
      assert.equal(symAsset.status, 404);
    }

    const png = makePng(20, 20);
    const traversalSave = await fetch(
      `${base}/api/save-part?char=${encodeURIComponent('../../outside-escape')}&part=mouth_pout`,
      { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png }
    );
    assert.equal(traversalSave.status, 400);
    assert.equal(fs.existsSync(path.join(fx.root, 'outside-escape')), false);

    const symlinkBackupSave = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    });
    assert.equal(symlinkBackupSave.status, 400);
    assert.equal(fs.existsSync(path.join(outsideDir, '.part-backups')), false);
  } finally {
    if (server?.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test('server: mouth-only scope, bad-PNG safety, hi-res save preserving rig.json bounds/order/clipBy, and CSRF guard', async () => {
  const fx = createFixtureWorkspace();
  const server = createTextureViewerServer({
    repoRoot: fx.root,
    publicDir: fx.publicDir,
    charsSrcDir: fx.charsSrcDir,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const packsRes = await fetch(`${base}/api/packs`);
    assert.equal(packsRes.status, 200);
    const packsData = await packsRes.json();
    if (!process.env.STUDIO_URL) {
      assert.equal(packsData.studioUrl, 'http://localhost:5179');
    }

    // AC1: /api/mouth returns strictly the 6 mouth layers in zIndex order
    const mouthRes = await fetch(`${base}/api/mouth?char=demo`);
    assert.equal(mouthRes.status, 200);
    const mouthData = await mouthRes.json();
    assert.deepEqual(
      mouthData.parts.map((p) => p.id),
      [...MOUTH_LAYER_IDS]
    );
    assert.equal(mouthData.parts.find((p) => p.id === 'mouth_teeth').clipBy, 'mouth_cavity');
    assert.equal(mouthData.parts.find((p) => p.id === 'mouth_tongue').clipBy, 'mouth_cavity');

    // Unknown part save is rejected (404)
    const unknownRes = await fetch(`${base}/api/save-part?char=demo&part=nonexistent_part`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: makePng(32, 40),
    });
    assert.equal(unknownRes.status, 404);

    // Eye & All-Parts scopes return deterministic zIndex order and eye sclera clipBy
    const eyesRes = await fetch(`${base}/api/parts?char=demo&scope=eyes`);
    assert.equal(eyesRes.status, 200);
    const eyesData = await eyesRes.json();
    assert.deepEqual(
      eyesData.parts.map((p) => p.id),
      ['eye_R_sclera', 'eye_R_iris', 'eye_R_lashes_upper']
    );
    assert.equal(eyesData.parts.find((p) => p.id === 'eye_R_iris').clipBy, 'eye_R_sclera');

    const allRes = await fetch(`${base}/api/parts?char=demo&scope=all`);
    assert.equal(allRes.status, 200);
    const allData = await allRes.json();
    assert.equal(allData.parts.length, 10);
    assert.equal(allData.parts[0].id, 'face_base');

    // AC4: bad PNGs (non-PNG, truncated, bad CRC) leave original file byte-identical and create no backup
    const poutPath = path.join(fx.partsDir, 'mouth_pout.png');
    const origPoutBytes = fs.readFileSync(poutPath);
    const origPoutHash = sha256(origPoutBytes);
    const origRigHash = sha256(fs.readFileSync(fx.rigPath));

    const valid20 = makePng(20, 20);
    const badCrc = Buffer.from(valid20);
    badCrc[30] ^= 0xff;
    const badPayloads = [
      Buffer.from('plain text masquerading as png'),
      valid20.subarray(0, 32),
      badCrc,
    ];

    for (const bad of badPayloads) {
      const res = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: bad,
      });
      assert.equal(res.status, 400);
      assert.equal(sha256(fs.readFileSync(poutPath)), origPoutHash);
    }
    const backupDir = path.join(fx.root, 'assets-src', 'demo', '.part-backups');
    assert.equal(fs.existsSync(backupDir), false);

    // AC5: saving a 4x hi-res replacement updates PNG, creates backup, and preserves rig.json bounds/order/clipBy
    const hiResPng = makePng(80, 80, [255, 120, 140, 255]);
    const hiResHash = sha256(hiResPng);
    const saveRes = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: hiResPng,
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.stats.width, 80);
    assert.equal(saveJson.stats.height, 80);
    assert.equal(sha256(fs.readFileSync(poutPath)), hiResHash);

    // Backup contains exact original bytes
    const backups = fs.readdirSync(backupDir);
    assert.equal(backups.length, 1);
    assert.equal(sha256(fs.readFileSync(path.join(backupDir, backups[0]))), origPoutHash);

    // rig.json is completely untouched; bounds, zIndex order, and clipBy are preserved
    assert.equal(sha256(fs.readFileSync(fx.rigPath)), origRigHash);
    const rigAfter = JSON.parse(fs.readFileSync(fx.rigPath, 'utf8'));
    const drawAfter = planMouthDraw(rigAfter);
    assert.deepEqual(
      filterMouthParts(rigAfter).map((p) => p.id),
      [...MOUTH_LAYER_IDS]
    );
    assert.deepEqual(drawAfter.find((p) => p.id === 'mouth_pout').bounds, { x: 420, y: 272, w: 20, h: 20 });
    assert.equal(drawAfter.find((p) => p.id === 'mouth_teeth').clipBy, 'mouth_cavity');

    // Saving a hi-res eye layer replacement preserves rig.json bounds, zIndex, and clipBy: eye_R_sclera
    const eyeIrisPath = path.join(fx.partsDir, 'eye_R_iris.png');
    const origEyeHash = sha256(fs.readFileSync(eyeIrisPath));
    const hiResEye = makePng(96, 96, [80, 120, 240, 255]);
    const eyeSaveRes = await fetch(`${base}/api/save-part?char=demo&part=eye_R_iris`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: hiResEye,
    });
    assert.equal(eyeSaveRes.status, 200);
    assert.equal(sha256(fs.readFileSync(eyeIrisPath)), sha256(hiResEye));
    assert.notEqual(sha256(fs.readFileSync(eyeIrisPath)), origEyeHash);
    assert.equal(sha256(fs.readFileSync(fx.rigPath)), origRigHash);
    const eyePlan = planPartsDraw(rigAfter, 'eyes');
    assert.deepEqual(filterPartsByScope(rigAfter, 'eyes').map((p) => p.id), [
      'eye_R_sclera',
      'eye_R_iris',
      'eye_R_lashes_upper',
    ]);
    assert.deepEqual(eyePlan.find((p) => p.id === 'eye_R_iris').bounds, { x: 360, y: 200, w: 24, h: 24 });
    assert.equal(eyePlan.find((p) => p.id === 'eye_R_iris').clipBy, 'eye_R_sclera');

    // Security: cross-origin POST blocked with 403
    const csrfRes = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'image/png' },
      body: hiResPng,
    });
    assert.equal(csrfRes.status, 403);

    // A mixed-format rig must remain viewable without overwriting WebP with PNG bytes.
    const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
    const webpPath = path.join(fx.partsDir, 'mouth_pout.webp');
    fs.writeFileSync(webpPath, webp);
    rigAfter.parts.find(p => p.id === 'mouth_pout').src = './model/parts/mouth_pout.webp';
    fs.writeFileSync(fx.rigPath, JSON.stringify(rigAfter));
    const mixed = await (await fetch(`${base}/api/mouth?char=demo`)).json();
    assert.equal(mixed.parts.find(p => p.id === 'mouth_pout').canSavePng, false);
    assert.equal(mixed.parts.find(p => p.id === 'mouth_teeth').canSavePng, true);
    const mixedAll = await (await fetch(`${base}/api/parts?char=demo&scope=all`)).json();
    assert.equal(mixedAll.parts.find(p => p.id === 'mouth_pout').canSavePng, false);
    assert.equal(mixedAll.parts.find(p => p.id === 'eye_R_iris').canSavePng, true);
    const preview = await fetch(`${base}/assets/model/parts/mouth_pout.webp`);
    assert.equal(preview.headers.get('content-type'), 'image/webp');
    const overwrite = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST', body: hiResPng,
    });
    assert.equal(overwrite.status, 415);
    assert.deepEqual(fs.readFileSync(webpPath), webp);

    // Security: asset path traversal blocked with 404
    const travRes = await fetch(`${base}/assets/..%2F..%2Fpackage.json`);
    assert.equal(travRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});
