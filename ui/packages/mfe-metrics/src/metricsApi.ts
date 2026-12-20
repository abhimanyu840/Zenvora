import { fetchEventSource } from '@microsoft/fetch-event-source';
import { ApiError, apiFetch } from '@zenvora/shell';

export type TimeWindow = '5m' | '15m' | '1h' | '6h' | '24h' | '7d' | '30d' | 'custom';
export type StreamStatus = 'connecting' | 'live' | 'error';
export type StreamSource = 'gateway' | 'clickhouse';
export type PromqlAggregation = 'none' | 'avg' | 'sum' | 'min' | 'max' | 'p95';
export type GroupByMode = 'none' | 'host' | 'tag';
export type AutoRefreshInterval = 0 | 10 | 30 | 60;
export type ResultViewMode = 'range' | 'table' | 'instant';

export interface TargetFilterState {
  hosts: string[];
  groups: string[];
  tags: string[];
}

export interface MetricTargetOption {
  host_id: string;
  hostname: string;
  host_type: string;
  group?: string | null;
  tags: Record<string, string>;
}

export interface MetricThresholdLine {
  id: string;
  name: string;
  operator: string;
  threshold: number;
  severity: string;
}

export interface MetricChangeMarker {
  id: string;
  timestampMs: number;
  label: string;
  category: 'deploy' | 'config' | 'audit';
}

export interface MetricPoint {
  timestamp: string;
  value: number;
  host_id: string;
  metric_name: string;
  unit: string;
}

export interface MetricsQueryParams {
  metric_name: string;
  host_id?: string;
  window: TimeWindow;
}

export interface MetricsStreamParams {
  metric_name: string;
  host_id?: string;
  since?: string;
  source?: StreamSource;
}

export interface PromqlMatrixSeries {
  metric: Record<string, string>;
  values: [number, string][];
}

export interface PromqlVectorSample {
  metric: Record<string, string>;
  value: [number, string];
}

export interface PromqlQueryRangeResponse {
  status: 'success' | 'error';
  data?: {
    resultType: 'matrix';
    result: PromqlMatrixSeries[];
  };
  errorType?: string;
  error?: string;
}

export interface PromqlQueryResponse {
  status: 'success' | 'error';
  data?: {
    resultType: 'vector';
    result: PromqlVectorSample[];
  };
  errorType?: string;
  error?: string;
}

interface PromqlLabelsResponse {
  status: 'success' | 'error';
  data?: string[];
  error?: string;
}

interface PromqlSeriesResponse {
  status: 'success' | 'error';
  data?: Record<string, string>[];
  error?: string;
}

interface MetricsQueryResponse {
  points?: MetricPoint[];
}

function buildSearchParams(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, value);
    }
  }
  return search.toString();
}

export function buildPromqlExpression(opts: {
  metric: string;
  aggregation: PromqlAggregation;
  hostId?: string;
  byLabel?: string;
}): string {
  const metricName = opts.metric.trim() || 'system.cpu.utilization';
  const host = opts.hostId?.trim();
  const matcher = host ? `{host_id="${host.replace(/"/g, '\\"')}"}` : '';
  const selector = `${metricName}${matcher}`;
  if (opts.aggregation === 'none') {
    return selector;
  }
  const byLabel = opts.byLabel?.trim();
  const byClause = byLabel ? ` by (${byLabel})` : '';
  if (opts.aggregation === 'p95') {
    return `quantile${byClause}(0.95, ${selector})`;
  }
  return `${opts.aggregation}${byClause}(${selector})`;
}

function escapePromqlLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapePromqlRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '\\"');
}

export function buildMetricsPromql(opts: {
  metric: string;
  aggregation: PromqlAggregation;
  groupBy: GroupByMode;
  groupTagKey?: string;
  targets: TargetFilterState;
  resolvedHostIds?: string[];
}): string {
  const metricName = opts.metric.trim() || 'system.cpu.utilization';
  const matchers: string[] = [];

  const rawHosts = opts.resolvedHostIds?.length ? opts.resolvedHostIds : opts.targets.hosts;
  const hostIds = Array.from(
    new Set(rawHosts.map((h) => h.trim()).filter((h) => h.length > 0)),
  );

  if (hostIds.length === 1) {
    matchers.push(`host_id="${escapePromqlLiteral(hostIds[0])}"`);
  } else if (hostIds.length > 1) {
    const joined = hostIds.map(escapePromqlRegex).join('|');
    matchers.push(`host_id=~"${joined}"`);
  }

  for (const rawTag of opts.targets.tags) {
    const eqIdx = rawTag.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = rawTag.slice(0, eqIdx).trim();
    const val = rawTag.slice(eqIdx + 1).trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) || !val) {
      continue;
    }
    matchers.push(`${key}="${escapePromqlLiteral(val)}"`);
  }

  const selector = matchers.length > 0 ? `${metricName}{${matchers.join(', ')}}` : metricName;

  if (opts.aggregation === 'none') {
    return selector;
  }

  const groupLabel =
    opts.groupBy === 'host'
      ? 'host_id'
      : opts.groupBy === 'tag'
        ? (opts.groupTagKey?.trim() || 'env')
        : '';
  const byClause = groupLabel ? ` by (${groupLabel})` : '';

  if (opts.aggregation === 'p95') {
    return `quantile${byClause}(0.95, ${selector})`;
  }

  return `${opts.aggregation}${byClause}(${selector})`;
}

export function computeTimeBounds(
  window: TimeWindow,
  customStartIso?: string,
  customEndIso?: string,
): { startSec: number; endSec: number; stepSec: number; durationSec: number } {
  const nowSec = Math.floor(Date.now() / 1000);

  if (window === 'custom' && customStartIso && customEndIso) {
    const parsedStart = Math.floor(Date.parse(customStartIso) / 1000);
    const parsedEnd = Math.floor(Date.parse(customEndIso) / 1000);
    if (Number.isFinite(parsedStart) && Number.isFinite(parsedEnd) && parsedEnd > parsedStart) {
      const durationSec = Math.max(60, parsedEnd - parsedStart);
      const stepSec = Math.max(15, Math.ceil(durationSec / 240));
      return { startSec: parsedStart, endSec: parsedEnd, stepSec, durationSec };
    }
  }

  const presetMap: Record<Exclude<TimeWindow, 'custom'>, { durationSec: number; stepSec: number }> = {
    '5m': { durationSec: 300, stepSec: 15 },
    '15m': { durationSec: 900, stepSec: 30 },
    '1h': { durationSec: 3600, stepSec: 60 },
    '6h': { durationSec: 21600, stepSec: 300 },
    '24h': { durationSec: 86400, stepSec: 900 },
    '7d': { durationSec: 604800, stepSec: 3600 },
    '30d': { durationSec: 2592000, stepSec: 14400 },
  };

  const preset = window === 'custom' ? presetMap['1h'] : presetMap[window];
  return {
    startSec: nowSec - preset.durationSec,
    endSec: nowSec,
    stepSec: preset.stepSec,
    durationSec: preset.durationSec,
  };
}

export async function fetchPromqlQuery(
  params: { query: string; time?: string },
  token: string,
  signal?: AbortSignal,
): Promise<PromqlVectorSample[]> {
  const qs = buildSearchParams({
    query: params.query,
    time: params.time,
  });
  const payload = await apiFetch<PromqlQueryResponse>(`/api/v1/query?${qs}`, token, {
    method: 'GET',
    signal,
  });
  if (payload.status === 'error') {
    throw new Error(payload.error ?? 'PromQL instant query failed');
  }
  return payload.data?.result ?? [];
}

export async function fetchPromqlQueryRange(
  params: { query: string; start: string; end: string; step: string },
  token: string,
  signal?: AbortSignal,
): Promise<PromqlMatrixSeries[]> {
  const qs = buildSearchParams({
    query: params.query,
    start: params.start,
    end: params.end,
    step: params.step,
  });
  const payload = await apiFetch<PromqlQueryRangeResponse>(`/api/v1/query_range?${qs}`, token, {
    method: 'GET',
    signal,
  });
  if (payload.status === 'error') {
    throw new Error(payload.error ?? 'PromQL range query failed');
  }
  return payload.data?.result ?? [];
}

export async function fetchPromqlLabels(
  token: string,
  signal?: AbortSignal,
  matchExpr?: string,
): Promise<string[]> {
  const qs = matchExpr?.trim()
    ? `?${new URLSearchParams({ 'match[]': matchExpr.trim() }).toString()}`
    : '';
  const payload = await apiFetch<PromqlLabelsResponse>(`/api/v1/labels${qs}`, token, {
    method: 'GET',
    signal,
  });
  if (payload.status === 'error') {
    throw new Error(payload.error ?? 'PromQL labels query failed');
  }
  return Array.isArray(payload.data) ? payload.data : [];
}

export async function fetchPromqlSeries(
  matchExpr: string,
  token: string,
  signal?: AbortSignal,
): Promise<Record<string, string>[]> {
  const trimmed = matchExpr.trim();
  const qs = trimmed
    ? `?${new URLSearchParams({ 'match[]': trimmed }).toString()}`
    : '';
  const payload = await apiFetch<PromqlSeriesResponse>(`/api/v1/series${qs}`, token, {
    method: 'GET',
    signal,
  });
  if (payload.status === 'error') {
    throw new Error(payload.error ?? 'PromQL series query failed');
  }
  return Array.isArray(payload.data) ? payload.data : [];
}

export async function fetchPromqlLabelValues(
  labelName: string,
  token: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const encodedName = encodeURIComponent(labelName);
  const payload = await apiFetch<PromqlLabelsResponse>(
    `/api/v1/label/${encodedName}/values`,
    token,
    {
      method: 'GET',
      signal,
    },
  );
  if (payload.status === 'error') {
    throw new Error(payload.error ?? `PromQL label values query failed for ${labelName}`);
  }
  return Array.isArray(payload.data) ? payload.data : [];
}

export async function fetchMetricsQuery(
  params: MetricsQueryParams,
  token: string,
  signal?: AbortSignal,
): Promise<MetricPoint[]> {
  const qs = buildSearchParams({
    metric_name: params.metric_name,
    host_id: params.host_id,
    window: params.window,
  });

  const response = await fetch(`/api/v1/metrics/query?${qs}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Metrics query failed: HTTP ${response.status}`);
  }

  const payload = (await response.json()) as MetricsQueryResponse | MetricPoint[];
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.points) ? payload.points : [];
}

export async function streamMetrics(
  params: MetricsStreamParams,
  token: string,
  onSample: (point: MetricPoint) => void,
  onStatus: (status: StreamStatus) => void,
  signal: AbortSignal,
): Promise<void> {
  const qs = buildSearchParams({
    metric_name: params.metric_name,
    host_id: params.host_id,
    since: params.since,
    source: params.source,
  });

  onStatus('connecting');

  await fetchEventSource(`/api/v1/metrics/stream?${qs}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    },
    signal,
    async onopen(response) {
      if (response.ok) {
        onStatus('live');
        return;
      }
      onStatus('error');
      throw new Error(`SSE stream failed to open: HTTP ${response.status}`);
    },
    onmessage(event) {
      if (event.event !== 'sample' || !event.data) {
        return;
      }
      try {
        const point = JSON.parse(event.data) as MetricPoint;
        onSample(point);
      } catch {
        // Ignore malformed SSE payloads
      }
    },
    onerror(err) {
      if (signal.aborted) {
        return;
      }
      onStatus('error');
      throw err;
    },
    onclose() {
      if (!signal.aborted) {
        onStatus('error');
      }
    },
  });
}

interface HostsApiResponse {
  hosts?: Array<{
    host_id?: string;
    hostname?: string;
    host_type?: string;
    group?: string | null;
    tags?: Record<string, string>;
  }>;
}

export async function fetchMetricTargets(
  token: string,
  signal?: AbortSignal,
): Promise<MetricTargetOption[]> {
  const payload = await apiFetch<HostsApiResponse>('/api/v1/hosts', token, {
    method: 'GET',
    signal,
  });
  if (!Array.isArray(payload?.hosts)) {
    return [];
  }
  return payload.hosts
    .filter((h) => typeof h.host_id === 'string' && h.host_id.length > 0)
    .map((h) => ({
      host_id: h.host_id as string,
      hostname: h.hostname || (h.host_id as string),
      host_type: h.host_type || 'agent',
      group: h.group ?? null,
      tags: h.tags && typeof h.tags === 'object' ? h.tags : {},
    }));
}

interface AlertRulesApiResponse {
  rules?: Array<{
    id?: string;
    rule_id?: string;
    name?: string;
    metric_name?: string;
    operator?: string;
    threshold?: number;
    severity?: string;
    enabled?: boolean;
  }>;
}

export async function fetchMetricThresholds(
  metricName: string,
  token: string,
  signal?: AbortSignal,
): Promise<MetricThresholdLine[]> {
  const payload = await apiFetch<AlertRulesApiResponse>('/api/v1/alerts/rules', token, {
    method: 'GET',
    signal,
  });
  if (!Array.isArray(payload?.rules)) {
    return [];
  }
  return payload.rules
    .filter(
      (r) =>
        r.enabled !== false &&
        r.metric_name === metricName &&
        typeof r.threshold === 'number' &&
        Number.isFinite(r.threshold),
    )
    .map((r, idx) => ({
      id: r.id || r.rule_id || `rule-${idx}`,
      name: r.name || `${metricName} ${r.operator || '>'} ${r.threshold}`,
      operator: r.operator || '>',
      threshold: r.threshold as number,
      severity: r.severity || 'warning',
    }));
}

interface AuditLogsApiResponse {
  logs?: Array<{
    id?: string;
    event_id?: string;
    timestamp?: string;
    created_at?: string;
    action?: string;
    resource_type?: string;
    summary?: string;
  }>;
  entries?: Array<{
    id?: string;
    event_id?: string;
    timestamp?: string;
    created_at?: string;
    action?: string;
    resource_type?: string;
    summary?: string;
  }>;
}

export async function fetchMetricChangeMarkers(
  startSec: number,
  endSec: number,
  token: string,
  signal?: AbortSignal,
): Promise<MetricChangeMarker[]> {
  try {
    const payload = await apiFetch<AuditLogsApiResponse>('/api/v1/audit-logs?limit=50', token, {
      method: 'GET',
      signal,
    });
    const rows = Array.isArray(payload?.logs)
      ? payload.logs
      : Array.isArray(payload?.entries)
        ? payload.entries
        : Array.isArray(payload)
          ? (payload as unknown as NonNullable<AuditLogsApiResponse['logs']>)
          : [];

    const startMs = startSec * 1000;
    const endMs = endSec * 1000;
    const markers: MetricChangeMarker[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const tsStr = row.timestamp || row.created_at;
      if (!tsStr) {
        continue;
      }
      const tsMs = Date.parse(tsStr);
      if (!Number.isFinite(tsMs) || tsMs < startMs || tsMs > endMs) {
        continue;
      }
      const action = (row.action || '').toLowerCase();
      const category: MetricChangeMarker['category'] = action.includes('deploy')
        ? 'deploy'
        : action.includes('config') || action.includes('rule') || action.includes('setting')
          ? 'config'
          : 'audit';
      markers.push({
        id: row.id || row.event_id || `change-${i}`,
        timestampMs: tsMs,
        label: row.summary || row.action || 'Workspace change',
        category,
      });
    }
    return markers;
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return [];
    }
    return [];
  }
}

export function translatePromqlError(rawError: string): string {
  const msg = rawError.trim();
  if (!msg) {
    return 'Enter a metric name or PromQL expression to run a query.';
  }
  const lower = msg.toLowerCase();
  if (lower.includes('unexpected character') || lower.includes('parse') || lower.includes('syntax')) {
    return `Query syntax issue: check quotes, curly braces { }, or parentheses ( ). (${msg})`;
  }
  if (lower.includes('unsupported aggregation') || lower.includes('unknown function')) {
    return 'That aggregation or function is not supported yet. Try avg, sum, min, max, count, rate, or quantile(0.95, ...).';
  }
  if (lower.includes('subquer')) {
    return 'Subqueries (nested range expressions like [5m:1m]) are not supported. Use a single range selector like [5m].';
  }
  if (lower.includes('tenant_id')) {
    return 'Workspace isolation (tenant_id) is applied automatically—do not add tenant_id filters manually.';
  }
  if (lower.includes('empty')) {
    return 'Enter a metric name or PromQL expression to run a query.';
  }
  return msg;
}
