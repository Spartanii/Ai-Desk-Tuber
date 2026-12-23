import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Live2DPhysicsEngine, createDefaultParams } from 'banana-live2d-player';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const PHYSICS_CFG = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: false,
  breathSpeed: 1,
  breathAmp: 1,
  autoBlink: false,
  blinkInterval: 3.4,
  ledPulse: false,
};

test('all 3 Studio physics hosts wire setHeadRange right next to setChains', () => {
  const hosts = [
    {
      rel: 'src/App.tsx',
      pattern: /physicsRef\.current\.setChains\(data\.physics,\s*data\.physicsFps\);\s*physicsRef\.current\.setHeadRange\(data\.headRange\);/,
    },
    {
      rel: 'src/PetApp.tsx',
      pattern: /physicsRef\.current\.setChains\(data\.physics,\s*data\.physicsFps\);\s*physicsRef\.current\.setHeadRange\(data\.headRange\);/,
    },
    {
      rel: 'src/stage/guestRuntime.ts',
      pattern: /this\.physics\.setChains\(manifest\.physics,\s*manifest\.physicsFps\);\s*this\.physics\.setHeadRange\(manifest\.headRange\);/,
    },
  ];

  for (const host of hosts) {
    const src = fs.readFileSync(path.join(ROOT, host.rel), 'utf-8');
    assert.match(src, host.pattern, `${host.rel} must call setHeadRange(manifest.headRange) alongside setChains`);
  }
});

test('Live2DPhysicsEngine.setHeadRange scales head-driven hair impulse and resets cleanly on undefined', () => {
  const peakHairForRange = (range) => {
    const engine = new Live2DPhysicsEngine();
    engine.setHeadRange(range);
    const input = createDefaultParams();
    for (let i = 0; i < 30; i++) engine.update(1 / 60, input, PHYSICS_CFG, false);
    input.ParamAngleX = 30;
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      const out = engine.update(1 / 60, input, PHYSICS_CFG, false);
      peak = Math.max(peak, Math.abs(out.ParamHairSide1));
    }
    return peak;
  };

  const fullPeak = peakHairForRange(undefined);
  const halfPeak = peakHairForRange({ x: 0.5, y: 0.5, z: 0.5 });
  assert.ok(fullPeak > 0.1, `expected measurable hair sway at full range, got ${fullPeak}`);
  assert.ok(
    Math.abs(halfPeak / fullPeak - 0.5) < 0.08,
    `expected ~0.5x hair sway at headRange 0.5, got ${(halfPeak / fullPeak).toFixed(3)}`
  );

  // Verify switching from a scaled rig back to an unscaled rig (undefined) restores full impulse
  const reused = new Live2DPhysicsEngine();
  reused.setHeadRange({ x: 0.5, y: 0.5, z: 0.5 });
  reused.setHeadRange(undefined);
  reused.reset();
  const input = createDefaultParams();
  for (let i = 0; i < 30; i++) reused.update(1 / 60, input, PHYSICS_CFG, false);
  input.ParamAngleX = 30;
  let resetPeak = 0;
  for (let i = 0; i < 90; i++) {
    resetPeak = Math.max(resetPeak, Math.abs(reused.update(1 / 60, input, PHYSICS_CFG, false).ParamHairSide1));
  }
  assert.ok(
    Math.abs(resetPeak - fullPeak) < 1e-6,
    `setHeadRange(undefined) must restore default 1.0 headRange (got ${resetPeak} vs ${fullPeak})`
  );
});

test('ParamSkirtSway2 is translated across all 5 locales in translations.tsx', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/i18n/translations.tsx'), 'utf-8');
  const matches = src.match(/ParamSkirtSway2:\s*'[^']+'/g) ?? [];
  assert.equal(matches.length, 5, `expected ParamSkirtSway2 in all 5 locales, found ${matches.length}`);
});
