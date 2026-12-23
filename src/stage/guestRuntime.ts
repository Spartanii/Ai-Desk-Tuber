import { loadCharacterRigWithFallback } from '../characters/remoteRigLoader';
import type { CharacterPack } from '../characters/types';
import { Live2DPhysicsEngine, Live2DWebGLRenderer } from 'banana-live2d-player';
import {
  createDefaultParams,
  type ParamValues,
  type PhysicsConfig,
  type PhysicsExternalForce,
  type RenderOptions,
  type RigManifest,
} from '../types/live2d';
import { applyActorView, applyLookShift, mirrorParams, type GuestActor } from './cast';

interface ManifestProbeRenderer {
  getManifest(): RigManifest | null;
  getPartBasePositions(partId: string): Float32Array | null;
}

/**
 * Returns true when `renderer` still holds `manifest` and its uploaded part data.
 * Checking part presence guards against context loss even when `getManifest()` is not cleared.
 */
export function isRendererManifestActive(
  renderer: ManifestProbeRenderer | null | undefined,
  manifest: RigManifest | null | undefined
): boolean {
  if (!renderer || !manifest || renderer.getManifest() !== manifest) return false;
  return manifest.parts.length === 0 || renderer.getPartBasePositions(manifest.parts[0].id) !== null;
}

/**
 * Returns true when `renderer` still holds an active rig for `packId` with uploaded part data.
 */
export function isRendererPackActive(
  renderer: ManifestProbeRenderer | null | undefined,
  packId: string | null | undefined
): boolean {
  if (!renderer || !packId) return false;
  const manifest = renderer.getManifest();
  if (!manifest || manifest.packId !== packId) return false;
  return manifest.parts.length === 0 || renderer.getPartBasePositions(manifest.parts[0].id) !== null;
}

/**
 * One guest character on the shared stage: its own canvas, WebGL2 renderer and physics engine.
 * The studio's frame loop calls `step` once per frame with the live control frame; nothing in
 * here allocates per frame.
 */
export class GuestActorRuntime {
  private readonly canvas: HTMLCanvasElement;
  private renderer: Live2DWebGLRenderer | null = null;
  private readonly physics = new Live2DPhysicsEngine();
  /** Last control frame this actor followed; replayed while the actor is unlinked. */
  private readonly held = createDefaultParams();
  private readonly scratch = createDefaultParams();
  private readonly view: RenderOptions = {
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    head9AxisEnabled: true,
    backgroundStyle: 'transparent',
    zoom: 1,
    panX: 0,
    panY: 0,
  };
  private loadController: AbortController | null = null;
  private loadSeq = 0;
  private ready = false;
  private disposed = false;

  private readonly handleContextLost = (): void => {
    this.loadController?.abort();
    this.loadController = null;
    this.loadSeq++;
    this.ready = false;
  };

  constructor(canvas: HTMLCanvasElement, onContextRestored: () => void) {
    this.canvas = canvas;
    this.renderer = new Live2DWebGLRenderer(canvas, {
      onContextRestored: () => {
        this.loadController?.abort();
        this.loadController = null;
        this.loadSeq++;
        this.ready = false;
        onContextRestored();
      },
    });
    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('webglcontextlost', this.handleContextLost);
    }
  }

  public isReady(): boolean {
    return this.ready && !this.disposed && Boolean(this.renderer);
  }

  public getLoadSeq(): number {
    return this.loadSeq;
  }

  public isLoadCurrent(seq: number): boolean {
    return !this.disposed && seq === this.loadSeq;
  }

  public async load(pack: CharacterPack): Promise<void> {
    const renderer = this.renderer;
    if (!renderer) return;
    this.loadController?.abort();
    const controller = new AbortController();
    this.loadController = controller;
    const seq = ++this.loadSeq;
    this.ready = false;
    try {
      const loaded = await loadCharacterRigWithFallback({
        pack,
        signal: controller.signal,
        shouldAbort: () => this.disposed || seq !== this.loadSeq,
        loadIntoRenderer: (manifest) => renderer.loadRig(manifest, pack.render, controller.signal),
      });
      if (!loaded || this.disposed || seq !== this.loadSeq) return;
      const { manifest } = loaded;
      // Guard against a context loss that cleared uploaded parts while loadRig was finishing.
      if (this.renderer !== renderer || !isRendererManifestActive(renderer, manifest)) return;
      const parts: Record<string, { visible: boolean; opacity: number }> = {};
      for (const p of manifest.parts) parts[p.id] = { visible: p.visible, opacity: p.opacity };
      renderer.updatePartState(parts);
      this.physics.setChains(manifest.physics, manifest.physicsFps);
      this.physics.setHeadRange(manifest.headRange);
      this.physics.setHairTuning(pack.render.hairPhysics);
      this.physics.reset();
      if (this.disposed || seq !== this.loadSeq || !isRendererManifestActive(renderer, manifest)) return;
      this.ready = true;
    } finally {
      if (this.loadController === controller) {
        this.loadController = null;
      }
    }
  }

  /**
   * @param frame    live control frame (pre-physics); never mutated
   * @param stageView stage-level zoom / pan before any per-actor offset
   * @param lookAtCursor true in cursor-follow mode: the actor looks at the pointer from its own spot
   */
  public step(
    dt: number,
    frame: ParamValues,
    actor: GuestActor,
    stageView: RenderOptions,
    physicsConfig: PhysicsConfig,
    allowAutoBlink: boolean,
    externalForce: PhysicsExternalForce | undefined,
    lookAtCursor: boolean
  ): void {
    const renderer = this.renderer;
    if (!renderer || !this.ready) return;

    let input = this.held;
    let autoBlink = true;
    if (actor.linked) {
      if (actor.mirror) mirrorParams(frame, this.scratch);
      else Object.assign(this.scratch, frame);
      if (lookAtCursor) {
        const shift = actor.offsetX * stageView.zoom;
        applyLookShift(this.scratch, actor.mirror ? -shift : shift);
      }
      Object.assign(this.held, this.scratch);
      input = this.scratch;
      autoBlink = allowAutoBlink;
    }

    const finalParams = this.physics.update(
      dt,
      input,
      physicsConfig,
      autoBlink,
      actor.linked ? externalForce : undefined
    );
    renderer.render(finalParams, applyActorView(stageView, actor, this.view));
  }

  public dispose(): void {
    this.disposed = true;
    this.loadController?.abort();
    this.loadController = null;
    this.loadSeq++;
    this.ready = false;
    if (typeof this.canvas.removeEventListener === 'function') {
      this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    }
    this.renderer?.dispose();
    this.renderer = null;
  }
}

/** Live runtimes keyed by `GuestActor.key`; owned by App, filled by `GuestActorCanvas`. */
export type GuestRuntimeRegistry = Map<string, GuestActorRuntime>;
