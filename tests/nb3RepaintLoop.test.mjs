import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { buildReviewSchema, REVIEW_SCHEMA } from '../scripts/qa/review-schema.mjs';
import { buildReviewPrompt, loadRigPartIds, parseReviewArgs } from '../scripts/qa/review-motion.mjs';
import {
  computePackHash,
  isPackRegisteredInDist,
  resolvePackAssetPaths,
  syncPackToDist,
} from '../scripts/qa/capture-motion.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';

const REVIEW_MOTION_SCRIPT = fileURLToPath(new URL('../scripts/qa/review-motion.mjs', import.meta.url));

function makeSolidPng(width, height, rgba, mutate = null) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      png.data[idx] = rgba[0];
      png.data[idx + 1] = rgba[1];
      png.data[idx + 2] = rgba[2];
      png.data[idx + 3] = rgba[3];
    }
  }
  if (mutate) mutate(png);
  return PNG.sync.write(png);
}

test('review-schema supports art_defect, remedy, repaint_prompt, and dynamic part_ids enum', () => {
  const defaultIssue = REVIEW_SCHEMA.properties.issues.items;
  assert.ok(defaultIssue.properties.kind.enum.includes('art_defect'));
  assert.deepEqual(defaultIssue.properties.remedy.enum, ['repaint', 'rig', 'none']);
  assert.deepEqual(defaultIssue.properties.repaint_prompt.type, ['string', 'null']);
  assert.deepEqual(defaultIssue.properties.part_ids, { type: 'array', items: { type: 'string' } });
  for (const field of ['part_ids', 'remedy', 'repaint_prompt']) {
    assert.ok(defaultIssue.required.includes(field), `required should include ${field}`);
  }

  const scoped = buildReviewSchema(['face_base', 'back_hair', 'face_base', '', 'eye_L_sclera']);
  assert.deepEqual(scoped.properties.issues.items.properties.part_ids, {
    type: 'array',
    items: { type: 'string', enum: ['face_base', 'back_hair', 'eye_L_sclera'] },
  });

  const emptyScoped = buildReviewSchema([]);
  assert.deepEqual(emptyScoped.properties.issues.items.properties.part_ids, {
    type: 'array',
    items: { type: 'string' },
  });
});

test('review-motion helpers load rig part IDs and wire --master into prompt cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nb3-review-helpers-'));
  try {
    const clip = join(dir, 'idle.mp4');
    const master = join(dir, 'master.png');
    const rigPath = join(dir, 'rig.json');
    writeFileSync(clip, Buffer.from('fake-mp4'));
    writeFileSync(master, makeSolidPng(8, 8, [200, 180, 220, 255]));
    writeFileSync(
      rigPath,
      JSON.stringify({
        schema: 2,
        canvasWidth: 64,
        canvasHeight: 64,
        parts: [
          { id: 'back_hair', src: 'parts/back_hair.png' },
          { id: 'face_base', src: 'parts/face_base.png' },
        ],
      })
    );

    const parsed = parseReviewArgs(['--clip', clip, '--master', master, '--rig', rigPath, '--dry-run']);
    assert.equal(parsed.clip, clip);
    assert.equal(parsed.master, master);
    assert.equal(parsed.rig, rigPath);
    assert.equal(parsed.dry, true);

    const parsedWithoutMaster = parseReviewArgs(['--clip', clip]);
    assert.equal(parsedWithoutMaster.master, null);
    assert.equal(parsedWithoutMaster.rig, null);

    assert.throws(
      () => parseReviewArgs(['--clip', clip, '--master', join(dir, 'missing.png')]),
      /master reference image not found/
    );

    assert.deepEqual(loadRigPartIds({ rigPath }), ['back_hair', 'face_base']);
    assert.deepEqual(loadRigPartIds({ rigPath: dir }), ['back_hair', 'face_base']);
    assert.equal(loadRigPartIds({ rigPath: join(dir, 'nope.json') }), null);

    const promptWithMaster = buildReviewPrompt({
      clip,
      master,
      meta: { pack: 'demo', packHash: 'abcdef0123456789', durationSec: 2, size: '720x960' },
      scenario: 'idle',
      fps: 60,
    });
    assert.match(promptWithMaster, /Master Reference Sheet:/);
    assert.match(promptWithMaster, /art_defect/);
    assert.match(promptWithMaster, /repaint_prompt/);
    assert.match(promptWithMaster, /packHash abcdef012345/);

    const promptWithoutMaster = buildReviewPrompt({
      clip,
      meta: { pack: 'demo', durationSec: 2, size: '720x960' },
      scenario: 'idle',
      fps: 60,
    });
    assert.doesNotMatch(promptWithoutMaster, /Master Reference Sheet:/);
    assert.match(promptWithoutMaster, /"remedy"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-motion --dry-run --master copies master into bundle and constrains schema.json part_ids', (t) => {
  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;
  if (!hasFfmpeg) {
    t.skip('ffmpeg not installed');
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), 'nb3-review-dryrun-'));
  try {
    const clip = join(dir, 'idle.mp4');
    const meta = join(dir, 'idle.json');
    const master = join(dir, 'master.png');
    const rigPath = join(dir, 'rig.json');
    const outDir = join(dir, 'bundle');

    const mkVid = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=gray:s=64x64:d=0.1:r=10',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        clip,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(mkVid.status, 0, mkVid.stderr);

    writeFileSync(meta, JSON.stringify({ head: 'testsha', pack: 'demo', packHash: '1234567890abcdef', fps: 10, size: '64x64', durationSec: 0.1 }));
    writeFileSync(master, makeSolidPng(16, 16, [120, 140, 220, 255]));
    writeFileSync(
      rigPath,
      JSON.stringify({
        schema: 2,
        canvasWidth: 64,
        canvasHeight: 64,
        parts: [
          { id: 'back_hair', src: 'parts/back_hair.png' },
          { id: 'mouth_cavity', src: 'parts/mouth_cavity.png' },
        ],
      })
    );

    const run = spawnSync(
      process.execPath,
      [REVIEW_MOTION_SCRIPT, '--clip', clip, '--master', master, '--rig', rigPath, '--out', outDir, '--video-only', '--dry-run'],
      { encoding: 'utf8' }
    );
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.ok(report.master && existsSync(report.master), 'master should be copied into review bundle');
    assert.equal(report.partIdsCount, 2);

    const schema = JSON.parse(readFileSync(join(report.dir, 'schema.json'), 'utf8'));
    assert.deepEqual(schema.properties.issues.items.properties.part_ids.items.enum, ['back_hair', 'mouth_cavity']);
    const promptTxt = readFileSync(join(report.dir, 'prompt.txt'), 'utf8');
    assert.ok(promptTxt.includes(report.master));
    assert.match(promptTxt, /art_defect/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capture-motion syncPackToDist updates dist/ on part change and changes packHash deterministically', () => {
  const repo = mkdtempSync(join(tmpdir(), 'nb3-capture-sync-'));
  try {
    // Minimal repo layout with langcore (public/model) and demo (public/characters/demo)
    mkdirSync(join(repo, 'public', 'model', 'parts'), { recursive: true });
    mkdirSync(join(repo, 'public', 'characters', 'demo', 'parts'), { recursive: true });
    mkdirSync(join(repo, 'src', 'characters', 'langcore'), { recursive: true });
    mkdirSync(join(repo, 'src', 'characters', 'demo'), { recursive: true });
    mkdirSync(join(repo, 'dist', 'assets'), { recursive: true });
    mkdirSync(join(repo, 'dist', 'model', 'parts'), { recursive: true });
    mkdirSync(join(repo, 'dist', 'characters', 'demo', 'parts'), { recursive: true });

    writeFileSync(join(repo, 'dist', 'index.html'), '<!doctype html>');
    writeFileSync(
      join(repo, 'dist', 'assets', 'index-123.js'),
      'const p=[{id:"demo",assetBase:"./characters/demo"},{id:"seria",assetBase:"./characters/seria"}];'
    );
    writeFileSync(join(repo, 'src', 'characters', 'langcore', 'pack.json'), JSON.stringify({ id: 'langcore', assetBase: './model', rig: 'rig.json' }));
    writeFileSync(join(repo, 'src', 'characters', 'demo', 'pack.json'), JSON.stringify({ id: 'demo', assetBase: './characters/demo', rig: 'rig.json' }));

    const faceV1 = makeSolidPng(8, 8, [250, 220, 200, 255]);
    const faceV2 = makeSolidPng(8, 8, [240, 200, 180, 255]);
    const hair = makeSolidPng(8, 8, [60, 70, 120, 255]);

    const demoRig = {
      schema: 2,
      canvasWidth: 64,
      canvasHeight: 64,
      parts: [
        { id: 'back_hair', src: './characters/demo/parts/back_hair.png' },
        { id: 'face_base', src: './characters/demo/parts/face_base.png' },
      ],
    };
    const modelRig = {
      schema: 2,
      canvasWidth: 64,
      canvasHeight: 64,
      parts: [{ id: 'face_base', src: './model/parts/face_base.png' }],
    };

    writeFileSync(join(repo, 'public', 'characters', 'demo', 'rig.json'), JSON.stringify(demoRig));
    writeFileSync(join(repo, 'public', 'characters', 'demo', 'parts', 'back_hair.png'), hair);
    writeFileSync(join(repo, 'public', 'characters', 'demo', 'parts', 'face_base.png'), faceV1);
    writeFileSync(join(repo, 'dist', 'characters', 'demo', 'parts', 'face_base.png'), Buffer.from('stale-bytes'));
    writeFileSync(join(repo, 'dist', 'characters', 'demo', 'parts', 'stale_orphan.png'), Buffer.from('orphan'));

    writeFileSync(join(repo, 'public', 'model', 'rig.json'), JSON.stringify(modelRig));
    writeFileSync(join(repo, 'public', 'model', 'parts', 'face_base.png'), faceV1);
    writeFileSync(join(repo, 'dist', 'model', 'parts', 'face_base.png'), Buffer.from('stale-model'));

    // Pack path resolution & dist registration checks
    assert.equal(resolvePackAssetPaths(repo, undefined).relAssetDir, 'model');
    assert.equal(resolvePackAssetPaths(repo, 'langcore').relAssetDir, 'model');
    assert.equal(resolvePackAssetPaths(repo, 'demo').relAssetDir, 'characters/demo');
    assert.equal(isPackRegisteredInDist(repo, 'langcore'), true);
    assert.equal(isPackRegisteredInDist(repo, 'demo'), true);
    assert.equal(isPackRegisteredInDist(repo, 'seria'), true);
    assert.equal(isPackRegisteredInDist(repo, 'seri'), false);
    assert.equal(isPackRegisteredInDist(repo, 'brand-new-pack'), false);

    // Sync demo pack -> dist updated, orphan removed, deterministic hash
    const first = syncPackToDist(repo, 'demo');
    assert.match(first.packHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(readFileSync(join(repo, 'dist', 'characters', 'demo', 'parts', 'face_base.png')), faceV1);
    assert.equal(existsSync(join(repo, 'dist', 'characters', 'demo', 'parts', 'stale_orphan.png')), false);

    const repeat = syncPackToDist(repo, 'demo');
    assert.equal(repeat.packHash, first.packHash);
    assert.equal(
      computePackHash(join(repo, 'dist', 'characters', 'demo'), { rootDir: join(repo, 'dist') }),
      first.packHash
    );

    // Swap a part PNG -> dist reflects new bytes and packHash changes
    writeFileSync(join(repo, 'public', 'characters', 'demo', 'parts', 'face_base.png'), faceV2);
    const updated = syncPackToDist(repo, 'demo');
    assert.deepEqual(readFileSync(join(repo, 'dist', 'characters', 'demo', 'parts', 'face_base.png')), faceV2);
    assert.notEqual(updated.packHash, first.packHash);

    // Default langcore pack syncs public/model -> dist/model
    const modelSync = syncPackToDist(repo, undefined);
    assert.match(modelSync.packHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(readFileSync(join(repo, 'dist', 'model', 'parts', 'face_base.png')), faceV1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('audit-layers remediation for sclera pinholes and duplicate overlaps points to NB3 --part, not code painting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nb3-audit-remediation-'));
  try {
    mkdirSync(join(dir, 'parts'), { recursive: true });

    // Sclera with an enclosed transparent pinhole at center
    const scleraBuf = makeSolidPng(24, 16, [245, 245, 250, 255], (png) => {
      for (let y = 6; y < 10; y++) {
        for (let x = 10; x < 14; x++) {
          const i = (y * png.width + x) * 4;
          png.data[i + 3] = 0;
        }
      }
    });

    // Two overlapping textured parts with identical pixels to trigger DUPLICATE_OVERLAP_PAIR
    const texturedBuf = makeSolidPng(40, 40, [0, 0, 0, 255], (png) => {
      for (let y = 0; y < png.height; y++) {
        for (let x = 0; x < png.width; x++) {
          const i = (y * png.width + x) * 4;
          png.data[i] = (x * 6) & 255;
          png.data[i + 1] = (y * 6) & 255;
          png.data[i + 2] = ((x + y) * 3) & 255;
          png.data[i + 3] = 255;
        }
      }
    });

    writeFileSync(join(dir, 'parts', 'eye_L_sclera.png'), scleraBuf);
    writeFileSync(join(dir, 'parts', 'skirt_pleated.png'), texturedBuf);
    writeFileSync(join(dir, 'parts', 'jacket_torso.png'), texturedBuf);

    writeFileSync(
      join(dir, 'rig.json'),
      JSON.stringify({
        schema: 2,
        canvasWidth: 100,
        canvasHeight: 100,
        parts: [
          {
            id: 'skirt_pleated',
            group: 'body',
            src: 'parts/skirt_pleated.png',
            zIndex: 6,
            bounds: { x: 20, y: 20, w: 40, h: 40 },
          },
          {
            id: 'jacket_torso',
            group: 'body',
            src: 'parts/jacket_torso.png',
            zIndex: 7,
            bounds: { x: 20, y: 20, w: 40, h: 40 },
          },
          {
            id: 'eye_L_sclera',
            group: 'face',
            src: 'parts/eye_L_sclera.png',
            zIndex: 18,
            bounds: { x: 40, y: 20, w: 24, h: 16 },
          },
        ],
      })
    );

    const report = auditRigDirectory(dir);
    const pinhole = report.warnings.find((f) => f.code === 'SCLERA_PINHOLE');
    const dup = report.warnings.find((f) => f.code === 'DUPLICATE_OVERLAP_PAIR');

    assert.ok(pinhole, 'expected SCLERA_PINHOLE finding');
    assert.match(pinhole.remediation, /scripts\/nb3-batch-split\/batch_split\.py/);
    assert.match(pinhole.remediation, /--part eye_L_sclera/);
    assert.match(pinhole.remediation, /--prompt/);
    assert.doesNotMatch(pinhole.remediation, /fill.*sclera color|inpaint/i);

    assert.ok(dup, 'expected DUPLICATE_OVERLAP_PAIR finding');
    assert.match(dup.remediation, /scripts\/nb3-batch-split\/batch_split\.py/);
    assert.match(dup.remediation, /--part skirt_pleated/);
    assert.match(dup.remediation, /--prompt/);
    assert.doesNotMatch(dup.remediation, /inpaint|fill.*color/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
