import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  MAX_GUESTS,
  createInitialCastHydrationPlan,
  createSoloCast,
  prunePendingCastRepo,
  recoverIfUnlinked,
} from '../src/stage/castCore.ts';
import { planExternalPetOpened } from '../src/stage/stageModes.ts';
import { resolveEffectiveManualMouth } from '../src/hooks/renderLoopCore.ts';
import { resolveSingingMouthPriority } from '../src/engine/singingLipSync.ts';
import {
  createPackageRepoLoadRegistry,
  partitionEvictedPackages,
} from '../src/packages/packageRepoLoadRegistry.ts';

const readRepoFile = (relPath) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

test('createPackageRepoLoadRegistry aborts superseded loads and prevents late overwrite', () => {
  const reg = createPackageRepoLoadRegistry();
  const load1 = reg.begin('owner/repo-a');
  assert.equal(load1.isStale(), false);
  assert.equal(load1.signal.aborted, false);

  const load2 = reg.begin('owner/repo-a');
  assert.equal(load1.signal.aborted, true);
  assert.equal(load1.isStale(), true);
  assert.equal(load2.signal.aborted, false);
  assert.equal(load2.isStale(), false);

  // Finishing stale load1 must not disturb load2's entry
  load1.finish();
  assert.equal(load2.isStale(), false);

  const load3 = reg.begin('owner/repo-a');
  assert.equal(load2.isStale(), true);
  assert.equal(load3.isStale(), false);
  load3.finish();
});

test('createPackageRepoLoadRegistry cancel tombstones prevent resurrecting unloaded repos', () => {
  const reg = createPackageRepoLoadRegistry();
  const inFlight = reg.begin('owner/repo-a');
  const other = reg.begin('owner/repo-b');

  reg.cancel('owner/repo-a');
  assert.equal(inFlight.signal.aborted, true);
  assert.equal(inFlight.isStale(), true);
  assert.equal(other.signal.aborted, false);
  assert.equal(other.isStale(), false);

  inFlight.finish();
  assert.equal(inFlight.isStale(), true);

  // Starting a fresh load for repo-a after unload works cleanly
  const reload = reg.begin('owner/repo-a');
  assert.equal(reload.signal.aborted, false);
  assert.equal(reload.isStale(), false);

  // cancelAll aborts every active repo load
  reg.cancelAll();
  assert.equal(reload.isStale(), true);
  assert.equal(other.isStale(), true);
});

test('createPackageRepoLoadRegistry respects external AbortSignal', () => {
  const reg = createPackageRepoLoadRegistry();
  const external = new AbortController();
  const load = reg.begin('owner/repo-a', external.signal);
  assert.equal(load.isStale(), false);
  external.abort();
  assert.equal(load.signal.aborted, true);
  assert.equal(load.isStale(), true);
  load.finish();

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const skipped = reg.begin('owner/repo-b', alreadyAborted.signal);
  assert.equal(skipped.signal.aborted, true);
  assert.equal(skipped.isStale(), true);
  skipped.finish();
});

test('partitionEvictedPackages returns evicted oldest repos and handles updates without eviction', () => {
  const pkg = (spec) => ({ repo: { spec } });
  const initial = [pkg('a/1'), pkg('a/2'), pkg('a/3')];

  const added = partitionEvictedPackages(initial, pkg('a/4'), 3);
  assert.deepEqual(
    added.evicted.map((p) => p.repo.spec),
    ['a/1']
  );
  assert.deepEqual(
    added.next.map((p) => p.repo.spec),
    ['a/2', 'a/3', 'a/4']
  );

  // Refreshing an already-loaded repo moves it to the end without evicting another repo
  const updated = partitionEvictedPackages(initial, pkg('a/1'), 3);
  assert.deepEqual(updated.evicted, []);
  assert.deepEqual(
    updated.next.map((p) => p.repo.spec),
    ['a/2', 'a/3', 'a/1']
  );

  // Enforces minimum capacity of 1 even if given <= 0
  const minCap = partitionEvictedPackages(initial, pkg('a/4'), 0);
  assert.deepEqual(
    minCap.evicted.map((p) => p.repo.spec),
    ['a/1', 'a/2', 'a/3']
  );
  assert.deepEqual(
    minCap.next.map((p) => p.repo.spec),
    ['a/4']
  );
});

test('prunePendingCastRepo removes only matching repo guests and preserves unrelated pending repos', () => {
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: '_~0~0~1~l,gh:org/repo-a:char1~0.34~0~1~l,gh:org/repo-b:char2~-0.34~0~1~l',
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: () => undefined,
  });
  assert.ok(plan.pending);
  assert.equal(plan.pending.parsed.guests.length, 2);

  // Unrelated repo leaves pending untouched
  const unchanged = prunePendingCastRepo(plan.pending, 'org/repo-c');
  assert.equal(unchanged, plan.pending);

  // Blank spec leaves pending untouched
  assert.equal(prunePendingCastRepo(plan.pending, '   '), plan.pending);

  // Unloading repo-a keeps repo-b pending
  const afterA = prunePendingCastRepo(plan.pending, 'org/repo-a');
  assert.ok(afterA);
  assert.deepEqual(
    afterA.parsed.guests.map((g) => g.characterId),
    ['gh:org/repo-b:char2']
  );

  // Unloading the last remaining remote repo clears pending to null
  assert.equal(prunePendingCastRepo(afterA, 'org/repo-b'), null);
});

test('recoverIfUnlinked relinks cast when all actors are unlinked', () => {
  const unlinkedSolo = {
    main: { ...createSoloCast().main, linked: false },
    guests: [],
  };
  const recoveredSolo = recoverIfUnlinked(unlinkedSolo);
  assert.equal(recoveredSolo.main.linked, true);

  const unlinkedGroup = {
    main: { ...createSoloCast().main, linked: false },
    guests: [
      { ...createSoloCast().main, key: 'g1', characterId: 'langcore', front: false, linked: false },
    ],
  };
  const recoveredGroup = recoverIfUnlinked(unlinkedGroup);
  assert.equal(recoveredGroup.main.linked, true);
  assert.equal(recoveredGroup.guests[0].linked, true);

  // Leaves cast unchanged if at least one actor is linked
  const oneLinked = {
    main: { ...createSoloCast().main, linked: false },
    guests: [
      { ...createSoloCast().main, key: 'g1', characterId: 'langcore', front: false, linked: true },
    ],
  };
  assert.equal(recoverIfUnlinked(oneLinked), oneLinked);
});

test('planExternalPetOpened closes Mini Stage alongside exiting Holo Card and overlays', () => {
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: true, miniStageOpen: true }), {
    exitHoloCard: true,
    closeMiniStage: true,
    dismissOverlays: true,
  });
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: false, miniStageOpen: false }), {
    exitHoloCard: false,
    closeMiniStage: false,
    dismissOverlays: true,
  });
});

test('resolveEffectiveManualMouth merges pending expression targets so singing yields immediately', () => {
  const manual = createDefaultParams();
  manual.ParamMouthOpenY = 0.0;
  manual.ParamMouthForm = 0.25;
  const out = {
    ParamMouthOpenY: 0,
    ParamMouthForm: 0.25,
    ParamMouthFunnel: 0,
    ParamMouthPucker: 0,
    ParamMouthTongueOut: 0,
    ParamMouthPress: 0,
    ParamMouthShrug: 0,
    ParamMouthUpperUp: 0,
    ParamMouthLowerDown: 0,
  };

  // Early blend frame: manual mouth is still closed, target expression opens it to 0.72
  resolveEffectiveManualMouth(manual, { ParamMouthOpenY: 0.72, ParamMouthForm: 0.85 }, out);
  assert.equal(out.ParamMouthOpenY, 0.72);
  assert.equal(out.ParamMouthForm, 0.85);
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: false,
      mode: 'manual',
      manualMouthOpenY: out.ParamMouthOpenY,
      manualMouthForm: out.ParamMouthForm,
      faceTrackingActive: false,
      allowDuringFaceTracking: true,
    }),
    'manual'
  );

  // Settling frame: manual mouth is still open (0.6), target closes to 0 -> stay manual until settled
  manual.ParamMouthOpenY = 0.6;
  resolveEffectiveManualMouth(manual, { ParamMouthOpenY: 0 }, out);
  assert.equal(out.ParamMouthOpenY, 0.6);

  // Null target uses manual values directly
  manual.ParamMouthOpenY = 0;
  manual.ParamMouthForm = 0.25;
  resolveEffectiveManualMouth(manual, null, out);
  assert.equal(out.ParamMouthOpenY, 0);
  assert.equal(out.ParamMouthForm, 0.25);
});

test('App, PetApp, render loop, consent modal, and music hook wire all concurrency and lifecycle guards', () => {
  const app = readRepoFile('src/App.tsx');
  const pet = readRepoFile('src/PetApp.tsx');
  const loop = readRepoFile('src/hooks/useMainStageRenderLoop.ts');
  const consent = readRepoFile('src/plugins/PluginConsentModal.tsx');
  const music = readRepoFile('src/hooks/useStudioMusic.ts');

  // Package repo load registry, probe-before-commit, eviction cleanup, and scoped pending cast pruning
  assert.match(app, /packageRepoLoadsRef\.current\.begin\(canonicalSpec, opts\?\.signal\)/);
  assert.match(app, /packageRepoLoadsRef\.current\.cancel\(repoSpec\)/);
  assert.match(app, /partitionEvictedPackages\(/);
  assert.match(app, /prunePendingCastRepo\(prevPendingCast, repoSpec\)/);
  assert.ok(
    app.indexOf('probeAccessoryImageWithFallback') < app.indexOf('registerRemoteCharacterPacks(pkg.characters)'),
    'Accessory image probes must run before committing remote character packs'
  );

  // Plugin timeline cleanup & consent modal guard
  assert.match(app, /onClearTimeline=\{clearPluginTimeline\}/);
  assert.match(app, /pendingConsentPluginRef\.current !== plugin/);
  assert.match(consent, /useLayoutEffect\(/);
  assert.match(consent, /timeoutRef\.current !== null/);

  // OBS failover push, reconnect clearPendingState, guest cap, and unlink recovery
  assert.match(app, /replayPendingOnReconnect: false/);
  assert.match(app, /sock\?\.clearPendingState\?\.\(\)/);
  assert.doesNotMatch(
    app,
    /if \(nextPrimary && \(msg\.status\.obsCount > prevCount \|\| !prevPrimary\)\) \{[\s\S]{0,180}if \(msg\.status\.obsCount > prevCount\)/
  );
  assert.match(app, /\.slice\(0, MAX_GUESTS\)/);
  assert.match(app, /recoverIfUnlinked\(\{/);

  // Desktop Pet handoff, monotonic status seq, failed-start publish, and Ctrl keyup/blur unlock
  assert.match(app, /releaseLocalMediaForPetRef\.current\(\)/);
  assert.match(app, /const cmdSeq = petStatusSeqRef\.current/);
  assert.match(app, /res\.status && cmdSeq === petStatusSeqRef\.current/);
  assert.match(pet, /publishStatusRef\.current\(\{ webcamActive: false \}\)/);
  assert.match(pet, /publishStatusRef\.current\(\{ audioActive: false \}\)/);
  assert.match(pet, /window\.addEventListener\('keyup', onKeyUp\)/);
  assert.match(pet, /window\.addEventListener\('blur', releaseCtrlLockFallback\)/);
  assert.match(pet, /const PET_RADIAL_HOLD_MS = 150;/);
  assert.match(pet, /openRadialMenu\?\.\(\);\s*\}, PET_RADIAL_HOLD_MS\);/);
  assert.match(pet, /if \(c\.pct >= 0 && c\.pct <= 20\)/);

  // Document PiP guards
  assert.match(app, /const miniStageOpen = pipWindow !== null && !pipWindow\.closed/);
  assert.match(app, /miniStageBusyRef\.current/);
  assert.match(app, /unmountedRef\.current \|\|\s*modeTransitionSeqRef\.current !== openSeq/);
  assert.match(app, /onPipWindowClosed:/);

  // Render loop early Pet exit, TTS precedence re-apply, and merged manual mouth priority
  assert.ok(
    loop.indexOf('if (isPetOpen)') < loop.indexOf('trackerRef.current.step('),
    'Render loop must exit early for Pet before stepping webcam sensors'
  );
  assert.ok(
    loop.indexOf('if (isPetOpen)') < loop.indexOf('stepMicLipSpeed('),
    'Render loop must exit early for Pet before stepping microphone sensors'
  );
  assert.ok(
    loop.lastIndexOf('applySpeechMouthOverride(') > loop.indexOf('applySandboxParamOverrides('),
    'Active TTS mouth override must be re-applied after AgentDriver, plugin timeline, and sandbox overrides'
  );
  assert.match(loop, /resolveEffectiveManualMouth\(/);

  // iPhone auto-mode gyro stop & AbortSignal wiring for validateMedia
  assert.match(app, /if \(autoMode\.shouldEnterWebcamMode\) \{\s*stopGyroRef\.current\(false\);/);
  assert.match(app, /validateMedia\(url, 'image', undefined, controller\.signal\)/);
  assert.match(music, /validateMedia\(url, 'audio', undefined, controller\.signal\)/);
  assert.equal(MAX_GUESTS, 3);

  // Desktop pet gracefulQuit notifies parent IPC immediately, OBS clears stale remote frames on state switch,
  // and HoloCardStage blocks concurrent bundle imports during offline export.
  const petMain = readRepoFile('electron/pet-main.cjs');
  const holo = readRepoFile('src/components/HoloCardStage.tsx');
  assert.match(petMain, /isQuitting = true;\s*try \{\s*process\.send\?\.\(\{ type: 'quitting' \}\);/);
  assert.match(app, /if \(characterChanged\) \{\s*obsRemoteFrameRef\.current = null;/);
  assert.match(app, /if \(msg\.state\.characterId !== targetCharacterIdRef\.current\) \{\s*obsRemoteFrameRef\.current = null;/);
  assert.match(holo, /if \(exportingRef\.current \|\| !fileList \|\| fileList\.length === 0\) return;/);
  assert.match(holo, /if \(exportingRef\.current \|\| id !== importId\.current\)/);
  assert.match(holo, /exportingRef\.current = true;\s*setExporting\(true\);/);
  assert.match(holo, /finally \{\s*exportingRef\.current = false;/);

  // Package repo load registry deletes entries instead of retaining aborted tombstones.
  const registrySrc = readRepoFile('src/packages/packageRepoLoadRegistry.ts');
  assert.match(registrySrc, /active\.delete\(spec\);/);
  assert.match(registrySrc, /active\.clear\(\);/);
  assert.doesNotMatch(registrySrc, /const tombstone/);
});
