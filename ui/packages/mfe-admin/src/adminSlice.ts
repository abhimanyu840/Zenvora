import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  AdminTeam,
  AdminUser,
  AiEngineConfig,
  ApiTokenMetadata,
  AuditLogEntry,
  AuthCapabilities,
  EntityMergeLink,
  LicenseStatus,
  PrivacyEgressCheck,
  PrivacySettings,
  ResolutionCandidate,
  RetentionPolicy,
  RoleMatrixEntry,
  SsoProviderConfig,
  SystemHealthStatus,
  SystemInfo,
  TenantWorkspace,
  WorkspaceSettings,
} from './adminApi';

export type AdminTab =
  | 'users'
  | 'duplicates'
  | 'privacy'
  | 'audit'
  | 'settings'
  | 'resolution'
  | 'sso';

export interface AdminState {
  activeTab: AdminTab;
  candidates: ResolutionCandidate[];
  mergeLinks: EntityMergeLink[];
  auditLogs: AuditLogEntry[];
  ssoProviders: SsoProviderConfig[];
  users?: AdminUser[];
  teams?: AdminTeam[];
  roles?: RoleMatrixEntry[];
  apiTokens?: ApiTokenMetadata[];
  tenants?: TenantWorkspace[];
  privacy?: PrivacySettings | null;
  retention?: RetentionPolicy | null;
  aiEngine?: AiEngineConfig | null;
  egressCheck?: PrivacyEgressCheck | null;
  workspaceSettings?: WorkspaceSettings | null;
  license?: LicenseStatus | null;
  systemHealth?: SystemHealthStatus | null;
  systemInfo?: SystemInfo | null;
  authCapabilities?: AuthCapabilities | null;
  loading: boolean;
  error: SerializedApiError | string | null;
  lastFetchedAt: number | null;
}

const initialState: AdminState = {
  activeTab: 'resolution',
  candidates: [],
  mergeLinks: [],
  auditLogs: [],
  ssoProviders: [],
  users: [],
  teams: [],
  roles: [],
  apiTokens: [],
  tenants: [],
  privacy: null,
  retention: null,
  aiEngine: null,
  egressCheck: null,
  workspaceSettings: null,
  license: null,
  systemHealth: null,
  systemInfo: null,
  authCapabilities: null,
  loading: true,
  error: null,
  lastFetchedAt: null,
};

export const adminSlice = createSlice({
  name: 'admin',
  initialState,
  reducers: {
    setActiveTab(state, action: PayloadAction<AdminTab>) {
      state.activeTab = action.payload;
    },
    setAdminLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setResolutionData(
      state,
      action: PayloadAction<{ candidates: ResolutionCandidate[]; mergeLinks: EntityMergeLink[] }>,
    ) {
      state.candidates = action.payload.candidates;
      state.mergeLinks = action.payload.mergeLinks;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setAuditLogs(state, action: PayloadAction<AuditLogEntry[]>) {
      state.auditLogs = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setSsoProviders(state, action: PayloadAction<SsoProviderConfig[]>) {
      state.ssoProviders = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    addSsoProvider(state, action: PayloadAction<SsoProviderConfig>) {
      state.ssoProviders.unshift(action.payload);
    },
    setUsers(state, action: PayloadAction<AdminUser[]>) {
      state.users = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setTeams(state, action: PayloadAction<AdminTeam[]>) {
      state.teams = action.payload;
    },
    setRoles(state, action: PayloadAction<RoleMatrixEntry[]>) {
      state.roles = action.payload;
    },
    setApiTokens(state, action: PayloadAction<ApiTokenMetadata[]>) {
      state.apiTokens = action.payload;
    },
    addApiToken(state, action: PayloadAction<ApiTokenMetadata>) {
      if (!state.apiTokens) {
        state.apiTokens = [];
      }
      state.apiTokens.unshift(action.payload);
    },
    removeApiToken(state, action: PayloadAction<string>) {
      state.apiTokens = (state.apiTokens ?? []).map((t) =>
        t.id === action.payload ? { ...t, revoked_at: new Date().toISOString() } : t,
      );
    },
    setAdminTenants(state, action: PayloadAction<TenantWorkspace[]>) {
      state.tenants = action.payload;
    },
    setPrivacySettings(state, action: PayloadAction<PrivacySettings | null>) {
      state.privacy = action.payload;
    },
    setRetentionPolicy(state, action: PayloadAction<RetentionPolicy | null>) {
      state.retention = action.payload;
    },
    setAiEngineConfig(state, action: PayloadAction<AiEngineConfig | null>) {
      state.aiEngine = action.payload;
    },
    setEgressCheck(state, action: PayloadAction<PrivacyEgressCheck | null>) {
      state.egressCheck = action.payload;
    },
    setWorkspaceSettings(state, action: PayloadAction<WorkspaceSettings | null>) {
      state.workspaceSettings = action.payload;
    },
    setLicenseStatus(state, action: PayloadAction<LicenseStatus | null>) {
      state.license = action.payload;
    },
    setSystemHealth(state, action: PayloadAction<SystemHealthStatus | null>) {
      state.systemHealth = action.payload;
    },
    setSystemInfo(state, action: PayloadAction<SystemInfo | null>) {
      state.systemInfo = action.payload;
    },
    setAuthCapabilities(state, action: PayloadAction<AuthCapabilities | null>) {
      state.authCapabilities = action.payload;
    },
    setAdminError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.loading = false;
    },
    resetAdminData(state) {
      state.candidates = [];
      state.mergeLinks = [];
      state.auditLogs = [];
      state.ssoProviders = [];
      state.users = [];
      state.teams = [];
      state.roles = [];
      state.apiTokens = [];
      state.tenants = [];
      state.privacy = null;
      state.retention = null;
      state.aiEngine = null;
      state.egressCheck = null;
      state.workspaceSettings = null;
      state.license = null;
      state.systemHealth = null;
      state.systemInfo = null;
      state.authCapabilities = null;
      state.error = null;
      state.lastFetchedAt = null;
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof adminSlice> {}
}

export const injectedAdminReducer = adminSlice.injectInto(rootReducer);
export const {
  setActiveTab,
  setAdminLoading,
  setResolutionData,
  setAuditLogs,
  setSsoProviders,
  addSsoProvider,
  setUsers,
  setTeams,
  setRoles,
  setApiTokens,
  addApiToken,
  removeApiToken,
  setAdminTenants,
  setPrivacySettings,
  setRetentionPolicy,
  setAiEngineConfig,
  setEgressCheck,
  setWorkspaceSettings,
  setLicenseStatus,
  setSystemHealth,
  setSystemInfo,
  setAuthCapabilities,
  setAdminError,
  resetAdminData,
} = adminSlice.actions;
