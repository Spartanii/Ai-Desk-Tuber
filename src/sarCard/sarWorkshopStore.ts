// The user's own SAR workshop: cards, faces and effects saved in this browser (IndexedDB).
// Nothing is uploaded anywhere; sharing happens through exported files.
import { FILE_SUFFIX, LIMITS, NEWER_VERSION, itemFromFile, itemToFile, type SarItem } from './sarPresets';

const DB_NAME = 'langcore-sar-workshop';
const STORE = 'items';
const CHANGE = 'sar-workshop-change';
const events = new EventTarget();

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    const p = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      let settled = false;
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onblocked = () => {
        if (settled) return;
        settled = true;
        if (dbPromise === p) dbPromise = null;
        reject(new Error('IndexedDB open blocked by another tab'));
      };
      req.onsuccess = () => {
        const d = req.result;
        if (settled) {
          d.close();
          return;
        }
        settled = true;
        d.onclose = () => {
          if (dbPromise === p) dbPromise = null;
        };
        d.onversionchange = () => {
          d.close();
          if (dbPromise === p) dbPromise = null;
        };
        resolve(d);
      };
      req.onerror = () => {
        if (settled) return;
        settled = true;
        reject(req.error ?? new Error('IndexedDB open failed'));
      };
    });
    dbPromise = p;
    p.catch(() => {
      if (dbPromise === p) dbPromise = null;
    });
  }
  return dbPromise;
}

function isInvalidStateError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'InvalidStateError');
}

async function run<T>(mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T>, allowRetry = true): Promise<T> {
  const current = db();
  const d = await current;
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const req = body(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error ?? new Error('IndexedDB failed'));
    });
  } catch (err) {
    if (allowRetry && isInvalidStateError(err)) {
      if (dbPromise === current) dbPromise = null;
      return run(mode, body, false);
    }
    throw err;
  }
}

export async function listItems(): Promise<SarItem[]> {
  const all = await run<SarItem[]>('readonly', (s) => s.getAll() as IDBRequest<SarItem[]>);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getItem(id: string): Promise<SarItem | undefined> {
  return run<SarItem | undefined>('readonly', (s) => s.get(id) as IDBRequest<SarItem | undefined>);
}

export async function saveItem(item: SarItem): Promise<void> {
  await run('readwrite', (s) => s.put(item));
  events.dispatchEvent(new Event(CHANGE));
}

export async function deleteItem(id: string): Promise<void> {
  await run('readwrite', (s) => s.delete(id));
  events.dispatchEvent(new Event(CHANGE));
}

export function onItemsChange(fn: () => void): () => void {
  events.addEventListener(CHANGE, fn);
  return () => events.removeEventListener(CHANGE, fn);
}

/** Saves a .sarcard.json file to the user's downloads. */
export function downloadItem(item: SarItem, fileName?: string): void {
  const name = fileName ?? `${item.name.replace(/[\\/:*?"<>|]+/g, '_') || 'sar-card'}${FILE_SUFFIX}`;
  downloadBlob(new Blob([itemToFile(item)], { type: 'application/json' }), name);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type ImportFailure = 'bad' | 'big' | 'newer' | 'storage';
export interface ImportResult {
  items: SarItem[];
  failed: { file: string; reason: ImportFailure }[];
}

/** Reads exported files, checks them and stores the good ones. */
export async function importFiles(files: Iterable<File>): Promise<ImportResult> {
  const result: ImportResult = { items: [], failed: [] };
  for (const file of files) {
    if (file.size > LIMITS.file) {
      result.failed.push({ file: file.name, reason: 'big' });
      continue;
    }
    let item: SarItem;
    try {
      item = itemFromFile(JSON.parse(await file.text()));
    } catch (e) {
      const newer = e instanceof Error && e.message === NEWER_VERSION;
      result.failed.push({ file: file.name, reason: newer ? 'newer' : 'bad' });
      continue;
    }
    try {
      await saveItem(item);
      result.items.push(item);
    } catch {
      result.failed.push({ file: file.name, reason: 'storage' });
    }
  }
  return result;
}

/** Reads an uploaded picture, scales it down to fit maxW x maxH and re-encodes it (webp, png fallback). */
export async function imageFileToDataUrl(file: File, maxW: number, maxH: number): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('PNG, JPEG or WebP only');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      throw new Error('Image decoded with zero dimensions');
    }
    const k = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const webp = c.toDataURL('image/webp', 0.92);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}
