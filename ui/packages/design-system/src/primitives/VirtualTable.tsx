import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type UIEvent,
} from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';

export interface VirtualTableColumn<T> {
  key: string;
  header: ReactNode;
  width?: string | number;
  align?: 'left' | 'center' | 'right';
  render: (row: T, index: number) => ReactNode;
}

export interface VirtualTableProps<T> {
  label: string;
  rows: readonly T[];
  columns: readonly VirtualTableColumn<T>[];
  rowHeight?: number;
  height?: number;
  overscan?: number;
  getRowKey: (row: T, index: number) => string;
  onRowActivate?: (row: T, index: number) => void;
  emptyMessage?: string;
}

const styles = stylex.create({
  region: {
    overflowX: 'auto',
    overflowY: 'auto',
    maxWidth: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurface,
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  table: {
    width: '100%',
    borderCollapse: 'separate',
    borderSpacing: 0,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    textAlign: 'left',
  },
  thead: {
    position: 'sticky',
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  th: {
    paddingBlock: '10px',
    paddingInline: tokens.spaceMd,
    color: tokens.textSecondary,
    fontWeight: 600,
    fontSize: '12px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    whiteSpace: 'nowrap',
  },
  tr: {
    backgroundColor: tokens.bgSurface,
    transitionProperty: 'background-color',
    transitionDuration: '80ms',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
  trInteractive: {
    cursor: 'pointer',
  },
  trActive: {
    backgroundColor: tokens.accentSoft,
  },
  td: {
    paddingBlock: '8px',
    paddingInline: tokens.spaceMd,
    color: tokens.textPrimary,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    verticalAlign: 'middle',
  },
  spacerCell: {
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    borderTopWidth: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
  },
  emptyCell: {
    paddingBlock: tokens.spaceXl,
    paddingInline: tokens.spaceLg,
    textAlign: 'center',
    color: tokens.textMuted,
    fontSize: '13px',
  },
  alignLeft: {
    textAlign: 'left',
  },
  alignCenter: {
    textAlign: 'center',
  },
  alignRight: {
    textAlign: 'right',
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
});

function getAlignStyle(align?: 'left' | 'center' | 'right') {
  if (align === 'right') return styles.alignRight;
  if (align === 'center') return styles.alignCenter;
  return styles.alignLeft;
}

export function VirtualTable<T>({
  label,
  rows,
  columns,
  rowHeight = 44,
  height = 520,
  overscan = 6,
  getRowKey,
  onRowActivate,
  emptyMessage = 'No rows to display.',
}: VirtualTableProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);

  const measuredHeight = containerRef.current?.clientHeight ?? 0;
  const viewportHeight = measuredHeight > 0 ? measuredHeight : height;

  const { startIndex, endIndex } = useMemo(() => {
    if (rows.length === 0) {
      return { startIndex: 0, endIndex: 0 };
    }
    const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
    const end = Math.min(
      rows.length,
      Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan,
    );
    return { startIndex: start, endIndex: end };
  }, [overscan, rowHeight, rows.length, scrollTop, viewportHeight]);

  const clampedActiveIndex =
    rows.length === 0 ? -1 : Math.min(Math.max(0, activeIndex), rows.length - 1);

  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop);
  }, []);

  const ensureIndexVisible = useCallback(
    (index: number) => {
      const container = containerRef.current;
      if (!container) return;
      const rowTop = index * rowHeight;
      const rowBottom = rowTop + rowHeight;
      if (rowTop < container.scrollTop) {
        container.scrollTop = rowTop;
        setScrollTop(rowTop);
      } else if (rowBottom > container.scrollTop + viewportHeight) {
        const nextScrollTop = Math.max(0, rowBottom - viewportHeight);
        container.scrollTop = nextScrollTop;
        setScrollTop(nextScrollTop);
      }
    },
    [rowHeight, viewportHeight],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (rows.length === 0) return;

      const current = clampedActiveIndex >= 0 ? clampedActiveIndex : 0;
      const pageSize = Math.max(1, Math.floor(viewportHeight / rowHeight));
      let nextIndex: number | null = null;

      switch (event.key) {
        case 'ArrowDown':
          nextIndex = Math.min(rows.length - 1, current + 1);
          break;
        case 'ArrowUp':
          nextIndex = Math.max(0, current - 1);
          break;
        case 'PageDown':
          nextIndex = Math.min(rows.length - 1, current + pageSize);
          break;
        case 'PageUp':
          nextIndex = Math.max(0, current - pageSize);
          break;
        case 'Home':
          nextIndex = 0;
          break;
        case 'End':
          nextIndex = rows.length - 1;
          break;
        case 'Enter':
        case ' ':
          event.preventDefault();
          onRowActivate?.(rows[current], current);
          return;
        default:
          return;
      }

      event.preventDefault();
      setActiveIndex(nextIndex);
      ensureIndexVisible(nextIndex);
    },
    [clampedActiveIndex, ensureIndexVisible, onRowActivate, rowHeight, rows, viewportHeight],
  );

  const visibleRows = useMemo(
    () => rows.slice(startIndex, endIndex),
    [endIndex, rows, startIndex],
  );

  const topSpacerHeight = startIndex * rowHeight;
  const bottomSpacerHeight = Math.max(0, (rows.length - endIndex) * rowHeight);

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={label}
      tabIndex={0}
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
      style={{ maxHeight: `${height}px` }}
      {...stylex.props(styles.region)}
    >
      <table role="grid" aria-rowcount={rows.length} {...stylex.props(styles.table)}>
        <thead {...stylex.props(styles.thead)}>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                style={column.width !== undefined ? { width: column.width } : undefined}
                {...stylex.props(styles.th, getAlignStyle(column.align))}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr aria-rowindex={1}>
              <td colSpan={columns.length} {...stylex.props(styles.emptyCell)}>
                {emptyMessage}
              </td>
            </tr>
          ) : (
            <>
              {topSpacerHeight > 0 ? (
                <tr aria-hidden="true" data-spacer="top" style={{ height: `${topSpacerHeight}px` }}>
                  <td
                    colSpan={columns.length}
                    style={{ height: `${topSpacerHeight}px` }}
                    {...stylex.props(styles.spacerCell)}
                  />
                </tr>
              ) : null}
              {visibleRows.map((row, offset) => {
                const index = startIndex + offset;
                const isActive = index === clampedActiveIndex;
                return (
                  <tr
                    key={getRowKey(row, index)}
                    aria-rowindex={index + 1}
                    aria-selected={isActive ? true : undefined}
                    data-row-index={index}
                    data-active={isActive ? 'true' : undefined}
                    style={{ height: `${rowHeight}px` }}
                    onClick={() => {
                      setActiveIndex(index);
                      onRowActivate?.(row, index);
                    }}
                    {...stylex.props(
                      styles.tr,
                      onRowActivate ? styles.trInteractive : undefined,
                      isActive ? styles.trActive : undefined,
                    )}
                  >
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        {...stylex.props(styles.td, getAlignStyle(column.align))}
                      >
                        {column.render(row, index)}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {bottomSpacerHeight > 0 ? (
                <tr
                  aria-hidden="true"
                  data-spacer="bottom"
                  style={{ height: `${bottomSpacerHeight}px` }}
                >
                  <td
                    colSpan={columns.length}
                    style={{ height: `${bottomSpacerHeight}px` }}
                    {...stylex.props(styles.spacerCell)}
                  />
                </tr>
              ) : null}
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}
