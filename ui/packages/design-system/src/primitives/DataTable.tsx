import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type UIEventHandler,
} from 'react';
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type RowSelectionState,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table';
import {
  QueryClient,
  QueryClientContext,
  QueryClientProvider,
  useInfiniteQuery,
  type QueryKey,
} from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Button } from './Controls';
import { Icon, type IconName } from './Icon';
import { SkeletonBlock } from './Skeleton';

export interface DataTablePage<TData> {
  items: readonly TData[];
  nextPage?: number | null;
  totalCount?: number;
}

export function paginateArray<TData>(
  allItems: readonly TData[],
  pageParam: number,
  pageSize = 25,
): DataTablePage<TData> {
  const start = pageParam * pageSize;
  const items = allItems.slice(start, start + pageSize);
  const hasMore = start + pageSize < allItems.length;
  return {
    items,
    nextPage: hasMore ? pageParam + 1 : null,
    totalCount: allItems.length,
  };
}

export interface DataTableProps<TData> {
  label: string;
  columns: ColumnDef<TData, any>[];
  getRowId?: (row: TData, index: number) => string;
  /** Controlled data mode (when parent manages useInfiniteQuery) */
  data?: readonly TData[];
  isLoading?: boolean;
  isFetchingNextPage?: boolean;
  hasNextPage?: boolean;
  fetchNextPage?: () => void;
  isError?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  /** Managed useInfiniteQuery mode */
  queryKey?: QueryKey;
  fetchPage?: (pageParam: number) => Promise<DataTablePage<TData>>;
  initialPage?: DataTablePage<TData>;
  enabled?: boolean;
  /** Layout & interaction */
  height?: number;
  rowHeight?: number;
  density?: 'comfortable' | 'compact';
  virtualize?: boolean;
  initialSkeletonRows?: number;
  nextPageSkeletonRows?: number;
  emptyMessage?: string;
  emptyIcon?: IconName;
  onRowActivate?: (row: TData, index: number) => void;
  enableColumnVisibility?: boolean;
  columnVisibility?: VisibilityState;
  onColumnVisibilityChange?: (next: VisibilityState) => void;
  enableRowSelection?: boolean;
  rowSelection?: Record<string, boolean>;
  onRowSelectionChange?: (next: Record<string, boolean>) => void;
  toolbarExtras?: ReactNode;
  onScroll?: UIEventHandler<HTMLDivElement>;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
}

const styles = stylex.create({
  wrapper: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    width: '100%',
  },
  toolbar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  colToggleBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '4px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
  },
  colToggleMenu: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    fontSize: '12px',
    color: tokens.textPrimary,
  },
  colToggleLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    cursor: 'pointer',
  },
  scrollContainer: {
    position: 'relative',
    overflowX: 'auto',
    overflowY: 'auto',
    width: '100%',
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
    zIndex: 2,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  th: {
    paddingBlock: '10px',
    paddingInline: '12px',
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    color: tokens.textMuted,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderStrong,
    whiteSpace: 'nowrap',
    backgroundColor: tokens.bgSurfaceElevated,
    userSelect: 'none',
  },
  thSortable: {
    cursor: 'pointer',
    ':hover': {
      color: tokens.textPrimary,
    },
  },
  thInner: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
  },
  sortBadge: {
    fontSize: '12px',
    color: tokens.accentPrimary,
    fontFamily: tokens.fontMono,
  },
  tr: {
    transitionProperty: 'background-color',
    transitionDuration: '120ms',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
  trInteractive: {
    cursor: 'pointer',
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '-2px',
    },
  },
  td: {
    paddingBlock: '9px',
    paddingInline: '12px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    color: tokens.textPrimary,
    verticalAlign: 'middle',
  },
  tdCompact: {
    paddingBlock: '4px',
  },
  stateBox: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.spaceSm,
    paddingBlock: '36px',
    paddingInline: tokens.spaceLg,
    textAlign: 'center',
    color: tokens.textMuted,
    fontSize: '13px',
  },
  errorText: {
    color: tokens.statusCrit,
    fontWeight: 500,
  },
  endOfList: {
    paddingBlock: '10px',
    paddingInline: '12px',
    textAlign: 'center',
    fontSize: '12px',
    fontFamily: tokens.fontSans,
    color: tokens.textMuted,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
  },
  sentinel: {
    height: '1px',
    width: '100%',
  },
});

function DataTableInner<TData>({
  label,
  columns,
  getRowId,
  data,
  isLoading: propLoading,
  isFetchingNextPage: propFetchingNext,
  hasNextPage: propHasNext,
  fetchNextPage: propFetchNext,
  isError: propError,
  errorMessage: propErrorMessage,
  onRetry: propRetry,
  queryKey,
  fetchPage,
  initialPage,
  enabled = true,
  height = 460,
  rowHeight: rowHeightProp,
  density = 'comfortable',
  virtualize,
  initialSkeletonRows = 8,
  nextPageSkeletonRows = 3,
  emptyMessage = 'No records found.',
  emptyIcon = 'search',
  onRowActivate,
  enableColumnVisibility = false,
  columnVisibility: columnVisibilityProp,
  onColumnVisibilityChange: onColumnVisibilityChangeProp,
  enableRowSelection = false,
  rowSelection: rowSelectionProp,
  onRowSelectionChange: onRowSelectionChangeProp,
  toolbarExtras,
  onScroll,
  scrollContainerRef,
}: DataTableProps<TData>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const setScrollContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      if (scrollContainerRef) {
        scrollContainerRef.current = node;
      }
    },
    [scrollContainerRef],
  );
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [internalColumnVisibility, setInternalColumnVisibility] = useState<VisibilityState>({});
  const [internalRowSelection, setInternalRowSelection] = useState<RowSelectionState>({});
  const [showColPicker, setShowColPicker] = useState(false);

  const effectiveRowHeight = rowHeightProp ?? (density === 'compact' ? 34 : 44);
  const resolvedColumnVisibility = columnVisibilityProp ?? internalColumnVisibility;
  const resolvedRowSelection = rowSelectionProp ?? internalRowSelection;

  const useManagedQuery = Boolean(queryKey && fetchPage);

  const infiniteQuery = useInfiniteQuery({
    queryKey: queryKey ?? ['__datatable_disabled__'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      fetchPage ? fetchPage(pageParam) : Promise.resolve({ items: [], nextPage: null }),
    getNextPageParam: (lastPage) => lastPage.nextPage ?? undefined,
    initialData: initialPage ? { pages: [initialPage], pageParams: [0] } : undefined,
    enabled: useManagedQuery && enabled,
  });

  const managedData = useMemo(
    () => (useManagedQuery ? infiniteQuery.data?.pages.flatMap((p) => p.items) ?? [] : []),
    [useManagedQuery, infiniteQuery.data],
  );
  const managedTotalCount = useManagedQuery
    ? infiniteQuery.data?.pages[0]?.totalCount
    : undefined;

  const resolvedData = useMemo(
    () => (useManagedQuery ? managedData : [...(data ?? [])]),
    [useManagedQuery, managedData, data],
  );

  const isLoading = Boolean(propLoading) || (useManagedQuery && infiniteQuery.isLoading);
  const isFetchingNextPage = useManagedQuery
    ? infiniteQuery.isFetchingNextPage
    : Boolean(propFetchingNext);
  const hasNextPage = useManagedQuery ? Boolean(infiniteQuery.hasNextPage) : Boolean(propHasNext);
  const isError = Boolean(propError) || (useManagedQuery && infiniteQuery.isError);
  const errorMessage = propError
    ? (propErrorMessage ?? 'Failed to load table data.')
    : useManagedQuery && infiniteQuery.error instanceof Error
      ? infiniteQuery.error.message
      : (propErrorMessage ?? 'Failed to load table data.');

  const handleFetchNext = useManagedQuery ? infiniteQuery.fetchNextPage : propFetchNext;
  const handleRetry = propRetry ?? (useManagedQuery ? infiniteQuery.refetch : undefined);

  const effectiveColumns = useMemo<ColumnDef<TData, any>[]>(() => {
    if (!enableRowSelection) {
      return columns;
    }
    const selectColumn: ColumnDef<TData, any> = {
      id: '__select__',
      size: 40,
      enableSorting: false,
      enableHiding: false,
      header: ({ table: t }) => (
        <input
          type="checkbox"
          aria-label="Select all rows"
          checked={t.getIsAllRowsSelected()}
          ref={(el) => {
            if (el) {
              el.indeterminate = t.getIsSomeRowsSelected() && !t.getIsAllRowsSelected();
            }
          }}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            e.stopPropagation();
            t.getToggleAllRowsSelectedHandler()(e);
          }}
        />
      ),
      cell: ({ row }) => (
        <input
          type="checkbox"
          aria-label="Select row"
          checked={row.getIsSelected()}
          disabled={!row.getCanSelect()}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            e.stopPropagation();
            row.getToggleSelectedHandler()(e);
          }}
        />
      ),
    };
    return [selectColumn, ...columns];
  }, [enableRowSelection, columns]);

  const table = useReactTable({
    data: resolvedData,
    columns: effectiveColumns,
    enableRowSelection,
    state: {
      sorting,
      columnVisibility: resolvedColumnVisibility,
      rowSelection: resolvedRowSelection,
    },
    onSortingChange: setSorting,
    onColumnVisibilityChange: (updater) => {
      const next =
        typeof updater === 'function' ? updater(resolvedColumnVisibility) : updater;
      if (columnVisibilityProp === undefined) {
        setInternalColumnVisibility(next);
      }
      onColumnVisibilityChangeProp?.(next);
    },
    onRowSelectionChange: (updater) => {
      const next = typeof updater === 'function' ? updater(resolvedRowSelection) : updater;
      if (rowSelectionProp === undefined) {
        setInternalRowSelection(next);
      }
      onRowSelectionChangeProp?.(next);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: getRowId ? (row, idx) => getRowId(row, idx) : undefined,
  });

  const tableRows = table.getRowModel().rows;
  const shouldVirtualize = virtualize ?? tableRows.length > 200;

  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? tableRows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => effectiveRowHeight,
    overscan: 8,
  });

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !hasNextPage || isFetchingNextPage || isLoading || isError) {
      return;
    }
    if (typeof IntersectionObserver !== 'function') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          handleFetchNext?.();
        }
      },
      { root, rootMargin: '80px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, isLoading, isError, handleFetchNext]);

  const visibleColumns = table.getVisibleLeafColumns();
  const colCount = Math.max(1, visibleColumns.length);

  const renderSkeletonRows = (count: number, prefix: string) =>
    Array.from({ length: count }).map((_, rIdx) => (
      <tr key={`${prefix}-${rIdx}`} data-testid="datatable-skeleton-row" aria-hidden="true">
        {visibleColumns.map((col, cIdx) => (
          <td
            key={`${prefix}-${rIdx}-${col.id}-${cIdx}`}
            {...stylex.props(styles.td, density === 'compact' && styles.tdCompact)}
          >
            <SkeletonBlock
              height="h16"
              width={cIdx === 0 ? 'w75' : cIdx % 2 === 0 ? 'w50' : 'wFull'}
            />
          </td>
        ))}
      </tr>
    ));

  const handleRowKeyDown = (
    event: KeyboardEvent<HTMLTableRowElement>,
    row: TData,
    index: number,
  ) => {
    if (!onRowActivate) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onRowActivate(row, index);
    }
  };

  const virtualItems = shouldVirtualize ? rowVirtualizer.getVirtualItems() : [];
  const hasVirtualWindow = shouldVirtualize && virtualItems.length > 0;
  const paddingTop = hasVirtualWindow ? virtualItems[0].start : 0;
  const paddingBottom = hasVirtualWindow
    ? Math.max(0, rowVirtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end)
    : 0;
  const renderedRows = shouldVirtualize
    ? hasVirtualWindow
      ? virtualItems.map((vi) => ({ row: tableRows[vi.index], index: vi.index }))
      : tableRows.slice(0, 20).map((row, index) => ({ row, index }))
    : tableRows.map((row, index) => ({ row, index }));

  return (
    <div {...stylex.props(styles.wrapper)} data-density={density}>
      {enableColumnVisibility || toolbarExtras ? (
        <div {...stylex.props(styles.toolbar)}>
          {toolbarExtras}
          {enableColumnVisibility ? (
            <>
              <button
                type="button"
                onClick={() => setShowColPicker((prev) => !prev)}
                {...stylex.props(styles.colToggleBtn)}
              >
                Columns
              </button>
              {showColPicker ? (
                <div role="group" aria-label="Toggle columns" {...stylex.props(styles.colToggleMenu)}>
                  {table
                    .getAllLeafColumns()
                    .filter((col) => col.getCanHide())
                    .map((col) => (
                      <label key={col.id} {...stylex.props(styles.colToggleLabel)}>
                        <input
                          type="checkbox"
                          checked={col.getIsVisible()}
                          onChange={col.getToggleVisibilityHandler()}
                        />
                        <span>
                          {typeof col.columnDef.header === 'string'
                            ? col.columnDef.header
                            : col.id}
                        </span>
                      </label>
                    ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      <div
        ref={setScrollContainerRef}
        onScroll={onScroll}
        tabIndex={0}
        role="region"
        aria-label={label}
        data-testid="datatable-scroll"
        style={{ maxHeight: `${height}px` }}
        {...stylex.props(styles.scrollContainer)}
      >
        <table
          role={shouldVirtualize ? 'grid' : 'table'}
          aria-rowcount={managedTotalCount ?? tableRows.length}
          {...stylex.props(styles.table)}
        >
          <thead {...stylex.props(styles.thead)}>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sorted = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={
                        sorted === 'asc'
                          ? 'ascending'
                          : sorted === 'desc'
                            ? 'descending'
                            : canSort
                              ? 'none'
                              : undefined
                      }
                      onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                      style={
                        header.getSize() !== 150 ? { width: `${header.getSize()}px` } : undefined
                      }
                      {...stylex.props(styles.th, canSort && styles.thSortable)}
                    >
                      <span {...stylex.props(styles.thInner)}>
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                        {canSort ? (
                          <span aria-hidden="true" {...stylex.props(styles.sortBadge)}>
                            {sorted === 'asc' ? '↑' : sorted === 'desc' ? '↓' : '↕'}
                          </span>
                        ) : null}
                      </span>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>

          <tbody>
            {isLoading ? (
              renderSkeletonRows(initialSkeletonRows, 'init')
            ) : isError && tableRows.length === 0 ? (
              <tr>
                <td colSpan={colCount}>
                  <div role="alert" {...stylex.props(styles.stateBox)}>
                    <Icon name="incidents" size={20} />
                    <span {...stylex.props(styles.errorText)}>{errorMessage}</span>
                    {handleRetry ? (
                      <Button type="button" variant="secondary" onClick={() => void handleRetry()}>
                        Retry
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ) : tableRows.length === 0 ? (
              <tr>
                <td colSpan={colCount}>
                  <div {...stylex.props(styles.stateBox)}>
                    <Icon name={emptyIcon} size={20} />
                    <span>{emptyMessage}</span>
                  </div>
                </td>
              </tr>
            ) : (
              <>
                {paddingTop > 0 ? (
                  <tr aria-hidden="true">
                    <td colSpan={colCount} style={{ height: `${paddingTop}px`, padding: 0 }} />
                  </tr>
                ) : null}

                {renderedRows.map(({ row, index }) => (
                  <tr
                    key={row.id}
                    aria-rowindex={index + 1}
                    tabIndex={onRowActivate ? 0 : undefined}
                    onClick={onRowActivate ? () => onRowActivate(row.original, index) : undefined}
                    onKeyDown={
                      onRowActivate
                        ? (e) => handleRowKeyDown(e, row.original, index)
                        : undefined
                    }
                    {...stylex.props(styles.tr, onRowActivate && styles.trInteractive)}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        {...stylex.props(styles.td, density === 'compact' && styles.tdCompact)}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}

                {paddingBottom > 0 ? (
                  <tr aria-hidden="true">
                    <td colSpan={colCount} style={{ height: `${paddingBottom}px`, padding: 0 }} />
                  </tr>
                ) : null}

                {isFetchingNextPage ? renderSkeletonRows(nextPageSkeletonRows, 'next') : null}
              </>
            )}
          </tbody>
        </table>

        {isError && tableRows.length > 0 ? (
          <div role="alert" {...stylex.props(styles.stateBox)}>
            <span {...stylex.props(styles.errorText)}>{errorMessage}</span>
            {handleRetry ? (
              <Button type="button" variant="secondary" onClick={() => void handleRetry()}>
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}

        <div ref={sentinelRef} data-testid="datatable-sentinel" {...stylex.props(styles.sentinel)} />

        {!isLoading && !isError && !isFetchingNextPage && !hasNextPage && tableRows.length > 0 ? (
          <div data-testid="datatable-end" {...stylex.props(styles.endOfList)}>
            End of list · {tableRows.length} {tableRows.length === 1 ? 'row' : 'rows'}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function DataTable<TData>(props: DataTableProps<TData>) {
  const existingClient = useContext(QueryClientContext);
  const [fallbackClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  if (existingClient) {
    return <DataTableInner {...props} />;
  }

  return (
    <QueryClientProvider client={fallbackClient}>
      <DataTableInner {...props} />
    </QueryClientProvider>
  );
}
