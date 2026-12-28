import type { ButtonHTMLAttributes } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon, type IconName } from './Icon';

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> {
  'aria-label': string;
  icon: IconName;
  size?: 'sm' | 'md';
  variant?: 'ghost' | 'secondary' | 'danger';
  iconSize?: 14 | 16 | 18 | 20;
}

const styles = stylex.create({
  button: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    cursor: 'pointer',
    padding: 0,
    flexShrink: 0,
    transitionProperty: 'background-color, border-color, color, transform',
    transitionDuration: '130ms',
    transitionTimingFunction: 'ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transitionDuration: '0ms',
    },
    ':active': {
      transform: {
        default: 'scale(0.96)',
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
  sizeMd: {
    width: '34px',
    height: '34px',
  },
  sizeSm: {
    width: '28px',
    height: '28px',
  },
  variantGhost: {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    color: tokens.textSecondary,
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      color: tokens.textPrimary,
    },
  },
  variantSecondary: {
    backgroundColor: tokens.bgSurfaceElevated,
    borderColor: tokens.borderStrong,
    color: tokens.textPrimary,
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
  variantDanger: {
    backgroundColor: tokens.statusCritSoft,
    borderColor: tokens.statusCrit,
    color: tokens.statusCrit,
  },
});

export function IconButton({
  'aria-label': ariaLabel,
  icon,
  size = 'md',
  variant = 'secondary',
  iconSize,
  title,
  type = 'button',
  ...rest
}: IconButtonProps) {
  const resolvedIconSize = iconSize ?? (size === 'sm' ? 14 : 16);
  const variantStyle =
    variant === 'ghost'
      ? styles.variantGhost
      : variant === 'danger'
        ? styles.variantDanger
        : styles.variantSecondary;

  return (
    <button
      type={type}
      aria-label={ariaLabel}
      title={title ?? ariaLabel}
      {...rest}
      {...stylex.props(
        styles.button,
        size === 'sm' ? styles.sizeSm : styles.sizeMd,
        variantStyle,
      )}
    >
      <Icon name={icon} size={resolvedIconSize} />
    </button>
  );
}
