/**
 * Shared per-`<audio>` Web Audio graph cache for Studio music engines.
 *
 * A browser throws `InvalidStateError` if `createMediaElementSource(audioEl)` is called
 * twice on the same `HTMLAudioElement`. Sharing one cached `AudioContext` + source node
 * between `MusicBeatGrooveController` and `SingingLipSyncController` keeps the main playback
 * path (`source -> analyser -> ctx.destination`) always connected so toggling either feature
 * never silences or double-amplifies audio.
 *
 * The stereo Mid/Side side-chain (`Mid = 0.5*(L+R)`, `Side = 0.5*(L-R)`) is created lazily
 * only when singing lip sync attaches, and is never routed to `ctx.destination`.
 */

export interface MidSideAudioBranch {
  upmix: GainNode;
  splitter: ChannelSplitterNode;
  midSum: GainNode;
  sideSum: GainNode;
  invR: GainNode;
  midAnalyser: AnalyserNode;
  sideAnalyser: AnalyserNode;
}

export interface CachedMediaAudioGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  analyser: AnalyserNode;
  audioEl: HTMLAudioElement;
  midSide: MidSideAudioBranch | null;
  midSideFailed: boolean;
}

const MEDIA_AUDIO_GRAPH_CACHE = new WeakMap<HTMLAudioElement, CachedMediaAudioGraph>();
const UNUSABLE_AUDIO_ELEMENTS = new WeakSet<HTMLAudioElement>();

/**
 * Acquire (or reuse) the cached Web Audio graph for `audioEl`.
 * Returns `null` if Web Audio is unavailable, the context was closed, or binding failed.
 */
export function acquireMediaAudioGraph(audioEl: HTMLAudioElement): CachedMediaAudioGraph | null {
  if (UNUSABLE_AUDIO_ELEMENTS.has(audioEl)) return null;

  const cached = MEDIA_AUDIO_GRAPH_CACHE.get(audioEl);
  if (cached) {
    if (cached.ctx.state === 'closed') {
      UNUSABLE_AUDIO_ELEMENTS.add(audioEl);
      MEDIA_AUDIO_GRAPH_CACHE.delete(audioEl);
      return null;
    }
    return cached;
  }

  let ctx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let source: MediaElementAudioSourceNode | null = null;
  let sourceBindAttempted = false;
  try {
    const host = globalThis as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = host.AudioContext ?? host.webkitAudioContext;
    if (!Ctor) return null;

    ctx = new Ctor();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.55;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -18;

    sourceBindAttempted = true;
    source = ctx.createMediaElementSource(audioEl);
    source.connect(analyser);
    analyser.connect(ctx.destination);

    if (typeof ctx.addEventListener === 'function') {
      const boundCtx = ctx;
      let resumeInFlight = false;
      let lastResumeAttemptAt = 0;
      const RESUME_COOLDOWN_MS = 1000;
      const onStateChange = () => {
        if (boundCtx.state === 'closed') {
          if (typeof boundCtx.removeEventListener === 'function') {
            boundCtx.removeEventListener('statechange', onStateChange);
          }
          UNUSABLE_AUDIO_ELEMENTS.add(audioEl);
          MEDIA_AUDIO_GRAPH_CACHE.delete(audioEl);
          return;
        }
        if (boundCtx.state === 'running') {
          lastResumeAttemptAt = 0;
          return;
        }
        if (
          boundCtx.state === 'suspended' &&
          !audioEl.paused &&
          !audioEl.ended &&
          !audioEl.error &&
          !resumeInFlight
        ) {
          const now = Date.now();
          if (lastResumeAttemptAt > 0 && now - lastResumeAttemptAt < RESUME_COOLDOWN_MS) return;
          lastResumeAttemptAt = now;
          resumeInFlight = true;
          try {
            const p = boundCtx.resume();
            if (p && typeof p.then === 'function') {
              void p.then(
                () => {
                  resumeInFlight = false;
                  if (boundCtx.state === 'running') {
                    lastResumeAttemptAt = 0;
                  }
                },
                () => {
                  resumeInFlight = false;
                }
              );
            } else {
              resumeInFlight = false;
            }
          } catch {
            resumeInFlight = false;
          }
        }
      };
      ctx.addEventListener('statechange', onStateChange);
    }

    const graph: CachedMediaAudioGraph = {
      ctx,
      source,
      analyser,
      audioEl,
      midSide: null,
      midSideFailed: false,
    };
    MEDIA_AUDIO_GRAPH_CACHE.set(audioEl, graph);
    return graph;
  } catch {
    if (source && typeof source.disconnect === 'function') {
      try {
        source.disconnect();
      } catch {
        // ignore partial disconnect failures
      }
    }
    if (analyser && typeof analyser.disconnect === 'function') {
      try {
        analyser.disconnect();
      } catch {
        // ignore partial disconnect failures
      }
    }
    if (ctx && typeof ctx.close === 'function') {
      try {
        const p = ctx.close();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {});
        }
      } catch {
        // ignore close failures
      }
    }
    if (sourceBindAttempted) {
      UNUSABLE_AUDIO_ELEMENTS.add(audioEl);
    }
    return null;
  }
}

/**
 * Lazily attach the parallel stereo Mid/Side analysis side-chain to an existing graph.
 * Never connects to `ctx.destination` so playback gain and stereo image stay untouched.
 */
export function ensureMidSideBranch(graph: CachedMediaAudioGraph): MidSideAudioBranch | null {
  if (graph.midSide) return graph.midSide;
  if (graph.midSideFailed || graph.ctx.state === 'closed') return null;

  const { ctx, source } = graph;
  if (
    typeof ctx.createChannelSplitter !== 'function' ||
    typeof ctx.createGain !== 'function' ||
    typeof ctx.createAnalyser !== 'function'
  ) {
    graph.midSideFailed = true;
    return null;
  }

  const created: AudioNode[] = [];
  let upmixNode: GainNode | null = null;
  let sourceConnected = false;
  try {
    // Explicit stereo speaker up-mix ensures 1-channel mono tracks duplicate to
    // (L=M, R=M) -> (Mid=M, Side=0) instead of feeding (L=M, R=0) into the splitter.
    const upmix = ctx.createGain();
    upmixNode = upmix;
    created.push(upmix);
    upmix.gain.value = 1;
    upmix.channelCount = 2;
    upmix.channelCountMode = 'explicit';
    upmix.channelInterpretation = 'speakers';

    const splitter = ctx.createChannelSplitter(2);
    created.push(splitter);
    const midSum = ctx.createGain();
    created.push(midSum);
    midSum.gain.value = 0.5;
    const sideSum = ctx.createGain();
    created.push(sideSum);
    sideSum.gain.value = 0.5;
    const invR = ctx.createGain();
    created.push(invR);
    invR.gain.value = -1;

    const midAnalyser = ctx.createAnalyser();
    created.push(midAnalyser);
    midAnalyser.fftSize = 2048;
    midAnalyser.smoothingTimeConstant = 0.35;
    midAnalyser.minDecibels = -85;
    midAnalyser.maxDecibels = -18;

    const sideAnalyser = ctx.createAnalyser();
    created.push(sideAnalyser);
    sideAnalyser.fftSize = 2048;
    sideAnalyser.smoothingTimeConstant = 0.35;
    sideAnalyser.minDecibels = -85;
    sideAnalyser.maxDecibels = -18;

    // Parallel analysis branch only (never routed to destination).
    source.connect(upmix);
    sourceConnected = true;
    upmix.connect(splitter);
    splitter.connect(midSum, 0);
    splitter.connect(midSum, 1);
    midSum.connect(midAnalyser);

    splitter.connect(sideSum, 0);
    splitter.connect(invR, 1);
    invR.connect(sideSum);
    sideSum.connect(sideAnalyser);

    const branch: MidSideAudioBranch = {
      upmix,
      splitter,
      midSum,
      sideSum,
      invR,
      midAnalyser,
      sideAnalyser,
    };
    graph.midSide = branch;
    return branch;
  } catch {
    if (sourceConnected && upmixNode && typeof source.disconnect === 'function') {
      try {
        source.disconnect(upmixNode);
      } catch {
        // ignore partial disconnect failures
      }
    }
    for (const node of created) {
      try {
        if (typeof node.disconnect === 'function') {
          node.disconnect();
        }
      } catch {
        // ignore partial disconnect failures
      }
    }
    graph.midSideFailed = true;
    return null;
  }
}

/**
 * Resume a bound AudioContext if suspended so playback is never silently muted
 * after toggling groove or singing lip sync off -> pause -> play.
 */
export function resumeMediaAudioGraph(graph: CachedMediaAudioGraph | null): void {
  if (graph && graph.ctx.state === 'suspended') {
    void graph.ctx.resume().catch(() => undefined);
  }
}
