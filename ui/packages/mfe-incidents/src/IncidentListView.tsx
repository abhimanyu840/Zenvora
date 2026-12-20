import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  DataTable,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  KpiSparkCard,
  PageHeader,
  StatusPill,
  formatRelativeTime,
  type ColumnDef,
} from '@zenvora/design-system';
import {
  createSavedView,
  openHelpDrawer,
  removeSavedView,
  selectSavedViewsByScope,
  serializeApiError,
  setDataMode,
  togglePinSavedView,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type SavedViewItem,
} from '@zenvora/shell';
import {
  bulkAcknowledgeIncidents,
  fetchIncidents,
  simulateProblem,
  type Incident,
  type IncidentSeverity,
  type IncidentStatus,
  type IncidentsSummary,
} from './incidentsApi';
import {
  applySavedView,
  deleteProblemView,
  loadTenantProblemViews,
  patchIncident,
  saveProblemView,
  setIncidents,
  setIncidentsError,
  setIncidentsLoading,
  setIncidentsSummary,
  setOwnerFilter,
  setSearchQuery,
  setSelectedIncidents,
  setSeverityFilter,
  setStatusFilter,
} from './incidentsSlice';
import { incidentsStyles } from './incidents.stylex';
import { AiEvidenceDrawer } from './AiEvidenceDrawer';

const STATUS_FILTERS: ReadonlyArray<'all' | IncidentStatus> = [
  'all',
  'open',
  'acknowledged',
  'resolved',
];

const SEVERITY_FILTERS: ReadonlyArray<'all' | IncidentSeverity> = [
  'all',
  'critical',
  'warning',
  'info',
];

const STATUS_LABELS: Record<IncidentStatus, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
};

const DEMO_INCIDENTS: Incident[] = [
  {
    id: 'inc-demo-101',
    title: 'Checkout API is responding slowly',
    severity: 'critical',
    status: 'open',
    host_id: 'prod-core-00001',
    owner: 'oncall-payments',
    affected_count: 4,
    alerts_grouped: 14,
    created_at: '2026-12-06T00:08:12Z',
  },
  {
    id: 'inc-demo-102',
    title: 'Telemetry queue backlog is growing on partition 4',
    severity: 'warning',
    status: 'acknowledged',
    host_id: 'prod-core-00008',
    owner: 'platform-sre',
    affected_count: 2,
    alerts_grouped: 6,
    created_at: '2026-12-05T23:54:00Z',
  },
  {
    id: 'inc-demo-103',
    title: 'Core switch SNMP polling recovered',
    severity: 'info',
    status: 'resolved',
    host_id: 'prod-core-00014',
    owner: 'netops',
    affected_count: 1,
    alerts_grouped: 3,
    created_at: '2026-12-05T22:30:45Z',
    resolved_at: '2026-12-05T22:44:45Z',
  },
];

function formatDurationSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) {
    return `${safe}s`;
  }
  const mins = Math.floor(safe / 60);
  if (mins < 60) {
    return `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

function formatProblemDuration(inc: Incident): string {
  const startMs = Date.parse(inc.created_at);
  if (Number.isNaN(startMs)) {
    return '—';
  }
  const endMs = inc.resolved_at ? Date.parse(inc.resolved_at) : Date.now();
  if (Number.isNaN(endMs)) {
    return '—';
  }
  return formatDurationSeconds(Math.max(0, (endMs - startMs) / 1000));
}

function computeFallbackSummary(
  incidents: Incident[],
  sandboxMode: boolean,
): IncidentsSummary {
  let open = 0;
  let critical = 0;
  let acknowledged = 0;
  let resolved24h = 0;
  let alertsGroupedTotal = 0;
  const mttrSamples: number[] = [];

  for (const inc of incidents) {
    if (inc.status === 'open') open += 1;
    else if (inc.status === 'acknowledged') acknowledged += 1;
    else if (inc.status === 'resolved') {
      resolved24h += 1;
      if (inc.resolved_at) {
        const startMs = Date.parse(inc.created_at);
        const endMs = Date.parse(inc.resolved_at);
        if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
          mttrSamples.push((endMs - startMs) / 1000);
        }
      }
    }
    if (inc.severity === 'critical' && inc.status !== 'resolved') {
      critical += 1;
    }
    alertsGroupedTotal += inc.alerts_grouped ?? 0;
  }

  const problemsTotal = incidents.length;
  const mttrSeconds =
    resolved24h > 0 && mttrSamples.length > 0
      ? mttrSamples.reduce((acc, v) => acc + v, 0) / mttrSamples.length
      : null;
  const noiseReductionPct =
    alertsGroupedTotal > 0 && problemsTotal > 0 && alertsGroupedTotal > problemsTotal
      ? Math.round(((alertsGroupedTotal - problemsTotal) / alertsGroupedTotal) * 1000) / 10
      : 0;

  return {
    open,
    critical,
    acknowledged,
    resolved_24h: resolved24h,
    mttr_seconds: mttrSeconds,
    alerts_grouped_total: alertsGroupedTotal,
    problems_total: problemsTotal,
    noise_reduction_pct: noiseReductionPct,
    sandbox_mode: sandboxMode,
  };
}

export function IncidentListView() {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const incState = useAppSelector((s) => s.incidents);
  const incidents = useMemo(() => incState?.incidents ?? [], [incState?.incidents]);
  const summary = incState?.summary ?? null;
  const selectedIds = useMemo(() => incState?.selectedIds ?? [], [incState?.selectedIds]);
  const statusFilter = incState?.statusFilter ?? 'all';
  const severityFilter = incState?.severityFilter ?? 'all';
  const ownerFilter = incState?.ownerFilter ?? '';
  const searchQuery = incState?.searchQuery ?? '';
  const savedViews = incState?.savedViews ?? [];
  const unifiedProblemViews = useAppSelector((s) => selectSavedViewsByScope(s, 'problems'));
  const activeViewId = incState?.activeViewId ?? null;
  const loading = incState?.loading ?? true;
  const error = incState?.error ?? null;
  const lastFetchedAt = incState?.lastFetchedAt ?? null;

  const [drawerIncident, setDrawerIncident] = useState<Incident | null>(null);
  const [newViewName, setNewViewName] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [simulateBusy, setSimulateBusy] = useState(false);

  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastAppliedHashRef = useRef<string | null>(null);

  // Hydrate Problems filters from window.location.hash on mount & hashchange (U13-04, T-34-15)
  useEffect(() => {
    const syncFromHash = () => {
      if (typeof window === 'undefined') {
        return;
      }
      const hash = window.location.hash || '';
      if (hash === lastAppliedHashRef.current) {
        return;
      }
      const qIdx = hash.indexOf('?');
      if (qIdx < 0) {
        return;
      }
      const pathPart = hash.slice(0, qIdx);
      if (!pathPart.includes('/problems') && !pathPart.includes('/incidents')) {
        return;
      }
      lastAppliedHashRef.current = hash;
      const params = new URLSearchParams(hash.slice(qIdx + 1));

      const status = params.get('status');
      if (status && STATUS_FILTERS.includes(status as 'all' | IncidentStatus)) {
        dispatch(setStatusFilter(status as 'all' | IncidentStatus));
      }
      const severity = params.get('severity');
      if (severity && SEVERITY_FILTERS.includes(severity as 'all' | IncidentSeverity)) {
        dispatch(setSeverityFilter(severity as 'all' | IncidentSeverity));
      }
      const owner = params.get('owner');
      if (owner !== null) {
        dispatch(setOwnerFilter(owner));
      }
      const q = params.get('q') ?? params.get('search');
      if (q !== null) {
        dispatch(setSearchQuery(q));
      }
    };

    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, [dispatch]);

  // Reload tenant-scoped problem saved views on tenant switch (T-34-14)
  useEffect(() => {
    dispatch(loadTenantProblemViews(activeTenantId));
  }, [dispatch, activeTenantId]);

  const loadIncidents = useCallback(async () => {
    if (dataMode === 'demo') {
      epochRef.current += 1;
      dispatch(setIncidents(DEMO_INCIDENTS));
      dispatch(setIncidentsSummary(computeFallbackSummary(DEMO_INCIDENTS, true)));
      dispatch(setSelectedIncidents([]));
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    epochRef.current += 1;
    const currentEpoch = epochRef.current;

    dispatch(setIncidentsLoading(true));
    try {
      const result = await fetchIncidents(token, controller.signal);
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        dispatch(setIncidents(result.incidents));
        dispatch(setIncidentsSummary(result.summary ?? null));
        dispatch(setSelectedIncidents([]));
      }
    } catch (err) {
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        dispatch(setIncidentsError(serializeApiError(err)));
      }
    }
  }, [dataMode, dispatch, token]);

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode !== 'demo' && prevMode === 'demo') {
      dispatch(setIncidents([]));
      dispatch(setIncidentsSummary(null));
      dispatch(setSelectedIncidents([]));
    }

    void loadIncidents();
    return () => {
      abortRef.current?.abort();
    };
  }, [dataMode, activeTenantId, dispatch, loadIncidents]);

  const effectiveSummary = useMemo(() => {
    if (dataMode !== 'demo' && summary) {
      return summary;
    }
    return computeFallbackSummary(incidents, dataMode === 'demo');
  }, [dataMode, incidents, summary]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const ownerQ = ownerFilter.trim().toLowerCase();
    return incidents.filter((inc) => {
      if (statusFilter !== 'all' && inc.status !== statusFilter) {
        return false;
      }
      if (severityFilter !== 'all' && inc.severity !== severityFilter) {
        return false;
      }
      if (ownerQ && !(inc.owner ?? '').toLowerCase().includes(ownerQ)) {
        return false;
      }
      if (q) {
        const hay = `${inc.title} ${inc.host_id ?? ''} ${inc.owner ?? ''}`.toLowerCase();
        if (!hay.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [incidents, ownerFilter, searchQuery, severityFilter, statusFilter]);

  const rowSelection = useMemo<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const id of selectedIds) {
      map[id] = true;
    }
    return map;
  }, [selectedIds]);

  const handleRowSelectionChange = useCallback(
    (next: Record<string, boolean>) => {
      const ids = Object.entries(next)
        .filter(([, checked]) => checked)
        .map(([id]) => id);
      dispatch(setSelectedIncidents(ids));
    },
    [dispatch],
  );

  const handleBulkAcknowledge = async () => {
    if (selectedIds.length === 0) return;
    if (dataMode === 'demo') {
      for (const id of selectedIds) {
        const existing = incidents.find((inc) => inc.id === id);
        if (existing && existing.status === 'open') {
          dispatch(patchIncident({ ...existing, status: 'acknowledged' }));
        }
      }
      dispatch(setSelectedIncidents([]));
      return;
    }

    setBulkBusy(true);
    try {
      const res = await bulkAcknowledgeIncidents(selectedIds, token);
      const ackSet = new Set(res.acknowledged_ids);
      for (const inc of incidents) {
        if (ackSet.has(inc.id)) {
          dispatch(patchIncident({ ...inc, status: 'acknowledged' }));
        }
      }
      dispatch(setSelectedIncidents([]));
    } catch (err) {
      dispatch(setIncidentsError(serializeApiError(err)));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSimulateProblem = async () => {
    if (dataMode === 'demo') {
      const simIncident: Incident = {
        id: `inc-sim-${Date.now()}`,
        title: 'Simulated: Checkout API latency spike & connection pool saturation',
        severity: 'critical',
        status: 'open',
        host_id: 'sim-web-01',
        owner: 'sandbox',
        is_simulated: true,
        affected_count: 3,
        alerts_grouped: 3,
        created_at: new Date().toISOString(),
      };
      const next = [simIncident, ...incidents];
      dispatch(setIncidents(next));
      dispatch(setIncidentsSummary(computeFallbackSummary(next, true)));
      return;
    }

    setSimulateBusy(true);
    try {
      await simulateProblem(token);
      await loadIncidents();
    } catch (err) {
      dispatch(setIncidentsError(serializeApiError(err)));
    } finally {
      setSimulateBusy(false);
    }
  };

  const canSimulate = effectiveSummary.sandbox_mode || dataMode === 'demo';
  const showNoiseBanner =
    effectiveSummary.alerts_grouped_total > 0 && effectiveSummary.problems_total > 0;
  const resolvedSubtitle =
    effectiveSummary.resolved_24h > 0 && effectiveSummary.mttr_seconds != null
      ? `MTTR ${formatDurationSeconds(effectiveSummary.mttr_seconds)}`
      : undefined;

  const columns = useMemo<ColumnDef<Incident, unknown>[]>(
    () => [
      {
        id: 'title',
        header: 'Problem',
        accessorKey: 'title',
        cell: ({ row }) => {
          const inc = row.original;
          const isMuted = Boolean(inc.muted_until && Date.parse(inc.muted_until) > Date.now());
          return (
            <div {...stylex.props(incidentsStyles.titleCell)}>
              <a
                href={`#/problems/${encodeURIComponent(inc.id)}`}
                {...stylex.props(incidentsStyles.titleLink)}
              >
                {inc.title}
              </a>
              {isMuted && <Badge tone="neutral">Muted</Badge>}
              {inc.is_simulated && <Badge tone="warn">Simulated</Badge>}
            </div>
          );
        },
      },
      {
        id: 'severity',
        header: 'Severity',
        accessorKey: 'severity',
        cell: ({ row }) => {
          const sev = row.original.severity;
          const tone = sev === 'critical' ? 'crit' : sev === 'warning' ? 'warn' : 'info';
          return (
            <StatusPill
              tone={tone}
              label={sev}
              pulse={sev === 'critical' && row.original.status === 'open'}
            />
          );
        },
      },
      {
        id: 'status',
        header: 'Status',
        accessorKey: 'status',
        cell: ({ row }) => {
          const st = row.original.status;
          const tone = st === 'open' ? 'crit' : st === 'acknowledged' ? 'warn' : 'ok';
          return <StatusPill tone={tone} label={STATUS_LABELS[st]} />;
        },
      },
      {
        id: 'affected_count',
        header: 'Affected items',
        accessorFn: (row) => row.affected_count ?? 1,
        cell: ({ row }) => (
          <span {...stylex.props(incidentsStyles.monoCell)}>
            {row.original.affected_count ?? 1}
          </span>
        ),
      },
      {
        id: 'created_at',
        header: 'Started',
        accessorKey: 'created_at',
        cell: ({ row }) => (
          <span {...stylex.props(incidentsStyles.monoCell)} title={row.original.created_at}>
            {formatRelativeTime(row.original.created_at)}
          </span>
        ),
      },
      {
        id: 'duration',
        header: 'Duration',
        accessorFn: (row) => formatProblemDuration(row),
        cell: ({ row }) => (
          <span {...stylex.props(incidentsStyles.monoCell)}>
            {formatProblemDuration(row.original)}
          </span>
        ),
      },
      {
        id: 'alerts_grouped',
        header: 'Alerts grouped',
        accessorFn: (row) => row.alerts_grouped ?? 0,
        cell: ({ row }) => (
          <span {...stylex.props(incidentsStyles.monoCell)}>
            {row.original.alerts_grouped ?? 0}
          </span>
        ),
      },
      {
        id: 'owner',
        header: 'Owner',
        accessorFn: (row) => row.owner || 'Unassigned',
        cell: ({ row }) => <span>{row.original.owner || 'Unassigned'}</span>,
      },
      {
        id: 'actions',
        header: 'Actions',
        enableSorting: false,
        cell: ({ row }) => {
          const inc = row.original;
          return (
            <div {...stylex.props(incidentsStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                onClick={(e) => {
                  e.stopPropagation();
                  window.location.hash = `#/problems/${encodeURIComponent(inc.id)}`;
                }}
              >
                View details
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerIncident(inc);
                }}
              >
                AI Evidence
              </Button>
            </div>
          );
        },
      },
    ],
    [],
  );

  const mergedSavedViews = useMemo(() => {
    const unifiedNames = new Set(unifiedProblemViews.map((v) => v.name.toLowerCase()));
    const list: Array<{
      id: string;
      name: string;
      unified?: SavedViewItem;
      legacyId?: string;
    }> = unifiedProblemViews.map((v) => ({
      id: v.id,
      name: v.name,
      unified: v,
      legacyId: savedViews.find((lv) => lv.name.toLowerCase() === v.name.toLowerCase())?.id,
    }));
    for (const lv of savedViews) {
      if (!unifiedNames.has(lv.name.toLowerCase())) {
        list.push({ id: lv.id, name: lv.name, legacyId: lv.id });
      }
    }
    return list;
  }, [unifiedProblemViews, savedViews]);

  const handleApplyUnifiedView = (view: SavedViewItem) => {
    const f = view.filters ?? {};
    const statusVal =
      typeof f.status === 'string' && STATUS_FILTERS.includes(f.status as 'all' | IncidentStatus)
        ? (f.status as 'all' | IncidentStatus)
        : 'all';
    const severityVal =
      typeof f.severity === 'string' &&
      SEVERITY_FILTERS.includes(f.severity as 'all' | IncidentSeverity)
        ? (f.severity as 'all' | IncidentSeverity)
        : 'all';
    const ownerVal = typeof f.owner === 'string' ? f.owner : '';
    const qVal = typeof f.q === 'string' ? f.q : typeof f.search === 'string' ? f.search : '';
    dispatch(setStatusFilter(statusVal));
    dispatch(setSeverityFilter(severityVal));
    dispatch(setOwnerFilter(ownerVal));
    dispatch(setSearchQuery(qVal));
  };

  const handleSaveView = () => {
    const trimmed = newViewName.trim();
    if (!trimmed) return;
    dispatch(saveProblemView({ name: trimmed, tenantId: activeTenantId }));
    void dispatch(
      createSavedView({
        scope: 'problems',
        name: trimmed,
        filters: {
          status: statusFilter,
          severity: severityFilter,
          owner: ownerFilter,
          q: searchQuery,
        },
      }),
    );
    setNewViewName('');
  };

  return (
    <div {...stylex.props(incidentsStyles.stack)}>
      <PageHeader
        title={t('nav.problems')}
        description={t('pages.problems.description')}
        secondaryControls={<FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />}
        helpTo="/help/glossary"
        onInContextHelpClick={() => dispatch(openHelpDrawer('problems'))}
      />

      <div {...stylex.props(incidentsStyles.kpiStrip)}>
        <KpiSparkCard
          label="Open"
          value={effectiveSummary.open}
          delta={effectiveSummary.open > 0 ? 'Active Triage' : 'Clear'}
          deltaTone={effectiveSummary.open > 0 ? 'crit' : 'ok'}
          icon="incidents"
        />
        <KpiSparkCard
          label="Critical"
          value={effectiveSummary.critical}
          delta={effectiveSummary.critical > 0 ? 'Needs Attention' : 'Nominal'}
          deltaTone={effectiveSummary.critical > 0 ? 'crit' : 'ok'}
        />
        <KpiSparkCard
          label="Acknowledged"
          value={effectiveSummary.acknowledged}
          deltaTone={effectiveSummary.acknowledged > 0 ? 'warn' : 'neutral'}
        />
        <KpiSparkCard
          label="Resolved (24h)"
          value={effectiveSummary.resolved_24h}
          subtitle={resolvedSubtitle}
          deltaTone="ok"
        />
      </div>

      {showNoiseBanner && (
        <div role="status" {...stylex.props(incidentsStyles.noiseBanner)}>
          <span>
            {effectiveSummary.alerts_grouped_total} alerts grouped into{' '}
            {effectiveSummary.problems_total} problems (
            {effectiveSummary.noise_reduction_pct}% fewer notifications)
          </span>
        </div>
      )}

      <Card>
        <div {...stylex.props(incidentsStyles.toolbar)}>
          <div {...stylex.props(incidentsStyles.toolbarRow)}>
            <div {...stylex.props(incidentsStyles.titleGroup)}>
              <StatusPill
                tone={dataMode === 'demo' ? 'info' : 'ok'}
                label={dataMode === 'demo' ? 'Demo Correlation' : 'Live Correlation'}
                pulse={dataMode !== 'demo'}
              />
              <Input
                aria-label="Search problems"
                placeholder="Search problems, hosts, or owners..."
                value={searchQuery}
                onChange={(e) => dispatch(setSearchQuery(e.target.value))}
                {...stylex.props(incidentsStyles.filterInput)}
              />
              <Input
                aria-label="Filter by owner"
                placeholder="Owner..."
                value={ownerFilter}
                onChange={(e) => dispatch(setOwnerFilter(e.target.value))}
                {...stylex.props(incidentsStyles.filterInput)}
              />
            </div>

            <div {...stylex.props(incidentsStyles.filterRow)}>
              <div
                role="group"
                aria-label="Problem status filter"
                {...stylex.props(incidentsStyles.filterRow)}
              >
                {STATUS_FILTERS.map((f) => (
                  <Button
                    key={f}
                    type="button"
                    variant={statusFilter === f ? 'primary' : 'secondary'}
                    aria-pressed={statusFilter === f}
                    onClick={() => dispatch(setStatusFilter(f))}
                  >
                    {f === 'all' ? 'All statuses' : STATUS_LABELS[f]}
                  </Button>
                ))}
              </div>
              <div
                role="group"
                aria-label="Problem severity filter"
                {...stylex.props(incidentsStyles.filterRow)}
              >
                {SEVERITY_FILTERS.map((sev) => (
                  <Button
                    key={sev}
                    type="button"
                    variant={severityFilter === sev ? 'primary' : 'secondary'}
                    aria-pressed={severityFilter === sev}
                    onClick={() => dispatch(setSeverityFilter(sev))}
                  >
                    {sev === 'all' ? 'All severities' : sev}
                  </Button>
                ))}
              </div>
            </div>
          </div>

          <div {...stylex.props(incidentsStyles.savedViewsRow)}>
            <span {...stylex.props(incidentsStyles.savedViewsLabel)}>Saved views:</span>
            {mergedSavedViews.map((entry) => (
              <div key={entry.id} {...stylex.props(incidentsStyles.savedViewChip)}>
                <Button
                  type="button"
                  variant={activeViewId === entry.id || activeViewId === entry.legacyId ? 'primary' : 'secondary'}
                  onClick={() => {
                    if (entry.unified) {
                      handleApplyUnifiedView(entry.unified);
                    } else if (entry.legacyId) {
                      dispatch(applySavedView(entry.legacyId));
                    }
                  }}
                >
                  {entry.name}
                </Button>
                {entry.unified ? (
                  <>
                    <Button
                      type="button"
                      variant={entry.unified.pinned_nav ? 'primary' : 'secondary'}
                      aria-pressed={entry.unified.pinned_nav}
                      aria-label={
                        entry.unified.pinned_nav
                          ? t('savedViews.unpinFromSidebar')
                          : t('savedViews.pinToSidebar')
                      }
                      onClick={() => {
                        if (!entry.unified) return;
                        void dispatch(
                          togglePinSavedView({
                            id: entry.unified.id,
                            target: 'nav',
                            value: !entry.unified.pinned_nav,
                          }),
                        );
                      }}
                    >
                      {entry.unified.pinned_nav ? '★Nav' : '☆Nav'}
                    </Button>
                    <Button
                      type="button"
                      variant={entry.unified.pinned_home ? 'primary' : 'secondary'}
                      aria-pressed={entry.unified.pinned_home}
                      aria-label={
                        entry.unified.pinned_home
                          ? t('savedViews.unpinFromHome')
                          : t('savedViews.pinToHome')
                      }
                      onClick={() => {
                        if (!entry.unified) return;
                        void dispatch(
                          togglePinSavedView({
                            id: entry.unified.id,
                            target: 'home',
                            value: !entry.unified.pinned_home,
                          }),
                        );
                      }}
                    >
                      {entry.unified.pinned_home ? '★Home' : '☆Home'}
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  aria-label={`Delete view ${entry.name}`}
                  onClick={() => {
                    if (entry.unified) {
                      void dispatch(removeSavedView(entry.unified.id));
                    }
                    if (entry.legacyId) {
                      dispatch(deleteProblemView({ id: entry.legacyId, tenantId: activeTenantId }));
                    }
                  }}
                >
                  ×
                </Button>
              </div>
            ))}
            <Input
              aria-label="New view name"
              placeholder="Save current view..."
              value={newViewName}
              onChange={(e) => setNewViewName(e.target.value)}
            />
            <Button
              type="button"
              variant="secondary"
              disabled={!newViewName.trim()}
              onClick={handleSaveView}
            >
              Save view
            </Button>
          </div>
        </div>
      </Card>

      {selectedIds.length > 0 && (
        <div role="region" aria-label="Bulk problem actions" {...stylex.props(incidentsStyles.bulkBar)}>
          <span {...stylex.props(incidentsStyles.bulkCount)}>
            {selectedIds.length} selected
          </span>
          <div {...stylex.props(incidentsStyles.actions)}>
            <Button
              type="button"
              variant="primary"
              disabled={bulkBusy}
              onClick={() => void handleBulkAcknowledge()}
            >
              Acknowledge selected ({selectedIds.length})
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => dispatch(setSelectedIncidents([]))}
            >
              Clear selection
            </Button>
          </div>
        </div>
      )}

      {error && (
        <ErrorPanel
          error={error}
          onRetry={() => void loadIncidents()}
          context="Problems"
        />
      )}

      {loading ? (
        <CardListSkeleton cards={3} label="Loading problems" />
      ) : incidents.length === 0 ? (
        <Card>
          <EmptyState
            icon="incidents"
            title="No problems right now. Everything monitored looks healthy."
            description={t('emptyStates.problems.description')}
            primaryAction={
              canSimulate ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={simulateBusy}
                  onClick={() => void handleSimulateProblem()}
                >
                  Simulate a problem
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    window.location.hash = '#/alert-rules';
                  }}
                >
                  View Alert Rules
                </Button>
              )
            }
            secondaryAction={
              <Button type="button" onClick={() => dispatch(openHelpDrawer('problems'))}>
                {t('emptyStates.problems.secondaryAction')}
              </Button>
            }
            sampleAction={
              dataMode !== 'demo' ? (
                <Button type="button" onClick={() => dispatch(setDataMode('demo'))}>
                  {t('emptyStates.problems.sampleAction')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon="search"
            title="No problems match your current filters"
            description="Adjust or clear your status, severity, owner, or search filters to view active problems."
            primaryAction={
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  dispatch(setStatusFilter('all'));
                  dispatch(setSeverityFilter('all'));
                  dispatch(setOwnerFilter(''));
                  dispatch(setSearchQuery(''));
                }}
              >
                Clear filters
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <div {...stylex.props(incidentsStyles.desktopTableWrap)}>
            <DataTable
              label="Problems"
              columns={columns}
              data={filtered}
              getRowId={(row) => row.id}
              enableRowSelection
              rowSelection={rowSelection}
              onRowSelectionChange={handleRowSelectionChange}
              onRowActivate={(row) => {
                window.location.hash = `#/problems/${encodeURIComponent(row.id)}`;
              }}
            />
          </div>
          <div data-testid="mobile-oncall-list" {...stylex.props(incidentsStyles.mobileOnCallList)}>
            {filtered.map((inc) => (
              <article key={inc.id} {...stylex.props(incidentsStyles.mobileOnCallCard)}>
                <div {...stylex.props(incidentsStyles.mobileOnCallCardHeader)}>
                  <StatusPill
                    tone={inc.status === 'open' ? 'crit' : inc.status === 'acknowledged' ? 'warn' : 'ok'}
                    label={inc.severity}
                  />
                  <span {...stylex.props(incidentsStyles.mobileOnCallMeta)}>
                    {inc.status}
                  </span>
                </div>
                <a
                  href={`#/incidents/${encodeURIComponent(inc.id)}`}
                  {...stylex.props(incidentsStyles.mobileOnCallTitle)}
                >
                  {inc.title}
                </a>
                <div {...stylex.props(incidentsStyles.mobileOnCallMeta)}>
                  <span>{inc.owner ?? 'Unassigned'}</span>
                  <span>•</span>
                  <span>{inc.alerts_grouped} alerts</span>
                </div>
                <Button
                  variant="secondary"
                  disabled={inc.status !== 'open'}
                  onClick={() => dispatch(patchIncident({ ...inc, status: 'acknowledged' }))}
                  style={{ minHeight: '44px', width: '100%' }}
                >
                  Acknowledge
                </Button>
              </article>
            ))}
          </div>
        </>
      )}

      {drawerIncident && (
        <AiEvidenceDrawer
          incident={drawerIncident}
          token={token}
          onClose={() => setDrawerIncident(null)}
        />
      )}
    </div>
  );
}
