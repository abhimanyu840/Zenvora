import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon } from './Icon';

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface DropdownChangeEvent {
  target: { value: string; name?: string };
  currentTarget: { value: string; name?: string };
}

export interface DropdownProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  options?: readonly DropdownOption[];
  children?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  onValueChange?: (value: string) => void;
  onChange?: (event: DropdownChangeEvent) => void;
}

const openPanelDown = stylex.keyframes({
  from: {
    opacity: 0,
    transform: 'translateY(-4px)',
  },
  to: {
    opacity: 1,
    transform: 'translateY(0)',
  },
});

const openPanelUp = stylex.keyframes({
  from: {
    opacity: 0,
    transform: 'translateY(4px)',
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
    minWidth: 0,
    maxWidth: '100%',
  },
  trigger: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    width: '100%',
    minWidth: 0,
    minHeight: '34px',
    paddingBlock: '7px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    textAlign: 'left',
    cursor: 'pointer',
    transitionProperty: 'border-color, background-color',
    transitionDuration: '140ms',
    transitionTimingFunction: 'ease-out',
    ':hover': {
      borderColor: tokens.accentPrimary,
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
  triggerOpen: {
    borderColor: tokens.accentPrimary,
  },
  triggerLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flexGrow: 1,
    minWidth: 0,
  },
  triggerPlaceholder: {
    color: tokens.textMuted,
  },
  chevron: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    color: tokens.textMuted,
    transitionProperty: 'transform',
    transitionDuration: '150ms',
    transitionTimingFunction: 'ease-out',
    transform: 'rotate(0deg)',
  },
  chevronOpen: {
    transform: 'rotate(180deg)',
    color: tokens.accentPrimary,
  },
  panel: {
    position: 'fixed',
    zIndex: 1000,
    maxHeight: '280px',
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
    boxShadow: '0 14px 36px rgba(0, 0, 0, 0.42)',
    fontFamily: tokens.fontSans,
  },
  panelAnimDown: {
    animationName: openPanelDown,
    animationDuration: '140ms',
    animationTimingFunction: 'ease-out',
    animationFillMode: 'both',
  },
  panelAnimUp: {
    animationName: openPanelUp,
    animationDuration: '140ms',
    animationTimingFunction: 'ease-out',
    animationFillMode: 'both',
  },
  option: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    width: '100%',
    minHeight: '34px',
    paddingBlock: '7px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    fontSize: '13px',
    lineHeight: 1.3,
    color: tokens.textPrimary,
    cursor: 'pointer',
    userSelect: 'none',
  },
  optionActive: {
    backgroundColor: tokens.bgSurfaceHover,
  },
  optionSelected: {
    backgroundColor: tokens.accentSoft,
    color: tokens.accentPrimary,
    fontWeight: 600,
  },
  optionDisabled: {
    opacity: 0.45,
    cursor: 'not-allowed',
  },
  optionText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
});

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function parseOptionsFromChildren(children: ReactNode): DropdownOption[] {
  const parsed: DropdownOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) {
      return;
    }
    const el = child as ReactElement<{
      value?: string | number;
      disabled?: boolean;
      children?: ReactNode;
    }>;
    if (el.type === 'option') {
      const label = extractText(el.props.children);
      const value = el.props.value !== undefined ? String(el.props.value) : label;
      parsed.push({
        value,
        label,
        disabled: Boolean(el.props.disabled),
      });
    } else if (el.type === 'optgroup' && el.props.children) {
      parsed.push(...parseOptionsFromChildren(el.props.children));
    }
  });
  return parsed;
}

interface PanelPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

export function Dropdown({
  id,
  name,
  value,
  defaultValue,
  options,
  children,
  placeholder = 'Select...',
  disabled = false,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  onValueChange,
  onChange,
}: DropdownProps) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const typeaheadRef = useRef<{ query: string; timer: number | null }>({
    query: '',
    timer: null,
  });

  const resolvedOptions = useMemo(() => {
    if (options && options.length > 0) {
      return options;
    }
    if (options && options.length === 0) {
      return options;
    }
    return parseOptionsFromChildren(children);
  }, [options, children]);

  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState<string>(
    defaultValue ?? resolvedOptions[0]?.value ?? '',
  );
  const currentValue = isControlled ? value : internalValue;

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [position, setPosition] = useState<PanelPosition>({
    top: 0,
    left: 0,
    width: 180,
    maxHeight: 280,
    placement: 'bottom',
  });

  const selectedOption = useMemo(
    () => resolvedOptions.find((opt) => opt.value === currentValue),
    [resolvedOptions, currentValue],
  );

  const findNextEnabledIndex = useCallback(
    (startIndex: number, step: 1 | -1): number => {
      if (resolvedOptions.length === 0) {
        return -1;
      }
      let idx = startIndex;
      for (let i = 0; i < resolvedOptions.length; i += 1) {
        idx = (idx + step + resolvedOptions.length) % resolvedOptions.length;
        if (!resolvedOptions[idx]?.disabled) {
          return idx;
        }
      }
      return -1;
    },
    [resolvedOptions],
  );

  const findEdgeEnabledIndex = useCallback(
    (fromEnd: boolean): number => {
      if (resolvedOptions.length === 0) {
        return -1;
      }
      if (fromEnd) {
        for (let i = resolvedOptions.length - 1; i >= 0; i -= 1) {
          if (!resolvedOptions[i]?.disabled) return i;
        }
      } else {
        for (let i = 0; i < resolvedOptions.length; i += 1) {
          if (!resolvedOptions[i]?.disabled) return i;
        }
      }
      return -1;
    },
    [resolvedOptions],
  );

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') {
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;
    const margin = 8;
    const gap = 4;

    const width = Math.min(Math.max(rect.width, 120), viewportW - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, viewportW - width - margin));

    const spaceBelow = Math.max(0, viewportH - rect.bottom - margin - gap);
    const spaceAbove = Math.max(0, rect.top - margin - gap);
    const estimatedHeight = Math.min(280, Math.max(44, resolvedOptions.length * 36 + 10));

    if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
      setPosition({
        bottom: viewportH - rect.top + gap,
        left,
        width,
        maxHeight: Math.min(280, Math.max(80, spaceAbove)),
        placement: 'top',
      });
    } else {
      setPosition({
        top: rect.bottom + gap,
        left,
        width,
        maxHeight: Math.min(280, Math.max(80, spaceBelow)),
        placement: 'bottom',
      });
    }
  }, [resolvedOptions.length]);

  const openDropdown = useCallback(
    (initialActive?: number) => {
      if (disabled || resolvedOptions.length === 0) {
        return;
      }
      updatePosition();
      const selectedIdx = resolvedOptions.findIndex(
        (opt) => opt.value === currentValue && !opt.disabled,
      );
      const nextActive =
        initialActive !== undefined
          ? initialActive
          : selectedIdx >= 0
            ? selectedIdx
            : findEdgeEnabledIndex(false);
      setActiveIndex(nextActive);
      setOpen(true);
    },
    [disabled, resolvedOptions, updatePosition, currentValue, findEdgeEnabledIndex],
  );

  const closeDropdown = useCallback((restoreFocus = false) => {
    setOpen(false);
    setActiveIndex(-1);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const commitSelection = useCallback(
    (option: DropdownOption) => {
      if (option.disabled) {
        return;
      }
      if (!isControlled) {
        setInternalValue(option.value);
      }
      onValueChange?.(option.value);
      onChange?.({
        target: { value: option.value, name },
        currentTarget: { value: option.value, name },
      });
      closeDropdown(true);
    },
    [isControlled, onValueChange, onChange, name, closeDropdown],
  );

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      closeDropdown(false);
    };
    const onWindowChange = () => updatePosition();
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', onWindowChange);
    window.addEventListener('scroll', onWindowChange, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', onWindowChange);
      window.removeEventListener('scroll', onWindowChange, true);
    };
  }, [open, closeDropdown, updatePosition]);

  useEffect(() => {
    if (!open || activeIndex < 0) {
      return;
    }
    const activeEl = document.getElementById(`${listboxId}-opt-${activeIndex}`);
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex, listboxId]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        openDropdown();
      } else {
        setActiveIndex((prev) => findNextEnabledIndex(prev < 0 ? -1 : prev, 1));
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openDropdown(findEdgeEnabledIndex(true));
      } else {
        setActiveIndex((prev) => findNextEnabledIndex(prev < 0 ? 0 : prev, -1));
      }
      return;
    }
    if (event.key === 'Home') {
      if (open) {
        event.preventDefault();
        setActiveIndex(findEdgeEnabledIndex(false));
      }
      return;
    }
    if (event.key === 'End') {
      if (open) {
        event.preventDefault();
        setActiveIndex(findEdgeEnabledIndex(true));
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) {
        openDropdown();
      } else if (activeIndex >= 0 && resolvedOptions[activeIndex]) {
        commitSelection(resolvedOptions[activeIndex]);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        closeDropdown(true);
      }
      return;
    }
    if (event.key === 'Tab') {
      if (open) {
        closeDropdown(false);
      }
      return;
    }
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const ref = typeaheadRef.current;
      ref.query = `${ref.query}${event.key.toLowerCase()}`;
      if (ref.timer !== null) {
        window.clearTimeout(ref.timer);
      }
      ref.timer = window.setTimeout(() => {
        ref.query = '';
        ref.timer = null;
      }, 500);
      const matchIdx = resolvedOptions.findIndex(
        (opt) => !opt.disabled && opt.label.toLowerCase().startsWith(ref.query),
      );
      if (matchIdx >= 0) {
        if (!open) {
          openDropdown(matchIdx);
        } else {
          setActiveIndex(matchIdx);
        }
      }
    }
  };

  const portalTarget =
    typeof document !== 'undefined'
      ? (triggerRef.current?.closest('dialog') as HTMLElement | null) ??
        (triggerRef.current?.closest('[data-theme]') as HTMLElement | null) ??
        document.body
      : null;

  const activeDescendantId =
    open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

  const panelNode = open ? (
    <div
      ref={panelRef}
      id={listboxId}
      role="listbox"
      aria-label={ariaLabel}
      data-placement={position.placement}
      style={{
        top: position.top !== undefined ? `${position.top}px` : undefined,
        bottom: position.bottom !== undefined ? `${position.bottom}px` : undefined,
        left: `${position.left}px`,
        width: `${position.width}px`,
        maxHeight: `${position.maxHeight}px`,
      }}
      {...stylex.props(
        styles.panel,
        position.placement === 'top' ? styles.panelAnimUp : styles.panelAnimDown,
      )}
    >
      {resolvedOptions.map((opt, idx) => {
        const isSelected = opt.value === currentValue;
        const isActive = idx === activeIndex;
        return (
          <div
            key={`${opt.value}-${idx}`}
            id={`${listboxId}-opt-${idx}`}
            role="option"
            aria-selected={isSelected}
            aria-disabled={opt.disabled || undefined}
            onMouseEnter={() => {
              if (!opt.disabled) setActiveIndex(idx);
            }}
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onClick={() => commitSelection(opt)}
            {...stylex.props(
              styles.option,
              isActive && styles.optionActive,
              isSelected && styles.optionSelected,
              opt.disabled && styles.optionDisabled,
            )}
          >
            <span {...stylex.props(styles.optionText)}>{opt.label}</span>
            {isSelected ? <Icon name="check" size={14} /> : null}
          </div>
        );
      })}
    </div>
  ) : null;

  return (
    <div className={className} {...stylex.props(styles.wrapper)}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeDescendantId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        onClick={() => (open ? closeDropdown(false) : openDropdown())}
        onKeyDown={handleKeyDown}
        {...stylex.props(styles.trigger, open && styles.triggerOpen)}
      >
        <span
          {...stylex.props(
            styles.triggerLabel,
            !selectedOption && styles.triggerPlaceholder,
          )}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span {...stylex.props(styles.chevron, open && styles.chevronOpen)}>
          <Icon name="chevronDown" size={14} />
        </span>
      </button>
      {panelNode && portalTarget ? createPortal(panelNode, portalTarget) : panelNode}
    </div>
  );
}
