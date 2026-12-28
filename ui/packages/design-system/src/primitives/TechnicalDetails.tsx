import { useState, type ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon } from './Icon';

export interface TechnicalDetailsProps {
  summary?: string;
  hideSummary?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  toggle: {
    display: 'inline-flex',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: '6px',
    paddingBlock: '5px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    lineHeight: 1.35,
    textAlign: 'left',
    cursor: 'pointer',
    transitionProperty: 'background-color, border-color, color',
    transitionDuration: '130ms',
    transitionTimingFunction: 'ease-out',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      borderColor: tokens.borderStrong,
      color: tokens.textPrimary,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  chevron: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  region: {
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontFamily: tokens.fontMono,
  },
});

export function TechnicalDetails({
  summary = 'Show technical details',
  hideSummary = 'Hide technical details',
  children,
  defaultOpen = false,
}: TechnicalDetailsProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div {...stylex.props(styles.root)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        {...stylex.props(styles.toggle)}
      >
        <span {...stylex.props(styles.chevron)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
        </span>
        <span>{open ? hideSummary : summary}</span>
      </button>
      {open ? (
        <div role="region" {...stylex.props(styles.region)}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
