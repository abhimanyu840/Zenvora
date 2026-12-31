import { ApiError, apiFetch, classifyHttpStatus, getApiTenantId } from '@zenvora/shell';

export type WidgetType =
  | 'chart'
  | 'table'
  | 'number'
  | 'health_list'
  | 'problem_list'
  | 'text'
  | 'gauge'
  | 'bar_gauge'
  | 'alerts_list'
  | 'logs_panel'
  | 'slo_panel'
  | 'heatmap'
  | 'status_grid';

export type CompareOffset = '1h' | '1d' | '7d';

export type AnnotationSource = 'problems' | 'alerts' | 'changes';

export type SeriesAxis = 'left' | 'right';

export type SeriesOverrideStyle = ChartStyle | 'dashed';

export type SeriesOverrideScale = 'linear' | 'log';

export interface SeriesOverrideConfig {
  seriesKey?: string;
  queryId?: string;
  query_id?: string;
  axis?: SeriesAxis;
  style?: SeriesOverrideStyle;
  unit?: string;
  label?: string;
  color?: string;
  scale?: SeriesOverrideScale;
}

export interface WidgetCompareConfig {
  enabled: boolean;
  offset: CompareOffset;
}

export interface WidgetAnnotationEvent {
  id: string;
  kind: AnnotationSource;
  timestamp: string;
  title: string;
  detail?: string;
  severity?: string;
  href?: string;
}

export type DashboardTimeRange = '15m' | '1h' | '6h' | '24h' | '7d';

export type DashboardVisibility = 'private' | 'team' | 'workspace';

export type ChartStyle = 'line' | 'area' | 'bar' | 'stacked' | 'top_n';

export type WidgetTopNBy = 'max' | 'avg' | 'last';

export interface WidgetQueryConfig {
  id: string;
  metricName: string;
  func?: 'rate' | 'avg_over_time';
  rangeWindow?: string;
  aggregation?: 'sum' | 'avg' | 'min' | 'max' | 'quantile';
  quantile?: number;
  splitBy?: 'host_id';
  label?: string;
  disabled?: boolean;
}

export interface WidgetTopNConfig {
  n: number;
  by: WidgetTopNBy;
}

export interface WidgetThresholdConfig {
  value: number;
  label?: string;
  severity?: 'warn' | 'crit' | 'info';
}

export type KpiKey =
  | 'active_hosts'
  | 'online_hosts'
  | 'open_incidents'
  | 'firing_rules'
  | 'metrics_per_sec'
  | 'metric_latest';

export interface DashboardTeamOption {
  id: string;
  name: string;
}

export interface DashboardVariables {
  host?: string;
  group?: string;
  [key: string]: string | undefined;
}

export interface DashboardWidgetConfig {
  metricName?: string;
  aggregation?: 'avg' | 'max' | 'min' | 'sum';
  chartStyle?: ChartStyle;
  unit?: string;
  dataSource?: 'hosts' | 'problems' | 'metrics';
  kpiKey?: KpiKey;
  hostTypeFilter?: string;
  severityFilter?: string;
  markdown?: string;
  limit?: number;
  queries?: WidgetQueryConfig[];
  splitBy?: 'host_id';
  topN?: WidgetTopNConfig;
  thresholds?: WidgetThresholdConfig[];
  seriesOverrides?: SeriesOverrideConfig[];
  compare?: WidgetCompareConfig;
  compareOffset?: CompareOffset;
  includeBand?: boolean;
  annotations?: AnnotationSource[];
  gaugeMin?: number;
  gaugeMax?: number;
  logSearch?: string;
  logSeverity?: string;
  serviceId?: string;
  statusGridMetric?: 'cpu' | 'mem' | 'disk' | 'status';
  heatmapMetric?: string;
  formula?: string;
}

export interface DashboardWidget {
  id: string;
  type: WidgetType;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  config: DashboardWidgetConfig;
  configError?: string;
}

export interface DashboardRecord {
  id: string;
  tenant_id?: string;
  name: string;
  description: string;
  visibility: DashboardVisibility;
  team_id: string | null;
  owner_id?: string;
  owner_label?: string;
  time_range: DashboardTimeRange;
  variables: DashboardVariables;
  widgets: DashboardWidget[];
  current_version: number;
  template_key?: string | null;
  can_edit?: boolean;
  created_at: string;
  updated_at: string;
}

export type ZnvOrigin = 'builtin' | 'imported';
export type ZnvSignatureStatus = 'verified' | 'unsigned' | 'invalid';
export type ZnvConflictMode = 'copy' | 'replace' | 'cancel';

export interface ZnvPortableChange {
  widget_id: string;
  field: string;
  from: string;
  to: string;
}

export interface ZnvExportResult {
  content: string;
  filename: string;
  portableChanges: ZnvPortableChange[];
}

export interface ZnvImportPreviewResponse {
  valid: boolean;
  id: string;
  title: string;
  version: string;
  min_app_version: string;
  origin: ZnvOrigin;
  signature_status: ZnvSignatureStatus;
  warnings: string[];
  missing_metrics: string[];
  widget_count: number;
  conflict: {
    exists: boolean;
    dashboard_id: string | null;
    name: string | null;
    can_replace: boolean;
  };
}

export interface ZnvImportResult {
  dashboard: DashboardRecord;
  origin: ZnvOrigin;
  signature_status: ZnvSignatureStatus;
  conflict_mode: ZnvConflictMode;
}

export interface ZnvInstantiateResult {
  dashboard: DashboardRecord;
  origin: ZnvOrigin;
  signature_status: ZnvSignatureStatus;
}

export interface DashboardTemplate {
  key: string;
  name: string;
  description: string;
  category: string;
  time_range: DashboardTimeRange;
  variables: DashboardVariables;
  widgets: DashboardWidget[];
  origin?: ZnvOrigin;
  signature_status?: ZnvSignatureStatus;
  requires?: {
    metrics: string[];
    sources: string[];
  };
}

export interface DashboardVersion {
  id?: string;
  dashboard_id?: string;
  version_number: number;
  change_summary: string;
  created_by?: string;
  created_by_label: string;
  created_at: string;
  time_range: DashboardTimeRange;
  variables: DashboardVariables;
  widgets: DashboardWidget[];
}

export interface KioskTokenSummary {
  id: string;
  dashboard_id: string;
  name: string;
  token_prefix: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface KioskTokenCreated extends KioskTokenSummary {
  token: string;
  kiosk_url: string;
}

export interface DashboardHostItem {
  host_id: string;
  hostname: string;
  status: string;
  host_type: string;
  group: string;
  os?: string;
  cpu_pct?: number | null;
  mem_pct?: number | null;
  disk_pct?: number | null;
  last_seen?: string | null;
}

export interface DashboardIncidentItem {
  id: string;
  title: string;
  severity: string;
  status: string;
  host_id?: string | null;
  group?: string | null;
  service?: string | null;
  created_at?: string | null;
}

export interface DashboardOverviewSummary {
  active_hosts: number | null;
  online_hosts: number | null;
  open_incidents: number | null;
  firing_rules: number | null;
  metrics_per_sec: number | null;
}

export interface DashboardMetricPoint {
  timestamp: string;
  value: number;
  host_id?: string;
  group?: string;
}

export interface DashboardLiveData {
  hosts: DashboardHostItem[];
  incidents: DashboardIncidentItem[];
  overview: DashboardOverviewSummary;
  seriesByMetric: Record<string, DashboardMetricPoint[]>;
  fetchedAt: string | null;
  partialErrors?: string[];
  widgetResults?: Record<string, DashboardWidgetQueryResult>;
  rateHint?: string | null;
  annotations?: WidgetAnnotationEvent[];
}

export const MAX_WIDGETS_PER_DASHBOARD = 24;
export const MAX_QUERIES_PER_WIDGET = 4;
export const MAX_SERIES_PER_CHART = 20;
export const MAX_RATE_WINDOW_SECONDS = 6 * 3600;

export type WidgetQueryStatus =
  | 'ok'
  | 'empty'
  | 'partial'
  | 'error'
  | 'limit_exceeded'
  | 'disabled';

export interface DashboardQueryMatcher {
  label: string;
  op: '=' | '!=' | '=~' | '!~';
  value: string;
}

export interface DashboardStructuredQuery {
  id?: string;
  metric_name: string;
  func?: 'rate' | 'avg_over_time' | null;
  range_window?: string | null;
  aggregation?: 'sum' | 'avg' | 'min' | 'max' | 'quantile' | null;
  quantile?: number | null;
  by_labels?: string[];
  matchers?: DashboardQueryMatcher[];
  disabled?: boolean;
  raw_query?: string | null;
  time_shift?: CompareOffset | null;
  include_band?: boolean;
  formula?: string | null;
}

export interface DashboardWidgetQuerySpec {
  widget_id: string;
  queries: DashboardStructuredQuery[];
  top_n?: number | null;
}

export interface DashboardBatchQueryRequest {
  widgets: DashboardWidgetQuerySpec[];
  start?: string;
  end?: string;
  step?: string;
  variables?: Record<string, string>;
}

export interface DashboardSeriesResult {
  query_id: string;
  metric: Record<string, string>;
  values: Array<[number, string]>;
  compare_offset?: CompareOffset | null;
  band_role?: 'min' | 'max' | null;
}

export interface DashboardWidgetQueryResult {
  widget_id: string;
  status: WidgetQueryStatus;
  series: DashboardSeriesResult[];
  total_series: number;
  truncated_series: boolean;
  errors: string[];
  hint?: string | null;
  cache_hits?: number;
  deduped_queries?: number;
}

export interface DashboardBatchQueryResponse {
  status: 'ok' | 'partial' | 'empty';
  results: DashboardWidgetQueryResult[];
  stats: {
    requested_queries: number;
    unique_queries: number;
    executed_queries: number;
    cache_hits: number;
    deduped_queries: number;
  };
}

/**
 * Escape a PromQL matcher value (backslashes, double quotes, newlines).
 */
export function escapePromqlMatcherValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

export interface KioskSnapshotResponse {
  dashboard: DashboardRecord;
  live_data: DashboardLiveData;
  fetched_at: string;
  expires_at?: string | null;
}

export type ReportType = 'weekly_health' | 'sla_slo' | 'top_problems' | 'capacity';
export type ReportFormat = 'pdf' | 'csv';
export type ReportCadence = 'daily' | 'weekly' | 'monthly';

export interface ScheduledReportRecord {
  id: string;
  name: string;
  report_type: ReportType;
  format: ReportFormat;
  cadence: ReportCadence;
  recipients: string[];
  enabled: boolean;
  dashboard_id?: string | null;
  last_run_at: string | null;
  next_run_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReportRunRecord {
  id: string;
  report_id: string;
  status: 'completed' | 'failed' | 'running';
  format: ReportFormat;
  filename: string;
  byte_size: number;
  row_count?: number | null;
  summary?: string | null;
  created_at: string;
  completed_at?: string | null;
  error?: string | null;
}

export interface CreateDashboardPayload {
  name: string;
  description?: string;
  visibility?: DashboardVisibility;
  team_id?: string | null;
  time_range?: DashboardTimeRange;
  variables?: DashboardVariables;
  widgets?: DashboardWidget[];
  template_key?: string | null;
}

export interface UpdateDashboardPayload {
  name?: string;
  description?: string;
  visibility?: DashboardVisibility;
  team_id?: string | null;
  time_range?: DashboardTimeRange;
  variables?: DashboardVariables;
  widgets?: DashboardWidget[];
  change_summary?: string;
  template_version?: string | null;
}

export interface CreateScheduledReportPayload {
  name: string;
  report_type: ReportType;
  format: ReportFormat;
  cadence: ReportCadence;
  recipients: string[];
  enabled?: boolean;
  dashboard_id?: string | null;
}

export interface UpdateScheduledReportPayload {
  name?: string;
  report_type?: ReportType;
  format?: ReportFormat;
  cadence?: ReportCadence;
  recipients?: string[];
  enabled?: boolean;
  dashboard_id?: string | null;
}

export interface CreateKioskTokenPayload {
  name: string;
  ttl_days?: number;
}

export interface DownloadedReportArtifact {
  blob: Blob;
  filename: string;
  contentType: string;
}

const VALID_WIDGET_TYPES: ReadonlySet<WidgetType> = new Set([
  'chart',
  'table',
  'number',
  'health_list',
  'problem_list',
  'text',
  'gauge',
  'bar_gauge',
  'alerts_list',
  'logs_panel',
  'slo_panel',
  'heatmap',
  'status_grid',
]);

const VALID_COMPARE_OFFSETS: ReadonlySet<CompareOffset> = new Set(['1h', '1d', '7d']);
const VALID_ANNOTATION_SOURCES: ReadonlySet<AnnotationSource> = new Set([
  'problems',
  'alerts',
  'changes',
]);
const VALID_SERIES_OVERRIDE_STYLES: ReadonlySet<SeriesOverrideStyle> = new Set([
  'line',
  'area',
  'bar',
  'stacked',
  'top_n',
  'dashed',
]);

export function normalizeSeriesOverride(raw: unknown): SeriesOverrideConfig | null {
  const obj = asRecord(raw);
  const seriesKey = asString(obj.seriesKey ?? obj.series_key, '').trim();
  const queryId = asString(obj.queryId ?? obj.query_id, '').trim();
  const axis = obj.axis === 'left' || obj.axis === 'right' ? obj.axis : undefined;
  const rawStyle = obj.style;
  const style =
    typeof rawStyle === 'string' &&
    VALID_SERIES_OVERRIDE_STYLES.has(rawStyle as SeriesOverrideStyle)
      ? (rawStyle as SeriesOverrideStyle)
      : undefined;
  const unit = typeof obj.unit === 'string' ? obj.unit : undefined;
  const label = typeof obj.label === 'string' ? obj.label : undefined;
  const color = typeof obj.color === 'string' && obj.color.trim() ? obj.color.trim() : undefined;
  const scale = obj.scale === 'linear' || obj.scale === 'log' ? obj.scale : undefined;
  if (!seriesKey && !queryId && !axis && !style && !unit && !label && !color && !scale) {
    return null;
  }
  return {
    ...(seriesKey ? { seriesKey } : {}),
    ...(queryId ? { queryId } : {}),
    ...(axis ? { axis } : {}),
    ...(style ? { style } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(color ? { color } : {}),
    ...(scale ? { scale } : {}),
  };
}

export function normalizeCompareOffset(raw: unknown): CompareOffset | undefined {
  if (typeof raw === 'string' && VALID_COMPARE_OFFSETS.has(raw as CompareOffset)) {
    return raw as CompareOffset;
  }
  return undefined;
}

export function normalizeAnnotations(raw: unknown): AnnotationSource[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const out: AnnotationSource[] = [];
  for (const item of raw) {
    if (
      typeof item === 'string' &&
      VALID_ANNOTATION_SOURCES.has(item as AnnotationSource) &&
      !out.includes(item as AnnotationSource)
    ) {
      out.push(item as AnnotationSource);
    }
  }
  return out.length > 0 ? out : undefined;
}

export interface ApiSeriesOverride {
  series_key?: string;
  query_id?: string;
  axis?: SeriesAxis;
  style?: SeriesOverrideStyle;
  unit?: string;
  label?: string;
  color?: string;
  scale?: SeriesOverrideScale;
}

export interface ApiWidgetQueryOptions {
  series_overrides?: ApiSeriesOverride[];
  time_shift?: CompareOffset;
  compare_offset?: CompareOffset;
  include_band?: boolean;
  annotations?: AnnotationSource[];
}

export function toApiSeriesOverride(override: SeriesOverrideConfig): ApiSeriesOverride {
  const queryId = override.queryId ?? override.query_id;
  return {
    ...(override.seriesKey ? { series_key: override.seriesKey } : {}),
    ...(queryId ? { query_id: queryId } : {}),
    ...(override.axis ? { axis: override.axis } : {}),
    ...(override.style ? { style: override.style } : {}),
    ...(override.unit !== undefined ? { unit: override.unit } : {}),
    ...(override.label !== undefined ? { label: override.label } : {}),
    ...(override.color ? { color: override.color } : {}),
    ...(override.scale ? { scale: override.scale } : {}),
  };
}

export function toApiWidgetQueryOptions(config: DashboardWidgetConfig): ApiWidgetQueryOptions {
  const effectiveOffset =
    config.compare?.enabled === false
      ? undefined
      : config.compare?.enabled && config.compare.offset
        ? config.compare.offset
        : config.compareOffset;
  const seriesOverrides =
    config.seriesOverrides && config.seriesOverrides.length > 0
      ? config.seriesOverrides.map(toApiSeriesOverride)
      : undefined;
  return {
    ...(seriesOverrides ? { series_overrides: seriesOverrides } : {}),
    ...(effectiveOffset ? { time_shift: effectiveOffset, compare_offset: effectiveOffset } : {}),
    ...(typeof config.includeBand === 'boolean' ? { include_band: config.includeBand } : {}),
    ...(config.annotations && config.annotations.length > 0
      ? { annotations: [...config.annotations] }
      : {}),
  };
}

const VALID_TIME_RANGES: ReadonlySet<DashboardTimeRange> = new Set([
  '15m',
  '1h',
  '6h',
  '24h',
  '7d',
]);

const VALID_VISIBILITIES: ReadonlySet<DashboardVisibility> = new Set([
  'private',
  'team',
  'workspace',
]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = asFiniteNumber(value);
  if (num === null) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeWidgetQuery(raw: unknown, index: number): WidgetQueryConfig | null {
  const obj = asRecord(raw);
  const metricName = asString(obj.metricName, '').trim();
  if (!metricName) {
    return null;
  }
  const agg = obj.aggregation;
  const func = obj.func === 'rate' || obj.func === 'avg_over_time' ? obj.func : undefined;
  const rangeWindow =
    typeof obj.rangeWindow === 'string' && obj.rangeWindow.trim().length > 0
      ? obj.rangeWindow.trim()
      : undefined;
  const quantile = asFiniteNumber(obj.quantile);
  return {
    id: asString(obj.id, String.fromCharCode(65 + index)).trim() || String.fromCharCode(65 + index),
    metricName,
    ...(func ? { func } : {}),
    ...(rangeWindow ? { rangeWindow } : {}),
    ...(agg === 'sum' || agg === 'avg' || agg === 'min' || agg === 'max' || agg === 'quantile'
      ? { aggregation: agg }
      : {}),
    ...(quantile !== null && quantile > 0 && quantile < 1 ? { quantile } : {}),
    ...(obj.splitBy === 'host_id' ? { splitBy: 'host_id' as const } : {}),
    ...(typeof obj.label === 'string' && obj.label.trim().length > 0
      ? { label: obj.label.trim() }
      : {}),
    ...(typeof obj.disabled === 'boolean' ? { disabled: obj.disabled } : {}),
  };
}

function normalizeThresholds(raw: unknown): WidgetThresholdConfig[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const out: WidgetThresholdConfig[] = [];
  for (const item of raw) {
    const obj = asRecord(item);
    const val = asFiniteNumber(obj.value);
    if (val === null) {
      continue;
    }
    const sev =
      obj.severity === 'warn' || obj.severity === 'crit' || obj.severity === 'info'
        ? obj.severity
        : undefined;
    out.push({
      value: val,
      ...(typeof obj.label === 'string' && obj.label.trim().length > 0
        ? { label: obj.label.trim() }
        : {}),
      ...(sev ? { severity: sev } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeWidget(raw: unknown, index: number): DashboardWidget {
  const obj = asRecord(raw);
  const rawType = asString(obj.type, 'chart') as WidgetType;
  const type: WidgetType = VALID_WIDGET_TYPES.has(rawType) ? rawType : 'chart';
  const w = clampInt(obj.w, 3, 12, 6);
  const x = clampInt(obj.x, 0, Math.max(0, 12 - w), 0);
  const y = clampInt(obj.y, 0, 200, index * 2);
  const h = clampInt(obj.h, 2, 6, 3);
  const cfg = asRecord(obj.config);
  const metricName =
    typeof cfg.metricName === 'string' && cfg.metricName.trim().length > 0
      ? cfg.metricName.trim()
      : undefined;
  const rawQueries = Array.isArray(cfg.queries) ? cfg.queries : undefined;
  const tooManyQueries = Boolean(rawQueries && rawQueries.length > MAX_QUERIES_PER_WIDGET);
  const queries = rawQueries
    ? rawQueries
        .slice(0, MAX_QUERIES_PER_WIDGET)
        .map((q, qIdx) => normalizeWidgetQuery(q, qIdx))
        .filter((q): q is WidgetQueryConfig => q !== null)
    : undefined;
  const rawTopN = asRecord(cfg.topN);
  const topNCount = asFiniteNumber(rawTopN.n);
  const topNBy: WidgetTopNBy =
    rawTopN.by === 'avg' || rawTopN.by === 'last' ? rawTopN.by : 'max';
  const topN: WidgetTopNConfig | undefined =
    topNCount !== null && topNCount >= 1
      ? { n: Math.max(1, Math.min(MAX_SERIES_PER_CHART, Math.round(topNCount))), by: topNBy }
      : undefined;
  const thresholds = normalizeThresholds(cfg.thresholds);
  const rawSeriesOverrides = Array.isArray(cfg.seriesOverrides ?? cfg.series_overrides)
    ? ((cfg.seriesOverrides ?? cfg.series_overrides) as unknown[])
    : undefined;
  const seriesOverrides = rawSeriesOverrides
    ? rawSeriesOverrides
        .map(normalizeSeriesOverride)
        .filter((item): item is SeriesOverrideConfig => item !== null)
    : undefined;
  const rawCompare = asRecord(cfg.compare);
  const rawCompareOffset = normalizeCompareOffset(
    rawCompare.enabled === false
      ? undefined
      : (cfg.compareOffset ?? cfg.compare_offset ?? cfg.time_shift ?? rawCompare.offset),
  );
  const compareEnabled =
    typeof rawCompare.enabled === 'boolean'
      ? rawCompare.enabled
      : Boolean(rawCompareOffset);
  const compareOffset = compareEnabled ? rawCompareOffset : undefined;
  const compare: WidgetCompareConfig | undefined =
    compareOffset && (typeof rawCompare.enabled === 'boolean' || compareEnabled)
      ? { enabled: compareEnabled, offset: compareOffset }
      : typeof rawCompare.enabled === 'boolean' && !rawCompare.enabled
        ? { enabled: false, offset: normalizeCompareOffset(rawCompare.offset) ?? '1d' }
        : undefined;
  const includeBand =
    typeof cfg.includeBand === 'boolean'
      ? cfg.includeBand
      : typeof cfg.include_band === 'boolean'
        ? cfg.include_band
        : undefined;
  const annotations = normalizeAnnotations(cfg.annotations);
  const gaugeMin = asFiniteNumber(cfg.gaugeMin ?? cfg.gauge_min) ?? undefined;
  const gaugeMax = asFiniteNumber(cfg.gaugeMax ?? cfg.gauge_max) ?? undefined;
  const rawStatusMetric = cfg.statusGridMetric ?? cfg.status_grid_metric;
  const statusGridMetric =
    rawStatusMetric === 'cpu' ||
    rawStatusMetric === 'mem' ||
    rawStatusMetric === 'disk' ||
    rawStatusMetric === 'status'
      ? rawStatusMetric
      : undefined;
  const config: DashboardWidgetConfig = {
    metricName,
    aggregation:
      cfg.aggregation === 'avg' ||
      cfg.aggregation === 'max' ||
      cfg.aggregation === 'min' ||
      cfg.aggregation === 'sum'
        ? cfg.aggregation
        : undefined,
    chartStyle:
      cfg.chartStyle === 'line' ||
      cfg.chartStyle === 'area' ||
      cfg.chartStyle === 'bar' ||
      cfg.chartStyle === 'stacked' ||
      cfg.chartStyle === 'top_n'
        ? cfg.chartStyle
        : undefined,
    unit: typeof cfg.unit === 'string' ? cfg.unit : undefined,
    dataSource:
      cfg.dataSource === 'hosts' || cfg.dataSource === 'problems' || cfg.dataSource === 'metrics'
        ? cfg.dataSource
        : undefined,
    kpiKey:
      cfg.kpiKey === 'active_hosts' ||
      cfg.kpiKey === 'online_hosts' ||
      cfg.kpiKey === 'open_incidents' ||
      cfg.kpiKey === 'firing_rules' ||
      cfg.kpiKey === 'metrics_per_sec' ||
      cfg.kpiKey === 'metric_latest'
        ? cfg.kpiKey
        : undefined,
    hostTypeFilter: typeof cfg.hostTypeFilter === 'string' ? cfg.hostTypeFilter : undefined,
    severityFilter: typeof cfg.severityFilter === 'string' ? cfg.severityFilter : undefined,
    markdown: typeof cfg.markdown === 'string' ? cfg.markdown : undefined,
    limit: asFiniteNumber(cfg.limit) ?? undefined,
    ...(queries && queries.length > 0 ? { queries } : {}),
    ...(cfg.splitBy === 'host_id' ? { splitBy: 'host_id' as const } : {}),
    ...(topN ? { topN } : {}),
    ...(thresholds ? { thresholds } : {}),
    ...(seriesOverrides && seriesOverrides.length > 0 ? { seriesOverrides } : {}),
    ...(compare ? { compare } : {}),
    ...(compareOffset ? { compareOffset } : {}),
    ...(typeof includeBand === 'boolean' ? { includeBand } : {}),
    ...(annotations ? { annotations } : {}),
    ...(gaugeMin !== undefined ? { gaugeMin } : {}),
    ...(gaugeMax !== undefined ? { gaugeMax } : {}),
    ...(typeof (cfg.logSearch ?? cfg.log_search) === 'string'
      ? { logSearch: String(cfg.logSearch ?? cfg.log_search) }
      : {}),
    ...(typeof (cfg.logSeverity ?? cfg.log_severity) === 'string'
      ? { logSeverity: String(cfg.logSeverity ?? cfg.log_severity) }
      : {}),
    ...(typeof (cfg.serviceId ?? cfg.service_id) === 'string'
      ? { serviceId: String(cfg.serviceId ?? cfg.service_id) }
      : {}),
    ...(statusGridMetric ? { statusGridMetric } : {}),
    ...(typeof (cfg.heatmapMetric ?? cfg.heatmap_metric) === 'string'
      ? { heatmapMetric: String(cfg.heatmapMetric ?? cfg.heatmap_metric) }
      : {}),
    ...(typeof cfg.formula === 'string' && cfg.formula.trim().length > 0
      ? { formula: cfg.formula.trim() }
      : {}),
  };
  const hasAnyMetric = Boolean(metricName || (queries && queries.length > 0));
  const isMetricWidget =
    type === 'chart' ||
    (type === 'number' && config.kpiKey === 'metric_latest') ||
    (type === 'table' && config.dataSource === 'metrics');
  const configError = tooManyQueries
    ? `Widget exceeds maximum of ${MAX_QUERIES_PER_WIDGET} queries.`
    : isMetricWidget && !hasAnyMetric
      ? typeof cfg.metric === 'string' && cfg.metric.trim().length > 0
        ? `Invalid metric configuration: legacy key "metric" ("${cfg.metric.trim()}") is unsupported; use "metricName".`
        : 'Missing required metricName configuration for this widget.'
      : undefined;
  return {
    id: asString(obj.id, `widget-${index + 1}`),
    type,
    title: asString(obj.title, 'Untitled widget'),
    x,
    y,
    w,
    h,
    config,
    ...(configError ? { configError } : {}),
  };
}

function normalizeVariables(raw: unknown): DashboardVariables {
  const obj = asRecord(raw);
  const out: DashboardVariables = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

export function normalizeDashboardRecord(raw: unknown): DashboardRecord {
  const obj = asRecord(raw);
  const rawVis = asString(obj.visibility, 'private') as DashboardVisibility;
  const visibility: DashboardVisibility = VALID_VISIBILITIES.has(rawVis) ? rawVis : 'private';
  const rawRange = asString(obj.time_range, '1h') as DashboardTimeRange;
  const time_range: DashboardTimeRange = VALID_TIME_RANGES.has(rawRange) ? rawRange : '1h';
  const rawWidgets = Array.isArray(obj.widgets) ? obj.widgets : [];
  return {
    id: asString(obj.id, ''),
    tenant_id: typeof obj.tenant_id === 'string' ? obj.tenant_id : undefined,
    name: asString(obj.name, 'Untitled dashboard'),
    description: asString(obj.description, ''),
    visibility,
    team_id: asNullableString(obj.team_id),
    owner_id: typeof obj.owner_id === 'string' ? obj.owner_id : undefined,
    owner_label: typeof obj.owner_label === 'string' ? obj.owner_label : undefined,
    time_range,
    variables: normalizeVariables(obj.variables),
    widgets: rawWidgets.map((w, idx) => normalizeWidget(w, idx)),
    current_version: clampInt(obj.current_version, 1, 100000, 1),
    template_key: asNullableString(obj.template_key),
    can_edit: typeof obj.can_edit === 'boolean' ? obj.can_edit : true,
    created_at: asString(obj.created_at, ''),
    updated_at: asString(obj.updated_at, ''),
  };
}

function normalizeTemplate(raw: unknown): DashboardTemplate {
  const obj = asRecord(raw);
  const rawRange = asString(obj.time_range, '1h') as DashboardTimeRange;
  const time_range: DashboardTimeRange = VALID_TIME_RANGES.has(rawRange) ? rawRange : '1h';
  const rawWidgets = Array.isArray(obj.widgets) ? obj.widgets : [];
  const rawReq = asRecord(obj.requires);
  const hasRequires = Array.isArray(rawReq.metrics) || Array.isArray(rawReq.sources);
  const origin = obj.origin === 'builtin' || obj.origin === 'imported' ? obj.origin : undefined;
  const signature_status =
    obj.signature_status === 'verified' ||
    obj.signature_status === 'unsigned' ||
    obj.signature_status === 'invalid'
      ? obj.signature_status
      : undefined;
  return {
    key: asString(obj.key, ''),
    name: asString(obj.name, 'Template'),
    description: asString(obj.description, ''),
    category: asString(obj.category, 'General'),
    time_range,
    variables: normalizeVariables(obj.variables),
    widgets: rawWidgets.map((w, idx) => normalizeWidget(w, idx)),
    ...(origin ? { origin } : {}),
    ...(signature_status ? { signature_status } : {}),
    ...(hasRequires
      ? {
          requires: {
            metrics: Array.isArray(rawReq.metrics)
              ? rawReq.metrics.filter((m): m is string => typeof m === 'string')
              : [],
            sources: Array.isArray(rawReq.sources)
              ? rawReq.sources.filter((s): s is string => typeof s === 'string')
              : [],
          },
        }
      : {}),
  };
}

function normalizeVersion(raw: unknown): DashboardVersion {
  const obj = asRecord(raw);
  const rawRange = asString(obj.time_range, '1h') as DashboardTimeRange;
  const time_range: DashboardTimeRange = VALID_TIME_RANGES.has(rawRange) ? rawRange : '1h';
  const rawWidgets = Array.isArray(obj.widgets) ? obj.widgets : [];
  return {
    id: typeof obj.id === 'string' ? obj.id : undefined,
    dashboard_id: typeof obj.dashboard_id === 'string' ? obj.dashboard_id : undefined,
    version_number: clampInt(obj.version_number, 1, 100000, 1),
    change_summary: asString(obj.change_summary, 'Updated dashboard'),
    created_by: typeof obj.created_by === 'string' ? obj.created_by : undefined,
    created_by_label: asString(obj.created_by_label, 'Unknown user'),
    created_at: asString(obj.created_at, ''),
    time_range,
    variables: normalizeVariables(obj.variables),
    widgets: rawWidgets.map((w, idx) => normalizeWidget(w, idx)),
  };
}

function normalizeKioskTokenSummary(raw: unknown): KioskTokenSummary {
  const obj = asRecord(raw);
  return {
    id: asString(obj.id, ''),
    dashboard_id: asString(obj.dashboard_id, ''),
    name: asString(obj.name, 'Kiosk display'),
    token_prefix: asString(obj.token_prefix, 'hbk_'),
    expires_at: asString(obj.expires_at, ''),
    last_used_at: asNullableString(obj.last_used_at),
    revoked_at: asNullableString(obj.revoked_at),
    created_at: asString(obj.created_at, ''),
  };
}

function normalizeReport(raw: unknown): ScheduledReportRecord {
  const obj = asRecord(raw);
  const reportType = asString(obj.report_type, 'weekly_health') as ReportType;
  const format = obj.format === 'csv' ? 'csv' : 'pdf';
  const cadence: ReportCadence =
    obj.cadence === 'daily' || obj.cadence === 'monthly' ? obj.cadence : 'weekly';
  const recipients = Array.isArray(obj.recipients)
    ? obj.recipients.filter((r): r is string => typeof r === 'string')
    : [];
  return {
    id: asString(obj.id, ''),
    name: asString(obj.name, 'Scheduled report'),
    report_type:
      reportType === 'sla_slo' || reportType === 'top_problems' || reportType === 'capacity'
        ? reportType
        : 'weekly_health',
    format,
    cadence,
    recipients,
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    dashboard_id: asNullableString(obj.dashboard_id),
    last_run_at: asNullableString(obj.last_run_at),
    next_run_at: asNullableString(obj.next_run_at),
    created_at: asString(obj.created_at, ''),
    updated_at: asString(obj.updated_at, ''),
  };
}

function normalizeReportRun(raw: unknown): ReportRunRecord {
  const obj = asRecord(raw);
  const status =
    obj.status === 'failed' || obj.status === 'running' ? obj.status : 'completed';
  return {
    id: asString(obj.id, ''),
    report_id: asString(obj.report_id, ''),
    status,
    format: obj.format === 'csv' ? 'csv' : 'pdf',
    filename: asString(obj.filename, 'report.pdf'),
    byte_size: asFiniteNumber(obj.byte_size) ?? 0,
    row_count: asFiniteNumber(obj.row_count),
    summary: asNullableString(obj.summary),
    created_at: asString(obj.created_at, ''),
    completed_at: asNullableString(obj.completed_at),
    error: asNullableString(obj.error),
  };
}

function normalizeHost(raw: unknown): DashboardHostItem {
  const obj = asRecord(raw);
  const tags = asRecord(obj.tags);
  const hostId = asString(obj.host_id, asString(obj.id, asString(obj.hostname, 'unknown-host')));
  return {
    host_id: hostId,
    hostname: asString(obj.hostname, hostId),
    status: asString(obj.status, 'unknown'),
    host_type: asString(obj.host_type, asString(obj.type, 'agent')),
    group: asString(obj.group, asString(tags.group, asString(tags.env, 'default'))),
    os: typeof obj.os === 'string' ? obj.os : undefined,
    cpu_pct: asFiniteNumber(obj.cpu_pct ?? obj.cpu_percent),
    mem_pct: asFiniteNumber(obj.mem_pct ?? obj.memory_percent),
    disk_pct: asFiniteNumber(obj.disk_pct ?? obj.disk_percent),
    last_seen: asNullableString(obj.last_seen ?? obj.updated_at),
  };
}

function normalizeIncident(raw: unknown): DashboardIncidentItem {
  const obj = asRecord(raw);
  return {
    id: asString(obj.id, asString(obj.incident_id, '')),
    title: asString(obj.title, asString(obj.summary, 'Active problem')),
    severity: asString(obj.severity, 'warning'),
    status: asString(obj.status, 'open'),
    host_id: asNullableString(obj.host_id ?? obj.entity_id),
    group: asNullableString(obj.group),
    service: asNullableString(obj.service),
    created_at: asNullableString(obj.created_at ?? obj.opened_at),
  };
}

function normalizeLiveData(raw: unknown): DashboardLiveData {
  const obj = asRecord(raw);
  const hosts = Array.isArray(obj.hosts) ? obj.hosts.map(normalizeHost) : [];
  const incidents = Array.isArray(obj.incidents) ? obj.incidents.map(normalizeIncident) : [];
  const ov = asRecord(obj.overview);
  const overview: DashboardOverviewSummary = {
    active_hosts: asFiniteNumber(ov.active_hosts),
    online_hosts: asFiniteNumber(ov.online_hosts),
    open_incidents: asFiniteNumber(ov.open_incidents),
    firing_rules: asFiniteNumber(ov.firing_rules),
    metrics_per_sec: asFiniteNumber(ov.metrics_per_sec),
  };
  const rawSeries = asRecord(obj.seriesByMetric ?? obj.series_by_metric);
  const seriesByMetric: Record<string, DashboardMetricPoint[]> = {};
  for (const [metricName, points] of Object.entries(rawSeries)) {
    if (Array.isArray(points)) {
      seriesByMetric[metricName] = points
        .map((p) => {
          const item = asRecord(p);
          const value = asFiniteNumber(item.value);
          const timestamp = asString(item.timestamp, '');
          if (value === null || !timestamp) {
            return null;
          }
          const point: DashboardMetricPoint = {
            timestamp,
            value,
            host_id: typeof item.host_id === 'string' ? item.host_id : undefined,
            group: typeof item.group === 'string' ? item.group : undefined,
          };
          return point;
        })
        .filter((pt): pt is DashboardMetricPoint => pt !== null);
    }
  }
  return {
    hosts,
    incidents,
    overview,
    seriesByMetric,
    fetchedAt: asNullableString(obj.fetchedAt ?? obj.fetched_at),
    partialErrors: Array.isArray(obj.partialErrors)
      ? obj.partialErrors.filter((e): e is string => typeof e === 'string')
      : undefined,
  };
}

export async function listTemplates(token: string): Promise<DashboardTemplate[]> {
  const res = await apiFetch<{ templates?: unknown[] }>('/api/v1/dashboards/templates', token);
  return Array.isArray(res?.templates) ? res.templates.map(normalizeTemplate) : [];
}

export function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const extMatch = header.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  if (extMatch?.[1]) {
    try {
      return decodeURIComponent(extMatch[1]);
    } catch {
      return extMatch[1];
    }
  }
  const quotedMatch = header.match(/filename\s*=\s*"([^"]+)"/i);
  if (quotedMatch?.[1]) {
    return quotedMatch[1];
  }
  const unquotedMatch = header.match(/filename\s*=\s*([^;\s]+)/i);
  return unquotedMatch?.[1] ?? null;
}

export async function exportDashboardZnv(
  token: string,
  dashboardId: string,
  portable = true,
): Promise<ZnvExportResult> {
  const headers = new Headers({
    Accept: 'application/json',
  });
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const tenantId = getApiTenantId();
  if (tenantId) {
    headers.set('X-Tenant-ID', tenantId);
  }
  let response: Response;
  try {
    response = await fetch(
      `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/export?portable=${portable ? 'true' : 'false'}`,
      { method: 'GET', headers },
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(0, 'Unable to reach the server', {
      causeClass: 'network',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    let requestId: string | undefined = response.headers.get('X-Request-ID') ?? undefined;
    try {
      const errBody = (await response.json()) as {
        request_id?: string;
        detail?: unknown;
        message?: unknown;
      };
      if (!requestId && typeof errBody?.request_id === 'string' && errBody.request_id) {
        requestId = errBody.request_id;
      }
      if (typeof errBody?.detail === 'string' && errBody.detail) {
        detail = `${detail}: ${errBody.detail}`;
      } else if (typeof errBody?.message === 'string' && errBody.message) {
        detail = `${detail}: ${errBody.message}`;
      }
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(response.status, detail, {
      requestId,
      causeClass: classifyHttpStatus(response.status),
      detail,
    });
  }
  const content = await response.text();
  const filename = parseContentDispositionFilename(response.headers.get('Content-Disposition')) ?? 'dashboard.znv';
  let portableChanges: ZnvPortableChange[] = [];
  const rawChanges = response.headers.get('X-Znv-Portable-Changes');
  if (rawChanges) {
    try {
      const parsed = JSON.parse(rawChanges);
      if (Array.isArray(parsed)) {
        portableChanges = parsed as ZnvPortableChange[];
      }
    } catch {
      portableChanges = [];
    }
  }
  return { content, filename, portableChanges };
}

export async function previewImportZnv(
  token: string,
  rawJson: string,
): Promise<ZnvImportPreviewResponse> {
  const res = await apiFetch<Record<string, unknown>>(
    '/api/v1/dashboards/import/preview',
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawJson,
    },
  );
  const obj = asRecord(res);
  const conflict = asRecord(obj.conflict);
  return {
    valid: Boolean(obj.valid),
    id: asString(obj.id, ''),
    title: asString(obj.title, 'Imported dashboard'),
    version: asString(obj.version, '1.0.0'),
    min_app_version: asString(obj.min_app_version, '0.1.0'),
    origin: obj.origin === 'builtin' ? 'builtin' : 'imported',
    signature_status:
      obj.signature_status === 'verified'
        ? 'verified'
        : obj.signature_status === 'invalid'
          ? 'invalid'
          : 'unsigned',
    warnings: Array.isArray(obj.warnings)
      ? obj.warnings.filter((w): w is string => typeof w === 'string')
      : [],
    missing_metrics: Array.isArray(obj.missing_metrics)
      ? obj.missing_metrics.filter((m): m is string => typeof m === 'string')
      : [],
    widget_count: asFiniteNumber(obj.widget_count) ?? 0,
    conflict: {
      exists: Boolean(conflict.exists),
      dashboard_id: asNullableString(conflict.dashboard_id),
      name: asNullableString(conflict.name),
      can_replace: Boolean(conflict.can_replace),
    },
  };
}

export async function importDashboardZnv(
  token: string,
  rawJson: string,
  conflictMode: ZnvConflictMode = 'copy',
): Promise<ZnvImportResult> {
  const res = await apiFetch<Record<string, unknown>>(
    `/api/v1/dashboards/import?conflict_mode=${encodeURIComponent(conflictMode)}`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawJson,
    },
  );
  const obj = asRecord(res);
  return {
    dashboard: normalizeDashboardRecord(obj.dashboard ?? obj),
    origin: obj.origin === 'builtin' ? 'builtin' : 'imported',
    signature_status:
      obj.signature_status === 'verified'
        ? 'verified'
        : obj.signature_status === 'invalid'
          ? 'invalid'
          : 'unsigned',
    conflict_mode: conflictMode,
  };
}

export async function instantiateTemplate(
  token: string,
  templateId: string,
): Promise<ZnvInstantiateResult> {
  const res = await apiFetch<Record<string, unknown>>(
    `/api/v1/dashboards/templates/${encodeURIComponent(templateId)}/instantiate`,
    token,
    {
      method: 'POST',
    },
  );
  const obj = asRecord(res);
  return {
    dashboard: normalizeDashboardRecord(obj.dashboard ?? obj),
    origin: obj.origin === 'builtin' ? 'builtin' : 'imported',
    signature_status:
      obj.signature_status === 'verified'
        ? 'verified'
        : obj.signature_status === 'invalid'
          ? 'invalid'
          : 'unsigned',
  };
}

export async function fetchDashboardTeams(token: string): Promise<DashboardTeamOption[]> {
  const res = await apiFetch<{ teams?: unknown[] }>('/api/v1/dashboards/teams', token);
  if (!Array.isArray(res?.teams)) {
    return [];
  }
  return res.teams
    .map((item) => {
      const obj = asRecord(item);
      const id = asString(obj.id, '');
      const name = asString(obj.name, '');
      return id && name ? { id, name } : null;
    })
    .filter((team): team is DashboardTeamOption => team !== null);
}

export async function listDashboards(token: string): Promise<DashboardRecord[]> {
  const res = await apiFetch<{ dashboards?: unknown[] }>('/api/v1/dashboards', token);
  return Array.isArray(res?.dashboards) ? res.dashboards.map(normalizeDashboardRecord) : [];
}

export async function getDashboard(token: string, dashboardId: string): Promise<DashboardRecord> {
  const res = await apiFetch<{ dashboard?: unknown } | Record<string, unknown>>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}`,
    token,
  );
  const payload = asRecord(res);
  return normalizeDashboardRecord(payload.dashboard ?? payload);
}

export async function createDashboard(
  token: string,
  payload: CreateDashboardPayload,
): Promise<DashboardRecord> {
  const res = await apiFetch<{ dashboard?: unknown } | Record<string, unknown>>(
    '/api/v1/dashboards',
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  const obj = asRecord(res);
  return normalizeDashboardRecord(obj.dashboard ?? obj);
}

export async function updateDashboard(
  token: string,
  dashboardId: string,
  payload: UpdateDashboardPayload,
): Promise<DashboardRecord> {
  const res = await apiFetch<{ dashboard?: unknown } | Record<string, unknown>>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
  const obj = asRecord(res);
  return normalizeDashboardRecord(obj.dashboard ?? obj);
}

export async function deleteDashboard(token: string, dashboardId: string): Promise<void> {
  await apiFetch<unknown>(`/api/v1/dashboards/${encodeURIComponent(dashboardId)}`, token, {
    method: 'DELETE',
  });
}

export async function duplicateDashboard(
  token: string,
  dashboardId: string,
  payload: { name?: string } = {},
): Promise<DashboardRecord> {
  const res = await apiFetch<{ dashboard?: unknown } | Record<string, unknown>>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/duplicate`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  const obj = asRecord(res);
  return normalizeDashboardRecord(obj.dashboard ?? obj);
}

export async function listDashboardVersions(
  token: string,
  dashboardId: string,
): Promise<DashboardVersion[]> {
  const res = await apiFetch<{ versions?: unknown[] }>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/versions`,
    token,
  );
  return Array.isArray(res?.versions) ? res.versions.map(normalizeVersion) : [];
}

export async function restoreDashboardVersion(
  token: string,
  dashboardId: string,
  versionNumber: number,
): Promise<DashboardRecord> {
  const res = await apiFetch<{ dashboard?: unknown } | Record<string, unknown>>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/versions/${encodeURIComponent(String(versionNumber))}/restore`,
    token,
    {
      method: 'POST',
    },
  );
  const obj = asRecord(res);
  return normalizeDashboardRecord(obj.dashboard ?? obj);
}

export async function listKioskTokens(
  token: string,
  dashboardId: string,
): Promise<KioskTokenSummary[]> {
  const res = await apiFetch<{ tokens?: unknown[] }>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/kiosk-tokens`,
    token,
  );
  return Array.isArray(res?.tokens) ? res.tokens.map(normalizeKioskTokenSummary) : [];
}

export async function createKioskToken(
  token: string,
  dashboardId: string,
  payload: CreateKioskTokenPayload,
): Promise<KioskTokenCreated> {
  const res = await apiFetch<Record<string, unknown>>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/kiosk-tokens`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  const obj = asRecord(res);
  const base = normalizeKioskTokenSummary(obj.token_meta ?? obj);
  return {
    ...base,
    token: asString(obj.token, ''),
    kiosk_url: asString(obj.kiosk_url, ''),
  };
}

export async function revokeKioskToken(
  token: string,
  dashboardId: string,
  tokenId: string,
): Promise<void> {
  await apiFetch<unknown>(
    `/api/v1/dashboards/${encodeURIComponent(dashboardId)}/kiosk-tokens/${encodeURIComponent(tokenId)}`,
    token,
    { method: 'DELETE' },
  );
}

/**
 * [HUMAN REVIEW] Authenticates kiosk read-only dashboard snapshot strictly via
 * the `X-Kiosk-Token` HTTP header (never query string, never Bearer session).
 */
export async function fetchKioskDashboard(
  dashboardId: string,
  kioskToken: string,
): Promise<KioskSnapshotResponse> {
  const trimmedToken = kioskToken.trim();
  if (!trimmedToken) {
    throw new ApiError(401, 'Kiosk token is required.');
  }

  let response: Response;
  try {
    response = await fetch(
      `/api/v1/kiosk/dashboards/${encodeURIComponent(dashboardId)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Kiosk-Token': trimmedToken,
        },
      },
    );
  } catch (err) {
    throw new ApiError(
      0,
      err instanceof Error ? err.message : 'Network error loading kiosk dashboard',
      { causeClass: 'network' },
    );
  }

  if (!response.ok) {
    let detail = response.statusText || 'Failed to load kiosk dashboard';
    try {
      const errBody = (await response.json()) as { detail?: unknown; message?: unknown };
      if (typeof errBody?.detail === 'string') {
        detail = errBody.detail;
      } else if (typeof errBody?.message === 'string') {
        detail = errBody.message;
      }
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(response.status, detail, { detail });
  }

  const body = asRecord(await response.json());
  const dashboard = normalizeDashboardRecord(body.dashboard ?? {});
  const live_data = normalizeLiveData(body.live_data ?? body.snapshot ?? {});
  return {
    dashboard,
    live_data,
    fetched_at: asString(body.fetched_at, new Date().toISOString()),
    expires_at: asNullableString(body.expires_at),
  };
}

export async function listScheduledReports(token: string): Promise<ScheduledReportRecord[]> {
  const res = await apiFetch<{ reports?: unknown[] }>('/api/v1/reports', token);
  return Array.isArray(res?.reports) ? res.reports.map(normalizeReport) : [];
}

export async function createScheduledReport(
  token: string,
  payload: CreateScheduledReportPayload,
): Promise<ScheduledReportRecord> {
  const res = await apiFetch<{ report?: unknown } | Record<string, unknown>>(
    '/api/v1/reports',
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  const obj = asRecord(res);
  return normalizeReport(obj.report ?? obj);
}

export async function updateScheduledReport(
  token: string,
  reportId: string,
  payload: UpdateScheduledReportPayload,
): Promise<ScheduledReportRecord> {
  const res = await apiFetch<{ report?: unknown } | Record<string, unknown>>(
    `/api/v1/reports/${encodeURIComponent(reportId)}`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
  const obj = asRecord(res);
  return normalizeReport(obj.report ?? obj);
}

export async function deleteScheduledReport(token: string, reportId: string): Promise<void> {
  await apiFetch<unknown>(`/api/v1/reports/${encodeURIComponent(reportId)}`, token, {
    method: 'DELETE',
  });
}

export async function triggerReportRun(token: string, reportId: string): Promise<ReportRunRecord> {
  const res = await apiFetch<{ run?: unknown } | Record<string, unknown>>(
    `/api/v1/reports/${encodeURIComponent(reportId)}/run`,
    token,
    { method: 'POST' },
  );
  const obj = asRecord(res);
  return normalizeReportRun(obj.run ?? obj);
}

export async function listReportRuns(
  token: string,
  reportId: string,
): Promise<ReportRunRecord[]> {
  const res = await apiFetch<{ runs?: unknown[] }>(
    `/api/v1/reports/${encodeURIComponent(reportId)}/runs`,
    token,
  );
  return Array.isArray(res?.runs) ? res.runs.map(normalizeReportRun) : [];
}

export async function downloadReportRun(
  token: string,
  runId: string,
): Promise<DownloadedReportArtifact> {
  let response: Response;
  try {
    response = await fetch(
      `/api/v1/reports/runs/${encodeURIComponent(runId)}/download`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );
  } catch (err) {
    throw new ApiError(
      0,
      err instanceof Error ? err.message : 'Network error downloading report artifact',
      { causeClass: 'network' },
    );
  }

  if (!response.ok) {
    throw new ApiError(response.status, response.statusText || 'Report download failed');
  }

  const contentType = response.headers.get('Content-Type') ?? 'application/octet-stream';
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const filenameMatch = /filename="?([^";]+)"?/i.exec(disposition);
  const ext = contentType.includes('csv') ? 'csv' : 'pdf';
  const filename = filenameMatch?.[1] ?? `zenvora-report-${runId}.${ext}`;
  const blob = await response.blob();
  return { blob, filename, contentType };
}

function rangeSeconds(range: DashboardTimeRange): { durationSec: number; stepSec: number } {
  switch (range) {
    case '15m':
      return { durationSec: 15 * 60, stepSec: 30 };
    case '6h':
      return { durationSec: 6 * 3600, stepSec: 300 };
    case '24h':
      return { durationSec: 24 * 3600, stepSec: 900 };
    case '7d':
      return { durationSec: 7 * 24 * 3600, stepSec: 3600 };
    case '1h':
    default:
      return { durationSec: 3600, stepSec: 60 };
  }
}

export async function batchQueryDashboards(
  token: string,
  payload: DashboardBatchQueryRequest,
  signal?: AbortSignal,
): Promise<DashboardBatchQueryResponse> {
  let response: Response;
  try {
    response = await fetch('/api/v1/dashboards/query', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      0,
      err instanceof Error ? err.message : 'Network error executing dashboard batch query',
      { causeClass: 'network' },
    );
  }

  if (!response.ok) {
    let message = response.statusText || 'Dashboard batch query failed';
    let hint: string | undefined;
    try {
      const errBody = (await response.json()) as { detail?: unknown; message?: unknown };
      if (typeof errBody?.detail === 'string') {
        message = errBody.detail;
      } else if (errBody?.detail && typeof errBody.detail === 'object') {
        const detailObj = asRecord(errBody.detail);
        if (typeof detailObj.message === 'string') {
          message = detailObj.message;
        }
        if (typeof detailObj.hint === 'string') {
          hint = detailObj.hint;
        }
      } else if (typeof errBody?.message === 'string') {
        message = errBody.message;
      }
    } catch {
      // ignore non-JSON error bodies
    }
    const fullMessage = hint ? `${message} ${hint}` : message;
    throw new ApiError(response.status, fullMessage, { detail: fullMessage });
  }

  const body = asRecord(await response.json());
  const rawResults = Array.isArray(body.results) ? body.results : [];
  const results: DashboardWidgetQueryResult[] = rawResults.map((item) => {
    const obj = asRecord(item);
    const rawStatus = asString(obj.status, 'empty') as WidgetQueryStatus;
    const rawSeries = Array.isArray(obj.series) ? obj.series : [];
    const series: DashboardSeriesResult[] = rawSeries.map((s) => {
      const sObj = asRecord(s);
      const metricObj = asRecord(sObj.metric);
      const metric: Record<string, string> = {};
      for (const [k, v] of Object.entries(metricObj)) {
        metric[k] = String(v ?? '');
      }
      const vals = Array.isArray(sObj.values)
        ? (sObj.values.filter((p) => Array.isArray(p) && p.length >= 2) as Array<[number, string]>)
        : [];
      const compareOffset = normalizeCompareOffset(sObj.compare_offset);
      const bandRole =
        sObj.band_role === 'min' || sObj.band_role === 'max' ? sObj.band_role : undefined;
      return {
        query_id: asString(sObj.query_id, 'A'),
        metric,
        values: vals,
        ...(compareOffset ? { compare_offset: compareOffset } : {}),
        ...(bandRole ? { band_role: bandRole } : {}),
      };
    });
    return {
      widget_id: asString(obj.widget_id, ''),
      status: rawStatus,
      series,
      total_series: asFiniteNumber(obj.total_series) ?? series.length,
      truncated_series: Boolean(obj.truncated_series),
      errors: Array.isArray(obj.errors)
        ? obj.errors.filter((e): e is string => typeof e === 'string')
        : [],
      hint: asNullableString(obj.hint),
      cache_hits: asFiniteNumber(obj.cache_hits) ?? 0,
      deduped_queries: asFiniteNumber(obj.deduped_queries) ?? 0,
    };
  });
  const statsObj = asRecord(body.stats);
  return {
    status: (asString(body.status, 'empty') as 'ok' | 'partial' | 'empty'),
    results,
    stats: {
      requested_queries: asFiniteNumber(statsObj.requested_queries) ?? 0,
      unique_queries: asFiniteNumber(statsObj.unique_queries) ?? 0,
      executed_queries: asFiniteNumber(statsObj.executed_queries) ?? 0,
      cache_hits: asFiniteNumber(statsObj.cache_hits) ?? 0,
      deduped_queries: asFiniteNumber(statsObj.deduped_queries) ?? 0,
    },
  };
}

export async function fetchDashboardLiveData(
  token: string,
  timeRange: DashboardTimeRange,
  variables: DashboardVariables = {},
  metricNames: string[] = ['system.cpu.utilization', 'system.memory.utilization'],
  options?: {
    signal?: AbortSignal;
    widgets?: DashboardWidget[];
  },
): Promise<DashboardLiveData> {
  const signal = options?.signal;
  const partialErrors: string[] = [];
  const widgetResults: Record<string, DashboardWidgetQueryResult> = {};
  let rateHint: string | null = null;

  const uniqueMetrics = Array.from(
    new Set(metricNames.filter((m) => typeof m === 'string' && m.trim().length > 0)),
  );
  const nowSec = Math.floor(Date.now() / 1000);
  const { durationSec, stepSec } = rangeSeconds(timeRange);
  const startSec = nowSec - durationSec;

  const [overviewRes, hostsRes, incidentsRes] = await Promise.allSettled([
    apiFetch<Record<string, unknown>>('/api/v1/overview', token, { signal }),
    apiFetch<{ hosts?: unknown[] } | unknown[]>('/api/v1/hosts', token, { signal }),
    apiFetch<{ incidents?: unknown[] } | unknown[]>('/api/v1/incidents', token, { signal }),
  ]);

  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  let overview: DashboardOverviewSummary = {
    active_hosts: null,
    online_hosts: null,
    open_incidents: null,
    firing_rules: null,
    metrics_per_sec: null,
  };
  if (overviewRes.status === 'fulfilled') {
    const ov = asRecord(overviewRes.value);
    const fleet = asRecord(ov.fleet);
    const alerts = asRecord(ov.alerts);
    const problems = asRecord(ov.problems);
    overview = {
      active_hosts: asFiniteNumber(ov.active_hosts ?? fleet.total ?? fleet.active_hosts),
      online_hosts: asFiniteNumber(ov.online_hosts ?? fleet.online ?? fleet.healthy),
      open_incidents: asFiniteNumber(ov.open_incidents ?? problems.open),
      firing_rules: asFiniteNumber(ov.firing_rules ?? alerts.firing),
      metrics_per_sec: asFiniteNumber(ov.metrics_per_sec),
    };
  } else {
    partialErrors.push('Overview metrics unavailable');
  }

  let hosts: DashboardHostItem[] = [];
  if (hostsRes.status === 'fulfilled') {
    const raw = hostsRes.value;
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(asRecord(raw).hosts)
        ? (asRecord(raw).hosts as unknown[])
        : [];
    hosts = list.map(normalizeHost);
  } else {
    partialErrors.push('Host inventory unavailable');
  }

  let incidents: DashboardIncidentItem[] = [];
  if (incidentsRes.status === 'fulfilled') {
    const raw = incidentsRes.value;
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(asRecord(raw).incidents)
        ? (asRecord(raw).incidents as unknown[])
        : [];
    incidents = list.map(normalizeIncident);
  } else {
    partialErrors.push('Active problems unavailable');
  }

  const seriesByMetric: Record<string, DashboardMetricPoint[]> = {};
  const normalizedVars: Record<string, string> = {};
  if (variables.host && variables.host !== 'all') {
    normalizedVars.host_id = escapePromqlMatcherValue(variables.host);
  }
  if (variables.group && variables.group !== 'all') {
    normalizedVars.group = escapePromqlMatcherValue(variables.group);
  }

  // Build widget batch query specs (use provided visible widgets or fall back to metricNames).
  const batchWidgets: DashboardWidgetQuerySpec[] = [];
  const metricByWidgetId = new Map<string, string>();
  if (options?.widgets && options.widgets.length > 0) {
    const varMatchers: DashboardQueryMatcher[] = [
      ...(variables.host && variables.host !== 'all'
        ? [{ label: 'host_id', op: '=' as const, value: variables.host }]
        : []),
      ...(variables.group && variables.group !== 'all'
        ? [{ label: 'group', op: '=' as const, value: variables.group }]
        : []),
    ];
    for (const w of options.widgets) {
      if (w.configError) {
        continue;
      }
      const isMetricWidget =
        w.type === 'chart' ||
        w.type === 'gauge' ||
        w.type === 'bar_gauge' ||
        w.type === 'heatmap' ||
        (w.type === 'number' && w.config.kpiKey === 'metric_latest') ||
        (w.type === 'table' && w.config.dataSource === 'metrics');
      if (!isMetricWidget) {
        continue;
      }
      const widgetQueryOpts = toApiWidgetQueryOptions(w.config);
      const includeBandOpt =
        typeof widgetQueryOpts.include_band === 'boolean'
          ? { include_band: widgetQueryOpts.include_band }
          : {};
      const formulaTrimmed = w.config.formula?.trim();
      const compareTimeShift = widgetQueryOpts.time_shift;
      const widgetQueries = w.config.queries?.filter((q) => q.metricName.trim().length > 0) ?? [];

      const finalizeQueries = (baseQueries: DashboardStructuredQuery[]): DashboardStructuredQuery[] => {
        const out: DashboardStructuredQuery[] = [...baseQueries];
        // UI-CRIT-2: Emit companion compare queries instead of shifting base queries.
        if (compareTimeShift) {
          for (const q of baseQueries) {
            if (out.length >= MAX_QUERIES_PER_WIDGET) break;
            if (q.disabled || q.formula) continue;
            out.push({
              ...q,
              id: `${q.id}_cmp`,
              time_shift: compareTimeShift,
              include_band: false,
            });
          }
        }
        // UI-CRIT-1: Append a single derived formula query instead of spreading onto base queries.
        if (
          formulaTrimmed &&
          !out.some((q) => Boolean(q.formula && q.formula.trim().length > 0)) &&
          out.length < MAX_QUERIES_PER_WIDGET
        ) {
          const usedIds = new Set(out.map((q) => q.id));
          const candidateIds = ['A', 'B', 'C', 'D', 'F', 'E'];
          const nextId = candidateIds.find((cid) => !usedIds.has(cid)) ?? `F${out.length}`;
          out.push({
            id: nextId,
            metric_name: '',
            formula: formulaTrimmed,
          });
        }
        return out.slice(0, MAX_QUERIES_PER_WIDGET);
      };

      if (widgetQueries.length > 0) {
        metricByWidgetId.set(w.id, widgetQueries[0].metricName.trim());
        const baseQueries: DashboardStructuredQuery[] = widgetQueries
          .slice(0, MAX_QUERIES_PER_WIDGET)
          .map((q, idx) => ({
            id: q.id || String.fromCharCode(65 + idx),
            metric_name: q.metricName.trim(),
            func: q.func ?? null,
            range_window: q.rangeWindow ?? null,
            aggregation: q.aggregation ?? w.config.aggregation ?? null,
            quantile: q.quantile ?? null,
            by_labels:
              q.splitBy === 'host_id' || w.config.splitBy === 'host_id' ? ['host_id'] : [],
            matchers: varMatchers,
            disabled: q.disabled ?? false,
            ...includeBandOpt,
          }));
        batchWidgets.push({
          widget_id: w.id,
          top_n: w.config.topN?.n ?? null,
          queries: finalizeQueries(baseQueries),
        });
        continue;
      }
      const mName =
        w.config.metricName?.trim() ||
        (w.type === 'heatmap' ? w.config.heatmapMetric?.trim() : undefined);
      if (!mName) {
        continue;
      }
      metricByWidgetId.set(w.id, mName);
      const baseQueries: DashboardStructuredQuery[] = [
        {
          id: 'A',
          metric_name: mName,
          aggregation: w.config.aggregation,
          by_labels: w.config.splitBy === 'host_id' ? ['host_id'] : [],
          matchers: varMatchers,
          ...includeBandOpt,
        },
      ];
      batchWidgets.push({
        widget_id: w.id,
        top_n: w.config.topN?.n ?? null,
        queries: finalizeQueries(baseQueries),
      });
    }
  } else {
    for (const mName of uniqueMetrics) {
      const wid = `metric:${mName}`;
      metricByWidgetId.set(wid, mName);
      batchWidgets.push({
        widget_id: wid,
        queries: [
          {
            id: 'A',
            metric_name: mName,
            matchers: [
              ...(variables.host && variables.host !== 'all'
                ? [{ label: 'host_id', op: '=' as const, value: variables.host }]
                : []),
              ...(variables.group && variables.group !== 'all'
                ? [{ label: 'group', op: '=' as const, value: variables.group }]
                : []),
            ],
          },
        ],
      });
    }
  }

  if (batchWidgets.length > 0) {
    try {
      const batchResp = await batchQueryDashboards(
        token,
        {
          widgets: batchWidgets.slice(0, MAX_WIDGETS_PER_DASHBOARD),
          start: String(startSec),
          end: String(nowSec),
          step: `${stepSec}s`,
          variables: normalizedVars,
        },
        signal,
      );

      for (const wRes of batchResp.results) {
        widgetResults[wRes.widget_id] = wRes;
        if (wRes.errors.length > 0) {
          partialErrors.push(...wRes.errors);
        }
        if (wRes.hint && /rate\(\)/i.test(wRes.hint)) {
          rateHint = wRes.hint;
        }
        const mName = metricByWidgetId.get(wRes.widget_id);
        if (!mName) {
          continue;
        }
        const points: DashboardMetricPoint[] = [];
        for (const s of wRes.series) {
          for (const pair of s.values) {
            const tsSec = asFiniteNumber(pair[0]);
            const val = asFiniteNumber(pair[1]);
            if (tsSec !== null && val !== null) {
              points.push({
                timestamp: new Date(tsSec * 1000).toISOString(),
                value: val,
                host_id: s.metric.host_id,
                group: s.metric.group,
              });
            }
          }
        }
        if (points.length > 0 || !(mName in seriesByMetric)) {
          seriesByMetric[mName] = points;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (err instanceof ApiError && err.status === 422 && /rate\(\)/i.test(err.message)) {
        rateHint = err.message;
        partialErrors.push(err.message);
      } else if (err instanceof ApiError && err.status === 503) {
        partialErrors.push(err.message);
      } else {
        partialErrors.push('Metric series query unavailable');
      }
    }
  }

  return {
    hosts,
    incidents,
    overview,
    seriesByMetric,
    fetchedAt: new Date().toISOString(),
    partialErrors: partialErrors.length > 0 ? partialErrors : undefined,
    widgetResults,
    rateHint,
  };
}

// ---------------------------------------------------------------------------
// Demo-mode fixtures (used ONLY when dataMode === 'demo').
// Never fabricates synthetic SLA percentages (e.g. 99.98%).
// ---------------------------------------------------------------------------

export const DEMO_TEAMS: DashboardTeamOption[] = [
  { id: '00000000-0000-4000-8000-000000000101', name: 'Platform SRE' },
  { id: '00000000-0000-4000-8000-000000000102', name: 'Network Operations' },
  { id: '00000000-0000-4000-8000-000000000103', name: 'Database Engineering' },
];

export const DEMO_TEMPLATES: DashboardTemplate[] = [
  {
    key: 'server_overview',
    name: 'Server overview',
    description: 'CPU, memory, disk utilization, fleet inventory, and active host problems.',
    category: 'Infrastructure',
    time_range: '1h',
    variables: { host: 'all', group: 'all' },
    widgets: [
      {
        id: 'srv-kpi-hosts',
        type: 'number',
        title: 'Online servers',
        x: 0,
        y: 0,
        w: 3,
        h: 2,
        config: { kpiKey: 'online_hosts' },
      },
      {
        id: 'srv-kpi-problems',
        type: 'number',
        title: 'Open problems',
        x: 3,
        y: 0,
        w: 3,
        h: 2,
        config: { kpiKey: 'open_incidents' },
      },
      {
        id: 'srv-cpu-chart',
        type: 'chart',
        title: 'CPU utilization (%)',
        x: 6,
        y: 0,
        w: 6,
        h: 3,
        config: {
          metricName: 'system.cpu.utilization',
          chartStyle: 'area',
          unit: '%',
          aggregation: 'avg',
        },
      },
      {
        id: 'srv-health-list',
        type: 'health_list',
        title: 'Server health',
        x: 0,
        y: 2,
        w: 6,
        h: 3,
        config: { hostTypeFilter: 'agent', limit: 8 },
      },
      {
        id: 'srv-table',
        type: 'table',
        title: 'Host utilization table',
        x: 6,
        y: 3,
        w: 6,
        h: 3,
        config: { dataSource: 'hosts' },
      },
    ],
  },
  {
    key: 'network_overview',
    name: 'Network overview',
    description: 'Interface throughput, edge device health, and network alerts.',
    category: 'Network',
    time_range: '1h',
    variables: { host: 'all', group: 'network' },
    widgets: [
      {
        id: 'net-throughput',
        type: 'chart',
        title: 'Network throughput (Mbps)',
        x: 0,
        y: 0,
        w: 8,
        h: 3,
        config: {
          metricName: 'system.network.io',
          chartStyle: 'line',
          unit: 'Mbps',
          aggregation: 'avg',
        },
      },
      {
        id: 'net-devices',
        type: 'health_list',
        title: 'Network devices',
        x: 8,
        y: 0,
        w: 4,
        h: 3,
        config: { hostTypeFilter: 'snmp', limit: 8 },
      },
      {
        id: 'net-problems',
        type: 'problem_list',
        title: 'Network problems',
        x: 0,
        y: 3,
        w: 6,
        h: 3,
        config: { limit: 6 },
      },
      {
        id: 'net-notes',
        type: 'text',
        title: 'Runbook notes',
        x: 6,
        y: 3,
        w: 6,
        h: 3,
        config: {
          markdown:
            '## Edge Operations\n- Verify SNMP collector reachability before escalating.\n- Inspect live topology at [Topology](#/topology).',
        },
      },
    ],
  },
  {
    key: 'executive_health',
    name: 'Executive health',
    description: 'High-level fleet availability, active problem count, and honest status notes.',
    category: 'Leadership',
    time_range: '24h',
    variables: { host: 'all', group: 'all' },
    widgets: [
      {
        id: 'exec-active',
        type: 'number',
        title: 'Monitored assets',
        x: 0,
        y: 0,
        w: 4,
        h: 2,
        config: { kpiKey: 'active_hosts' },
      },
      {
        id: 'exec-online',
        type: 'number',
        title: 'Online assets',
        x: 4,
        y: 0,
        w: 4,
        h: 2,
        config: { kpiKey: 'online_hosts' },
      },
      {
        id: 'exec-problems',
        type: 'number',
        title: 'Open problems',
        x: 8,
        y: 0,
        w: 4,
        h: 2,
        config: { kpiKey: 'open_incidents' },
      },
      {
        id: 'exec-summary-note',
        type: 'text',
        title: 'Reporting methodology',
        x: 0,
        y: 2,
        w: 6,
        h: 3,
        config: {
          markdown:
            '### Observed Availability\n- Metrics reflect live telemetry observed from reporting hosts.\n- Custom Service SLO error budgets are configured in Service Health.\n- Export any chart or table offline as **PNG**, **CSV**, or **JSON**.',
        },
      },
      {
        id: 'exec-problem-list',
        type: 'problem_list',
        title: 'Top active problems',
        x: 6,
        y: 2,
        w: 6,
        h: 3,
        config: { limit: 6 },
      },
    ],
  },
  {
    key: 'noc_wall',
    name: 'NOC wall',
    description: 'High-contrast operations wallboard layout designed for read-only kiosk displays.',
    category: 'Operations',
    time_range: '15m',
    variables: { host: 'all', group: 'all' },
    widgets: [
      {
        id: 'noc-online',
        type: 'number',
        title: 'Online hosts',
        x: 0,
        y: 0,
        w: 3,
        h: 2,
        config: { kpiKey: 'online_hosts' },
      },
      {
        id: 'noc-firing',
        type: 'number',
        title: 'Firing alerts',
        x: 3,
        y: 0,
        w: 3,
        h: 2,
        config: { kpiKey: 'firing_rules' },
      },
      {
        id: 'noc-incidents',
        type: 'number',
        title: 'Open problems',
        x: 6,
        y: 0,
        w: 3,
        h: 2,
        config: { kpiKey: 'open_incidents' },
      },
      {
        id: 'noc-mps',
        type: 'number',
        title: 'Metrics / sec',
        x: 9,
        y: 0,
        w: 3,
        h: 2,
        config: { kpiKey: 'metrics_per_sec' },
      },
      {
        id: 'noc-cpu',
        type: 'chart',
        title: 'Fleet CPU trend (%)',
        x: 0,
        y: 2,
        w: 6,
        h: 3,
        config: {
          metricName: 'system.cpu.utilization',
          chartStyle: 'bar',
          unit: '%',
        },
      },
      {
        id: 'noc-problems',
        type: 'problem_list',
        title: 'Live incident queue',
        x: 6,
        y: 2,
        w: 6,
        h: 3,
        config: { limit: 8 },
      },
    ],
  },
];

function buildDemoSeries(base: number, amplitude: number, count = 16): DashboardMetricPoint[] {
  const now = Date.now();
  const points: DashboardMetricPoint[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const ts = new Date(now - i * 3 * 60 * 1000).toISOString();
    const wave = Math.sin(i * 0.7) * amplitude;
    const value = Math.round((base + wave) * 10) / 10;
    points.push({ timestamp: ts, value: Math.max(0, value), host_id: 'prod-core-01', group: 'production' });
  }
  return points;
}

export const DEMO_LIVE_DATA: DashboardLiveData = {
  hosts: [
    {
      host_id: 'prod-core-01',
      hostname: 'prod-core-01',
      status: 'online',
      host_type: 'agent',
      group: 'production',
      os: 'Ubuntu 24.04',
      cpu_pct: 42.5,
      mem_pct: 61.2,
      disk_pct: 54.0,
      last_seen: new Date().toISOString(),
    },
    {
      host_id: 'prod-core-02',
      hostname: 'prod-core-02',
      status: 'degraded',
      host_type: 'agent',
      group: 'production',
      os: 'Ubuntu 24.04',
      cpu_pct: 84.1,
      mem_pct: 78.4,
      disk_pct: 69.3,
      last_seen: new Date().toISOString(),
    },
    {
      host_id: 'db-replica-01',
      hostname: 'db-replica-01',
      status: 'online',
      host_type: 'ssh',
      group: 'databases',
      os: 'RHEL 9',
      cpu_pct: 37.8,
      mem_pct: 81.9,
      disk_pct: 72.1,
      last_seen: new Date().toISOString(),
    },
    {
      host_id: 'edge-gw-01',
      hostname: 'edge-gw-01',
      status: 'online',
      host_type: 'snmp',
      group: 'network',
      os: 'IOS-XE',
      cpu_pct: 24.0,
      mem_pct: 44.5,
      disk_pct: 31.0,
      last_seen: new Date().toISOString(),
    },
  ],
  incidents: [
    {
      id: 'inc-demo-101',
      title: 'High CPU utilization on prod-core-02',
      severity: 'warning',
      status: 'open',
      host_id: 'prod-core-02',
      group: 'production',
      service: 'payments-worker',
      created_at: new Date(Date.now() - 18 * 60 * 1000).toISOString(),
    },
    {
      id: 'inc-demo-102',
      title: 'Elevated memory pressure on db-replica-01',
      severity: 'critical',
      status: 'open',
      host_id: 'db-replica-01',
      group: 'databases',
      service: 'postgres-replica',
      created_at: new Date(Date.now() - 42 * 60 * 1000).toISOString(),
    },
  ],
  overview: {
    active_hosts: 4,
    online_hosts: 3,
    open_incidents: 2,
    firing_rules: 2,
    metrics_per_sec: 1240,
  },
  seriesByMetric: {
    'system.cpu.utilization': buildDemoSeries(48, 16),
    'system.memory.utilization': buildDemoSeries(66, 9),
    'system.network.io': buildDemoSeries(185, 42),
  },
  fetchedAt: new Date().toISOString(),
};

export const DEMO_DASHBOARDS: DashboardRecord[] = [
  {
    id: 'demo-dash-server-overview',
    name: 'Server overview (Demo)',
    description: 'Demo mode preview of the Server overview template.',
    visibility: 'workspace',
    team_id: null,
    owner_label: 'Demo Operator',
    time_range: '1h',
    variables: { host: 'all', group: 'all' },
    widgets: DEMO_TEMPLATES[0].widgets,
    current_version: 1,
    template_key: 'server_overview',
    can_edit: true,
    created_at: new Date(Date.now() - 86400 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: 'demo-dash-noc-wall',
    name: 'NOC wall (Demo)',
    description: 'Demo mode preview of the NOC wallboard layout.',
    visibility: 'workspace',
    team_id: null,
    owner_label: 'Demo Operator',
    time_range: '15m',
    variables: { host: 'all', group: 'all' },
    widgets: DEMO_TEMPLATES[3].widgets,
    current_version: 1,
    template_key: 'noc_wall',
    can_edit: true,
    created_at: new Date(Date.now() - 43200 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  },
];

export const DEMO_REPORTS: ScheduledReportRecord[] = [
  {
    id: 'demo-report-weekly-health',
    name: 'Weekly fleet health summary',
    report_type: 'weekly_health',
    format: 'pdf',
    cadence: 'weekly',
    recipients: ['ops@example.local'],
    enabled: true,
    dashboard_id: 'demo-dash-server-overview',
    last_run_at: new Date(Date.now() - 6 * 3600 * 1000).toISOString(),
    created_at: new Date(Date.now() - 7 * 86400 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: 'demo-report-capacity-csv',
    name: 'Capacity utilization export',
    report_type: 'capacity',
    format: 'csv',
    cadence: 'monthly',
    recipients: ['capacity@example.local'],
    enabled: true,
    dashboard_id: null,
    last_run_at: null,
    created_at: new Date(Date.now() - 3 * 86400 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  },
];
