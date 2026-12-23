import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canAcceptStageInteractiveCommand,
  canCommitEnterHoloCard,
  planExternalPetOpened,
  planHoloCardToggle,
  planSarCardTransition,
  resetHoloCardExitSettings,
  resolveMainLoopPolicy,
  resolvePetCloseResult,
  shouldPauseStudioAgentDriver,
} from '../src/stage/stageModes.ts';

test('resetHoloCardExitSettings clears immersive, imported subject, and custom background while preserving other fields', () => {
  const dirty = {
    immersive: true,
    subjectMode: 'imported',
    bgPreset: 'custom',
    slabMode: true,
    foil: 'prism',
  };
  assert.deepEqual(resetHoloCardExitSettings(dirty), {
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: 'prism_cosmos',
    slabMode: true,
    foil: 'prism',
  });

  const nonCustomBg = {
    immersive: true,
    subjectMode: 'live2d',
    bgPreset: 'aurora_veil',
  };
  assert.deepEqual(resetHoloCardExitSettings(nonCustomBg), {
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: 'aurora_veil',
  });

  const alreadyClean = {
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: 'aurora_veil',
  };
  assert.equal(resetHoloCardExitSettings(alreadyClean), alreadyClean);
});

test('planHoloCardToggle enforces mutual exclusivity with Mini Stage, Desktop Pet, and SAR Card', () => {
  assert.deepEqual(
    planHoloCardToggle({
      holoCardOpen: true,
      sarCardOpen: false,
      petOpen: false,
      miniStageOpen: false,
    }),
    {
      action: 'exit',
      closeMiniStage: false,
      closePet: false,
      closeSarCard: false,
      dismissOverlays: false,
    }
  );

  assert.deepEqual(
    planHoloCardToggle({
      holoCardOpen: false,
      sarCardOpen: false,
      petOpen: false,
      miniStageOpen: true,
    }),
    {
      action: 'enter',
      closeMiniStage: true,
      closePet: false,
      closeSarCard: false,
      dismissOverlays: true,
    }
  );

  assert.deepEqual(
    planHoloCardToggle({
      holoCardOpen: false,
      sarCardOpen: true,
      petOpen: true,
      miniStageOpen: false,
    }),
    {
      action: 'enter',
      closeMiniStage: false,
      closePet: true,
      closeSarCard: true,
      dismissOverlays: true,
    }
  );
});

test('canCommitEnterHoloCard blocks Holo Card whenever Desktop Pet or Mini Stage is still active', () => {
  assert.equal(canCommitEnterHoloCard({ petOpen: false, miniStageOpen: false }), true);
  assert.equal(canCommitEnterHoloCard({ petOpen: true, miniStageOpen: false }), false);
  assert.equal(canCommitEnterHoloCard({ petOpen: false, miniStageOpen: true }), false);
  assert.equal(canCommitEnterHoloCard({ petOpen: true, miniStageOpen: true }), false);
});

test('planSarCardTransition exits Holo Card and dismisses overlays on open, and closes cleanly on toggle', () => {
  assert.deepEqual(
    planSarCardTransition({ sarCardOpen: false, holoCardOpen: true }, 'toggle'),
    {
      action: 'open',
      exitHoloCard: true,
      dismissOverlays: true,
    }
  );

  assert.deepEqual(
    planSarCardTransition({ sarCardOpen: true, holoCardOpen: false }, 'toggle'),
    {
      action: 'close',
      exitHoloCard: false,
      dismissOverlays: false,
    }
  );

  assert.deepEqual(
    planSarCardTransition({ sarCardOpen: true, holoCardOpen: true }, 'open'),
    {
      action: 'open',
      exitHoloCard: true,
      dismissOverlays: true,
    }
  );
});

test('planExternalPetOpened exits Holo Card when active, closes Mini Stage, and always dismisses conflicting overlays', () => {
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: true }), {
    exitHoloCard: true,
    closeMiniStage: true,
    dismissOverlays: true,
  });
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: false }), {
    exitHoloCard: false,
    closeMiniStage: true,
    dismissOverlays: true,
  });
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: false, miniStageOpen: false }), {
    exitHoloCard: false,
    closeMiniStage: false,
    dismissOverlays: true,
  });
});

test('resolvePetCloseResult keeps status synchronized even when ok response omits status payload', () => {
  const prev = { open: true, visible: true, characterId: 'langcore' };

  const withClosedStatus = resolvePetCloseResult(
    { ok: true, status: { ...prev, open: false, visible: false } },
    prev
  );
  assert.equal(withClosedStatus.closed, true);
  assert.equal(withClosedStatus.nextStatus?.open, false);

  const withoutStatusPayload = resolvePetCloseResult({ ok: true }, prev);
  assert.equal(withoutStatusPayload.closed, true);
  assert.deepEqual(withoutStatusPayload.nextStatus, {
    open: false,
    visible: false,
    characterId: 'langcore',
  });

  const stillOpen = resolvePetCloseResult({ ok: true, status: { ...prev, open: true } }, prev);
  assert.equal(stillOpen.closed, false);
  assert.equal(stillOpen.nextStatus?.open, true);

  const failed = resolvePetCloseResult({ ok: false }, prev);
  assert.equal(failed.closed, false);
  assert.equal(failed.nextStatus, null);

  // If WebSocket already delivered open: false while the HTTP close request failed, treat Pet as closed
  const closedViaWsBeforeHttpFailure = resolvePetCloseResult(
    { ok: false },
    { ...prev, open: false, visible: false }
  );
  assert.equal(closedViaWsBeforeHttpFailure.closed, true);
  assert.equal(closedViaWsBeforeHttpFailure.nextStatus, null);
});

test('shouldPauseStudioAgentDriver stays aligned with main-loop sampling skip conditions', () => {
  assert.equal(
    shouldPauseStudioAgentDriver({
      petOpen: false,
      sarCardOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: false,
    }),
    false
  );
  assert.equal(
    shouldPauseStudioAgentDriver({
      petOpen: true,
      sarCardOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: false,
    }),
    true
  );
  assert.equal(
    shouldPauseStudioAgentDriver({
      petOpen: false,
      sarCardOpen: true,
      miniStageOpen: false,
      obsMirrorStreaming: false,
    }),
    true
  );
  assert.equal(
    shouldPauseStudioAgentDriver({
      petOpen: false,
      sarCardOpen: true,
      miniStageOpen: true,
      obsMirrorStreaming: false,
    }),
    false
  );
  assert.equal(
    shouldPauseStudioAgentDriver({
      petOpen: false,
      sarCardOpen: true,
      miniStageOpen: false,
      obsMirrorStreaming: true,
    }),
    false
  );
});

test('resolveMainLoopPolicy pauses hidden main-stage rendering and 15Hz UI sync while SAR Card is open', () => {
  // Normal Studio: render main stage and sync UI params
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: false,
      petOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: false,
      renderMainStage: true,
      renderMiniStage: false,
      syncUiState: true,
    }
  );

  // SAR Card open without Mini Stage or OBS mirror: skip whole frame step (no hidden WebGL or 15Hz React re-renders)
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: true,
      petOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: true,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: false,
    }
  );

  // SAR Card open with Mini Stage PiP active: keep driving PiP, suppress hidden main stage and 15Hz React sync
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: true,
      petOpen: false,
      miniStageOpen: true,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: false,
      renderMainStage: false,
      renderMiniStage: true,
      syncUiState: false,
    }
  );

  // SAR Card open with OBS mirror streaming: keep stepping for OBS WebSocket frames, suppress hidden main stage and UI sync
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: true,
      petOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: true,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: false,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: false,
    }
  );

  // Desktop Pet open: normal Studio syncs Pet UI, SAR modal suppresses that sync
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: false,
      petOpen: true,
      miniStageOpen: false,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: false,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: true,
    }
  );
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: true,
      petOpen: true,
      miniStageOpen: false,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: true,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: false,
    }
  );

  // Hidden background OBS tick skips canvas rendering and React UI sync
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: false,
      sarCardOpen: false,
      petOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: true,
      isBackgroundTick: true,
      documentHidden: true,
    }),
    {
      skipFrame: false,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: false,
    }
  );

  // OBS browser source mode always renders the main stage, skips unused 15Hz React UI sync,
  // and is unaffected by SAR Card state
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: true,
      sarCardOpen: false,
      petOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: false,
      renderMainStage: true,
      renderMiniStage: false,
      syncUiState: false,
    }
  );
  assert.deepEqual(
    resolveMainLoopPolicy({
      isObsMode: true,
      sarCardOpen: true,
      petOpen: false,
      miniStageOpen: false,
      obsMirrorStreaming: false,
      isBackgroundTick: false,
      documentHidden: false,
    }),
    {
      skipFrame: false,
      renderMainStage: true,
      renderMiniStage: false,
      syncUiState: false,
    }
  );
});

test('App routes every Holo Card exit through handleExitHoloCard, guards async Pet->Holo transitions, and memoizes SarCardStage', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const rawFalseCalls = appSource.match(/\bsetHoloCardOpen\(\s*false\s*\)/g) ?? [];
  assert.equal(
    rawFalseCalls.length,
    1,
    `Expected setHoloCardOpen(false) only inside handleExitHoloCard, found ${rawFalseCalls.length}`
  );
  assert.match(
    appSource,
    /modeTransitionSeqRef\.current !== enterSeq/,
    'handleToggleHoloCard should abort stale async Desktop Pet close transitions'
  );
  assert.match(
    appSource,
    /shouldPauseStudioAgentDriver\(/,
    'App should pause Studio AgentDriver when SAR Card pauses the main loop'
  );

  const sarSource = readFileSync(new URL('../src/sarCard/SarCardStage.tsx', import.meta.url), 'utf8');
  assert.match(
    sarSource,
    /export const SarCardStage = memo\(/,
    'SarCardStage should be wrapped in React.memo'
  );
});

test('canAcceptStageInteractiveCommand allows commands only when Studio owns the stage (not OBS/Holo/SAR/Pet)', () => {
  for (const isObsMode of [false, true]) {
    for (const holoCardOpen of [false, true]) {
      for (const sarCardOpen of [false, true]) {
        for (const petOpen of [false, true]) {
          const allowed = canAcceptStageInteractiveCommand({
            isObsMode,
            holoCardOpen,
            sarCardOpen,
            petOpen,
          });
          assert.equal(
            allowed,
            !isObsMode && !holoCardOpen && !sarCardOpen && !petOpen
          );
        }
      }
    }
  }
});

test('resolveMainLoopPolicy stops drawing the Studio stage only while an OBS source is receiving frames', () => {
  const base = {
    isObsMode: false,
    sarCardOpen: false,
    petOpen: false,
    miniStageOpen: false,
    obsMirrorStreaming: true,
    isBackgroundTick: false,
    documentHidden: false,
    pauseMainRender: true,
  };
  // Paused with a live OBS source: keep stepping and syncing the panel, draw nothing.
  assert.deepEqual(resolveMainLoopPolicy(base), {
    skipFrame: false,
    renderMainStage: false,
    renderMiniStage: false,
    syncUiState: true,
  });
  // No OBS source (never connected, or it dropped): Studio draws again on its own.
  assert.equal(resolveMainLoopPolicy({ ...base, obsMirrorStreaming: false }).renderMainStage, true);
  // Mini Stage keeps its own renderer.
  assert.deepEqual(resolveMainLoopPolicy({ ...base, miniStageOpen: true }), {
    skipFrame: false,
    renderMainStage: false,
    renderMiniStage: true,
    syncUiState: true,
  });
  // The OBS page itself always draws, and the switch is off by default.
  assert.equal(resolveMainLoopPolicy({ ...base, isObsMode: true }).renderMainStage, true);
  assert.equal(resolveMainLoopPolicy({ ...base, pauseMainRender: undefined }).renderMainStage, true);
});

test('OBS suppresses Studio toasts and ordinary Studio keeps the same Agent while bridges load', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /const showToast = useCallback\([^\n]+\{\s*if \(isObsMode\) return;/);
  assert.match(app, /const shouldConnectAgent = !isObsMode \|\| \(obsBridgeChecked && !obsStudioConnected\)/);
  const effect = app.slice(app.indexOf('if (!shouldConnectAgent)'), app.indexOf('const obsMirrorStreaming =', app.indexOf('if (!shouldConnectAgent)')));
  assert.match(effect, /new AgentDriverEngine\(/);
  assert.match(effect, /\}, \[[^\]]*shouldConnectAgent[^\]]*\]\);/);
  assert.doesNotMatch(effect, /obsBridgeChecked|\bobsStudioConnected\b/);
});

test('mobile expression names can wrap to more than one line on narrow sheets', () => {
  const mobile = readFileSync(new URL('../src/components/MobileStudioChrome.tsx', import.meta.url), 'utf8');
  const button = mobile.match(/data-expr-id=\{preset.id\}[\s\S]*?<\/button>/)[0];
  assert.match(button, /\bmin-h-10\b/);
  assert.match(button, /\bwrap-anywhere\b/);
  assert.doesNotMatch(button, /\b(?:truncate|whitespace-nowrap|line-clamp-\d+)\b/);
});
