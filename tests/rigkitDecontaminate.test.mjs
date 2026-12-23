import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { decontaminateEdges } from '../scripts/rigkit/index.mjs';

function makePng(w, h, paint) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = paint(x, y);
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return png;
}

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test('decontaminateEdges removes white-matte fringe around dark contours while preserving opaque interior pixels', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-decontam-'));
  try {
    const darkOutline = [40, 52, 84];
    const interiorFill = [56, 74, 130];
    // Simulate a white-background cutout where alpha=90 (~0.35) edge pixels carry 65% white matte bleed
    const alphaEdge = 90;
    const af = alphaEdge / 255;
    const whiteFringe = darkOutline.map((c) => Math.round(c * af + 255 * (1 - af)));

    const fixture = makePng(32, 32, (x, y) => {
      const inside = (lo, hi) => x >= lo && x <= hi && y >= lo && y <= hi;
      if (inside(10, 21)) return [...interiorFill, 255];
      if (inside(7, 24)) return [...darkOutline, 255];
      if (inside(6, 25)) return [...whiteFringe, alphaEdge];
      return [0, 0, 0, 0];
    });

    const fixturePath = path.join(tmpDir, 'butterfly_dark_fixture.png');
    fs.writeFileSync(fixturePath, PNG.sync.write(fixture));

    const loaded = PNG.sync.read(fs.readFileSync(fixturePath));
    const beforeCopy = new Uint8Array(loaded.data);

    const out = decontaminateEdges(loaded.data, loaded.width, loaded.height, {
      keyRgb: [255, 255, 255],
    });
    assert.equal(out, loaded.data);

    // 1. Semi-transparent white-fringed edge pixels lose their white halo significantly while keeping alpha
    const beforeEdgeLuma = luma(whiteFringe[0], whiteFringe[1], whiteFringe[2]);
    for (const [x, y] of [[6, 15], [25, 15], [15, 6], [15, 25]]) {
      const i = (y * loaded.width + x) * 4;
      const r = out[i], g = out[i + 1], b = out[i + 2], a = out[i + 3];
      assert.equal(a, alphaEdge, `alpha at (${x},${y}) must remain unchanged`);
      const afterEdgeLuma = luma(r, g, b);
      assert.ok(
        afterEdgeLuma < beforeEdgeLuma - 80,
        `expected edge luma at (${x},${y}) to drop sharply from ${beforeEdgeLuma.toFixed(1)}, got ${afterEdgeLuma.toFixed(1)}`
      );
      assert.ok(
        afterEdgeLuma < 110,
        `expected decontaminated dark edge luma < 110, got ${afterEdgeLuma.toFixed(1)} (rgb=${[r, g, b]})`
      );
    }

    // 2. Every opaque interior pixel (alpha === 255) must remain bit-for-bit identical
    for (let y = 0; y < loaded.height; y++) {
      for (let x = 0; x < loaded.width; x++) {
        const i = (y * loaded.width + x) * 4;
        if (beforeCopy[i + 3] === 255) {
          assert.equal(out[i], beforeCopy[i], `opaque pixel R changed at (${x},${y})`);
          assert.equal(out[i + 1], beforeCopy[i + 1], `opaque pixel G changed at (${x},${y})`);
          assert.equal(out[i + 2], beforeCopy[i + 2], `opaque pixel B changed at (${x},${y})`);
          assert.equal(out[i + 3], 255);
        }
      }
    }

    // 3. Bright white shapes near keyRgb (white hair / lace) must be left untouched (inPlace: false test too)
    const whiteLace = makePng(20, 20, (x, y) => {
      const inside = (lo, hi) => x >= lo && x <= hi && y >= lo && y <= hi;
      if (inside(5, 14)) return [238, 240, 248, 255];
      if (inside(4, 15)) return [245, 246, 250, 120];
      return [0, 0, 0, 0];
    });
    const whiteBefore = new Uint8Array(whiteLace.data);
    const whiteOut = decontaminateEdges(whiteLace.data, whiteLace.width, whiteLace.height, {
      keyRgb: [255, 255, 255],
      inPlace: false,
    });
    assert.notEqual(whiteOut, whiteLace.data);
    assert.deepEqual(whiteOut, whiteBefore);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
