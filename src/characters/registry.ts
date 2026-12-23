import { parseCreator } from './creator';
import {
  parseExpressionSpec,
  parsePropSpec,
  parseRenderConfig,
  parseTransformSpec,
} from './packSpecParsers';
import type {
  CharacterExpressionSpec,
  CharacterId,
  CharacterPack,
  CharacterPackCopy,
  CharacterPropSpec,
  CharacterTransformSpec,
  PackLocale,
} from './types';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(`Invalid character pack field "${field}"`);
  }
  return v;
}

function asNumber(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Invalid character pack numeric field "${field}"`);
  }
  return v;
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

function parseCharacterPack(raw: unknown, sourcePath: string): CharacterPack {
  if (!isRecord(raw)) {
    throw new Error(`Character pack ${sourcePath} must export an object`);
  }
  if (raw.schema !== 1) {
    throw new Error(`Unsupported character pack schema in ${sourcePath}`);
  }
  const id = asNonEmptyString(raw.id, `${sourcePath}.id`) as CharacterId;
  const order = asNumber(raw.order, `${sourcePath}.order`);
  const accent = asNonEmptyString(raw.accent, `${sourcePath}.accent`);
  const assetBase = asNonEmptyString(raw.assetBase, `${sourcePath}.assetBase`).replace(/\/+$/, '');
  const rigFile = typeof raw.rig === 'string' && raw.rig.length > 0 ? raw.rig : 'rig.json';
  const license = typeof raw.license === 'string' ? raw.license : 'All Rights Reserved';
  let collection: string | undefined;
  if (raw.collection !== undefined) {
    if (typeof raw.collection !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(raw.collection)) {
      throw new Error(`Invalid collection in ${sourcePath}`);
    }
    collection = raw.collection;
  }

  if (!isRecord(raw.avatar) || !Array.isArray(raw.avatar.candidates) || raw.avatar.candidates.length === 0) {
    throw new Error(`Invalid avatar config in ${sourcePath}`);
  }
  const candidates = raw.avatar.candidates.map((c, i) => {
    const rel = asNonEmptyString(c, `${sourcePath}.avatar.candidates[${i}]`);
    return rel.startsWith('./') || rel.startsWith('/') ? rel : `${assetBase}/${rel}`;
  });
  const badgeStyle = raw.avatar.badgeStyle === 'icon' ? 'icon' : 'portrait';
  const render = parseRenderConfig(raw.render, sourcePath);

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
  for (const loc of ['zh-TW', 'ja', 'ko'] as const) {
    if (raw.i18n[loc] !== undefined) {
      i18n[loc] = parseCopy(raw.i18n[loc], `${sourcePath}.i18n.${loc}`);
    }
  }

  const props: CharacterPropSpec[] = Array.isArray(raw.props)
    ? raw.props.map((item, idx) => parsePropSpec(item, `${sourcePath}.props[${idx}]`))
    : [];
  const transform =
    raw.transform !== undefined
      ? parseTransformSpec(raw.transform, `${sourcePath}.transform`)
      : undefined;
  const expressions: CharacterExpressionSpec[] | undefined =
    raw.expressions !== undefined
      ? (() => {
          if (!Array.isArray(raw.expressions)) {
            throw new Error(`Invalid expressions list in ${sourcePath}`);
          }
          const seenIds = new Set<string>();
          return raw.expressions.map((item, idx) => {
            const spec = parseExpressionSpec(item, `${sourcePath}.expressions[${idx}]`);
            if (seenIds.has(spec.id)) {
              throw new Error(`Duplicate expression id "${spec.id}" in ${sourcePath}`);
            }
            seenIds.add(spec.id);
            return spec;
          });
        })()
      : undefined;

  return {
    schema: 1,
    creator: parseCreator(raw.creator),
    id,
    order,
    disabled: raw.disabled === true,
    collection,
    accent,
    assetBase,
    rigUrl: `${assetBase}/${rigFile}`,
    avatar: { candidates, badgeStyle },
    render,
    props,
    ...(transform ? { transform } : {}),
    ...(expressions && expressions.length > 0 ? { expressions } : {}),
    license,
    i18n,
  };
}

const rawPackModules = import.meta.glob('./*/pack.json', {
  eager: true,
  import: 'default',
});

const parsedPacks: CharacterPack[] = Object.entries(rawPackModules)
  .map(([path, mod]) => parseCharacterPack(mod, path))
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

if (parsedPacks.length === 0) {
  throw new Error('No character packs found under src/characters/*/pack.json');
}

/** Vite inlines this at build time. Unset / any value other than true|1 hides Dafeiyu. */
function envFlagEnabled(value: string | boolean | undefined): boolean {
  return value === true || value === 'true' || value === '1';
}

function isPackEnabled(pack: CharacterPack): boolean {
  if (pack.disabled) return false;
  if (pack.id === 'dafeiyu') {
    return envFlagEnabled(import.meta.env.VITE_SHOW_DAFEIYU);
  }
  return true;
}

const visiblePacks = parsedPacks.filter(isPackEnabled);
if (visiblePacks.length === 0) {
  throw new Error('All character packs are disabled by environment flags');
}

const packById = new Map<CharacterId, CharacterPack>();
for (const pack of visiblePacks) {
  if (packById.has(pack.id)) {
    throw new Error(`Duplicate character pack id "${pack.id}"`);
  }
  packById.set(pack.id, pack);
}

const remotePackById = new Map<CharacterId, CharacterPack>();
const registryListeners = new Set<() => void>();
let cachedAllPacks: readonly CharacterPack[] = visiblePacks;

function rebuildAllPacksCache(): void {
  const remotes = Array.from(remotePackById.values()).sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id)
  );
  cachedAllPacks = [...visiblePacks, ...remotes];
  for (const listener of registryListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so registry stays consistent
    }
  }
}

export const CHARACTER_PACKS: readonly CharacterPack[] = visiblePacks;
export const DEFAULT_CHARACTER_ID: CharacterId = visiblePacks[0].id;

export function getAllCharacterPacks(): readonly CharacterPack[] {
  return cachedAllPacks;
}

function safeRevokeLocal(pack: CharacterPack | undefined): void {
  if (!pack?.localSource) return;
  try {
    pack.localSource.revoke();
  } catch {
    // Ignore revoke errors during teardown
  }
}

function nextUniqueLocalId(rawId: string, taken: (id: string) => boolean): CharacterId {
  if (!taken(rawId)) return rawId as CharacterId;
  const base = rawId.startsWith('local:') ? rawId : `local:${rawId}`;
  let candidate = base;
  let suffix = 2;
  while (taken(candidate)) {
    candidate = `${base}-${suffix++}`;
  }
  return candidate as CharacterId;
}

/**
 * Re-deduplicates imported local pack IDs against the live registry right before registration
 * so concurrent async imports never overwrite an already-registered pack or guest pack.
 */
export function deduplicateLocalCharacterPacks(
  packs: readonly CharacterPack[],
  isIdTaken: (id: string) => boolean = (id) => Boolean(findCharacterPack(id))
): CharacterPack[] {
  const claimed = new Set<string>();
  const taken = (id: string) => claimed.has(id) || isIdTaken(id);
  return packs.map((pack) => {
    const uniqueId = nextUniqueLocalId(pack.id, taken);
    claimed.add(uniqueId);
    return uniqueId === pack.id ? pack : { ...pack, id: uniqueId };
  });
}

export function registerRemoteCharacterPacks(packs: readonly CharacterPack[]): void {
  let changed = false;
  for (const pack of packs) {
    if (packById.has(pack.id)) {
      // Never shadow built-in character packs; release local blob URLs on skipped entries.
      safeRevokeLocal(pack);
      continue;
    }
    const existing = remotePackById.get(pack.id);
    if (
      existing &&
      existing !== pack &&
      existing.localSource &&
      existing.localSource !== pack.localSource
    ) {
      safeRevokeLocal(existing);
    }
    remotePackById.set(pack.id, pack);
    changed = true;
  }
  if (changed) rebuildAllPacksCache();
}

export function unregisterRemoteCharacterPacks(repoSpec: string): void {
  let changed = false;
  for (const [id, pack] of remotePackById.entries()) {
    if (pack.remoteSource?.repoSpec === repoSpec) {
      remotePackById.delete(id);
      changed = true;
    }
  }
  if (changed) rebuildAllPacksCache();
}

export function unregisterLocalCharacterPack(packId: CharacterId): boolean {
  const existing = remotePackById.get(packId);
  if (!existing?.localSource) return false;
  remotePackById.delete(packId);
  safeRevokeLocal(existing);
  rebuildAllPacksCache();
  return true;
}

export function getLocalCharacterPacks(): readonly CharacterPack[] {
  return Array.from(remotePackById.values())
    .filter((p) => Boolean(p.localSource))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function subscribeCharacterPacks(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

export function findCharacterPack(rawId: string | undefined): CharacterPack | undefined {
  if (!rawId) return undefined;
  return packById.get(rawId as CharacterId) ?? remotePackById.get(rawId as CharacterId);
}

export function getCharacterPack(id: CharacterId): CharacterPack {
  const found = packById.get(id) ?? remotePackById.get(id);
  if (!found) {
    throw new Error(`Unknown character pack id: ${id}`);
  }
  return found;
}

export function getNextCharacterId(current: CharacterId): CharacterId {
  const all = cachedAllPacks;
  const idx = all.findIndex((p) => p.id === current);
  return all[(idx + 1) % all.length].id;
}

export function resolvePackCopy(pack: CharacterPack, locale: PackLocale): CharacterPackCopy {
  return pack.i18n[locale] ?? pack.i18n.en ?? pack.i18n['zh-CN'];
}

export function resolvePropLabel(prop: CharacterPropSpec, locale: PackLocale): string {
  return prop.label[locale] ?? prop.label.en ?? prop.label['zh-CN'];
}

export function resolveTransformLabel(
  transform: CharacterTransformSpec,
  locale: PackLocale
): string {
  return transform.label[locale] ?? transform.label.en ?? transform.label['zh-CN'];
}
