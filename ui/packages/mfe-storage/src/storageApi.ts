import { apiFetch } from '@zenvora/shell';
import type { CapacityUnitMode } from './unitFormat';

export type StorageEntityState =
  | 'ok'
  | 'warning'
  | 'critical'
  | 'unknown'
  | 'not_reporting';

export type ForecastStatus =
  | 'ok'
  | 'insufficient_history'
  | 'threshold_reached'
  | 'unlimited';

export type PathTriageStatus =
  | 'healthy'
  | 'degraded'
  | 'no_active_paths'
  | 'unlinked';

export interface StorageSiteHealthSummary {
  site_id: string;
  site_name: string;
  region: string;
  array_count: number;
  healthy_arrays: number;
  degraded_arrays: number;
  critical_arrays: number;
  stale_sources: number;
  usable_bytes: number;
  used_bytes: number;
}

export interface StorageTotals {
  arrays: number;
  pools: number;
  ports: number;
  access_groups: number;
  volumes: number;
  initiators: number;
  raw_bytes: number;
  usable_bytes: number;
  used_bytes: number;
  free_bytes: number;
  virtual_alloc_bytes: number;
}

export interface StaleSourceWarning {
  source_id: string;
  source_name: string;
  site_id: string;
  site_name: string;
  pack_id: string;
  poll_state: string;
  last_success_at: string | null;
  last_error?: string | null;
}

export interface StorageOverviewResponse {
  tenant_id: string;
  sites: StorageSiteHealthSummary[];
  totals: StorageTotals;
  health_counts: Record<string, number>;
  stale_sources: StaleSourceWarning[];
  last_poll_at: string | null;
}

export interface StorageArraySummary {
  id: string;
  site_id: string;
  site_name: string;
  source_id: string;
  external_id: string;
  name: string;
  vendor: string;
  model: string;
  serial: string;
  firmware: string;
  owner: string;
  state: StorageEntityState | string;
  tags: Record<string, string>;
  pool_count: number;
  port_count: number;
  volume_count: number;
  usable_bytes: number;
  used_bytes: number;
  free_bytes: number;
  virtual_alloc_bytes: number;
  health_issue_count: number;
  last_seen: string | null;
}

export interface StoragePoolSummary {
  id: string;
  array_id: string;
  external_id: string;
  name: string;
  tier: string;
  pool_type: string;
  raw_bytes: number;
  usable_bytes: number;
  used_bytes: number;
  free_bytes: number;
  virtual_alloc_bytes: number;
  is_thin: boolean;
  is_unlimited: boolean;
  subscription_limit: number | null;
  state: StorageEntityState | string;
  last_seen: string | null;
}

export interface StoragePortSummary {
  id: string;
  array_id: string;
  external_id: string;
  name: string;
  port_type: string;
  protocol: string;
  wwn_or_iqn: string;
  speed_gbps: number | null;
  link_state: string;
  state: StorageEntityState | string;
  last_seen: string | null;
}

export interface StorageAccessGroupSummary {
  id: string;
  array_id: string;
  external_id: string;
  name: string;
  vendor_kind: string;
  os_personality: string;
  configured_paths: number;
  active_paths: number;
  state: StorageEntityState | string;
  mapped_volume_count: number;
  initiator_count: number;
  last_seen: string | null;
}

export interface StorageVolumeSummary {
  id: string;
  array_id: string;
  array_name?: string;
  pool_id: string;
  pool_name?: string;
  external_id: string;
  name: string;
  wwn: string;
  capacity_bytes: number;
  used_bytes: number;
  is_thin: boolean;
  mapped_count: number;
  state: StorageEntityState | string;
  last_seen: string | null;
}

export interface StorageHealthStateItem {
  id: string;
  array_id: string;
  entity_type: string;
  entity_id: string;
  entity_name?: string;
  rule_id: string;
  severity: 'info' | 'warning' | 'critical' | string;
  summary: string;
  detail: string;
  state: string;
  first_seen: string;
  last_seen: string;
}

export interface StorageChangeEventItem {
  id: string;
  array_id: string;
  entity_type: string;
  entity_id: string;
  event_type: string;
  summary: string;
  actor: string;
  occurred_at: string;
}

export interface StorageArrayDetailResponse {
  array: StorageArraySummary;
  pools: StoragePoolSummary[];
  ports: StoragePortSummary[];
  access_groups: StorageAccessGroupSummary[];
  volumes: StorageVolumeSummary[];
  health_states: StorageHealthStateItem[];
  change_events: StorageChangeEventItem[];
}

export interface StoragePoolCapacityItem {
  pool_id: string;
  array_id: string;
  array_name: string;
  site_id: string;
  site_name: string;
  name: string;
  tier: string;
  pool_type: string;
  raw_bytes: number;
  usable_bytes: number;
  used_bytes: number;
  free_bytes: number;
  virtual_alloc_bytes: number;
  is_thin: boolean;
  is_unlimited: boolean;
  subscription_limit: number | null;
  used_pct: number | null;
  subscription_ratio: number | null;
  daily_growth_bytes: number | null;
  days_to_80_pct: number | null;
  days_to_95_pct: number | null;
  forecast_status: ForecastStatus;
  state: StorageEntityState | string;
}

export interface StoragePathSampleLun {
  id: string;
  name: string;
  wwn?: string | null;
  capacity_bytes?: number;
}

export interface StoragePathInitiatorBrief {
  id: string;
  initiator_addr: string;
  protocol: string;
  logged_in: boolean;
  login_port_name?: string | null;
}

export interface StoragePathAccessItem {
  access_group_id: string;
  array_id: string;
  array_name: string;
  site_id: string;
  site_name: string;
  name: string;
  vendor_kind: string;
  os_personality: string;
  configured_paths: number;
  active_paths: number;
  triage_status: PathTriageStatus;
  state: StorageEntityState | string;
  mapped_volume_count: number;
  initiator_count: number;
  logged_in_initiator_count: number;
  sample_luns: StoragePathSampleLun[];
  initiators: StoragePathInitiatorBrief[];
  remediation_steps: string[];
}

export interface StorageInitiatorItem {
  id: string;
  array_id: string;
  array_name: string;
  site_id: string;
  site_name: string;
  access_group_id: string | null;
  access_group_name: string | null;
  external_id: string;
  initiator_addr: string;
  protocol: string;
  logged_in: boolean;
  login_port_id: string | null;
  login_port_name: string | null;
  state: StorageEntityState | string;
  last_seen: string | null;
}

function buildQuery(params: Record<string, string | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export async function fetchStorageOverview(
  token: string,
  opts: { siteId?: string } = {},
  signal?: AbortSignal,
): Promise<StorageOverviewResponse> {
  const qs = buildQuery({ site_id: opts.siteId });
  return apiFetch<StorageOverviewResponse>(`/api/v1/storage/overview${qs}`, token, {
    method: 'GET',
    signal,
  });
}

export async function fetchStorageArrays(
  token: string,
  opts: { siteId?: string; vendor?: string; state?: string; q?: string } = {},
  signal?: AbortSignal,
): Promise<StorageArraySummary[]> {
  const qs = buildQuery({
    site_id: opts.siteId,
    vendor: opts.vendor,
    state: opts.state,
    q: opts.q,
  });
  const res = await apiFetch<{ arrays?: StorageArraySummary[] } | StorageArraySummary[]>(
    `/api/v1/storage/arrays${qs}`,
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.arrays) ? res.arrays : [];
}

export async function fetchStorageArrayDetail(
  arrayId: string,
  token: string,
  signal?: AbortSignal,
): Promise<StorageArrayDetailResponse> {
  return apiFetch<StorageArrayDetailResponse>(
    `/api/v1/storage/arrays/${encodeURIComponent(arrayId)}`,
    token,
    { method: 'GET', signal },
  );
}

export async function fetchStorageVolumes(
  token: string,
  opts: { siteId?: string; arrayId?: string; poolId?: string; state?: string; q?: string } = {},
  signal?: AbortSignal,
): Promise<StorageVolumeSummary[]> {
  const qs = buildQuery({
    site_id: opts.siteId,
    array_id: opts.arrayId,
    pool_id: opts.poolId,
    state: opts.state,
    q: opts.q,
  });
  const res = await apiFetch<{ volumes?: StorageVolumeSummary[] } | StorageVolumeSummary[]>(
    `/api/v1/storage/volumes${qs}`,
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.volumes) ? res.volumes : [];
}

export async function fetchStorageCapacity(
  token: string,
  opts: { siteId?: string; arrayId?: string } = {},
  signal?: AbortSignal,
): Promise<StoragePoolCapacityItem[]> {
  const qs = buildQuery({
    site_id: opts.siteId,
    array_id: opts.arrayId,
  });
  const res = await apiFetch<{ pools?: StoragePoolCapacityItem[] } | StoragePoolCapacityItem[]>(
    `/api/v1/storage/capacity${qs}`,
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.pools) ? res.pools : [];
}

export function buildCapacityExportUrl(opts: {
  siteId?: string;
  arrayId?: string;
  unit?: CapacityUnitMode;
} = {}): string {
  const qs = buildQuery({
    site_id: opts.siteId,
    array_id: opts.arrayId,
    unit: opts.unit ?? 'binary',
  });
  return `/api/v1/storage/capacity/export${qs}`;
}

export async function fetchStoragePaths(
  token: string,
  opts: { siteId?: string; arrayId?: string; triage?: string; q?: string } = {},
  signal?: AbortSignal,
): Promise<StoragePathAccessItem[]> {
  const qs = buildQuery({
    site_id: opts.siteId,
    array_id: opts.arrayId,
    triage: opts.triage,
    q: opts.q,
  });
  const res = await apiFetch<{ paths?: StoragePathAccessItem[] } | StoragePathAccessItem[]>(
    `/api/v1/storage/paths${qs}`,
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.paths) ? res.paths : [];
}

export async function fetchStorageInitiators(
  token: string,
  opts: { siteId?: string; arrayId?: string; loggedIn?: boolean; protocol?: string; q?: string } = {},
  signal?: AbortSignal,
): Promise<StorageInitiatorItem[]> {
  const qs = buildQuery({
    site_id: opts.siteId,
    array_id: opts.arrayId,
    logged_in: opts.loggedIn,
    protocol: opts.protocol,
    q: opts.q,
  });
  const res = await apiFetch<{ initiators?: StorageInitiatorItem[] } | StorageInitiatorItem[]>(
    `/api/v1/storage/initiators${qs}`,
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.initiators) ? res.initiators : [];
}
