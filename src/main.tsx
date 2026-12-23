import { Component, StrictMode, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { I18nProvider } from './i18n/translations';
import { installFastTooltips } from './utils/fastTooltip';

const App = lazy(() => import('./App'));
const PetApp = lazy(() => import('./PetApp'));
const RadialMenuApp = lazy(() => import('./RadialMenuApp'));

const appFallback = (
  <div
    className="fixed inset-0"
    style={{ backgroundColor: 'var(--stage-radial-b, #0e131f)' }}
    aria-hidden="true"
  />
);

const urlMode =
  typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('mode') : null;
const isPetMode = urlMode === 'pet';
const isRadialMode = urlMode === 'radial';

interface BoundaryCopy {
  title: string;
  body: string;
  retry: string;
  reload: string;
}

function getBoundaryCopy(): BoundaryCopy {
  const lang = typeof navigator !== 'undefined' ? (navigator.language || '').toLowerCase() : 'en';
  if (lang.startsWith('zh-tw') || lang.startsWith('zh-hk') || lang.startsWith('zh-hant')) {
    return {
      title: '介面載入發生問題',
      body: '請重試或重新整理頁面以恢復。',
      retry: '重試',
      reload: '重新整理',
    };
  }
  if (lang.startsWith('zh')) {
    return {
      title: '界面加载出现问题',
      body: '请重试或刷新页面以恢复。',
      retry: '重试',
      reload: '刷新页面',
    };
  }
  if (lang.startsWith('ja')) {
    return {
      title: '画面の読み込みに失敗しました',
      body: '再試行するか、ページを再読み込みしてください。',
      retry: '再試行',
      reload: '再読み込み',
    };
  }
  if (lang.startsWith('ko')) {
    return {
      title: '화면을 불러오지 못했습니다',
      body: '다시 시도하거나 페이지를 새로고침하세요.',
      retry: '다시 시도',
      reload: '새로고침',
    };
  }
  return {
    title: 'Unable to display the stage',
    body: 'Retry rendering or reload the page to recover.',
    retry: 'Retry',
    reload: 'Reload',
  };
}

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends Component<{ children: ReactNode; petMode: boolean }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled UI error:', error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const copy = getBoundaryCopy();
    if (this.props.petMode) {
      return (
        <div className="fixed inset-0 flex items-center justify-center p-3 pointer-events-none">
          <div
            role="alert"
            className="pointer-events-auto max-w-[260px] px-3 py-2.5 rounded-xl text-[12px] text-center shadow-lg"
            style={{
              background: 'rgba(15, 23, 42, 0.88)',
              color: '#f8fafc',
              border: '1px solid rgba(255, 255, 255, 0.18)',
            }}
          >
            <p className="font-semibold">{copy.title}</p>
            <p className="mt-1 opacity-80 [overflow-wrap:anywhere]">{error.message || copy.body}</p>
            <div className="mt-2 flex items-center justify-center gap-2">
              <button
                type="button"
                className="px-2.5 py-1 rounded-full border border-white/25 cursor-pointer"
                onClick={this.handleRetry}
              >
                {copy.retry}
              </button>
              <button
                type="button"
                className="px-2.5 py-1 rounded-full bg-white text-slate-900 font-medium cursor-pointer"
                onClick={this.handleReload}
              >
                {copy.reload}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div
        className="fixed inset-0 flex items-center justify-center p-6"
        style={{
          backgroundColor: 'var(--stage-radial-b, #0e131f)',
          color: 'var(--md-sys-color-on-surface, #e2e8f0)',
        }}
      >
        <div
          role="alert"
          className="max-w-md w-full rounded-2xl p-6 text-center shadow-xl"
          style={{
            background: 'var(--md-sys-color-surface-container, #1e293b)',
            border: '1px solid var(--md-sys-color-outline-variant, rgba(255,255,255,0.14))',
          }}
        >
          <h1 className="text-base font-semibold">{copy.title}</h1>
          <p className="mt-2 text-sm opacity-85">{copy.body}</p>
          {error.message && (
            <p className="mt-2 text-xs opacity-65 [overflow-wrap:anywhere]">{error.message}</p>
          )}
          <div className="mt-4 flex items-center justify-center gap-3">
            <button
              type="button"
              className="min-h-10 px-4 rounded-full text-sm font-medium cursor-pointer"
              style={{
                border: '1px solid var(--md-sys-color-outline-variant, rgba(255,255,255,0.2))',
              }}
              onClick={this.handleRetry}
            >
              {copy.retry}
            </button>
            <button
              type="button"
              className="min-h-10 px-4 rounded-full text-sm font-medium cursor-pointer"
              style={{
                background: 'var(--md-sys-color-primary, #38bdf8)',
                color: 'var(--md-sys-color-on-primary, #082f49)',
              }}
              onClick={this.handleReload}
            >
              {copy.reload}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

if (typeof document !== 'undefined') {
  if (isPetMode || isRadialMode) {
    document.documentElement.classList.add('pet-transparent-mode');
    document.body.classList.add('pet-transparent-mode');
  }
  installFastTooltips(document);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootErrorBoundary petMode={isPetMode || isRadialMode}>
      <I18nProvider>
        {isRadialMode ? (
          <Suspense fallback={null}>
            <RadialMenuApp />
          </Suspense>
        ) : isPetMode ? (
          <Suspense fallback={null}>
            <PetApp />
          </Suspense>
        ) : (
          <Suspense fallback={appFallback}>
            <App />
          </Suspense>
        )}
      </I18nProvider>
    </RootErrorBoundary>
  </StrictMode>
);
