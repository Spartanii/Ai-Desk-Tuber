import test from 'node:test';
import assert from 'node:assert/strict';

import { writeZip } from '../src/export/zipWriter.ts';

function readDosTimestamps(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Local file header starts at offset 0: mod time at 10, mod date at 12.
  assert.equal(view.getUint32(0, true), 0x04034b50);
  const localTime = view.getUint16(10, true);
  const localDate = view.getUint16(12, true);

  // Locate central directory header signature 0x02014b50.
  let cdOffset = -1;
  for (let i = 0; i <= bytes.length - 4; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      cdOffset = i;
      break;
    }
  }
  assert.ok(cdOffset > 0, 'central directory header must be present');
  const centralTime = view.getUint16(cdOffset + 12, true);
  const centralDate = view.getUint16(cdOffset + 14, true);

  return { localTime, localDate, centralTime, centralDate };
}

test('writeZip falls back to DOS epoch 1980-01-01 00:00:00 for invalid Date inputs', async () => {
  const entry = { path: 'hello.txt', data: new TextEncoder().encode('ok') };

  for (const badDate of [new Date('invalid'), new Date(Number.NaN), 'not-a-date']) {
    const blob = writeZip([entry], badDate);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const ts = readDosTimestamps(bytes);
    assert.equal(ts.localTime, 0x0000);
    assert.equal(ts.localDate, 0x0021);
    assert.equal(ts.centralTime, 0x0000);
    assert.equal(ts.centralDate, 0x0021);
  }
});

test('writeZip preserves valid Date timestamps unchanged', async () => {
  const entry = { path: 'hello.txt', data: new TextEncoder().encode('ok') };
  const valid = new Date(2025, 4, 15, 10, 20, 30);
  const expectedTime = (10 << 11) | (20 << 5) | (30 >> 1);
  const expectedDate = ((2025 - 1980) << 9) | (5 << 5) | 15;

  const bytes = new Uint8Array(await writeZip([entry], valid).arrayBuffer());
  const ts = readDosTimestamps(bytes);
  assert.equal(ts.localTime, expectedTime);
  assert.equal(ts.localDate, expectedDate);
  assert.equal(ts.centralTime, expectedTime);
  assert.equal(ts.centralDate, expectedDate);
});
