import type { WebcamFpsLimit } from '../types/live2d';
import { WEBCAM_FPS_LIMIT_OPTIONS } from 'banana-live2d-player/tracking';
import { useI18n } from '../i18n/translations';

interface WebcamFpsCapControlProps {
  value: WebcamFpsLimit;
  onChange: (limit: WebcamFpsLimit) => void;
  /** Camera frames that really reach the page per second, which can stay below the cap. */
  cameraFps?: number;
  size?: 'compact' | 'regular';
}

export function WebcamFpsCapControl({
  value,
  onChange,
  cameraFps,
  size = 'compact',
}: WebcamFpsCapControlProps) {
  const { t } = useI18n();
  const compact = size === 'compact';
  return (
    <div
      className={`flex items-center justify-between gap-2 ${compact ? 'px-0.5' : ''}`}
      data-webcam-fps-cap=""
    >
      <span
        className={`${compact ? 'text-[10.5px]' : 'text-[11.5px]'} font-medium shrink-0`}
        style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
      >
        {t.webcamFps}
        {cameraFps !== undefined ? (
          <span className="block text-[10px] font-normal opacity-80" data-webcam-camera-fps="">
            {`${t.cameraFpsActual} ${cameraFps} FPS`}
          </span>
        ) : null}
      </span>
      <div
        role="group"
        aria-label={t.webcamFps}
        className="inline-flex items-center gap-0.5 p-0.5 rounded-full shrink-0"
        style={{
          background: 'var(--md-sys-color-surface-container)',
          border: '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        {WEBCAM_FPS_LIMIT_OPTIONS.map((limit) => {
          const active = value === limit;
          return (
            <button
              key={limit}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(limit)}
              className={`md3-interactive ${
                compact ? 'h-6 px-2 text-[10px]' : 'h-8 px-2.5 text-[11px]'
              } rounded-full font-medium cursor-pointer`}
              style={{
                background: active ? 'var(--md-sys-color-secondary-container)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-secondary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              {limit === 0 ? t.fpsUnlimited : `${limit} FPS`}
            </button>
          );
        })}
      </div>
    </div>
  );
}
