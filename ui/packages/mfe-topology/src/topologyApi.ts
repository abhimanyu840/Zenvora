import { apiFetch } from '@zenvora/shell';

export type TopologySeverity = 'critical' | 'warning' | 'info' | 'ok' | 'unknown' | string;
export type TopologyHealth = 'healthy' | 'warning' | 'critical' | 'unknown';

export interface TopologyNode {
  id: string;
  name?: string;
  label: string;
  entity_type: string;
  external_id?: string;
  health?: TopologyHealth;
  severity?: TopologySeverity;
  max_severity?: string | null;
  incident_count?: number;
  active_incident_count?: number;
  possible_duplicate?: boolean;
  duplicate_count?: number;
  environment?: string | null;
  site?: string | null;
  service?: string | null;
  owner?: string | null;
  tags?: Record<string, string>;
  attributes?: Record<string, unknown>;
  last_seen_at?: string | null;
}

export interface NormalizedTopologyNode extends TopologyNode {
  name: string;
  label: string;
  health: TopologyHealth;
  incident_count: number;
  active_incident_count: number;
  possible_duplicate: boolean;
  duplicate_count: number;
  tags: Record<string, string>;
}

export interface TopologyEdge {
  id: string;
  source: string;
  target: string;
  relationship_type: string;
  label?: string;
  attributes?: Record<string, unknown>;
}

export interface CorrelatedIncidentSummary {
  id: string;
  title: string;
  severity: string;
  status: string;
  root_cause_entity_id?: string | null;
  alert_count?: number;
  updated_at?: string;
}

export interface TopologyGraphData {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  incidents: CorrelatedIncidentSummary[];
}

export interface BlastRadiusAffectedService {
  id: string;
  name: string;
  entity_type: string;
}

export interface BlastRadiusResponse {
  root_entity_id: string;
  upstream_ids: string[];
  downstream_ids: string[];
  affected_services: BlastRadiusAffectedService[];
}

export interface CreateCmdbRecordRequest {
  entity_id: string;
  ci_class?: string;
  connector_id?: string;
}

export interface CreateCmdbRecordResponse {
  entity_id: string;
  cmdb_sys_id: string;
  ci_class?: string;
  status?: string;
}

export interface CmdbDiffItem {
  id: string;
  name: string;
  entity_type: string;
  external_id?: string;
  fqdn?: string;
  ip_address?: string;
  cmdb_sys_id?: string;
  cmdb_class?: string;
  attributes?: Record<string, unknown>;
}

export interface CmdbDiffData {
  monitored_missing_from_cmdb: CmdbDiffItem[];
  cmdb_unmonitored: CmdbDiffItem[];
  matched_count: number;
}

export interface ServiceNowSyncRequest {
  instance_url: string;
  username?: string;
  password?: string;
  limit?: number;
}

export interface ServiceNowSyncResponse {
  synced_cis: number;
  synced_relationships: number;
  matched_hosts: number;
  watermark?: string | null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeTags(
  rawTags: unknown,
  attributes: Record<string, unknown> | undefined,
): Record<string, string> {
  const candidate =
    rawTags && typeof rawTags === 'object' && !Array.isArray(rawTags)
      ? rawTags
      : attributes?.tags && typeof attributes.tags === 'object' && !Array.isArray(attributes.tags)
        ? attributes.tags
        : null;
  if (!candidate) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(candidate as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value);
    }
  }
  return out;
}

export function severityToHealth(
  severity: string | null | undefined,
  incidentCount = 0,
): TopologyHealth {
  const normalized = typeof severity === 'string' ? severity.trim().toLowerCase() : '';
  if (normalized === 'critical') {
    return 'critical';
  }
  if (normalized === 'warning' || normalized === 'warn') {
    return 'warning';
  }
  if (normalized === 'ok' || normalized === 'healthy' || normalized === 'info') {
    return 'healthy';
  }
  if (normalized === 'unknown') {
    return 'unknown';
  }
  if (incidentCount > 0) {
    return 'warning';
  }
  return 'healthy';
}

export function normalizeTopologyNode(
  raw: Partial<TopologyNode> & { id: string },
): NormalizedTopologyNode {
  const attributes =
    raw.attributes && typeof raw.attributes === 'object' && !Array.isArray(raw.attributes)
      ? raw.attributes
      : undefined;
  const incidentCountRaw = raw.active_incident_count ?? raw.incident_count ?? 0;
  const incidentCount =
    typeof incidentCountRaw === 'number' && Number.isFinite(incidentCountRaw) && incidentCountRaw >= 0
      ? incidentCountRaw
      : 0;
  const displayName =
    asNonEmptyString(raw.name) ??
    asNonEmptyString(raw.label) ??
    asNonEmptyString(raw.external_id) ??
    raw.id;
  const rawSeverity = raw.max_severity ?? raw.severity ?? null;
  const health: TopologyHealth =
    raw.health === 'healthy' ||
    raw.health === 'warning' ||
    raw.health === 'critical' ||
    raw.health === 'unknown'
      ? raw.health
      : severityToHealth(rawSeverity, incidentCount);

  const duplicateCountRaw = raw.duplicate_count ?? 0;
  const duplicateCount =
    typeof duplicateCountRaw === 'number' &&
    Number.isFinite(duplicateCountRaw) &&
    duplicateCountRaw >= 0
      ? duplicateCountRaw
      : 0;

  return {
    ...raw,
    id: raw.id,
    name: displayName,
    label: displayName,
    entity_type: asNonEmptyString(raw.entity_type) ?? 'unknown',
    health,
    severity: raw.severity ?? rawSeverity ?? undefined,
    max_severity: raw.max_severity ?? null,
    incident_count: incidentCount,
    active_incident_count: incidentCount,
    possible_duplicate: Boolean(raw.possible_duplicate) || duplicateCount > 0,
    duplicate_count: duplicateCount,
    environment: asNonEmptyString(raw.environment) ?? asNonEmptyString(attributes?.environment),
    site: asNonEmptyString(raw.site) ?? asNonEmptyString(attributes?.site),
    service: asNonEmptyString(raw.service) ?? asNonEmptyString(attributes?.service),
    owner: asNonEmptyString(raw.owner) ?? asNonEmptyString(attributes?.owner),
    tags: normalizeTags(raw.tags, attributes),
    attributes,
  };
}

export async function fetchTopology(
  token: string,
  signal?: AbortSignal,
): Promise<TopologyGraphData> {
  const payload = await apiFetch<Partial<TopologyGraphData>>('/api/v1/topology', token, {
    method: 'GET',
    signal,
  });
  const nodes = Array.isArray(payload.nodes)
    ? payload.nodes
        .filter((node): node is TopologyNode => Boolean(node && typeof node.id === 'string'))
        .map((node) => normalizeTopologyNode(node))
    : [];
  return {
    nodes,
    edges: Array.isArray(payload.edges) ? payload.edges : [],
    incidents: Array.isArray(payload.incidents) ? payload.incidents : [],
  };
}

export async function fetchBlastRadius(
  token: string,
  entityId: string,
  signal?: AbortSignal,
): Promise<BlastRadiusResponse> {
  const payload = await apiFetch<Partial<BlastRadiusResponse>>(
    `/api/v1/topology/blast-radius?entity_id=${encodeURIComponent(entityId)}`,
    token,
    {
      method: 'GET',
      signal,
    },
  );
  return {
    root_entity_id: typeof payload.root_entity_id === 'string' ? payload.root_entity_id : entityId,
    upstream_ids: Array.isArray(payload.upstream_ids)
      ? payload.upstream_ids.filter((id): id is string => typeof id === 'string')
      : [],
    downstream_ids: Array.isArray(payload.downstream_ids)
      ? payload.downstream_ids.filter((id): id is string => typeof id === 'string')
      : [],
    affected_services: Array.isArray(payload.affected_services)
      ? payload.affected_services.filter(
          (svc): svc is BlastRadiusAffectedService =>
            Boolean(svc && typeof svc.id === 'string' && typeof svc.name === 'string'),
        )
      : [],
  };
}

export async function fetchNodeCpuSparkline(
  token: string,
  hostId: string,
  signal?: AbortSignal,
): Promise<number[]> {
  const payload = await apiFetch<{ points?: Array<{ value?: unknown }> }>(
    `/api/v1/metrics/query?metric_name=system.cpu.utilization&host_id=${encodeURIComponent(hostId)}&window=15m`,
    token,
    {
      method: 'GET',
      signal,
    },
  );
  if (!Array.isArray(payload.points)) {
    return [];
  }
  return payload.points
    .map((point) => (typeof point?.value === 'number' && Number.isFinite(point.value) ? point.value : null))
    .filter((value): value is number => value !== null);
}

export async function createCmdbRecord(
  token: string,
  body: CreateCmdbRecordRequest,
  signal?: AbortSignal,
): Promise<CreateCmdbRecordResponse> {
  return apiFetch<CreateCmdbRecordResponse>('/api/v1/topology/cmdb-diff/create-record', token, {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  });
}

export async function fetchCmdbDiff(
  token: string,
  signal?: AbortSignal,
): Promise<CmdbDiffData> {
  const payload = await apiFetch<Partial<CmdbDiffData>>('/api/v1/topology/cmdb-diff', token, {
    method: 'GET',
    signal,
  });
  return {
    monitored_missing_from_cmdb: Array.isArray(payload.monitored_missing_from_cmdb)
      ? payload.monitored_missing_from_cmdb
      : [],
    cmdb_unmonitored: Array.isArray(payload.cmdb_unmonitored) ? payload.cmdb_unmonitored : [],
    matched_count: typeof payload.matched_count === 'number' ? payload.matched_count : 0,
  };
}

export async function triggerServiceNowSync(
  token: string,
  body: ServiceNowSyncRequest,
  signal?: AbortSignal,
): Promise<ServiceNowSyncResponse> {
  return apiFetch<ServiceNowSyncResponse>('/api/v1/connectors/servicenow/sync', token, {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  });
}
