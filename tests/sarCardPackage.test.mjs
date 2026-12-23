import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchGitHubPackage } from '../src/packages/githubPackageRepo.ts';
import { PACKAGE_LIMITS } from '../src/packages/packageProtocol.ts';
import {
  publicationFiles,
  publicationZipEntries,
  publishedCardUrl,
  selectPublicationBatch,
} from '../src/sarCard/sarPublication.ts';
import { BUILTIN_EFFECTS, DEFAULT_FACE, itemFromFile, itemSlug } from '../src/sarCard/sarPresets.ts';
import { SAR_WORKSHOP_COPY } from '../src/sarCard/sarWorkshopI18n.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const RAW = 'https://raw.githubusercontent.com/Fan/sar-cards/main';
const CDN = 'https://cdn.jsdelivr.net/gh/Fan/sar-cards@main';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const card = (face, extra = {}) => ({
  format: 'langcore-sar-card',
  version: 1,
  kind: 'card',
  name: 'Gold',
  face: { title: '金', rarity: 'SSR', fit: { scale: 1.2, x: 0, y: 40 }, ...face },
  effect: { pattern: 4, material: 3, lighting: 2, motif: 1, holo: 120, glass: 90, sand: 80, depth: 100, colors: { metalTint: '#ffb347' } },
  settings: { back: 1, angle: 14, motion: 80, speed: 100 },
  ...extra,
});

function mockFetch(files) {
  const seen = [];
  const impl = async (url) => {
    seen.push(url);
    const body = files[url];
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body };
  };
  return { impl, seen };
}

test('langcore.json sarCards: relative pictures stay on the winning origin (raw for floating, jsDelivr for pinned/fallback)', async () => {
  const { impl } = mockFetch({
    [`${RAW}/langcore.json`]: {
      schema: 1,
      name: 'Fan cards',
      author: 'Fan',
      sarCards: [
        'sar-cards/gold.sarcard.json',
        { file: 'sar-cards/inline.sarcard.json' },
        'sar-cards/escape.sarcard.json',
        'sar-cards/offsite.sarcard.json',
        '../outside.sarcard.json',
        'sar-cards/gold.sarcard.json',
      ],
    },
    [`${RAW}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png', frame: 'gold/frame.png' }),
    [`${RAW}/sar-cards/inline.sarcard.json`]: card({ character: PNG }, { name: 'Inline', author: 'Someone' }),
    [`${RAW}/sar-cards/escape.sarcard.json`]: card({ character: '../../secret.png' }),
    [`${RAW}/sar-cards/offsite.sarcard.json`]: card({ character: 'https://evil.example/x.png' }),
  });
  const pkg = await fetchGitHubPackage('Fan/sar-cards', impl);
  assert.equal(pkg.sarCards.length, 2);

  const [gold, inline] = pkg.sarCards;
  assert.equal(gold.face.character, `${RAW}/sar-cards/gold/char.png`);
  assert.equal(gold.face.frame, `${RAW}/sar-cards/gold/frame.png`);
  assert.deepEqual(gold.face.fit, { scale: 1.2, x: 0, y: 40 });
  assert.equal(gold.effect.colors.metalTint, '#ffb347');
  assert.equal(gold.author, 'Fan');
  assert.equal(gold.id, 'Fan/sar-cards:sar:sar-cards/gold.sarcard.json');
  assert.deepEqual(gold.source, { repoSpec: 'Fan/sar-cards', repoUrl: 'https://github.com/Fan/sar-cards', file: 'sar-cards/gold.sarcard.json' });

  assert.equal(inline.face.character, PNG);
  assert.equal(inline.author, 'Someone');
  assert.deepEqual(pkg.characters, []);

  // Fallback on floating branch when raw fails: card JSON and images stay coherent on jsDelivr
  const { impl: cdnFallback } = mockFetch({
    [`${CDN}/langcore.json`]: { schema: 1, name: 'Fan cards', sarCards: ['sar-cards/gold.sarcard.json'] },
    [`${CDN}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png' }),
  });
  const fallbackPkg = await fetchGitHubPackage('Fan/sar-cards', cdnFallback);
  assert.equal(fallbackPkg.sarCards[0].face.character, `${CDN}/sar-cards/gold/char.png`);

  // Pinned tag: both manifests and images resolve via jsDelivr
  const pinnedCdn = 'https://cdn.jsdelivr.net/gh/Fan/sar-cards@v1.0.0';
  const { impl: pinnedFetch } = mockFetch({
    [`${pinnedCdn}/langcore.json`]: { schema: 1, name: 'Fan cards', sarCards: ['sar-cards/gold.sarcard.json'] },
    [`${pinnedCdn}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png' }),
  });
  const pinnedPkg = await fetchGitHubPackage('Fan/sar-cards@v1.0.0', pinnedFetch);
  assert.equal(pinnedPkg.sarCards[0].face.character, `${pinnedCdn}/sar-cards/gold/char.png`);
});

test('repos without sarCards still load and report an empty list', async () => {
  const { impl } = mockFetch({ [`${RAW}/langcore.json`]: { schema: 1, name: 'Plain' } });
  const pkg = await fetchGitHubPackage('Fan/sar-cards', impl);
  assert.deepEqual(pkg.sarCards, []);
});

test('card files accept data URLs and GitHub CDN URLs only, and slugs drop folder and suffix', () => {
  assert.equal(itemFromFile(card({ character: `${CDN}/a.webp` })).face.character, `${CDN}/a.webp`);
  assert.throws(() => itemFromFile(card({ character: 'https://evil.example/a.png' })));
  assert.throws(() => itemFromFile(card({ character: 'data:image/svg+xml;base64,PHN2Zz4=' })));
  // Without a repo there is nothing to resolve a relative path against.
  assert.throws(() => itemFromFile(card({ character: 'char.png' })));
  assert.equal(itemSlug('sar-cards/gold.sarcard.json'), 'gold');
  assert.equal(itemSlug('x.json'), 'x');
});

test('publishing resolves colliding filenames consistently in the ZIP, manifest and share URL', () => {
  const files = publicationFiles(['one-1234abcd', 'two-1234ABCD', 'three-1234abcd'].map((id) => ({
    id, kind: 'card', name: 'Same name',
  })));
  assert.deepEqual(files.map((entry) => entry.path), [
    'sar-cards/card-1234abcd.sarcard.json',
    'sar-cards/2-card-1234abcd.sarcard.json',
    'sar-cards/3-card-1234abcd.sarcard.json',
  ]);
  const base = 'https://example.org/app/?pkg=old/repo&sar=old&obs=1#old';
  const repo = 'https://github.com/Team/Cards/tree/release';
  const link = new URL(publishedCardUrl(base, repo, files[1].path));
  assert.equal(link.pathname, '/app/');
  assert.deepEqual(Object.fromEntries(link.searchParams), { pkg: 'Team/Cards@release', sar: '2-card-1234abcd' });
  assert.equal(link.hash, '');
  assert.equal(publishedCardUrl(base, 'invalid', files[0].path), null);
  assert.equal(publishedCardUrl(base, repo, ''), null);
});

test('selectPublicationBatch keeps manifest snippet and exported ZIP strictly aligned across >24 item batches', () => {
  const limit = PACKAGE_LIMITS.maxSarCardsPerRepo;
  assert.equal(limit, 24);

  // Empty library
  const empty = selectPublicationBatch([], 0, limit);
  assert.equal(empty.batchCount, 0);
  assert.equal(empty.batchIndex, 0);
  assert.deepEqual(empty.files, []);
  assert.equal(empty.zipFileName, 'sar-cards.zip');

  // Single batch (<= 24 items) uses default sar-cards.zip
  const makeItems = (count) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `item-${String(idx + 1).padStart(4, '0')}abcd`,
      kind: 'effect',
      name: `Effect ${idx + 1}`,
      createdAt: idx + 1,
      effect: BUILTIN_EFFECTS[0],
      face: DEFAULT_FACE,
    }));
  const singleFiles = publicationFiles(makeItems(limit));
  const singleBatch = selectPublicationBatch(singleFiles, 0, limit);
  assert.equal(singleBatch.batchCount, 1);
  assert.equal(singleBatch.batchIndex, 0);
  assert.equal(singleBatch.files.length, limit);
  assert.equal(singleBatch.zipFileName, 'sar-cards.zip');

  // Multi-batch (50 items -> 24, 24, 2)
  const manyFiles = publicationFiles(makeItems(50));
  const batch1 = selectPublicationBatch(manyFiles, 0, limit);
  const batch2 = selectPublicationBatch(manyFiles, 1, limit);
  const batch3 = selectPublicationBatch(manyFiles, 2, limit);

  assert.equal(batch1.batchCount, 3);
  assert.equal(batch1.files.length, 24);
  assert.equal(batch1.zipFileName, 'sar-cards-batch-1.zip');

  assert.equal(batch2.batchIndex, 1);
  assert.equal(batch2.start, 24);
  assert.equal(batch2.files.length, 24);
  assert.equal(batch2.zipFileName, 'sar-cards-batch-2.zip');
  assert.deepEqual(
    batch2.files.map((f) => f.path),
    manyFiles.slice(24, 48).map((f) => f.path)
  );

  assert.equal(batch3.batchIndex, 2);
  assert.equal(batch3.start, 48);
  assert.equal(batch3.files.length, 2);
  assert.equal(batch3.zipFileName, 'sar-cards-batch-3.zip');

  // Out-of-range / NaN batch numbers and invalid maxPerRepo clamp safely without NaN
  assert.equal(selectPublicationBatch(manyFiles, -5, limit).batchIndex, 0);
  assert.equal(selectPublicationBatch(manyFiles, 99, limit).batchIndex, 2);
  assert.equal(selectPublicationBatch(manyFiles, Number.NaN, limit).batchIndex, 0);
  for (const badLimit of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const safe = selectPublicationBatch(manyFiles, 1, badLimit);
    assert.equal(safe.batchCount, 50);
    assert.equal(safe.batchIndex, 1);
    assert.equal(safe.start, 1);
    assert.equal(safe.files.length, 1);
    assert.equal(safe.zipFileName, 'sar-cards-batch-2.zip');
  }

  // Verify ZIP entries built for batch2 match batch2's manifest 1-to-1 and serialize valid .sarcard.json payloads
  const entries = publicationZipEntries(batch2.files);
  assert.deepEqual(
    entries.map((e) => e.path),
    batch2.files.map((f) => f.path)
  );
  const decoder = new TextDecoder();
  const parsedFirst = itemFromFile(JSON.parse(decoder.decode(entries[0].data)));
  assert.equal(parsedFirst.name, 'Effect 25');
  const parsedLast = itemFromFile(JSON.parse(decoder.decode(entries[entries.length - 1].data)));
  assert.equal(parsedLast.name, 'Effect 48');

  // Verify 5-locale exportBatch copy and SarLibraryPanel wiring
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
    assert.ok(
      typeof SAR_WORKSHOP_COPY[locale].exportBatch === 'string' &&
        SAR_WORKSHOP_COPY[locale].exportBatch.trim().length > 0,
      `missing exportBatch copy for ${locale}`
    );
  }
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/sarCard/SarLibraryPanel.tsx'), 'utf8');
  assert.match(panelSrc, /selectPublicationBatch\(files,\s*batch,\s*limit\)/);
  assert.match(panelSrc, /writeZip\(publicationZipEntries\(manifest\)\)/);
  assert.match(panelSrc, /downloadBlob\(writeZip\(publicationZipEntries\(manifest\)\),\s*activeBatch\.zipFileName\)/);
  assert.match(panelSrc, /setBatch\(Number\(e\.target\.value\)\);\s*setManual\(null\);\s*setCopied\(null\);\s*setZipError\(false\);/);
  assert.match(panelSrc, /onClick=\{exportBatchZip\}\s+title=\{activeBatch\.zipFileName\}/);
});
