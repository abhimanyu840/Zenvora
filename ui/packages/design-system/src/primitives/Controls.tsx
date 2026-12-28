import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Dropdown, type DropdownProps } from './Dropdown';
import { Icon, type IconName } from './Icon';

const styles = stylex.create({
  card: {
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusLg,
    padding: tokens.spaceLg,
  },
  button: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.spaceSm,
    minHeight: '34px',
    paddingBlock: '7px',
    paddingInline: '14px',
    borderRadius: tokens.radiusSm,
    fontSize: '13px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
    borderWidth: '1px',
    borderStyle: 'solid',
    transitionProperty: 'background-color, border-color, color, box-shadow, transform',
    transitionDuration: '130ms',
    transitionTimingFunction: 'ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transitionDuration: '0ms',
    },
    ':active': {
      transform: {
        default: 'scale(0.985)',
        '@media (prefers-reduced-motion: reduce)': 'none',
      },
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
    ':disabled': {
      opacity: 0.55,
      cursor: 'not-allowed',
    },
  },
  btnPrimary: {
    backgroundColor: tokens.accentPrimary,
    borderColor: tokens.accentPrimary,
    color: tokens.textOnAccent,
    ':hover': {
      backgroundColor: tokens.accentPrimaryHover,
    },
  },
  btnSecondary: {
    backgroundColor: tokens.bgSurfaceElevated,
    borderColor: tokens.borderStrong,
    color: tokens.textPrimary,
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
  btnDanger: {
    backgroundColor: tokens.statusCritSoft,
    borderColor: tokens.statusCrit,
    color: tokens.statusCrit,
  },
  buttonSm: {
    minHeight: '28px',
    paddingBlock: '4px',
    paddingInline: '10px',
    fontSize: '12px',
  },
  field: {
    minHeight: '34px',
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusSm,
    paddingBlock: '7px',
    paddingInline: '10px',
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    transitionProperty: 'border-color, box-shadow',
    transitionDuration: '140ms',
    transitionTimingFunction: 'ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transitionDuration: '0ms',
    },
    ':focus': {
      borderColor: tokens.accentPrimary,
      boxShadow: `0 0 0 2px ${tokens.accentSoft}`,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '1px',
    },
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '2px',
    paddingInline: '10px',
    borderRadius: tokens.radiusPill,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    fontVariantNumeric: 'tabular-nums',
  },
  toneOk: {
    backgroundColor: tokens.statusOkSoft,
    color: tokens.statusOk,
  },
  toneWarn: {
    backgroundColor: tokens.statusWarnSoft,
    color: tokens.statusWarn,
  },
  toneCrit: {
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
  },
  toneNeutral: {
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
  },
  tableRegion: {
    overflowX: 'auto',
    maxWidth: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurface,
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  table: {
    width: '100%',
    borderCollapse: 'separate',
    borderSpacing: 0,
    fontSize: '13px',
    textAlign: 'left',
  },
  emptyState: {
    paddingBlock: tokens.spaceXl,
    paddingInline: tokens.spaceLg,
    textAlign: 'center',
    color: tokens.textMuted,
    fontSize: '13px',
  },
  emptyCard: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceXl,
    paddingInline: tokens.spaceLg,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusLg,
  },
  emptyIconBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '48px',
    height: '48px',
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    color: tokens.accentPrimary,
    marginBottom: tokens.spaceXs,
  },
  emptyTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  emptyDescription: {
    margin: 0,
    maxWidth: '460px',
    fontSize: '13px',
    lineHeight: 1.5,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  emptyActions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceSm,
  },
});

export function Card({ children }: { children: ReactNode }) {
  return <section {...stylex.props(styles.card)}>{children}</section>;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger';
  size?: 'sm' | 'md';
}) {
  const variantStyle =
    variant === 'primary'
      ? styles.btnPrimary
      : variant === 'danger'
        ? styles.btnDanger
        : styles.btnSecondary;
  return (
    <button
      {...rest}
      {...stylex.props(styles.button, size === 'sm' && styles.buttonSm, variantStyle)}
    >
      {children}
    </button>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} {...stylex.props(styles.field)} />;
}

export function Select(props: DropdownProps) {
  return <Dropdown {...props} />;
}

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'ok' | 'warn' | 'crit' | 'neutral';
  children: ReactNode;
}) {
  const toneStyle =
    tone === 'ok'
      ? styles.toneOk
      : tone === 'warn'
        ? styles.toneWarn
        : tone === 'crit'
          ? styles.toneCrit
          : styles.toneNeutral;
  return <span {...stylex.props(styles.badge, toneStyle)}>{children}</span>;
}

export function TableRegion({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div tabIndex={0} role="region" aria-label={label} {...stylex.props(styles.tableRegion)}>
      <table {...stylex.props(styles.table)}>{children}</table>
    </div>
  );
}

export interface EmptyStateProps {
  message?: string;
  icon?: IconName;
  illustration?: ReactNode;
  title?: string;
  description?: string;
  primaryAction?: ReactNode;
  secondaryAction?: ReactNode;
  sampleAction?: ReactNode;
}

export function EmptyState({
  message,
  icon,
  illustration,
  title,
  description,
  primaryAction,
  secondaryAction,
  sampleAction,
}: EmptyStateProps) {
  const isRich = Boolean(
    icon || illustration || title || description || primaryAction || secondaryAction || sampleAction,
  );
  if (!isRich) {
    return <div {...stylex.props(styles.emptyState)}>{message}</div>;
  }
  const heading = title ?? message;
  const hasActions = Boolean(primaryAction || secondaryAction || sampleAction);
  return (
    <section {...stylex.props(styles.emptyCard)}>
      {illustration ? (
        illustration
      ) : icon ? (
        <div {...stylex.props(styles.emptyIconBadge)}>
          <Icon name={icon} size={24} />
        </div>
      ) : null}
      {heading ? <h3 {...stylex.props(styles.emptyTitle)}>{heading}</h3> : null}
      {description ? <p {...stylex.props(styles.emptyDescription)}>{description}</p> : null}
      {hasActions ? (
        <div {...stylex.props(styles.emptyActions)}>
          {primaryAction}
          {secondaryAction}
          {sampleAction}
        </div>
      ) : null}
    </section>
  );
}
