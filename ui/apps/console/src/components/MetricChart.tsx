import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { MetricPoint } from '../api/metrics';

export interface MetricChartProps {
  points: MetricPoint[];
  metricName: string;
  unit: string;
}

export default function MetricChart({ points, metricName, unit }: MetricChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    if (!chartRef.current) {
      chartRef.current = echarts.init(el);
    }
    const chart = chartRef.current;

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }

    const isPercent = unit === '%';
    const seriesData = points.map((p) => [p.timestamp, p.value] as [string, number]);

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#0f172a',
        borderColor: '#334155',
        textStyle: { color: '#f8fafc', fontSize: 12 },
      },
      grid: {
        left: 52,
        right: 24,
        top: 28,
        bottom: 36,
      },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#475569' } },
        axisLabel: { color: '#94a3b8' },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        name: unit || undefined,
        min: isPercent ? 0 : undefined,
        max: isPercent ? 100 : undefined,
        axisLine: { lineStyle: { color: '#475569' } },
        axisLabel: { color: '#94a3b8' },
        splitLine: { lineStyle: { color: '#1e293b' } },
      },
      series: [
        {
          name: metricName,
          type: 'line',
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 2, color: '#38bdf8' },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(56, 189, 248, 0.28)' },
              { offset: 1, color: 'rgba(56, 189, 248, 0.02)' },
            ]),
          },
          data: seriesData,
        },
      ],
    });
  }, [points, metricName, unit]);

  return (
    <div
      ref={containerRef}
      data-testid="metric-chart"
      style={{ width: '100%', height: '380px' }}
    />
  );
}
