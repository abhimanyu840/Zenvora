import {
  apiFetch,
  ApiError,
  type ConnectorHealthItem,
  type DataSourceHealthItem,
  type OverviewResponse,
} from '@zenvora/shell';

export type AttentionItemKind = 'incident' | 'host' | 'source' | 'connector' | 'token';
export type AttentionSeverity = 'critical' | 'warning' | 'info';

export interface AttentionItem {
  id: string;
  kind: AttentionItemKind;
  severity: AttentionSeverity;
  title: string;
  impact: string;
  since: string | null;
  href: string;
  incidentId?: string;
  status?: string;
}

export interface RecentChangeItem {
  id: string;
  actor: string;
  action: string;
  resourceType: string;
  resourceId: string;
  createdAt: string;
}

export interface RecentChangesResult {
  status: 'ok' | 'forbidden' | 'error';
  items: RecentChangeItem[];
}

export interface RawIncident {
  id: string;
  title: string;
  severity: string;
  status: string;
  host_id?: string | null;
  service?: string | null;
  summary?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface RawHost {
  host_id: string;
  status: string;
  last_seen?: string | null;
  source?: string | null;
  metrics_per_sec?: number | null;
}

export interface RawToken {
  id: string;
  name?: string | null;
  expires_at?: string | null;
  revoked?: boolean;
  revoked_at?: string | null;
}

export interface AttentionFeedResult {
  items: AttentionItem[];
  incidentsBySeverity: Record<string, number>;
  latestHostSeenAt: string | null;
}

interface IncidentsApiResponse {
  incidents?: RawIncident[];
}

interface HostsApiResponse {
  hosts?: RawHost[];
}

interface TokensApiResponse {
  tokens?: RawToken[];
}

interface RawAuditLogEntry {
  id?: string | number;
  actor?: string | null;
  user_id?: string | null;
  action?: string | null;
  resource_type?: string | null;
  resource_id?: string | null;
  created_at?: string | null;
  timestamp?: string | null;
}

interface AuditLogsApiResponse {
  logs?: RawAuditLogEntry[];
  items?: RawAuditLogEntry[];
}

interface ScoredAttentionItem {
  score: number;
  sinceMs: number;
  item: AttentionItem;
}

const FOURTEEN_DAYS_MS = 14 * 86_400_000;
const MAX_ATTENTION_ITEMS = 10;

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) {
    return 0;
  }
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeIncidentSeverity(severity: string): AttentionSeverity {
  const lower = severity.toLowerCase();
  if (lower === 'critical' || lower === 'high' || lower === 'p1') {
    return 'critical';
  }
  if (lower === 'warning' || lower === 'warn' || lower === 'medium' || lower === 'p2') {
    return 'warning';
  }
  return 'info';
}

function isSubsystemFailing(status: string): 'error' | 'degraded' | null {
  const lower = status.toLowerCase();
  if (lower === 'error' || lower === 'critical') {
    return 'error';
  }
  if (lower === 'degraded') {
    return 'degraded';
  }
  return null;
}

export function rankAttentionItems(input: {
  incidents: RawIncident[];
  hosts: RawHost[];
  dataSources: DataSourceHealthItem[];
  connectors: ConnectorHealthItem[];
  tokens: RawToken[];
  nowMs?: number;
}): AttentionItem[] {
  const nowMs = input.nowMs ?? Date.now();
  const scored: ScoredAttentionItem[] = [];

  for (const inc of input.incidents) {
    if (inc.status.toLowerCase() !== 'open') {
      continue;
    }
    const severity = normalizeIncidentSeverity(inc.severity);
    const score = severity === 'critical' ? 100 : severity === 'warning' ? 70 : 20;
    const since = inc.created_at ?? inc.updated_at ?? null;
    const impactParts = [inc.service, inc.host_id, inc.summary].filter(
      (part): part is string => typeof part === 'string' && part.trim().length > 0,
    );
    scored.push({
      score,
      sinceMs: parseTimestampMs(since),
      item: {
        id: `incident:${inc.id}`,
        kind: 'incident',
        severity,
        title: inc.title,
        impact: impactParts.join(' · ') || 'Open problem',
        since,
        href: `#/problems?id=${encodeURIComponent(inc.id)}`,
        incidentId: inc.id,
        status: inc.status,
      },
    });
  }

  for (const host of input.hosts) {
    const statusLower = host.status.toLowerCase();
    if (statusLower !== 'offline' && statusLower !== 'stale') {
      continue;
    }
    const isOffline = statusLower === 'offline';
    const since = host.last_seen ?? null;
    scored.push({
      score: isOffline ? 80 : 50,
      sinceMs: parseTimestampMs(since),
      item: {
        id: `host:${host.host_id}`,
        kind: 'host',
        severity: isOffline ? 'critical' : 'warning',
        title: `${host.host_id} is ${statusLower}`,
        impact: host.source ? `Source: ${host.source}` : 'Host not reporting',
        since,
        href: `#/servers?host=${encodeURIComponent(host.host_id)}`,
        status: statusLower,
      },
    });
  }

  for (const ds of input.dataSources) {
    const failing = isSubsystemFailing(ds.status);
    if (!failing) {
      continue;
    }
    const since = ds.last_checked_at ?? null;
    scored.push({
      score: failing === 'error' ? 75 : 45,
      sinceMs: parseTimestampMs(since),
      item: {
        id: `source:${ds.id}`,
        kind: 'source',
        severity: failing === 'error' ? 'critical' : 'warning',
        title: `${ds.name} (${ds.status})`,
        impact:
          ds.latency_ms != null
            ? `${ds.kind} · ${ds.latency_ms.toFixed(1)} ms`
            : `${ds.kind} data source`,
        since,
        href: '#/integrations',
        status: ds.status,
      },
    });
  }

  for (const conn of input.connectors) {
    if (!conn.enabled) {
      continue;
    }
    const failing = isSubsystemFailing(conn.status);
    if (!failing) {
      continue;
    }
    const since = conn.last_sync_at ?? null;
    scored.push({
      score: failing === 'error' ? 75 : 45,
      sinceMs: parseTimestampMs(since),
      item: {
        id: `connector:${conn.id}`,
        kind: 'connector',
        severity: failing === 'error' ? 'critical' : 'warning',
        title: `${conn.name} (${conn.status})`,
        impact: `${conn.kind} connector`,
        since,
        href: '#/integrations',
        status: conn.status,
      },
    });
  }

  for (const tok of input.tokens) {
    if (tok.revoked || tok.revoked_at) {
      continue;
    }
    const expMs = parseTimestampMs(tok.expires_at);
    if (expMs <= nowMs || expMs > nowMs + FOURTEEN_DAYS_MS) {
      continue;
    }
    const daysLeft = Math.max(1, Math.ceil((expMs - nowMs) / 86_400_000));
    const since = tok.expires_at ?? null;
    scored.push({
      score: 30,
      sinceMs: expMs,
      item: {
        id: `token:${tok.id}`,
        kind: 'token',
        severity: 'warning',
        title: `API token "${tok.name?.trim() || tok.id}" expiring soon`,
        impact: `Expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
        since,
        href: '#/admin/users',
        status: 'expiring',
      },
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.sinceMs !== a.sinceMs) {
      return b.sinceMs - a.sinceMs;
    }
    return a.item.id.localeCompare(b.item.id);
  });

  return scored.slice(0, MAX_ATTENTION_ITEMS).map((entry) => entry.item);
}

export async function fetchAttentionFeed(
  overview: OverviewResponse | null,
  token: string,
  signal?: AbortSignal,
): Promise<AttentionFeedResult> {
  const [incidentsRes, hostsRes, tokensRes] = await Promise.allSettled([
    apiFetch<IncidentsApiResponse>('/api/v1/incidents?status_filter=open', token, {
      method: 'GET',
      signal,
    }),
    apiFetch<HostsApiResponse>('/api/v1/hosts?window=1h', token, {
      method: 'GET',
      signal,
    }),
    apiFetch<TokensApiResponse>('/api/v1/auth/tokens', token, {
      method: 'GET',
      signal,
    }),
  ]);

  const incidents =
    incidentsRes.status === 'fulfilled' && Array.isArray(incidentsRes.value?.incidents)
      ? incidentsRes.value.incidents
      : [];
  const hosts =
    hostsRes.status === 'fulfilled' && Array.isArray(hostsRes.value?.hosts)
      ? hostsRes.value.hosts
      : [];
  const tokens =
    tokensRes.status === 'fulfilled' && Array.isArray(tokensRes.value?.tokens)
      ? tokensRes.value.tokens
      : [];

  const incidentsBySeverity: Record<string, number> = {};
  for (const inc of incidents) {
    if (inc.status.toLowerCase() !== 'open') {
      continue;
    }
    const sev = normalizeIncidentSeverity(inc.severity);
    incidentsBySeverity[sev] = (incidentsBySeverity[sev] ?? 0) + 1;
  }

  let latestHostSeenAt: string | null = null;
  let latestHostSeenMs = 0;
  for (const host of hosts) {
    const ms = parseTimestampMs(host.last_seen);
    if (ms > latestHostSeenMs) {
      latestHostSeenMs = ms;
      latestHostSeenAt = host.last_seen ?? null;
    }
  }

  const items = rankAttentionItems({
    incidents,
    hosts,
    dataSources: overview?.data_sources ?? [],
    connectors: overview?.connectors ?? [],
    tokens,
  });

  return {
    items,
    incidentsBySeverity,
    latestHostSeenAt,
  };
}

export async function fetchRecentChanges(
  token: string,
  signal?: AbortSignal,
): Promise<RecentChangesResult> {
  try {
    const data = await apiFetch<AuditLogsApiResponse>(
      '/api/v1/audit-logs?limit=15&offset=0',
      token,
      {
        method: 'GET',
        signal,
      },
    );
    const rawItems = Array.isArray(data?.logs)
      ? data.logs
      : Array.isArray(data?.items)
        ? data.items
        : [];
    const items: RecentChangeItem[] = rawItems.map((entry, index) => ({
      id: entry.id != null ? String(entry.id) : `audit-${index}`,
      actor: entry.actor?.trim() || entry.user_id?.trim() || 'system',
      action: entry.action?.trim() || 'updated',
      resourceType: entry.resource_type?.trim() || 'workspace',
      resourceId: entry.resource_id?.trim() || '—',
      createdAt: entry.created_at ?? entry.timestamp ?? '',
    }));
    return { status: 'ok', items };
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      return { status: 'forbidden', items: [] };
    }
    return { status: 'error', items: [] };
  }
}

export async function acknowledgeIncident(
  incidentId: string,
  token: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/incidents/${encodeURIComponent(incidentId)}/acknowledge`,
    token,
    {
      method: 'POST',
      signal,
    },
  );
}
