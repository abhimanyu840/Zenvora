import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Badge, Button, Input } from '@zenvora/design-system';
import { tokens } from '@zenvora/styles/tokens.stylex';
import type { MetricCatalogEntry, MetricCategory } from './metricCatalog';

export interface MetricPickerProps {
  catalog: MetricCatalogEntry[];
  value: string;
  onChange: (metricId: string) => void;
  label?: string;
}

const CATEGORIES: Array<'All' | MetricCategory> = [
  'All',
  'CPU',
  'Memory',
  'Disk',
  'Network',
  'Process',
  'Custom',
];

const pickerStyles = stylex.create({
  root: {
    position: 'relative',
    display: 'inline-flex',
    flexDirection: 'column',
    gap: '6px',
  },
  fieldLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  triggerContent: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    maxWidth: '320px',
  },
  triggerLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  popover: {
    position: 'absolute',
    top: '100%',
    left: 0,
    zIndex: 40,
    marginTop: '6px',
    width: '440px',
    maxWidth: '90vw',
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusMd,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceMd,
    boxShadow: '0 16px 40px rgba(0, 0, 0, 0.45)',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  categoryRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
  },
  categoryPill: {
    paddingBlock: '3px',
    paddingInline: '9px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
    ':hover': {
      borderColor: tokens.accentPrimary,
      color: tokens.textPrimary,
    },
  },
  categoryPillActive: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
    color: tokens.accentPrimary,
  },
  listbox: {
    maxHeight: '320px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    paddingRight: '2px',
  },
  groupHeader: {
    fontSize: '12px',
    fontWeight: 700,
    color: tokens.textMuted,
    paddingTop: '6px',
    paddingBottom: '2px',
    paddingInline: '6px',
  },
  option: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: '3px',
    textAlign: 'left',
    width: '100%',
    paddingBlock: '8px',
    paddingInline: '10px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: tokens.radiusSm,
    backgroundColor: 'transparent',
    color: tokens.textPrimary,
    cursor: 'pointer',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
  optionActive: {
    backgroundColor: tokens.bgSurfaceElevated,
    borderColor: tokens.borderStrong,
  },
  optionSelected: {
    backgroundColor: tokens.accentSoft,
    borderColor: tokens.accentPrimary,
  },
  optionTopRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  optionTitle: {
    fontSize: '13px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    color: tokens.textPrimary,
  },
  optionDescription: {
    fontSize: '12px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  optionRawId: {
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textMuted,
  },
  emptyText: {
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceSm,
    fontSize: '12px',
    color: tokens.textMuted,
    textAlign: 'center',
  },
});

export function MetricPicker({
  catalog,
  value,
  onChange,
  label = 'Metric',
}: MetricPickerProps) {
  const labelId = useId();
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | MetricCategory>('All');
  const [activeIndex, setActiveIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement | null>(null);

  const selectedEntry = useMemo(
    () => catalog.find((entry) => entry.id === value),
    [catalog, value],
  );

  const filteredEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (category !== 'All' && entry.category !== category) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        entry.label.toLowerCase().includes(query) ||
        entry.category.toLowerCase().includes(query) ||
        entry.id.toLowerCase().includes(query) ||
        entry.description.toLowerCase().includes(query)
      );
    });
  }, [catalog, category, search]);

  const groupedEntries = useMemo(() => {
    const groups = new Map<MetricCategory, MetricCatalogEntry[]>();
    for (const entry of filteredEntries) {
      const existing = groups.get(entry.category);
      if (existing) {
        existing.push(entry);
      } else {
        groups.set(entry.category, [entry]);
      }
    }
    return Array.from(groups.entries());
  }, [filteredEntries]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        focusTrigger();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      setActiveIndex(0);
    }
  }, [open]);

  const focusTrigger = () => {
    const btn = rootRef.current?.querySelector('button');
    if (btn instanceof HTMLButtonElement) {
      btn.focus();
    }
  };

  const selectEntry = (metricId: string) => {
    onChange(metricId);
    setOpen(false);
    focusTrigger();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      focusTrigger();
      return;
    }
    if (event.key === 'Tab') {
      const dialog = event.currentTarget;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !dialog.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (filteredEntries.length === 0) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredEntries.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filteredEntries.length) % filteredEntries.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = filteredEntries[activeIndex] ?? filteredEntries[0];
      if (target) {
        selectEntry(target.id);
      }
    }
  };

  const triggerTitle = selectedEntry
    ? `${selectedEntry.id} — ${selectedEntry.description}`
    : value || 'Select metric';

  return (
    <div ref={rootRef} {...stylex.props(pickerStyles.root)}>
      <span id={labelId} {...stylex.props(pickerStyles.fieldLabel)}>
        {label}
      </span>
      <Button
        type="button"
        variant="secondary"
        aria-labelledby={`${labelId} ${contentId}`}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={triggerTitle}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span id={contentId} {...stylex.props(pickerStyles.triggerContent)}>
          <span {...stylex.props(pickerStyles.triggerLabel)}>
            {selectedEntry ? selectedEntry.label : value || 'Select metric'}
          </span>
          <Badge tone="neutral">{selectedEntry ? selectedEntry.unit : 'metric'}</Badge>
        </span>
      </Button>

      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Metric catalog picker"
          onKeyDown={handleKeyDown}
          {...stylex.props(pickerStyles.popover)}
        >
          <Input
            autoFocus
            type="search"
            aria-label="Search metrics"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Search metrics by name, category, or raw ID..."
          />

          <div role="group" aria-label="Metric categories" {...stylex.props(pickerStyles.categoryRow)}>
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setCategory(cat);
                    setActiveIndex(0);
                  }}
                  {...stylex.props(
                    pickerStyles.categoryPill,
                    active && pickerStyles.categoryPillActive,
                  )}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div role="listbox" aria-label="Metrics catalog" {...stylex.props(pickerStyles.listbox)}>
            {groupedEntries.length > 0 ? (
              groupedEntries.map(([groupName, entries]) => (
                <div key={groupName}>
                  <div {...stylex.props(pickerStyles.groupHeader)}>{groupName}</div>
                  {entries.map((entry) => {
                    const flatIdx = filteredEntries.findIndex((item) => item.id === entry.id);
                    const isSelected = entry.id === value;
                    const isActive = flatIdx === activeIndex;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => selectEntry(entry.id)}
                        onMouseEnter={() => {
                          if (flatIdx >= 0) {
                            setActiveIndex(flatIdx);
                          }
                        }}
                        {...stylex.props(
                          pickerStyles.option,
                          isActive && pickerStyles.optionActive,
                          isSelected && pickerStyles.optionSelected,
                        )}
                      >
                        <div {...stylex.props(pickerStyles.optionTopRow)}>
                          <span {...stylex.props(pickerStyles.optionTitle)}>{entry.label}</span>
                          <Badge tone={isSelected ? 'ok' : 'neutral'}>{entry.unit}</Badge>
                        </div>
                        <span {...stylex.props(pickerStyles.optionDescription)}>
                          {entry.description}
                        </span>
                        <span {...stylex.props(pickerStyles.optionRawId)}>{entry.id}</span>
                      </button>
                    );
                  })}
                </div>
              ))
            ) : (
              <div {...stylex.props(pickerStyles.emptyText)}>
                No metrics match &ldquo;{search}&rdquo;.
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
