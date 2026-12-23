import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('petBounds clamps dimensions proportionally to min/max bounds', () => {
  const petBounds = require('../electron/petBounds.cjs');

  const tooSmall = petBounds.clampPetSize(80, 100);
  assert.equal(tooSmall.width, petBounds.MIN_PET_WIDTH);
  assert.equal(tooSmall.height, Math.round(petBounds.MIN_PET_WIDTH / petBounds.PET_ASPECT_RATIO));

  const tooLarge = petBounds.clampPetSize(1600, 2000);
  assert.equal(tooLarge.width, petBounds.MAX_PET_WIDTH);
  assert.equal(tooLarge.height, Math.round(petBounds.MAX_PET_WIDTH / petBounds.PET_ASPECT_RATIO));
});

test('getDefaultBounds places default pet at bottom-right workArea with 24px margin', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const b = petBounds.getDefaultBounds(workArea);

  assert.equal(b.width, petBounds.DEFAULT_PET_WIDTH);
  assert.equal(b.height, petBounds.DEFAULT_PET_HEIGHT);
  assert.equal(b.x, 1920 - petBounds.DEFAULT_PET_WIDTH - petBounds.DEFAULT_MARGIN);
  assert.equal(b.y, 1040 - petBounds.DEFAULT_PET_HEIGHT - petBounds.DEFAULT_MARGIN);
});

test('validateBoundsOnDisplays keeps valid secondary monitor bounds and recovers unplugged off-screen bounds', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const secondary = { x: 1920, y: 0, width: 1920, height: 1080 };

  const savedOnSecondary = { x: 2100, y: 300, width: 400, height: 541 };
  const kept = petBounds.validateBoundsOnDisplays(savedOnSecondary, [primary, secondary], primary);
  assert.equal(kept.x, 2100);
  assert.equal(kept.y, 300);
  assert.equal(kept.width, 400);

  // Secondary monitor unplugged -> must fall back to primary bottom-right
  const recovered = petBounds.validateBoundsOnDisplays(savedOnSecondary, [primary], primary);
  const def = petBounds.getDefaultBounds(primary);
  assert.deepEqual(recovered, def);
});

test('scaleBoundsFromBottomCenter preserves bottom-center anchor while scaling proportionally', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const start = { x: 1000, y: 500, width: 340, height: 460 };
  const startAnchorX = start.x + start.width / 2;
  const startAnchorY = start.y + start.height;

  const grown = petBounds.scaleBoundsFromBottomCenter(start, 1.08);
  assert.ok(grown.width > start.width);
  assert.ok(grown.height > start.height);
  assert.ok(Math.abs(grown.x + grown.width / 2 - startAnchorX) <= 1);
  assert.ok(Math.abs(grown.y + grown.height - startAnchorY) <= 1);
});

test('scaleBoundsFromTopLeft keeps top-left fixed and preserves aspect ratio', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const start = { x: 200, y: 150, width: 340, height: 460 };
  const resized = petBounds.scaleBoundsFromTopLeft(start, 510);

  assert.equal(resized.x, 200);
  assert.equal(resized.y, 150);
  assert.equal(resized.width, 510);
  assert.equal(resized.height, Math.round(510 / petBounds.PET_ASPECT_RATIO));
});

test('resolveCanvasPixelCoords handles HiDPI scaling, flips Y for WebGL, and rejects out-of-bounds points', async () => {
  const { resolveCanvasPixelCoords } = await import('../src/types/petBridge.ts');
  const rect = { left: 10, top: 20, width: 340, height: 460 };

  // Top-left pixel inside canvas -> glX = 0, glY = canvasHeight - 1
  const topLeft = resolveCanvasPixelCoords(10, 20, rect, 680, 920);
  assert.deepEqual(topLeft, { glX: 0, glY: 919 });

  // Center pixel on 1.5x HiDPI canvas (510x690)
  const center = resolveCanvasPixelCoords(180, 250, rect, 510, 690);
  assert.deepEqual(center, { glX: 255, glY: 344 });

  // Outside bounds -> null
  assert.equal(resolveCanvasPixelCoords(9.5, 25, rect, 680, 920), null);
  assert.equal(resolveCanvasPixelCoords(351, 25, rect, 680, 920), null);
  assert.equal(resolveCanvasPixelCoords(50, 481, rect, 680, 920), null);
});
