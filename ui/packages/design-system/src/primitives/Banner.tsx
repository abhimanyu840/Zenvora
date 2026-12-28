import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon, type IconName } from './Icon';

export type BannerTone = 'info' | 'warn' | 'demo' | 'crit';

export interface BannerProps {
  tone?: BannerTone;
  title?: string;
  children: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
}

const TONE_ICON: Record<BannerTone, IconName> = {
  info: 'info',
  warn: 'incidents',
  demo: 'info',
  crit: 'close',
};

const styles = stylex.create({
  banner: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    fontFamily: tokens.fontSans,
    fontSize: '13px',
    lineHeight: 1.45,
  },
  toneInfo: {
    backgroundColor: tokens.accentSecondarySoft,
    borderColor: tokens.accentSecondary,
    color: tokens.textPrimary,
  },
  toneWarn: {
    backgroundColor: tokens.statusWarnSoft,
    borderColor: tokens.statusWarn,
    color: tokens.textPrimary,
  },
  toneDemo: {
    backgroundColor: tokens.accentSoft,
    borderColor: tokens.accentPrimary,
    color: tokens.textPrimary,
  },
  toneCrit: {
    backgroundColor: tokens.statusCritSoft,
    borderColor: tokens.statusCrit,
    color: tokens.textPrimary,
  },
  lead: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: tokens.spaceSm,
    flexGrow: 1,
    minWidth: 0,
  },
  iconWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    paddingTop: '2px',
    flexShrink: 0,
  },
  iconInfo: { color: tokens.accentSecondary },
  iconWarn: { color: tokens.statusWarn },
  iconDemo: { color: tokens.accentPrimary },
  iconCrit: { color: tokens.statusCrit },
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
  },
  title: {
    fontWeight: 600,
    color: tokens.textPrimary,
  },
  content: {
    color: tokens.textSecondary,
  },
  right: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    flexShrink: 0,
  },
  dismiss: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26px',
    height: '26px',
    borderRadius: tokens.radiusSm,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: tokens.textSecondary,
    cursor: 'pointer',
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

export function Banner({
  tone = 'info',
  title,
  children,
  actions,
  onDismiss,
}: BannerProps) {
  const toneStyle =
    tone === 'warn'
      ? styles.toneWarn
      : tone === 'demo'
        ? styles.toneDemo
        : tone === 'crit'
          ? styles.toneCrit
          : styles.toneInfo;

  const iconToneStyle =
    tone === 'warn'
      ? styles.iconWarn
      : tone === 'demo'
        ? styles.iconDemo
        : tone === 'crit'
          ? styles.iconCrit
          : styles.iconInfo;

  return (
    <div
      role={tone === 'crit' ? 'alert' : 'status'}
      data-tone={tone}
      {...stylex.props(styles.banner, toneStyle)}
    >
      <div {...stylex.props(styles.lead)}>
        <span {...stylex.props(styles.iconWrap, iconToneStyle)}>
          <Icon name={TONE_ICON[tone]} size={16} />
        </span>
        <div {...stylex.props(styles.body)}>
          {title ? <div {...stylex.props(styles.title)}>{title}</div> : null}
          <div {...stylex.props(styles.content)}>{children}</div>
        </div>
      </div>
      {actions || onDismiss ? (
        <div {...stylex.props(styles.right)}>
          {actions}
          {onDismiss ? (
            <button
              type="button"
              aria-label="Dismiss"
              onClick={onDismiss}
              {...stylex.props(styles.dismiss)}
            >
              <Icon name="close" size={14} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
