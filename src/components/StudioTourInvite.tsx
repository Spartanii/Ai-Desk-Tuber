import { useEffect, useRef, useState } from 'react';
import { CircleHelp, X } from 'lucide-react';
import { useI18n } from '../i18n/translations';

export const TOUR_DONE_KEY = 'live2d-studio-tour-done';

// An invitation never blocks the first interaction or opens over a task in progress.
export function TourInvite({ onStart }: { onStart: () => void }) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => {
    try { return localStorage.getItem(TOUR_DONE_KEY) !== '1'; } catch { return true; }
  });
  const dismiss = () => {
    setVisible(false);
    try { localStorage.setItem(TOUR_DONE_KEY, '1'); } catch { /* private browsing */ }
  };
  useEffect(() => {
    if (!visible) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', outside, true);
    };
  }, [visible]);
  if (!visible) return null;
  return (
    <div ref={root} className="tour-invite hig-material-elevated">
      <button type="button" onClick={() => { dismiss(); onStart(); }}
        aria-haspopup="dialog" aria-label={t.tourReplay} className="md3-interactive">
        <CircleHelp size={18} /><span>{t.tourReplay}</span>
      </button>
      <button type="button" onClick={dismiss} aria-label={t.guideDismiss} className="md3-interactive">
        <X size={15} />
      </button>
    </div>
  );
}
