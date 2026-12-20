import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  AutoRefreshInterval,
  GroupByMode,
  MetricChangeMarker,
  MetricPoint,
  MetricTargetOption,
  MetricThresholdLine,
  PromqlAggregation,
  PromqlMatrixSeries,
  PromqlVectorSample,
  ResultViewMode,
  StreamSource,
  StreamStatus,
  TargetFilterState,
  TimeWindow,
} from './metricsApi';

export const MAX_CHART_POINTS = 2000;

export const DEMO_LABELS: string[] = ['__name__', 'host_id', 'env', 'region', 'service'];

export const DEMO_SERIES: Record<string, string>[] = [
  {
    __name__: 'system.cpu.utilization',
    host_id: 'prod-core-01',
    env: 'production',
    region: 'us-east-1',
    service: 'checkout-api',
  },
  {
    __name__: 'system.cpu.utilization',
    host_id: 'prod-core-02',
    env: 'production',
    region: 'us-east-1',
    service: 'payments-worker',
  },
  {
    __name__: 'system.memory.utilization',
    host_id: 'prod-core-01',
    env: 'production',
    region: 'us-east-1',
    service: 'checkout-api',
  },
  {
    __name__: 'system.disk.utilization',
    host_id: 'db-replica-01',
    env: 'production',
    region: 'eu-west-1',
    service: 'clickhouse-shard-1',
  },
];

export const DEMO_TARGETS: MetricTargetOption[] = [
  {
    host_id: 'prod-core-01',
    hostname: 'prod-core-01',
    host_type: 'agent',
    group: 'production',
    tags: { env: 'production', region: 'us-east-1', service: 'checkout-api' },
  },
  {
    host_id: 'prod-core-02',
    hostname: 'prod-core-02',
    host_type: 'agent',
    group: 'production',
    tags: { env: 'production', region: 'us-east-1', service: 'payments-worker' },
  },
  {
    host_id: 'db-replica-01',
    hostname: 'db-replica-01',
    host_type: 'ssh',
    group: 'databases',
    tags: { env: 'production', region: 'eu-west-1', service: 'clickhouse-shard-1' },
  },
  {
    host_id: 'edge-gw-01',
    hostname: 'edge-gw-01',
    host_type: 'snmp',
    group: 'network',
    tags: { env: 'production', region: 'us-east-1', service: 'ingress-edge' },
  },
];

export const DEMO_THRESHOLDS: Record<string, MetricThresholdLine[]> = {
  'system.cpu.utilization': [
    {
      id: 'demo-cpu-high',
      name: 'High CPU warning (> 80%)',
      operator: '>',
      threshold: 80,
      severity: 'warning',
    },
    {
      id: 'demo-cpu-crit',
      name: 'Critical CPU (> 95%)',
      operator: '>',
      threshold: 95,
      severity: 'critical',
    },
  ],
  'system.memory.utilization': [
    {
      id: 'demo-mem-high',
      name: 'Memory pressure (> 85%)',
      operator: '>',
      threshold: 85,
      severity: 'warning',
    },
  ],
  'system.disk.utilization': [
    {
      id: 'demo-disk-high',
      name: 'Disk nearly full (> 85%)',
      operator: '>',
      threshold: 85,
      severity: 'warning',
    },
  ],
};

function demoUnitForMetric(metricName: string): string {
  if (metricName.includes('bytes_per_sec')) {
    return 'bytes/s';
  }
  if (metricName.includes('bytes')) {
    return 'bytes';
  }
  if (metricName.includes('load')) {
    return 'count';
  }
  return '%';
}

function demoWindowConfig(window: TimeWindow): { count: number; stepSec: number } {
  switch (window) {
    case '5m':
      return { count: 20, stepSec: 15 };
    case '15m':
      return { count: 16, stepSec: 60 };
    case '1h':
      return { count: 24, stepSec: 150 };
    case '6h':
      return { count: 36, stepSec: 600 };
    case '24h':
      return { count: 48, stepSec: 1800 };
    case '7d':
      return { count: 42, stepSec: 14400 };
    case '30d':
      return { count: 60, stepSec: 43200 };
    case 'custom':
    default:
      return { count: 24, stepSec: 150 };
  }
}

export function buildDemoPoints(
  metricName: string,
  hostId?: string,
  window: TimeWindow = '15m',
): MetricPoint[] {
  const unit = demoUnitForMetric(metricName);
  const host = hostId?.trim() || 'prod-core-01';
  const { count, stepSec } = demoWindowConfig(window);
  const baseTs = 1764920000000;
  const stepMs = stepSec * 1000;
  const baseVal = metricName.includes('memory') ? 64 : metricName.includes('disk') ? 51 : 43;

  return Array.from({ length: count }, (_, idx) => {
    const wave = Math.sin(idx * 0.45) * 6 + (idx % 4) * 1.1;
    const rawValue =
      unit === 'bytes/s' || unit === 'bytes'
        ? Math.round((baseVal * 2200 + wave * 180) * 10) / 10
        : Math.round((baseVal + wave) * 10) / 10;
    return {
      timestamp: new Date(baseTs + idx * stepMs).toISOString(),
      value: rawValue,
      host_id: host,
      metric_name: metricName,
      unit,
    };
  });
}

export function buildDemoMatrix(opts: {
  metric: string;
  aggregation: PromqlAggregation;
  hostId?: string;
  hosts?: string[];
  window: TimeWindow;
}): PromqlMatrixSeries[] {
  const explicitHosts = opts.hosts?.map((h) => h.trim()).filter(Boolean) ?? [];
  const hosts =
    explicitHosts.length > 0
      ? explicitHosts
      : opts.hostId?.trim()
        ? [opts.hostId.trim()]
        : ['prod-core-01', 'prod-core-02'];
  const { count, stepSec } = demoWindowConfig(opts.window);
  const baseSec = 1764920000;
  const aggOffset =
    opts.aggregation === 'p95'
      ? 14
      : opts.aggregation === 'max'
        ? 11
        : opts.aggregation === 'min'
          ? -9
          : opts.aggregation === 'sum'
            ? 38
            : 0;

  return hosts.map((host, hostIdx) => ({
    metric: {
      __name__: opts.metric,
      host_id: host,
      aggregation: opts.aggregation,
    },
    values: Array.from({ length: count }, (_, idx) => {
      const val = Math.max(
        1,
        Math.round((42 + hostIdx * 7 + aggOffset + Math.sin(idx * 0.5 + hostIdx) * 8) * 100) / 100,
      );
      return [baseSec + idx * stepSec, val.toFixed(2)] as [number, string];
    }),
  }));
}

export function buildDemoComparisonMatrix(opts: {
  metric: string;
  aggregation: PromqlAggregation;
  hostId?: string;
  hosts?: string[];
  window: TimeWindow;
}): PromqlMatrixSeries[] {
  const current = buildDemoMatrix(opts);
  return current.map((series, idx) => ({
    metric: {
      ...series.metric,
      host_id: `${series.metric.host_id ?? 'series'} (prev)`,
      comparison: 'previous',
    },
    values: series.values.map(([ts, raw]) => {
      const num = Number(raw);
      const shifted = Math.max(1, num - 4.5 + Math.cos(ts * 0.001 + idx) * 2.5);
      return [ts, shifted.toFixed(2)] as [number, string];
    }),
  }));
}

export function buildDemoVector(opts: {
  metric: string;
  aggregation: PromqlAggregation;
  hostId?: string;
  hosts?: string[];
}): PromqlVectorSample[] {
  const matrix = buildDemoMatrix({ ...opts, window: '15m' });
  return matrix.map((series) => {
    const last = series.values[series.values.length - 1] ?? [1764920900, '42.00'];
    return {
      metric: series.metric,
      value: last,
    };
  });
}

export interface MetricsState {
  metricName: string;
  aggregation: PromqlAggregation;
  groupBy: GroupByMode;
  groupTagKey: string;
  targets: TargetFilterState;
  windowRange: TimeWindow;
  customStart: string;
  customEnd: string;
  comparePrevious: boolean;
  autoRefreshSec: AutoRefreshInterval;
  streamSource: StreamSource;
  resultView: ResultViewMode;
  promqlExpr: string;
  studioOpen: boolean;
  points: MetricPoint[];
  matrixSeries: PromqlMatrixSeries[];
  comparisonSeries: PromqlMatrixSeries[];
  instantSamples: PromqlVectorSample[];
  availableTargets: MetricTargetOption[];
  thresholds: MetricThresholdLine[];
  changeMarkers: MetricChangeMarker[];
  discoveredMetrics: string[];
  labels: string[];
  seriesList: Record<string, string>[];
  loading: boolean;
  streamStatus: StreamStatus;
  error: SerializedApiError | string | null;
  lastFetchedAt: number | null;
}

const initialState: MetricsState = {
  metricName: 'system.cpu.utilization',
  aggregation: 'none',
  groupBy: 'none',
  groupTagKey: 'env',
  targets: { hosts: [], groups: [], tags: [] },
  windowRange: '15m',
  customStart: '',
  customEnd: '',
  comparePrevious: false,
  autoRefreshSec: 0,
  streamSource: 'gateway',
  resultView: 'range',
  promqlExpr: 'system.cpu.utilization',
  studioOpen: false,
  points: [],
  matrixSeries: [],
  comparisonSeries: [],
  instantSamples: [],
  availableTargets: [],
  thresholds: [],
  changeMarkers: [],
  discoveredMetrics: [],
  labels: [],
  seriesList: [],
  loading: true,
  streamStatus: 'connecting',
  error: null,
  lastFetchedAt: null,
};

export const metricsSlice = createSlice({
  name: 'metrics',
  initialState,
  reducers: {
    setMetricName(state, action: PayloadAction<string>) {
      state.metricName = action.payload;
    },
    setAggregation(state, action: PayloadAction<PromqlAggregation>) {
      state.aggregation = action.payload;
    },
    setGroupBy(state, action: PayloadAction<GroupByMode>) {
      state.groupBy = action.payload;
    },
    setGroupTagKey(state, action: PayloadAction<string>) {
      state.groupTagKey = action.payload;
    },
    setTargets(state, action: PayloadAction<TargetFilterState>) {
      state.targets = action.payload;
    },
    setWindowRange(state, action: PayloadAction<TimeWindow>) {
      state.windowRange = action.payload;
    },
    setCustomRange(state, action: PayloadAction<{ start: string; end: string }>) {
      state.customStart = action.payload.start;
      state.customEnd = action.payload.end;
    },
    setComparePrevious(state, action: PayloadAction<boolean>) {
      state.comparePrevious = action.payload;
    },
    setAutoRefreshSec(state, action: PayloadAction<AutoRefreshInterval>) {
      state.autoRefreshSec = action.payload;
    },
    setStreamSource(state, action: PayloadAction<StreamSource>) {
      state.streamSource = action.payload;
    },
    setResultView(state, action: PayloadAction<ResultViewMode>) {
      state.resultView = action.payload;
    },
    setPromqlExpr(state, action: PayloadAction<string>) {
      state.promqlExpr = action.payload;
    },
    setStudioOpen(state, action: PayloadAction<boolean>) {
      state.studioOpen = action.payload;
    },
    setLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setBackfill(state, action: PayloadAction<MetricPoint[]>) {
      const data = action.payload;
      state.points =
        data.length > MAX_CHART_POINTS ? data.slice(data.length - MAX_CHART_POINTS) : data;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setMatrixSeries(state, action: PayloadAction<PromqlMatrixSeries[]>) {
      state.matrixSeries = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setComparisonSeries(state, action: PayloadAction<PromqlMatrixSeries[]>) {
      state.comparisonSeries = action.payload;
    },
    setInstantSamples(state, action: PayloadAction<PromqlVectorSample[]>) {
      state.instantSamples = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setAvailableTargets(state, action: PayloadAction<MetricTargetOption[]>) {
      state.availableTargets = action.payload;
    },
    setThresholds(state, action: PayloadAction<MetricThresholdLine[]>) {
      state.thresholds = action.payload;
    },
    setChangeMarkers(state, action: PayloadAction<MetricChangeMarker[]>) {
      state.changeMarkers = action.payload;
    },
    setDiscoveredMetrics(state, action: PayloadAction<string[]>) {
      state.discoveredMetrics = action.payload;
    },
    setLabels(state, action: PayloadAction<string[]>) {
      state.labels = action.payload;
    },
    setSeriesList(state, action: PayloadAction<Record<string, string>[]>) {
      state.seriesList = action.payload;
    },
    appendSample(state, action: PayloadAction<MetricPoint>) {
      state.points.push(action.payload);
      if (state.points.length > MAX_CHART_POINTS) {
        state.points.splice(0, state.points.length - MAX_CHART_POINTS);
      }
      state.lastFetchedAt = Date.now();
    },
    setStreamStatus(state, action: PayloadAction<StreamStatus>) {
      state.streamStatus = action.payload;
    },
    setQueryError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      if (action.payload !== null) {
        state.loading = false;
      }
    },
    resetPromqlData(state) {
      state.points = [];
      state.matrixSeries = [];
      state.comparisonSeries = [];
      state.instantSamples = [];
      state.labels = [];
      state.seriesList = [];
      state.error = null;
      state.lastFetchedAt = null;
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof metricsSlice> {}
}

export const injectedMetricsReducer = metricsSlice.injectInto(rootReducer);
export const {
  setMetricName,
  setAggregation,
  setGroupBy,
  setGroupTagKey,
  setTargets,
  setWindowRange,
  setCustomRange,
  setComparePrevious,
  setAutoRefreshSec,
  setStreamSource,
  setResultView,
  setPromqlExpr,
  setStudioOpen,
  setLoading,
  setBackfill,
  setMatrixSeries,
  setComparisonSeries,
  setInstantSamples,
  setAvailableTargets,
  setThresholds,
  setChangeMarkers,
  setDiscoveredMetrics,
  setLabels,
  setSeriesList,
  appendSample,
  setStreamStatus,
  setQueryError,
  resetPromqlData,
} = metricsSlice.actions;
