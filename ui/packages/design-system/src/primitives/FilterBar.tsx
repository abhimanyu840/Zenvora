import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';

export interface FilterBarProps {
  children: ReactNode;
  actions?: ReactNode;
  'aria-label'?: string;
}

const styles = stylex.create({
  bar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusMd,
  },
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    flexShrink: 0,
  },
});

export function FilterBar({
  children,
  actions,
  'aria-label': ariaLabel = 'Filters',
}: FilterBarProps) {
  return (
    <div role="region" aria-label={ariaLabel} {...stylex.props(styles.bar)}>
      <div {...stylex.props(styles.filters)}>{children}</div>
      {actions ? <div {...stylex.props(styles.actions)}>{actions}</div> : null}
    </div>
  );
}
