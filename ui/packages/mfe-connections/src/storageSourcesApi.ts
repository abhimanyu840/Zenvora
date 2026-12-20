import { apiFetch } from '@zenvora/shell';

export type StoragePackId =
  | 'hitachi-configuration-manager'
  | 'hitachi-vsp360'
  | 'netapp-ontap'
  | 'dell-powerstore'
  | 'redfish-swordfish';

export type StorageSourceLevel = 'array' | 'manager';

export type StorageAuthType =
  | 'basic'
  | 'session_login'
  | 'oauth2_client_credentials'
  | 'bearer_static'
  | 'client_cert'
  | 'none';

export type StorageTlsMode = 'verify' | 'custom_ca' | 'pin' | 'insecure_expiring';

export type StoragePollState =
  | 'pending'
  | 'healthy'
  | 'degraded'
  | 'credential_error'
  | 'unreachable'
  | 'disabled';

export type StorageTestErrorClass =
  | 'ok'
  | 'dns_error'
  | 'timeout'
  | 'tls_trust'
  | 'bad_credentials'
  | 'insufficient_permission'
  | 'unsupported_version'
  | 'rate_limited';

export interface StorageSite {
  id: string;
  tenant_id: string;
  name: string;
  region: string;
  description?: string;
  tags?: Record<string, string>;
  created_at?: string | null;
}

export interface StorageSiteCreateInput {
  name: string;
  region: string;
  description?: string;
  tags?: Record<string, string>;
}

export interface StorageSource {
  id: string;
  tenant_id: string;
  site_id: string;
  pack_id: StoragePackId | string;
  source_level: StorageSourceLevel;
  name: string;
  endpoint_url: string;
  auth_type: StorageAuthType;
  secret_ref: string;
  has_secret?: boolean;
  tls_mode: StorageTlsMode;
  tls_ca_cert_ref?: string;
  tls_pin_sha256?: string;
  tls_insecure_expires_at?: string | null;
  tls_insecure_reason?: string;
  allow_private: boolean;
  inventory_interval_sec: number;
  capacity_interval_sec: number;
  perf_interval_sec: number;
  perf_enabled: boolean;
  enabled: boolean;
  poll_state: StoragePollState;
  consecutive_auth_failures: number;
  last_poll_at?: string | null;
  last_success_at?: string | null;
  credential_rotated_at?: string | null;
  last_error?: string | null;
  tags?: Record<string, unknown>;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface StorageSourceCreateInput {
  site_id: string;
  pack_id: StoragePackId | string;
  source_level: StorageSourceLevel;
  name: string;
  endpoint_url: string;
  auth_type: StorageAuthType;
  secret_ref: string;
  tls_mode: StorageTlsMode;
  tls_ca_cert_ref?: string;
  tls_pin_sha256?: string;
  tls_insecure_expires_at?: string | null;
  tls_insecure_reason?: string;
  allow_private: boolean;
  inventory_interval_sec: number;
  capacity_interval_sec: number;
  perf_interval_sec: number;
  perf_enabled: boolean;
  enabled: boolean;
  tags?: Record<string, unknown>;
}

export interface StorageTestRequest {
  site_id: string;
  pack_id: StoragePackId | string;
  endpoint_url: string;
  auth_type: StorageAuthType;
  secret_ref: string;
  tls_mode: StorageTlsMode;
  tls_ca_cert_ref?: string;
  tls_pin_sha256?: string;
  tls_insecure_expires_at?: string | null;
  tls_insecure_reason?: string;
  allow_private: boolean;
}

export interface DiscoveryPreviewItem {
  kind: 'array' | 'pool' | 'port' | string;
  id: string;
  name: string;
  selected?: boolean;
}

export interface DiscoveryPreview {
  arrays: number;
  pools: number;
  ports: number;
  items?: DiscoveryPreviewItem[];
}

export interface StorageTestResult {
  ok: boolean;
  error_class: StorageTestErrorClass;
  message?: string;
  over_privileged_warning?: boolean;
  discovery_preview?: DiscoveryPreview | null;
  latency_ms?: number | null;
}

export interface CredentialRotateRequest {
  secret_ref: string;
  note?: string;
}

export interface CsvRowError {
  row: number;
  field: string;
  error: string;
}

export interface CsvImportResponse {
  dry_run?: boolean;
  total_rows: number;
  valid_rows: Array<Record<string, unknown>>;
  errors: CsvRowError[];
  imported_count?: number;
}

export interface StorageVendorSpec {
  pack_id: StoragePackId;
  label: string;
  vendor: string;
  source_level: StorageSourceLevel;
  default_port: number;
  default_auth_type: StorageAuthType;
  min_role: string;
  api_version: string;
  doc_summary: string;
}

export const STORAGE_VENDOR_CATALOG: ReadonlyArray<StorageVendorSpec> = [
  {
    pack_id: 'hitachi-configuration-manager',
    label: 'Hitachi Configuration Manager',
    vendor: 'Hitachi Vantara',
    source_level: 'manager',
    default_port: 23451,
    default_auth_type: 'session_login',
    min_role: 'Audit Log / Storage View (Read-Only)',
    api_version: 'Configuration Manager REST API v1',
    doc_summary:
      'Connects to Hitachi Ops Center API Configuration Manager via session_login over HTTPS. Requires read-only Storage View role; never use Security Administrator.',
  },
  {
    pack_id: 'hitachi-vsp360',
    label: 'Hitachi VSP One / VSP 360',
    vendor: 'Hitachi Vantara',
    source_level: 'array',
    default_port: 443,
    default_auth_type: 'session_login',
    min_role: 'Storage View (Read-Only)',
    api_version: 'VSP One REST API v1',
    doc_summary:
      'Direct array-level telemetry via VSP One / VSP 360 HTTPS REST API. Uses session token exchange from secret_ref.',
  },
  {
    pack_id: 'netapp-ontap',
    label: 'NetApp ONTAP REST',
    vendor: 'NetApp',
    source_level: 'array',
    default_port: 443,
    default_auth_type: 'basic',
    min_role: 'readonly',
    api_version: 'ONTAP 9.10+ REST',
    doc_summary:
      'Queries cluster/SVM/aggregate/volume endpoints with a dedicated ONTAP readonly RBAC role over HTTPS.',
  },
  {
    pack_id: 'dell-powerstore',
    label: 'Dell PowerStore REST',
    vendor: 'Dell Technologies',
    source_level: 'array',
    default_port: 443,
    default_auth_type: 'basic',
    min_role: 'Operator / VM Administrator (Read-Only)',
    api_version: 'PowerStore REST API v3+',
    doc_summary:
      'Polls PowerStore appliance, volume, and capacity metrics using a least-privilege read-only service account.',
  },
  {
    pack_id: 'redfish-swordfish',
    label: 'SNIA Swordfish / DMTF Redfish',
    vendor: 'DMTF / SNIA',
    source_level: 'array',
    default_port: 443,
    default_auth_type: 'basic',
    min_role: 'ReadOnly',
    api_version: 'Redfish 1.8+ / Swordfish 1.2+',
    doc_summary:
      'Standards-based storage discovery via /redfish/v1/StorageServices and /redfish/v1/Systems using ReadOnly credentials.',
  },
];

export const STORAGE_TEST_ERROR_DIAGNOSTICS: Record<
  Exclude<StorageTestErrorClass, 'ok'>,
  { title: string; guidance: string }
> = {
  dns_error: {
    title: 'DNS resolution failed',
    guidance:
      'The site collector could not resolve the endpoint hostname. Verify the FQDN and internal DNS from the selected site.',
  },
  timeout: {
    title: 'Connection timed out',
    guidance:
      'The TCP/HTTPS request timed out before the array responded. Check firewall rules, port number, and site collector reachability.',
  },
  tls_trust: {
    title: 'TLS certificate trust failed',
    guidance:
      'The array certificate could not be verified against the trust store. Provide a custom CA reference, pin SHA-256, or use a time-bounded insecure_expiring override.',
  },
  bad_credentials: {
    title: 'Authentication rejected (bad credentials)',
    guidance:
      'The storage array rejected the credentials referenced by secret_ref. Verify the Vault/env pointer and rotate if expired.',
  },
  insufficient_permission: {
    title: 'Insufficient API permissions',
    guidance:
      'Authentication succeeded, but the service account lacks read-only inventory/capacity permissions required by this pack.',
  },
  unsupported_version: {
    title: 'Unsupported API or firmware version',
    guidance:
      'The target responded, but its REST API version is outside the supported range for the selected vendor pack.',
  },
  rate_limited: {
    title: 'API rate limit exceeded',
    guidance:
      'The storage controller throttled the probe request. Wait before retrying or increase poll intervals in Step 4.',
  },
};

export async function fetchStorageSites(
  token: string,
  signal?: AbortSignal,
): Promise<StorageSite[]> {
  const res = await apiFetch<{ sites?: StorageSite[] } | StorageSite[]>(
    '/api/v1/storage/sites',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.sites) ? res.sites : [];
}

export async function createStorageSite(
  input: StorageSiteCreateInput,
  token: string,
  signal?: AbortSignal,
): Promise<StorageSite> {
  return apiFetch<StorageSite>('/api/v1/storage/sites', token, {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

export async function fetchStorageSources(
  token: string,
  signal?: AbortSignal,
): Promise<StorageSource[]> {
  const res = await apiFetch<{ sources?: StorageSource[] } | StorageSource[]>(
    '/api/v1/storage/sources',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res.sources) ? res.sources : [];
}

export async function createStorageSource(
  input: StorageSourceCreateInput,
  token: string,
  signal?: AbortSignal,
): Promise<StorageSource> {
  return apiFetch<StorageSource>('/api/v1/storage/sources', token, {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

export async function testStorageSource(
  input: StorageTestRequest,
  token: string,
  signal?: AbortSignal,
): Promise<StorageTestResult> {
  return apiFetch<StorageTestResult>('/api/v1/storage/sources/test', token, {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

export async function pollStorageSource(
  id: string,
  token: string,
  signal?: AbortSignal,
): Promise<StorageSource> {
  return apiFetch<StorageSource>(
    `/api/v1/storage/sources/${encodeURIComponent(id)}/poll`,
    token,
    { method: 'POST', signal },
  );
}

export async function rotateStorageSourceCredential(
  id: string,
  input: CredentialRotateRequest,
  token: string,
  signal?: AbortSignal,
): Promise<StorageSource> {
  return apiFetch<StorageSource>(
    `/api/v1/storage/sources/${encodeURIComponent(id)}/credentials/rotate`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    },
  );
}

export async function retryStorageSource(
  id: string,
  token: string,
  signal?: AbortSignal,
): Promise<StorageSource> {
  return apiFetch<StorageSource>(
    `/api/v1/storage/sources/${encodeURIComponent(id)}/retry`,
    token,
    { method: 'POST', signal },
  );
}

export async function importStorageSourcesCsv(
  csvText: string,
  dryRun: boolean,
  token: string,
  signal?: AbortSignal,
): Promise<CsvImportResponse> {
  return apiFetch<CsvImportResponse>('/api/v1/storage/sources/import-csv', token, {
    method: 'POST',
    body: JSON.stringify({ csv: csvText, dry_run: dryRun }),
    signal,
  });
}
