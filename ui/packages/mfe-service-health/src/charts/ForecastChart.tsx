import { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import { getBaseChartTheme, prefersReducedMotion } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { resolveTheme, useAppSelector } from '@zenvora/shell';
import type { CapacityForecastItem } from '../serviceHealthApi';

export interface HistoricalPoint {
  day: number;
  value_pct: number;
}

export interface ForecastChartProps {
  forecast: CapacityForecastItem;
  historicalPoints?: HistoricalPoint[];
}

const styles = stylex.create({
  wrapper: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  chartContainer: {
    width: '100%',
    height: '220px',
  },
  noDataBox: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: '56px',
    paddingInline: tokens.spaceMd,
    paddingBlock: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgCanvas,
    color: tokens.textMuted,
    fontSize: '12px',
    fontFamily: tokens.fontSans,
  },
  legendRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceMd,
    fontSize: '11px',
    fontFamily: tokens.fontMono,
    color: tokens.textSecondary,
  },
});

function projectionColor(status: CapacityForecastItem['status']): string {
  if (status === 'critical') return '#F87171';
  if (status === 'warning') return '#F59E0B';
  return '#0EA5E9';
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function ForecastChart({ forecast, historicalPoints }: ForecastChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const themeMode = useAppSelector((state) => state.uiShell.themeMode);
  const systemTheme = useAppSelector((state) => state.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const hasProjection =
    forecast.status !== 'insufficient_data' &&
    Array.isArray(forecast.projection) &&
    forecast.projection.length > 0;

  const chartSeries = useMemo(() => {
    if (!hasProjection) {
      return null;
    }

    const histMap = new Map<number, number>();
    if (Array.isArray(historicalPoints)) {
      for (const pt of historicalPoints) {
        histMap.set(pt.day, clampPct(pt.value_pct));
      }
    }
    if (forecast.current_pct !== null && !histMap.has(0)) {
      histMap.set(0, clampPct(forecast.current_pct));
    }

    const projMap = new Map<number, { proj: number; low: number; high: number }>();
    for (const pt of forecast.projection) {
      const proj = clampPct(pt.projected_pct);
      const low = clampPct(pt.low_pct ?? proj);
      const high = clampPct(pt.high_pct ?? proj);
      projMap.set(pt.day, {
        proj,
        low: Math.min(low, proj),
        high: Math.max(high, proj),
      });
    }

    const allDays = Array.from(new Set([...histMap.keys(), ...projMap.keys()])).sort(
      (a, b) => a - b,
    );

    const xLabels = allDays.map((day) => (day === 0 ? 'Now' : day < 0 ? `${day}d` : `+${day}d`));
    const observedData = allDays.map((day) => histMap.get(day) ?? null);
    const projectedData = allDays.map((day) => {
      const entry = projMap.get(day);
      if (entry) return entry.proj;
      if (day === 0 && forecast.current_pct !== null) return clampPct(forecast.current_pct);
      return null;
    });
    const bandLowData = allDays.map((day) => {
      const entry = projMap.get(day);
      return entry ? entry.low : null;
    });
    const bandDeltaData = allDays.map((day) => {
      const entry = projMap.get(day);
      if (!entry) return null;
      return Math.max(0, Number((entry.high - entry.low).toFixed(2)));
    });

    return {
      allDays,
      xLabels,
      observedData,
      projectedData,
      bandLowData,
      bandDeltaData,
    };
  }, [hasProjection, historicalPoints, forecast.current_pct, forecast.projection]);

  useEffect(() => {
    if (!chartSeries || !containerRef.current) {
      return undefined;
    }

    const chart = echarts.init(containerRef.current);
    const isDark = resolvedTheme === 'dark';
    const baseTheme = getBaseChartTheme(resolvedTheme, {
      reducedMotion: prefersReducedMotion(),
    });
    const observedColor = isDark ? '#E2E8F0' : '#0F172A';
    const lineColor = projectionColor(forecast.status);
    const bandColor = isDark ? 'rgba(56, 189, 248, 0.18)' : 'rgba(14, 165, 233, 0.16)';

    chart.setOption({
      ...baseTheme,
      grid: {
        ...baseTheme.grid,
        left: 44,
        right: 16,
        top: 22,
        bottom: 28,
        containLabel: false,
      },
      tooltip: {
        ...baseTheme.tooltip,
        renderMode: 'richText',
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (items.length === 0) return '';
          const first = items[0] as { dataIndex?: number; axisValue?: string };
          const idx = typeof first.dataIndex === 'number' ? first.dataIndex : 0;
          const label = first.axisValue ?? '';
          const obs = chartSeries.observedData[idx];
          const proj = chartSeries.projectedData[idx];
          const low = chartSeries.bandLowData[idx];
          const delta = chartSeries.bandDeltaData[idx];
          const lines = [`${forecast.host_id} (${forecast.metric}) @ ${label}`];
          if (obs !== null && obs !== undefined) {
            lines.push(`Observed: ${obs.toFixed(1)}%`);
          }
          if (proj !== null && proj !== undefined) {
            lines.push(`OLS Projection: ${proj.toFixed(1)}%`);
          }
          if (low !== null && low !== undefined && delta !== null && delta !== undefined) {
            lines.push(`95% CI: ${low.toFixed(1)}% - ${(low + delta).toFixed(1)}%`);
          }
          return lines.join('\n');
        },
      },
      xAxis: {
        ...baseTheme.xAxis,
        type: 'category',
        data: chartSeries.xLabels,
        boundaryGap: false,
      },
      yAxis: {
        ...baseTheme.yAxis,
        type: 'value',
        min: 0,
        max: 100,
        splitNumber: 4,
        splitLine: { lineStyle: { ...baseTheme.yAxis.splitLine.lineStyle, type: 'dashed' } },
        axisLabel: {
          ...baseTheme.yAxis.axisLabel,
          formatter: '{value}%',
        },
      },
      series: [
        {
          name: '95% CI Lower',
          type: 'line',
          stack: 'confidence-band',
          data: chartSeries.bandLowData,
          symbol: 'none',
          lineStyle: { opacity: 0 },
          areaStyle: { opacity: 0 },
          silent: true,
        },
        {
          name: '95% Confidence Band',
          type: 'line',
          stack: 'confidence-band',
          data: chartSeries.bandDeltaData,
          symbol: 'none',
          lineStyle: { opacity: 0 },
          areaStyle: { color: bandColor },
          silent: true,
        },
        {
          name: 'Observed',
          type: 'line',
          data: chartSeries.observedData,
          smooth: false,
          symbolSize: 5,
          lineStyle: { color: observedColor, width: 2 },
          itemStyle: { color: observedColor },
          connectNulls: true,
        },
        {
          name: 'OLS Projection',
          type: 'line',
          data: chartSeries.projectedData,
          smooth: false,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { color: lineColor, width: 2, type: 'dashed' },
          itemStyle: { color: lineColor },
          connectNulls: true,
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#EF4444', type: 'dotted', width: 1.5 },
            label: {
              formatter: '100% saturation',
              position: 'insideEndTop',
              color: '#EF4444',
              fontSize: 10,
            },
            data: [{ yAxis: 100 }],
          },
        },
      ],
    });

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    observer?.observe(containerRef.current);

    return () => {
      observer?.disconnect();
      chart.dispose();
    };
  }, [chartSeries, forecast.host_id, forecast.metric, forecast.status, resolvedTheme]);

  if (!chartSeries) {
    return (
      <div {...stylex.props(styles.wrapper)}>
        <div
          {...stylex.props(styles.noDataBox)}
          role="status"
          aria-label={`${forecast.host_id} ${forecast.metric} forecast`}
        >
          <span>Not enough historical data</span>
          <span>Need at least 2 telemetry samples spanning &gt; 0.01d</span>
        </div>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.wrapper)}>
      <div
        ref={containerRef}
        role="img"
        aria-label={`${forecast.host_id} ${forecast.metric} capacity forecast chart`}
        {...stylex.props(styles.chartContainer)}
      />
      <div {...stylex.props(styles.legendRow)}>
        <span>Observed (solid)</span>
        <span>OLS Projection (dashed)</span>
        <span>95% Confidence Band (shaded)</span>
        <span>100% Saturation Threshold</span>
      </div>
    </div>
  );
}
