import { parseGitHubRepoSpec } from '../accessories/githubAccessoryRepo.ts';
import { itemFileName, itemSlug, itemToFile, type SarItem } from './sarPresets.ts';

export interface PublicationFile {
  it: SarItem;
  path: string;
}

export interface PublicationZipEntry {
  path: string;
  data: Uint8Array;
}

export interface PublicationBatch {
  /** Zero-based clamped batch index. */
  batchIndex: number;
  /** Total number of batches (0 when `allFiles` is empty). */
  batchCount: number;
  /** Zero-based start offset into `allFiles`. */
  start: number;
  /** Entries belonging strictly to the selected batch (aligned with `langcore.json` `sarCards`). */
  files: PublicationFile[];
  /** Suggested ZIP filename (`sar-cards.zip` for a single batch, `sar-cards-batch-<n>.zip` when batched). */
  zipFileName: string;
}

/** A ZIP entry, the manifest and the share link must all refer to exactly the same file. */
export function publicationFiles(items: readonly SarItem[]): PublicationFile[] {
  const paths = new Set<string>();
  return items.map((it) => {
    const name = itemFileName(it);
    let path = 'sar-cards/' + name;
    for (let i = 2; paths.has(path); i++) path = `sar-cards/${i}-${name}`;
    paths.add(path);
    return { it, path };
  });
}

/**
 * Slices published files into a repo-sized batch (`<= maxPerRepo`) so the `"sarCards"` snippet,
 * share-link target list, and downloaded ZIP archive always contain the exact same files.
 */
export function selectPublicationBatch(
  allFiles: readonly PublicationFile[],
  requestedBatch: number,
  maxPerRepo: number
): PublicationBatch {
  const limit = Number.isFinite(maxPerRepo) && maxPerRepo >= 1 ? Math.floor(maxPerRepo) : 1;
  if (allFiles.length === 0) {
    return {
      batchIndex: 0,
      batchCount: 0,
      start: 0,
      files: [],
      zipFileName: 'sar-cards.zip',
    };
  }
  const batchCount = Math.ceil(allFiles.length / limit);
  const safeRequested = Number.isFinite(requestedBatch) ? Math.floor(requestedBatch) : 0;
  const batchIndex = Math.max(0, Math.min(safeRequested, batchCount - 1));
  const start = batchIndex * limit;
  const files = allFiles.slice(start, start + limit);
  const zipFileName = batchCount > 1 ? `sar-cards-batch-${batchIndex + 1}.zip` : 'sar-cards.zip';
  return { batchIndex, batchCount, start, files, zipFileName };
}

/** Encodes a publication batch's items into UTF-8 ZIP entries whose paths match the manifest. */
export function publicationZipEntries(files: readonly PublicationFile[]): PublicationZipEntry[] {
  const encoder = new TextEncoder();
  return files.map(({ it, path }) => ({ path, data: encoder.encode(itemToFile(it)) }));
}

export function publishedCardUrl(base: string, repo: string, path: string): string | null {
  const parsed = parseGitHubRepoSpec(repo);
  if (!parsed || !path) return null;
  const url = new URL(base);
  url.search = '';
  url.hash = '';
  url.searchParams.set('pkg', parsed.spec);
  url.searchParams.set('sar', itemSlug(path));
  return url.href;
}
