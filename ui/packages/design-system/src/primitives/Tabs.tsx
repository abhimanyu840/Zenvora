import { useRef, type KeyboardEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';

export interface TabItem {
  id: string;
  label: string;
  count?: number;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  activeId: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
}

const styles = stylex.create({
  tablist: {
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceXs,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    paddingBottom: '2px',
  },
  tab: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '7px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textSecondary,
    fontSize: '13px',
    fontWeight: 500,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
    transitionProperty: 'background-color, color, border-color',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
    '@media (prefers-reduced-motion: reduce)': {
      transitionDuration: '0ms',
    },
    ':hover': {
      color: tokens.textPrimary,
      backgroundColor: tokens.bgSurfaceHover,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
    ':disabled': {
      opacity: 0.45,
      cursor: 'not-allowed',
    },
  },
  tabActive: {
    color: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
    borderColor: tokens.accentSoft,
    fontWeight: 600,
  },
  count: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '18px',
    height: '18px',
    paddingInline: '5px',
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
    fontSize: '11px',
    fontWeight: 600,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
});

export function Tabs({
  items,
  activeId,
  onChange,
  ariaLabel = 'Tabs',
}: TabsProps) {
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>, currentId: string) {
    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) return;

    const currentIndex = enabled.findIndex((item) => item.id === currentId);
    if (currentIndex === -1) return;

    let nextItem: TabItem | undefined;
    if (e.key === 'ArrowRight') {
      nextItem = enabled[(currentIndex + 1) % enabled.length];
    } else if (e.key === 'ArrowLeft') {
      nextItem = enabled[(currentIndex - 1 + enabled.length) % enabled.length];
    } else if (e.key === 'Home') {
      nextItem = enabled[0];
    } else if (e.key === 'End') {
      nextItem = enabled[enabled.length - 1];
    }

    if (nextItem) {
      e.preventDefault();
      onChange(nextItem.id);
      buttonRefs.current[nextItem.id]?.focus();
    }
  }

  return (
    <div role="tablist" aria-label={ariaLabel} {...stylex.props(styles.tablist)}>
      {items.map((item) => {
        const isActive = item.id === activeId;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[item.id] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={item.disabled}
            tabIndex={isActive ? 0 : -1}
            onClick={() => {
              if (!item.disabled) onChange(item.id);
            }}
            onKeyDown={(e) => handleKeyDown(e, item.id)}
            {...stylex.props(styles.tab, isActive && styles.tabActive)}
          >
            <span>{item.label}</span>
            {typeof item.count === 'number' ? (
              <span {...stylex.props(styles.count)}>{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
