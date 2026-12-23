import React, { useMemo, useState } from 'react';
import { Copy, X } from 'lucide-react';
import rawPieces from '../workshop/pieces.json';
import { useI18n, type Locale } from '../i18n/translations';
import { copyTextToClipboard } from '../utils/clipboard';
import { getPrompt, WORKSHOP_URL } from '../workshop/antigravityPrompt';
import { AntigravityCopiedDialog } from './AntigravityCopiedDialog';
import { BILIBILI_URL, X_POST_URL } from './BrandLinkWithGuide';

const COVER_MODULES = import.meta.glob<string>('../../docs/workshop/*.{jpg,jpeg,png,webp}', {
  eager: true,
  import: 'default',
});

function resolveCover(filename: string): string {
  return COVER_MODULES[`../../docs/workshop/${filename}`] ?? '';
}

type Platform = 'all' | 'bilibili' | 'x' | 'github';

type PieceRecord = {
  id: string;
  platform: Exclude<Platform, 'all'>;
  cover: string;
  href: string;
  author: string;
  date: string;
  title: Record<Locale, string>;
};

type Piece = PieceRecord & { src: string };

const PIECES: Piece[] = (rawPieces as PieceRecord[]).map((piece) => ({
  ...piece,
  src: resolveCover(piece.cover),
}));

const FILTER_LABELS: Record<Locale, Record<Platform, string>> = {
  'zh-CN': { all: '全部', bilibili: 'B站', x: 'X', github: 'GitHub' },
  'zh-TW': { all: '全部', bilibili: 'B站', x: 'X', github: 'GitHub' },
  en: { all: 'All', bilibili: 'Bilibili', x: 'X', github: 'GitHub' },
  ja: { all: 'すべて', bilibili: 'Bilibili', x: 'X', github: 'GitHub' },
  ko: { all: '전체', bilibili: 'Bilibili', x: 'X', github: 'GitHub' },
};

export interface WorkshopDrawerProps {
  placement: 'desktop' | 'mobile';
  panelRef: React.RefObject<HTMLElement | null>;
  panelStyle: React.CSSProperties;
  copy: {
    title: string;
    hint: string;
    submit: string;
    biliComment: string;
    xComment: string;
    all: string;
    close: string;
    copyPrompt: string;
  };
  promptOpen: boolean;
  onPromptOpenChange: (open: boolean) => void;
  onClose: () => void;
}

export const WorkshopDrawer: React.FC<WorkshopDrawerProps> = ({
  placement,
  panelRef,
  panelStyle,
  copy,
  promptOpen,
  onPromptOpenChange,
  onClose,
}) => {
  const { locale } = useI18n();
  const filterLabels = FILTER_LABELS[locale];
  const [platform, setPlatform] = useState<Platform>('all');
  const [manualPrompt, setManualPrompt] = useState(false);

  const visiblePieces = useMemo(
    () => (platform === 'all' ? PIECES : PIECES.filter((p) => p.platform === platform)),
    [platform],
  );

  const copyPrompt = async (): Promise<void> => {
    setManualPrompt(!(await copyTextToClipboard(getPrompt(locale, 'workshop'))));
    onPromptOpenChange(true);
  };

  return (
    <>
      <section
        ref={panelRef}
        data-tour="workshop"
        aria-label={copy.title}
        className={`pointer-events-auto fixed z-40 hig-material-elevated rounded-[20px] p-3 flex flex-col gap-2.5 overflow-hidden ${
          placement === 'desktop'
            ? 'bottom-4 left-[288px] w-[min(640px,calc(100vw-620px))]'
            : ''
        }`}
        style={{
          ...panelStyle,
          border: '1px solid var(--md-sys-color-primary)',
        }}
      >
        <div className="flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold leading-tight" style={{ color: 'var(--md-sys-color-on-surface)' }}>
              {copy.title}
            </h2>
            <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {copy.hint}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.close}
            data-tooltip={copy.close}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer shrink-0 hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col gap-2.5 pr-0.5">
          <div className="shrink-0">
            <p className="text-[11px] leading-snug" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {copy.submit}
            </p>
            <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <a
                href={BILIBILI_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11.5px] font-medium underline-offset-2 hover:underline"
                style={{ color: 'var(--md-sys-color-primary)' }}
              >
                {copy.biliComment}
              </a>
              <a
                href={X_POST_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11.5px] font-medium underline-offset-2 hover:underline"
                style={{ color: 'var(--md-sys-color-primary)' }}
              >
                {copy.xComment}
              </a>
            </span>
            <button
              type="button"
              onClick={() => void copyPrompt()}
              className="md3-interactive mt-2 h-8 px-3 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--md-sys-color-primary)',
                color: 'var(--md-sys-color-on-primary)',
              }}
            >
              <Copy className="w-3.5 h-3.5" />
              {copy.copyPrompt}
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0 overflow-x-auto">
            {(['all', 'bilibili', 'x', 'github'] as const).map((tab) => {
              const active = platform === tab;
              const count = tab === 'all' ? PIECES.length : PIECES.filter((p) => p.platform === tab).length;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPlatform(tab)}
                  aria-pressed={active}
                  className="md3-interactive h-6 px-2.5 rounded-full text-[11px] font-medium cursor-pointer shrink-0 transition-colors"
                  style={
                    active
                      ? {
                          background: 'var(--md-sys-color-primary)',
                          color: 'var(--md-sys-color-on-primary)',
                        }
                      : {
                          background: 'var(--md-sys-color-surface-container)',
                          color: 'var(--md-sys-color-on-surface-variant)',
                        }
                  }
                >
                  {filterLabels[tab]} · {count}
                </button>
              );
            })}
          </div>

          <div
            className={`grid gap-2 content-start items-start ${
              placement === 'desktop' ? 'grid-cols-5' : 'grid-cols-2 sm:grid-cols-3'
            }`}
          >
            {visiblePieces.map((piece) => (
              <a
                key={piece.href}
                href={piece.href}
                target="_blank"
                rel="noopener noreferrer"
                className="md3-interactive group min-w-0 self-start rounded-[12px] overflow-hidden flex flex-col"
                style={{ background: 'var(--md-sys-color-surface-container)' }}
              >
                {piece.src && <span className="relative block w-full aspect-[16/9] overflow-hidden shrink-0">
                  <img
                    src={piece.src}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="absolute inset-0 w-full h-full object-contain object-center"
                    draggable={false}
                  />
                </span>}
                <span className="block px-1.5 py-1 min-w-0">
                  <span className="block text-[11px] font-medium truncate" style={{ color: 'var(--md-sys-color-on-surface)' }}>
                    {piece.title[locale]}
                  </span>
                  <span className="block text-[10px] truncate" style={{ color: 'var(--md-sys-color-primary)' }}>
                    {piece.author}
                  </span>
                </span>
              </a>
            ))}
          </div>

          <a
            href={WORKSHOP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-[11.5px] font-medium underline-offset-2 hover:underline"
            style={{ color: 'var(--md-sys-color-primary)' }}
          >
            {copy.all}
          </a>
        </div>
      </section>
      <AntigravityCopiedDialog
        variant="workshop"
        manual={manualPrompt}
        open={promptOpen}
        onClose={() => onPromptOpenChange(false)}
      />
    </>
  );
};
