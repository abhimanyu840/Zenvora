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
  Badge,
  DataTable,
  EmptyState,
  StatusPill,
  getBaseChartTheme,
  prefersReducedMotion,
  type ColumnDef,
  type StatusPillTone,
} from '@zenvora/design-system';
import type { ResolvedTheme } from '@zenvora/shell';
import {
  MAX_SERIES_PER_CHART,
  type AnnotationSource,
  type ChartStyle,
  type CompareOffset,
  type DashboardHostItem,
  type DashboardIncidentItem,
  type DashboardLiveData,
  type DashboardMetricPoint,
  type DashboardTimeRange,
  type DashboardVariables,
  type DashboardWidget,
  type DashboardWidgetQueryResult,
  type SeriesOverrideConfig,
  type WidgetAnnotationEvent,
  type WidgetThresholdConfig,
  type WidgetTopNBy,
} from './dashboardsApi';
import {
  exportChartToPng,
  exportRowsToCsv,
  exportRowsToJson,
  type ExportResult,
} from './exportUtils';
import { SafeTextRenderer, isAllowedLinkHref } from './SafeTextRenderer';
import { GaugeWidget } from './widgets/GaugeWidget';
import { HeatmapWidget } from './widgets/HeatmapWidget';
import { StatusGridWidget } from './widgets/StatusGridWidget';
import {
  AlertsListWidget,
  LogsPanelWidget,
  SloPanelWidget,
} from './widgets/OperationalPanels';
import { dashboardsStyles } from './dashboards.stylex';

export interface DashboardWidgetCardProps {
  widget: DashboardWidget;
  liveData: DashboardLiveData;
  variables: DashboardVariables;
  theme: ResolvedTheme;
  timeRange?: DashboardTimeRange;
  editMode?: boolean;
  kioskMode?: boolean;
  demoData?: boolean;
  dashboardGroupId?: string;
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const COMPARE_OFFSET_MS: Record<CompareOffset, number> = {
  '1h': 3600 * 1000,
  '1d': 86400 * 1000,
  '7d': 7 * 86400 * 1000,
};

function annotationColor(kind: AnnotationSource, isDark: boolean): string {
  if (kind === 'problems') {
    return isDark ? '#F87171' : '#DC2626';
  }
  if (kind === 'alerts') {
    return isDark ? '#FBBF24' : '#D97706';
  }
  return isDark ? '#60A5FA' : '#2563EB';
}

/**
 * Formats an annotation tooltip with strict HTML escaping and URL allowlist validation.
 * [HUMAN REVIEW] HR-D7 mitigation.
 */
export function formatAnnotationTooltipHtml(ev: WidgetAnnotationEvent): string {
  const safeKind = escapeHtml(ev.kind.toUpperCase());
  const safeTitle = escapeHtml(ev.title);
  const safeDetail = ev.detail ? `<br/>${escapeHtml(ev.detail)}` : '';
  const safeTs = escapeHtml(ev.timestamp);
  let linkHtml = '';
  if (ev.href && isAllowedLinkHref(ev.href)) {
    const safeHref = escapeHtml(ev.href.trim());
    linkHtml = `<br/><a href="${safeHref}" rel="noopener noreferrer">View details</a>`;
  }
  return `<strong>[${safeKind}] ${safeTitle}</strong><br/>${safeTs}${safeDetail}${linkHtml}`;
}

export function resolveAnnotationsForWidget(
  sources: AnnotationSource[] | undefined,
  liveData: DashboardLiveData,
): WidgetAnnotationEvent[] {
  if (!sources || sources.length === 0) {
    return [];
  }
  const allowed = new Set(sources);
  const out: WidgetAnnotationEvent[] = [];
  if (liveData.annotations) {
    for (const ev of liveData.annotations) {
      if (allowed.has(ev.kind)) {
        out.push(ev);
      }
    }
  }
  if (allowed.has('problems') && !out.some((e) => e.kind === 'problems')) {
    for (const inc of liveData.incidents) {
      if (!inc.created_at) continue;
      out.push({
        id: inc.id || inc.title,
        kind: 'problems',
        timestamp: inc.created_at,
        title: inc.title,
        detail: [inc.severity, inc.status, inc.host_id].filter(Boolean).join(' · '),
        severity: inc.severity,
        href: inc.id ? `#/problems/${encodeURIComponent(inc.id)}` : undefined,
      });
    }
  }
  return out;
}

export function findSeriesOverride(
  overrides: SeriesOverrideConfig[] | undefined,
  entry: ResolvedSeriesEntry,
): SeriesOverrideConfig | undefined {
  if (!overrides || overrides.length === 0) {
    return undefined;
  }
  return overrides.find((o) => {
    const targetQueryId = o.queryId ?? o.query_id;
    if (targetQueryId) {
      return Boolean(entry.queryId) && entry.queryId === targetQueryId;
    }
    if (o.seriesKey) {
      return o.seriesKey === entry.key || o.seriesKey === entry.label;
    }
    return false;
  });
}

export interface BuildTimeSeriesOptionInput {
  seriesEntries: ResolvedSeriesEntry[];
  hiddenKeys?: Set<string>;
  metricName: string;
  chartStyle: ChartStyle;
  unit: string;
  thresholds: WidgetThresholdConfig[];
  seriesOverrides?: SeriesOverrideConfig[];
  compareOffset?: CompareOffset;
  includeBand?: boolean;
  annotations?: WidgetAnnotationEvent[];
  theme: ResolvedTheme;
  baseTheme: ReturnType<typeof getBaseChartTheme>;
}

/**
 * Pure ECharts option builder for time-series charts supporting dual y-axes,
 * compare-to-previous-period dashed overlays, min/max shaded bands, and
 * HTML-escaped vertical annotation markLines.
 */
export function buildTimeSeriesChartOption({
  seriesEntries,
  hiddenKeys = new Set<string>(),
  metricName,
  chartStyle,
  unit,
  thresholds,
  seriesOverrides,
  compareOffset,
  includeBand = false,
  annotations = [],
  theme,
  baseTheme,
}: BuildTimeSeriesOptionInput): Record<string, unknown> {
  const isDark = theme === 'dark';
  const palette = baseTheme.color;
  const visibleEntries = seriesEntries.filter((e) => !hiddenKeys.has(e.key));

  const rightOverride = seriesOverrides?.find((o) => o.axis === 'right');
  const hasRightAxis = Boolean(rightOverride);
  const rightUnit = rightOverride?.unit ?? '';
  const leftScaleLog = Boolean(
    seriesOverrides?.some((o) => (o.axis ?? 'left') === 'left' && o.scale === 'log'),
  );
  const rightScaleLog = Boolean(
    seriesOverrides?.some((o) => o.axis === 'right' && o.scale === 'log'),
  );

  const thresholdMarkLines = thresholds.map((t) => {
    const lineColor = thresholdColor(t.severity, isDark);
    const labelText = t.label ? `${t.label}: ${t.value}${unit}` : `${t.value}${unit}`;
    return {
      name: t.label ?? labelText,
      yAxis: t.value,
      lineStyle: { color: lineColor, width: 1.5, type: 'dashed' as const },
      label: {
        show: true,
        position: 'insideEndTop' as const,
        color: lineColor,
        fontSize: 10,
        formatter: () => labelText,
      },
    };
  });

  const annotationMarkLines = annotations.map((ev) => {
    const color = annotationColor(ev.kind, isDark);
    return {
      name: ev.title,
      xAxis: ev.timestamp,
      lineStyle: { color, width: 1.5, type: 'dotted' as const },
      label: {
        show: true,
        position: 'insideEndTop' as const,
        color,
        fontSize: 10,
        formatter: () => ev.kind.toUpperCase(),
      },
      tooltip: {
        trigger: 'item' as const,
        formatter: () => formatAnnotationTooltipHtml(ev),
      },
    };
  });

  const markLineData = [...thresholdMarkLines, ...annotationMarkLines];

  const isStacked = chartStyle === 'stacked';
  const isArea = chartStyle === 'area' || isStacked;
  const isBar = chartStyle === 'bar';

  const hasBackendCompareSeries = visibleEntries.some((e) => e.compareOffset != null);
  const plotEntries = visibleEntries.filter((e) => e.bandRole !== 'min' && e.bandRole !== 'max');
  const seriesOptions: echarts.SeriesOption[] = [];

  for (const entry of plotEntries) {
    const colorIdx = seriesEntries.findIndex((x) => x.key === entry.key);
    const override = findSeriesOverride(seriesOverrides, entry);
    const color =
      override?.color ?? palette[(colorIdx >= 0 ? colorIdx : 0) % palette.length];
    const yAxisIndex = override?.axis === 'right' ? 1 : 0;
    const effectiveStyle = override?.style ?? chartStyle;
    const isDashed = override?.style === 'dashed' || entry.compareOffset != null;
    const data = entry.points.map((p) => [p.timestamp, p.value] as [string, number]);
    const baseName = override?.label ?? entry.label;
    const displayName =
      entry.compareOffset != null && !baseName.includes(`(-${entry.compareOffset})`)
        ? `${baseName} (-${entry.compareOffset})`
        : baseName;

    if (effectiveStyle === 'bar' && entry.compareOffset == null) {
      seriesOptions.push({
        name: displayName,
        type: 'bar',
        yAxisIndex,
        itemStyle: { color, borderRadius: [3, 3, 0, 0] },
        data,
      });
    } else if (isBar && !override?.style && entry.compareOffset == null) {
      seriesOptions.push({
        name: displayName,
        type: 'bar',
        yAxisIndex,
        itemStyle: { color, borderRadius: [3, 3, 0, 0] },
        data,
      });
    } else {
      seriesOptions.push({
        name: displayName,
        type: 'line',
        yAxisIndex,
        smooth: true,
        showSymbol: false,
        ...(isStacked && entry.compareOffset == null ? { stack: 'total' } : {}),
        lineStyle: {
          width: entry.compareOffset != null ? 1.5 : 2,
          color,
          ...(isDashed ? { type: 'dashed' as const } : {}),
          ...(entry.compareOffset != null ? { opacity: 0.6 } : {}),
        },
        itemStyle: { color },
        areaStyle:
          entry.compareOffset == null &&
          !isDashed &&
          (isArea || effectiveStyle === 'area')
            ? {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: `${color}${isDark ? '3D' : '2E'}` },
                  { offset: 1, color: `${color}08` },
                ]),
              }
            : undefined,
        data,
      });
    }

    // Fallback: synthesize shifted compare overlay only when no backend compare_offset series exist.
    if (
      !hasBackendCompareSeries &&
      entry.compareOffset == null &&
      compareOffset &&
      COMPARE_OFFSET_MS[compareOffset] &&
      entry.points.length > 0
    ) {
      const shiftMs = COMPARE_OFFSET_MS[compareOffset];
      const compareData = entry.points
        .map((p) => {
          const tsMs = new Date(p.timestamp).getTime();
          if (!Number.isFinite(tsMs)) {
            return null;
          }
          return [new Date(tsMs + shiftMs).toISOString(), p.value] as [string, number];
        })
        .filter((pt): pt is [string, number] => pt !== null);
      if (compareData.length > 0) {
        seriesOptions.push({
          name: `${displayName} (-${compareOffset})`,
          type: 'line',
          yAxisIndex,
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 1.5, type: 'dashed', color, opacity: 0.6 },
          itemStyle: { color },
          data: compareData,
        });
      }
    }
  }

  // UI-WARN-1: Pair backend bandRole === 'min' | 'max' entries by queryId.
  const bandGroups = new Map<string, { min?: ResolvedSeriesEntry; max?: ResolvedSeriesEntry }>();
  for (const entry of visibleEntries) {
    if (entry.bandRole === 'min' || entry.bandRole === 'max') {
      const groupKey = entry.queryId ?? '__default__';
      const pair = bandGroups.get(groupKey) ?? {};
      pair[entry.bandRole] = entry;
      bandGroups.set(groupKey, pair);
    }
  }
  const hasExplicitBand = Array.from(bandGroups.values()).some((p) => p.min && p.max);
  if (hasExplicitBand) {
    const bandColor = isDark ? 'rgba(96, 165, 250, 0.16)' : 'rgba(37, 99, 235, 0.12)';
    for (const [groupKey, pair] of bandGroups.entries()) {
      if (!pair.min || !pair.max) continue;
      const minByTs = new Map(pair.min.points.map((p) => [p.timestamp, p.value]));
      const bandDiff = pair.max.points
        .map((p) => {
          const minVal = minByTs.get(p.timestamp);
          if (typeof minVal !== 'number' || !Number.isFinite(minVal)) return null;
          return [p.timestamp, Math.max(0, p.value - minVal)] as [string, number];
        })
        .filter((pt): pt is [string, number] => pt !== null);
      if (bandDiff.length > 0) {
        const stackId = `minmax-band-${groupKey}`;
        seriesOptions.push({
          name: 'Min/Max band base',
          type: 'line',
          stack: stackId,
          showSymbol: false,
          silent: true,
          lineStyle: { opacity: 0 },
          areaStyle: { opacity: 0 },
          tooltip: { show: false },
          data: pair.min.points.map((p) => [p.timestamp, p.value] as [string, number]),
        });
        seriesOptions.push({
          name: 'Min/Max band',
          type: 'line',
          stack: stackId,
          showSymbol: false,
          silent: true,
          lineStyle: { opacity: 0 },
          areaStyle: { color: bandColor },
          tooltip: { show: false },
          data: bandDiff,
        });
      }
    }
  } else if (includeBand && plotEntries.length > 0 && plotEntries[0].points.length > 0) {
    const primaryPts = plotEntries[0].points;
    const minVal = plotEntries[0].min;
    const maxVal = plotEntries[0].max;
    if (minVal !== null && maxVal !== null && maxVal > minVal) {
      const bandColor = isDark ? 'rgba(20, 184, 166, 0.12)' : 'rgba(11, 94, 87, 0.10)';
      seriesOptions.push({
        name: 'Min/Max band base',
        type: 'line',
        stack: 'minmax-band',
        showSymbol: false,
        silent: true,
        lineStyle: { opacity: 0 },
        areaStyle: { opacity: 0 },
        tooltip: { show: false },
        data: primaryPts.map((p) => [p.timestamp, minVal] as [string, number]),
      });
      seriesOptions.push({
        name: 'Min/Max band',
        type: 'line',
        stack: 'minmax-band',
        showSymbol: false,
        silent: true,
        lineStyle: { opacity: 0 },
        areaStyle: { color: bandColor },
        tooltip: { show: false },
        data: primaryPts.map((p) => [p.timestamp, maxVal - minVal] as [string, number]),
      });
    }
  }

  if (seriesOptions.length > 0 && markLineData.length > 0) {
    const primary = seriesOptions[0] as echarts.LineSeriesOption;
    primary.markLine = {
      silent: false,
      symbol: ['none', 'none'],
      data: markLineData,
    };
  }

  const leftAxis: Record<string, unknown> = {
    ...baseTheme.yAxis,
    type: leftScaleLog ? 'log' : 'value',
    name: unit || undefined,
    min: leftScaleLog ? undefined : unit === '%' ? 0 : undefined,
    max: leftScaleLog ? undefined : unit === '%' ? 100 : undefined,
  };
  const yAxis: unknown = hasRightAxis
    ? [
        leftAxis,
        {
          ...baseTheme.yAxis,
          type: rightScaleLog ? 'log' : 'value',
          name: rightUnit || undefined,
          position: 'right',
          min: rightScaleLog ? undefined : rightUnit === '%' ? 0 : undefined,
          max: rightScaleLog ? undefined : rightUnit === '%' ? 100 : undefined,
          splitLine: { show: false },
        },
      ]
    : leftAxis;

  return {
    ...baseTheme,
    backgroundColor: 'transparent',
    legend: { show: false },
    tooltip: {
      ...baseTheme.tooltip,
      trigger: 'axis',
      confine: true,
      formatter: (rawParams: unknown) => {
        const list = Array.isArray(rawParams) ? rawParams : [rawParams];
        if (list.length === 0) return '';
        const first = list[0] as {
          axisValue?: string | number;
          value?: [string | number, number] | number;
        };
        const rawTs =
          first.axisValue ?? (Array.isArray(first.value) ? first.value[0] : undefined);
        const tsLabel = rawTs !== undefined ? escapeHtml(String(rawTs)) : '';
        const rows = list.map((item) => {
          const entry = item as {
            seriesName?: string;
            color?: string;
            value?: [string | number, number] | number;
          };
          const rawVal = Array.isArray(entry.value) ? entry.value[1] : entry.value;
          const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
          const safeName = escapeHtml(entry.seriesName ?? metricName);
          const dotColor =
            typeof entry.color === 'string' && /^#[0-9A-Fa-f]{3,8}$/.test(entry.color)
              ? entry.color
              : palette[0];
          return `<div><span style="display:inline-block;margin-right:6px;border-radius:50%;width:8px;height:8px;background-color:${dotColor};"></span>${safeName}: <strong>${escapeHtml(formatShortVal(numVal, unit))}</strong></div>`;
        });
        return `<div style="font-weight:600;margin-bottom:4px;">${tsLabel}</div>${rows.join('')}`;
      },
    },
    grid: { ...baseTheme.grid, left: 46, right: hasRightAxis ? 52 : 16, top: 14, bottom: 22 },
    xAxis: {
      ...baseTheme.xAxis,
      type: 'time',
      splitLine: { show: false },
    },
    yAxis,
    series: seriesOptions,
  };
}

function thresholdColor(severity: 'warn' | 'crit' | 'info' | undefined, isDark: boolean): string {
  if (severity === 'crit') {
    return isDark ? '#F87171' : '#DC2626';
  }
  if (severity === 'info') {
    return isDark ? '#60A5FA' : '#2563EB';
  }
  return isDark ? '#FBBF24' : '#D97706';
}

function formatShortVal(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const formatted = Math.abs(value) >= 1000 ? formatNumber(Math.round(value)) : value.toFixed(1);
  return unit ? `${formatted}${unit}` : formatted;
}

export interface ResolvedSeriesEntry {
  key: string;
  label: string;
  queryId?: string;
  compareOffset?: CompareOffset;
  bandRole?: 'min' | 'max';
  points: DashboardMetricPoint[];
  last: number | null;
  min: number | null;
  max: number | null;
  avg: number | null;
}

function summarizeSeriesPoints(
  key: string,
  label: string,
  points: DashboardMetricPoint[],
  meta?: { queryId?: string; compareOffset?: CompareOffset; bandRole?: 'min' | 'max' },
): ResolvedSeriesEntry {
  let min: number | null = null;
  let max: number | null = null;
  let sum = 0;
  let count = 0;
  let last: number | null = null;
  for (const pt of points) {
    if (!Number.isFinite(pt.value)) {
      continue;
    }
    if (min === null || pt.value < min) min = pt.value;
    if (max === null || pt.value > max) max = pt.value;
    sum += pt.value;
    count += 1;
    last = pt.value;
  }
  return {
    key,
    label,
    ...(meta?.queryId ? { queryId: meta.queryId } : {}),
    ...(meta?.compareOffset ? { compareOffset: meta.compareOffset } : {}),
    ...(meta?.bandRole ? { bandRole: meta.bandRole } : {}),
    points,
    last,
    min,
    max,
    avg: count > 0 ? sum / count : null,
  };
}

function formatBatchSeriesLabel(
  metric: Record<string, string>,
  fallback: string,
  queryId?: string,
): string {
  const hostId = metric.host_id || metric.host || metric.instance;
  if (hostId) {
    return queryId ? `${hostId} (${queryId})` : hostId;
  }
  const pairs = Object.entries(metric).filter(
    ([k, v]) => k !== '__name__' && k !== 'tenant_id' && Boolean(v),
  );
  if (pairs.length > 0) {
    return pairs.map(([k, v]) => `${k}=${v}`).join(', ');
  }
  const base = metric.__name__ || fallback;
  return queryId && queryId !== 'A' ? `${base} (${queryId})` : base;
}

function resolveWidgetSeries(
  widget: DashboardWidget,
  liveData: DashboardLiveData,
  variables: DashboardVariables,
  fallbackMetricName: string,
): {
  entries: ResolvedSeriesEntry[];
  totalSeries: number;
  truncated: boolean;
  rankBy: WidgetTopNBy;
  widgetResult: DashboardWidgetQueryResult | undefined;
} {
  const widgetResult = liveData.widgetResults?.[widget.id];
  const rankBy: WidgetTopNBy = widget.config.topN?.by ?? 'max';
  const configuredCap = widget.config.topN?.n ?? MAX_SERIES_PER_CHART;
  const cap = Math.max(1, Math.min(MAX_SERIES_PER_CHART, configuredCap));
  const rawList: ResolvedSeriesEntry[] = [];

  if (widgetResult && widgetResult.series.length > 0) {
    widgetResult.series.forEach((s, idx) => {
      const pts: DashboardMetricPoint[] = s.values
        .map(([ts, rawVal]) => {
          const v = typeof rawVal === 'number' ? rawVal : Number(rawVal);
          if (!Number.isFinite(v)) {
            return null;
          }
          const tsIso = typeof ts === 'number' ? new Date(ts * 1000).toISOString() : String(ts);
          return {
            timestamp: tsIso,
            value: v,
            host_id: s.metric.host_id,
            group: s.metric.group,
          } as DashboardMetricPoint;
        })
        .filter((p): p is DashboardMetricPoint => p !== null);
      const label = formatBatchSeriesLabel(
        s.metric,
        fallbackMetricName,
        (widget.config.queries?.length ?? 0) > 1 ? s.query_id : undefined,
      );
      rawList.push(
        summarizeSeriesPoints(`${s.query_id}:${idx}:${label}`, label, pts, {
          queryId: s.query_id,
          compareOffset: s.compare_offset ?? undefined,
          bandRole: s.band_role ?? undefined,
        }),
      );
    });
  } else if (widget.config.queries && widget.config.queries.length > 0) {
    const activeQueries = widget.config.queries.filter((q) => !q.disabled && q.metricName.trim());
    for (const q of activeQueries) {
      const pts = filterMetricSeries(liveData, q.metricName.trim(), variables);
      const splitByHost = q.splitBy === 'host_id' || widget.config.splitBy === 'host_id';
      if (splitByHost && pts.some((p) => p.host_id)) {
        const byHost = new Map<string, DashboardMetricPoint[]>();
        for (const p of pts) {
          const hKey = p.host_id || 'unknown';
          const bucket = byHost.get(hKey) ?? [];
          bucket.push(p);
          byHost.set(hKey, bucket);
        }
        for (const [hostId, hPts] of byHost.entries()) {
          const label = q.label || (activeQueries.length > 1 ? `${hostId} (${q.id})` : hostId);
          rawList.push(summarizeSeriesPoints(`${q.id}:${hostId}`, label, hPts, { queryId: q.id }));
        }
      } else {
        const label = q.label || (activeQueries.length > 1 ? `${q.id}: ${q.metricName}` : q.metricName);
        rawList.push(summarizeSeriesPoints(`${q.id}:${q.metricName}`, label, pts, { queryId: q.id }));
      }
    }
  } else if (fallbackMetricName) {
    const pts = filterMetricSeries(liveData, fallbackMetricName, variables);
    if (widget.config.splitBy === 'host_id' && pts.some((p) => p.host_id)) {
      const byHost = new Map<string, DashboardMetricPoint[]>();
      for (const p of pts) {
        const hKey = p.host_id || 'unknown';
        const bucket = byHost.get(hKey) ?? [];
        bucket.push(p);
        byHost.set(hKey, bucket);
      }
      for (const [hostId, hPts] of byHost.entries()) {
        rawList.push(summarizeSeriesPoints(`host:${hostId}`, hostId, hPts));
      }
    } else if (pts.length > 0) {
      rawList.push(summarizeSeriesPoints(fallbackMetricName, fallbackMetricName, pts));
    }
  }

  const scoreFor = (entry: ResolvedSeriesEntry): number => {
    const v = entry[rankBy];
    return typeof v === 'number' && Number.isFinite(v) ? v : -Infinity;
  };
  const shouldRank =
    widget.config.chartStyle === 'top_n' || Boolean(widget.config.topN) || rawList.length > cap;
  const sorted = shouldRank ? [...rawList].sort((a, b) => scoreFor(b) - scoreFor(a)) : rawList;
  const serverTotal = widgetResult?.total_series ?? 0;
  const totalSeries = Math.max(sorted.length, serverTotal);
  const sliced = sorted.slice(0, cap);
  const truncated = Boolean(widgetResult?.truncated_series || sorted.length > cap);

  return {
    entries: sliced,
    totalSeries,
    truncated,
    rankBy,
    widgetResult,
  };
}

interface WidgetChartBodyProps {
  seriesEntries: ResolvedSeriesEntry[];
  totalSeries: number;
  truncated: boolean;
  rankBy: WidgetTopNBy;
  metricName: string;
  chartStyle: ChartStyle;
  unit: string;
  thresholds: WidgetThresholdConfig[];
  seriesOverrides?: SeriesOverrideConfig[];
  compareOffset?: CompareOffset;
  includeBand?: boolean;
  annotations?: WidgetAnnotationEvent[];
  theme: ResolvedTheme;
  dashboardGroupId?: string;
  widgetStatus?: DashboardWidgetQueryResult['status'];
  widgetErrors?: string[];
  widgetHint?: string | null;
  onChartReady: (instance: echarts.ECharts | null) => void;
}

function WidgetChartBody({
  seriesEntries,
  totalSeries,
  truncated,
  rankBy,
  metricName,
  chartStyle,
  unit,
  thresholds,
  seriesOverrides,
  compareOffset,
  includeBand,
  annotations,
  theme,
  dashboardGroupId,
  widgetStatus,
  widgetErrors,
  widgetHint,
  onChartReady,
}: WidgetChartBodyProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onChartReadyRef = useRef(onChartReady);
  onChartReadyRef.current = onChartReady;
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());

  const isTopN = chartStyle === 'top_n';
  const baseTheme = useMemo(
    () =>
      getBaseChartTheme(theme, {
        reducedMotion: prefersReducedMotion(),
      }),
    [theme],
  );
  const palette = baseTheme.color;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const instance = echarts.init(el);
    chartRef.current = instance;
    onChartReadyRef.current(instance);

    if (!isTopN && dashboardGroupId) {
      (instance as unknown as { group?: string }).group = dashboardGroupId;
      if (typeof echarts.connect === 'function') {
        echarts.connect(dashboardGroupId);
      }
    }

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
  }, [dashboardGroupId, isTopN]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    const isDark = theme === 'dark';
    const visibleEntries = seriesEntries.filter((e) => !hiddenKeys.has(e.key));

    if (isTopN) {
      const reversed = [...visibleEntries].reverse();
      const categories = reversed.map((e) => e.label);
      const data = reversed.map((e) => {
        const idx = seriesEntries.findIndex((x) => x.key === e.key);
        const color = palette[(idx >= 0 ? idx : 0) % palette.length];
        const val = e[rankBy] ?? 0;
        return {
          value: Number(val.toFixed(2)),
          itemStyle: { color, borderRadius: [0, 4, 4, 0] },
        };
      });
      const markLineData = thresholds.map((t) => {
        const lineColor = thresholdColor(t.severity, isDark);
        return {
          name: t.label ?? `${t.value}${unit}`,
          xAxis: t.value,
          lineStyle: { color: lineColor, width: 1.5, type: 'dashed' as const },
          label: {
            show: Boolean(t.label),
            position: 'insideEndTop' as const,
            color: lineColor,
            fontSize: 10,
            formatter: () => t.label ?? `${t.value}${unit}`,
          },
        };
      });

      chart.setOption(
        {
          ...baseTheme,
          backgroundColor: 'transparent',
          legend: { show: false },
          tooltip: {
            ...baseTheme.tooltip,
            trigger: 'axis',
            axisPointer: { type: 'shadow' },
            confine: true,
            formatter: (rawParams: unknown) => {
              const list = Array.isArray(rawParams) ? rawParams : [rawParams];
              if (list.length === 0) return '';
              const first = list[0] as { name?: string; value?: number | { value?: number } };
              const rawVal =
                typeof first.value === 'object' && first.value !== null
                  ? first.value.value
                  : first.value;
              const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
              return `<strong>${escapeHtml(first.name ?? '')}</strong><br/>${rankBy.toUpperCase()}: ${escapeHtml(formatShortVal(numVal, unit))}`;
            },
          },
          grid: { ...baseTheme.grid, left: 10, right: 20, top: 12, bottom: 20, containLabel: true },
          xAxis: {
            ...baseTheme.xAxis,
            type: 'value',
            name: unit || undefined,
            min: unit === '%' ? 0 : undefined,
            max: unit === '%' ? 100 : undefined,
          },
          yAxis: {
            ...baseTheme.yAxis,
            type: 'category',
            data: categories,
          },
          series: [
            {
              name: `${metricName} (Top N by ${rankBy})`,
              type: 'bar',
              data,
              barMaxWidth: 20,
              ...(markLineData.length > 0
                ? {
                    markLine: {
                      silent: false,
                      symbol: ['none', 'none'],
                      data: markLineData,
                    },
                  }
                : {}),
            },
          ],
        },
        true,
      );
      return;
    }

    const option = buildTimeSeriesChartOption({
      seriesEntries,
      hiddenKeys,
      metricName,
      chartStyle,
      unit,
      thresholds,
      seriesOverrides,
      compareOffset,
      includeBand,
      annotations,
      theme,
      baseTheme,
    });
    chart.setOption(option, true);
  }, [seriesEntries, hiddenKeys, metricName, chartStyle, isTopN, rankBy, unit, thresholds, seriesOverrides, compareOffset, includeBand, annotations, theme, baseTheme, palette]);

  const toggleSeries = (key: string) => {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  if (widgetStatus === 'limit_exceeded') {
    return (
      <div role="alert" {...stylex.props(dashboardsStyles.exportBanner)}>
        <strong>Query limit exceeded</strong>
        {widgetErrors?.[0] ? `: ${widgetErrors[0]}` : '.'}
        {widgetHint ? ` ${widgetHint}` : ''}
      </div>
    );
  }

  if (widgetStatus === 'error' && seriesEntries.length === 0) {
    return (
      <EmptyState
        title="Query error"
        description={widgetErrors?.[0] ?? `Failed to load data for ${metricName}.`}
      />
    );
  }

  const hasSamples = seriesEntries.some((e) => e.points.length > 0);
  if (!hasSamples) {
    return (
      <EmptyState
        title="No series data"
        description={`No samples returned for ${metricName || 'this widget'} in the selected window.`}
      />
    );
  }

  return (
    <div {...stylex.props(dashboardsStyles.chartWrapper)}>
      {(truncated || widgetStatus === 'partial' || widgetHint) && (
        <div {...stylex.props(dashboardsStyles.widgetBadgeRow)}>
          {truncated && (
            <Badge tone="warn">
              {`Showing top ${seriesEntries.length} of ${totalSeries} series (ranked by ${rankBy})`}
            </Badge>
          )}
          {widgetStatus === 'partial' && (
            <Badge tone="warn">
              {widgetErrors?.[0] ? `Partial: ${widgetErrors[0]}` : 'Partial results'}
            </Badge>
          )}
          {widgetHint && <p {...stylex.props(dashboardsStyles.widgetHintText)}>{widgetHint}</p>}
        </div>
      )}

      <div
        ref={containerRef}
        data-testid="dashboard-widget-chart"
        data-chart-style={chartStyle}
        data-series-count={seriesEntries.length}
        {...stylex.props(dashboardsStyles.chartBox)}
      />

      <div
        data-testid="dashboard-widget-legend"
        {...stylex.props(dashboardsStyles.legendTableWrap)}
      >
        <table {...stylex.props(dashboardsStyles.legendTable)} aria-label="Series legend">
          <thead>
            <tr>
              <th scope="col" {...stylex.props(dashboardsStyles.legendHeaderCell)}>
                Series
              </th>
              <th scope="col" {...stylex.props(dashboardsStyles.legendHeaderNum)}>
                Last
              </th>
              <th scope="col" {...stylex.props(dashboardsStyles.legendHeaderNum)}>
                Min
              </th>
              <th scope="col" {...stylex.props(dashboardsStyles.legendHeaderNum)}>
                Max
              </th>
              <th scope="col" {...stylex.props(dashboardsStyles.legendHeaderNum)}>
                Avg
              </th>
            </tr>
          </thead>
          <tbody>
            {seriesEntries.map((entry, idx) => {
              const color = palette[idx % palette.length];
              const isHidden = hiddenKeys.has(entry.key);
              return (
                <tr
                  key={entry.key}
                  {...stylex.props(
                    dashboardsStyles.legendRow,
                    isHidden && dashboardsStyles.legendRowHidden,
                  )}
                >
                  <td {...stylex.props(dashboardsStyles.legendToggleCell)}>
                    <button
                      type="button"
                      aria-pressed={!isHidden}
                      onClick={() => toggleSeries(entry.key)}
                      title={entry.label}
                      {...stylex.props(dashboardsStyles.legendToggleBtn)}
                    >
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: color }}
                        {...stylex.props(dashboardsStyles.legendSwatch)}
                      />
                      <span {...stylex.props(dashboardsStyles.legendLabelText)}>
                        {entry.label}
                      </span>
                    </button>
                  </td>
                  <td {...stylex.props(dashboardsStyles.legendNumCell)}>
                    {formatShortVal(entry.last, unit)}
                  </td>
                  <td {...stylex.props(dashboardsStyles.legendNumCell)}>
                    {formatShortVal(entry.min, unit)}
                  </td>
                  <td {...stylex.props(dashboardsStyles.legendNumCell)}>
                    {formatShortVal(entry.max, unit)}
                  </td>
                  <td {...stylex.props(dashboardsStyles.legendNumCell)}>
                    {formatShortVal(entry.avg, unit)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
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
  timeRange,
  editMode = false,
  kioskMode = false,
  demoData = false,
  dashboardGroupId,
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
  const hasConfiguredQueries = Boolean(
    widget.config.queries && widget.config.queries.some((q) => q.metricName.trim().length > 0),
  );
  const isMetricWidget =
    widget.type === 'chart' ||
    (widget.type === 'number' && widget.config.kpiKey === 'metric_latest') ||
    (widget.type === 'table' && widget.config.dataSource === 'metrics');
  const metricConfigError =
    widget.configError ??
    (isMetricWidget && !rawMetricName && !hasConfiguredQueries
      ? 'Missing required metricName configuration for this widget.'
      : undefined);
  const metricName =
    rawMetricName || widget.config.queries?.[0]?.metricName?.trim() || '';
  const unit = widget.config.unit ?? (metricName.includes('utilization') ? '%' : '');
  const chartStyle: ChartStyle = widget.config.chartStyle ?? 'line';
  const thresholds = widget.config.thresholds ?? [];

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

  const resolvedChartData = useMemo(
    () => resolveWidgetSeries(widget, liveData, variables, metricName),
    [widget, liveData, variables, metricName],
  );

  const effectiveCompareOffset: CompareOffset | undefined =
    widget.config.compare?.enabled === false
      ? undefined
      : widget.config.compare?.enabled && widget.config.compare.offset
        ? widget.config.compare.offset
        : widget.config.compareOffset;

  const resolvedAnnotations = useMemo(
    () => resolveAnnotationsForWidget(widget.config.annotations, liveData),
    [widget.config.annotations, liveData],
  );

  const gaugeLatestValue = useMemo<number | null>(() => {
    const firstEntry = resolvedChartData.entries[0];
    if (firstEntry?.last !== null && firstEntry?.last !== undefined) {
      return firstEntry.last;
    }
    if (seriesPoints.length > 0) {
      return seriesPoints[seriesPoints.length - 1].value;
    }
    const vals = filteredHosts
      .map((h) => h.cpu_pct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (vals.length > 0) {
      return vals.reduce((acc, v) => acc + v, 0) / vals.length;
    }
    return null;
  }, [resolvedChartData.entries, seriesPoints, filteredHosts]);

  const heatmapSeries = useMemo(() => {
    const targetMetric = widget.config.heatmapMetric?.trim() || metricName;
    return targetMetric ? filterMetricSeries(liveData, targetMetric, variables) : seriesPoints;
  }, [widget.config.heatmapMetric, metricName, liveData, variables, seriesPoints]);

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
                  seriesEntries={resolvedChartData.entries}
                  totalSeries={resolvedChartData.totalSeries}
                  truncated={resolvedChartData.truncated}
                  rankBy={resolvedChartData.rankBy}
                  metricName={metricName}
                  chartStyle={chartStyle}
                  unit={unit}
                  thresholds={thresholds}
                  seriesOverrides={widget.config.seriesOverrides}
                  compareOffset={effectiveCompareOffset}
                  includeBand={widget.config.includeBand}
                  annotations={resolvedAnnotations}
                  theme={theme}
                  dashboardGroupId={dashboardGroupId}
                  widgetStatus={resolvedChartData.widgetResult?.status}
                  widgetErrors={resolvedChartData.widgetResult?.errors}
                  widgetHint={resolvedChartData.widgetResult?.hint}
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

            {(widget.type === 'gauge' || widget.type === 'bar_gauge') && (
              <GaugeWidget
                title={widget.title}
                mode={widget.type === 'bar_gauge' ? 'bar' : 'radial'}
                value={gaugeLatestValue}
                unit={unit || '%'}
                min={widget.config.gaugeMin ?? 0}
                max={widget.config.gaugeMax ?? 100}
                thresholds={thresholds}
                theme={theme}
              />
            )}

            {widget.type === 'heatmap' && (
              <HeatmapWidget
                title={widget.title}
                hosts={filteredHosts}
                seriesPoints={heatmapSeries}
                unit={unit || '%'}
                theme={theme}
                onChartReady={(instance) => {
                  chartInstanceRef.current = instance;
                }}
              />
            )}

            {widget.type === 'status_grid' && (
              <StatusGridWidget
                title={widget.title}
                hosts={filteredHosts}
                metric={widget.config.statusGridMetric ?? 'status'}
              />
            )}

            {widget.type === 'alerts_list' && (
              <AlertsListWidget
                limit={widget.config.limit ?? 10}
                severityFilter={widget.config.severityFilter}
                variables={variables}
              />
            )}

            {widget.type === 'logs_panel' && (
              <LogsPanelWidget
                limit={widget.config.limit ?? 20}
                timeRange={timeRange}
                variables={variables}
                search={widget.config.logSearch}
                severity={widget.config.logSeverity ?? widget.config.severityFilter}
              />
            )}

            {widget.type === 'slo_panel' && (
              <SloPanelWidget
                limit={widget.config.limit ?? 10}
                serviceId={widget.config.serviceId}
              />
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
