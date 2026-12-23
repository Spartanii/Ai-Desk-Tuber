/// <reference types="vite/client" />
import { DEFAULT_CHARACTER_ID } from '../characters/registry';
import type {
  PetBridgeMessage,
  PetCommandAction,
  PetRuntimeStatus,
  PetSyncState,
} from '../types/petBridge';

export const UNAVAILABLE_PET_STATUS: PetRuntimeStatus = {
  available: false,
  open: false,
  visible: false,
  clickThroughLocked: false,
  captureProtected: false,
  captureProtectionSupported: false,
  characterId: DEFAULT_CHARACTER_ID,
  webcamActive: false,
  audioActive: false,
  electronAvailable: false,
};

async function parseJsonIfPresent(res: Response): Promise<Record<string, unknown> | null> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    const data = await res.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function fetchPetStatus(): Promise<PetRuntimeStatus> {
  // Bridge plugin only exists in Vite dev server; skip network probe in production/static builds
  if (!import.meta.env.DEV) {
    return UNAVAILABLE_PET_STATUS;
  }
  try {
    const res = await fetch('/api/pet/status', { cache: 'no-store' });
    if (!res.ok) return UNAVAILABLE_PET_STATUS;
    const data = await parseJsonIfPresent(res);
    if (!data || data.available !== true) return UNAVAILABLE_PET_STATUS;
    return {
      available: true,
      open: Boolean(data.open),
      visible: Boolean(data.visible),
      clickThroughLocked: Boolean(data.clickThroughLocked),
      captureProtected: Boolean(data.captureProtected),
      captureProtectionSupported: data.captureProtectionSupported !== false,
      characterId: typeof data.characterId === 'string' ? data.characterId : DEFAULT_CHARACTER_ID,
      webcamActive: Boolean(data.webcamActive),
      audioActive: Boolean(data.audioActive),
      electronAvailable: data.electronAvailable !== false,
    };
  } catch {
    return UNAVAILABLE_PET_STATUS;
  }
}

export async function requestOpenPet(
  state: PetSyncState
): Promise<{ ok: boolean; status?: PetRuntimeStatus; error?: string }> {
  if (!import.meta.env?.DEV) {
    return { ok: false, error: 'DEV_ONLY' };
  }
  try {
    const res = await fetch('/api/pet/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state }),
    });
    const data = await parseJsonIfPresent(res);
    if (!data) {
      return { ok: false, error: `HTTP_${res.status}` };
    }
    return {
      ok: Boolean(data.ok) && res.ok,
      status: data.status as PetRuntimeStatus | undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function requestClosePet(): Promise<{
  ok: boolean;
  status?: PetRuntimeStatus;
  error?: string;
}> {
  if (!import.meta.env?.DEV) {
    return { ok: false, error: 'DEV_ONLY' };
  }
  try {
    const res = await fetch('/api/pet/close', { method: 'POST' });
    const data = await parseJsonIfPresent(res);
    return {
      ok: Boolean(data?.ok) && res.ok,
      status: data?.status as PetRuntimeStatus | undefined,
    };
  } catch {
    return { ok: false };
  }
}

export async function requestPetCommand(
  action: PetCommandAction
): Promise<{ ok: boolean; status?: PetRuntimeStatus; error?: string }> {
  if (!import.meta.env?.DEV) {
    return { ok: false, error: 'DEV_ONLY' };
  }
  try {
    const res = await fetch('/api/pet/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const data = await parseJsonIfPresent(res);
    return {
      ok: Boolean(data?.ok) && res.ok,
      status: data?.status as PetRuntimeStatus | undefined,
    };
  } catch {
    return { ok: false };
  }
}

const MAX_CONSECUTIVE_RECONNECT_FAILURES = 6;

export class PetBridgeSocket {
  private readonly role: 'studio' | 'pet';
  private readonly onMessage: (msg: PetBridgeMessage) => void;
  private readonly onConnectionChange?: (connected: boolean) => void;
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private retryDelayMs = 600;
  private consecutiveFailures = 0;
  private reconnectPaused = false;
  private visibilityListener: (() => void) | null = null;
  private pendingQueue: PetBridgeMessage[] = [];

  constructor(
    role: 'studio' | 'pet',
    onMessage: (msg: PetBridgeMessage) => void,
    onConnectionChange?: (connected: boolean) => void
  ) {
    this.role = role;
    this.onMessage = onMessage;
    this.onConnectionChange = onConnectionChange;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.visibilityListener = () => {
        if (!document.hidden && this.reconnectPaused && !this.disposed && !this.ws) {
          this.reconnect();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }
    this.connect();
  }

  private getWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/pet-ws?role=${this.role}`;
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_RECONNECT_FAILURES) {
      this.reconnectPaused = true;
      return;
    }
    this.consecutiveFailures += 1;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(4000, Math.round(this.retryDelayMs * 1.5));
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  public reconnect(): void {
    if (this.disposed) return;
    this.reconnectPaused = false;
    this.consecutiveFailures = 0;
    this.retryDelayMs = 600;
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.connect();
  }

  private connect(): void {
    if (this.disposed) return;
    try {
      const ws = new WebSocket(this.getWsUrl());
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) return;
        this.retryDelayMs = 600;
        this.consecutiveFailures = 0;
        this.reconnectPaused = false;
        this.onConnectionChange?.(true);
        const queued = this.pendingQueue.splice(0, this.pendingQueue.length);
        for (const msg of queued) {
          this.send(msg);
        }
      });

      ws.addEventListener('message', (event) => {
        if (this.disposed || this.ws !== ws) return;
        try {
          const parsed = JSON.parse(String(event.data)) as PetBridgeMessage;
          if (parsed && typeof parsed.type === 'string') {
            this.onMessage(parsed);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.disposed) return;
        this.onConnectionChange?.(false);
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
    } catch {
      this.ws = null;
      this.onConnectionChange?.(false);
      this.scheduleReconnect();
    }
  }

  public send(msg: PetBridgeMessage): void {
    if (this.disposed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // Ignore transient send errors
      }
      return;
    }
    // Keep only non-high-frequency messages queued before connection opens
    if (msg.type !== 'frame:params' && msg.type !== 'pet:telemetry') {
      if (this.pendingQueue.length >= 16) {
        this.pendingQueue.shift();
      }
      this.pendingQueue.push(msg);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.reconnectPaused = false;
    if (this.visibilityListener && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.pendingQueue = [];
  }
}
