import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { zipSync, type Zippable } from 'fflate';
import type { Plugin } from 'vite';

const archive = 'downloads/langcore-source.zip';
const readme = 'docs/SOURCE_ZIP.txt';
const cachePath = 'node_modules/.tmp/langcore-source-archive.cache';
const cacheSchema = 'langcore-source-archive-v1';
const maxZipBytes = 25 * 1024 * 1024;
const rootFiles = new Set([
  'LICENSE', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'pyproject.toml', 'uv.lock', '.python-version',
  'index.html', 'tsconfig.json', '.gitignore',
  'config/vite.config.ts', 'config/sourceArchive.ts', 'config/wrangler.jsonc', 'config/env.example',
  'docs/ASSETS_LICENSE.md', 'public/_headers', 'public/manifest.webmanifest',
  'public/model/NOTICE.txt', 'public/model/rig.json', 'public/model/avatar.png',
  'public/mediapipe/face_landmarker.task',
  'scripts/texture-viewer/index.html',
  'src/workshop/pieces.json', 'src/sarCard/HOLO_CARD_3D_LICENSE.txt', 'src/export/vtsKit/get-vts-kit.py',
  'src/characters/langcore/pack.json',
]);

function include(path: string): boolean {
  if (rootFiles.has(path)) return true;
  if (path.startsWith('src/characters/')) return /^src\/characters\/[^/]+\.ts$/.test(path);
  if (path.startsWith('scripts/recipes/')) return false;
  // These suites require the omitted artwork, demo documentation or additional rigs.
  if (/^tests\/(sourceArchive|aiGirlsRecipe|characterCollection|workshopIndex|outfitAccessories)\.test\.mjs$/.test(path)) return false;
  return /^(src|electron|server|scripts|tests)\/[\w./-]+\.(tsx?|mts|[cm]js|glsl|css|py|md)$/.test(path)
    || /^scripts\/nb3-batch-split\/prompts\/\w+\.txt$/.test(path);
}

function files() {
  if (existsSync('.git')) {
    return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
      .split('\0')
      .filter((p) => include(p) && existsSync(p));
  }
  // Some hosted builders provide a clean source snapshot without Git metadata.
  return [...rootFiles, ...['src', 'electron', 'server', 'scripts', 'tests']
    .flatMap(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .map(file => dir + '/' + file.replaceAll('\\', '/')))
    .filter(file => !rootFiles.has(file) && include(file))];
}

function readCachedArchive(key: string): { source: Uint8Array; version: string } | null {
  try {
    if (!existsSync(cachePath)) return null;
    const raw = readFileSync(cachePath);
    if (raw.length < 4) return null;
    const metaLen = raw.readUInt32BE(0);
    if (metaLen <= 0 || 4 + metaLen > raw.length) return null;
    const meta = JSON.parse(raw.subarray(4, 4 + metaLen).toString('utf8')) as {
      schema?: string;
      key?: string;
      version?: string;
    };
    if (meta.schema !== cacheSchema || meta.key !== key || typeof meta.version !== 'string') return null;
    const zipBytes = raw.subarray(4 + metaLen);
    if (zipBytes.length === 0 || zipBytes.length > maxZipBytes) return null;
    const actualVersion = createHash('sha256').update(zipBytes).digest('hex').slice(0, 12);
    if (actualVersion !== meta.version) return null;
    return { source: new Uint8Array(zipBytes), version: actualVersion };
  } catch {
    return null;
  }
}

function writeCachedArchive(key: string, version: string, zipBytes: Uint8Array): void {
  const tmpPath = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const metaBuf = Buffer.from(JSON.stringify({ schema: cacheSchema, key, version }), 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(metaBuf.length, 0);
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(tmpPath, Buffer.concat([lenBuf, metaBuf, Buffer.from(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength)]));
    renameSync(tmpPath, cachePath);
  } catch {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cache cleanup failures
    }
  }
}

export function sourceArchive(): Plugin {
  let source: Uint8Array | undefined;
  let instructions: string;
  return {
    name: 'langcore-source-archive',
    apply: 'build',
    config() {
      // A downloaded single-character project must not publish its user's source.
      if (!existsSync(readme)) return;
      instructions = readFileSync(readme, 'utf8');
      const prefix = 'langcore-live2d-studio/';
      // Only include textures referenced by this rig, never every image in the directory.
      const rig = JSON.parse(readFileSync('public/model/rig.json', 'utf8'));
      const paths = new Set(files());
      for (const part of rig.parts) {
        if (!/^\.\/model\/parts\/\w+\.png$/.test(part.src)) throw new Error('Invalid model texture: ' + part.src);
        paths.add('public/' + part.src.slice(2));
      }
      for (const path of rootFiles) {
        if (!paths.has(path)) throw new Error('Missing source file: ' + path);
      }

      const sortedPaths = [...paths].sort();
      const useCache = process.env.SOURCE_ARCHIVE_NO_CACHE !== '1' && existsSync('node_modules');
      const keyHash = useCache ? createHash('sha256').update(cacheSchema).update('\0').update(instructions).update('\0') : null;
      const buffers = new Map<string, Buffer>();
      for (const path of sortedPaths) {
        if (!lstatSync(path).isFile()) throw new Error('Invalid archive file: ' + path);
        const data = readFileSync(path);
        buffers.set(path, data);
        if (keyHash) {
          keyHash.update(path).update('\0').update(String(data.length)).update('\0').update(data).update('\0');
        }
      }

      const cacheKey = keyHash ? keyHash.digest('hex') : null;
      if (cacheKey) {
        const cached = readCachedArchive(cacheKey);
        if (cached) {
          source = cached.source;
          return { define: { 'import.meta.env.VITE_SOURCE_ZIP': JSON.stringify('./' + archive + '?v=' + cached.version) } };
        }
      }

      const entries: Zippable = {};
      for (const path of sortedPaths) {
        entries[prefix + path] = buffers.get(path)!;
      }
      entries[prefix + 'README.txt'] = Buffer.from(instructions);
      source = zipSync(entries, { level: 6, mtime: new Date(2020, 0, 1) });
      if (source.length > maxZipBytes) throw new Error('Source ZIP exceeds 25 MiB');
      const version = createHash('sha256').update(source).digest('hex').slice(0, 12);
      if (cacheKey) {
        writeCachedArchive(cacheKey, version, source);
      }
      return { define: { 'import.meta.env.VITE_SOURCE_ZIP': JSON.stringify('./' + archive + '?v=' + version) } };
    },
    generateBundle() {
      if (!source) return;
      this.emitFile({ type: 'asset', fileName: archive, source });
      this.emitFile({ type: 'asset', fileName: 'downloads/README.txt', source: instructions });
    },
  };
}
