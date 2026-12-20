import { apiFetch } from '@zenvora/shell';

export type TraceWindow = '15m' | '1h' | '6h' | '24h';
export type TraceStatusCode = 'OK' | 'ERROR' | 'UNSET';

export interface TraceSummary {
  trace_id: string;
  root_service: string;
  root_span_name: string;
  start_time: string;
  duration_ms: number;
  span_count: number;
  error_count: number;
  status_code: string;
}

export interface TraceSpan {
  trace_id: string;
  span_id: string;
  parent_span_id: string;
  service_name: string;
  span_name: string;
  span_kind: string;
  start_time: string;
  end_time: string;
  duration_ns: number;
  duration_ms: number;
  status_code: string;
  status_message: string;
  resource_attrs: Record<string, string>;
  span_attrs: Record<string, string>;
  events_json: string;
  pii_redacted?: boolean;
  redaction_counts?: Record<string, number>;
}

export interface TracesQueryParams {
  service_name?: string;
  status_code?: TraceStatusCode | '';
  min_duration_ms?: number;
  window?: TraceWindow;
  limit?: number;
  offset?: number;
}

export interface TracesListResponse {
  tenant_id: string;
  window: TraceWindow;
  limit: number;
  offset: number;
  total: number;
  count: number;
  items: TraceSummary[];
}

export interface TraceDetailResponse {
  tenant_id: string;
  trace_id: string;
  span_count: number;
  start_time: string;
  end_time: string;
  duration_ms: number;
  spans: TraceSpan[];
}

export async function fetchTraces(
  params: TracesQueryParams,
  token: string,
  signal?: AbortSignal,
): Promise<TracesListResponse> {
  const qs = new URLSearchParams();
  if (params.service_name?.trim()) {
    qs.set('service_name', params.service_name.trim());
  }
  if (params.status_code) {
    qs.set('status_code', params.status_code);
  }
  if (typeof params.min_duration_ms === 'number' && params.min_duration_ms >= 0) {
    qs.set('min_duration_ms', String(params.min_duration_ms));
  }
  if (params.window) {
    qs.set('window', params.window);
  }
  if (typeof params.limit === 'number') {
    qs.set('limit', String(params.limit));
  }
  if (typeof params.offset === 'number') {
    qs.set('offset', String(params.offset));
  }

  const query = qs.toString();
  const path = query ? `/api/v1/traces?${query}` : '/api/v1/traces';
  return apiFetch<TracesListResponse>(path, token, {
    method: 'GET',
    signal,
  });
}

export async function fetchTraceById(
  traceId: string,
  token: string,
  signal?: AbortSignal,
): Promise<TraceDetailResponse> {
  const path = `/api/v1/traces/${encodeURIComponent(traceId)}`;
  return apiFetch<TraceDetailResponse>(path, token, {
    method: 'GET',
    signal,
  });
}
