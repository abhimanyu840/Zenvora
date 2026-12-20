import { useMemo } from 'react';
import * as stylex from '@stylexjs/stylex';
import { DataTable, paginateArray, type ColumnDef } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import type { MetricPoint, PromqlMatrixSeries, PromqlVectorSample } from './metricsApi';
import { formatMetricValue } from './metricCatalog';

export interface MetricsTableRow {
  id: string;
  seriesLabel: string;
  hostId: string;
  latest: number;
  min: number;
  max: number;
  avg: number;
  sampleCount: number;
}

export interface MetricsTableProps {
  points: MetricPoint[];
  matrixSeries?: PromqlMatrixSeries[];
  instantSamples?: PromqlVectorSample[];
  metricName: string;
  unit: string;
  height?: number;
}

const tableStyles = stylex.create({
  monoCell: {
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '12px',
    color: tokens.textPrimary,
  },
  seriesCell: {
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '12px',
    color: tokens.textPrimary,
    fontWeight: 500,
  },
});

function formatSeriesLabel(metric: Record<string, string>, fallback: string): string {
  const name = metric.__name__ ?? fallback;
  const labels = Object.entries(metric)
    .filter(([k]) => k !== '__name__')
    .map(([k, v]) => `${k}="${v}"`);
  return labels.length > 0 ? `${name}{${labels.join(',')}}` : name;
}

function summarizeNumbers(nums: number[]): {
  latest: number;
  min: number;
  max: number;
  avg: number;
  sampleCount: number;
} {
  if (nums.length === 0) {
    return { latest: Number.NaN, min: Number.NaN, max: Number.NaN, avg: Number.NaN, sampleCount: 0 };
  }
  let min = nums[0];
  let max = nums[0];
  let sum = 0;
  for (const n of nums) {
    if (n < min) min = n;
    if (n > max) max = n;
    sum += n;
  }
  return {
    latest: nums[nums.length - 1],
    min,
    max,
    avg: sum / nums.length,
    sampleCount: nums.length,
  };
}

export function buildMetricsTableRows(opts: {
  points: MetricPoint[];
  matrixSeries: PromqlMatrixSeries[];
  instantSamples: PromqlVectorSample[];
  metricName: string;
}): MetricsTableRow[] {
  const { points, matrixSeries, instantSamples, metricName } = opts;

  if (matrixSeries.length > 0) {
    return matrixSeries.map((series, idx) => {
      const nums = series.values
        .map(([, valStr]) => Number(valStr))
        .filter((v) => Number.isFinite(v));
      const stats = summarizeNumbers(nums);
      const seriesLabel = formatSeriesLabel(series.metric, metricName);
      const hostId = series.metric.host_id || series.metric.instance || 'all';
      return {
        id: `${seriesLabel}-${idx}`,
        seriesLabel,
        hostId,
        ...stats,
      };
    });
  }

  if (points.length > 0) {
    const byHost = new Map<string, number[]>();
    for (const pt of points) {
      const key = pt.host_id || 'unknown';
      const list = byHost.get(key);
      if (list) {
        list.push(pt.value);
      } else {
        byHost.set(key, [pt.value]);
      }
    }
    const rows: MetricsTableRow[] = [];
    for (const [hostId, values] of byHost.entries()) {
      const nums = values.filter((v) => Number.isFinite(v));
      const stats = summarizeNumbers(nums);
      rows.push({
        id: hostId,
        seriesLabel: hostId,
        hostId,
        ...stats,
      });
    }
    return rows;
  }

  if (instantSamples.length > 0) {
    return instantSamples.map((sample, idx) => {
      const val = Number(sample.value[1]);
      const safeVal = Number.isFinite(val) ? val : Number.NaN;
      const seriesLabel = formatSeriesLabel(sample.metric, metricName);
      const hostId = sample.metric.host_id || sample.metric.instance || 'all';
      return {
        id: `${seriesLabel}-${idx}`,
        seriesLabel,
        hostId,
        latest: safeVal,
        min: safeVal,
        max: safeVal,
        avg: safeVal,
        sampleCount: Number.isFinite(safeVal) ? 1 : 0,
      };
    });
  }

  return [];
}

export function MetricsTable({
  points,
  matrixSeries = [],
  instantSamples = [],
  metricName,
  unit,
  height = 380,
}: MetricsTableProps) {
  const rows = useMemo(
    () =>
      buildMetricsTableRows({
        points,
        matrixSeries,
        instantSamples,
        metricName,
      }),
    [points, matrixSeries, instantSamples, metricName],
  );

  const columns = useMemo<ColumnDef<MetricsTableRow, unknown>[]>(
    () => [
      {
        accessorKey: 'seriesLabel',
        header: 'Series / Host',
        enableSorting: true,
        cell: ({ row }) => (
          <span {...stylex.props(tableStyles.seriesCell)}>{row.original.seriesLabel}</span>
        ),
      },
      {
        accessorKey: 'latest',
        header: 'Latest',
        enableSorting: true,
        cell: ({ row }) => (
          <span {...stylex.props(tableStyles.monoCell)}>
            {formatMetricValue(row.original.latest, unit)}
          </span>
        ),
      },
      {
        accessorKey: 'min',
        header: 'Min',
        enableSorting: true,
        cell: ({ row }) => (
          <span {...stylex.props(tableStyles.monoCell)}>
            {formatMetricValue(row.original.min, unit)}
          </span>
        ),
      },
      {
        accessorKey: 'max',
        header: 'Max',
        enableSorting: true,
        cell: ({ row }) => (
          <span {...stylex.props(tableStyles.monoCell)}>
            {formatMetricValue(row.original.max, unit)}
          </span>
        ),
      },
      {
        accessorKey: 'avg',
        header: 'Avg',
        enableSorting: true,
        cell: ({ row }) => (
          <span {...stylex.props(tableStyles.monoCell)}>
            {formatMetricValue(row.original.avg, unit)}
          </span>
        ),
      },
    ],
    [unit],
  );

  return (
    <DataTable
      label="Metrics Table"
      columns={columns}
      getRowId={(row) => row.id}
      queryKey={['metrics-table', metricName, rows.length, rows[0]?.latest ?? 0]}
      fetchPage={(page) => Promise.resolve(paginateArray(rows, page, 25))}
      initialPage={paginateArray(rows, 0, 25)}
      height={height}
      initialSkeletonRows={8}
      emptyMessage="No metric samples available for the selected range."
    />
  );
}
