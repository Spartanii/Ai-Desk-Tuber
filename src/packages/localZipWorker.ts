import { extractLocalZipEntries, LocalPackLimitError } from './localZipEntries.ts';

self.onmessage = async (e: MessageEvent<Blob>) => {
  try {
    const entries = await extractLocalZipEntries(e.data);
    const transfer = Array.from(new Set(entries.map((entry) => entry.bytes.buffer as ArrayBuffer)));
    self.postMessage({ entries }, { transfer });
  } catch (err) {
    if (err instanceof LocalPackLimitError) {
      self.postMessage({ limit: { kind: err.kind, limit: err.limit, path: err.path } });
    } else {
      self.postMessage({ message: err instanceof Error ? err.message : String(err) });
    }
  }
};
