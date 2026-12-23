import { ByteWriter, crc32 } from './binary.ts';

export interface ZipEntry {
  /** Forward-slash path inside the archive (UTF-8). */
  path: string;
  data: Uint8Array;
}

/**
 * Store-only ZIP (no compression). The PSD inside is already PackBits-compressed and the JSON files
 * are tiny, so a deflate implementation would add code for almost no size win.
 */
export function writeZip(entries: ZipEntry[], modified = new Date()): Blob {
  if (entries.length > 0xffff) {
    throw new Error(`Too many ZIP entries (${entries.length}) for a ZIP without ZIP64`);
  }
  const encoder = new TextEncoder();
  const safeModified =
    modified instanceof Date && Number.isFinite(modified.getTime())
      ? modified
      : new Date(1980, 0, 1);
  const dosTime =
    (safeModified.getHours() << 11) |
    (safeModified.getMinutes() << 5) |
    (safeModified.getSeconds() >> 1);
  const dosYear = Math.min(2107, Math.max(1980, safeModified.getFullYear()));
  const dosDate =
    ((dosYear - 1980) << 9) |
    ((safeModified.getMonth() + 1) << 5) |
    safeModified.getDate();

  const chunks: Uint8Array[] = [];
  const central = new ByteWriter(1 << 12);
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    if (name.length > 0xffff) {
      throw new Error(`ZIP entry path is too long (${name.length} bytes): "${entry.path}"`);
    }
    const crc = crc32(entry.data);
    const size = entry.data.length;
    if (size > 0xfffffffe) throw new Error(`${entry.path} is too large for a ZIP without ZIP64`);
    if (offset > 0xffffffff) throw new Error('ZIP archive exceeds 4 GiB limit without ZIP64');

    const local = new ByteWriter(30 + name.length);
    local.u32(0x04034b50, true);
    local.u16(20, true);
    local.u16(0x0800, true); // UTF-8 names
    local.u16(0, true); // stored
    local.u16(dosTime, true);
    local.u16(dosDate, true);
    local.u32(crc, true);
    local.u32(size, true);
    local.u32(size, true);
    local.u16(name.length, true);
    local.u16(0, true);
    local.bytes(name);
    const localBytes = local.finish();
    chunks.push(localBytes, entry.data);

    central.u32(0x02014b50, true);
    central.u16(20, true);
    central.u16(20, true);
    central.u16(0x0800, true);
    central.u16(0, true);
    central.u16(dosTime, true);
    central.u16(dosDate, true);
    central.u32(crc, true);
    central.u32(size, true);
    central.u32(size, true);
    central.u16(name.length, true);
    central.u16(0, true);
    central.u16(0, true);
    central.u16(0, true);
    central.u16(0, true);
    central.u32(0, true);
    central.u32(offset, true);
    central.bytes(name);

    offset += localBytes.length + size;
    if (offset > 0xffffffff) throw new Error('ZIP archive exceeds 4 GiB limit without ZIP64');
  }

  const centralBytes = central.finish();
  if (centralBytes.length > 0xffffffff) {
    throw new Error('ZIP central directory exceeds 4 GiB limit without ZIP64');
  }
  const end = new ByteWriter(22);
  end.u32(0x06054b50, true);
  end.u16(0, true);
  end.u16(0, true);
  end.u16(entries.length, true);
  end.u16(entries.length, true);
  end.u32(centralBytes.length, true);
  end.u32(offset, true);
  end.u16(0, true);
  chunks.push(centralBytes, end.finish());

  return new Blob(chunks as BlobPart[], { type: 'application/zip' });
}
