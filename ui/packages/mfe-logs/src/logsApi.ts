import { fetchEventSource } from '@microsoft/fetch-event-source';
import { apiFetch } from '@zenvora/shell';

export type LogSeverity = 'ALL' | 'FATAL' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' | 'TRACE';
export type LogLevel = Exclude<LogSeverity, 'ALL'>;
export type LogsWindow = '15m' | '1h' | '6h' | '24h' | 'custom';

export interface LogEntry {
  timestamp: string;
  host_id: string;
  severity: string;
  source?: string;
  body: string;
  attributes?: Record<string, string>;
  service?: string;
  pii_redacted?: boolean;
  attributes_redacted?: boolean;
  redaction_counts?: Record<string, number>;
}

export interface LogSummary {
  total: number;
  errors: number;
  warns: number;
  distinct_hosts: number;
  distinct_sources: number;
}

export interface LogHistogramBucket {
  bucket: string;
  fatal: number;
  error: number;
  warn: number;
  info: number;
  debug: number;
  trace: number;
}

export interface LogFacets {
  hosts: string[];
  sources: string[];
  services: string[];
}

export interface LogsQueryResult {
  tenant_id?: string;
  window?: string;
  logs: LogEntry[];
  summary: LogSummary;
  has_any_logs: boolean;
  facets: LogFacets;
  histogram: LogHistogramBucket[];
  truncated: boolean;
}

export interface LogsQueryParams {
  host_id?: string;
  severity?: LogSeverity | LogLevel[];
  search?: string;
  source?: string;
  service?: string;
  window?: LogsWindow;
  start?: string | null;
  end?: string | null;
  limit?: number;
}

export interface LogsStreamParams {
  host_id?: string;
  severity?: LogSeverity | LogLevel[];
  search?: string;
  source?: string;
  service?: string;
  since?: string;
}

export interface LogContextParams {
  host_id: string;
  timestamp: string;
  source?: string;
  before?: number;
  after?: number;
  window_seconds?: number;
}

export interface LogContextResult {
  tenant_id?: string;
  host_id: string;
  before: LogEntry[];
  after: LogEntry[];
}

export interface LogRevealPayload {
  host_id: string;
  timestamp: string;
  source?: string;
  reason: string;
}

export interface LogRevealResult {
  tenant_id: string;
  host_id: string;
  timestamp: string;
  source: string;
  body: string;
  attributes: Record<string, string>;
  audit_id: string;
}

interface RawLogsResponse {
  tenant_id?: string;
  window?: string;
  logs?: LogEntry[];
  summary?: Partial<LogSummary>;
  has_any_logs?: boolean;
  facets?: Partial<LogFacets>;
  histogram?: LogHistogramBucket[];
  truncated?: boolean;
}

function appendCommonQueryParams(
  qs: URLSearchParams,
  params: Pick<LogsQueryParams, 'host_id' | 'severity' | 'search' | 'source' | 'service'>,
): void {
  if (params.host_id?.trim()) {
    qs.set('host_id', params.host_id.trim());
  }
  if (Array.isArray(params.severity)) {
    const cleaned = params.severity.map((s) => s.trim()).filter(Boolean);
    if (cleaned.length > 0) {
      qs.set('severity', cleaned.join(','));
    }
  } else if (params.severity && params.severity !== 'ALL') {
    qs.set('severity', params.severity);
  }
  if (params.search?.trim()) {
    qs.set('search', params.search.trim());
  }
  if (params.source?.trim()) {
    qs.set('source', params.source.trim());
  }
  if (params.service?.trim()) {
    qs.set('service', params.service.trim());
  }
}

function summarizeEntries(entries: LogEntry[]): LogSummary {
  const hosts = new Set<string>();
  const sources = new Set<string>();
  let errors = 0;
  let warns = 0;
  for (const entry of entries) {
    const upper = entry.severity.toUpperCase();
    if (upper === 'ERROR' || upper === 'FATAL') {
      errors += 1;
    } else if (upper === 'WARN') {
      warns += 1;
    }
    if (entry.host_id) {
      hosts.add(entry.host_id);
    }
    if (entry.source) {
      sources.add(entry.source);
    }
  }
  return {
    total: entries.length,
    errors,
    warns,
    distinct_hosts: hosts.size,
    distinct_sources: sources.size,
  };
}

function normalizeQueryResult(payload: RawLogsResponse | LogEntry[]): LogsQueryResult {
  if (Array.isArray(payload)) {
    return {
      logs: payload,
      summary: summarizeEntries(payload),
      has_any_logs: payload.length > 0,
      facets: { hosts: [], sources: [], services: [] },
      histogram: [],
      truncated: false,
    };
  }

  const logs = Array.isArray(payload.logs) ? payload.logs : [];
  const fallbackSummary = summarizeEntries(logs);
  const summary: LogSummary = {
    total: typeof payload.summary?.total === 'number' ? payload.summary.total : fallbackSummary.total,
    errors:
      typeof payload.summary?.errors === 'number' ? payload.summary.errors : fallbackSummary.errors,
    warns:
      typeof payload.summary?.warns === 'number' ? payload.summary.warns : fallbackSummary.warns,
    distinct_hosts:
      typeof payload.summary?.distinct_hosts === 'number'
        ? payload.summary.distinct_hosts
        : fallbackSummary.distinct_hosts,
    distinct_sources:
      typeof payload.summary?.distinct_sources === 'number'
        ? payload.summary.distinct_sources
        : fallbackSummary.distinct_sources,
  };

  return {
    tenant_id: payload.tenant_id,
    window: payload.window,
    logs,
    summary,
    has_any_logs:
      typeof payload.has_any_logs === 'boolean' ? payload.has_any_logs : logs.length > 0,
    facets: {
      hosts: Array.isArray(payload.facets?.hosts) ? payload.facets.hosts : [],
      sources: Array.isArray(payload.facets?.sources) ? payload.facets.sources : [],
      services: Array.isArray(payload.facets?.services) ? payload.facets.services : [],
    },
    histogram: Array.isArray(payload.histogram) ? payload.histogram : [],
    truncated: typeof payload.truncated === 'boolean' ? payload.truncated : summary.total > logs.length,
  };
}

export async function fetchLogsQuery(
  params: LogsQueryParams,
  token: string,
  signal?: AbortSignal,
): Promise<LogsQueryResult> {
  const qs = new URLSearchParams();
  appendCommonQueryParams(qs, params);

  if (params.window && params.window !== 'custom') {
    qs.set('window', params.window);
  }
  if (params.start?.trim()) {
    qs.set('start', params.start.trim());
  }
  if (params.end?.trim()) {
    qs.set('end', params.end.trim());
  }
  if (params.limit) {
    qs.set('limit', String(params.limit));
  }

  const query = qs.toString();
  const path = query ? `/api/v1/logs/query?${query}` : '/api/v1/logs/query';
  const payload = await apiFetch<RawLogsResponse | LogEntry[]>(path, token, {
    method: 'GET',
    signal,
  });

  return normalizeQueryResult(payload);
}

/** Backward-compatible helper returning only the log entry array. */
export async function fetchLogs(
  params: LogsQueryParams,
  token: string,
  signal?: AbortSignal,
): Promise<LogEntry[]> {
  const result = await fetchLogsQuery(params, token, signal);
  return result.logs;
}

export async function streamLogs(
  params: LogsStreamParams,
  token: string,
  onEntries: (entries: LogEntry[]) => void,
  onError: (err: Error) => void,
  signal: AbortSignal,
): Promise<void> {
  const qs = new URLSearchParams();
  appendCommonQueryParams(qs, params);
  if (params.since?.trim()) {
    qs.set('since', params.since.trim());
  }

  const query = qs.toString();
  const url = query ? `/api/v1/logs/stream?${query}` : '/api/v1/logs/stream';

  await fetchEventSource(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    },
    signal,
    openWhenHidden: false,
    async onopen(response) {
      if (response.ok) {
        return;
      }
      const err = new Error(`Log stream failed to open: HTTP ${response.status}`);
      onError(err);
      throw err;
    },
    onmessage(event) {
      if (event.event !== 'log' || !event.data) {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as LogEntry | LogEntry[];
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        if (batch.length > 0) {
          onEntries(batch);
        }
      } catch {
        // Ignore malformed SSE payloads
      }
    },
    onerror(err) {
      if (signal.aborted) {
        return;
      }
      onError(err instanceof Error ? err : new Error(String(err)));
      throw err;
    },
  });
}

export async function fetchLogContext(
  params: LogContextParams,
  token: string,
  signal?: AbortSignal,
): Promise<LogContextResult> {
  const qs = new URLSearchParams();
  qs.set('host_id', params.host_id);
  qs.set('timestamp', params.timestamp);
  if (params.source?.trim()) {
    qs.set('source', params.source.trim());
  }
  if (typeof params.before === 'number') {
    qs.set('before', String(params.before));
  }
  if (typeof params.after === 'number') {
    qs.set('after', String(params.after));
  }
  if (typeof params.window_seconds === 'number') {
    qs.set('window_seconds', String(params.window_seconds));
  }

  return apiFetch<LogContextResult>(`/api/v1/logs/context?${qs.toString()}`, token, {
    method: 'GET',
    signal,
  });
}

export async function revealLogPii(
  payload: LogRevealPayload,
  token: string,
): Promise<LogRevealResult> {
  return apiFetch<LogRevealResult>('/api/v1/logs/reveal', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
