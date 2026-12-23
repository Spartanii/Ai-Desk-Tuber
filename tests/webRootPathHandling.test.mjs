import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluatePerfBudget } from '../scripts/check-perf-budget.mjs';
import { resolvePartFile } from '../scripts/packPaths.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';
import { resolvePartDownloadHref } from '../src/utils/optimizedPartSrc.ts';
import { DEFAULT_PERF_BUDGET_CONFIG } from '../scripts/perf-budget-config.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePngHeader(width, height, extraBytes = 0) {
  const buf = Buffer.alloc(24 + extraBytes);
  PNG_SIG.copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeWebpHeader() {
  const buf = Buffer.alloc(16);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(8, 4);
  buf.write('WEBP', 8, 4, 'ascii');
  buf.write('VP8 ', 12, 4, 'ascii');
  return buf;
}

function withTempFixture(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-webroot-paths-'));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeFile(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

function addPack(rootDir, id, { assetBase = `./characters/${id}`, parts = [] } = {}) {
  writeFile(
    rootDir,
    `src/characters/${id}/pack.json`,
    JSON.stringify({ id, assetBase, license: 'MIT' }, null, 2)
  );

  const baseRel = assetBase.replace(/^\.\//, '').replace(/\/+$/, '');
  const rigParts = [];
  for (const part of parts) {
    const src = part.src ?? `./${baseRel}/parts/${part.name}`;
    rigParts.push({ id: part.id ?? part.name, src });
    if (part.missing) continue;
    const publicRel = `public/${src.replace(/^\.\//, '')}`;
    if (part.rawBuffer) {
      writeFile(rootDir, publicRel, part.rawBuffer);
    } else if (src.endsWith('.webp')) {
      writeFile(rootDir, publicRel, makeWebpHeader());
    } else {
      writeFile(rootDir, publicRel, makePngHeader(part.width ?? 256, part.height ?? 256));
    }
  }

  writeFile(
    rootDir,
    `public/${baseRel}/rig.json`,
    JSON.stringify({ schema: 2, parts: rigParts }, null, 2)
  );
}

function evaluate(rootDir) {
  return evaluatePerfBudget(rootDir, {
    ...DEFAULT_PERF_BUDGET_CONFIG,
    PACK_BASELINES: {},
  });
}

test('root-relative /assetBase and /part src are valid web paths, not OUTSIDE_PUBLIC', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'demo', {
      assetBase: '/characters/demo',
      parts: [{ name: 'face_base.png', src: '/characters/demo/parts/face_base.png' }],
    });

    const result = evaluate(rootDir);
    assert.equal(
      result.errors.some((e) => e.code === 'RIG_PATH_OUTSIDE_PUBLIC'),
      false,
      `unexpected RIG_PATH_OUTSIDE_PUBLIC: ${JSON.stringify(result.errors)}`
    );
    assert.equal(
      result.errors.some((e) => e.code === 'PART_PATH_OUTSIDE_PUBLIC'),
      false,
      `unexpected PART_PATH_OUTSIDE_PUBLIC: ${JSON.stringify(result.errors)}`
    );
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
  });
});

test('.. traversal still rejected after leading-slash normalization', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'demo', {
      assetBase: '/characters/demo',
      parts: [{ name: 'face.png', src: '/characters/../secrets/face.png' }],
    });

    const result = evaluate(rootDir);
    assert.equal(
      result.errors.some((e) => e.code === 'PART_PATH_OUTSIDE_PUBLIC'),
      true,
      'traversal outside public/ must still be rejected'
    );
    assert.equal(result.ok, false);
  });
});

test('resolvePartDownloadHref restores .png for space and non-ASCII hashed names', () => {
  // optimize-dist.mjs emits ./assets/opt/<rel>.<sha8>.webp verbatim from dist
  // paths, so any segment character the filesystem allowed can appear here.
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/hair%20front.12345678.webp'),
    './model/parts/hair%20front.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/hair front.12345678.webp'),
    './model/parts/hair front.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/髮前.12345678.webp'),
    './model/parts/髮前.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/demo/parts/café+wing.00ff11aa.webp'),
    './characters/demo/parts/café+wing.png'
  );
});

test('resolvePartDownloadHref still refuses traversal, dot, and empty segments in wide charset', () => {
  const untouched = [
    './assets/opt/../etc/passwd.12345678.webp',
    './assets/opt/model/../etc/passwd.12345678.webp',
    './assets/opt/./model/face.12345678.webp',
    './assets/opt//evil.com/x.12345678.webp',
    './assets/opt/model//face.12345678.webp',
    './assets/opt/..12345678.webp',
    './assets/opt/...12345678.webp',
  ];
  for (const url of untouched) {
    assert.equal(resolvePartDownloadHref(url), url, `Must not rewrite "${url}"`);
  }
});

test('resolvePartFile and auditRigDirectory enforce /parts/ segment boundary and reject scheme/control/absolute bypasses', () => {
  withTempFixture((rootDir) => {
    const pkgDir = path.join(rootDir, 'pkg');
    const rigFile = path.join(pkgDir, 'rig.json');
    writeFile(rootDir, 'pkg/parts/a.png', makePngHeader(16, 16));
    writeFile(rootDir, 'pkg/my_parts/a.png', makePngHeader(16, 16));

    assert.equal(
      resolvePartFile({ rigFile, src: 'my_parts/a.png' }).filePath,
      path.join(pkgDir, 'my_parts', 'a.png')
    );
    assert.equal(
      resolvePartFile({ rigFile, src: './characters/demo/parts/a.png' }).filePath,
      path.join(pkgDir, 'parts', 'a.png')
    );
    for (const bad of ['/abs/parts/a.png', './/parts/a.png', 'file:///parts/a.png', 'a\\parts/a.png', 'a\u0000/parts/a.png']) {
      assert.equal(resolvePartFile({ rigFile, src: bad }).kind, 'unsafe', `resolvePartFile must reject "${bad}"`);
    }

    writeFile(
      rootDir,
      'pkg/rig.json',
      JSON.stringify({
        schema: 2,
        canvasWidth: 64,
        canvasHeight: 64,
        parts: [
          { id: 'bad_scheme', group: 'body', src: 'file:///parts/a.png', bounds: { x: 0, y: 0, w: 16, h: 16 } },
          { id: 'bad_ctrl', group: 'body', src: 'a\u0000/parts/a.png', bounds: { x: 0, y: 0, w: 16, h: 16 } },
          { id: 'bad_dot_abs', group: 'body', src: './/parts/a.png', bounds: { x: 0, y: 0, w: 16, h: 16 } },
        ],
      })
    );
    const report = auditRigDirectory(pkgDir);
    const unsafeIds = report.errors.filter((e) => e.code === 'INVALID_PART_SRC').map((e) => e.partId).sort();
    assert.deepEqual(unsafeIds, ['bad_ctrl', 'bad_dot_abs', 'bad_scheme']);
  });
});
