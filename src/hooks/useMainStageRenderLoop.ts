import type React from 'react';
import { useEffect, useRef } from 'react';
import {
  createDefaultParams,
  type FaceTrackingConfig,
  type IPhoneBridgeStatus,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type PhysicsExternalForce,
  type RenderOptions,
  type TrackingMode,
  type TrackingSource,
  type TrackingTelemetry,
} from '../types/live2d';
import type { Live2DPhysicsEngine, Live2DWebGLRenderer } from 'banana-live2d-player';
import type { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';
import {
  createWebcamFramePacer,
  resolveEffectiveTrackingSource,
  shouldPaceWebcamFrame,
  type DeviceGyroTracker,
  type IPhoneVtsTracker,
  type WebcamFaceTracker,
  type WebcamFramePacer,
} from 'banana-live2d-player/tracking';
import type { LiveParamStore } from '../engine/liveParamStore';
import {
  createMicLipEnvelopeState,
  resetMicLipEnvelopeState,
  stepMicLipSpeed,
  type MicLipEnvelopeState,
} from '../engine/micLipEnvelope';
import type { MouthShape, SpeechEngine } from '../engine/speech';
import type { AgentDriverEngine } from '../engine/agentDriver';
import {
  applyBeatGrooveToParams,
  resolveFaceTrackingActive,
  resolveModeGrooveScale,
  type BeatGrooveSettings,
  type MusicBeatGrooveController,
} from '../engine/musicBeatGroove';
import {
  applySingingLipSyncToParams,
  IDLE_SINGING_STATUS,
  resolveSingingMouthPriority,
  type SingingLipSyncController,
  type SingingLipSyncSettings,
  type SingingLipSyncStatus,
} from '../engine/singingLipSync';
import type { HoloCardFrameInput } from '../components/HoloCardStage';
import type { MobileSheetId } from '../components/MobileStudioChrome';
import { applyActorView, applyLookShift, mirrorParams, type StageCast } from '../stage/cast';
import type { GuestRuntimeRegistry } from '../stage/guestRuntime';
import { resolveMainLoopPolicy } from '../stage/stageModes';
import { createBackgroundTicker, type ObsBridgeSocket } from '../bridge/obsBridgeClient';
import {
  OBS_FRAME_HEARTBEAT_MS,
  decodeParamValues,
  encodeParamValues,
  paramsArrayChanged,
  resolveMirrorExternalForce,
  resolveObsDriverTier,
  shouldResetMirrorPhysics,
  toMirrorPhysicsConfig,
  type ObsLiveFrame,
} from '../types/obsBridge';
import {
  applyDemoMotionParams,
  applySandboxParamOverrides,
  applySpeechMouthOverride,
  consumeObsMirrorPhysicsReset,
  createDefaultRenderOptions,
  fillHoloCardRenderOptions,
  resolveEffectiveManualMouth,
  stepAgentDriverInto,
  stepCursorGazeInto,
  stepExpressionTarget,
  stepMobileSheetRenderOptions,
  stepPluginMotionInto,
  stepStudioUiSyncState,
  syncObsMirrorEpoch,
  type ActivePluginMotionState,
  type ManualMouthValues,
  type StudioUiSyncAction,
  type StudioUiSyncState,
} from './renderLoopCore';
import { useStudioRenderLoop } from './useStudioRenderLoop';

export interface MockTrackingState {
  enabled: boolean;
  params: Partial<ParamValues>;
  telemetry: TrackingTelemetry;
  landmarks: Array<{ x: number; y: number; z: number }>;
}

export interface UseMainStageRenderLoopOptions {
  isObsMode: boolean;
  pipWindow: Window | null;
  idleTelemetry: TrackingTelemetry;
  speechEngine: SpeechEngine;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  rendererRef: React.MutableRefObject<Live2DWebGLRenderer | null>;
  physicsRef: React.MutableRefObject<Live2DPhysicsEngine>;
  trackerRef: React.MutableRefObject<WebcamFaceTracker>;
  gyroTrackerRef: React.MutableRefObject<DeviceGyroTracker>;
  iphoneTrackerRef: React.MutableRefObject<IPhoneVtsTracker>;
  audioRef: React.MutableRefObject<AudioLipSyncAnalyzer>;
  agentDriverRef: React.MutableRefObject<AgentDriverEngine | null>;
  beatGrooveRef: React.MutableRefObject<MusicBeatGrooveController>;
  singingLipSyncRef: React.MutableRefObject<SingingLipSyncController>;
  liveParamStoreRef: React.MutableRefObject<LiveParamStore>;
  guestRuntimesRef: React.MutableRefObject<GuestRuntimeRegistry>;
  initialQueryRef: React.MutableRefObject<{
    explicitWebcam: boolean;
    explicitDemo: boolean;
    obsLocalPhysics?: boolean;
  }>;
  manualParamsRef: React.MutableRefObject<ParamValues>;
  targetExprRef: React.MutableRefObject<Partial<ParamValues> | null>;
  liveParamsRef: React.MutableRefObject<ParamValues>;
  mainHeldParamsRef: React.MutableRefObject<ParamValues>;
  trackingModeRef: React.MutableRefObject<TrackingMode>;
  trackingSourceRef: React.MutableRefObject<TrackingSource>;
  trackingConfigRef: React.MutableRefObject<FaceTrackingConfig>;
  physicsConfigRef: React.MutableRefObject<PhysicsConfig>;
  renderOptionsRef: React.MutableRefObject<RenderOptions>;
  stageCastRef: React.MutableRefObject<StageCast>;
  pointerClientRef: React.MutableRefObject<{ x: number; y: number; active: boolean }>;
  cursorTargetRef: React.MutableRefObject<{ x: number; y: number }>;
  cursorEyesOnlyRef: React.MutableRefObject<boolean>;
  isMobileRef: React.MutableRefObject<boolean>;
  mobileSheetRef: React.MutableRefObject<MobileSheetId | null>;
  iphoneStatusRef: React.MutableRefObject<IPhoneBridgeStatus>;
  mockTrackingRef: React.MutableRefObject<MockTrackingState | null>;
  audioActiveRef: React.MutableRefObject<boolean>;
  beatGrooveEnabledRef: React.MutableRefObject<boolean>;
  beatGrooveSettingsRef: React.MutableRefObject<BeatGrooveSettings>;
  singingEnabledRef: React.MutableRefObject<boolean>;
  singingSettingsRef: React.MutableRefObject<SingingLipSyncSettings>;
  sarCardOpenRef: React.MutableRefObject<boolean>;
  petOpenRef: React.MutableRefObject<boolean>;
  miniStageOpenRef: React.MutableRefObject<boolean>;
  miniStageRenderRef: React.MutableRefObject<((params: ParamValues) => void) | null>;
  holoCardOpenRef: React.MutableRefObject<boolean>;
  holoCardRenderRef: React.MutableRefObject<((input: HoloCardFrameInput) => void) | null>;
  mobileFeedbackViewRef: React.MutableRefObject<RenderOptions | null>;
  activePluginMotionRef: React.MutableRefObject<ActivePluginMotionState | null>;
  sandboxParamOverridesRef: React.MutableRefObject<Map<string, Partial<Record<ParamId, number>>>>;
  obsSocketRef: React.MutableRefObject<ObsBridgeSocket | null>;
  obsCountRef: React.MutableRefObject<number>;
  obsIsPrimaryRef: React.MutableRefObject<boolean>;
  obsStudioConnectedRef: React.MutableRefObject<boolean>;
  obsRemoteFrameRef: React.MutableRefObject<ObsLiveFrame | null>;
  obsMirrorImpulseRef: React.MutableRefObject<{ x: number; y: number }>;
  obsLastFrameAtRef: React.MutableRefObject<number>;
  obsWasMirroringRef: React.MutableRefObject<boolean>;
  obsActivePresetParamsRef: React.MutableRefObject<Partial<ParamValues> | null>;
  obsLastSentFinalRef: React.MutableRefObject<number[] | null>;
  obsPhysicsResetSeqRef: React.MutableRefObject<number>;
  obsMirrorEpochRef?: React.MutableRefObject<number>;
  obsLastSentControlRef: React.MutableRefObject<number[] | null>;
  obsPauseRenderRef: React.MutableRefObject<boolean>;
  obsSyncBackgroundTickerRef: React.MutableRefObject<(() => void) | null>;
  drawLandmarksOverlay: (
    landmarks: Array<{ x: number; y: number; z: number }>,
    privacyMode: boolean
  ) => void;
  syncDetectedBpm: (bpm: number) => void;
  syncSingingStatus: (status: SingingLipSyncStatus) => void;
  setActiveMotionKey: (key: string | null) => void;
  setTelemetry: React.Dispatch<React.SetStateAction<TrackingTelemetry>>;
  onPipWindowClosed?: () => void;
}

interface MainStageScratch {
  readonly obsDecodedFinal: ParamValues;
  readonly obsDecodedControl: ParamValues;
  readonly obsEncodeFinalBuf: number[];
  readonly obsEncodeControlBuf: number[];
  readonly obsLastSentFinalBuf: number[];
  readonly obsLastSentControlBuf: number[];
  obsLastSentAt: number;
  mirrorStepAt: number;
  mirrorPrevGapMs: number;
  mirrorResetSeq: number;
  appliedMirrorEpoch: number;
  mirrorNeedsPhysicsReset: boolean;
  readonly mirrorForce: PhysicsExternalForce;
  mirrorConfigSource: PhysicsConfig | null;
  mirrorConfig: PhysicsConfig | null;
  readonly mainScratchParams: ParamValues;
  readonly mainView: RenderOptions;
  readonly stageView: RenderOptions;
  readonly effectiveOptsScratch: RenderOptions;
  readonly holoCardOptsScratch: RenderOptions;
  readonly sheetAutoOffset: { panY: number; zoomAdd: number };
  readonly speechMouth: MouthShape;
  readonly manualMouthScratch: ManualMouthValues;
  reportedClosedPip: Window | null;
  readonly singingStatusScratch: SingingLipSyncStatus;
  readonly uiSyncState: StudioUiSyncState;
  readonly uiSyncAction: StudioUiSyncAction;
  readonly webcamFramePacer: WebcamFramePacer;
  readonly micLipState: MicLipEnvelopeState;
}

const UNINIT = Symbol('uninitialized');

function copyNumberArrayInPlace(src: readonly number[], dst: number[]): number[] {
  dst.length = src.length;
  for (let i = 0; i < src.length; i += 1) {
    dst[i] = src[i];
  }
  return dst;
}

/**
 * Main Studio 60-120 FPS animation loop (App-only wrapper around `useStudioRenderLoop`).
 * Keeps all OBS/Cast/HoloCard/BeatGroove/Speech/Plugin orchestration out of `App.tsx`
 * and strictly isolated from the lazy `PetApp` chunk.
 */
export function useMainStageRenderLoop(opts: UseMainStageRenderLoopOptions): void {
  const scratchRef = useRef<MainStageScratch | typeof UNINIT>(UNINIT);
  if (scratchRef.current === UNINIT) {
    scratchRef.current = {
      obsDecodedFinal: createDefaultParams(),
      obsDecodedControl: createDefaultParams(),
      obsEncodeFinalBuf: [],
      obsEncodeControlBuf: [],
      obsLastSentFinalBuf: [],
      obsLastSentControlBuf: [],
      obsLastSentAt: 0,
      mirrorStepAt: -Infinity,
      mirrorPrevGapMs: 0,
      mirrorResetSeq: 0,
      appliedMirrorEpoch: 0,
      mirrorNeedsPhysicsReset: false,
      mirrorForce: { gravityX: 0, gravityY: 0, impulseX: 0, impulseY: 0 },
      mirrorConfigSource: null,
      mirrorConfig: null,
      mainScratchParams: createDefaultParams(),
      mainView: createDefaultRenderOptions('studio'),
      stageView: createDefaultRenderOptions('studio'),
      effectiveOptsScratch: createDefaultRenderOptions('studio'),
      holoCardOptsScratch: createDefaultRenderOptions('transparent'),
      sheetAutoOffset: { panY: 0, zoomAdd: 0 },
      speechMouth: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
      manualMouthScratch: {
        ParamMouthOpenY: 0,
        ParamMouthForm: 0.25,
        ParamMouthFunnel: 0,
        ParamMouthPucker: 0,
        ParamMouthTongueOut: 0,
        ParamMouthPress: 0,
        ParamMouthShrug: 0,
        ParamMouthUpperUp: 0,
        ParamMouthLowerDown: 0,
      },
      reportedClosedPip: null,
      singingStatusScratch: { ...IDLE_SINGING_STATUS },
      uiSyncState: { accum: 0, lastDetected: false, hadLiveTelemetry: false },
      uiSyncAction: { syncLiveParams: false, telemetryAction: 'none' },
      webcamFramePacer: createWebcamFramePacer(),
      micLipState: createMicLipEnvelopeState(),
    };
  }
  const stageScratch = scratchRef.current;
  const stageRectRef = useRef<{ width: number; height: number } | null>(null);
  const { canvasRef } = opts;

  useEffect(() => {
    const updateRect = () => {
      const el = canvasRef.current;
      if (!el) {
        stageRectRef.current = null;
        return;
      }
      const rect = el.getBoundingClientRect();
      stageRectRef.current = { width: rect.width, height: rect.height };
    };
    updateRect();
    const el = canvasRef.current;
    const observer =
      el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateRect) : null;
    if (el && observer) {
      observer.observe(el);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', updateRect);
      window.addEventListener('orientationchange', updateRect);
      window.addEventListener('scroll', updateRect, { passive: true, capture: true });
    }
    return () => {
      observer?.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', updateRect);
        window.removeEventListener('orientationchange', updateRect);
        window.removeEventListener('scroll', updateRect, true);
      }
    };
  }, [canvasRef]);

  const targetWindow = opts.pipWindow && !opts.pipWindow.closed ? opts.pipWindow : null;

  useStudioRenderLoop({
    enabled: true,
    targetWindow,
    onResume: () => {
      stageScratch.uiSyncState.accum = 0;
      stageScratch.uiSyncState.lastDetected = false;
      stageScratch.uiSyncState.hadLiveTelemetry = false;
      stageScratch.obsLastSentAt = 0;
      stageScratch.mirrorStepAt = -Infinity;
      stageScratch.mirrorPrevGapMs = 0;
      shouldPaceWebcamFrame(stageScratch.webcamFramePacer, 0, 0);
    },
    shouldSkipFrame: (now) => {
      const webcamFpsLimit = opts.trackingConfigRef.current.webcamFpsLimit;
      const webcamPacingActive =
        webcamFpsLimit > 0 &&
        opts.trackingModeRef.current === 'webcam' &&
        opts.trackerRef.current.isRunning() &&
        resolveEffectiveTrackingSource({
          trackingSource: opts.trackingSourceRef.current,
          isMobile: opts.isMobileRef.current,
          isObsMode: opts.isObsMode,
        }) === 'webcam';
      return !shouldPaceWebcamFrame(
        stageScratch.webcamFramePacer,
        now,
        webcamPacingActive ? webcamFpsLimit : 0
      );
    },
    setupBackground: (triggerBackgroundFrame) => {
      const bgTicker = !opts.isObsMode
        ? createBackgroundTicker(() => {
            if (document.hidden && opts.obsCountRef.current > 0 && opts.obsIsPrimaryRef.current) {
              triggerBackgroundFrame();
            }
          }, 20)
        : null;

      const syncBackgroundTicker = () => {
        if (!bgTicker) return;
        if (document.hidden && opts.obsCountRef.current > 0 && opts.obsIsPrimaryRef.current) {
          bgTicker.start();
        } else {
          bgTicker.stop();
        }
      };

      opts.obsSyncBackgroundTickerRef.current = syncBackgroundTicker;
      document.addEventListener('visibilitychange', syncBackgroundTicker);
      syncBackgroundTicker();

      return () => {
        document.removeEventListener('visibilitychange', syncBackgroundTicker);
        if (opts.obsSyncBackgroundTickerRef.current === syncBackgroundTicker) {
          opts.obsSyncBackgroundTickerRef.current = null;
        }
        bgTicker?.dispose();
      };
    },
    onFrame: (now, dt, isBackgroundTick, sharedScratch) => {
      const {
        isObsMode,
        idleTelemetry,
        speechEngine,
        canvasRef,
        rendererRef,
        physicsRef,
        trackerRef,
        gyroTrackerRef,
        iphoneTrackerRef,
        audioRef,
        agentDriverRef,
        beatGrooveRef,
        singingLipSyncRef,
        liveParamStoreRef,
        guestRuntimesRef,
        initialQueryRef,
        manualParamsRef,
        targetExprRef,
        liveParamsRef,
        mainHeldParamsRef,
        trackingModeRef,
        trackingSourceRef,
        trackingConfigRef,
        physicsConfigRef,
        renderOptionsRef,
        stageCastRef,
        pointerClientRef,
        cursorTargetRef,
        cursorEyesOnlyRef,
        isMobileRef,
        mobileSheetRef,
        iphoneStatusRef,
        mockTrackingRef,
        audioActiveRef,
        beatGrooveEnabledRef,
        beatGrooveSettingsRef,
        singingEnabledRef,
        singingSettingsRef,
        sarCardOpenRef,
        petOpenRef,
        miniStageOpenRef,
        miniStageRenderRef,
        holoCardOpenRef,
        holoCardRenderRef,
        mobileFeedbackViewRef,
        activePluginMotionRef,
        sandboxParamOverridesRef,
        obsSocketRef,
        obsCountRef,
        obsIsPrimaryRef,
        obsStudioConnectedRef,
        obsRemoteFrameRef,
        obsMirrorImpulseRef,
        obsLastFrameAtRef,
        obsWasMirroringRef,
        obsActivePresetParamsRef,
        obsLastSentFinalRef,
        obsPhysicsResetSeqRef,
        obsLastSentControlRef,
        obsPauseRenderRef,
        drawLandmarksOverlay,
        syncDetectedBpm,
        syncSingingStatus,
        setActiveMotionKey,
        setTelemetry,
      } = opts;

      const pipClosed = Boolean(opts.pipWindow?.closed);
      if (pipClosed && opts.pipWindow) {
        miniStageOpenRef.current = false;
        if (stageScratch.reportedClosedPip !== opts.pipWindow) {
          stageScratch.reportedClosedPip = opts.pipWindow;
          opts.onPipWindowClosed?.();
        }
      }
      const obsMirrorStreaming =
        !isObsMode &&
        obsCountRef.current > 0 &&
        obsIsPrimaryRef.current &&
        Boolean(obsSocketRef.current?.isOpen());
      const loopPolicy = resolveMainLoopPolicy({
        isObsMode,
        sarCardOpen: sarCardOpenRef.current,
        petOpen: petOpenRef.current,
        miniStageOpen: miniStageOpenRef.current && !pipClosed,
        obsMirrorStreaming,
        isBackgroundTick,
        documentHidden: document.hidden,
        // Holo Card and the mobile feedback view read the stage canvas, so they keep it drawn.
        pauseMainRender:
          obsPauseRenderRef.current && !holoCardOpenRef.current && !mobileFeedbackViewRef.current,
      });
      if (loopPolicy.skipFrame) {
        return;
      }

      if (isObsMode) {
        syncObsMirrorEpoch(stageScratch, opts.obsMirrorEpochRef?.current ?? 0);
        const obsNow = performance.now();
        const obsTier = resolveObsDriverTier({
          studioConnected: obsStudioConnectedRef.current,
          lastStudioFrameAgeMs:
            obsLastFrameAtRef.current > 0 ? obsNow - obsLastFrameAtRef.current : Infinity,
          iphoneReceiving: iphoneTrackerRef.current.isReceiving(),
          explicitWebcam: initialQueryRef.current.explicitWebcam,
          explicitDemo: initialQueryRef.current.explicitDemo,
        });
        if (obsTier === 'studio-mirror' && obsRemoteFrameRef.current) {
          const remoteFrame = obsRemoteFrameRef.current;
          let mirroredFinal = decodeParamValues(remoteFrame.params, stageScratch.obsDecodedFinal);
          if (initialQueryRef.current.obsLocalPhysics) {
            // Studio's pose already holds blink, breath and its own physics. Recompute only the
            // physics outputs here, so they advance every OBS frame instead of every Studio frame.
            const resetSeq = remoteFrame.physicsResetSeq;
            const frameGapMs = now - stageScratch.mirrorStepAt;
            if (
              consumeObsMirrorPhysicsReset(
                stageScratch,
                shouldResetMirrorPhysics({
                  wasMirroring: obsWasMirroringRef.current,
                  frameGapMs,
                  prevFrameGapMs: stageScratch.mirrorPrevGapMs,
                  resetSeq,
                  appliedResetSeq: stageScratch.mirrorResetSeq,
                })
              )
            ) {
              physicsRef.current.reset();
              obsMirrorImpulseRef.current.x = obsMirrorImpulseRef.current.y = 0;
            }
            if (Number.isFinite(resetSeq)) {
              stageScratch.mirrorResetSeq = Math.max(stageScratch.mirrorResetSeq, resetSeq as number);
            }
            stageScratch.mirrorPrevGapMs = frameGapMs;
            stageScratch.mirrorStepAt = now;
            if (
              stageScratch.mirrorConfigSource !== physicsConfigRef.current ||
              !stageScratch.mirrorConfig
            ) {
              stageScratch.mirrorConfigSource = physicsConfigRef.current;
              stageScratch.mirrorConfig = toMirrorPhysicsConfig(stageScratch.mirrorConfigSource);
            }
            mirroredFinal = physicsRef.current.update(
              dt,
              mirroredFinal,
              stageScratch.mirrorConfig,
              false,
              resolveMirrorExternalForce(
                remoteFrame.externalForce,
                dt,
                obsMirrorImpulseRef.current,
                stageScratch.mirrorForce
              )
            );
          }
          obsWasMirroringRef.current = true;
          liveParamsRef.current = mirroredFinal;

          const baseOpts = renderOptionsRef.current;
          const cast = stageCastRef.current;
          if (cast.guests.length > 0) {
            rendererRef.current?.render(
              mirroredFinal,
              applyActorView(baseOpts, cast.main, stageScratch.mainView)
            );
            const guestControl = remoteFrame.control
              ? decodeParamValues(remoteFrame.control, stageScratch.obsDecodedControl)
              : mirroredFinal;
            const stageView = stageScratch.stageView;
            stageView.head9AxisEnabled = baseOpts.head9AxisEnabled;
            stageView.zoom = baseOpts.zoom;
            stageView.panX = baseOpts.panX;
            stageView.panY = baseOpts.panY;
            const guestBlink = remoteFrame.allowAutoBlink ?? true;
            const guestLookAtCursor = remoteFrame.lookAtCursor ?? false;
            for (let i = 0; i < cast.guests.length; i++) {
              const guest = cast.guests[i];
              guestRuntimesRef.current.get(guest.key)?.step(
                dt,
                guestControl,
                guest,
                stageView,
                physicsConfigRef.current,
                guestBlink,
                undefined,
                guestLookAtCursor
              );
            }
          } else {
            rendererRef.current?.render(mirroredFinal, baseOpts);
          }
          return;
        }
        if (obsWasMirroringRef.current) {
          obsWasMirroringRef.current = false;
          stageScratch.mirrorNeedsPhysicsReset = false;
          // Smoothly blend from the last mirrored pose into the active expression idle pose
          // instead of snapping abruptly to neutral defaults when Studio disconnects.
          Object.assign(manualParamsRef.current, stageScratch.obsDecodedFinal);
          targetExprRef.current = {
            ...createDefaultParams(),
            ...(obsActivePresetParamsRef.current ?? {}),
          };
        }
      }

      if (targetExprRef.current) {
        if (stepExpressionTarget(manualParamsRef.current, targetExprRef.current, dt)) {
          targetExprRef.current = null;
        }
      }

      const isPetOpen = petOpenRef.current;
      if (isPetOpen) {
        resetMicLipEnvelopeState(stageScratch.micLipState);
        singingLipSyncRef.current.suppressImmediate();
        syncSingingStatus(IDLE_SINGING_STATUS);
        if (loopPolicy.syncUiState) {
          stageScratch.uiSyncState.accum += dt;
          if (stageScratch.uiSyncState.accum >= 0.08) {
            stageScratch.uiSyncState.accum = 0;
            liveParamStoreRef.current.syncLive(manualParamsRef.current);
          }
        }
        return;
      }

      const mode = trackingModeRef.current;
      const working = sharedScratch.workingParams;
      Object.assign(working, manualParamsRef.current);
      let allowAutoBlink = true;
      let externalForce: PhysicsExternalForce | undefined;

      if (mode === 'cursor') {
        const ptr = pointerClientRef.current;
        const facePt = ptr.active ? (rendererRef.current?.faceClientPoint() ?? null) : null;
        let stageRect = facePt ? stageRectRef.current : null;
        if (facePt && !stageRect && canvasRef.current) {
          const measured = canvasRef.current.getBoundingClientRect();
          stageRect = { width: measured.width, height: measured.height };
          stageRectRef.current = stageRect;
        }
        const eyeAnchor =
          facePt && stageRect
            ? {
                x: facePt.x,
                y: facePt.y,
                radiusX: Math.max(120, stageRect.width * 0.45),
                radiusY: Math.max(120, stageRect.height * 0.45),
              }
            : null;
        stepCursorGazeInto(
          working,
          {
            cursorTarget: cursorTargetRef.current,
            pointerClient: ptr.active ? ptr : null,
            eyeAnchor,
            eyesOnly: cursorEyesOnlyRef.current,
          },
          sharedScratch.cursorEyeSmooth,
          sharedScratch.cursorSmooth,
          dt
        );
      } else if (mode === 'gyro' && gyroTrackerRef.current.isRunning()) {
        const gyroSample = gyroTrackerRef.current.step(
          dt,
          trackingConfigRef.current.headSensitivity
        );
        Object.assign(working, gyroSample.params);
        externalForce = gyroSample.externalForce;
      } else if (mode === 'demo') {
        applyDemoMotionParams(working, now);
      }

      let latestTelemetry: TrackingTelemetry | null = null;
      const effectiveSource = resolveEffectiveTrackingSource({
        trackingSource: trackingSourceRef.current,
        isMobile: isMobileRef.current,
        isObsMode,
      });
      const useIphoneNow =
        iphoneTrackerRef.current.isReceiving() &&
        (isObsMode || (mode === 'webcam' && effectiveSource === 'iphone'));
      const iphoneWaiting =
        !isObsMode &&
        mode === 'webcam' &&
        effectiveSource === 'iphone' &&
        iphoneStatusRef.current.connected;

      if (mode === 'webcam' && mockTrackingRef.current?.enabled) {
        const mock = mockTrackingRef.current;
        latestTelemetry = mock.telemetry;
        allowAutoBlink = false;
        Object.assign(working, mock.params);
        drawLandmarksOverlay(mock.landmarks, trackingConfigRef.current.privacyMode);
      } else if (useIphoneNow || iphoneWaiting) {
        const { params: tracked, telemetry: tel } = iphoneTrackerRef.current.step(
          trackingConfigRef.current
        );
        latestTelemetry = tel;
        if (tracked && tel.faceDetected) {
          allowAutoBlink = false;
          const baseCheek = working.ParamCheek;
          Object.assign(working, tracked);
          working.ParamCheek = Math.max(baseCheek, tracked.ParamCheek ?? 0);
        }
      } else if (mode === 'webcam' && trackerRef.current.isRunning()) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current,
          miniStageOpenRef.current ? { petEyeCompensation: true } : undefined
        );
        latestTelemetry = tel;
        if (tracked && tel.faceDetected) {
          allowAutoBlink = false;
          Object.assign(working, tracked);
        }
        drawLandmarksOverlay(
          trackerRef.current.getLandmarks(),
          trackingConfigRef.current.privacyMode
        );
      }

      if (audioActiveRef.current) {
        stepMicLipSpeed(
          working,
          audioRef.current,
          stageScratch.micLipState,
          dt,
          trackingConfigRef.current.smoothing,
          trackingConfigRef.current.mouthSensitivity,
          trackingConfigRef.current.micLipSpeed
        );
      } else {
        resetMicLipEnvelopeState(stageScratch.micLipState);
      }

      // Optional music beat/energy-adaptive groove (strictly off & zero-read when idle or face-blocked)
      const faceTrackingActive = resolveFaceTrackingActive({
        trackingMode: mode,
        mockTrackingActive: Boolean(mockTrackingRef.current?.enabled),
        webcamRunning: trackerRef.current.isRunning(),
        iphoneReceiving: useIphoneNow,
      });
      const grooveSettings = beatGrooveSettingsRef.current;
      if (faceTrackingActive && !grooveSettings.allowDuringFaceTracking) {
        beatGrooveRef.current.suppressImmediate();
        syncDetectedBpm(0);
      } else if (!isObsMode) {
        const grooveAllowed = beatGrooveEnabledRef.current;
        const grooveScale = resolveModeGrooveScale(mode, faceTrackingActive, grooveSettings);
        const groove = beatGrooveRef.current.sample(dt, grooveAllowed, grooveScale);
        applyBeatGrooveToParams(working, groove, { faceTrackingActive, settings: grooveSettings });
        syncDetectedBpm(grooveAllowed ? groove.detectedBpm : 0);
      }

      // Sample TTS once per frame so arbitration knows whether speech owns the mouth.
      const ttsActive = speechEngine.sampleMouth(stageScratch.speechMouth, dt);

      // Optional real-time vocal singing lip sync (strict arbitration: TTS > Mic > Manual > Webcam > Singing)
      const singingSettings = singingSettingsRef.current;
      if (isObsMode || !singingEnabledRef.current) {
        singingLipSyncRef.current.suppressImmediate();
        syncSingingStatus(IDLE_SINGING_STATUS);
      } else {
        const manualMouth = resolveEffectiveManualMouth(
          manualParamsRef.current,
          targetExprRef.current,
          stageScratch.manualMouthScratch
        );
        const yieldedTo = resolveSingingMouthPriority({
          ttsActive,
          micActive: audioActiveRef.current,
          mode,
          manualMouthOpenY: manualMouth.ParamMouthOpenY,
          manualMouthForm: manualMouth.ParamMouthForm,
          manualMouthFunnel: manualMouth.ParamMouthFunnel,
          manualMouthPucker: manualMouth.ParamMouthPucker,
          manualMouthTongueOut: manualMouth.ParamMouthTongueOut,
          manualMouthPress: manualMouth.ParamMouthPress,
          manualMouthShrug: manualMouth.ParamMouthShrug,
          manualMouthUpperUp: manualMouth.ParamMouthUpperUp,
          manualMouthLowerDown: manualMouth.ParamMouthLowerDown,
          faceTrackingActive,
          allowDuringFaceTracking: singingSettings.allowDuringFaceTracking,
        });
        const statusOut = stageScratch.singingStatusScratch;
        if (yieldedTo !== null) {
          singingLipSyncRef.current.suppressImmediate();
          statusOut.active = false;
          statusOut.confidence = 0;
          statusOut.viseme = 'REST';
          statusOut.yieldedTo = yieldedTo;
          syncSingingStatus(statusOut);
        } else {
          const singingSample = singingLipSyncRef.current.sample(dt, true, singingSettings);
          applySingingLipSyncToParams(working, singingSample, null);
          statusOut.active = singingSample.active;
          statusOut.confidence = singingSample.confidence;
          statusOut.viseme = singingSample.viseme;
          statusOut.yieldedTo = null;
          syncSingingStatus(statusOut);
        }
      }

      // Speech synthesis viseme override takes priority over face/audio/manual/singing mouth values
      if (ttsActive) {
        applySpeechMouthOverride(working, stageScratch.speechMouth);
      }

      // Autonomous AI Agent driver (keyframes, lip-sync, semantic idle motion, blend-out).
      // When Studio TTS is inactive, AgentDriver lip-sync owns mouth parameters directly.
      if (stepAgentDriverInto(working, agentDriverRef.current, dt)) {
        allowAutoBlink = false;
      }

      // Active declarative / sandbox plugin motion timeline
      const pluginMotion = activePluginMotionRef.current;
      if (pluginMotion) {
        if (stepPluginMotionInto(working, pluginMotion, dt)) {
          activePluginMotionRef.current = null;
          setActiveMotionKey(null);
        }
      }

      // Active approved sandbox plugin parameter overrides (bounded & auto-cleared on stop)
      applySandboxParamOverrides(working, sandboxParamOverridesRef.current);

      // Re-apply active Studio TTS mouth override after AgentDriver, plugin timelines, and
      // sandbox overrides so active TTS cannot be stomped mid-utterance.
      if (ttsActive) {
        applySpeechMouthOverride(working, stageScratch.speechMouth);
      }

      // Stage cast: `working` is the one live control frame. Linked actors follow it together;
      // an unlinked actor replays the frame it last followed and keeps its own idle blink.
      const cast = stageCastRef.current;
      const castActive = cast.guests.length > 0;
      const lookAtCursor = mode === 'cursor';
      let mainInput = working;
      let mainAutoBlink = allowAutoBlink;
      if (castActive) {
        if (cast.main.linked) {
          const scratch = stageScratch.mainScratchParams;
          if (cast.main.mirror) mirrorParams(working, scratch);
          else Object.assign(scratch, working);
          if (lookAtCursor) {
            const shift = cast.main.offsetX * renderOptionsRef.current.zoom;
            applyLookShift(scratch, cast.main.mirror ? -shift : shift);
          }
          Object.assign(mainHeldParamsRef.current, scratch);
          mainInput = scratch;
        } else {
          mainInput = mainHeldParamsRef.current;
          mainAutoBlink = true;
        }
      }

      const mainForce = castActive && !cast.main.linked ? undefined : externalForce;
      const finalParams = physicsRef.current.update(
        dt,
        mainInput,
        physicsConfigRef.current,
        mainAutoBlink,
        mainForce
      );
      liveParamsRef.current = finalParams;

      if (
        !isObsMode &&
        obsCountRef.current > 0 &&
        obsIsPrimaryRef.current &&
        obsSocketRef.current?.isOpen()
      ) {
        const encodedFinal = encodeParamValues(finalParams, stageScratch.obsEncodeFinalBuf);
        const encodedControl = castActive
          ? encodeParamValues(working, stageScratch.obsEncodeControlBuf)
          : undefined;
        const changed =
          paramsArrayChanged(obsLastSentFinalRef.current, encodedFinal) ||
          (castActive &&
            encodedControl !== undefined &&
            paramsArrayChanged(obsLastSentControlRef.current, encodedControl)) ||
          (!castActive && obsLastSentControlRef.current !== null);
        if (changed || now - stageScratch.obsLastSentAt >= OBS_FRAME_HEARTBEAT_MS) {
          stageScratch.obsLastSentAt = now;
          obsLastSentFinalRef.current = copyNumberArrayInPlace(
            encodedFinal,
            stageScratch.obsLastSentFinalBuf
          );
          obsLastSentControlRef.current = encodedControl
            ? copyNumberArrayInPlace(encodedControl, stageScratch.obsLastSentControlBuf)
            : null;
          obsSocketRef.current.sendFrame({
            params: encodedFinal,
            ...(encodedControl
              ? { control: encodedControl, allowAutoBlink, lookAtCursor }
              : {}),
            ...(obsPhysicsResetSeqRef.current > 0
              ? { physicsResetSeq: obsPhysicsResetSeqRef.current }
              : {}),
            ...(mainForce
              ? { externalForce: mainForce, externalForceDt: Math.round(dt * 1e5) / 1e5 }
              : {}),
            ts: Date.now(),
          });
        }
      }

      if (!loopPolicy.renderMiniStage && !loopPolicy.renderMainStage && !loopPolicy.syncUiState) {
        return;
      }

      const sheetOpen =
        isMobileRef.current &&
        mobileSheetRef.current !== null &&
        window.innerHeight >= window.innerWidth;
      const targetPanYOffset = sheetOpen
        ? mobileSheetRef.current === 'expr' || mobileSheetRef.current === 'params'
          ? 0.1
          : 0.08
        : 0;
      const effectiveOpts = stepMobileSheetRenderOptions(
        renderOptionsRef.current,
        sheetOpen,
        targetPanYOffset,
        stageScratch.sheetAutoOffset,
        dt,
        stageScratch.effectiveOptsScratch
      );

      if (loopPolicy.renderMiniStage) {
        miniStageRenderRef.current?.(finalParams);
      } else if (loopPolicy.renderMainStage) {
        if (holoCardOpenRef.current) {
          const holoRender = holoCardRenderRef.current;
          if (holoRender) {
            let renderedLive2d = false;
            const renderLive2d = () => {
              if (renderedLive2d) return;
              renderedLive2d = true;
              // Always fit 100% of the Live2D rig cleanly inside clip space across every viewport size
              // (desktop, split-screen <1024px, tablet, and mobile) so tall hair/ears/ahoge are never clipped;
              // HoloCardStage's alpha-bbox normalizer then frames the tight silhouette isotropically to 5:7.
              const cardLiveOpts = fillHoloCardRenderOptions(
                effectiveOpts,
                stageScratch.holoCardOptsScratch
              );
              rendererRef.current?.render(finalParams, cardLiveOpts);
            };
            holoRender({
              dtSec: dt,
              timeSec: now / 1000,
              mode,
              params: finalParams,
              pointerNormX: sharedScratch.cursorSmooth.x,
              pointerNormY: sharedScratch.cursorSmooth.y,
              live2dCanvas: canvasRef.current,
              renderLive2d,
            });
          }
        } else if (mobileFeedbackViewRef.current) {
          // Keep the annotated character clear of the mobile note sheet without moving the shared stage.
          rendererRef.current?.render(finalParams, mobileFeedbackViewRef.current);
        } else if (castActive) {
          rendererRef.current?.render(
            finalParams,
            applyActorView(effectiveOpts, cast.main, stageScratch.mainView)
          );
          // Guests never draw debug overlays; they share the stage zoom / pan.
          const stageView = stageScratch.stageView;
          stageView.head9AxisEnabled = effectiveOpts.head9AxisEnabled;
          stageView.zoom = effectiveOpts.zoom;
          stageView.panX = effectiveOpts.panX;
          stageView.panY = effectiveOpts.panY;
          for (let i = 0; i < cast.guests.length; i++) {
            const guest = cast.guests[i];
            guestRuntimesRef.current.get(guest.key)?.step(
              dt,
              working,
              guest,
              stageView,
              physicsConfigRef.current,
              allowAutoBlink,
              externalForce,
              lookAtCursor
            );
          }
        } else {
          rendererRef.current?.render(finalParams, effectiveOpts);
        }
      }

      if (loopPolicy.syncUiState) {
        const uiAction = stepStudioUiSyncState(
          stageScratch.uiSyncState,
          dt,
          latestTelemetry,
          stageScratch.uiSyncAction
        );
        if (uiAction.syncLiveParams) {
          // While the main character holds its pose, the panel must keep showing the frame
          // that is still being edited (it drives the linked guests).
          liveParamStoreRef.current.syncLive(
            castActive && !cast.main.linked ? working : finalParams
          );
        }
        if (uiAction.telemetryAction === 'set' && latestTelemetry) {
          setTelemetry(latestTelemetry);
        } else if (uiAction.telemetryAction === 'clear') {
          setTelemetry((prev) =>
            prev.error ? { ...idleTelemetry, error: prev.error } : idleTelemetry
          );
        }
      }
    },
  });
}
