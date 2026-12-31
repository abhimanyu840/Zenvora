import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  PageHeader,
  Select,
  TechnicalDetails,
  ViewSkeleton,
} from '@zenvora/design-system';
import {
  openHelpDrawer,
  resolveTheme,
  serializeApiError,
  useAppDispatch,
  formatDateTime,
  useAppSelector,
  useI18n,
} from '@zenvora/shell';
import {
  createDashboard,
  createKioskToken,
  deleteDashboard,
  DEMO_DASHBOARDS,
  DEMO_LIVE_DATA,
  DEMO_TEAMS,
  DEMO_TEMPLATES,
  duplicateDashboard,
  fetchDashboardLiveData,
  fetchDashboardTeams,
  getDashboard,
  instantiateTemplate,
  listDashboards,
  listDashboardVersions,
  listKioskTokens,
  listTemplates,
  MAX_WIDGETS_PER_DASHBOARD,
  restoreDashboardVersion,
  revokeKioskToken,
  updateDashboard,
  type CreateDashboardPayload,
  type DashboardLiveData,
  type DashboardRecord,
  type DashboardTimeRange,
  type DashboardVariables,
  type DashboardVisibility,
  type DashboardWidget,
  type KioskTokenCreated,
  type KioskTokenSummary,
} from './dashboardsApi';
import {
  removeDashboardFromState,
  setActiveDashboard,
  setDashboardsError,
  setDashboardsList,
  setDashboardsLoading,
  setDashboardTeams,
  setDashboardVersions,
  setTemplatesList,
  upsertDashboard,
} from './dashboardsSlice';
import { DashboardGridCanvas } from './DashboardGridCanvas';
import {
  CreateDashboardModal,
  ExportZnvModal,
  ImportZnvModal,
  KioskTokensModal,
  ShareDashboardModal,
  VersionHistoryDrawer,
  WidgetEditorModal,
} from './DashboardModals';
import { KioskDashboardView } from './KioskDashboardView';
import { dashboardsStyles } from './dashboards.stylex';

const EMPTY_LIVE_DATA: DashboardLiveData = {
  hosts: [],
  incidents: [],
  overview: {
    active_hosts: null,
    online_hosts: null,
    open_incidents: null,
    firing_rules: null,
    metrics_per_sec: null,
  },
  seriesByMetric: {},
  fetchedAt: null,
};

function visibilityLabel(vis: DashboardVisibility): string {
  if (vis === 'workspace') {
    return 'Workspace';
  }
  if (vis === 'team') {
    return 'Team';
  }
  return 'Private';
}

function visibilityTone(vis: DashboardVisibility): 'ok' | 'warn' | 'neutral' {
  if (vis === 'workspace') {
    return 'ok';
  }
  if (vis === 'team') {
    return 'warn';
  }
  return 'neutral';
}

function formatUpdatedAt(iso: string | null | undefined): string {
  if (!iso) {
    return 'Unknown';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  return formatDateTime(ms);
}

function DashboardsReportsTabs({ active }: { active: 'dashboards' | 'reports' }) {
  const navigate = useNavigate();
  const { t } = useI18n();

  return (
    <div
      role="tablist"
      aria-label={t('nav.dashboardsAndReports')}
      {...stylex.props(dashboardsStyles.toolbarGroup)}
    >
      <Button
        type="button"
        role="tab"
        aria-selected={active === 'dashboards'}
        variant={active === 'dashboards' ? 'primary' : 'secondary'}
        onClick={() => navigate('/dashboards')}
      >
        {t('nav.dashboards')}
      </Button>
      <Button
        type="button"
        role="tab"
        aria-selected={active === 'reports'}
        variant={active === 'reports' ? 'primary' : 'secondary'}
        onClick={() => navigate('/reports')}
      >
        {t('nav.reports')}
      </Button>
    </div>
  );
}

/**
 * [HUMAN REVIEW] Dashboards directory + interactive custom dashboard builder/viewer
 * (U13-01, U13-02, U13-03, U13-06, U13-07).
 * Gates all create/edit/delete/share/kiosk actions behind operator/admin role (T-34-17).
 */
export function DashboardsView() {
  const { dashboardId } = useParams<{ dashboardId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { t } = useI18n();

  // Delegate immediately to chrome-free KioskDashboardView when kiosk=1 is active.
  if (dashboardId && searchParams.get('kiosk') === '1') {
    return <KioskDashboardView />;
  }

  const token = useAppSelector((s) => s.auth.token);
  const role = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const dashboardsState = useAppSelector((s) => s.dashboards);
  const dashboards = dashboardsState?.dashboards ?? [];
  const templates = dashboardsState?.templates ?? [];
  const teams = dashboardsState?.teams ?? [];
  const activeDashboard = dashboardsState?.activeDashboard ?? null;
  const versions = dashboardsState?.versions ?? [];
  const loading = dashboardsState?.loading ?? false;
  const error = dashboardsState?.error ?? null;
  const lastFetchedAt = dashboardsState?.lastFetchedAt ?? null;

  const canWrite = role === 'operator' || role === 'admin';
  const canEditActive = canWrite && activeDashboard?.can_edit !== false;

  // Directory filters
  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | DashboardVisibility>('all');
  const [partialNotice, setPartialNotice] = useState<string | null>(null);

  // Create & import modals
  const [createOpen, setCreateOpen] = useState(false);
  const [createTemplateKey, setCreateTemplateKey] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [importZnvOpen, setImportZnvOpen] = useState(false);
  const [exportZnvOpen, setExportZnvOpen] = useState(false);

  // Detail / editor state
  const [editMode, setEditMode] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [draftWidgets, setDraftWidgets] = useState<DashboardWidget[]>([]);
  const [activeTimeRange, setActiveTimeRange] = useState<DashboardTimeRange>('1h');
  const [activeVariables, setActiveVariables] = useState<DashboardVariables>({
    host: 'all',
    group: 'all',
  });
  const [liveData, setLiveData] = useState<DashboardLiveData>(EMPTY_LIVE_DATA);
  const [savingLayout, setSavingLayout] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [visibleWidgetIds, setVisibleWidgetIds] = useState<string[] | null>(null);
  const telemetryAbortRef = useRef<AbortController | null>(null);

  // Widget editor modal
  const [widgetModalOpen, setWidgetModalOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<DashboardWidget | null>(null);

  // Share modal
  const [shareOpen, setShareOpen] = useState(false);
  const [shareSaving, setShareSaving] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  // Version history drawer
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);

  // Kiosk tokens modal
  const [kioskModalOpen, setKioskModalOpen] = useState(false);
  const [kioskTokens, setKioskTokens] = useState<KioskTokenSummary[]>([]);
  const [kioskLoading, setKioskLoading] = useState(false);
  const [kioskMinting, setKioskMinting] = useState(false);
  const [kioskRevokingId, setKioskRevokingId] = useState<string | null>(null);
  const [kioskError, setKioskError] = useState<string | null>(null);

  // Load directory + templates + teams
  const loadDirectory = useCallback(async () => {
    dispatch(setDashboardsLoading(true));
    dispatch(setDashboardsError(null));
    setPartialNotice(null);

    if (dataMode === 'demo') {
      dispatch(setTemplatesList(DEMO_TEMPLATES));
      dispatch(setDashboardTeams(DEMO_TEAMS));
      if (dashboards.length === 0) {
        dispatch(setDashboardsList(DEMO_DASHBOARDS));
      } else {
        dispatch(setDashboardsList(dashboards));
      }
      dispatch(setDashboardsLoading(false));
      return;
    }

    try {
      const [dashRes, tplRes, teamRes] = await Promise.allSettled([
        listDashboards(token),
        listTemplates(token),
        fetchDashboardTeams(token),
      ]);

      const notices: string[] = [];
      if (dashRes.status === 'fulfilled') {
        dispatch(setDashboardsList(dashRes.value));
      } else {
        dispatch(setDashboardsError(serializeApiError(dashRes.reason)));
      }

      if (tplRes.status === 'fulfilled' && tplRes.value.length > 0) {
        dispatch(setTemplatesList(tplRes.value));
      } else {
        dispatch(setTemplatesList(DEMO_TEMPLATES));
        if (tplRes.status === 'rejected') {
          notices.push('Template catalog fell back to built-in definitions.');
        }
      }

      if (teamRes.status === 'fulfilled') {
        dispatch(setDashboardTeams(teamRes.value));
      } else {
        notices.push('Team directory could not be loaded.');
      }

      if (notices.length > 0) {
        setPartialNotice(notices.join(' '));
      }
    } finally {
      dispatch(setDashboardsLoading(false));
    }
  }, [dataMode, dispatch, token]);

  // Load single dashboard detail
  const loadDetail = useCallback(
    async (id: string) => {
      dispatch(setDashboardsLoading(true));
      dispatch(setDashboardsError(null));
      setActionBanner(null);

      if (dataMode === 'demo') {
        dispatch(setTemplatesList(DEMO_TEMPLATES));
        dispatch(setDashboardTeams(DEMO_TEAMS));
        const existing =
          dashboards.find((d) => d.id === id) ??
          DEMO_DASHBOARDS.find((d) => d.id === id) ??
          null;
        if (!existing) {
          dispatch(
            setDashboardsError({
              status: 404,
              message: 'Dashboard not found in demo workspace.',
              causeClass: 'not_found',
            }),
          );
          dispatch(setActiveDashboard(null));
        } else {
          dispatch(setActiveDashboard(existing));
          setDraftWidgets(existing.widgets);
          setActiveTimeRange(existing.time_range);
          setActiveVariables(existing.variables);
          setLiveData({ ...DEMO_LIVE_DATA, fetchedAt: new Date().toISOString() });
        }
        dispatch(setDashboardsLoading(false));
        return;
      }

      try {
        const [record, teamList] = await Promise.all([
          getDashboard(token, id),
          fetchDashboardTeams(token).catch(() => [] as typeof teams),
        ]);
        dispatch(setActiveDashboard(record));
        dispatch(upsertDashboard(record));
        dispatch(setDashboardTeams(teamList));
        setDraftWidgets(record.widgets);
        setActiveTimeRange(record.time_range);
        setActiveVariables(record.variables);
        setEditMode(false);
      } catch (err) {
        dispatch(setDashboardsError(serializeApiError(err)));
        dispatch(setActiveDashboard(null));
      } finally {
        dispatch(setDashboardsLoading(false));
      }
    },
    [dataMode, dashboards, dispatch, token],
  );

  // Load live telemetry for detail view
  const metricNamesKey = useMemo(() => {
    const names = draftWidgets
      .map((w) => w.config.metricName)
      .filter((m): m is string => typeof m === 'string' && m.trim().length > 0);
    return Array.from(new Set(names.length > 0 ? names : ['system.cpu.utilization'])).join(',');
  }, [draftWidgets]);

  const handleVisibleWidgetsChange = useCallback((ids: string[]) => {
    setVisibleWidgetIds((prev) => {
      if (prev && prev.length === ids.length && prev.every((v, i) => v === ids[i])) {
        return prev;
      }
      return ids;
    });
  }, []);

  const visibleWidgetsKey = useMemo(
    () => (visibleWidgetIds === null ? '__all__' : [...visibleWidgetIds].sort().join(',')),
    [visibleWidgetIds],
  );

  const loadTelemetry = useCallback(async () => {
    if (!dashboardId) {
      return;
    }
    if (telemetryAbortRef.current) {
      telemetryAbortRef.current.abort();
      telemetryAbortRef.current = null;
    }
    if (dataMode === 'demo') {
      setLiveData({ ...DEMO_LIVE_DATA, fetchedAt: new Date().toISOString() });
      return;
    }
    const controller = new AbortController();
    telemetryAbortRef.current = controller;
    const metricNames = metricNamesKey.split(',').filter(Boolean);
    const visibleSet = visibleWidgetIds ? new Set(visibleWidgetIds) : null;
    const widgetsToQuery =
      visibleSet && visibleSet.size > 0
        ? draftWidgets.filter((w) => visibleSet.has(w.id))
        : draftWidgets;

    try {
      const data = await fetchDashboardLiveData(token, activeTimeRange, activeVariables, metricNames, {
        signal: controller.signal,
        widgets: widgetsToQuery,
      });
      if (!controller.signal.aborted && telemetryAbortRef.current === controller) {
        setLiveData(data);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      // Keep previous liveData intact on unexpected errors.
    } finally {
      if (telemetryAbortRef.current === controller) {
        telemetryAbortRef.current = null;
      }
    }
  }, [dashboardId, dataMode, token, activeTimeRange, activeVariables, metricNamesKey, draftWidgets, visibleWidgetIds]);

  useEffect(() => {
    if (dashboardId) {
      void loadDetail(dashboardId);
    } else {
      dispatch(setActiveDashboard(null));
      setEditMode(false);
      void loadDirectory();
    }
  }, [dashboardId, dataMode, token]);

  useEffect(() => {
    if (dashboardId && activeDashboard) {
      void loadTelemetry();
    }
    return () => {
      if (telemetryAbortRef.current) {
        telemetryAbortRef.current.abort();
        telemetryAbortRef.current = null;
      }
    };
  }, [dashboardId, activeDashboard?.id, activeTimeRange, activeVariables.host, activeVariables.group, metricNamesKey, visibleWidgetsKey, loadTelemetry]);

  useEffect(() => {
    if (!moreMenuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  const isDirty = useMemo(() => {
    if (!editMode || !activeDashboard) {
      return false;
    }
    return JSON.stringify(draftWidgets) !== JSON.stringify(activeDashboard.widgets);
  }, [editMode, activeDashboard, draftWidgets]);

  // Derived variable options for detail view
  const hostOptions = useMemo(() => {
    const opts = [{ value: 'all', label: 'All hosts' }];
    const seen = new Set<string>();
    for (const h of liveData.hosts) {
      if (!seen.has(h.host_id)) {
        seen.add(h.host_id);
        opts.push({ value: h.host_id, label: h.hostname });
      }
    }
    return opts;
  }, [liveData.hosts]);

  const groupOptions = useMemo(() => {
    const opts = [{ value: 'all', label: 'All groups' }];
    const seen = new Set<string>();
    for (const h of liveData.hosts) {
      if (h.group && !seen.has(h.group)) {
        seen.add(h.group);
        opts.push({ value: h.group, label: h.group });
      }
    }
    return opts;
  }, [liveData.hosts]);

  const visibleTemplates = (templates.length > 0 ? templates : DEMO_TEMPLATES).filter(
    (tpl) =>
      tpl.key !== 'telegraf-host-overview' &&
      tpl.key !== 'zenvora.builtin.telegraf-host-overview' &&
      !tpl.requires?.sources?.includes('influx-telegraf'),
  );

  const filteredDashboards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dashboards.filter((d) => {
      if (visibilityFilter !== 'all' && d.visibility !== visibilityFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        d.name.toLowerCase().includes(q) ||
        d.description.toLowerCase().includes(q)
      );
    });
  }, [dashboards, searchQuery, visibilityFilter]);

  // Handlers
  const openCreateModal = (templateKey: string | null) => {
    setCreateTemplateKey(templateKey);
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleCreateDashboard = async (payload: CreateDashboardPayload) => {
    setCreateSubmitting(true);
    setCreateError(null);
    try {
      if (dataMode === 'demo') {
        const now = new Date().toISOString();
        const created: DashboardRecord = {
          id: `demo-dash-${Date.now().toString(36)}`,
          name: payload.name,
          description: payload.description ?? '',
          visibility: payload.visibility ?? 'private',
          team_id: payload.team_id ?? null,
          owner_label: 'Demo Operator',
          time_range: payload.time_range ?? '1h',
          variables: payload.variables ?? { host: 'all', group: 'all' },
          widgets: payload.widgets ?? [],
          current_version: 1,
          template_key: payload.template_key ?? null,
          can_edit: true,
          created_at: now,
          updated_at: now,
        };
        dispatch(upsertDashboard(created));
        setCreateOpen(false);
        navigate(`/dashboards/${encodeURIComponent(created.id)}`);
        return;
      }

      const created = payload.template_key
        ? (await instantiateTemplate(token, payload.template_key)).dashboard
        : await createDashboard(token, payload);
      dispatch(upsertDashboard(created));
      setCreateOpen(false);
      if (created.id) {
        navigate(`/dashboards/${encodeURIComponent(created.id)}`);
      }
    } catch (err) {
      setCreateError(serializeApiError(err).message);
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleDuplicate = async (record: DashboardRecord) => {
    if (!canWrite) {
      return;
    }
    try {
      if (dataMode === 'demo') {
        const now = new Date().toISOString();
        const copy: DashboardRecord = {
          ...record,
          id: `demo-dash-${Date.now().toString(36)}`,
          name: `${record.name} (Copy)`,
          visibility: 'private',
          team_id: null,
          current_version: 1,
          created_at: now,
          updated_at: now,
        };
        dispatch(upsertDashboard(copy));
        setActionBanner(`Duplicated "${record.name}".`);
        return;
      }
      const copy = await duplicateDashboard(token, record.id, {
        name: `${record.name} (Copy)`,
      });
      dispatch(upsertDashboard(copy));
      setActionBanner(`Duplicated "${record.name}".`);
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    }
  };

  const handleDelete = async (record: DashboardRecord) => {
    if (!canWrite) {
      return;
    }
    try {
      if (dataMode !== 'demo') {
        await deleteDashboard(token, record.id);
      }
      dispatch(removeDashboardFromState(record.id));
      if (dashboardId === record.id) {
        navigate('/dashboards');
      }
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    }
  };

  const handleSaveLayout = async () => {
    if (!activeDashboard || !canEditActive) {
      return;
    }
    setSavingLayout(true);
    setActionBanner(null);
    try {
      if (dataMode === 'demo') {
        const updated: DashboardRecord = {
          ...activeDashboard,
          widgets: draftWidgets,
          time_range: activeTimeRange,
          variables: activeVariables,
          current_version: activeDashboard.current_version + 1,
          updated_at: new Date().toISOString(),
        };
        dispatch(upsertDashboard(updated));
        dispatch(setActiveDashboard(updated));
        setEditMode(false);
        setActionBanner(`Saved layout (v${updated.current_version}).`);
        return;
      }

      const updated = await updateDashboard(token, activeDashboard.id, {
        name: activeDashboard.name,
        widgets: draftWidgets,
        time_range: activeTimeRange,
        variables: activeVariables,
        change_summary: 'Updated dashboard layout and widgets',
      });
      dispatch(upsertDashboard(updated));
      dispatch(setActiveDashboard(updated));
      setDraftWidgets(updated.widgets);
      setEditMode(false);
      setActionBanner(`Saved changes as v${updated.current_version}.`);
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    } finally {
      setSavingLayout(false);
    }
  };

  const handleSaveWidget = (widget: DashboardWidget) => {
    setDraftWidgets((prev) => {
      const idx = prev.findIndex((w) => w.id === widget.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = widget;
        return next;
      }
      if (prev.length >= MAX_WIDGETS_PER_DASHBOARD) {
        setActionBanner(`Maximum ${MAX_WIDGETS_PER_DASHBOARD} widgets per dashboard reached.`);
        return prev;
      }
      const nextY = prev.reduce((maxY, item) => Math.max(maxY, item.y + item.h), 0);
      return [...prev, { ...widget, x: 0, y: nextY }];
    });
    setEditMode(true);
  };

  const handleRemoveWidget = (widgetId: string) => {
    setDraftWidgets((prev) => prev.filter((w) => w.id !== widgetId));
  };

  const handleDuplicateWidget = (widget: DashboardWidget) => {
    setDraftWidgets((prev) => {
      if (prev.length >= MAX_WIDGETS_PER_DASHBOARD) {
        setActionBanner(`Maximum ${MAX_WIDGETS_PER_DASHBOARD} widgets per dashboard reached.`);
        return prev;
      }
      const nextY = prev.reduce((maxY, item) => Math.max(maxY, item.y + item.h), 0);
      const copy: DashboardWidget = {
        ...widget,
        id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title: `${widget.title} (Copy)`,
        x: 0,
        y: nextY,
        config: { ...widget.config },
      };
      return [...prev, copy];
    });
    setEditMode(true);
  };

  const handleSaveShare = async (visibility: DashboardVisibility, teamId: string | null) => {
    if (!activeDashboard || !canEditActive) {
      return;
    }
    setShareSaving(true);
    setShareError(null);
    try {
      if (dataMode === 'demo') {
        const updated: DashboardRecord = {
          ...activeDashboard,
          visibility,
          team_id: teamId,
          updated_at: new Date().toISOString(),
        };
        dispatch(upsertDashboard(updated));
        dispatch(setActiveDashboard(updated));
        setShareOpen(false);
        setActionBanner(`Visibility updated to ${visibilityLabel(visibility)}.`);
        return;
      }
      const updated = await updateDashboard(token, activeDashboard.id, {
        name: activeDashboard.name,
        visibility,
        team_id: teamId,
        change_summary: `Changed visibility to ${visibility}`,
      });
      dispatch(upsertDashboard(updated));
      dispatch(setActiveDashboard(updated));
      setShareOpen(false);
      setActionBanner(`Visibility updated to ${visibilityLabel(updated.visibility)}.`);
    } catch (err) {
      setShareError(serializeApiError(err).message);
    } finally {
      setShareSaving(false);
    }
  };

  const openVersionsDrawer = async () => {
    if (!activeDashboard) {
      return;
    }
    setVersionsOpen(true);
    setVersionsLoading(true);
    try {
      if (dataMode === 'demo') {
        dispatch(
          setDashboardVersions([
            {
              version_number: activeDashboard.current_version,
              change_summary: 'Current demo snapshot',
              created_by_label: activeDashboard.owner_label ?? 'Demo Operator',
              created_at: activeDashboard.updated_at,
              time_range: activeDashboard.time_range,
              variables: activeDashboard.variables,
              widgets: activeDashboard.widgets,
            },
          ]),
        );
        return;
      }
      const list = await listDashboardVersions(token, activeDashboard.id);
      dispatch(setDashboardVersions(list));
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    } finally {
      setVersionsLoading(false);
    }
  };

  const handleRestoreVersion = async (versionNumber: number) => {
    if (!activeDashboard || !canEditActive) {
      return;
    }
    setRestoringVersion(versionNumber);
    try {
      if (dataMode !== 'demo') {
        const restored = await restoreDashboardVersion(token, activeDashboard.id, versionNumber);
        dispatch(upsertDashboard(restored));
        dispatch(setActiveDashboard(restored));
        setDraftWidgets(restored.widgets);
        setActiveTimeRange(restored.time_range);
        setActiveVariables(restored.variables);
        setActionBanner(`Restored v${versionNumber} as v${restored.current_version}.`);
      }
      setVersionsOpen(false);
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    } finally {
      setRestoringVersion(null);
    }
  };

  const openKioskModal = async () => {
    if (!activeDashboard || !canEditActive) {
      return;
    }
    setKioskModalOpen(true);
    setKioskError(null);
    setKioskLoading(true);
    try {
      if (dataMode === 'demo') {
        setKioskTokens([]);
        return;
      }
      const list = await listKioskTokens(token, activeDashboard.id);
      setKioskTokens(list);
    } catch (err) {
      setKioskError(serializeApiError(err).message);
    } finally {
      setKioskLoading(false);
    }
  };

  const handleMintKioskToken = async (
    name: string,
    ttlDays: number,
  ): Promise<KioskTokenCreated | null> => {
    if (!activeDashboard || !canEditActive) {
      return null;
    }
    setKioskMinting(true);
    setKioskError(null);
    try {
      if (dataMode === 'demo') {
        const demoToken = `hbk_demo_${Date.now().toString(36)}`;
        const created: KioskTokenCreated = {
          id: `demo-tok-${Date.now().toString(36)}`,
          dashboard_id: activeDashboard.id,
          name,
          token_prefix: demoToken.slice(0, 12),
          expires_at: new Date(Date.now() + ttlDays * 86400 * 1000).toISOString(),
          last_used_at: null,
          revoked_at: null,
          created_at: new Date().toISOString(),
          token: demoToken,
          kiosk_url: `#/dashboards/${encodeURIComponent(activeDashboard.id)}?kiosk=1`,
        };
        setKioskTokens((prev) => [created, ...prev]);
        return created;
      }
      const created = await createKioskToken(token, activeDashboard.id, {
        name,
        ttl_days: ttlDays,
      });
      setKioskTokens((prev) => [created, ...prev]);
      return created;
    } catch (err) {
      setKioskError(serializeApiError(err).message);
      return null;
    } finally {
      setKioskMinting(false);
    }
  };

  const handleRevokeKioskToken = async (tokenId: string) => {
    if (!activeDashboard || !canEditActive) {
      return;
    }
    setKioskRevokingId(tokenId);
    setKioskError(null);
    try {
      if (dataMode !== 'demo') {
        await revokeKioskToken(token, activeDashboard.id, tokenId);
      }
      setKioskTokens((prev) =>
        prev.map((tok) =>
          tok.id === tokenId ? { ...tok, revoked_at: new Date().toISOString() } : tok,
        ),
      );
    } catch (err) {
      setKioskError(serializeApiError(err).message);
    } finally {
      setKioskRevokingId(null);
    }
  };

  // -------------------------------------------------------------------------
  // Detail / Editor view (/dashboards/:dashboardId)
  // -------------------------------------------------------------------------
  if (dashboardId) {
    return (
      <div data-testid="dashboard-detail-view" {...stylex.props(dashboardsStyles.page)}>
        <PageHeader
          title={activeDashboard?.name ?? 'Dashboard'}
          description={
            activeDashboard?.description ||
            'Interactive custom dashboard with live telemetry, variables, and offline exports.'
          }
          helpLabel={t('header.helpLabel')}
          helpTo="/help/guides"
          onInContextHelpClick={() => dispatch(openHelpDrawer('dashboards'))}
          secondaryControls={
            <div {...stylex.props(dashboardsStyles.toolbarGroup)}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => navigate('/dashboards')}
              >
                ← Back to Dashboards
              </Button>
              {activeDashboard && (
                <>
                  <Badge tone={visibilityTone(activeDashboard.visibility)}>
                    {visibilityLabel(activeDashboard.visibility)}
                  </Badge>
                  <Badge tone="neutral">v{activeDashboard.current_version}</Badge>
                </>
              )}
              <FreshnessBadge
                updatedAt={liveData.fetchedAt}
                hasError={Boolean(error)}
              />
              {isDirty && (
                <Badge tone="warn">Unsaved changes</Badge>
              )}
            </div>
          }
          primaryAction={
            activeDashboard && canEditActive ? (
              editMode ? (
                <div {...stylex.props(dashboardsStyles.toolbarActions)}>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setEditingWidget(null);
                      setWidgetModalOpen(true);
                    }}
                  >
                    + Add widget
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setDraftWidgets(activeDashboard.widgets);
                      setEditMode(false);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={savingLayout}
                    onClick={() => void handleSaveLayout()}
                  >
                    {savingLayout ? 'Saving…' : 'Save changes'}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setEditMode(true);
                  }}
                >
                  Edit
                </Button>
              )
            ) : undefined
          }
        />

        {loading && !activeDashboard ? (
          <ViewSkeleton />
        ) : error && !activeDashboard ? (
          <ErrorPanel
            error={error}
            context={`dashboard:${dashboardId}`}
            onRetry={() => void loadDetail(dashboardId)}
          />
        ) : activeDashboard ? (
          <>
            {error && (
              <ErrorPanel
                error={error}
                context={`dashboard:${dashboardId}`}
                onRetry={() => void loadDetail(dashboardId)}
              />
            )}

            {actionBanner && (
              <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
                {actionBanner}
              </div>
            )}

            {liveData.rateHint && (
              <div
                role="note"
                data-testid="dashboard-rate-window-hint"
                {...stylex.props(dashboardsStyles.exportBanner)}
              >
                {liveData.rateHint}
              </div>
            )}

            {liveData.partialErrors && liveData.partialErrors.length > 0 && (
              <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
                Partial live telemetry: {liveData.partialErrors.join(' · ')}
              </div>
            )}

            <div {...stylex.props(dashboardsStyles.toolbar)}>
              <div {...stylex.props(dashboardsStyles.variableBar)}>
                <div {...stylex.props(dashboardsStyles.variableField)}>
                  <span {...stylex.props(dashboardsStyles.variableLabel)}>Time range</span>
                  <Select
                    aria-label="Time range"
                    value={activeTimeRange}
                    onValueChange={(v) => setActiveTimeRange(v as DashboardTimeRange)}
                    options={[
                      { value: '15m', label: 'Last 15 minutes' },
                      { value: '1h', label: 'Last 1 hour' },
                      { value: '6h', label: 'Last 6 hours' },
                      { value: '24h', label: 'Last 24 hours' },
                      { value: '7d', label: 'Last 7 days' },
                    ]}
                  />
                </div>

                <div {...stylex.props(dashboardsStyles.variableField)}>
                  <span {...stylex.props(dashboardsStyles.variableLabel)}>Host variable</span>
                  <Select
                    aria-label="Host variable"
                    value={activeVariables.host ?? 'all'}
                    onValueChange={(v) =>
                      setActiveVariables((prev) => ({ ...prev, host: v }))
                    }
                    options={hostOptions}
                  />
                </div>

                <div {...stylex.props(dashboardsStyles.variableField)}>
                  <span {...stylex.props(dashboardsStyles.variableLabel)}>Group variable</span>
                  <Select
                    aria-label="Group variable"
                    value={activeVariables.group ?? 'all'}
                    onValueChange={(v) =>
                      setActiveVariables((prev) => ({ ...prev, group: v }))
                    }
                    options={groupOptions}
                  />
                </div>
              </div>

              <div {...stylex.props(dashboardsStyles.toolbarActions)}>
                <Button type="button" variant="secondary" onClick={() => void loadTelemetry()}>
                  Refresh
                </Button>
                <div ref={moreMenuRef} {...stylex.props(dashboardsStyles.menuAnchor)}>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-haspopup="menu"
                    aria-expanded={moreMenuOpen}
                    onClick={() => setMoreMenuOpen((prev) => !prev)}
                  >
                    More ⋯
                  </Button>
                  {moreMenuOpen && (
                    <div
                      role="menu"
                      aria-label="More dashboard actions"
                      {...stylex.props(dashboardsStyles.menuPanel)}
                    >
                      {canWrite && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            void handleDuplicate(activeDashboard);
                          }}
                          {...stylex.props(dashboardsStyles.menuItem)}
                        >
                          Duplicate
                        </button>
                      )}
                      {canEditActive && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setShareError(null);
                            setShareOpen(true);
                          }}
                          {...stylex.props(dashboardsStyles.menuItem)}
                        >
                          Share
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setExportZnvOpen(true);
                        }}
                        {...stylex.props(dashboardsStyles.menuItem)}
                      >
                        {t('dashboards.export.znv')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void openVersionsDrawer();
                        }}
                        {...stylex.props(dashboardsStyles.menuItem)}
                      >
                        Version history
                      </button>
                      {canEditActive && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            void openKioskModal();
                          }}
                          {...stylex.props(dashboardsStyles.menuItem)}
                        >
                          Kiosk / NOC link
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          if (dataMode === 'demo') {
                            navigate(`/dashboards/${encodeURIComponent(activeDashboard.id)}?kiosk=1`);
                          } else if (canEditActive) {
                            void openKioskModal();
                          }
                        }}
                        {...stylex.props(dashboardsStyles.menuItem)}
                      >
                        Open fullscreen preview
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <DashboardGridCanvas
              widgets={draftWidgets}
              liveData={liveData}
              variables={activeVariables}
              theme={resolvedTheme}
              timeRange={activeTimeRange}
              editMode={editMode && canEditActive}
              kioskMode={false}
              demoData={dataMode === 'demo'}
              dashboardGroupId={`zenvora-dashboard-${activeDashboard.id}`}
              onChangeWidgets={setDraftWidgets}
              onEditWidget={(w) => {
                setEditingWidget(w);
                setWidgetModalOpen(true);
              }}
              onDuplicateWidget={handleDuplicateWidget}
              onRemoveWidget={handleRemoveWidget}
              onVisibleWidgetsChange={handleVisibleWidgetsChange}
            />

            <WidgetEditorModal
              open={widgetModalOpen}
              onClose={() => setWidgetModalOpen(false)}
              initialWidget={editingWidget}
              onSave={handleSaveWidget}
              token={token}
              demoMode={dataMode === 'demo'}
              availableTargets={liveData.hosts.map((h) => ({
                host_id: h.host_id,
                hostname: h.hostname,
                host_type: h.host_type,
                group: h.group,
                tags: {},
              }))}
            />

            <ShareDashboardModal
              open={shareOpen}
              onClose={() => setShareOpen(false)}
              dashboard={activeDashboard}
              teams={teams}
              saving={shareSaving}
              error={shareError}
              onSave={handleSaveShare}
            />

            <VersionHistoryDrawer
              open={versionsOpen}
              onClose={() => setVersionsOpen(false)}
              versions={versions}
              currentVersion={activeDashboard.current_version}
              loading={versionsLoading}
              restoringVersion={restoringVersion}
              canEdit={canEditActive}
              onRestore={handleRestoreVersion}
            />

            <KioskTokensModal
              open={kioskModalOpen}
              onClose={() => setKioskModalOpen(false)}
              dashboardId={activeDashboard.id}
              dashboardName={activeDashboard.name}
              tokensList={kioskTokens}
              loading={kioskLoading}
              minting={kioskMinting}
              revokingId={kioskRevokingId}
              error={kioskError}
              onMintToken={handleMintKioskToken}
              onRevokeToken={handleRevokeKioskToken}
            />

            <ExportZnvModal
              open={exportZnvOpen}
              onClose={() => setExportZnvOpen(false)}
              dashboardId={activeDashboard.id}
              dashboardName={activeDashboard.name}
              token={token}
              onExported={(filename) =>
                setActionBanner(t('dashboards.export.znvExported', { filename }))
              }
            />
          </>
        ) : (
          <EmptyState
            title="Dashboard unavailable"
            description="This dashboard could not be loaded or may have been removed."
            primaryAction={
              <Button type="button" variant="primary" onClick={() => navigate('/dashboards')}>
                Return to dashboards
              </Button>
            }
          />
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Directory view (/dashboards)
  // -------------------------------------------------------------------------
  return (
    <div data-testid="dashboards-directory-view" {...stylex.props(dashboardsStyles.page)}>
      <PageHeader
        title={t('pages.dashboards.title')}
        description={t('pages.dashboards.description')}
        helpLabel={t('header.helpLabel')}
        helpTo="/help/guides"
        onInContextHelpClick={() => dispatch(openHelpDrawer('dashboards'))}
        secondaryControls={<DashboardsReportsTabs active="dashboards" />}
        primaryAction={
          canWrite ? (
            <div {...stylex.props(dashboardsStyles.toolbarActions)}>
              <Button
                type="button"
                variant="secondary"
                data-testid="import-znv-open-button"
                onClick={() => setImportZnvOpen(true)}
              >
                {t('dashboards.import.button')}
              </Button>
              <Button type="button" variant="primary" onClick={() => openCreateModal(null)}>
                New dashboard
              </Button>
            </div>
          ) : undefined
        }
      />

      {error && (
        <ErrorPanel error={error} context="dashboards:list" onRetry={() => void loadDirectory()} />
      )}

      {partialNotice && (
        <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
          {partialNotice}
        </div>
      )}

      {actionBanner && (
        <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
          {actionBanner}
        </div>
      )}

      <section aria-label="Built-in dashboard templates" {...stylex.props(dashboardsStyles.stack)}>
        <div {...stylex.props(dashboardsStyles.sectionHeader)}>
          <div>
            <h2 {...stylex.props(dashboardsStyles.sectionTitle)}>Built-in templates</h2>
            <p {...stylex.props(dashboardsStyles.mutedText)}>
              Start quickly with 4 curated observability layouts designed for live telemetry.
            </p>
          </div>
          <FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />
        </div>

        <div {...stylex.props(dashboardsStyles.templateGrid)}>
          {visibleTemplates.map((tpl) => (
            <article
              key={tpl.key}
              data-testid={`dashboard-template-${tpl.key}`}
              {...stylex.props(dashboardsStyles.templateCard)}
            >
              <div {...stylex.props(dashboardsStyles.stack)}>
                <div {...stylex.props(dashboardsStyles.templateMeta)}>
                  <Badge tone="neutral">{tpl.category}</Badge>
                  <span>{tpl.widgets.length} widgets</span>
                </div>
                <h3 {...stylex.props(dashboardsStyles.templateTitle)}>{tpl.name}</h3>
                <p {...stylex.props(dashboardsStyles.mutedText)}>{tpl.description}</p>
              </div>
              {canWrite && (
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => openCreateModal(tpl.key)}
                  >
                    Use template
                  </Button>
                </div>
              )}
            </article>
          ))}
        </div>
      </section>

      <section aria-label="Workspace dashboards" {...stylex.props(dashboardsStyles.stack)}>
        <div {...stylex.props(dashboardsStyles.toolbar)}>
          <div {...stylex.props(dashboardsStyles.toolbarGroup)}>
            <Input
              aria-label="Search dashboards"
              placeholder="Search dashboards by name or description…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <Select
              aria-label="Filter by visibility"
              value={visibilityFilter}
              onValueChange={(v) => setVisibilityFilter(v as 'all' | DashboardVisibility)}
              options={[
                { value: 'all', label: 'All visibility' },
                { value: 'private', label: 'Private' },
                { value: 'team', label: 'Team' },
                { value: 'workspace', label: 'Workspace' },
              ]}
            />
          </div>
          <div {...stylex.props(dashboardsStyles.toolbarActions)}>
            <Button type="button" variant="secondary" onClick={() => void loadDirectory()}>
              Refresh
            </Button>
          </div>
        </div>

        {loading && dashboards.length === 0 ? (
          <CardListSkeleton cards={3} label="Loading dashboards" />
        ) : filteredDashboards.length === 0 ? (
          <EmptyState
            title="No custom dashboards found"
            description={
              dashboards.length === 0
                ? 'Create a blank dashboard or pick one of the 4 built-in templates above.'
                : 'No dashboards match your current search or visibility filter.'
            }
            primaryAction={
              canWrite ? (
                <Button type="button" variant="primary" onClick={() => openCreateModal(null)}>
                  New dashboard
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div {...stylex.props(dashboardsStyles.dashboardGrid)}>
            {filteredDashboards.map((dash) => (
              <article
                key={dash.id}
                data-testid={`dashboard-card-${dash.id}`}
                {...stylex.props(dashboardsStyles.dashboardCard)}
              >
                <div {...stylex.props(dashboardsStyles.stack)}>
                  <div {...stylex.props(dashboardsStyles.templateMeta)}>
                    <div {...stylex.props(dashboardsStyles.toolbarGroup)}>
                      <Badge tone={visibilityTone(dash.visibility)}>
                        {visibilityLabel(dash.visibility)}
                      </Badge>
                      <Badge tone="neutral">v{dash.current_version}</Badge>
                    </div>
                    <span>{dash.widgets.length} widgets</span>
                  </div>
                  <h3 {...stylex.props(dashboardsStyles.templateTitle)}>{dash.name}</h3>
                  {dash.description && (
                    <p {...stylex.props(dashboardsStyles.mutedText)}>{dash.description}</p>
                  )}
                  <span {...stylex.props(dashboardsStyles.monoText)}>
                    Updated {formatUpdatedAt(dash.updated_at)}
                  </span>
                </div>

                <div {...stylex.props(dashboardsStyles.toolbarActions)}>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => navigate(`/dashboards/${encodeURIComponent(dash.id)}`)}
                  >
                    Open
                  </Button>
                  {canWrite && (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void handleDuplicate(dash)}
                      >
                        Duplicate
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        onClick={() => void handleDelete(dash)}
                      >
                        Delete
                      </Button>
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <TechnicalDetails summary="Dashboard storage, limits & offline export guarantees">
        <p>
          Custom dashboards are stored per tenant with PostgreSQL Row-Level Security, capped at{' '}
          {MAX_WIDGETS_PER_DASHBOARD} widgets per dashboard on a 12-column CSS grid, and capture
          immutable version snapshots on every save. Chart PNG, CSV (with formula-injection
          neutralization), and JSON exports execute 100% locally in the browser with zero external
          dependencies.
        </p>
      </TechnicalDetails>

      <CreateDashboardModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        templates={visibleTemplates}
        teams={teams}
        initialTemplateKey={createTemplateKey}
        submitting={createSubmitting}
        error={createError}
        onSubmit={handleCreateDashboard}
      />

      <ImportZnvModal
        open={importZnvOpen}
        onClose={() => setImportZnvOpen(false)}
        token={token}
        onImported={(dashboard) => {
          dispatch(upsertDashboard(dashboard));
          if (dashboard.id) {
            navigate(`/dashboards/${encodeURIComponent(dashboard.id)}`);
          }
        }}
      />
    </div>
  );
}
