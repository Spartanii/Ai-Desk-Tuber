import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseRenderConfig } from '../src/characters/packSpecParsers.ts';
import { parseRemoteCharacterPack } from '../src/packages/githubPackageRepo.ts';
import { loadLocalAvatarPacks } from '../src/packages/localAvatarsFolder.ts';
import { parseLocalCharacterFiles } from '../src/packages/localCharacterPack.ts';

const REPO = {
  owner: 'example',
  repo: 'packs',
  ref: 'main',
  spec: 'example/packs@main',
  repoUrl: 'https://github.com/example/packs',
  rawBaseUrl: 'https://raw.githubusercontent.com/example/packs/main',
  fallbackRawBaseUrl: 'https://cdn.jsdelivr.net/gh/example/packs@main',
};

const BASE_SHADOW = { alpha: 0.2, offsetY: 10 };

function makeRemotePack(render) {
  return {
    schema: 1,
    id: 'remote-test',
    order: 1,
    accent: '#2E7EF7',
    assetBase: '.',
    avatar: { candidates: ['avatar.png'] },
    render,
    i18n: {
      'zh-CN': { name: '测试', studioTitle: '测试', tagline: 't', featureHint: 'f', keywords: 'k' },
      en: { name: 'Test', studioTitle: 'Test', tagline: 't', featureHint: 'f', keywords: 'k' },
    },
  };
}

test('parseRenderConfig defaults omitted render and rejects malformed core fields with context', () => {
  assert.deepEqual(parseRenderConfig(undefined, 'test.json'), {
    bangsShadow: { alpha: 0.2, offsetY: 11 },
  });
  assert.deepEqual(parseRenderConfig({}, 'empty.json'), {
    bangsShadow: { alpha: 0.2, offsetY: 11 },
  });
  assert.throws(() => parseRenderConfig('bad', 'pack.json'), /Invalid render in pack\.json/);
  assert.throws(
    () => parseRenderConfig({ bangsShadow: { alpha: '0.2', offsetY: 10 } }, 'pack.json'),
    /bangsShadow\.alpha/
  );
  assert.throws(
    () => parseRenderConfig({ bangsShadow: { alpha: 1.5, offsetY: 10 } }, 'pack.json'),
    /bangsShadow\.alpha/
  );
  assert.throws(
    () => parseRenderConfig({ bangsShadow: BASE_SHADOW, collarTop: 1.2 }, 'pack.json'),
    /collarTop/
  );
  assert.throws(
    () => parseRenderConfig({ bangsShadow: BASE_SHADOW, lashBend: 'yes' }, 'pack.json'),
    /lashBend/
  );
});

test('parseRenderConfig validates and preserves shoulderLift', () => {
  assert.equal(parseRenderConfig({ bangsShadow: BASE_SHADOW, shoulderLift: 0 }, 'p.json').shoulderLift, 0);
  assert.equal(
    parseRenderConfig({ bangsShadow: BASE_SHADOW, shoulderLift: 0.65 }, 'p.json').shoulderLift,
    0.65
  );
  assert.equal(parseRenderConfig({ bangsShadow: BASE_SHADOW, shoulderLift: 2 }, 'p.json').shoulderLift, 2);

  for (const bad of [-0.1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '0.5', null]) {
    assert.throws(
      () => parseRenderConfig({ bangsShadow: BASE_SHADOW, shoulderLift: bad }, 'p.json'),
      /shoulderLift/,
      `expected shoulderLift=${String(bad)} to throw`
    );
  }
});

test('parseRenderConfig validates bangsShadow subfields and does not spread untrusted keys', () => {
  const valid = parseRenderConfig(
    {
      bangsShadow: {
        alpha: 0.22,
        offsetY: 12,
        soft: 3,
        depth: 14,
        color: [0.35, 0.25, 0.4],
        inset: { bangs_l: -6, bangs_r: 6 },
        singleLayer: true,
        unexpectedExtra: 'should-not-leak',
      },
    },
    'bangs.json'
  );
  assert.equal(valid.bangsShadow.alpha, 0.22);
  assert.equal(valid.bangsShadow.offsetY, 12);
  assert.equal(valid.bangsShadow.soft, 3);
  assert.equal(valid.bangsShadow.depth, 14);
  assert.deepEqual(valid.bangsShadow.color, [0.35, 0.25, 0.4]);
  assert.deepEqual({ ...valid.bangsShadow.inset }, { bangs_l: -6, bangs_r: 6 });
  assert.equal(valid.bangsShadow.singleLayer, true);
  assert.equal('unexpectedExtra' in valid.bangsShadow, false);

  const malformedCases = [
    [{ ...BASE_SHADOW, color: [1.2, 0, 0] }, /color/],
    [{ ...BASE_SHADOW, color: [0.2, 0.3] }, /color/],
    [{ ...BASE_SHADOW, color: 'red' }, /color/],
    [{ ...BASE_SHADOW, soft: -1 }, /soft/],
    [{ ...BASE_SHADOW, soft: 12 }, /soft/],
    [{ ...BASE_SHADOW, soft: '3' }, /soft/],
    [{ ...BASE_SHADOW, inset: 'bad' }, /inset/],
    [{ ...BASE_SHADOW, inset: { lock: 50 } }, /inset/],
    [{ ...BASE_SHADOW, inset: { '': 2 } }, /inset/],
    [{ ...BASE_SHADOW, inset: { lock: '2' } }, /inset/],
    [{ ...BASE_SHADOW, depth: -2 }, /depth/],
    [{ ...BASE_SHADOW, depth: '10' }, /depth/],
    [{ ...BASE_SHADOW, depth: Number.NaN }, /depth/],
    [{ ...BASE_SHADOW, singleLayer: 'true' }, /singleLayer/],
  ];
  for (const [bangsShadow, pattern] of malformedCases) {
    assert.throws(
      () => parseRenderConfig({ bangsShadow }, 'bad-bangs.json'),
      pattern,
      `expected malformed bangsShadow ${JSON.stringify(bangsShadow)} to throw`
    );
  }
});

test('parseRenderConfig validates and preserves all 11 nested CharacterRenderConfig object blocks', () => {
  const full = {
    bangsShadow: { alpha: 0.22, offsetY: 12, soft: 3, depth: 10, singleLayer: true },
    shoulderLift: 0.4,
    lashBend: true,
    smileBend: true,
    mouthLine: true,
    frontHairUnified: true,
    hairHang: 0.85,
    hairPhysics: { damping: 1.2, impulse: 0.9 },
    sideHairThrough: 0.4,
    cheekCurve: 1.5,
    torsoTurn: { front: 0.35, clavicle: 0.12 },
    light: { dir: [0.25, -0.35, 0.9], softCast: true, maxReach: 2.5 },
    hairRootPin: {
      at: [512, 240],
      kind: 'bangs',
      band: 48,
      arc: 0.75,
      edge: [
        [380, 260],
        [512, 245],
        [640, 260],
      ],
    },
    headSolid: {
      at: [512, 420],
      radii: [160, 180, 140],
      turn: 30,
      up: 20,
      down: 20,
      neck: [18, 8, 6],
      faceDepth: 90,
      hairRoundness: 0.6,
      back: 110,
      backKeys: {
        left: [0.2, 0.4, 0.6, 0.8, 0.95, 1],
        right: [0.2, 0.4, 0.6, 0.8, 0.95, 1],
      },
      headwear: {
        depth: 65,
        join: { part: 'hair_clip', at: [512, 180], reach: 42 },
        shape: {
          part: 'hat_crown',
          top: [512, 100],
          brim: [512, 170],
          radius: 130,
          opening: 0.35,
          band: { part: 'hat_band', seat: [450, 175], end: [420, 310] },
          buckle: { at: [512, 165], radius: 18 },
          contact: { alpha: 0.3, depth: 12, soft: 6, ramp: [0.1, 0.9] },
          pin: [540, 200],
          pendant: [540, 250],
          ribbon: {
            part: 'hat_ribbon_front',
            returnPart: 'hat_ribbon_back',
            tie: [460, 210],
            ends: [
              [430, 310],
              [490, 320],
            ],
          },
        },
      },
    },
    backHairGlobe: {
      rim: 45,
      cover: true,
      drapeDepth: 32,
      nape: [0.18, 0.14, 0.22, 0.85],
      finish: {
        back_hair_l: { fadeX: [300, 360], fadeY: [620, 740], ink: [400, 700, -2.5] },
      },
    },
    neckShadow: {
      alpha: 0.25,
      color: [0.28, 0.2, 0.3],
      soft: 5,
      depth: { face: 16, side: 10 },
    },
    backHairShadow: {
      alpha: 0.22,
      color: [0.22, 0.18, 0.26],
      offsetX: 6,
      offsetY: 10,
      soft: 4,
      depth: { face: 18, side: 12, bangs: 22 },
    },
    sampling: {
      anisotropy: 4,
      mipBias: -0.25,
      filterGroups: ['hair', 'face'],
    },
    lipSeam: {
      line: 'mouth_closed',
      cavity: 'mouth_cavity',
      lip: 'mouth_lip',
      at: [512, 540],
      slope: 0.05,
      form: 0.1,
      lineRadius: 2.5,
      radii: [28, 12],
      shade: [0.5, 0.3],
      edge: [0.5, 0.8],
      tongue: [0.5, 0.65],
      tooth: [0.5, 0.15],
    },
    cordBridge: {
      part: 'skirt_cord',
      from: [460, 820, 0.2, 3],
      to: [560, 830, -0.2, 3],
      ink: [0.15, 0.12, 0.18],
      lift: 0.4,
    },
    skirtDrape: {
      waist: [512, 760],
      hem: 960,
      feet: 1120,
      halfWidth: 170,
      panels: [
        { part: 'skirt_panel_l', at: [460, 880] },
        { part: 'skirt_panel_r', at: [564, 880] },
      ],
      cord: 'skirt_cord',
    },
    bodice: {
      neck: [512, 600],
      choker: [512, 635],
      buckle: [512, 700],
      lapel: 'jacket_lapel',
      wrist: [470, 720],
      plush: { part: 'sleeve_plush', at: [440, 735] },
    },
  };

  const parsed = parseRenderConfig(full, 'full-extended.json');
  assert.equal(parsed.shoulderLift, 0.4);
  assert.deepEqual(parsed.light, full.light);
  assert.deepEqual(parsed.hairRootPin, full.hairRootPin);
  assert.deepEqual(parsed.headSolid, full.headSolid);
  assert.equal(parsed.backHairGlobe?.rim, 45);
  assert.equal(parsed.backHairGlobe?.cover, true);
  assert.equal(parsed.backHairGlobe?.drapeDepth, 32);
  assert.deepEqual(parsed.backHairGlobe?.nape, full.backHairGlobe.nape);
  assert.deepEqual({ ...parsed.backHairGlobe?.finish }, full.backHairGlobe.finish);
  assert.deepEqual(parsed.neckShadow, full.neckShadow);
  assert.deepEqual(parsed.backHairShadow, full.backHairShadow);
  assert.deepEqual(parsed.sampling, full.sampling);
  assert.deepEqual(parsed.lipSeam, full.lipSeam);
  assert.deepEqual(parsed.cordBridge, full.cordBridge);
  assert.deepEqual(parsed.skirtDrape, full.skirtDrape);
  assert.deepEqual(parsed.bodice, full.bodice);
});

test('parseRenderConfig rejects empty and malformed partial nested blocks at the trust boundary', () => {
  const emptyBlockNames = [
    'light',
    'hairRootPin',
    'headSolid',
    'backHairGlobe',
    'neckShadow',
    'backHairShadow',
    'sampling',
    'lipSeam',
    'cordBridge',
    'skirtDrape',
    'bodice',
  ];

  for (const key of emptyBlockNames) {
    assert.throws(
      () => parseRenderConfig({ bangsShadow: BASE_SHADOW, [key]: {} }, 'untrusted.json'),
      new RegExp(key),
      `expected empty ${key}: {} to be rejected`
    );
    assert.throws(
      () =>
        parseRemoteCharacterPack(makeRemotePack({ bangsShadow: BASE_SHADOW, [key]: {} }), {
          repo: REPO,
          packPath: 'packs/bad/pack.json',
          manifestBaseUrl: REPO.rawBaseUrl,
          assetBaseUrl: REPO.rawBaseUrl,
        }),
      new RegExp(key),
      `expected remote pack with empty ${key}: {} to be rejected`
    );
  }

  const malformedNested = [
    { light: { dir: [0, 0, 0] } },
    { light: { dir: [0, 0, -1] } },
    { light: { dir: [0, 0, 1], softCast: 'yes' } },
    { light: { dir: [0, 0, 1], maxReach: 1 } },
    { light: { dir: [0, 0, 1], maxReach: 6 } },
    { hairRootPin: { at: [500, 200], kind: 'invalid', band: 30 } },
    { hairRootPin: { at: [500, 200], kind: 'bangs', band: 0 } },
    { hairRootPin: { at: [500, 200], kind: 'bangs', band: 30, arc: 3 } },
    {
      hairRootPin: {
        at: [500, 200],
        kind: 'bangs',
        band: 30,
        edge: [
          [400, 200],
          [350, 210],
        ],
      },
    },
    { headSolid: { at: [512, 400], radii: [100, 0, 100], turn: 30, up: 20, down: 20, neck: [10, 5, 5] } },
    {
      headSolid: {
        at: [512, 400],
        radii: [100, 100, 100],
        turn: 30,
        up: 20,
        down: 20,
        neck: [10, 5, 5],
        headwear: { depth: 40, shape: {} },
      },
    },
    { backHairGlobe: { rim: 0 } },
    { backHairGlobe: { rim: 40, finish: { back_l: {} } } },
    { neckShadow: { alpha: 0.2, soft: 4, depth: { face: 10, side: 5 }, color: [2, 0, 0] } },
    { neckShadow: { alpha: 0.2, soft: -1, depth: { face: 10, side: 5 } } },
    { backHairShadow: { alpha: 0.2, offsetX: 4, offsetY: 6, soft: 4, depth: { face: 10, side: -1, bangs: 8 } } },
    { backHairShadow: { alpha: 0.2, offsetX: 4, offsetY: 6, soft: 4, color: [-0.1, 0, 0] } },
    { sampling: { anisotropy: 32, mipBias: 0 } },
    { sampling: { anisotropy: 4, mipBias: 0, filterGroups: ['not-a-group'] } },
    {
      lipSeam: {
        line: 'dup',
        cavity: 'dup',
        lip: 'lip',
        at: [512, 540],
        slope: 0,
        form: 0,
        lineRadius: 2,
        radii: [20, 10],
        shade: [0.5, 0.5],
        edge: [0.5, 0.5],
        tongue: [0.5, 0.5],
        tooth: [0.5, 0.5],
      },
    },
    {
      cordBridge: {
        part: 'cord',
        from: [560, 820, 0, 3],
        to: [460, 820, 0, 3],
        ink: [0.2, 0.2, 0.2],
      },
    },
    {
      skirtDrape: {
        waist: [512, 760],
        hem: 700,
        feet: 1100,
        halfWidth: 160,
        panels: [
          { part: 'l', at: [460, 880] },
          { part: 'r', at: [560, 880] },
        ],
        cord: 'c',
      },
    },
    {
      bodice: {
        neck: [512, 700],
        choker: [512, 650],
        buckle: [512, 600],
        lapel: 'a',
        wrist: [470, 720],
        plush: { part: 'b', at: [440, 735] },
      },
    },
  ];

  for (const patch of malformedNested) {
    assert.throws(
      () => parseRenderConfig({ bangsShadow: BASE_SHADOW, ...patch }, 'bad-nested.json'),
      Error,
      `expected malformed nested config ${JSON.stringify(patch)} to throw`
    );
  }
});

test('parseRenderConfig validates and preserves eyeJelly, lashWiggle, and noseProfile', () => {
  const parsed = parseRenderConfig(
    {
      bangsShadow: BASE_SHADOW,
      eyeJelly: { gain: 2.5 },
      lashWiggle: 0,
      noseProfile: false,
    },
    'v010.json'
  );
  assert.deepEqual(parsed.eyeJelly, { gain: 2.5 });
  assert.equal(parsed.lashWiggle, 0);
  assert.equal(parsed.noseProfile, false);

  for (const bad of [
    { eyeJelly: {} },
    { eyeJelly: { gain: -0.1 } },
    { eyeJelly: { gain: 5 } },
    { lashWiggle: -0.1 },
    { lashWiggle: 1.5 },
    { noseProfile: 'no' },
  ]) {
    assert.throws(
      () => parseRenderConfig({ bangsShadow: BASE_SHADOW, ...bad }, 'bad-v010.json'),
      Error,
      `expected malformed ${JSON.stringify(bad)} to throw`
    );
  }
});

test('bundled and GitHub pack loaders produce identical render configs for all present packs', () => {
  const charsDir = path.resolve('src/characters');
  const packDirs = readdirSync(charsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  let checked = 0;
  for (const dir of packDirs) {
    const packPath = path.join(charsDir, dir.name, 'pack.json');
    let raw;
    try {
      raw = JSON.parse(readFileSync(packPath, 'utf8'));
    } catch {
      continue;
    }
    const direct = parseRenderConfig(raw.render, packPath);
    const remote = parseRemoteCharacterPack(raw, {
      repo: REPO,
      packPath: `src/characters/${dir.name}/pack.json`,
      manifestBaseUrl: REPO.rawBaseUrl,
      assetBaseUrl: REPO.rawBaseUrl,
      fallbackAssetBaseUrl: REPO.fallbackRawBaseUrl,
    });
    assert.deepEqual(remote.render, direct, `render mismatch for ${dir.name}`);
    assert.equal(direct.bangsShadow.alpha, raw.render.bangsShadow.alpha, `alpha mismatch for ${dir.name}`);
    assert.equal(direct.bangsShadow.offsetY, raw.render.bangsShadow.offsetY, `offsetY mismatch for ${dir.name}`);
    checked += 1;
  }
  assert.ok(checked >= 1, 'at least the default pack must be checked');
});

test('local ZIP/folder and S4 avatars/ loaders preserve extended render config and creator with parseRenderConfig parity', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const enc = (v) => new TextEncoder().encode(JSON.stringify(v));
  const extendedRender = {
    bangsShadow: { alpha: 0.24, offsetY: 13, soft: 3, depth: 12, color: [0.3, 0.2, 0.4], singleLayer: true },
    shoulderLift: 0.5,
    lashBend: true,
    smileBend: true,
    mouthLine: true,
    frontHairUnified: true,
    hairHang: 0.8,
    hairPhysics: { damping: 1.1, impulse: 0.85 },
    eyeJelly: { gain: 2.2 },
    lashWiggle: 0.6,
    noseProfile: false,
    light: { dir: [0.2, -0.3, 0.9], softCast: true, maxReach: 2.4 },
    neckShadow: { alpha: 0.2, color: [0.25, 0.2, 0.3], soft: 4, depth: { face: 14, side: 9 } },
    backHairGlobe: { rim: 40, cover: true, drapeDepth: 28 },
  };
  const rawPack = {
    ...makeRemotePack(extendedRender),
    id: 'local-extended',
    creator: { name: 'Studio Author', url: 'https://example.com/author' },
  };
  const rawRig = {
    schema: 2,
    modelName: 'local-extended',
    canvasWidth: 400,
    canvasHeight: 600,
    headPivot: [200, 200],
    neckPivot: [200, 260],
    eyeLCenter: [220, 180],
    eyeRCenter: [180, 180],
    mouthCenter: [200, 230],
    parts: [
      {
        id: 'body',
        name: 'body',
        group: 'body',
        zIndex: 0,
        pivot: [100, 100],
        meshCols: 4,
        meshRows: 4,
        src: 'parts/body.png',
        bounds: { x: 0, y: 0, w: 200, h: 200 },
      },
    ],
  };

  const expectedRender = parseRenderConfig(extendedRender, 'expected.json');
  const [localPack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: enc(rawPack) },
      { path: 'rig.json', bytes: enc(rawRig) },
      { path: 'parts/body.png', bytes: png },
    ],
    {
      sourceId: 'zip:ext',
      label: 'ext.zip',
      createObjectUrl: () => 'blob:ext/0',
      revokeObjectUrl: () => {},
    }
  );
  assert.deepEqual(localPack.render, expectedRender);
  assert.deepEqual(localPack.creator, { name: 'Studio Author', url: 'https://example.com/author' });

  const origin = 'https://studio.example';
  const files = {
    [`${origin}/avatars/index.json`]: { type: 'application/json', body: JSON.stringify({ packs: ['ext'] }) },
    [`${origin}/avatars/ext/pack.json`]: { type: 'application/json', body: JSON.stringify(rawPack) },
    [`${origin}/avatars/ext/rig.json`]: { type: 'application/json', body: JSON.stringify(rawRig) },
    [`${origin}/avatars/ext/parts/body.png`]: { type: 'image/png', body: png },
  };
  const s4 = await loadLocalAvatarPacks({
    indexUrl: `${origin}/avatars/index.json`,
    reservedIds: new Set(),
    fetch: async (url) => {
      const f = files[url];
      if (!f) return new Response('nf', { status: 404, headers: { 'content-type': 'text/plain' } });
      return new Response(f.body, { status: 200, headers: { 'content-type': f.type } });
    },
    createObjectUrl: () => 'blob:s4/0',
    revokeObjectUrl: () => {},
  });
  assert.equal(s4.failures.length, 0);
  assert.equal(s4.packs.length, 1);
  assert.deepEqual(s4.packs[0].render, expectedRender);
  assert.deepEqual(s4.packs[0].creator, { name: 'Studio Author', url: 'https://example.com/author' });

  assert.throws(
    () =>
      parseLocalCharacterFiles(
        [
          { path: 'pack.json', bytes: enc(makeRemotePack({ bangsShadow: BASE_SHADOW, headSolid: {} })) },
          { path: 'rig.json', bytes: enc(rawRig) },
          { path: 'parts/body.png', bytes: png },
        ],
        {
          sourceId: 'zip:bad',
          label: 'bad.zip',
          createObjectUrl: () => 'blob:bad/0',
          revokeObjectUrl: () => {},
        }
      ),
    /headSolid/
  );
});
