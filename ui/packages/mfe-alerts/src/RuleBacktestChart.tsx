import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import { getBaseChartTheme, prefersReducedMotion } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { resolveTheme, useAppSelector } from '@zenvora/shell';
import { formatMetricValue } from '@zenvora/mfe-metrics';
import type {
  AlertOperator,
  RulePreviewPoint,
  RulePreviewResponse,
} from './alertsApi';

const styles = stylex.create({
  wrapper: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceMd,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceMd,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  banner: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceSm,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceSm,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
  },
  bannerWarn: {
    borderColor: tokens.statusWarn,
    backgroundColor: tokens.statusWarnSoft,
    color: tokens.statusWarn,
  },
  bannerOk: {
    borderColor: tokens.statusOk,
    backgroundColor: tokens.statusOkSoft,
    color: tokens.statusOk,
  },
  bannerMuted: {
    color: tokens.textMuted,
    fontWeight: 500,
  },
  chartBox: {
    width: '100%',
    height: '220px',
  },
});

export interface RuleBacktestChartProps {
  preview: RulePreviewResponse | null;
  loading: boolean;
  threshold: number;
  metricLabel: string;
  unit: string;
}

function matchesThreshold(
  value: number,
  operator: AlertOperator,
  threshold: number,
): boolean {
  switch (operator) {
    case '>':
      return value > threshold;
    case '>=':
      return value >= threshold;
    case '<':
      return value < threshold;
    case '<=':
      return value <= threshold;
    case '==':
      return value === threshold;
    default:
      return value > threshold;
  }
}

export function buildDemoPreview(
  threshold: number,
  operator: AlertOperator,
): RulePreviewResponse {
  const safeThreshold = Number.isFinite(threshold) ? threshold : 85;
  const totalPoints = 84; // 7 days at 2-hour intervals
  const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const twoHoursMs = 2 * 60 * 60 * 1000;
  const points: RulePreviewPoint[] = [];

  const amplitude = Math.max(Math.abs(safeThreshold) * 0.25, 10);
  const baseline =
    operator === '<' || operator === '<='
      ? safeThreshold + amplitude * 0.45
      : safeThreshold - amplitude * 0.35;

  let wouldFireCount = 0;
  for (let i = 0; i < totalPoints; i += 1) {
    const ts = new Date(nowMs - (totalPoints - 1 - i) * twoHoursMs).toISOString();
    const wave =
      Math.sin(i * 0.45) * amplitude * 0.7 +
      Math.cos(i * 0.19) * amplitude * 0.35;
    const rawValue = Math.max(0, Number((baseline + wave).toFixed(2)));
    points.push({ timestamp: ts, value: rawValue });
    if (matchesThreshold(rawValue, operator, safeThreshold)) {
      wouldFireCount += 1;
    }
  }

  return {
    points,
    would_fire_count: wouldFireCount,
    metric_found: true,
    data_points: points.length,
  };
}

export function RuleBacktestChart({
  preview,
  loading,
  threshold,
  metricLabel,
  unit,
}: RuleBacktestChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const hasData = Boolean(preview && preview.data_points > 0 && preview.points.length > 0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasData || !preview) {
      if (chartRef.current) {
        chartRef.current.dispose();
        chartRef.current = null;
      }
      return;
    }

    let chart: echarts.ECharts | null = null;
    try {
      chart = echarts.init(el);
    } catch {
      return;
    }
    chartRef.current = chart;

    const seriesData: [string, number][] = preview.points.map((pt) => [
      pt.timestamp,
      pt.value,
    ]);

    const baseTheme = getBaseChartTheme(resolvedTheme, {
      reducedMotion: prefersReducedMotion(),
    });
    const primaryColor = baseTheme.color[0];

    chart.setOption({
      ...baseTheme,
      grid: {
        ...baseTheme.grid,
        top: 24,
        right: 24,
        bottom: 28,
        left: 52,
      },
      tooltip: {
        ...baseTheme.tooltip,
      },
      xAxis: {
        ...baseTheme.xAxis,
        type: 'time',
      },
      yAxis: {
        ...baseTheme.yAxis,
        type: 'value',
        name: unit || undefined,
        axisLabel: {
          ...baseTheme.yAxis.axisLabel,
          formatter: (val: number) => formatMetricValue(val, unit),
        },
      },
      series: [
        {
          name: metricLabel,
          type: 'line',
          smooth: true,
          showSymbol: false,
          data: seriesData,
          lineStyle: { color: primaryColor, width: 2 },
          itemStyle: { color: primaryColor },
          markLine: Number.isFinite(threshold)
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: {
                  color: '#F59E0B',
                  type: 'dashed',
                  width: 2,
                },
                label: {
                  formatter: `Threshold: ${formatMetricValue(threshold, unit)}`,
                  color: '#F59E0B',
                  fontSize: 12,
                },
                data: [{ yAxis: threshold }],
              }
            : undefined,
        },
      ],
    });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        chart?.resize();
      });
      observer.observe(el);
    }

    return () => {
      observer?.disconnect();
      chart?.dispose();
      chartRef.current = null;
    };
  }, [hasData, metricLabel, preview, resolvedTheme, threshold, unit]);

  if (loading) {
    return (
      <div {...stylex.props(styles.wrapper)} data-testid="rule-backtest-chart">
        <div {...stylex.props(styles.banner, styles.bannerMuted)}>
          Running 7-day backtest preview...
        </div>
      </div>
    );
  }

  if (!preview) {
    return (
      <div {...stylex.props(styles.wrapper)} data-testid="rule-backtest-chart">
        <div {...stylex.props(styles.banner, styles.bannerMuted)}>
          Click &ldquo;Preview 7-day impact&rdquo; to see how often this rule would have fired.
        </div>
      </div>
    );
  }

  if (!hasData) {
    return (
      <div {...stylex.props(styles.wrapper)} data-testid="rule-backtest-chart">
        <div {...stylex.props(styles.banner, styles.bannerWarn)}>
          No data found for this metric in the last 7 days — check agent reporting or metric name
        </div>
      </div>
    );
  }

  const bannerTone =
    preview.would_fire_count > 0 ? styles.bannerWarn : styles.bannerOk;

  return (
    <div {...stylex.props(styles.wrapper)} data-testid="rule-backtest-chart">
      <div
        {...stylex.props(styles.banner, bannerTone)}
        data-testid="backtest-would-fire-banner"
      >
        <span>
          This rule would have fired {preview.would_fire_count} times in the last 7 days
        </span>
      </div>
      <div ref={containerRef} {...stylex.props(styles.chartBox)} />
    </div>
  );
}
