import type { Locale } from '../i18n/translations';

export interface SpeechLabels {
  tab: string;
  title: string;
}

export const SPEECH_LABELS: Record<Locale, SpeechLabels> = {
  'zh-CN': { tab: '说话', title: '语音朗读' },
  'zh-TW': { tab: '說話', title: '語音朗讀' },
  en: { tab: 'Speak', title: 'Voice readout' },
  ja: { tab: '話す', title: '音声読み上げ' },
  ko: { tab: '말하기', title: '음성 읽기' },
};
