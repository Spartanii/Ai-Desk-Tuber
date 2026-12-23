import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseRigManifest } from 'banana-live2d-player';

test('parseRigManifest accepts a declarative grip and rejects malformed ones', () => {
  const part = (id, extra = {}) => ({
    id, name: id, nameZh: id, group: 'body', zIndex: 0, pivot: [10, 10], meshCols: 4, meshRows: 4,
    src: `./p/${id}.png`, bounds: { x: 0, y: 0, w: 50, h: 50 }, visible: true, opacity: 1, ...extra,
  });
  const rig = (arm) => ({
    schema: 2, modelName: 'm', version: '1', canvasWidth: 100, canvasHeight: 100,
    headPivot: [50, 30], neckPivot: [50, 40], eyeLCenter: [60, 20], eyeRCenter: [40, 20], mouthCenter: [50, 28],
    bust: false, parts: [part('skirt_pleated'), arm],
  });
  const ok = parseRigManifest(rig(part('arm_R', { grip: { part: 'skirt_pleated', at: [20, 40] } })), 'pack');
  assert.deepEqual(ok.parts.find((p) => p.id === 'arm_R').grip, { part: 'skirt_pleated', at: [20, 40] });
  const grip = { part: 'skirt_pleated', at: [20, 40] };
  for (const bad of [
    null, false, [], 'skirt_pleated', {}, { ...grip, at: [20] }, { ...grip, at: [20, 40, 60] },
    { ...grip, at: [Infinity, 10] }, { ...grip, at: [10, 10] }, { ...grip, part: 'arm_R' },
    { ...grip, part: 'missing' }, { ...grip, at: [20, 51] },
  ]) {
    assert.throws(() => parseRigManifest(rig(part('arm_R', { grip: bad })), 'pack'), /grip/i);
  }
  const arm = part('arm_R', { grip });
  const skirt = part('skirt_pleated');
  const parse = (...parts) => parseRigManifest({ ...rig(arm), parts }, 'pack');
  const bounds = { x: 0, y: 0, w: 10, h: 50 };
  assert.throws(() => parse({ ...arm, bounds }, skirt), /outside "arm_R"/);
  assert.throws(() => parse(arm, { ...skirt, bounds }), /outside "skirt_pleated"/);
  assert.throws(() => parse(arm, skirt, skirt), /one unique target/);
  assert.equal(parse(arm, { ...skirt, grip: { ...grip, part: 'body' } }, part('body')).parts.length, 3);
  assert.throws(() => parse(arm, { ...skirt, grip: { ...grip, part: 'arm_R' } }), /Invalid grip cycle/);
  assert.deepEqual(parse(arm, skirt).parts[0].grip, grip);
  assert.equal(parse(part('arm_R'), skirt).parts[0].grip, undefined);
  assert.notEqual(parse(arm, skirt).contentHash, parse(part('arm_R'), skirt).contentHash);
});

test('packaged grip points lie on both the gripping and target meshes', async (t) => {
  const root = new URL('../public/characters/', import.meta.url);
  for (const path of globSync('*/rig.json', { cwd: fileURLToPath(root) })) {
    const raw = JSON.parse(readFileSync(new URL(path, root), 'utf8'));
    if (!raw.parts.some(part => part.grip !== undefined)) continue;
    await t.test(path, () => parseRigManifest(raw, path));
  }
});
