import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import {
  loadLocalCharacterZip,
  parseLocalCharacterFiles,
  resolveLocalRigAssets,
} from '../src/packages/localCharacterPack.ts';
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';

function utf8(obj) {
  return new TextEncoder().encode(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

function makeMinimalPackJson(id, name = 'Test Wolf') {
  return {
    schema: 1,
    id,
    order: 90,
    accent: '#0284C7',
    assetBase: `./characters/${id}`,
    rigFile: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.2, offsetY: 11 }, lashBend: true, mouthLine: true },
    props: [],
    license: 'Private Client License',
    i18n: {
      'zh-CN': {
        name,
        studioTitle: `${name} Studio`,
        tagline: '测试角色',
        description: '本地私有角色包测试',
        featureHint: '零上传本地渲染',
        keywords: `${id} test`,
      },
      en: {
        name,
        studioTitle: `${name} Studio`,
        tagline: 'Test Character',
        description: 'Local private pack test',
        featureHint: 'Zero-upload local render',
        keywords: `${id} test`,
      },
    },
  };
}

function makeMinimalRigJson(id) {
  return {
    schema: 2,
    modelName: id,
    canvasWidth: 1200,
    canvasHeight: 1600,
    headPivot: [600, 620],
    neckPivot: [600, 740],
    eyeLCenter: [660, 450],
    eyeRCenter: [520, 450],
    mouthCenter: [590, 580],
    parts: [
      {
        id: 'tail_base',
        name: 'Tail',
        nameZh: '尾巴',
        group: 'body',
        zIndex: 0,
        pivot: [585, 965],
        meshCols: 16,
        meshRows: 12,
        src: `./characters/${id}/parts/tail_base.png`,
        bounds: { x: 160, y: 780, w: 880, h: 420 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'hair_bangs_crown',
        name: 'Crown Fur',
        nameZh: '顶发',
        group: 'hair',
        zIndex: 1,
        pivot: [600, 320],
        meshCols: 8,
        meshRows: 8,
        src: `./characters/${id}/parts/hair_bangs_crown.png`,
        bounds: { x: 460, y: 180, w: 280, h: 200 },
        visible: true,
        opacity: 1,
      },
    ],
  };
}

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('parseLocalCharacterFiles parses nested delivery archive, skips PSD, and loads with zero HTTP fetch', async () => {
  const allocated = [];
  const revoked = [];
  let seq = 1;

  const packs = parseLocalCharacterFiles(
    [
      { path: 'delivery-v2/full_100_layers.psd', bytes: new Uint8Array(64) },
      { path: '__MACOSX/delivery-v2/._pack.json', bytes: new Uint8Array(16) },
      { path: 'delivery-v2/characters/custom_wolf/pack.json', bytes: utf8(makeMinimalPackJson('custom_wolf')) },
      { path: 'delivery-v2/characters/custom_wolf/rig.json', bytes: utf8(makeMinimalRigJson('custom_wolf')) },
      { path: 'delivery-v2/characters/custom_wolf/avatar.png', bytes: FAKE_PNG },
      { path: 'delivery-v2/characters/custom_wolf/parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'delivery-v2/characters/custom_wolf/parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:test',
      label: 'delivery-v2.zip',
      createObjectUrl: (_bytes, mime) => {
        const u = `blob:test/${seq++}?type=${mime}`;
        allocated.push(u);
        return u;
      },
      revokeObjectUrl: (u) => revoked.push(u),
    }
  );

  assert.equal(packs.length, 1);
  const pack = packs[0];
  assert.equal(pack.id, 'custom_wolf');
  assert.equal(pack.avatar.candidates.length, 1);
  assert.ok(pack.localSource);

  let uploadedManifest = null;
  const loaded = await loadCharacterRigWithFallback({
    pack,
    fetchImpl: async () => {
      throw new Error('fetchImpl must NEVER be called for local packs');
    },
    loadIntoRenderer: async (manifest) => {
      uploadedManifest = manifest;
    },
  });

  assert.ok(loaded);
  assert.ok(uploadedManifest);
  assert.equal(uploadedManifest.parts.length, 2);
  assert.equal(uploadedManifest.parts[0].src.startsWith('blob:test/'), true);
  assert.equal(uploadedManifest.parts[1].src.startsWith('blob:test/'), true);

  pack.localSource.revoke();
  assert.equal(revoked.length, allocated.length);
});

test('parseLocalCharacterFiles revokes all blob URLs on invalid rig and disambiguates colliding IDs', () => {
  const allocated = [];
  const revoked = [];
  let seq = 1;

  assert.throws(
    () =>
      parseLocalCharacterFiles(
        [
          { path: 'pack.json', bytes: utf8(makeMinimalPackJson('broken_char')) },
          { path: 'rig.json', bytes: utf8(makeMinimalRigJson('broken_char')) },
          { path: 'parts/tail_base.png', bytes: FAKE_PNG },
          // Missing hair_bangs_crown.png must fail eagerly and revoke tail_base blob!
        ],
        {
          sourceId: 'zip:broken',
          label: 'broken.zip',
          createObjectUrl: () => {
            const u = `blob:broken/${seq++}`;
            allocated.push(u);
            return u;
          },
          revokeObjectUrl: (u) => revoked.push(u),
        }
      ),
    /Missing local part texture/
  );
  assert.equal(allocated.length, 1);
  assert.deepEqual(revoked, allocated);

  // Reserved ID collision automatically prefixes `local:`
  const packs = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('langcore')) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('langcore')) },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:collide',
      label: 'collide.zip',
      reservedIds: new Set(['langcore']),
      createObjectUrl: () => `blob:collide/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(packs[0].id, 'local:langcore');
});

test('loadLocalCharacterZip unzips real ZIP buffer skipping oversized PSD files', async () => {
  const zipBytes = zipSync({
    'client-delivery/huge_layered.psd': new Uint8Array(1024),
    'client-delivery/characters/demo_fox/pack.json': utf8(makeMinimalPackJson('demo_fox', 'Demo Fox')),
    'client-delivery/characters/demo_fox/rig.json': utf8(makeMinimalRigJson('demo_fox')),
    'client-delivery/characters/demo_fox/avatar.png': FAKE_PNG,
    'client-delivery/characters/demo_fox/parts/tail_base.png': FAKE_PNG,
    'client-delivery/characters/demo_fox/parts/hair_bangs_crown.png': FAKE_PNG,
  });

  const blob = new Blob([zipBytes], { type: 'application/zip' });
  Object.defineProperty(blob, 'name', { value: 'client-delivery.zip' });
  const packs = await loadLocalCharacterZip(blob);
  try {
    assert.equal(packs.length, 1);
    assert.equal(packs[0].id, 'demo_fox');
    assert.equal(packs[0].localSource.label, 'client-delivery.zip');
  } finally {
    packs.forEach((p) => p.localSource?.revoke());
  }
});

test('parseLocalCharacterFiles supports standard pack.json "rig" field with precedence over "rigFile"', () => {
  let seq = 1;
  const studioPack = makeMinimalPackJson('studio_cat', 'Studio Cat');
  delete studioPack.rigFile;
  studioPack.rig = 'custom-rig.json';

  const studioPacks = parseLocalCharacterFiles(
    [
      { path: 'studio_cat/pack.json', bytes: utf8(studioPack) },
      { path: 'studio_cat/custom-rig.json', bytes: utf8(makeMinimalRigJson('studio_cat')) },
      { path: 'studio_cat/parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'studio_cat/parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:studio',
      label: 'studio.zip',
      createObjectUrl: () => `blob:studio/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(studioPacks.length, 1);
  assert.equal(studioPacks[0].id, 'studio_cat');

  const bothPack = makeMinimalPackJson('both_cat', 'Both Cat');
  bothPack.rig = 'preferred-rig.json';
  bothPack.rigFile = 'missing-rig.json';

  const bothPacks = parseLocalCharacterFiles(
    [
      { path: 'both_cat/pack.json', bytes: utf8(bothPack) },
      { path: 'both_cat/preferred-rig.json', bytes: utf8(makeMinimalRigJson('both_cat')) },
      { path: 'both_cat/parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'both_cat/parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:both',
      label: 'both.zip',
      createObjectUrl: () => `blob:both/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(bothPacks.length, 1);
  assert.equal(bothPacks[0].id, 'both_cat');
});

test('loadLocalCharacterZip rejects and terminates worker on worker.onmessageerror', async () => {
  const OriginalWorker = globalThis.Worker;
  let terminated = false;

  class MockMessageErrorWorker {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    postMessage() {
      queueMicrotask(() => {
        this.onmessageerror?.(new MessageEvent('messageerror'));
      });
    }
    terminate() {
      terminated = true;
    }
  }

  globalThis.Worker = MockMessageErrorWorker;
  try {
    const blob = new Blob([new Uint8Array([0x50, 0x4b, 0x05, 0x06])], { type: 'application/zip' });
    Object.defineProperty(blob, 'name', { value: 'corrupt-reply.zip' });
    const result = Promise.race([
      loadLocalCharacterZip(blob),
      new Promise((_, reject) => setTimeout(() => reject(new Error('worker.onmessageerror hung')), 200)),
    ]);
    await assert.rejects(result, /Failed to decode local character ZIP worker response/);
    assert.equal(terminated, true);
  } finally {
    if (OriginalWorker === undefined) {
      delete globalThis.Worker;
    } else {
      globalThis.Worker = OriginalWorker;
    }
  }
});

test('parseLocalCharacterFiles rejects scheme/control/absolute prefix bypasses and preserves my_parts/ segments', () => {
  for (const badSrc of [
    'https://evil.example/parts/tail_base.png',
    '/abs/parts/tail_base.png',
    './/parts/tail_base.png',
    'a\\parts/tail_base.png',
    'a\u0000/parts/tail_base.png',
    'prefix?query=1/parts/tail_base.png',
    'prefix#frag/parts/tail_base.png',
    'prefix%2f../parts/tail_base.png',
  ]) {
    const rig = makeMinimalRigJson('bad_src');
    rig.parts = [{ ...rig.parts[0], src: badSrc }];
    assert.throws(
      () =>
        parseLocalCharacterFiles(
          [
            { path: 'pack.json', bytes: utf8(makeMinimalPackJson('bad_src')) },
            { path: 'rig.json', bytes: utf8(rig) },
            { path: 'parts/tail_base.png', bytes: FAKE_PNG },
          ],
          {
            sourceId: 'zip:bad-src',
            label: 'bad-src.zip',
            createObjectUrl: () => 'blob:bad/0',
            revokeObjectUrl: () => {},
          }
        ),
      /Unsafe local part path|Absolute path not allowed/,
      `expected "${badSrc}" to be rejected`
    );
  }

  const myPartsRig = makeMinimalRigJson('my_parts_char');
  myPartsRig.parts = [{ ...myPartsRig.parts[0], src: 'my_parts/tail_base.png' }];
  let seq = 1;
  const [pack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('my_parts_char')) },
      { path: 'rig.json', bytes: utf8(myPartsRig) },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'my_parts/tail_base.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:my-parts',
      label: 'my-parts.zip',
      createObjectUrl: () => `blob:my-parts/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.notEqual(
    pack.localSource.assetUrls.get('my_parts/tail_base.png'),
    pack.localSource.assetUrls.get('parts/tail_base.png')
  );
});

test('resolveLocalRigAssets validates path before direct lookup, uses lastIndexOf(/parts/), and matches uppercase avatar filenames', () => {
  const unsafeDirectMap = new Map([
    ['bad name.png', 'blob:unsafe/1'],
    ['parts/tail_base.png', 'blob:safe/tail'],
  ]);
  assert.throws(
    () => resolveLocalRigAssets({ parts: [{ src: 'bad name.png' }] }, unsafeDirectMap),
    /Invalid local part asset path/
  );

  const nestedParts = resolveLocalRigAssets(
    { parts: [{ src: 'archive/parts/sub/parts/tail_base.png' }] },
    unsafeDirectMap
  );
  assert.equal(nestedParts.parts[0].src, 'blob:safe/tail');

  let seq = 1;
  const [pack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('upper_avatar')) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('upper_avatar')) },
      { path: 'AVATAR.PNG', bytes: FAKE_PNG },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:upper-avatar',
      label: 'upper-avatar.zip',
      createObjectUrl: () => `blob:upper/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(pack.avatar.candidates.length, 1);
});
