import { useCallback, useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  CardListSkeleton,
  ErrorPanel,
  FreshnessBadge,
  PageHeader,
  ToastRegion,
  type ToastItem,
} from '@zenvora/design-system';
import {
  ApiError,
  openHelpDrawer,
  serializeApiError,
  useAppDispatch,
  useAppSelector,
  useI18n,
} from '@zenvora/shell';
import type { IntegrationCatalogItem } from './catalog/integrationCatalog';
import {
  fetchAiEngine,
  fetchConnectors,
  fetchEnrolledAgents,
  fetchEnrollmentTokens,
  fetchJsonEndpoints,
  fetchNotificationChannels,
  fetchOverview,
  fetchPollTargets,
  fetchProfiles,
  fetchRetentionPolicy,
  fetchSecretRefs,
  fetchSources,
  type ConnectorKind,
} from './connectionsApi';
import {
  resetConnectionsState,
  setActiveTab,
  setConnectionsData,
  setConnectionsError,
  setConnectionsLoading,
  type ConnectionsPartialError,
  type ConnectionsTab,
} from './connectionsSlice';
import { connectionsStyles } from './connections.stylex';
import { createDemoConnectionsDataset } from './demoFixtures';
import { AddServerWizard } from './components/AddServerWizard';
import { RemoteMonitorWizard } from './components/RemoteMonitorWizard';
import { AiEngineTab } from './tabs/AiEngineTab';
import { AgentOnboardingTab } from './tabs/AgentOnboardingTab';
import { ConnectorsTab } from './tabs/ConnectorsTab';
import { NotificationsTab } from './tabs/NotificationsTab';
import { StorageRetentionTab } from './tabs/StorageRetentionTab';
import { StorageSourcesTab } from './tabs/StorageSourcesTab';
import { UniversalTelemetryTab } from './tabs/UniversalTelemetryTab';

const TABS: ReadonlyArray<{ id: ConnectionsTab; label: string }> = [
  { id: 'servers', label: 'Servers (agents)' },
  { id: 'network', label: 'Network & devices' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'tools', label: 'Existing tools' },
  { id: 'custom', label: 'Custom data (JSON/OTLP/Prometheus)' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'ai', label: 'AI engine' },
  { id: 'storage_sources', label: 'Storage Sources' },
  { id: 'storage', label: 'Storage & retention (admin)' },
];

const ENDPOINT_LABELS = [
  'Data Sources',
  'Connectors',
  'Mapping Profiles',
  'Poll Targets',
  'JSON Endpoints',
  'Enrollment Tokens',
  'Enrolled Agents',
  'AI Engine',
  'Fleet Overview',
  'Notification Channels',
  'Secret References',
  'Retention Policy',
] as const;

function isNotFoundError(err: unknown): boolean {
  if (err instanceof ApiError && err.status === 404) {
    return true;
  }
  if (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: unknown }).status === 404
  ) {
    return true;
  }
  return false;
}

async function fetchOptionalOn404<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isNotFoundError(err)) {
      return fallback;
    }
    throw err;
  }
}

const EMPTY_PARTIAL_ERRORS: never[] = [];

export function ConnectionsHubView() {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const token = useAppSelector((s) => s.auth.token);
  const activeTab = useAppSelector((s) => s.connections?.activeTab ?? 'servers');
  const loading = useAppSelector((s) => s.connections?.loading ?? false);
  const error = useAppSelector((s) => s.connections?.error ?? null);
  const partialErrors = useAppSelector((s) => s.connections?.partialErrors ?? EMPTY_PARTIAL_ERRORS);
  const lastFetchedAt = useAppSelector((s) => s.connections?.lastFetchedAt ?? null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [addServerOpen, setAddServerOpen] = useState(false);
  const [remoteMonitorOpen, setRemoteMonitorOpen] = useState(false);
  const [wizardInitialKind, setWizardInitialKind] = useState<ConnectorKind | undefined>(undefined);
  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);

  const openRemoteWizard = useCallback((initialKind?: ConnectorKind) => {
    setWizardInitialKind(initialKind);
    setRemoteMonitorOpen(true);
  }, []);

  const handleConnectCatalogItem = useCallback(
    (item: IntegrationCatalogItem) => {
      if (item.category === 'servers') {
        setAddServerOpen(true);
        return;
      }
      openRemoteWizard(item.connectorKind);
    },
    [openRemoteWizard],
  );

  useEffect(() => {
    const syncWizardFromUrl = () => {
      if (typeof window === 'undefined') return;
      const hash = window.location.hash || '';
      const qIndex = hash.indexOf('?');
      const hashParams = qIndex >= 0 ? new URLSearchParams(hash.slice(qIndex)) : null;
      const searchParams = window.location.search
        ? new URLSearchParams(window.location.search)
        : null;
      const wizard = hashParams?.get('wizard') ?? searchParams?.get('wizard');
      if (wizard === 'add-server') {
        setAddServerOpen(true);
      } else if (wizard === 'remote') {
        setRemoteMonitorOpen(true);
      }
    };
    syncWizardFromUrl();
    window.addEventListener('hashchange', syncWizardFromUrl);
    return () => window.removeEventListener('hashchange', syncWizardFromUrl);
  }, []);

  const notify = useCallback((toast: Omit<ToastItem, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...toast, id, durationMs: toast.durationMs ?? 4500 }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        epochRef.current += 1;
        const demo = createDemoConnectionsDataset();
        dispatch(
          setConnectionsData({
            ...demo,
            selectedProfileId: demo.profiles[0]?.id ?? null,
            partialErrors: [],
          }),
        );
        return;
      }

      epochRef.current += 1;
      const currentEpoch = epochRef.current;
      dispatch(setConnectionsLoading(true));

      const results = await Promise.allSettled([
        fetchSources(token, signal),
        fetchConnectors(token, signal),
        fetchProfiles(token, signal),
        fetchPollTargets(token, signal),
        fetchJsonEndpoints(token, signal),
        fetchEnrollmentTokens(token, signal),
        fetchEnrolledAgents(token, signal),
        fetchAiEngine(token, signal),
        fetchOverview(token, signal),
        fetchOptionalOn404(() => fetchNotificationChannels(token, signal), []),
        fetchOptionalOn404(() => fetchSecretRefs(token, signal), []),
        fetchOptionalOn404(() => fetchRetentionPolicy(token, signal), null),
      ]);

      if (signal?.aborted || currentEpoch !== epochRef.current) {
        return;
      }

      const [
        sourcesRes,
        connectorsRes,
        profilesRes,
        targetsRes,
        endpointsRes,
        tokensRes,
        agentsRes,
        aiRes,
        overviewRes,
        channelsRes,
        secretRefsRes,
        retentionRes,
      ] = results;

      const collectedErrors: ConnectionsPartialError[] = [];
      results.forEach((res, index) => {
        if (res.status === 'rejected') {
          collectedErrors.push({
            source: ENDPOINT_LABELS[index] ?? `Endpoint ${index + 1}`,
            error: serializeApiError(res.reason),
          });
        }
      });

      const allFailed = results.slice(0, 9).every((r) => r.status === 'rejected');
      if (allFailed) {
        const firstErr = results[0].status === 'rejected' ? results[0].reason : null;
        dispatch(setConnectionsError(serializeApiError(firstErr)));
        return;
      }

      const profiles = profilesRes.status === 'fulfilled' ? profilesRes.value : undefined;
      dispatch(
        setConnectionsData({
          sources: sourcesRes.status === 'fulfilled' ? sourcesRes.value : undefined,
          connectors: connectorsRes.status === 'fulfilled' ? connectorsRes.value : undefined,
          profiles,
          selectedProfileId: profiles && profiles.length > 0 ? profiles[0].id : null,
          pollTargets: targetsRes.status === 'fulfilled' ? targetsRes.value : undefined,
          jsonEndpoints: endpointsRes.status === 'fulfilled' ? endpointsRes.value : undefined,
          enrollmentTokens: tokensRes.status === 'fulfilled' ? tokensRes.value : undefined,
          enrolledAgents: agentsRes.status === 'fulfilled' ? agentsRes.value : undefined,
          aiEngine: aiRes.status === 'fulfilled' ? aiRes.value : undefined,
          agentFootprint:
            overviewRes.status === 'fulfilled' ? overviewRes.value.agent_footprint : undefined,
          notificationChannels:
            channelsRes.status === 'fulfilled' ? channelsRes.value : undefined,
          secretRefs: secretRefsRes.status === 'fulfilled' ? secretRefsRes.value : undefined,
          retentionPolicy: retentionRes.status === 'fulfilled' ? retentionRes.value : undefined,
          partialErrors: collectedErrors,
        }),
      );
    },
    [dataMode, token, dispatch],
  );

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode === 'live' && prevMode === 'demo') {
      dispatch(resetConnectionsState());
    }

    const controller = new AbortController();
    void reload(controller.signal);

    return () => {
      controller.abort();
    };
  }, [dataMode, activeTenantId, reload, dispatch]);

  const activeError = error ?? partialErrors[0]?.error ?? null;
  const partialSummary =
    !error && partialErrors.length > 0
      ? `${partialErrors.length} integration endpoint${partialErrors.length === 1 ? '' : 's'} failed to load (${partialErrors.map((p) => p.source).join(', ')})`
      : undefined;

  return (
    <div {...stylex.props(connectionsStyles.stack)}>
      <PageHeader
        title={t('nav.integrations')}
        description={t('pages.integrations.description')}
        onInContextHelpClick={() => dispatch(openHelpDrawer('connections'))}
        primaryAction={
          <Button type="button" variant="primary" onClick={() => setAddServerOpen(true)}>
            Add a server
          </Button>
        }
        secondaryControls={
          <>
            <Button type="button" variant="secondary" onClick={() => openRemoteWizard()}>
              Monitor without installing
            </Button>
            {dataMode === 'live' ? (
              <FreshnessBadge
                updatedAt={lastFetchedAt}
                hasError={Boolean(error) || partialErrors.length > 0}
              />
            ) : null}
          </>
        }
        helpTo="/help/glossary"
      />

      <Card>
        <div {...stylex.props(connectionsStyles.toolbar)}>
          <div
            role="tablist"
            aria-label="Add Data / Integrations Sections"
            {...stylex.props(connectionsStyles.tabRow)}
          >
            {TABS.map((tab) => (
              <Button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                variant={activeTab === tab.id ? 'primary' : 'secondary'}
                onClick={() => dispatch(setActiveTab(tab.id))}
              >
                {tab.label}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      {dataMode === 'demo' ? (
        <div role="status" {...stylex.props(connectionsStyles.bannerDemo)}>
          Pitch Demo Mode — simulated local state
        </div>
      ) : null}

      {activeError ? (
        <ErrorPanel
          error={activeError}
          title={partialSummary}
          onRetry={() => void reload()}
          context={
            partialErrors.length > 0 && !error
              ? `Add Data / Integrations (${partialErrors.map((p) => p.source).join(', ')})`
              : 'Add Data / Integrations'
          }
        />
      ) : null}

      {loading ? (
        <CardListSkeleton cards={3} label="Loading add data and integrations" />
      ) : activeTab === 'servers' ? (
        <AgentOnboardingTab
          onNotify={notify}
          onOpenAddServer={() => setAddServerOpen(true)}
        />
      ) : activeTab === 'network' ? (
        <ConnectorsTab
          category="network"
          allowedKinds={['snmp', 'winrm', 'ssh', 'k8s']}
          onNotify={notify}
          onOpenRemoteMonitor={() => openRemoteWizard('snmp')}
          onConnectCatalogItem={handleConnectCatalogItem}
        />
      ) : activeTab === 'cloud' ? (
        <ConnectorsTab
          category="cloud"
          allowedKinds={['cloud']}
          onNotify={notify}
          onOpenRemoteMonitor={() => openRemoteWizard('cloud')}
          onConnectCatalogItem={handleConnectCatalogItem}
        />
      ) : activeTab === 'tools' ? (
        <ConnectorsTab
          category="tools"
          allowedKinds={['servicenow', 'dynatrace', 'manageengine']}
          onNotify={notify}
          onOpenRemoteMonitor={() => openRemoteWizard('servicenow')}
          onConnectCatalogItem={handleConnectCatalogItem}
        />
      ) : activeTab === 'custom' ? (
        <UniversalTelemetryTab onNotify={notify} />
      ) : activeTab === 'notifications' ? (
        <NotificationsTab onNotify={notify} />
      ) : activeTab === 'ai' ? (
        <AiEngineTab onNotify={notify} />
      ) : activeTab === 'storage_sources' ? (
        <StorageSourcesTab onNotify={notify} />
      ) : activeTab === 'storage' ? (
        <StorageRetentionTab onNotify={notify} />
      ) : null}

      <AddServerWizard
        open={addServerOpen}
        onClose={() => setAddServerOpen(false)}
        onEnrolled={() => void reload()}
      />
      <RemoteMonitorWizard
        open={remoteMonitorOpen}
        onClose={() => setRemoteMonitorOpen(false)}
        onSaved={() => void reload()}
        initialKind={wizardInitialKind}
      />

      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
