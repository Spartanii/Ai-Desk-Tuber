import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  computePartVisibilityPatch,
  resolveEffectivePartVisibility,
} from '../src/characters/partVisibility.ts';
import { SPEECH_LABELS } from '../src/components/speechLabels.ts';
import { REGION_FEEDBACK_BUTTON_LABEL } from '../src/components/regionFeedbackLabels.ts';
import { LOCAL_PACK_TOAST_COPY } from '../src/packages/packageToastCopy.ts';
import {
  consumeObsMirrorPhysicsReset,
  resolveObsPrimaryEpochTransition,
  syncObsMirrorEpoch,
} from '../src/hooks/renderLoopCore.ts';

const readRepoFile = (relPath) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

const LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

test('computePartVisibilityPatch records exprPartOverrides for outfit accessories controlled by active expression', () => {
  const rigDefaults = { body: true, glasses: true, ribbon: true, mic: false };
  const partStates = {
    body: { visible: true, opacity: 1 },
    glasses: { visible: true, opacity: 0.75 },
    ribbon: { visible: true, opacity: 0.5 },
  };
  const expressionVisibility = { glasses: true, mic: true };

  // Simulate toggling outfit accessories off while the active expression keeps `glasses` forced on.
  const patched = computePartVisibilityPatch({
    partStates,
    entries: { glasses: false, ribbon: false },
    expressionVisibility,
    exprPartOverrides: {},
    fallbackVisible: true,
  });

  assert.equal(patched.overridesChanged, true);
  assert.deepEqual(patched.nextOverrides, { glasses: false });
  assert.equal(patched.nextBase.glasses.visible, false);
  assert.equal(patched.nextBase.glasses.opacity, 0.75);
  assert.equal(patched.nextBase.ribbon.visible, false);
  assert.equal(patched.nextBase.ribbon.opacity, 0.5);
  // Original state objects must remain unmutated.
  assert.equal(partStates.glasses.visible, true);

  const effective = resolveEffectivePartVisibility({
    rigDefaults,
    baseVisibility: Object.fromEntries(
      Object.entries(patched.nextBase).map(([k, v]) => [k, v.visible])
    ),
    expressionVisibility,
    exprPartOverrides: patched.nextOverrides,
  });

  assert.equal(effective.glasses, false, 'manual outfit toggle must override active expression visibility');
  assert.equal(effective.ribbon, false);
  assert.equal(effective.mic, true, 'unrelated expression-controlled part must stay active');
});

test('computePartVisibilityPatch preserves fallbackVisible, reuses overrides ref when unchanged, and guards prototype keys', () => {
  const existingOverrides = { glasses: false };
  const parsedEntries = JSON.parse(
    '{"prop_a": true, "toString": false, "__proto__": false, "constructor": true, "prototype": false}'
  );
  const result = computePartVisibilityPatch({
    partStates: {},
    entries: parsedEntries,
    expressionVisibility: JSON.parse('{"glasses": true, "__proto__": true}'),
    exprPartOverrides: existingOverrides,
    fallbackVisible: false,
  });

  assert.equal(result.overridesChanged, false);
  assert.equal(result.nextOverrides, existingOverrides);
  assert.deepEqual(result.nextBase.prop_a, { visible: true, opacity: 1 });
  assert.deepEqual(result.nextBase.toString, { visible: false, opacity: 1 });
  assert.equal(Object.getPrototypeOf(result.nextBase), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(result.nextBase, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.nextBase, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.nextBase, 'prototype'), false);
});

test('main.tsx lazy-loads App with a themed Suspense fallback and keeps PetApp fallback null', () => {
  const main = readRepoFile('src/main.tsx');
  assert.doesNotMatch(main, /import\s+App\s+from\s+['"]\.\/App['"]/);
  assert.match(main, /const\s+App\s*=\s*lazy\(\(\)\s*=>\s*import\(['"]\.\/App['"]\)\)/);
  assert.match(main, /const\s+PetApp\s*=\s*lazy\(\(\)\s*=>\s*import\(['"]\.\/PetApp['"]\)\)/);
  assert.match(main, /isPetMode\s*\?\s*\(\s*<Suspense fallback=\{null\}>/);
  assert.match(main, /<Suspense fallback=\{appFallback\}>\s*<App \/>/);
});

test('useStudioMusic lazy-initializes controllers and avoids eager allocations on re-render', () => {
  const music = readRepoFile('src/hooks/useStudioMusic.ts');
  assert.doesNotMatch(music, /useRef<[^>]+>\(\s*new\s+MusicBeatGrooveController\(/);
  assert.doesNotMatch(music, /useRef<[^>]+>\(\s*new\s+SingingLipSyncController\(/);
  assert.match(music, /useLazyRef\(\(\)\s*=>\s*new\s+MusicBeatGrooveController\(\)\)/);
  assert.match(music, /useLazyRef\(\(\)\s*=>\s*new\s+SingingLipSyncController\(\)\)/);
});

test('useMainStageRenderLoop caches canvas rect and reuses preallocated OBS send buffers', () => {
  const loop = readRepoFile('src/hooks/useMainStageRenderLoop.ts');
  assert.match(loop, /new ResizeObserver\(updateRect\)/);
  assert.match(loop, /window\.addEventListener\('orientationchange',\s*updateRect\)/);
  assert.match(loop, /window\.addEventListener\('scroll',\s*updateRect/);
  assert.doesNotMatch(loop, /encodedFinal\.slice\(\)/);
  assert.doesNotMatch(loop, /encodedControl\.slice\(\)/);
  assert.match(loop, /copyNumberArrayInPlace\(\s*encodedFinal,\s*stageScratch\.obsLastSentFinalBuf/);
  assert.match(loop, /copyNumberArrayInPlace\(\s*encodedControl,\s*stageScratch\.obsLastSentControlBuf/);
});

test('App.tsx wires applyPartVisibilityPatch, direct AbortSignal pass-through, and deletes dead rigOpacitiesRef', () => {
  const app = readRepoFile('src/App.tsx');
  assert.doesNotMatch(app, /rigOpacitiesRef/);
  assert.match(app, /fetchSandboxPluginSource\(plugin,\s*fetch,\s*signal\)/);
  const patchCalls = app.match(/applyPartVisibilityPatch\(/g) ?? [];
  assert.ok(patchCalls.length >= 6, `expected >=6 applyPartVisibilityPatch calls, got ${patchCalls.length}`);
});

test('WorkshopShelf defers drawer gallery metadata and marks expanded images lazy/async', () => {
  const shelf = readRepoFile('src/components/WorkshopShelf.tsx');
  const drawer = readRepoFile('src/components/WorkshopDrawer.tsx');
  assert.doesNotMatch(shelf, /pieces\.json/);
  assert.doesNotMatch(shelf, /antigravityPrompt/);
  assert.match(shelf, /import\(['"]\.\/WorkshopDrawer['"]\)/);
  assert.match(drawer, /loading="lazy"/);
  assert.match(drawer, /decoding="async"/);
});

test('extracted label helpers cover all 5 Studio locales', () => {
  for (const locale of LOCALES) {
    assert.ok(SPEECH_LABELS[locale]?.tab.length > 0, `missing SPEECH_LABELS.tab for ${locale}`);
    assert.ok(SPEECH_LABELS[locale]?.title.length > 0, `missing SPEECH_LABELS.title for ${locale}`);
    assert.ok(REGION_FEEDBACK_BUTTON_LABEL[locale]?.length > 0, `missing REGION_FEEDBACK_BUTTON_LABEL for ${locale}`);
    assert.ok(
      LOCAL_PACK_TOAST_COPY[locale]?.localPackLoadedToast('Demo').includes('Demo'),
      `missing localPackLoadedToast for ${locale}`
    );
    assert.ok(
      LOCAL_PACK_TOAST_COPY[locale]?.localAvatarsFailedToast('Demo').includes('Demo'),
      `missing localAvatarsFailedToast for ${locale}`
    );
  }
});

test('resolveObsPrimaryEpochTransition detects same-character failover and ignores missing/non-finite epochs', () => {
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: null, nextEpoch: undefined }),
    { nextEpoch: null, changed: false }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: 2, nextEpoch: Number.NaN }),
    { nextEpoch: 2, changed: false }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: null, nextEpoch: 1 }),
    { nextEpoch: 1, changed: true }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: 1, nextEpoch: 1 }),
    { nextEpoch: 1, changed: false }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: 1, nextEpoch: 2 }),
    { nextEpoch: 2, changed: true }
  );
});

test('App, render loop, and ExtensionHubPanel wire primaryEpoch failover, monotonic resetSeq, and abortable accessory probes', () => {
  const app = readRepoFile('src/App.tsx');
  const loop = readRepoFile('src/hooks/useMainStageRenderLoop.ts');
  const hub = readRepoFile('src/packages/ExtensionHubPanel.tsx');

  assert.doesNotMatch(app, /obsPhysicsResetSeqRef\.current\s*=\s*Math\.max\([^;]*Date\.now\(\)/);
  assert.match(app, /obsPhysicsResetSeqRef\.current\s*\+=\s*1/);
  assert.match(app, /obsMirrorEpochRef\.current\s*\+=\s*1/);
  assert.match(app, /resolveObsPrimaryEpochTransition\(/);
  assert.match(app, /probeAccessoryImageWithFallback\(item\.src,\s*\{\s*signal:\s*load\.signal,?\s*\}\)/);
  assert.match(loop, /syncObsMirrorEpoch\(stageScratch,\s*opts\.obsMirrorEpochRef\?\.current\s*\?\?\s*0\)/);
  assert.match(loop, /consumeObsMirrorPhysicsReset\(/);
  assert.doesNotMatch(loop, /syncObsMirrorEpoch[\s\S]{0,120}obsWasMirroringRef\.current\s*=\s*false/);
  assert.match(hub, /probeAccessoryImageWithFallback\(item\.src,\s*\{\s*signal:\s*controller\.signal,?\s*\}\)/);
  assert.match(hub, /wearProbeAbortRef\.current\?\.abort\(\)/);
});

test('syncObsMirrorEpoch and consumeObsMirrorPhysicsReset force physics reset on failover without clearing disconnect blend state', () => {
  const state = {
    appliedMirrorEpoch: 1,
    mirrorResetSeq: 99,
    mirrorNeedsPhysicsReset: false,
  };
  let obsWasMirroring = true;

  // Same epoch keeps existing reset tracking untouched.
  syncObsMirrorEpoch(state, 1);
  assert.equal(state.mirrorResetSeq, 99);
  assert.equal(state.mirrorNeedsPhysicsReset, false);

  // New primary epoch resets mirrorResetSeq and arms physics reset while preserving obsWasMirroring
  // so disconnect blend runs if no frame from the new primary has arrived yet.
  syncObsMirrorEpoch(state, 2);
  assert.equal(state.appliedMirrorEpoch, 2);
  assert.equal(state.mirrorResetSeq, 0);
  assert.equal(state.mirrorNeedsPhysicsReset, true);
  assert.equal(obsWasMirroring, true);

  // First mirrored frame from the new primary forces a physics reset even when baseShouldReset is false.
  assert.equal(consumeObsMirrorPhysicsReset(state, false), true);
  assert.equal(state.mirrorNeedsPhysicsReset, false);
  assert.equal(consumeObsMirrorPhysicsReset(state, false), false);
});
