import { formatNumber } from '@zenvora/shell';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import {
  DataTable,
  EmptyState,
  StatusPill,
  getBaseChartTheme,
  prefersReducedMotion,
  type ColumnDef,
  type StatusPillTone,
} from '@zenvora/design-system';
import type { ResolvedTheme } from '@zenvora/shell';
import type {
  DashboardHostItem,
  DashboardIncidentItem,
  DashboardLiveData,
  DashboardMetricPoint,
  DashboardVariables,
  DashboardWidget,
} from './dashboardsApi';
import {
  exportChartToPng,
  exportRowsToCsv,
  exportRowsToJson,
  type ExportResult,
} from './exportUtils';
import { SafeTextRenderer } from './SafeTextRenderer';
import { dashboardsStyles } from './dashboards.stylex';

export interface DashboardWidgetCardProps {
  widget: DashboardWidget;
  liveData: DashboardLiveData;
  variables: DashboardVariables;
  theme: ResolvedTheme;
  editMode?: boolean;
  kioskMode?: boolean;
  demoData?: boolean;
  onEditWidget?: (widget: DashboardWidget) => void;
  onDuplicateWidget?: (widget: DashboardWidget) => void;
  onRemoveWidget?: (widgetId: string) => void;
  onMoveWidget?: (widgetId: string, dx: number, dy: number) => void;
  onResizeWidget?: (widgetId: string, dw: number, dh: number) => void;
  onStartPointerDrag?: (widget: DashboardWidget, event: ReactPointerEvent<HTMLElement>) => void;
  onStartPointerResize?: (widget: DashboardWidget, event: ReactPointerEvent<HTMLElement>) => void;
}

interface TableRowItem {
  id: string;
  name: string;
  status: string;
  group: string;
  detail: string;
  value: string;
}

function matchesVariable(candidate: string | null | undefined, filter: string | undefined): boolean {
  if (!filter || filter === 'all') {
    return true;
  }
  return (candidate ?? '').toLowerCase() === filter.toLowerCase();
}

function hostStatusTone(status: string): StatusPillTone {
  const normalized = status.toLowerCase();
  if (normalized === 'online' || normalized === 'healthy' || normalized === 'ok') {
    return 'ok';
  }
  if (normalized === 'degraded' || normalized === 'warning' || normalized === 'warn') {
    return 'warn';
  }
  if (normalized === 'offline' || normalized === 'critical' || normalized === 'down') {
    return 'crit';
  }
  return 'neutral';
}

function severityTone(severity: string): StatusPillTone {
  const normalized = severity.toLowerCase();
  if (normalized === 'critical' || normalized === 'crit' || normalized === 'high') {
    return 'crit';
  }
  if (normalized === 'warning' || normalized === 'warn' || normalized === 'medium') {
    return 'warn';
  }
  if (normalized === 'info' || normalized === 'low') {
    return 'info';
  }
  return 'neutral';
}

function formatPct(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : 'n/a';
}

function filterHosts(
  hosts: DashboardHostItem[],
  variables: DashboardVariables,
  hostTypeFilter?: string,
): DashboardHostItem[] {
  return hosts.filter((h) => {
    if (!matchesVariable(h.host_id, variables.host) && !matchesVariable(h.hostname, variables.host)) {
      return false;
    }
    if (!matchesVariable(h.group, variables.group)) {
      return false;
    }
    if (hostTypeFilter && hostTypeFilter !== 'all') {
      return h.host_type.toLowerCase() === hostTypeFilter.toLowerCase();
    }
    return true;
  });
}

function filterIncidents(
  incidents: DashboardIncidentItem[],
  variables: DashboardVariables,
  severityFilter?: string,
): DashboardIncidentItem[] {
  return incidents.filter((inc) => {
    if (variables.host && variables.host !== 'all' && !matchesVariable(inc.host_id, variables.host)) {
      return false;
    }
    if (variables.group && variables.group !== 'all' && !matchesVariable(inc.group, variables.group)) {
      return false;
    }
    if (severityFilter && severityFilter !== 'all') {
      return inc.severity.toLowerCase() === severityFilter.toLowerCase();
    }
    return true;
  });
}

function filterMetricSeries(
  liveData: DashboardLiveData,
  metricName: string,
  variables: DashboardVariables,
): DashboardMetricPoint[] {
  const points = liveData.seriesByMetric[metricName] ?? [];
  return points.filter((p) => {
    if (variables.host && variables.host !== 'all' && p.host_id && !matchesVariable(p.host_id, variables.host)) {
      return false;
    }
    if (variables.group && variables.group !== 'all' && p.group && !matchesVariable(p.group, variables.group)) {
      return false;
    }
    return true;
  });
}

interface WidgetChartBodyProps {
  points: DashboardMetricPoint[];
  metricName: string;
  chartStyle: 'line' | 'area' | 'bar';
  unit: string;
  theme: ResolvedTheme;
  onChartReady: (instance: echarts.ECharts | null) => void;
}

function WidgetChartBody({
  points,
  metricName,
  chartStyle,
  unit,
  theme,
  onChartReady,
}: WidgetChartBodyProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onChartReadyRef = useRef(onChartReady);
  onChartReadyRef.current = onChartReady;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const instance = echarts.init(el);
    chartRef.current = instance;
    onChartReadyRef.current(instance);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            instance.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      onChartReadyRef.current(null);
      instance.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    const isDark = theme === 'dark';
    const baseTheme = getBaseChartTheme(theme, {
      reducedMotion: prefersReducedMotion(),
    });
    const accent = baseTheme.color[0];

    const seriesType: 'line' | 'bar' = chartStyle === 'bar' ? 'bar' : 'line';
    const seriesItem: echarts.SeriesOption =
      seriesType === 'bar'
        ? {
            name: metricName,
            type: 'bar',
            itemStyle: { color: accent, borderRadius: [3, 3, 0, 0] },
            data: points.map((p) => [p.timestamp, p.value]),
          }
        : {
            name: metricName,
            type: 'line',
            smooth: true,
            showSymbol: false,
            lineStyle: { width: 2, color: accent },
            itemStyle: { color: accent },
            areaStyle:
              chartStyle === 'area'
                ? {
                    color: isDark ? 'rgba(20, 184, 166, 0.22)' : 'rgba(13, 148, 136, 0.16)',
                  }
                : undefined,
            data: points.map((p) => [p.timestamp, p.value]),
          };

    chart.setOption(
      {
        ...baseTheme,
        backgroundColor: 'transparent',
        tooltip: {
          ...baseTheme.tooltip,
          confine: true,
        },
        grid: { ...baseTheme.grid, left: 46, right: 16, top: 16, bottom: 26 },
        xAxis: {
          ...baseTheme.xAxis,
          type: 'time',
          splitLine: { show: false },
        },
        yAxis: {
          ...baseTheme.yAxis,
          type: 'value',
          name: unit || undefined,
          min: unit === '%' ? 0 : undefined,
          max: unit === '%' ? 100 : undefined,
        },
        series: [seriesItem],
      },
      true,
    );
  }, [points, metricName, chartStyle, unit, theme]);

  if (points.length === 0) {
    return (
      <EmptyState
        title="No series data"
        description={`No samples returned for ${metricName} in the selected window.`}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="dashboard-widget-chart"
      {...stylex.props(dashboardsStyles.chartBox)}
    />
  );
}

const TABLE_COLUMNS: ColumnDef<TableRowItem, unknown>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'status', header: 'Status' },
  { accessorKey: 'group', header: 'Group' },
  { accessorKey: 'value', header: 'Value' },
  { accessorKey: 'detail', header: 'Details' },
];

export function DashboardWidgetCard({
  widget,
  liveData,
  variables,
  theme,
  editMode = false,
  kioskMode = false,
  demoData = false,
  onEditWidget,
  onDuplicateWidget,
  onRemoveWidget,
  onMoveWidget: _onMoveWidget,
  onResizeWidget: _onResizeWidget,
  onStartPointerDrag,
  onStartPointerResize,
}: DashboardWidgetCardProps) {
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [exportStatus, setExportStatus] = useState<ExportResult | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewAsTable, setViewAsTable] = useState(false);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const canShowEditControls = editMode && !kioskMode;
  const rawMetricName = widget.config.metricName?.trim() ?? '';
  const isMetricWidget =
    widget.type === 'chart' ||
    (widget.type === 'number' && widget.config.kpiKey === 'metric_latest') ||
    (widget.type === 'table' && widget.config.dataSource === 'metrics');
  const metricConfigError =
    widget.configError ??
    (isMetricWidget && !rawMetricName
      ? 'Missing required metricName configuration for this widget.'
      : undefined);
  const metricName = rawMetricName;
  const unit = widget.config.unit ?? (metricName.includes('utilization') ? '%' : '');
  const chartStyle = widget.config.chartStyle ?? 'line';

  const filteredHosts = useMemo(
    () => filterHosts(liveData.hosts, variables, widget.config.hostTypeFilter),
    [liveData.hosts, variables, widget.config.hostTypeFilter],
  );

  const filteredIncidents = useMemo(
    () => filterIncidents(liveData.incidents, variables, widget.config.severityFilter),
    [liveData.incidents, variables, widget.config.severityFilter],
  );

  const seriesPoints = useMemo(
    () => filterMetricSeries(liveData, metricName, variables),
    [liveData, metricName, variables],
  );

  const tableRows = useMemo<TableRowItem[]>(() => {
    const source = widget.config.dataSource ?? 'hosts';
    if (source === 'problems') {
      return filteredIncidents.map((inc) => ({
        id: inc.id || inc.title,
        name: inc.title,
        status: `${inc.severity} / ${inc.status}`,
        group: inc.group ?? inc.service ?? '—',
        value: inc.host_id ?? '—',
        detail: inc.created_at ?? '—',
      }));
    }
    if (source === 'metrics') {
      return seriesPoints.map((pt, idx) => ({
        id: `${pt.timestamp}-${idx}`,
        name: metricName,
        status: 'sample',
        group: pt.group ?? '—',
        value: `${pt.value}${unit}`,
        detail: pt.timestamp,
      }));
    }
    return filteredHosts.map((h) => ({
      id: h.host_id,
      name: h.hostname,
      status: h.status,
      group: h.group,
      value: `CPU ${formatPct(h.cpu_pct)} · Mem ${formatPct(h.mem_pct)}`,
      detail: `${h.host_type}${h.os ? ` · ${h.os}` : ''}`,
    }));
  }, [widget.config.dataSource, filteredIncidents, seriesPoints, filteredHosts, metricName, unit]);

  const kpiSummary = useMemo((): { value: string; subtitle: string; reason: string | null } => {
    const key = widget.config.kpiKey ?? 'online_hosts';
    if (key === 'active_hosts') {
      const val =
        liveData.overview.active_hosts !== null
          ? liveData.overview.active_hosts
          : filteredHosts.length > 0
            ? filteredHosts.length
            : null;
      return val !== null
        ? { value: formatNumber(val), subtitle: 'Monitored hosts in scope', reason: null }
        : { value: 'n/a', subtitle: 'Monitored hosts', reason: 'No host inventory reported yet.' };
    }
    if (key === 'online_hosts') {
      const hasVarFilter =
        (variables.host && variables.host !== 'all') ||
        (variables.group && variables.group !== 'all');
      const val = hasVarFilter
        ? filteredHosts.filter((h) => h.status.toLowerCase() === 'online').length
        : liveData.overview.online_hosts ??
          (filteredHosts.length > 0
            ? filteredHosts.filter((h) => h.status.toLowerCase() === 'online').length
            : null);
      return val !== null
        ? { value: formatNumber(val), subtitle: 'Currently online', reason: null }
        : { value: 'n/a', subtitle: 'Online hosts', reason: 'No reporting hosts available.' };
    }
    if (key === 'open_incidents') {
      const val =
        liveData.overview.open_incidents !== null
          ? liveData.overview.open_incidents
          : filteredIncidents.length;
      return {
        value: formatNumber(val),
        subtitle: 'Active problems',
        reason: null,
      };
    }
    if (key === 'firing_rules') {
      const val = liveData.overview.firing_rules;
      return val !== null
        ? { value: formatNumber(val), subtitle: 'Firing alert rules', reason: null }
        : { value: 'n/a', subtitle: 'Firing alert rules', reason: 'Alert summary not available.' };
    }
    if (key === 'metrics_per_sec') {
      const val = liveData.overview.metrics_per_sec;
      return val !== null
        ? { value: `${formatNumber(val)}/s`, subtitle: 'Ingestion throughput', reason: null }
        : {
            value: 'n/a',
            subtitle: 'Ingestion throughput',
            reason: 'Gateway throughput metric not reporting.',
          };
    }
    // metric_latest
    const latest = seriesPoints.length > 0 ? seriesPoints[seriesPoints.length - 1] : null;
    return latest
      ? {
          value: `${latest.value.toFixed(1)}${unit}`,
          subtitle: metricName,
          reason: null,
        }
      : {
          value: 'n/a',
          subtitle: metricName,
          reason: 'No recent samples for this metric.',
        };
  }, [widget.config.kpiKey, liveData.overview, filteredHosts, filteredIncidents, seriesPoints, variables, metricName, unit]);

  const handleExportPng = () => {
    const result = exportChartToPng(chartInstanceRef.current, widget.title, theme);
    setExportStatus(result);
  };

  const handleExportCsv = () => {
    if (widget.type === 'chart') {
      const rows = seriesPoints.map((p) => ({
        timestamp: p.timestamp,
        metric: metricName,
        value: p.value,
        unit,
        host_id: p.host_id ?? '',
        group: p.group ?? '',
      }));
      const result = exportRowsToCsv(
        widget.title,
        ['timestamp', 'metric', 'value', 'unit', 'host_id', 'group'],
        rows,
        { demoData },
      );
      setExportStatus(result);
      return;
    }
    const rows = tableRows.map((r) => ({
      name: r.name,
      status: r.status,
      group: r.group,
      value: r.value,
      detail: r.detail,
    }));
    const result = exportRowsToCsv(
      widget.title,
      ['name', 'status', 'group', 'value', 'detail'],
      rows,
      { demoData },
    );
    setExportStatus(result);
  };

  const handleExportJson = () => {
    if (widget.type === 'chart') {
      const rows = seriesPoints.map((p) => ({
        timestamp: p.timestamp,
        metric: metricName,
        value: p.value,
        unit,
        host_id: p.host_id ?? null,
        group: p.group ?? null,
      }));
      setExportStatus(exportRowsToJson(widget.title, rows, { demoData }));
      return;
    }
    const rows = tableRows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      group: r.group,
      value: r.value,
      detail: r.detail,
    }));
    setExportStatus(exportRowsToJson(widget.title, rows, { demoData }));
  };

  const showOverflowMenu = !kioskMode;
  const chartTableRows = useMemo<TableRowItem[]>(
    () =>
      seriesPoints.map((pt, idx) => ({
        id: `${pt.timestamp}-${idx}`,
        name: metricName,
        status: 'sample',
        group: pt.group ?? '—',
        value: `${pt.value}${unit}`,
        detail: pt.timestamp,
      })),
    [seriesPoints, metricName, unit],
  );

  return (
    <article
      data-testid={`dashboard-widget-${widget.id}`}
      data-widget-type={widget.type}
      {...stylex.props(
        dashboardsStyles.widgetCard,
        canShowEditControls && dashboardsStyles.widgetCardEditable,
      )}
    >
      <header {...stylex.props(dashboardsStyles.widgetHeader)}>
        <div {...stylex.props(dashboardsStyles.widgetTitleGroup)}>
          {canShowEditControls && (
            <button
              type="button"
              data-testid={`widget-drag-${widget.id}`}
              aria-label={`Drag ${widget.title}`}
              onPointerDown={(e) => onStartPointerDrag?.(widget, e)}
              {...stylex.props(dashboardsStyles.dragHandle)}
            >
              ::
            </button>
          )}
          <h3 title={widget.title} {...stylex.props(dashboardsStyles.widgetTitle)}>
            {widget.title}
          </h3>
        </div>

        {showOverflowMenu && (
          <div ref={menuRef} {...stylex.props(dashboardsStyles.menuAnchor)}>
            <button
              type="button"
              data-testid={`widget-menu-trigger-${widget.id}`}
              aria-label={`Actions for ${widget.title}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
              {...stylex.props(dashboardsStyles.miniBtn)}
            >
              ⋯
            </button>
            {menuOpen && (
              <div
                role="menu"
                aria-label={`${widget.title} actions`}
                {...stylex.props(dashboardsStyles.menuPanel)}
              >
                {canShowEditControls ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onEditWidget?.(widget);
                      }}
                      {...stylex.props(dashboardsStyles.menuItem)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDuplicateWidget?.(widget);
                      }}
                      {...stylex.props(dashboardsStyles.menuItem)}
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onRemoveWidget?.(widget.id);
                      }}
                      {...stylex.props(dashboardsStyles.menuItem, dashboardsStyles.menuItemDanger)}
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        if (widget.type === 'chart') {
                          setViewAsTable((prev) => !prev);
                        }
                      }}
                      {...stylex.props(dashboardsStyles.menuItem)}
                    >
                      {widget.type === 'chart' && viewAsTable ? 'View as chart' : 'View as table'}
                    </button>
                    {(widget.type === 'chart' || widget.type === 'table') && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          handleExportCsv();
                        }}
                        {...stylex.props(dashboardsStyles.menuItem)}
                      >
                        Export CSV
                      </button>
                    )}
                    {widget.type === 'chart' && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          handleExportPng();
                        }}
                        {...stylex.props(dashboardsStyles.menuItem)}
                      >
                        Export PNG
                      </button>
                    )}
                    {(widget.type === 'chart' || widget.type === 'table') && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          handleExportJson();
                        }}
                        {...stylex.props(dashboardsStyles.menuItem)}
                      >
                        Export JSON
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      <div {...stylex.props(dashboardsStyles.widgetBody)}>
        {exportStatus?.warning && (
          <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
            {exportStatus.warning}
          </div>
        )}

        {metricConfigError ? (
          <div
            role="alert"
            data-testid={`dashboard-widget-error-${widget.id}`}
          >
            <EmptyState
              title="Configuration error"
              description={metricConfigError}
            />
          </div>
        ) : (
          <>
            {widget.type === 'chart' &&
              (viewAsTable ? (
                <DataTable
                  label={`${widget.title} table`}
                  columns={TABLE_COLUMNS}
                  data={chartTableRows}
                  getRowId={(row) => row.id}
                  density="compact"
                  height={180}
                  virtualize={false}
                  emptyMessage="No samples match the current dashboard filters."
                />
              ) : (
                <WidgetChartBody
                  points={seriesPoints}
                  metricName={metricName}
                  chartStyle={chartStyle}
                  unit={unit}
                  theme={theme}
                  onChartReady={(instance) => {
                    chartInstanceRef.current = instance;
                  }}
                />
              ))}

            {widget.type === 'table' && (
              <DataTable
                label={widget.title}
                columns={TABLE_COLUMNS}
                data={tableRows}
                getRowId={(row) => row.id}
                density="compact"
                height={180}
                virtualize={false}
                emptyMessage="No rows match the current dashboard filters."
              />
            )}

            {widget.type === 'number' && (
              <div {...stylex.props(dashboardsStyles.kpiContainer)}>
                <div {...stylex.props(dashboardsStyles.kpiValue)}>{kpiSummary.value}</div>
                <div {...stylex.props(dashboardsStyles.kpiMeta)}>{kpiSummary.subtitle}</div>
                {kpiSummary.reason && (
                  <div {...stylex.props(dashboardsStyles.kpiReason)}>{kpiSummary.reason}</div>
                )}
              </div>
            )}

            {widget.type === 'health_list' &&
              (filteredHosts.length === 0 ? (
                <EmptyState
                  title="No matching servers"
                  description="Adjust dashboard Host or Group filters to see monitored servers."
                />
              ) : (
                <div {...stylex.props(dashboardsStyles.listStack)}>
                  {filteredHosts.slice(0, widget.config.limit ?? 8).map((host) => (
                    <div key={host.host_id} {...stylex.props(dashboardsStyles.listRow)}>
                      <div {...stylex.props(dashboardsStyles.listRowMain)}>
                        <a
                          href={`#/servers/${encodeURIComponent(host.host_id)}`}
                          {...stylex.props(dashboardsStyles.listRowLink)}
                        >
                          {host.hostname}
                        </a>
                        <span {...stylex.props(dashboardsStyles.listRowMeta)}>
                          {host.group} · CPU {formatPct(host.cpu_pct)} · Mem {formatPct(host.mem_pct)}
                        </span>
                      </div>
                      <StatusPill tone={hostStatusTone(host.status)} label={host.status} />
                    </div>
                  ))}
                </div>
              ))}

            {widget.type === 'problem_list' &&
              (filteredIncidents.length === 0 ? (
                <EmptyState
                  title="No active problems"
                  description="No open incidents match the active dashboard filters."
                />
              ) : (
                <div {...stylex.props(dashboardsStyles.listStack)}>
                  {filteredIncidents.slice(0, widget.config.limit ?? 8).map((inc) => (
                    <div key={inc.id || inc.title} {...stylex.props(dashboardsStyles.listRow)}>
                      <div {...stylex.props(dashboardsStyles.listRowMain)}>
                        <a
                          href={`#/problems/${encodeURIComponent(inc.id)}`}
                          {...stylex.props(dashboardsStyles.listRowLink)}
                        >
                          {inc.title}
                        </a>
                        <span {...stylex.props(dashboardsStyles.listRowMeta)}>
                          {[inc.host_id, inc.service, inc.status].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <StatusPill
                        tone={severityTone(inc.severity)}
                        label={`${inc.severity} · ${inc.status}`}
                      />
                    </div>
                  ))}
                </div>
              ))}

            {widget.type === 'text' && (
              <SafeTextRenderer markdown={widget.config.markdown ?? ''} />
            )}
          </>
        )}
      </div>

      {canShowEditControls && (
        <button
          type="button"
          data-testid={`widget-resize-${widget.id}`}
          aria-label={`Resize ${widget.title}`}
          onPointerDown={(e) => onStartPointerResize?.(widget, e)}
          {...stylex.props(dashboardsStyles.resizeHandle)}
        >
          ↘
        </button>
      )}
    </article>
  );
}
