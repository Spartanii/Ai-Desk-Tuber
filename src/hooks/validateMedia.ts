export type MediaKind = 'image' | 'audio';
export type MediaFactory = (type: MediaKind) => HTMLImageElement | HTMLAudioElement;

const createMedia: MediaFactory = (type) => (type === 'image' ? new Image() : new Audio());

// Some browsers never fire canplay on a detached Audio, so valid metadata is accepted once the
// decoder has had METADATA_GRACE_MS to report an error (a container can parse while its codec
// cannot be decoded). Infinity (e.g. MediaRecorder WebM) or 0 is not proof; keep waiting for canplay/error.
const METADATA_GRACE_MS = 1500;

function hasPlayableDuration(audio: HTMLAudioElement): boolean {
  return !audio.error && Number.isFinite(audio.duration) && audio.duration > 0;
}

// Probe a candidate separately so bad files never replace working media.
export function validateMedia(
  url: string,
  type: MediaKind,
  create: MediaFactory = createMedia,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const media = create(type);
    const audio = type === 'audio' ? (media as HTMLAudioElement) : null;
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), 12_000);
    let grace: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    function finish(valid: boolean) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', onAbort);
      media.onerror = null;
      if (audio) {
        audio.oncanplay = null;
        audio.onloadedmetadata = null;
        audio.removeAttribute('src');
        audio.load();
      } else {
        media.onload = null;
        media.src = '';
      }
      resolve(valid);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    media.onerror = () => finish(false);
    if (audio) {
      audio.preload = 'auto';
      audio.oncanplay = () => finish(true);
      audio.onloadedmetadata = () => {
        if (!hasPlayableDuration(audio) || grace !== undefined) return;
        grace = setTimeout(() => finish(hasPlayableDuration(audio)), METADATA_GRACE_MS);
      };
    } else {
      const image = media as HTMLImageElement;
      image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0);
    }
    media.src = url;
  });
}
