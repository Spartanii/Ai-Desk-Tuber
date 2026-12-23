import test from 'node:test';
import assert from 'node:assert/strict';
import { isHomeView, needsSafariBleed, sanitizeRenderView, stageHome } from '../src/stage/stageLayout.ts';

test('demo framing keeps Y-up clip coordinates and clamps pan at the requested zoom', () => {
  const prev = { zoom: 2, panX: 1.5, panY: -0.4 };
  assert.deepEqual(sanitizeRenderView(prev, 1), { zoom: 1, panX: 0, panY: -0.06 });
  assert.deepEqual(sanitizeRenderView(prev, 2, -3, 0.5), { zoom: 2, panX: -2, panY: 0.5 });
  assert.deepEqual(sanitizeRenderView(prev, 99, 55, -60), { zoom: 50, panX: 50, panY: -50 });
  assert.deepEqual(sanitizeRenderView(prev, NaN, Infinity, -Infinity), prev);
  assert.deepEqual(sanitizeRenderView(prev, 0, NaN, -2), { zoom: 0.3, panX: 0.85, panY: -0.85 });
});

test('9:16 rigs keep the same toolbar clearance as 3:4 rigs in portrait', () => {
  const tall = { canvasWidth: 864, canvasHeight: 1536 };
  const regular = { canvasWidth: 864, canvasHeight: 1152 };
  for (const [width, height] of [[320, 568], [375, 812], [390, 844], [430, 932]]) {
    const view = stageHome(width, height, 0, tall);
    const fill = Math.min(1, width / height * tall.canvasHeight / tall.canvasWidth) * view.zoom;
    assert.ok((1 - view.panY - fill) * height / 2 >= 108 - 1e-6);
    assert.ok(view.zoom < stageHome(width, height).zoom);
    assert.deepEqual(stageHome(width, height, 0, regular), stageHome(width, height));
  }
  assert.deepEqual(stageHome(1440, 900, 0, tall), stageHome(1440, 900));
  assert.deepEqual(stageHome(844, 390, 0, tall), stageHome(844, 390));
});

test('refitting recognizes round-trip rounding but preserves manual zoom and pan', () => {
  const home = stageHome(390, 844);
  assert.ok(isHomeView({ ...home, zoom: Number(home.zoom.toFixed(2)) }, home));
  for (const field of ['zoom', 'panX', 'panY']) {
    assert.ok(!isHomeView({ ...home, [field]: home[field] + 0.1 }, home));
  }
});

test('home framing leaves room above the face in portrait, landscape and tablet viewports', () => {
  for (const [width, height] of [
    [320, 568],
    [375, 667],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1024, 768],
  ]) {
    const home = stageHome(width, height);
    const occupied = Math.min(1, width / height / 0.75) * home.zoom;
    assert.ok(occupied <= 0.89);
    const headRoom = ((1 - home.panY - occupied) * height) / 2;
    assert.ok(headRoom >= (width < 568 ? 108 : 56) - 1e-6);
    assert.ok(stageHome(width, height, 1).zoom <= 1.05);
  }
  assert.ok(stageHome(390, 844).zoom > stageHome(844, 390).zoom);
});

test('limit expanded scroll band to mobile Safari, including desktop-mode iPad', () => {
  const safari = 'AppleWebKit/605.1 Version/26.0 Mobile Safari/605.1';
  assert.ok(needsSafariBleed('iPhone ' + safari, 5));
  assert.ok(needsSafariBleed('Macintosh ' + safari, 5));
  assert.equal(needsSafariBleed('Macintosh ' + safari, 0), false);
  assert.equal(needsSafariBleed('iPhone AppleWebKit/605.1 Mobile', 5), false);
  assert.equal(needsSafariBleed('iPhone CriOS/125 ' + safari, 5), false);
  assert.equal(needsSafariBleed('Linux Android Chrome/125 Mobile Safari/537.36', 5), false);
});

test('four actors stay between the desktop panels and inside a portrait stage', () => {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [1024, 768],
    [1440, 900],
    [1920, 1080],
  ]) {
    const { zoom, panX } = stageHome(w, h, 3);
    const left = ((1 + panX - zoom * 0.84) * w) / 2;
    const right = ((1 + panX + zoom * 0.84) * w) / 2;
    assert.ok(zoom >= 0.3 && zoom <= 0.88);
    assert.ok(left > (w >= 1024 ? 276 : 0) + 0.1 * w * zoom);
    assert.ok(right < w - (w >= 1024 ? 324 : 0) - 0.1 * w * zoom);
  }
});

test('stageHome guards NaN height and enforces the 0.3 studio zoom floor', () => {
  for (const guests of [0, 3]) {
    const view = stageHome(500, NaN, guests);
    assert.ok(Number.isFinite(view.zoom) && view.zoom >= 0.3);
    assert.ok(Number.isFinite(view.panX));
    assert.ok(Number.isFinite(view.panY));
  }
  const tallDesktopGroup = stageHome(1024, 4000, 3);
  assert.ok(tallDesktopGroup.zoom >= 0.3);
  const sanitized = sanitizeRenderView(
    tallDesktopGroup,
    tallDesktopGroup.zoom,
    tallDesktopGroup.panX,
    tallDesktopGroup.panY
  );
  assert.equal(isHomeView(sanitized, tallDesktopGroup), true);
});
