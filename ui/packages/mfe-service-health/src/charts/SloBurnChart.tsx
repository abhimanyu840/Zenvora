import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import { getBaseChartTheme, prefersReducedMotion } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { resolveTheme, useAppSelector } from '@zenvora/shell';
import type { BudgetStatus } from '../serviceHealthApi';

export interface SloBurnChartProps {
  sloName: string;
  observedPct: number | null;
  errorBudgetRemainingPct: number | null;
  burnRate: number | null;
  status: BudgetStatus;
}

const styles = stylex.create({
  wrapper: {
    width: '100%',
    minHeight: '64px',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  chartContainer: {
    width: '100%',
    height: '56px',
  },
  noDataBox: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: '44px',
    paddingInline: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgCanvas,
    color: tokens.textMuted,
    fontSize: '12px',
    fontFamily: tokens.fontSans,
  },
  metaRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: '11px',
    fontFamily: tokens.fontMono,
    color: tokens.textSecondary,
  },
});

function statusColor(status: BudgetStatus, burnRate: number | null): string {
  if (status === 'breached' || (burnRate !== null && burnRate >= 6)) {
    return '#F87171';
  }
  if (status === 'warning' || (burnRate !== null && burnRate > 2)) {
    return '#F59E0B';
  }
  return '#10B981';
}

function burnRateLabel(burnRate: number | null): string {
  if (burnRate === null || !Number.isFinite(burnRate)) {
    return 'Burn: No data';
  }
  if (burnRate >= 6) {
    return `Burn: ${burnRate.toFixed(2)}x (fast burn >=6x)`;
  }
  if (burnRate > 2) {
    return `Burn: ${burnRate.toFixed(2)}x (warning >2x)`;
  }
  return `Burn: ${burnRate.toFixed(2)}x (sustainable <=1x)`;
}

export function SloBurnChart({
  sloName,
  observedPct,
  errorBudgetRemainingPct,
  burnRate,
  status,
}: SloBurnChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const themeMode = useAppSelector((state) => state.uiShell.themeMode);
  const systemTheme = useAppSelector((state) => state.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const hasData = observedPct !== null && errorBudgetRemainingPct !== null;
  const clampedRemaining = hasData
    ? Math.max(0, Math.min(100, errorBudgetRemainingPct))
    : 0;

  useEffect(() => {
    if (!hasData || !containerRef.current) {
      return undefined;
    }

    const chart = echarts.init(containerRef.current);
    const isDark = resolvedTheme === 'dark';
    const baseTheme = getBaseChartTheme(resolvedTheme, {
      reducedMotion: prefersReducedMotion(),
    });
    const trackColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)';
    const barColor = statusColor(status, burnRate);

    chart.setOption({
      ...baseTheme,
      grid: {
        ...baseTheme.grid,
        left: 4,
        right: 4,
        top: 8,
        bottom: 18,
        containLabel: false,
      },
      tooltip: {
        ...baseTheme.tooltip,
        trigger: 'item',
        renderMode: 'richText',
        formatter: () =>
          `${sloName}\nBudget remaining: ${clampedRemaining.toFixed(1)}%\n${burnRateLabel(burnRate)}`,
      },
      xAxis: {
        ...baseTheme.xAxis,
        type: 'value',
        min: 0,
        max: 100,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: {
          lineStyle: {
            color: trackColor,
            type: 'dashed',
          },
        },
        axisLabel: {
          ...baseTheme.xAxis.axisLabel,
          formatter: '{value}%',
        },
      },
      yAxis: {
        ...baseTheme.yAxis,
        type: 'category',
        data: ['Budget'],
        show: false,
      },
      series: [
        {
          type: 'bar',
          data: [clampedRemaining],
          barWidth: 12,
          showBackground: true,
          backgroundStyle: {
            color: trackColor,
            borderRadius: 6,
          },
          itemStyle: {
            color: barColor,
            borderRadius: 6,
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
  }, [hasData, clampedRemaining, status, burnRate, sloName, resolvedTheme]);

  if (!hasData) {
    return (
      <div {...stylex.props(styles.wrapper)}>
        <div {...stylex.props(styles.noDataBox)} role="status" aria-label={`${sloName} error budget`}>
          <span>No data yet</span>
          <span>Awaiting telemetry buckets</span>
        </div>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.wrapper)}>
      <div
        ref={containerRef}
        role="img"
        aria-label={`${sloName} error budget remaining ${clampedRemaining.toFixed(1)}%`}
        {...stylex.props(styles.chartContainer)}
      />
      <div {...stylex.props(styles.metaRow)}>
        <span>Remaining: {clampedRemaining.toFixed(1)}%</span>
        <span>{burnRateLabel(burnRate)}</span>
      </div>
    </div>
  );
}
