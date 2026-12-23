import test from 'node:test';
import assert from 'node:assert/strict';
import { Deflate, deflateSync, zipSync } from 'fflate';
import {
  extractLocalZipEntries,
  LOCAL_PACK_LIMITS,
  LocalPackLimitError,
  normalizeEntryPath,
} from '../src/packages/localZipEntries.ts';
import {
  loadLocalCharacterFolder,
  loadLocalCharacterZip,
} from '../src/packages/localCharacterPack.ts';

const MiB = 1024 * 1024;
const utf8 = (s) => new TextEncoder().encode(s);

/** Deflates `mib` MiB of zeros without holding the uncompressed bytes in memory. */
function deflateZeros(mib) {
  const out = [];
  const d = new Deflate({ level: 9 }, (chunk) => out.push(chunk));
  const zeros = new Uint8Array(MiB);
  for (let i = 0; i < mib; i++) d.push(zeros, false);
  d.push(new Uint8Array(0), true);
  return new Uint8Array(Buffer.concat(out));
}

/** Builds a ZIP whose local and central headers both carry `declared` as the uncompressed size. */
function buildZip(entries) {
  const body = [];
  const central = [];
  let offset = 0;
  for (const { name, data, method = 8, declared } of entries) {
    const nameBytes = utf8(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, method, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, declared, true);
    local.setUint16(26, nameBytes.length, true);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(10, method, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, declared, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    body.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...body, ...central, new Uint8Array(end.buffer)]);
}

async function rejectsWithLimit(promise, kind) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof LocalPackLimitError, `expected LocalPackLimitError, got ${err}`);
    assert.equal(err.kind, kind);
    return true;
  });
}

const INVALID_DEFLATE = new Uint8Array([0xff, 0xff, 0xff, 0xff]);

test('normal archive yields its runtime files byte-exact and skips non-runtime entries', async () => {
  const rig = utf8('{"parts":[]}');
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const blob = new Blob([
    zipSync({
      'demo/pack.json': utf8('{"id":"demo"}'),
      'demo/rig.json': rig,
      'demo/parts/a.png': png,
      'demo/source.psd': new Uint8Array(4096),
      '__MACOSX/demo/._rig.json': new Uint8Array(8),
    }),
  ]);
  const entries = await extractLocalZipEntries(blob);
  assert.deepEqual(entries.map((e) => e.path).sort(), ['demo/pack.json', 'demo/parts/a.png', 'demo/rig.json']);
  assert.deepEqual(entries.find((e) => e.path === 'demo/rig.json').bytes, rig);
  assert.deepEqual(entries.find((e) => e.path === 'demo/parts/a.png').bytes, png);
});

test('entry declaring more than the per-file cap is skipped without being inflated', async () => {
  const pack = utf8('{"id":"demo"}');
  const declaredBig = buildZip([
    { name: 'demo/pack.json', data: pack, method: 0, declared: pack.length },
    { name: 'demo/parts/huge.png', data: INVALID_DEFLATE, declared: LOCAL_PACK_LIMITS.fileBytes + 1 },
  ]);
  const entries = await extractLocalZipEntries(declaredBig);
  assert.deepEqual(entries.map((e) => e.path), ['demo/pack.json']);

  const declaredSmall = buildZip([{ name: 'demo/parts/huge.png', data: INVALID_DEFLATE, declared: 16 }]);
  await assert.rejects(extractLocalZipEntries(declaredSmall), 'the same bytes fail once inflated');
});

test('forged small originalSize is caught by counting the bytes actually inflated', async () => {
  const blob = buildZip([{ name: 'demo/parts/bomb.png', data: deflateZeros(32), declared: 1024 }]);
  await assert.rejects(extractLocalZipEntries(blob), (err) => {
    assert.ok(err instanceof LocalPackLimitError);
    assert.equal(err.kind, 'fileBytes');
    assert.equal(err.path, 'demo/parts/bomb.png');
    return true;
  });
});

test('archive with more entries than the cap is rejected', async () => {
  const files = {};
  for (let i = 0; i <= LOCAL_PACK_LIMITS.entries; i++) files[`demo/notes/${i}.txt`] = new Uint8Array(0);
  await rejectsWithLimit(extractLocalZipEntries(new Blob([zipSync(files, { level: 0 })])), 'entries');
});

test('declared total over the cap is rejected', async () => {
  const tiny = deflateSync(new Uint8Array(8));
  const perFile = 22 * MiB;
  const count = Math.floor(LOCAL_PACK_LIMITS.totalBytes / perFile) + 1;
  const entries = Array.from({ length: count }, (_, i) => ({
    name: `demo/parts/${i}.png`,
    data: tiny,
    declared: perFile,
  }));
  await rejectsWithLimit(extractLocalZipEntries(buildZip(entries)), 'totalBytes');
});

test('actual inflated total over the cap is rejected even when every entry declares 1 KB', async () => {
  const perFileMiB = 20;
  const data = deflateZeros(perFileMiB);
  const count = Math.floor(LOCAL_PACK_LIMITS.totalBytes / (perFileMiB * MiB)) + 1;
  const entries = Array.from({ length: count }, (_, i) => ({ name: `demo/parts/${i}.png`, data, declared: 1024 }));
  await rejectsWithLimit(extractLocalZipEntries(buildZip(entries)), 'totalBytes');
});

test('archive larger than the compressed cap is rejected before it is read', async () => {
  const oversized = {
    name: 'huge.zip',
    size: LOCAL_PACK_LIMITS.archiveBytes + 1,
    stream() {
      throw new Error('must not be read');
    },
  };
  await rejectsWithLimit(extractLocalZipEntries(oversized), 'archiveBytes');
  await rejectsWithLimit(loadLocalCharacterZip(oversized), 'archiveBytes');
});

function fakeFile(path, size) {
  return {
    name: path.split('/').pop(),
    webkitRelativePath: path,
    size,
    arrayBuffer() {
      throw new Error('must not be read');
    },
  };
}

test('folder import applies the entry and total caps before reading any file', async () => {
  const many = Array.from({ length: LOCAL_PACK_LIMITS.entries + 1 }, (_, i) => fakeFile(`demo/parts/${i}.png`, 8));
  await rejectsWithLimit(loadLocalCharacterFolder(many), 'entries');

  const perFile = 22 * MiB;
  const heavy = Array.from({ length: Math.floor(LOCAL_PACK_LIMITS.totalBytes / perFile) + 1 }, (_, i) =>
    fakeFile(`demo/parts/${i}.png`, perFile)
  );
  await rejectsWithLimit(loadLocalCharacterFolder(heavy), 'totalBytes');
});

test('normalizeEntryPath rejects NUL and ASCII control characters', () => {
  assert.equal(normalizeEntryPath('demo/pack.json'), 'demo/pack.json');
  assert.equal(normalizeEntryPath('demo/parts/face_01.png'), 'demo/parts/face_01.png');
  assert.equal(normalizeEntryPath('././demo/pack.json'), 'demo/pack.json');
  assert.equal(normalizeEntryPath('C:/demo/pack.json'), null);
  assert.equal(normalizeEntryPath('D:\\demo\\pack.json'), null);
  assert.equal(normalizeEntryPath('./C:/demo/pack.json'), null);
  assert.equal(normalizeEntryPath('demo/pack\0.json'), null);
  assert.equal(normalizeEntryPath('demo/parts/a\n.png'), null);
  assert.equal(normalizeEntryPath('demo/parts/a\r.png'), null);
  assert.equal(normalizeEntryPath('demo/parts/\tface.png'), null);
  assert.equal(normalizeEntryPath('demo/parts/\x1fbody.png'), null);
  assert.equal(normalizeEntryPath('demo/parts/\x7fhair.png'), null);
});

test('actual streamed bytes are enforced even when source.size underreports', async () => {
  const payload = zipSync({ 'demo/pack.json': utf8('{"id":"demo"}') }, { level: 0 });
  const lyingBlob = {
    size: 16,
    stream() {
      return new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      });
    },
  };
  await rejectsWithLimit(
    extractLocalZipEntries(lyingBlob, { ...LOCAL_PACK_LIMITS, archiveBytes: 32 }),
    'archiveBytes'
  );
});

test('large skipped non-runtime entry is discarded without buffering into memory', async () => {
  const packData = utf8('{"id":"demo"}');
  const skippedName = utf8('demo/huge_source.psd');
  const skippedSize = 40 * MiB;
  const packName = utf8('demo/pack.json');

  const localSkipped = new DataView(new ArrayBuffer(30));
  localSkipped.setUint32(0, 0x04034b50, true);
  localSkipped.setUint16(4, 20, true);
  localSkipped.setUint16(8, 0, true);
  localSkipped.setUint32(18, skippedSize, true);
  localSkipped.setUint32(22, skippedSize, true);
  localSkipped.setUint16(26, skippedName.length, true);

  const localPack = new DataView(new ArrayBuffer(30));
  localPack.setUint32(0, 0x04034b50, true);
  localPack.setUint16(4, 20, true);
  localPack.setUint16(8, 0, true);
  localPack.setUint32(18, packData.length, true);
  localPack.setUint32(22, packData.length, true);
  localPack.setUint16(26, packName.length, true);

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 2, true);
  end.setUint16(10, 2, true);

  const chunk = new Uint8Array(MiB);
  let remaining = skippedSize;
  const streamSource = {
    size: 30 + skippedName.length + skippedSize + 30 + packName.length + packData.length + 22,
    stream() {
      let step = 0;
      return new ReadableStream({
        pull(controller) {
          if (step === 0) {
            controller.enqueue(new Uint8Array(localSkipped.buffer));
            controller.enqueue(skippedName);
            step = 1;
            return;
          }
          if (step === 1) {
            if (remaining > 0) {
              const send = Math.min(chunk.length, remaining);
              remaining -= send;
              controller.enqueue(send === chunk.length ? chunk : chunk.subarray(0, send));
              return;
            }
            step = 2;
          }
          controller.enqueue(new Uint8Array(localPack.buffer));
          controller.enqueue(packName);
          controller.enqueue(packData);
          controller.enqueue(new Uint8Array(end.buffer));
          controller.close();
        },
      });
    },
  };

  if (globalThis.gc) globalThis.gc();
  const before = process.memoryUsage().heapUsed;
  const entries = await extractLocalZipEntries(streamSource);
  const after = process.memoryUsage().heapUsed;

  assert.deepEqual(entries.map((e) => e.path), ['demo/pack.json']);
  assert.deepEqual(entries[0].bytes, packData);
  assert.ok(after - before < 16 * MiB, `expected skipped entry not to buffer in RAM, heap delta=${after - before}`);
});
