import { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import {
  COLORBLIND_DARK_PALETTE,
  COLORBLIND_LIGHT_PALETTE,
  EmptyState,
  getBaseChartTheme,
  prefersReducedMotion,
} from '@zenvora/design-system';
import { useI18n, type ResolvedTheme } from '@zenvora/shell';
import type { DashboardHostItem, DashboardMetricPoint } from '../dashboardsApi';
import { dashboardsStyles } from '../dashboards.stylex';

export const MAX_HEATMAP_HOST_ROWS = 40;
export const MAX_HEATMAP_TIME_BUCKETS = 24;

export interface HeatmapWidgetProps {
  title: string;
  hosts: DashboardHostItem[];
  seriesPoints: DashboardMetricPoint[];
  unit?: string;
  theme: ResolvedTheme;
  onChartReady?: (instance: echarts.ECharts | null) => void;
}

export interface HeatmapMatrixResult {
  hostLabels: string[];
  timeLabels: string[];
  cells: Array<[number, number, number]>;
  minVal: number;
  maxVal: number;
  totalHosts: number;
  truncated: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortTimeLabel(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) {
    return ts.slice(0, 12);
  }
  return date.toISOString().slice(11, 16);
}

/**
 * Pure matrix builder that bounds/aggregates up to 1,000+ hosts into
 * at most MAX_HEATMAP_HOST_ROWS rows and MAX_HEATMAP_TIME_BUCKETS columns.
 */
export function buildHeatmapMatrix(
  hosts: DashboardHostItem[],
  seriesPoints: DashboardMetricPoint[],
): HeatmapMatrixResult {
  const rawHostNames = new Set<string>();
  const byHost = new Map<string, DashboardMetricPoint[]>();

  for (const pt of seriesPoints) {
    if (!Number.isFinite(pt.value)) continue;
    const hKey = pt.host_id || 'fleet';
    rawHostNames.add(hKey);
    const list = byHost.get(hKey) ?? [];
    list.push(pt);
    byHost.set(hKey, list);
  }

  for (const h of hosts) {
    const hKey = h.host_id || h.hostname;
    if (hKey) {
      rawHostNames.add(hKey);
    }
  }

  const allHostKeys = Array.from(rawHostNames).sort();
  const totalHosts = allHostKeys.length;
  if (totalHosts === 0) {
    return {
      hostLabels: [],
      timeLabels: [],
      cells: [],
      minVal: 0,
      maxVal: 100,
      totalHosts: 0,
      truncated: false,
    };
  }

  const truncated = totalHosts > MAX_HEATMAP_HOST_ROWS;
  const bucketSize = truncated ? Math.ceil(totalHosts / MAX_HEATMAP_HOST_ROWS) : 1;
  const rowGroups: Array<{ label: string; keys: string[] }> = [];

  for (let i = 0; i < allHostKeys.length; i += bucketSize) {
    const keys = allHostKeys.slice(i, i + bucketSize);
    const label =
      keys.length === 1
        ? keys[0]
        : `${keys[0]}..${keys[keys.length - 1]} (${keys.length})`;
    rowGroups.push({ label, keys });
  }

  // Collect ordered time buckets (capped to MAX_HEATMAP_TIME_BUCKETS)
  const uniqueTimes = Array.from(
    new Set(seriesPoints.filter((p) => Number.isFinite(p.value)).map((p) => p.timestamp)),
  ).sort();

  const hasTimeSeries = uniqueTimes.length > 0;
  const timeStep =
    uniqueTimes.length > MAX_HEATMAP_TIME_BUCKETS
      ? Math.ceil(uniqueTimes.length / MAX_HEATMAP_TIME_BUCKETS)
      : 1;
  const timeBuckets: Array<{ label: string; keys: Set<string> }> = [];
  if (hasTimeSeries) {
    for (let i = 0; i < uniqueTimes.length; i += timeStep) {
      const slice = uniqueTimes.slice(i, i + timeStep);
      timeBuckets.push({
        label: shortTimeLabel(slice[slice.length - 1]),
        keys: new Set(slice),
      });
    }
  } else {
    // Fallback to current host resource snapshot buckets when no range series exist.
    timeBuckets.push(
      { label: 'CPU', keys: new Set(['cpu']) },
      { label: 'Mem', keys: new Set(['mem']) },
      { label: 'Disk', keys: new Set(['disk']) },
    );
  }

  const hostByKey = new Map<string, DashboardHostItem>();
  for (const h of hosts) {
    hostByKey.set(h.host_id, h);
    hostByKey.set(h.hostname, h);
  }

  const cells: Array<[number, number, number]> = [];
  let minVal = Infinity;
  let maxVal = -Infinity;

  rowGroups.forEach((group, yIdx) => {
    timeBuckets.forEach((bucket, xIdx) => {
      let sum = 0;
      let count = 0;
      if (hasTimeSeries) {
        for (const hKey of group.keys) {
          const pts = byHost.get(hKey);
          if (!pts) continue;
          for (const pt of pts) {
            if (bucket.keys.has(pt.timestamp)) {
              sum += pt.value;
              count += 1;
            }
          }
        }
      } else {
        for (const hKey of group.keys) {
          const h = hostByKey.get(hKey);
          if (!h) continue;
          const metricVal = bucket.keys.has('cpu')
            ? h.cpu_pct
            : bucket.keys.has('mem')
              ? h.mem_pct
              : h.disk_pct;
          if (typeof metricVal === 'number' && Number.isFinite(metricVal)) {
            sum += metricVal;
            count += 1;
          }
        }
      }
      if (count > 0) {
        const avg = Number((sum / count).toFixed(1));
        cells.push([xIdx, yIdx, avg]);
        if (avg < minVal) minVal = avg;
        if (avg > maxVal) maxVal = avg;
      }
    });
  });

  return {
    hostLabels: rowGroups.map((g) => g.label),
    timeLabels: timeBuckets.map((b) => b.label),
    cells,
    minVal: Number.isFinite(minVal) ? minVal : 0,
    maxVal: Number.isFinite(maxVal) ? (maxVal > minVal ? maxVal : minVal + 1) : 100,
    totalHosts,
    truncated,
  };
}

export function HeatmapWidget({
  title,
  hosts,
  seriesPoints,
  unit = '%',
  theme,
  onChartReady,
}: HeatmapWidgetProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onChartReadyRef = useRef(onChartReady);
  onChartReadyRef.current = onChartReady;

  const matrix = useMemo(
    () => buildHeatmapMatrix(hosts, seriesPoints),
    [hosts, seriesPoints],
  );

  const baseTheme = useMemo(
    () =>
      getBaseChartTheme(theme, {
        reducedMotion: prefersReducedMotion(),
        colorBlindMode: 'high-differentiation',
      }),
    [theme],
  );

  const hasCells = matrix.cells.length > 0;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasCells) {
      return;
    }
    const instance = echarts.init(el);
    chartRef.current = instance;
    onChartReadyRef.current?.(instance);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => instance.resize())
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      onChartReadyRef.current?.(null);
      instance.dispose();
      chartRef.current = null;
    };
  }, [hasCells]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || matrix.cells.length === 0) {
      return;
    }
    // Use color-blind-safe sequential stops derived from chartTheme palettes.
    const palette =
      theme === 'dark' ? COLORBLIND_DARK_PALETTE : COLORBLIND_LIGHT_PALETTE;
    const ramp =
      theme === 'dark'
        ? ['#0F2942', palette[2], palette[3], palette[1], palette[7]]
        : ['#E0F2FE', palette[2], palette[3], palette[1], palette[7]];

    chart.setOption(
      {
        ...baseTheme,
        backgroundColor: 'transparent',
        tooltip: {
          ...baseTheme.tooltip,
          trigger: 'item',
          confine: true,
          formatter: (raw: unknown) => {
            const p = raw as { value?: [number, number, number] };
            const [xIdx, yIdx, val] = p.value ?? [0, 0, 0];
            const hostLabel = escapeHtml(matrix.hostLabels[yIdx] ?? '');
            const timeLabel = escapeHtml(matrix.timeLabels[xIdx] ?? '');
            const valLabel = escapeHtml(`${val}${unit}`);
            return `<strong>${hostLabel}</strong><br/>${escapeHtml(t('dashboards.heatmap.timeBucket'))}: ${timeLabel}<br/>${escapeHtml(t('dashboards.heatmap.valueLabel'))}: <strong>${valLabel}</strong>`;
          },
        },
        grid: { ...baseTheme.grid, left: 96, right: 16, top: 10, bottom: 44 },
        xAxis: {
          ...baseTheme.xAxis,
          type: 'category',
          data: matrix.timeLabels,
          splitArea: { show: true },
        },
        yAxis: {
          ...baseTheme.yAxis,
          type: 'category',
          data: matrix.hostLabels,
          splitArea: { show: true },
        },
        visualMap: {
          min: matrix.minVal,
          max: matrix.maxVal,
          calculable: false,
          orient: 'horizontal',
          left: 'center',
          bottom: 0,
          itemWidth: 10,
          itemHeight: 80,
          inRange: { color: ramp },
          textStyle: { color: baseTheme.textStyle.color, fontSize: 10 },
        },
        series: [
          {
            name: title,
            type: 'heatmap',
            data: matrix.cells,
            emphasis: {
              itemStyle: {
                borderColor: theme === 'dark' ? '#FFFFFF' : '#000000',
                borderWidth: 1,
              },
            },
          },
        ],
      },
      true,
    );
  }, [matrix, title, unit, theme, baseTheme, t]);

  if (matrix.cells.length === 0) {
    return (
      <EmptyState
        title={t('dashboards.heatmap.noData')}
        description={t('dashboards.heatmap.noDataDescription')}
      />
    );
  }

  return (
    <div data-testid="heatmap-widget" {...stylex.props(dashboardsStyles.chartWrapper)}>
      {matrix.truncated && (
        <div
          role="status"
          data-testid="heatmap-truncated-notice"
          {...stylex.props(dashboardsStyles.heatmapNotice)}
        >
          {t('dashboards.heatmap.truncatedNotice', {
            shown: matrix.hostLabels.length,
            total: matrix.totalHosts,
          })}
        </div>
      )}
      <div
        ref={containerRef}
        data-testid="heatmap-chart-canvas"
        aria-label={title}
        {...stylex.props(dashboardsStyles.chartBox)}
      />
    </div>
  );
}
