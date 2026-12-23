import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n, type Locale } from '../i18n/translations';
import {
  WORKSHOP_LAYOUT,
  buildWorkshopPanelStyle,
  resolveWorkshopEscapeAction,
  shouldDismissWorkshopOnOutsidePointerDown,
} from '../workshop/workshopShelfLayout';

const LazyWorkshopDrawer = lazy(() =>
  import('./WorkshopDrawer').then((m) => ({ default: m.WorkshopDrawer })),
);

// Only bundle the 6 closed-pill avatars eagerly; the full gallery JSON, prompt, and 45 covers
// load lazily when the user opens the drawer. Literal paths keep single-pack ZIP builds clean.
const PILL_COVER_FILES = [
  'bv1ceuhzuer3.jpg',
  'bv1kcuezieai.jpg',
  'darktama-mahiro.jpg',
  'zhouyu-hakimi.jpg',
  'sonata1015-us.jpg',
  'sonata1015-cn.jpg',
] as const;

const PILL_COVER_MODULES = import.meta.glob<string>(
  [
    '../../docs/workshop/bv1ceuhzuer3.jpg',
    '../../docs/workshop/bv1kcuezieai.jpg',
    '../../docs/workshop/darktama-mahiro.jpg',
    '../../docs/workshop/zhouyu-hakimi.jpg',
    '../../docs/workshop/sonata1015-us.jpg',
    '../../docs/workshop/sonata1015-cn.jpg',
  ],
  { eager: true, import: 'default' },
);

const PILL_COVERS = PILL_COVER_FILES.map((file) => ({
  key: file,
  src: PILL_COVER_MODULES[`../../docs/workshop/${file}`] ?? '',
})).filter((entry) => entry.src);

type Copy = {
  title: string;
  hint: string;
  submit: string;
  biliComment: string;
  xComment: string;
  all: string;
  close: string;
  copyPrompt: string;
};

const COPY: Record<Locale, Copy> = {
  'zh-CN': {
    title: '创意工坊',
    hint: '用这个仓库做出的角色',
    submit: '投稿：把视频或图片发到 B 站或 X，在评论区 @ 作者',
    biliComment: 'B站评论区',
    xComment: 'X 评论区',
    all: '讨论帖里的全部作品',
    close: '收起',
    copyPrompt: '复制 Prompt 到 Antigravity',
  },
  'zh-TW': {
    title: '創意工坊',
    hint: '用這個倉庫做出的角色',
    submit: '投稿：把影片或圖片發到 B 站或 X，在留言區 @ 作者',
    biliComment: 'B站留言區',
    xComment: 'X 留言區',
    all: '討論串裡的全部作品',
    close: '收起',
    copyPrompt: '複製 Prompt 到 Antigravity',
  },
  en: {
    title: 'Workshop',
    hint: 'Characters made with this repo',
    submit: 'Post a video or image on Bilibili or X, and @ the author in the comments',
    biliComment: 'Bilibili comments',
    xComment: 'X comments',
    all: 'Every work in the thread',
    close: 'Close',
    copyPrompt: 'Copy prompt for Antigravity',
  },
  ja: {
    title: '工房',
    hint: 'このリポジトリで作られたキャラクター',
    submit: '動画か画像を Bilibili か X に投稿し、コメントで作者を @',
    biliComment: 'Bilibili のコメント',
    xComment: 'X のコメント',
    all: 'スレッドの全作品',
    close: '閉じる',
    copyPrompt: 'Antigravity 用プロンプトをコピー',
  },
  ko: {
    title: '공방',
    hint: '이 저장소로 만든 캐릭터',
    submit: '영상이나 이미지를 빌리빌리 또는 X에 올리고, 댓글에서 작성자를 @',
    biliComment: '빌리빌리 댓글',
    xComment: 'X 댓글',
    all: '스레드의 전체 작품',
    close: '닫기',
    copyPrompt: 'Antigravity용 프롬프트 복사',
  },
};

interface WorkshopShelfProps {
  placement: 'desktop' | 'mobile';
  onOpenChange?: (open: boolean) => void;
}

function readViewportHeight(): number {
  if (typeof window === 'undefined') return 900;
  // Match CSS `100dvh` (dynamic layout viewport) instead of `visualViewport.height`,
  // so mobile pinch-zoom does not falsely trigger compact-height repositioning.
  return Math.round(window.innerHeight);
}

function hasBlockingExternalModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[aria-modal="true"], dialog[open]'));
}

export const WorkshopShelf: React.FC<WorkshopShelfProps> = ({ placement, onOpenChange }) => {
  const { locale } = useI18n();
  const copy = COPY[locale];
  const [open, setOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(readViewportHeight);
  const pillRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  useLayoutEffect(() => {
    if (!open && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const syncHeight = () => setViewportHeight(readViewportHeight());
    syncHeight();
    window.addEventListener('resize', syncHeight);
    window.addEventListener('orientationchange', syncHeight);
    return () => {
      window.removeEventListener('resize', syncHeight);
      window.removeEventListener('orientationchange', syncHeight);
    };
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveWorkshopEscapeAction({
        open,
        promptOpen,
        key: event.key,
        isComposing: event.isComposing,
        hasExternalModal: !promptOpen && hasBlockingExternalModal(),
      });
      if (action === 'prompt') {
        event.preventDefault();
        event.stopPropagation();
        setPromptOpen(false);
      } else if (action === 'panel') {
        event.preventDefault();
        event.stopPropagation();
        restoreFocusRef.current = true;
        setOpen(false);
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      const isInsidePanel = Boolean(target && panelRef.current?.contains(target));
      if (
        shouldDismissWorkshopOnOutsidePointerDown({
          open,
          promptOpen,
          isInsidePanel,
          hasExternalModal: !promptOpen && hasBlockingExternalModal(),
        })
      ) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, promptOpen]);

  useLayoutEffect(() => {
    if (placement !== 'desktop' || open) return;
    const el = pillRef.current;
    if (!el) return;
    const write = () => {
      document.documentElement.style.setProperty(
        '--workshop-pill-right',
        `${Math.ceil(el.getBoundingClientRect().right)}px`,
      );
    };
    write();
    const observer = new ResizeObserver(write);
    observer.observe(el);
    window.addEventListener('resize', write);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', write);
    };
  }, [placement, open, locale, copy.hint, copy.title]);

  const mobileBottom = `calc(max(${WORKSHOP_LAYOUT.mobileMinSafeBottomPx}px, env(safe-area-inset-bottom)) + ${WORKSHOP_LAYOUT.mobileDockedBottomOffsetPx}px)`;

  if (!open) {
    return (
      <div
        ref={pillRef}
        data-tour="workshop"
        className={placement === 'desktop' ? 'desktop-workshop pointer-events-auto fixed bottom-4 left-3 z-40' : 'mobile-workshop pointer-events-auto fixed left-2.5 z-40'}
        style={placement === 'mobile' ? { bottom: mobileBottom } : undefined}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            setViewportHeight(readViewportHeight());
            setOpen(true);
          }}
          aria-expanded={false}
          aria-label={`${copy.title}. ${copy.hint}`}
          className={`md3-interactive rounded-full flex items-center cursor-pointer max-w-[calc(100vw-20px)] ${
            placement === 'mobile' ? 'h-11 pl-1 pr-3.5 gap-2' : 'h-12 pl-1.5 pr-4 gap-2.5'
          }`}
          style={{
            background: 'var(--md-sys-color-primary)',
            color: 'var(--md-sys-color-on-primary)',
            boxShadow: '0 10px 28px color-mix(in srgb, var(--md-sys-color-primary) 42%, transparent)',
          }}
        >
          <span className="flex items-center shrink-0">
            {PILL_COVERS.map((piece, index) => (
              <img
                key={piece.key}
                src={piece.src}
                alt=""
                className={`rounded-full object-cover ${placement === 'mobile' ? 'w-7 h-7' : 'w-8 h-8'}`}
                style={{
                  marginLeft: index === 0 ? 0 : placement === 'mobile' ? -8 : -10,
                  boxShadow: '0 0 0 2px var(--md-sys-color-primary)',
                }}
                draggable={false}
              />
            ))}
          </span>
          <span className="text-left leading-tight min-w-0">
            <span className="block text-[13px] font-semibold tracking-[-0.01em] truncate">{copy.title}</span>
            {placement === 'desktop' && (
              <span className="block text-[10.5px] font-medium opacity-80 truncate">{copy.hint}</span>
            )}
          </span>
        </button>
      </div>
    );
  }

  const panelStyle = buildWorkshopPanelStyle(placement, viewportHeight);

  return (
    <Suspense fallback={null}>
      <LazyWorkshopDrawer
        placement={placement}
        panelRef={panelRef}
        panelStyle={panelStyle}
        copy={copy}
        promptOpen={promptOpen}
        onPromptOpenChange={setPromptOpen}
        onClose={() => setOpen(false)}
      />
    </Suspense>
  );
};
