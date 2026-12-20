import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  DataTable,
  EmptyState,
  ErrorPanel,
  Input,
  Modal,
  Select,
  StatusPill,
  TableRegion,
  TechnicalDetails,
  type ColumnDef,
} from '@zenvora/design-system';
import {
  addLdapServer,
  removeLdapServer,
  serializeApiError,
  toggleLdapServer,
  uiShellSlice,
  useAppDispatch,
  useAppSelector,
  useFormatters,
} from '@zenvora/shell';
import {
  createApiToken,
  createInvite,
  createSsoProvider,
  createTeam,
  createTenant,
  fetchApiTokens,
  fetchAuthCapabilities,
  fetchInvites,
  fetchRoleMatrix,
  fetchSsoProviders,
  fetchTeams,
  fetchTenants,
  fetchUsers,
  fetchWorkspaceSettings,
  importUsersCsv,
  resetUserAccess,
  revokeApiToken,
  testSsoProvider,
  updateTenant,
  updateUser,
  updateWorkspaceSettings,
  type AdminTeam,
  type AdminUser,
  type ApiTokenMetadata,
  type AuthCapabilities,
  type CreateInviteResponse,
  type CreateApiTokenResponse,
  type CsvImportResult,
  type InviteRole,
  type RoleMatrixEntry,
  type SsoProviderConfig,
  type SsoTestResult,
  type TenantWorkspace,
  type UserInvite,
} from '../adminApi';
import {
  addApiToken,
  addSsoProvider,
  removeApiToken,
  setAdminError,
  setAdminTenants,
  setApiTokens,
  setAuthCapabilities,
  setRoles,
  setSsoProviders,
  setTeams,
  setUsers,
  setWorkspaceSettings,
} from '../adminSlice';
import { adminStyles } from '../admin.stylex';

const ROLE_OPTIONS: ReadonlyArray<{ value: InviteRole; label: string }> = [
  { value: 'viewer', label: 'Viewer (read-only)' },
  { value: 'operator', label: 'Operator (manage alerts & hosts)' },
  { value: 'auditor', label: 'Auditor (read-only + audit exports)' },
  { value: 'admin', label: 'Admin (full workspace control)' },
];

const DEFAULT_ROLE_MATRIX: RoleMatrixEntry[] = [
  {
    role: 'viewer',
    label: 'Viewer',
    summary: 'Can view dashboards, servers, alerts, and incidents. Cannot change settings or acknowledge alerts.',
    permissions: ['metrics:read', 'hosts:read', 'logs:read', 'incidents:read'],
    plain_capabilities: [
      'View server health, metrics, logs, and service maps',
      'Inspect open problems and root-cause summaries',
      'Cannot modify alert rules, users, or workspace settings',
    ],
  },
  {
    role: 'operator',
    label: 'Operator',
    summary: 'Can investigate and resolve problems, tune alert rules, and manage agentless connections.',
    permissions: ['metrics:read', 'hosts:write', 'alerts:write', 'incidents:write', 'connections:write'],
    plain_capabilities: [
      'Everything Viewer can do',
      'Acknowledge/resolve problems and create alert rules',
      'Manage agentless collectors and confirm duplicate servers',
    ],
  },
  {
    role: 'auditor',
    label: 'Auditor',
    summary: 'Read-only access across observability views plus full Audit Log search and CSV/JSON export.',
    permissions: ['metrics:read', 'audit:read', 'audit:export', 'privacy:read'],
    plain_capabilities: [
      'Read-only access to dashboards, alerts, and topology',
      'Search and export immutable Audit Log records',
      'Cannot modify users, tokens, or workspace configuration',
    ],
  },
  {
    role: 'admin',
    label: 'Workspace Admin',
    summary: 'Full administrative control over users, teams, sign-in methods, API tokens, privacy, and settings.',
    permissions: ['*'],
    plain_capabilities: [
      'Invite, deactivate, and assign roles/teams to users',
      'Configure OIDC/SAML sign-in methods and issue API tokens',
      'Manage retention, AI privacy controls, white-labeling, and licenses',
    ],
  },
];

const DEMO_USERS: AdminUser[] = [
  {
    id: 'demo-usr-1',
    email: 'sre-lead@corp.local',
    display_name: 'Priya Nair',
    role: 'admin',
    teams: ['platform-sre', 'payments'],
    is_active: true,
    last_active_at: '2026-12-07T14:55:00Z',
    created_at: '2026-10-01T08:00:00Z',
  },
  {
    id: 'demo-usr-2',
    email: 'oncall-ops@corp.local',
    display_name: 'Marcus Chen',
    role: 'operator',
    teams: ['payments'],
    is_active: true,
    last_active_at: '2026-12-07T14:42:00Z',
    created_at: '2026-10-14T09:30:00Z',
  },
  {
    id: 'demo-usr-3',
    email: 'sec-audit@corp.local',
    display_name: 'Elena Rostova',
    role: 'auditor',
    teams: ['security-compliance'],
    is_active: true,
    last_active_at: '2026-12-06T18:10:00Z',
    created_at: '2026-11-02T11:15:00Z',
  },
];

const DEMO_TEAMS: AdminTeam[] = [
  { id: 'team-1', name: 'platform-sre', description: 'Core infrastructure & observability', member_count: 6, created_at: '2026-10-01T08:00:00Z' },
  { id: 'team-2', name: 'payments', description: 'Checkout & ledger services', member_count: 9, created_at: '2026-10-05T10:00:00Z' },
  { id: 'team-3', name: 'security-compliance', description: 'SOC2 & audit readiness', member_count: 3, created_at: '2026-11-01T12:00:00Z' },
];

const DEMO_SSO_PROVIDERS: SsoProviderConfig[] = [
  {
    id: 'demo-sso-1',
    protocol: 'oidc',
    name: 'Airgap Keycloak IdP',
    issuer: 'https://sso.airgap.local/realms/zenvora',
    audience: 'zenvora-console',
    enabled: true,
  },
];

const DEMO_TOKENS: ApiTokenMetadata[] = [
  {
    id: 'demo-tok-1',
    name: 'terraform-ci-deployer',
    prefix: 'hb_svc_94a2',
    role: 'operator',
    scopes: ['read:metrics', 'write:connections'],
    token_kind: 'service',
    expires_at: '2027-03-01T00:00:00Z',
    last_used_at: '2026-12-07T13:20:00Z',
    revoked_at: null,
    created_at: '2026-11-15T10:00:00Z',
  },
  {
    id: 'demo-tok-2',
    name: 'local-cli-token',
    prefix: 'hb_usr_31f0',
    role: 'admin',
    scopes: ['read:all', 'write:all'],
    token_kind: 'user',
    expires_at: '2027-01-15T00:00:00Z',
    last_used_at: '2026-12-07T15:05:00Z',
    revoked_at: null,
    created_at: '2026-12-01T08:00:00Z',
  },
];

const DEMO_TENANTS: TenantWorkspace[] = [
  {
    id: 'default',
    name: 'Global Prod (Default)',
    tier: 'Enterprise',
    status: 'active',
    quotas: { max_hosts: 5000, max_users: 250, max_tokens: 100 },
    usage: { hosts: 1420, users: 42, tokens: 18 },
  },
  {
    id: 'emea-core',
    name: 'EMEA Core Banking',
    tier: 'Regulated',
    status: 'active',
    quotas: { max_hosts: 3000, max_users: 120, max_tokens: 50 },
    usage: { hosts: 980, users: 29, tokens: 11 },
  },
];

const localStyles = stylex.create({
  subNavRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceSm,
  },
  textarea: {
    width: '100%',
    minHeight: '140px',
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusSm,
    padding: tokens.spaceSm,
    fontFamily: tokens.fontMono,
    fontSize: '12px',
    resize: 'vertical',
  },
  badgeRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px',
  },
  secretCode: {
    fontFamily: tokens.fontMono,
    fontSize: '12px',
    wordBreak: 'break-all',
    color: tokens.accentPrimary,
  },
  quotaBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: '160px',
  },
  quotaLabel: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textSecondary,
  },
  listItem: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceSm,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  capList: {
    marginTop: 0,
    marginBottom: 0,
    paddingLeft: '18px',
    fontSize: '13px',
    color: tokens.textSecondary,
  },
});

export function UsersAccessSection() {
  const { formatDate, formatDateTime } = useFormatters();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const currentRole = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const ldapServers = useAppSelector((s) => s.uiShell.ldapServers);
  const adminState = useAppSelector((s) => s.admin);

  const users = adminState?.users ?? [];
  const teams = adminState?.teams ?? [];
  const roles = (adminState?.roles?.length ? adminState.roles : DEFAULT_ROLE_MATRIX);
  const ssoProviders = adminState?.ssoProviders ?? [];
  const apiTokens = adminState?.apiTokens ?? [];
  const tenants = adminState?.tenants ?? [];
  const authCapabilities = adminState?.authCapabilities ?? null;
  const workspaceSettings = adminState?.workspaceSettings ?? null;
  const error = adminState?.error ?? null;

  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [invites, setInvites] = useState<UserInvite[]>([]);
  const [latestInvite, setLatestInvite] = useState<CreateInviteResponse | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('viewer');
  const [submittingInvite, setSubmittingInvite] = useState(false);

  // Team form
  const [teamName, setTeamName] = useState('');
  const [teamDescription, setTeamDescription] = useState('');
  const [submittingTeam, setSubmittingTeam] = useState(false);

  // CSV bulk import modal
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvContent, setCsvContent] = useState('email,role,teams\nalice@corp.local,operator,platform-sre\n');
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvResult, setCsvResult] = useState<CsvImportResult | null>(null);

  // SSO form
  const [protocol, setProtocol] = useState<'oidc' | 'saml'>('oidc');
  const [providerName, setProviderName] = useState('');
  const [issuer, setIssuer] = useState('');
  const [audience, setAudience] = useState('');
  const [jwksUrl, setJwksUrl] = useState('');
  const [emailDomains, setEmailDomains] = useState('');
  const [submittingSso, setSubmittingSso] = useState(false);
  const [ssoTestResults, setSsoTestResults] = useState<Record<string, SsoTestResult>>({});

  // LDAP form
  const [ldapName, setLdapName] = useState('Corp Active Directory');
  const [ldapHost, setLdapHost] = useState('ldap.corp.local');
  const [ldapPort, setLdapPort] = useState('636');
  const [ldapBaseDn, setLdapBaseDn] = useState('dc=corp,dc=local');
  const [ldapBindDn, setLdapBindDn] = useState('cn=readonly,dc=corp,dc=local');
  const [ldapUserFilter, setLdapUserFilter] = useState('(uid={{username}})');
  const [ldapUseTls, setLdapUseTls] = useState(true);

  // API token form — T-33-14: raw secret held ONLY in local ephemeral state
  const [tokenName, setTokenName] = useState('');
  const [tokenRole, setTokenRole] = useState<InviteRole>('operator');
  const [tokenKind, setTokenKind] = useState<'user' | 'service'>('service');
  const [tokenScopes, setTokenScopes] = useState('read:metrics, write:ingest');
  const [tokenTtlDays, setTokenTtlDays] = useState('90');
  const [submittingToken, setSubmittingToken] = useState(false);
  const [createdToken, setCreatedToken] = useState<CreateApiTokenResponse | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Tenants / Workspaces (Platform Admin)
  const [tenantName, setTenantName] = useState('');
  const [tenantTier, setTenantTier] = useState('Enterprise');
  const [tenantMaxHosts, setTenantMaxHosts] = useState('1000');
  const [tenantMaxUsers, setTenantMaxUsers] = useState('100');
  const [tenantMaxTokens, setTenantMaxTokens] = useState('50');
  const [tenantAdminEmail, setTenantAdminEmail] = useState('');
  const [submittingTenant, setSubmittingTenant] = useState(false);
  const [tenantForbidden, setTenantForbidden] = useState(false);
  const [editingTenant, setEditingTenant] = useState<TenantWorkspace | null>(null);
  const [editMaxHosts, setEditMaxHosts] = useState('1000');
  const [editMaxUsers, setEditMaxUsers] = useState('100');
  const [editMaxTokens, setEditMaxTokens] = useState('50');

  const epochRef = useRef(0);

  // Clear copy-once secrets on unmount (T-33-14)
  useEffect(() => {
    return () => {
      setCreatedToken(null);
      setLatestInvite(null);
    };
  }, []);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      epochRef.current += 1;
      const currentEpoch = epochRef.current;

      if (dataMode === 'demo') {
        dispatch(setUsers(DEMO_USERS));
        dispatch(setTeams(DEMO_TEAMS));
        dispatch(setRoles(DEFAULT_ROLE_MATRIX));
        dispatch(setSsoProviders(DEMO_SSO_PROVIDERS));
        dispatch(setApiTokens(DEMO_TOKENS));
        dispatch(setAdminTenants(DEMO_TENANTS));
        dispatch(
          setAuthCapabilities({
            saml_enabled: false,
            require_sso: false,
            allow_private_sso_urls: true,
            ldap_supported: false,
          }),
        );
        setTenantForbidden(false);
        setLoading(false);
        return;
      }

      setLoading(true);
      setTenantForbidden(false);
      try {
        const [
          userList,
          teamList,
          roleList,
          inviteList,
          providerList,
          caps,
          tokenList,
          wsSettings,
        ] = await Promise.all([
          fetchUsers(token, signal).catch(() => [] as AdminUser[]),
          fetchTeams(token, signal).catch(() => [] as AdminTeam[]),
          fetchRoleMatrix(token, signal).catch(() => DEFAULT_ROLE_MATRIX),
          fetchInvites(token, signal).catch(() => [] as UserInvite[]),
          fetchSsoProviders(token, signal),
          fetchAuthCapabilities(token, signal).catch(() => null as AuthCapabilities | null),
          fetchApiTokens(token, signal).catch(() => [] as ApiTokenMetadata[]),
          fetchWorkspaceSettings(token, signal).catch(() => null),
        ]);

        let tenantList: TenantWorkspace[] = [];
        try {
          tenantList = await fetchTenants(token, signal);
        } catch {
          setTenantForbidden(true);
        }

        if (!signal?.aborted && currentEpoch === epochRef.current) {
          dispatch(setUsers(userList));
          dispatch(setTeams(teamList));
          dispatch(setRoles(roleList.length > 0 ? roleList : DEFAULT_ROLE_MATRIX));
          setInvites(inviteList);
          dispatch(setSsoProviders(providerList));
          if (caps) {
            dispatch(setAuthCapabilities(caps));
          }
          dispatch(setApiTokens(tokenList));
          if (wsSettings) {
            dispatch(setWorkspaceSettings(wsSettings));
          }
          dispatch(setAdminTenants(tenantList));
          if (tenantList.length > 0) {
            dispatch(
              uiShellSlice.actions.setTenants(
                tenantList.map((tn) => ({ id: tn.id, name: tn.name, tier: tn.tier })),
              ),
            );
          }
          setLoading(false);
        }
      } catch (err) {
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          dispatch(setAdminError(serializeApiError(err)));
          setLoading(false);
        }
      }
    },
    [dataMode, dispatch, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [activeTenantId, loadAll]);

  const handleUpdateUser = async (userId: string, patch: { role?: InviteRole; is_active?: boolean; teams?: string[] }) => {
    if (dataMode === 'demo') {
      dispatch(
        setUsers(
          users.map((u) => (u.id === userId ? { ...u, ...patch } : u)),
        ),
      );
      setFeedback('Updated user settings (demo mode).');
      return;
    }
    try {
      const updated = await updateUser(userId, patch, token);
      dispatch(setUsers(users.map((u) => (u.id === userId ? updated : u))));
      setFeedback(`Updated ${updated.email}.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const handleResetAccess = async (user: AdminUser) => {
    if (dataMode === 'demo') {
      setFeedback(`Access reset initiated for ${user.email} (demo mode).`);
      return;
    }
    try {
      await resetUserAccess(user.id, token);
      setFeedback(`Active sessions revoked and access reset for ${user.email}.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const handleCreateInvite = async (e: FormEvent) => {
    e.preventDefault();
    const normalizedEmail = inviteEmail.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      dispatch(setAdminError('Enter a valid email address for the invitation.'));
      return;
    }
    setCopiedInvite(false);
    if (dataMode === 'demo') {
      const created: CreateInviteResponse = {
        id: `demo-inv-${Date.now()}`,
        email: normalizedEmail,
        role: inviteRole,
        expires_at: new Date(Date.now() + 72 * 3600_000).toISOString(),
        invite_url: `#/invite?token=demo-invite-${Date.now()}`,
      };
      setLatestInvite(created);
      setInvites((prev) => [
        {
          id: created.id,
          email: created.email,
          role: created.role,
          expires_at: created.expires_at,
          created_at: new Date().toISOString(),
        },
        ...prev,
      ]);
      setInviteEmail('');
      return;
    }

    setSubmittingInvite(true);
    try {
      const created = await createInvite({ email: normalizedEmail, role: inviteRole }, token);
      setLatestInvite(created);
      setInvites((prev) => [
        {
          id: created.id,
          email: created.email,
          role: created.role,
          expires_at: created.expires_at,
          created_at: new Date().toISOString(),
        },
        ...prev,
      ]);
      setInviteEmail('');
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setSubmittingInvite(false);
    }
  };

  const getFullInviteUrl = (inviteUrl: string) =>
    inviteUrl.startsWith('http')
      ? inviteUrl
      : `${window.location.origin}/${inviteUrl.replace(/^\/+/, '')}`;

  const handleCopyInviteLink = async () => {
    if (!latestInvite?.invite_url) return;
    try {
      await navigator.clipboard?.writeText(getFullInviteUrl(latestInvite.invite_url));
      setCopiedInvite(true);
    } catch {
      setCopiedInvite(false);
    }
  };

  const handleCreateTeam = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = teamName.trim();
    if (!trimmed) {
      dispatch(setAdminError('Team name is required.'));
      return;
    }
    if (dataMode === 'demo') {
      dispatch(
        setTeams([
          {
            id: `demo-team-${Date.now()}`,
            name: trimmed,
            description: teamDescription.trim() || null,
            member_count: 0,
            created_at: new Date().toISOString(),
          },
          ...teams,
        ]),
      );
      setTeamName('');
      setTeamDescription('');
      return;
    }
    setSubmittingTeam(true);
    try {
      const created = await createTeam(
        { name: trimmed, description: teamDescription.trim() || undefined },
        token,
      );
      dispatch(setTeams([created, ...teams]));
      setTeamName('');
      setTeamDescription('');
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setSubmittingTeam(false);
    }
  };

  const handleCsvFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvContent(text);
  };

  const handleCsvImport = async () => {
    const lines = csvContent
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      dispatch(setAdminError('CSV content cannot be empty.'));
      return;
    }
    if (lines.length > 501) {
      dispatch(setAdminError('CSV import is capped at 500 user rows per batch.'));
      return;
    }
    if (dataMode === 'demo') {
      const dataRows = lines[0]?.toLowerCase().startsWith('email') ? lines.slice(1) : lines;
      setCsvResult({ imported: dataRows.length, updated: 0, errors: [] });
      return;
    }
    setCsvImporting(true);
    try {
      const result = await importUsersCsv(csvContent, token);
      setCsvResult(result);
      const refreshed = await fetchUsers(token);
      dispatch(setUsers(refreshed));
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setCsvImporting(false);
    }
  };

  const handleCreateSso = async (e: FormEvent) => {
    e.preventDefault();
    if (!providerName.trim() || !issuer.trim() || !audience.trim()) {
      dispatch(setAdminError('Provider name, issuer, and audience are required.'));
      return;
    }
    if (protocol === 'saml' && authCapabilities && !authCapabilities.saml_enabled) {
      dispatch(setAdminError('SAML is disabled by server policy (SEC-10a). Enable HB_SAML_ENABLED on the backend first.'));
      return;
    }
    const domains = emailDomains
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);

    if (dataMode === 'demo') {
      dispatch(
        addSsoProvider({
          id: `demo-sso-${Date.now()}`,
          protocol,
          name: providerName.trim(),
          issuer: issuer.trim(),
          audience: audience.trim(),
          jwks_url: jwksUrl.trim() || undefined,
          email_domains: domains,
          enabled: true,
        }),
      );
      setProviderName('');
      setIssuer('');
      setAudience('');
      setJwksUrl('');
      setEmailDomains('');
      return;
    }
    setSubmittingSso(true);
    try {
      const created = await createSsoProvider(
        {
          protocol,
          name: providerName.trim(),
          issuer: issuer.trim(),
          audience: audience.trim(),
          jwks_url: jwksUrl.trim() || undefined,
          email_domains: domains,
        },
        token,
      );
      dispatch(addSsoProvider(created));
      setProviderName('');
      setIssuer('');
      setAudience('');
      setJwksUrl('');
      setEmailDomains('');
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setSubmittingSso(false);
    }
  };

  const handleTestSso = async (provider: SsoProviderConfig) => {
    if (dataMode === 'demo') {
      setSsoTestResults((prev) => ({
        ...prev,
        [provider.id]: {
          provider_id: provider.id,
          protocol: provider.protocol,
          ok: true,
          message: 'Discovery metadata & JWKS reachable (demo mode).',
          checked_url: provider.issuer,
        },
      }));
      return;
    }
    try {
      const res = await testSsoProvider(provider.id, token);
      setSsoTestResults((prev) => ({ ...prev, [provider.id]: res }));
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const handleToggleRequireSso = async () => {
    const nextValue = !(workspaceSettings?.require_sso ?? authCapabilities?.require_sso ?? false);
    if (dataMode === 'demo') {
      dispatch(
        setAuthCapabilities({
          saml_enabled: authCapabilities?.saml_enabled ?? false,
          require_sso: nextValue,
          allow_private_sso_urls: authCapabilities?.allow_private_sso_urls ?? true,
          ldap_supported: authCapabilities?.ldap_supported ?? false,
        }),
      );
      setFeedback(`Require SSO ${nextValue ? 'enabled' : 'disabled'} (demo mode).`);
      return;
    }
    try {
      const updated = await updateWorkspaceSettings({ require_sso: nextValue }, token);
      dispatch(setWorkspaceSettings(updated));
      if (authCapabilities) {
        dispatch(setAuthCapabilities({ ...authCapabilities, require_sso: nextValue }));
      }
      setFeedback(`Require SSO ${nextValue ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const handleAddLdap = (e: FormEvent) => {
    e.preventDefault();
    const portNum = Number.parseInt(ldapPort, 10);
    if (!ldapName.trim() || !ldapHost.trim() || !ldapBaseDn.trim() || Number.isNaN(portNum)) {
      dispatch(setAdminError('Enter valid LDAP server name, host, port, and Base DN.'));
      return;
    }
    dispatch(
      addLdapServer({
        name: ldapName.trim(),
        host: ldapHost.trim(),
        port: Math.max(1, Math.min(65535, portNum)),
        useTls: ldapUseTls,
        baseDn: ldapBaseDn.trim(),
        bindDn: ldapBindDn.trim(),
        userFilter: ldapUserFilter.trim() || '(uid={{username}})',
        enabled: true,
      }),
    );
  };

  const handleCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) {
      dispatch(setAdminError('Token name is required.'));
      return;
    }
    const scopes = tokenScopes
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const ttlDays = Math.max(1, Math.min(365, Number.parseInt(tokenTtlDays, 10) || 90));
    setCopiedToken(false);

    if (dataMode === 'demo') {
      const raw = `hb_demo_${Math.random().toString(36).slice(2, 14)}`;
      const resp: CreateApiTokenResponse = {
        id: `demo-tok-${Date.now()}`,
        name: tokenName.trim(),
        prefix: raw.slice(0, 10),
        role: tokenRole,
        scopes: scopes.length > 0 ? scopes : ['read:metrics'],
        token_kind: tokenKind,
        expires_at: new Date(Date.now() + ttlDays * 86400_000).toISOString(),
        token: raw,
      };
      setCreatedToken(resp);
      dispatch(
        addApiToken({
          id: resp.id,
          name: resp.name,
          prefix: resp.prefix,
          role: resp.role,
          scopes: resp.scopes,
          token_kind: resp.token_kind,
          expires_at: resp.expires_at,
          last_used_at: null,
          revoked_at: null,
          created_at: new Date().toISOString(),
        }),
      );
      setTokenName('');
      return;
    }

    setSubmittingToken(true);
    try {
      const resp = await createApiToken(
        {
          name: tokenName.trim(),
          role: tokenRole,
          scopes: scopes.length > 0 ? scopes : ['read:metrics'],
          token_kind: tokenKind,
          ttl_days: ttlDays,
        },
        token,
      );
      setCreatedToken(resp);
      dispatch(
        addApiToken({
          id: resp.id,
          name: resp.name,
          prefix: resp.prefix,
          role: resp.role,
          scopes: resp.scopes,
          token_kind: resp.token_kind,
          expires_at: resp.expires_at,
          last_used_at: null,
          revoked_at: null,
          created_at: new Date().toISOString(),
        }),
      );
      setTokenName('');
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setSubmittingToken(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    if (dataMode === 'demo') {
      dispatch(removeApiToken(tokenId));
      return;
    }
    try {
      await revokeApiToken(tokenId, token);
      dispatch(removeApiToken(tokenId));
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const syncTenantsToShell = (nextTenants: TenantWorkspace[]) => {
    dispatch(setAdminTenants(nextTenants));
    dispatch(
      uiShellSlice.actions.setTenants(
        nextTenants
          .filter((t) => t.status === 'active')
          .map((t) => ({ id: t.id, name: t.name, tier: t.tier })),
      ),
    );
  };

  const handleCreateTenant = async (e: FormEvent) => {
    e.preventDefault();
    if (!tenantName.trim()) {
      dispatch(setAdminError('Workspace name is required.'));
      return;
    }
    const quotas = {
      max_hosts: Math.max(1, Number.parseInt(tenantMaxHosts, 10) || 1000),
      max_users: Math.max(1, Number.parseInt(tenantMaxUsers, 10) || 100),
      max_tokens: Math.max(1, Number.parseInt(tenantMaxTokens, 10) || 50),
    };
    if (dataMode === 'demo') {
      const created: TenantWorkspace = {
        id: tenantName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        name: tenantName.trim(),
        tier: tenantTier,
        status: 'active',
        quotas,
        usage: { hosts: 0, users: 1, tokens: 0 },
      };
      syncTenantsToShell([...tenants, created]);
      setTenantName('');
      setTenantAdminEmail('');
      return;
    }
    setSubmittingTenant(true);
    try {
      const created = await createTenant(
        {
          name: tenantName.trim(),
          tier: tenantTier,
          quotas,
          admin_email: tenantAdminEmail.trim() || undefined,
        },
        token,
      );
      syncTenantsToShell([...tenants, created]);
      setTenantName('');
      setTenantAdminEmail('');
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setSubmittingTenant(false);
    }
  };

  const handleToggleTenantStatus = async (workspace: TenantWorkspace) => {
    const nextStatus = workspace.status === 'active' ? 'suspended' : 'active';
    if (dataMode === 'demo') {
      syncTenantsToShell(
        tenants.map((t) => (t.id === workspace.id ? { ...t, status: nextStatus } : t)),
      );
      return;
    }
    try {
      const updated = await updateTenant(workspace.id, { status: nextStatus }, token);
      syncTenantsToShell(tenants.map((t) => (t.id === workspace.id ? updated : t)));
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const handleSaveTenantQuotas = async () => {
    if (!editingTenant) return;
    const quotas = {
      max_hosts: Math.max(1, Number.parseInt(editMaxHosts, 10) || editingTenant.quotas.max_hosts),
      max_users: Math.max(1, Number.parseInt(editMaxUsers, 10) || editingTenant.quotas.max_users),
      max_tokens: Math.max(1, Number.parseInt(editMaxTokens, 10) || editingTenant.quotas.max_tokens),
    };
    if (dataMode === 'demo') {
      syncTenantsToShell(
        tenants.map((t) => (t.id === editingTenant.id ? { ...t, quotas } : t)),
      );
      setEditingTenant(null);
      return;
    }
    try {
      const updated = await updateTenant(editingTenant.id, { quotas }, token);
      syncTenantsToShell(tenants.map((t) => (t.id === editingTenant.id ? updated : t)));
      setEditingTenant(null);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    }
  };

  const userColumns = useMemo<ColumnDef<AdminUser>[]>(
    () => [
      {
        id: 'email',
        header: 'User',
        cell: ({ row }) => (
          <div>
            <strong>{row.original.display_name || row.original.email}</strong>
            <div {...stylex.props(adminStyles.itemMeta)}>{row.original.email}</div>
          </div>
        ),
      },
      {
        id: 'role',
        header: 'Role',
        cell: ({ row }) => (
          <Select
            aria-label={`Role for ${row.original.email}`}
            value={row.original.role}
            options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
            onChange={(e) =>
              void handleUpdateUser(row.original.id, { role: e.target.value as InviteRole })
            }
          />
        ),
      },
      {
        id: 'teams',
        header: 'Teams',
        cell: ({ row }) => (
          <div {...stylex.props(localStyles.badgeRow)}>
            {(row.original.teams ?? []).length > 0 ? (
              (row.original.teams ?? []).map((tm) => (
                <Badge key={tm} tone="neutral">
                  {tm}
                </Badge>
              ))
            ) : (
              <span {...stylex.props(adminStyles.itemMeta)}>Unassigned</span>
            )}
          </div>
        ),
      },
      {
        id: 'status',
        header: 'Status',
        cell: ({ row }) => (
          <StatusPill
            tone={row.original.is_active ? 'ok' : 'neutral'}
            label={row.original.is_active ? 'Active' : 'Deactivated'}
          />
        ),
      },
      {
        id: 'last_active_at',
        header: 'Last active',
        cell: ({ row }) => (
          <span {...stylex.props(adminStyles.monoCell)}>
            {row.original.last_active_at
              ? formatDateTime(row.original.last_active_at)
              : 'Never'}
          </span>
        ),
      },
      {
        id: 'actions',
        header: 'Actions',
        cell: ({ row }) => (
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                void handleUpdateUser(row.original.id, { is_active: !row.original.is_active })
              }
            >
              {row.original.is_active ? 'Deactivate' : 'Activate'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleResetAccess(row.original)}
            >
              Reset access
            </Button>
          </div>
        ),
      },
    ],
    [users],
  );

  if (loading) {
    return <CardListSkeleton cards={4} />;
  }

  const samlDisabled = authCapabilities?.saml_enabled === false;
  const requireSso = Boolean(workspaceSettings?.require_sso ?? authCapabilities?.require_sso);

  return (
    <div {...stylex.props(adminStyles.stack)}>
      {error ? (
        <ErrorPanel error={error} onRetry={() => void loadAll()} />
      ) : null}
      {feedback ? (
        <div role="status" {...stylex.props(adminStyles.secretBanner)}>
          {feedback}
        </div>
      ) : null}

      {/* U12-01: Users & Teams */}
      <Card>
        <div {...stylex.props(adminStyles.toolbar)} style={{ marginBottom: '16px' }}>
          <div>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>Users & Teams</h2>
            <p {...stylex.props(adminStyles.itemMeta)}>
              Manage workspace members, roles, team assignments, invitations, and bulk CSV onboarding.
            </p>
          </div>
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="button" variant="secondary" onClick={() => setCsvModalOpen(true)}>
              Bulk import CSV
            </Button>
          </div>
        </div>

        <DataTable
          label="Workspace users"
          columns={userColumns}
          data={users}
          getRowId={(r) => r.id}
          emptyMessage="No users found in this workspace yet."
        />

        <form onSubmit={handleCreateInvite} {...stylex.props(adminStyles.formGrid)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Invite email
            <Input
              aria-label="Admin Invite Email"
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="teammate@corp.local"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Assigned role
            <Select
              aria-label="Admin Invite Role"
              value={inviteRole}
              options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
              onChange={(e) => setInviteRole(e.target.value as InviteRole)}
            />
          </label>
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="submit" variant="primary" disabled={submittingInvite}>
              {submittingInvite ? 'Creating...' : 'Create invite'}
            </Button>
          </div>
        </form>

        {latestInvite ? (
          <div {...stylex.props(adminStyles.secretBanner)}>
            <div {...stylex.props(adminStyles.cardRow)}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <strong>
                    One-time air-gapped invite link for {latestInvite.email} ({latestInvite.role})
                  </strong>
                  <StatusPill
                    status={latestInvite.email_delivery_status === 'sent' ? 'healthy' : 'warning'}
                    label={
                      latestInvite.email_delivery_status === 'sent'
                        ? 'Email sent'
                        : 'Air-gapped: copy link manually'
                    }
                  />
                </div>
                <div>
                  <code {...stylex.props(localStyles.secretCode)}>
                    {getFullInviteUrl(latestInvite.invite_url)}
                  </code>
                </div>
              </div>
              <Button type="button" variant="secondary" onClick={() => void handleCopyInviteLink()}>
                {copiedInvite ? 'Copied' : 'Copy invite link'}
              </Button>
            </div>
          </div>
        ) : null}

        {invites.length > 0 ? (
          <div style={{ marginTop: '12px' }}>
            {invites.map((inv) => (
              <div key={inv.id} {...stylex.props(localStyles.listItem)}>
                <div>
                  <strong>{inv.email}</strong>
                  <div {...stylex.props(adminStyles.itemMeta)}>
                    role: {inv.role} · expires {formatDateTime(inv.expires_at)}
                  </div>
                </div>
                <StatusPill tone={inv.used_at ? 'ok' : 'info'} label={inv.used_at ? 'Accepted' : 'Pending'} />
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      {/* Teams */}
      <Card>
        <h3 {...stylex.props(adminStyles.sectionTitle)} style={{ marginBottom: '12px' }}>Teams</h3>
        <form onSubmit={handleCreateTeam} {...stylex.props(adminStyles.formGrid)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Team name
            <Input
              aria-label="Admin Team Name"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              placeholder="platform-sre"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Description
            <Input
              aria-label="Admin Team Description"
              value={teamDescription}
              onChange={(e) => setTeamDescription(e.target.value)}
              placeholder="On-call & core infrastructure"
            />
          </label>
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="submit" variant="secondary" disabled={submittingTeam}>
              {submittingTeam ? 'Creating...' : 'Create team'}
            </Button>
          </div>
        </form>
        {teams.length === 0 ? (
          <EmptyState message="No teams created yet." />
        ) : (
          <div style={{ marginTop: '12px' }}>
            {teams.map((tm) => (
              <div key={tm.id} {...stylex.props(localStyles.listItem)}>
                <div>
                  <strong>{tm.name}</strong>
                  {tm.description ? (
                    <div {...stylex.props(adminStyles.itemMeta)}>{tm.description}</div>
                  ) : null}
                </div>
                <Badge tone="neutral">{tm.member_count ?? 0} members</Badge>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* U12-02: Plain-language Role Matrix */}
      <Card>
        <h2 {...stylex.props(adminStyles.sectionTitle)}>Roles & Permissions</h2>
        <p {...stylex.props(adminStyles.itemMeta)}>
          Plain-language summary of what each workspace role can and cannot do.
        </p>
        <TableRegion label="Role permissions matrix">
          <thead>
            <tr>
              <th {...stylex.props(adminStyles.th)}>Role</th>
              <th {...stylex.props(adminStyles.th)}>Summary</th>
              <th {...stylex.props(adminStyles.th)}>Capabilities</th>
            </tr>
          </thead>
          <tbody>
            {roles.map((entry) => (
              <tr key={entry.role}>
                <td {...stylex.props(adminStyles.td)}>
                  <strong>{entry.label}</strong>
                  <div {...stylex.props(adminStyles.itemMeta)}>{entry.role}</div>
                </td>
                <td {...stylex.props(adminStyles.td)}>{entry.summary}</td>
                <td {...stylex.props(adminStyles.td)}>
                  <ul {...stylex.props(localStyles.capList)}>
                    {(entry.plain_capabilities ?? entry.permissions ?? []).map((cap) => (
                      <li key={cap}>{cap}</li>
                    ))}
                  </ul>
                  <TechnicalDetails summary="Raw permission scopes">
                    <code>{entry.permissions.join(', ')}</code>
                  </TechnicalDetails>
                </td>
              </tr>
            ))}
          </tbody>
        </TableRegion>
      </Card>

      {/* U12-03: Sign-in Methods (OIDC, SAML, Require SSO, LDAP) */}
      <Card>
        <div {...stylex.props(adminStyles.toolbar)} style={{ marginBottom: '16px' }}>
          <div>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>Sign-in Methods</h2>
            <p {...stylex.props(adminStyles.itemMeta)}>
              Configure OIDC / SAML single sign-on providers and enforce workspace SSO policy.
            </p>
          </div>
          <Button
            type="button"
            variant={requireSso ? 'primary' : 'secondary'}
            onClick={() => void handleToggleRequireSso()}
          >
            {requireSso ? 'Require SSO: Enabled' : 'Require SSO: Off'}
          </Button>
        </div>

        {samlDisabled ? (
          <div role="note" {...stylex.props(adminStyles.warningBanner)}>
            <strong>[SEC-10a]</strong> SAML is disabled on this server because{' '}
            <code>HB_SAML_ENABLED</code> / <code>python3-saml</code> + <code>xmlsec1</code> are not enabled. Use OIDC or enable SAML in the backend environment.
          </div>
        ) : null}

        <form onSubmit={handleCreateSso} {...stylex.props(adminStyles.formGrid)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Protocol
            <Select
              aria-label="SSO Protocol"
              value={protocol}
              options={[
                { value: 'oidc', label: 'OIDC' },
                { value: 'saml', label: samlDisabled ? 'SAML (disabled — SEC-10a)' : 'SAML', disabled: samlDisabled },
              ]}
              onChange={(e) => setProtocol(e.target.value as 'oidc' | 'saml')}
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Provider name
            <Input
              aria-label="Admin SSO Name"
              value={providerName}
              onChange={(e) => setProviderName(e.target.value)}
              placeholder="Airgap Keycloak"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Issuer URL
            <Input
              aria-label="Admin SSO Issuer"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder="https://sso.airgap.local/realms/zenvora"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Audience / Client ID
            <Input
              aria-label="Admin SSO Audience"
              value={audience}
              onChange={(e) => setAudience(e.target.value)}
              placeholder="zenvora-console"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            JWKS URL (optional)
            <Input
              aria-label="Admin SSO JWKS URL"
              value={jwksUrl}
              onChange={(e) => setJwksUrl(e.target.value)}
              placeholder="https://sso.airgap.local/certs"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Email domains (comma-separated)
            <Input
              aria-label="Admin SSO Email Domains"
              value={emailDomains}
              onChange={(e) => setEmailDomains(e.target.value)}
              placeholder="corp.local, example.com"
            />
          </label>
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="submit" variant="primary" disabled={submittingSso}>
              {submittingSso ? 'Adding...' : 'Add SSO Provider'}
            </Button>
          </div>
        </form>

        <div style={{ marginTop: '12px' }}>
          {ssoProviders.length === 0 ? (
            <EmptyState message="No SSO providers configured yet." />
          ) : (
            ssoProviders.map((prov) => {
              const testRes = ssoTestResults[prov.id];
              return (
                <div key={prov.id} {...stylex.props(localStyles.listItem)}>
                  <div>
                    <strong>{prov.name}</strong>{' '}
                    <Badge tone="neutral">{prov.protocol.toUpperCase()}</Badge>
                    <div {...stylex.props(adminStyles.itemMeta)}>
                      issuer: {prov.issuer} · audience: {prov.audience}
                    </div>
                    {testRes ? (
                      <div {...stylex.props(adminStyles.itemMeta)}>
                        Test result: {testRes.ok ? 'OK' : 'Failed'} — {testRes.message}
                      </div>
                    ) : null}
                  </div>
                  <div {...stylex.props(adminStyles.actions)}>
                    <StatusPill tone={prov.enabled ? 'ok' : 'neutral'} label={prov.enabled ? 'Enabled' : 'Disabled'} />
                    <Button type="button" variant="secondary" onClick={() => void handleTestSso(prov)}>
                      Test sign-in
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Card>

      {/* LDAP Directory (UI-only with [HUMAN REVIEW] notice) */}
      <Card>
        <h3 {...stylex.props(adminStyles.sectionTitle)}>
          Configure LDAP / Active Directory Server (UI)
        </h3>
        <div role="note" aria-label="LDAP security review notice" {...stylex.props(adminStyles.warningBanner)}>
          [HUMAN REVIEW] Directory bind requires backend LDAP enablement and security sign-off
          (LDAPS/StartTLS with certificate verification, parameterized filter escaping, and Vault secret_ref credentials).
        </div>
        <form onSubmit={handleAddLdap} {...stylex.props(adminStyles.formGrid)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Directory name
            <Input aria-label="Admin LDAP Server Name" value={ldapName} onChange={(e) => setLdapName(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Host
            <Input aria-label="Admin LDAP Host" value={ldapHost} onChange={(e) => setLdapHost(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Port
            <Input aria-label="Admin LDAP Port" value={ldapPort} onChange={(e) => setLdapPort(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Base DN
            <Input aria-label="Admin LDAP Base DN" value={ldapBaseDn} onChange={(e) => setLdapBaseDn(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Bind DN
            <Input aria-label="Admin LDAP Bind DN" value={ldapBindDn} onChange={(e) => setLdapBindDn(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            User filter
            <Input aria-label="Admin LDAP User Filter" value={ldapUserFilter} onChange={(e) => setLdapUserFilter(e.target.value)} />
          </label>
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="button" variant="secondary" onClick={() => setLdapUseTls((p) => !p)}>
              {ldapUseTls ? 'LDAPS (TLS)' : 'Plain LDAP'}
            </Button>
            <Button type="submit" variant="secondary">
              Add LDAP Server
            </Button>
          </div>
        </form>
        {ldapServers.length === 0 ? (
          <EmptyState
            title="No LDAP servers configured yet."
            description="Connect an Active Directory or LDAP directory above to enable directory-backed authentication."
          />
        ) : (
          <div style={{ marginTop: '12px' }}>
            {ldapServers.map((srv) => (
              <div key={srv.id} {...stylex.props(localStyles.listItem)}>
                <div>
                  <strong>{srv.name}</strong>
                  <div {...stylex.props(adminStyles.itemMeta)}>
                    {srv.useTls ? 'ldaps' : 'ldap'}://{srv.host}:{srv.port} · baseDn: {srv.baseDn}
                  </div>
                </div>
                <div {...stylex.props(adminStyles.actions)}>
                  <Button type="button" variant="secondary" onClick={() => dispatch(toggleLdapServer(srv.id))}>
                    {srv.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  <Button type="button" variant="danger" onClick={() => dispatch(removeLdapServer(srv.id))}>
                    Remove
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* U12-04: API Tokens */}
      <Card>
        <h2 {...stylex.props(adminStyles.sectionTitle)}>API Tokens</h2>
        <p {...stylex.props(adminStyles.itemMeta)}>
          Issue scoped user or service tokens. Raw token secrets are shown once at creation and never stored in browser state.
        </p>

        <form onSubmit={handleCreateToken} {...stylex.props(adminStyles.formGrid)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Token name
            <Input
              aria-label="API Token Name"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              placeholder="ci-metrics-shipper"
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Kind
            <Select
              aria-label="API Token Kind"
              value={tokenKind}
              options={[
                { value: 'service', label: 'Service account' },
                { value: 'user', label: 'Personal user token' },
              ]}
              onChange={(e) => setTokenKind(e.target.value as 'user' | 'service')}
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Role
            <Select
              aria-label="API Token Role"
              value={tokenRole}
              options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.value }))}
              onChange={(e) => setTokenRole(e.target.value as InviteRole)}
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Scopes (comma-separated)
            <Input
              aria-label="API Token Scopes"
              value={tokenScopes}
              onChange={(e) => setTokenScopes(e.target.value)}
            />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            TTL (days)
            <Input
              aria-label="API Token TTL Days"
              type="number"
              min="1"
              max="365"
              value={tokenTtlDays}
              onChange={(e) => setTokenTtlDays(e.target.value)}
            />
          </label>
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="submit" variant="primary" disabled={submittingToken}>
              {submittingToken ? 'Creating...' : 'Create API token'}
            </Button>
          </div>
        </form>

        {createdToken ? (
          <div role="status" {...stylex.props(adminStyles.secretBanner)}>
            <div {...stylex.props(adminStyles.cardRow)}>
              <div>
                <strong>
                  Copy-once token for {createdToken.name} ({createdToken.token_kind})
                </strong>
                <div>
                  <code {...stylex.props(localStyles.secretCode)}>{createdToken.token}</code>
                </div>
              </div>
              <div {...stylex.props(adminStyles.actions)}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    void navigator.clipboard?.writeText(createdToken.token);
                    setCopiedToken(true);
                  }}
                >
                  {copiedToken ? 'Copied' : 'Copy token'}
                </Button>
                <Button type="button" variant="secondary" onClick={() => setCreatedToken(null)}>
                  Dismiss
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        <TableRegion label="API tokens">
          <thead>
            <tr>
              <th {...stylex.props(adminStyles.th)}>Name</th>
              <th {...stylex.props(adminStyles.th)}>Prefix</th>
              <th {...stylex.props(adminStyles.th)}>Kind / Role</th>
              <th {...stylex.props(adminStyles.th)}>Scopes</th>
              <th {...stylex.props(adminStyles.th)}>Last used</th>
              <th {...stylex.props(adminStyles.th)}>Expires</th>
              <th {...stylex.props(adminStyles.th)}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {apiTokens.length === 0 ? (
              <tr>
                <td colSpan={7} {...stylex.props(adminStyles.td)}>
                  No API tokens issued yet.
                </td>
              </tr>
            ) : (
              apiTokens.map((tok) => (
                <tr key={tok.id}>
                  <td {...stylex.props(adminStyles.td)}>
                    <strong>{tok.name}</strong>
                  </td>
                  <td {...stylex.props(adminStyles.td, adminStyles.monoCell)}>{tok.prefix}</td>
                  <td {...stylex.props(adminStyles.td)}>
                    <Badge tone="neutral">{tok.token_kind}</Badge> {tok.role}
                  </td>
                  <td {...stylex.props(adminStyles.td)}>
                    <div {...stylex.props(localStyles.badgeRow)}>
                      {(tok.scopes ?? []).map((sc) => (
                        <Badge key={sc} tone="neutral">
                          {sc}
                        </Badge>
                      ))}
                    </div>
                  </td>
                  <td {...stylex.props(adminStyles.td, adminStyles.monoCell)}>
                    {tok.last_used_at ? formatDateTime(tok.last_used_at) : 'Never'}
                  </td>
                  <td {...stylex.props(adminStyles.td, adminStyles.monoCell)}>
                    {tok.expires_at ? formatDate(tok.expires_at) : 'Never'}
                  </td>
                  <td {...stylex.props(adminStyles.td)}>
                    {tok.revoked_at ? (
                      <StatusPill tone="neutral" label="Revoked" />
                    ) : (
                      <Button
                        type="button"
                        variant="danger"
                        onClick={() => void handleRevokeToken(tok.id)}
                      >
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </TableRegion>
      </Card>

      {/* U12-05: Workspaces / Tenants (Platform Admin) */}
      <Card>
        <div {...stylex.props(adminStyles.toolbar)} style={{ marginBottom: '16px' }}>
          <div>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>Workspaces / Tenants (Platform Admin)</h2>
            <p {...stylex.props(adminStyles.itemMeta)}>
              Manage multi-tenant workspaces, resource quotas, and suspension state.
            </p>
          </div>
          <Badge tone={currentRole === 'admin' ? 'ok' : 'warn'}>
            Scope: {currentRole === 'admin' ? 'Platform Admin' : currentRole}
          </Badge>
        </div>

        {tenantForbidden ? (
          <div role="note" {...stylex.props(adminStyles.warningBanner)}>
            Platform-admin permissions are required to view or modify global workspaces (HTTP 403).
          </div>
        ) : (
          <>
            <form onSubmit={handleCreateTenant} {...stylex.props(adminStyles.formGrid)}>
              <label {...stylex.props(adminStyles.fieldLabel)}>
                Workspace name
                <Input
                  aria-label="New Workspace Name"
                  value={tenantName}
                  onChange={(e) => setTenantName(e.target.value)}
                  placeholder="North America Retail"
                />
              </label>
              <label {...stylex.props(adminStyles.fieldLabel)}>
                Tier
                <Select
                  aria-label="New Workspace Tier"
                  value={tenantTier}
                  options={[
                    { value: 'Enterprise', label: 'Enterprise' },
                    { value: 'Regulated', label: 'Regulated' },
                    { value: 'Hybrid', label: 'Hybrid' },
                  ]}
                  onChange={(e) => setTenantTier(e.target.value)}
                />
              </label>
              <label {...stylex.props(adminStyles.fieldLabel)}>
                Max hosts
                <Input aria-label="Max Hosts Quota" type="number" value={tenantMaxHosts} onChange={(e) => setTenantMaxHosts(e.target.value)} />
              </label>
              <label {...stylex.props(adminStyles.fieldLabel)}>
                Max users
                <Input aria-label="Max Users Quota" type="number" value={tenantMaxUsers} onChange={(e) => setTenantMaxUsers(e.target.value)} />
              </label>
              <label {...stylex.props(adminStyles.fieldLabel)}>
                Max tokens
                <Input aria-label="Max Tokens Quota" type="number" value={tenantMaxTokens} onChange={(e) => setTenantMaxTokens(e.target.value)} />
              </label>
              <label {...stylex.props(adminStyles.fieldLabel)}>
                Initial admin email (optional)
                <Input aria-label="Initial Workspace Admin Email" type="email" value={tenantAdminEmail} onChange={(e) => setTenantAdminEmail(e.target.value)} />
              </label>
              <div {...stylex.props(adminStyles.actions)}>
                <Button type="submit" variant="primary" disabled={submittingTenant}>
                  {submittingTenant ? 'Creating...' : 'Create workspace'}
                </Button>
              </div>
            </form>

            <div style={{ marginTop: '12px' }}>
              {tenants.map((ws) => {
                const hostPct = Math.min(100, Math.round(((ws.usage?.hosts ?? 0) / Math.max(1, ws.quotas.max_hosts)) * 100));
                const userPct = Math.min(100, Math.round(((ws.usage?.users ?? 0) / Math.max(1, ws.quotas.max_users)) * 100));
                return (
                  <div key={ws.id} {...stylex.props(localStyles.listItem)}>
                    <div>
                      <strong>{ws.name}</strong> <Badge tone="neutral">{ws.tier}</Badge>
                      <div {...stylex.props(adminStyles.itemMeta)}>id: {ws.id}</div>
                    </div>
                    <div {...stylex.props(localStyles.quotaBlock)}>
                      <div {...stylex.props(localStyles.quotaLabel)}>
                        <span>Hosts</span>
                        <span>{ws.usage?.hosts ?? 0}/{ws.quotas.max_hosts}</span>
                      </div>
                      <div {...stylex.props(adminStyles.progressTrack)}>
                        <div style={{ width: `${hostPct}%` }} {...stylex.props(adminStyles.progressFill)} />
                      </div>
                      <div {...stylex.props(localStyles.quotaLabel)}>
                        <span>Users</span>
                        <span>{ws.usage?.users ?? 0}/{ws.quotas.max_users}</span>
                      </div>
                      <div {...stylex.props(adminStyles.progressTrack)}>
                        <div style={{ width: `${userPct}%` }} {...stylex.props(adminStyles.progressFill)} />
                      </div>
                    </div>
                    <div {...stylex.props(adminStyles.actions)}>
                      <StatusPill tone={ws.status === 'active' ? 'ok' : 'crit'} label={ws.status} />
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setEditingTenant(ws);
                          setEditMaxHosts(String(ws.quotas.max_hosts));
                          setEditMaxUsers(String(ws.quotas.max_users));
                          setEditMaxTokens(String(ws.quotas.max_tokens));
                        }}
                      >
                        Edit quotas
                      </Button>
                      <Button
                        type="button"
                        variant={ws.status === 'active' ? 'danger' : 'secondary'}
                        onClick={() => void handleToggleTenantStatus(ws)}
                      >
                        {ws.status === 'active' ? 'Suspend' : 'Activate'}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </Card>

      {/* CSV Bulk Import Modal */}
      <Modal
        open={csvModalOpen}
        onClose={() => setCsvModalOpen(false)}
        title="Bulk import users via CSV"
        description="Paste CSV rows (up to 500 users) or upload a .csv file with email, role, and teams columns."
        size="lg"
        footer={
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="button" variant="secondary" onClick={() => setCsvModalOpen(false)}>
              Close
            </Button>
            <Button type="button" variant="primary" disabled={csvImporting} onClick={() => void handleCsvImport()}>
              {csvImporting ? 'Importing...' : 'Run import'}
            </Button>
          </div>
        }
      >
        <div {...stylex.props(adminStyles.stack)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Upload CSV file
            <input type="file" accept=".csv,text/csv" onChange={(e) => void handleCsvFileUpload(e)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            CSV content
            <textarea
              aria-label="Bulk CSV Content"
              value={csvContent}
              onChange={(e) => setCsvContent(e.target.value)}
              {...stylex.props(localStyles.textarea)}
            />
          </label>
          {csvResult ? (
            <div role="status" {...stylex.props(adminStyles.secretBanner)}>
              Imported: <strong>{csvResult.imported}</strong> · Updated:{' '}
              <strong>{csvResult.updated}</strong> · Errors:{' '}
              <strong>{csvResult.errors.length}</strong>
              {csvResult.errors.length > 0 ? (
                <ul>
                  {csvResult.errors.map((er) => (
                    <li key={`${er.row}-${er.error}`}>
                      Row {er.row} ({er.email ?? 'unknown'}): {er.error}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </Modal>

      {/* Edit Workspace Quotas Modal */}
      <Modal
        open={Boolean(editingTenant)}
        onClose={() => setEditingTenant(null)}
        title={`Edit quotas — ${editingTenant?.name ?? ''}`}
        size="sm"
        footer={
          <div {...stylex.props(adminStyles.actions)}>
            <Button type="button" variant="secondary" onClick={() => setEditingTenant(null)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" onClick={() => void handleSaveTenantQuotas()}>
              Save quotas
            </Button>
          </div>
        }
      >
        <div {...stylex.props(adminStyles.stack)}>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Max hosts
            <Input type="number" value={editMaxHosts} onChange={(e) => setEditMaxHosts(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Max users
            <Input type="number" value={editMaxUsers} onChange={(e) => setEditMaxUsers(e.target.value)} />
          </label>
          <label {...stylex.props(adminStyles.fieldLabel)}>
            Max tokens
            <Input type="number" value={editMaxTokens} onChange={(e) => setEditMaxTokens(e.target.value)} />
          </label>
        </div>
      </Modal>
    </div>
  );
}
