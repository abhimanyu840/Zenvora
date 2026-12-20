import { apiFetch } from '@zenvora/shell';

export type HostType = 'server' | 'network_device' | 'database' | 'container_host';
export type RolloutRing = 'canary' | 'stable' | 'pinned';

export interface HostSummary {
  host_id: string;
  hostname?: string | null;
  ip_address?: string | null;
  host_type?: HostType;
  last_seen: string;
  series_count: number;
  status: 'online' | 'stale' | 'offline';
  metrics_per_sec: number;
  source: string;
  os?: string | null;
  cpu_pct?: number | null;
  memory_pct?: number | null;
  disk_pct?: number | null;
  agent_version?: string | null;
  rollout_ring?: RolloutRing;
  tags?: Record<string, string>;
  group?: string | null;
  owner?: string | null;
  open_problems?: number;
  maintenance_until?: string | null;
  maintenance_reason?: string | null;
}

export interface HostOpenProblem {
  id: string;
  title: string;
  status: string;
  severity: string;
  summary?: string | null;
  created_at: string;
}

export interface HostLogEntry {
  timestamp: string;
  host_id: string;
  severity: string;
  service: string;
  message: string;
}

export interface HostAuditChange {
  id: string;
  actor_id?: string | null;
  action: string;
  resource_type: string;
  resource_id: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface HostTopologyNeighbor {
  external_id: string;
  name: string;
  entity_type: string;
  relationship_type: string;
  confidence: number;
}

export interface HostAgentInfo {
  token_id: string;
  os_target: string;
  enrolled_at: string;
  agent_version?: string | null;
  desired_agent_version?: string | null;
  update_status: string;
  config_state: string;
  rollout_ring?: RolloutRing;
}

export interface AgentRolloutPolicy {
  tenant_id: string;
  canary_version?: string | null;
  stable_version?: string | null;
  auto_promote_enabled: boolean;
  health_window_secs: number;
  updated_by?: string | null;
  updated_at?: string | null;
}

export interface AgentRolloutPolicyUpsertPayload {
  canary_version?: string | null;
  stable_version?: string | null;
  auto_promote_enabled?: boolean;
  health_window_secs?: number;
}

export interface PromoteCanaryResponse {
  promoted: boolean;
  stable_version?: string | null;
  canary_version?: string | null;
  updated_agents: number;
  host_ids?: string[];
}

export interface MaintenanceWindowItem {
  id: string;
  target_type: 'host' | 'group' | 'tag';
  target_value: string;
  reason: string;
  starts_at: string;
  ends_at: string;
  created_by?: string | null;
  cancelled_at?: string | null;
  created_at: string;
}

export interface HostDetailResponse {
  tenant_id: string;
  host: HostSummary;
  open_problems: HostOpenProblem[];
  recent_logs: HostLogEntry[];
  recent_changes: HostAuditChange[];
  topology_neighbors: HostTopologyNeighbor[];
  active_maintenance?: MaintenanceWindowItem | null;
  agent_info?: HostAgentInfo | null;
}

export interface HostMetadataUpdatePayload {
  hostname?: string | null;
  host_type?: HostType | null;
  os?: string | null;
  ip_address?: string | null;
  tags?: Record<string, string> | null;
  group?: string | null;
  owner?: string | null;
}

export interface BulkTagsPayload {
  host_ids: string[];
  tags: Record<string, string>;
  group?: string | null;
  owner?: string | null;
}

export interface MaintenanceWindowCreatePayload {
  target_type: 'host' | 'group' | 'tag';
  target_value: string;
  reason: string;
  starts_at?: string;
  ends_at: string;
}

export interface EnrolledAgentItem {
  id: string;
  host_id?: string | null;
  bound_host_id?: string | null;
  os_target: string;
  agent_version?: string | null;
  desired_agent_version?: string | null;
  update_status?: string | null;
  update_requested_at?: string | null;
  config_state?: string | null;
  rollout_ring?: RolloutRing;
  used_at?: string | null;
}

export interface CmdbSyncStatus {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  last_sync_at: string | null;
  last_status: string;
}

interface HostsResponse {
  hosts?: HostSummary[];
}

interface MaintenanceListResponse {
  windows?: MaintenanceWindowItem[];
}

interface EnrolledAgentsResponse {
  agents?: EnrolledAgentItem[];
}

interface ConnectorConfigItem {
  id: string;
  kind: string;
  name: string;
  enabled: boolean;
  last_sync_at?: string | null;
  last_status?: string;
}

interface ConnectorsListResponse {
  connectors?: ConnectorConfigItem[];
}

export async function fetchHosts(
  token: string,
  signal?: AbortSignal,
  includeSimulated = false,
): Promise<HostSummary[]> {
  const query = `?include_simulated=${includeSimulated ? 'true' : 'false'}`;
  const payload = await apiFetch<HostsResponse | HostSummary[]>(`/api/v1/hosts${query}`, token, {
    method: 'GET',
    signal,
  });
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.hosts) ? payload.hosts : [];
}

export async function fetchHostDetail(
  token: string,
  hostId: string,
  signal?: AbortSignal,
): Promise<HostDetailResponse> {
  return apiFetch<HostDetailResponse>(
    `/api/v1/hosts/${encodeURIComponent(hostId)}`,
    token,
    { method: 'GET', signal },
  );
}

export async function updateHostMetadata(
  token: string,
  hostId: string,
  payload: HostMetadataUpdatePayload,
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(
    `/api/v1/hosts/${encodeURIComponent(hostId)}/metadata`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function bulkUpdateHostTags(
  token: string,
  payload: BulkTagsPayload,
): Promise<{ updated: number }> {
  return apiFetch<{ updated: number }>('/api/v1/hosts/bulk-tags', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function decommissionHost(
  token: string,
  hostId: string,
): Promise<{ decommissioned: boolean; host_id: string }> {
  return apiFetch<{ decommissioned: boolean; host_id: string }>(
    `/api/v1/hosts/${encodeURIComponent(hostId)}`,
    token,
    { method: 'DELETE' },
  );
}

export async function fetchMaintenanceWindows(
  token: string,
  signal?: AbortSignal,
): Promise<MaintenanceWindowItem[]> {
  const payload = await apiFetch<MaintenanceListResponse>(
    '/api/v1/hosts/maintenance',
    token,
    { method: 'GET', signal },
  );
  return Array.isArray(payload.windows) ? payload.windows : [];
}

export async function createMaintenanceWindow(
  token: string,
  payload: MaintenanceWindowCreatePayload,
): Promise<MaintenanceWindowItem> {
  return apiFetch<MaintenanceWindowItem>('/api/v1/hosts/maintenance', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function cancelMaintenanceWindow(
  token: string,
  windowId: string,
): Promise<{ cancelled: boolean; window_id: string }> {
  return apiFetch<{ cancelled: boolean; window_id: string }>(
    `/api/v1/hosts/maintenance/${encodeURIComponent(windowId)}`,
    token,
    { method: 'DELETE' },
  );
}

export async function fetchEnrolledAgents(
  token: string,
  signal?: AbortSignal,
): Promise<EnrolledAgentItem[]> {
  const payload = await apiFetch<EnrolledAgentsResponse>(
    '/api/v1/connections/agents',
    token,
    { method: 'GET', signal },
  );
  return Array.isArray(payload.agents) ? payload.agents : [];
}

export async function requestAgentUpdate(
  token: string,
  hostId: string,
  targetVersion: string,
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(
    `/api/v1/connections/agents/${encodeURIComponent(hostId)}/update`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ target_version: targetVersion }),
    },
  );
}

export async function updateAgentRolloutRing(
  token: string,
  hostId: string,
  rolloutRing: RolloutRing,
): Promise<{ token_id: string; host_id: string; rollout_ring: RolloutRing }> {
  return apiFetch<{ token_id: string; host_id: string; rollout_ring: RolloutRing }>(
    `/api/v1/connections/agents/${encodeURIComponent(hostId)}/ring`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify({ rollout_ring: rolloutRing }),
    },
  );
}

export async function fetchAgentRolloutPolicy(
  token: string,
  signal?: AbortSignal,
): Promise<AgentRolloutPolicy> {
  return apiFetch<AgentRolloutPolicy>(
    '/api/v1/connections/agents/rollout-policy',
    token,
    { method: 'GET', signal },
  );
}

export async function upsertAgentRolloutPolicy(
  token: string,
  payload: AgentRolloutPolicyUpsertPayload,
): Promise<AgentRolloutPolicy> {
  return apiFetch<AgentRolloutPolicy>(
    '/api/v1/connections/agents/rollout-policy',
    token,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
}

export async function promoteCanaryRollout(
  token: string,
): Promise<PromoteCanaryResponse> {
  return apiFetch<PromoteCanaryResponse>(
    '/api/v1/connections/agents/rollout-promote',
    token,
    { method: 'POST' },
  );
}

export async function fetchCmdbSyncStatus(
  token: string,
  signal?: AbortSignal,
): Promise<CmdbSyncStatus | null> {
  try {
    const payload = await apiFetch<ConnectorsListResponse | ConnectorConfigItem[]>(
      '/api/v1/connections/connectors',
      token,
      { method: 'GET', signal },
    );
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.connectors)
        ? payload.connectors
        : [];
    const cmdb = list.find((c) => {
      const k = c.kind.toLowerCase();
      return k.includes('cmdb') || k.includes('servicenow');
    });
    if (!cmdb) {
      return null;
    }
    return {
      id: cmdb.id,
      name: cmdb.name,
      kind: cmdb.kind,
      enabled: cmdb.enabled,
      last_sync_at: cmdb.last_sync_at ?? null,
      last_status: cmdb.last_status ?? 'unknown',
    };
  } catch {
    return null;
  }
}
