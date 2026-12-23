export type AiActivityState =
  | 'idle'
  | 'thinking'
  | 'reading'
  | 'working'
  | 'waiting_approval'
  | 'done_waiting'
  | 'error'
  | 'sleepy';

export type AiClientSource = 'antigravity' | 'gemini' | 'other';

export type AiBottleIconKind = 'chatgpt' | 'gemini' | 'gpt' | 'claude' | 'cli' | 'deepseek';

export interface AiQuotaWindow {
  /** Remaining quota percentage in [0, 100]. */
  remainingPct: number;
  /** Epoch ms when this window resets. */
  resetAtMs: number;
  /** Optional observed/estimated invocation count in this window. */
  usedCount?: number;
  /** Optional soft cap used for local estimation. */
  limitCount?: number;
}

export interface AiModelQuota {
  id: string;
  label: string;
  icon: AiBottleIconKind;
  accent: string;
  accentSecondary: string;
  fiveHour: AiQuotaWindow;
  weekly: AiQuotaWindow;
  active: boolean;
  /** Optional formatted balance label (e.g. "¥12.40" for DeepSeek API). */
  balanceText?: string;
}

export interface AiDeepSeekConfig {
  apiKey?: string;
  budgetCny?: number;
  /** Explicitly remove the stored DeepSeek API key instead of keeping a blank submission. */
  clearApiKey?: boolean;
}

export interface AiMonitorSnapshot {
  enabled: boolean;
  bottlesVisible: boolean;
  state: AiActivityState;
  source: AiClientSource;
  activeModelId: string;
  toolName?: string;
  detail?: string;
  updatedAtMs: number;
  stateEnteredAtMs: number;
  httpPort: number;
  deepseekConfigured?: boolean;
  /** True when the key is stored via Electron safeStorage and can be restored next launch. */
  deepseekKeyPersisted?: boolean;
  deepseekBudgetCny?: number;
  models: AiModelQuota[];
}

export interface AiQuotaPatch {
  modelId: string;
  fiveHourRemainingPct?: number;
  weeklyRemainingPct?: number;
  fiveHourResetAtMs?: number;
  weeklyResetAtMs?: number;
  deltaFiveHourPct?: number;
  deltaWeeklyPct?: number;
  resetFiveHour?: boolean;
  resetWeekly?: boolean;
  balanceText?: string;
}

export const AI_ACTIVITY_LABELS_ZH: Record<AiActivityState, string> = {
  idle: '闲适待机',
  thinking: '思考推理中',
  reading: '查看文件中',
  working: '编码运行中',
  waiting_approval: '等待你的确认',
  done_waiting: '完成对话 · 吹吹热茶',
  error: '运行异常 / 限流',
  sleepy: '长时间空闲 · 打瞌睡',
};
