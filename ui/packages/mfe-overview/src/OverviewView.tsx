import { useCallback, useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  PageHeader,
  StatusPill,
  TechnicalDetails,
} from '@zenvora/design-system';
import {
  dismissChecklist,
  fetchOverview,
  openHelpDrawer,
  resetHomeSections,
  selectPinnedHomeViews,
  serializeApiError,
  setDataMode,
  setWallboardActive,
  toggleHomeSection,
  togglePinSavedView,
  useAlertSummary,
  useAppDispatch,
  useAppSelector,
  useFleetSummary,
  useI18n,
  useProblemSummary,
  type HomeSectionId,
  type OverviewResponse,
  type SerializedApiError,
  useFormatters,
} from '@zenvora/shell';
import { CompactFleetMap } from './components/CompactFleetMap';
import { DataFreshnessCard } from './components/DataFreshnessCard';
import { HealthSummaryStrip } from './components/HealthSummaryStrip';
import { NeedsAttentionCard } from './components/NeedsAttentionCard';
import { PinnedViewsCard } from './components/PinnedViewsCard';
import { RecentChangesCard } from './components/RecentChangesCard';
import { SetupChecklistCard } from './components/SetupChecklistCard';
import { WelcomeCard } from './components/WelcomeCard';
import { RoiValuePanel } from './RoiValuePanel';
import {
  acknowledgeIncident,
  fetchAttentionFeed,
  fetchRecentChanges,
  type AttentionItem,
  type RecentChangeItem,
} from './homeApi';
import { overviewStyles } from './overview.stylex';
import {
  DEMO_ATTENTION_ITEMS,
  DEMO_HOSTS_SUMMARY,
  DEMO_OVERVIEW,
  DEMO_RECENT_CHANGES,
} from './overviewFixtures';

type RecentChangesStatus = 'loading' | 'ok' | 'forbidden' | 'empty' | 'error';

export function OverviewView() {
  const { formatNumber } = useFormatters();
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const role = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const brandName = useAppSelector((s) => s.uiShell.brandName || 'Zenvora');
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const welcomeDismissed = useAppSelector((s) => s.uiShell.welcomeDismissed);
  const checklistDismissed = useAppSelector((s) => s.uiShell.checklistDismissed);
  const wallboardActive = useAppSelector((s) => s.uiShell.wallboardActive);
  const homeSections = useAppSelector((s) => s.uiShell.homeSections);
  const pinnedHomeViews = useAppSelector(selectPinnedHomeViews);

  const fleetSummary = useFleetSummary();
  const problemSummary = useProblemSummary();
  const alertSummary = useAlertSummary();

  const [overview, setOverview] = useState<OverviewResponse | null>(
    dataMode === 'demo' ? DEMO_OVERVIEW : null,
  );
  const [loading, setLoading] = useState<boolean>(dataMode !== 'demo');
  const [error, setError] = useState<SerializedApiError | string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);

  const [attentionItems, setAttentionItems] = useState<AttentionItem[]>(
    dataMode === 'demo' ? DEMO_ATTENTION_ITEMS : [],
  );
  const [attentionLoading, setAttentionLoading] = useState<boolean>(false);
  const [incidentsBySeverity, setIncidentsBySeverity] = useState<
    Record<string, number> | undefined
  >(undefined);
  const [latestHostSeenAt, setLatestHostSeenAt] = useState<string | null>(
    dataMode === 'demo' ? DEMO_HOSTS_SUMMARY.latestSeenAt : null,
  );
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);

  const [recentChanges, setRecentChanges] = useState<RecentChangeItem[]>(
    dataMode === 'demo' ? DEMO_RECENT_CHANGES : [],
  );
  const [recentChangesStatus, setRecentChangesStatus] = useState<RecentChangesStatus>(
    dataMode === 'demo' ? 'ok' : 'empty',
  );

  const [freshnessExpanded, setFreshnessExpanded] = useState<boolean>(false);
  const [customizeOpen, setCustomizeOpen] = useState<boolean>(false);

  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        epochRef.current += 1;
        setOverview(DEMO_OVERVIEW);
        setLoading(false);
        setError(null);
        setLastFetchedAt(null);
        setAttentionItems(DEMO_ATTENTION_ITEMS);
        setAttentionLoading(false);
        setIncidentsBySeverity(undefined);
        setLatestHostSeenAt(DEMO_HOSTS_SUMMARY.latestSeenAt);
        setRecentChanges(DEMO_RECENT_CHANGES);
        setRecentChangesStatus('ok');
        setAckError(null);
        return;
      }

      epochRef.current += 1;
      const currentEpoch = epochRef.current;
      setLoading(true);
      setError(null);
      try {
        const data = await fetchOverview(token, signal);
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          setOverview(data);
          setLastFetchedAt(Date.now());
          setLoading(false);
        }
      } catch (err) {
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          setError(serializeApiError(err));
          setLoading(false);
        }
      }
    },
    [dataMode, token],
  );

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode === 'live' && prevMode === 'demo') {
      setOverview(null);
      setLastFetchedAt(null);
      setAttentionItems([]);
      setRecentChanges([]);
      setRecentChangesStatus('empty');
      setLatestHostSeenAt(null);
      setIncidentsBySeverity(undefined);
    }

    const controller = new AbortController();
    void reload(controller.signal);
    return () => {
      controller.abort();
    };
  }, [dataMode, activeTenantId, reload]);

  // Secondary fetches run ONLY after primary /api/v1/overview resolves in live mode.
  useEffect(() => {
    if (overview === null || loading || dataMode !== 'live' || !token) {
      return;
    }

    const controller = new AbortController();
    let active = true;
    setAttentionLoading(true);
    setRecentChangesStatus('loading');

    void fetchAttentionFeed(overview, token, controller.signal)
      .then((feed) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setAttentionItems(feed.items);
        setIncidentsBySeverity(feed.incidentsBySeverity);
        setLatestHostSeenAt(feed.latestHostSeenAt);
        setAttentionLoading(false);
      })
      .catch(() => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setAttentionLoading(false);
      });

    void fetchRecentChanges(token, controller.signal)
      .then((result) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        if (result.status === 'ok') {
          setRecentChanges(result.items);
          setRecentChangesStatus(result.items.length > 0 ? 'ok' : 'empty');
        } else {
          setRecentChanges([]);
          setRecentChangesStatus(result.status);
        }
      })
      .catch(() => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setRecentChanges([]);
        setRecentChangesStatus('error');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [overview, loading, dataMode, token]);

  const handleLaunchWallboard = () => {
    dispatch(setWallboardActive(true));
  };

  const handleAcknowledge = useCallback(
    async (incidentId: string) => {
      if (dataMode === 'demo') {
        setAttentionItems((prev) =>
          prev.map((item) =>
            item.incidentId === incidentId ? { ...item, status: 'acknowledged' } : item,
          ),
        );
        return;
      }
      if (!token) {
        return;
      }
      setAcknowledgingId(incidentId);
      setAckError(null);
      try {
        await acknowledgeIncident(incidentId, token);
        setAttentionItems((prev) =>
          prev.map((item) =>
            item.incidentId === incidentId ? { ...item, status: 'acknowledged' } : item,
          ),
        );
      } catch (err) {
        const serialized = serializeApiError(err);
        setAckError(serialized.message || 'Failed to acknowledge problem.');
      } finally {
        setAcknowledgingId(null);
      }
    },
    [dataMode, token],
  );

  if (loading && !overview) {
    return (
      <div {...stylex.props(overviewStyles.stack)}>
        <CardListSkeleton cards={4} label="Loading home overview" />
      </div>
    );
  }

  if (dataMode === 'live' && error && !overview) {
    return (
      <div {...stylex.props(overviewStyles.stack)}>
        <PageHeader
          title={t('nav.home')}
          description={`${t('pages.home.description')} · ${t('common.workspace')}: ${activeTenantId}`}
          secondaryControls={<FreshnessBadge updatedAt={lastFetchedAt} hasError={true} />}
          primaryAction={
            <Button type="button" variant="primary" onClick={handleLaunchWallboard}>
              {t('common.wallboard')}
            </Button>
          }
          helpTo="/help/scope"
          inContextHelpLabel={t('inContextHelp.quickHelpLabel')}
          onInContextHelpClick={() => dispatch(openHelpDrawer('home'))}
        />
        <ErrorPanel error={error} onRetry={() => void reload()} context={t('nav.home')} />
      </div>
    );
  }

  if (!overview) {
    return (
      <div {...stylex.props(overviewStyles.stack)}>
        <Card>
          <EmptyState message="No home overview data available." />
        </Card>
      </div>
    );
  }

  const data = overview;
  const activeHosts =
    fleetSummary.lastFetchedAt !== null ? fleetSummary.activeHosts : (data.active_hosts ?? 0);
  const onlineHosts =
    fleetSummary.lastFetchedAt !== null
      ? fleetSummary.onlineHosts
      : (data.online_hosts ?? activeHosts);
  const staleHosts =
    fleetSummary.lastFetchedAt !== null ? fleetSummary.staleHosts : (data.stale_hosts ?? 0);
  const offlineHosts =
    fleetSummary.lastFetchedAt !== null ? fleetSummary.offlineHosts : (data.offline_hosts ?? 0);
  const agentHosts =
    fleetSummary.lastFetchedAt !== null ? fleetSummary.agentHosts : (data.agent_hosts ?? 0);
  const agentlessHosts =
    fleetSummary.lastFetchedAt !== null
      ? fleetSummary.agentlessHosts
      : (data.agentless_hosts ?? 0);
  const metricsPerSec =
    fleetSummary.lastFetchedAt !== null ? fleetSummary.metricsPerSec : (data.metrics_per_sec ?? 0);
  const openIncidents =
    problemSummary.lastFetchedAt !== null
      ? problemSummary.openCount
      : (data.open_incidents ?? 0);
  const firingRules =
    alertSummary.lastFetchedAt !== null ? alertSummary.firingCount : (data.firing_rules ?? 0);
  const alertsTotal =
    alertSummary.lastFetchedAt !== null ? alertSummary.totalEvents : (data.alerts_total ?? 0);
  const dataSources = data.data_sources ?? [];
  const connectors = data.connectors ?? [];

  const attentionHosts = staleHosts + offlineHosts;
  const normalizedRole = role.toLowerCase();
  const isWorkspaceEmpty =
    dataMode === 'live' && activeHosts === 0 && openIncidents === 0 && firingRules === 0;

  const customizeOptions: Array<{ id: HomeSectionId; label: string }> = [
    { id: 'needsAttention', label: t('home.sections.needsAttention') },
    { id: 'recentChanges', label: t('home.sections.recentChanges') },
    { id: 'fleetSummary', label: t('home.sections.fleetSummary') },
    { id: 'dataFreshness', label: t('home.sections.dataFreshness') },
  ];
  if (normalizedRole === 'admin') {
    customizeOptions.push({ id: 'setupChecklist', label: t('home.sections.setupChecklist') });
  }

  return (
    <div {...stylex.props(overviewStyles.stack, wallboardActive && overviewStyles.wallboardStack)}>
      <PageHeader
        title={t('nav.home')}
        description={`${t('pages.home.description')} · ${t('common.workspace')}: ${data.tenant_id || activeTenantId} · ${formatNumber(activeHosts)} active hosts (${formatNumber(agentHosts)} agent / ${formatNumber(agentlessHosts)} ${t('common.remoteMonitoring').toLowerCase()})`}
        secondaryControls={
          <>
            {dataMode === 'demo' ? (
              <Badge tone="warn">Pitch Demo</Badge>
            ) : (
              <FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />
            )}
            {!wallboardActive && (
              <Button
                type="button"
                variant="secondary"
                aria-expanded={customizeOpen}
                onClick={() => setCustomizeOpen((prev) => !prev)}
              >
                {t('home.customizeLabel')}
              </Button>
            )}
          </>
        }
        primaryAction={
          <Button type="button" variant="primary" onClick={handleLaunchWallboard}>
            {t('common.wallboard')}
          </Button>
        }
        helpTo="/help/scope"
        inContextHelpLabel={t('inContextHelp.quickHelpLabel')}
        onInContextHelpClick={() => dispatch(openHelpDrawer('home'))}
      />

      {customizeOpen && !wallboardActive && (
        <Card>
          <section
            aria-label={t('home.customizeLabel')}
            data-testid="customize-home-panel"
            {...stylex.props(overviewStyles.customizePopover)}
          >
            <div {...stylex.props(overviewStyles.customizeHeader)}>
              <h2 {...stylex.props(overviewStyles.customizeTitle)}>{t('home.customizeLabel')}</h2>
              <Button
                type="button"
                variant="secondary"
                onClick={() => dispatch(resetHomeSections())}
              >
                {t('home.resetLayout')}
              </Button>
            </div>
            <div {...stylex.props(overviewStyles.customizeList)}>
              {customizeOptions.map((option) => (
                <label key={option.id} {...stylex.props(overviewStyles.customizeOption)}>
                  <input
                    type="checkbox"
                    checked={homeSections[option.id]}
                    onChange={() => dispatch(toggleHomeSection(option.id))}
                    {...stylex.props(overviewStyles.customizeCheckbox)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </section>
        </Card>
      )}

      {error && (
        <ErrorPanel error={error} onRetry={() => void reload()} context={t('nav.home')} />
      )}

      {!wallboardActive && !welcomeDismissed && <WelcomeCard />}

      {isWorkspaceEmpty ? (
        <Card>
          <section
            aria-label={t('home.emptyWorkspace.title')}
            data-testid="empty-workspace-hero"
            {...stylex.props(overviewStyles.emptyHero)}
          >
            <h2 {...stylex.props(overviewStyles.emptyHeroTitle)}>
              {t('home.emptyWorkspace.title')}
            </h2>
            <p {...stylex.props(overviewStyles.emptyHeroDesc)}>
              {t('home.emptyWorkspace.description')}
            </p>
            <div {...stylex.props(overviewStyles.emptyHeroActions)}>
              {(role === 'operator' || role === 'admin') && (
                <a
                  href="#/integrations?wizard=add-server"
                  {...stylex.props(overviewStyles.primaryLinkCta)}
                >
                  {t('home.emptyWorkspace.primaryCta')}
                </a>
              )}
              <Button
                type="button"
                variant="secondary"
                onClick={() => dispatch(setDataMode('demo'))}
              >
                {t('home.emptyWorkspace.sampleCta')}
              </Button>
            </div>
          </section>
        </Card>
      ) : (
        <HealthSummaryStrip
          activeHosts={activeHosts}
          onlineHosts={onlineHosts}
          staleHosts={staleHosts}
          offlineHosts={offlineHosts}
          agentHosts={agentHosts}
          agentlessHosts={agentlessHosts}
          openIncidents={openIncidents}
          incidentsBySeverity={incidentsBySeverity}
          firingRules={firingRules}
          alertsTotal={alertsTotal}
          metricsPerSec={metricsPerSec}
          wallboardActive={wallboardActive}
          onDataFlowingClick={() => setFreshnessExpanded(true)}
        />
      )}

      {overview !== null &&
        !loading &&
        !wallboardActive &&
        normalizedRole === 'admin' &&
        !checklistDismissed &&
        homeSections.setupChecklist && (
          <SetupChecklistCard
            overview={data}
            dataMode={dataMode}
            token={token}
            onDismiss={() => dispatch(dismissChecklist())}
          />
        )}

      {overview !== null && !loading && normalizedRole === 'operator' && (
        <Card>
          <section
            aria-label="Operator Focus"
            data-testid="role-focus-operator"
            {...stylex.props(overviewStyles.panelBody)}
          >
            <div {...stylex.props(overviewStyles.panelHeader)}>
              <div {...stylex.props(overviewStyles.titleGroup)}>
                <h3 {...stylex.props(overviewStyles.sectionTitle)}>Needs Attention</h3>
                <p {...stylex.props(overviewStyles.subtitle)}>
                  {t('onboarding.roles.operatorHeading')}
                </p>
              </div>
              <Badge tone={openIncidents > 0 || firingRules > 0 ? 'warn' : 'ok'}>
                {openIncidents + firingRules} active
              </Badge>
            </div>
            <div {...stylex.props(overviewStyles.summaryRow)}>
              <div {...stylex.props(overviewStyles.summaryLabel)}>
                Open problems: {openIncidents}
              </div>
              <a href="#/problems" {...stylex.props(overviewStyles.subtitle)}>
                View Problems
              </a>
            </div>
            <div {...stylex.props(overviewStyles.summaryRow)}>
              <div {...stylex.props(overviewStyles.summaryLabel)}>
                Firing alert rules: {firingRules}
              </div>
              <a href="#/alert-rules" {...stylex.props(overviewStyles.subtitle)}>
                View Alert Rules
              </a>
            </div>
            <div {...stylex.props(overviewStyles.summaryRow)}>
              <div {...stylex.props(overviewStyles.summaryLabel)}>
                Stale or offline hosts: {attentionHosts}
              </div>
              <a href="#/servers" {...stylex.props(overviewStyles.subtitle)}>
                View Servers &amp; Devices
              </a>
            </div>
          </section>
        </Card>
      )}

      {overview !== null &&
        !loading &&
        normalizedRole !== 'admin' &&
        normalizedRole !== 'operator' && (
          <Card>
            <section
              aria-label="Workspace Health Summary"
              data-testid="role-focus-viewer"
              {...stylex.props(overviewStyles.panelBody)}
            >
              <div {...stylex.props(overviewStyles.panelHeader)}>
                <div {...stylex.props(overviewStyles.titleGroup)}>
                  <h3 {...stylex.props(overviewStyles.sectionTitle)}>Workspace Health Summary</h3>
                  <p {...stylex.props(overviewStyles.subtitle)}>
                    {t('onboarding.roles.viewerHeading')} · Read-only overview
                  </p>
                </div>
                <StatusPill
                  tone={openIncidents > 0 ? 'warn' : 'ok'}
                  label={openIncidents > 0 ? 'attention needed' : 'healthy'}
                />
              </div>
              <div {...stylex.props(overviewStyles.summaryRow)}>
                <div {...stylex.props(overviewStyles.summaryLabel)}>Online hosts</div>
                <div {...stylex.props(overviewStyles.summarySub)}>
                  {formatNumber(onlineHosts)} / {formatNumber(activeHosts)}
                </div>
              </div>
              <div {...stylex.props(overviewStyles.summaryRow)}>
                <div {...stylex.props(overviewStyles.summaryLabel)}>Open problems</div>
                <div {...stylex.props(overviewStyles.summarySub)}>{openIncidents}</div>
              </div>
              <div {...stylex.props(overviewStyles.summaryRow)}>
                <div {...stylex.props(overviewStyles.summaryLabel)}>Data freshness</div>
                <div {...stylex.props(overviewStyles.summarySub)}>
                  {dataMode === 'demo'
                    ? 'Sample workspace'
                    : lastFetchedAt
                      ? 'Live'
                      : 'Pending'}
                </div>
              </div>
            </section>
          </Card>
        )}

      {!isWorkspaceEmpty && (homeSections.needsAttention || homeSections.recentChanges) && (
        <div {...stylex.props(overviewStyles.homeGrid)}>
          {homeSections.needsAttention && (
            <NeedsAttentionCard
              items={attentionItems}
              loading={attentionLoading}
              readOnly={wallboardActive}
              acknowledgingId={acknowledgingId}
              ackError={ackError}
              onAcknowledge={(id) => void handleAcknowledge(id)}
            />
          )}
          {homeSections.recentChanges && (
            <RecentChangesCard items={recentChanges} status={recentChangesStatus} />
          )}
        </div>
      )}

      {!isWorkspaceEmpty && homeSections.dataFreshness && (
        <DataFreshnessCard
          metricsPerSec={metricsPerSec}
          activeHosts={activeHosts}
          onlineHosts={onlineHosts}
          staleHosts={staleHosts}
          lastFetchedAt={lastFetchedAt}
          latestHostSeenAt={latestHostSeenAt}
          dataSources={dataSources}
          connectors={connectors}
          dataMode={dataMode}
          readOnly={wallboardActive || (role !== 'operator' && role !== 'admin')}
          expanded={freshnessExpanded}
          onToggleExpand={() => setFreshnessExpanded((prev) => !prev)}
        />
      )}

      {!isWorkspaceEmpty && homeSections.fleetSummary && activeHosts > 0 && (
        <CompactFleetMap
          activeHosts={activeHosts}
          onlineHosts={onlineHosts}
          staleHosts={staleHosts}
          offlineHosts={offlineHosts}
          agentHosts={agentHosts}
          agentlessHosts={agentlessHosts}
        />
      )}

      <RoiValuePanel
        dataMode={dataMode}
        activeHosts={activeHosts}
        alertsTotal={alertsTotal}
        problemsTotal={openIncidents}
        medianTtfcLabel={
          dataMode === 'demo'
            ? '< 2 min'
            : openIncidents > 0
              ? 'View Problems RCA'
              : 'No incidents yet'
        }
      />

      {pinnedHomeViews.length > 0 && !wallboardActive && (
        <PinnedViewsCard
          views={pinnedHomeViews}
          onUnpin={(id) => void dispatch(togglePinSavedView({ id, target: 'home', value: false }))}
        />
      )}

      <TechnicalDetails
        summary={t('common.showTechnicalDetails')}
        hideSummary={t('common.hideTechnicalDetails')}
      >
        <div>
          Storage &amp; Telemetry Pipeline: ClickHouse TSDB (Gorilla+ZSTD) · PostgreSQL 19 +
          pgvector · Valkey · Kafka KRaft · mTLS :9443
        </div>
      </TechnicalDetails>

      <div>
        <a href="#/help/scope" {...stylex.props(overviewStyles.scopeLink)}>
          What {brandName} does and doesn&apos;t do
        </a>
      </div>
    </div>
  );
}
