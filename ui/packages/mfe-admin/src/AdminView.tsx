import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  CardListSkeleton,
  ErrorPanel,
  FreshnessBadge,
  PageHeader,
} from '@zenvora/design-system';
import {
  getAnalyticsSnapshot,
  openHelpDrawer,
  resetAnalytics,
  serializeApiError,
  setAnalyticsEnabled,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type LocalAnalyticsState,
} from '@zenvora/shell';
import {
  fetchAiEngineConfig,
  fetchApiTokens,
  fetchAuditLogs,
  fetchAuthCapabilities,
  fetchLicenseStatus,
  fetchPrivacyEgressCheck,
  fetchResolutionCandidates,
  fetchRetentionPolicy,
  fetchSsoProviders,
  fetchSystemHealth,
  fetchTenants,
  fetchUsers,
  fetchWorkspaceSettings,
} from './adminApi';
import {
  resetAdminData,
  setActiveTab,
  setAdminError,
  setAdminLoading,
  setAdminTenants,
  setAiEngineConfig,
  setApiTokens,
  setAuditLogs,
  setAuthCapabilities,
  setEgressCheck,
  setLicenseStatus,
  setResolutionData,
  setRetentionPolicy,
  setSsoProviders,
  setSystemHealth,
  setUsers,
  setWorkspaceSettings,
  type AdminTab,
} from './adminSlice';
import { adminStyles } from './admin.stylex';
import { UsersAccessSection } from './sections/UsersAccessSection';
import { ResolutionSection } from './sections/ResolutionSection';
import { DataPrivacySection } from './sections/DataPrivacySection';
import { AuditLogSection } from './sections/AuditLogSection';
import { SettingsLicenseSection } from './sections/SettingsLicenseSection';

interface TabConfig {
  id: AdminTab;
  path: string;
  labelKey?: string;
  label: string;
  auditorVisible?: boolean;
}

const TABS: ReadonlyArray<TabConfig> = [
  { id: 'users', path: '/admin/users', label: 'Users & Access' },
  {
    id: 'resolution',
    path: '/admin/resolution',
    labelKey: 'common.possibleDuplicateServers',
    label: 'Possible duplicate servers',
  },
  { id: 'privacy', path: '/admin/privacy', label: 'Data & Privacy' },
  { id: 'audit', path: '/admin/audit', labelKey: 'nav.auditLog', label: 'Audit Log', auditorVisible: true },
  { id: 'settings', path: '/admin/settings', label: 'Settings & License' },
  { id: 'sso', path: '/admin/sso', label: 'Sign-in & Access' },
];

function tabFromPath(pathname: string): AdminTab | null {
  if (pathname.startsWith('/admin/privacy')) return 'privacy';
  if (pathname.startsWith('/admin/audit')) return 'audit';
  if (pathname.startsWith('/admin/settings')) return 'settings';
  if (pathname.startsWith('/admin/resolution')) return 'resolution';
  if (pathname.startsWith('/admin/sso')) return 'sso';
  if (pathname.startsWith('/admin/users') || pathname === '/admin' || pathname === '/admin/') return 'users';
  return null;
}

export function AdminView() {
  const dispatch = useAppDispatch();
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();

  const dataMode = useAppSelector((state) => state.uiShell.dataMode);
  const activeTenantId = useAppSelector((state) => state.uiShell.activeTenantId);
  const authRole = useAppSelector((state) => state.auth.role);
  const adminState = useAppSelector((state) => state.admin);

  const activeTab = adminState?.activeTab ?? 'resolution';
  const loading = adminState?.loading ?? false;
  const error = adminState?.error ?? null;
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [analyticsSnapshot, setAnalyticsSnapshot] = useState<LocalAnalyticsState>(() =>
    getAnalyticsSnapshot(),
  );
  const isAuditor = authRole === 'auditor';

  const visibleTabs = isAuditor ? TABS.filter((tab) => tab.auditorVisible) : TABS;

  useEffect(() => {
    if (isAuditor && activeTab !== 'audit') {
      dispatch(setActiveTab('audit'));
      return;
    }
    const matched = tabFromPath(location.pathname);
    if (matched && matched !== activeTab) {
      dispatch(setActiveTab(matched));
    }
  }, [location.pathname, isAuditor, activeTab, dispatch]);

  const loadTabData = useCallback(
    async (tab: AdminTab, cancelledRef: { current: boolean }) => {
      if (dataMode === 'demo') {
        dispatch(setAdminLoading(false));
        dispatch(setAdminError(null));
        return;
      }

      dispatch(setAdminLoading(true));
      dispatch(setAdminError(null));
      try {
        if (tab === 'resolution' || tab === 'duplicates') {
          const res = await fetchResolutionCandidates(activeTenantId);
          if (cancelledRef.current) return;
          dispatch(
            setResolutionData({
              candidates: res.candidates,
              mergeLinks: res.merge_links,
            }),
          );
        } else if (tab === 'audit') {
          const res = await fetchAuditLogs(activeTenantId);
          if (cancelledRef.current) return;
          dispatch(setAuditLogs(res));
        } else if (tab === 'privacy') {
          const [retRes, aiRes, egressRes] = await Promise.allSettled([
            fetchRetentionPolicy(activeTenantId),
            fetchAiEngineConfig(activeTenantId),
            fetchPrivacyEgressCheck(activeTenantId),
          ]);
          if (cancelledRef.current) return;
          if (retRes.status === 'fulfilled') dispatch(setRetentionPolicy(retRes.value));
          if (aiRes.status === 'fulfilled') dispatch(setAiEngineConfig(aiRes.value));
          if (egressRes.status === 'fulfilled') dispatch(setEgressCheck(egressRes.value));
        } else if (tab === 'settings') {
          const [wsRes, licRes, healthRes] = await Promise.allSettled([
            fetchWorkspaceSettings(activeTenantId),
            fetchLicenseStatus(activeTenantId),
            fetchSystemHealth(activeTenantId),
          ]);
          if (cancelledRef.current) return;
          if (wsRes.status === 'fulfilled') dispatch(setWorkspaceSettings(wsRes.value));
          if (licRes.status === 'fulfilled') dispatch(setLicenseStatus(licRes.value));
          if (healthRes.status === 'fulfilled') dispatch(setSystemHealth(healthRes.value));
        } else if (tab === 'users' || tab === 'sso') {
          const [ssoRes, usersRes, tokRes, capRes, tenRes] = await Promise.allSettled([
            fetchSsoProviders(activeTenantId),
            fetchUsers(activeTenantId),
            fetchApiTokens(activeTenantId),
            fetchAuthCapabilities(activeTenantId),
            fetchTenants(activeTenantId),
          ]);
          if (cancelledRef.current) return;
          if (ssoRes.status === 'fulfilled') dispatch(setSsoProviders(ssoRes.value));
          if (usersRes.status === 'fulfilled') dispatch(setUsers(usersRes.value));
          if (tokRes.status === 'fulfilled') dispatch(setApiTokens(tokRes.value));
          if (capRes.status === 'fulfilled') dispatch(setAuthCapabilities(capRes.value));
          if (tenRes.status === 'fulfilled') dispatch(setAdminTenants(tenRes.value));
        }
        if (!cancelledRef.current) {
          setLastUpdated(new Date().toISOString());
        }
      } catch (err) {
        if (cancelledRef.current) return;
        dispatch(setAdminError(serializeApiError(err)));
      } finally {
        if (!cancelledRef.current) {
          dispatch(setAdminLoading(false));
        }
      }
    },
    [activeTenantId, dataMode, dispatch],
  );

  useEffect(() => {
    dispatch(resetAdminData());
    const cancelledRef = { current: false };
    void loadTabData(activeTab, cancelledRef);
    return () => {
      cancelledRef.current = true;
    };
  }, [activeTab, activeTenantId, dataMode, dispatch, loadTabData]);

  const handleTabClick = (tab: TabConfig) => {
    dispatch(setActiveTab(tab.id));
    if (location.pathname !== tab.path) {
      void navigate(tab.path);
    }
  };

  return (
    <div {...stylex.props(adminStyles.stack)}>
      <div {...stylex.props(adminStyles.toolbar)}>
        <PageHeader
          title={t('nav.groups.admin')}
          description="Users, access, entity resolution, data privacy, audit logs, and workspace settings."
        />
        <div {...stylex.props(adminStyles.actions)}>
          <FreshnessBadge updatedAt={lastUpdated} />
          <Button
            variant="secondary"
            onClick={() => dispatch(openHelpDrawer('admin'))}
          >
            {t('nav.help')}
          </Button>
        </div>
      </div>

      <div {...stylex.props(adminStyles.tabRow)} role="tablist" aria-label="Admin sections">
        {visibleTabs.map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <Button
              key={tab.id}
              role="tab"
              aria-selected={isSelected}
              variant={isSelected ? 'primary' : 'secondary'}
              onClick={() => handleTabClick(tab)}
            >
              {tab.labelKey ? t(tab.labelKey) : tab.label}
            </Button>
          );
        })}
      </div>

      {error && (
        <ErrorPanel
          error={error}
          onRetry={() => void loadTabData(activeTab, { current: false })}
        />
      )}

      {loading ? (
        <CardListSkeleton cards={3} />
      ) : activeTab === 'resolution' || activeTab === 'duplicates' ? (
        <ResolutionSection />
      ) : activeTab === 'privacy' ? (
        <>
          <DataPrivacySection />
          <Card>
            <div {...stylex.props(adminStyles.stack)}>
              <h3>Local Usage Analytics (Zero External Egress)</h3>
              <p>
                Tracks feature and route usage strictly in browser localStorage
                (<code>hb_local_analytics</code>). No data ever leaves this device.
              </p>
              <div {...stylex.props(adminStyles.actions)}>
                <Button
                  variant={analyticsSnapshot.enabled ? 'primary' : 'secondary'}
                  onClick={() =>
                    setAnalyticsSnapshot(setAnalyticsEnabled(!analyticsSnapshot.enabled))
                  }
                >
                  {analyticsSnapshot.enabled
                    ? 'Disable Local Analytics'
                    : 'Enable Local Analytics'}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setAnalyticsSnapshot(resetAnalytics())}
                >
                  Reset Counters
                </Button>
              </div>
              {Object.keys(analyticsSnapshot.counts).length === 0 ? (
                <p>No local usage events recorded yet.</p>
              ) : (
                <ul>
                  {Object.entries(analyticsSnapshot.counts).map(([feature, count]) => (
                    <li key={feature}>
                      <code>{feature}</code>: {count}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </>
      ) : activeTab === 'audit' ? (
        <AuditLogSection />
      ) : activeTab === 'settings' ? (
        <SettingsLicenseSection />
      ) : (
        <UsersAccessSection />
      )}
    </div>
  );
}
