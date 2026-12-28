import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';

export interface PopoverMenuItem {
  id: string;
  label: string;
  description?: string;
  disabled?: boolean;
  danger?: boolean;
}

export interface PopoverMenuProps {
  triggerLabel: ReactNode;
  triggerAriaLabel?: string;
  header?: ReactNode;
  items: PopoverMenuItem[];
  onSelect: (item: PopoverMenuItem) => void;
  align?: 'left' | 'right';
}

const popIn = stylex.keyframes({
  from: {
    opacity: 0,
    transform: 'translateY(-4px)',
  },
  to: {
    opacity: 1,
    transform: 'translateY(0)',
  },
});

const styles = stylex.create({
  wrapper: {
    position: 'relative',
    display: 'inline-flex',
  },
  trigger: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    paddingBlock: '7px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textPrimary,
    fontSize: '13px',
    fontWeight: 500,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  popoverPanel: {
    position: 'fixed',
    zIndex: 1000,
    width: 'max-content',
    minWidth: '180px',
    maxWidth: '260px',
    maxHeight: '320px',
    overflowY: 'auto',
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusMd,
    paddingTop: '4px',
    paddingRight: '4px',
    paddingBottom: '4px',
    paddingLeft: '4px',
    boxShadow: '0 16px 40px rgba(0, 0, 0, 0.44)',
    fontFamily: tokens.fontSans,
    animationName: popIn,
    animationDuration: '140ms',
    animationTimingFunction: 'ease-out',
    animationFillMode: 'both',
    '@media (prefers-reduced-motion: reduce)': {
      animationName: 'none',
    },
  },
  headerSlot: {
    paddingBlock: '6px',
    paddingInline: '8px',
    marginBottom: '4px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  menuList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  menuItem: {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'flex-start',
    gap: '1px',
    width: '100%',
    minHeight: '36px',
    paddingBlock: '6px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textPrimary,
    fontSize: '13px',
    fontWeight: 500,
    fontFamily: tokens.fontSans,
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '-2px',
    },
    ':disabled': {
      opacity: 0.5,
      cursor: 'not-allowed',
    },
  },
  menuItemDanger: {
    color: tokens.statusCrit,
  },
  itemDescription: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontWeight: 400,
  },
});

interface MenuPosition {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export function PopoverMenu({
  triggerLabel,
  triggerAriaLabel,
  header,
  items,
  onSelect,
  align = 'left',
}: PopoverMenuProps) {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<MenuPosition>({ top: 0, left: 0 });

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') {
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;
    const margin = 8;
    const gap = 6;
    const panelWidth = panelRef.current?.offsetWidth || 220;
    const panelHeight = panelRef.current?.offsetHeight || 200;

    const placeRight = align === 'right' || rect.left + panelWidth > viewportW - margin;
    const spaceBelow = viewportH - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openUp = spaceBelow < panelHeight && spaceAbove > spaceBelow;

    const nextPos: MenuPosition = {};
    if (openUp) {
      nextPos.bottom = viewportH - rect.top + gap;
    } else {
      nextPos.top = rect.bottom + gap;
    }

    if (placeRight) {
      nextPos.right = Math.max(margin, viewportW - rect.right);
    } else {
      nextPos.left = Math.max(margin, Math.min(rect.left, viewportW - panelWidth - margin));
    }

    setPos(nextPos);
  }, [align]);

  useLayoutEffect(() => {
    if (open) {
      updatePosition();
    }
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const getMenuItems = (): HTMLElement[] => {
      if (!panelRef.current) return [];
      return Array.from(
        panelRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
      );
    };
    const firstItem = getMenuItems()[0];
    firstItem?.focus();

    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key === 'Tab') {
        setOpen(false);
        return;
      }
      const menuItems = getMenuItems();
      if (menuItems.length === 0) {
        return;
      }
      const currentIdx = menuItems.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % menuItems.length;
        menuItems[nextIdx]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const prevIdx =
          currentIdx <= 0 ? menuItems.length - 1 : (currentIdx - 1) % menuItems.length;
        menuItems[prevIdx]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        menuItems[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        menuItems[menuItems.length - 1]?.focus();
      }
    };
    const onReposition = () => updatePosition();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, updatePosition]);

  const handleSelect = (item: PopoverMenuItem) => {
    if (item.disabled) {
      return;
    }
    onSelect(item);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const portalTarget =
    typeof document !== 'undefined'
      ? (triggerRef.current?.closest('[data-theme]') as HTMLElement | null) ?? document.body
      : null;

  const panelEl = open ? (
    <div
      ref={panelRef}
      id={menuId}
      data-popover-open="true"
      style={{
        top: pos.top !== undefined ? `${pos.top}px` : undefined,
        bottom: pos.bottom !== undefined ? `${pos.bottom}px` : undefined,
        left: pos.left !== undefined ? `${pos.left}px` : undefined,
        right: pos.right !== undefined ? `${pos.right}px` : undefined,
      }}
      {...stylex.props(styles.popoverPanel)}
    >
      {header ? <div {...stylex.props(styles.headerSlot)}>{header}</div> : null}
      <div role="menu" {...stylex.props(styles.menuList)}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => handleSelect(item)}
            {...stylex.props(styles.menuItem, item.danger && styles.menuItemDanger)}
          >
            <span>{item.label}</span>
            {item.description ? (
              <span {...stylex.props(styles.itemDescription)}>{item.description}</span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div {...stylex.props(styles.wrapper)}>
      <button
        ref={triggerRef}
        type="button"
        popoverTarget={menuId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={triggerAriaLabel}
        title={triggerAriaLabel}
        onClick={() => setOpen((prev) => !prev)}
        {...stylex.props(styles.trigger)}
      >
        {triggerLabel}
      </button>
      {panelEl && portalTarget ? createPortal(panelEl, portalTarget) : panelEl}
    </div>
  );
}
