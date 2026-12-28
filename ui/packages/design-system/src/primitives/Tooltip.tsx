import { useId, useState, type ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';

export interface TooltipProps {
  content: string;
  placement?: 'top' | 'bottom';
  children: ReactNode;
}

const styles = stylex.create({
  wrapper: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
  },
  tooltip: {
    position: 'absolute',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 50,
    paddingBlock: '5px',
    paddingInline: '9px',
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    color: tokens.textPrimary,
    fontSize: '12px',
    fontWeight: 500,
    fontFamily: tokens.fontSans,
    lineHeight: 1.3,
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    boxShadow: '0 4px 14px rgba(0, 0, 0, 0.35)',
    transitionProperty: 'opacity',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transitionDuration: '0ms',
    },
  },
  top: {
    bottom: 'calc(100% + 6px)',
  },
  bottom: {
    top: 'calc(100% + 6px)',
  },
});

export function Tooltip({ content, placement = 'top', children }: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const tooltipId = useId();

  return (
    <span
      {...stylex.props(styles.wrapper)}
      aria-describedby={visible ? tooltipId : undefined}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setVisible(false);
      }}
    >
      {children}
      {visible ? (
        <span
          id={tooltipId}
          role="tooltip"
          data-placement={placement}
          {...stylex.props(
            styles.tooltip,
            placement === 'bottom' ? styles.bottom : styles.top,
          )}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}
