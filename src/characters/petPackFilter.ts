import type { CharacterPack } from './types';

/**
 * Parses the optional `?packs=id1,id2` scope used by the standalone pet build.
 * With no scope, every normally registered pack remains available.
 */
export function parsePetPackIds(rawPackIds: string | null | undefined): ReadonlySet<string> | null {
  const ids = String(rawPackIds ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

export function filterPetCharacterPacks(
  allPacks: readonly CharacterPack[],
  rawPackIds: string | null | undefined
): readonly CharacterPack[] {
  const allowedIds = parsePetPackIds(rawPackIds);
  if (!allowedIds) return allPacks;
  const filtered = allPacks.filter((pack) => allowedIds.has(pack.id));
  return filtered.length > 0 ? filtered : allPacks;
}

export function resolvePetInitialCharacterId(
  requestedId: string | null | undefined,
  availablePacks: readonly CharacterPack[],
  fallbackId: string
): string {
  const requested = requestedId
    ? availablePacks.find((pack) => pack.id === requestedId)
    : undefined;
  return requested?.id ?? availablePacks[0]?.id ?? fallbackId;
}
