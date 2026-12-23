import { PACKAGE_LIMITS } from './packageProtocol.ts';

export interface LocalPackageFileEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface LocalPackLimits {
  /** Compressed size of the whole `.zip` file. */
  readonly archiveBytes: number;
  /** Decompressed size of one runtime file (`.json` / `.png` / `.webp`). */
  readonly fileBytes: number;
  /** Decompressed size of all runtime files together. */
  readonly totalBytes: number;
  /** ZIP entries of any kind, or runtime files in a folder import. */
  readonly entries: number;
}

const MiB = 1024 * 1024;

/**
 * The largest bundled pack (seria) holds 86 runtime files totalling 6.0 MB, and one import keeps at most
 * `maxCharactersPerRepo` (8) characters. Each cap leaves at least 3x headroom over 8 such packs:
 * 8 x 6.0 MB = 48 MB of runtime data (cap 192 MB), 8 x 86 = 688 files (cap 2048, which also absorbs
 * `__MACOSX` twins), and the archive cap leaves room for source files such as PSDs shipped alongside.
 */
export const LOCAL_PACK_LIMITS: LocalPackLimits = {
  archiveBytes: 256 * MiB,
  fileBytes: 24 * MiB,
  totalBytes: PACKAGE_LIMITS.maxCharactersPerRepo * 24 * MiB,
  entries: 2048,
};

/** Bounds the decompression work done per `Unzip.push`, since deflate expands at most ~1032x. */
const ZIP_PUSH_BYTES = 16 * 1024;

export type LocalPackLimitKind = keyof LocalPackLimits;

export class LocalPackLimitError extends Error {
  readonly kind: LocalPackLimitKind;
  readonly limit: number;
  readonly path: string | undefined;

  constructor(kind: LocalPackLimitKind, limit: number, path?: string) {
    super(`Local character package exceeds the ${kind} limit (${limit})${path ? ` at "${path}"` : ''}`);
    this.name = 'LocalPackLimitError';
    this.kind = kind;
    this.limit = limit;
    this.path = path;
  }
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function normalizeEntryPath(rawPath: string): string | null {
  if (CONTROL_CHAR_RE.test(rawPath)) return null;
  if (/^[A-Za-z]:/.test(rawPath)) return null;
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(?:\.\/)+/, '');
  if (/^[A-Za-z]:/.test(cleaned)) return null;
  if (!cleaned || cleaned.endsWith('/')) return null;
  const segments = cleaned.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  if (segments[0] === '__MACOSX' || segments[segments.length - 1].startsWith('._')) return null;
  return segments.join('/');
}

export function isRuntimeAssetPath(path: string): boolean {
  return /\.(?:json|png|webp)$/i.test(path);
}

function concatChunks(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const only = chunks.length === 1 ? chunks[0] : null;
  if (only && only.byteOffset === 0 && only.byteLength === only.buffer.byteLength) return only;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Streams a `.zip` and returns its runtime files, enforcing `limits` on the bytes actually decompressed.
 * Entries whose declared size is over `fileBytes` are skipped without being inflated (same as an
 * oversized file in a folder import). A forged declared size cannot get past the caps: every inflated
 * chunk is counted, and the archive is rejected as soon as a file or the total crosses its cap.
 */
class DiscardDecoder {
  ondata: ((err: Error | null, data: Uint8Array, final: boolean) => void) | null = null;
  push(_chunk: Uint8Array, _final: boolean): void {
    // Discard compressed bytes without inflating or buffering them.
  }
}

export async function extractLocalZipEntries(
  source: Blob,
  limits: LocalPackLimits = LOCAL_PACK_LIMITS
): Promise<LocalPackageFileEntry[]> {
  if (source.size > limits.archiveBytes) {
    throw new LocalPackLimitError('archiveBytes', limits.archiveBytes);
  }
  const { Unzip, UnzipInflate, UnzipPassThrough } = await import('fflate');
  const entries: LocalPackageFileEntry[] = [];
  let entryCount = 0;
  let declaredBytes = 0;
  let inflatedBytes = 0;
  let streamBytes = 0;
  let failure: unknown = null;

  let unzip!: InstanceType<typeof Unzip>;
  const skipEntry = (file: {
    compression: number;
    ondata: import('fflate').AsyncFlateStreamHandler;
    start: () => void;
  }): void => {
    // fflate's Unzip buffers chunks into `this.k[0]` whenever `file.start()` is skipped.
    // Starting the entry with a no-op decoder consumes and drops its bytes in constant memory.
    const internal = unzip as unknown as { o?: Record<number, unknown> };
    if (internal.o && typeof internal.o === 'object' && internal.o[0] === UnzipPassThrough) {
      const comp = file.compression;
      const hadPrev = Object.prototype.hasOwnProperty.call(internal.o, comp);
      const prev = internal.o[comp];
      internal.o[comp] = DiscardDecoder;
      file.ondata = () => {};
      try {
        file.start();
      } finally {
        if (hadPrev) internal.o[comp] = prev;
        else delete internal.o[comp];
      }
      return;
    }
    if (file.compression === 0) {
      file.ondata = () => {};
      file.start();
    }
  };

  unzip = new Unzip((file) => {
    if (failure) {
      skipEntry(file);
      return;
    }
    if (++entryCount > limits.entries) {
      failure = new LocalPackLimitError('entries', limits.entries);
      skipEntry(file);
      return;
    }
    const path = normalizeEntryPath(file.name);
    if (!path || !isRuntimeAssetPath(path)) {
      skipEntry(file);
      return;
    }
    if (file.originalSize !== undefined) {
      if (file.originalSize > limits.fileBytes) {
        skipEntry(file);
        return;
      }
      declaredBytes += file.originalSize;
      if (declaredBytes > limits.totalBytes) {
        failure = new LocalPackLimitError('totalBytes', limits.totalBytes);
        skipEntry(file);
        return;
      }
    }
    const abortEntry = () => {
      try {
        file.terminate();
      } catch {
        // ignore terminate errors
      }
    };
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (err, chunk, final) => {
      if (failure) {
        abortEntry();
        return;
      }
      if (err) {
        failure = err;
        abortEntry();
        return;
      }
      size += chunk.length;
      inflatedBytes += chunk.length;
      if (size > limits.fileBytes) {
        failure = new LocalPackLimitError('fileBytes', limits.fileBytes, path);
        abortEntry();
        return;
      }
      if (inflatedBytes > limits.totalBytes) {
        failure = new LocalPackLimitError('totalBytes', limits.totalBytes);
        abortEntry();
        return;
      }
      if (chunk.length > 0) chunks.push(chunk);
      if (final) entries.push({ path, bytes: concatChunks(chunks, size) });
    };
    file.start();
  });
  unzip.register(UnzipInflate);

  const reader = source.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      streamBytes += value.length;
      if (streamBytes > limits.archiveBytes) {
        throw new LocalPackLimitError('archiveBytes', limits.archiveBytes);
      }
      for (let offset = 0; offset < value.length && !failure; offset += ZIP_PUSH_BYTES) {
        unzip.push(value.subarray(offset, offset + ZIP_PUSH_BYTES));
      }
      if (failure) throw failure;
    }
    unzip.push(new Uint8Array(0), true);
    if (failure) throw failure;
  } catch (err) {
    void reader.cancel().catch(() => {});
    throw err;
  }
  return entries;
}
