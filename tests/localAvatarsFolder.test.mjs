import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLocalAvatarPacks, parseLocalAvatarsIndex } from '../src/packages/localAvatarsFolder.ts';

const ORIGIN = 'https://studio.example';
const INDEX_URL = `${ORIGIN}/app/avatars/index.json`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const SPA_HTML = '<!doctype html><html><body><div id="root"></div></body></html>';

function copy(name) {
  return { name, studioTitle: `${name} Studio`, tagline: 't', featureHint: 'f', keywords: 'k' };
}

function packJson(id) {
  return {
    schema: 1,
    id,
    rigFile: 'rig.json',
    avatar: { candidates: ['avatar.png', 'parts/body.png'] },
    i18n: { 'zh-CN': copy(id), en: copy(id) },
  };
}

function part(id, src, zIndex) {
  return {
    id,
    name: id,
    group: 'body',
    zIndex,
    pivot: [100, 100],
    meshCols: 4,
    meshRows: 4,
    src,
    bounds: { x: 0, y: 0, w: 200, h: 200 },
  };
}

function rigJson(id) {
  return {
    schema: 2,
    modelName: id,
    canvasWidth: 400,
    canvasHeight: 600,
    headPivot: [200, 200],
    neckPivot: [200, 260],
    eyeLCenter: [220, 180],
    eyeRCenter: [180, 180],
    mouthCenter: [200, 230],
    parts: [part('body', `./characters/${id}/parts/body.png`, 0), part('hair_front', 'parts/hair_front.webp', 1)],
  };
}

function json(body) {
  return { status: 200, type: 'application/json', body: JSON.stringify(body) };
}

/** Static host double: unknown paths get the SPA fallback (200 + index.html), like config/wrangler.jsonc. */
function makeHost(files, { delayMs = {} } = {}) {
  const requests = [];
  const fetch = (url, init) => {
    requests.push(url);
    const file = files[url] ?? { status: 200, type: 'text/html', body: SPA_HTML };
    const respond = () => new Response(file.body, { status: file.status, headers: { 'content-type': file.type } });
    const delay = delayMs[url];
    if (delay === undefined) return Promise.resolve(respond());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(respond()), delay);
      init.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  };
  return { fetch, requests };
}

function packFiles(folder, id) {
  const base = `${ORIGIN}/app/avatars/${folder}`;
  return {
    [`${base}/pack.json`]: json(packJson(id)),
    [`${base}/rig.json`]: json(rigJson(id)),
    [`${base}/parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${base}/parts/hair_front.webp`]: { status: 200, type: 'image/webp', body: WEBP },
  };
}

function blobs() {
  const live = new Map();
  let n = 0;
  return {
    live,
    createObjectUrl: (bytes, mime) => {
      const url = `blob:test/${n++}`;
      live.set(url, { bytes, mime });
      return url;
    },
    revokeObjectUrl: (url) => live.delete(url),
  };
}

test('index parsing rejects traversal, absolute, scheme and cross-origin entries and dedupes folders', () => {
  const { folders, failures } = parseLocalAvatarsIndex(
    {
      packs: [
        'wolf',
        'wolf/',
        'team/cat',
        '../secret',
        'team/../wolf',
        './wolf',
        '.hidden',
        '/abs',
        '//evil.example/pack',
        'https://evil.example/pack',
        'data:text/plain,x',
        'a\\b',
        'a?b',
        '%2e%2e',
        42,
      ],
    },
    INDEX_URL
  );
  assert.deepEqual(
    folders.map((f) => f.url),
    [`${ORIGIN}/app/avatars/wolf/`, `${ORIGIN}/app/avatars/team/cat/`]
  );
  assert.equal(failures.length, 12);
  for (const f of folders) assert.ok(f.url.startsWith(`${ORIGIN}/app/avatars/`));

  assert.equal(parseLocalAvatarsIndex(['wolf'], INDEX_URL).failures.length, 1);
});

test('absent index (404 or 200 SPA HTML fallback) loads nothing and reports nothing', async () => {
  for (const files of [{ [INDEX_URL]: { status: 404, type: 'text/plain', body: 'nf' } }, {}]) {
    const host = makeHost(files);
    const result = await loadLocalAvatarPacks({ indexUrl: INDEX_URL, reservedIds: new Set(), fetch: host.fetch });
    assert.deepEqual(result, { packs: [], failures: [] });
    assert.deepEqual(host.requests, [INDEX_URL]);
  }
});

test('index served as non-JSON text or with an invalid shape is reported once', async () => {
  for (const file of [
    { status: 200, type: 'text/plain', body: '{"packs":[]}' },
    json({ folders: ['wolf'] }),
    { status: 200, type: 'application/json', body: '{"packs":' },
  ]) {
    const host = makeHost({ [INDEX_URL]: file });
    const result = await loadLocalAvatarPacks({ indexUrl: INDEX_URL, reservedIds: new Set(), fetch: host.fetch });
    assert.equal(result.packs.length, 0);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].folder, 'index.json');
  }
});

test('a slow index times out without blocking startup', async () => {
  const host = makeHost({ [INDEX_URL]: json({ packs: [] }) }, { delayMs: { [INDEX_URL]: 60_000 } });
  const started = Date.now();
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    indexTimeoutMs: 30,
  });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(result.packs.length, 0);
  assert.match(result.failures[0].reason, /timed out/);
});

test('loads a valid PNG + WebP pack next to broken, duplicate and slow packs, fetching only inside each folder', async () => {
  const b = blobs();
  const slowTexture = `${ORIGIN}/app/avatars/slow/parts/body.png`;
  const brokenTexture = packFiles('broken', 'broken');
  delete brokenTexture[`${ORIGIN}/app/avatars/broken/parts/hair_front.webp`];
  const escaping = packFiles('escape', 'escape');
  escaping[`${ORIGIN}/app/avatars/escape/rig.json`] = json({
    ...rigJson('escape'),
    parts: [part('body', '../../other/parts/body.png', 0)],
  });
  const host = makeHost(
    {
      [INDEX_URL]: json({ packs: ['wolf', 'broken', 'escape', 'twin', 'builtin', 'slow', 'https://evil.example/x'] }),
      ...packFiles('wolf', 'wolf'),
      ...brokenTexture,
      ...escaping,
      ...packFiles('twin', 'wolf'),
      ...packFiles('builtin', 'langcore'),
      ...packFiles('slow', 'slow'),
    },
    { delayMs: { [slowTexture]: 60_000 } }
  );
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(['langcore']),
    fetch: host.fetch,
    fileTimeoutMs: 30,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['wolf']
  );
  const wolf = result.packs[0];
  assert.equal(wolf.localSource.label, 'avatars/wolf');
  const mimes = [...b.live.values()].map((v) => v.mime).sort();
  assert.deepEqual(mimes, ['image/png', 'image/webp']);
  assert.equal(b.live.get(wolf.localSource.assetUrls.get('parts/hair_front.webp')).mime, 'image/webp');
  assert.equal(b.live.get(wolf.localSource.assetUrls.get('parts/body.png')).mime, 'image/png');

  assert.deepEqual(
    result.failures.map((f) => f.folder).sort(),
    ['broken', 'builtin', 'escape', 'https://evil.example/x', 'slow', 'twin']
  );
  assert.match(result.failures.find((f) => f.folder === 'twin').reason, /duplicate character id "wolf"/);
  assert.match(result.failures.find((f) => f.folder === 'builtin').reason, /duplicate character id "langcore"/);
  assert.match(result.failures.find((f) => f.folder === 'slow').reason, /timed out/);

  for (const url of host.requests) {
    assert.ok(url === INDEX_URL || url.startsWith(`${ORIGIN}/app/avatars/`), url);
  }
  assert.ok(!host.requests.some((u) => u.includes('evil.example') || u.includes('/other/')));
  // The missing avatar.png got the HTML fallback and was skipped; only wolf's two textures stay allocated.
  assert.equal(b.live.size, 2);
});

test('empty index loads cleanly, and pack.rig takes precedence over rigFile and default rig.json while rejecting traversal', async () => {
  const emptyHost = makeHost({ [INDEX_URL]: json({ packs: [] }) });
  assert.deepEqual(
    await loadLocalAvatarPacks({ indexUrl: INDEX_URL, reservedIds: new Set(), fetch: emptyHost.fetch }),
    { packs: [], failures: [] }
  );

  const b = blobs();
  const baseCustom = `${ORIGIN}/app/avatars/custom-rig`;
  const baseDefault = `${ORIGIN}/app/avatars/default-rig`;
  const baseBadRig = `${ORIGIN}/app/avatars/bad-rig`;
  const defaultPack = packJson('defchar');
  delete defaultPack.rigFile;

  const host = makeHost({
    [INDEX_URL]: json({ packs: ['custom-rig', 'default-rig', 'bad-rig'] }),
    [`${baseCustom}/pack.json`]: json({
      ...packJson('fox'),
      rig: './alt/custom-rig.json',
      rigFile: 'ignored.json',
    }),
    [`${baseCustom}/alt/custom-rig.json`]: json(rigJson('fox')),
    [`${baseCustom}/parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${baseCustom}/parts/hair_front.webp`]: { status: 200, type: 'image/webp', body: WEBP },
    [`${baseDefault}/pack.json`]: json(defaultPack),
    [`${baseDefault}/rig.json`]: json(rigJson('defchar')),
    [`${baseDefault}/parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${baseDefault}/parts/hair_front.webp`]: { status: 200, type: 'image/webp', body: WEBP },
    [`${baseBadRig}/pack.json`]: json({ ...packJson('badrig'), rig: '../secret/rig.json' }),
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['fox', 'defchar']
  );
  assert.deepEqual(
    result.failures.map((f) => f.folder),
    ['bad-rig']
  );
  assert.match(result.failures[0].reason, /unsafe path/);
  assert.ok(!host.requests.some((u) => u.includes('ignored.json') || u.includes('/secret/')));
});

test('caller AbortSignal cancels in-flight fetch, skips remaining folders, and revokes partial blobs', async () => {
  const b = blobs();
  const controller = new AbortController();
  const secondPackUrl = `${ORIGIN}/app/avatars/second/pack.json`;
  const baseHost = makeHost(
    {
      [INDEX_URL]: json({ packs: ['first', 'second', 'third'] }),
      ...packFiles('first', 'first'),
      ...packFiles('second', 'second'),
      ...packFiles('third', 'third'),
    },
    { delayMs: { [secondPackUrl]: 60_000 } }
  );
  const fetch = (url, init) => {
    const p = baseHost.fetch(url, init);
    if (url === secondPackUrl) {
      queueMicrotask(() => controller.abort());
    }
    return p;
  };

  const started = Date.now();
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch,
    signal: controller.signal,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.ok(Date.now() - started < 2_000);
  assert.deepEqual(result, { packs: [], failures: [] });
  assert.equal(b.live.size, 0, 'already-loaded folder blobs must be revoked on abort');
  assert.ok(!baseHost.requests.some((u) => u.includes('/third/')), 'remaining folders must not be fetched');
});

test('pre-fetch ID collision skips rig.json and textures, and textureRel blocks prefix bypasses while preserving my_parts/', async () => {
  const b = blobs();
  const makeRigWithSrc = (id, src) => ({
    ...rigJson(id),
    parts: [part('body', src, 0)],
  });
  const baseMyParts = `${ORIGIN}/app/avatars/custom-dir`;
  const host = makeHost({
    [INDEX_URL]: json({
      packs: ['dup-builtin', 'abs-bypass', 'scheme-bypass', 'bslash-bypass', 'ctrl-bypass', 'custom-dir'],
    }),
    ...packFiles('dup-builtin', 'LANGCORE'),
    [`${ORIGIN}/app/avatars/abs-bypass/pack.json`]: json(packJson('abs_bypass')),
    [`${ORIGIN}/app/avatars/abs-bypass/rig.json`]: json(makeRigWithSrc('abs_bypass', '/abs/parts/body.png')),
    [`${ORIGIN}/app/avatars/scheme-bypass/pack.json`]: json(packJson('scheme_bypass')),
    [`${ORIGIN}/app/avatars/scheme-bypass/rig.json`]: json(makeRigWithSrc('scheme_bypass', 'https://evil/parts/body.png')),
    [`${ORIGIN}/app/avatars/bslash-bypass/pack.json`]: json(packJson('bslash_bypass')),
    [`${ORIGIN}/app/avatars/bslash-bypass/rig.json`]: json(makeRigWithSrc('bslash_bypass', 'a\\parts/body.png')),
    [`${ORIGIN}/app/avatars/ctrl-bypass/pack.json`]: json(packJson('ctrl_bypass')),
    [`${ORIGIN}/app/avatars/ctrl-bypass/rig.json`]: json(makeRigWithSrc('ctrl_bypass', 'a\u0000/parts/body.png')),
    [`${baseMyParts}/pack.json`]: json(packJson('custom_dir')),
    [`${baseMyParts}/rig.json`]: json(makeRigWithSrc('custom_dir', 'my_parts/body.png')),
    [`${baseMyParts}/my_parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(['langcore']),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['custom_dir']
  );
  assert.ok(result.packs[0].localSource.assetUrls.has('my_parts/body.png'));
  assert.ok(!host.requests.includes(`${ORIGIN}/app/avatars/dup-builtin/rig.json`), 'colliding id must fail before rig.json');
  assert.ok(!host.requests.includes(`${ORIGIN}/app/avatars/dup-builtin/parts/body.png`), 'colliding id must not fetch textures');
  assert.ok(!host.requests.includes(`${baseMyParts}/parts/body.png`), 'my_parts/ must not be mangled into parts/');
  assert.deepEqual(
    result.failures.map((f) => f.folder).sort(),
    ['abs-bypass', 'bslash-bypass', 'ctrl-bypass', 'dup-builtin', 'scheme-bypass']
  );
});
