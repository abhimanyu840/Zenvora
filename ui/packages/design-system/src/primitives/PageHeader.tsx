import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon } from './Icon';

export interface PageHeaderProps {
  title: string;
  description: string;
  primaryAction?: ReactNode;
  secondaryControls?: ReactNode;
  helpLabel?: string;
  helpTo?: string;
  onHelpClick?: () => void;
  inContextHelpLabel?: string;
  onInContextHelpClick?: () => void;
}

const styles = stylex.create({
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    paddingBottom: tokens.spaceMd,
    marginBottom: tokens.spaceMd,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  titleGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    minWidth: 0,
    flex: '1 1 280px',
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
  inContextHelpBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: 0,
    borderRadius: tokens.radiusPill,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: 'transparent',
    color: tokens.textSecondary,
    cursor: 'pointer',
    flexShrink: 0,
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
  title: {
    margin: 0,
    fontSize: '20px',
    lineHeight: 1.25,
    fontWeight: 700,
    fontFamily: tokens.fontSans,
    color: tokens.textPrimary,
    letterSpacing: '-0.015em',
  },
  description: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.45,
    fontFamily: tokens.fontSans,
    color: tokens.textSecondary,
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: tokens.spaceSm,
  },
  helpControl: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    minHeight: '32px',
    paddingBlock: '5px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: 'transparent',
    color: tokens.textSecondary,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    textDecoration: 'none',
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
});

export function PageHeader({
  title,
  description,
  primaryAction,
  secondaryControls,
  helpLabel = 'Help',
  helpTo,
  onHelpClick,
  inContextHelpLabel,
  onInContextHelpClick,
}: PageHeaderProps) {
  return (
    <header {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.titleGroup)}>
        <div {...stylex.props(styles.titleRow)}>
          <h2 {...stylex.props(styles.title)}>{title}</h2>
          {onInContextHelpClick ? (
            <button
              type="button"
              aria-label={inContextHelpLabel ?? 'Quick help'}
              title={inContextHelpLabel ?? 'Quick help'}
              onClick={onInContextHelpClick}
              {...stylex.props(styles.inContextHelpBtn)}
            >
              <Icon name="help" size={14} />
            </button>
          ) : null}
        </div>
        <p {...stylex.props(styles.description)}>{description}</p>
      </div>
      <div {...stylex.props(styles.actions)}>
        {secondaryControls}
        {primaryAction}
        {helpTo ? (
          <a
            href={helpTo.startsWith('#') ? helpTo : `#${helpTo}`}
            {...stylex.props(styles.helpControl)}
          >
            <Icon name="help" size={14} />
            <span>{helpLabel}</span>
          </a>
        ) : onHelpClick ? (
          <button type="button" onClick={onHelpClick} {...stylex.props(styles.helpControl)}>
            <Icon name="help" size={14} />
            <span>{helpLabel}</span>
          </button>
        ) : null}
      </div>
    </header>
  );
}
