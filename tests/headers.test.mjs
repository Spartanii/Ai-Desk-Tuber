import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  assertValidCloudflareHeaders,
  matchCloudflarePath,
  resolveCloudflareHeaders,
  validateCloudflareHeaders,
} from '../scripts/deploy/cfHeaders.mjs';

const PUBLIC_HEADERS_PATH = fileURLToPath(new URL('../public/_headers', import.meta.url));
const WRANGLER_CONFIG_PATH = fileURLToPath(new URL('../config/wrangler.jsonc', import.meta.url));

test('public/_headers satisfies Cloudflare merge-semantics invariants', () => {
  const content = fs.readFileSync(PUBLIC_HEADERS_PATH, 'utf8');
  const { rules } = assertValidCloudflareHeaders(content);

  const optWebpHeaders = resolveCloudflareHeaders(rules, '/assets/opt/model/parts/face.12345678.webp');
  assert.equal(optWebpHeaders.get('cache-control')?.length, 1);
  assert.match(optWebpHeaders.get('cache-control')[0], /\bimmutable\b/i);
  assert.equal(optWebpHeaders.get('x-content-type-options')?.[0], 'nosniff');

  const rootHeaders = resolveCloudflareHeaders(rules, '/');
  assert.equal(rootHeaders.get('cache-control'), undefined);

  const rigHeaders = resolveCloudflareHeaders(rules, '/model/rig.json');
  assert.equal(rigHeaders.get('cache-control'), undefined);

  const zipHeaders = resolveCloudflareHeaders(rules, '/downloads/langcore-source.zip');
  assert.equal(zipHeaders.get('cache-control')?.length, 1);
  assert.doesNotMatch(zipHeaders.get('cache-control')[0], /\bimmutable\b/i);
});

test('Cloudflare path matcher handles * splats and :param segments accurately', () => {
  assert.equal(matchCloudflarePath('/assets/*', '/assets/app.abc123.js'), true);
  assert.equal(matchCloudflarePath('/assets/*', '/assets/opt/model/parts/face.12345678.webp'), true);
  assert.equal(matchCloudflarePath('/assets/*', '/assets2/app.js'), false);

  assert.equal(matchCloudflarePath('/characters/:id/rig.json', '/characters/seria/rig.json'), true);
  assert.equal(matchCloudflarePath('/characters/:id/rig.json', '/characters/seria/parts/face.png'), false);
  assert.equal(matchCloudflarePath('/characters/:id/*', '/characters/seria/parts/face.png'), true);
  assert.equal(matchCloudflarePath('https://*.pages.dev/*', '/assets/app.js'), true);
  assert.equal(matchCloudflarePath('https://*.pages.dev/assets/*', '/assets/app.js'), true);
  assert.equal(matchCloudflarePath('https://*.pages.dev/assets/*', '/model/rig.json'), false);
});

test('validator rejects Cache-Control on /* and duplicate Cache-Control merge conflicts', () => {
  const duplicateViaCatchAll = `
/*
  X-Content-Type-Options: nosniff
  Cache-Control: public, max-age=60

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
  const res1 = validateCloudflareHeaders(duplicateViaCatchAll);
  assert.equal(res1.valid, false);
  assert.ok(res1.errors.some((e) => e.includes('Catch-all rule "/*"')));
  assert.ok(res1.errors.some((e) => e.includes('merged Cache-Control headers')));

  const overlappingAssetBlocks = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/assets/opt/*
  Cache-Control: public, max-age=31536000, immutable
`;
  const res2 = validateCloudflareHeaders(overlappingAssetBlocks);
  assert.equal(res2.valid, false);
  assert.ok(res2.errors.some((e) => e.includes('/assets/opt/model/parts/face.12345678.webp') && e.includes('2 merged Cache-Control')));
});

test('validator rejects immutable on unversioned paths', () => {
  const immutableRig = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/model/rig.json
  Cache-Control: public, max-age=31536000, immutable
`;
  const res1 = validateCloudflareHeaders(immutableRig);
  assert.equal(res1.valid, false);
  assert.ok(res1.errors.some((e) => e.includes('immutable') && e.includes('/model/rig.json')));

  const immutableDownloads = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/downloads/*
  Cache-Control: public, max-age=86400, immutable
`;
  const res2 = validateCloudflareHeaders(immutableDownloads);
  assert.equal(res2.valid, false);
  assert.ok(res2.errors.some((e) => e.includes('immutable') && e.includes('/downloads')));
});

test('resolver honors Cloudflare ! Header detach syntax', () => {
  const withDetach = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/assets/special.js
  ! Cache-Control
  Cache-Control: public, max-age=60
`;
  const res = validateCloudflareHeaders(withDetach);
  assert.equal(res.valid, true, res.errors.join('\n'));
  const special = resolveCloudflareHeaders(res.rules, '/assets/special.js');
  assert.deepEqual(special.get('cache-control'), ['public, max-age=60']);
});

test('validator catches cross-splat overlaps, /** catch-all, unindented headers, and /assets/../ traversal', () => {
  const crossSplat = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/a/*/b
  Cache-Control: public, max-age=60

/a/x/*
  Cache-Control: public, max-age=120
`;
  const resCross = validateCloudflareHeaders(crossSplat);
  assert.equal(resCross.valid, false);
  assert.ok(resCross.errors.some((e) => e.includes('/a/x/b') && e.includes('2 merged Cache-Control')));

  const crossSuffix = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/downloads/*
  Cache-Control: public, max-age=3600

/*.svg
  Cache-Control: public, max-age=60
`;
  const resSuffix = validateCloudflareHeaders(crossSuffix);
  assert.equal(resSuffix.valid, false);
  assert.ok(resSuffix.errors.some((e) => e.includes('2 merged Cache-Control')));

  const doubleStarCatchAll = `
/**
  Cache-Control: public, max-age=60

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
  const resDoubleStar = validateCloudflareHeaders(doubleStarCatchAll);
  assert.equal(resDoubleStar.valid, false);
  assert.ok(resDoubleStar.errors.some((e) => e.includes('Catch-all rule "/**"')));

  const unindentedHeader = `
/assets/*
Cache-Control: public, max-age=31536000, immutable
`;
  const resUnindented = validateCloudflareHeaders(unindentedHeader);
  assert.equal(resUnindented.valid, false);
  assert.ok(resUnindented.errors.some((e) => /Unindented header/i.test(e)));

  const wildcardHostAndParam = `
https://*.pages.dev/assets/*
  Cache-Control: public, max-age=31536000, immutable

/:section/info.json
  X-Custom-Param: ok
`;
  const resWildcard = validateCloudflareHeaders(wildcardHostAndParam);
  assert.equal(resWildcard.valid, true, resWildcard.errors.join('\n'));

  const assetsTraversal = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/assets/../model/rig.json
  Cache-Control: public, max-age=31536000, immutable
`;
  const resTraversal = validateCloudflareHeaders(assetsTraversal);
  assert.equal(resTraversal.valid, false);
  assert.ok(resTraversal.errors.some((e) => e.includes('immutable') && e.includes('/assets/../model/rig.json')));
});

test('config/wrangler.jsonc keeps SPA fallback and worker-first /api/* routing', (t) => {
  if (!fs.existsSync(WRANGLER_CONFIG_PATH)) {
    t.skip('config/wrangler.jsonc is not present in this snapshot');
    return;
  }

  const raw = fs.readFileSync(WRANGLER_CONFIG_PATH, 'utf8');
  const { config, error } = ts.parseConfigFileTextToJson(WRANGLER_CONFIG_PATH, raw);
  assert.equal(error, undefined, `Failed to parse config/wrangler.jsonc: ${error?.messageText}`);

  assert.equal(
    config?.assets?.not_found_handling,
    'single-page-application',
    'wrangler.jsonc assets.not_found_handling must be "single-page-application"'
  );
  assert.ok(
    Array.isArray(config?.assets?.run_worker_first) &&
      config.assets.run_worker_first.includes('/api/*'),
    'wrangler.jsonc assets.run_worker_first must include "/api/*"'
  );
});
