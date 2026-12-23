import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Eye,
  EyeOff,
  Lock,
  Maximize2,
  PictureInPicture2,
  Redo2,
  RotateCcw,
  Shield,
  ShieldOff,
  Sparkles,
  Undo2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  createDefaultParams,
  createDefaultTrackingConfig,
  PARAM_DEFINITIONS,
  mergeTrackingConfig,
  type CharacterId,
  type CharacterPack,
  type FaceTrackingConfig,
  type HoloCardSettings,
  type IPhoneBridgeStatus,
  type ParamDefinition,
  type ParamGroupId,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type RigCapabilities,
  type RigManifest,
  type SharedStudioControl,
  type TrackingMode,
  type TrackingSource,
  type TrackingTelemetry,
  type VowelPreset,
} from './types/live2d';
import {
  CHARACTER_PACKS,
  DEFAULT_CHARACTER_ID,
  deduplicateLocalCharacterPacks,
  findCharacterPack,
  getAllCharacterPacks,
  getCharacterPack,
  getLocalCharacterPacks,
  getNextCharacterId,
  registerRemoteCharacterPacks,
  resolvePackCopy,
  resolvePropLabel,
  unregisterLocalCharacterPack,
  unregisterRemoteCharacterPacks,
} from './characters/registry';
import { loadCharacterRigWithFallback } from './characters/remoteRigLoader';
import { resolveCharacterSelection } from './characters/selection';
import { countWornOutfitAccessories, resolveOutfitAccessoryIds } from './characters/outfitAccessories';
import {
  formatExpressionLabel,
  listExpressionPresets,
  resolveExpressionPreset,
} from './characters/expressions';
import {
  composePartStates,
  computePartVisibilityPatch,
  resolveEffectivePartVisibility,
  type PartStateMap,
} from './characters/partVisibility';
import { matchesKeywordQuery, parseKeywordTokens } from './characters/keywordMatch';
import {
  buildMiniStageCustomBackground,
  closeMiniStageWindow,
  isDocumentPipSupported,
  openMiniStageWindow,
  shouldShowMiniStageButton,
  syncMiniStageTheme,
} from './bridge/miniStagePip';
import { Live2DPhysicsEngine, Live2DWebGLRenderer } from 'banana-live2d-player';
import { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';
import { normalizeCursorTarget } from './engine/cursorGaze';
import { createLiveParamStore } from './engine/liveParamStore';
import {
  DeviceGyroTracker,
  IPhoneVtsTracker,
  WebcamFaceTracker,
  evaluateIphoneStatusAutoMode,
  planTrackingSourceSwitch,
  readPrivacyWarnDismissed,
  resolveEffectiveTrackingSource,
  resolveInitialTrackingSource,
  resolveWebcamUiActive,
  restorePrivacyModeConfig,
  shouldPromptBeforeDisablingPrivacy,
  shouldResetTelemetryOnModeChange,
  shouldRestorePrivacyOnModeChange,
  writePrivacyWarnDismissed,
} from 'banana-live2d-player/tracking';
import { getSpeechEngine, type MouthShape } from './engine/speech';
import { AgentDriverEngine } from './engine/agentDriver';
import { fitLookToRig, MAX_LOOK_BYTES, parsePreset, serializePreset } from './engine/lookPresetIo';
import { DesktopModeCapsule, TopToolbar } from './components/TopToolbar';
import type { HoloCardFrameInput } from './components/HoloCardStage';

// Loaded on demand so the WebGL2 Holo Card showcase, procedural textures, and offline exporter
// add zero bytes to the initial Studio bundle.
const LazyHoloCardStage = lazy(() =>
  import('./components/HoloCardStage').then((m) => ({ default: m.HoloCardStage }))
);
const LazySarCardStage = lazy(() => import('./sarCard/SarCardStage'));
const LazyLayerAssemblerModal = lazy(() => import('./components/LayerAssemblerModal'));
import { useStudioMusic } from './hooks/useStudioMusic';
import { useMainStageRenderLoop, type MockTrackingState } from './hooks/useMainStageRenderLoop';
import {
  createLandmarksOverlayDrawState,
  resolveObsPrimaryEpochTransition,
  shouldRedrawLandmarksOverlay,
  type ActivePluginMotionState,
} from './hooks/renderLoopCore';
import { validateMedia } from './hooks/validateMedia';
import { resolveFaceTrackingActive } from './engine/musicBeatGroove';
const LazyMusicPlayerBar = lazy(() =>
  import('./components/MusicPlayerBar').then((m) => ({ default: m.MusicPlayerBar }))
);
import { TrackingDock } from './components/TrackingDock';
import { InspectorPanel, type InspectorTab } from './components/InspectorPanel';
import type { HeadAngles } from './components/headDirections';
const LazyMiniStagePipView = lazy(() =>
  import('./components/MiniStagePipView').then((m) => ({ default: m.MiniStagePipView }))
);
import { MobileStudioChrome, type MobileSheetId } from './components/MobileStudioChrome';
import { WorkshopShelf } from './components/WorkshopShelf';
import { itemSlug } from './sarCard/sarPresets';
const LazyCommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
import { CubismExportDialog, type CubismExportSummary } from './components/CubismExportDialog';
import { PrivacyConfirmDialog } from './components/PrivacyConfirmDialog';
import { CUBISM_EXPORT_COPY } from './export/cubismPrompt';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import { REGION_FEEDBACK_BUTTON_LABEL } from './components/regionFeedbackLabels';
const LazyRegionFeedback = lazy(() =>
  import('./components/RegionFeedback').then((m) => ({ default: m.RegionFeedback }))
);
import { StudioQuickActions } from './components/StudioQuickActions';
const loadStudioTools = () => import('./components/StudioTools');
const LazyQQGroupDialog = lazy(() => loadStudioTools().then((m) => ({ default: m.QQGroupDialog })));
const LazySourceNotice = lazy(() => loadStudioTools().then((m) => ({ default: m.SourceNotice })));
const LazyStudioTools = lazy(() => loadStudioTools().then((m) => ({ default: m.StudioTools })));
const LazyShareFallback = lazy(() => loadStudioTools().then((m) => ({ default: m.ShareFallback })));
import { TourInvite, TOUR_DONE_KEY } from './components/StudioTourInvite';
const LazyStudioTour = lazy(() =>
  import('./components/StudioTour').then((m) => ({ default: m.StudioTour }))
);
import { filterParamDefinitionsForCapabilities } from './components/studioPanelModel';
import { useStudioExtras } from './components/studioI18nExtras';
import { useI18n } from './i18n/translations';
import { useOnlineCount } from './components/BrandLinkWithGuide';
import { useMobileKeyboard } from './hooks/useMobileKeyboard';
import { useSafariBleed } from './hooks/useSafariBleed';
import {
  MAX_GUESTS,
  addGuest,
  applyActorView,
  createInitialCastHydrationPlan,
  createSoloCast,
  encodeCast,
  hydratePendingCastStep,
  isRemoteCharacterFromRepo,
  prunePendingCastRepo,
  readRawStoredCast,
  recoverIfUnlinked,
  removeGuestsByCharacterId,
  removeGuestsFromRepo,
  shouldFlushCastStorageOnAutoLoadComplete,
  storeCast,
  type PendingCastHydration,
  type StageCast,
} from './stage/cast';
import { GuestActorCanvas } from './stage/GuestActorCanvas';
import {
  isRendererManifestActive,
  isRendererPackActive,
  type GuestRuntimeRegistry,
} from './stage/guestRuntime';
import {
  findMd3Backdrop,
  parseMd3BackdropParam,
} from './stage/md3Backdrops';
import {
  clampStudioPan as clampPan,
  clampStudioZoom as clampZoom,
  isHomeView,
  sanitizeRenderView,
  stageHome,
} from './stage/stageLayout';
import {
  canAcceptStageInteractiveCommand,
  canCommitEnterHoloCard,
  planExternalPetOpened,
  planHoloCardToggle,
  planSarCardTransition,
  resetHoloCardExitSettings,
  resolvePetCloseResult,
  shouldPauseStudioAgentDriver,
} from './stage/stageModes';
const LazyStageCastPanel = lazy(() =>
  import('./stage/StageCastPanel').then((m) => ({ default: m.StageCastPanel }))
);
import { getKeyframesDurationSec } from './engine/agentTimeline';
import {
  ACCESSORY_REPO_STORAGE_KEY,
  inspectLoadableAccessories,
  parseGitHubRepoSpec,
  probeAccessoryImageWithFallback,
  resolveRepoAccessoryName,
} from './accessories/githubAccessoryRepo';
import { ACCESSORY_COPY } from './accessories/accessoryI18n';
import {
  MAX_WORN_ACCESSORIES,
  WORN_STORAGE_KEY,
  accessoryPartGeometry,
  accessoryPartId,
  augmentRigManifest,
  parseWorn,
  serializeWorn,
  wearAccessory,
  type WornAccessory,
} from './accessories/userAccessories';
const LazyExtensionHubPanel = lazy(() =>
  import('./packages/ExtensionHubPanel').then((m) => ({ default: m.ExtensionHubPanel }))
);
import { loadLocalCharacterFolder, loadLocalCharacterZip } from './packages/localCharacterPack';
import { LOCAL_PACK_TOAST_COPY } from './packages/packageToastCopy';
import {
  fetchGitHubPackage,
  fetchSandboxPluginSource,
  parsePackageSpecList,
} from './packages/githubPackageRepo';
import {
  createInitialPackageAutoLoadController,
  resolveInitialPackageSpecs,
} from './packages/initialPackageAutoLoad';
import {
  createPackageRepoLoadRegistry,
  partitionEvictedPackages,
} from './packages/packageRepoLoadRegistry';
import {
  PACKAGE_LIMITS,
  resolveLocalizedText,
  type DeclarativeExpressionPreset,
  type DeclarativeMotionPreset,
  type DeclarativeStageTheme,
  type LoadedGitHubPackage,
  type LoadedSandboxPlugin,
} from './packages/packageProtocol';
const LazyPluginConsentModal = lazy(() =>
  import('./plugins/PluginConsentModal').then((m) => ({ default: m.PluginConsentModal }))
);
import type { ActiveSandboxPluginInstance } from './plugins/PluginWidgetDock';
const LazyPluginWidgetDock = lazy(() =>
  import('./plugins/PluginWidgetDock').then((m) => ({ default: m.PluginWidgetDock }))
);
import { clearRepoPluginStorage } from './plugins/pluginSandboxBridge';
import { ACCESSORY_LIMITS } from './accessories/accessoryProtocol';
import { STAGE_COPY } from './stage/stageI18n';
import { PetBridgeSocket, fetchPetStatus, requestClosePet, requestOpenPet, requestPetCommand, UNAVAILABLE_PET_STATUS } from './bridge/petBridgeClient';
import {
  buildStudioShareUrl,
  readCardSettings,
  clearStoredAccessoryRepoOnUnload,
  resolveAccessoryRepoAfterUnload,
} from './bridge/shareUrl';
import type { PetBridgeMessage, PetCommandAction, PetRuntimeStatus, PetSyncState } from './types/petBridge';
import { discoverBridges, type BridgeAvailability } from './bridge/bridgeDiscovery';
import {
  ObsBridgeSocket,
  clearObsReceivedAccessoryCache,
  clearObsSentAccessoryCache,
  prepareAccessoriesForObsSync,
  probeObsBridge,
  restoreAccessoriesFromObsSync,
} from './bridge/obsBridgeClient';
import {
  UNAVAILABLE_OBS_STATUS,
  bankMirrorImpulse,
  buildObsTransparentUrl,
  resolveObsLocalPhysics,
  resolveObsViewLock,
  type ObsBridgeMessage,
  type ObsBridgeStatus,
  type ObsLiveFrame,
  type ObsPartStateMap,
  type ObsStageSnapshot,
} from './types/obsBridge';
import { resolvePartDownloadHref } from './utils/optimizedPartSrc';
import {
  hasLiveVideoTrack,
  inspectForegroundWebcamState,
  resolveStartupWebcamCommit,
  shouldEscalateAttachError,
} from './hooks/webcamRecovery';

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

const INITIAL_IPHONE_STATUS: IPhoneBridgeStatus = {
  connected: false,
  receiving: false,
  iphoneIp: '',
  iphonePort: 21412,
  listenPort: 11125,
  pps: 0,
  pcIps: [],
  lastError: null,
};

const EMPTY_CAPABILITIES: RigCapabilities = {
  ledGlow: false,
  whaleTail: false,
  headFins: false,
  catEars: false,
  starryEyes: false,
  bust: false,
  head9Axis: false,
};

const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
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

const IPHONE_IP_STORAGE_KEY = 'live2d-studio-iphone-ip';
const TRACKING_SOURCE_STORAGE_KEY = 'live2d-studio-tracking-source';
const MAX_HISTORY = 30;

const speechEngine = getSpeechEngine();
const petSpeechMouth: MouthShape = { open: 0, form: 0.25, funnel: 0, pucker: 0 };

interface HistorySnapshot {
  label: string;
  params: ParamValues;
  activeExpressionId: string;
  activeVowelId: VowelPreset['id'] | null;
  partStates: Record<string, { visible: boolean; opacity: number }>;
  exprPartOverrides: Record<string, boolean>;
  physicsConfig: PhysicsConfig;
}

function extractBaseVisibility(baseMap: Readonly<PartStateMap>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, st] of Object.entries(baseMap)) {
    out[id] = st.visible;
  }
  return out;
}

interface ToastState {
  id: number;
  message: string;
  canUndo?: boolean;
}

const UNINIT = Symbol('uninitialized');
function useLazyRef<T>(factory: () => T): React.MutableRefObject<T> {
  const ref = useRef<T | typeof UNINIT>(UNINIT);
  if (ref.current === UNINIT) {
    ref.current = factory();
  }
  return ref as React.MutableRefObject<T>;
}

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 1024;
}

function homeView(guests = 0, rig?: RigManifest | null) {
  return stageHome(window.innerWidth, window.innerHeight, guests, rig);
}

function clonePartStates(
  src: Record<string, { visible: boolean; opacity: number }>
): Record<string, { visible: boolean; opacity: number }> {
  const out: Record<string, { visible: boolean; opacity: number }> = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = { visible: v.visible, opacity: v.opacity };
  }
  return out;
}

const ZOOM_BUTTON_STEP = 1.15;

// Zoom around the stage center: whatever sits in the middle stays there.
function zoomView<T extends { zoom: number; panX: number; panY: number }>(prev: T, rawZoom: number): T {
  const zoom = clampZoom(rawZoom);
  const k = zoom / prev.zoom;
  return {
    ...prev,
    zoom,
    panX: clampPan(prev.panX * k, zoom),
    panY: clampPan(prev.panY * k, zoom),
  };
}

// Zoom around a point given in clip space (-1..1, y up): the model point under it stays under it.
function zoomViewAt<T extends { zoom: number; panX: number; panY: number }>(
  prev: T,
  rawZoom: number,
  focusX: number,
  focusY: number
): T {
  const zoom = clampZoom(rawZoom);
  const k = zoom / prev.zoom;
  return {
    ...prev,
    zoom,
    panX: clampPan(focusX - (focusX - prev.panX) * k, zoom),
    panY: clampPan(focusY - (focusY - prev.panY) * k, zoom),
  };
}

// Client pixels -> clip space of the stage canvas.
function clientToClip(el: Element | null, clientX: number, clientY: number): [number, number] {
  const r = el?.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return [0, 0];
  return [((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1)];
}

function parseInitialQuery() {
  if (typeof window === 'undefined') {
    return {
      obsMode: false,
      obsLockView: false,
      explicitWebcam: false,
      explicitDemo: false,
      charId: DEFAULT_CHARACTER_ID,
      mode: 'cursor' as TrackingMode,
      source: null as TrackingSource | null,
      zoom: null as number | null,
      panX: null as number | null,
      panY: null as number | null,
      backgroundStyle: null as RenderOptions['backgroundStyle'] | null,
      backgroundColorId: null as string | null,
      cast: null as StageCast | null,
      accessoriesRepo: null as string | null,
      packageRepos: [] as string[],
      rawCharParam: null as string | null,
      holoCard: false,
      sarCard: null as string | null,
    };
  }
  const sp = new URLSearchParams(window.location.search);
  const obsMode = sp.get('obs') === '1' || sp.get('obs') === 'true';
  const obsLockView = resolveObsViewLock(window.location.search);
  const obsLocalPhysics = obsMode && resolveObsLocalPhysics(window.location.search);
  const holoCard =
    !obsMode && (sp.get('card') === '1' || sp.get('card') === 'true' || sp.get('holo') === '1');
  const rawCharParam = sp.get('char');
  const matchedPack = findCharacterPack(rawCharParam ?? undefined);
  const charId = matchedPack ? matchedPack.id : DEFAULT_CHARACTER_ID;
  const modeRaw = sp.get('mode');
  const mode: TrackingMode =
    modeRaw === 'demo' || (obsMode && modeRaw === 'webcam') || modeRaw === 'manual' || modeRaw === 'cursor'
      ? modeRaw
      : obsMode
        ? 'webcam'
        : 'cursor';
  const sourceRaw = sp.get('source');
  const source: TrackingSource | null =
    sourceRaw === 'webcam' ? 'webcam' : sourceRaw === 'iphone' ? 'iphone' : null;
  const explicitWebcam = modeRaw === 'webcam' && sourceRaw === 'webcam';
  const explicitDemo = modeRaw === 'demo';
  const z = parseFloat(sp.get('zoom') ?? '');
  const px = parseFloat(sp.get('panX') ?? '');
  const py = parseFloat(sp.get('panY') ?? '');
  const bg = sp.get('bg');
  const backgroundColorId = parseMd3BackdropParam(bg);
  const backgroundStyle: RenderOptions['backgroundStyle'] | null = backgroundColorId
    ? 'md3'
    : bg === 'dark' || bg === 'transparent' || bg === 'chroma' || bg === 'studio'
      ? bg
      : null;
  return {
    obsMode,
    obsLockView,
    obsLocalPhysics,
    explicitWebcam,
    explicitDemo,
    charId,
    mode,
    source,
    zoom: Number.isFinite(z) ? clampZoom(z) : null,
    panX: Number.isFinite(px) ? clampPan(px, Number.isFinite(z) ? clampZoom(z) : 1) : null,
    panY: Number.isFinite(py) ? clampPan(py, Number.isFinite(z) ? clampZoom(z) : 1) : null,
    backgroundStyle,
    backgroundColorId,
    rawCastParam: sp.get('cast'),
    accessoriesRepo: parseGitHubRepoSpec(sp.get('accessories'))?.spec ?? null,
    packageRepos: parsePackageSpecList(sp.get('pkg')).map((r) => r.spec),
    rawCharParam,
    holoCard,
    // ?pkg=owner/repo&sar=<card file name>: opens a published SAR card once its repo has loaded
    sarCard: /^[A-Za-z0-9._-]{1,80}$/.test(sp.get('sar') ?? '') ? sp.get('sar') : null,
  };
}

function loadStoredWornAccessories(): WornAccessory[] {
  try {
    return parseWorn(window.localStorage.getItem(WORN_STORAGE_KEY));
  } catch {
    return [];
  }
}

/** Pushes each worn accessory's current position / size to the renderer without reloading the rig. */
function applyAccessoryGeometry(
  renderer: Live2DWebGLRenderer,
  base: RigManifest,
  worn: readonly WornAccessory[]
): void {
  for (const item of worn) {
    const { bounds, pivot } = accessoryPartGeometry(base, item);
    renderer.updatePartGeometry(accessoryPartId(item.anchor, item.key), bounds, pivot);
  }
}

export function App() {
  const { locale, t, getPartLabel } = useI18n();
  const onlineCount = useOnlineCount();
  const onlineLabel = onlineCount == null ? null : t.onlineCount.replace('{n}', String(onlineCount));
  const extras = useStudioExtras(locale);
  const initialQueryRef = useLazyRef(parseInitialQuery);
  const isObsMode = initialQueryRef.current.obsMode;
  const [sourceOpen, setSourceOpen] = useState(() =>
    Boolean(import.meta.env.VITE_SOURCE_ZIP) && new URLSearchParams(window.location.search).get('download') === 'source'
  );
  const [groupOpen, setGroupOpen] = useState(false);
  const handleOpenGroup = useCallback(() => setGroupOpen(true), []);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [manualShare, setManualShare] = useState<{ url: string; title: string; note?: string } | null>(null);
  const handleOpenTools = useCallback(() => {
    setToolsOpen(true);
    setCastPanelOpen(false);
    setAccessoryPanelOpen(false);
  }, []);
  const [tourOpen, setTourOpen] = useState(false);
  const backgroundLoadRef = useRef(0);
  const backgroundAbortRef = useRef<AbortController | null>(null);

  // Session state machine: targetCharacterId is the requested pack; shownCharacterId tracks loaded rig
  const [targetCharacterId, setTargetCharacterId] = useState<CharacterId>(
    initialQueryRef.current.charId
  );
  const resumeLoadedRig = useRef<CharacterId | null>(null);
  const rigLoadControllerRef = useRef<AbortController | null>(null);
  const pendingSwitch = useRef<CharacterId | null>(null);
  const [shownCharacterId, setShownCharacterId] = useState<CharacterId | null>(null);
  const [contextRestoreTick, setContextRestoreTick] = useState(0);

  const [isMobile, setIsMobile] = useState<boolean>(getIsMobileViewport);
  useMobileKeyboard(isMobile && !isObsMode);
  const safariBleed = useSafariBleed(isMobile && !isObsMode);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetId>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [parameterTarget, setParameterTarget] = useState<ParamDefinition | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('params');
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [privacyConfirmOpen, setPrivacyConfirmOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [trackingMode, setTrackingMode] = useState<TrackingMode>(initialQueryRef.current.mode);
  const [cursorEyesOnly, setCursorEyesOnly] = useState<boolean>(false);
  const [trackingSource, setTrackingSource] = useState<TrackingSource>(() => {
    let savedSource: string | null = null;
    try {
      savedSource = window.localStorage.getItem(TRACKING_SOURCE_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    return resolveInitialTrackingSource({
      querySource: initialQueryRef.current.source,
      obsMode: initialQueryRef.current.obsMode,
      isMobile: getIsMobileViewport(),
      savedSource,
    });
  });
  const [webcamRunning, setWebcamRunning] = useState<boolean>(false);
  const [mockTrackingActive, setMockTrackingActive] = useState<boolean>(false);
  const [iphoneBridgeAvailable, setIphoneBridgeAvailable] = useState<boolean | null>(null);
  const [iphoneStatus, setIphoneStatus] = useState<IPhoneBridgeStatus>(INITIAL_IPHONE_STATUS);
  const [iphoneIpInput, setIphoneIpInput] = useState<string>(() => {
    try {
      return window.localStorage.getItem(IPHONE_IP_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [iphonePortInput, setIphonePortInput] = useState<string>('21412');
  const [iphoneConnecting, setIphoneConnecting] = useState<boolean>(false);
  const [activeExpressionId, setActiveExpressionId] = useState<string>('default');
  const [activeVowelId, setActiveVowelId] = useState<VowelPreset['id'] | null>('REST');
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    head9AxisEnabled: true,
    backgroundStyle: initialQueryRef.current.obsMode
      ? 'transparent'
      : initialQueryRef.current.backgroundStyle ?? 'studio',
    backgroundColorId: initialQueryRef.current.backgroundColorId,
    zoom: initialQueryRef.current.zoom ?? homeView().zoom,
    panX: initialQueryRef.current.panX ?? 0,
    panY: initialQueryRef.current.panY ?? homeView().panY,
  }));

  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>(() => ({
    ...DEFAULT_PHYSICS_CONFIG,
  }));

  const [trackingConfig, setTrackingConfig] = useState<FaceTrackingConfig>(() =>
    createDefaultTrackingConfig()
  );

  const [partStates, setPartStates] = useState<Record<string, { visible: boolean; opacity: number }>>({});
  const [exprPartOverrides, setExprPartOverrides] = useState<Record<string, boolean>>({});
  const liveParamStoreRef = useLazyRef(() => createLiveParamStore(createDefaultParams()));
  const [cameraStarting, setCameraStarting] = useState(false);
  const [gyroActive, setGyroActive] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [audioStarting, setAudioStarting] = useState(false);
  const audioStartId = useRef(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });
  const [telemetry, setTelemetry] = useState<TrackingTelemetry>(IDLE_TELEMETRY);
  const [petStatus, setPetStatus] = useState<PetRuntimeStatus>(UNAVAILABLE_PET_STATUS);
  const [petBridgeChecked, setPetBridgeChecked] = useState(false);
  const [petBusy, setPetBusy] = useState(false);
  const petBusyRef = useRef(false);
  const [obsBridgeStatus, setObsBridgeStatus] = useState<ObsBridgeStatus>(UNAVAILABLE_OBS_STATUS);
  const [obsBridgeChecked, setObsBridgeChecked] = useState(false);
  const [obsLockView, setObsLockView] = useState<boolean>(false);
  const [obsPauseRender, setObsPauseRender] = useState<boolean>(false);
  const [obsStudioConnected, setObsStudioConnected] = useState<boolean>(false);
  const [pipSupported] = useState<boolean>(() => isDocumentPipSupported());
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [miniStageBusy, setMiniStageBusy] = useState(false);
  const miniStageBusyRef = useRef(false);
  const unmountedRef = useRef(false);
  const [holoCardOpen, setHoloCardOpen] = useState<boolean>(() => initialQueryRef.current.holoCard);
  const [sarCardOpen, setSarCardOpen] = useState(false);
  const [sarCardItem, setSarCardItem] = useState<string | undefined>(undefined);
  const [holoCardSettings, setHoloCardSettings] = useState<HoloCardSettings>(() =>
    readCardSettings(initialQueryRef.current.holoCard ? new URLSearchParams(window.location.search) : undefined)
  );

  const stageRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const attachedVideoRef = useRef<HTMLVideoElement | null>(null);
  const lastAttachTargetRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayDrawStateRef = useRef(createLandmarksOverlayDrawState());
  const pipWindowRef = useRef<Window | null>(null);
  pipWindowRef.current = pipWindow;
  const miniStageOpen = pipWindow !== null && !pipWindow.closed;
  const miniStageOpenRef = useRef(miniStageOpen);
  miniStageOpenRef.current = miniStageOpen;
  const miniStageRenderRef = useRef<((params: ParamValues) => void) | null>(null);
  const miniStageCleanupRef = useRef<(() => void) | null>(null);
  const handleRecallMiniStageRef = useRef<() => void>(() => {});
  const releaseLocalMediaForPetRef = useRef<() => void>(() => {});
  const stopGyroRef = useRef<(showNotice?: boolean) => void>(() => {});
  const petStatusSeqRef = useRef(0);
  const holoCardOpenRef = useRef(holoCardOpen);
  holoCardOpenRef.current = holoCardOpen;
  const sarCardOpenRef = useRef(sarCardOpen);
  sarCardOpenRef.current = sarCardOpen;
  const modeTransitionSeqRef = useRef(0);
  const holoCardRenderRef = useRef<((input: HoloCardFrameInput) => void) | null>(null);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      modeTransitionSeqRef.current++;
      packageRepoLoadsRef.current.cancelAll();
    };
  }, []);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);

  const initialPackageSpecsRef = useLazyRef(() =>
    resolveInitialPackageSpecs(initialQueryRef.current)
  );
  // Stage cast: the main character plus guest characters sharing the stage (see src/stage/cast.ts).
  // A cast in the URL wins (share links, OBS browser sources); OBS never reads local storage.
  // Remote `gh:` guests are retained in `pendingCastRef` until initial `?pkg=` loads finish.
  const initialCastPlanRef = useLazyRef(() =>
    createInitialCastHydrationPlan({
      rawUrlCast: initialQueryRef.current.rawCastParam,
      rawStoredCast: initialQueryRef.current.obsMode ? null : readRawStoredCast(),
      isObsMode: initialQueryRef.current.obsMode,
      hasInitialPackages: initialPackageSpecsRef.current.length > 0,
      resolvePackId: (rawId) => findCharacterPack(rawId)?.id,
    })
  );
  const [stageCast, setStageCast] = useState<StageCast>(
    () => initialCastPlanRef.current.initialCast
  );
  const stageCastRef = useRef(stageCast);
  stageCastRef.current = stageCast;
  const pendingCastRef = useRef<PendingCastHydration | null>(initialCastPlanRef.current.pending);
  const [guestFailures, setGuestFailures] = useState<ReadonlySet<string>>(() => new Set());
  const [guestRetries, setGuestRetries] = useState<Record<string, number>>({});
  const [castPanelOpen, setCastPanelOpen] = useState(false);
  const [accessoryPanelOpen, setAccessoryPanelOpen] = useState(false);
  const [activeAccessoryRepo, setActiveAccessoryRepo] = useState<string>(() => {
    if (initialQueryRef.current.accessoriesRepo) return initialQueryRef.current.accessoriesRepo;
    try {
      const saved = window.localStorage.getItem(ACCESSORY_REPO_STORAGE_KEY);
      return parseGitHubRepoSpec(saved)?.spec ?? '';
    } catch {
      return '';
    }
  });
  const [wornAccessories, setWornAccessories] = useState<WornAccessory[]>(loadStoredWornAccessories);
  const wornAccessoriesRef = useRef(wornAccessories);
  wornAccessoriesRef.current = wornAccessories;
  const [loadedPackages, setLoadedPackages] = useState<LoadedGitHubPackage[]>([]);
  const loadedPackagesRef = useRef(loadedPackages);
  loadedPackagesRef.current = loadedPackages;
  const [loadingPackage, setLoadingPackage] = useState(false);
  const [packageError, setPackageError] = useState<{ spec: string; detail?: string } | null>(null);
  const [activeStageTheme, setActiveStageTheme] = useState<DeclarativeStageTheme | null>(null);
  const visibleStageTheme = renderOptions.backgroundStyle === 'md3' ? null : activeStageTheme;
  const stageThemeLabel = visibleStageTheme
    ? resolveLocalizedText(visibleStageTheme.label, visibleStageTheme.labels, locale)
    : undefined;
  const pendingStageTheme = useLazyRef(() => new URLSearchParams(window.location.search).get('stageTheme'));
  const [activeMotionKey, setActiveMotionKey] = useState<string | null>(null);
  const activePluginMotionRef = useRef<ActivePluginMotionState | null>(null);
  const clearPluginTimeline = useCallback((pluginKey: string) => {
    if (activePluginMotionRef.current?.key === `${pluginKey}:rpc`) {
      activePluginMotionRef.current = null;
      setActiveMotionKey(null);
    }
  }, []);
  const sandboxParamOverridesRef = useRef<Map<string, Partial<Record<ParamId, number>>>>(new Map());
  const [pendingConsentPlugin, setPendingConsentPlugin] = useState<LoadedSandboxPlugin | null>(null);
  const pendingConsentPluginRef = useRef<LoadedSandboxPlugin | null>(null);
  const [activeSandboxPlugins, setActiveSandboxPlugins] = useState<ActiveSandboxPluginInstance[]>([]);
  /** The rig exactly as authored; `manifest` is this plus the user's worn accessories. */
  const baseManifestRef = useRef<RigManifest | null>(null);
  const manifestRef = useRef(manifest);
  manifestRef.current = manifest;
  const messagesRef = useRef(t);
  messagesRef.current = t;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const accessoryCopyRef = useRef(ACCESSORY_COPY[locale]);
  accessoryCopyRef.current = ACCESSORY_COPY[locale];
  const activePackageLoadsRef = useRef(0);
  const packageRepoLoadsRef = useLazyRef(() => createPackageRepoLoadRegistry());
  const handleUnloadPackageRepoRef = useRef<(repoSpec: string) => void>(() => {});
  const initialPackageAutoLoadRef = useLazyRef(() =>
    createInitialPackageAutoLoadController(initialPackageSpecsRef.current)
  );
  const wornBlobUrlsRef = useRef<Set<string>>(new Set());
  const guestRuntimesRef = useLazyRef<GuestRuntimeRegistry>(() => new Map());
  const mainHeldParamsRef = useLazyRef(createDefaultParams);
  useEffect(() => {
    if (!isObsMode && !pendingCastRef.current) storeCast(stageCast);
  }, [isObsMode, stageCast]);
  // Fit newly arranged groups, but leave custom framing and explicit link coordinates alone.
  const castGuestCount = stageCast.guests.length;
  const hasExplicitLinkView =
    initialQueryRef.current.zoom !== null ||
    initialQueryRef.current.panX !== null ||
    initialQueryRef.current.panY !== null;
  const prevCastGuestCountRef = useRef(hasExplicitLinkView ? castGuestCount : 0);
  const soloViewRef = useRef<ReturnType<typeof homeView> | null>(null);
  useEffect(() => {
    const previous = prevCastGuestCountRef.current;
    prevCastGuestCountRef.current = castGuestCount;
    if (previous === castGuestCount || isObsMode) return;
    const { zoom, panX, panY } = renderOptionsRef.current;
    if (!previous) soloViewRef.current = { zoom, panX, panY };
    const rig = baseManifestRef.current;
    const atHome = isHomeView({ zoom, panX, panY }, homeView(previous, rig));
    const nextView = !castGuestCount && soloViewRef.current ? soloViewRef.current : homeView(castGuestCount, rig);
    if (atHome || (!previous && zoom > nextView.zoom)) {
      setRenderOptions((opts) => ({ ...opts, ...nextView }));
    }
    if (!castGuestCount) soloViewRef.current = null;
  }, [castGuestCount, isObsMode]);
  const [regionFeedbackOpen, setRegionFeedbackOpen] = useState(false);
  const closeRegionFeedback = useCallback(() => {
    regionFeedbackOpenRef.current = false;
    setRegionFeedbackOpen(false);
  }, []);
  const regionFeedbackOpenRef = useRef(regionFeedbackOpen);
  regionFeedbackOpenRef.current = regionFeedbackOpen;
  const mobileFeedback = isMobile && regionFeedbackOpen && !chromeHidden;
  const mobileFeedbackView = useMemo(() => mobileFeedback
    ? { ...renderOptions, zoom: 0.96, panX: 0, panY: 0 }
    : null, [mobileFeedback, renderOptions]);
  const mobileFeedbackViewRef = useRef(mobileFeedbackView);
  mobileFeedbackViewRef.current = mobileFeedbackView;

  const openFeedback = useCallback(() => {
    if (
      miniStageOpenRef.current ||
      petOpenRef.current ||
      holoCardOpenRef.current ||
      sarCardOpenRef.current
    ) {
      return;
    }
    setMobileSheet(null);
    setCastPanelOpen(false);
    setAccessoryPanelOpen(false);
    setChromeHidden(false);
    regionFeedbackOpenRef.current = true;
    setRegionFeedbackOpen(true);
  }, []);
  const dismissStageOverlays = useCallback(() => {
    setCastPanelOpen(false);
    setAccessoryPanelOpen(false);
    regionFeedbackOpenRef.current = false;
    setRegionFeedbackOpen(false);
    setMobileSheet(null);
    setToolsOpen(false);
    setGroupOpen(false);
  }, []);
  const handleExitHoloCard = useCallback(() => {
    modeTransitionSeqRef.current++;
    holoCardOpenRef.current = false;
    setHoloCardOpen(false);
    // Imported blobs are released when the card unmounts.
    setHoloCardSettings(resetHoloCardExitSettings);
  }, []);
  const [regionFeedbackCount, setRegionFeedbackCount] = useState(0);
  const physicsRef = useLazyRef(() => new Live2DPhysicsEngine());
  const trackerRef = useLazyRef(() => new WebcamFaceTracker());
  const gyroTrackerRef = useLazyRef(() => new DeviceGyroTracker());
  const gyroStartSeqRef = useRef(0);
  const iphoneTrackerRef = useLazyRef(() => new IPhoneVtsTracker());
  const syncedControlRef = useRef<SharedStudioControl | null>(null);
  const lastAppliedCalibrateSeqRef = useRef<number>(0);
  const cameraStartRef = useRef<Promise<void> | null>(null);
  const audioRef = useLazyRef(() => new AudioLipSyncAnalyzer());
  const petSocketRef = useRef<PetBridgeSocket | null>(null);
  const obsSocketRef = useRef<ObsBridgeSocket | null>(null);
  const obsCountRef = useRef<number>(0);
  const obsIsPrimaryRef = useRef<boolean>(true);
  const obsStudioConnectedRef = useRef<boolean>(false);
  const obsRemoteFrameRef = useRef<ObsLiveFrame | null>(null);
  const obsMirrorImpulseRef = useRef({ x: 0, y: 0 });
  const obsLastFrameAtRef = useRef<number>(0);
  const obsSyncedPartStatesRef = useRef<ObsPartStateMap | null>(null);
  const obsLastAppliedKeysRef = useRef<{
    partStates: string | null;
    physics: string | null;
    tracking: string | null;
    cast: string | null;
    accessories: string | null;
  }>({
    partStates: null,
    physics: null,
    tracking: null,
    cast: null,
    accessories: null,
  });
  const obsLoadedRemoteSpecsRef = useRef<Set<string>>(new Set());
  const obsPackageLoadPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const obsWasMirroringRef = useRef<boolean>(false);
  const obsActivePresetParamsRef = useRef<Partial<ParamValues> | null>(null);
  const obsLastSentFinalRef = useRef<number[] | null>(null);
  const obsPhysicsResetSeqRef = useRef<number>(0);
  const obsMirrorEpochRef = useRef<number>(0);
  const lastObsPrimaryEpochRef = useRef<number | null>(null);
  // Resets physics here and tells OBS sources that step their own physics to do the same.
  const resetStagePhysics = useCallback(() => {
    physicsRef.current.reset();
    obsPhysicsResetSeqRef.current += 1;
    obsLastSentFinalRef.current = null;
  }, [physicsRef]);
  const obsLastSentControlRef = useRef<number[] | null>(null);
  const obsStateSyncSeqRef = useRef<number>(0);
  const obsStateApplySeqRef = useRef<number>(0);
  const obsSyncBackgroundTickerRef = useRef<(() => void) | null>(null);
  const obsViewThrottleTimerRef = useRef<number | null>(null);
  const obsLastViewPushAtRef = useRef<number>(0);
  const obsLockViewRef = useRef<boolean>(false);
  const obsPauseRenderRef = useRef<boolean>(false);
  const obsLockedViewRef = useRef<{ zoom: number; panX: number; panY: number } | null>(null);
  const agentDriverRef = useRef<AgentDriverEngine | null>(null);

  const manualParamsRef = useLazyRef(createDefaultParams);
  const targetExprRef = useRef<Partial<ParamValues> | null>(null);
  const liveParamsRef = useLazyRef(createDefaultParams);
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pointerClientRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });
  useEffect(() => {
    regionFeedbackOpenRef.current = regionFeedbackOpen;
    // Face front while annotating, so the box lines up with the parts' rest positions.
    if (regionFeedbackOpen) {
      pointerClientRef.current.active = false;
      cursorTargetRef.current = { x: 0, y: 0 };
    }
  }, [regionFeedbackOpen]);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const touchGestureRef = useRef<{
    mode: 'none' | 'single' | 'pinch';
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    lastTapTime: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startZoom: 1,
    lastTapTime: 0,
  });

  const mockTrackingRef = useRef<MockTrackingState | null>(null);

  const undoStackRef = useRef<HistorySnapshot[]>([]);
  const redoStackRef = useRef<HistorySnapshot[]>([]);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const toastIdRef = useRef(0);

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const mobileSheetRef = useRef(mobileSheet);
  mobileSheetRef.current = mobileSheet;
  const trackingModeRef = useRef(trackingMode);
  trackingModeRef.current = trackingMode;
  const cursorEyesOnlyRef = useRef(cursorEyesOnly);
  cursorEyesOnlyRef.current = cursorEyesOnly;
  const targetCharacterIdRef = useRef(targetCharacterId);
  targetCharacterIdRef.current = targetCharacterId;
  const trackingSourceRef = useRef(trackingSource);
  trackingSourceRef.current = trackingSource;
  const telemetryActiveRef = useRef(telemetry.active);
  telemetryActiveRef.current = telemetry.active;
  const iphoneStatusRef = useRef(iphoneStatus);
  iphoneStatusRef.current = iphoneStatus;
  const physicsConfigRef = useRef(physicsConfig);
  physicsConfigRef.current = physicsConfig;
  const trackingConfigRef = useRef(trackingConfig);
  trackingConfigRef.current = trackingConfig;
  const renderOptionsRef = useRef(renderOptions);
  renderOptionsRef.current = renderOptions;
  const audioActiveRef = useRef(audioActive);
  audioActiveRef.current = audioActive;
  const petStatusRef = useRef(petStatus);
  petStatusRef.current = petStatus;
  const petOpenRef = useRef(petStatus.open);
  petOpenRef.current = petStatus.open;
  const petCalibrationRef = useRef<string | null>(null);
  const suppressNextCharSyncRef = useRef(false);
  const prevPetOpenForSyncRef = useRef(false);
  const partStatesRef = useRef(partStates);
  partStatesRef.current = partStates;
  const exprPartOverridesRef = useRef(exprPartOverrides);
  exprPartOverridesRef.current = exprPartOverrides;
  const activeExpressionRef = useRef(activeExpressionId);
  activeExpressionRef.current = activeExpressionId;
  const activeVowelRef = useRef(activeVowelId);
  activeVowelRef.current = activeVowelId;

  const selection = resolveCharacterSelection(targetCharacterId, shownCharacterId, loadError !== null);
  const { isInitialLoading, isSwitchingCharacter } = selection;
  const requestedPack = useMemo(
    () => findCharacterPack(targetCharacterId) ?? getCharacterPack(DEFAULT_CHARACTER_ID),
    [targetCharacterId]
  );
  const activePack = findCharacterPack(selection.activeId) ?? requestedPack;
  const activePackRef = useRef(activePack);
  activePackRef.current = activePack;
  const activeCopy = useMemo(() => resolvePackCopy(activePack, locale), [activePack, locale]);
  const capabilities = manifest?.capabilities ?? EMPTY_CAPABILITIES;
  const rigDefaults = useMemo<Record<string, boolean>>(() => {
    if (!manifest) return {};
    const out: Record<string, boolean> = {};
    for (const p of manifest.parts) out[p.id] = p.visible;
    return out;
  }, [manifest]);
  const rigOpacities = useMemo<Record<string, number>>(() => {
    if (!manifest) return {};
    const out: Record<string, number> = {};
    for (const p of manifest.parts) out[p.id] = p.opacity;
    return out;
  }, [manifest]);
  const rigDefaultsRef = useRef(rigDefaults);
  rigDefaultsRef.current = rigDefaults;
  const computeEffectiveVisibility = useCallback(
    (
      baseMap: Readonly<PartStateMap>,
      exprId: string,
      pack = activePackRef.current,
      defaults = rigDefaultsRef.current,
      overrides: Readonly<Record<string, boolean>> = exprPartOverridesRef.current
    ): Record<string, boolean> => {
      const baseVisibility = extractBaseVisibility(baseMap);
      const preset = resolveExpressionPreset(exprId, pack);
      return resolveEffectivePartVisibility({
        rigDefaults: defaults,
        baseVisibility,
        expressionVisibility: preset?.partVisibility,
        exprPartOverrides: overrides,
        props: pack.props,
      });
    },
    []
  );
  const effectivePartStates = useMemo(
    () =>
      composePartStates(
        partStates,
        computeEffectiveVisibility(partStates, activeExpressionId, activePack, rigDefaults, exprPartOverrides),
        rigOpacities
      ),
    [activeExpressionId, activePack, computeEffectiveVisibility, exprPartOverrides, partStates, rigDefaults, rigOpacities]
  );
  const effectivePartStatesRef = useRef(effectivePartStates);
  effectivePartStatesRef.current = effectivePartStates;
  const outfitAccessoryIds = useMemo(
    () => (manifest ? resolveOutfitAccessoryIds(manifest, activePack.props.map((p) => p.id)) : []),
    [activePack.props, manifest]
  );
  const webcamActive = resolveWebcamUiActive({
    petOpen: petStatus.open,
    petWebcamActive: petStatus.webcamActive,
    webcamRunning,
    mockTrackingActive,
  });

  const showToast = useCallback((message: string, opts?: { canUndo?: boolean }) => {
    if (isObsMode) return;
    window.clearTimeout(toastTimerRef.current);
    const id = ++toastIdRef.current;
    setToast({ id, message, canUndo: opts?.canUndo });
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, opts?.canUndo || message.length > 30 ? 4800 : 2600);
  }, [isObsMode]);

  const {
    bgmRef,
    musicFileRef,
    beatGrooveRef,
    singingLipSyncRef,
    musicChoice,
    customMusicUrl,
    musicTitle,
    musicTrackKey,
    musicPlaying,
    musicTime,
    musicDuration,
    beatGrooveEnabled,
    beatGrooveEnabledRef,
    beatGrooveSettings,
    beatGrooveSettingsRef,
    beatGrooveBpm,
    singingEnabled,
    singingEnabledRef,
    singingSettings,
    singingSettingsRef,
    singingStatus,
    syncDetectedBpm,
    syncSingingStatus,
    handleChangeMusic,
    handlePickMusic,
    handleMusicFile,
    handleToggleMusicPlay,
    handleSeekMusic,
    handleStopMusic,
    handleToggleBeatGroove,
    handleUpdateBeatGrooveSettings,
    handleResetBeatGrooveSettings,
    handleToggleSinging,
    handleUpdateSingingSettings,
    handleResetSingingSettings,
    handleAudioPlay,
    handleAudioPause,
    handleAudioEnded,
    handleAudioError,
    handleAudioTimeUpdate,
    handleAudioLoadedMetadata,
  } = useStudioMusic(isObsMode, showToast);

  const pushSharedControl = useCallback(
    (patch: Partial<SharedStudioControl>) => {
      if (isObsMode) return;
      void iphoneTrackerRef.current.pushControl(patch);
    },
    [iphoneTrackerRef, isObsMode]
  );

  const syncCaptureFpsLimit = useCallback(
    (limit: FaceTrackingConfig['webcamFpsLimit']) => {
      const isPhone =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: coarse)').matches;
      void trackerRef.current.setCaptureFpsLimit(limit === 0 && isPhone ? 30 : limit);
    },
    [trackerRef]
  );

  const applyTrackingConfigPatch = useCallback(
    (patch: Partial<FaceTrackingConfig>) => {
      const next = mergeTrackingConfig(trackingConfigRef.current, patch);
      trackingConfigRef.current = next;
      setTrackingConfig(next);
      pushSharedControl({ trackingConfig: next });
      if (patch.webcamFpsLimit !== undefined) {
        syncCaptureFpsLimit(next.webcamFpsLimit);
      }
    },
    [pushSharedControl, syncCaptureFpsLimit]
  );

  const restorePrivacyMode = useCallback(() => {
    setPrivacyConfirmOpen(false);
    const cur = trackingConfigRef.current;
    const restored = restorePrivacyModeConfig(cur);
    if (restored === cur) return;
    const next = mergeTrackingConfig(cur, restored);
    trackingConfigRef.current = next;
    setTrackingConfig(next);
    pushSharedControl({ trackingConfig: next });
  }, [pushSharedControl]);

  // Capture one undo step per drag or held arrow key, independent of event rate.
  const rangeEditRef = useRef<string | null>(null);
  useEffect(() => {
    const begin = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.repeat) return;
      rangeEditRef.current = event.target instanceof HTMLInputElement && event.target.type === 'range' ? '' : null;
    };
    const end = () => { rangeEditRef.current = null; };
    window.addEventListener('pointerdown', begin, true);
    window.addEventListener('keydown', begin, true);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keyup', end);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('pointerdown', begin, true);
      window.removeEventListener('keydown', begin, true);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keyup', end);
      window.removeEventListener('blur', end);
    };
  }, []);

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
    });
  }, []);

  const captureHistorySnapshot = useCallback((label: string): HistorySnapshot => {
    return {
      label,
      // Save the chosen pose, even while its easing animation is in progress.
      params: { ...manualParamsRef.current, ...targetExprRef.current },
      activeExpressionId: activeExpressionRef.current,
      activeVowelId: activeVowelRef.current,
      partStates: clonePartStates(partStatesRef.current),
      exprPartOverrides: { ...exprPartOverridesRef.current },
      physicsConfig: { ...physicsConfigRef.current },
    };
  }, [manualParamsRef]);

  const pushHistory = useCallback(
    (label: string, rangeKey?: string) => {
      if (rangeKey && rangeEditRef.current !== null) {
        if (rangeEditRef.current === rangeKey) return;
        rangeEditRef.current = rangeKey;
      } else {
        rangeEditRef.current = null;
      }
      undoStackRef.current.push(captureHistorySnapshot(label));
      if (undoStackRef.current.length > MAX_HISTORY) {
        undoStackRef.current.shift();
      }
      redoStackRef.current = [];
      syncHistoryMeta();
    },
    [captureHistorySnapshot, syncHistoryMeta]
  );

  const applyHistorySnapshot = useCallback((snap: HistorySnapshot) => {
    targetExprRef.current = null;
    manualParamsRef.current = { ...snap.params };
    liveParamStoreRef.current.replace(snap.params);
    setActiveExpressionId(snap.activeExpressionId);
    setActiveVowelId(snap.activeVowelId);
    const nextOverrides = snap.exprPartOverrides ? { ...snap.exprPartOverrides } : {};
    exprPartOverridesRef.current = nextOverrides;
    setExprPartOverrides(nextOverrides);
    setPartStates(clonePartStates(snap.partStates));
    setPhysicsConfig({ ...snap.physicsConfig });
    rangeEditRef.current = null;
    resetStagePhysics();
    pushSharedControl({
      expressionId: snap.activeExpressionId,
      basePartVisibility: extractBaseVisibility(snap.partStates),
      exprPartOverrides: nextOverrides,
      partVisibility: computeEffectiveVisibility(
        snap.partStates,
        snap.activeExpressionId,
        activePackRef.current,
        rigDefaultsRef.current,
        nextOverrides
      ),
    });
  }, [computeEffectiveVisibility, liveParamStoreRef, manualParamsRef, pushSharedControl, resetStagePhysics]);

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) {
      showToast(t.nothingToUndo);
      return;
    }
    redoStackRef.current.push(captureHistorySnapshot(prev.label));
    applyHistorySnapshot(prev);
    syncHistoryMeta();
    showToast(`${t.toastUndone}: ${prev.label}`);
  }, [applyHistorySnapshot, captureHistorySnapshot, showToast, syncHistoryMeta, t.nothingToUndo, t.toastUndone]);

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) {
      showToast(t.nothingToRedo);
      return;
    }
    undoStackRef.current.push(captureHistorySnapshot(next.label));
    applyHistorySnapshot(next);
    syncHistoryMeta();
    showToast(`${t.toastRedone}: ${next.label}`);
  }, [applyHistorySnapshot, captureHistorySnapshot, showToast, syncHistoryMeta, t.nothingToRedo, t.toastRedone]);

  const buildPetSyncState = useCallback(
    (overrides?: Partial<PetSyncState>): PetSyncState => ({
      characterId: activePack.id,
      characters: CHARACTER_PACKS.map((c) => ({
        id: c.id,
        name: resolvePackCopy(c, locale).name,
        rigUrl: c.rigUrl,
      })),
      trackingMode,
      cursorEyesOnly,
      activeExpressionId,
      trackingConfig,
      physicsConfig,
      partStates: partStatesRef.current,
      exprPartOverrides: exprPartOverridesRef.current,
      manualParams: { ...manualParamsRef.current },
      head9AxisEnabled: renderOptions.head9AxisEnabled ?? true,
      ...overrides,
    }),
    [
      activeExpressionId,
      cursorEyesOnly,
      locale,
      manualParamsRef,
      physicsConfig,
      activePack.id,
      renderOptions.head9AxisEnabled,
      trackingConfig,
      trackingMode,
    ]
  );

  useEffect(() => {
    if (isObsMode) return;
    let cancelled = false;

    const initialPetSeq = petStatusSeqRef.current;
    void fetchPetStatus().then((status) => {
      if (cancelled || !status.available) return;
      if (initialPetSeq === petStatusSeqRef.current) {
        petStatusSeqRef.current += 1;
        petStatusRef.current = status;
        petOpenRef.current = status.open;
        setPetStatus(status);
        if (status.open) {
          modeTransitionSeqRef.current++;
          releaseLocalMediaForPetRef.current();
          const cleanup = planExternalPetOpened({
            holoCardOpen: holoCardOpenRef.current,
            miniStageOpen: miniStageOpenRef.current,
          });
          if (cleanup.closeMiniStage) handleRecallMiniStageRef.current();
          if (cleanup.exitHoloCard) handleExitHoloCard();
          if (cleanup.dismissOverlays) dismissStageOverlays();
          const matched = findCharacterPack(status.characterId);
          if (matched && matched.id !== targetCharacterIdRef.current) {
            suppressNextCharSyncRef.current = true;
            setTargetCharacterId(matched.id);
          }
          if (status.webcamActive) {
            setTrackingMode('webcam');
          }
        }
      }

      const sock = new PetBridgeSocket('studio', (msg: PetBridgeMessage) => {
        if (msg.type === 'pet:status') {
          const prev = petStatusRef.current;
          petStatusSeqRef.current += 1;
          if (!msg.status.open || !msg.status.webcamActive) petCalibrationRef.current = null;
          petStatusRef.current = msg.status;
          petOpenRef.current = msg.status.open;
          setPetStatus(msg.status);
          if (!prev.open && msg.status.open) {
            modeTransitionSeqRef.current++;
            releaseLocalMediaForPetRef.current();
            const cleanup = planExternalPetOpened({
              holoCardOpen: holoCardOpenRef.current,
              miniStageOpen: miniStageOpenRef.current,
            });
            if (cleanup.closeMiniStage) handleRecallMiniStageRef.current();
            if (cleanup.exitHoloCard) handleExitHoloCard();
            if (cleanup.dismissOverlays) dismissStageOverlays();
          }
          if (prev.open && !msg.status.open) {
            setTelemetry(IDLE_TELEMETRY);
            restorePrivacyMode();
          } else if (msg.status.open && prev.webcamActive !== msg.status.webcamActive) {
            if (msg.status.webcamActive) {
              setTrackingMode('webcam');
            } else {
              setTelemetry(IDLE_TELEMETRY);
              restorePrivacyMode();
              if (trackingModeRef.current === 'webcam') {
                setTrackingMode('cursor');
              }
            }
          }
        } else if (msg.type === 'pet:character-changed') {
          const matched = findCharacterPack(msg.characterId);
          if (matched && matched.id !== targetCharacterIdRef.current) {
            suppressNextCharSyncRef.current = true;
            setTargetCharacterId(matched.id);
          }
        } else if (msg.type === 'pet:telemetry') {
          if (petOpenRef.current) {
            setTelemetry(msg.telemetry);
            if (msg.calibrationId && msg.calibrationId === petCalibrationRef.current) {
              petCalibrationRef.current = null;
              showToast(messagesRef.current.toastCalibrated);
            }
          }
        }
      });
      petSocketRef.current = sock;
    }).finally(() => {
      if (!cancelled) {
        setPetBridgeChecked(true);
      }
    });

    return () => {
      cancelled = true;
      petSocketRef.current?.dispose();
      petSocketRef.current = null;
    };
  }, [dismissStageOverlays, handleExitHoloCard, isObsMode, restorePrivacyMode, showToast]);

  useEffect(() => {
    const wasOpen = prevPetOpenForSyncRef.current;
    prevPetOpenForSyncRef.current = petStatus.open;
    if (!petStatus.open || !wasOpen || !petSocketRef.current) return;
    if (suppressNextCharSyncRef.current) {
      suppressNextCharSyncRef.current = false;
      return;
    }
    petSocketRef.current.send({
      type: 'state:sync',
      state: buildPetSyncState(),
    });
  }, [
    activeExpressionId,
    buildPetSyncState,
    cursorEyesOnly,
    exprPartOverrides,
    partStates,
    petStatus.open,
    physicsConfig,
    renderOptions.head9AxisEnabled,
    trackingConfig,
    trackingMode,
  ]);

  useEffect(() => {
    if (!petStatus.open) return;
    let lastTs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = Math.min((now - lastTs) / 1000, 0.08);
      lastTs = now;
      if (speechEngine.sampleMouth(petSpeechMouth, dt)) {
        petSocketRef.current?.send({
          type: 'frame:params',
          frame: {
            source: 'speech',
            mouthOnly: true,
            params: {
              ParamMouthOpenY: petSpeechMouth.open,
              ParamMouthForm: petSpeechMouth.form,
              ParamMouthFunnel: petSpeechMouth.funnel,
              ParamMouthPucker: petSpeechMouth.pucker,
              ParamMouthTongueOut: 0,
              ParamMouthPress: 0,
              ParamMouthShrug: 0,
              ParamMouthUpperUp: 0,
              ParamMouthLowerDown: 0,
            },
            ts: Date.now(),
          },
        });
      }
    }, 33);
    return () => window.clearInterval(timer);
  }, [petStatus.open]);

  // Responsive breakpoint listener (switches cleanly between desktop >=1024px & mobile <1024px)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const orientation = window.matchMedia('(orientation: landscape)');
    const reframe = () => {
      soloViewRef.current = null;
      if (!isObsMode) setRenderOptions((prev) => ({
        ...prev, ...homeView(stageCastRef.current.guests.length, baseManifestRef.current),
      }));
    };
    const rotate = () => {
      if (mq.matches) reframe();
    };
    const onChange = (e: MediaQueryListEvent) => {
      isMobileRef.current = e.matches;
      setIsMobile(e.matches);
      if (
        e.matches &&
        !isObsMode &&
        !petOpenRef.current &&
        !trackerRef.current.isRunning() &&
        !mockTrackingRef.current?.enabled
      ) {
        setTelemetry((prev) => (prev.error ? prev : IDLE_TELEMETRY));
        if (trackingModeRef.current === 'webcam') {
          trackingModeRef.current = 'cursor';
          setTrackingMode('cursor');
        }
      }
      if (!e.matches) setMobileSheet(null);
      reframe();
    };
    mq.addEventListener('change', onChange);
    orientation.addEventListener('change', rotate);
    return () => {
      mq.removeEventListener('change', onChange);
      orientation.removeEventListener('change', rotate);
    };
  }, [isObsMode, trackerRef]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
    const color = theme === 'dark' ? '#0e131f' : '#f4f6fb';
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', color);
    });
    if (pipWindow && !pipWindow.closed) {
      syncMiniStageTheme(pipWindow, theme, document.documentElement.lang);
    }
  }, [theme, pipWindow]);

  // Keep browser document.title (and open Mini Stage title/lang) synced with active character pack & locale
  useEffect(() => {
    document.title = `LangCore Live2D Studio · ${activeCopy.name}`;
    if (pipWindow && !pipWindow.closed) {
      pipWindow.document.title = `${activeCopy.studioTitle} · ${t.miniStageMode}`;
      syncMiniStageTheme(pipWindow, theme, document.documentElement.lang);
    }
  }, [activeCopy.studioTitle, pipWindow, t.miniStageMode, theme]);

  // Ensure open Mini Stage is cleanly closed if main tab reloads or unmounts
  useEffect(() => {
    const onBeforeUnload = () => {
      closeMiniStageWindow(pipWindowRef.current);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      closeMiniStageWindow(pipWindowRef.current);
    };
  }, []);

  // Reconcile closed PiP windows even when pagehide was skipped by the browser
  useEffect(() => {
    if (!pipWindow) return;
    const syncClosedPip = () => {
      if (pipWindow.closed) {
        handleRecallMiniStageRef.current();
      }
    };
    syncClosedPip();
    document.addEventListener('visibilitychange', syncClosedPip);
    window.addEventListener('focus', syncClosedPip);
    return () => {
      document.removeEventListener('visibilitychange', syncClosedPip);
      window.removeEventListener('focus', syncClosedPip);
    };
  }, [pipWindow]);

  // Pure native Alpha transparent background when opened inside OBS Browser Source (?obs=1)
  useEffect(() => {
    if (!isObsMode) return;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    const root = document.getElementById('root');
    if (root) root.style.background = 'transparent';
  }, [isObsMode]);

  // Initialize persistent WebGL2 renderer once (with context-loss recovery)
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current, {
          onContextRestored: () => {
            resumeLoadedRig.current = null;
            setContextRestoreTick((n) => n + 1);
          },
        });
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    }
    return () => {
      window.clearTimeout(toastTimerRef.current);
      rendererRef.current?.dispose();
      rendererRef.current = null;
      cameraStartRef.current = null;
      trackerRef.current.stop();
      gyroStartSeqRef.current += 1;
      gyroTrackerRef.current.stop();
      ++audioStartId.current;
      audioRef.current.stop();
      speechEngine.stop();
    };
  }, [audioRef, gyroTrackerRef, trackerRef]);

  // Load or hot-swap active Live2D character rig
  useEffect(() => {
    // Cancelling a pending or failed swap keeps the loaded rig, edits and history intact.
    const resume = resumeLoadedRig.current;
    resumeLoadedRig.current = null;
    if (
      resume === targetCharacterId &&
      baseManifestRef.current?.packId === resume &&
      isRendererPackActive(rendererRef.current, resume)
    ) {
      return;
    }
    const foundPack = findCharacterPack(targetCharacterId);
    if (!foundPack) {
      if (targetCharacterId !== DEFAULT_CHARACTER_ID) {
        setTargetCharacterId(DEFAULT_CHARACTER_ID);
      }
      return;
    }
    const pack = foundPack;

    rigLoadControllerRef.current?.abort();
    const controller = new AbortController();
    rigLoadControllerRef.current = controller;
    async function loadCharacter() {
      // Preserve a WebGL initialization error; a successful manifest fetch cannot fix it.
      if (!rendererRef.current) return;
      setLoadError(null);
      try {
        let resolvedWearable: WornAccessory[] | null = null;
        const getWearableAccessories = async (): Promise<WornAccessory[]> => {
          if (resolvedWearable) return resolvedWearable;
          // A deleted / hidden community accessory must never take the whole character down with it.
          const wantedAccessories = wornAccessoriesRef.current;
          const { wearable, expiredKeys } = await inspectLoadableAccessories(wantedAccessories, {
            signal: controller.signal,
          });
          if (controller.signal.aborted || !rendererRef.current) return wearable;
          if (expiredKeys.length > 0) {
            const dropped = new Set(expiredKeys);
            setWornAccessories((prev) => prev.filter((w) => !dropped.has(w.key)));
            showToast(accessoryCopyRef.current.expired);
          }
          resolvedWearable = wearable;
          return wearable;
        };

        const loaded = await loadCharacterRigWithFallback({
          pack,
          signal: controller.signal,
          shouldAbort: () => !rendererRef.current,
          prepareManifest: async (candidate) => augmentRigManifest(candidate, await getWearableAccessories()),
          loadIntoRenderer: async (candidateManifest) => {
            const renderer = rendererRef.current;
            if (!renderer) return;
            await renderer.loadRig(candidateManifest, pack.render, controller.signal);
          },
        });
        const renderer = rendererRef.current;
        if (!loaded || controller.signal.aborted || !renderer || !isRendererManifestActive(renderer, loaded.manifest)) return;

        const { baseData, manifest: data } = loaded;
        physicsRef.current.setChains(data.physics, data.physicsFps);
        physicsRef.current.setHeadRange(data.headRange);
        physicsRef.current.setHairTuning(pack.render.hairPhysics);
        const wearable = resolvedWearable ?? [];
        const initialParts: Record<string, { visible: boolean; opacity: number }> = {};
        const initialDefaults: Record<string, boolean> = {};
        const initialOpacities: Record<string, number> = {};
        for (const p of data.parts) {
          initialParts[p.id] = { visible: p.visible, opacity: p.opacity };
          initialDefaults[p.id] = p.visible;
          initialOpacities[p.id] = p.opacity;
        }
        const obsBaseVis =
          syncedControlRef.current?.basePartVisibility ?? syncedControlRef.current?.partVisibility;
        if (isObsMode && obsBaseVis) {
          for (const [partId, visible] of Object.entries(obsBaseVis)) {
            if (initialParts[partId]) {
              initialParts[partId] = { ...initialParts[partId], visible };
            }
          }
        }
        if (isObsMode && obsSyncedPartStatesRef.current) {
          for (const [partId, state] of Object.entries(obsSyncedPartStatesRef.current)) {
            if (initialParts[partId] && state) {
              initialParts[partId] = {
                visible: typeof state.visible === 'boolean' ? state.visible : initialParts[partId].visible,
                opacity: typeof state.opacity === 'number' && Number.isFinite(state.opacity)
                  ? state.opacity
                  : initialParts[partId].opacity,
              };
            }
          }
        }

        if (rendererRef.current) {
          const initialEffectiveVis = computeEffectiveVisibility(
            initialParts,
            activeExpressionRef.current,
            pack,
            initialDefaults,
            exprPartOverridesRef.current
          );
          rendererRef.current.updatePartState(
            composePartStates(initialParts, initialEffectiveVis, initialOpacities)
          );
          applyAccessoryGeometry(rendererRef.current, baseData, wearable);
        }

        if (
          !controller.signal.aborted &&
          rendererRef.current === renderer &&
          isRendererManifestActive(renderer, data)
        ) {
          // The canvas size is only known after loading. Refit an untouched stage
          // without overwriting a shared view, an OBS view or the user's own pose framing.
          const previous = baseManifestRef.current;
          const query = initialQueryRef.current;
          const linkedView = !previous && (query.zoom != null || query.panX != null || query.panY != null);
          if (!isObsMode && !linkedView) {
            const guests = stageCastRef.current.guests.length;
            const before = homeView(guests, previous);
            const after = homeView(guests, baseData);
            if (before.zoom !== after.zoom) {
              setRenderOptions((view) => isHomeView(view, before) ? { ...view, ...after } : view);
            }
            if (soloViewRef.current && isHomeView(soloViewRef.current, homeView(0, previous))) {
              soloViewRef.current = homeView(0, baseData);
            }
          }
          baseManifestRef.current = baseData;
          setManifest(data);
          setPartStates(initialParts);
          resetStagePhysics();
          rangeEditRef.current = null;
          undoStackRef.current = [];
          redoStackRef.current = [];
          syncHistoryMeta();
          setShownCharacterId(pack.id);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    void loadCharacter();
    return () => {
      controller.abort();
      if (rigLoadControllerRef.current === controller) {
        rigLoadControllerRef.current = null;
      }
    };
  }, [contextRestoreTick, isObsMode, physicsRef, showToast, syncHistoryMeta, targetCharacterId]);

  useEffect(() => {
    if (pendingSwitch.current !== shownCharacterId || !shownCharacterId || shownCharacterId !== targetCharacterId || loadError) return;
    pendingSwitch.current = null;
    pushSharedControl({ characterId: shownCharacterId });
    showToast(`${t.characterSwitched} ${activeCopy.name}`);
  }, [activeCopy.name, loadError, pushSharedControl, showToast, shownCharacterId, t.characterSwitched, targetCharacterId]);

  // Wear / take off user accessories on the loaded rig. Only a change of pictures rebuilds parts;
  // moving or resizing is applied in place by the effect below.
  const wornStructureKey = wornAccessories.map((w) => `${accessoryPartId(w.anchor, w.key)}@${w.src}`).join(',');
  useEffect(() => {
    const base = baseManifestRef.current;
    const renderer = rendererRef.current;
    if (!base || !renderer || shownCharacterId !== base.packId || targetCharacterId !== base.packId) return;
    const controller = new AbortController();
    const wanted = wornAccessoriesRef.current;
    void (async () => {
      const { wearable, expiredKeys } = await inspectLoadableAccessories(wanted, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (expiredKeys.length > 0) {
        const dropped = new Set(expiredKeys);
        setWornAccessories((prev) => prev.filter((w) => !dropped.has(w.key)));
        showToast(accessoryCopyRef.current.expired);
        return;
      }
      const next = augmentRigManifest(base, wearable);
      if (manifestRef.current?.contentHash === next.contentHash) return;
      const pack = findCharacterPack(base.packId);
      if (!pack) return;
      try {
        await renderer.loadRig(next, pack.render, controller.signal);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to rebuild rig with accessories:', err);
        const detail = err instanceof Error ? err.message : String(err);
        showToast(accessoryCopyRef.current.repoLoadFailed.replace('{msg}', detail));
        return;
      }
      if (
        controller.signal.aborted ||
        rendererRef.current !== renderer ||
        baseManifestRef.current !== base ||
        targetCharacterIdRef.current !== base.packId ||
        !isRendererManifestActive(renderer, next)
      ) {
        return;
      }
      const states: Record<string, { visible: boolean; opacity: number }> = {};
      const nextDefaults: Record<string, boolean> = {};
      const nextOpacities: Record<string, number> = {};
      for (const p of next.parts) {
        states[p.id] = partStatesRef.current[p.id] ?? { visible: p.visible, opacity: p.opacity };
        nextDefaults[p.id] = p.visible;
        nextOpacities[p.id] = p.opacity;
      }
      const nextEffectiveVis = computeEffectiveVisibility(
        states,
        activeExpressionRef.current,
        pack,
        nextDefaults
      );
      renderer.updatePartState(composePartStates(states, nextEffectiveVis, nextOpacities));
      applyAccessoryGeometry(renderer, base, wornAccessoriesRef.current);
      setManifest(next);
      setPartStates(states);
    })();
    return () => controller.abort();
  }, [computeEffectiveVisibility, rendererRef, shownCharacterId, showToast, targetCharacterId, wornStructureKey]);

  useEffect(() => {
    const base = baseManifestRef.current;
    if (base && rendererRef.current) applyAccessoryGeometry(rendererRef.current, base, wornAccessories);

    // Local try-on drafts are blob URLs: free each one as soon as nothing wears it any more.
    const live = new Set(wornAccessories.map((w) => w.src).filter((src) => src.startsWith('blob:')));
    for (const url of wornBlobUrlsRef.current) {
      if (!live.has(url)) URL.revokeObjectURL(url);
    }
    wornBlobUrlsRef.current = live;

    if (!isObsMode) {
      try {
        window.localStorage.setItem(WORN_STORAGE_KEY, serializeWorn(wornAccessories));
      } catch {
        /* storage blocked: accessories last for this visit only */
      }
    }
  }, [isObsMode, rendererRef, wornAccessories]);

  const loadGitHubPackageRepo = useCallback(
    async (
      rawSpec: string,
      opts?: { autoWear?: boolean; autoSelectCharacter?: boolean; signal?: AbortSignal; fromPanel?: boolean }
    ) => {
      if (opts?.signal?.aborted) return false;
      const canonicalSpec = parseGitHubRepoSpec(rawSpec)?.spec ?? rawSpec.trim();
      const load = packageRepoLoadsRef.current.begin(canonicalSpec, opts?.signal);
      if (load.isStale()) {
        load.finish();
        return false;
      }
      activePackageLoadsRef.current += 1;
      setLoadingPackage(true);
      setPackageError(null);
      try {
        const pkg = await fetchGitHubPackage(rawSpec, undefined, load.signal);
        if (load.isStale()) return false;

        // Probe accessory images BEFORE committing registry/cast/package/theme state so an abort
        // mid-probe never leaves the repository half-committed.
        const resolvedAccessories: WornAccessory[] = [];
        if (opts?.autoWear && pkg.accessories.length > 0) {
          for (const item of pkg.accessories.slice(0, MAX_WORN_ACCESSORIES)) {
            if (load.isStale()) return false;
            try {
              const { src: resolvedSrc, width, height } = await probeAccessoryImageWithFallback(item.src, {
                signal: load.signal,
              });
              if (load.isStale()) return false;
              resolvedAccessories.push({
                key: item.key,
                libraryId: null,
                name: resolveRepoAccessoryName(item, localeRef.current),
                anchor: item.anchor,
                placement: item.placement,
                src: resolvedSrc,
                width: Math.min(width, ACCESSORY_LIMITS.maxDimension),
                height: Math.min(height, ACCESSORY_LIMITS.maxDimension),
              });
            } catch {
              // Skip unreachable individual PNG
            }
          }
        }
        if (load.isStale()) return false;

        const { evicted, next: nextLoaded } = partitionEvictedPackages(
          loadedPackagesRef.current,
          pkg,
          PACKAGE_LIMITS.maxRepos
        );
        for (const old of evicted) {
          handleUnloadPackageRepoRef.current(old.repo.spec);
        }

        if (pkg.characters.length > 0) {
          registerRemoteCharacterPacks(pkg.characters);
          if (opts?.autoSelectCharacter) {
            const rawChar = initialQueryRef.current.rawCharParam;
            const matched =
              (rawChar && pkg.characters.find((c) => c.id === rawChar || c.id.endsWith(`:${rawChar}`))) ||
              (!rawChar ? pkg.characters[0] : null);
            if (matched) {
              setTargetCharacterId(matched.id);
            }
          }
          if (pendingCastRef.current && !opts?.fromPanel) {
            const hydrated = hydratePendingCastStep(
              pendingCastRef.current,
              stageCastRef.current,
              (rawId) => findCharacterPack(rawId)?.id
            );
            pendingCastRef.current = hydrated.nextPending;
            if (hydrated.changed) {
              const query = initialQueryRef.current;
              if (query.zoom !== null || query.panX !== null || query.panY !== null) {
                prevCastGuestCountRef.current = hydrated.cast.guests.length;
              }
              stageCastRef.current = hydrated.cast;
              setStageCast(hydrated.cast);
            } else if (!hydrated.nextPending && !isObsMode) {
              storeCast(stageCastRef.current);
            }
          }
        }
        loadedPackagesRef.current = nextLoaded;
        setLoadedPackages((prev) => partitionEvictedPackages(prev, pkg, PACKAGE_LIMITS.maxRepos).next);
        setActiveAccessoryRepo(pkg.repo.spec);
        if (pendingStageTheme.current && !opts?.fromPanel) {
          const theme = pkg.plugins.flatMap((plugin) => plugin.kind === 'declarative' ? plugin.themes : [])
            .find((candidate) => candidate.key === pendingStageTheme.current);
          if (theme) {
            setActiveStageTheme(theme);
            pendingStageTheme.current = null;
          }
        }
        if (resolvedAccessories.length > 0) {
          setWornAccessories((prev) => {
            let next = prev;
            for (const acc of resolvedAccessories) {
              next = wearAccessory(next, acc) ?? next;
            }
            return next;
          });
        }
        showToast(`${pkg.name} (${pkg.repo.spec})`);
        return true;
      } catch (err) {
        if (load.isStale()) return false;
        const valid = !!parseGitHubRepoSpec(rawSpec);
        if (opts?.fromPanel) {
          setPackageError({ spec: rawSpec, detail: valid ? String(err) : undefined });
        } else {
          showToast(valid ? messagesRef.current.repoFailed : messagesRef.current.repoInvalid);
        }
        return false;
      } finally {
        load.finish();
        activePackageLoadsRef.current = Math.max(0, activePackageLoadsRef.current - 1);
        if (activePackageLoadsRef.current === 0) {
          setLoadingPackage(false);
        }
      }
    },
    [initialQueryRef, isObsMode, packageRepoLoadsRef, pendingStageTheme, showToast]
  );
  const loadGitHubPackageRepoRef = useRef(loadGitHubPackageRepo);
  loadGitHubPackageRepoRef.current = loadGitHubPackageRepo;

  const handleUnloadPackageRepo = useCallback(
    (repoSpec: string) => {
      packageRepoLoadsRef.current.cancel(repoSpec);
      const pkg = loadedPackagesRef.current.find((item) => item.repo.spec === repoSpec);
      if (pkg?.accessories.length) {
        const keys = new Set(pkg.accessories.map((item) => item.key));
        setWornAccessories((prev) => prev.filter((item) => !keys.has(item.key)));
      }
      const prevPendingCast = pendingCastRef.current;
      const nextPendingCast = prunePendingCastRepo(prevPendingCast, repoSpec);
      pendingCastRef.current = nextPendingCast;
      const hasMatchingGuest = stageCastRef.current.guests.some((g) =>
        isRemoteCharacterFromRepo(g.characterId, repoSpec)
      );
      const nextCast = removeGuestsFromRepo(stageCastRef.current, repoSpec);
      stageCastRef.current = nextCast;
      setStageCast(nextCast);
      if (prevPendingCast && !nextPendingCast && !hasMatchingGuest && !isObsMode) {
        storeCast(nextCast);
      }
      loadedPackagesRef.current = loadedPackagesRef.current.filter((p) => p.repo.spec !== repoSpec);
      setLoadedPackages((prev) => prev.filter((p) => p.repo.spec !== repoSpec));
      setActiveAccessoryRepo((prev) => resolveAccessoryRepoAfterUnload(prev, repoSpec));
      clearStoredAccessoryRepoOnUnload(
        () => window.localStorage,
        ACCESSORY_REPO_STORAGE_KEY,
        repoSpec,
        (raw) => parseGitHubRepoSpec(raw)?.spec ?? null
      );
      clearRepoPluginStorage(() => window.localStorage, repoSpec);
      setActiveSandboxPlugins((prev) => {
        const kept: ActiveSandboxPluginInstance[] = [];
        for (const inst of prev) {
          if (inst.plugin.repoSpec === repoSpec) {
            sandboxParamOverridesRef.current.delete(inst.plugin.key);
          } else {
            kept.push(inst);
          }
        }
        return kept;
      });
      if (pendingConsentPluginRef.current?.repoSpec === repoSpec) {
        pendingConsentPluginRef.current = null;
      }
      setPendingConsentPlugin((prev) => (prev?.repoSpec === repoSpec ? null : prev));
      setActiveStageTheme((prev) => (prev?.repoSpec === repoSpec ? null : prev));
      if (activePluginMotionRef.current?.key.startsWith(`${repoSpec}:`)) {
        activePluginMotionRef.current = null;
        setActiveMotionKey(null);
      }
      setTargetCharacterId((prev) =>
        isRemoteCharacterFromRepo(prev, repoSpec) ? DEFAULT_CHARACTER_ID : prev
      );
      unregisterRemoteCharacterPacks(repoSpec);
    },
    [isObsMode, packageRepoLoadsRef]
  );
  handleUnloadPackageRepoRef.current = handleUnloadPackageRepo;

  // Auto-load GitHub packages from `?pkg=owner/repo` and legacy `?accessories=owner/repo` once on mount.
  // One-shot + localeRef ensures switching UI language never re-fetches repos, switches character, or resets accessories.
  useEffect(() => {
    return initialPackageAutoLoadRef.current.start(
      (spec, opts) => loadGitHubPackageRepoRef.current(spec, opts),
      ({ hadError }) => {
        const pending = pendingCastRef.current;
        if (!pending) return;
        pendingCastRef.current = null;
        if (
          !isObsMode &&
          shouldFlushCastStorageOnAutoLoadComplete(pending.source, hadError, pending.hydratedAny)
        ) {
          storeCast(stageCastRef.current);
        }
      }
    );
  }, [initialPackageAutoLoadRef, isObsMode]);

  // The OBS / stream window mirrors what the studio tab is wearing (localStorage fallback when WS mirror is offline).
  useEffect(() => {
    if (!isObsMode) return;
    const onStorage = (e: StorageEvent) => {
      if (obsStudioConnectedRef.current) return;
      if (e.key === WORN_STORAGE_KEY) setWornAccessories(parseWorn(e.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [isObsMode]);

  useEffect(() => {
    rendererRef.current?.updatePartState(effectivePartStates);
  }, [effectivePartStates]);

  // Mouse pointer look-at on desktop (touch devices drive cursorTarget directly from canvas touch handlers)
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      // While a feedback box is being drawn the model must hold still under it.
      if (regionFeedbackOpenRef.current) return;
      pointerClientRef.current = { x: e.clientX, y: e.clientY, active: true };
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -((e.clientY / window.innerHeight) * 2 - 1);
      cursorTargetRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      };
    };
    window.addEventListener('pointermove', onPointerMove);
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Optional showcase demo bridge (inert unless explicitly invoked)
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__studioDemo = {
      setMockTracking: (
        payload: {
          enabled: boolean;
          params?: Partial<ParamValues>;
          telemetry?: TrackingTelemetry;
          landmarks?: Array<{ x: number; y: number; z: number }>;
        } | null
      ) => {
        if (!payload || !payload.enabled) {
          mockTrackingRef.current = null;
          setMockTrackingActive(false);
          setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, fps: 0 }));
          return;
        }
        mockTrackingRef.current = {
          enabled: true,
          params: payload.params ?? {},
          telemetry: payload.telemetry ?? {
            active: true,
            fps: 30,
            faceDetected: true,
            confidence: 0.98,
            headYaw: 0,
            headPitch: 0,
            headRoll: 0,
            jawOpen: 0,
            eyeBlinkL: 0,
            eyeBlinkR: 0,
          },
          landmarks: payload.landmarks ?? [],
        };
        setMockTrackingActive(true);
        trackingModeRef.current = 'webcam';
        setTrackingMode('webcam');
        const nextMockCfg = mergeTrackingConfig(trackingConfigRef.current, {
          privacyMode: true,
          showLandmarks: true,
        });
        trackingConfigRef.current = nextMockCfg;
        setTrackingConfig(nextMockCfg);
      },
      // Clip-space offsets move the model. Positive panY moves it up.
      setRenderView: (zoom: number, panX?: number, panY?: number) => {
        setRenderOptions((p) => ({ ...p, ...sanitizeRenderView(p, zoom, panX, panY) }));
      },
      // Normalized coordinates in [-1, 1], with the origin at the center.
      setCursorTarget: (x: number, y: number) => {
        pointerClientRef.current.active = false;
        cursorTargetRef.current = normalizeCursorTarget(x, y);
      },
      getMusicStats: () => ({
        ...beatGrooveRef.current.getAnalysisStats(),
        detectedBpm: beatGrooveRef.current.getDetectedBpm(),
        paused: Boolean(bgmRef.current?.paused ?? true),
        ended: Boolean(bgmRef.current?.ended ?? false),
        currentTime: bgmRef.current?.currentTime ?? 0,
        duration: Number.isFinite(bgmRef.current?.duration ?? NaN) ? bgmRef.current!.duration : 0,
        angleY: liveParamsRef.current.ParamAngleY,
        angleZ: liveParamsRef.current.ParamAngleZ,
        bodyAngleX: liveParamsRef.current.ParamBodyAngleX,
      }),
    };
    return () => {
      delete win.__studioDemo;
    };
  }, []);

  const drawLandmarksOverlay = useCallback(
    (landmarks: Array<{ x: number; y: number; z: number }>, privacyMode: boolean) => {
      const cv = overlayCanvasRef.current;
      if (!cv) {
        overlayDrawStateRef.current.canvas = null;
        return;
      }
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      if (
        !shouldRedrawLandmarksOverlay(
          overlayDrawStateRef.current,
          cv,
          cv.width,
          cv.height,
          landmarks,
          privacyMode
        )
      ) {
        return;
      }
      ctx.clearRect(0, 0, cv.width, cv.height);
      if (!landmarks.length) return;

      const drawContour = (indices: number[], color: string, lineWidth: number, closed = false) => {
        ctx.beginPath();
        let started = false;
        for (const idx of indices) {
          const lm = landmarks[idx];
          if (!lm) continue;
          const x = lm.x * cv.width;
          const y = lm.y * cv.height;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (closed) ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      };

      if (privacyMode) {
        const faceOval = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
        const leftEye = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
        const rightEye = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382];
        const leftBrow = [70, 63, 105, 66, 107];
        const rightBrow = [300, 293, 334, 296, 336];
        const outerLip = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
        const noseBridge = [168, 6, 197, 195, 5, 4, 1];

        drawContour(faceOval, 'rgba(95, 211, 243, 0.45)', 1.2, true);
        drawContour(leftBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(rightBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(leftEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(rightEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(outerLip, 'rgba(95, 211, 243, 0.9)', 1.4, true);
        drawContour(noseBridge, 'rgba(95, 211, 243, 0.55)', 1.1, false);
      }

      ctx.fillStyle = privacyMode ? 'rgba(95, 211, 243, 0.5)' : 'rgba(95, 211, 243, 0.78)';
      const step = privacyMode ? 4 : 3;
      for (let i = 0; i < landmarks.length; i += step) {
        const lm = landmarks[i];
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 1.1 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#6EF24C';
      const keyIndices = [33, 133, 159, 145, 362, 263, 386, 374, 13, 14, 61, 291, 1, 468, 473];
      for (const idx of keyIndices) {
        const lm = landmarks[idx];
        if (!lm) continue;
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 2.4 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    []
  );

  // Main 60-120 FPS animation loop (zero per-frame React FPS state re-renders, zero working-object alloc)
  useMainStageRenderLoop({
    isObsMode,
    pipWindow,
    idleTelemetry: IDLE_TELEMETRY,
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
    obsMirrorEpochRef,
    obsLastSentControlRef,
    obsPauseRenderRef,
    obsSyncBackgroundTickerRef,
    drawLandmarksOverlay,
    syncDetectedBpm,
    syncSingingStatus,
    setActiveMotionKey,
    setTelemetry,
    onPipWindowClosed: () => handleRecallMiniStageRef.current(),
  });

  const clearCamera = useCallback(() => {
    cameraStartRef.current = null;
    attachedVideoRef.current = null;
    lastAttachTargetRef.current = null;
    trackerRef.current.stop();
    setWebcamRunning(false);
    setCameraStarting(false);
    restorePrivacyMode();
  }, [restorePrivacyMode, trackerRef]);

  const showCameraError = useCallback((err: unknown) => {
    const name = err instanceof Error ? err.name : '';
    const error = name === 'NotAllowedError' || name === 'SecurityError' ? t.cameraPermission
      : name === 'NotFoundError' || name === 'OverconstrainedError' ? t.cameraMissing
      : name === 'NotReadableError' || name === 'AbortError' ? t.cameraInterrupted
      : !navigator.mediaDevices?.getUserMedia ? t.cameraUnsupported : t.toastCameraFailed;
    clearCamera();
    if (!isObsMode && trackingModeRef.current === 'webcam') {
      trackingModeRef.current = 'cursor';
      setTrackingMode('cursor');
    }
    setTelemetry({ ...IDLE_TELEMETRY, error });
    if (isMobileRef.current ? mobileSheetRef.current !== 'tracking' : !document.querySelector('[data-camera-panel]')) {
      showToast(error);
    }
  }, [clearCamera, isObsMode, showToast, t]);

  useEffect(() => {
    const video = miniStageOpen ? (pipVideoRef.current ?? videoRef.current) : videoRef.current;
    const tracker = trackerRef.current;
    if (!video || (!tracker.isRunning() && !cameraStartRef.current)) return;
    let cancelled = false;
    lastAttachTargetRef.current = video;
    void tracker.attachVideo(video).then(
      () => {
        if (cancelled) return;
        const currentTarget = miniStageOpenRef.current
          ? (pipVideoRef.current ?? videoRef.current)
          : videoRef.current;
        if (currentTarget === video && tracker.isRunning()) {
          if (!hasLiveVideoTrack(video.srcObject)) {
            showCameraError(new DOMException('Camera disconnected', 'NotReadableError'));
            return;
          }
          attachedVideoRef.current = video;
        }
      },
      (err: unknown) => {
        if (cancelled) return;
        const currentTarget = miniStageOpenRef.current
          ? (pipVideoRef.current ?? videoRef.current)
          : videoRef.current;
        if (
          !shouldEscalateAttachError({
            matchesCurrentTarget: currentTarget === video,
            running: tracker.isRunning(),
            starting: Boolean(cameraStartRef.current),
            video,
          })
        ) {
          if (currentTarget === video && tracker.isRunning()) {
            attachedVideoRef.current = video;
          }
          return;
        }
        showCameraError(err);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [isMobile, miniStageOpen, holoCardOpen, showCameraError, trackerRef]);

  // Recover from streams killed or paused while the tab was backgrounded.
  useEffect(() => {
    if (isObsMode) return;
    const onVisibilityChange = () => {
      const video = miniStageOpenRef.current
        ? (pipVideoRef.current ?? videoRef.current)
        : videoRef.current;
      const state = inspectForegroundWebcamState({
        running: trackerRef.current.isRunning(),
        starting: Boolean(cameraStartRef.current),
        hidden: document.hidden,
        video,
        attached: Boolean(video && video === attachedVideoRef.current),
      });
      if (state === 'track-ended') {
        showCameraError(new DOMException('Camera disconnected', 'NotReadableError'));
      } else if (state === 'resume-video' && video) {
        Promise.resolve(video.play()).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [isObsMode, showCameraError, trackerRef]);

  // The render loop only paces drawing. The camera needs the cap too, or it stays at its own rate.
  // On phones, Unlimited keeps the camera at 30: detection is their heaviest load, and the tracker
  // fills in the motion between camera frames. Choosing 60 still asks for 60.
  // Only react to webcamFpsLimit changes here (explicit cap clicks also retry via applyTrackingConfigPatch),
  // so dragging unrelated tracking sliders never triggers repeated camera constraint retries.
  useEffect(() => {
    syncCaptureFpsLimit(trackingConfig.webcamFpsLimit);
  }, [trackingConfig.webcamFpsLimit, syncCaptureFpsLimit]);

  const startWebcam = useCallback(async () => {
    const video = miniStageOpenRef.current
      ? (pipVideoRef.current ?? videoRef.current)
      : videoRef.current;
    if (!video || cameraStartRef.current) return;
    const tracker = trackerRef.current;
    lastAttachTargetRef.current = video;
    const start = tracker.start(video, t.cameraUnsupported, () => {
      showCameraError(new DOMException('Camera disconnected', 'NotReadableError'));
    });
    cameraStartRef.current = start;
    setCameraStarting(true);
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      await start;
      if (cameraStartRef.current !== start || !tracker.isRunning()) return;
      const currentTarget = miniStageOpenRef.current
        ? (pipVideoRef.current ?? videoRef.current)
        : videoRef.current;
      const commit = resolveStartupWebcamCommit({
        startedVideo: video,
        currentTarget,
        previouslyAttached: attachedVideoRef.current,
        pendingAttachTarget: lastAttachTargetRef.current,
      });
      if (!commit.ok) {
        showCameraError(new DOMException('Camera disconnected', 'NotReadableError'));
        return;
      }
      attachedVideoRef.current = commit.attachedTarget;
      if (!isObsMode && trackingSourceRef.current !== 'webcam') {
        trackingSourceRef.current = 'webcam';
        setTrackingSource('webcam');
      }
      gyroStartSeqRef.current += 1;
      gyroTrackerRef.current.stop();
      setGyroActive(false);
      trackingModeRef.current = 'webcam';
      setWebcamRunning(true);
      setTrackingMode('webcam');
      setTelemetry({ ...IDLE_TELEMETRY, active: true });
      showToast(t.toastTrackingOn);
    } catch (err) {
      if (cameraStartRef.current === start) showCameraError(err);
    } finally {
      if (cameraStartRef.current === start) {
        cameraStartRef.current = null;
        setCameraStarting(false);
      }
    }
  }, [gyroTrackerRef, isObsMode, showCameraError, showToast, t.cameraUnsupported, t.toastTrackingOn, trackerRef]);

  const stopWebcam = useCallback((nextMode: TrackingMode = 'cursor') => {
    clearCamera();
    setTelemetry(IDLE_TELEMETRY);
    trackingModeRef.current = nextMode;
    setTrackingMode(nextMode);
    showToast(t.toastTrackingOff);
  }, [clearCamera, showToast, t.toastTrackingOff]);

  const handleToggleCamera = useCallback(() => {
    if (petOpenRef.current) {
      const nextStop = petStatusRef.current.webcamActive;
      petSocketRef.current?.send({
        type: 'tracking:command',
        action: nextStop ? 'stop-webcam' : 'start-webcam',
      });
      if (!nextStop) {
        setTrackingMode('webcam');
      } else {
        restorePrivacyMode();
        if (trackingModeRef.current === 'webcam') {
          setTrackingMode('cursor');
        }
      }
      return;
    }
    if (trackerRef.current.isRunning() || cameraStartRef.current) {
      stopWebcam();
    } else {
      void startWebcam();
    }
  }, [restorePrivacyMode, startWebcam, stopWebcam, trackerRef]);

  const retryCharacterLoad = useCallback(() => {
    if (rendererRef.current) setContextRestoreTick((n) => n + 1);
    else window.location.reload();
  }, []);

  const [transformFlashColor, setTransformFlashColor] = useState<string | null>(null);
  const transformTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (transformTimerRef.current !== null) {
        window.clearTimeout(transformTimerRef.current);
        transformTimerRef.current = null;
      }
    };
  }, []);

  const handleSelectCharacter = useCallback(
    (id: CharacterId) => {
      if (id === targetCharacterId) {
        if (loadError) retryCharacterLoad();
        return;
      }
      const nextPack = findCharacterPack(id);
      if (!nextPack) return;
      rigLoadControllerRef.current?.abort();
      rigLoadControllerRef.current = null;
      window.clearTimeout(toastTimerRef.current);
      setToast(null);
      // Selecting the visible pack cancels a pending or failed replacement in place.
      const resume = nextPack.id === shownCharacterId;
      resumeLoadedRig.current = resume ? nextPack.id : null;
      pendingSwitch.current = resume ? null : nextPack.id;
      if (!resume) {
        const resetFacialParams = {
          ...resolveExpressionPreset('default', activePackRef.current)?.params,
          ...resolveExpressionPreset('default', nextPack)?.params,
        };
        targetExprRef.current = null;
        Object.assign(manualParamsRef.current, resetFacialParams);
        liveParamStoreRef.current.patch(resetFacialParams);
        exprPartOverridesRef.current = {};
        setExprPartOverrides({});
        setActiveExpressionId('default');
        setActiveVowelId(null);
      }
      setTargetCharacterId(nextPack.id);
      setLoadError(null);
    },
    [targetCharacterId, shownCharacterId, loadError, manualParamsRef, liveParamStoreRef, retryCharacterLoad]
  );

  const [localCharacterPacks, setLocalCharacterPacks] = useState<readonly CharacterPack[]>(() =>
    getLocalCharacterPacks()
  );
  const [assemblerOpen, setAssemblerOpen] = useState(false);
  const assemblerReservedIds = useMemo(
    () => (assemblerOpen ? new Set(getAllCharacterPacks().map((p) => p.id)) : undefined),
    [assemblerOpen]
  );

  const commitImportedLocalPacks = useCallback(
    (packs: readonly CharacterPack[]) => {
      const deduped = deduplicateLocalCharacterPacks(packs);
      registerRemoteCharacterPacks(deduped);
      setLocalCharacterPacks(getLocalCharacterPacks());
      if (deduped.length > 0) {
        handleSelectCharacter(deduped[0].id);
        const names = deduped.map((p) => resolvePackCopy(p, localeRef.current).name).join(' / ');
        showToast(LOCAL_PACK_TOAST_COPY[localeRef.current].localPackLoadedToast(names));
      }
    },
    [handleSelectCharacter, showToast]
  );

  const handleImportLocalCharacterZip = useCallback(
    async (file: File) => {
      const reserved = new Set(getAllCharacterPacks().map((p) => p.id));
      const packs = await loadLocalCharacterZip(file, reserved);
      commitImportedLocalPacks(packs);
    },
    [commitImportedLocalPacks]
  );

  const handleImportLocalCharacterFolder = useCallback(
    async (files: FileList) => {
      const reserved = new Set(getAllCharacterPacks().map((p) => p.id));
      const packs = await loadLocalCharacterFolder(files, reserved);
      commitImportedLocalPacks(packs);
    },
    [commitImportedLocalPacks]
  );

  // Opt-in for self-hosted builds; with the flag unset this branch and its chunk are compiled out.
  useEffect(() => {
    const flag = import.meta.env.VITE_LOCAL_AVATARS;
    if (flag !== '1' && flag !== 'true') return;
    let cancelled = false;
    const controller = new AbortController();
    void import('./packages/localAvatarsFolder')
      .then(({ loadLocalAvatarPacks }) => {
        if (cancelled) return null;
        return loadLocalAvatarPacks({
          indexUrl: new URL('avatars/index.json', document.baseURI).href,
          reservedIds: new Set(getAllCharacterPacks().map((p) => p.id)),
          signal: controller.signal,
        });
      })
      .then((result) => {
        if (!result) return;
        const { packs, failures } = result;
        if (cancelled) {
          for (const pack of packs) pack.localSource?.revoke();
          return;
        }
        if (packs.length > 0) {
          const deduped = deduplicateLocalCharacterPacks(packs);
          registerRemoteCharacterPacks(deduped);
          setLocalCharacterPacks(getLocalCharacterPacks());
        }
        if (failures.length > 0) {
          console.warn('[avatars] some packs failed to load', failures);
          const names = failures.map((f) => f.folder).join(' / ');
          showToast(LOCAL_PACK_TOAST_COPY[localeRef.current].localAvatarsFailedToast(names));
        }
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        console.warn('[avatars] loader unavailable', err);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [showToast]);

  const handleUnloadLocalCharacterPack = useCallback(
    (packId: CharacterId) => {
      // Abort/dispose matching guest runtimes synchronously before revoking blob URLs.
      const matchingGuests = stageCastRef.current.guests.filter((g) => g.characterId === packId);
      for (const guest of matchingGuests) {
        const runtime = guestRuntimesRef.current.get(guest.key);
        if (runtime) {
          guestRuntimesRef.current.delete(guest.key);
          runtime.dispose();
        }
      }
      setStageCast((prev) => removeGuestsByCharacterId(prev, packId));
      if (targetCharacterIdRef.current === packId) {
        handleSelectCharacter(DEFAULT_CHARACTER_ID);
      }
      unregisterLocalCharacterPack(packId);
      setLocalCharacterPacks(getLocalCharacterPacks());
    },
    [handleSelectCharacter]
  );

  const handleTransformCharacter = useCallback(() => {
    const spec = activePackRef.current.transform;
    if (!spec) return;
    const targetPack = findCharacterPack(spec.target);
    if (!targetPack) return;
    if (transformTimerRef.current !== null) {
      window.clearTimeout(transformTimerRef.current);
    }
    setTransformFlashColor(spec.flashColor ?? spec.accent ?? '#F472B6');
    transformTimerRef.current = window.setTimeout(() => {
      handleSelectCharacter(targetPack.id);
      transformTimerRef.current = window.setTimeout(() => {
        setTransformFlashColor(null);
        transformTimerRef.current = null;
      }, 220);
    }, 140);
  }, [handleSelectCharacter]);

  const handleChangeRenderOptions = useCallback((patch: Partial<RenderOptions>) => {
    if (patch.backgroundStyle) {
      ++backgroundLoadRef.current;
      backgroundAbortRef.current?.abort();
      backgroundAbortRef.current = null;
      pendingStageTheme.current = null;
      setActiveStageTheme(null);
    }
    setRenderOptions((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleHead9Axis = useCallback(() => {
    setRenderOptions((prev) => ({ ...prev, head9AxisEnabled: !(prev.head9AxisEnabled ?? true) }));
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const handleChangeTrackingConfig = useCallback(
    (patch: Partial<FaceTrackingConfig>) => {
      if (
        shouldPromptBeforeDisablingPrivacy({
          currentPrivacyMode: trackingConfigRef.current.privacyMode,
          requestedPrivacyMode: patch.privacyMode,
          warnDismissed: readPrivacyWarnDismissed(),
        })
      ) {
        setPrivacyConfirmOpen(true);
        return;
      }
      applyTrackingConfigPatch(patch);
    },
    [applyTrackingConfigPatch]
  );

  const handleCancelPrivacyOff = useCallback(() => {
    setPrivacyConfirmOpen(false);
  }, []);

  const handleConfirmPrivacyOff = useCallback(
    (dontShowAgain: boolean) => {
      if (dontShowAgain) {
        writePrivacyWarnDismissed();
      }
      setPrivacyConfirmOpen(false);
      applyTrackingConfigPatch({ privacyMode: false });
    },
    [applyTrackingConfigPatch]
  );

  const applyPartVisibilityPatch = useCallback(
    (entries: Readonly<Record<string, boolean>>, fallbackVisible = true, opacity?: number) => {
      const activePreset = resolveExpressionPreset(activeExpressionRef.current, activePackRef.current);
      const { nextBase, nextOverrides, overridesChanged } = computePartVisibilityPatch({
        partStates: partStatesRef.current,
        entries,
        expressionVisibility: activePreset?.partVisibility,
        exprPartOverrides: exprPartOverridesRef.current,
        fallbackVisible,
      });
      if (opacity !== undefined) {
        for (const id of Object.keys(entries)) {
          nextBase[id] = { ...nextBase[id], opacity };
        }
      }
      if (overridesChanged) {
        exprPartOverridesRef.current = nextOverrides;
        setExprPartOverrides(nextOverrides);
      }
      setPartStates(nextBase);
      pushSharedControl({
        basePartVisibility: extractBaseVisibility(nextBase),
        exprPartOverrides: nextOverrides,
        partVisibility: computeEffectiveVisibility(
          nextBase,
          activeExpressionRef.current,
          activePackRef.current,
          rigDefaultsRef.current,
          nextOverrides
        ),
      });
    },
    [computeEffectiveVisibility, pushSharedControl]
  );

  const handleChangePartState = useCallback(
    (id: string, patch: { visible?: boolean; opacity?: number }) => {
      const part = manifestRef.current?.parts.find((p) => p.id === id);
      if (!part) return;
      pushHistory(getPartLabel(part), patch.opacity !== undefined ? 'part/' + id : undefined);
      if (typeof patch.visible === 'boolean') {
        applyPartVisibilityPatch({ [id]: patch.visible }, true, patch.opacity);
        return;
      }
      const nextPart = { ...(partStatesRef.current[id] ?? { visible: true, opacity: 1 }), ...patch };
      setPartStates({ ...partStatesRef.current, [id]: nextPart });
    },
    [applyPartVisibilityPatch, getPartLabel, pushHistory]
  );

  const handleTogglePartGroup = useCallback(
    (groupLabel: string, partIds: string[], visible: boolean) => {
      pushHistory(groupLabel);
      const entries: Record<string, boolean> = {};
      for (const id of partIds) entries[id] = visible;
      applyPartVisibilityPatch(entries, true);
      showToast(`${visible ? extras.toastGroupShown : extras.toastGroupHidden}: ${groupLabel}`, { canUndo: true });
    },
    [applyPartVisibilityPatch, extras.toastGroupHidden, extras.toastGroupShown, pushHistory, showToast]
  );

  const handleToggleProp = useCallback(
    (propId: string) => {
      const prop = activePack.props.find((p) => p.id === propId);
      const label = prop ? resolvePropLabel(prop, locale) : propId;
      const nextVisible = !effectivePartStatesRef.current[propId]?.visible;
      pushHistory(label);
      applyPartVisibilityPatch({ [propId]: nextVisible }, false);
      showToast(
        `${nextVisible ? extras.toastPropEnabled : extras.toastPropDisabled}: ${prop ? `${prop.icon} ` : ''}${label}`,
        { canUndo: true }
      );
    },
    [activePack.props, applyPartVisibilityPatch, extras.toastPropDisabled, extras.toastPropEnabled, locale, pushHistory, showToast]
  );

  const handleToggleAllProps = useCallback(
    (visible: boolean) => {
      if (activePack.props.length === 0) return;
      pushHistory(extras.propsTitle);
      const entries: Record<string, boolean> = {};
      for (const prop of activePack.props) entries[prop.id] = visible;
      applyPartVisibilityPatch(entries, false);
      showToast(visible ? extras.toastPropsAllOn : extras.toastPropsAllOff, { canUndo: true });
    },
    [activePack.props, applyPartVisibilityPatch, extras.propsTitle, extras.toastPropsAllOff, extras.toastPropsAllOn, pushHistory, showToast]
  );

  /** One tap takes every outfit accessory off; tapping again once all are off puts them back. */
  const handleToggleOutfitAccessories = useCallback(() => {
    if (outfitAccessoryIds.length === 0) return;
    const visible = countWornOutfitAccessories(outfitAccessoryIds, partStatesRef.current) === 0;
    pushHistory(extras.outfitAccessoriesTitle);
    const entries: Record<string, boolean> = {};
    for (const id of outfitAccessoryIds) entries[id] = visible;
    applyPartVisibilityPatch(entries, true);
    showToast(visible ? extras.toastOutfitAccessoriesOn : extras.toastOutfitAccessoriesOff, { canUndo: true });
  }, [
    applyPartVisibilityPatch,
    extras.outfitAccessoriesTitle,
    extras.toastOutfitAccessoriesOff,
    extras.toastOutfitAccessoriesOn,
    outfitAccessoryIds,
    pushHistory,
    showToast,
  ]);

  const handleResetParts = useCallback(() => {
    if (!manifest) return;
    pushHistory(extras.resetLayers);
    const resetMap: Record<string, { visible: boolean; opacity: number }> = {};
    for (const p of manifest.parts) {
      resetMap[p.id] = { visible: p.visible, opacity: p.opacity };
    }
    exprPartOverridesRef.current = {};
    setExprPartOverrides({});
    setPartStates(resetMap);
    pushSharedControl({
      basePartVisibility: extractBaseVisibility(resetMap),
      exprPartOverrides: {},
      partVisibility: computeEffectiveVisibility(
        resetMap,
        activeExpressionRef.current,
        activePackRef.current,
        rigDefaultsRef.current,
        {}
      ),
    });
    showToast(extras.toastLayersReset, { canUndo: true });
  }, [computeEffectiveVisibility, extras.resetLayers, extras.toastLayersReset, manifest, pushHistory, pushSharedControl, showToast]);

  const handleChangePhysics = useCallback((patch: Partial<PhysicsConfig>) => {
    const [key, value] = Object.entries(patch)[0];
    pushHistory(t.tabPhysics, typeof value === 'number' ? 'physics/' + key : undefined);
    setPhysicsConfig((prev) => ({ ...prev, ...patch }));
  }, [pushHistory, t.tabPhysics]);

  const handleResetPhysics = useCallback(() => {
    pushHistory(extras.resetPhysics);
    setPhysicsConfig({ ...DEFAULT_PHYSICS_CONFIG });
    resetStagePhysics();
    showToast(extras.toastPhysicsReset, { canUndo: true });
  }, [extras.resetPhysics, extras.toastPhysicsReset, physicsRef, pushHistory, showToast]);

  const handleChangeTrackingSource = useCallback(
    (src: TrackingSource) => {
      trackingSourceRef.current = src;
      setTrackingSource(src);
      try {
        window.localStorage.setItem(TRACKING_SOURCE_STORAGE_KEY, src);
      } catch {
        // ignore storage errors
      }
      const plan = planTrackingSourceSwitch({
        nextSource: src,
        webcamRunning: trackerRef.current.isRunning(),
        webcamStarting: Boolean(cameraStartRef.current),
        iphoneConnected: iphoneStatusRef.current.connected,
        petOpen: petOpenRef.current,
      });
      if (plan.stopWebcam) {
        clearCamera();
      } else if (src === 'iphone') {
        restorePrivacyMode();
      }
      if (plan.resetTelemetry) {
        setTelemetry(IDLE_TELEMETRY);
      }
    },
    [clearCamera, restorePrivacyMode, trackerRef]
  );

  const stopGyro = useCallback(
    (showNotice = false) => {
      gyroStartSeqRef.current += 1;
      const wasRunning = gyroTrackerRef.current.isRunning();
      gyroTrackerRef.current.stop();
      setGyroActive(false);
      if (showNotice && wasRunning) {
        showToast(t.toastGyroOff);
      }
    },
    [gyroTrackerRef, showToast, t.toastGyroOff]
  );
  stopGyroRef.current = stopGyro;

  const releaseLocalMediaForPet = useCallback(() => {
    if (trackerRef.current.isRunning() || cameraStartRef.current) {
      clearCamera();
    }
    stopGyro(false);
    audioStartId.current += 1;
    audioRef.current.stop();
    setAudioActive(false);
  }, [audioRef, clearCamera, stopGyro, trackerRef]);
  releaseLocalMediaForPetRef.current = releaseLocalMediaForPet;

  const handleChangeMode = useCallback(
    (mode: TrackingMode) => {
      if (petOpenRef.current) {
        const nextMode = mode === 'gyro' ? 'cursor' : mode;
        setTrackingMode(nextMode);
        if (nextMode === 'webcam' && !petStatusRef.current.webcamActive) {
          petSocketRef.current?.send({ type: 'tracking:command', action: 'start-webcam' });
        } else if (shouldRestorePrivacyOnModeChange(nextMode)) {
          if (petStatusRef.current.webcamActive) {
            petSocketRef.current?.send({ type: 'tracking:command', action: 'stop-webcam' });
          }
          restorePrivacyMode();
        }
        return;
      }

      if (mode === 'gyro') {
        if (trackingModeRef.current === 'gyro' && gyroTrackerRef.current.isRunning()) {
          gyroTrackerRef.current.calibrateNeutral();
          showToast(t.toastGyroCalibrated);
          return;
        }
        if (trackerRef.current.isRunning() || cameraStartRef.current) {
          clearCamera();
          setTelemetry(IDLE_TELEMETRY);
          trackingModeRef.current = 'cursor';
          setTrackingMode('cursor');
        } else {
          restorePrivacyMode();
        }
        const seq = ++gyroStartSeqRef.current;
        void gyroTrackerRef.current
          .start({
            onUnavailable: () => {
              if (gyroStartSeqRef.current !== seq) return;
              setGyroActive(false);
              if (trackingModeRef.current === 'gyro') {
                trackingModeRef.current = 'cursor';
                setTrackingMode('cursor');
              }
              showToast(t.toastGyroUnsupported);
            },
          })
          .then((res) => {
            if (gyroStartSeqRef.current !== seq) {
              return;
            }
            if (!res.ok) {
              if (res.reason === 'cancelled') return;
              setGyroActive(false);
              if (res.reason === 'insecure_context') {
                showToast(t.toastGyroHttpsRequired);
              } else if (res.reason === 'denied') {
                showToast(t.toastGyroDenied);
              } else {
                showToast(t.toastGyroUnsupported);
              }
              return;
            }
            if (
              shouldResetTelemetryOnModeChange({
                nextMode: 'gyro',
                petOpen: petOpenRef.current,
                webcamRunning: trackerRef.current.isRunning(),
                webcamStarting: Boolean(cameraStartRef.current),
                telemetryActive: telemetryActiveRef.current,
              })
            ) {
              setTelemetry(IDLE_TELEMETRY);
            }
            setGyroActive(true);
            trackingModeRef.current = 'gyro';
            setTrackingMode('gyro');
            showToast(t.toastGyroOn);
          });
        return;
      }

      stopGyro(false);

      if (shouldRestorePrivacyOnModeChange(mode) && (trackerRef.current.isRunning() || cameraStartRef.current)) {
        stopWebcam(mode);
        return;
      }
      if (shouldRestorePrivacyOnModeChange(mode)) {
        restorePrivacyMode();
      }
      if (
        shouldResetTelemetryOnModeChange({
          nextMode: mode,
          petOpen: petOpenRef.current,
          webcamRunning: trackerRef.current.isRunning(),
          webcamStarting: Boolean(cameraStartRef.current),
          telemetryActive: telemetryActiveRef.current,
        })
      ) {
        setTelemetry(IDLE_TELEMETRY);
      }
      trackingModeRef.current = mode;
      setTrackingMode(mode);
      const effectiveSource = resolveEffectiveTrackingSource({
        trackingSource: trackingSourceRef.current,
        isMobile: isMobileRef.current,
        isObsMode,
      });
      if (mode === 'webcam' && effectiveSource === 'webcam' && !trackerRef.current.isRunning()) {
        if (isMobileRef.current) {
          setMobileSheet('tracking');
        }
        void startWebcam();
      }
    },
    [
      clearCamera,
      gyroTrackerRef,
      isObsMode,
      restorePrivacyMode,
      showToast,
      startWebcam,
      stopGyro,
      stopWebcam,
      t.toastGyroCalibrated,
      t.toastGyroDenied,
      t.toastGyroHttpsRequired,
      t.toastGyroOn,
      t.toastGyroUnsupported,
      trackerRef,
    ]
  );

  const handleToggleCursorEyesOnly = useCallback(() => {
    if (trackingModeRef.current !== 'cursor') {
      handleChangeMode('cursor');
      setCursorEyesOnly(true);
      showToast(extras.toastEyesOnlyOn);
      return;
    }
    const next = !cursorEyesOnlyRef.current;
    setCursorEyesOnly(next);
    showToast(next ? extras.toastEyesOnlyOn : extras.toastEyesOnlyOff);
  }, [extras.toastEyesOnlyOff, extras.toastEyesOnlyOn, handleChangeMode, showToast]);

  const handleStartPrivacyTracking = useCallback(() => {
    handleChangeTrackingSource('webcam');
    applyTrackingConfigPatch({ privacyMode: true });
    handleChangeMode('webcam');
  }, [applyTrackingConfigPatch, handleChangeMode, handleChangeTrackingSource]);

  const handleSelectExpression = useCallback(
    (id: string) => {
      const pack = activePackRef.current;
      const preset = resolveExpressionPreset(id, pack);
      const label = preset
        ? formatExpressionLabel(preset, localeRef.current, t.exprNames)
        : (t.exprNames[id] ?? id);
      pushHistory(label);
      Object.assign(manualParamsRef.current, targetExprRef.current);
      exprPartOverridesRef.current = {};
      setExprPartOverrides({});
      setActiveExpressionId(id);
      setActiveVowelId(null);
      if (preset) {
        targetExprRef.current = { ...preset.params };
        if (petOpenRef.current) {
          for (const [k, v] of Object.entries(preset.params)) {
            if (typeof v === 'number') manualParamsRef.current[k as ParamId] = v;
          }
        }
      }
      const nextEffectiveVis = computeEffectiveVisibility(
        partStatesRef.current,
        id,
        pack,
        rigDefaultsRef.current,
        {}
      );
      pushSharedControl({
        expressionId: id,
        basePartVisibility: extractBaseVisibility(partStatesRef.current),
        exprPartOverrides: {},
        ...(Object.keys(nextEffectiveVis).length > 0 ? { partVisibility: nextEffectiveVis } : {}),
      });
    },
    [computeEffectiveVisibility, manualParamsRef, pushHistory, pushSharedControl, t.exprNames]
  );
  const handleSelectExpressionRef = useRef(handleSelectExpression);
  handleSelectExpressionRef.current = handleSelectExpression;

  // Auto-stop active browser SpeechRecognition when entering any mutually exclusive full-stage mode.
  useEffect(() => {
    if (holoCardOpen || sarCardOpen || petStatus.open) {
      window.dispatchEvent(new CustomEvent('studio:stop-voice-command'));
    }
  }, [holoCardOpen, petStatus.open, sarCardOpen]);

  useEffect(() => {
    const onKeywordText = (ev: Event) => {
      if (
        !canAcceptStageInteractiveCommand({
          isObsMode,
          holoCardOpen: holoCardOpenRef.current,
          sarCardOpen: sarCardOpenRef.current,
          petOpen: petOpenRef.current,
        })
      ) {
        return;
      }
      const text = (ev as CustomEvent<{ text?: string }>).detail?.text ?? '';
      if (!text.trim()) return;
      const pack = activePackRef.current;
      if (
        pack.transform &&
        matchesKeywordQuery(text, parseKeywordTokens(pack.transform.keywords))
      ) {
        handleTransformCharacter();
        return;
      }
      if (pack.expressions) {
        const hitExpr = pack.expressions.find((e) =>
          matchesKeywordQuery(text, parseKeywordTokens(e.keywords))
        );
        if (hitExpr) {
          handleSelectExpression(hitExpr.id);
          return;
        }
      }
      if (pack.props.length > 0) {
        const hitProp = pack.props.find((p) =>
          matchesKeywordQuery(text, parseKeywordTokens(p.keywords))
        );
        if (hitProp) {
          handleToggleProp(hitProp.id);
        }
      }
    };
    window.addEventListener('studio:keyword-text', onKeywordText);
    return () => window.removeEventListener('studio:keyword-text', onKeywordText);
  }, [handleSelectExpression, handleToggleProp, handleTransformCharacter, isObsMode]);

  const handleSelectVowel = useCallback((vowel: VowelPreset) => {
    pushHistory(t.vowels + ' · ' + (vowel.id === 'REST' ? t.vowelRest : vowel.id));
    setActiveVowelId(vowel.id);
    targetExprRef.current = { ...targetExprRef.current, ...vowel.params };
    if (petOpenRef.current) {
      for (const [k, v] of Object.entries(vowel.params)) {
        if (typeof v === 'number') manualParamsRef.current[k as ParamId] = v;
      }
    }
  }, [manualParamsRef, pushHistory, t.vowelRest, t.vowels]);

  const applyManualParams = useCallback((params: Partial<ParamValues>) => {
    const expression = targetExprRef.current;
    Object.assign(manualParamsRef.current, expression, params);
    targetExprRef.current = null;
    liveParamStoreRef.current.patch(expression ? { ...expression, ...params } : params);
    if (petOpenRef.current) {
      petSocketRef.current?.send({
        type: 'frame:params',
        frame: {
          source: 'manual',
          mouthOnly: false,
          params,
          ts: Date.now(),
        },
      });
    }
  }, [liveParamStoreRef, manualParamsRef]);

  const handleChangeHead = useCallback((angles: HeadAngles) => {
    const current = { ...manualParamsRef.current, ...targetExprRef.current };
    if (current.ParamAngleX === angles.ParamAngleX && current.ParamAngleY === angles.ParamAngleY) return;
    pushHistory(t.paramGroups.head);
    applyManualParams(angles);
  }, [applyManualParams, manualParamsRef, pushHistory, t.paramGroups.head]);

  const handleChangeParam = useCallback((id: ParamId, value: number) => {
    pushHistory(t.paramLabels[id] ?? id, 'param/' + id);
    if (id.startsWith('ParamMouth')) setActiveVowelId(null);
    applyManualParams({ [id]: value });
    if (
      (trackingModeRef.current === 'cursor' ||
        trackingModeRef.current === 'gyro' ||
        trackingModeRef.current === 'demo') &&
      (id.startsWith('ParamAngle') ||
        id.startsWith('ParamBody') ||
        id.startsWith('ParamEyeBall') ||
        id.startsWith('ParamArm'))
    ) {
      handleChangeMode('manual');
    }
  }, [applyManualParams, handleChangeMode, pushHistory, t.paramLabels]);

  const handleResetParamGroup = useCallback((groupId: ParamGroupId) => {
    pushHistory(t.reset);
    const defs = filterParamDefinitionsForCapabilities(groupId, capabilities);
    for (const def of defs) {
      manualParamsRef.current[def.id] = def.defaultValue;
    }
    if (targetExprRef.current) {
      const target = { ...targetExprRef.current };
      for (const def of defs) delete target[def.id];
      targetExprRef.current = Object.keys(target).length > 0 ? target : null;
    }
    if (groupId === 'physics') resetStagePhysics();
    const resetPatch: Partial<ParamValues> = {};
    for (const def of defs) resetPatch[def.id] = def.defaultValue;
    liveParamStoreRef.current.patch(resetPatch);
    showToast(t.toastParamsReset, { canUndo: true });
  }, [capabilities, liveParamStoreRef, manualParamsRef, pushHistory, resetStagePhysics, showToast, t.reset, t.toastParamsReset]);

  const handleResetParams = useCallback(() => {
    pushHistory(t.reset);
    const def = createDefaultParams();
    manualParamsRef.current = def;
    targetExprRef.current = null;
    resetStagePhysics();
    exprPartOverridesRef.current = {};
    setExprPartOverrides({});
    setActiveExpressionId('default');
    setActiveVowelId('REST');
    liveParamStoreRef.current.replace(def);
    if (petOpenRef.current) {
      petSocketRef.current?.send({
        type: 'state:sync',
        state: buildPetSyncState({
          activeExpressionId: 'default',
          exprPartOverrides: {},
          manualParams: def,
        }),
      });
    }
    showToast(t.toastParamsReset, { canUndo: true });
  }, [buildPetSyncState, liveParamStoreRef, manualParamsRef, physicsRef, pushHistory, showToast, t.reset, t.toastParamsReset]);

  const handleResetView = useCallback(() => {
    setRenderOptions((p) => ({
      ...p,
      ...homeView(stageCastRef.current.guests.length, baseManifestRef.current),
    }));
    if (trackingModeRef.current === 'gyro' && gyroTrackerRef.current.isRunning()) {
      gyroTrackerRef.current.calibrateNeutral();
      showToast(t.toastGyroCalibrated);
    }
  }, [gyroTrackerRef, showToast, t.toastGyroCalibrated]);

  const handleToggleAudioLipSync = useCallback(async () => {
    if (petOpenRef.current) {
      const nextStop = petStatusRef.current.audioActive;
      petSocketRef.current?.send({
        type: 'tracking:command',
        action: nextStop ? 'stop-audio' : 'start-audio',
      });
      return;
    }
    const id = ++audioStartId.current;
    if (audioActive || audioStarting) {
      audioRef.current.stop();
      setAudioStarting(false);
      setAudioActive(false);
      showToast(t.toastAudioOff);
      return;
    }
    setAudioStarting(true);
    const unavailable = () => {
      if (id !== audioStartId.current) return;
      setAudioActive(false);
      showToast(t.micRetry);
    };
    try {
      await audioRef.current.start(unavailable);
      if (id !== audioStartId.current || !audioRef.current.isRunning()) return;
      setAudioActive(true);
      showToast(t.toastAudioOn);
    } catch {
      unavailable();
    } finally {
      if (id === audioStartId.current) setAudioStarting(false);
    }
  }, [audioActive, audioStarting, audioRef, showToast, t.toastAudioOff, t.toastAudioOn, t.micRetry]);

  const handleCalibrate = useCallback(() => {
    if (petOpenRef.current) {
      // Telemetry is broadcast to every Studio. Only confirm our latest request.
      const calibrationId = crypto.getRandomValues(new Uint32Array(4)).join('-');
      petCalibrationRef.current = calibrationId;
      petSocketRef.current?.send({ type: 'tracking:command', action: 'calibrate', calibrationId });
      return;
    }
    const hasActiveTracker =
      trackerRef.current.isRunning() ||
      gyroTrackerRef.current.isRunning() ||
      iphoneTrackerRef.current.isReceiving() ||
      iphoneStatusRef.current.connected;
    if (!hasActiveTracker) {
      showToast(t.toastCalibrateUnavailable);
      return;
    }
    trackerRef.current.calibrateNeutral();
    gyroTrackerRef.current.calibrateNeutral();
    iphoneTrackerRef.current.calibrateNeutral();
    pushSharedControl({ calibrateSeq: Date.now() });
    showToast(t.toastCalibrated);
  }, [gyroTrackerRef, iphoneTrackerRef, pushSharedControl, showToast, t.toastCalibrateUnavailable, t.toastCalibrated, trackerRef]);

  const closeDesktopPet = useCallback(async (): Promise<boolean> => {
    if (!petStatusRef.current.open) return true;
    if (petBusyRef.current || !petStatusRef.current.available) return false;
    const closeSeq = ++petStatusSeqRef.current;
    petBusyRef.current = true;
    setPetBusy(true);
    try {
      const res = await requestClosePet();
      const { closed, nextStatus } = resolvePetCloseResult(res, petStatusRef.current);
      if (nextStatus && closeSeq === petStatusSeqRef.current) {
        petStatusRef.current = nextStatus;
        petOpenRef.current = nextStatus.open;
        setPetStatus(nextStatus);
      }
      if (closed) {
        setTelemetry(IDLE_TELEMETRY);
        restorePrivacyMode();
        showToast(t.toastPetClosed);
      } else {
        showToast(t.toastPetFailed);
      }
      return closed;
    } catch {
      showToast(t.toastPetFailed);
      return false;
    } finally {
      petBusyRef.current = false;
      setPetBusy(false);
    }
  }, [restorePrivacyMode, showToast, t.toastPetClosed, t.toastPetFailed]);

  const handleTogglePet = useCallback(async () => {
    if (petBusyRef.current || !petStatusRef.current.available) return;
    modeTransitionSeqRef.current++;
    if (petStatusRef.current.open) {
      await closeDesktopPet();
      return;
    }
    const openSeq = ++petStatusSeqRef.current;
    petBusyRef.current = true;
    setPetBusy(true);
    try {
      if (miniStageOpenRef.current || pipWindowRef.current) {
        handleRecallMiniStageRef.current();
      }
      const hadWebcam = trackerRef.current.isRunning() || Boolean(cameraStartRef.current);
      const hadAudio = audioActiveRef.current;
      releaseLocalMediaForPet();
      const initialState = buildPetSyncState({
        webcamEnabled: hadWebcam,
        audioLipSyncEnabled: hadAudio,
        ...(hadWebcam
          ? {
              trackingConfig: mergeTrackingConfig(
                trackingConfigRef.current,
                restorePrivacyModeConfig(trackingConfigRef.current)
              ),
            }
          : {}),
      });
      const res = await requestOpenPet(initialState);
      if (res.ok && res.status) {
        if (openSeq === petStatusSeqRef.current) {
          if (res.status.open) {
            if (miniStageOpenRef.current || pipWindowRef.current) {
              handleRecallMiniStageRef.current();
            }
            handleExitHoloCard();
            dismissStageOverlays();
          }
          petStatusRef.current = res.status;
          petOpenRef.current = res.status.open;
          setPetStatus(res.status);
          showToast(res.status.open ? t.toastPetOpened : t.toastPetFailed);
        }
      } else {
        if (hadWebcam) setTelemetry(IDLE_TELEMETRY);
        if (res.error?.includes('ELECTRON_NOT_INSTALLED')) {
          showToast(t.toastPetElectronMissing);
        } else {
          showToast(t.toastPetFailed);
        }
      }
    } finally {
      petBusyRef.current = false;
      setPetBusy(false);
    }
  }, [
    buildPetSyncState,
    closeDesktopPet,
    dismissStageOverlays,
    handleExitHoloCard,
    releaseLocalMediaForPet,
    showToast,
    t.toastPetElectronMissing,
    t.toastPetFailed,
    t.toastPetOpened,
    trackerRef,
  ]);

  const handlePetCommand = useCallback(async (action: PetCommandAction) => {
    if (!petStatusRef.current.available) return;
    const cmdSeq = petStatusSeqRef.current;
    try {
      const res = await requestPetCommand(action);
      if (res.status && cmdSeq === petStatusSeqRef.current) {
        petStatusRef.current = res.status;
        petOpenRef.current = res.status.open;
        setPetStatus(res.status);
      }
      if (!res.ok) {
        showToast(t.toastPetCommandFailed);
      }
    } catch {
      showToast(t.toastPetCommandFailed);
    }
  }, [showToast, t.toastPetCommandFailed]);

  const handleRecallMiniStage = useCallback(() => {
    if (miniStageCleanupRef.current) {
      miniStageCleanupRef.current();
    } else if (pipWindowRef.current) {
      closeMiniStageWindow(pipWindowRef.current);
      pipWindowRef.current = null;
      miniStageOpenRef.current = false;
      setPipWindow(null);
      showToast(t.toastMiniStageClosed);
    }
  }, [showToast, t.toastMiniStageClosed]);
  handleRecallMiniStageRef.current = handleRecallMiniStage;

  const handleToggleMiniStage = useCallback(async () => {
    if (miniStageBusyRef.current || petStatusRef.current.available) return;
    if (pipWindowRef.current) {
      handleRecallMiniStage();
      return;
    }
    if (!isDocumentPipSupported(window)) return;

    const openSeq = modeTransitionSeqRef.current;
    miniStageBusyRef.current = true;
    setMiniStageBusy(true);
    try {
      const win = await openMiniStageWindow({
        title: `${activeCopy.studioTitle} · ${t.miniStageMode}`,
        theme,
        lang: document.documentElement.lang,
      });

      if (
        unmountedRef.current ||
        modeTransitionSeqRef.current !== openSeq ||
        petOpenRef.current ||
        petStatusRef.current.available
      ) {
        closeMiniStageWindow(win);
        return;
      }

      let cleaned = false;
      const finalizeClose = (notify: boolean) => {
        if (cleaned) return;
        cleaned = true;
        win.removeEventListener('pagehide', onPageHide);
        if (miniStageCleanupRef.current === closeAndNotify) {
          miniStageCleanupRef.current = null;
        }
        if (pipWindowRef.current === win) {
          pipWindowRef.current = null;
          miniStageOpenRef.current = false;
        }
        setPipWindow((cur) => (cur === win ? null : cur));
        if (notify) {
          showToast(t.toastMiniStageClosed);
        }
      };
      const onPageHide = () => finalizeClose(true);
      const closeAndNotify = () => {
        closeMiniStageWindow(win);
        finalizeClose(true);
      };

      win.addEventListener('pagehide', onPageHide);
      miniStageCleanupRef.current = closeAndNotify;
      modeTransitionSeqRef.current++;
      handleExitHoloCard();
      regionFeedbackOpenRef.current = false;
      setRegionFeedbackOpen(false);
      pipWindowRef.current = win;
      miniStageOpenRef.current = !win.closed;
      setPipWindow(win);
      showToast(t.toastMiniStageOpened);
    } catch {
      if (!unmountedRef.current) {
        showToast(t.toastMiniStageFailed);
      }
    } finally {
      miniStageBusyRef.current = false;
      if (!unmountedRef.current) {
        setMiniStageBusy(false);
      }
    }
  }, [
    activeCopy.studioTitle,
    handleExitHoloCard,
    handleRecallMiniStage,
    showToast,
    t.miniStageMode,
    t.toastMiniStageClosed,
    t.toastMiniStageFailed,
    t.toastMiniStageOpened,
    theme,
  ]);

  const handleMiniStageLookAt = useCallback((nx: number, ny: number) => {
    pointerClientRef.current.active = false;
    cursorTargetRef.current = { x: nx, y: ny };
  }, []);

  const handleToggleIphoneConnect = useCallback(async () => {
    if (iphoneStatusRef.current.connected) {
      setIphoneConnecting(true);
      try {
        const st = await iphoneTrackerRef.current.disconnectPhone();
        setIphoneStatus(st);
        setTelemetry(IDLE_TELEMETRY);
        showToast(t.toastIphoneDisconnected);
      } catch {
        const fallback = iphoneTrackerRef.current.getStatus();
        setIphoneStatus({ ...fallback, connected: false, receiving: false, pps: 0 });
        setTelemetry(IDLE_TELEMETRY);
        showToast(t.toastIphoneDisconnected);
      } finally {
        setIphoneConnecting(false);
      }
      return;
    }

    const cleanIp = iphoneIpInput.trim();
    if (!cleanIp) {
      showToast(t.toastIphoneNeedIp);
      return;
    }
    try {
      window.localStorage.setItem(IPHONE_IP_STORAGE_KEY, cleanIp);
    } catch {
      // ignore storage errors
    }

    setIphoneConnecting(true);
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      clearCamera();
      const portNum = Number(iphonePortInput.trim()) || 21412;
      const st = await iphoneTrackerRef.current.connectPhone(cleanIp, portNum);
      setIphoneBridgeAvailable(true);
      setIphoneStatus(st);
      trackingSourceRef.current = 'iphone';
      setTrackingSource('iphone');
      trackingModeRef.current = 'webcam';
      setTrackingMode('webcam');
      const effectiveVis = computeEffectiveVisibility(
        partStatesRef.current,
        activeExpressionRef.current,
        activePackRef.current
      );
      pushSharedControl({
        characterId: activePackRef.current.id,
        expressionId: activeExpressionRef.current,
        partVisibility: effectiveVis,
        basePartVisibility: extractBaseVisibility(partStatesRef.current),
        exprPartOverrides: exprPartOverridesRef.current,
        trackingConfig: trackingConfigRef.current,
      });
      showToast(t.toastIphoneRequested);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      const msg =
        code === 'INVALID_IPV4'
          ? t.toastIphoneInvalidIp
          : code === 'BRIDGE_UNAVAILABLE'
            ? t.iphoneBridgeLocalOnly
            : code && code !== 'CONNECT_FAILED'
              ? code
              : t.toastIphoneConnectFailed;
      if (code === 'BRIDGE_UNAVAILABLE') {
        setIphoneBridgeAvailable(false);
      }
      setTelemetry({ ...IDLE_TELEMETRY, error: msg });
      showToast(msg);
    } finally {
      setIphoneConnecting(false);
    }
  }, [
    clearCamera,
    computeEffectiveVisibility,
    iphoneIpInput,
    iphonePortInput,
    iphoneTrackerRef,
    pushSharedControl,
    showToast,
    t.iphoneBridgeLocalOnly,
    t.toastIphoneConnectFailed,
    t.toastIphoneDisconnected,
    t.toastIphoneInvalidIp,
    t.toastIphoneNeedIp,
    t.toastIphoneRequested,
    activePack.id,
  ]);

  const copyStudioLink = useCallback(async (url: string, title: string, success: string, note?: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast(note ? success + ' · ' + note : success);
    } catch {
      setManualShare({ url, title, note });
    }
  }, [showToast]);

  const handleCopyShareUrl = useCallback(() => {
    const shareUrl = buildStudioShareUrl({
      baseHref: window.location.href,
      characterId: activePack.id,
      trackingMode,
      zoom: renderOptions.zoom,
      panX: renderOptions.panX,
      panY: renderOptions.panY,
      backgroundStyle: renderOptions.backgroundStyle,
      backgroundColorId: renderOptions.backgroundColorId,
      stageThemeKey: visibleStageTheme?.key,
      encodedCast: stageCast.guests.length > 0 ? encodeCast(stageCast) : null,
      loadedPackageSpecs: loadedPackages.map((p) => p.repo.spec),
      activeAccessoryRepo,
      holoCardOpen,
      holoCardSettings,
    });
    const importedCard = holoCardOpen && (holoCardSettings.subjectMode === 'imported' || holoCardSettings.bgPreset === 'custom');
    const localMedia = importedCard || renderOptions.backgroundStyle === 'image' || musicChoice === 'custom' || wornAccessories.length > 0;
    void copyStudioLink(shareUrl, t.shareLink, t.toastShareCopied, localMedia ? t.shareLocalNote : undefined);
  }, [
    activeAccessoryRepo,
    visibleStageTheme,
    holoCardOpen,
    holoCardSettings,
    loadedPackages,
    renderOptions.backgroundColorId,
    renderOptions.backgroundStyle,
    renderOptions.panX,
    renderOptions.panY,
    renderOptions.zoom,
    copyStudioLink,
    stageCast,
    t.shareLink,
    t.toastShareCopied,
    t.shareLocalNote,
    musicChoice,
    wornAccessories.length,
    activePack.id,
    trackingMode,
  ]);

  const handleToggleObsLockView = useCallback(() => {
    const next = !obsLockViewRef.current;
    obsLockViewRef.current = next;
    if (next) {
      const opts = renderOptionsRef.current;
      obsLockedViewRef.current = { zoom: opts.zoom, panX: opts.panX, panY: opts.panY };
      if (obsSocketRef.current?.isOpen() && obsIsPrimaryRef.current) {
        void pushObsSnapshotRef.current();
      }
    } else {
      obsLockedViewRef.current = null;
    }
    setObsLockView(next);
  }, []);

  const handleToggleObsPauseRender = useCallback(() => {
    const next = !obsPauseRenderRef.current;
    obsPauseRenderRef.current = next;
    setObsPauseRender(next);
  }, []);

  // Mirrors the main-loop policy: the stage is frozen only while an OBS source receives frames.
  const obsRenderPaused =
    obsPauseRender &&
    !isObsMode &&
    obsBridgeStatus.available &&
    obsBridgeStatus.obsCount > 0 &&
    obsBridgeStatus.isPrimary !== false &&
    !petStatus.open &&
    !sarCardOpen &&
    !miniStageOpen &&
    !holoCardOpen &&
    !mobileFeedback;

  const activeCharacterRepoSpec = activePack.remoteSource?.repoSpec;
  const handleCopyObsUrl = useCallback(() => {
    const obsUrl = buildObsTransparentUrl({
      origin: window.location.origin,
      pathname: window.location.pathname,
      characterId: activePack.id,
      characterPackageSpec: activeCharacterRepoSpec,
    });
    void copyStudioLink(obsUrl, t.copyObsUrl, t.toastObsUrlCopied);
  }, [copyStudioLink, t.copyObsUrl, t.toastObsUrlCopied, activePack.id, activeCharacterRepoSpec]);

  // A static build can be served on the same hostname as Vite dev or preview.
  const [bridges, setBridges] = useState<BridgeAvailability | null>(null);
  useEffect(() => discoverBridges(setBridges), []);

  // Probe & subscribe to the iPhone UDP -> SSE bridge advertised by Vite.
  useEffect(() => {
    if (bridges?.iphone === undefined) return;
    if (!bridges.iphone) {
      setIphoneBridgeAvailable(false);
      return;
    }
    let cancelled = false;
    let prevIphoneReceiving = false;
    const tracker = iphoneTrackerRef.current;

    async function initBridge() {
      const probed = await tracker.probeBridge();
      if (cancelled) return;
      if (!probed) {
        setIphoneBridgeAvailable(false);
        return;
      }
      setIphoneBridgeAvailable(true);
      setIphoneStatus(probed);
      if (probed.iphoneIp) {
        setIphoneIpInput((cur) => cur || probed.iphoneIp);
      }

      tracker.subscribe({
        onStatus: (st) => {
          setIphoneStatus(st);
          if (st.iphoneIp) {
            setIphoneIpInput((cur) => cur || st.iphoneIp);
          }
          const effectiveSource = resolveEffectiveTrackingSource({
            trackingSource: trackingSourceRef.current,
            isMobile: isMobileRef.current,
            isObsMode,
          });
          const autoMode = evaluateIphoneStatusAutoMode({
            isObsMode,
            petOpen: petOpenRef.current,
            effectiveSource,
            trackingMode: trackingModeRef.current,
            receiving: st.receiving,
            wasIphoneReceiving: prevIphoneReceiving,
          });
          prevIphoneReceiving = autoMode.nextIphoneReceiving;
          if (autoMode.shouldEnterWebcamMode) {
            stopGyroRef.current(false);
            trackingModeRef.current = 'webcam';
            setTrackingMode('webcam');
          }
          if (
            !st.connected &&
            !petOpenRef.current &&
            effectiveSource === 'iphone' &&
            !trackerRef.current.isRunning()
          ) {
            setTelemetry((prev) =>
              prev.error ? { ...IDLE_TELEMETRY, error: prev.error } : IDLE_TELEMETRY
            );
          }
        },
        onControl: (rawCtrl) => {
          const ctrl = rawCtrl as SharedStudioControl;
          syncedControlRef.current = ctrl;
          if (!isObsMode || obsStudioConnectedRef.current) return;
          const syncedPack = findCharacterPack(ctrl.characterId);
          const charChanged = Boolean(syncedPack && syncedPack.id !== targetCharacterIdRef.current);
          if (syncedPack) {
            setTargetCharacterId(syncedPack.id);
          }
          if (charChanged) {
            const resetFacialParams = {
              ...resolveExpressionPreset('default', activePackRef.current)?.params,
              ...resolveExpressionPreset('default', syncedPack)?.params,
            };
            targetExprRef.current = null;
            Object.assign(manualParamsRef.current, resetFacialParams);
            exprPartOverridesRef.current = {};
            setExprPartOverrides({});
          }
          if (ctrl.expressionId) {
            const exprChanged = ctrl.expressionId !== activeExpressionRef.current;
            setActiveExpressionId(ctrl.expressionId);
            setActiveVowelId(null);
            if (exprChanged && !ctrl.exprPartOverrides) {
              exprPartOverridesRef.current = {};
              setExprPartOverrides({});
            }
            const preset = resolveExpressionPreset(
              ctrl.expressionId,
              syncedPack ?? activePackRef.current
            );
            if (preset) {
              targetExprRef.current = { ...preset.params };
            }
          }
          if (ctrl.exprPartOverrides && typeof ctrl.exprPartOverrides === 'object') {
            const nextOverrides = { ...ctrl.exprPartOverrides };
            exprPartOverridesRef.current = nextOverrides;
            setExprPartOverrides(nextOverrides);
          }
          const baseVisPatch =
            ctrl.basePartVisibility && typeof ctrl.basePartVisibility === 'object'
              ? ctrl.basePartVisibility
              : ctrl.partVisibility && typeof ctrl.partVisibility === 'object'
                ? ctrl.partVisibility
                : null;
          if (baseVisPatch) {
            setPartStates((prev) => {
              const next = { ...prev };
              for (const [partId, visible] of Object.entries(baseVisPatch)) {
                next[partId] = { ...(next[partId] ?? { visible: true, opacity: 1 }), visible };
              }
              return next;
            });
          }
          if (ctrl.trackingConfig) {
            const nextCtrlCfg = mergeTrackingConfig(trackingConfigRef.current, ctrl.trackingConfig);
            trackingConfigRef.current = nextCtrlCfg;
            setTrackingConfig(nextCtrlCfg);
          }
          if (ctrl.calibrateSeq && ctrl.calibrateSeq > lastAppliedCalibrateSeqRef.current) {
            lastAppliedCalibrateSeqRef.current = ctrl.calibrateSeq;
            tracker.calibrateNeutral();
          }
        },
        onHotkey: (hk) => {
          const presets = listExpressionPresets(activePackRef.current);
          if (hk >= 1 && hk <= presets.length) {
            const preset = presets[hk - 1];
            if (preset) {
              if (!isObsMode) {
                handleSelectExpressionRef.current(preset.id);
              } else {
                exprPartOverridesRef.current = {};
                setExprPartOverrides({});
                setActiveExpressionId(preset.id);
                setActiveVowelId(null);
                targetExprRef.current = { ...preset.params };
              }
            }
          }
        },
      });
    }

    void initBridge();
    return () => {
      cancelled = true;
      tracker.unsubscribe();
    };
  }, [bridges?.iphone, iphoneTrackerRef, isObsMode, trackerRef]);

  const shownCharacterIdRef = useRef(shownCharacterId);
  shownCharacterIdRef.current = shownCharacterId;

  // Build & push full Studio snapshot to the local OBS mirror bridge
  const pushObsSnapshot = useCallback(async () => {
    if (isObsMode) return;
    const sock = obsSocketRef.current;
    if (!sock) return;
    const seq = ++obsStateSyncSeqRef.current;
    const resolvedAccessories = await prepareAccessoriesForObsSync(wornAccessoriesRef.current);
    if (seq !== obsStateSyncSeqRef.current) return;
    const opts = renderOptionsRef.current;
    const syncedView =
      obsLockViewRef.current && obsLockedViewRef.current
        ? obsLockedViewRef.current
        : {
            zoom: opts.zoom,
            panX: opts.panX,
            panY: opts.panY,
          };
    const charId = shownCharacterIdRef.current ?? targetCharacterIdRef.current;
    const partStatesReady = charId === shownCharacterIdRef.current;
    const snapshot: ObsStageSnapshot = {
      characterId: charId,
      packageRepos: loadedPackagesRef.current.map((p) => p.repo.spec),
      activeExpressionId: activeExpressionRef.current,
      ...(partStatesReady
        ? {
            partStates: partStatesRef.current,
            exprPartOverrides: exprPartOverridesRef.current,
          }
        : {}),
      physicsConfig: physicsConfigRef.current,
      trackingConfig: trackingConfigRef.current,
      stageCast: stageCastRef.current,
      wornAccessories: resolvedAccessories,
      head9AxisEnabled: opts.head9AxisEnabled ?? true,
      view: syncedView,
      updatedAt: Date.now(),
    };
    sock.sendState(snapshot);
  }, [isObsMode]);

  const pushObsSnapshotRef = useRef(pushObsSnapshot);
  pushObsSnapshotRef.current = pushObsSnapshot;

  // Apply synced Studio snapshot on the OBS browser source side
  const applyObsSnapshot = useCallback(
    async (state: ObsStageSnapshot) => {
      if (!isObsMode) return;
      const seq = ++obsStateApplySeqRef.current;

      if (Array.isArray(state.packageRepos) && state.packageRepos.length > 0) {
        for (const spec of state.packageRepos) {
          if (!spec || obsLoadedRemoteSpecsRef.current.has(spec)) continue;
          let pending = obsPackageLoadPromisesRef.current.get(spec);
          if (!pending) {
            pending = loadGitHubPackageRepo(spec, {
              autoWear: false,
              autoSelectCharacter: false,
            })
              .then((ok) => {
                if (ok) obsLoadedRemoteSpecsRef.current.add(spec);
                return ok;
              })
              .finally(() => {
                if (obsPackageLoadPromisesRef.current.get(spec) === pending) {
                  obsPackageLoadPromisesRef.current.delete(spec);
                }
              });
            obsPackageLoadPromisesRef.current.set(spec, pending);
          }
          await pending;
          if (seq !== obsStateApplySeqRef.current) return;
        }
      }

      const syncedPack = findCharacterPack(state.characterId);
      const characterChanged = Boolean(syncedPack && syncedPack.id !== targetCharacterIdRef.current);
      if (characterChanged) {
        obsRemoteFrameRef.current = null;
        obsLastFrameAtRef.current = 0;
        obsSyncedPartStatesRef.current = null;
        obsLastAppliedKeysRef.current.partStates = null;
        if (!state.exprPartOverrides) {
          exprPartOverridesRef.current = {};
          setExprPartOverrides({});
        }
      }
      if (syncedPack) {
        setTargetCharacterId(syncedPack.id);
      }
      if (state.activeExpressionId) {
        const exprChanged = state.activeExpressionId !== activeExpressionRef.current;
        setActiveExpressionId(state.activeExpressionId);
        if (exprChanged && !state.exprPartOverrides) {
          exprPartOverridesRef.current = {};
          setExprPartOverrides({});
        }
        const preset = resolveExpressionPreset(
          state.activeExpressionId,
          syncedPack ?? activePackRef.current
        );
        obsActivePresetParamsRef.current = preset ? { ...preset.params } : null;
        if (!obsWasMirroringRef.current && preset) {
          targetExprRef.current = { ...preset.params };
        }
      }
      if (state.exprPartOverrides && typeof state.exprPartOverrides === 'object') {
        const nextOverrides = { ...state.exprPartOverrides };
        exprPartOverridesRef.current = nextOverrides;
        setExprPartOverrides(nextOverrides);
      }
      if (state.partStates && typeof state.partStates === 'object') {
        const partsKey = JSON.stringify(state.partStates);
        if (partsKey !== obsLastAppliedKeysRef.current.partStates) {
          obsLastAppliedKeysRef.current.partStates = partsKey;
          obsSyncedPartStatesRef.current = state.partStates;
          setPartStates(state.partStates);
        }
      }
      if (state.physicsConfig && typeof state.physicsConfig === 'object') {
        const physicsKey = JSON.stringify(state.physicsConfig);
        if (physicsKey !== obsLastAppliedKeysRef.current.physics) {
          obsLastAppliedKeysRef.current.physics = physicsKey;
          setPhysicsConfig(state.physicsConfig);
        }
      }
      if (state.trackingConfig && typeof state.trackingConfig === 'object') {
        const mergedCfg = mergeTrackingConfig(trackingConfigRef.current, state.trackingConfig);
        const trackingKey = JSON.stringify(mergedCfg);
        if (trackingKey !== obsLastAppliedKeysRef.current.tracking) {
          obsLastAppliedKeysRef.current.tracking = trackingKey;
          trackingConfigRef.current = mergedCfg;
          setTrackingConfig(mergedCfg);
        }
      }
      if (state.stageCast && typeof state.stageCast === 'object') {
        pendingCastRef.current = null;
        const safeGuests = Array.isArray(state.stageCast.guests)
          ? state.stageCast.guests
              .filter((g) => Boolean(findCharacterPack(g.characterId)))
              .slice(0, MAX_GUESTS)
          : [];
        const nextCast = recoverIfUnlinked({
          main: state.stageCast.main ?? createSoloCast().main,
          guests: safeGuests,
        });
        const castKey = JSON.stringify(nextCast);
        if (castKey !== obsLastAppliedKeysRef.current.cast) {
          obsLastAppliedKeysRef.current.cast = castKey;
          setStageCast(nextCast);
        }
      }
      if (Array.isArray(state.wornAccessories)) {
        const accSig = state.wornAccessories
          .map(
            (w) =>
              `${w.key}|${w.anchor}|${w.placement?.x ?? 0}|${w.placement?.y ?? 0}|${w.placement?.size ?? 1}|${w.width}|${w.height}|${w.src.length}|${w.src.slice(0, 64)}|${w.src.slice(-32)}`
          )
          .join(';');
        if (accSig !== obsLastAppliedKeysRef.current.accessories) {
          const restored = await restoreAccessoriesFromObsSync(state.wornAccessories);
          if (seq !== obsStateApplySeqRef.current) return;
          obsLastAppliedKeysRef.current.accessories = accSig;
          setWornAccessories(restored);
        }
      }
      if (typeof state.head9AxisEnabled === 'boolean') {
        const nextHead9Axis = state.head9AxisEnabled;
        setRenderOptions((prev) =>
          prev.head9AxisEnabled === nextHead9Axis
            ? prev
            : { ...prev, head9AxisEnabled: nextHead9Axis }
        );
      }
      if (!initialQueryRef.current.obsLockView && state.view) {
        const nextZoom = clampZoom(state.view.zoom);
        const nextPanX = clampPan(state.view.panX, nextZoom);
        const nextPanY = clampPan(state.view.panY, nextZoom);
        setRenderOptions((prev) =>
          Math.abs(prev.zoom - nextZoom) < 1e-4 &&
          Math.abs(prev.panX - nextPanX) < 1e-4 &&
          Math.abs(prev.panY - nextPanY) < 1e-4
            ? prev
            : { ...prev, zoom: nextZoom, panX: nextPanX, panY: nextPanY }
        );
      }
    },
    [initialQueryRef, isObsMode, loadGitHubPackageRepo]
  );

  const applyObsSnapshotRef = useRef(applyObsSnapshot);
  applyObsSnapshotRef.current = applyObsSnapshot;

  // Probe & connect to the local Vite OBS live mirror WebSocket bridge (skipped silently on static hosts)
  useEffect(() => {
    if (bridges?.obs === undefined) return;
    const advertised = bridges.obs;
    let cancelled = false;
    let sock: ObsBridgeSocket | null = null;

    async function initObsBridge() {
      const status = advertised ? await probeObsBridge() : null;
      if (cancelled) return;
      if (!status) {
        setObsBridgeStatus(UNAVAILABLE_OBS_STATUS);
        setObsBridgeChecked(true);
        return;
      }
      setObsBridgeStatus(status);
      obsCountRef.current = status.obsCount;
      if (!isObsMode) {
        setObsBridgeChecked(true);
      }

      sock = new ObsBridgeSocket(
        isObsMode ? 'obs' : 'studio',
        (msg: ObsBridgeMessage) => {
          if (cancelled) return;
          if (!isObsMode) {
            if (msg.type === 'obs:status') {
              const prevCount = obsCountRef.current;
              const prevPrimary = obsIsPrimaryRef.current;
              const nextPrimary = msg.status.isPrimary !== false;
              obsCountRef.current = msg.status.obsCount;
              obsIsPrimaryRef.current = nextPrimary;
              setObsBridgeStatus(msg.status);
              if (nextPrimary && (msg.status.obsCount > prevCount || !prevPrimary)) {
                obsLastSentFinalRef.current = null;
                obsLastSentControlRef.current = null;
                void pushObsSnapshotRef.current();
              }
              obsSyncBackgroundTickerRef.current?.();
            }
            return;
          }

          if (msg.type === 'studio:connection') {
            const epochStep = resolveObsPrimaryEpochTransition({
              prevEpoch: lastObsPrimaryEpochRef.current,
              nextEpoch: msg.primaryEpoch,
            });
            if (epochStep.changed) {
              lastObsPrimaryEpochRef.current = epochStep.nextEpoch;
              obsRemoteFrameRef.current = null;
              obsLastFrameAtRef.current = 0;
              obsPhysicsResetSeqRef.current += 1;
              obsMirrorEpochRef.current += 1;
            }
            obsStudioConnectedRef.current = msg.connected;
            setObsStudioConnected(msg.connected);
            setObsBridgeChecked(true);
            if (!msg.connected) {
              obsRemoteFrameRef.current = null;
              obsLastFrameAtRef.current = 0;
            } else if (trackerRef.current.isRunning() || cameraStartRef.current) {
              clearCamera();
            }
          } else if (msg.type === 'state:sync') {
            const epochStep = resolveObsPrimaryEpochTransition({
              prevEpoch: lastObsPrimaryEpochRef.current,
              nextEpoch: msg.primaryEpoch,
            });
            if (epochStep.changed) {
              lastObsPrimaryEpochRef.current = epochStep.nextEpoch;
              obsRemoteFrameRef.current = null;
              obsLastFrameAtRef.current = 0;
              obsPhysicsResetSeqRef.current += 1;
              obsMirrorEpochRef.current += 1;
            } else if (msg.state.characterId !== targetCharacterIdRef.current) {
              obsRemoteFrameRef.current = null;
              obsLastFrameAtRef.current = 0;
            }
            void applyObsSnapshotRef.current(msg.state);
          } else if (msg.type === 'frame:params') {
            obsRemoteFrameRef.current = msg.frame;
            if (initialQueryRef.current.obsLocalPhysics) {
              bankMirrorImpulse(obsMirrorImpulseRef.current, msg.frame);
            }
            obsLastFrameAtRef.current = performance.now();
          }
        },
        (connected) => {
          if (cancelled) return;
          if (!isObsMode) {
            if (connected) {
              sock?.clearPendingState?.();
              obsLastSentFinalRef.current = null;
              obsLastSentControlRef.current = null;
              void pushObsSnapshotRef.current();
            } else {
              obsCountRef.current = 0;
              obsIsPrimaryRef.current = false;
              setObsBridgeStatus((prev) =>
                prev.available ? { ...prev, obsCount: 0, isPrimary: false } : prev
              );
              obsSyncBackgroundTickerRef.current?.();
            }
          } else if (!connected) {
            obsStudioConnectedRef.current = false;
            obsRemoteFrameRef.current = null;
            obsLastFrameAtRef.current = 0;
            lastObsPrimaryEpochRef.current = null;
            setObsStudioConnected(false);
            setObsBridgeChecked(true);
          }
        },
        { replayPendingOnReconnect: false }
      );
      obsSocketRef.current = sock;
    }

    void initObsBridge();
    return () => {
      cancelled = true;
      sock?.dispose();
      if (obsSocketRef.current === sock) {
        obsSocketRef.current = null;
      }
      obsCountRef.current = 0;
      obsIsPrimaryRef.current = false;
      obsStudioConnectedRef.current = false;
      obsSyncBackgroundTickerRef.current?.();
      if (isObsMode) {
        clearObsReceivedAccessoryCache();
      } else {
        clearObsSentAccessoryCache();
      }
    };
  }, [bridges?.obs, clearCamera, isObsMode, trackerRef]);

  // Push discrete Studio stage changes to the local OBS bridge cache/clients
  useEffect(() => {
    if (isObsMode || !obsBridgeStatus.available) return;
    void pushObsSnapshot();
  }, [
    activeExpressionId,
    exprPartOverrides,
    isObsMode,
    loadedPackages,
    obsBridgeStatus.available,
    partStates,
    physicsConfig,
    pushObsSnapshot,
    renderOptions.head9AxisEnabled,
    shownCharacterId,
    stageCast,
    targetCharacterId,
    trackingConfig,
    wornAccessories,
  ]);

  // Sync zoom/pan framing updates: 30Hz throttle while OBS is watching, 250ms trailing debounce when idle.
  // When `obsLockView` is enabled, live framing changes are held back so Studio inspection zoom never moves OBS.
  useEffect(() => {
    if (isObsMode || !obsBridgeStatus.available || obsLockView) return;
    if (obsCountRef.current === 0) {
      if (obsViewThrottleTimerRef.current !== null) {
        window.clearTimeout(obsViewThrottleTimerRef.current);
      }
      obsViewThrottleTimerRef.current = window.setTimeout(() => {
        obsViewThrottleTimerRef.current = null;
        obsLastViewPushAtRef.current = performance.now();
        void pushObsSnapshot();
      }, 250);
      return () => {
        if (obsViewThrottleTimerRef.current !== null) {
          window.clearTimeout(obsViewThrottleTimerRef.current);
          obsViewThrottleTimerRef.current = null;
        }
      };
    }
    const now = performance.now();
    const elapsed = now - obsLastViewPushAtRef.current;
    if (elapsed >= 33) {
      obsLastViewPushAtRef.current = now;
      void pushObsSnapshot();
      return;
    }
    if (obsViewThrottleTimerRef.current !== null) {
      window.clearTimeout(obsViewThrottleTimerRef.current);
    }
    obsViewThrottleTimerRef.current = window.setTimeout(() => {
      obsViewThrottleTimerRef.current = null;
      obsLastViewPushAtRef.current = performance.now();
      void pushObsSnapshot();
    }, 33 - elapsed);
    return () => {
      if (obsViewThrottleTimerRef.current !== null) {
        window.clearTimeout(obsViewThrottleTimerRef.current);
        obsViewThrottleTimerRef.current = null;
      }
    };
  }, [
    isObsMode,
    obsBridgeStatus.available,
    obsLockView,
    pushObsSnapshot,
    renderOptions.panX,
    renderOptions.panY,
    renderOptions.zoom,
  ]);

  // Local dev Agent Driver WebSocket bridge (Issue #54: AI Agent as Live2D Nakanohito).
  // When OBS is actively mirrored by Studio (or still probing the OBS bridge), let Studio be
  // the sole Agent Driver client so speech/audio never double-plays across both pages.
  const shouldConnectAgent = !isObsMode || (obsBridgeChecked && !obsStudioConnected);
  useEffect(() => {
    if (!shouldConnectAgent) return;
    const engine = new AgentDriverEngine({
      role: 'studio',
      getCanvas: () => canvasRef.current,
      getCapabilities: () => {
        const pack = activePackRef.current;
        const states = effectivePartStatesRef.current;
        return {
          role: 'studio',
          characterId: pack.id,
          availableCharacters: CHARACTER_PACKS.map((p) => p.id),
          expressions: listExpressionPresets(pack).map((e) => e.id),
          props: pack.props.map((prop) => ({
            id: prop.id,
            label: prop.label.en,
            labelZh: prop.label['zh-CN'],
            visible: Boolean(states[prop.id]?.visible),
          })),
          canRecord: typeof MediaRecorder !== 'undefined',
        };
      },
      onExpression: (expressionId) => {
        const preset = resolveExpressionPreset(expressionId, activePackRef.current);
        if (!preset) return;
        handleSelectExpressionRef.current(preset.id);
      },
      onProps: (propsPatch) => {
        applyPartVisibilityPatch(propsPatch, false);
      },
      onCharacter: (charId) => {
        const matched = findCharacterPack(charId);
        if (!matched) return;
        const resetFacialParams = {
          ...resolveExpressionPreset('default', activePackRef.current)?.params,
          ...resolveExpressionPreset('default', matched)?.params,
        };
        targetExprRef.current = null;
        Object.assign(manualParamsRef.current, resetFacialParams);
        liveParamStoreRef.current.patch(resetFacialParams);
        exprPartOverridesRef.current = {};
        setExprPartOverrides({});
        setActiveExpressionId('default');
        setActiveVowelId(null);
        setTargetCharacterId(matched.id);
        pushSharedControl({ characterId: matched.id, expressionId: 'default', exprPartOverrides: {} });
      },
    });

    agentDriverRef.current = engine;
    engine.setPaused(
      shouldPauseStudioAgentDriver({
        petOpen: petOpenRef.current,
        sarCardOpen: sarCardOpenRef.current,
        miniStageOpen: miniStageOpenRef.current,
        obsMirrorStreaming:
          obsCountRef.current > 0 &&
          obsIsPrimaryRef.current &&
          Boolean(obsSocketRef.current?.isOpen()),
      })
    );
    engine.connect();
    return () => {
      engine.dispose();
      if (agentDriverRef.current === engine) {
        agentDriverRef.current = null;
      }
    };
  }, [computeEffectiveVisibility, liveParamStoreRef, pushSharedControl, shouldConnectAgent]);

  useEffect(() => {
    const obsMirrorStreaming =
      !isObsMode &&
      obsBridgeStatus.available &&
      obsBridgeStatus.obsCount > 0 &&
      obsBridgeStatus.isPrimary !== false;
    agentDriverRef.current?.setPaused(
      shouldPauseStudioAgentDriver({
        petOpen: petStatus.open,
        sarCardOpen,
        miniStageOpen,
        obsMirrorStreaming,
      })
    );
  }, [
    isObsMode,
    miniStageOpen,
    obsBridgeStatus.available,
    obsBridgeStatus.isPrimary,
    obsBridgeStatus.obsCount,
    petStatus.open,
    sarCardOpen,
  ]);

  useEffect(() => {
    agentDriverRef.current?.notifyCapabilitiesChanged();
  }, [activePack.id, effectivePartStates]);

  const handleSnapshot = useCallback(() => {
    const dataUrl = rendererRef.current?.captureSnapshot();
    const mainCanvas = canvasRef.current;
    if (!dataUrl || !mainCanvas) return showToast(t.snapshotFailed);
    const filename = `${activePack.id}-live2d-${Date.now()}.png`;
    const download = (href: string) => {
      const a = document.createElement('a');
      a.href = href;
      a.download = filename;
      a.click();
      showToast(t.toastSnapshotSaved);
    };
    const backdropUrl = visibleStageTheme
      ? visibleStageTheme.backgroundImageUrl
      : renderOptions.backgroundStyle === 'image' ? renderOptions.backgroundImageUrl : null;
    const guests = stageCast.guests;
    const solid = visibleStageTheme
      ? visibleStageTheme.backgroundCss?.startsWith('#') ? visibleStageTheme.backgroundCss : undefined
      : renderOptions.backgroundStyle === 'md3'
      ? findMd3Backdrop(renderOptions.backgroundColorId)?.color
      : renderOptions.backgroundStyle === 'chroma' ? '#00b140' : undefined;
    if (!solid && !backdropUrl && guests.length === 0) {
      download(dataUrl);
      return;
    }
    // Every actor canvas covers the whole stage at the same pixel size, so they stack 1:1.
    const compose = (backdrop: HTMLImageElement | null) => {
      const out = document.createElement('canvas');
      out.width = mainCanvas.width;
      out.height = mainCanvas.height;
      const ctx = out.getContext('2d');
      if (!ctx) return showToast(t.snapshotFailed);
      if (solid) {
        ctx.fillStyle = solid;
        ctx.fillRect(0, 0, out.width, out.height);
      }
      if (backdrop && backdrop.width > 0 && backdrop.height > 0) {
        const scale = Math.max(out.width / backdrop.width, out.height / backdrop.height);
        const w = backdrop.width * scale;
        const h = backdrop.height * scale;
        ctx.drawImage(backdrop, (out.width - w) / 2, (out.height - h) / 2, w, h);
      }
      const drawGuests = (front: boolean) => {
        for (const guest of guests) {
          if (guest.front !== front) continue;
          const el = stageRef.current?.querySelector<HTMLCanvasElement>(
            `canvas[data-stage-guest="${guest.key}"]`
          );
          if (el && el.width > 0 && el.height > 0) ctx.drawImage(el, 0, 0, out.width, out.height);
        }
      };
      drawGuests(false);
      ctx.drawImage(mainCanvas, 0, 0);
      drawGuests(true);
      download(out.toDataURL('image/png'));
    };
    if (!backdropUrl) {
      compose(null);
      return;
    }
    const backdrop = new Image();
    backdrop.crossOrigin = 'anonymous';
    backdrop.onload = () => compose(backdrop);
    backdrop.onerror = () => showToast(t.snapshotFailed);
    backdrop.src = backdropUrl;
  }, [
    activePack.id,
    visibleStageTheme,
    renderOptions.backgroundImageUrl,
    renderOptions.backgroundStyle,
    showToast,
    stageCast.guests,
    renderOptions.backgroundColorId,
    t.snapshotFailed,
    t.toastSnapshotSaved,
  ]);

  const handleExportRigJson = useCallback(() => {
    if (!manifest) return;
    const payload = {
      ...manifest,
      parts: manifest.parts.map((part) => {
        const restoredSrc = resolvePartDownloadHref(part.src);
        return restoredSrc === part.src ? part : { ...part, src: restoredSrc };
      }),
      currentParams: liveParamsRef.current,
      physicsConfig,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activePack.id}-live2d-rig.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(t.toastExported);
  }, [activePack.id, liveParamsRef, manifest, physicsConfig, showToast, t.toastExported]);

  const lookFileRef = useRef<HTMLInputElement>(null);

  const handleExportLook = useCallback(() => {
    const json = serializePreset(captureHistorySnapshot('exported look'));
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activePack.id}-look-${Date.now()}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(t.toastLookExported);
  }, [activePack.id, captureHistorySnapshot, showToast, t.toastLookExported]);

  const handleImportLook = useCallback(() => {
    lookFileRef.current?.click();
  }, []);

  const handleLookFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      try {
        if (file.size > MAX_LOOK_BYTES) throw new Error('Oversized look');
        const rig = manifestRef.current;
        const look = parsePreset(await file.text());
        if (!rig || rig !== manifestRef.current) throw new Error('Rig not ready');
        const current = captureHistorySnapshot(t.importLook);
        const { preset, adapted } = fitLookToRig(look, current, PARAM_DEFINITIONS);
        pushHistory(t.importLook);
        applyHistorySnapshot({ ...preset, exprPartOverrides: {} });
        showToast(adapted ? t.lookAdapted : t.toastLookImported, { canUndo: true });
      } catch {
        showToast(t.toastImportFailed);
      }
    },
    [applyHistorySnapshot, captureHistorySnapshot, pushHistory, showToast, t.importLook, t.lookAdapted, t.toastLookImported, t.toastImportFailed]
  );

  const [cubismExportBusy, setCubismExportBusy] = useState(false);
  const [cubismExportResult, setCubismExportResult] = useState<CubismExportSummary | null>(null);
  const cubismExportBusyRef = useRef(false);

  const handleExportCubism = useCallback(async () => {
    if (!manifest || cubismExportBusyRef.current) return;
    const copy = CUBISM_EXPORT_COPY[locale];
    cubismExportBusyRef.current = true;
    setCubismExportBusy(true);
    showToast(copy.working);
    try {
      // Loaded on demand: the PSD / ZIP encoders are only needed for this action.
      const { exportCubismPackage } = await import('./export/cubismExport');
      const result = await exportCubismPackage({
        manifest,
        characterName: manifest.modelName,
        locale,
        packExpressions: activePackRef.current.expressions,
      });
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setCubismExportResult({
        prompt: result.prompt,
        layerCount: result.layerCount,
        expressionCount: result.expressionCount,
      });
    } catch (err) {
      console.error('[cubism-export]', err);
      showToast(`${copy.failed}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      cubismExportBusyRef.current = false;
      setCubismExportBusy(false);
    }
  }, [locale, manifest, showToast]);

  const handleCloseCubismExport = useCallback(() => setCubismExportResult(null), []);

  const handleToggleInspector = useCallback(() => {
    setInspectorOpen((v) => !v);
  }, []);
  const handleToggleChrome = useCallback(() => {
    setRegionFeedbackOpen(false);
    setToast(null);
    setChromeHidden((v) => !v);
  }, []);
  const handleToggleHoloCard = useCallback(() => {
    const plan = planHoloCardToggle({
      holoCardOpen: holoCardOpenRef.current,
      sarCardOpen: sarCardOpenRef.current,
      petOpen: petOpenRef.current,
      miniStageOpen: miniStageOpenRef.current,
    });
    if (plan.action === 'exit') {
      handleExitHoloCard();
      return;
    }

    if (plan.closePet && petBusyRef.current) {
      return;
    }

    const enterSeq = ++modeTransitionSeqRef.current;
    const commitEnter = () => {
      if (modeTransitionSeqRef.current !== enterSeq) return;
      if (!canCommitEnterHoloCard({ petOpen: petOpenRef.current, miniStageOpen: miniStageOpenRef.current })) {
        return;
      }
      if (sarCardOpenRef.current) {
        sarCardOpenRef.current = false;
        setSarCardOpen(false);
      }
      if (plan.dismissOverlays) {
        dismissStageOverlays();
      }
      holoCardOpenRef.current = true;
      setHoloCardOpen(true);
    };

    if (plan.closeMiniStage) {
      handleRecallMiniStage();
    }
    if (plan.closePet) {
      void closeDesktopPet().then((closed) => {
        if (closed) commitEnter();
      });
      return;
    }
    commitEnter();
  }, [closeDesktopPet, dismissStageOverlays, handleExitHoloCard, handleRecallMiniStage]);

  const handleToggleSarCard = useCallback(() => {
    modeTransitionSeqRef.current++;
    const plan = planSarCardTransition(
      { sarCardOpen: sarCardOpenRef.current, holoCardOpen: holoCardOpenRef.current },
      'toggle'
    );
    if (plan.action === 'close') {
      sarCardOpenRef.current = false;
      setSarCardOpen(false);
      return;
    }
    if (plan.exitHoloCard) handleExitHoloCard();
    if (plan.dismissOverlays) dismissStageOverlays();
    setSarCardItem(undefined);
    sarCardOpenRef.current = true;
    setSarCardOpen(true);
  }, [dismissStageOverlays, handleExitHoloCard]);

  const handleOpenSarCard = useCallback((itemId?: string) => {
    modeTransitionSeqRef.current++;
    const plan = planSarCardTransition(
      { sarCardOpen: sarCardOpenRef.current, holoCardOpen: holoCardOpenRef.current },
      'open'
    );
    if (plan.exitHoloCard) handleExitHoloCard();
    if (plan.dismissOverlays) dismissStageOverlays();
    setSarCardItem(itemId);
    sarCardOpenRef.current = true;
    setSarCardOpen(true);
  }, [dismissStageOverlays, handleExitHoloCard]);

  // SAR cards from packages loaded with ?pkg= (langcore.json `sarCards`); the card library inside the card page
  // shows them next to its own repos.
  const sarRemoteItems = useMemo(() => loadedPackages.flatMap((p) => p.sarCards ?? []), [loadedPackages]);
  const sarLinkPendingRef = useRef(initialQueryRef.current.sarCard);
  useEffect(() => {
    const slug = sarLinkPendingRef.current;
    if (!slug) return;
    const hit = sarRemoteItems.find((it) => it.source && itemSlug(it.source.file) === slug);
    if (!hit) return;
    sarLinkPendingRef.current = null;
    handleOpenSarCard(hit.id);
  }, [sarRemoteItems, handleOpenSarCard]);
  const handleCloseSarCard = useCallback(() => {
    sarCardOpenRef.current = false;
    setSarCardOpen(false);
  }, []);
  const handleChangeHoloCardSettings = useCallback((patch: Partial<HoloCardSettings>) => {
    setHoloCardSettings((prev) => ({ ...prev, ...patch }));
  }, []);
  const backgroundFileRef = useRef<HTMLInputElement>(null);
  const backgroundObjectUrlRef = useRef<string | null>(null);

  const handlePickBackground = useCallback(() => {
    backgroundFileRef.current?.click();
  }, []);

  const handleBackgroundFile = useCallback(async (file: File | undefined) => {
    if (!file) return;
    const id = ++backgroundLoadRef.current;
    backgroundAbortRef.current?.abort();
    const controller = new AbortController();
    backgroundAbortRef.current = controller;
    const url = URL.createObjectURL(file);
    const valid = await validateMedia(url, 'image', undefined, controller.signal);
    if (backgroundAbortRef.current === controller) {
      backgroundAbortRef.current = null;
    }
    if (id !== backgroundLoadRef.current || !valid) {
      URL.revokeObjectURL(url);
      if (id === backgroundLoadRef.current) showToast(t.invalidBackground);
      return;
    }
    if (backgroundObjectUrlRef.current) URL.revokeObjectURL(backgroundObjectUrlRef.current);
    backgroundObjectUrlRef.current = url;
    pendingStageTheme.current = null;
    setActiveStageTheme(null);
    setRenderOptions((prev) => ({ ...prev, backgroundStyle: 'image', backgroundImageUrl: url }));
  }, [pendingStageTheme, showToast, t.invalidBackground]);

  useEffect(() => () => {
    ++backgroundLoadRef.current;
    backgroundAbortRef.current?.abort();
    backgroundAbortRef.current = null;
    if (backgroundObjectUrlRef.current) URL.revokeObjectURL(backgroundObjectUrlRef.current);
  }, []);

  // The background that was showing before the MD3 colour took over; "restore" goes back to it.
  const backgroundBeforeMd3Ref = useRef<RenderOptions['backgroundStyle']>('studio');

  const handleSelectMd3Background = useCallback((id: string) => {
    ++backgroundLoadRef.current;
    backgroundAbortRef.current?.abort();
    backgroundAbortRef.current = null;
    pendingStageTheme.current = null;
    const current = renderOptionsRef.current;
    if (current.backgroundStyle !== 'md3') backgroundBeforeMd3Ref.current = current.backgroundStyle;
    setRenderOptions((prev) => ({
      ...prev,
      backgroundStyle: 'md3',
      backgroundColorId: id,
    }));
  }, []);

  const handleRestoreBackground = useCallback(() => {
    ++backgroundLoadRef.current;
    backgroundAbortRef.current?.abort();
    backgroundAbortRef.current = null;
    setRenderOptions((prev) => {
      if (prev.backgroundStyle !== 'md3') return prev;
      const before = backgroundBeforeMd3Ref.current;
      return {
        ...prev,
        backgroundStyle: before === 'image' && !prev.backgroundImageUrl ? 'studio' : before,
      };
    });
  }, []);

  const handleOpenEditor = useCallback((tab: InspectorTab, parameter?: ParamDefinition) => {
    setChromeHidden(false);
    setCastPanelOpen(false);
    setAccessoryPanelOpen(false);
    setRegionFeedbackOpen(false);
    if (isMobileRef.current) setMobileSheet(tab);
    else {
      setInspectorOpen(true);
      setInspectorTab(tab);
    }
    setParameterTarget(parameter ?? null);
  }, []);

  useEffect(() => {
    if (!parameterTarget) return;
    const frame = requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-parameter="${parameterTarget.id}"]`);
      // Only scroll the editor. Scrolling the full ancestor chain moves the iOS stage as well.
      const editor = row?.closest<HTMLElement>('.studio-scroll');
      if (row && editor) {
        const item = row.getBoundingClientRect();
        const panel = editor.getBoundingClientRect();
        editor.scrollTop += item.top - panel.top + (item.height - panel.height) / 2;
      }
      (row?.querySelector<HTMLInputElement>('input:enabled') ?? row)?.focus({ preventScroll: true });
      setParameterTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [parameterTarget]);

  const handleOpenCommandPalette = useCallback(() => setCommandPaletteOpen(true), []);
  const handleCloseCommandPalette = useCallback(() => setCommandPaletteOpen(false), []);
  const handleOpenShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const handleCloseShortcuts = useCallback(() => setShortcutsOpen(false), []);
  const handleReplayTour = useCallback(() => {
    modeTransitionSeqRef.current++;
    dismissStageOverlays();
    handleExitHoloCard();
    sarCardOpenRef.current = false;
    setSarCardOpen(false);
    setChromeHidden(false);
    setTourOpen(true);
  }, [dismissStageOverlays, handleExitHoloCard]);
  const handleCloseTour = useCallback((markDone: boolean) => {
    setTourOpen(false);
    if (!markDone) return;
    try {
      window.localStorage.setItem(TOUR_DONE_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const onWheel = (e: WheelEvent) => {
      const onAnnotation = e.target instanceof Element && e.target.closest('[data-feedback-canvas]');
      if (e.target !== canvasRef.current && (!onAnnotation || isMobileRef.current)) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      const [fx, fy] = clientToClip(canvasRef.current ?? stage, e.clientX, e.clientY);
      setRenderOptions((prev) => zoomViewAt(prev, prev.zoom * factor, fx, fy));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, []);

  // Desktop drag pan (guarded strictly to canvas clicks so HUD buttons inside <main> never start drags)
  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.target !== canvasRef.current) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: renderOptions.panX,
      panY: renderOptions.panY,
    };
  };

  const handleStageMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = ((e.clientX - dragStartRef.current.x) / window.innerWidth) * 2;
    const dy = -((e.clientY - dragStartRef.current.y) / window.innerHeight) * 2;
    setRenderOptions((prev) => ({
      ...prev,
      panX: clampPan(dragStartRef.current.panX + dx, prev.zoom),
      panY: clampPan(dragStartRef.current.panY + dy, prev.zoom),
    }));
  };

  const handleStageMouseUp = () => {
    isDraggingRef.current = false;
  };

  const handleStageDoubleClick = (e: React.MouseEvent) => {
    if (e.target !== canvasRef.current) return;
    handleResetView();
  };

  // Mobile native multi-touch gestures: 1-finger follow/pan, 2-finger pinch-zoom & pan, double-tap reset
  const handleStageTouchStart = (e: React.TouchEvent) => {
    if (e.target !== canvasRef.current) return;
    const g = touchGestureRef.current;
    if (e.touches.length === 1) {
      const touch = e.touches[0];
      const now = Date.now();
      if (now - g.lastTapTime < 280 && Math.hypot(touch.clientX - g.startX, touch.clientY - g.startY) < 24) {
        handleResetView();
        g.lastTapTime = 0;
        g.mode = 'none';
        return;
      }
      g.lastTapTime = now;
      g.mode = 'single';
      g.startX = touch.clientX;
      g.startY = touch.clientY;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;

      if (trackingModeRef.current === 'cursor') {
        pointerClientRef.current = { x: touch.clientX, y: touch.clientY, active: true };
        const nx = (touch.clientX / window.innerWidth) * 2 - 1;
        const ny = -((touch.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      }
    } else if (e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      g.lastTapTime = 0;
      g.mode = 'pinch';
      g.startDist = Math.max(10, dist);
      g.startZoom = renderOptionsRef.current.zoom;
      g.startX = (t0.clientX + t1.clientX) * 0.5;
      g.startY = (t0.clientY + t1.clientY) * 0.5;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (g.mode === 'single' && e.touches.length === 1) {
      const touch = e.touches[0];
      if (Math.hypot(touch.clientX - g.startX, touch.clientY - g.startY) > 12) g.lastTapTime = 0;
      if (trackingModeRef.current === 'cursor') {
        pointerClientRef.current = { x: touch.clientX, y: touch.clientY, active: true };
        const nx = (touch.clientX / window.innerWidth) * 2 - 1;
        const ny = -((touch.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      } else {
        const dx = ((touch.clientX - g.startX) / (canvasRef.current?.clientWidth || window.innerWidth)) * 2;
        const dy = -((touch.clientY - g.startY) / window.innerHeight) * 2;
        setRenderOptions((prev) => ({
          ...prev,
          panX: clampPan(g.startPanX + dx, prev.zoom),
          panY: clampPan(g.startPanY + dy, prev.zoom),
        }));
      }
    } else if (g.mode === 'pinch' && e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const midX = (t0.clientX + t1.clientX) * 0.5;
      const midY = (t0.clientY + t1.clientY) * 0.5;
      const nextZoom = clampZoom(g.startZoom * (dist / g.startDist));
      const k = nextZoom / g.startZoom;
      // Keep the model point that was under the fingers at gesture start under their midpoint now.
      const [sx, sy] = clientToClip(canvasRef.current, g.startX, g.startY);
      const [mx, my] = clientToClip(canvasRef.current, midX, midY);
      setRenderOptions((prev) => ({
        ...prev,
        zoom: nextZoom,
        panX: clampPan(mx - (sx - g.startPanX) * k, nextZoom),
        panY: clampPan(my - (sy - g.startPanY) * k, nextZoom),
      }));
    }
  };

  const handleStageTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      touchGestureRef.current.mode = 'none';
    }
  };

  const stageCopy = STAGE_COPY[locale];
  const handleChangeCast = useCallback((updater: (prev: StageCast) => StageCast) => {
    pendingCastRef.current = null;
    setStageCast(updater);
  }, []);
  const handleToggleCastPanel = useCallback(() => {
    setMobileSheet(null);
    setAccessoryPanelOpen(false);
    setCastPanelOpen((v) => !v);
  }, []);
  const handleCloseCastPanel = useCallback(() => setCastPanelOpen(false), []);
  const handleToggleAccessoryPanel = useCallback(() => {
    setMobileSheet(null);
    setCastPanelOpen(false);
    setAccessoryPanelOpen((v) => !v);
  }, []);
  const handleCloseAccessoryPanel = useCallback(() => setAccessoryPanelOpen(false), []);
  const handleGuestLoadError = useCallback((key: string, id: CharacterId) => {
    const pack = findCharacterPack(id);
    const name = pack ? resolvePackCopy(pack, locale).name : id;
    showToast(stageCopy.guestLoadFailed.replace('{msg}', name));
    setGuestFailures((prev) => new Set([...prev, key]));
  }, [locale, showToast, stageCopy.guestLoadFailed]);
  const handleRetryGuest = useCallback((key: string) => {
    setGuestFailures((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setGuestRetries((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  }, []);
  // Overlays that map screen points onto the main model (region feedback) need the main
  // actor's own view, not the stage-level zoom / pan.
  const mainActorView = useMemo<RenderOptions>(
    () =>
      stageCast.guests.length === 0
        ? renderOptions
        : applyActorView(renderOptions, stageCast.main, { ...renderOptions }),
    [renderOptions, stageCast.guests.length, stageCast.main]
  );

  const customBackgroundUrl =
    renderOptions.backgroundStyle === 'image' ? renderOptions.backgroundImageUrl : null;
  const md3Backdrop =
    renderOptions.backgroundStyle === 'md3'
      ? findMd3Backdrop(renderOptions.backgroundColorId)
      : null;

  const stageBgClass = isObsMode
    ? ''
    : activeStageTheme
      ? ''
      : renderOptions.backgroundStyle === 'transparent'
        ? 'checker-backdrop'
        : renderOptions.backgroundStyle === 'studio'
          ? 'studio-stage-grid'
          : '';

  const stageBgStyle: React.CSSProperties = isObsMode
    ? { background: 'transparent' }
    : md3Backdrop ? { background: md3Backdrop.color }
    : activeStageTheme?.backgroundImageUrl
      ? {
          backgroundColor: '#10141c',
          backgroundImage: `url("${activeStageTheme.backgroundImageUrl}")`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }
      : activeStageTheme?.backgroundCss
        ? { background: activeStageTheme.backgroundCss }
        : customBackgroundUrl
          ? {
              backgroundColor: '#10141c',
              backgroundImage: `url("${customBackgroundUrl}")`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              backgroundRepeat: 'no-repeat',
            }
          : renderOptions.backgroundStyle === 'dark'
            ? { background: 'radial-gradient(circle at 50% 40%, #17223a 0%, #090d16 100%)' }
            : renderOptions.backgroundStyle === 'chroma'
              ? { background: '#00b140' }
              : {};

  const miniStageAvailable = shouldShowMiniStageButton({
    petBridgeAvailable: petStatus.available,
    petBridgeChecked,
    isMobile,
    pipSupported,
  });

  const miniStageCustomBackground = useMemo(
    () =>
      buildMiniStageCustomBackground({
        backgroundStyle: renderOptions.backgroundStyle,
        backgroundImageUrl: renderOptions.backgroundImageUrl,
        md3Color: md3Backdrop?.color,
        stageThemeImageUrl: activeStageTheme?.backgroundImageUrl,
        stageThemeCss: activeStageTheme?.backgroundCss,
      }),
    [
      activeStageTheme?.backgroundCss,
      activeStageTheme?.backgroundImageUrl,
      md3Backdrop?.color,
      renderOptions.backgroundImageUrl,
      renderOptions.backgroundStyle,
    ]
  );

  // Auto-start webcam face tracking in OBS mode only when explicitly requested via
  // ?obs=1&mode=webcam&source=webcam AND no Studio tab is actively mirroring to OBS.
  useEffect(() => {
    if (
      isObsMode &&
      obsBridgeChecked &&
      !obsStudioConnected &&
      initialQueryRef.current.explicitWebcam
    ) {
      void startWebcam();
    }
  }, [initialQueryRef, isObsMode, obsBridgeChecked, obsStudioConnected, startWebcam]);

  // Non-modal side panels leave the canvas usable, but yield to other tools.
  useEffect(() => {
    if (!castPanelOpen && !accessoryPanelOpen) return;
    const dismiss = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || e.target.closest(
        '[data-stage-cast-panel], [data-extension-hub], [data-stage-cast-toggle], [data-accessory-library-toggle], dialog, [aria-modal="true"], canvas, .studio-toast'
      )) return;
      setCastPanelOpen(false);
      setAccessoryPanelOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [accessoryPanelOpen, castPanelOpen]);

  // Global keyboard-first studio shortcuts
  useEffect(() => {
    if (isObsMode || sarCardOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (privacyConfirmOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setPrivacyConfirmOpen(false);
        }
        return;
      }
      if (mobileFeedback) return;
      if (shortcutsOpen && e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(false);
        return;
      }
      if (e.key === 'Escape' && (commandPaletteOpen || shortcutsOpen)) {
        setCommandPaletteOpen(false);
        setShortcutsOpen(false);
        return;
      }
      if (!commandPaletteOpen && !shortcutsOpen && document.querySelector('dialog[open], [aria-modal="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (holoCardOpenRef.current) return;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setChromeHidden(false);
        setCommandPaletteOpen((v) => !v);
        return;
      }
      if (commandPaletteOpen || shortcutsOpen) return;
      if (e.key === 'Escape') {
        if (chromeHidden) {
          setChromeHidden(false);
        } else if (castPanelOpen || accessoryPanelOpen) {
          const trigger = castPanelOpen ? '[data-stage-cast-toggle]' : '[data-accessory-library-toggle]';
          setCastPanelOpen(false);
          setAccessoryPanelOpen(false);
          document.querySelector<HTMLElement>(trigger + ', .studio-more')?.focus({ preventScroll: true });
        } else if (mobileSheet) {
          setMobileSheet(null);
        }
        return;
      }
      if (e.target instanceof Element && e.target.closest('textarea, input:not([type=range]), select, [contenteditable=true]')) return;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod || e.altKey) return;
      if (e.key === ' ' && e.target instanceof Element && e.target.closest('button, [role="button"], a, summary, input')) return;

      const lower = e.key.toLowerCase();
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (lower === 'm' && CHARACTER_PACKS.length > 1) {
        e.preventDefault();
        handleSelectCharacter(getNextCharacterId(targetCharacterId));
      } else if (lower === 'r' && !e.repeat) {
        e.preventDefault();
        handleResetParams();
      } else if (lower === 'w') {
        e.preventDefault();
        setRenderOptions((p) => ({ ...p, showMeshWireframe: !p.showMeshWireframe }));
      } else if (lower === 'e') {
        e.preventDefault();
        handleToggleCursorEyesOnly();
      } else if (lower === 'd') {
        e.preventDefault();
        handleToggleTheme();
      } else if (lower === 'i') {
        e.preventDefault();
        if (isMobileRef.current) setMobileSheet((sheet) => sheet === 'params' ? null : 'params');
        else handleToggleInspector();
      } else if (lower === 'h') {
        e.preventDefault();
        handleToggleChrome();
      } else if (lower === 'a' && outfitAccessoryIds.length > 0) {
        e.preventDefault();
        handleToggleOutfitAccessories();
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetView();
      } else if (e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) handleChangeMode(trackingModeRef.current === 'demo' ? 'cursor' : 'demo');
      } else {
        const idx = parseInt(e.key, 10);
        const presets = listExpressionPresets(activePackRef.current);
        if (idx >= 1 && idx <= Math.min(9, presets.length)) {
          handleSelectExpression(presets[idx - 1].id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    commandPaletteOpen,
    chromeHidden,
    mobileFeedback,
    castPanelOpen,
    accessoryPanelOpen,
    mobileSheet,
    handleChangeMode,
    handleRedo,
    handleResetParams,
    handleResetView,
    handleSelectCharacter,
    handleSelectExpression,
    handleToggleChrome,
    handleToggleCursorEyesOnly,
    handleToggleInspector,
    handleToggleOutfitAccessories,
    handleToggleTheme,
    handleUndo,
    isObsMode,
    outfitAccessoryIds.length,
    privacyConfirmOpen,
    sarCardOpen,
    shortcutsOpen,
    targetCharacterId,
  ]);

  const desktopChromeOff = chromeHidden || (holoCardOpen && holoCardSettings.immersive);
  const mobileChromeOff = chromeHidden || mobileFeedback;
  const canGiveFeedback = !miniStageOpen && !petStatus.open && !holoCardOpen;
  const handleSourceOpen = useCallback(() => setSourceOpen(true), []);
  const handleTogglePetClick = useCallback(() => {
    void handleTogglePet();
  }, [handleTogglePet]);
  const handleToggleMiniStageClick = useCallback(() => {
    void handleToggleMiniStage();
  }, [handleToggleMiniStage]);
  const handleFeedbackAction = useMemo(
    () => (canGiveFeedback ? (regionFeedbackOpen ? closeRegionFeedback : openFeedback) : undefined),
    [canGiveFeedback, closeRegionFeedback, openFeedback, regionFeedbackOpen]
  );
  const quickActions = useMemo(
    () => (
      <StudioQuickActions
        onSource={handleSourceOpen}
        onSearch={handleOpenCommandPalette}
        onOpenGroup={handleOpenGroup}
        onFeedback={handleFeedbackAction}
        feedbackLabel={REGION_FEEDBACK_BUTTON_LABEL[locale]}
        feedbackOpen={regionFeedbackOpen}
        feedbackCount={regionFeedbackCount}
      />
    ),
    [
      handleFeedbackAction,
      handleOpenCommandPalette,
      handleOpenGroup,
      handleSourceOpen,
      locale,
      regionFeedbackCount,
      regionFeedbackOpen,
    ]
  );
  const runningSandboxKeys = useMemo(
    () => new Set(activeSandboxPlugins.map((i) => i.plugin.key)),
    [activeSandboxPlugins]
  );
  return (
    <div
      className={
        safariBleed.active
          ? 'relative w-full select-none'
          : 'fixed inset-0 overflow-hidden select-none'
      }
      style={safariBleed.active ? { height: safariBleed.bandH } : undefined}
    >
      {/* Preserve the camera stream while the card editor replaces the tracking panel. */}
      {(isObsMode || holoCardOpen) && (
        <video
          ref={videoRef}
          playsInline
          autoPlay
          muted
          className="fixed w-px h-px opacity-0 pointer-events-none"
        />
      )}

      {/* Desktop Chrome (>= 1024px) */}
      {!isObsMode && !isMobile && (
        <div inert={desktopChromeOff} aria-hidden={desktopChromeOff} className={desktopChromeOff ? 'chrome-off' : 'contents'}>
        <>
          <TopToolbar
            quickActions={quickActions}
            activeCharacterId={activePack.id}
            onSelectCharacter={handleSelectCharacter}
            characterLoading={isSwitchingCharacter}
            onOpenTools={handleOpenTools}
            backgroundStyle={renderOptions.backgroundStyle}
            stageThemeLabel={stageThemeLabel}
            hasCustomBackground={Boolean(renderOptions.backgroundImageUrl)}
            md3Backdrop={md3Backdrop}
            onSelectMd3Background={handleSelectMd3Background}
            onRestoreBackground={handleRestoreBackground}
            castOpen={castPanelOpen}
            castCount={stageCast.guests.length + 1}
            onToggleCast={handleToggleCastPanel}
            accessoryOpen={accessoryPanelOpen}
            accessoryCount={wornAccessories.length}
            onToggleAccessories={handleToggleAccessoryPanel}
            onUploadBackground={handlePickBackground}
            onChangeRenderOptions={handleChangeRenderOptions}
            musicChoice={musicChoice}
            hasCustomMusic={Boolean(customMusicUrl)}
            onChangeMusic={handleChangeMusic}
            onUploadMusic={handlePickMusic}
            onSnapshot={handleSnapshot}
            onCopyShareUrl={handleCopyShareUrl}
            holoCardOpen={holoCardOpen}
            onToggleHoloCard={handleToggleHoloCard}
            sarCardOpen={sarCardOpen}
            onToggleSarCard={handleToggleSarCard}
            petBridgeAvailable={petStatus.available}
            petOpen={petStatus.open}
            petBusy={petBusy}
            onTogglePet={handleTogglePetClick}
            miniStageAvailable={miniStageAvailable}
            miniStageOpen={miniStageOpen}
            miniStageBusy={miniStageBusy}
            onToggleMiniStage={handleToggleMiniStageClick}
          />

          {!holoCardOpen && (
            <>
              <TrackingDock
                activeExpressionId={activeExpressionId}
                onSelectExpression={handleSelectExpression}
                extraExpressions={activePack.expressions}
                transformSpec={
                  activePack.transform && findCharacterPack(activePack.transform.target)
                    ? activePack.transform
                    : undefined
                }
                onTransform={handleTransformCharacter}
                activeVowelId={activeVowelId}
                onSelectVowel={handleSelectVowel}
                characterProps={activePack.props}
                partStates={effectivePartStates}
                onToggleProp={handleToggleProp}
                onToggleAllProps={handleToggleAllProps}
                outfitAccessoryIds={outfitAccessoryIds}
                onToggleOutfitAccessories={handleToggleOutfitAccessories}
                trackingConfig={trackingConfig}
                onChangeTrackingConfig={handleChangeTrackingConfig}
                telemetry={telemetry}
                webcamActive={webcamActive}
                cameraStarting={cameraStarting}
                onToggleCamera={handleToggleCamera}
                onCalibrate={handleCalibrate}
                onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
                audioActive={petStatus.open ? petStatus.audioActive : audioActive}
                audioStarting={audioStarting}
                videoRef={videoRef}
                overlayCanvasRef={overlayCanvasRef}
                trackingSource={trackingSource}
                onChangeTrackingSource={handleChangeTrackingSource}
                iphoneBridgeAvailable={iphoneBridgeAvailable}
                iphoneStatus={iphoneStatus}
                iphoneIpInput={iphoneIpInput}
                onChangeIphoneIpInput={setIphoneIpInput}
                iphonePortInput={iphonePortInput}
                onChangeIphonePortInput={setIphonePortInput}
                iphoneConnecting={iphoneConnecting}
                onToggleIphoneConnect={() => void handleToggleIphoneConnect()}
                onCopyObsUrl={handleCopyObsUrl}
                obsBridgeStatus={obsBridgeStatus}
                obsLockView={obsLockView}
                onToggleObsLockView={handleToggleObsLockView}
                obsPauseRender={obsPauseRender}
                onToggleObsPauseRender={handleToggleObsPauseRender}
              />

              <InspectorPanel
                revealGroup={parameterTarget?.group}
                open={inspectorOpen}
                onToggleOpen={handleToggleInspector}
                tab={inspectorTab}
                onChangeTab={setInspectorTab}
                capabilities={capabilities}
                head9AxisEnabled={renderOptions.head9AxisEnabled ?? true}
                onToggleHead9Axis={handleToggleHead9Axis}
                paramStore={liveParamStoreRef.current}
                paramsActive={!desktopChromeOff}
                onChangeParam={handleChangeParam}
                onChangeHead={trackingMode === 'manual' ? handleChangeHead : undefined}
                onResetParamGroup={handleResetParamGroup}
                manifest={manifest}
                partStates={effectivePartStates}
                onChangePartState={handleChangePartState}
                onTogglePartGroup={handleTogglePartGroup}
                onResetParts={handleResetParts}
                physicsConfig={physicsConfig}
                onChangePhysics={handleChangePhysics}
                onResetPhysics={handleResetPhysics}
                onExportRigJson={handleExportRigJson}
                onExportCubism={handleExportCubism}
                cubismExportBusy={cubismExportBusy}
              />

              <WorkshopShelf placement="desktop" />
            </>
          )}
        </>
        </div>
      )}

      {/* Mobile & Compact Tablet Chrome (< 1024px) */}
      {!isObsMode && isMobile && !holoCardOpen && (
        <div inert={mobileChromeOff} aria-hidden={mobileChromeOff} className={mobileChromeOff ? 'chrome-off' : 'contents'}>
        <MobileStudioChrome
          quickActions={quickActions}
          revealGroup={parameterTarget?.group}
          activeCharacterId={activePack.id}
          onSelectCharacter={handleSelectCharacter}
          characterLoading={isSwitchingCharacter}
          capabilities={capabilities}
          head9AxisEnabled={renderOptions.head9AxisEnabled ?? true}
          onToggleHead9Axis={handleToggleHead9Axis}
          characterProps={activePack.props}
          onToggleProp={handleToggleProp}
          onToggleAllProps={handleToggleAllProps}
          outfitAccessoryIds={outfitAccessoryIds}
          onToggleOutfitAccessories={handleToggleOutfitAccessories}
          auxiliaryOpen={castPanelOpen || accessoryPanelOpen}
          activeSheet={mobileSheet}
          onChangeSheet={setMobileSheet}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          cursorEyesOnly={cursorEyesOnly}
          onToggleCursorEyesOnly={handleToggleCursorEyesOnly}
          gyroActive={gyroActive}
          onResetView={handleResetView}
          onOpenTools={handleOpenTools}
          holoCardOpen={holoCardOpen}
          onToggleHoloCard={handleToggleHoloCard}
          sarCardOpen={sarCardOpen}
          onToggleSarCard={handleToggleSarCard}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          extraExpressions={activePack.expressions}
          transformSpec={
            activePack.transform && findCharacterPack(activePack.transform.target)
              ? activePack.transform
              : undefined
          }
          onTransform={handleTransformCharacter}
          activeVowelId={activeVowelId}
          onSelectVowel={handleSelectVowel}
          trackingConfig={trackingConfig}
          onChangeTrackingConfig={handleChangeTrackingConfig}
          telemetry={telemetry}
          webcamActive={webcamActive}
          cameraStarting={cameraStarting}
          onToggleCamera={handleToggleCamera}
          onCalibrate={handleCalibrate}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={petStatus.open ? petStatus.audioActive : audioActive}
          audioStarting={audioStarting}
          videoRef={videoRef}
          overlayCanvasRef={overlayCanvasRef}
          paramStore={liveParamStoreRef.current}
          paramsActive={!mobileChromeOff}
          onChangeParam={handleChangeParam}
          onChangeHead={trackingMode === 'manual' ? handleChangeHead : undefined}
          onResetParams={handleResetParams}
          onResetParts={handleResetParts}
          onTogglePartGroup={handleTogglePartGroup}
          onResetPhysics={handleResetPhysics}
          canUndo={historyMeta.canUndo}
          canRedo={historyMeta.canRedo}
          onUndo={handleUndo}
          onRedo={handleRedo}
          manifest={manifest}
          partStates={effectivePartStates}
          onChangePartState={handleChangePartState}
          physicsConfig={physicsConfig}
          onChangePhysics={handleChangePhysics}
          onExportRigJson={handleExportRigJson}
          onExportCubism={handleExportCubism}
          cubismExportBusy={cubismExportBusy}
        />
        </div>
      )}

      {/* Full-Bleed Live2D WebGL2 Stage (Mouse + Multi-Touch Pinch/Pan/Follow) */}
      <main
        data-tour="stage"
        data-mobile-feedback={mobileFeedback || undefined}
        data-mobile-sheet={isMobile && !chromeHidden && (mobileSheet || castPanelOpen || accessoryPanelOpen) ? true : undefined}
        ref={stageRef}
        className={`${safariBleed.active ? 'absolute inset-0' : 'fixed inset-0'} z-0 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing ${stageBgClass}`}
        style={stageBgStyle}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        onDoubleClick={handleStageDoubleClick}
        onTouchStart={handleStageTouchStart}
        onTouchMove={handleStageTouchMove}
        onTouchEnd={handleStageTouchEnd}
        onTouchCancel={handleStageTouchEnd}
      >
        {stageCast.guests.map((guest) => (
          <GuestActorCanvas
            key={`${guest.key}:${guestRetries[guest.key] ?? 0}`}
            actor={guest}
            registry={guestRuntimesRef.current}
            hidden={petStatus.open || miniStageOpen || holoCardOpen || mobileFeedback}
            onError={handleGuestLoadError}
          />
        ))}
        <canvas
          ref={canvasRef}
          className={`w-full h-full block relative z-10 stage-canvas-transition ${
            petStatus.open || miniStageOpen || holoCardOpen ? 'opacity-0 pointer-events-none' : ''
          }`}
          style={{
            opacity:
              petStatus.open || miniStageOpen || holoCardOpen
                ? 0
                : isSwitchingCharacter
                  ? 0.65
                  : obsRenderPaused
                    ? 0.35
                    : 1,
            transform: isSwitchingCharacter ? 'scale(0.985)' : 'scale(1)',
          }}
        />

        {obsRenderPaused && (
          <button
            type="button"
            onClick={handleToggleObsPauseRender}
            className="md3-interactive pointer-events-auto z-30 px-3 py-1.5 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap"
            style={{
              position: 'fixed',
              left: '50%',
              top: 84,
              transform: 'translateX(-50%)',
              background: 'var(--md-sys-color-surface-container-high)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
              boxShadow: 'var(--hig-shadow-md)',
            }}
          >
            {t.obsRenderPausedBadge}
          </button>
        )}

        {transformFlashColor && (
          <div
            aria-hidden="true"
            className="fixed inset-0 z-40 pointer-events-none transition-opacity duration-200"
            style={{
              background: `radial-gradient(circle at 50% 45%, rgba(255,255,255,0.92) 0%, color-mix(in srgb, ${transformFlashColor} 52%, transparent) 55%, transparent 100%)`,
              mixBlendMode: 'screen',
            }}
          />
        )}

        {holoCardOpen && !isObsMode && !petStatus.open && !miniStageOpen && (
          <Suspense fallback={null}>
            <LazyHoloCardStage
              characterName={activeCopy.name}
              characterSubtitle={activeCopy.tagline}
              characterId={activePack.id}
              characterLoading={isSwitchingCharacter}
              settings={holoCardSettings}
              isMobile={isMobile}
              chromeHidden={chromeHidden}
              renderHookRef={holoCardRenderRef}
              live2dCanvasRef={canvasRef}
              onChangeSettings={handleChangeHoloCardSettings}
              onShare={handleCopyShareUrl}
              onExit={handleExitHoloCard}
              onToast={showToast}
            />
          </Suspense>
        )}

        {sarCardOpen && !isObsMode && (
          <Suspense fallback={null}>
            <LazySarCardStage
              key={sarCardItem ?? 'new'}
              openItemId={sarCardItem}
              remoteItems={sarRemoteItems}
              head9AxisEnabled={renderOptions.head9AxisEnabled ?? true}
              onClose={handleCloseSarCard}
            />
          </Suspense>
        )}

        {assemblerOpen && !isObsMode && (
          <Suspense fallback={null}>
            <LazyLayerAssemblerModal
              onClose={() => setAssemblerOpen(false)}
              onCommit={commitImportedLocalPacks}
              reservedIds={assemblerReservedIds}
            />
          </Suspense>
        )}

        {!petStatus.open && !isObsMode && miniStageOpen && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute z-20 w-[372px] max-w-[90vw] rounded-[24px] hig-material-elevated p-6 flex flex-col items-center text-center gap-4"
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              <PictureInPicture2 className="w-6 h-6" />
            </div>

            <div className="flex flex-col gap-1.5">
              <h2 className="text-[16px] font-semibold text-[var(--md-sys-color-on-surface)]">
                {t.miniStageStageTitle}
              </h2>
              <p className="text-[12.5px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                {t.miniStageStageDesc}
              </p>
              <p
                className="text-[11.5px] leading-relaxed rounded-xl px-3 py-2 mt-1"
                style={{
                  background: 'var(--md-sys-color-surface-container)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {t.miniStageLimitNote}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  background: 'var(--md-sys-color-secondary-container)',
                  color: 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                {activeCopy.name}
              </span>
              {trackingMode === 'webcam' && telemetry.active && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-tertiary-container)',
                    color: 'var(--md-sys-color-on-tertiary-container)',
                  }}
                >
                  {t.liveTracking}
                </span>
              )}
            </div>

            <div className="w-full pt-1">
              <button
                type="button"
                onClick={handleRecallMiniStage}
                className="md3-interactive w-full h-9 rounded-full text-[13px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-primary)',
                  color: 'var(--md-sys-color-on-primary)',
                }}
              >
                {t.miniStageRecall}
              </button>
            </div>
          </div>
        )}

        {!isObsMode && !petStatus.open && (regionFeedbackOpen || regionFeedbackCount > 0) && (
          <Suspense fallback={null}>
            <LazyRegionFeedback
              active={regionFeedbackOpen && !chromeHidden}
              onClose={closeRegionFeedback}
              canvasRef={canvasRef}
              manifest={manifest}
              view={mobileFeedbackView ?? mainActorView}
              mobile={isMobile}
              getParams={() => liveParamsRef.current}
              characterName={activeCopy.name}
              locale={locale}
              onToast={showToast}
              onCountChange={setRegionFeedbackCount}
            />
          </Suspense>
        )}

        {petStatus.open && !isObsMode && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="absolute z-20 w-[360px] max-w-[90vw] rounded-[24px] hig-material-elevated p-6 flex flex-col items-center text-center gap-4"
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              <PictureInPicture2 className="w-6 h-6" />
            </div>

            <div className="flex flex-col gap-1.5">
              <h2 className="text-[16px] font-semibold text-[var(--md-sys-color-on-surface)]">
                {t.petStageTitle}
              </h2>
              <p className="text-[12.5px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                {t.petStageDesc}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  background: 'var(--md-sys-color-secondary-container)',
                  color: 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                {activeCopy.name}
              </span>
              {petStatus.webcamActive && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-tertiary-container)',
                    color: 'var(--md-sys-color-on-tertiary-container)',
                  }}
                >
                  {t.petTrackingActive}
                </span>
              )}
              {petStatus.clickThroughLocked && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-surface-container-highest)',
                    color: 'var(--md-sys-color-on-surface)',
                  }}
                >
                  {t.petLockedBadge}
                </span>
              )}
              {petStatus.captureProtected && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-secondary-container)',
                    color: 'var(--md-sys-color-on-secondary-container)',
                  }}
                >
                  {t.petCaptureProtectedBadge}
                </span>
              )}
              {!petStatus.visible && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-error-container)',
                    color: 'var(--md-sys-color-on-error-container)',
                  }}
                >
                  {t.petHiddenBadge}
                </span>
              )}
            </div>

            <div className="w-full flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={petBusy}
                onClick={() => void handleTogglePet()}
                className="md3-interactive w-full h-9 rounded-full text-[13px] font-medium cursor-pointer disabled:opacity-60"
                style={{
                  background: 'var(--md-sys-color-primary)',
                  color: 'var(--md-sys-color-on-primary)',
                }}
              >
                {t.petRecall}
              </button>

              <div
                className={`grid gap-1.5 ${
                  petStatus.captureProtectionSupported !== false ? 'grid-cols-2' : 'grid-cols-3'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void handlePetCommand('toggle-visible')}
                  className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {petStatus.visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  <span className="truncate">{petStatus.visible ? t.petHide : t.petShow}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handlePetCommand('toggle-lock')}
                  className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: petStatus.clickThroughLocked
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: petStatus.clickThroughLocked
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {petStatus.clickThroughLocked ? (
                    <Unlock className="w-3.5 h-3.5" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" />
                  )}
                  <span className="truncate">
                    {petStatus.clickThroughLocked ? t.petUnlock : t.petLock}
                  </span>
                </button>

                {petStatus.captureProtectionSupported !== false && (
                  <button
                    type="button"
                    data-tooltip="Windows 10 2004+ / macOS"
                    onClick={() => void handlePetCommand('toggle-capture-protection')}
                    className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                    style={{
                      background: petStatus.captureProtected
                        ? 'var(--md-sys-color-secondary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: petStatus.captureProtected
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    {petStatus.captureProtected ? (
                      <ShieldOff className="w-3.5 h-3.5" />
                    ) : (
                      <Shield className="w-3.5 h-3.5" />
                    )}
                    <span className="truncate">
                      {petStatus.captureProtected ? t.petShowInCapture : t.petHideFromCapture}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handlePetCommand('reset-bounds')}
                  className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="truncate">{t.reset}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {isInitialLoading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 pointer-events-none">
            <div className="w-10 h-10 rounded-full border-[3px] border-[var(--md-sys-color-primary)] border-t-transparent animate-spin" />
            <p className="text-[13px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.loadingModel}
            </p>
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="studio-load-error absolute z-20 max-w-[min(360px,90vw)] px-4 py-3 rounded-[16px] text-[13px] font-medium [overflow-wrap:anywhere]"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            {rendererRef.current ? (
              <>
                <p className="font-semibold">{t.loadFailed} · {resolvePackCopy(requestedPack, locale).name}</p>
                {!isObsMode && <p className="mt-1">{t.loadRecovery}</p>}
              </>
            ) : <p>{t.webglRecovery}</p>}
            {!isObsMode && selection.canReturn && activePack.id === shownCharacterId && (
              <button type="button" className="md3-interactive mt-2 mr-2 min-h-11 px-3 rounded-full cursor-pointer underline"
                onClick={() => handleSelectCharacter(activePack.id)}>
                {t.backToCharacter.replace('{name}', activeCopy.name)}
              </button>
            )}
            {!isObsMode && (
              <button type="button" className="md3-interactive mt-2 min-h-11 px-4 rounded-full cursor-pointer bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-primary)]"
                onClick={retryCharacterLoad}>
                {t.retry}
              </button>
            )}
            <details className="text-xs mt-1 max-h-[24dvh] overflow-auto">
              <summary className="cursor-pointer py-1">{t.errorDetails}</summary>
              {loadError}
            </details>
          </div>
        )}

        {/* Desktop Floating Bottom Stage HUD Pill */}
        {!isObsMode && !isMobile && !holoCardOpen && (
          <div
            data-tour="hud"
            inert={chromeHidden}
            aria-hidden={chromeHidden}
            className={`desktop-hud fixed bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 ${
              chromeHidden ? 'chrome-off' : ''
            }`}
          >
          <DesktopModeCapsule
            trackingMode={trackingMode}
            onChangeMode={handleChangeMode}
            cursorEyesOnly={cursorEyesOnly}
            onToggleCursorEyesOnly={handleToggleCursorEyesOnly}
            faceDetected={telemetry.faceDetected}
            gyroActive={gyroActive}
          />
          <div className="studio-hud-tools h-10 px-2 rounded-full hig-material flex items-center gap-1">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!historyMeta.canUndo}
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default hover:bg-black/5 dark:hover:bg-white/10"
              data-tooltip={`${t.undo} (⌘Z)`}
              aria-label={t.undo}
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleRedo}
              disabled={!historyMeta.canRedo}
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default hover:bg-black/5 dark:hover:bg-white/10"
              data-tooltip={`${t.redo} (⌘⇧Z)`}
              aria-label={t.redo}
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 mx-0.5" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => zoomView(p, p.zoom / ZOOM_BUTTON_STEP))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              data-tooltip={t.zoomOut}
              aria-label={t.zoomOut}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <span className="font-mono-num text-[11px] font-semibold w-11 text-center">
              {Math.round(renderOptions.zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => zoomView(p, p.zoom * ZOOM_BUTTON_STEP))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              data-tooltip={t.zoomIn}
              aria-label={t.zoomIn}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 mx-0.5" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={handleResetView}
              aria-label={t.recenter}
              className="hud-recenter md3-interactive px-2 h-7 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              data-tooltip={`${t.recenter} (0)`}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{t.recenter}</span>
            </button>

            {onlineLabel && (
              <>
                <div className="desktop-online w-px h-4 mx-0.5" style={{ background: 'var(--hig-separator)' }} />
                <div className="desktop-online flex items-center gap-1.5 px-2 text-[11px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]">
                  <span className="w-2 h-2 rounded-full" style={{ background: '#49C936' }} />
                  <span>{onlineLabel}</span>
                </div>
              </>
            )}
          </div>
          </div>
        )}
      </main>

      {!isObsMode && !chromeHidden && !petStatus.open && !holoCardOpen && castPanelOpen && (
        <Suspense fallback={null}>
          <LazyStageCastPanel
            open={castPanelOpen}
            onClose={handleCloseCastPanel}
            cast={stageCast}
            mainCharacterId={activePack.id}
            onChangeCast={handleChangeCast}
            failures={guestFailures}
            onRetry={handleRetryGuest}
            onFit={handleResetView}
            isMobile={isMobile}
          />
        </Suspense>
      )}

      {!isObsMode && !chromeHidden && !petStatus.open && !holoCardOpen && accessoryPanelOpen && (
        <Suspense fallback={null}>
          <LazyExtensionHubPanel
            open={accessoryPanelOpen}
            onClose={handleCloseAccessoryPanel}
            isMobile={isMobile}
            packages={loadedPackages}
            loadingRepo={loadingPackage}
            repoError={packageError}
            onLoadRepo={async (spec) => {
              await loadGitHubPackageRepo(spec, { autoWear: false, autoSelectCharacter: false, fromPanel: true });
            }}
            onUnloadRepo={handleUnloadPackageRepo}
            localCharacterPacks={localCharacterPacks}
            onImportLocalCharacterZip={handleImportLocalCharacterZip}
            onImportLocalCharacterFolder={handleImportLocalCharacterFolder}
            onOpenLayerAssembler={() => setAssemblerOpen(true)}
            onUnloadLocalCharacterPack={handleUnloadLocalCharacterPack}
            activeCharacterId={activePack.id}
            onSelectCharacter={handleSelectCharacter}
            onAddCharacterToStage={(id) => {
              if (!findCharacterPack(id)) return;
              if (stageCast.guests.length >= MAX_GUESTS) {
                showToast(stageCopy.castFull.replace('{n}', String(MAX_GUESTS + 1)));
                return;
              }
              pendingCastRef.current = null;
              setStageCast((prev) => addGuest(prev, id));
              setAccessoryPanelOpen(false);
              setCastPanelOpen(true);
            }}
            worn={wornAccessories}
            onChangeWorn={setWornAccessories}
            activeMotionKey={activeMotionKey}
            onPlayMotion={(motion: DeclarativeMotionPreset) => {
              activePluginMotionRef.current = {
                key: motion.key,
                keyframes: motion.keyframes,
                durationSec: motion.durationSec,
                loop: motion.loop,
                elapsed: 0,
              };
              setActiveMotionKey(motion.key);
            }}
            onStopMotion={() => {
              activePluginMotionRef.current = null;
              setActiveMotionKey(null);
            }}
            onTriggerDeclarativeExpression={(expr: DeclarativeExpressionPreset) => {
              pushHistory(t.expressions);
              targetExprRef.current = { ...expr.params };
              setActiveExpressionId(expr.id);
              setActiveVowelId(null);
            }}
            activeThemeKey={visibleStageTheme?.key ?? null}
            onApplyStageTheme={(theme) => {
              pendingStageTheme.current = null;
              handleRestoreBackground();
              setActiveStageTheme(theme);
            }}
            runningSandboxKeys={runningSandboxKeys}
            onRequestRunSandbox={(plugin) => {
              pendingConsentPluginRef.current = plugin;
              setPendingConsentPlugin(plugin);
            }}
            onStopSandbox={(pluginKey) => {
              sandboxParamOverridesRef.current.delete(pluginKey);
              clearPluginTimeline(pluginKey);
              setActiveSandboxPlugins((prev) => prev.filter((i) => i.plugin.key !== pluginKey));
            }}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {pendingConsentPlugin !== null && (
        <Suspense fallback={null}>
          <LazyPluginConsentModal
            plugin={pendingConsentPlugin}
            onCancel={() => {
              pendingConsentPluginRef.current = null;
              setPendingConsentPlugin(null);
            }}
            onApprove={async (plugin, signal) => {
              const sourceCode = await fetchSandboxPluginSource(plugin, fetch, signal);
              signal.throwIfAborted();
              if (pendingConsentPluginRef.current !== plugin) return;
              if (!loadedPackagesRef.current.some((pkg) => pkg.plugins.includes(plugin))) {
                pendingConsentPluginRef.current = null;
                setPendingConsentPlugin(null);
                return;
              }
              setActiveSandboxPlugins((prev) => [
                ...prev.filter((i) => i.plugin.key !== plugin.key),
                { plugin, sourceCode },
              ]);
              pendingConsentPluginRef.current = null;
              setPendingConsentPlugin(null);
            }}
          />
        </Suspense>
      )}

      {!isObsMode && !petStatus.open && !holoCardOpen && activeSandboxPlugins.length > 0 && (
        <Suspense fallback={null}>
          <LazyPluginWidgetDock
            instances={activeSandboxPlugins}
            themeMode={theme}
            isMobile={isMobile}
            handlers={{
              getParams: () => ({ ...liveParamsRef.current }),
              setParams: (pluginKey, patch) => {
                const prev = sandboxParamOverridesRef.current.get(pluginKey) ?? {};
                sandboxParamOverridesRef.current.set(pluginKey, { ...prev, ...patch });
              },
              clearParams: (pluginKey) => {
                sandboxParamOverridesRef.current.delete(pluginKey);
              },
              triggerExpression: (exprId) => {
                const builtInOrPack = resolveExpressionPreset(exprId, activePackRef.current);
                if (builtInOrPack) {
                  handleSelectExpression(builtInOrPack.id);
                  return true;
                }
                for (const pkg of loadedPackages) {
                  for (const pl of pkg.plugins) {
                    if (pl.kind !== 'declarative') continue;
                    const found = pl.expressions.find((e) => e.id === exprId);
                    if (found) {
                      targetExprRef.current = { ...found.params };
                      setActiveExpressionId(found.id);
                      return true;
                    }
                  }
                }
                return false;
              },
              playTimeline: (pluginKey, keyframes, loop) => {
                activePluginMotionRef.current = {
                  key: `${pluginKey}:rpc`,
                  keyframes,
                  durationSec: Math.max(0.2, getKeyframesDurationSec(keyframes)),
                  loop,
                  elapsed: 0,
                };
                setActiveMotionKey(`${pluginKey}:rpc`);
              },
            }}
            onClearTimeline={clearPluginTimeline}
            onStopPlugin={(pluginKey) => {
              sandboxParamOverridesRef.current.delete(pluginKey);
              clearPluginTimeline(pluginKey);
              setActiveSandboxPlugins((prev) => prev.filter((i) => i.plugin.key !== pluginKey));
            }}
          />
        </Suspense>
      )}

      <input
        ref={backgroundFileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handleBackgroundFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={lookFileRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          void handleLookFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {!isObsMode && (
        <>
          <audio
            ref={bgmRef}
            preload="auto"
            loop
            onPlay={(e) => handleAudioPlay(e.currentTarget)}
            onPause={(e) => handleAudioPause(e.currentTarget)}
            onEnded={(e) => handleAudioEnded(e.currentTarget)}
            onError={(e) => handleAudioError(e.currentTarget)}
            onTimeUpdate={(e) => handleAudioTimeUpdate(e.currentTarget)}
            onLoadedMetadata={(e) => handleAudioLoadedMetadata(e.currentTarget)}
          />
          <input
            ref={musicFileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              void handleMusicFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {!petStatus.open &&
            !holoCardOpen &&
            !sarCardOpen &&
            musicChoice !== 'off' &&
            !(isMobile ? mobileChromeOff : desktopChromeOff) && (
              <Suspense fallback={null}>
                <LazyMusicPlayerBar
                  title={musicTitle}
                  trackKey={musicTrackKey}
                  playing={musicPlaying}
                  currentTime={musicTime}
                  duration={musicDuration}
                  beatGrooveEnabled={beatGrooveEnabled}
                  beatGrooveBpm={beatGrooveBpm}
                  beatGrooveSettings={beatGrooveSettings}
                  singingEnabled={singingEnabled}
                  singingSettings={singingSettings}
                  singingStatus={singingStatus}
                  faceTrackingActive={resolveFaceTrackingActive({
                    trackingMode,
                    mockTrackingActive,
                    webcamRunning,
                    iphoneReceiving: iphoneStatus.receiving,
                  })}
                  isMobile={isMobile}
                  inspectorOpen={inspectorOpen}
                  mobileSheetOpen={mobileSheet !== null}
                  onTogglePlay={handleToggleMusicPlay}
                  onSeek={handleSeekMusic}
                  onReplaceTrack={handlePickMusic}
                  onToggleBeatGroove={handleToggleBeatGroove}
                  onUpdateBeatGrooveSettings={handleUpdateBeatGrooveSettings}
                  onResetBeatGrooveSettings={handleResetBeatGrooveSettings}
                  onToggleSinging={handleToggleSinging}
                  onUpdateSingingSettings={handleUpdateSingingSettings}
                  onResetSingingSettings={handleResetSingingSettings}
                  onStop={handleStopMusic}
                />
              </Suspense>
            )}
        </>
      )}

      {groupOpen && !isObsMode && (
        <Suspense fallback={null}>
          <LazyQQGroupDialog onClose={() => setGroupOpen(false)} />
        </Suspense>
      )}
      {sourceOpen && !isObsMode && (
        <Suspense fallback={null}>
          <LazySourceNotice onClose={() => setSourceOpen(false)} />
        </Suspense>
      )}
      {toolsOpen && !isObsMode && (
        <Suspense fallback={null}>
          <LazyStudioTools
            mobile={isMobile} online={onlineLabel} theme={theme} render={renderOptions} stageThemeLabel={stageThemeLabel}
            backdrop={md3Backdrop} music={musicChoice} customMusic={Boolean(customMusicUrl)}
            castCount={stageCast.guests.length + 1} accessoryCount={wornAccessories.length}
            onRender={handleChangeRenderOptions} onColor={handleSelectMd3Background}
            onRestore={handleRestoreBackground} onUploadBackground={handlePickBackground}
            onMusic={handleChangeMusic} onUploadMusic={handlePickMusic}
            onCast={handleToggleCastPanel} onAccessories={handleToggleAccessoryPanel}
            onShare={handleCopyShareUrl} onSnapshot={handleSnapshot}
            onExport={handleExportLook} onImport={handleImportLook}
            onTheme={handleToggleTheme} onHide={handleToggleChrome}
            onTour={handleReplayTour}
            onClose={() => setToolsOpen(false)}
          />
        </Suspense>
      )}
      {manualShare && (
        <Suspense fallback={null}>
          <LazyShareFallback {...manualShare} onClose={() => setManualShare(null)} />
        </Suspense>
      )}

      {/* Command Palette (⌘K / Ctrl+K) */}
      {!isObsMode && commandPaletteOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            onOpenGroup={handleOpenGroup}
            capabilities={capabilities}
            onOpenEditor={handleOpenEditor}
            onClose={handleCloseCommandPalette}
            feedbackLabel={REGION_FEEDBACK_BUTTON_LABEL[locale]}
            onFeedback={canGiveFeedback ? openFeedback : undefined}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          extraExpressions={activePack.expressions}
          characterProps={activePack.props}
          partStates={effectivePartStates}
          onToggleProp={handleToggleProp}
          onToggleAllProps={handleToggleAllProps}
          outfitAccessoryIds={outfitAccessoryIds}
          onToggleOutfitAccessories={handleToggleOutfitAccessories}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          onStartPrivacyTracking={handleStartPrivacyTracking}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={petStatus.open ? petStatus.audioActive : audioActive}
          showMeshWireframe={renderOptions.showMeshWireframe}
          backgroundStyle={renderOptions.backgroundStyle}
          onChangeRenderOptions={handleChangeRenderOptions}
          onUploadBackground={handlePickBackground}
          md3BackgroundId={md3Backdrop?.id}
          onSelectMd3Background={handleSelectMd3Background}
          onRestoreBackground={handleRestoreBackground}
          onToggleCast={handleToggleCastPanel}
          onToggleAccessories={handleToggleAccessoryPanel}
          musicChoice={musicChoice}
          hasCustomMusic={Boolean(customMusicUrl)}
          onChangeMusic={handleChangeMusic}
          onUploadMusic={handlePickMusic}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onSnapshot={handleSnapshot}
          onExportLook={handleExportLook}
          onImportLook={handleImportLook}
          onCopyShareUrl={handleCopyShareUrl}
          onToggleSarCard={handleToggleSarCard}
          sarCardOpen={sarCardOpen}
          onCopyObsUrl={handleCopyObsUrl}
          obsSyncCount={
            obsBridgeStatus.available && obsBridgeStatus.isPrimary !== false
              ? obsBridgeStatus.obsCount
              : 0
          }
          holoCardOpen={holoCardOpen}
          onToggleHoloCard={handleToggleHoloCard}
          onResetParams={handleResetParams}
          onResetView={handleResetView}
          onResetParts={handleResetParts}
          onResetPhysics={handleResetPhysics}
          onToggleInspector={isMobile ? () => setMobileSheet((sheet) => sheet === 'params' ? null : 'params') : handleToggleInspector}
          inspectorOpen={isMobile ? mobileSheet === 'params' : inspectorOpen}
          onExportRigJson={handleExportRigJson}
          onExportCubism={handleExportCubism}
          onUndo={handleUndo}
          onRedo={handleRedo}
          canUndo={historyMeta.canUndo}
          canRedo={historyMeta.canRedo}
          onOpenShortcuts={handleOpenShortcuts}
          onReplayTour={handleReplayTour}
          onToggleChrome={handleToggleChrome}
        />
        </Suspense>
      )}

      {!isObsMode && chromeHidden && (
        <button
          type="button"
          onClick={handleToggleChrome}
          aria-label={t.showChrome}
          data-tooltip={`${t.showChrome} (H)`}
          className="md3-interactive pointer-events-auto z-[80] w-11 h-11 rounded-full flex items-center justify-center cursor-pointer"
          style={{
            position: 'fixed',
            right: 12,
            bottom: 'max(12px, env(safe-area-inset-bottom, 0px))',
            background: 'var(--md-sys-color-primary)',
            color: 'var(--md-sys-color-on-primary)',
            boxShadow: 'var(--hig-shadow-md)',
          }}
        >
          <Eye className="w-4 h-4" />
        </button>
      )}

      {/* Keyboard Shortcuts Reference Modal (?) */}
      {!isObsMode && <ShortcutHelpModal open={shortcutsOpen} onClose={handleCloseShortcuts} />}
      {!isObsMode && <CubismExportDialog result={cubismExportResult} onClose={handleCloseCubismExport} />}
      {!isObsMode && (
        <PrivacyConfirmDialog
          open={privacyConfirmOpen}
          onCancel={handleCancelPrivacyOff}
          onConfirm={handleConfirmPrivacyOff}
        />
      )}
      {!isObsMode && tourOpen && (
        <Suspense fallback={null}>
          <LazyStudioTour open={tourOpen} isMobile={isMobile} onClose={handleCloseTour} />
        </Suspense>
      )}

      {!isObsMode && !isInitialLoading && !loadError && !chromeHidden &&
        !regionFeedbackOpen && !holoCardOpen && !sarCardOpen && !tourOpen && !window.location.search && (
          <TourInvite onStart={handleReplayTour} />
        )}

      {/* Adaptive Toast Notification with optional Undo button */}
      {toast && (
        <div
          role="status" aria-live="polite"
          className="studio-toast fixed left-1/2 -translate-x-1/2 z-[55] px-4 py-2 rounded-[20px] hig-material-elevated flex items-center gap-2 text-[12px] font-medium"
          style={{
            color: 'var(--md-sys-color-on-surface)',
            ...(isMobile
              ? {
                  top: 'calc(max(8px, env(safe-area-inset-top)) + 58px)',
                }
              : { bottom: '64px' }),
          }}
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <span>{toast.message}</span>
          {toast.canUndo && (
            <button
              type="button"
              onClick={handleUndo}
              className="md3-interactive ml-1 px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              {t.undo}
            </button>
          )}
        </div>
      )}
      {/* Document Picture-in-Picture Mini Stage Portal */}
      {pipWindow &&
        !pipWindow.closed &&
        createPortal(
          <Suspense fallback={null}>
            <LazyMiniStagePipView
              pipWindow={pipWindow}
              manifest={manifest}
              renderConfig={activePack.render}
              partStates={effectivePartStates}
              showMeshWireframe={renderOptions.showMeshWireframe}
              head9AxisEnabled={renderOptions.head9AxisEnabled ?? true}
              customBackground={miniStageCustomBackground}
              webcamActive={webcamActive || cameraStarting}
              cameraStarting={cameraStarting}
              faceDetected={webcamActive && telemetry.faceDetected}
              renderHookRef={miniStageRenderRef}
              pipVideoRef={pipVideoRef}
              onToggleCamera={handleToggleCamera}
              onCalibrate={handleCalibrate}
              onRecall={handleRecallMiniStage}
              onPointerLookAt={handleMiniStageLookAt}
            />
          </Suspense>,
          pipWindow.document.body
        )}
    </div>
  );
}

export default App;
