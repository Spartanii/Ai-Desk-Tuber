export interface VideoTrackLike {
  readonly readyState?: string;
}

export interface MediaStreamLike {
  getVideoTracks?: () => readonly VideoTrackLike[];
}

export interface ForegroundVideoLike {
  readonly srcObject?: unknown;
  readonly paused?: boolean;
  readonly ended?: boolean;
  play?: () => Promise<unknown> | void;
}

export type ForegroundWebcamState = 'ok' | 'resume-video' | 'track-ended';

/**
 * Returns true when `stream` contains at least one live video track.
 * Muted tracks remain live because hardware shutters and OS interruptions can unmute them.
 */
export function hasLiveVideoTrack(stream: unknown): boolean {
  if (!stream || typeof stream !== 'object') return false;
  const getVideoTracks = (stream as MediaStreamLike).getVideoTracks;
  if (typeof getVideoTracks !== 'function') return false;
  const tracks = getVideoTracks.call(stream);
  if (!Array.isArray(tracks)) return false;
  return tracks.some((track) => track?.readyState === 'live');
}

/**
 * Inspects an active webcam `<video>` element when returning to the foreground so browsers
 * that silently killed or detached a track while hidden do not leave tracking stuck active.
 */
export function inspectForegroundWebcamState(input: {
  running: boolean;
  starting: boolean;
  hidden: boolean;
  video: ForegroundVideoLike | null | undefined;
  /** False while a video element swap (PiP / mobile / HoloCard) has not yet attached the live stream. */
  attached?: boolean;
}): ForegroundWebcamState {
  if (
    !input.running ||
    input.starting ||
    input.hidden ||
    !input.video ||
    input.attached === false
  ) {
    return 'ok';
  }
  if (input.video.ended === true || !hasLiveVideoTrack(input.video.srcObject)) {
    return 'track-ended';
  }
  if (input.video.paused === true) {
    return 'resume-video';
  }
  return 'ok';
}

/**
 * Returns true when an `attachVideo` failure should tear down the active webcam session.
 * Ignores stale targets, intentional stops, and transient `play()` rejections on live tracks.
 */
export function shouldEscalateAttachError(input: {
  matchesCurrentTarget: boolean;
  running: boolean;
  starting: boolean;
  video: ForegroundVideoLike | null | undefined;
}): boolean {
  if (!input.matchesCurrentTarget || (!input.running && !input.starting)) {
    return false;
  }
  return !hasLiveVideoTrack(input.video?.srcObject);
}

/**
 * Evaluates liveness right before committing `webcamRunning = true`.
 * If a PiP/layout toggle swapped the target `<video>` mid-startup before `attachVideo` finished,
 * keeps the session alive when the originally started, previously attached, or in-flight attach
 * `<video>` still carries a live track.
 */
export function resolveStartupWebcamCommit<TVideo extends ForegroundVideoLike>(input: {
  startedVideo: TVideo;
  currentTarget: TVideo | null | undefined;
  previouslyAttached?: TVideo | null;
  pendingAttachTarget?: TVideo | null;
}): { ok: boolean; attachedTarget: TVideo | null } {
  if (input.currentTarget && hasLiveVideoTrack(input.currentTarget.srcObject)) {
    return { ok: true, attachedTarget: input.currentTarget };
  }
  if (
    (input.currentTarget !== input.startedVideo &&
      hasLiveVideoTrack(input.startedVideo.srcObject)) ||
    (input.previouslyAttached &&
      input.previouslyAttached !== input.currentTarget &&
      hasLiveVideoTrack(input.previouslyAttached.srcObject)) ||
    (input.pendingAttachTarget &&
      input.pendingAttachTarget !== input.currentTarget &&
      hasLiveVideoTrack(input.pendingAttachTarget.srcObject))
  ) {
    return { ok: true, attachedTarget: null };
  }
  return { ok: false, attachedTarget: null };
}
