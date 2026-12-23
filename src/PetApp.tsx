import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDefaultParams,
  createDefaultTrackingConfig,
  mergeTrackingConfig,
  type FaceTrackingConfig,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type TrackingMode,
  type TrackingTelemetry,
} from './types/live2d';
import {
  CHARACTER_PACKS,
  DEFAULT_CHARACTER_ID,
  findCharacterPack,
  getCharacterPack,
  resolvePackCopy,
} from './characters/registry';
import {
  filterPetCharacterPacks,
  resolvePetInitialCharacterId,
} from './characters/petPackFilter';
import {
  formatExpressionLabel,
  listExpressionPresets,
  resolveExpressionPreset,
} from './characters/expressions';
import { composePartStates, resolveEffectivePartVisibility } from './characters/partVisibility';
import { Live2DPhysicsEngine, Live2DWebGLRenderer, parseRigManifest } from 'banana-live2d-player';
import { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';
import {
  createMicLipEnvelopeState,
  resetMicLipEnvelopeState,
  stepMicLipSpeed,
} from './engine/micLipEnvelope';
import { WebcamFaceTracker } from 'banana-live2d-player/tracking';
import type { CharacterPack } from './characters/types';
import {
  shouldSuppressPetContextMenu,
  type PetBridgeMessage,
  type PetCharacterOption,
  type PetLiveFrame,
  type PetMainAction,
  type PetNetworkDiagnosticReport,
  type PetPartStateMap,
  type PetSyncState,
} from './types/petBridge';
import { AgentDriverEngine } from './engine/agentDriver';
import { PetBridgeSocket } from './bridge/petBridgeClient';
import {
  applyPetManualPatch,
  applyPetRemoteLiveFrame,
  buildPetExpressionTarget,
  resolvePetCameraEndedState,
  switchPetCharacterPose,
} from './bridge/petPlayback';
import {
  applyDemoMotionParams,
  stepAgentDriverInto,
  stepCursorGazeInto,
  stepExpressionTarget,
} from './hooks/renderLoopCore';
import { useStudioRenderLoop } from './hooks/useStudioRenderLoop';
import { hasLiveVideoTrack, inspectForegroundWebcamState } from './hooks/webcamRecovery';
import { useI18n } from './i18n/translations';
import type { AiDeepSeekConfig, AiMonitorSnapshot, AiQuotaPatch } from './types/aiMonitor';
import { applyAiMonitorMotionInto } from './engine/aiMonitorMotion';
import { createIdleLifestyleState, stepIdleLifestyleInto } from './engine/idleLifestyle';
import { PetAiOverlay, type PetInteractionBubble } from './components/PetAiOverlay';

const DEFAULT_PHYSICS: PhysicsConfig = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 3.4,
  ledPulse: true,
};

const DEFAULT_TRACKING_CONFIG: FaceTrackingConfig = createDefaultTrackingConfig({
  showLandmarks: false,
});

const PET_RENDER_OPTIONS: RenderOptions = {
  showMeshWireframe: false,
  showPivots: false,
  showBounds: false,
  head9AxisEnabled: true,
  backgroundStyle: 'transparent',
  zoom: 0.96,
  panX: 0,
  panY: 0.01,
};

const PET_RADIAL_HOLD_MS = 150;

const IDLE_TELEMETRY: TrackingTelemetry = {
  active: false,
  fps: 0,
  faceDetected: false,
  confidence: 0,
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  jawOpen: 0,
  eyeBlinkL: 0,
  eyeBlinkR: 0,
};

const PET_AVAILABLE_PACKS = filterPetCharacterPacks(
  CHARACTER_PACKS,
  typeof window === 'undefined'
    ? null
    : new URLSearchParams(window.location.search).get('packs')
);
const PET_PACK_ALLOWLIST: ReadonlySet<string> | null =
  PET_AVAILABLE_PACKS.length < CHARACTER_PACKS.length
    ? new Set(PET_AVAILABLE_PACKS.map((pack) => pack.id))
    : null;
const PET_FALLBACK_CHARACTER_ID = PET_AVAILABLE_PACKS[0]?.id ?? DEFAULT_CHARACTER_ID;

function findPetCharacterPack(id: string | undefined): CharacterPack | undefined {
  const found = findCharacterPack(id);
  if (!found) return undefined;
  if (PET_PACK_ALLOWLIST && !PET_PACK_ALLOWLIST.has(found.id)) return undefined;
  return found;
}

function getInitialCharacterId(): string {
  const requested = new URLSearchParams(window.location.search).get('character');
  return resolvePetInitialCharacterId(requested, PET_AVAILABLE_PACKS, DEFAULT_CHARACTER_ID);
}

function charactersEqual(a: PetCharacterOption[], b: PetCharacterOption[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].name !== b[i].name || a[i].rigUrl !== b[i].rigUrl) {
      return false;
    }
  }
  return true;
}

function pointInElement(el: HTMLElement | null, x: number, y: number, pad = 6): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
}

export function PetApp() {
  const { locale, t } = useI18n();

  const defaultCharacters = useMemo<PetCharacterOption[]>(
    () =>
      PET_AVAILABLE_PACKS.map((c) => ({
        id: c.id,
        name: resolvePackCopy(c, locale).name,
        rigUrl: c.rigUrl,
      })),
    [locale]
  );

  const [characters, setCharacters] = useState<PetCharacterOption[]>(defaultCharacters);
  const [characterId, setCharacterId] = useState<string>(getInitialCharacterId);
  const [trackingMode, setTrackingMode] = useState<TrackingMode>('cursor');
  const [visible, setVisible] = useState(true);
  const [characterVisible, setCharacterVisible] = useState(true);
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [taskbarLean, setTaskbarLean] = useState(false);
  const [clickThroughLocked, setClickThroughLocked] = useState(false);
  const [captureProtected, setCaptureProtected] = useState(false);
  const [captureProtectionSupported, setCaptureProtectionSupported] = useState(true);
  const [mainStateHydrated, setMainStateHydrated] = useState<boolean>(
    () => typeof window === 'undefined' || !window.petAPI?.getMainState
  );
  const [ctrlUnlockReady, setCtrlUnlockReady] = useState(false);
  const [petToast, setPetToast] = useState<string | null>(null);
  const [webcamActive, setWebcamActive] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [activeExpressionId, setActiveExpressionId] = useState<string>('default');
  const [autoLeisureActive, setAutoLeisureActive] = useState<boolean>(true);
  const [aiMonitor, setAiMonitor] = useState<AiMonitorSnapshot | null>(null);
  const [interactionBubble, setInteractionBubble] = useState<PetInteractionBubble | null>(null);
  const [networkPanelOpen, setNetworkPanelOpen] = useState(false);
  const [networkChecking, setNetworkChecking] = useState(false);
  const [networkReport, setNetworkReport] = useState<PetNetworkDiagnosticReport | null>(null);
  const [hovered, setHovered] = useState(false);
  const [loading, setLoading] = useState(true);
  const [rendererError, setRendererError] = useState<string | null>(null);
  const [rendererRetryTick, setRendererRetryTick] = useState(0);
  const [rigError, setRigError] = useState<string | null>(null);
  const [rigRetryTick, setRigRetryTick] = useState(0);
  const [contextRestoreTick, setContextRestoreTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resizeGripRef = useRef<HTMLDivElement | null>(null);
  const errorChipRef = useRef<HTMLDivElement | null>(null);
  const rendererErrorRef = useRef<string | null>(null);
  rendererErrorRef.current = rendererError;
  const rigErrorRef = useRef<string | null>(null);
  rigErrorRef.current = rigError;

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());
  const micLipStateRef = useRef(createMicLipEnvelopeState());
  const socketRef = useRef<PetBridgeSocket | null>(null);
  const agentDriverRef = useRef<AgentDriverEngine | null>(null);
  const characterIdRef = useRef(characterId);
  characterIdRef.current = characterId;

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetParamsRef = useRef<ParamValues | null>(null);
  const trackingModeRef = useRef<TrackingMode>('cursor');
  const cursorEyesOnlyRef = useRef<boolean>(false);
  const trackingConfigRef = useRef<FaceTrackingConfig>(DEFAULT_TRACKING_CONFIG);
  const captureFpsSyncedRef = useRef(false);
  const physicsConfigRef = useRef<PhysicsConfig>(DEFAULT_PHYSICS);
  const petRenderOptionsRef = useRef<RenderOptions>({ ...PET_RENDER_OPTIONS });
  const partStatesRef = useRef<PetPartStateMap>({});
  const exprPartOverridesRef = useRef<Record<string, boolean>>({});
  const rigDefaultsRef = useRef<Record<string, boolean>>({});
  const rigOpacitiesRef = useRef<Record<string, number>>({});
  const activeExpressionIdRef = useRef<string>('default');
  const autoLeisureActiveRef = useRef<boolean>(true);
  autoLeisureActiveRef.current = autoLeisureActive;
  const aiMonitorRef = useRef<AiMonitorSnapshot | null>(null);
  aiMonitorRef.current = aiMonitor;
  const aiMonitorExprIdRef = useRef<string | null>(null);
  const aiInteractiveElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const leisureClockRef = useRef<number>(0);
  const leisureBeatIdRef = useRef<string>('default');
  const idleLifestyleRef = useRef(createIdleLifestyleState());
  const remoteFrameRef = useRef<PetLiveFrame | null>(null);
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const petTelemetryAccumRef = useRef<number>(0);

  const webcamActiveRef = useRef(false);
  webcamActiveRef.current = webcamActive;
  const audioActiveRef = useRef(false);
  audioActiveRef.current = audioActive;
  const clickThroughLockedRef = useRef(false);
  clickThroughLockedRef.current = clickThroughLocked;
  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;
  const characterVisibleRef = useRef(true);
  characterVisibleRef.current = characterVisible;
  const taskbarLeanRef = useRef(false);
  taskbarLeanRef.current = taskbarLean;
  const taskbarLeanAppliedRef = useRef(false);
  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const rendering = mainStateHydrated && visible && !pageHidden && characterVisible;
  useEffect(() => {
    const sync = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  const ctrlPressedRef = useRef(false);
  const hasNativeCtrlPollingRef = useRef(true);
  const ctrlUnlockReadyRef = useRef(false);
  ctrlUnlockReadyRef.current = ctrlUnlockReady;
  const suppressContextMenuUntilRef = useRef(0);

  const isDraggingRef = useRef(false);
  const isResizingRef = useRef(false);
  const isMiddleZoomingRef = useRef(false);
  const rmbPressRef = useRef<{ timerId: number | null; radialOpened: boolean } | null>(null);
  const pointerDownInfoRef = useRef<{ x: number; y: number; time: number; overChar: boolean } | null>(null);
  const interactionRef = useRef<{ kind: 'headpat' | 'teacup' | 'poke' | 'hydration' | 'alert'; startMs: number; endMs: number } | null>(null);
  const interactionTimerRef = useRef<number | null>(null);
  const lowQuotaAlertedRef = useRef<Map<string, number>>(new Map());
  const hoverHideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastPassthroughRef = useRef<boolean>(true);
  const lastPassthroughCtrlArmedRef = useRef<boolean>(false);
  const lastPointerHitCheckRef = useRef<number>(0);
  const webcamStartPromiseRef = useRef<Promise<void> | null>(null);
  const audioStartPromiseRef = useRef<Promise<void> | null>(null);
  const publishStatusRef = useRef<
    (overrides?: {
      visible?: boolean;
      clickThroughLocked?: boolean;
      captureProtected?: boolean;
      characterId?: string;
      webcamActive?: boolean;
      audioActive?: boolean;
    }) => void
  >(() => {});
  const cameraInterruptedRef = useRef(t.cameraInterrupted);
  cameraInterruptedRef.current = t.cameraInterrupted;
  const loadFailedRef = useRef(t.loadFailed);
  loadFailedRef.current = t.loadFailed;
  const errorTelemetrySentRef = useRef(false);

  useEffect(() => {
    document.title = '';
  }, []);

  const showPetToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setPetToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setPetToast(null);
    }, 1500);
  }, []);

  const publishStatus = useCallback(
    (overrides?: {
      visible?: boolean;
      clickThroughLocked?: boolean;
      captureProtected?: boolean;
      characterId?: string;
      webcamActive?: boolean;
      audioActive?: boolean;
      activeExpressionId?: string;
      autoLeisureActive?: boolean;
    }) => {
      const nextVisible = overrides?.visible ?? visible;
      const nextLocked = overrides?.clickThroughLocked ?? clickThroughLocked;
      const nextCaptureProtected = overrides?.captureProtected ?? captureProtected;
      const nextChar = overrides?.characterId ?? characterId;
      const nextWebcam = overrides?.webcamActive ?? webcamActive;
      const nextAudio = overrides?.audioActive ?? audioActive;
      const nextExpr = overrides?.activeExpressionId ?? activeExpressionId;
      const nextAutoLeisure = overrides?.autoLeisureActive ?? autoLeisureActive;

      const activePack = findPetCharacterPack(nextChar) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
      const transformSpec = activePack.transform;
      const transformTarget = transformSpec ? findPetCharacterPack(transformSpec.target) : undefined;
      const trayTransform =
        transformSpec && transformTarget
          ? {
              target: transformTarget.id,
              icon: transformSpec.icon,
              label:
                transformSpec.label[locale] ??
                transformSpec.label['zh-CN'] ??
                transformSpec.label.en,
            }
          : null;
      const trayExpressions = listExpressionPresets(activePack).map((preset) => ({
        id: preset.id,
        label: formatExpressionLabel(preset, locale, t.exprNames),
      }));

      window.petAPI?.syncTrayState({
        characterId: nextChar,
        characters,
        webcamActive: nextWebcam,
        audioActive: nextAudio,
        transform: trayTransform,
        expressions: trayExpressions,
        activeExpressionId: nextExpr,
        autoLeisureActive: nextAutoLeisure,
      });

      if (!mainStateHydrated) return;

      socketRef.current?.send({
        type: 'pet:status',
        status: {
          available: true,
          open: true,
          visible: nextVisible,
          clickThroughLocked: nextLocked,
          captureProtected: nextCaptureProtected,
          captureProtectionSupported,
          characterId: nextChar,
          webcamActive: nextWebcam,
          audioActive: nextAudio,
          electronAvailable: true,
        },
      });
    },
    [
      activeExpressionId,
      audioActive,
      autoLeisureActive,
      captureProtected,
      captureProtectionSupported,
      characterId,
      characters,
      clickThroughLocked,
      locale,
      mainStateHydrated,
      t.exprNames,
      visible,
      webcamActive,
    ]
  );

  publishStatusRef.current = publishStatus;

  useEffect(() => {
    publishStatus();
  }, [publishStatus]);

  const stopPetWebcam = useCallback(() => {
    webcamStartPromiseRef.current = null;
    webcamActiveRef.current = false;
    trackerRef.current.stop();
    setWebcamActive(false);
    socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
  }, []);

  const handlePetCameraEnded = useCallback(() => {
    const next = resolvePetCameraEndedState(
      trackingModeRef.current,
      cameraInterruptedRef.current
    );
    webcamStartPromiseRef.current = null;
    webcamActiveRef.current = false;
    trackerRef.current.stop();
    setWebcamActive(next.webcamActive);
    if (next.trackingMode !== trackingModeRef.current) {
      trackingModeRef.current = next.trackingMode;
      setTrackingMode(next.trackingMode);
    }
    publishStatusRef.current({ webcamActive: next.webcamActive });
    socketRef.current?.send({
      type: 'pet:telemetry',
      telemetry: { ...IDLE_TELEMETRY, error: next.error },
    });
    showPetToast(next.error);
  }, [showPetToast]);

  // Recover from streams killed or paused while the Pet window was hidden.
  useEffect(() => {
    const onVisibilityChange = () => {
      const video = videoRef.current;
      const state = inspectForegroundWebcamState({
        running: trackerRef.current.isRunning(),
        starting: Boolean(webcamStartPromiseRef.current),
        hidden: document.hidden,
        video,
      });
      if (state === 'track-ended') {
        handlePetCameraEnded();
      } else if (state === 'resume-video' && video) {
        Promise.resolve(video.play()).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [handlePetCameraEnded]);

  const startPetWebcam = useCallback(async () => {
    const video = videoRef.current;
    if (!video || trackerRef.current.isRunning() || webcamStartPromiseRef.current) return;
    captureFpsSyncedRef.current = true;
    void trackerRef.current.setCaptureFpsLimit(trackingConfigRef.current.webcamFpsLimit);
    const start = trackerRef.current.start(video, t.cameraUnsupported, handlePetCameraEnded);
    webcamStartPromiseRef.current = start;
    try {
      await start;
      if (webcamStartPromiseRef.current !== start || !trackerRef.current.isRunning()) return;
      if (!hasLiveVideoTrack(video.srcObject)) {
        handlePetCameraEnded();
        return;
      }
      setWebcamActive(true);
      trackingModeRef.current = 'webcam';
      setTrackingMode('webcam');
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, active: true },
      });
    } catch (err) {
      if (webcamStartPromiseRef.current !== start) return;
      const error = err instanceof Error ? err.message : t.toastCameraFailed;
      setWebcamActive(false);
      publishStatusRef.current({ webcamActive: false });
      showPetToast(t.toastCameraFailed);
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, error },
      });
    } finally {
      if (webcamStartPromiseRef.current === start) {
        webcamStartPromiseRef.current = null;
      }
    }
  }, [handlePetCameraEnded, showPetToast, t.cameraUnsupported, t.toastCameraFailed]);

  const stopPetAudio = useCallback(() => {
    audioStartPromiseRef.current = null;
    audioRef.current.stop();
    resetMicLipEnvelopeState(micLipStateRef.current);
    setAudioActive(false);
  }, []);

  const startPetAudio = useCallback(async () => {
    if (audioActiveRef.current || audioStartPromiseRef.current) return;
    const start = audioRef.current.start();
    audioStartPromiseRef.current = start;
    try {
      await start;
      if (audioStartPromiseRef.current !== start || !audioRef.current.isRunning()) return;
      setAudioActive(true);
    } catch (err) {
      if (audioStartPromiseRef.current === start) {
        const error = err instanceof Error ? err.message : t.toastMicDenied;
        setAudioActive(false);
        publishStatusRef.current({ audioActive: false });
        showPetToast(t.toastMicDenied);
        socketRef.current?.send({
          type: 'pet:telemetry',
          telemetry: { ...IDLE_TELEMETRY, error },
        });
      }
    } finally {
      if (audioStartPromiseRef.current === start) {
        audioStartPromiseRef.current = null;
      }
    }
  }, [showPetToast, t.toastMicDenied]);

  const computeEffectivePetParts = useCallback((packOverride?: CharacterPack): PetPartStateMap => {
    const pack =
      packOverride ??
      findPetCharacterPack(characterIdRef.current) ??
      getCharacterPack(PET_FALLBACK_CHARACTER_ID);
    const baseVisibility: Record<string, boolean> = {};
    for (const [id, st] of Object.entries(partStatesRef.current)) {
      baseVisibility[id] = st.visible;
    }
    const activePreset = resolveExpressionPreset(activeExpressionIdRef.current, pack);
    const effectiveVis = resolveEffectivePartVisibility({
      rigDefaults: rigDefaultsRef.current,
      baseVisibility,
      expressionVisibility: activePreset?.partVisibility,
      exprPartOverrides: exprPartOverridesRef.current,
      props: pack.props,
    });
    return composePartStates(partStatesRef.current, effectiveVis, rigOpacitiesRef.current);
  }, []);

  const syncEffectivePetParts = useCallback(
    (packOverride?: CharacterPack): PetPartStateMap => {
      const composed = computeEffectivePetParts(packOverride);
      rendererRef.current?.updatePartState(composed);
      return composed;
    },
    [computeEffectivePetParts]
  );

  const applyPetExpressionLocal = useCallback(
    (expressionId: string, opts?: { manual?: boolean; showToast?: boolean }) => {
      const pack =
        findPetCharacterPack(characterIdRef.current) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
      const preset = resolveExpressionPreset(expressionId, pack);
      if (!preset) return;
      activeExpressionIdRef.current = preset.id;
      setActiveExpressionId(preset.id);
      exprPartOverridesRef.current = {};
      targetParamsRef.current = buildPetExpressionTarget(
        manualParamsRef.current,
        targetParamsRef.current,
        preset.params
      );
      syncEffectivePetParts(pack);
      if (opts?.manual) {
        leisureClockRef.current = 0;
        leisureBeatIdRef.current = 'default';
        const nextAuto = preset.id === 'default' ? autoLeisureActiveRef.current : false;
        if (nextAuto !== autoLeisureActiveRef.current) {
          autoLeisureActiveRef.current = nextAuto;
          setAutoLeisureActive(nextAuto);
        }
      }
      if (opts?.showToast) {
        showPetToast(formatExpressionLabel(preset, locale, t.exprNames));
      }
    },
    [locale, showPetToast, syncEffectivePetParts, t.exprNames]
  );

  const handleSelectCharacterLocal = useCallback((nextId: string) => {
    const nextPack = findPetCharacterPack(nextId);
    if (!nextPack) return;
    if (nextId !== characterIdRef.current) {
      const prevPack =
        findPetCharacterPack(characterIdRef.current) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
      manualParamsRef.current = switchPetCharacterPose(
        manualParamsRef.current, targetParamsRef.current, prevPack, nextPack
      );
      targetParamsRef.current = null;
      characterIdRef.current = nextId;
      activeExpressionIdRef.current = 'default';
      setActiveExpressionId('default');
      // Start leisure clock partway through rest so custom pack actions play shortly after switching pose
      leisureClockRef.current = nextPack.expressions && nextPack.expressions.length > 0 ? 4.2 : 0;
      leisureBeatIdRef.current = 'default';
      exprPartOverridesRef.current = {};
      partStatesRef.current = {};
      showPetToast(resolvePackCopy(nextPack, locale).name);
    }
    setCharacterId(nextId);
    socketRef.current?.send({ type: 'pet:character-changed', characterId: nextId });
  }, [locale, showPetToast]);

  // Clean up media streams and toast timer only when PetApp unmounts (never on renderer retry).
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      trackerRef.current.stop();
      audioRef.current.stop();
    };
  }, []);

  // Initialize WebGL2 renderer once (retryable via rendererRetryTick)
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current, {
          onContextRestored: () => {
            setContextRestoreTick((n) => n + 1);
          },
        });
        setRendererError(null);
        if (!activeRigUrl && errorTelemetrySentRef.current) {
          errorTelemetrySentRef.current = false;
          if (!trackerRef.current.isRunning()) {
            socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
          }
        }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        setRendererError(error);
        setLoading(false);
        errorTelemetrySentRef.current = true;
        socketRef.current?.send({
          type: 'pet:telemetry',
          telemetry: { ...IDLE_TELEMETRY, error },
        });
      }
    }
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [rendererRetryTick]);

  const activeRigUrl = useMemo(() => {
    const activeChar =
      characters.find((c) => c.id === characterId) ??
      defaultCharacters.find((c) => c.id === characterId) ??
      defaultCharacters[0];
    return activeChar?.rigUrl ?? '';
  }, [characterId, characters, defaultCharacters]);

  // Load / hot-swap character rig (strictly keyed on primitive activeRigUrl)
  useEffect(() => {
    if (!activeRigUrl || !rendererRef.current) return;
    let cancelled = false;

    async function loadRig() {
      setLoading(true);
      setRigError(null);
      try {
        const pack = findPetCharacterPack(characterId) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
        const res = await fetch(activeRigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawJson: unknown = await res.json();
        const data = parseRigManifest(rawJson, pack.id);
        if (cancelled) return;
        const defaults: Record<string, boolean> = {};
        const opacities: Record<string, number> = {};
        for (const p of data.parts) {
          defaults[p.id] = p.visible;
          opacities[p.id] = p.opacity;
        }
        rigDefaultsRef.current = defaults;
        rigOpacitiesRef.current = opacities;
        physicsRef.current.setChains(data.physics, data.physicsFps);
        physicsRef.current.setHeadRange(data.headRange);
        physicsRef.current.setHairTuning(pack.render.hairPhysics);
        physicsRef.current.reset();
        if (rendererRef.current) {
          await rendererRef.current.loadRig(data, pack.render);
          if (!cancelled) {
            setRigError(null);
            if (errorTelemetrySentRef.current) {
              errorTelemetrySentRef.current = false;
              if (!trackerRef.current.isRunning()) {
                socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
              }
            }
            syncEffectivePetParts(pack);
          }
        }
      } catch (err) {
        if (!cancelled) {
          const error = err instanceof Error ? err.message : String(err);
          setRigError(error);
          showPetToast(loadFailedRef.current);
          errorTelemetrySentRef.current = true;
          socketRef.current?.send({
            type: 'pet:telemetry',
            telemetry: { ...IDLE_TELEMETRY, error },
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadRig();
    return () => {
      cancelled = true;
    };
  }, [activeRigUrl, characterId, contextRestoreTick, rendererRetryTick, rigRetryTick, showPetToast, syncEffectivePetParts]);

  // Apply synced state from Studio WebUI
  const applySyncState = useCallback(
    (state: PetSyncState) => {
      if (Array.isArray(state.characters) && state.characters.length > 0) {
        const allowedCharacters = PET_PACK_ALLOWLIST
          ? state.characters.filter((c) => PET_PACK_ALLOWLIST.has(c.id))
          : state.characters;
        if (allowedCharacters.length > 0) {
          setCharacters((prev) => (charactersEqual(prev, allowedCharacters) ? prev : allowedCharacters));
        }
      }
      const nextCharacterId =
        state.characterId && findPetCharacterPack(state.characterId) ? state.characterId : undefined;
      const charChanged = Boolean(nextCharacterId && nextCharacterId !== characterIdRef.current);
      if (nextCharacterId) {
        setCharacterId((prev) => (prev === nextCharacterId ? prev : nextCharacterId));
      }
      let shouldSyncParts = false;
      if (charChanged) {
        exprPartOverridesRef.current = {};
        if (!state.partStates) {
          partStatesRef.current = {};
        }
      }
      if (state.activeExpressionId) {
        const exprChanged = state.activeExpressionId !== activeExpressionIdRef.current;
        activeExpressionIdRef.current = state.activeExpressionId;
        setActiveExpressionId(state.activeExpressionId);
        if (exprChanged && !state.exprPartOverrides) {
          exprPartOverridesRef.current = {};
        }
        shouldSyncParts = true;
      }
      if (state.exprPartOverrides && typeof state.exprPartOverrides === 'object') {
        exprPartOverridesRef.current = { ...state.exprPartOverrides };
        shouldSyncParts = true;
      }
      if (state.trackingMode) {
        trackingModeRef.current = state.trackingMode;
        setTrackingMode(state.trackingMode);
      }
      if (typeof state.cursorEyesOnly === 'boolean') {
        cursorEyesOnlyRef.current = state.cursorEyesOnly;
      }
      if (state.trackingConfig) {
        const prevLimit = trackingConfigRef.current.webcamFpsLimit;
        trackingConfigRef.current = mergeTrackingConfig(
          trackingConfigRef.current,
          state.trackingConfig
        );
        if (
          !captureFpsSyncedRef.current ||
          trackingConfigRef.current.webcamFpsLimit !== prevLimit
        ) {
          captureFpsSyncedRef.current = true;
          void trackerRef.current.setCaptureFpsLimit(trackingConfigRef.current.webcamFpsLimit);
        }
      }
      if (state.physicsConfig) {
        physicsConfigRef.current = state.physicsConfig;
      }
      if (state.partStates) {
        partStatesRef.current = state.partStates;
        shouldSyncParts = true;
      }
      if (shouldSyncParts) {
        const targetPack = nextCharacterId ? findPetCharacterPack(nextCharacterId) : undefined;
        syncEffectivePetParts(targetPack);
      }
      if (state.manualParams) {
        targetParamsRef.current = { ...createDefaultParams(), ...state.manualParams };
      }
      if (typeof state.head9AxisEnabled === 'boolean') {
        petRenderOptionsRef.current.head9AxisEnabled = state.head9AxisEnabled;
      }
      // Only honor explicit handoff booleans (initial boot/reconnect); runtime toggles use tracking:command
      if (typeof state.webcamEnabled === 'boolean') {
        if (state.webcamEnabled && !trackerRef.current.isRunning()) {
          void startPetWebcam();
        } else if (!state.webcamEnabled && trackerRef.current.isRunning()) {
          stopPetWebcam();
        }
      }
      if (typeof state.audioLipSyncEnabled === 'boolean') {
        if (state.audioLipSyncEnabled && !audioActiveRef.current) {
          void startPetAudio();
        } else if (!state.audioLipSyncEnabled && audioActiveRef.current) {
          stopPetAudio();
        }
      }
    },
    [startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam, syncEffectivePetParts]
  );

  const calibratePet = useCallback((calibrationId?: string) => {
    if (!trackerRef.current.isRunning()) {
      showPetToast(t.toastCalibrateUnavailable);
      return;
    }
    trackerRef.current.calibrateOnNextPose((telemetry) => {
      showPetToast(t.toastCalibrated);
      if (calibrationId) {
        socketRef.current?.send({
          type: 'pet:telemetry',
          telemetry,
          calibrationId,
        });
      }
    });
  }, [showPetToast, t.toastCalibrateUnavailable, t.toastCalibrated]);

  // Connect to local Vite bridge WebSocket (role=pet)
  useEffect(() => {
    const sock = new PetBridgeSocket(
      'pet',
      (msg: PetBridgeMessage) => {
        if (msg.type === 'state:sync') {
          applySyncState(msg.state);
        } else if (msg.type === 'frame:params') {
          remoteFrameRef.current = msg.frame;
          if (msg.frame.source === 'manual' && !msg.frame.mouthOnly) {
            manualParamsRef.current = applyPetManualPatch(
              manualParamsRef.current, targetParamsRef.current, msg.frame.params
            );
            targetParamsRef.current = null;
          }
        } else if (msg.type === 'tracking:command') {
          if (msg.action === 'start-webcam') {
            void startPetWebcam();
          } else if (msg.action === 'stop-webcam') {
            stopPetWebcam();
            if (trackingModeRef.current === 'webcam') {
              trackingModeRef.current = 'cursor';
              setTrackingMode('cursor');
            }
          } else if (msg.action === 'calibrate') {
            calibratePet(msg.calibrationId);
          } else if (msg.action === 'start-audio') {
            void startPetAudio();
          } else if (msg.action === 'stop-audio') {
            stopPetAudio();
          }
        } else if (msg.type === 'studio:connection') {
          if (!msg.connected) {
            remoteFrameRef.current = null;
          }
        }
      },
      (connected) => {
        if (connected) {
          publishStatusRef.current();
          const pendingError = rendererErrorRef.current ?? rigErrorRef.current;
          if (pendingError) {
            errorTelemetrySentRef.current = true;
            socketRef.current?.send({
              type: 'pet:telemetry',
              telemetry: { ...IDLE_TELEMETRY, error: pendingError },
            });
          }
        }
      }
    );

    socketRef.current = sock;
    return () => {
      sock.dispose();
      socketRef.current = null;
    };
  }, [applySyncState, calibratePet, startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam]);

  // Local dev Agent Driver WebSocket bridge (role=pet)
  useEffect(() => {
    const engine = new AgentDriverEngine({
      role: 'pet',
      schedulePlaybackCheck: window.petAPI?.schedulePlaybackCheck,
      getCanvas: () => canvasRef.current,
      getCapabilities: () => {
        const pack =
          findPetCharacterPack(characterIdRef.current) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
        const effectiveStates = computeEffectivePetParts(pack);
        return {
          role: 'pet',
          characterId: pack.id,
          availableCharacters: PET_AVAILABLE_PACKS.map((p) => p.id),
          expressions: listExpressionPresets(pack).map((e) => e.id),
          props: pack.props.map((prop) => ({
            id: prop.id,
            label: prop.label.en,
            labelZh: prop.label['zh-CN'],
            visible: Boolean(effectiveStates[prop.id]?.visible),
          })),
          canRecord: typeof MediaRecorder !== 'undefined',
        };
      },
      onExpression: (expressionId) => {
        const pack =
          findPetCharacterPack(characterIdRef.current) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
        const preset = resolveExpressionPreset(expressionId, pack);
        if (!preset) return;
        activeExpressionIdRef.current = preset.id;
        exprPartOverridesRef.current = {};
        targetParamsRef.current = buildPetExpressionTarget(
          manualParamsRef.current, targetParamsRef.current, preset.params
        );
        syncEffectivePetParts(pack);
      },
      onProps: (propsPatch) => {
        const pack =
          findPetCharacterPack(characterIdRef.current) ?? getCharacterPack(PET_FALLBACK_CHARACTER_ID);
        const next: PetPartStateMap = { ...partStatesRef.current };
        const activePreset = resolveExpressionPreset(activeExpressionIdRef.current, pack);
        const nextOverrides: Record<string, boolean> = { ...exprPartOverridesRef.current };
        for (const [partId, isVisible] of Object.entries(propsPatch)) {
          next[partId] = { ...(next[partId] ?? { visible: false, opacity: 1 }), visible: isVisible };
          if (activePreset?.partVisibility && partId in activePreset.partVisibility) {
            nextOverrides[partId] = isVisible;
          }
        }
        partStatesRef.current = next;
        exprPartOverridesRef.current = nextOverrides;
        syncEffectivePetParts(pack);
      },
      onCharacter: (charId) => {
        const matched = findPetCharacterPack(charId);
        if (!matched) return;
        handleSelectCharacterLocal(matched.id);
      },
    });

    agentDriverRef.current = engine;
    engine.connect();
    return () => {
      engine.dispose();
      if (agentDriverRef.current === engine) {
        agentDriverRef.current = null;
      }
    };
  }, [computeEffectivePetParts, handleSelectCharacterLocal, syncEffectivePetParts]);

  useEffect(() => {
    agentDriverRef.current?.notifyCapabilitiesChanged();
  }, [characterId]);

  // Dual-insured pixel-accurate passthrough evaluation + Ctrl-unlock readiness
  const setPassthrough = useCallback((passthrough: boolean, ctrlUnlockArmed = false) => {
    if (
      lastPassthroughRef.current === passthrough &&
      lastPassthroughCtrlArmedRef.current === ctrlUnlockArmed
    ) {
      return;
    }
    lastPassthroughRef.current = passthrough;
    lastPassthroughCtrlArmedRef.current = ctrlUnlockArmed;
    window.petAPI?.setMousePassthrough(passthrough, ctrlUnlockArmed);
  }, []);

  const scheduleHoverHide = useCallback(() => {
    if (hoverHideTimerRef.current !== null) return;
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      if (!isDraggingRef.current && !isResizingRef.current) {
        setHovered(false);
      }
    }, 260);
  }, []);

  const cancelHoverHide = useCallback(() => {
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }, []);

  const evaluatePointerAt = useCallback(
    (x: number, y: number, insideBounds: boolean, ctrlPressed: boolean) => {
      if (isDraggingRef.current || isResizingRef.current || rmbPressRef.current) {
        cancelHoverHide();
        setPassthrough(false);
        return;
      }

      if (clickThroughLockedRef.current) {
        cancelHoverHide();
        if (hoveredRef.current) setHovered(false);
        // Only arm Ctrl+Click unlock when Ctrl is held AND cursor is over opaque character pixels
        if (!insideBounds || !ctrlPressed) {
          if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
          setPassthrough(true, false);
          return;
        }
        const overChar = Boolean(rendererRef.current?.isOpaqueAtClientPoint(x, y, 12));
        if (overChar) {
          if (!ctrlUnlockReadyRef.current) setCtrlUnlockReady(true);
          setPassthrough(false, true);
        } else {
          if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
          setPassthrough(true, false);
        }
        return;
      }

      if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);

      if (!insideBounds) {
        setPassthrough(true);
        if (hoveredRef.current) scheduleHoverHide();
        return;
      }

      const overResizeGrip = hoveredRef.current && pointInElement(resizeGripRef.current, x, y, 8);
      const overErrorChip =
        Boolean(rendererErrorRef.current || rigErrorRef.current) &&
        pointInElement(errorChipRef.current, x, y, 8);
      let overAiOverlay = false;
      for (const el of aiInteractiveElsRef.current.values()) {
        if (pointInElement(el, x, y, 8)) {
          overAiOverlay = true;
          break;
        }
        // Also check expanded popover children extending outside the bottle button box
        for (let i = 0; i < el.children.length; i++) {
          const child = el.children[i] as HTMLElement | null;
          if (pointInElement(child, x, y, 6)) {
            overAiOverlay = true;
            break;
          }
        }
        if (overAiOverlay) break;
      }
      const overCharacter =
        overAiOverlay ||
        overErrorChip ||
        overResizeGrip ||
        (characterVisibleRef.current &&
          Boolean(rendererRef.current?.isOpaqueAtClientPoint(x, y, 12)));

      if (overCharacter) {
        cancelHoverHide();
        if (!hoveredRef.current) setHovered(true);
        setPassthrough(false);
      } else {
        setPassthrough(true);
        if (hoveredRef.current) scheduleHoverHide();
      }
    },
    [cancelHoverHide, scheduleHoverHide, setPassthrough]
  );

  const cancelActiveGestures = useCallback(() => {
    if (rmbPressRef.current) {
      if (rmbPressRef.current.timerId !== null) {
        window.clearTimeout(rmbPressRef.current.timerId);
      }
      rmbPressRef.current = null;
    }
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      window.petAPI?.endDrag();
    }
    if (isResizingRef.current) {
      isResizingRef.current = false;
      window.petAPI?.endResize();
    }
    if (isMiddleZoomingRef.current) {
      isMiddleZoomingRef.current = false;
      window.petAPI?.endMiddleZoom?.();
    }
  }, []);

  // Cancel active drag/resize if OS focus is lost mid-gesture (Alt+Tab, UAC, etc.)
  useEffect(() => {
    window.addEventListener('blur', cancelActiveGestures);
    return () => window.removeEventListener('blur', cancelActiveGestures);
  }, [cancelActiveGestures]);

  // Without native Ctrl polling, releasing Ctrl without moving the mouse sends no mousemove.
  // Clear fallback Ctrl state on keyup/blur so a click-through-locked pet cannot stay interactive.
  useEffect(() => {
    const releaseCtrlLockFallback = () => {
      if (hasNativeCtrlPollingRef.current) return;
      if (!ctrlPressedRef.current && !ctrlUnlockReadyRef.current) return;
      ctrlPressedRef.current = false;
      if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
      if (clickThroughLockedRef.current) {
        setPassthrough(true, false);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') releaseCtrlLockFallback();
    };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseCtrlLockFallback);
    return () => {
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseCtrlLockFallback);
    };
  }, [setPassthrough]);

  // Electron IPC listeners (global cursor tick + tray/main actions)
  useEffect(() => {
    const api = window.petAPI;
    if (!api) return;

    const offCursor = api.onCursorTick((tick) => {
      cursorTargetRef.current = tick.normalized;
      const pollingAvailable = tick.ctrlPollingAvailable !== false;
      hasNativeCtrlPollingRef.current = pollingAvailable;
      if (pollingAvailable) {
        ctrlPressedRef.current = Boolean(tick.ctrlPressed);
      } else if (!tick.local.insideBounds) {
        ctrlPressedRef.current = false;
      }
      evaluatePointerAt(
        tick.local.x,
        tick.local.y,
        tick.local.insideBounds,
        ctrlPressedRef.current
      );
    });

    let cancelled = false;
    let liveVisibleReceived = false;
    let liveLockReceived = false;
    let liveCaptureProtectedReceived = false;

    const offAction = api.onMainAction((action: PetMainAction) => {
      if (action.type === 'select-character') {
        handleSelectCharacterLocal(action.characterId);
      } else if (action.type === 'select-expression') {
        applyPetExpressionLocal(action.expressionId, { manual: true, showToast: true });
      } else if (action.type === 'toggle-auto-leisure') {
        const nextAuto = !autoLeisureActiveRef.current;
        autoLeisureActiveRef.current = nextAuto;
        setAutoLeisureActive(nextAuto);
        leisureClockRef.current = nextAuto ? 4.2 : 0;
        if (!nextAuto && leisureBeatIdRef.current !== 'default') {
          leisureBeatIdRef.current = 'default';
          applyPetExpressionLocal('default');
        }
        showPetToast(nextAuto ? '已开启待机自动休闲' : '已暂停待机自动休闲');
      } else if (action.type === 'toggle-webcam') {
        if (webcamActiveRef.current) {
          stopPetWebcam();
        } else {
          void startPetWebcam();
        }
      } else if (action.type === 'calibrate') {
        calibratePet();
      } else if (action.type === 'toggle-audio') {
        if (audioActiveRef.current) {
          stopPetAudio();
        } else {
          void startPetAudio();
        }
      } else if (action.type === 'lock-changed') {
        liveLockReceived = true;
        cancelActiveGestures();
        ctrlPressedRef.current = false;
        lastPassthroughRef.current = true;
        lastPassthroughCtrlArmedRef.current = false;
        setCtrlUnlockReady(false);
        setClickThroughLocked(action.locked);
        if (action.locked) {
          setHovered(false);
          showPetToast('已开启穿透 · Ctrl+左键解锁');
        } else {
          showPetToast('已解除穿透 · 可拖动/右键菜单');
        }
      } else if (action.type === 'capture-protection-changed') {
        liveCaptureProtectedReceived = true;
        setCaptureProtected(action.captureProtected);
        showPetToast(
          action.captureProtected
            ? t.petCaptureProtectedToastOn
            : t.petCaptureProtectedToastOff
        );
      } else if (action.type === 'visibility-changed') {
        liveVisibleReceived = true;
        if (!action.visible) {
          cancelActiveGestures();
          if (clickThroughLockedRef.current) {
            ctrlPressedRef.current = false;
            lastPassthroughRef.current = true;
            lastPassthroughCtrlArmedRef.current = false;
          }
          setHovered(false);
          setCtrlUnlockReady(false);
        }
        setVisible(action.visible);
      } else if (action.type === 'always-on-top-changed') {
        setAlwaysOnTop(action.alwaysOnTop);
        showPetToast(action.alwaysOnTop ? '已置顶所有窗口' : '已取消窗口置顶');
      } else if (action.type === 'taskbar-lean-changed') {
        setTaskbarLean(action.taskbarLean);
        if (action.taskbarLean) {
          setCharacterVisible(true);
          showPetToast('已切换半身趴任务栏模式（仅横向拖动）');
        } else if (characterVisibleRef.current) {
          showPetToast('已恢复全身自由拖动模式');
        }
      } else if (action.type === 'character-visible-changed') {
        setCharacterVisible(action.characterVisible);
        showPetToast(
          action.characterVisible ? '已显示完整全身角色' : '已隐藏角色（工具球收纳至水瓶下方）'
        );
      } else if (action.type === 'pet-toast') {
        showPetToast(action.text);
      } else if (action.type === 'open-network-check') {
        setNetworkPanelOpen(true);
        setNetworkChecking(true);
        void window.petAPI
          ?.runNetworkCheck?.()
          .then((res) => {
            if (!cancelled) {
              setNetworkReport(res ?? null);
              setNetworkChecking(false);
            }
          })
          .catch(() => {
            if (!cancelled) setNetworkChecking(false);
          });
      } else if (action.type === 'pet-reminder') {
        const bubbleKind = action.kind === 'hydration' ? 'hydration' : 'alert';
        const durationMs = action.kind === 'hydration' ? 6500 : 5500;
        const nowMs = Date.now();
        interactionRef.current = { kind: bubbleKind, startMs: nowMs, endMs: nowMs + durationMs };
        setInteractionBubble({ text: action.text, kind: bubbleKind });
        if (interactionTimerRef.current !== null) {
          window.clearTimeout(interactionTimerRef.current);
        }
        interactionTimerRef.current = window.setTimeout(() => {
          interactionTimerRef.current = null;
          setInteractionBubble(null);
        }, durationMs);
      } else if (action.type === 'before-quit') {
        cancelActiveGestures();
        stopPetWebcam();
        stopPetAudio();
      }
    });

    if (api.getMainState) {
      void api
        .getMainState()
        .then((snapshot) => {
          if (cancelled || !snapshot) return;
          if (!liveVisibleReceived) setVisible(Boolean(snapshot.visible));
          if (typeof snapshot.alwaysOnTop === 'boolean') setAlwaysOnTop(snapshot.alwaysOnTop);
          if (typeof snapshot.taskbarLean === 'boolean') setTaskbarLean(snapshot.taskbarLean);
          if (!liveLockReceived) setClickThroughLocked(Boolean(snapshot.clickThroughLocked));
          if (!liveCaptureProtectedReceived) {
            setCaptureProtected(Boolean(snapshot.captureProtected));
          }
          setCaptureProtectionSupported(Boolean(snapshot.captureProtectionSupported));
          setMainStateHydrated(true);
        })
        .catch(() => {
          if (!cancelled) setMainStateHydrated(true);
        });
    }

    const offAiMonitor = api.onAiMonitorUpdate
      ? api.onAiMonitorUpdate((snapshot) => {
          if (!cancelled) {
            setAiMonitor(snapshot);
            // Low-quota warning (< 20%) with 30-minute per-model/window cooldown
            if (snapshot?.enabled && Array.isArray(snapshot.models)) {
              const nowMs = Date.now();
              const COOLDOWN_MS = 30 * 60 * 1000;
              for (const m of snapshot.models) {
                const checks: Array<{ key: string; label: string; pct: number }> = [
                  { key: `${m.id}:5h`, label: m.id === 'deepseek' ? '余额' : '5h额度', pct: m.fiveHour.remainingPct },
                  { key: `${m.id}:wk`, label: '周额度', pct: m.weekly.remainingPct },
                ];
                for (const c of checks) {
                  if (c.pct >= 0 && c.pct <= 20) {
                    const last = lowQuotaAlertedRef.current.get(c.key) ?? 0;
                    if (nowMs - last >= COOLDOWN_MS) {
                      lowQuotaAlertedRef.current.set(c.key, nowMs);
                      const text = `⚡ ${m.label} ${c.label}仅剩 ${Math.round(c.pct)}% 啦~`;
                      interactionRef.current = { kind: 'alert', startMs: nowMs, endMs: nowMs + 5500 };
                      setInteractionBubble({ text, kind: 'alert' });
                      if (interactionTimerRef.current !== null) {
                        window.clearTimeout(interactionTimerRef.current);
                      }
                      interactionTimerRef.current = window.setTimeout(() => {
                        interactionTimerRef.current = null;
                        setInteractionBubble(null);
                      }, 5500);
                      break;
                    }
                  }
                }
              }
            }
          }
        })
      : () => {};

    if (api.getAiMonitorState) {
      void api
        .getAiMonitorState()
        .then((snapshot) => {
          if (!cancelled && snapshot) setAiMonitor(snapshot);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      offCursor();
      offAction();
      offAiMonitor();
      cancelHoverHide();
    };
  }, [
    applyPetExpressionLocal,
    cancelActiveGestures,
    cancelHoverHide,
    evaluatePointerAt,
    handleSelectCharacterLocal,
    showPetToast,
    startPetAudio,
    startPetWebcam,
    stopPetAudio,
    stopPetWebcam,
    t.petCaptureProtectedToastOff,
    t.petCaptureProtectedToastOn,
    calibratePet,
  ]);

  // Keep Studio's camera status current at low frequency without running physics.
  useEffect(() => {
    if (rendering || !webcamActive) return;
    const timer = window.setInterval(() => {
      if (!trackerRef.current.isRunning()) return;
      if (!hasLiveVideoTrack(videoRef.current?.srcObject)) {
        handlePetCameraEnded();
        return;
      }
      const { telemetry } = trackerRef.current.step(trackingConfigRef.current, { petEyeCompensation: true });
      socketRef.current?.send({ type: 'pet:telemetry', telemetry });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [handlePetCameraEnded, rendering, webcamActive]);

  // Chromium can still schedule frames if the tray hid the window before ready-to-show.
  useStudioRenderLoop({
    enabled: rendering,
    onSuspend: () => {
      agentDriverRef.current?.setFrameLoopSuspended(true);
      trackerRef.current.discardCachedFrame();
    },
    onResume: () => {
      agentDriverRef.current?.setFrameLoopSuspended(false);
      petTelemetryAccumRef.current = 0;
      // Hidden edits would already have settled had the frame loop kept running.
      if (targetParamsRef.current) {
        manualParamsRef.current = targetParamsRef.current;
        targetParamsRef.current = null;
      }
    },
    onFrame: (now, dt, _isBackgroundTick, scratch) => {
      if (targetParamsRef.current) {
        if (stepExpressionTarget(manualParamsRef.current, targetParamsRef.current, dt)) {
          targetParamsRef.current = null;
        }
      }

      const working = scratch.workingParams;
      Object.assign(working, manualParamsRef.current);
      const mode = trackingModeRef.current;
      let allowAutoBlink = true;

      // 1. Pet-side MediaPipe webcam face tracking with downward-gaze anti-squint & centering
      let faceApplied = false;
      if (trackerRef.current.isRunning()) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current,
          { petEyeCompensation: true }
        );
        if (tracked && tel.faceDetected) {
          allowAutoBlink = false;
          faceApplied = true;
          Object.assign(working, tracked);
        }
        petTelemetryAccumRef.current += dt;
        if (petTelemetryAccumRef.current >= 0.066) {
          petTelemetryAccumRef.current = 0;
          socketRef.current?.send({ type: 'pet:telemetry', telemetry: tel });
        }
      }

      // 1b. Rich idle lifestyle engine (varied daily micro-behaviors + occasional 3-beat tea break)
      const activePackForFrame = findPetCharacterPack(characterIdRef.current);
      const customExprsForFrame = activePackForFrame?.expressions;
      const aiMon = aiMonitorRef.current;
      const aiMonitorActive = Boolean(aiMon && aiMon.enabled && aiMon.state !== 'idle');
      let idleCursorScale = 1;

      if (
        !aiMonitorActive &&
        autoLeisureActiveRef.current &&
        !faceApplied &&
        mode === 'cursor' &&
        (!remoteFrameRef.current || Date.now() - remoteFrameRef.current.ts > 250)
      ) {
        const idleRes = stepIdleLifestyleInto(
          working,
          idleLifestyleRef.current,
          dt,
          now / 1000,
          activePackForFrame
        );
        idleCursorScale = idleRes.cursorFollowScale;
        if (idleRes.suppressAutoBlink) {
          allowAutoBlink = false;
        }
        const desiredId = taskbarLeanRef.current ? 'default' : (idleRes.desiredExpressionId ?? 'default');
        if (!taskbarLeanRef.current && desiredId !== leisureBeatIdRef.current) {
          leisureBeatIdRef.current = desiredId;
          const preset = resolveExpressionPreset(desiredId, activePackForFrame);
          if (preset) {
            activeExpressionIdRef.current = preset.id;
            exprPartOverridesRef.current = {};
            targetParamsRef.current = buildPetExpressionTarget(
              manualParamsRef.current,
              targetParamsRef.current,
              preset.params
            );
            syncEffectivePetParts(activePackForFrame);
          }
        }
      } else if (leisureBeatIdRef.current !== 'default') {
        leisureBeatIdRef.current = 'default';
      }
      const activeCustomExpr = Boolean(
        customExprsForFrame?.some((e) => e.id === activeExpressionIdRef.current)
      );

      // 1c. AI client monitor procedural motion & expression sync
      let monitorCursorScale = 1;
      const leanExprId = taskbarLeanRef.current
        ? (customExprsForFrame?.find(
            (e) => /lean|taskbar|趴/i.test(e.id) || /趴|任务栏/i.test(e.nameZh ?? '')
          )?.id ?? null)
        : null;

      if (leanExprId && !faceApplied) {
        // Taskbar-lean half-body mode keeps leaning arms anchored while still allowing AI face/head animations
        if (aiMonitorActive && aiMon) {
          const elapsedSec = Math.max(0, (Date.now() - aiMon.stateEnteredAtMs) / 1000);
          const monResult = applyAiMonitorMotionInto(
            working,
            aiMon.state,
            elapsedSec,
            now / 1000,
            activePackForFrame
          );
          if (monResult.suppressAutoBlink) allowAutoBlink = false;
          monitorCursorScale = monResult.cursorFollowScale;
        }
        if (!taskbarLeanAppliedRef.current || activeExpressionIdRef.current !== leanExprId) {
          taskbarLeanAppliedRef.current = true;
          aiMonitorExprIdRef.current = null;
          const preset = resolveExpressionPreset(leanExprId, activePackForFrame);
          if (preset) {
            activeExpressionIdRef.current = preset.id;
            exprPartOverridesRef.current = {};
            targetParamsRef.current = buildPetExpressionTarget(
              manualParamsRef.current,
              targetParamsRef.current,
              preset.params
            );
            syncEffectivePetParts(activePackForFrame);
          }
        }
      } else {
        if (taskbarLeanAppliedRef.current) {
          taskbarLeanAppliedRef.current = false;
          const preset = resolveExpressionPreset('default', activePackForFrame);
          if (preset) {
            activeExpressionIdRef.current = preset.id;
            exprPartOverridesRef.current = {};
            targetParamsRef.current = buildPetExpressionTarget(
              manualParamsRef.current,
              targetParamsRef.current,
              preset.params
            );
            syncEffectivePetParts(activePackForFrame);
          }
        }
        if (aiMonitorActive && aiMon && !faceApplied) {
          const elapsedSec = Math.max(0, (Date.now() - aiMon.stateEnteredAtMs) / 1000);
          const monResult = applyAiMonitorMotionInto(
            working,
            aiMon.state,
            elapsedSec,
            now / 1000,
            activePackForFrame
          );
          if (monResult.suppressAutoBlink) {
            allowAutoBlink = false;
          }
          monitorCursorScale = monResult.cursorFollowScale;
          if (monResult.desiredExpressionId !== aiMonitorExprIdRef.current) {
            aiMonitorExprIdRef.current = monResult.desiredExpressionId;
            const nextExprId = monResult.desiredExpressionId ?? 'default';
            const preset = resolveExpressionPreset(nextExprId, activePackForFrame);
            if (preset) {
              activeExpressionIdRef.current = preset.id;
              exprPartOverridesRef.current = {};
              targetParamsRef.current = buildPetExpressionTarget(
                manualParamsRef.current,
                targetParamsRef.current,
                preset.params
              );
              syncEffectivePetParts(activePackForFrame);
            }
          }
        } else if (aiMonitorExprIdRef.current !== null) {
          aiMonitorExprIdRef.current = null;
          const preset = resolveExpressionPreset('default', activePackForFrame);
          if (preset) {
            activeExpressionIdRef.current = preset.id;
            exprPartOverridesRef.current = {};
            targetParamsRef.current = buildPetExpressionTarget(
              manualParamsRef.current,
              targetParamsRef.current,
              preset.params
            );
            syncEffectivePetParts(activePackForFrame);
          }
        }
      }

      // 2. Global cursor follow or demo curve when webcam isn't actively driving head
      if (!faceApplied) {
        if (mode === 'demo') {
          applyDemoMotionParams(working, now);
        } else if (mode !== 'manual') {
          const rawCursor = cursorTargetRef.current;
          const baseScale = activeCustomExpr ? 0.16 : 1;
          const scale = Math.min(baseScale, monitorCursorScale, idleCursorScale);
          const effectiveCursor =
            scale < 1 ? { x: rawCursor.x * scale, y: rawCursor.y * scale } : rawCursor;
          stepCursorGazeInto(
            working,
            {
              cursorTarget: effectiveCursor,
              pointerClient: null,
              eyeAnchor: null,
              eyesOnly: cursorEyesOnlyRef.current,
            },
            scratch.cursorEyeSmooth,
            scratch.cursorSmooth,
            dt
          );
          if (activeCustomExpr) {
            // Preserve expression eye gaze (e.g. looking down at cup) blended softly with cursor
            working.ParamEyeBallX =
              manualParamsRef.current.ParamEyeBallX * 0.85 + working.ParamEyeBallX * 0.15;
            working.ParamEyeBallY =
              manualParamsRef.current.ParamEyeBallY * 0.85 + working.ParamEyeBallY * 0.15;
          }
        }
      }

      // 3. Pet-side microphone audio lip-sync
      if (audioActiveRef.current) {
        stepMicLipSpeed(
          working,
          audioRef.current,
          micLipStateRef.current,
          dt,
          trackingConfigRef.current.smoothing,
          trackingConfigRef.current.mouthSensitivity,
          trackingConfigRef.current.micLipSpeed
        );
      } else {
        resetMicLipEnvelopeState(micLipStateRef.current);
      }

      // 4. Remote live frame from WebUI (TTS mouth highest priority; TTL 250ms)
      applyPetRemoteLiveFrame(working, remoteFrameRef.current, Date.now());

      // 5. Autonomous AI Agent driver (keyframes, lip-sync, semantic idle motion, blend-out)
      if (stepAgentDriverInto(working, agentDriverRef.current, dt)) {
        allowAutoBlink = false;
      }

      // 6. Click easter-egg interaction overlay (headpat / teacup tap / poke)
      const inter = interactionRef.current;
      if (inter) {
        const nowMs = Date.now();
        if (nowMs >= inter.endMs) {
          interactionRef.current = null;
        } else {
          const tSec = (nowMs - inter.startMs) / 1000;
          const remainSec = (inter.endMs - nowMs) / 1000;
          const env = Math.min(1, tSec / 0.18) * Math.min(1, remainSec / 0.35);
          if (inter.kind === 'headpat') {
            allowAutoBlink = false;
            working.ParamEyeLOpen = working.ParamEyeLOpen * (1 - env) + 0.1 * env;
            working.ParamEyeROpen = working.ParamEyeROpen * (1 - env) + 0.1 * env;
            working.ParamEyeLSmile = Math.max(working.ParamEyeLSmile, env);
            working.ParamEyeRSmile = Math.max(working.ParamEyeRSmile, env);
            working.ParamCheek = Math.max(working.ParamCheek, 0.85 * env);
            working.ParamMouthForm = Math.max(working.ParamMouthForm, 0.9 * env);
            working.ParamAngleZ += Math.sin(tSec * 5.2) * 7.5 * env;
            working.ParamAngleY += (-4 + Math.sin(tSec * 3.4) * 2.5) * env;
          } else if (inter.kind === 'teacup') {
            working.ParamCheek = Math.max(working.ParamCheek, 0.55 * env);
            working.ParamMouthForm = Math.max(working.ParamMouthForm, 0.78 * env);
            working.ParamAngleZ += Math.sin(tSec * 4.0) * 5.0 * env;
          } else {
            // poke
            working.ParamCheek = Math.max(working.ParamCheek, 0.5 * env);
            working.ParamMouthForm = Math.max(working.ParamMouthForm, 0.55 * env);
            working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, 0.25 * Math.exp(-tSec * 3.2) * env);
            working.ParamAngleZ += Math.sin(tSec * 9.0) * 5.5 * Math.exp(-tSec * 1.4) * env;
          }
        }
      }

      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        allowAutoBlink
      );
      rendererRef.current?.render(finalParams, petRenderOptionsRef.current);
    },
  });

  const triggerPetClickInteraction = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.height <= 0) return;
    const relY = (clientY - rect.top) / rect.height;
    const exprId = activeExpressionIdRef.current;
    const isHoldingTea = /tea|blow|drink|sip/i.test(exprId) || /tea/i.test(characterIdRef.current);

    let kind: 'headpat' | 'teacup' | 'poke';
    let lines: string[];
    if (relY < 0.36) {
      kind = 'headpat';
      lines = ['♡ 蹭蹭~', '喵呜~ 好舒服', '✨ 摸摸头~', '不要停嘛♡'];
    } else if (isHoldingTea && relY >= 0.36 && relY <= 0.64) {
      kind = 'teacup';
      lines = ['☕ 小心烫哦~', '🍵 刚泡好的星辉茶~', '✨ 要不要也来一杯？'];
    } else {
      kind = 'poke';
      lines = ['喵？！戳我干嘛~', '✦ 在认真陪你呢！', '诶嘿~ 找我有事吗？'];
    }
    const text = lines[Math.floor(Math.random() * lines.length)];
    const nowMs = Date.now();
    interactionRef.current = { kind, startMs: nowMs, endMs: nowMs + 2500 };
    setInteractionBubble({ text, kind });
    if (interactionTimerRef.current !== null) {
      window.clearTimeout(interactionTimerRef.current);
    }
    interactionTimerRef.current = window.setTimeout(() => {
      interactionTimerRef.current = null;
      setInteractionBubble(null);
    }, 2500);
  }, []);

  // Pointer drag (LMB), vertical zoom (MMB drag), RMB short-press menu vs 150ms radial wheel, Ctrl+LMB lock
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const overChar =
      characterVisibleRef.current &&
      Boolean(rendererRef.current?.isOpaqueAtClientPoint(e.clientX, e.clientY, 12));
    const overHiddenDrag =
      !characterVisibleRef.current &&
      pointInElement(aiInteractiveElsRef.current.get('hidden-drag-handle') ?? null, e.clientX, e.clientY, 8);
    let overAnyOverlay = overHiddenDrag;
    if (!overAnyOverlay) {
      for (const el of aiInteractiveElsRef.current.values()) {
        if (pointInElement(el, e.clientX, e.clientY, 8)) {
          overAnyOverlay = true;
          break;
        }
      }
    }

    // Right mouse button: < 150ms short press -> native context menu; >= 150ms hold -> Maya radial marking menu
    if (e.button === 2) {
      if (clickThroughLockedRef.current || (!overChar && !overAnyOverlay)) return;
      e.preventDefault();
      if (rmbPressRef.current?.timerId !== null && rmbPressRef.current?.timerId !== undefined) {
        window.clearTimeout(rmbPressRef.current.timerId);
      }
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      suppressContextMenuUntilRef.current = performance.now() + 1200;
      const timerId = window.setTimeout(() => {
        if (!rmbPressRef.current) return;
        rmbPressRef.current.timerId = null;
        rmbPressRef.current.radialOpened = true;
        suppressContextMenuUntilRef.current = performance.now() + 60_000;
        window.petAPI?.openRadialMenu?.();
      }, PET_RADIAL_HOLD_MS);
      rmbPressRef.current = { timerId, radialOpened: false };
      return;
    }

    // Middle mouse button vertical drag scales the character smoothly
    if (e.button === 1) {
      if (clickThroughLockedRef.current || !overChar) return;
      e.preventDefault();
      isMiddleZoomingRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      window.petAPI?.startMiddleZoom?.();
      return;
    }

    if (e.button !== 0) return;
    const isCtrl = e.ctrlKey || ctrlPressedRef.current;

    // Ctrl + Left Click toggles click-through lock without triggering a drag or macOS context menu
    if (isCtrl && overChar) {
      e.preventDefault();
      suppressContextMenuUntilRef.current = performance.now() + 500;
      window.petAPI?.setClickThroughLocked(!clickThroughLockedRef.current);
      return;
    }

    if (clickThroughLockedRef.current || (!overChar && !overHiddenDrag)) return;
    pointerDownInfoRef.current = { x: e.clientX, y: e.clientY, time: performance.now(), overChar };
    isDraggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    window.petAPI?.startDrag();
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isMiddleZoomingRef.current) {
      window.petAPI?.middleZoomMove?.();
      return;
    }
    if (isDraggingRef.current) {
      window.petAPI?.dragMove();
      return;
    }
    if (isResizingRef.current) {
      window.petAPI?.resizeMove();
      return;
    }
    const now = performance.now();
    const ctrlChanged = !hasNativeCtrlPollingRef.current && e.ctrlKey !== ctrlPressedRef.current;
    if (!ctrlChanged && now - lastPointerHitCheckRef.current < 20) return;
    lastPointerHitCheckRef.current = now;
    if (!hasNativeCtrlPollingRef.current) {
      ctrlPressedRef.current = e.ctrlKey;
    }
    evaluatePointerAt(e.clientX, e.clientY, true, e.ctrlKey || ctrlPressedRef.current);
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 2 || rmbPressRef.current) {
      const rmb = rmbPressRef.current;
      rmbPressRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (rmb) {
        if (rmb.timerId !== null) {
          window.clearTimeout(rmb.timerId);
        }
        if (rmb.radialOpened) {
          suppressContextMenuUntilRef.current = performance.now() + 450;
          window.petAPI?.notifyRadialRmbUp?.();
        } else {
          suppressContextMenuUntilRef.current = performance.now() + 350;
          window.petAPI?.showContextMenu();
        }
      }
      return;
    }

    if (isMiddleZoomingRef.current) {
      isMiddleZoomingRef.current = false;
      window.petAPI?.endMiddleZoom?.();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      window.petAPI?.endDrag();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      const down = pointerDownInfoRef.current;
      pointerDownInfoRef.current = null;
      if (down && down.overChar) {
        const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        const elapsed = performance.now() - down.time;
        if (dist < 6 && elapsed < 280) {
          triggerPetClickInteraction(e.clientX, e.clientY);
        }
      }
    }
  };

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (
      shouldSuppressPetContextMenu({
        ctrlKey: e.ctrlKey,
        nowMs: performance.now(),
        suppressUntilMs: suppressContextMenuUntilRef.current,
      })
    ) {
      return;
    }
    if (clickThroughLockedRef.current) return;
    const overChar =
      characterVisibleRef.current &&
      Boolean(rendererRef.current?.isOpaqueAtClientPoint(e.clientX, e.clientY, 12));
    const overHiddenDrag =
      !characterVisibleRef.current &&
      pointInElement(aiInteractiveElsRef.current.get('hidden-drag-handle') ?? null, e.clientX, e.clientY, 12);
    if (!overChar && !overHiddenDrag) return;
    window.petAPI?.showContextMenu();
  };

  const handleStageWheel = (_e: React.WheelEvent<HTMLDivElement>) => {
    // Scroll wheel zoom disabled in favor of middle-mouse vertical drag scaling
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || clickThroughLockedRef.current) return;
    e.stopPropagation();
    isResizingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    window.petAPI?.startResize();
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isResizingRef.current) return;
    e.stopPropagation();
    window.petAPI?.resizeMove();
  };

  const handleResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isResizingRef.current) return;
    e.stopPropagation();
    isResizingRef.current = false;
    window.petAPI?.endResize();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const showResizeGrip = hovered && !clickThroughLocked && !loading;
  const activeError = rendererError ?? rigError;
  const badgeText = ctrlUnlockReady ? 'Ctrl + 左键 解锁穿透' : petToast;

  return (
    <div
      className={`relative w-screen h-screen overflow-hidden select-none bg-transparent ${
        ctrlUnlockReady
          ? 'cursor-pointer'
          : clickThroughLocked
            ? 'cursor-default'
            : 'cursor-grab active:cursor-grabbing'
      }`}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
      onLostPointerCapture={handleStagePointerUp}
      onContextMenu={handleStageContextMenu}
      onWheel={handleStageWheel}
    >
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas
        ref={canvasRef}
        className={`w-full h-full block bg-transparent transition-opacity duration-200 ${
          characterVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />

      <PetAiOverlay
        snapshot={aiMonitor}
        clickThroughLocked={clickThroughLocked}
        characterVisible={characterVisible}
        alwaysOnTop={alwaysOnTop}
        taskbarLean={taskbarLean}
        interactionBubble={interactionBubble}
        networkPanelOpen={networkPanelOpen}
        networkChecking={networkChecking}
        networkReport={networkReport}
        onRerunNetworkCheck={() => {
          setNetworkChecking(true);
          void window.petAPI
            ?.runNetworkCheck?.()
            .then((res) => {
              setNetworkReport(res ?? null);
              setNetworkChecking(false);
            })
            .catch(() => setNetworkChecking(false));
        }}
        onCloseNetworkPanel={() => setNetworkPanelOpen(false)}
        onCopyNetworkReport={() => {
          if (!networkReport) return;
          const lines = [
            `[GeminiDeskPet 网络与 IP 纯净度体检]`,
            `反重力结论: ${networkReport.agyVerdictText}`,
            `出口 IP: ${networkReport.ipInfo?.ip ?? '未知'} (${networkReport.ipInfo?.countryCode ?? '?'} · ${networkReport.ipInfo?.city ?? ''})`,
            `运营商: ${networkReport.ipInfo?.isp ?? '未知'}`,
            `IP 纯净度: ${networkReport.purity.score}分 (${networkReport.purity.label})`,
            ...networkReport.endpoints.map((ep) => `- ${ep.label}: ${ep.ok ? ep.note : ep.note}`),
          ];
          window.petAPI?.copyText?.(lines.join('\n'));
          showPetToast('体检报告已复制到剪贴板');
        }}
        onPatchQuota={(patch: AiQuotaPatch) => window.petAPI?.patchAiQuota?.(patch)}
        onSetDeepSeekConfig={(cfg: AiDeepSeekConfig) => window.petAPI?.setDeepSeekConfig?.(cfg)}
        onPasteDeepSeekKey={async () => {
          try {
            const text = await window.petAPI?.readClipboardText?.();
            return typeof text === 'string' ? text : '';
          } catch {
            return '';
          }
        }}
        onCaptureScreen={() => {
          window.petAPI?.captureScreenToClipboard?.();
          showPetToast('已启动截图（松手自动复制到剪贴板）');
        }}
        onToggleAlwaysOnTop={() => window.petAPI?.toggleAlwaysOnTop?.()}
        onToggleCharacterVisible={() => {
          setCharacterVisible((prev) => {
            const next = !prev;
            window.petAPI?.setCharacterVisible?.(next);
            if (!next && taskbarLeanRef.current) {
              showPetToast('已隐藏角色并解除趴栏限制（工具球已自动上移）');
            } else {
              showPetToast(next ? '已显示完整全身角色' : '已隐藏角色（工具球收纳至水瓶下方）');
            }
            return next;
          });
        }}
        onToggleTaskbarLean={() => window.petAPI?.toggleTaskbarLean?.()}
        registerInteractiveEl={(key, el) => {
          if (el) {
            aiInteractiveElsRef.current.set(key, el);
          } else {
            aiInteractiveElsRef.current.delete(key);
          }
        }}
      />

      {activeError && (
        <div
          ref={errorChipRef}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed inset-x-3 top-1/2 -translate-y-1/2 z-30 mx-auto max-w-[260px] px-3 py-2.5 rounded-xl text-[12px] text-center font-medium shadow-lg pointer-events-auto"
          style={{
            background: 'var(--md-sys-color-error-container, rgba(127, 29, 29, 0.9))',
            color: 'var(--md-sys-color-on-error-container, #fee2e2)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
          }}
        >
          <p role="alert">{rendererError ? t.webglRecovery : t.loadFailed}</p>
          <details className="my-1 max-h-20 overflow-auto [overflow-wrap:anywhere]">
            <summary className="cursor-pointer">{t.errorDetails}</summary>
            {activeError}
          </details>
          <button
            type="button"
            className="rounded-full px-4 min-h-8 underline cursor-pointer"
            onClick={() => {
              if (rendererError) {
                setRendererError(null);
                setRendererRetryTick((n) => n + 1);
              } else {
                setRigError(null);
                setRigRetryTick((n) => n + 1);
              }
            }}
          >
            {t.retry}
          </button>
        </div>
      )}

      {/* Minimal non-interactive status badge (Ctrl-unlock readiness or 1.5s toast) */}
      {badgeText && (
        <div
          className="fixed bottom-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full text-[11px] font-medium whitespace-nowrap pointer-events-none shadow-md"
          style={{
            background: 'rgba(15, 23, 42, 0.78)',
            color: '#f8fafc',
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
          }}
        >
          {badgeText}
        </div>
      )}

      {/* Subtle Bottom-Right Proportional Resize Corner Handle (only when unlocked & hovered) */}
      <div
        ref={resizeGripRef}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onLostPointerCapture={handleResizePointerUp}
        data-tooltip={t.petResizeHint}
        className={`fixed bottom-1.5 right-1.5 z-30 w-4 h-4 rounded flex items-end justify-end p-0.5 cursor-nwse-resize transition-opacity duration-200 ${
          showResizeGrip ? 'opacity-65 hover:opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        style={{
          background: 'rgba(15, 23, 42, 0.28)',
          border: '1px solid rgba(255, 255, 255, 0.22)',
        }}
      >
        <span
          className="block w-2 h-2 border-r-[1.5px] border-b-[1.5px] rounded-br-[1px]"
          style={{ borderColor: 'rgba(255, 255, 255, 0.85)' }}
        />
      </div>

      <span className="sr-only">{trackingMode}</span>
    </div>
  );
}

export default PetApp;
