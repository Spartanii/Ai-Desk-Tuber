import type {
  FaceTrackingConfig,
  ParamValues,
  PhysicsConfig,
  TrackingMode,
  TrackingTelemetry,
} from './live2d';
import type { AiActivityState, AiDeepSeekConfig, AiMonitorSnapshot, AiQuotaPatch } from './aiMonitor';
import type { RadialPointerTick, RadialSessionPayload } from './radialMenu';

export interface PetCharacterOption {
  id: string;
  name: string;
  rigUrl: string;
}

export interface PetPartStateMap {
  [partId: string]: {
    visible: boolean;
    opacity: number;
  };
}

export interface PetSyncState {
  characterId: string;
  characters: PetCharacterOption[];
  trackingMode: TrackingMode;
  cursorEyesOnly?: boolean;
  activeExpressionId: string;
  trackingConfig: FaceTrackingConfig;
  physicsConfig: PhysicsConfig;
  partStates: PetPartStateMap;
  exprPartOverrides?: Record<string, boolean>;
  manualParams: ParamValues;
  head9AxisEnabled?: boolean;
  /** Initial handoff flags sent on /api/pet/open; omitted on ongoing state:sync updates */
  webcamEnabled?: boolean;
  audioLipSyncEnabled?: boolean;
}

export interface PetLiveFrame {
  source: 'speech' | 'manual';
  params: Partial<ParamValues>;
  mouthOnly: boolean;
  ts: number;
}

export interface PetRuntimeStatus {
  available: boolean;
  open: boolean;
  visible: boolean;
  clickThroughLocked: boolean;
  captureProtected: boolean;
  captureProtectionSupported?: boolean;
  characterId: string;
  webcamActive: boolean;
  audioActive: boolean;
  electronAvailable?: boolean;
}

export type PetCommandAction =
  | 'show'
  | 'toggle-visible'
  | 'toggle-lock'
  | 'toggle-capture-protection'
  | 'reset-bounds'
  | 'quit';

export type PetTrackingCommandAction =
  | 'start-webcam'
  | 'stop-webcam'
  | 'calibrate'
  | 'start-audio'
  | 'stop-audio';

export type PetBridgeMessage =
  | { type: 'state:sync'; state: PetSyncState }
  | { type: 'tracking:command'; action: PetTrackingCommandAction; calibrationId?: string }
  | { type: 'frame:params'; frame: PetLiveFrame }
  | { type: 'pet:status'; status: PetRuntimeStatus }
  | { type: 'pet:telemetry'; telemetry: TrackingTelemetry; calibrationId?: string }
  | { type: 'pet:character-changed'; characterId: string }
  | { type: 'studio:connection'; connected: boolean }
  | { type: 'pet:command'; action: PetCommandAction };

export interface PetCursorTick {
  normalized: { x: number; y: number };
  local: { x: number; y: number; insideBounds: boolean };
  ctrlPressed: boolean;
  ctrlPollingAvailable?: boolean;
}

export interface PetTransformOption {
  target: string;
  label: string;
  icon?: string;
}

export interface PetExpressionOption {
  id: string;
  label: string;
}

export interface PetTraySyncPayload {
  characterId: string;
  characters: PetCharacterOption[];
  webcamActive: boolean;
  audioActive: boolean;
  transform?: PetTransformOption | null;
  expressions?: PetExpressionOption[];
  activeExpressionId?: string;
  autoLeisureActive?: boolean;
}

export interface PetNetworkEndpointResult {
  label: string;
  url: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  note: string;
}

export interface PetNetworkDiagnosticReport {
  checkedAtMs: number;
  ipInfo: {
    ip: string;
    countryCode: string;
    country: string;
    city: string;
    isp: string;
    asn: string;
    isHosting: boolean;
    isProxy: boolean;
    isMobile: boolean;
    source: string;
  } | null;
  purity: {
    level: 'good' | 'warn' | 'poor' | 'unknown';
    label: string;
    typeLabel: string;
    score: number;
  };
  regionAllowed: boolean;
  agyVerdictLevel: 'good' | 'warn' | 'poor';
  agyVerdictText: string;
  endpoints: PetNetworkEndpointResult[];
}

export type PetMainAction =
  | { type: 'select-character'; characterId: string }
  | { type: 'select-expression'; expressionId: string }
  | { type: 'toggle-auto-leisure' }
  | { type: 'toggle-webcam' }
  | { type: 'calibrate' }
  | { type: 'toggle-audio' }
  | { type: 'lock-changed'; locked: boolean }
  | { type: 'capture-protection-changed'; captureProtected: boolean }
  | { type: 'visibility-changed'; visible: boolean }
  | { type: 'always-on-top-changed'; alwaysOnTop: boolean }
  | { type: 'taskbar-lean-changed'; taskbarLean: boolean }
  | { type: 'character-visible-changed'; characterVisible: boolean }
  | { type: 'pet-toast'; text: string }
  | { type: 'open-network-check' }
  | { type: 'pet-reminder'; kind: 'hydration' | 'system' | 'quota'; text: string }
  | { type: 'before-quit' };

export interface PetMainStateSnapshot {
  visible: boolean;
  alwaysOnTop?: boolean;
  taskbarLean?: boolean;
  clickThroughLocked: boolean;
  captureProtected: boolean;
  captureProtectionSupported: boolean;
}

export interface PetElectronAPI {
  schedulePlaybackCheck?: (callback: () => void, delay: number) => () => void;
  setMousePassthrough: (passthrough: boolean, ctrlUnlockArmed?: boolean) => void;
  startDrag: () => void;
  dragMove: () => void;
  endDrag: () => void;
  wheelZoom: (deltaY: number) => void;
  startMiddleZoom?: () => void;
  middleZoomMove?: () => void;
  endMiddleZoom?: () => void;
  startResize: () => void;
  resizeMove: () => void;
  endResize: () => void;
  resetBounds: () => void;
  setVisible: (visible: boolean) => void;
  setClickThroughLocked: (locked: boolean) => void;
  toggleAlwaysOnTop?: () => void;
  toggleTaskbarLean?: () => void;
  setCharacterVisible?: (visible: boolean) => void;
  runNetworkCheck?: () => Promise<PetNetworkDiagnosticReport | null>;
  copyText?: (text: string) => void;
  readClipboardText?: () => Promise<string>;
  openRadialMenu?: () => void;
  notifyRadialRmbUp?: () => void;
  notifyRadialReady?: () => void;
  executeRadialAction?: (actionId: string) => void;
  closeRadialMenu?: () => void;
  onRadialSession?: (cb: (payload: RadialSessionPayload) => void) => () => void;
  onRadialPointer?: (cb: (tick: RadialPointerTick) => void) => () => void;
  captureScreenToClipboard?: () => void;
  getMainState?: () => Promise<PetMainStateSnapshot>;
  showContextMenu: () => void;
  closePet: () => void;
  syncTrayState: (payload: PetTraySyncPayload) => void;
  onCursorTick: (cb: (tick: PetCursorTick) => void) => () => void;
  onMainAction: (cb: (action: PetMainAction) => void) => () => void;
  getAiMonitorState?: () => Promise<AiMonitorSnapshot | null>;
  onAiMonitorUpdate?: (cb: (snapshot: AiMonitorSnapshot) => void) => () => void;
  patchAiQuota?: (patch: AiQuotaPatch) => void;
  setAiMonitorState?: (state: AiActivityState, detail?: string) => void;
  setDeepSeekConfig?: (config: AiDeepSeekConfig) => void;
  refreshAllAiQuotas?: () => void;
}

declare global {
  interface Window {
    petAPI?: PetElectronAPI;
  }
}

export interface CanvasRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Convert CSS client coordinates into clamped WebGL framebuffer pixel coordinates
 * with Y-axis flipped (origin at bottom-left). Returns null when outside the canvas.
 */
export function resolveCanvasPixelCoords(
  clientX: number,
  clientY: number,
  rect: CanvasRectLike,
  canvasWidth: number,
  canvasHeight: number
): { glX: number; glY: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const relX = clientX - rect.left;
  const relY = clientY - rect.top;
  if (relX < 0 || relY < 0 || relX >= rect.width || relY >= rect.height) {
    return null;
  }
  const scaleX = canvasWidth / rect.width;
  const scaleY = canvasHeight / rect.height;
  const px = Math.min(canvasWidth - 1, Math.max(0, Math.floor(relX * scaleX)));
  const py = Math.min(canvasHeight - 1, Math.max(0, Math.floor(relY * scaleY)));
  return {
    glX: px,
    glY: canvasHeight - 1 - py,
  };
}

export interface ContextMenuSuppressInput {
  ctrlKey: boolean;
  nowMs: number;
  suppressUntilMs: number;
}

/**
 * Suppresses macOS's synthetic `contextmenu` event triggered by `Control + Left-Click`
 * so toggling click-through lock never pops up the right-click menu alongside it.
 */
export function shouldSuppressPetContextMenu(input: ContextMenuSuppressInput): boolean {
  return input.ctrlKey || input.nowMs < input.suppressUntilMs;
}
