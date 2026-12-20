import { apiFetch } from '@zenvora/shell';

export type AlertAggregation = 'avg' | 'max' | 'min' | 'count';
export type AlertOperator = '>' | '>=' | '<' | '<=' | '==';
export type AlertSeverity = 'info' | 'warning' | 'critical';
export type AlertTargetType = 'all' | 'host' | 'group' | 'tag';
export type AlertRuleState = 'ok' | 'firing' | 'muted' | 'error';

export interface AlertRule {
  id: string;
  name: string;
  metric_name: string;
  aggregation: AlertAggregation;
  operator: AlertOperator;
  threshold: number;
  window_seconds: number;
  severity: AlertSeverity;
  enabled: boolean;
  description?: string;
  runbook_url?: string;
  target_type?: AlertTargetType;
  target_value?: string;
  channel_ids?: string[];
  owner?: string;
  last_triggered_at?: string | null;
  last_eval_at?: string | null;
  last_eval_error?: string | null;
  last_eval_error_code?: string | null;
  state?: AlertRuleState;
  warnings?: string[];
}

export interface CreateAlertRuleInput {
  name: string;
  metric_name: string;
  aggregation: AlertAggregation;
  operator: AlertOperator;
  threshold: number;
  window_seconds: number;
  severity: AlertSeverity;
  enabled?: boolean;
  description?: string;
  runbook_url?: string;
  target_type?: AlertTargetType;
  target_value?: string;
  channel_ids?: string[];
  owner?: string;
}

export type UpdateAlertRuleInput = Partial<CreateAlertRuleInput>;

export interface RulePreviewInput {
  metric_name: string;
  aggregation: AlertAggregation;
  operator: AlertOperator;
  threshold: number;
  window_seconds: number;
  target_type?: AlertTargetType;
  target_value?: string;
}

export interface RulePreviewPoint {
  timestamp: string;
  value: number;
}

export interface RulePreviewResponse {
  points: RulePreviewPoint[];
  would_fire_count: number;
  metric_found: boolean;
  data_points: number;
}

export type NotificationChannelType =
  | 'webhook'
  | 'email'
  | 'slack'
  | 'teams'
  | 'pagerduty'
  | 'servicenow'
  | 'jira';

export interface NotificationChannelConfig {
  recipient?: string;
  channel?: string;
  project_key?: string;
  routing_key_ref?: string;
  [key: string]: string | undefined;
}

// [HUMAN REVIEW] NotificationChannel stores secret_ref only (never raw API keys, tokens, or passwords).
export interface NotificationChannel {
  id: string;
  name: string;
  channel_type: NotificationChannelType;
  url: string;
  secret_ref?: string | null;
  config?: NotificationChannelConfig;
  enabled: boolean;
  last_test_status?: 'ok' | 'error' | null;
  last_tested_at?: string | null;
  last_test_error?: string | null;
}

export interface CreateChannelInput {
  name: string;
  channel_type: NotificationChannelType;
  url?: string;
  secret_ref?: string | null;
  config?: NotificationChannelConfig;
  enabled?: boolean;
}

export interface TestChannelResponse {
  ok: boolean;
  status: 'ok' | 'error';
  tested_at?: string;
  error?: string | null;
}

export interface FiringAlert {
  id: string;
  incident_id: string;
  rule_id?: string | null;
  rule_name?: string;
  title: string;
  severity: AlertSeverity;
  status: 'open' | 'acknowledged' | 'resolved';
  host_id?: string | null;
  summary?: string;
  impact_count?: number;
  since: string;
}

export type SilenceTargetType = 'all' | 'rule' | 'host' | 'group' | 'tag';

export interface AlertSilence {
  id: string;
  rule_id?: string | null;
  target_type: SilenceTargetType;
  target_value: string;
  reason: string;
  starts_at: string;
  ends_at: string;
  created_by?: string | null;
  cancelled_at?: string | null;
  created_at?: string;
}

export interface CreateSilenceInput {
  rule_id?: string | null;
  target_type: SilenceTargetType;
  target_value?: string;
  reason: string;
  starts_at?: string;
  ends_at: string;
}

interface RulesResponse {
  rules?: Array<AlertRule & { aggregation?: string }>;
}

interface ChannelsResponse {
  channels?: NotificationChannel[];
}

interface FiringAlertsResponse {
  alerts?: FiringAlert[];
  firing?: FiringAlert[];
}

interface SilencesResponse {
  silences?: AlertSilence[];
}

export function isSafeRunbookUrl(url?: string | null): boolean {
  if (!url) {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeAlertRule(
  raw: Omit<AlertRule, 'aggregation'> & { aggregation?: string },
): AlertRule {
  let aggregation: AlertAggregation = 'avg';
  if (
    raw.aggregation === 'avg' ||
    raw.aggregation === 'max' ||
    raw.aggregation === 'min' ||
    raw.aggregation === 'count'
  ) {
    aggregation = raw.aggregation;
  } else if (raw.aggregation === 'sum') {
    aggregation = 'avg';
  }
  return {
    ...raw,
    aggregation,
  };
}

export async function fetchAlertRules(token: string, signal?: AbortSignal): Promise<AlertRule[]> {
  const payload = await apiFetch<
    RulesResponse | Array<AlertRule & { aggregation?: string }>
  >('/api/v1/alerts/rules', token, {
    method: 'GET',
    signal,
  });
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.rules)
      ? payload.rules
      : [];
  return list.map(normalizeAlertRule);
}

export async function createAlertRule(
  input: CreateAlertRuleInput,
  token: string,
): Promise<AlertRule> {
  const created = await apiFetch<AlertRule & { aggregation?: string }>(
    '/api/v1/alerts/rules',
    token,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return normalizeAlertRule(created);
}

export async function updateAlertRule(
  id: string,
  patch: UpdateAlertRuleInput,
  token: string,
): Promise<AlertRule> {
  const updated = await apiFetch<AlertRule & { aggregation?: string }>(
    `/api/v1/alerts/rules/${encodeURIComponent(id)}`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  );
  return normalizeAlertRule(updated);
}

export async function toggleAlertRule(
  id: string,
  enabled: boolean,
  token: string,
): Promise<AlertRule> {
  return updateAlertRule(id, { enabled }, token);
}

export async function deleteAlertRule(id: string, token: string): Promise<void> {
  await apiFetch<void>(`/api/v1/alerts/rules/${encodeURIComponent(id)}`, token, {
    method: 'DELETE',
  });
}

export async function previewAlertRule(
  input: RulePreviewInput,
  token: string,
  signal?: AbortSignal,
): Promise<RulePreviewResponse> {
  return apiFetch<RulePreviewResponse>('/api/v1/alerts/rules/preview', token, {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

export async function fetchChannels(
  token: string,
  signal?: AbortSignal,
): Promise<NotificationChannel[]> {
  const payload = await apiFetch<ChannelsResponse | NotificationChannel[]>(
    '/api/v1/alerts/channels',
    token,
    {
      method: 'GET',
      signal,
    },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.channels) ? payload.channels : [];
}

export async function createChannel(
  input: CreateChannelInput,
  token: string,
): Promise<NotificationChannel> {
  return apiFetch<NotificationChannel>('/api/v1/alerts/channels', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteChannel(id: string, token: string): Promise<void> {
  await apiFetch<void>(`/api/v1/alerts/channels/${encodeURIComponent(id)}`, token, {
    method: 'DELETE',
  });
}

export async function testChannel(id: string, token: string): Promise<TestChannelResponse> {
  return apiFetch<TestChannelResponse>(
    `/api/v1/alerts/channels/${encodeURIComponent(id)}/test`,
    token,
    {
      method: 'POST',
    },
  );
}

export async function fetchFiringAlerts(
  token: string,
  signal?: AbortSignal,
): Promise<FiringAlert[]> {
  const payload = await apiFetch<FiringAlertsResponse | FiringAlert[]>(
    '/api/v1/alerts/firing',
    token,
    {
      method: 'GET',
      signal,
    },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload.alerts)) {
    return payload.alerts;
  }
  return Array.isArray(payload.firing) ? payload.firing : [];
}

export async function acknowledgeFiringIncident(
  incidentId: string,
  token: string,
): Promise<{ id?: string; status?: string }> {
  return apiFetch<{ id?: string; status?: string }>(
    `/api/v1/incidents/${encodeURIComponent(incidentId)}/acknowledge`,
    token,
    {
      method: 'POST',
    },
  );
}

export async function fetchSilences(
  token: string,
  signal?: AbortSignal,
): Promise<AlertSilence[]> {
  const payload = await apiFetch<SilencesResponse | AlertSilence[]>(
    '/api/v1/alerts/silences',
    token,
    {
      method: 'GET',
      signal,
    },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.silences) ? payload.silences : [];
}

export async function createSilence(
  input: CreateSilenceInput,
  token: string,
): Promise<AlertSilence> {
  return apiFetch<AlertSilence>('/api/v1/alerts/silences', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function cancelSilence(id: string, token: string): Promise<void> {
  await apiFetch<void>(`/api/v1/alerts/silences/${encodeURIComponent(id)}`, token, {
    method: 'DELETE',
  });
}
