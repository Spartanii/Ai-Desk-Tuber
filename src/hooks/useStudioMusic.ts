import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MusicChoice } from '../components/OptionMenu';
import {
  classifyPlaybackError,
  DEFAULT_BEAT_GROOVE_SETTINGS,
  isCurrentAudioEventForSource,
  MusicBeatGrooveController,
  normalizeBeatGrooveSettings,
  shouldAutoResumeOnGesture,
  type BeatGrooveSettings,
} from '../engine/musicBeatGroove';
import {
  DEFAULT_SINGING_LIP_SYNC_SETTINGS,
  IDLE_SINGING_STATUS,
  normalizeSingingLipSyncSettings,
  SingingLipSyncController,
  type SingingLipSyncSettings,
  type SingingLipSyncStatus,
} from '../engine/singingLipSync';
import { useI18n } from '../i18n/translations';
import { validateMedia } from './validateMedia';

const MUSIC_CONSENT_KEY = 'live2d-studio-bgm-consent';
const BEAT_GROOVE_ENABLED_KEY = 'live2d-studio-music-beat-groove';
const BEAT_GROOVE_SETTINGS_KEY = 'live2d-studio-music-beat-groove-settings';
const SINGING_ENABLED_KEY = 'live2d-studio-music-singing';
const SINGING_SETTINGS_KEY = 'live2d-studio-music-singing-settings';
const SINGING_STATUS_SYNC_MS = 100;

function readMusicConsent(): 'on' | 'off' | null {
  try {
    const value = window.localStorage.getItem(MUSIC_CONSENT_KEY);
    return value === 'on' || value === 'off' ? value : null;
  } catch {
    return null;
  }
}

function writeMusicConsent(value: 'on' | 'off'): void {
  try {
    window.localStorage.setItem(MUSIC_CONSENT_KEY, value);
  } catch {
    // ignore storage errors
  }
}

function readBeatGrooveEnabled(): boolean {
  try {
    return window.localStorage.getItem(BEAT_GROOVE_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeBeatGrooveEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(BEAT_GROOVE_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function readBeatGrooveSettings(): BeatGrooveSettings {
  try {
    const raw = window.localStorage.getItem(BEAT_GROOVE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_BEAT_GROOVE_SETTINGS };
    return normalizeBeatGrooveSettings(JSON.parse(raw) as Partial<BeatGrooveSettings>);
  } catch {
    return { ...DEFAULT_BEAT_GROOVE_SETTINGS };
  }
}

function writeBeatGrooveSettings(settings: BeatGrooveSettings): void {
  try {
    window.localStorage.setItem(BEAT_GROOVE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function readSingingEnabled(): boolean {
  try {
    return window.localStorage.getItem(SINGING_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSingingEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SINGING_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function readSingingSettings(): SingingLipSyncSettings {
  try {
    const raw = window.localStorage.getItem(SINGING_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SINGING_LIP_SYNC_SETTINGS };
    return normalizeSingingLipSyncSettings(JSON.parse(raw) as Partial<SingingLipSyncSettings>);
  } catch {
    return { ...DEFAULT_SINGING_LIP_SYNC_SETTINGS };
  }
}

function writeSingingSettings(settings: SingingLipSyncSettings): void {
  try {
    window.localStorage.setItem(SINGING_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function formatTrackTitle(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim() || fileName;
}

const UNINIT = Symbol('uninitialized');
function useLazyRef<T>(factory: () => T): React.MutableRefObject<T> {
  const ref = useRef<T | typeof UNINIT>(UNINIT);
  if (ref.current === UNINIT) {
    ref.current = factory();
  }
  return ref as React.MutableRefObject<T>;
}

const defaultBgm = `${import.meta.env.BASE_URL}bgm/default.m4a`;

export function useStudioMusic(isObsMode: boolean, notify: (message: string) => void) {
  const { t } = useI18n();
  const bgmRef = useRef<HTMLAudioElement>(null);
  const musicFileRef = useRef<HTMLInputElement>(null);
  const beatGrooveRef = useLazyRef(() => new MusicBeatGrooveController());
  const singingLipSyncRef = useLazyRef(() => new SingingLipSyncController());

  const [musicChoice, setMusicChoice] = useState<MusicChoice>(() =>
    import.meta.env.HAS_DEFAULT_MUSIC && readMusicConsent() === 'on' ? 'default' : 'off'
  );
  const [customMusicUrl, setCustomMusicUrl] = useState<string | null>(null);
  const [customMusicTitle, setCustomMusicTitle] = useState<string>('');
  const [musicTrackKey, setMusicTrackKey] = useState<string>('default');
  const [musicPlaying, setMusicPlaying] = useState<boolean>(false);
  const [musicTime, setMusicTime] = useState<number>(0);
  const [musicDuration, setMusicDuration] = useState<number>(0);

  const [beatGrooveEnabled, setBeatGrooveEnabled] = useState<boolean>(() =>
    isObsMode ? false : readBeatGrooveEnabled()
  );
  const [beatGrooveSettings, setBeatGrooveSettings] = useState<BeatGrooveSettings>(() =>
    readBeatGrooveSettings()
  );
  const [beatGrooveBpm, setBeatGrooveBpm] = useState<number>(0);

  const [singingEnabled, setSingingEnabled] = useState<boolean>(() =>
    isObsMode ? false : readSingingEnabled()
  );
  const [singingSettings, setSingingSettings] = useState<SingingLipSyncSettings>(() =>
    readSingingSettings()
  );
  const [singingStatus, setSingingStatus] = useState<SingingLipSyncStatus>(() => ({
    ...IDLE_SINGING_STATUS,
  }));

  const choiceRef = useRef(musicChoice);
  const urlRef = useRef<string | null>(null);
  const expectedSrcRef = useRef<string | null>(null);
  const trackSeqRef = useRef(0);
  const loadId = useRef(0);
  const musicValidateAbortRef = useRef<AbortController | null>(null);
  const playbackId = useRef(0);
  const pendingAutoResumeRef = useRef(false);
  const lastBpmRef = useRef(0);
  const lastSingingStatusRef = useRef<SingingLipSyncStatus>({ ...IDLE_SINGING_STATUS });
  const lastSingingSyncAtRef = useRef(0);

  const beatGrooveEnabledRef = useRef(beatGrooveEnabled);
  beatGrooveEnabledRef.current = beatGrooveEnabled;

  const beatGrooveSettingsRef = useRef(beatGrooveSettings);
  beatGrooveSettingsRef.current = beatGrooveSettings;

  const singingEnabledRef = useRef(singingEnabled);
  singingEnabledRef.current = singingEnabled;

  const singingSettingsRef = useRef(singingSettings);
  singingSettingsRef.current = singingSettings;

  const failureMessage = useRef(t.playbackFailed);
  failureMessage.current = t.playbackFailed;

  const isCurrentEvent = useCallback((el: HTMLAudioElement): boolean => {
    return isCurrentAudioEventForSource(
      choiceRef.current,
      expectedSrcRef.current,
      el.getAttribute('src')
    );
  }, []);

  const syncDetectedBpm = useCallback((bpm: number) => {
    const rounded = bpm > 0 ? Math.round(bpm) : 0;
    if (rounded !== lastBpmRef.current) {
      lastBpmRef.current = rounded;
      setBeatGrooveBpm(rounded);
    }
  }, []);

  const syncSingingStatus = useCallback((status: SingingLipSyncStatus) => {
    const qConf = Math.round(Math.max(0, Math.min(1, status.confidence)) * 20) / 20;
    const prev = lastSingingStatusRef.current;
    const discreteChanged =
      prev.active !== status.active ||
      prev.viseme !== status.viseme ||
      prev.yieldedTo !== status.yieldedTo;
    const confChanged = Math.abs(prev.confidence - qConf) >= 0.05;
    if (!discreteChanged && !confChanged) return;

    const now = performance.now();
    if (!discreteChanged && now - lastSingingSyncAtRef.current < SINGING_STATUS_SYNC_MS) return;

    lastSingingSyncAtRef.current = now;
    const next: SingingLipSyncStatus = {
      active: status.active,
      confidence: qConf,
      viseme: status.viseme,
      yieldedTo: status.yieldedTo,
    };
    lastSingingStatusRef.current = next;
    setSingingStatus(next);
  }, []);

  const resetMusicAnalysis = useCallback(() => {
    beatGrooveRef.current.resetTrack(true);
    singingLipSyncRef.current.resetTrack(false);
    syncDetectedBpm(0);
    syncSingingStatus(IDLE_SINGING_STATUS);
  }, [syncDetectedBpm, syncSingingStatus]);

  const startPlaybackGuarded = useCallback(
    (audio: HTMLAudioElement, id: number, auto: boolean) => {
      // Only create & attach Web Audio graph lazily when groove or singing is enabled,
      // but ALWAYS resume an already-bound AudioContext so BGM is never silenced
      // after toggling either feature off -> pause -> play.
      if (beatGrooveEnabledRef.current) {
        beatGrooveRef.current.attach(audio);
      }
      if (singingEnabledRef.current) {
        singingLipSyncRef.current.attach(audio);
      }
      beatGrooveRef.current.resumeIfNeeded();
      singingLipSyncRef.current.resumeIfNeeded();

      void audio.play().then(
        () => {
          if (id !== playbackId.current) return;
          pendingAutoResumeRef.current = false;
          setMusicPlaying(true);
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setMusicDuration(audio.duration);
          }
          setMusicTime(Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        },
        (err: unknown) => {
          if (id !== playbackId.current) return;
          const kind = classifyPlaybackError(err, auto);
          if (kind === 'abort') return;
          if (kind === 'autoplay-blocked') {
            pendingAutoResumeRef.current = true;
            setMusicPlaying(false);
            return;
          }
          pendingAutoResumeRef.current = false;
          choiceRef.current = 'off';
          expectedSrcRef.current = null;
          setMusicChoice('off');
          setMusicPlaying(false);
          setMusicTime(0);
          setMusicDuration(0);
          resetMusicAnalysis();
          writeMusicConsent('off');
          notify(failureMessage.current);
        }
      );
    },
    [notify, resetMusicAnalysis]
  );

  const applyMusic = useCallback(
    (choice: MusicChoice, auto = false) => {
      const audio = bgmRef.current;
      if (!audio || isObsMode) return;
      const id = ++playbackId.current;
      if (!auto) pendingAutoResumeRef.current = false;

      choiceRef.current = choice;
      setMusicChoice(choice);
      if (!auto) writeMusicConsent(choice === 'default' ? 'on' : 'off');

      if (choice === 'off') {
        expectedSrcRef.current = null;
        audio.pause();
        audio.removeAttribute('src');
        try {
          audio.currentTime = 0;
        } catch {
          // ignore if metadata not yet loaded
        }
        setMusicPlaying(false);
        setMusicTime(0);
        setMusicDuration(0);
        resetMusicAnalysis();
        return;
      }

      const src = choice === 'custom' && urlRef.current ? urlRef.current : defaultBgm;
      const srcChanged = audio.getAttribute('src') !== src;
      expectedSrcRef.current = src;

      if (srcChanged) {
        audio.pause();
        audio.src = src;
        try {
          audio.currentTime = 0;
        } catch {
          // ignore before metadata
        }
        setMusicTime(0);
        setMusicDuration(0);
        setMusicTrackKey(choice === 'custom' ? `custom:${++trackSeqRef.current}` : 'default');
        resetMusicAnalysis();
      }

      audio.volume = 0.5;
      startPlaybackGuarded(audio, id, auto);
    },
    [isObsMode, resetMusicAnalysis, startPlaybackGuarded]
  );

  const handlePickMusic = useCallback(() => musicFileRef.current?.click(), []);

  const handleChangeMusic = useCallback(
    (choice: MusicChoice) => {
      ++loadId.current;
      musicValidateAbortRef.current?.abort();
      musicValidateAbortRef.current = null;
      if (choice === 'custom' && !urlRef.current) return handlePickMusic();
      applyMusic(choice);
    },
    [applyMusic, handlePickMusic]
  );

  const handleMusicFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const id = ++loadId.current;
      musicValidateAbortRef.current?.abort();
      const controller = new AbortController();
      musicValidateAbortRef.current = controller;
      const url = URL.createObjectURL(file);
      const isAudio =
        file.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|flac|webm)$/i.test(file.name);
      const valid = isAudio && (await validateMedia(url, 'audio', undefined, controller.signal));
      if (musicValidateAbortRef.current === controller) {
        musicValidateAbortRef.current = null;
      }
      if (!valid || id !== loadId.current) {
        URL.revokeObjectURL(url);
        if (id === loadId.current) notify(t.invalidMusic);
        return;
      }
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setCustomMusicUrl(url);
      setCustomMusicTitle(formatTrackTitle(file.name));
      applyMusic('custom');
    },
    [applyMusic, notify, t.invalidMusic]
  );

  const handleToggleMusicPlay = useCallback(() => {
    const audio = bgmRef.current;
    if (!audio || isObsMode || choiceRef.current === 'off') return;
    pendingAutoResumeRef.current = false;
    const id = ++playbackId.current;

    if (!audio.paused) {
      audio.pause();
      setMusicPlaying(false);
      resetMusicAnalysis();
      return;
    }

    const src = choiceRef.current === 'custom' && urlRef.current ? urlRef.current : defaultBgm;
    expectedSrcRef.current = src;
    if (audio.getAttribute('src') !== src) {
      audio.src = src;
      resetMusicAnalysis();
    }
    audio.volume = 0.5;
    startPlaybackGuarded(audio, id, false);
  }, [isObsMode, resetMusicAnalysis, startPlaybackGuarded]);

  const handleSeekMusic = useCallback(
    (nextTimeSec: number) => {
      const audio = bgmRef.current;
      if (!audio || choiceRef.current === 'off') return;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const clamped = Math.max(0, duration > 0 ? Math.min(nextTimeSec, duration) : nextTimeSec);
      try {
        audio.currentTime = clamped;
      } catch {
        return;
      }
      setMusicTime(clamped);
      resetMusicAnalysis();
    },
    [resetMusicAnalysis]
  );

  const handleStopMusic = useCallback(() => {
    ++loadId.current;
    musicValidateAbortRef.current?.abort();
    musicValidateAbortRef.current = null;
    applyMusic('off');
  }, [applyMusic]);

  const handleToggleBeatGroove = useCallback(() => {
    const next = !beatGrooveEnabledRef.current;
    beatGrooveEnabledRef.current = next;
    setBeatGrooveEnabled(next);
    writeBeatGrooveEnabled(next);

    const audio = bgmRef.current;
    if (next) {
      if (audio && choiceRef.current !== 'off' && !audio.paused) {
        beatGrooveRef.current.attach(audio);
        beatGrooveRef.current.resumeIfNeeded();
      }
    } else {
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    }
  }, [syncDetectedBpm]);

  const handleUpdateBeatGrooveSettings = useCallback((patch: Partial<BeatGrooveSettings>) => {
    const next = normalizeBeatGrooveSettings({ ...beatGrooveSettingsRef.current, ...patch });
    beatGrooveSettingsRef.current = next;
    setBeatGrooveSettings(next);
    writeBeatGrooveSettings(next);
  }, []);

  const handleResetBeatGrooveSettings = useCallback(() => {
    const next = { ...DEFAULT_BEAT_GROOVE_SETTINGS };
    beatGrooveSettingsRef.current = next;
    setBeatGrooveSettings(next);
    writeBeatGrooveSettings(next);
  }, []);

  const handleToggleSinging = useCallback(() => {
    const next = !singingEnabledRef.current;
    singingEnabledRef.current = next;
    setSingingEnabled(next);
    writeSingingEnabled(next);

    const audio = bgmRef.current;
    if (next) {
      if (audio && choiceRef.current !== 'off' && !audio.paused) {
        singingLipSyncRef.current.attach(audio);
        singingLipSyncRef.current.resumeIfNeeded();
      }
    } else {
      singingLipSyncRef.current.resetTrack(false);
      syncSingingStatus(IDLE_SINGING_STATUS);
    }
  }, [syncSingingStatus]);

  const handleUpdateSingingSettings = useCallback((patch: Partial<SingingLipSyncSettings>) => {
    const next = normalizeSingingLipSyncSettings({ ...singingSettingsRef.current, ...patch });
    singingSettingsRef.current = next;
    setSingingSettings(next);
    writeSingingSettings(next);
  }, []);

  const handleResetSingingSettings = useCallback(() => {
    const next = { ...DEFAULT_SINGING_LIP_SYNC_SETTINGS };
    singingSettingsRef.current = next;
    setSingingSettings(next);
    writeSingingSettings(next);
  }, []);

  // Native <audio> event handlers (guarded against late events from replaced/stopped tracks)
  const handleAudioPlay = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el) || el.paused) return;
      setMusicPlaying(true);
      if (beatGrooveEnabledRef.current) {
        beatGrooveRef.current.attach(el);
      }
      if (singingEnabledRef.current) {
        singingLipSyncRef.current.attach(el);
      }
      beatGrooveRef.current.resumeIfNeeded();
      singingLipSyncRef.current.resumeIfNeeded();
    },
    [isCurrentEvent]
  );

  const handleAudioPause = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el) || !el.paused) return;
      setMusicPlaying(false);
      resetMusicAnalysis();
    },
    [isCurrentEvent, resetMusicAnalysis]
  );

  const handleAudioEnded = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el) || !el.ended) return;
      setMusicPlaying(false);
      resetMusicAnalysis();
    },
    [isCurrentEvent, resetMusicAnalysis]
  );

  const handleAudioError = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el) || !el.error) return;
      setMusicPlaying(false);
      resetMusicAnalysis();
    },
    [isCurrentEvent, resetMusicAnalysis]
  );

  const handleAudioTimeUpdate = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      if (Number.isFinite(el.currentTime)) setMusicTime(el.currentTime);
      if (Number.isFinite(el.duration) && el.duration > 0) setMusicDuration(el.duration);
    },
    [isCurrentEvent]
  );

  const handleAudioLoadedMetadata = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      if (Number.isFinite(el.duration) && el.duration > 0) setMusicDuration(el.duration);
      if (Number.isFinite(el.currentTime)) setMusicTime(el.currentTime);
    },
    [isCurrentEvent]
  );

  useEffect(() => {
    if (isObsMode) return;
    applyMusic(choiceRef.current, true);
    const onGesture = (event: Event) => {
      const insideMusicControl =
        event.target instanceof Element &&
        Boolean(event.target.closest('[data-testid="music-player-bar"]'));
      if (
        shouldAutoResumeOnGesture({
          pendingAutoResume: pendingAutoResumeRef.current,
          musicChoice: choiceRef.current,
          audioPaused: Boolean(bgmRef.current?.paused),
          insideMusicControl,
        })
      ) {
        pendingAutoResumeRef.current = false;
        applyMusic(choiceRef.current);
      }
    };
    window.addEventListener('pointerdown', onGesture);
    window.addEventListener('keydown', onGesture);
    return () => {
      ++playbackId.current;
      ++loadId.current;
      musicValidateAbortRef.current?.abort();
      musicValidateAbortRef.current = null;
      pendingAutoResumeRef.current = false;
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      beatGrooveRef.current.dispose();
      singingLipSyncRef.current.dispose();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, [applyMusic, isObsMode]);

  const musicTitle =
    musicChoice === 'custom' && customMusicTitle ? customMusicTitle : t.musicDefault;

  return {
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
  };
}
