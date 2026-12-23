import { useEffect, useId, useState } from 'react';
import {
  AI_ACTIVITY_LABELS_ZH,
  type AiActivityState,
  type AiBottleIconKind,
  type AiDeepSeekConfig,
  type AiModelQuota,
  type AiMonitorSnapshot,
  type AiQuotaPatch,
} from '../types/aiMonitor';

import type { PetNetworkDiagnosticReport } from '../types/petBridge';
import { parsePastedApiKey } from '../utils/apiKeyPaste';

export interface PetInteractionBubble {
  text: string;
  kind: 'headpat' | 'teacup' | 'poke' | 'hydration' | 'alert';
}

interface PetAiOverlayProps {
  snapshot: AiMonitorSnapshot | null;
  clickThroughLocked: boolean;
  characterVisible: boolean;
  alwaysOnTop: boolean;
  taskbarLean: boolean;
  interactionBubble?: PetInteractionBubble | null;
  networkPanelOpen?: boolean;
  networkChecking?: boolean;
  networkReport?: PetNetworkDiagnosticReport | null;
  onRerunNetworkCheck?: () => void;
  onCloseNetworkPanel?: () => void;
  onCopyNetworkReport?: () => void;
  onPatchQuota: (patch: AiQuotaPatch) => void;
  onSetDeepSeekConfig?: (config: AiDeepSeekConfig) => void;
  onPasteDeepSeekKey?: () => Promise<string>;
  onCaptureScreen: () => void;
  onToggleAlwaysOnTop: () => void;
  onToggleCharacterVisible: () => void;
  onToggleTaskbarLean: () => void;
  registerInteractiveEl: (key: string, el: HTMLElement | null) => void;
}

const BOTTLE_DELAYS = [0, -1.0, -2.0, -3.0, -4.0];

function formatPctLabel(pct: number): string {
  const clamped = Math.max(0, Math.min(100, pct));
  if (clamped < 20 && Math.abs(clamped - Math.round(clamped)) >= 0.05) {
    return `${clamped.toFixed(1)}%`;
  }
  return `${Math.round(clamped)}%`;
}

function formatRemainingTime(resetAtMs: number, nowMs: number): string {
  const diff = Math.max(0, resetAtMs - nowMs);
  const totalMin = Math.floor(diff / 60_000);
  if (totalMin < 60) return `${Math.max(1, totalMin)}m`;
  const totalHours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (totalHours < 24) return `${totalHours}h${mins > 0 ? `${mins}m` : ''}`;
  const days = Math.floor(totalHours / 24);
  const hrs = totalHours % 24;
  return `${days}d${hrs > 0 ? `${hrs}h` : ''}`;
}

function getBottlePath(kind: AiBottleIconKind): string {
  if (kind === 'chatgpt') {
    // ChatGPT hexagonal rosette crystal flask
    return 'M 24 6.5 L 36.8 13.8 C 38.8 15 40 17.1 40 19.4 V 28.6 C 40 30.9 38.8 33 36.8 34.2 L 24 41.5 L 11.2 34.2 C 9.2 33 8 30.9 8 28.6 V 19.4 C 8 17.1 9.2 15 11.2 13.8 Z';
  }
  if (kind === 'gemini') {
    // Classic 4-point star crystal flask (Antigravity Gemini)
    return 'M 24 6.5 C 25.8 17.6 30.4 22.2 41.5 24 C 30.4 25.8 25.8 30.4 24 41.5 C 22.2 30.4 17.6 25.8 6.5 24 C 17.6 22.2 22.2 17.6 24 6.5 Z';
  }
  if (kind === 'gpt') {
    // Warm starburst crystal flask (Antigravity GPT/Claude partner pool)
    return 'M 24 7 L 28.2 14.2 L 36.2 11.8 L 33.8 19.8 L 41 24 L 33.8 28.2 L 36.2 36.2 L 28.2 33.8 L 24 41 L 19.8 33.8 L 11.8 36.2 L 14.2 28.2 L 7 24 L 14.2 19.8 L 11.8 11.8 L 19.8 14.2 Z';
  }
  if (kind === 'cli') {
    // Rounded crystal terminal flask (Gemini CLI)
    return 'M 14 9 H 34 C 37.5 9 40 11.5 40 15 V 33 C 40 36.5 37.5 39 34 39 H 14 C 10.5 39 8 36.5 8 33 V 15 C 8 11.5 10.5 9 14 9 Z';
  }
  if (kind === 'deepseek') {
    // DeepSeek ocean teardrop / whale crystal flask
    return 'M 24 6.5 C 32.5 14.5 39.5 20.5 39.5 28 C 39.5 35.8 32.6 41 24 41 C 15.4 41 8.5 35.8 8.5 28 C 8.5 20.5 15.5 14.5 24 6.5 Z';
  }
  // Claude fallback
  return 'M 24 7 L 28.2 14.2 L 36.2 11.8 L 33.8 19.8 L 41 24 L 33.8 28.2 L 36.2 36.2 L 28.2 33.8 L 24 41 L 19.8 33.8 L 11.8 36.2 L 14.2 28.2 L 7 24 L 14.2 19.8 L 11.8 11.8 L 19.8 14.2 Z';
}

function resolveLiquidColors(model: AiModelQuota): [string, string] {
  const pct = model.fiveHour.remainingPct;
  if (pct <= 15) return ['#EF4444', '#F97316'];
  if (pct <= 30) return ['#F59E0B', '#FBBF24'];
  return [model.accent, model.accentSecondary];
}

interface PotionBottleProps {
  model: AiModelQuota;
  index: number;
  totalCount: number;
  delaySec: number;
  nowMs: number;
  expanded: boolean;
  clickThroughLocked: boolean;
  deepseekConfigured?: boolean;
  deepseekKeyPersisted?: boolean;
  deepseekBudgetCny?: number;
  onToggleExpand: () => void;
  onPatchQuota: (patch: AiQuotaPatch) => void;
  onSetDeepSeekConfig?: (config: AiDeepSeekConfig) => void;
  onPasteDeepSeekKey?: () => Promise<string>;
  registerInteractiveEl: (key: string, el: HTMLElement | null) => void;
}

function PotionBottle({
  model,
  index,
  totalCount,
  delaySec,
  nowMs,
  expanded,
  clickThroughLocked,
  deepseekConfigured,
  deepseekKeyPersisted,
  deepseekBudgetCny,
  onToggleExpand,
  onPatchQuota,
  onSetDeepSeekConfig,
  onPasteDeepSeekKey,
  registerInteractiveEl,
}: PotionBottleProps) {
  const [fiveInput, setFiveInput] = useState('');
  const [weekInput, setWeekInput] = useState('');
  const [showDsConfig, setShowDsConfig] = useState(false);
  const [dsKeyInput, setDsKeyInput] = useState('');
  const [pasteHint, setPasteHint] = useState('');
  const [dsBudgetInput, setDsBudgetInput] = useState(() => String(deepseekBudgetCny || 50));
  const uid = useId().replace(/:/g, '');
  const clipId = `bottle-clip-${uid}`;
  const gradId = `bottle-grad-${uid}`;
  const goldId = `bottle-gold-${uid}`;
  const glassId = `bottle-glass-${uid}`;
  const pathD = getBottlePath(model.icon);
  const [c1, c2] = resolveLiquidColors(model);

  const fivePct = Math.max(0, Math.min(100, model.fiveHour.remainingPct));
  const weekPct = Math.max(0, Math.min(100, model.weekly.remainingPct));
  // Liquid top Y inside the [11..42] crystal flask vertical span
  const liquidTopY = 42 - (fivePct / 100) * 31;

  // Outer weekly quota progress ring
  const ringR = 23.5;
  const ringC = 2 * Math.PI * ringR;
  const ringDash = (weekPct / 100) * ringC;

  const handlePasteApiKey = async () => {
    if (!onPasteDeepSeekKey) return;
    let raw = '';
    try {
      raw = await onPasteDeepSeekKey();
    } catch {
      raw = '';
    }
    const parsed = parsePastedApiKey(raw);
    if (!parsed.ok) {
      setPasteHint(parsed.message);
      return;
    }
    setDsKeyInput(parsed.value);
    setPasteHint('已从剪贴板读取，点击「保存」生效');
  };

  return (
    <div
      ref={(el) => registerInteractiveEl(`bottle-${model.id}`, el)}
      className="relative"
      style={{
        animation: `petBottleFloat 4.8s ease-in-out ${delaySec}s infinite`,
        pointerEvents: clickThroughLocked ? 'none' : 'auto',
      }}
      onPointerDown={(e) => {
        if (e.button !== 2) e.stopPropagation();
      }}
    >
      <button
        type="button"
        onClick={onToggleExpand}
        title={`${model.label} · 5h ${formatPctLabel(fivePct)} · 周 ${formatPctLabel(weekPct)}`}
        className={`group relative flex flex-col items-center justify-center rounded-full p-0.5 transition-all duration-300 cursor-pointer focus:outline-none ${
          expanded || model.active ? 'opacity-98 scale-105' : 'opacity-88 hover:opacity-100 hover:scale-108'
        }`}
        style={{
          filter: model.active
            ? `drop-shadow(0 0 9px ${c2}99)`
            : 'drop-shadow(0 3px 7px rgba(15, 23, 42, 0.42))',
        }}
      >
        <svg width="40" height="44" viewBox="0 0 48 52" className="overflow-visible">
          <defs>
            <clipPath id={clipId}>
              <path d={pathD} transform="translate(0 4)" />
            </clipPath>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={c2} stopOpacity="0.98" />
              <stop offset="65%" stopColor={c1} stopOpacity="0.94" />
              <stop offset="100%" stopColor={c1} stopOpacity="1" />
            </linearGradient>
            <linearGradient id={goldId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#FEF3C7" />
              <stop offset="48%" stopColor="#F59E0B" />
              <stop offset="100%" stopColor="#B45309" />
            </linearGradient>
            <linearGradient id={glassId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.52" />
              <stop offset="45%" stopColor="#E0E7FF" stopOpacity="0.08" />
              <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0.22" />
            </linearGradient>
          </defs>

          {/* Outer weekly quota track */}
          <circle
            cx="24"
            cy="28"
            r={ringR}
            fill="rgba(15, 23, 42, 0.22)"
            stroke="rgba(254, 243, 199, 0.16)"
            strokeWidth="1.4"
          />
          {/* Outer weekly quota remaining starlight arc */}
          <circle
            cx="24"
            cy="28"
            r={ringR}
            fill="none"
            stroke={weekPct <= 15 ? '#F87171' : weekPct <= 30 ? '#FBBF24' : c2}
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeDasharray={`${ringDash} ${ringC}`}
            transform="rotate(-90 24 28)"
            style={{ transition: 'stroke-dasharray 0.55s ease' }}
          />

          {/* Ornate anime potion bottle stopper + golden starlight neck collar */}
          <g>
            {/* Crystal gem stopper */}
            <path
              d="M 20.5 3.5 L 24 1 L 27.5 3.5 L 26.8 7.5 L 21.2 7.5 Z"
              fill={c2}
              fillOpacity="0.88"
              stroke="#FEF3C7"
              strokeWidth="0.9"
            />
            {/* Golden neck ring */}
            <rect
              x="19"
              y="7.2"
              width="10"
              height="3.2"
              rx="1.5"
              fill={`url(#${goldId})`}
              stroke="#78350F"
              strokeWidth="0.6"
            />
            {/* Tiny golden star clasp */}
            <circle cx="24" cy="8.8" r="1.1" fill="#FFFBEB" />
          </g>

          {/* Glass flask interior backdrop */}
          <path d={pathD} transform="translate(0 4)" fill="rgba(15, 23, 42, 0.56)" />

          {/* Liquid elixir + animated wave + shimmering stardust bubbles clipped inside the crystal flask */}
          <g clipPath={`url(#${clipId})`}>
            <g
              style={{
                transform: `translateY(${(liquidTopY + 4).toFixed(2)}px)`,
                transition: 'transform 0.6s cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              {/* Back elixir wave */}
              <path
                d="M -24 1 Q -12 -2.4 0 1 T 24 1 T 48 1 T 72 1 L 72 46 L -24 46 Z"
                fill={c1}
                opacity="0.54"
                style={{ animation: 'petLiquidWave 3.5s linear infinite' }}
              />
              {/* Front luminous elixir wave */}
              <path
                d="M -24 2 Q -12 4.8 0 2 T 24 2 T 48 2 T 72 2 L 72 46 L -24 46 Z"
                fill={`url(#${gradId})`}
                style={{ animation: 'petLiquidWave 2.6s linear infinite reverse' }}
              />
              {/* Meniscus bright rim */}
              <path
                d="M -24 2 Q -12 4.8 0 2 T 24 2 T 48 2 T 72 2"
                fill="none"
                stroke="#FFFFFF"
                strokeOpacity="0.65"
                strokeWidth="1.1"
                style={{ animation: 'petLiquidWave 2.6s linear infinite reverse' }}
              />
              {/* Shimmering stardust sparkles & rising micro-bubbles */}
              {fivePct > 8 && (
                <>
                  <circle
                    cx="18.5"
                    cy="11"
                    r="1.35"
                    fill="#FFFFFF"
                    opacity="0.82"
                    style={{ animation: 'petBubbleRise 2.3s ease-in infinite' }}
                  />
                  <circle
                    cx="27.5"
                    cy="15"
                    r="1.1"
                    fill="#FEF3C7"
                    opacity="0.78"
                    style={{ animation: 'petBubbleRise 3.0s ease-in 0.8s infinite' }}
                  />
                  <path
                    d="M 23 7 L 23.8 9.2 L 26 10 L 23.8 10.8 L 23 13 L 22.2 10.8 L 20 10 L 22.2 9.2 Z"
                    fill="#FFFBEB"
                    opacity="0.85"
                    style={{ animation: 'petBubbleRise 2.8s ease-in 0.4s infinite' }}
                  />
                </>
              )}
            </g>
            {/* Glass refraction sheen overlay */}
            <path d={pathD} transform="translate(0 4)" fill={`url(#${glassId})`} />
          </g>

          {/* Subtle internal emblems for ChatGPT / CLI / DeepSeek crystal feel */}
          {model.icon === 'chatgpt' && (
            <g transform="translate(0 4)" stroke="rgba(255,255,255,0.68)" strokeWidth="1.35" fill="none">
              <circle cx="24" cy="24" r="5.2" />
              <line x1="24" y1="14" x2="24" y2="18.8" />
              <line x1="24" y1="29.2" x2="24" y2="34" />
              <line x1="15.5" y1="19" x2="19.5" y2="21.4" />
              <line x1="28.5" y1="26.6" x2="32.5" y2="29" />
            </g>
          )}
          {model.icon === 'cli' && (
            <g transform="translate(0 4)" stroke="rgba(255,255,255,0.8)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none">
              <path d="M 16 20 L 21 24 L 16 28" />
              <line x1="24" y1="28" x2="31" y2="28" />
            </g>
          )}
          {model.icon === 'deepseek' && (
            <path
              transform="translate(0 4)"
              d="M 15 29 C 17 24 23 22 28 24 C 30 25 32 24 33.5 22 C 33 25.5 31.5 28.5 28 30.5 C 23.5 33 17.5 32 15 29 Z"
              fill="rgba(255,255,255,0.58)"
            />
          )}

          {/* Crystal flask golden-white rim + top-left crescent specular reflection */}
          <path
            d={pathD}
            transform="translate(0 4)"
            fill="none"
            stroke="rgba(254, 249, 195, 0.84)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M 15.5 20 Q 17.5 15.5 22 14.8"
            fill="none"
            stroke="rgba(255, 255, 255, 0.88)"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
          <circle cx="14.5" cy="23.5" r="1.0" fill="rgba(255,255,255,0.85)" />
        </svg>

        {/* Tiny floating percentage caption under the flask */}
        <span
          className="mt-0.5 px-1.5 py-[1px] rounded-full text-[9px] leading-tight font-semibold tracking-tight"
          style={{
            background: 'rgba(15, 23, 42, 0.68)',
            color: fivePct <= 20 ? '#FCA5A5' : '#E2E8F0',
            border: '1px solid rgba(255, 255, 255, 0.14)',
          }}
        >
          {formatPctLabel(fivePct)}
        </span>
      </button>

      {/* Expandable glassmorphism quota detail + quick calibration card (clamped vertically inside pet bounds) */}
      {expanded && !clickThroughLocked && (
        <div
          className={`absolute left-[46px] z-30 w-[166px] rounded-xl p-2.5 text-[11px] text-slate-100 shadow-xl ${
            index <= 1 ? 'top-0' : index >= totalCount - 1 ? 'bottom-0' : 'top-1/2 -translate-y-1/2'
          }`}
          style={{
            background: 'rgba(15, 23, 42, 0.86)',
            backdropFilter: 'blur(12px)',
            border: '1px solid rgba(255, 255, 255, 0.18)',
          }}
        >
          <div className="flex items-center justify-between mb-1.5">
            <span className="font-semibold flex items-center gap-1.5">
              <span
                className="inline-block w-2 h-2 rounded-full"
                style={{ background: c2, boxShadow: `0 0 6px ${c2}` }}
              />
              {model.label}
              {model.balanceText && (
                <span className="text-[10px] font-normal text-sky-300">{model.balanceText}</span>
              )}
            </span>
            <button
              type="button"
              onClick={onToggleExpand}
              className="text-slate-400 hover:text-white text-[11px] px-1 cursor-pointer"
            >
              ✕
            </button>
          </div>

          {/* 5-hour window row */}
          <div className="mb-2">
            <div className="flex justify-between text-[10px] text-slate-300 mb-0.5">
              <span>{model.id === 'deepseek' ? '余额水位' : '5h 水位'}</span>
              <span>
                {formatPctLabel(fivePct)}
                {model.id === 'deepseek' ? '' : ` · ${formatRemainingTime(model.fiveHour.resetAtMs, nowMs)}`}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden mb-1">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${fivePct}%`, background: `linear-gradient(90deg, ${c1}, ${c2})` }}
              />
            </div>
            <div className="flex gap-1 items-center">
              <button
                type="button"
                onClick={() => onPatchQuota({ modelId: model.id, deltaFiveHourPct: -10 })}
                className="px-1.5 rounded bg-white/10 hover:bg-white/20 py-0.5 text-[10px] cursor-pointer"
              >
                -10
              </button>
              <button
                type="button"
                onClick={() => onPatchQuota({ modelId: model.id, deltaFiveHourPct: 10 })}
                className="px-1.5 rounded bg-white/10 hover:bg-white/20 py-0.5 text-[10px] cursor-pointer"
              >
                +10
              </button>
              <input
                type="number"
                min={0}
                max={100}
                placeholder="%"
                value={fiveInput}
                onChange={(e) => setFiveInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && fiveInput.trim() !== '') {
                    const n = Number(fiveInput);
                    if (Number.isFinite(n)) {
                      onPatchQuota({ modelId: model.id, fiveHourRemainingPct: n });
                      setFiveInput('');
                    }
                  }
                }}
                className="w-10 rounded bg-white/10 px-1 py-0.5 text-[10px] text-center text-white outline-none"
              />
              <button
                type="button"
                onClick={() => onPatchQuota({ modelId: model.id, resetFiveHour: true })}
                className="flex-1 rounded bg-white/15 hover:bg-white/25 py-0.5 text-[10px] cursor-pointer"
              >
                满
              </button>
            </div>
          </div>

          {/* Weekly window row */}
          <div>
            <div className="flex justify-between text-[10px] text-slate-300 mb-0.5">
              <span>周外环</span>
              <span>
                {formatPctLabel(weekPct)} · {formatRemainingTime(model.weekly.resetAtMs, nowMs)}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden mb-1">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${weekPct}%`, background: c2 }}
              />
            </div>
            <div className="flex gap-1 items-center">
              <button
                type="button"
                onClick={() => onPatchQuota({ modelId: model.id, deltaWeeklyPct: -10 })}
                className="px-1.5 rounded bg-white/10 hover:bg-white/20 py-0.5 text-[10px] cursor-pointer"
              >
                -10
              </button>
              <button
                type="button"
                onClick={() => onPatchQuota({ modelId: model.id, deltaWeeklyPct: 10 })}
                className="px-1.5 rounded bg-white/10 hover:bg-white/20 py-0.5 text-[10px] cursor-pointer"
              >
                +10
              </button>
              <input
                type="number"
                min={0}
                max={100}
                placeholder="%"
                value={weekInput}
                onChange={(e) => setWeekInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && weekInput.trim() !== '') {
                    const n = Number(weekInput);
                    if (Number.isFinite(n)) {
                      onPatchQuota({ modelId: model.id, weeklyRemainingPct: n });
                      setWeekInput('');
                    }
                  }
                }}
                className="w-10 rounded bg-white/10 px-1 py-0.5 text-[10px] text-center text-white outline-none"
              />
              <button
                type="button"
                onClick={() => onPatchQuota({ modelId: model.id, resetWeekly: true })}
                className="flex-1 rounded bg-white/15 hover:bg-white/25 py-0.5 text-[10px] cursor-pointer"
              >
                满
              </button>
            </div>
          </div>

          {/* Optional inline DeepSeek API Key & budget config */}
          {model.id === 'deepseek' && onSetDeepSeekConfig && (
            <div className="mt-2 pt-1.5 border-t border-white/10">
              <button
                type="button"
                onClick={() => {
                  setShowDsConfig((v) => !v);
                  setDsKeyInput('');
                  setPasteHint('');
                }}
                className="w-full text-left text-[10px] text-sky-300 hover:text-sky-200 cursor-pointer"
              >
                {showDsConfig
                  ? '▾ 收起 API 余额设置'
                  : deepseekConfigured
                    ? deepseekKeyPersisted
                      ? '▸ 已配置 API Key（系统加密保存，点击修改）'
                      : '▸ 已配置 API Key（仅本次运行，点击修改）'
                    : '▸ 配置 DeepSeek API Key'}
              </button>
              {showDsConfig && (
                <div className="mt-1.5 space-y-1">
                  <div className="flex gap-1 items-center">
                    <input
                      type="password"
                      readOnly
                      tabIndex={-1}
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="DeepSeek API Key（使用右侧粘贴按钮）"
                      placeholder="sk-...（先复制，再点粘贴）"
                      value={dsKeyInput}
                      className="min-w-0 flex-1 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePasteApiKey()}
                      title="桌宠是不抢焦点的窗口，无法直接 Ctrl+V；点击此按钮读取剪贴板中的 API Key"
                      className="shrink-0 rounded bg-emerald-500/65 hover:bg-emerald-500 px-2 py-0.5 text-[10px] text-white cursor-pointer"
                    >
                      粘贴
                    </button>
                  </div>
                  {pasteHint && (
                    <p
                      className={`text-[9px] leading-snug ${
                        pasteHint.startsWith('已') ? 'text-emerald-300' : 'text-amber-200'
                      }`}
                    >
                      {pasteHint}
                    </p>
                  )}
                  <div className="flex gap-1 items-center">
                    <span className="text-[10px] text-slate-300 shrink-0">满水预算¥</span>
                    <input
                      type="number"
                      min={1}
                      value={dsBudgetInput}
                      onChange={(e) => setDsBudgetInput(e.target.value)}
                      className="w-12 rounded bg-white/10 px-1 py-0.5 text-[10px] text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onSetDeepSeekConfig({
                          ...(dsKeyInput.trim() ? { apiKey: dsKeyInput.trim() } : {}),
                          budgetCny: Math.max(1, Number(dsBudgetInput) || 50),
                        });
                        setDsKeyInput('');
                        setPasteHint('');
                        setShowDsConfig(false);
                      }}
                      className="flex-1 rounded bg-sky-500/70 hover:bg-sky-500 py-0.5 text-[10px] text-white cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                  {deepseekConfigured && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetDeepSeekConfig({
                          clearApiKey: true,
                          budgetCny: Math.max(1, Number(dsBudgetInput) || 50),
                        });
                        setDsKeyInput('');
                        setPasteHint('');
                        setShowDsConfig(false);
                      }}
                      className="w-full rounded border border-rose-300/35 bg-rose-500/20 hover:bg-rose-500/35 py-0.5 text-[10px] text-rose-200 cursor-pointer"
                    >
                      清除已保存的 API Key
                    </button>
                  )}
                  <p className="text-[9px] leading-snug text-slate-400">
                    {deepseekKeyPersisted
                      ? 'Key 已由当前系统账户加密保存。'
                      : deepseekConfigured
                        ? '当前系统加密不可用，Key 仅在本次运行有效。'
                        : '保存时优先使用当前系统账户加密存储；留空保存不会写入新 Key。'}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function FloatingStateProp({
  state,
  detail,
}: {
  state: AiActivityState;
  detail?: string;
}) {
  if (state === 'idle') return null;

  const fallbackLabel = AI_ACTIVITY_LABELS_ZH[state];
  const shortText = (detail || fallbackLabel).slice(0, 12);

  // 1. Thinking: plump anime pastel cloud/pill right beside her ear with two graduated thought circles
  if (state === 'thinking') {
    return (
      <div
        className="fixed z-20 pointer-events-none select-none"
        style={{
          right: '21%',
          top: '13%',
          animation: 'petBottleFloat 3.4s ease-in-out infinite',
        }}
      >
        <div
          className="relative flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold max-w-[134px]"
          style={{
            background: 'linear-gradient(135deg, rgba(250, 245, 255, 0.96), rgba(233, 213, 255, 0.94))',
            border: '1.8px solid rgba(192, 132, 252, 0.85)',
            boxShadow: '0 4px 16px rgba(168, 85, 247, 0.35), inset 0 2px 3px rgba(255,255,255,0.9)',
            color: '#581C87',
          }}
        >
          {/* Cute tiny sparkle on top-right corner */}
          <span className="absolute -top-1.5 -right-1 text-[10px] text-amber-300 drop-shadow-[0_0_4px_rgba(251,191,36,0.9)]">✦</span>
          <span className="inline-flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-fuchsia-400" style={{ animation: 'petChatDot 1.2s ease-in-out 0s infinite' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-violet-400" style={{ animation: 'petChatDot 1.2s ease-in-out 0.2s infinite' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-sky-400" style={{ animation: 'petChatDot 1.2s ease-in-out 0.4s infinite' }} />
          </span>
          <span className="truncate leading-tight">{shortText}</span>

          {/* Two cute graduated thought circles curving down-left toward her ear */}
          <span
            className="absolute -bottom-[11px] left-[2px] w-3 h-3 rounded-full"
            style={{
              background: 'linear-gradient(135deg, #FAF5FF, #E9D5FF)',
              border: '1.6px solid rgba(192, 132, 252, 0.85)',
              boxShadow: '0 2px 6px rgba(168, 85, 247, 0.28)',
            }}
          />
          <span
            className="absolute -bottom-[20px] -left-[9px] w-2 h-2 rounded-full"
            style={{
              background: 'linear-gradient(135deg, #FAF5FF, #E9D5FF)',
              border: '1.4px solid rgba(192, 132, 252, 0.85)',
              boxShadow: '0 1px 4px rgba(168, 85, 247, 0.25)',
            }}
          />
        </div>
      </div>
    );
  }

  // 2. Reading & Working: cute rounded card-style chat bubble hovering right ABOVE her starlight tablet,
  // with bottom-center speech tail pointing straight down onto the tablet!
  if (state === 'reading' || state === 'working') {
    const isWorking = state === 'working';
    const cardBg = isWorking
      ? 'linear-gradient(145deg, rgba(236, 253, 245, 0.96), rgba(209, 250, 229, 0.94))'
      : 'linear-gradient(145deg, rgba(240, 249, 255, 0.96), rgba(224, 242, 254, 0.94))';
    const cardBorder = isWorking ? 'rgba(52, 211, 153, 0.88)' : 'rgba(56, 189, 248, 0.88)';
    const cardShadow = isWorking
      ? '0 5px 16px rgba(16, 185, 129, 0.34), inset 0 2px 3px rgba(255,255,255,0.9)'
      : '0 5px 16px rgba(14, 165, 233, 0.34), inset 0 2px 3px rgba(255,255,255,0.9)';
    const tailFill = isWorking ? '#D1FAE5' : '#E0F2FE';
    const textColor = isWorking ? '#065F46' : '#075985';

    return (
      <div
        className="fixed z-20 pointer-events-none select-none"
        style={{
          right: '20%',
          top: '18%',
          animation: 'petBottleFloat 3.3s ease-in-out infinite',
        }}
      >
        <div
          className="relative flex flex-col items-center px-2.5 py-2 rounded-[18px] min-w-[78px] max-w-[116px]"
          style={{
            background: cardBg,
            border: `1.8px solid ${cardBorder}`,
            boxShadow: cardShadow,
            color: textColor,
          }}
        >
          <span className="absolute -top-1.5 -right-1 text-[10px] text-amber-400 drop-shadow-[0_0_4px_rgba(251,191,36,0.8)]">✦</span>

          {isWorking ? (
            /* Cute animated terminal >_ + code lines graphic */
            <svg width="46" height="26" viewBox="0 0 46 26" className="mb-1" aria-hidden="true">
              <path
                d="M 5 5 L 12 10 L 5 15"
                fill="none"
                stroke="#059669"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <line
                x1="15"
                y1="14"
                x2="26"
                y2="14"
                stroke="#10B981"
                strokeWidth="2.6"
                strokeLinecap="round"
                style={{ animation: 'petPulseSoft 1.0s ease-in-out infinite' }}
              />
              <line x1="11" y1="20" x2="36" y2="20" stroke="#34D399" strokeWidth="2.4" strokeLinecap="round" />
              <line x1="29" y1="14" x2="40" y2="14" stroke="#6EE7B7" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
          ) : (
            /* Cute animated document reading lines graphic */
            <svg width="44" height="24" viewBox="0 0 44 24" className="mb-1" aria-hidden="true">
              <line x1="6" y1="5" x2="26" y2="5" stroke="#0284C7" strokeWidth="2.6" strokeLinecap="round" />
              <line
                x1="6"
                y1="12"
                x2="38"
                y2="12"
                stroke="#38BDF8"
                strokeWidth="2.6"
                strokeLinecap="round"
                style={{ animation: 'petPulseSoft 1.5s ease-in-out infinite' }}
              />
              <line x1="6" y1="19" x2="32" y2="19" stroke="#7DD3FC" strokeWidth="2.6" strokeLinecap="round" />
            </svg>
          )}

          <span className="text-[10px] font-semibold truncate max-w-[104px] leading-tight">
            {shortText}
          </span>

          {/* Centered downward speech tail pointing straight onto the starlight tablet */}
          <svg
            width="14"
            height="10"
            viewBox="0 0 14 10"
            className="absolute -bottom-[9px] left-1/2 -translate-x-1/2"
            aria-hidden="true"
          >
            <path d="M 1 0 L 13 0 L 7 9 Z" fill={tailFill} />
            <path d="M 1 0 L 7 9 L 13 0" fill="none" stroke={cardBorder} strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
    );
  }

  // 3. Kawaii pastel cloud bubbles (matching the thinking-bubble style with 2 graduated trailing circles)
  // for waiting_approval / done_waiting / error / sleepy + ambient VFX for error & sleepy
  const theme =
    state === 'waiting_approval'
      ? {
          bg: 'linear-gradient(135deg, rgba(255, 251, 235, 0.96), rgba(254, 243, 199, 0.94))',
          border: 'rgba(251, 191, 36, 0.9)',
          dotBg: 'linear-gradient(135deg, #FFFBEB, #FEF3C7)',
          glow: '0 4px 16px rgba(251, 191, 36, 0.38)',
          textColor: '#92400E',
        }
      : state === 'done_waiting'
        ? {
            bg: 'linear-gradient(135deg, rgba(253, 242, 248, 0.96), rgba(252, 231, 243, 0.94))',
            border: 'rgba(244, 114, 182, 0.85)',
            dotBg: 'linear-gradient(135deg, #FDF2F8, #FCE7F3)',
            glow: '0 4px 16px rgba(244, 114, 182, 0.36)',
            textColor: '#9D174D',
          }
        : state === 'error'
          ? {
              bg: 'linear-gradient(135deg, rgba(254, 242, 242, 0.97), rgba(254, 226, 226, 0.95))',
              border: 'rgba(239, 68, 68, 0.9)',
              dotBg: 'linear-gradient(135deg, #FEF2F2, #FEE2E2)',
              glow: '0 4px 16px rgba(239, 68, 68, 0.42)',
              textColor: '#991B1B',
            }
          : {
              // sleepy
              bg: 'linear-gradient(135deg, rgba(238, 242, 255, 0.95), rgba(224, 231, 255, 0.93))',
              border: 'rgba(129, 140, 248, 0.85)',
              dotBg: 'linear-gradient(135deg, #EEF2FF, #E0E7FF)',
              glow: '0 4px 16px rgba(129, 140, 248, 0.36)',
              textColor: '#3730A3',
            };

  return (
    <>
      {/* Error state: vivid animated red exclamation marks around her head */}
      {state === 'error' && (
        <div className="fixed inset-0 z-20 pointer-events-none select-none">
          {/* Left-top red ! */}
          <svg
            width="28"
            height="36"
            viewBox="0 0 28 36"
            className="fixed drop-shadow-[0_0_8px_rgba(239,68,68,0.85)]"
            style={{
              left: '28%',
              top: '14%',
              transform: 'rotate(-16deg)',
              animation: 'petPulseSoft 0.85s ease-in-out infinite',
            }}
            aria-hidden="true"
          >
            <path d="M 10 4 L 18 4 L 16.5 22 L 11.5 22 Z" fill="#EF4444" stroke="#FFF1F2" strokeWidth="2.2" strokeLinejoin="round" />
            <circle cx="14" cy="29.5" r="3.4" fill="#EF4444" stroke="#FFF1F2" strokeWidth="2" />
          </svg>
          {/* Smaller secondary red ! near upper-left */}
          <svg
            width="20"
            height="28"
            viewBox="0 0 28 36"
            className="fixed drop-shadow-[0_0_6px_rgba(239,68,68,0.8)]"
            style={{
              left: '34%',
              top: '9%',
              transform: 'rotate(-6deg)',
              animation: 'petPulseSoft 0.85s ease-in-out 0.25s infinite',
            }}
            aria-hidden="true"
          >
            <path d="M 10 4 L 18 4 L 16.5 22 L 11.5 22 Z" fill="#F43F5E" stroke="#FFF1F2" strokeWidth="2.2" strokeLinejoin="round" />
            <circle cx="14" cy="29.5" r="3.4" fill="#F43F5E" stroke="#FFF1F2" strokeWidth="2" />
          </svg>
          {/* Right-side red ! near ear */}
          <svg
            width="24"
            height="32"
            viewBox="0 0 28 36"
            className="fixed drop-shadow-[0_0_8px_rgba(239,68,68,0.82)]"
            style={{
              right: '31%',
              top: '21%',
              transform: 'rotate(18deg)',
              animation: 'petPulseSoft 0.85s ease-in-out 0.45s infinite',
            }}
            aria-hidden="true"
          >
            <path d="M 10 4 L 18 4 L 16.5 22 L 11.5 22 Z" fill="#EF4444" stroke="#FFF1F2" strokeWidth="2.2" strokeLinejoin="round" />
            <circle cx="14" cy="29.5" r="3.4" fill="#EF4444" stroke="#FFF1F2" strokeWidth="2" />
          </svg>
        </div>
      )}

      {/* Sleepy state: cozy dreamy slumber aura & drifting Zzz/moon/sparkles around her body */}
      {state === 'sleepy' && (
        <div className="fixed inset-0 z-20 pointer-events-none select-none">
          {/* Soft dreamy crescent moon near left ear */}
          <span
            className="fixed text-[17px] text-amber-200 drop-shadow-[0_0_8px_rgba(253,230,138,0.85)]"
            style={{
              left: '30%',
              top: '14%',
              animation: 'petBottleFloat 4.2s ease-in-out infinite',
            }}
          >
            ☾
          </span>
          {/* Rising dreamy Zzz motes around head & shoulders */}
          <span
            className="fixed text-[13px] font-bold text-indigo-200/90 drop-shadow-[0_0_6px_rgba(165,180,252,0.85)]"
            style={{
              left: '27%',
              top: '28%',
              animation: 'petSleepZ 3.4s ease-in-out 0s infinite',
            }}
          >
            z
          </span>
          <span
            className="fixed text-[11px] font-bold text-purple-200/85 drop-shadow-[0_0_6px_rgba(216,180,254,0.8)]"
            style={{
              right: '29%',
              top: '32%',
              animation: 'petSleepZ 3.6s ease-in-out 0.9s infinite',
            }}
          >
            z ✦
          </span>
          {/* Soft dreamy translucent slumber bubbles drifting up around her torso */}
          <span
            className="fixed w-3 h-3 rounded-full"
            style={{
              left: '34%',
              top: '38%',
              background: 'radial-gradient(circle at 30% 30%, rgba(255,255,255,0.75), rgba(165,180,252,0.3))',
              border: '1px solid rgba(224,231,255,0.65)',
              animation: 'petSleepZ 4.0s ease-in-out 0.4s infinite',
            }}
          />
          <span
            className="fixed w-2 h-2 rounded-full"
            style={{
              right: '33%',
              top: '42%',
              background: 'radial-gradient(circle at 30% 30%, rgba(255,255,255,0.75), rgba(196,181,253,0.32))',
              border: '1px solid rgba(233,213,255,0.65)',
              animation: 'petSleepZ 3.8s ease-in-out 1.5s infinite',
            }}
          />
          <span
            className="fixed text-[12px] text-sky-200/85 drop-shadow-[0_0_6px_rgba(186,230,253,0.8)]"
            style={{
              left: '31%',
              top: '46%',
              animation: 'petSleepZ 4.2s ease-in-out 1.1s infinite',
            }}
          >
            ✦
          </span>
        </div>
      )}

      {/* Plump pastel cloud bubble beside her ear (same cute style as thinking) */}
      <div
        className="fixed z-20 pointer-events-none select-none"
        style={{
          right: '21%',
          top: '13%',
          animation: 'petBottleFloat 3.5s ease-in-out infinite',
        }}
      >
        <div
          className="relative flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold max-w-[134px]"
          style={{
            background: theme.bg,
            border: `1.8px solid ${theme.border}`,
            boxShadow: `${theme.glow}, inset 0 2px 3px rgba(255,255,255,0.9)`,
            color: theme.textColor,
          }}
        >
          <span className="absolute -top-1.5 -right-1 text-[10px] text-amber-400 drop-shadow-[0_0_4px_rgba(251,191,36,0.8)]">✦</span>
          {state === 'waiting_approval' && (
            <span className="shrink-0 text-[12px] leading-none" style={{ animation: 'petPulseSoft 1.2s ease-in-out infinite' }}>⚡</span>
          )}
          {state === 'done_waiting' && <span className="shrink-0 text-[12px] leading-none">☕</span>}
          {state === 'error' && <span className="shrink-0 text-[12px] leading-none font-extrabold text-red-600">!</span>}
          {state === 'sleepy' && (
            <span className="inline-flex items-baseline gap-0.5 font-bold tracking-tight text-indigo-500 shrink-0">
              <span className="text-[13px] leading-none" style={{ animation: 'petSleepZ 2.6s ease-in-out 0s infinite' }}>Z</span>
              <span className="text-[10px] leading-none" style={{ animation: 'petSleepZ 2.6s ease-in-out 0.45s infinite' }}>z</span>
              <span className="text-[8px] leading-none" style={{ animation: 'petSleepZ 2.6s ease-in-out 0.9s infinite' }}>z</span>
            </span>
          )}
          <span className="truncate leading-tight">
            {state === 'sleepy' ? '打盹中…' : state === 'done_waiting' ? '好啦~' : shortText}
          </span>

          {/* Two cute graduated trailing circles curving down-left toward her ear */}
          <span
            className="absolute -bottom-[11px] left-[2px] w-3 h-3 rounded-full"
            style={{
              background: theme.dotBg,
              border: `1.6px solid ${theme.border}`,
              boxShadow: '0 2px 6px rgba(15, 23, 42, 0.16)',
            }}
          />
          <span
            className="absolute -bottom-[20px] -left-[9px] w-2 h-2 rounded-full"
            style={{
              background: theme.dotBg,
              border: `1.4px solid ${theme.border}`,
              boxShadow: '0 1px 4px rgba(15, 23, 42, 0.14)',
            }}
          />
        </div>
      </div>
    </>
  );
}

export function PetAiOverlay({
  snapshot,
  clickThroughLocked,
  characterVisible,
  alwaysOnTop,
  taskbarLean,
  interactionBubble,
  networkPanelOpen,
  networkChecking,
  networkReport,
  onRerunNetworkCheck,
  onCloseNetworkPanel,
  onCopyNetworkReport,
  onPatchQuota,
  onSetDeepSeekConfig,
  onPasteDeepSeekKey,
  onCaptureScreen,
  onToggleAlwaysOnTop,
  onToggleCharacterVisible,
  onToggleTaskbarLean,
  registerInteractiveEl,
}: PetAiOverlayProps) {
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (clickThroughLocked && expandedModelId) {
      setExpandedModelId(null);
    }
  }, [clickThroughLocked, expandedModelId]);

  const renderQuickOrbs = (compactDock: boolean) => (
    <div
      ref={(el) => registerInteractiveEl('quick-action-orbs', el)}
      className={
        compactDock
          ? 'flex flex-col items-center gap-2 mt-2'
          : 'fixed z-20 flex flex-col items-center gap-2'
      }
      style={
        compactDock
          ? { pointerEvents: clickThroughLocked ? 'none' : 'auto' }
          : { right: '11%', top: '11%', pointerEvents: clickThroughLocked ? 'none' : 'auto' }
      }
      onPointerDown={(e) => {
        if (e.button !== 2) e.stopPropagation();
      }}
    >
      {/* Orb 1: Screenshot to clipboard */}
      <button
        type="button"
        onClick={onCaptureScreen}
        title="区域截图并复制到剪贴板"
        className="w-8 h-8 rounded-full flex items-center justify-center transition-all duration-250 cursor-pointer hover:scale-110 active:scale-95 focus:outline-none"
        style={{
          animation: 'petBottleFloat 4.4s ease-in-out 0s infinite',
          background: 'radial-gradient(circle at 32% 28%, rgba(125,211,252,0.55), rgba(30,27,75,0.82))',
          border: '1.3px solid rgba(186, 230, 253, 0.72)',
          boxShadow: '0 0 10px rgba(56, 189, 248, 0.42), inset 0 1px 2px rgba(255,255,255,0.45)',
        }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#E0F2FE" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
          <circle cx="12" cy="13" r="3" />
        </svg>
      </button>

      {/* Orb 2: Toggle always-on-top */}
      <button
        type="button"
        onClick={onToggleAlwaysOnTop}
        title={alwaysOnTop ? '当前已置顶（点击取消置顶）' : '当前未置顶（点击置顶所有窗口）'}
        className="w-8 h-8 rounded-full flex items-center justify-center transition-all duration-250 cursor-pointer hover:scale-110 active:scale-95 focus:outline-none"
        style={{
          animation: 'petBottleFloat 4.4s ease-in-out -1.4s infinite',
          background: alwaysOnTop
            ? 'radial-gradient(circle at 32% 28%, rgba(253,224,71,0.55), rgba(49,46,129,0.84))'
            : 'radial-gradient(circle at 32% 28%, rgba(148,163,184,0.35), rgba(15,23,42,0.75))',
          border: alwaysOnTop
            ? '1.3px solid rgba(254, 240, 138, 0.8)'
            : '1.2px solid rgba(148, 163, 184, 0.45)',
          boxShadow: alwaysOnTop
            ? '0 0 10px rgba(250, 204, 21, 0.45), inset 0 1px 2px rgba(255,255,255,0.45)'
            : '0 2px 6px rgba(15, 23, 42, 0.35)',
        }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={alwaysOnTop ? '#FEF08A' : '#CBD5E1'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 17v5" />
          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
        </svg>
      </button>

      {/* Orb 3: Toggle Live2D character visibility */}
      <button
        type="button"
        onClick={onToggleCharacterVisible}
        title={characterVisible ? '隐藏 Live2D 角色（仅保留水瓶与工具球）' : '显示 Live2D 角色'}
        className="w-8 h-8 rounded-full flex items-center justify-center transition-all duration-250 cursor-pointer hover:scale-110 active:scale-95 focus:outline-none"
        style={{
          animation: 'petBottleFloat 4.4s ease-in-out -2.8s infinite',
          background: characterVisible
            ? 'radial-gradient(circle at 32% 28%, rgba(196,181,253,0.58), rgba(49,46,129,0.84))'
            : 'radial-gradient(circle at 32% 28%, rgba(167,139,250,0.32), rgba(15,23,42,0.78))',
          border: characterVisible
            ? '1.3px solid rgba(221, 214, 254, 0.8)'
            : '1.2px solid rgba(167, 139, 250, 0.55)',
          boxShadow: characterVisible
            ? '0 0 10px rgba(167, 139, 250, 0.48), inset 0 1px 2px rgba(255,255,255,0.45)'
            : '0 2px 6px rgba(15, 23, 42, 0.35)',
        }}
      >
        {characterVisible ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#EDE9FE" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        ) : (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#C4B5FD" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
            <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
            <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
            <path d="m2 2 20 20" />
          </svg>
        )}
      </button>

      {/* Orb 4: Half-body Taskbar-Lean Mode (horizontal-only drag) */}
      <button
        type="button"
        onClick={onToggleTaskbarLean}
        title={taskbarLean ? '退出半身趴任务栏模式（恢复全身自由拖动）' : '半身趴在任务栏上（仅横向拖动）'}
        className="w-8 h-8 rounded-full flex items-center justify-center transition-all duration-250 cursor-pointer hover:scale-110 active:scale-95 focus:outline-none"
        style={{
          animation: 'petBottleFloat 4.4s ease-in-out -4.0s infinite',
          background: taskbarLean
            ? 'radial-gradient(circle at 32% 28%, rgba(244,114,182,0.62), rgba(88,28,135,0.88))'
            : 'radial-gradient(circle at 32% 28%, rgba(244,114,182,0.28), rgba(30,27,75,0.78))',
          border: taskbarLean
            ? '1.3px solid rgba(251, 207, 232, 0.85)'
            : '1.2px solid rgba(244, 114, 182, 0.48)',
          boxShadow: taskbarLean
            ? '0 0 11px rgba(244, 114, 182, 0.52), inset 0 1px 2px rgba(255,255,255,0.45)'
            : '0 2px 6px rgba(15, 23, 42, 0.35)',
        }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={taskbarLean ? '#FCE7F3' : '#F9A8D4'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {/* Cute cat ears + head resting above taskbar ledge */}
          <path d="M7 11V7l2.5 2h5L17 7v4" />
          <path d="M6.5 14.5c1-2.2 3-3.5 5.5-3.5s4.5 1.3 5.5 3.5" />
          {/* Taskbar ledge line */}
          <line x1="3" y1="18" x2="21" y2="18" strokeWidth="2.4" />
        </svg>
      </button>
    </div>
  );

  return (
    <>
      <style>{`
        @keyframes petBottleFloat {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-7px); }
        }
        @keyframes petLiquidWave {
          0% { transform: translateX(0px); }
          100% { transform: translateX(24px); }
        }
        @keyframes petBubbleRise {
          0% { transform: translateY(6px); opacity: 0; }
          35% { opacity: 0.75; }
          100% { transform: translateY(-10px); opacity: 0; }
        }
        @keyframes petStarSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        @keyframes petScanLine {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(34px); }
        }
        @keyframes petPulseSoft {
          0%, 100% { opacity: 0.72; transform: scale(0.96); }
          50% { opacity: 1; transform: scale(1.06); }
        }
        @keyframes petChatDot {
          0%, 80%, 100% { transform: translateY(0px); opacity: 0.45; }
          40% { transform: translateY(-3px); opacity: 1; }
        }
        @keyframes petSleepZ {
          0% { transform: translateY(2px) scale(0.88); opacity: 0.35; }
          50% { transform: translateY(-3px) scale(1.06); opacity: 1; }
          100% { transform: translateY(-7px) scale(0.92); opacity: 0.25; }
        }
      `}</style>

      {/* Click interaction easter-egg social chat bubble (takes priority over AI state bubble for 2.5s) */}
      {characterVisible && interactionBubble && (
        <div
          className="fixed z-25 pointer-events-none select-none"
          style={{
            right: '21%',
            top: '9%',
            animation: 'petBottleFloat 2.4s ease-in-out infinite',
          }}
        >
          <div
            className="relative flex items-center gap-1 px-2.5 py-1.5 rounded-2xl rounded-bl-[4px] text-[11px] font-medium whitespace-nowrap"
            style={
              interactionBubble.kind === 'headpat'
                ? {
                    background: 'linear-gradient(135deg, rgba(157, 23, 77, 0.92), rgba(107, 33, 168, 0.9))',
                    border: '1.2px solid rgba(251, 207, 232, 0.85)',
                    boxShadow: '0 4px 16px rgba(244, 114, 182, 0.45), inset 0 1px 1px rgba(255,255,255,0.28)',
                    color: '#FDF2F8',
                    backdropFilter: 'blur(8px)',
                  }
                : interactionBubble.kind === 'teacup' || interactionBubble.kind === 'hydration'
                  ? {
                      background: 'linear-gradient(135deg, rgba(255, 251, 235, 0.96), rgba(254, 243, 199, 0.94))',
                      border: '1.6px solid rgba(251, 191, 36, 0.88)',
                      boxShadow: '0 4px 16px rgba(251, 191, 36, 0.38), inset 0 2px 3px rgba(255,255,255,0.9)',
                      color: '#92400E',
                    }
                  : interactionBubble.kind === 'alert'
                    ? {
                        background: 'linear-gradient(135deg, rgba(254, 242, 242, 0.97), rgba(254, 226, 226, 0.95))',
                        border: '1.6px solid rgba(239, 68, 68, 0.9)',
                        boxShadow: '0 4px 16px rgba(239, 68, 68, 0.4), inset 0 2px 3px rgba(255,255,255,0.9)',
                        color: '#991B1B',
                      }
                    : {
                        background: 'linear-gradient(135deg, rgba(250, 245, 255, 0.96), rgba(233, 213, 255, 0.94))',
                        border: '1.6px solid rgba(192, 132, 252, 0.85)',
                        boxShadow: '0 4px 16px rgba(168, 85, 247, 0.38), inset 0 2px 3px rgba(255,255,255,0.9)',
                        color: '#581C87',
                      }
            }
          >
            <span>{interactionBubble.text}</span>
            <svg width="10" height="9" viewBox="0 0 10 9" className="absolute -bottom-[6px] left-[3px]" aria-hidden="true">
              <path
                d="M 1 0 L 9 0 L 0 8 Z"
                fill={
                  interactionBubble.kind === 'headpat'
                    ? '#831843'
                    : interactionBubble.kind === 'teacup' || interactionBubble.kind === 'hydration'
                      ? '#FEF3C7'
                      : interactionBubble.kind === 'alert'
                        ? '#FEE2E2'
                        : '#E9D5FF'
                }
              />
            </svg>
          </div>
        </div>
      )}

      {/* Active AI state social-app chat bubble (only when character is visible & no interaction bubble) */}
      {characterVisible && !interactionBubble && snapshot?.enabled && (
        <FloatingStateProp state={snapshot.state} detail={snapshot.detail} />
      )}

      {/* Left vertical column: 5 floating potion bottles (+ 4 quick orbs docked below when character is hidden) */}
      {((snapshot && snapshot.bottlesVisible) || !characterVisible) && (
        <div
          className="fixed z-20 flex flex-col items-center gap-1.5 pointer-events-none"
          style={{ left: '15%', top: '6%' }}
        >
          {!characterVisible && (
            <div
              ref={(el) => registerInteractiveEl('hidden-drag-handle', el)}
              title="按住拖动水瓶与工具栏（右键打开菜单）"
              className="w-10 h-4 rounded-full flex items-center justify-center gap-0.5 mb-0.5 cursor-grab active:cursor-grabbing select-none transition-all hover:scale-105 opacity-85 hover:opacity-100"
              style={{
                pointerEvents: clickThroughLocked ? 'none' : 'auto',
                background: 'rgba(49, 46, 129, 0.82)',
                border: '1px solid rgba(196, 181, 253, 0.65)',
                boxShadow: '0 2px 8px rgba(15, 23, 42, 0.42)',
              }}
            >
              <span className="w-1 h-1 rounded-full bg-indigo-200/90" />
              <span className="w-1 h-1 rounded-full bg-indigo-200/90" />
              <span className="w-1 h-1 rounded-full bg-indigo-200/90" />
            </div>
          )}
          {snapshot?.bottlesVisible &&
            snapshot.models.slice(0, BOTTLE_DELAYS.length).map((model, idx, arr) => (
              <PotionBottle
                key={model.id}
                model={model}
                index={idx}
                totalCount={arr.length}
                delaySec={BOTTLE_DELAYS[idx]}
                nowMs={nowMs}
                expanded={expandedModelId === model.id}
                clickThroughLocked={clickThroughLocked}
                deepseekConfigured={snapshot.deepseekConfigured}
                deepseekKeyPersisted={snapshot.deepseekKeyPersisted}
                deepseekBudgetCny={snapshot.deepseekBudgetCny}
                onToggleExpand={() =>
                  setExpandedModelId((prev) => (prev === model.id ? null : model.id))
                }
                onPatchQuota={onPatchQuota}
                onSetDeepSeekConfig={onSetDeepSeekConfig}
                onPasteDeepSeekKey={onPasteDeepSeekKey}
                registerInteractiveEl={registerInteractiveEl}
              />
            ))}
          {!characterVisible && renderQuickOrbs(true)}
        </div>
      )}

      {/* Upper-right floating quick-action orbs when character is visible */}
      {characterVisible && renderQuickOrbs(false)}

      {/* On-demand Network & IP Purity Diagnostic Card */}
      {networkPanelOpen && (
        <div
          ref={(el) => registerInteractiveEl('network-doctor-panel', el)}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed left-1/2 top-[10%] -translate-x-1/2 z-35 w-[248px] rounded-2xl p-3 text-[11px] text-slate-100 shadow-2xl"
          style={{
            pointerEvents: clickThroughLocked ? 'none' : 'auto',
            background: 'rgba(15, 23, 42, 0.94)',
            backdropFilter: 'blur(12px)',
            border: '1.2px solid rgba(167, 139, 250, 0.45)',
          }}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="font-semibold text-indigo-200 flex items-center gap-1.5">
              <span>🌐</span>
              <span>网络与 IP 纯净度体检</span>
            </span>
            <button
              type="button"
              onClick={onCloseNetworkPanel}
              className="text-slate-400 hover:text-white px-1 cursor-pointer"
            >
              ✕
            </button>
          </div>

          {networkChecking && (
            <div className="py-5 text-center text-indigo-200/90 space-y-1">
              <div className="text-[12px] font-medium">正在检测出口 IP 与反重力连通性…</div>
              <div className="text-[10px] text-slate-400">自动遵循当前系统代理 / TUN</div>
            </div>
          )}

          {!networkChecking && networkReport && (
            <div className="space-y-2">
              {/* Overall Antigravity verdict banner */}
              <div
                className="rounded-xl px-2.5 py-1.5 text-[10.5px] font-medium leading-snug"
                style={{
                  background:
                    networkReport.agyVerdictLevel === 'good'
                      ? 'rgba(16, 185, 129, 0.18)'
                      : networkReport.agyVerdictLevel === 'warn'
                        ? 'rgba(245, 158, 11, 0.18)'
                        : 'rgba(239, 68, 68, 0.2)',
                  border:
                    networkReport.agyVerdictLevel === 'good'
                      ? '1px solid rgba(52, 211, 153, 0.45)'
                      : networkReport.agyVerdictLevel === 'warn'
                        ? '1px solid rgba(251, 191, 36, 0.45)'
                        : '1px solid rgba(248, 113, 113, 0.5)',
                  color:
                    networkReport.agyVerdictLevel === 'good'
                      ? '#A7F3D0'
                      : networkReport.agyVerdictLevel === 'warn'
                        ? '#FDE68A'
                        : '#FECACA',
                }}
              >
                {networkReport.agyVerdictLevel === 'good'
                  ? '✅ '
                  : networkReport.agyVerdictLevel === 'warn'
                    ? '⚠️ '
                    : '❌ '}
                {networkReport.agyVerdictText}
              </div>

              {/* Exit IP + Purity */}
              <div className="rounded-xl bg-white/5 p-2 space-y-1 text-[10.5px]">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400 shrink-0">出口 IP</span>
                  <span className="font-mono text-slate-100 truncate">
                    {networkReport.ipInfo?.ip || '未获取'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400 shrink-0">归属地</span>
                  <span className="text-slate-100 truncate">
                    {networkReport.ipInfo
                      ? `${networkReport.ipInfo.countryCode} · ${networkReport.ipInfo.city || networkReport.ipInfo.country}`
                      : '未知'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400 shrink-0">运营商</span>
                  <span className="text-slate-200 truncate">
                    {networkReport.ipInfo?.isp || '未知'}
                  </span>
                </div>
                <div className="flex justify-between gap-2 pt-0.5 border-t border-white/10">
                  <span className="text-slate-400 shrink-0">IP 纯净度</span>
                  <span
                    className={
                      networkReport.purity.level === 'good'
                        ? 'text-emerald-300 font-medium'
                        : networkReport.purity.level === 'warn'
                          ? 'text-amber-300 font-medium'
                          : 'text-rose-300 font-medium'
                    }
                  >
                    {networkReport.purity.score > 0 ? `${networkReport.purity.score}分 · ` : ''}
                    {networkReport.purity.typeLabel}
                  </span>
                </div>
              </div>

              {/* Key AI Endpoints */}
              <div className="rounded-xl bg-white/5 p-2 space-y-1 text-[10px]">
                {networkReport.endpoints.map((ep) => (
                  <div key={ep.label} className="flex items-center justify-between gap-2">
                    <span className="text-slate-300 truncate">{ep.label}</span>
                    <span className={ep.ok ? 'text-emerald-300 font-mono shrink-0' : 'text-rose-300 shrink-0'}>
                      {ep.ok ? `● ${ep.note}` : `✕ ${ep.note}`}
                    </span>
                  </div>
                ))}
              </div>

              {/* Action buttons */}
              <div className="flex gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={onRerunNetworkCheck}
                  className="flex-1 rounded-lg bg-indigo-500/75 hover:bg-indigo-500 py-1 text-[10.5px] font-medium text-white cursor-pointer"
                >
                  重新检测
                </button>
                <button
                  type="button"
                  onClick={onCopyNetworkReport}
                  className="flex-1 rounded-lg bg-white/12 hover:bg-white/20 py-1 text-[10.5px] text-slate-100 cursor-pointer"
                >
                  复制报告
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
