import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  StatusPill,
  getBaseChartTheme,
  prefersReducedMotion,
} from '@zenvora/design-system';
import { useI18n, type ResolvedTheme } from '@zenvora/shell';
import type { LogHistogramBucket, LogLevel } from './logsApi';
import { logsStyles } from './logs.stylex';

export interface LogHistogramProps {
  buckets: LogHistogramBucket[];
  theme: ResolvedTheme;
  activeStart?: string | null;
  activeEnd?: string | null;
  onSelectBucket: (startIso: string, endIso: string, severity?: LogLevel) => void;
  onClearBucket?: () => void;
}

const SERIES_META: Array<{
  key: keyof Pick<LogHistogramBucket, 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'>;
  name: LogLevel;
  darkColor: string;
  lightColor: string;
}> = [
  { key: 'fatal', name: 'FATAL', darkColor: '#DC2626', lightColor: '#B91C1C' },
  { key: 'error', name: 'ERROR', darkColor: '#F87171', lightColor: '#EF4444' },
  { key: 'warn', name: 'WARN', darkColor: '#F59E0B', lightColor: '#D97706' },
  { key: 'info', name: 'INFO', darkColor: '#14B8A6', lightColor: '#0D9488' },
  { key: 'debug', name: 'DEBUG', darkColor: '#3B82F6', lightColor: '#2563EB' },
  { key: 'trace', name: 'TRACE', darkColor: '#64748B', lightColor: '#475569' },
];

const VALID_SEVERITY_NAMES = new Set<LogLevel>(['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE']);

function formatBucketLabel(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso;
  }
  const d = new Date(parsed);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function computeNextBucketIso(buckets: LogHistogramBucket[], idx: number): string {
  if (idx + 1 < buckets.length) {
    return buckets[idx + 1].bucket;
  }
  const currentMs = Date.parse(buckets[idx].bucket);
  if (!Number.isFinite(currentMs)) {
    return buckets[idx].bucket;
  }
  let stepMs = 60_000;
  if (buckets.length >= 2) {
    const prevMs = Date.parse(buckets[idx - 1].bucket);
    if (Number.isFinite(prevMs) && currentMs > prevMs) {
      stepMs = currentMs - prevMs;
    }
  }
  return new Date(currentMs + stepMs).toISOString();
}

export function LogHistogram({
  buckets,
  theme,
  activeStart,
  activeEnd,
  onSelectBucket,
  onClearBucket,
}: LogHistogramProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onSelectRef = useRef(onSelectBucket);
  const bucketsRef = useRef(buckets);

  onSelectRef.current = onSelectBucket;
  bucketsRef.current = buckets;

  const hasBuckets = buckets.length > 0;

  useEffect(() => {
    if (!hasBuckets) {
      return;
    }
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const chart = echarts.init(el);
    chartRef.current = chart;

    const handleClick = (params: { dataIndex?: number; seriesName?: string }) => {
      const idx = params.dataIndex;
      const list = bucketsRef.current;
      if (typeof idx !== 'number' || idx < 0 || idx >= list.length) {
        return;
      }
      const startIso = list[idx].bucket;
      const endIso = computeNextBucketIso(list, idx);
      const upperSeries = params.seriesName?.toUpperCase() as LogLevel | undefined;
      const sev = upperSeries && VALID_SEVERITY_NAMES.has(upperSeries) ? upperSeries : undefined;
      onSelectRef.current(startIso, endIso, sev);
    };

    chart.on('click', handleClick);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      chart.off('click', handleClick);
      chart.dispose();
      chartRef.current = null;
    };
  }, [hasBuckets]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    const isDark = theme === 'dark';
    const baseTheme = getBaseChartTheme(theme, {
      reducedMotion: prefersReducedMotion(),
    });

    chart.setOption(
      {
        ...baseTheme,
        tooltip: {
          ...baseTheme.tooltip,
          axisPointer: { type: 'shadow' },
        },
        grid: {
          ...baseTheme.grid,
          left: 36,
          right: 12,
          top: 12,
          bottom: 24,
        },
        xAxis: {
          ...baseTheme.xAxis,
          type: 'category',
          data: buckets.map((b) => formatBucketLabel(b.bucket)),
        },
        yAxis: {
          ...baseTheme.yAxis,
          type: 'value',
          minInterval: 1,
        },
        series: SERIES_META.map((meta) => ({
          name: meta.name,
          type: 'bar',
          stack: 'severity',
          itemStyle: {
            color: isDark ? meta.darkColor : meta.lightColor,
          },
          data: buckets.map((b) => b[meta.key] ?? 0),
        })),
      },
      { notMerge: true },
    );
  }, [buckets, theme]);

  if (buckets.length === 0) {
    return null;
  }

  const hasCustomBucket = Boolean(activeStart && activeEnd);

  return (
    <Card>
      <div {...stylex.props(logsStyles.histogramHeader)}>
        <h3 {...stylex.props(logsStyles.histogramTitle)}>{t('logs.histogramTitle')}</h3>
        {hasCustomBucket ? (
          <div {...stylex.props(logsStyles.actionGroup)}>
            <StatusPill
              tone="info"
              label={t('logs.histogramFilterActive', {
                range: `${formatBucketLabel(activeStart ?? '')}–${formatBucketLabel(activeEnd ?? '')}`,
              })}
            />
            {onClearBucket ? (
              <Button type="button" variant="secondary" onClick={onClearBucket}>
                {t('logs.clearBucketFilter')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div
        ref={containerRef}
        role="img"
        aria-label={t('logs.histogramTitle')}
        {...stylex.props(logsStyles.histogramCanvas)}
      />
    </Card>
  );
}
