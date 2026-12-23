import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  filterPetCharacterPacks,
  parsePetPackIds,
  resolvePetInitialCharacterId,
} from '../src/characters/petPackFilter.ts';

const require = createRequire(import.meta.url);
const { createPetStaticHandler } = require('../scripts/petStaticServer.cjs');

function tempDir(t, prefix = 'pet-packaging-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function request(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'GET', agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('portable pack scope keeps only requested known characters and preserves registry order', () => {
  const allPacks = [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }];
  assert.equal(parsePetPackIds(null), null);
  assert.equal(parsePetPackIds(' , , '), null);
  assert.deepEqual([...parsePetPackIds('beta,alpha,missing')], ['beta', 'alpha', 'missing']);

  assert.deepEqual(
    filterPetCharacterPacks(allPacks, 'gamma,alpha,missing').map((pack) => pack.id),
    ['alpha', 'gamma']
  );
  // No scope keeps the full desktop-studio registry. An invalid scope must not brick the pet UI.
  assert.deepEqual(filterPetCharacterPacks(allPacks, null).map((pack) => pack.id), ['alpha', 'beta', 'gamma']);
  assert.deepEqual(filterPetCharacterPacks(allPacks, 'missing').map((pack) => pack.id), ['alpha', 'beta', 'gamma']);
});

test('initial pet character stays inside the scoped pack list', () => {
  const packs = [{ id: 'alpha' }, { id: 'beta' }];
  assert.equal(resolvePetInitialCharacterId('beta', packs, 'all-default'), 'beta');
  assert.equal(resolvePetInitialCharacterId('not-bundled', packs, 'all-default'), 'alpha');
  assert.equal(resolvePetInitialCharacterId(null, packs, 'all-default'), 'alpha');
  assert.equal(resolvePetInitialCharacterId('missing', [], 'all-default'), 'all-default');
});

test('shared pet static server serves SPA routes, returns real 404 for missing assets, and blocks traversal', async (t) => {
  const parent = tempDir(t);
  const distDir = path.join(parent, 'dist');
  const siblingSecret = path.join(parent, 'dist-secret', 'secret.txt');
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.dirname(siblingSecret), { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>Pet</title>', 'utf8');
  fs.writeFileSync(path.join(distDir, 'assets', 'app.js'), 'export const ok = true;', 'utf8');
  fs.writeFileSync(path.join(distDir, 'assets', 'part.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(siblingSecret, 'TOP-SECRET', 'utf8');

  const server = http.createServer(createPetStaticHandler(distDir));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const home = await request(port, '/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /^text\/html/);
  assert.match(home.text, /<title>Pet<\/title>/);

  const spaRoute = await request(port, '/some/client/route');
  assert.equal(spaRoute.status, 200);
  assert.match(spaRoute.text, /<title>Pet<\/title>/);

  const js = await request(port, '/assets/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /^text\/javascript/);
  assert.equal(js.headers['cache-control'], 'no-cache');

  const png = await request(port, '/assets/part.png');
  assert.equal(png.status, 200);
  assert.equal(png.headers['content-type'], 'image/png');

  for (const missingAsset of ['/assets/missing.js', '/assets/missing.png', '/missing.json']) {
    const missing = await request(port, missingAsset);
    assert.equal(missing.status, 404, `${missingAsset} must not fall back to index.html`);
    assert.doesNotMatch(missing.text, /<title>Pet<\/title>/);
  }

  const api = await request(port, '/api/presence');
  assert.equal(api.status, 204);
  assert.equal(api.text, '');

  const traversal = await request(port, '/..%2Fdist-secret%2Fsecret.txt');
  assert.equal(traversal.status, 403);
  assert.equal(traversal.text.includes('TOP-SECRET'), false);
});
