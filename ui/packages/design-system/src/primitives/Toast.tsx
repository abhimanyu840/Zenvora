import { useEffect } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon } from './Icon';

export type ToastTone = 'ok' | 'warn' | 'crit' | 'info';

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: ToastTone;
  durationMs?: number;
}

export interface ToastRegionProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

const styles = stylex.create({
  region: {
    position: 'fixed',
    right: '20px',
    bottom: '20px',
    zIndex: 1000,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    width: '360px',
    maxWidth: 'calc(100vw - 32px)',
    pointerEvents: 'none',
  },
  toast: {
    pointerEvents: 'auto',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: '12px',
    paddingInline: '14px',
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textPrimary,
    boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
    fontFamily: tokens.fontSans,
  },
  toastOk: {
    borderLeftWidth: '3px',
    borderLeftColor: tokens.statusOk,
  },
  toastWarn: {
    borderLeftWidth: '3px',
    borderLeftColor: tokens.statusWarn,
  },
  toastCrit: {
    borderLeftWidth: '3px',
    borderLeftColor: tokens.statusCrit,
  },
  toastInfo: {
    borderLeftWidth: '3px',
    borderLeftColor: tokens.accentSecondary,
  },
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
  },
  title: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
  },
  description: {
    fontSize: '12px',
    color: tokens.textSecondary,
  },
  dismissButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    borderRadius: tokens.radiusSm,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textMuted,
    cursor: 'pointer',
    flexShrink: 0,
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      color: tokens.textPrimary,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
});

export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    for (const toast of toasts) {
      if (toast.durationMs && toast.durationMs > 0) {
        timers.push(setTimeout(() => onDismiss(toast.id), toast.durationMs));
      }
    }
    return () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
    };
  }, [toasts, onDismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Notifications"
      {...stylex.props(styles.region)}
    >
      {toasts.map((toast) => {
        const toneStyle =
          toast.tone === 'ok'
            ? styles.toastOk
            : toast.tone === 'warn'
              ? styles.toastWarn
              : toast.tone === 'crit'
                ? styles.toastCrit
                : styles.toastInfo;

        return (
          <div
            key={toast.id}
            data-tone={toast.tone ?? 'info'}
            {...stylex.props(styles.toast, toneStyle)}
          >
            <div {...stylex.props(styles.content)}>
              <span {...stylex.props(styles.title)}>{toast.title}</span>
              {toast.description ? (
                <span {...stylex.props(styles.description)}>{toast.description}</span>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={`Dismiss ${toast.title}`}
              onClick={() => onDismiss(toast.id)}
              {...stylex.props(styles.dismissButton)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
