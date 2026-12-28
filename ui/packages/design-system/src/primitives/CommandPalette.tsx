import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon, type IconName } from './Icon';

export interface CommandItem {
  id: string;
  label: string;
  subtitle?: string;
  group?: string;
  shortcut?: string;
  keywords?: string[];
  icon?: IconName;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
  onSelect: (item: CommandItem) => void;
  placeholder?: string;
}

const styles = stylex.create({
  dialog: {
    width: '560px',
    maxWidth: 'calc(100vw - 32px)',
    maxHeight: 'min(520px, calc(100dvh - 48px))',
    marginTop: '10vh',
    marginRight: 'auto',
    marginBottom: 'auto',
    marginLeft: 'auto',
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    borderRadius: tokens.radiusLg,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textPrimary,
    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.5)',
    overscrollBehavior: 'contain',
    overflow: 'hidden',
  },
  inner: {
    display: 'flex',
    flexDirection: 'column',
  },
  searchBar: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    paddingBlock: '12px',
    paddingInline: tokens.spaceLg,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    ':focus-within': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  searchIcon: {
    color: tokens.textMuted,
    display: 'inline-flex',
    flexShrink: 0,
  },
  input: {
    flexGrow: 1,
    minWidth: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textPrimary,
    fontSize: '14px',
    fontFamily: tokens.fontSans,
    outlineWidth: 0,
    outlineStyle: 'none',
    outlineColor: 'transparent',
  },
  escHint: {
    paddingBlock: '2px',
    paddingInline: '6px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textMuted,
    fontSize: '12px',
    fontFamily: tokens.fontMono,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceSm,
    maxHeight: '360px',
    overflowY: 'auto',
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    width: '100%',
    paddingBlock: '9px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textPrimary,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    textAlign: 'start',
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
  },
  itemActive: {
    backgroundColor: tokens.accentSoft,
    color: tokens.accentPrimary,
  },
  itemLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    minWidth: 0,
  },
  itemText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1px',
    minWidth: 0,
  },
  itemSubtitle: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  itemGroup: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
    flexShrink: 0,
  },
  shortcut: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
    flexShrink: 0,
  },
  empty: {
    paddingBlock: tokens.spaceLg,
    paddingInline: tokens.spaceMd,
    textAlign: 'center',
    color: tokens.textMuted,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: '8px',
    paddingInline: tokens.spaceLg,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textMuted,
    fontSize: '12px',
    fontFamily: tokens.fontSans,
  },
});

export function CommandPalette({
  open,
  onClose,
  items,
  onSelect,
  placeholder = 'Search hosts, views, or actions...',
}: CommandPaletteProps) {
  const listboxId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return items;
    }
    return items.filter((item) => {
      const hay = [item.label, item.subtitle ?? '', item.group ?? '', ...(item.keywords ?? [])]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      setQuery('');
      setActiveIndex(0);
      if (!dialog.open) {
        dialog.showModal();
      }
      inputRef.current?.focus();
    } else if (dialog.open) {
      dialog.returnValue = '';
      dialog.close();
    }
  }, [open]);

  const handleNativeClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    if (open) {
      onClose();
    }
  };

  const closePalette = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
      if (dialog.open) {
        dialog.close();
        return;
      }
    }
    onClose();
  };

  const selectItem = (item: CommandItem) => {
    onSelect(item);
    closePalette();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const target = filtered[activeIndex] ?? filtered[0];
      if (target) {
        selectItem(target);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closePalette();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-label="Command palette"
      onClose={handleNativeClose}
      {...stylex.props(styles.dialog)}
    >
      <div {...stylex.props(styles.inner)}>
        <div {...stylex.props(styles.searchBar)}>
          <span {...stylex.props(styles.searchIcon)}>
            <Icon name="search" size={16} />
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Search commands"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={
              filtered[activeIndex] ? `${listboxId}-${filtered[activeIndex].id}` : undefined
            }
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            {...stylex.props(styles.input)}
          />
          <span {...stylex.props(styles.escHint)}>ESC</span>
        </div>

        <div id={listboxId} role="listbox" aria-label="Command results" {...stylex.props(styles.list)}>
          {filtered.length === 0 ? (
            <div {...stylex.props(styles.empty)}>No matching commands</div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  id={`${listboxId}-${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(item)}
                  {...stylex.props(styles.item, active && styles.itemActive)}
                >
                  <span {...stylex.props(styles.itemLeft)}>
                    {item.icon ? <Icon name={item.icon} size={16} /> : null}
                    <span {...stylex.props(styles.itemText)}>
                      <span>{item.label}</span>
                      {item.subtitle ? (
                        <span {...stylex.props(styles.itemSubtitle)}>{item.subtitle}</span>
                      ) : null}
                    </span>
                    {item.group ? (
                      <span {...stylex.props(styles.itemGroup)}>{item.group}</span>
                    ) : null}
                  </span>
                  {item.shortcut ? (
                    <span {...stylex.props(styles.shortcut)}>{item.shortcut}</span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>

        <div {...stylex.props(styles.footer)}>
          <span>↑↓ Navigate · ↵ Select · Esc Close</span>
        </div>
      </div>
    </dialog>
  );
}
