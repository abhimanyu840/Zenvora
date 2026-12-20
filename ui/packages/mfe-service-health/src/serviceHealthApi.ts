import { ApiError, apiFetch } from '@zenvora/shell';

export type ServiceTier = 'critical' | 'standard' | 'internal';
export type ServiceHealthStatus = 'healthy' | 'degraded' | 'critical' | 'no_data';

export type SliIndicator = 'availability' | 'latency' | 'errors';
export type SliComparator = '<=' | '>=' | '<' | '>';
export type BudgetStatus = 'healthy' | 'warning' | 'breached' | 'no_data';

export type CapacityMetricKind = 'disk' | 'cpu' | 'memory';
export type ForecastStatus =
  | 'critical'
  | 'warning'
  | 'healthy'
  | 'stable'
  | 'insufficient_data';

export type ChangeEventType =
  | 'deploy'
  | 'config'
  | 'schema'
  | 'rollback'
  | 'maintenance'
  | 'other';

export interface ServiceDefinition {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  description: string;
  owner: string;
  tier: ServiceTier;
  entity_ids: string[];
  host_ids: string[];
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  health_status?: ServiceHealthStatus;
  open_problems?: number;
  critical_problems?: number;
  slo_count?: number;
  slos_healthy?: number;
  slos_warning?: number;
  slos_breached?: number;
  slos_no_data?: number;
  slo_compliance_pct?: number | null;
}

export interface ServiceCreateInput {
  name: string;
  slug?: string | null;
  description?: string;
  owner?: string;
  tier?: ServiceTier;
  entity_ids?: string[];
  host_ids?: string[];
}

export interface ServiceUpdateInput {
  name?: string;
  description?: string;
  owner?: string;
  tier?: ServiceTier;
  entity_ids?: string[];
  host_ids?: string[];
}

export interface ServiceSlo {
  id: string;
  tenant_id: string;
  service_id: string;
  service_name: string;
  name: string;
  indicator: SliIndicator;
  target_pct: number;
  window_days: 1 | 7 | 30;
  metric_name: string;
  threshold_value: number | null;
  comparator: SliComparator;
  enabled: boolean;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface SloCreateInput {
  service_id: string;
  name: string;
  indicator: SliIndicator;
  target_pct: number;
  window_days: 1 | 7 | 30;
  metric_name?: string;
  threshold_value?: number | null;
  comparator?: SliComparator;
  enabled?: boolean;
}

export interface SloUpdateInput {
  name?: string;
  indicator?: SliIndicator;
  target_pct?: number;
  window_days?: 1 | 7 | 30;
  metric_name?: string;
  threshold_value?: number | null;
  comparator?: SliComparator;
  enabled?: boolean;
}

export interface SloEvaluation {
  slo: ServiceSlo;
  observed_pct: number | null;
  good_buckets: number;
  total_buckets: number;
  budget_total_pct: number;
  budget_consumed_pct: number | null;
  error_budget_remaining_pct: number | null;
  burn_rate: number | null;
  status: BudgetStatus;
  evaluated_at: string;
}

export interface CapacityProjectionPoint {
  day: number;
  projected_pct: number;
  low_pct?: number;
  high_pct?: number;
}

export interface CapacityForecastItem {
  host_id: string;
  metric: CapacityMetricKind;
  metric_name: string;
  status: ForecastStatus;
  current_pct: number | null;
  slope_per_day: number | null;
  r_squared: number | null;
  days_to_full: number | null;
  days_to_full_low: number | null;
  days_to_full_high: number | null;
  sample_count: number;
  span_days: number;
  summary_text: string;
  projection: CapacityProjectionPoint[];
}

export interface CapacityForecastResponse {
  metric: CapacityMetricKind;
  metric_name: string;
  window_days: number;
  horizon_days: number;
  forecasts: CapacityForecastItem[];
}

export interface ChangeEvent {
  id: string;
  tenant_id: string;
  service_id: string | null;
  service_name: string;
  host_id: string;
  event_type: ChangeEventType;
  title: string;
  version: string;
  source: string;
  actor: string;
  environment: string;
  occurred_at: string;
  metadata: Record<string, unknown>;
  created_by: string | null;
  created_at: string | null;
}

export interface ChangeEventCreateInput {
  service_id?: string | null;
  host_id?: string;
  event_type?: ChangeEventType;
  title: string;
  version?: string;
  source?: string;
  actor?: string;
  environment?: string;
  occurred_at?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ChangeCorrelationDetail {
  change_id: string;
  title: string;
  event_type: ChangeEventType;
  version: string;
  occurred_at: string;
  delta_minutes: number;
  annotation: string;
  match_reason?: string;
}

export interface IncidentCorrelation {
  incident_id: string;
  title: string;
  status: string;
  severity: string;
  host_id: string;
  created_at: string;
  annotations: string[];
  correlations: ChangeCorrelationDetail[];
}

export interface ChangeCorrelationsResponse {
  before_minutes: number;
  after_minutes: number;
  items: IncidentCorrelation[];
}

export interface ExecutiveRiskItem {
  kind: 'slo' | 'capacity';
  title: string;
  severity: 'critical' | 'warning';
  detail: string;
}

export interface ExecutiveTrendPoint {
  date: string;
  incidents_opened: number;
  changes_recorded: number;
}

export interface ExecutiveSummary {
  workspace_name: string;
  generated_at: string;
  services_total: number;
  services_healthy: number;
  services_degraded: number;
  services_critical: number;
  services_no_data: number;
  slos_total: number;
  slos_evaluated: number;
  slos_healthy: number;
  slos_warning: number;
  slos_breached: number;
  availability_avg_pct: number | null;
  target_avg_pct: number | null;
  open_problems_total: number;
  problems_by_severity: Record<string, number>;
  top_risks: ExecutiveRiskItem[];
  trend: ExecutiveTrendPoint[];
  services: ServiceDefinition[];
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * and applies RFC-4180 CSV escaping.
 * [HUMAN REVIEW] Matches mfe-dashboards/src/exportUtils.ts CSV injection mitigation.
 */
export function sanitizeCsvCell(value: unknown): string {
  let str: string;
  if (value === null || value === undefined) {
    str = '';
  } else if (typeof value === 'string') {
    str = value;
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    str = String(value);
  } else {
    try {
      str = JSON.stringify(value) ?? '';
    } catch {
      str = String(value);
    }
  }
  const safe = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export async function listServices(token: string): Promise<ServiceDefinition[]> {
  const res = await apiFetch<{ services: ServiceDefinition[] }>('/api/v1/services', token);
  return Array.isArray(res.services) ? res.services : [];
}

export async function createService(
  token: string,
  payload: ServiceCreateInput,
): Promise<ServiceDefinition> {
  const res = await apiFetch<{ service: ServiceDefinition }>('/api/v1/services', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.service;
}

export async function updateService(
  token: string,
  serviceId: string,
  payload: ServiceUpdateInput,
): Promise<ServiceDefinition> {
  const res = await apiFetch<{ service: ServiceDefinition }>(
    `/api/v1/services/${encodeURIComponent(serviceId)}`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
  return res.service;
}

export async function deleteService(token: string, serviceId: string): Promise<void> {
  await apiFetch<{ deleted: boolean; id: string }>(
    `/api/v1/services/${encodeURIComponent(serviceId)}`,
    token,
    { method: 'DELETE' },
  );
}

export async function listSlos(
  token: string,
  options: { serviceId?: string; includeEvaluation?: boolean } = {},
): Promise<SloEvaluation[]> {
  const params = new URLSearchParams();
  if (options.serviceId) {
    params.set('service_id', options.serviceId);
  }
  params.set('include_evaluation', String(options.includeEvaluation ?? true));
  const query = params.toString();
  const res = await apiFetch<{ slos: SloEvaluation[] }>(
    `/api/v1/slos${query ? `?${query}` : ''}`,
    token,
  );
  return Array.isArray(res.slos) ? res.slos : [];
}

export async function createSlo(token: string, payload: SloCreateInput): Promise<ServiceSlo> {
  const res = await apiFetch<{ slo: ServiceSlo }>('/api/v1/slos', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.slo;
}

export async function updateSlo(
  token: string,
  sloId: string,
  payload: SloUpdateInput,
): Promise<ServiceSlo> {
  const res = await apiFetch<{ slo: ServiceSlo }>(
    `/api/v1/slos/${encodeURIComponent(sloId)}`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
  return res.slo;
}

export async function deleteSlo(token: string, sloId: string): Promise<void> {
  await apiFetch<{ deleted: boolean; id: string }>(
    `/api/v1/slos/${encodeURIComponent(sloId)}`,
    token,
    { method: 'DELETE' },
  );
}

export async function getSloEvaluation(token: string, sloId: string): Promise<SloEvaluation> {
  const res = await apiFetch<{ evaluation: SloEvaluation }>(
    `/api/v1/slos/${encodeURIComponent(sloId)}/evaluation`,
    token,
  );
  return res.evaluation;
}

export async function listCapacityForecasts(
  token: string,
  options: {
    windowDays?: 7 | 14 | 30;
    horizonDays?: number;
    metric?: CapacityMetricKind;
    limit?: number;
  } = {},
): Promise<CapacityForecastResponse> {
  const params = new URLSearchParams();
  if (options.windowDays !== undefined) params.set('window_days', String(options.windowDays));
  if (options.horizonDays !== undefined) params.set('horizon_days', String(options.horizonDays));
  if (options.metric) params.set('metric', options.metric);
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  const query = params.toString();
  return apiFetch<CapacityForecastResponse>(
    `/api/v1/capacity/forecasts${query ? `?${query}` : ''}`,
    token,
  );
}

export async function listChanges(
  token: string,
  options: { serviceId?: string; hostId?: string } = {},
): Promise<ChangeEvent[]> {
  const params = new URLSearchParams();
  if (options.serviceId) params.set('service_id', options.serviceId);
  if (options.hostId) params.set('host_id', options.hostId);
  const query = params.toString();
  const res = await apiFetch<{ changes: ChangeEvent[] }>(
    `/api/v1/changes${query ? `?${query}` : ''}`,
    token,
  );
  return Array.isArray(res.changes) ? res.changes : [];
}

export async function createChange(
  token: string,
  payload: ChangeEventCreateInput,
): Promise<ChangeEvent> {
  const res = await apiFetch<{ change: ChangeEvent }>('/api/v1/changes', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.change;
}

export async function deleteChange(token: string, changeId: string): Promise<void> {
  await apiFetch<{ deleted: boolean; id: string }>(
    `/api/v1/changes/${encodeURIComponent(changeId)}`,
    token,
    { method: 'DELETE' },
  );
}

export async function listChangeCorrelations(
  token: string,
  options: { beforeMinutes?: number; afterMinutes?: number } = {},
): Promise<ChangeCorrelationsResponse> {
  const params = new URLSearchParams();
  if (options.beforeMinutes !== undefined) {
    params.set('before_minutes', String(options.beforeMinutes));
  }
  if (options.afterMinutes !== undefined) {
    params.set('after_minutes', String(options.afterMinutes));
  }
  const query = params.toString();
  return apiFetch<ChangeCorrelationsResponse>(
    `/api/v1/changes/correlations${query ? `?${query}` : ''}`,
    token,
  );
}

export async function getExecutiveSummary(token: string): Promise<ExecutiveSummary> {
  return apiFetch<ExecutiveSummary>('/api/v1/services/executive-summary', token);
}

export async function downloadExecutiveExport(
  token: string,
  format: 'pdf' | 'csv',
): Promise<void> {
  const url = `/api/v1/services/executive-summary/export?format=${encodeURIComponent(format)}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!response.ok) {
    throw new ApiError(response.status, `Export failed (HTTP ${response.status})`);
  }
  const blob = await response.blob();
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `zenvora-executive-summary.${format}`;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
