import { ApiError, apiFetch } from '@zenvora/shell';

export interface ResolutionCandidate {
  id: string;
  source_entity_id: string;
  target_entity_id: string;
  source_name?: string;
  target_name?: string;
  source_attributes?: Record<string, unknown>;
  target_attributes?: Record<string, unknown>;
  confidence: number;
  match_signals: string[];
  status: 'pending' | 'merged' | 'rejected';
  created_at: string;
}

export interface EntityMergeLink {
  id: string;
  canonical_entity_id: string;
  merged_entity_id: string;
  source_system: string;
  confidence: number;
  match_signals: string[];
  status: 'active' | 'split';
  resolved_by: string;
  created_at: string;
}

export interface ResolutionQueueResponse {
  candidates: ResolutionCandidate[];
  merge_links: EntityMergeLink[];
}

export interface AuditLogEntry {
  id: string;
  actor_id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface AuditLogFilters {
  actor_id?: string;
  action?: string;
  resource_type?: string;
  since?: string;
  until?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface SsoProviderConfig {
  id: string;
  protocol: 'oidc' | 'saml';
  name: string;
  issuer: string;
  audience: string;
  jwks_url?: string | null;
  saml_cert_pem?: string | null;
  role_claim?: string;
  tenant_claim?: string;
  email_domains?: string[];
  enabled: boolean;
  created_at?: string;
}

export interface CreateSsoProviderInput {
  protocol: 'oidc' | 'saml';
  name: string;
  issuer: string;
  audience: string;
  jwks_url?: string;
  saml_cert_pem?: string;
  role_claim?: string;
  tenant_claim?: string;
  email_domains?: string[];
}

export interface SsoTestResult {
  provider_id: string;
  protocol: 'oidc' | 'saml';
  ok: boolean;
  message: string;
  checked_url?: string | null;
}

export interface AuthCapabilities {
  saml_enabled: boolean;
  require_sso: boolean;
  allow_private_sso_urls: boolean;
  ldap_supported: boolean;
}

export type InviteRole = 'viewer' | 'operator' | 'auditor' | 'admin';

export interface UserInvite {
  id: string;
  email: string;
  role: InviteRole;
  expires_at: string;
  used_at?: string | null;
  created_by?: string | null;
  created_at: string;
}

export interface CreateInviteInput {
  email: string;
  role: InviteRole;
  ttl_hours?: number;
}

export interface CreateInviteResponse {
  id: string;
  email: string;
  role: InviteRole;
  expires_at: string;
  invite_url: string;
  email_delivery_status?: 'not_configured_airgapped' | 'sent' | string;
}

export interface AdminUser {
  id: string;
  email: string;
  display_name?: string | null;
  role: InviteRole;
  teams: string[];
  is_active: boolean;
  last_active_at?: string | null;
  created_at: string;
}

export interface UpdateUserInput {
  role?: InviteRole;
  is_active?: boolean;
  teams?: string[];
  display_name?: string;
}

export interface CsvImportRowError {
  row: number;
  email?: string;
  error: string;
}

export interface CsvImportResult {
  imported: number;
  updated: number;
  errors: CsvImportRowError[];
}

export interface AdminTeam {
  id: string;
  name: string;
  description?: string | null;
  member_count?: number;
  created_at: string;
}

export interface CreateTeamInput {
  name: string;
  description?: string;
}

export interface RoleMatrixEntry {
  role: InviteRole;
  label: string;
  summary: string;
  permissions: string[];
  plain_capabilities: string[];
}

export interface ApiTokenMetadata {
  id: string;
  name: string;
  prefix: string;
  role: InviteRole;
  scopes: string[];
  token_kind: 'user' | 'service';
  expires_at?: string | null;
  last_used_at?: string | null;
  revoked_at?: string | null;
  created_at: string;
}

export interface CreateApiTokenInput {
  name: string;
  role: InviteRole;
  scopes: string[];
  token_kind: 'user' | 'service';
  ttl_days?: number;
}

export interface CreateApiTokenResponse {
  id: string;
  name: string;
  prefix: string;
  role: InviteRole;
  scopes: string[];
  token_kind: 'user' | 'service';
  expires_at?: string | null;
  token: string;
}

export interface TenantQuotas {
  max_hosts: number;
  max_users: number;
  max_tokens: number;
}

export interface TenantWorkspace {
  id: string;
  name: string;
  tier: string;
  status: 'active' | 'suspended';
  quotas: TenantQuotas;
  usage?: {
    hosts: number;
    users: number;
    tokens: number;
  };
  created_at?: string;
}

export interface CreateTenantInput {
  name: string;
  tier?: string;
  quotas?: Partial<TenantQuotas>;
  admin_email?: string;
}

export interface UpdateTenantInput {
  name?: string;
  tier?: string;
  status?: 'active' | 'suspended';
  quotas?: Partial<TenantQuotas>;
}

export interface RetentionPolicy {
  metrics_raw_days: number;
  metrics_rollup_days: number;
  logs_days: number;
  traces_days: number;
  audit_days: number;
  updated_at?: string;
}

export interface AiEngineConfig {
  id?: string;
  provider: 'template' | 'ollama' | 'vllm' | 'disabled';
  endpoint_url: string;
  model_name: string;
  pii_masking_enabled: boolean;
  rag_enabled: boolean;
  allow_private?: boolean;
  secret_ref?: string;
}

export interface PrivacySettings {
  pii_masking_rules: Record<string, boolean>;
  storage_locations?: Array<{
    store: string;
    purpose: string;
    location: string;
  }>;
}

export interface PrivacyEgressCheck {
  data_never_leaves: boolean;
  ai_provider: string;
  ai_endpoint_url: string;
  warnings: string[];
  checked_at: string;
}

export interface WorkspaceSettings {
  workspace_name: string;
  logo_data_uri: string;
  primary_color: string;
  accent_color: string;
  timezone: string;
  language: string;
  default_landing_page: string;
  notification_defaults: Record<string, boolean>;
  require_sso: boolean;
}

export interface LicenseStatus {
  status: 'active' | 'expiring_soon' | 'expired' | 'unlicensed';
  license_key_id?: string | null;
  customer_name?: string | null;
  tier: string;
  max_hosts: number;
  current_hosts: number;
  features: string[];
  issued_at?: string | null;
  expires_at?: string | null;
  days_remaining?: number | null;
  signature_valid: boolean;
}

export interface SystemHealthComponent {
  name: string;
  status: 'healthy' | 'degraded' | 'down';
  detail?: string;
  latency_ms?: number | null;
}

export interface SystemHealthStatus {
  overall_status: 'healthy' | 'degraded' | 'down';
  ingest_rate_per_sec: number;
  queue_lag: number;
  storage_used_bytes: number;
  storage_total_bytes: number;
  collectors_active: number;
  collectors_total: number;
  components: SystemHealthComponent[];
  checked_at: string;
}

export interface SystemInfo {
  version: string;
  build_sha?: string;
  offline_update_available: boolean;
  offline_bundle_path?: string | null;
  available_version?: string | null;
  last_backup_at?: string | null;
  last_backup_status?: string | null;
}

function buildAuditQueryString(filters: AuditLogFilters): string {
  const params = new URLSearchParams();
  if (filters.actor_id) params.set('actor_id', filters.actor_id);
  if (filters.action) params.set('action', filters.action);
  if (filters.resource_type) params.set('resource_type', filters.resource_type);
  if (filters.since) params.set('since', filters.since);
  if (filters.until) params.set('until', filters.until);
  if (filters.q) params.set('q', filters.q);
  if (typeof filters.limit === 'number') params.set('limit', String(filters.limit));
  if (typeof filters.offset === 'number') params.set('offset', String(filters.offset));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export async function fetchResolutionCandidates(
  token: string,
  signal?: AbortSignal,
): Promise<ResolutionQueueResponse> {
  const payload = await apiFetch<
    Partial<ResolutionQueueResponse> & { active_links?: EntityMergeLink[] }
  >('/api/v1/resolution/candidates', token, { method: 'GET', signal });
  const mergeLinks = Array.isArray(payload.merge_links)
    ? payload.merge_links
    : Array.isArray(payload.active_links)
      ? payload.active_links
      : [];
  return {
    candidates: Array.isArray(payload.candidates) ? payload.candidates : [],
    merge_links: mergeLinks,
  };
}

export async function mergeEntities(
  payload: { source_entity_id: string; target_entity_id: string; candidate_id?: string },
  token: string,
): Promise<EntityMergeLink> {
  return apiFetch<EntityMergeLink>('/api/v1/resolution/merge', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function splitEntityLink(linkId: string, token: string): Promise<EntityMergeLink> {
  return apiFetch<EntityMergeLink>(
    `/api/v1/resolution/${encodeURIComponent(linkId)}/split`,
    token,
    { method: 'POST' },
  );
}

export async function rejectResolutionCandidate(
  candidateId: string,
  token: string,
): Promise<ResolutionCandidate> {
  return apiFetch<ResolutionCandidate>(
    `/api/v1/resolution/candidates/${encodeURIComponent(candidateId)}/reject`,
    token,
    { method: 'POST' },
  );
}

export async function undoResolutionCandidate(
  candidateId: string,
  token: string,
): Promise<ResolutionCandidate | EntityMergeLink> {
  return apiFetch<ResolutionCandidate | EntityMergeLink>(
    `/api/v1/resolution/candidates/${encodeURIComponent(candidateId)}/undo`,
    token,
    { method: 'POST' },
  );
}

export async function fetchAuditLogs(
  token: string,
  filtersOrSignal?: AuditLogFilters | AbortSignal,
  maybeSignal?: AbortSignal,
): Promise<AuditLogEntry[]> {
  const isSignal = filtersOrSignal instanceof AbortSignal;
  const filters: AuditLogFilters = isSignal ? {} : (filtersOrSignal ?? {});
  const signal = isSignal ? filtersOrSignal : maybeSignal;
  const qs = buildAuditQueryString(filters);
  const payload = await apiFetch<
    { items?: AuditLogEntry[]; audit_logs?: AuditLogEntry[] } | AuditLogEntry[]
  >(`/api/v1/audit-logs${qs}`, token, { method: 'GET', signal });
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload.items)) {
    return payload.items;
  }
  return Array.isArray(payload.audit_logs) ? payload.audit_logs : [];
}

export async function exportAuditLogs(
  format: 'csv' | 'json',
  filters: AuditLogFilters,
  token: string,
): Promise<string> {
  const params = new URLSearchParams(buildAuditQueryString(filters).replace(/^\?/, ''));
  params.set('format', format);
  const response = await fetch(`/api/v1/audit-logs/export?${params.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: format === 'csv' ? 'text/csv' : 'application/json',
    },
  });
  if (!response.ok) {
    throw new ApiError(response.status, `HTTP ${response.status}`);
  }
  return response.text();
}

export async function fetchSsoProviders(
  token: string,
  signal?: AbortSignal,
): Promise<SsoProviderConfig[]> {
  const payload = await apiFetch<{ providers?: SsoProviderConfig[] } | SsoProviderConfig[]>(
    '/api/v1/sso/providers',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.providers) ? payload.providers : [];
}

export async function createSsoProvider(
  input: CreateSsoProviderInput,
  token: string,
): Promise<SsoProviderConfig> {
  return apiFetch<SsoProviderConfig>('/api/v1/sso/providers', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function testSsoProvider(id: string, token: string): Promise<SsoTestResult> {
  return apiFetch<SsoTestResult>(
    `/api/v1/sso/providers/${encodeURIComponent(id)}/test`,
    token,
    { method: 'POST' },
  );
}

export async function fetchAuthCapabilities(
  token: string,
  signal?: AbortSignal,
): Promise<AuthCapabilities> {
  return apiFetch<AuthCapabilities>('/api/v1/admin/auth-capabilities', token, {
    method: 'GET',
    signal,
  });
}

export async function fetchInvites(
  token: string,
  signal?: AbortSignal,
): Promise<UserInvite[]> {
  const payload = await apiFetch<{ invites?: UserInvite[] } | UserInvite[]>(
    '/api/v1/auth/invites',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.invites) ? payload.invites : [];
}

export async function createInvite(
  input: CreateInviteInput,
  token: string,
): Promise<CreateInviteResponse> {
  return apiFetch<CreateInviteResponse>('/api/v1/auth/invites', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchUsers(token: string, signal?: AbortSignal): Promise<AdminUser[]> {
  const payload = await apiFetch<{ users?: AdminUser[]; items?: AdminUser[] } | AdminUser[]>(
    '/api/v1/admin/users',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload.users)) {
    return payload.users;
  }
  return Array.isArray(payload.items) ? payload.items : [];
}

export async function updateUser(
  userId: string,
  input: UpdateUserInput,
  token: string,
): Promise<AdminUser> {
  return apiFetch<AdminUser>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, token, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function resetUserAccess(
  userId: string,
  token: string,
): Promise<{ user_id: string; status: string }> {
  return apiFetch<{ user_id: string; status: string }>(
    `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-access`,
    token,
    { method: 'POST' },
  );
}

export async function importUsersCsv(
  csvContent: string,
  token: string,
): Promise<CsvImportResult> {
  return apiFetch<CsvImportResult>('/api/v1/admin/users/import-csv', token, {
    method: 'POST',
    body: JSON.stringify({ csv_content: csvContent }),
  });
}

export async function fetchTeams(token: string, signal?: AbortSignal): Promise<AdminTeam[]> {
  const payload = await apiFetch<{ teams?: AdminTeam[]; items?: AdminTeam[] } | AdminTeam[]>(
    '/api/v1/admin/teams',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload.teams)) {
    return payload.teams;
  }
  return Array.isArray(payload.items) ? payload.items : [];
}

export async function createTeam(
  input: CreateTeamInput,
  token: string,
): Promise<AdminTeam> {
  return apiFetch<AdminTeam>('/api/v1/admin/teams', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchRoleMatrix(
  token: string,
  signal?: AbortSignal,
): Promise<RoleMatrixEntry[]> {
  const payload = await apiFetch<
    | { roles?: Array<Partial<RoleMatrixEntry> & { description?: string }> }
    | Array<Partial<RoleMatrixEntry> & { description?: string }>
  >('/api/v1/admin/roles', token, { method: 'GET', signal });
  const rawRoles = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.roles)
      ? payload.roles
      : [];
  return rawRoles.map((entry) => {
    const permissions = Array.isArray(entry.permissions) ? entry.permissions : [];
    const plainCapabilities = Array.isArray(entry.plain_capabilities)
      ? entry.plain_capabilities
      : permissions;
    const role = (entry.role ?? 'viewer') as InviteRole;
    return {
      role,
      label: entry.label ?? role.charAt(0).toUpperCase() + role.slice(1),
      summary: entry.summary ?? entry.description ?? '',
      permissions,
      plain_capabilities: plainCapabilities,
    };
  });
}

export async function fetchApiTokens(
  token: string,
  signal?: AbortSignal,
): Promise<ApiTokenMetadata[]> {
  const payload = await apiFetch<{ tokens?: ApiTokenMetadata[] } | ApiTokenMetadata[]>(
    '/api/v1/auth/tokens',
    token,
    { method: 'GET', signal },
  );
  if (Array.isArray(payload)) {
    return payload;
  }
  return Array.isArray(payload.tokens) ? payload.tokens : [];
}

export async function createApiToken(
  input: CreateApiTokenInput,
  token: string,
): Promise<CreateApiTokenResponse> {
  return apiFetch<CreateApiTokenResponse>('/api/v1/auth/tokens', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function revokeApiToken(
  tokenId: string,
  token: string,
): Promise<{ id: string; revoked: boolean }> {
  return apiFetch<{ id: string; revoked: boolean }>(
    `/api/v1/auth/tokens/${encodeURIComponent(tokenId)}`,
    token,
    { method: 'DELETE' },
  );
}

export async function fetchTenants(
  token: string,
  signal?: AbortSignal,
): Promise<TenantWorkspace[]> {
  const payload = await apiFetch<
    { tenants?: TenantWorkspace[]; items?: TenantWorkspace[] } | TenantWorkspace[]
  >('/api/v1/admin/tenants', token, { method: 'GET', signal });
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload.tenants)) {
    return payload.tenants;
  }
  return Array.isArray(payload.items) ? payload.items : [];
}

export async function createTenant(
  input: CreateTenantInput,
  token: string,
): Promise<TenantWorkspace> {
  return apiFetch<TenantWorkspace>('/api/v1/admin/tenants', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateTenant(
  tenantId: string,
  input: UpdateTenantInput,
  token: string,
): Promise<TenantWorkspace> {
  return apiFetch<TenantWorkspace>(
    `/api/v1/admin/tenants/${encodeURIComponent(tenantId)}`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export async function fetchRetentionPolicy(
  token: string,
  signal?: AbortSignal,
): Promise<RetentionPolicy> {
  return apiFetch<RetentionPolicy>('/api/v1/connections/retention', token, {
    method: 'GET',
    signal,
  });
}

export async function updateRetentionPolicy(
  input: Omit<RetentionPolicy, 'updated_at'>,
  token: string,
): Promise<RetentionPolicy> {
  return apiFetch<RetentionPolicy>('/api/v1/connections/retention', token, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function fetchAiEngineConfig(
  token: string,
  signal?: AbortSignal,
): Promise<AiEngineConfig> {
  return apiFetch<AiEngineConfig>('/api/v1/connections/ai-engine', token, {
    method: 'GET',
    signal,
  });
}

export async function updateAiEngineConfig(
  input: AiEngineConfig,
  token: string,
): Promise<AiEngineConfig> {
  return apiFetch<AiEngineConfig>('/api/v1/connections/ai-engine', token, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function fetchPrivacySettings(
  token: string,
  signal?: AbortSignal,
): Promise<PrivacySettings> {
  return apiFetch<PrivacySettings>('/api/v1/admin/privacy', token, {
    method: 'GET',
    signal,
  });
}

export async function updatePrivacySettings(
  input: Pick<PrivacySettings, 'pii_masking_rules'>,
  token: string,
): Promise<PrivacySettings> {
  return apiFetch<PrivacySettings>('/api/v1/admin/privacy', token, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function fetchPrivacyEgressCheck(
  token: string,
  signal?: AbortSignal,
): Promise<PrivacyEgressCheck> {
  return apiFetch<PrivacyEgressCheck>('/api/v1/admin/privacy/egress-check', token, {
    method: 'GET',
    signal,
  });
}

export async function exportTenantData(token: string): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>('/api/v1/admin/privacy/export', token, {
    method: 'POST',
  });
}

export async function deleteTenantData(
  confirmPhrase: string,
  token: string,
): Promise<{ status: string; deleted_records: number }> {
  return apiFetch<{ status: string; deleted_records: number }>(
    '/api/v1/admin/privacy/delete',
    token,
    {
      method: 'POST',
      body: JSON.stringify({ confirm_phrase: confirmPhrase }),
    },
  );
}

export async function fetchWorkspaceSettings(
  token: string,
  signal?: AbortSignal,
): Promise<WorkspaceSettings> {
  const payload = await apiFetch<WorkspaceSettings | { settings?: WorkspaceSettings }>(
    '/api/v1/admin/settings',
    token,
    {
      method: 'GET',
      signal,
    },
  );
  if (payload && typeof payload === 'object' && 'settings' in payload && payload.settings) {
    return payload.settings;
  }
  return payload as WorkspaceSettings;
}

export async function updateWorkspaceSettings(
  input: Partial<WorkspaceSettings>,
  token: string,
): Promise<WorkspaceSettings> {
  const payload = await apiFetch<WorkspaceSettings | { settings?: WorkspaceSettings }>(
    '/api/v1/admin/settings',
    token,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  );
  if (payload && typeof payload === 'object' && 'settings' in payload && payload.settings) {
    return payload.settings;
  }
  return payload as WorkspaceSettings;
}

export async function fetchLicenseStatus(
  token: string,
  signal?: AbortSignal,
): Promise<LicenseStatus> {
  return apiFetch<LicenseStatus>('/api/v1/admin/license', token, {
    method: 'GET',
    signal,
  });
}

export async function uploadOfflineLicense(
  licensePayload: string,
  token: string,
): Promise<LicenseStatus> {
  return apiFetch<LicenseStatus>('/api/v1/admin/license/upload', token, {
    method: 'POST',
    body: JSON.stringify({ license_payload: licensePayload }),
  });
}

export async function fetchSystemHealth(
  token: string,
  signal?: AbortSignal,
): Promise<SystemHealthStatus> {
  const raw = await apiFetch<
    Partial<SystemHealthStatus> & {
      status?: 'healthy' | 'degraded' | 'down';
      components?:
        | SystemHealthComponent[]
        | Record<string, { status?: string; detail?: string; latency_ms?: number }>;
      ingest?: { data_sources_total?: number; data_sources_enabled?: number };
    }
  >('/api/v1/admin/system-health', token, {
    method: 'GET',
    signal,
  });
  const components: SystemHealthComponent[] = Array.isArray(raw.components)
    ? raw.components
    : raw.components && typeof raw.components === 'object'
      ? (
          Object.entries(raw.components) as Array<
            [string, { status?: string; detail?: string; latency_ms?: number } | undefined]
          >
        ).map(([name, info]) => ({
          name,
          status:
            info?.status === 'degraded' || info?.status === 'down'
              ? info.status
              : 'healthy',
          detail: info?.detail,
          latency_ms: info?.latency_ms,
        }))
      : [];
  return {
    overall_status: raw.overall_status ?? raw.status ?? 'healthy',
    ingest_rate_per_sec: raw.ingest_rate_per_sec ?? 0,
    queue_lag: raw.queue_lag ?? 0,
    storage_used_bytes: raw.storage_used_bytes ?? 0,
    storage_total_bytes: raw.storage_total_bytes ?? 0,
    collectors_active:
      raw.collectors_active ?? raw.ingest?.data_sources_enabled ?? 0,
    collectors_total: raw.collectors_total ?? raw.ingest?.data_sources_total ?? 0,
    components,
    checked_at: raw.checked_at ?? new Date().toISOString(),
  };
}

export async function downloadDiagnosticsBundle(
  token: string,
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>('/api/v1/admin/diagnostics/bundle', token, {
    method: 'POST',
  });
}

export async function fetchSystemInfo(
  token: string,
  signal?: AbortSignal,
): Promise<SystemInfo> {
  return apiFetch<SystemInfo>('/api/v1/admin/system-info', token, {
    method: 'GET',
    signal,
  });
}

export interface UsageQuotaMetric {
  used: number;
  limit: number;
  unit?: string;
}

export interface AdminUsageResponse {
  hosts: UsageQuotaMetric;
  ingest_gb_per_day: UsageQuotaMetric;
  retention_days: UsageQuotaMetric;
  ai_queries_30d: UsageQuotaMetric;
  users: UsageQuotaMetric;
  api_tokens: UsageQuotaMetric;
  checked_at?: string;
}

export type ConfigCategory =
  | 'alert_rules'
  | 'dashboards'
  | 'notification_channels'
  | 'telemetry_profiles';

export interface ConfigExportResponse {
  schema_version: string;
  exported_at: string;
  categories: ConfigCategory[];
  bundle: Record<string, unknown[]>;
}

export interface ConfigImportRequest {
  dry_run: boolean;
  categories?: ConfigCategory[];
  bundle: Record<string, unknown[]>;
}

export interface ConfigImportCategorySummary {
  create: number;
  update: number;
  skip: number;
}

export interface ConfigImportResponse {
  dry_run: boolean;
  applied: boolean;
  summary: Record<string, ConfigImportCategorySummary>;
  warnings: string[];
}

export async function fetchAdminUsage(
  token: string,
  signal?: AbortSignal,
): Promise<AdminUsageResponse> {
  return apiFetch<AdminUsageResponse>('/api/v1/admin/usage', token, {
    method: 'GET',
    signal,
  });
}

export async function exportConfigBundle(
  token: string,
  categories: ConfigCategory[],
): Promise<ConfigExportResponse> {
  return apiFetch<ConfigExportResponse>('/api/v1/config/export', token, {
    method: 'POST',
    body: JSON.stringify({ categories }),
  });
}

export async function importConfigBundle(
  token: string,
  payload: ConfigImportRequest,
): Promise<ConfigImportResponse> {
  return apiFetch<ConfigImportResponse>('/api/v1/config/import', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
