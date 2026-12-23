import { parseRigManifest } from 'banana-live2d-player';
import { parseCreator } from '../characters/creator.ts';
import {
  parseExpressionSpec,
  parsePropSpec,
  parseRenderConfig,
  parseTransformSpec,
} from '../characters/packSpecParsers.ts';
import type {
  CharacterExpressionSpec,
  CharacterId,
  CharacterPack,
  CharacterPackCopy,
  CharacterPropSpec,
  CharacterTransformSpec,
  PackLocale,
} from '../characters/types.ts';
import { PACKAGE_LIMITS } from './packageProtocol.ts';
import {
  extractLocalZipEntries,
  isRuntimeAssetPath,
  LOCAL_PACK_LIMITS,
  LocalPackLimitError,
  normalizeEntryPath,
  type LocalPackageFileEntry,
} from './localZipEntries.ts';

export type { LocalPackageFileEntry } from './localZipEntries.ts';

export interface LocalCharacterParseOptions {
  readonly sourceId: string;
  readonly label: string;
  readonly reservedIds?: ReadonlySet<string>;
  readonly createObjectUrl: (bytes: Uint8Array, mime: string) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const MAX_LOCAL_CHARACTERS_PER_IMPORT = PACKAGE_LIMITS.maxCharactersPerRepo;
const SAFE_PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const OPTIONAL_LOCALES: readonly PackLocale[] = ['zh-TW', 'ja', 'ko'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const LOCAL_SAFE_PART_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:png|webp)$/i;

function resolveLocalPartSrc(rawSrc: string, localAssetUrls: ReadonlyMap<string, string>): string {
  const trimmed = rawSrc.trim();
  if (
    trimmed.includes('..') ||
    /[\\:?#%\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw new Error(`Unsafe local part path: "${rawSrc}"`);
  }
  if (trimmed.startsWith('/')) {
    throw new Error(`Absolute path not allowed in local rig: "${rawSrc}"`);
  }
  const stripped = trimmed.replace(/^(?:\.\/)+/, '');
  let rel = stripped;
  if (rel.startsWith('/')) {
    throw new Error(`Absolute path not allowed in local rig: "${rawSrc}"`);
  }
  const partsIdx = rel.lastIndexOf('/parts/');
  if (partsIdx >= 0) {
    rel = rel.slice(partsIdx + 1);
  }
  if (!LOCAL_SAFE_PART_PATH_RE.test(rel)) {
    throw new Error(`Invalid local part asset path: "${rawSrc}"`);
  }
  if (LOCAL_SAFE_PART_PATH_RE.test(stripped)) {
    const direct = localAssetUrls.get(trimmed);
    if (direct) return direct;
  }
  const byRel = localAssetUrls.get(rel) ?? localAssetUrls.get(rel.toLowerCase());
  if (byRel) return byRel;
  const slashIdx = rel.lastIndexOf('/');
  const baseName = slashIdx >= 0 ? rel.slice(slashIdx + 1) : rel;
  const byName = localAssetUrls.get(baseName) ?? localAssetUrls.get(baseName.toLowerCase());
  if (byName) return byName;
  throw new Error(`Missing local part texture for "${rawSrc}"`);
}

/**
 * Rewrites part `src` paths in a raw rig.json object to client-side `blob:` URLs
 * before handing the payload to `banana-live2d-player`'s `parseRigManifest`.
 */
export function resolveLocalRigAssets(
  rawRig: unknown,
  localAssetUrls: ReadonlyMap<string, string>
): unknown {
  if (!isRecord(rawRig) || !Array.isArray(rawRig.parts)) return rawRig;
  const parts = rawRig.parts.map((entry) => {
    if (!isRecord(entry) || typeof entry.src !== 'string') return entry;
    return {
      ...entry,
      src: resolveLocalPartSrc(entry.src, localAssetUrls),
    };
  });
  return { ...rawRig, parts };
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(`Invalid character pack field "${field}"`);
  }
  return v.trim();
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asSafeId(v: string, field: string): string {
  if (!SAFE_PACK_ID_RE.test(v)) {
    throw new Error(`Invalid character pack id "${v}" in "${field}"`);
  }
  return v.toLowerCase();
}

function parseCopy(raw: unknown, field: string): CharacterPackCopy {
  if (!isRecord(raw)) throw new Error(`Invalid i18n block "${field}"`);
  return {
    name: asNonEmptyString(raw.name, `${field}.name`),
    studioTitle: asNonEmptyString(raw.studioTitle, `${field}.studioTitle`),
    tagline: asNonEmptyString(raw.tagline, `${field}.tagline`),
    featureHint: asNonEmptyString(raw.featureHint, `${field}.featureHint`),
    keywords: asNonEmptyString(raw.keywords, `${field}.keywords`),
  };
}

function mimeForImagePath(path: string): string {
  return path.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png';
}

function dirOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function joinDir(dir: string, rel: string): string {
  return dir ? `${dir}/${rel}` : rel;
}

function decodeUtf8Json(bytes: Uint8Array, label: string): unknown {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`Invalid JSON in "${label}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

function parseLocalPackSpec(
  raw: unknown,
  sourcePath: string,
  packId: CharacterId,
  avatarUrls: readonly string[]
): Omit<CharacterPack, 'localSource'> {
  if (!isRecord(raw)) {
    throw new Error(`Invalid pack.json at "${sourcePath}": expected object`);
  }
  const schema = raw.schema;
  if (schema !== 1) {
    throw new Error(`Unsupported pack.json schema "${String(schema)}" at "${sourcePath}"`);
  }
  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 900;
  const accentRaw = asOptionalString(raw.accent);
  const accent = accentRaw && /^#[0-9a-fA-F]{6}$/.test(accentRaw) ? accentRaw : '#0284C7';
  const license = asOptionalString(raw.license) ?? 'Local Private Asset';
  const collection = asOptionalString(raw.collection);

  const rawAvatar = isRecord(raw.avatar) ? raw.avatar : {};
  const badgeStyle = rawAvatar.badgeStyle === 'icon' ? 'icon' : 'portrait';
  const render = parseRenderConfig(raw.render, sourcePath);

  const props: CharacterPropSpec[] = Array.isArray(raw.props)
    ? raw.props.map((item, idx) => parsePropSpec(item, `${sourcePath}.props[${idx}]`))
    : [];
  const transform: CharacterTransformSpec | undefined =
    raw.transform !== undefined ? parseTransformSpec(raw.transform, `${sourcePath}.transform`) : undefined;
  const expressions: CharacterExpressionSpec[] | undefined = Array.isArray(raw.expressions)
    ? raw.expressions.map((item, idx) => parseExpressionSpec(item, `${sourcePath}.expressions[${idx}]`))
    : undefined;

  if (!isRecord(raw.i18n)) {
    throw new Error(`Missing i18n map in ${sourcePath}`);
  }
  const i18n: Partial<Record<PackLocale, CharacterPackCopy>> & {
    'zh-CN': CharacterPackCopy;
    en: CharacterPackCopy;
  } = {
    'zh-CN': parseCopy(raw.i18n['zh-CN'], `${sourcePath}.i18n.zh-CN`),
    en: parseCopy(raw.i18n.en, `${sourcePath}.i18n.en`),
  };
  for (const loc of OPTIONAL_LOCALES) {
    if (raw.i18n[loc] !== undefined) {
      i18n[loc] = parseCopy(raw.i18n[loc], `${sourcePath}.i18n.${loc}`);
    }
  }

  return {
    schema: 1,
    creator: parseCreator(raw.creator),
    id: packId,
    order,
    ...(collection ? { collection } : {}),
    accent,
    assetBase: `local://${packId}`,
    rigUrl: `local://${packId}/rig.json`,
    avatar: {
      candidates: avatarUrls,
      badgeStyle,
    },
    render,
    props,
    ...(transform ? { transform } : {}),
    ...(expressions && expressions.length > 0 ? { expressions } : {}),
    license,
    i18n,
  };
}

/**
 * Pure boundary parser for local character pack archives or folder selections.
 * Discovers every directory containing both `pack.json` and `rig.json`, validates both at the
 * boundary, allocates `blob:` URLs only for runtime textures/avatars, and guarantees zero URL
 * leaks on failure.
 */
export function parseLocalCharacterFiles(
  entries: readonly LocalPackageFileEntry[],
  opts: LocalCharacterParseOptions
): CharacterPack[] {
  const byPath = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const norm = normalizeEntryPath(entry.path);
    if (!norm || !isRuntimeAssetPath(norm)) continue;
    if (entry.bytes.byteLength > LOCAL_PACK_LIMITS.fileBytes) continue;
    byPath.set(norm, entry.bytes);
  }

  // Discover candidate character directories containing pack.json + rig.json (or `rig` / `rigFile` from pack.json).
  const packPaths = Array.from(byPath.keys())
    .filter((p) => p === 'pack.json' || p.endsWith('/pack.json'))
    .sort();

  if (packPaths.length === 0) {
    throw new Error('No pack.json found in local character package');
  }

  const allocatedAll: string[] = [];
  const revokeList = (urls: readonly string[]) => {
    if (!opts.revokeObjectUrl) return;
    for (const u of urls) {
      try {
        opts.revokeObjectUrl(u);
      } catch {
        // Ignore teardown revoke errors
      }
    }
  };

  const usedIds = new Set<string>(opts.reservedIds ?? []);
  const packs: CharacterPack[] = [];

  try {
    for (const packPath of packPaths) {
      if (packs.length >= MAX_LOCAL_CHARACTERS_PER_IMPORT) break;
      const baseDir = dirOf(packPath);
      const rawPack = decodeUtf8Json(byPath.get(packPath)!, packPath);
      if (!isRecord(rawPack)) {
        throw new Error(`Invalid pack.json at "${packPath}"`);
      }

      const rawId = asSafeId(asNonEmptyString(rawPack.id, 'id'), `${packPath}:id`);
      const rigFile = asOptionalString(rawPack.rig) ?? asOptionalString(rawPack.rigFile) ?? 'rig.json';
      const rigPath = joinDir(baseDir, rigFile.replace(/^\.\//, ''));
      const rigBytes = byPath.get(rigPath);
      if (!rigBytes) continue;

      const rawRig = decodeUtf8Json(rigBytes, rigPath);
      let rawPackId = rawId;
      if (usedIds.has(rawPackId)) {
        rawPackId = `local:${rawId}`;
        let suffix = 2;
        while (usedIds.has(rawPackId)) {
          rawPackId = `local:${rawId}-${suffix++}`;
        }
      }
      usedIds.add(rawPackId);
      const packId = rawPackId as CharacterId;

      const packAllocated: string[] = [];
      const assetUrls = new Map<string, string>();
      const avatarUrls: string[] = [];
      const prefix = baseDir ? `${baseDir}/` : '';

      for (const [entryPath, bytes] of byPath.entries()) {
        if (prefix && !entryPath.startsWith(prefix)) continue;
        const rel = prefix ? entryPath.slice(prefix.length) : entryPath;
        if (!/\.(?:png|webp)$/i.test(rel)) continue;

        const blobUrl = opts.createObjectUrl(bytes, mimeForImagePath(rel));
        packAllocated.push(blobUrl);
        allocatedAll.push(blobUrl);

        const relLower = rel.toLowerCase();
        if (relLower === 'avatar.png' || relLower === 'avatar.webp') {
          avatarUrls.push(blobUrl);
        }
        assetUrls.set(rel, blobUrl);
        assetUrls.set(rel.toLowerCase(), blobUrl);
        const slashIdx = rel.lastIndexOf('/');
        if (slashIdx >= 0) {
          const baseName = rel.slice(slashIdx + 1);
          if (!assetUrls.has(baseName)) {
            assetUrls.set(baseName, blobUrl);
            assetUrls.set(baseName.toLowerCase(), blobUrl);
          }
        }
      }

      // Eager boundary validation of rig.json against local asset map so broken archives fail fast.
      parseRigManifest(resolveLocalRigAssets(rawRig, assetUrls), packId, {
        maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
        maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
      });

      const basePack = parseLocalPackSpec(rawPack, packPath, packId, avatarUrls);
      packs.push({
        ...basePack,
        localSource: {
          sourceId: `${opts.sourceId}:${packId}`,
          label: opts.label,
          rigJson: rawRig,
          assetUrls,
          revoke: () => revokeList(packAllocated),
        },
      });
    }

    if (packs.length === 0) {
      throw new Error('Found pack.json but no matching rig.json in local character package');
    }

    return packs;
  } catch (err) {
    revokeList(allocatedAll);
    throw err;
  }
}

export function browserCreateObjectUrl(bytes: Uint8Array, mime: string): string {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return URL.createObjectURL(new Blob([copy], { type: mime }));
}

function browserRevokeObjectUrl(url: string): void {
  URL.revokeObjectURL(url);
}

interface LocalZipWorkerReply {
  readonly entries?: LocalPackageFileEntry[];
  readonly limit?: { kind: LocalPackLimitError['kind']; limit: number; path?: string };
  readonly message?: string;
}

/** Inflates the archive in a dedicated worker so a hostile ZIP cannot block the page. */
function extractLocalZipEntriesInWorker(file: Blob): Promise<LocalPackageFileEntry[]> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./localZipWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return extractLocalZipEntries(file);
  }
  return new Promise<LocalPackageFileEntry[]>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<LocalZipWorkerReply>) => {
      const { entries, limit, message } = e.data ?? {};
      if (entries) resolve(entries);
      else if (limit) reject(new LocalPackLimitError(limit.kind, limit.limit, limit.path));
      else reject(new Error(message ?? 'Failed to read local character ZIP'));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      reject(new Error(e.message || 'Failed to read local character ZIP'));
    };
    worker.onmessageerror = () => {
      reject(new Error('Failed to decode local character ZIP worker response'));
    };
    worker.postMessage(file);
  }).finally(() => worker.terminate());
}

/**
 * Loads one or more character packs from a local `.zip` file completely client-side (zero upload).
 * Only runtime files (`.json` / `.png` / `.webp`) are inflated, off the main thread, under
 * `LOCAL_PACK_LIMITS`; non-runtime files (e.g. `.psd`, `.mp4`, `__MACOSX`) are skipped.
 */
export async function loadLocalCharacterZip(
  file: Blob & { name?: string },
  reservedIds?: ReadonlySet<string>
): Promise<CharacterPack[]> {
  const entries =
    typeof Worker === 'undefined'
      ? await extractLocalZipEntries(file)
      : await extractLocalZipEntriesInWorker(file);
  const label = file.name || 'local-character.zip';
  return parseLocalCharacterFiles(entries, {
    sourceId: `zip:${label}:${Date.now()}`,
    label,
    reservedIds,
    createObjectUrl: browserCreateObjectUrl,
    revokeObjectUrl: browserRevokeObjectUrl,
  });
}

/**
 * Loads one or more character packs from a local folder (`<input webkitdirectory>` or file list)
 * completely client-side (zero upload).
 */
export async function loadLocalCharacterFolder(
  files: FileList | readonly File[],
  reservedIds?: ReadonlySet<string>
): Promise<CharacterPack[]> {
  const picked: { path: string; file: File }[] = [];
  let totalBytes = 0;
  let label = 'local-folder';
  for (const f of Array.from(files)) {
    const relPath = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (label === 'local-folder' && relPath.includes('/')) {
      label = relPath.split('/')[0] || label;
    }
    const norm = normalizeEntryPath(relPath);
    if (!norm || !isRuntimeAssetPath(norm)) continue;
    if (f.size > LOCAL_PACK_LIMITS.fileBytes) continue;
    if (picked.length >= LOCAL_PACK_LIMITS.entries) {
      throw new LocalPackLimitError('entries', LOCAL_PACK_LIMITS.entries);
    }
    totalBytes += f.size;
    if (totalBytes > LOCAL_PACK_LIMITS.totalBytes) {
      throw new LocalPackLimitError('totalBytes', LOCAL_PACK_LIMITS.totalBytes);
    }
    picked.push({ path: norm, file: f });
  }
  const entries: LocalPackageFileEntry[] = [];
  for (const { path, file } of picked) {
    entries.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return parseLocalCharacterFiles(entries, {
    sourceId: `folder:${label}:${Date.now()}`,
    label,
    reservedIds,
    createObjectUrl: browserCreateObjectUrl,
    revokeObjectUrl: browserRevokeObjectUrl,
  });
}
