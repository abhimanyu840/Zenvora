import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import { getBaseChartTheme, prefersReducedMotion } from '@zenvora/design-system';
import { useFormatters, type ResolvedTheme } from '@zenvora/shell';
import type {
  MetricChangeMarker,
  MetricPoint,
  MetricThresholdLine,
  PromqlMatrixSeries,
} from './metricsApi';
import { formatMetricValue } from '@zenvora/metric-kit';
import { metricsStyles } from './metrics.stylex';

export interface MetricChartApi {
  getPngDataUrl: () => string | null;
}

export interface MetricChartProps {
  points: MetricPoint[];
  matrixSeries?: PromqlMatrixSeries[];
  comparisonSeries?: PromqlMatrixSeries[];
  thresholds?: MetricThresholdLine[];
  changeMarkers?: MetricChangeMarker[];
  metricName: string;
  unit: string;
  theme: ResolvedTheme;
  onBrushRangeSelect?: (startIso: string, endIso: string) => void;
  onChartReady?: (api: MetricChartApi) => void;
}

function formatSeriesLabel(metric: Record<string, string>, fallback: string): string {
  const name = metric.__name__ ?? fallback;
  const labels = Object.entries(metric)
    .filter(([k]) => k !== '__name__')
    .map(([k, v]) => `${k}="${v}"`);
  return labels.length > 0 ? `${name}{${labels.join(',')}}` : name;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function thresholdColor(severity: string, isDark: boolean): string {
  const normalized = severity.toLowerCase();
  if (normalized === 'critical' || normalized === 'crit') {
    return isDark ? '#EF4444' : '#DC2626';
  }
  if (normalized === 'warning' || normalized === 'warn') {
    return isDark ? '#F59E0B' : '#D97706';
  }
  return isDark ? '#38BDF8' : '#0284C7';
}

function changeMarkerColor(category: MetricChangeMarker['category'], isDark: boolean): string {
  if (category === 'deploy') {
    return isDark ? '#A855F7' : '#7C3AED';
  }
  if (category === 'config') {
    return isDark ? '#F59E0B' : '#D97706';
  }
  return isDark ? '#38BDF8' : '#0284C7';
}

function findNearestYValue(data: [string, number][], targetMs: number): number {
  if (data.length === 0) {
    return 0;
  }
  let bestVal = data[0][1];
  let bestDiff = Math.abs(Date.parse(data[0][0]) - targetMs);
  for (let i = 1; i < data.length; i++) {
    const diff = Math.abs(Date.parse(data[i][0]) - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestVal = data[i][1];
    }
  }
  return Number.isFinite(bestVal) ? bestVal : 0;
}

export function MetricChart({
  points,
  matrixSeries = [],
  comparisonSeries = [],
  thresholds = [],
  changeMarkers = [],
  metricName,
  unit,
  theme,
  onBrushRangeSelect,
  onChartReady,
}: MetricChartProps) {
  const { formatDateTime } = useFormatters();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const zoomRangeRef = useRef<{ start?: number; end?: number } | null>(null);
  const onBrushRangeSelectRef = useRef(onBrushRangeSelect);
  const onChartReadyRef = useRef(onChartReady);
  const themeRef = useRef(theme);

  onBrushRangeSelectRef.current = onBrushRangeSelect;
  onChartReadyRef.current = onChartReady;
  themeRef.current = theme;

  useEffect(() => {
    zoomRangeRef.current = null;
  }, [metricName]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    if (!chartRef.current) {
      chartRef.current = echarts.init(el);
    }
    const chart = chartRef.current;

    const handleDataZoom = (params: unknown) => {
      const evt = params as {
        start?: number;
        end?: number;
        batch?: Array<{ start?: number; end?: number }>;
      };
      const source = Array.isArray(evt?.batch) && evt.batch.length > 0 ? evt.batch[0] : evt;
      if (typeof source?.start === 'number' && typeof source?.end === 'number') {
        zoomRangeRef.current = { start: source.start, end: source.end };
      }
    };

    const handleBrushEnd = (params: unknown) => {
      const evt = params as {
        areas?: Array<{ coordRange?: [number, number] | number[][] }>;
      };
      const coordRange = evt?.areas?.[0]?.coordRange;
      if (
        Array.isArray(coordRange) &&
        coordRange.length >= 2 &&
        typeof coordRange[0] === 'number' &&
        typeof coordRange[1] === 'number'
      ) {
        const startMs = Math.min(coordRange[0], coordRange[1]);
        const endMs = Math.max(coordRange[0], coordRange[1]);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
          onBrushRangeSelectRef.current?.(
            new Date(startMs).toISOString(),
            new Date(endMs).toISOString(),
          );
        }
      }
    };

    chart.on?.('datazoom', handleDataZoom);
    chart.on?.('brushEnd', handleBrushEnd);

    onChartReadyRef.current?.({
      getPngDataUrl: () => {
        const currentChart = chartRef.current as
          | (echarts.ECharts & {
              getDataURL?: (opts: {
                type: 'png';
                pixelRatio: number;
                backgroundColor: string;
              }) => string;
            })
          | null;
        if (!currentChart?.getDataURL) {
          return null;
        }
        return currentChart.getDataURL({
          type: 'png',
          pixelRatio: 2,
          backgroundColor: themeRef.current === 'dark' ? '#0B0F17' : '#FFFFFF',
        });
      },
    });

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.off?.('datazoom', handleDataZoom);
      chart.off?.('brushEnd', handleBrushEnd);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }

    const isDark = theme === 'dark';
    const isPercent = unit === '%';
    const baseTheme = getBaseChartTheme(theme, {
      reducedMotion: prefersReducedMotion(),
    });
    const palette = baseTheme.color;
    const primaryLineColor = palette[0];

    const baseSeries: echarts.SeriesOption[] =
      matrixSeries.length > 0
        ? matrixSeries.map((entry, idx) => {
            const color = palette[idx % palette.length];
            const data: [string, number][] = entry.values.map(([tsSec, valStr]) => [
              new Date(tsSec * 1000).toISOString(),
              Number(valStr),
            ]);
            return {
              name: formatSeriesLabel(entry.metric, metricName),
              type: 'line',
              smooth: true,
              showSymbol: false,
              lineStyle: { width: 2, color },
              itemStyle: { color },
              areaStyle:
                idx === 0
                  ? {
                      color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                        {
                          offset: 0,
                          color: isDark ? 'rgba(20, 184, 166, 0.24)' : 'rgba(13, 148, 136, 0.18)',
                        },
                        {
                          offset: 1,
                          color: isDark ? 'rgba(20, 184, 166, 0.02)' : 'rgba(13, 148, 136, 0.02)',
                        },
                      ]),
                    }
                  : undefined,
              data,
            };
          })
        : [
            {
              name: metricName,
              type: 'line',
              smooth: true,
              showSymbol: false,
              lineStyle: { width: 2, color: primaryLineColor },
              itemStyle: { color: primaryLineColor },
              areaStyle: {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  {
                    offset: 0,
                    color: isDark ? 'rgba(20, 184, 166, 0.26)' : 'rgba(13, 148, 136, 0.2)',
                  },
                  {
                    offset: 1,
                    color: isDark ? 'rgba(20, 184, 166, 0.02)' : 'rgba(13, 148, 136, 0.02)',
                  },
                ]),
              },
              data: points.map((p) => [p.timestamp, p.value] as [string, number]),
            },
          ];

    if (baseSeries.length > 0) {
      const primary = baseSeries[0] as echarts.LineSeriesOption;
      const primaryData = (primary.data as [string, number][] | undefined) ?? [];

      if (thresholds.length > 0) {
        primary.markLine = {
          silent: false,
          symbol: ['none', 'none'],
          data: thresholds.map((t) => {
            const lineColor = thresholdColor(t.severity, isDark);
            const labelText = `${t.name}: ${t.operator} ${t.threshold}${unit}`;
            return {
              name: t.name,
              yAxis: t.threshold,
              lineStyle: { color: lineColor, width: 1.5, type: 'dashed' },
              label: {
                show: true,
                position: 'insideEndTop',
                color: lineColor,
                fontSize: 11,
                formatter: () => labelText,
              },
            };
          }),
        };
      }

      if (changeMarkers.length > 0) {
        primary.markPoint = {
          symbol: 'pin',
          symbolSize: 28,
          data: changeMarkers.map((m) => {
            const markerColor = changeMarkerColor(m.category, isDark);
            return {
              name: m.label,
              value: m.label,
              coord: [new Date(m.timestampMs).toISOString(), findNearestYValue(primaryData, m.timestampMs)],
              itemStyle: { color: markerColor },
              label: { show: false },
              tooltip: {
                formatter: () => escapeHtml(m.label),
              },
            };
          }),
        };
      }
    }

    const overlaySeries: echarts.SeriesOption[] = comparisonSeries.map((entry, idx) => {
      const color = palette[idx % palette.length];
      return {
        name: `${formatSeriesLabel(entry.metric, metricName)} (prev)`,
        type: 'line',
        smooth: true,
        showSymbol: false,
        lineStyle: { width: 1.5, type: 'dashed', color },
        itemStyle: { color },
        data: entry.values.map(([tsSec, valStr]) => [
          new Date(tsSec * 1000).toISOString(),
          Number(valStr),
        ]),
      };
    });

    const zoomState = zoomRangeRef.current ?? {};

    chart.setOption(
      {
        ...baseTheme,
        backgroundColor: 'transparent',
        legend: {
          ...baseTheme.legend,
          show: true,
          top: 0,
          type: 'scroll',
          selectedMode: true,
        },
        toolbox: {
          show: true,
          right: 12,
          top: 0,
          itemSize: 13,
        },
        brush: {
          toolbox: ['lineX', 'clear'],
          xAxisIndex: 0,
          brushStyle: {
            borderWidth: 1,
            color: isDark ? 'rgba(20, 184, 166, 0.16)' : 'rgba(13, 148, 136, 0.14)',
            borderColor: primaryLineColor,
          },
        },
        tooltip: {
          ...baseTheme.tooltip,
          confine: true,
          formatter: (rawParams: unknown) => {
            const list = Array.isArray(rawParams) ? rawParams : [rawParams];
            if (list.length === 0) {
              return '';
            }
            const first = list[0] as {
              axisValue?: string | number;
              value?: [string | number, number] | number;
            };
            const rawTs =
              first.axisValue ?? (Array.isArray(first.value) ? first.value[0] : undefined);
            const tsLabel =
              rawTs !== undefined ? escapeHtml(formatDateTime(rawTs)) : '';
            const rows = list.map((item) => {
              const entry = item as {
                seriesName?: string;
                color?: string;
                value?: [string | number, number] | number;
              };
              const rawVal = Array.isArray(entry.value) ? entry.value[1] : entry.value;
              const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
              const formattedVal = escapeHtml(formatMetricValue(numVal, unit));
              const safeName = escapeHtml(entry.seriesName ?? metricName);
              const dotColor =
                typeof entry.color === 'string' && /^#[0-9A-Fa-f]{3,8}$/.test(entry.color)
                  ? entry.color
                  : primaryLineColor;
              return `<div><span style="display:inline-block;margin-right:6px;border-radius:50%;width:8px;height:8px;background-color:${dotColor};"></span>${safeName}: <strong>${formattedVal}</strong></div>`;
            });
            return `<div style="font-weight:600;margin-bottom:4px;">${tsLabel}</div>${rows.join('')}`;
          },
        },
        grid: { ...baseTheme.grid, left: 60, right: 24, top: 38, bottom: 50 },
        xAxis: {
          ...baseTheme.xAxis,
          type: 'time',
          splitLine: { show: false },
        },
        yAxis: {
          ...baseTheme.yAxis,
          type: 'value',
          name: unit || undefined,
          min: isPercent ? 0 : undefined,
          max: isPercent ? 100 : undefined,
          axisLabel: {
            ...baseTheme.yAxis.axisLabel,
            formatter: (v: number) => formatMetricValue(v, unit),
          },
        },
        dataZoom: [
          {
            type: 'inside',
            xAxisIndex: 0,
            ...zoomState,
          },
          {
            type: 'slider',
            xAxisIndex: 0,
            height: 18,
            bottom: 8,
            ...zoomState,
          },
        ],
        series: [...baseSeries, ...overlaySeries],
      },
      true,
    );
  }, [points, matrixSeries, comparisonSeries, thresholds, changeMarkers, metricName, unit, theme]);

  return (
    <div
      ref={containerRef}
      data-testid="metric-chart"
      {...stylex.props(metricsStyles.chartBox)}
    />
  );
}
