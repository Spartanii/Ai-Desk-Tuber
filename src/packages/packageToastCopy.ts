import type { Locale } from '../i18n/translations';

export interface LocalPackToastCopy {
  localPackLoadedToast: (names: string) => string;
  localAvatarsFailedToast: (names: string) => string;
}

export const LOCAL_PACK_TOAST_COPY: Record<Locale, LocalPackToastCopy> = {
  'zh-CN': {
    localPackLoadedToast: (names) => `已本地加载角色：${names}`,
    localAvatarsFailedToast: (names) => `avatars/ 中有角色包未能加载：${names}`,
  },
  'zh-TW': {
    localPackLoadedToast: (names) => `已本地載入角色：${names}`,
    localAvatarsFailedToast: (names) => `avatars/ 中有角色包未能載入：${names}`,
  },
  en: {
    localPackLoadedToast: (names) => `Loaded local character: ${names}`,
    localAvatarsFailedToast: (names) => `Some avatars/ packs failed to load: ${names}`,
  },
  ja: {
    localPackLoadedToast: (names) => `ローカルキャラを読み込みました: ${names}`,
    localAvatarsFailedToast: (names) => `avatars/ の一部のパックを読み込めませんでした: ${names}`,
  },
  ko: {
    localPackLoadedToast: (names) => `로컬 캐릭터 로드됨: ${names}`,
    localAvatarsFailedToast: (names) => `avatars/ 의 일부 팩을 불러오지 못했습니다: ${names}`,
  },
};
