import {
  buildVisemeTimeline,
  findSegmentAt,
  scaleTimeline,
  type Viseme,
  type VisemeTimeline,
} from 'banana-live2d-player/lipsync';
import {
  evaluateAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
} from './agentTimeline.ts';
import type { ParamId, ParamValues } from '../types/live2d.ts';
import type {
  AgentClientCapabilities,
  AgentClientRole,
  AgentDriverClientMessage,
  AgentDriverServerMessage,
  AgentEventKind,
  AgentPerformRequest,
  AgentRecordSpec,
  AgentSemanticState,
  AgentStateRequest,
} from '../types/agentDriver.ts';

interface MouthShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

const VISEME_SHAPES: Record<Viseme, MouthShape> = {
  REST: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
  A: { open: 0.95, form: 0.45, funnel: 0.15, pucker: 0 },
  I: { open: 0.34, form: 1.0, funnel: 0, pucker: 0 },
  U: { open: 0.42, form: -0.45, funnel: 0.55, pucker: 0.92 },
  E: { open: 0.62, form: 0.65, funnel: 0.05, pucker: 0 },
  O: { open: 0.82, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

const BLEND_OUT_SEC = 0.35;
const FINE_MOUTH_PARAMS = [
  'ParamMouthTongueOut',
  'ParamMouthPress',
  'ParamMouthShrug',
  'ParamMouthUpperUp',
  'ParamMouthLowerDown',
] as const;
const MAX_RECONNECT_MS = 8000;
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_ATTEMPTS = 6;
const UPLOAD_EXPORT_TIMEOUT_MS = 30_000;
const MAX_QUEUE_LEN = 64;
const AUDIO_RESUME_TIMEOUT_MS = 150;
const AUDIO_PLAY_START_TIMEOUT_MS = 8000;
const AUDIO_STALL_TIMEOUT_MS = 5000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  try {
    await Promise.race([
      promise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = globalThis.setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parsePositiveFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function sanitizePositiveDurationSec(value: unknown, fallback = 0): number {
  return parsePositiveFiniteNumber(value) ?? fallback;
}

export function sanitizeSpeechRate(value: unknown): number {
  const parsed = parsePositiveFiniteNumber(value);
  return parsed !== null ? clamp(parsed, 0.25, 4) : 1;
}

export function resolveClipDurationSec(
  payload: AgentPerformRequest,
  keyframesDurSec: number,
  visemeDurSec: number
): number {
  const safeKf = sanitizePositiveDurationSec(keyframesDurSec, 0);
  const safeViseme = sanitizePositiveDurationSec(visemeDurSec, 0);
  const safeExplicit = Math.max(
    sanitizePositiveDurationSec(payload.durationSec, 0),
    sanitizePositiveDurationSec(payload.speech?.durationSec, 0)
  );
  return Math.max(safeKf, safeViseme, safeExplicit, 0.25);
}

export function isClipAudioStillRunning(clip: {
  audioStarting: boolean;
  audioEl: { ended: boolean; paused: boolean; error: unknown } | null;
  audioEnded: boolean;
}): boolean {
  if (clip.audioStarting) return true;
  if (!clip.audioEl || clip.audioEnded) return false;
  if (clip.audioEl.ended || clip.audioEl.paused || clip.audioEl.error) return false;
  return true;
}

function decodeBase64ToObjectUrl(base64: string, mime: string): string {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime || 'audio/wav' });
  return URL.createObjectURL(blob);
}

function chooseRecordingMimeType(preferred?: string): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    preferred,
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
  ].filter((m): m is string => Boolean(m));
  for (const m of candidates) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

export interface AgentDriverHooks {
  role: AgentClientRole;
  /** Optional host timer for renderers whose animation frames can be suspended. */
  schedulePlaybackCheck?: (callback: () => void, delay: number) => () => void;
  getCanvas: () => HTMLCanvasElement | null;
  getCapabilities: () => AgentClientCapabilities;
  onExpression?: (expressionId: string) => void;
  onProps?: (props: Record<string, boolean>) => void;
  onCharacter?: (characterId: string) => void;
  onStateChange?: (state: AgentSemanticState) => void;
}

interface QueuedClip {
  requestId: string;
  payload: AgentPerformRequest;
  allowAudio: boolean;
  allowRecord: boolean;
}

interface ActiveClip {
  cancelCompletion?: () => void;
  seq: number;
  requestId: string;
  payload: AgentPerformRequest;
  allowAudio: boolean;
  allowRecord: boolean;
  startedAtMs: number;
  durationSec: number;
  visemeTimeline: VisemeTimeline | null;
  hasExplicitHeadKeyframes: boolean;
  hasExplicitEyeKeyframes: boolean;
  audioEl: HTMLAudioElement | null;
  audioCtx: AudioContext | null;
  audioSource: MediaElementAudioSourceNode | null;
  audioCtxStateListener: (() => void) | null;
  analyser: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
  audioObjectUrl: string | null;
  audioStarting: boolean;
  audioPlayTimer: ReturnType<typeof globalThis.setTimeout> | null;
  cancelPlayStart: (() => void) | null;
  audioEnded: boolean;
  audioLastProgressSec: number;
  audioLastProgressAtMs: number;
  audioStalledSinceMs: number | null;
  audioEventListeners: Array<{ type: string; handler: EventListener }>;
  recorder: MediaRecorder | null;
  recordChunks: Blob[];
  recordSpec: AgentRecordSpec | null;
  recordFailed?: boolean;
}

export class AgentDriverEngine {
  private readonly hooks: AgentDriverHooks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private reconnectPaused = false;
  private lastExplicitWsUrl: string | undefined = undefined;
  private visibilityListener: (() => void) | null = null;
  private readonly capabilityTimers = new Set<ReturnType<typeof globalThis.setTimeout>>();
  private disposed = false;

  private clipSeq = 0;
  private startingClip = false;
  private startingClipReq: QueuedClip | null = null;
  private paused = false;
  private queue: QueuedClip[] = [];
  private active: ActiveClip | null = null;
  private frameLoopSuspended = false;
  private firstFrameAfterResume = false;
  private sharedAudioCtx: AudioContext | null = null;

  private semanticState: AgentSemanticState = 'idle';
  private stateStartedAtMs = performance.now();
  private persistentStateParams: Partial<Record<ParamId, number>> = {};

  private smoothedMouth: MouthShape = { ...VISEME_SHAPES.REST };
  private smoothedRms = 0;
  private lastAppliedParams: Partial<Record<ParamId, number>> = {};
  private blendOutParams: Partial<Record<ParamId, number>> | null = null;
  private blendOutRemaining = 0;

  constructor(hooks: AgentDriverHooks) {
    this.hooks = hooks;
  }

  public connect(explicitWsUrl?: string): void {
    if (this.disposed) return;
    if (!explicitWsUrl && !import.meta.env?.DEV) return;
    this.lastExplicitWsUrl = explicitWsUrl;
    this.reconnectPaused = false;
    if (
      !this.visibilityListener &&
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      this.visibilityListener = () => {
        if (!document.hidden && this.reconnectPaused && !this.disposed && !this.ws) {
          this.reconnectAttempt = 0;
          this.reconnectPaused = false;
          this.connect(this.lastExplicitWsUrl);
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsUrl = explicitWsUrl ?? this.buildDefaultWsUrl();
    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) return;
        this.reconnectAttempt = 0;
        this.reconnectPaused = false;
        this.sendMessage({
          type: 'hello',
          capabilities: this.buildCapabilitiesPayload(),
        });
      });

      ws.addEventListener('message', (ev) => {
        if (this.disposed || this.ws !== ws) return;
        this.handleRawServerMessage(ev.data);
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
          this.scheduleReconnect(explicitWsUrl);
        }
      });

      ws.addEventListener('error', () => {
        // close event will follow and trigger backoff reconnect
      });
    } catch {
      this.scheduleReconnect(explicitWsUrl);
    }
  }

  private buildCapabilitiesPayload(): AgentClientCapabilities {
    return {
      ...this.hooks.getCapabilities(),
      paused: this.paused,
    };
  }

  public notifyCapabilitiesChanged(): void {
    if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.sendMessage({
      type: 'capabilities',
      capabilities: this.buildCapabilitiesPayload(),
    });
  }

  public getSemanticState(): AgentSemanticState {
    return this.semanticState;
  }

  public isControllingEyes(): boolean {
    return !this.disposed && !this.paused && Boolean(this.active?.hasExplicitEyeKeyframes);
  }

  public isActive(): boolean {
    if (this.disposed || this.paused) return false;
    return (
      this.active !== null ||
      this.blendOutRemaining > 0 ||
      this.semanticState !== 'idle' ||
      Object.keys(this.persistentStateParams).length > 0
    );
  }

  /** Hidden renderers still own their audio, recordings and queue. */
  public setFrameLoopSuspended(suspended: boolean): void {
    if (this.frameLoopSuspended === suspended) return;
    this.frameLoopSuspended = suspended;
    // No samples ran while hidden. Seed the filters from the current targets
    // on the first visible frame, then resume normal per-frame smoothing.
    this.firstFrameAfterResume = !suspended && this.isActive();
    if (this.active) this.cancelCompletionTimer(this.active);
    if (suspended) {
      this.lastAppliedParams = {};
      this.blendOutParams = null;
      this.blendOutRemaining = 0;
      if (this.active) this.scheduleCompletion(this.active);
    }
  }

  private cancelCompletionTimer(clip: ActiveClip): void {
    clip.cancelCompletion?.();
    clip.cancelCompletion = undefined;
  }

  private scheduleCompletion(clip: ActiveClip): void {
    if (!this.frameLoopSuspended || this.active !== clip || clip.audioStarting) return;
    this.cancelCompletionTimer(clip);
    const remaining = clip.durationSec * 1000 - (performance.now() - clip.startedAtMs);
    // Metadata can extend a clip and actual audio can outlast its nominal end.
    const delay = remaining > 0 ? Math.min(Math.ceil(remaining), 2_147_483_647) : 100;
    const check = () => {
      if (this.active !== clip || !this.frameLoopSuspended) return;
      clip.cancelCompletion = undefined;
      this.checkCompletion(clip, (performance.now() - clip.startedAtMs) / 1000);
      if (this.active === clip) this.scheduleCompletion(clip);
    };
    if (this.hooks.schedulePlaybackCheck) {
      clip.cancelCompletion = this.hooks.schedulePlaybackCheck(check, delay);
    } else {
      const timer = globalThis.setTimeout(check, delay);
      clip.cancelCompletion = () => globalThis.clearTimeout(timer);
    }
  }

  public setPaused(paused: boolean): void {
    const next = Boolean(paused);
    if (this.paused === next) return;
    this.paused = next;
    this.firstFrameAfterResume = false;

    if (!next) {
      // Resume smoothly from the live working pose rather than stale pre-pause params.
      this.blendOutParams = null;
      this.blendOutRemaining = 0;
      this.lastAppliedParams = {};
      this.smoothedMouth = { ...VISEME_SHAPES.REST };
      this.smoothedRms = 0;
      this.stateStartedAtMs = performance.now();
      this.notifyCapabilitiesChanged();
      return;
    }

    // Drop local active/starting/queued clips while another client (e.g. Desktop Pet)
    // owns rendering. Emit terminal interrupted events only for clips owned by this
    // client (`allowAudio === true`) so bridge activeRequestId/queueLength stay accurate
    // without clobbering another client's primary clip on `target: "all"`.
    this.clipSeq += 1;
    this.startingClip = false;
    const droppedStarting = this.startingClipReq;
    this.startingClipReq = null;
    const droppedActive = this.active;
    this.active = null;
    const droppedQueue = this.queue.splice(0);

    this.blendOutParams = null;
    this.blendOutRemaining = 0;
    this.lastAppliedParams = {};
    this.smoothedMouth = { ...VISEME_SHAPES.REST };
    this.smoothedRms = 0;

    if (droppedActive) {
      this.teardownClipResources(droppedActive, false);
      if (droppedActive.allowAudio) {
        this.emitEvent('interrupted', {
          requestId: droppedActive.requestId,
          queueLength: 0,
          detail: 'Client paused while another renderer owns playback',
        });
      }
    }
    if (
      droppedStarting &&
      droppedStarting.requestId !== droppedActive?.requestId &&
      droppedStarting.allowAudio
    ) {
      this.emitEvent('interrupted', {
        requestId: droppedStarting.requestId,
        queueLength: 0,
        detail: 'Client paused while another renderer owns playback',
      });
    }
    for (const queued of droppedQueue) {
      if (queued.allowAudio) {
        this.emitEvent('interrupted', {
          requestId: queued.requestId,
          queueLength: 0,
          detail: 'Client paused while another renderer owns playback',
        });
      }
    }

    // Inform the bridge immediately so primary routing excludes this paused client.
    this.notifyCapabilitiesChanged();
  }

  public isPaused(): boolean {
    return this.paused;
  }

  /** Called once per animation frame right before physics.update(). */
  public sample(working: ParamValues, dt: number): boolean {
    if (this.disposed || this.paused) return false;
    const safeDt = clamp(dt, 0.001, 0.1);
    const now = performance.now();
    const resumed = this.firstFrameAfterResume;
    this.firstFrameAfterResume = false;

    if (this.active) {
      this.sampleActiveClip(this.active, working, safeDt, now, resumed);
      return true;
    }

    let touched = false;

    // 1. Semantic state subtle procedural motion + persistent overrides
    if (this.semanticState !== 'idle' || Object.keys(this.persistentStateParams).length > 0) {
      const elapsedSec = (now - this.stateStartedAtMs) / 1000;
      const stateMotion = sampleSemanticStateMotion(this.semanticState, elapsedSec);
      const merged: Partial<Record<ParamId, number>> = {
        ...stateMotion,
        ...this.persistentStateParams,
      };
      const smoothAlpha = 1 - Math.exp(-8.5 * safeDt);
      for (const [k, targetVal] of Object.entries(merged)) {
        if (typeof targetVal !== 'number' || !Number.isFinite(targetVal)) continue;
        const paramId = k as ParamId;
        const prevVal = this.lastAppliedParams[paramId] ?? working[paramId];
        const nextVal = resumed ? targetVal : lerp(prevVal, targetVal, smoothAlpha);
        working[paramId] = nextVal;
        this.lastAppliedParams[paramId] = nextVal;
      }
      touched = true;
    }

    // 2. Smooth exponential/cubic blend-out after clip finish or interrupt (no snap-back)
    if (this.blendOutRemaining > 0 && this.blendOutParams) {
      this.blendOutRemaining = Math.max(0, this.blendOutRemaining - safeDt);
      const ratio = this.blendOutRemaining / BLEND_OUT_SEC;
      const weight = ratio * ratio * (3 - 2 * ratio);
      for (const [k, snapVal] of Object.entries(this.blendOutParams)) {
        if (typeof snapVal !== 'number' || !Number.isFinite(snapVal)) continue;
        const paramId = k as ParamId;
        working[paramId] = lerp(working[paramId], snapVal, weight);
      }
      if (this.blendOutRemaining <= 0.0001) {
        this.blendOutParams = null;
        if (this.semanticState === 'idle') {
          this.lastAppliedParams = {};
        }
      }
      touched = true;
    }

    return touched;
  }

  public interrupt(requestId?: string, resetState = false): void {
    this.clipSeq += 1;
    this.startingClip = false;
    const droppedStarting = this.startingClipReq;
    this.startingClipReq = null;
    const droppedQueue = this.queue.splice(0);
    let interruptedActiveId: string | null = null;

    if (this.active) {
      const prevId = this.active.requestId;
      interruptedActiveId = prevId;
      const shouldEmit = this.active.allowAudio;
      this.enterBlendOut();
      this.teardownClipResources(this.active, false);
      this.active = null;
      if (shouldEmit) {
        this.emitEvent('interrupted', {
          requestId: prevId,
          queueLength: 0,
          state: resetState ? 'idle' : this.semanticState,
        });
      }
    } else if (requestId && !droppedStarting) {
      this.emitEvent('interrupted', {
        requestId,
        queueLength: 0,
        state: resetState ? 'idle' : this.semanticState,
      });
    }

    if (
      droppedStarting &&
      droppedStarting.requestId !== interruptedActiveId &&
      droppedStarting.allowAudio
    ) {
      this.emitEvent('interrupted', {
        requestId: droppedStarting.requestId,
        queueLength: 0,
        state: resetState ? 'idle' : this.semanticState,
      });
    }

    for (const queued of droppedQueue) {
      if (queued.allowAudio) {
        this.emitEvent('interrupted', {
          requestId: queued.requestId,
          queueLength: 0,
          state: resetState ? 'idle' : this.semanticState,
        });
      }
    }

    if (resetState) {
      this.setSemanticState('idle', {});
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.reconnectPaused = false;
    this.clipSeq += 1;
    this.startingClip = false;
    this.startingClipReq = null;
    this.queue.length = 0;

    if (
      this.visibilityListener &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }

    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    for (const timer of this.capabilityTimers) {
      globalThis.clearTimeout(timer);
    }
    this.capabilityTimers.clear();

    if (this.active) {
      this.teardownClipResources(this.active, false);
      this.active = null;
    }

    const sharedCtx = this.sharedAudioCtx;
    this.sharedAudioCtx = null;
    if (sharedCtx) {
      void sharedCtx.close().catch(() => undefined);
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
  }

  private buildDefaultWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/agent-driver?role=${encodeURIComponent(this.hooks.role)}`;
  }

  private scheduleCapabilitiesNotify(): void {
    const timer = globalThis.setTimeout(() => {
      this.capabilityTimers.delete(timer);
      this.notifyCapabilitiesChanged();
    }, 60);
    this.capabilityTimers.add(timer);
  }

  private scheduleReconnect(explicitWsUrl?: string): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      this.reconnectPaused = true;
      return;
    }
    const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(explicitWsUrl);
    }, delay) as unknown as number;
  }

  private sendMessage(msg: AgentDriverClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // ignore transient socket errors
    }
  }

  private emitEvent(
    event: AgentEventKind,
    fields: {
      requestId?: string;
      queueLength?: number;
      state?: AgentSemanticState;
      outputPath?: string;
      detail?: string;
    } = {}
  ): void {
    this.sendMessage({
      type: 'event',
      event,
      requestId: fields.requestId,
      queueLength: fields.queueLength ?? this.queue.length,
      state: fields.state ?? this.semanticState,
      outputPath: fields.outputPath,
      detail: fields.detail,
      ts: Date.now(),
    });
  }

  private handleRawServerMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: AgentDriverServerMessage;
    try {
      msg = JSON.parse(raw) as AgentDriverServerMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'welcome') {
      this.notifyCapabilitiesChanged();
      return;
    }

    if (msg.type === 'interrupt') {
      this.interrupt(msg.requestId, msg.resetState);
      return;
    }

    if (msg.type === 'state') {
      this.applyStateCommand(msg.requestId, msg.payload);
      return;
    }

    if (msg.type === 'perform') {
      if (this.paused) {
        if (msg.allowAudio) {
          this.emitEvent('error', {
            requestId: msg.requestId,
            queueLength: 0,
            detail: 'Client is paused while another renderer owns playback',
          });
        }
        return;
      }
      const clip: QueuedClip = {
        requestId: msg.requestId,
        payload: msg.payload,
        allowAudio: msg.allowAudio,
        allowRecord: msg.allowRecord,
      };
      if (msg.mode === 'interrupt') {
        this.interrupt(undefined, false);
        void this.startClip(clip);
      } else {
        if (this.active || this.startingClip) {
          if (this.queue.length >= MAX_QUEUE_LEN) {
            const dropped = this.queue.shift();
            if (dropped && dropped.allowAudio) {
              this.emitEvent('interrupted', {
                requestId: dropped.requestId,
                queueLength: this.queue.length,
                detail: 'Dropped from full playback queue',
              });
            }
          }
          this.queue.push(clip);
          this.emitEvent('queued', {
            requestId: clip.requestId,
            queueLength: this.queue.length,
          });
        } else {
          void this.startClip(clip);
        }
      }
    }
  }

  private applyStateCommand(requestId: string, payload: AgentStateRequest): void {
    if (typeof payload.characterId === 'string' && payload.characterId) {
      this.hooks.onCharacter?.(payload.characterId);
    }
    if (typeof payload.expression === 'string' && payload.expression) {
      this.hooks.onExpression?.(payload.expression);
    }
    if (isPlainRecord(payload.props) && Object.keys(payload.props).length > 0) {
      this.hooks.onProps?.(payload.props as Record<string, boolean>);
      // Report updated prop visibility right after React flushes
      this.scheduleCapabilitiesNotify();
    }
    const clearParams = payload.params === null;
    const hasValidParams = isPlainRecord(payload.params);
    if (payload.state || hasValidParams || clearParams) {
      const nextState = payload.state ?? this.semanticState;
      const nextParams = clearParams
        ? {}
        : hasValidParams
          ? { ...(payload.params as Partial<Record<ParamId, number>>) }
          : nextState === 'idle'
            ? {}
            : this.persistentStateParams;
      this.setSemanticState(nextState, nextParams);
    }
    this.emitEvent('state', {
      requestId,
      state: this.semanticState,
    });
  }

  private setSemanticState(
    nextState: AgentSemanticState,
    nextParams: Partial<Record<ParamId, number>>
  ): void {
    const prevState = this.semanticState;
    const clearingIdleOverrides =
      nextState === 'idle' &&
      Object.keys(nextParams).length === 0 &&
      (prevState !== 'idle' || Object.keys(this.persistentStateParams).length > 0);
    if (clearingIdleOverrides) {
      this.enterBlendOut();
    }
    this.semanticState = nextState;
    this.stateStartedAtMs = performance.now();
    this.persistentStateParams = nextParams;
    if (prevState !== nextState) {
      this.hooks.onStateChange?.(nextState);
    }
  }

  private enterBlendOut(): void {
    if (this.paused) return;
    if (Object.keys(this.lastAppliedParams).length > 0) {
      this.blendOutParams = { ...this.lastAppliedParams };
      this.blendOutRemaining = BLEND_OUT_SEC;
    }
  }

  private async startClip(queued: QueuedClip): Promise<void> {
    if (this.disposed || this.paused) return;
    const seq = ++this.clipSeq;
    this.startingClip = true;
    this.startingClipReq = queued;
    const { requestId, payload, allowAudio, allowRecord } = queued;

    let clip: ActiveClip | null = null;
    try {
      // Build viseme timeline asynchronously if speech text is provided
      const speech = isPlainRecord(payload.speech)
        ? (payload.speech as AgentPerformRequest['speech'])
        : undefined;
      let visemeTimeline: VisemeTimeline | null = null;
      if (typeof speech?.text === 'string' && speech.text.trim().length > 0) {
        try {
          visemeTimeline = await buildVisemeTimeline(
            speech.text,
            sanitizeSpeechRate(speech.rate)
          );
        } catch {
          visemeTimeline = null;
        }
        // Guard against interrupt/pause/dispose while awaiting pinyin/viseme build
        if (this.disposed || this.paused || seq !== this.clipSeq) return;
      }

      // Apply declarative character, expression and prop updates only once the clip commits
      if (typeof payload.characterId === 'string' && payload.characterId) {
        this.hooks.onCharacter?.(payload.characterId);
      }
      if (typeof payload.expression === 'string' && payload.expression) {
        this.hooks.onExpression?.(payload.expression);
      }
      if (isPlainRecord(payload.props) && Object.keys(payload.props).length > 0) {
        this.hooks.onProps?.(payload.props as Record<string, boolean>);
        this.scheduleCapabilitiesNotify();
      }

      const keyframes = Array.isArray(payload.keyframes) ? payload.keyframes : [];
      const kfDur = getKeyframesDurationSec(keyframes);
      const visemeDur = visemeTimeline ? visemeTimeline.totalMs / 1000 : 0;
      const initialDur = resolveClipDurationSec(payload, kfDur, visemeDur);

      const hasExplicitHeadKeyframes = keyframes.some(
        (kf) =>
          kf?.params &&
          typeof kf.params === 'object' &&
          ('ParamAngleX' in kf.params || 'ParamAngleY' in kf.params || 'ParamAngleZ' in kf.params)
      );
      const hasExplicitEyeKeyframes = keyframes.some(
        (kf) =>
          kf?.params &&
          typeof kf.params === 'object' &&
          ('ParamEyeLOpen' in kf.params || 'ParamEyeROpen' in kf.params)
      );

      const hasAudioUrl = typeof speech?.audioUrl === 'string' && speech.audioUrl.trim().length > 0;
      const hasAudioBase64 =
        typeof speech?.audioBase64 === 'string' && speech.audioBase64.trim().length > 0;
      const willStartAudio = Boolean(allowAudio && (hasAudioUrl || hasAudioBase64));

      clip = {
        seq,
        requestId,
        payload,
        allowAudio,
        allowRecord,
        startedAtMs: performance.now(),
        durationSec: initialDur,
        visemeTimeline,
        hasExplicitHeadKeyframes,
        hasExplicitEyeKeyframes,
        audioEl: null,
        audioCtx: null,
        audioSource: null,
        audioCtxStateListener: null,
        analyser: null,
        analyserBuf: null,
        audioObjectUrl: null,
        audioStarting: willStartAudio,
        audioPlayTimer: null,
        cancelPlayStart: null,
        audioEnded: false,
        audioLastProgressSec: 0,
        audioLastProgressAtMs: performance.now(),
        audioStalledSinceMs: null,
        audioEventListeners: [],
        recorder: null,
        recordChunks: [],
        recordSpec: allowRecord && payload.record ? payload.record : null,
      };

      this.blendOutParams = null;
      this.blendOutRemaining = 0;
      this.smoothedMouth = { ...VISEME_SHAPES.REST };
      this.smoothedRms = 0;
      this.active = clip;
      this.startingClip = false;
      this.startingClipReq = null;

      // Optional canvas recording (primary client only)
      if (clip.recordSpec) {
        this.startRecording(clip, clip.recordSpec);
      }

      // Optional audio playback + AnalyserNode RMS (primary client only)
      let audioWarning: string | undefined;
      if (willStartAudio) {
        audioWarning = await this.startClipAudio(clip, seq);
        if (this.disposed || this.paused || seq !== this.clipSeq || this.active !== clip) {
          return;
        }
      }

      this.emitEvent('started', {
        requestId,
        queueLength: this.queue.length,
        state: speech ? 'speaking' : this.semanticState,
        detail: audioWarning,
      });
      this.scheduleCompletion(clip);
    } catch (err) {
      if (clip) {
        clip.audioStarting = false;
        if (this.active === clip) {
          this.active = null;
        }
        this.teardownClipResources(clip, false);
      }
      if (!this.disposed && !this.paused && seq === this.clipSeq) {
        this.startingClip = false;
        this.startingClipReq = null;
        const next = this.queue.shift();
        this.emitEvent('error', {
          requestId,
          queueLength: this.queue.length,
          detail: `Failed to start clip: ${err instanceof Error ? err.message : String(err)}`,
        });
        if (next) {
          void this.startClip(next);
        } else {
          this.enterBlendOut();
        }
      }
    } finally {
      if (seq === this.clipSeq) {
        this.startingClip = false;
        this.startingClipReq = null;
      }
    }
  }

  private getOrCreateAudioContext(): AudioContext | null {
    if (this.sharedAudioCtx && this.sharedAudioCtx.state !== 'closed') {
      return this.sharedAudioCtx;
    }
    const host = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const AudioCtxCtor = host.AudioContext || host.webkitAudioContext;
    if (!AudioCtxCtor) return null;
    this.sharedAudioCtx = new AudioCtxCtor();
    return this.sharedAudioCtx;
  }

  private async startClipAudio(clip: ActiveClip, seq: number): Promise<string | undefined> {
    try {
      const speech = isPlainRecord(clip.payload.speech)
        ? (clip.payload.speech as AgentPerformRequest['speech'])
        : undefined;
      if (!speech) return undefined;

      let audioSrc = typeof speech.audioUrl === 'string' ? speech.audioUrl.trim() : '';
      let objectUrl: string | null = null;

      if (!audioSrc && typeof speech.audioBase64 === 'string' && speech.audioBase64.trim().length > 0) {
        try {
          objectUrl = decodeBase64ToObjectUrl(speech.audioBase64, speech.audioMime ?? 'audio/wav');
          clip.audioObjectUrl = objectUrl;
          audioSrc = objectUrl;
        } catch (err) {
          return `Invalid audioBase64 payload: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (!audioSrc) return undefined;

      const audioEl = new Audio();
      audioEl.crossOrigin = 'anonymous';
      audioEl.preload = 'auto';
      audioEl.src = audioSrc;

      clip.audioEl = audioEl;

      const addAudioListener = (type: string, handler: EventListener) => {
        if (typeof audioEl.addEventListener === 'function') {
          audioEl.addEventListener(type, handler);
          clip.audioEventListeners.push({ type, handler });
        }
      };

      addAudioListener('loadedmetadata', () => {
        if (this.disposed || seq !== this.clipSeq || this.active !== clip) return;
        if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
          clip.durationSec = Math.max(clip.durationSec, audioEl.duration);
          if (clip.visemeTimeline && clip.visemeTimeline.totalMs > 0) {
            const factor = (audioEl.duration * 1000) / clip.visemeTimeline.totalMs;
            clip.visemeTimeline = scaleTimeline(clip.visemeTimeline, factor);
          }
        }
      });

      addAudioListener('ended', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          clip.audioEnded = true;
        }
      });

      addAudioListener('timeupdate', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          if (audioEl.currentTime > clip.audioLastProgressSec + 1e-4) {
            clip.audioLastProgressSec = audioEl.currentTime;
            clip.audioLastProgressAtMs = performance.now();
            clip.audioStalledSinceMs = null;
          }
        }
      });

      addAudioListener('playing', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          clip.audioLastProgressAtMs = performance.now();
          clip.audioStalledSinceMs = null;
        }
      });

      const onAudioStall = () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          if (clip.audioStalledSinceMs === null) {
            clip.audioStalledSinceMs = performance.now();
          }
        }
      };
      addAudioListener('stalled', onAudioStall);
      addAudioListener('waiting', onAudioStall);

      addAudioListener('error', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          this.emitEvent('error', {
            requestId: clip.requestId,
            detail: `Audio playback failed: ${audioEl.error?.message ?? 'unknown media error'}`,
          });
          clip.audioEnded = true;
          this.teardownAudioOnly(clip);
        }
      });

      // Attach Web Audio AnalyserNode for real-time RMS volume lip-sync using a shared
      // AudioContext. Resume with a bounded timeout before attaching MediaElementSource so
      // an autoplay-locked context neither deadlocks audioStarting nor silences <audio>.
      // If the device audio stack wakes up after the timeout, attach via `statechange`.
      try {
        const audioCtx = this.getOrCreateAudioContext();
        if (audioCtx) {
          clip.audioCtx = audioCtx;
          if (audioCtx.state === 'suspended') {
            await raceWithTimeout(audioCtx.resume(), AUDIO_RESUME_TIMEOUT_MS);
          }
          if (
            this.disposed ||
            this.paused ||
            seq !== this.clipSeq ||
            this.active !== clip ||
            clip.audioEnded ||
            audioEl.error
          ) {
            this.teardownAudioOnly(clip);
            return clip.audioEnded || audioEl.error
              ? 'Audio playback fallback (viseme-only): audio element failed to load'
              : undefined;
          }

          const attachAnalyser = () => {
            if (
              this.disposed ||
              this.paused ||
              seq !== this.clipSeq ||
              this.active !== clip ||
              clip.audioEnded ||
              clip.audioEl !== audioEl ||
              clip.analyser ||
              audioCtx.state !== 'running'
            ) {
              return;
            }
            const source = audioCtx.createMediaElementSource(audioEl);
            clip.audioSource = source;
            const analyser = audioCtx.createAnalyser();
            clip.analyser = analyser;
            analyser.fftSize = 1024;
            analyser.smoothingTimeConstant = 0.5;
            source.connect(analyser);
            analyser.connect(audioCtx.destination);
            clip.analyserBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
          };

          if (audioCtx.state === 'running') {
            attachAnalyser();
          } else if (typeof audioCtx.addEventListener === 'function') {
            const onStateChange = () => {
              if (audioCtx.state !== 'running') return;
              if (typeof audioCtx.removeEventListener === 'function') {
                audioCtx.removeEventListener('statechange', onStateChange);
              }
              if (clip.audioCtxStateListener === onStateChange) {
                clip.audioCtxStateListener = null;
              }
              try {
                attachAnalyser();
              } catch {
                // Fall back cleanly to direct <audio> playback if late Web Audio hookup fails
                this.detachClipAnalyser(clip);
              }
            };
            clip.audioCtxStateListener = onStateChange;
            audioCtx.addEventListener('statechange', onStateChange);
          }
        }
      } catch {
        // Fall back to direct <audio> playback without AnalyserNode if Web Audio fails
        this.detachClipAnalyser(clip);
      }

      if (this.disposed || this.paused || seq !== this.clipSeq || this.active !== clip) {
        this.teardownAudioOnly(clip);
        return undefined;
      }
      if (clip.audioEnded || audioEl.error) {
        clip.audioEnded = true;
        this.teardownAudioOnly(clip);
        return 'Audio playback fallback (viseme-only): audio element failed to load';
      }

      try {
        let timedOut = false;
        const playPromise = audioEl.play();
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (cb: () => void) => {
            if (settled) return;
            settled = true;
            if (clip.audioPlayTimer !== null) {
              globalThis.clearTimeout(clip.audioPlayTimer);
              clip.audioPlayTimer = null;
            }
            if (clip.cancelPlayStart === onCancel) {
              clip.cancelPlayStart = null;
            }
            cb();
          };
          const onCancel = () => finish(resolve);
          clip.cancelPlayStart = onCancel;
          clip.audioPlayTimer = globalThis.setTimeout(() => {
            timedOut = true;
            finish(resolve);
          }, AUDIO_PLAY_START_TIMEOUT_MS);
          Promise.resolve(playPromise).then(
            () => finish(resolve),
            (err) => finish(() => reject(err))
          );
        });
        if (this.disposed || this.paused || seq !== this.clipSeq || this.active !== clip) {
          this.teardownAudioOnly(clip);
          return undefined;
        }
        if (timedOut) {
          clip.audioEnded = true;
          this.teardownAudioOnly(clip);
          return `Audio playback fallback (viseme-only): audio play() timed out after ${AUDIO_PLAY_START_TIMEOUT_MS}ms`;
        }
        if (clip.audioEnded || audioEl.error) {
          clip.audioEnded = true;
          this.teardownAudioOnly(clip);
          return 'Audio playback fallback (viseme-only): audio element failed to load';
        }
        const nowMs = performance.now();
        clip.startedAtMs = nowMs;
        clip.audioLastProgressSec = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
        clip.audioLastProgressAtMs = nowMs;
        clip.audioStalledSinceMs = null;
        return undefined;
      } catch (err) {
        // Autoplay blocked or unreadable audio: clean up audio resources and gracefully continue viseme timeline
        clip.audioEnded = true;
        this.teardownAudioOnly(clip);
        return `Audio playback fallback (viseme-only): ${err instanceof Error ? err.message : String(err)}`;
      }
    } finally {
      if (clip.audioPlayTimer !== null) {
        globalThis.clearTimeout(clip.audioPlayTimer);
        clip.audioPlayTimer = null;
      }
      clip.cancelPlayStart = null;
      clip.audioStarting = false;
    }
  }

  private startRecording(clip: ActiveClip, spec: AgentRecordSpec): void {
    const canvas = this.hooks.getCanvas();
    if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      this.emitEvent('error', {
        requestId: clip.requestId,
        detail: 'Canvas MediaRecorder is unavailable in this environment',
      });
      return;
    }

    try {
      const fps = clamp(Math.round(spec.fps ?? 30), 15, 60);
      const stream = canvas.captureStream(fps);
      const mimeType = chooseRecordingMimeType(spec.mimeType);
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: spec.videoBitsPerSecond ?? 6_000_000,
      });
      clip.recorder = recorder;
      clip.recordChunks = [];
      clip.recordFailed = false;

      recorder.ondataavailable = (ev) => {
        if (clip.recordFailed) return;
        if (ev.data && ev.data.size > 0) {
          clip.recordChunks.push(ev.data);
        }
      };

      recorder.onerror = (ev) => {
        clip.recordFailed = true;
        clip.recordChunks = [];
        if (this.disposed) return;
        const err = (ev as { error?: unknown } | undefined)?.error;
        const detail = err instanceof Error ? err.message : err ? String(err) : 'MediaRecorder error';
        this.emitEvent('error', {
          requestId: clip.requestId,
          detail: `Recording failed: ${detail}`,
        });
      };

      recorder.start(250);
    } catch (err) {
      this.emitEvent('error', {
        requestId: clip.requestId,
        detail: `Failed to start recording: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private sampleActiveClip(
    clip: ActiveClip, working: ParamValues, dt: number, now: number, resumed: boolean
  ): void {
    const audioPlaying = !clip.audioStarting && isClipAudioStillRunning(clip);
    const elapsedSec = audioPlaying && clip.audioEl
      ? clip.audioEl.currentTime
      : Math.max(0, (now - clip.startedAtMs) / 1000);

    const frameApplied: Partial<Record<ParamId, number>> = {};

    // 1. Subtle alive speaking cadence when talking without explicit head keyframes
    if (clip.payload.speech && !clip.hasExplicitHeadKeyframes) {
      const speakMotion = sampleSemanticStateMotion('speaking', elapsedSec);
      for (const [k, v] of Object.entries(speakMotion)) {
        if (typeof v !== 'number') continue;
        const pid = k as ParamId;
        working[pid] = lerp(working[pid], v, 0.72);
        frameApplied[pid] = working[pid];
      }
    }

    // 2. Explicit parameter keyframes (highest authority for pose/face)
    if (Array.isArray(clip.payload.keyframes) && clip.payload.keyframes.length > 0) {
      const kfParams = evaluateAgentKeyframes(clip.payload.keyframes, elapsedSec);
      for (const [k, v] of Object.entries(kfParams)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const pid = k as ParamId;
        working[pid] = v;
        frameApplied[pid] = v;
      }
    }

    // 3. Lip-sync: fuse Web Audio AnalyserNode RMS + AIUEO viseme timeline
    const hasSpeech = Boolean(clip.visemeTimeline || clip.analyser);
    if (hasSpeech) {
      const mouthTarget: MouthShape = { ...VISEME_SHAPES.REST };

      if (clip.visemeTimeline) {
        const seg = findSegmentAt(clip.visemeTimeline, elapsedSec * 1000);
        const shape = seg ? VISEME_SHAPES[seg.viseme] : VISEME_SHAPES.REST;
        mouthTarget.open = shape.open;
        mouthTarget.form = shape.form;
        mouthTarget.funnel = shape.funnel;
        mouthTarget.pucker = shape.pucker;
      }

      if (clip.analyser && clip.analyserBuf) {
        clip.analyser.getByteTimeDomainData(clip.analyserBuf);
        let sumSq = 0;
        for (let i = 0; i < clip.analyserBuf.length; i++) {
          const norm = (clip.analyserBuf[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / clip.analyserBuf.length);
        const energy = clamp((rms - 0.015) * 5.2, 0, 1);
        const rmsAlpha = 1 - Math.exp(-(energy > this.smoothedRms ? 28 : 14) * dt);
        this.smoothedRms = resumed ? energy : lerp(this.smoothedRms, energy, rmsAlpha);

        if (clip.visemeTimeline) {
          // Modulate viseme openness by actual audio envelope so silent pauses close naturally
          mouthTarget.open = clamp(
            mouthTarget.open * (0.28 + 0.85 * this.smoothedRms),
            0,
            1
          );
          if (this.smoothedRms < 0.04) {
            mouthTarget.open *= 0.25;
          }
        } else {
          // Pure audio-only clip without text transcript
          mouthTarget.open = this.smoothedRms;
          mouthTarget.form = 0.25 + this.smoothedRms * 0.25;
          mouthTarget.funnel = this.smoothedRms * 0.35;
          mouthTarget.pucker = 0;
        }
      }

      const mAlpha = resumed ? 1 : 1 - Math.exp(-20 * dt);
      this.smoothedMouth.open = lerp(this.smoothedMouth.open, mouthTarget.open, mAlpha);
      this.smoothedMouth.form = lerp(this.smoothedMouth.form, mouthTarget.form, mAlpha);
      this.smoothedMouth.funnel = lerp(this.smoothedMouth.funnel, mouthTarget.funnel, mAlpha);
      this.smoothedMouth.pucker = lerp(this.smoothedMouth.pucker, mouthTarget.pucker, mAlpha);

      working.ParamMouthOpenY = this.smoothedMouth.open;
      working.ParamMouthForm = this.smoothedMouth.form;
      working.ParamMouthFunnel = this.smoothedMouth.funnel;
      working.ParamMouthPucker = this.smoothedMouth.pucker;

      frameApplied.ParamMouthOpenY = working.ParamMouthOpenY;
      frameApplied.ParamMouthForm = working.ParamMouthForm;
      frameApplied.ParamMouthFunnel = working.ParamMouthFunnel;
      frameApplied.ParamMouthPucker = working.ParamMouthPucker;

      // Clear residual tracked lip press/shrug/reveal during speech lip-sync unless explicitly keyframed.
      for (let i = 0; i < FINE_MOUTH_PARAMS.length; i++) {
        const fineKey = FINE_MOUTH_PARAMS[i];
        if (frameApplied[fineKey] === undefined) {
          working[fineKey] = 0;
          frameApplied[fineKey] = 0;
        }
      }
    }

    this.lastAppliedParams = frameApplied;

    this.checkCompletion(clip, elapsedSec);
  }

  private checkCompletion(clip: ActiveClip, elapsedSec: number): void {
    let effectiveElapsedSec = elapsedSec;
    if (clip.audioEl && !clip.audioStarting && !clip.audioEnded) {
      if (clip.audioEl.error || clip.audioEl.ended) {
        clip.audioEnded = true;
      } else {
        const nowMs = performance.now();
        const curTime = Number.isFinite(clip.audioEl.currentTime) ? clip.audioEl.currentTime : 0;
        if (curTime > clip.audioLastProgressSec + 1e-4) {
          clip.audioLastProgressSec = curTime;
          clip.audioLastProgressAtMs = nowMs;
          clip.audioStalledSinceMs = null;
        } else {
          const stalledForMs =
            clip.audioStalledSinceMs !== null
              ? nowMs - clip.audioStalledSinceMs
              : nowMs - clip.audioLastProgressAtMs;
          if (stalledForMs >= AUDIO_STALL_TIMEOUT_MS) {
            clip.audioEnded = true;
            this.teardownAudioOnly(clip);
            effectiveElapsedSec = Math.max(0, (nowMs - clip.startedAtMs) / 1000);
            this.emitEvent('error', {
              requestId: clip.requestId,
              detail: 'Audio playback stalled; completing via viseme clock',
            });
          }
        }
      }
    }
    const audioStillRunning = isClipAudioStillRunning(clip);
    const timeFinished = !Number.isFinite(clip.durationSec) || effectiveElapsedSec >= clip.durationSec;
    if (timeFinished && !audioStillRunning) {
      this.finishActiveClip(clip);
    }
  }

  private finishActiveClip(clip: ActiveClip): void {
    if (this.active !== clip) return;
    this.active = null;
    this.teardownClipResources(clip, true);

    const next = this.queue.shift();
    this.emitEvent('done', {
      requestId: clip.requestId,
      queueLength: this.queue.length,
      state: next ? 'speaking' : this.semanticState,
    });

    if (next) {
      void this.startClip(next);
    } else {
      this.enterBlendOut();
    }
  }

  private detachClipAnalyser(clip: ActiveClip): void {
    const audioCtx = clip.audioCtx;
    const stateListener = clip.audioCtxStateListener;
    clip.audioCtxStateListener = null;
    if (audioCtx && stateListener && typeof audioCtx.removeEventListener === 'function') {
      audioCtx.removeEventListener('statechange', stateListener);
    }
    const audioSource = clip.audioSource;
    clip.audioSource = null;
    if (audioSource) {
      try {
        audioSource.disconnect();
      } catch {
        // ignore
      }
    }
    const analyser = clip.analyser;
    clip.analyser = null;
    clip.analyserBuf = null;
    if (analyser) {
      try {
        analyser.disconnect();
      } catch {
        // ignore
      }
    }
  }

  private teardownAudioOnly(clip: ActiveClip): void {
    if (clip.audioPlayTimer !== null) {
      globalThis.clearTimeout(clip.audioPlayTimer);
      clip.audioPlayTimer = null;
    }
    const cancelPlayStart = clip.cancelPlayStart;
    clip.cancelPlayStart = null;
    cancelPlayStart?.();
    const audioEl = clip.audioEl;
    const listeners = clip.audioEventListeners.splice(0);
    clip.audioEl = null;
    if (audioEl) {
      for (const { type, handler } of listeners) {
        try {
          audioEl.removeEventListener?.(type, handler);
        } catch {
          // ignore
        }
      }
      try {
        audioEl.pause();
        audioEl.src = '';
      } catch {
        // ignore
      }
    }
    const audioCtx = clip.audioCtx;
    this.detachClipAnalyser(clip);
    clip.audioCtx = null;
    if (audioCtx && audioCtx !== this.sharedAudioCtx) {
      void audioCtx.close().catch(() => undefined);
    }
    const objectUrl = clip.audioObjectUrl;
    clip.audioObjectUrl = null;
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }

  private teardownClipResources(clip: ActiveClip, uploadRecording: boolean): void {
    this.cancelCompletionTimer(clip);
    this.teardownAudioOnly(clip);

    const recorder = clip.recorder;
    const recordSpec = clip.recordSpec;
    clip.recorder = null;
    clip.recordSpec = null;

    if (!recorder) return;

    if (uploadRecording && recordSpec && recorder.state !== 'inactive') {
      const requestId = clip.requestId;
      recorder.onstop = () => {
        const chunks = clip.recordChunks;
        clip.recordChunks = [];
        if (clip.recordFailed) return;
        if (chunks.length === 0) {
          if (!this.disposed) {
            this.emitEvent('error', {
              requestId,
              detail: 'Recording produced no data',
            });
          }
          return;
        }
        const blob = new Blob(chunks, {
          type: recorder.mimeType || 'video/webm',
        });
        void this.uploadExportBlob(requestId, recordSpec.outputPath, blob);
      };
      try {
        recorder.stop();
      } catch (err) {
        recorder.onstop = null;
        clip.recordChunks = [];
        if (!this.disposed) {
          this.emitEvent('error', {
            requestId,
            detail: `Failed to stop recording: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    } else {
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      clip.recordChunks = [];
    }
  }

  private async uploadExportBlob(
    requestId: string,
    outputPath: string,
    blob: Blob
  ): Promise<void> {
    if (this.disposed) return;
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), UPLOAD_EXPORT_TIMEOUT_MS);
    try {
      const res = await fetch(
        `/api/agent/upload-export?path=${encodeURIComponent(outputPath)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'video/webm' },
          body: blob,
          signal: controller.signal,
        }
      );
      if (this.disposed) return;
      if (!res.ok) {
        const text = await res.text().catch(() => `HTTP ${res.status}`);
        if (this.disposed) return;
        this.emitEvent('error', {
          requestId,
          detail: `Export upload failed: ${text}`,
        });
        return;
      }
      const data = (await res.json()) as { outputPath?: string };
      if (this.disposed) return;
      this.emitEvent('exported', {
        requestId,
        outputPath: data.outputPath ?? outputPath,
      });
    } catch (err) {
      if (this.disposed) return;
      const detail = controller.signal.aborted
        ? `Export upload timed out after ${UPLOAD_EXPORT_TIMEOUT_MS}ms`
        : `Export upload error: ${err instanceof Error ? err.message : String(err)}`;
      this.emitEvent('error', {
        requestId,
        detail,
      });
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
}
