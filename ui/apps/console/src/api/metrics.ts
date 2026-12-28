import { fetchEventSource } from '@microsoft/fetch-event-source';

export type TimeWindow = '15m' | '1h' | '6h';

export type StreamStatus = 'connecting' | 'live' | 'error';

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
}

interface MetricsQueryResponse {
  tenant_id?: string;
  metric_name?: string;
  window?: string;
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
        // Ignore malformed SSE payloads rather than crashing the stream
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
