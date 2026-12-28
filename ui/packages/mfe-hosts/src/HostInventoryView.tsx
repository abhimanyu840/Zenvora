import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Drawer,
  EmptyState,
  ErrorPanel,
  formatRelativeTime,
  FreshnessBadge,
  Input,
  KpiSparkCard,
  PageHeader,
  paginateArray,
  PopoverMenu,
  Select,
  StatusPill,
  type ColumnDef,
  type PopoverMenuItem,
  type StatusKind,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  createSavedView,
  deleteHostsView,
  navigateToHost,
  openHelpDrawer,
  removeSavedView,
  saveHostsView,
  selectSavedViewsByScope,
  serializeApiError,
  setDataMode,
  setHostsDensity,
  togglePinSavedView,
  useAppDispatch,
  useAppSelector,
  useFleetSummary,
  useI18n,
  type HostsSavedView,
  type SavedViewItem,
  useFormatters,
} from '@zenvora/shell';
import {
  decommissionHost,
  fetchAgentRolloutPolicy,
  fetchHosts,
  promoteCanaryRollout,
  upsertAgentRolloutPolicy,
  type HostSummary,
  type HostType,
  type RolloutRing,
} from './hostsApi';
import {
  AgentManagementModal,
  AddTagModal,
  buildHostsCsv,
  CsvImportExportModal,
  MaintenanceWindowModal,
} from './HostInventoryModals';
import {
  resetHostsFilters,
  setHosts,
  setHostsError,
  setHostsFilters,
  setHostsLoading,
  setHostsSearch,
  type HostsGroupBy,
} from './hostsSlice';
import { hostsStyles } from './hosts.stylex';

const DEMO_OS_LIST = [
  'Ubuntu 24.04 LTS (Linux 6.8)',
  'RHEL 9.4 (Linux 5.14)',
  'Windows Server 2022',
  'Debian 12.7 (Linux 6.1)',
];

const DEMO_HOST_TYPES: HostType[] = [
  'server',
  'server',
  'server',
  'container_host',
  'database',
  'network_device',
];

const DEMO_SITES = ['us-east-1', 'us-west-2', 'eu-central-1', 'dc-chicago'];
const DEMO_ENVS = ['production', 'staging', 'shared-infra'];
const DEMO_GROUPS = ['core-compute', 'payments-prod', 'data-tier', 'edge-ingress'];
const DEMO_OWNERS = ['sre-core', 'platform-eng', 'payments-team', 'netops'];

const ALLOWED_HOST_STATUSES: ReadonlySet<string> = new Set(['all', 'online', 'stale', 'offline']);
const ALLOWED_HOST_TYPES: ReadonlySet<string> = new Set([
  'all',
  'server',
  'network_device',
  'database',
  'container_host',
]);
const ALLOWED_GROUP_BY: ReadonlySet<string> = new Set(['none', 'tag', 'site', 'environment']);

function extractServersQueryString(locationSearch: string): string {
  if (locationSearch && locationSearch.length > 1) {
    return locationSearch.startsWith('?') ? locationSearch.slice(1) : locationSearch;
  }
  if (typeof window === 'undefined') {
    return '';
  }
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx < 0) {
    return '';
  }
  const pathPart = hash.slice(0, qIdx);
  if (!pathPart.includes('/servers')) {
    return '';
  }
  return hash.slice(qIdx + 1);
}

const localStyles = stylex.create({
  nameCell: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
    minWidth: 0,
  },
  nameLink: {
    color: tokens.accentPrimary,
    fontFamily: tokens.fontMono,
    fontSize: '12px',
    fontWeight: 600,
    textDecoration: 'none',
    whiteSpace: 'nowrap',
    ':hover': {
      textDecoration: 'underline',
    },
  },
  subText: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  naText: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  toolbarRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  filterControl: {
    minWidth: '130px',
  },
  searchWrap: {
    flex: '1 1 220px',
    minWidth: '180px',
  },
  groupSummaryStrip: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
  emptyIllustrationWrap: {
    display: 'flex',
    justifyContent: 'center',
    paddingTop: tokens.spaceMd,
  },
});

function generateDemoHosts(count = 10_000): HostSummary[] {
  const result: HostSummary[] = new Array(count);
  const baseMs = Date.parse('2026-12-06T00:00:00Z');
  const futureMaintIso = new Date(baseMs + 2 * 60 * 60 * 1000).toISOString();

  for (let i = 0; i < count; i += 1) {
    const seq = String(i + 1).padStart(5, '0');
    const mod = i % 25;
    const status: HostSummary['status'] =
      mod === 0 ? 'offline' : mod === 7 || mod === 19 ? 'stale' : 'online';
    const offsetSec = status === 'offline' ? 900 + (i % 600) : status === 'stale' ? 180 + (i % 120) : (i % 55) + 2;
    const hostType = DEMO_HOST_TYPES[i % DEMO_HOST_TYPES.length];
    const site = DEMO_SITES[i % DEMO_SITES.length];
    const env = DEMO_ENVS[i % DEMO_ENVS.length];
    const group = DEMO_GROUPS[i % DEMO_GROUPS.length];
    const owner = DEMO_OWNERS[i % DEMO_OWNERS.length];
    const inMaint = i % 30 === 5;

    result[i] = {
      host_id: `prod-core-${seq}`,
      hostname: `prod-core-${seq}.internal`,
      ip_address: `10.${Math.floor(i / 254) % 250}.${(i % 250) + 1}.${((i * 7) % 250) + 1}`,
      host_type: hostType,
      status,
      last_seen: new Date(baseMs - offsetSec * 1000).toISOString(),
      series_count: 420 + ((i * 37) % 180),
      metrics_per_sec: status === 'offline' ? 0 : 42 + ((i * 13) % 28),
      source: hostType === 'network_device' ? 'remote' : 'agent',
      os: DEMO_OS_LIST[i % DEMO_OS_LIST.length],
      cpu_pct: status === 'offline' ? null : 18 + ((i * 17) % 76),
      memory_pct: status === 'offline' ? null : 32 + ((i * 19) % 62),
      disk_pct: 25 + ((i * 11) % 68),
      agent_version: hostType === 'network_device' ? null : i % 6 === 0 ? '2.0.4' : '2.1.0',
      rollout_ring:
        hostType === 'network_device'
          ? undefined
          : i % 10 === 0
            ? 'canary'
            : i % 15 === 0
              ? 'pinned'
              : 'stable',
      tags: { site, env },
      group,
      owner,
      open_problems: mod === 0 ? 2 : mod === 7 ? 1 : 0,
      maintenance_until: inMaint ? futureMaintIso : null,
      maintenance_reason: inMaint ? 'Planned kernel patch window' : null,
    };
  }
  return result;
}

function hostStatusToKind(status?: string): StatusKind {
  switch ((status ?? '').toLowerCase()) {
    case 'online':
    case 'healthy':
      return 'healthy';
    case 'stale':
    case 'degraded':
    case 'warning':
      return 'warning';
    case 'critical':
      return 'critical';
    case 'offline':
    case 'not_reporting':
      return 'not_reporting';
    case 'muted':
      return 'muted';
    case 'unknown':
    default:
      return 'unknown';
  }
}

function statusToLabel(
  status: HostSummary['status'] | undefined,
  t: (key: string) => string,
): string {
  if (status === 'offline') return t('servers.kpis.notReporting');
  if (status === 'stale') return t('servers.kpis.warning');
  return t('servers.kpis.healthy');
}

function formatHostType(hostType?: HostType): string {
  if (hostType === 'network_device') return 'Network device';
  if (hostType === 'database') return 'Database';
  if (hostType === 'container_host') return 'Container host';
  return 'Server';
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function getGroupKey(host: HostSummary, groupBy: HostsGroupBy): string {
  if (groupBy === 'site') {
    return host.tags?.site ?? host.group ?? 'Unassigned';
  }
  if (groupBy === 'environment') {
    return host.tags?.env ?? 'Unassigned';
  }
  if (groupBy === 'tag') {
    if (!host.tags) return 'Untagged';
    const entries = Object.entries(host.tags);
    if (entries.length === 0) return 'Untagged';
    return `${entries[0][0]}=${entries[0][1]}`;
  }
  return '';
}

function ResourceMiniBar({ value }: { value: number | null | undefined }) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return (
      <span {...stylex.props(localStyles.naText)} title="Not yet reported">
        n/a
      </span>
    );
  }
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const fillStyle =
    clamped >= 90
      ? hostsStyles.barFillCrit
      : clamped >= 75
        ? hostsStyles.barFillWarn
        : hostsStyles.barFillOk;
  return (
    <div {...stylex.props(hostsStyles.barCell)} title={`${clamped}%`}>
      <div {...stylex.props(hostsStyles.barTrack)}>
        <div {...stylex.props(fillStyle)} style={{ width: `${clamped}%` }} />
      </div>
      <span {...stylex.props(hostsStyles.monoCell)}>{clamped}%</span>
    </div>
  );
}

function ServerRackIllustration() {
  return (
    <div {...stylex.props(localStyles.emptyIllustrationWrap)} aria-hidden="true">
      <svg
        width="120"
        height="84"
        viewBox="0 0 120 84"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <rect
          x="22"
          y="8"
          width="76"
          height="20"
          rx="4"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.7"
        />
        <circle cx="32" cy="18" r="2.5" fill="currentColor" opacity="0.8" />
        <rect x="42" y="16" width="38" height="4" rx="2" fill="currentColor" opacity="0.25" />
        <rect
          x="22"
          y="32"
          width="76"
          height="20"
          rx="4"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.55"
        />
        <circle cx="32" cy="42" r="2.5" fill="currentColor" opacity="0.6" />
        <rect x="42" y="40" width="38" height="4" rx="2" fill="currentColor" opacity="0.2" />
        <rect
          x="22"
          y="56"
          width="76"
          height="20"
          rx="4"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.4"
        />
        <circle cx="32" cy="66" r="2.5" fill="currentColor" opacity="0.45" />
        <rect x="42" y="64" width="38" height="4" rx="2" fill="currentColor" opacity="0.15" />
      </svg>
    </div>
  );
}

export function HostInventoryView() {
  const { formatNumber } = useFormatters();
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();

  const token = useAppSelector((s) => s.auth.token);
  const userRole = useAppSelector((s) => s.auth.role);
  const isAdmin = userRole === 'admin';
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const uiDensity = useAppSelector((s) => s.uiShell.uiDensity);
  const hostsDensity = useAppSelector((s) => s.uiShell.hostsDensity ?? s.uiShell.uiDensity);
  const effectiveDensity = hostsDensity ?? uiDensity;
  const hostsSavedViews = useAppSelector((s) => s.uiShell.hostsSavedViews);
  const unifiedSavedViews = useAppSelector((s) => selectSavedViewsByScope(s, 'servers'));

  const hostsState = useAppSelector((s) => s.hosts);
  const hosts = hostsState?.hosts ?? [];
  const search = hostsState?.search ?? '';
  const filters = hostsState?.filters;
  const loading = hostsState?.loading ?? true;
  const error = hostsState?.error ?? null;
  const lastFetchedAt = hostsState?.lastFetchedAt ?? null;
  const fleetSummary = useFleetSummary();

  const [includeSimulated, setIncludeSimulated] = useState(false);
  const [selectedHost, setSelectedHost] = useState<HostSummary | null>(null);
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({});
  const [rowSelection, setRowSelection] = useState<Record<string, boolean>>({});
  const [selectedViewId, setSelectedViewId] = useState<string>('');
  const [newViewName, setNewViewName] = useState<string>('');

  // Modal states
  const [tagModalHosts, setTagModalHosts] = useState<HostSummary[] | null>(null);
  const [maintTarget, setMaintTarget] = useState<{
    type: 'host' | 'group' | 'tag';
    value: string;
    label?: string;
  } | null>(null);
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [agentsModalOpen, setAgentsModalOpen] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [canaryVersion, setCanaryVersion] = useState('2.2.0');
  const [stableVersion, setStableVersion] = useState('2.1.0');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [promotingCanary, setPromotingCanary] = useState(false);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);

  const handleLoadRolloutPolicy = async () => {
    if (dataMode !== 'live' || !token) return;
    try {
      const policy = await fetchAgentRolloutPolicy(token);
      if (typeof policy.canary_version === 'string') {
        setCanaryVersion(policy.canary_version);
      }
      if (typeof policy.stable_version === 'string') {
        setStableVersion(policy.stable_version);
      }
      setPolicyNotice('Rollout policy loaded.');
    } catch (err) {
      setPolicyNotice(serializeApiError(err).message);
    }
  };

  const handleSaveRolloutPolicy = async () => {
    if (!isAdmin) return;
    setSavingPolicy(true);
    setPolicyNotice(null);
    try {
      if (dataMode !== 'demo') {
        await upsertAgentRolloutPolicy(token, {
          canary_version: canaryVersion.trim() || null,
          stable_version: stableVersion.trim() || null,
        });
      }
      setPolicyNotice('Rollout policy saved.');
    } catch (err) {
      setPolicyNotice(serializeApiError(err).message);
    } finally {
      setSavingPolicy(false);
    }
  };

  const handlePromoteCanary = async () => {
    if (!isAdmin || !canaryVersion.trim()) return;
    setPromotingCanary(true);
    setPolicyNotice(null);
    try {
      if (dataMode !== 'demo') {
        const res = await promoteCanaryRollout(token);
        setStableVersion(res.stable_version ?? canaryVersion.trim());
        setPolicyNotice(
          `Promoted canary v${res.stable_version ?? canaryVersion.trim()} to ${res.updated_agents} agents.`,
        );
        void reload();
      } else {
        setStableVersion(canaryVersion.trim());
        setPolicyNotice(`Promoted canary v${canaryVersion.trim()} to stable.`);
      }
    } catch (err) {
      setPolicyNotice(serializeApiError(err).message);
    } finally {
      setPromotingCanary(false);
    }
  };

  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);
  const lastAppliedQueryRef = useRef<string | null>(null);

  // Hydrate Servers filter state from URL query params on mount, location.search, and hashchange (U13-04, T-34-15)
  useEffect(() => {
    const syncFromUrl = () => {
      const queryStr = extractServersQueryString(location.search);
      if (!queryStr || queryStr === lastAppliedQueryRef.current) {
        return;
      }
      lastAppliedQueryRef.current = queryStr;
      const params = new URLSearchParams(queryStr);
      const patch: Partial<{
        status: 'all' | HostSummary['status'];
        type: 'all' | HostType;
        os: string;
        tag: string;
        group: string;
        source: string;
        hasOpenProblem: boolean;
        outdatedAgents: boolean;
        groupBy: HostsGroupBy;
      }> = {};

      const status = params.get('status');
      if (status && ALLOWED_HOST_STATUSES.has(status)) {
        patch.status = status as 'all' | HostSummary['status'];
      }
      const type = params.get('type');
      if (type && ALLOWED_HOST_TYPES.has(type)) {
        patch.type = type as 'all' | HostType;
      }
      const os = params.get('os');
      if (os !== null) {
        patch.os = os;
      }
      const tag = params.get('tag');
      if (tag !== null) {
        patch.tag = tag;
      }
      const group = params.get('group');
      if (group !== null) {
        patch.group = group;
      }
      const source = params.get('source');
      if (source !== null) {
        patch.source = source;
      }
      const hasOpenProblem = params.get('hasOpenProblem');
      if (hasOpenProblem !== null) {
        patch.hasOpenProblem = hasOpenProblem === 'true' || hasOpenProblem === '1';
      }
      const outdatedAgents = params.get('outdatedAgents');
      if (outdatedAgents !== null) {
        patch.outdatedAgents = outdatedAgents === 'true' || outdatedAgents === '1';
      }
      const groupBy = params.get('groupBy');
      if (groupBy && ALLOWED_GROUP_BY.has(groupBy)) {
        patch.groupBy = groupBy as HostsGroupBy;
      }

      if (Object.keys(patch).length > 0) {
        dispatch(setHostsFilters(patch));
      }
      const searchParam = params.get('search') ?? params.get('q');
      if (searchParam !== null) {
        dispatch(setHostsSearch(searchParam));
      }
    };

    syncFromUrl();
    window.addEventListener('hashchange', syncFromUrl);
    return () => window.removeEventListener('hashchange', syncFromUrl);
  }, [location.search, dispatch]);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        epochRef.current += 1;
        dispatch(setHosts(generateDemoHosts(10_000)));
        return;
      }

      epochRef.current += 1;
      const currentEpoch = epochRef.current;
      dispatch(setHostsLoading(true));
      try {
        const items = await fetchHosts(token, signal, includeSimulated);
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          dispatch(setHosts(items));
        }
      } catch (err) {
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          dispatch(setHostsError(serializeApiError(err)));
        }
      }
    },
    [dataMode, token, includeSimulated, dispatch],
  );

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode === 'live' && prevMode === 'demo') {
      dispatch(setHosts([]));
    }

    const controller = new AbortController();
    void reload(controller.signal);
    return () => {
      controller.abort();
    };
  }, [dataMode, activeTenantId, reload, dispatch]);

  const distinctOptions = useMemo(() => {
    const osSet = new Set<string>();
    const tagSet = new Set<string>();
    const groupSet = new Set<string>();
    const sourceSet = new Set<string>();
    let latestVersion: string | null = null;

    for (const h of hosts) {
      if (h.os) osSet.add(h.os);
      if (h.group) groupSet.add(h.group);
      if (h.source) sourceSet.add(h.source);
      if (h.tags) {
        for (const [k, v] of Object.entries(h.tags)) {
          tagSet.add(`${k}=${v}`);
        }
      }
      if (h.agent_version) {
        if (!latestVersion || compareSemver(h.agent_version, latestVersion) > 0) {
          latestVersion = h.agent_version;
        }
      }
    }
    return {
      osList: Array.from(osSet).sort(),
      tagList: Array.from(tagSet).sort(),
      groupList: Array.from(groupSet).sort(),
      sourceList: Array.from(sourceSet).sort(),
      latestVersion,
    };
  }, [hosts]);

  const activeFilters = filters ?? {
    status: 'all' as const,
    type: 'all' as const,
    os: '',
    tag: '',
    group: '',
    source: '',
    hasOpenProblem: false,
    outdatedAgents: false,
    groupBy: 'none' as const,
  };

  const hasAnyFilter =
    search.trim() !== '' ||
    activeFilters.status !== 'all' ||
    activeFilters.type !== 'all' ||
    activeFilters.os !== '' ||
    activeFilters.tag !== '' ||
    activeFilters.group !== '' ||
    activeFilters.source !== '' ||
    activeFilters.hasOpenProblem ||
    activeFilters.outdatedAgents;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = hosts.filter((h) => {
      if (q) {
        const matchId = h.host_id.toLowerCase().includes(q);
        const matchName = (h.hostname ?? '').toLowerCase().includes(q);
        const matchIp = (h.ip_address ?? '').toLowerCase().includes(q);
        if (!matchId && !matchName && !matchIp) return false;
      }
      if (activeFilters.status !== 'all' && h.status !== activeFilters.status) {
        return false;
      }
      if (activeFilters.type !== 'all' && (h.host_type ?? 'server') !== activeFilters.type) {
        return false;
      }
      if (activeFilters.os && h.os !== activeFilters.os) {
        return false;
      }
      if (activeFilters.group && h.group !== activeFilters.group) {
        return false;
      }
      if (activeFilters.source && h.source !== activeFilters.source) {
        return false;
      }
      if (activeFilters.tag) {
        const [tk, tv] = activeFilters.tag.split('=');
        if (!h.tags || h.tags[tk] !== tv) return false;
      }
      if (activeFilters.hasOpenProblem && (h.open_problems ?? 0) <= 0) {
        return false;
      }
      if (activeFilters.outdatedAgents) {
        if (!h.agent_version || !distinctOptions.latestVersion) return false;
        if (compareSemver(h.agent_version, distinctOptions.latestVersion) >= 0) return false;
      }
      return true;
    });

    if (activeFilters.groupBy !== 'none') {
      const gb = activeFilters.groupBy;
      return [...list].sort((a, b) => getGroupKey(a, gb).localeCompare(getGroupKey(b, gb)));
    }
    return list;
  }, [hosts, search, activeFilters, distinctOptions.latestVersion]);

  const groupCounts = useMemo(() => {
    if (activeFilters.groupBy === 'none') return [];
    const counts = new Map<string, number>();
    for (const h of filtered) {
      const key = getGroupKey(h, activeFilters.groupBy);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries()).slice(0, 12);
  }, [filtered, activeFilters.groupBy]);

  const kpis = useMemo(() => {
    const summaryBucketTotal =
      fleetSummary.onlineHosts + fleetSummary.staleHosts + fleetSummary.offlineHosts;
    if (
      dataMode === 'live' &&
      fleetSummary.lastFetchedAt !== null &&
      !hasAnyFilter &&
      !includeSimulated &&
      (fleetSummary.activeHosts === 0 || summaryBucketTotal > 0 || hosts.length === 0)
    ) {
      return {
        total: fleetSummary.activeHosts,
        healthy: fleetSummary.onlineHosts,
        warning: fleetSummary.staleHosts,
        notReporting: fleetSummary.offlineHosts,
      };
    }

    let healthy = 0;
    let warning = 0;
    let notReporting = 0;
    const sourceList = hasAnyFilter ? filtered : hosts;
    for (const h of sourceList) {
      if (h.status === 'online') healthy += 1;
      else if (h.status === 'stale') warning += 1;
      else notReporting += 1;
    }
    return {
      total: sourceList.length,
      healthy,
      warning,
      notReporting,
    };
  }, [dataMode, fleetSummary, hasAnyFilter, includeSimulated, filtered, hosts]);

  const selectedIds = useMemo(
    () => Object.keys(rowSelection).filter((id) => rowSelection[id]),
    [rowSelection],
  );

  const selectedHostsList = useMemo(() => {
    if (selectedIds.length === 0) return [];
    const set = new Set(selectedIds);
    return hosts.filter((h) => set.has(h.host_id));
  }, [hosts, selectedIds]);

  const drillTo = useCallback(
    (hostId: string, route: 'metrics' | 'logs') => {
      dispatch(navigateToHost({ hostId, route }));
      setSelectedHost(null);
      void navigate(`/${route}`);
    },
    [dispatch, navigate],
  );

  const handleRemoveHost = useCallback(
    async (host: HostSummary) => {
      if (userRole === 'viewer') return;
      const confirmed =
        typeof window.confirm === 'function'
          ? window.confirm(`Remove host "${host.host_id}" from inventory?`)
          : true;
      if (!confirmed) return;

      if (dataMode === 'demo') {
        dispatch(setHosts(hosts.filter((h) => h.host_id !== host.host_id)));
        setActionBanner(`Removed ${host.host_id} (demo).`);
        return;
      }

      try {
        await decommissionHost(token, host.host_id);
        setActionBanner(`Decommissioned ${host.host_id}.`);
        void reload();
      } catch (err) {
        setActionBanner(serializeApiError(err).message);
      }
    },
    [userRole, dataMode, dispatch, hosts, token, reload],
  );

  const handleRowAction = useCallback(
    (host: HostSummary, item: PopoverMenuItem) => {
      if (item.id === 'view') {
        void navigate(`/servers/${encodeURIComponent(host.host_id)}`);
      } else if (item.id === 'metrics') {
        drillTo(host.host_id, 'metrics');
      } else if (item.id === 'logs') {
        drillTo(host.host_id, 'logs');
      } else if (item.id === 'tag') {
        setTagModalHosts([host]);
      } else if (item.id === 'maintenance') {
        setMaintTarget({ type: 'host', value: host.host_id, label: host.hostname ?? host.host_id });
      } else if (item.id === 'copy') {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(host.host_id);
        }
        setActionBanner(`Copied host ID: ${host.host_id}`);
      } else if (item.id === 'remove') {
        void handleRemoveHost(host);
      }
    },
    [navigate, drillTo, handleRemoveHost],
  );

  const columns = useMemo<ColumnDef<HostSummary>[]>(
    () => [
      {
        id: 'name',
        accessorKey: 'host_id',
        header: t('servers.columns.name'),
        size: 230,
        cell: ({ row }) => {
          const h = row.original;
          const isMaint =
            Boolean(h.maintenance_until) &&
            Date.parse(h.maintenance_until as string) > Date.now();
          return (
            <div {...stylex.props(localStyles.nameCell)}>
              <a
                href={`#/servers/${encodeURIComponent(h.host_id)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  void navigate(`/servers/${encodeURIComponent(h.host_id)}`);
                }}
                {...stylex.props(localStyles.nameLink)}
              >
                {h.host_id}
              </a>
              {isMaint ? (
                <Badge tone="warn">{t('servers.maintenance.activeBadge')}</Badge>
              ) : null}
              {(h.open_problems ?? 0) > 0 ? (
                <Badge tone="crit">{h.open_problems} prob</Badge>
              ) : null}
            </div>
          );
        },
      },
      {
        id: 'status',
        accessorKey: 'status',
        header: t('servers.columns.status'),
        size: 145,
        cell: ({ row }) => {
          const status = row.original.status ?? 'offline';
          return (
            <StatusPill
              status={hostStatusToKind(status)}
              label={statusToLabel(status, t)}
              pulse={status === 'online'}
            />
          );
        },
      },
      {
        id: 'type',
        accessorKey: 'host_type',
        header: t('servers.columns.type'),
        size: 130,
        cell: ({ row }) => (
          <span {...stylex.props(hostsStyles.monoCell)}>
            {formatHostType(row.original.host_type)}
          </span>
        ),
      },
      {
        id: 'os',
        accessorKey: 'os',
        header: t('servers.columns.os'),
        size: 190,
        cell: ({ row }) => (
          <span {...stylex.props(hostsStyles.monoCell)}>
            {row.original.os ?? t('servers.columns.notReportedYet')}
          </span>
        ),
      },
      {
        id: 'cpu',
        accessorKey: 'cpu_pct',
        header: t('servers.columns.cpu'),
        size: 120,
        cell: ({ row }) => <ResourceMiniBar value={row.original.cpu_pct} />,
      },
      {
        id: 'memory',
        accessorKey: 'memory_pct',
        header: t('servers.columns.memory'),
        size: 120,
        cell: ({ row }) => <ResourceMiniBar value={row.original.memory_pct} />,
      },
      {
        id: 'disk',
        accessorKey: 'disk_pct',
        header: t('servers.columns.disk'),
        size: 120,
        cell: ({ row }) => <ResourceMiniBar value={row.original.disk_pct} />,
      },
      {
        id: 'last_seen',
        accessorKey: 'last_seen',
        header: t('servers.columns.lastSeen'),
        size: 120,
        cell: ({ row }) => {
          const iso = row.original.last_seen;
          const ms = Date.parse(iso);
          const rel = Number.isNaN(ms) ? iso : formatRelativeTime(ms);
          return (
            <span {...stylex.props(hostsStyles.monoCell)} title={iso}>
              {rel}
            </span>
          );
        },
      },
      {
        id: 'agent_version',
        accessorKey: 'agent_version',
        header: t('servers.columns.agentVersion'),
        size: 115,
        cell: ({ row }) => (
          <span {...stylex.props(hostsStyles.monoCell)}>
            {row.original.agent_version ?? t('servers.columns.notReportedYet')}
          </span>
        ),
      },
      {
        id: 'rollout_ring',
        accessorKey: 'rollout_ring',
        header: 'Rollout Ring',
        size: 105,
        cell: ({ row }) => {
          const ring: RolloutRing | undefined = row.original.rollout_ring;
          if (!ring) {
            return <span {...stylex.props(localStyles.naText)}>n/a</span>;
          }
          const tone = ring === 'canary' ? 'warn' : ring === 'pinned' ? 'neutral' : 'ok';
          return <Badge tone={tone}>{ring}</Badge>;
        },
      },
      {
        id: 'tags_group',
        header: t('servers.columns.tagsGroup'),
        size: 180,
        enableSorting: false,
        cell: ({ row }) => {
          const h = row.original;
          const tagEntries = h.tags ? Object.entries(h.tags).slice(0, 2) : [];
          if (!h.group && tagEntries.length === 0) {
            return <span {...stylex.props(localStyles.naText)}>n/a</span>;
          }
          return (
            <div {...stylex.props(hostsStyles.tagPillRow)}>
              {h.group ? <Badge tone="neutral">{h.group}</Badge> : null}
              {tagEntries.map(([k, v]) => (
                <Badge key={k} tone="neutral">
                  {k}={v}
                </Badge>
              ))}
            </div>
          );
        },
      },
      {
        id: 'owner',
        accessorKey: 'owner',
        header: t('servers.columns.owner'),
        size: 120,
        cell: ({ row }) => (
          <span {...stylex.props(hostsStyles.monoCell)}>
            {row.original.owner ?? t('servers.columns.notReportedYet')}
          </span>
        ),
      },
      {
        id: 'actions',
        header: 'Actions',
        enableSorting: false,
        size: 110,
        cell: ({ row }) => {
          const h = row.original;
          const items: PopoverMenuItem[] = [
            { id: 'view', label: t('servers.actions.view') },
            { id: 'metrics', label: t('servers.actions.openMetrics') },
            { id: 'logs', label: t('servers.actions.openLogs') },
            { id: 'tag', label: t('servers.actions.addTag'), disabled: userRole === 'viewer' },
            {
              id: 'maintenance',
              label: t('servers.actions.muteMaintenance'),
              disabled: userRole === 'viewer',
            },
            { id: 'copy', label: t('servers.actions.copyId') },
            {
              id: 'remove',
              label: t('servers.actions.remove'),
              danger: true,
              disabled: userRole === 'viewer',
            },
          ];
          return (
            <div {...stylex.props(hostsStyles.actions)} onClick={(e) => e.stopPropagation()}>
              <PopoverMenu
                triggerLabel="•••"
                triggerAriaLabel={`Actions for ${h.host_id}`}
                align="right"
                items={items}
                onSelect={(item) => handleRowAction(h, item)}
              />
            </div>
          );
        },
      },
    ],
    [t, navigate, userRole, handleRowAction],
  );

  const mergedSavedViews = useMemo(() => {
    const unifiedNames = new Set(unifiedSavedViews.map((v) => v.name.toLowerCase()));
    const combined: Array<{ id: string; name: string; unified?: SavedViewItem; legacy?: HostsSavedView }> =
      unifiedSavedViews.map((v) => ({
        id: v.id,
        name: v.name,
        unified: v,
        legacy: hostsSavedViews.find((lv) => lv.name.toLowerCase() === v.name.toLowerCase()),
      }));
    for (const lv of hostsSavedViews) {
      if (!unifiedNames.has(lv.name.toLowerCase())) {
        combined.push({ id: lv.id, name: lv.name, legacy: lv });
      }
    }
    return combined;
  }, [unifiedSavedViews, hostsSavedViews]);

  const selectedViewEntry = useMemo(
    () => mergedSavedViews.find((v) => v.id === selectedViewId) ?? null,
    [mergedSavedViews, selectedViewId],
  );

  const handleSaveCurrentView = () => {
    const trimmed = newViewName.trim();
    if (!trimmed) return;
    const filtersPayload = {
      status: activeFilters.status,
      type: activeFilters.type,
      os: activeFilters.os,
      tag: activeFilters.tag,
      group: activeFilters.group,
      source: activeFilters.source,
      search,
      hasOpenProblem: activeFilters.hasOpenProblem,
      outdatedAgents: activeFilters.outdatedAgents,
      groupBy: activeFilters.groupBy,
    };
    dispatch(
      saveHostsView({
        name: trimmed,
        filters: {
          status: activeFilters.status,
          type: activeFilters.type,
          os: activeFilters.os,
          tag: activeFilters.tag,
          group: activeFilters.group,
          source: activeFilters.source,
          hasOpenProblem: activeFilters.hasOpenProblem,
          outdatedAgents: activeFilters.outdatedAgents,
        },
        columnVisibility,
        groupBy: activeFilters.groupBy,
      }),
    );
    void dispatch(
      createSavedView({
        scope: 'servers',
        name: trimmed,
        filters: filtersPayload,
      }),
    );
    setNewViewName('');
  };

  const handleApplySavedView = (viewId: string) => {
    setSelectedViewId(viewId);
    const entry = mergedSavedViews.find((v) => v.id === viewId);
    if (!entry) return;
    if (entry.unified) {
      const f = entry.unified.filters ?? {};
      const statusVal = typeof f.status === 'string' && ALLOWED_HOST_STATUSES.has(f.status)
        ? (f.status as typeof activeFilters.status)
        : 'all';
      const typeVal = typeof f.type === 'string' && ALLOWED_HOST_TYPES.has(f.type)
        ? (f.type as typeof activeFilters.type)
        : 'all';
      const groupByVal = typeof f.groupBy === 'string' && ALLOWED_GROUP_BY.has(f.groupBy)
        ? (f.groupBy as HostsGroupBy)
        : 'none';
      dispatch(
        setHostsFilters({
          status: statusVal,
          type: typeVal,
          os: String(f.os ?? ''),
          tag: String(f.tag ?? ''),
          group: String(f.group ?? ''),
          source: String(f.source ?? ''),
          hasOpenProblem: Boolean(f.hasOpenProblem),
          outdatedAgents: Boolean(f.outdatedAgents),
          groupBy: groupByVal,
        }),
      );
      dispatch(setHostsSearch(String(f.search ?? f.q ?? '')));
      if (entry.legacy?.columnVisibility) {
        setColumnVisibility(entry.legacy.columnVisibility);
      }
      return;
    }
    const view = entry.legacy;
    if (!view) return;
    dispatch(
      setHostsFilters({
        status: (view.filters.status as typeof activeFilters.status) ?? 'all',
        type: (view.filters.type as typeof activeFilters.type) ?? 'all',
        os: String(view.filters.os ?? ''),
        tag: String(view.filters.tag ?? ''),
        group: String(view.filters.group ?? ''),
        source: String(view.filters.source ?? ''),
        hasOpenProblem: Boolean(view.filters.hasOpenProblem),
        outdatedAgents: Boolean(view.filters.outdatedAgents),
        groupBy: (view.groupBy as HostsGroupBy) ?? 'none',
      }),
    );
    setColumnVisibility(view.columnVisibility ?? {});
  };

  const handleBulkExportCsv = () => {
    const csv = buildHostsCsv(selectedHostsList);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'zenvora-selected-hosts.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const notReportingMinutes = useMemo(() => {
    if (!selectedHost) return 0;
    const ms = Date.parse(selectedHost.last_seen);
    if (Number.isNaN(ms)) return 15;
    return Math.max(1, Math.round((Date.now() - ms) / 60_000));
  }, [selectedHost]);

  const toolbarExtras = (
    <div {...stylex.props(localStyles.toolbarRow)}>
      <Button
        type="button"
        variant={effectiveDensity === 'comfortable' ? 'primary' : 'secondary'}
        onClick={() => dispatch(setHostsDensity('comfortable'))}
      >
        {t('servers.density.comfortable')}
      </Button>
      <Button
        type="button"
        variant={effectiveDensity === 'compact' ? 'primary' : 'secondary'}
        onClick={() => dispatch(setHostsDensity('compact'))}
      >
        {t('servers.density.compact')}
      </Button>

      <Select
        aria-label={t('servers.views.savedViews')}
        value={selectedViewId}
        onChange={(e) => handleApplySavedView(e.target.value)}
      >
        <option value="">{t('servers.views.savedViews')}</option>
        {mergedSavedViews.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </Select>
      {selectedViewEntry?.unified ? (
        <>
          <Button
            type="button"
            variant={selectedViewEntry.unified.pinned_nav ? 'primary' : 'secondary'}
            aria-pressed={selectedViewEntry.unified.pinned_nav}
            onClick={() => {
              if (!selectedViewEntry.unified) return;
              void dispatch(
                togglePinSavedView({
                  id: selectedViewEntry.unified.id,
                  target: 'nav',
                  value: !selectedViewEntry.unified.pinned_nav,
                }),
              );
            }}
          >
            {selectedViewEntry.unified.pinned_nav
              ? t('savedViews.unpinFromSidebar')
              : t('savedViews.pinToSidebar')}
          </Button>
          <Button
            type="button"
            variant={selectedViewEntry.unified.pinned_home ? 'primary' : 'secondary'}
            aria-pressed={selectedViewEntry.unified.pinned_home}
            onClick={() => {
              if (!selectedViewEntry.unified) return;
              void dispatch(
                togglePinSavedView({
                  id: selectedViewEntry.unified.id,
                  target: 'home',
                  value: !selectedViewEntry.unified.pinned_home,
                }),
              );
            }}
          >
            {selectedViewEntry.unified.pinned_home
              ? t('savedViews.unpinFromHome')
              : t('savedViews.pinToHome')}
          </Button>
        </>
      ) : null}
      {selectedViewId ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            if (selectedViewEntry?.unified) {
              void dispatch(removeSavedView(selectedViewEntry.unified.id));
            }
            if (selectedViewEntry?.legacy) {
              dispatch(deleteHostsView(selectedViewEntry.legacy.id));
            } else {
              dispatch(deleteHostsView(selectedViewId));
            }
            setSelectedViewId('');
          }}
        >
          {t('servers.views.deleteView')}
        </Button>
      ) : null}
      <Input
        aria-label="New saved view name"
        placeholder={t('servers.views.viewNamePlaceholder')}
        value={newViewName}
        onChange={(e) => setNewViewName(e.target.value)}
      />
      <Button
        type="button"
        variant="secondary"
        disabled={newViewName.trim().length === 0}
        onClick={handleSaveCurrentView}
      >
        {t('servers.views.saveView')}
      </Button>
    </div>
  );

  return (
    <div {...stylex.props(hostsStyles.stack)}>
      <PageHeader
        title={t('nav.servers')}
        description={t('pages.servers.description')}
        primaryAction={
          <Button
            type="button"
            variant="primary"
            onClick={() => void navigate('/integrations?wizard=add-server')}
          >
            {t('servers.kpis.addServer')}
          </Button>
        }
        secondaryControls={
          <div {...stylex.props(localStyles.toolbarRow)}>
            {dataMode === 'demo' ? (
              <StatusPill tone="info" label="Demo Fleet (10,000)" />
            ) : (
              <FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />
            )}
            <Button type="button" variant="secondary" onClick={() => setCsvModalOpen(true)}>
              Import / Export
            </Button>
            <Button type="button" variant="secondary" onClick={() => setAgentsModalOpen(true)}>
              Agents
            </Button>
          </div>
        }
        helpTo="/help/glossary"
        onInContextHelpClick={() => dispatch(openHelpDrawer('hosts'))}
      />

      <div {...stylex.props(hostsStyles.kpiStrip)}>
        <KpiSparkCard
          label={t('servers.kpis.total')}
          value={formatNumber(kpis.total)}
          delta={dataMode === 'demo' ? '10k Fleet Demo' : 'Live Fleet'}
          deltaTone="neutral"
          icon="hosts"
        />
        <KpiSparkCard
          label={t('servers.kpis.healthy')}
          value={formatNumber(kpis.healthy)}
          delta={kpis.total > 0 ? `${((kpis.healthy / kpis.total) * 100).toFixed(1)}%` : '0%'}
          deltaTone="ok"
        />
        <KpiSparkCard
          label={t('servers.kpis.warning')}
          value={formatNumber(kpis.warning)}
          delta={kpis.warning > 0 ? 'Stale' : 'None'}
          deltaTone={kpis.warning > 0 ? 'warn' : 'ok'}
        />
        <KpiSparkCard
          label={t('servers.kpis.notReporting')}
          value={formatNumber(kpis.notReporting)}
          delta={kpis.notReporting > 0 ? 'Offline' : 'All reporting'}
          deltaTone={kpis.notReporting > 0 ? 'crit' : 'ok'}
        />
      </div>

      <Card>
        <div {...stylex.props(hostsStyles.toolbar)}>
          <div {...stylex.props(hostsStyles.toolbarControls)}>
            <span {...stylex.props(hostsStyles.fieldLabel)}>Fleet Rollout Policy</span>
            <Input
              aria-label="Canary version"
              placeholder="Canary version (e.g. 2.2.0)"
              value={canaryVersion}
              onChange={(e) => setCanaryVersion(e.target.value)}
            />
            <Input
              aria-label="Stable version"
              placeholder="Stable version (e.g. 2.1.0)"
              value={stableVersion}
              onChange={(e) => setStableVersion(e.target.value)}
            />
            <Button
              variant="secondary"
              disabled={dataMode === 'demo'}
              onClick={() => void handleLoadRolloutPolicy()}
            >
              Load Policy
            </Button>
            <Button
              variant="secondary"
              disabled={!isAdmin || savingPolicy}
              onClick={() => void handleSaveRolloutPolicy()}
            >
              Save Policy
            </Button>
            <Button
              variant="primary"
              disabled={!isAdmin || promotingCanary || !canaryVersion.trim()}
              onClick={() => void handlePromoteCanary()}
            >
              Promote Canary
            </Button>
            {policyNotice ? <StatusPill tone="ok" label={policyNotice} icon="check" /> : null}
          </div>
        </div>
      </Card>

      <Card>
        <div {...stylex.props(hostsStyles.toolbar)}>
          <div {...stylex.props(hostsStyles.toolbarControls)}>
            <div {...stylex.props(localStyles.searchWrap)}>
              <Input
                aria-label="Filter hosts"
                placeholder={t('servers.filters.searchPlaceholder')}
                value={search}
                onChange={(e) => dispatch(setHostsSearch(e.target.value))}
              />
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label={t('servers.filters.filterStatus')}
                value={activeFilters.status}
                onChange={(e) =>
                  dispatch(
                    setHostsFilters({
                      status: e.target.value as typeof activeFilters.status,
                    }),
                  )
                }
              >
                <option value="all">{t('servers.filters.filterStatus')}: All</option>
                <option value="online">{t('servers.kpis.healthy')}</option>
                <option value="stale">{t('servers.kpis.warning')}</option>
                <option value="offline">{t('servers.kpis.notReporting')}</option>
              </Select>
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label={t('servers.filters.filterType')}
                value={activeFilters.type}
                onChange={(e) =>
                  dispatch(
                    setHostsFilters({
                      type: e.target.value as typeof activeFilters.type,
                    }),
                  )
                }
              >
                <option value="all">{t('servers.filters.filterType')}: All</option>
                <option value="server">Server</option>
                <option value="network_device">Network device</option>
                <option value="database">Database</option>
                <option value="container_host">Container host</option>
              </Select>
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label={t('servers.filters.filterOs')}
                value={activeFilters.os}
                onChange={(e) => dispatch(setHostsFilters({ os: e.target.value }))}
              >
                <option value="">{t('servers.filters.filterOs')}: All</option>
                {distinctOptions.osList.map((os) => (
                  <option key={os} value={os}>
                    {os}
                  </option>
                ))}
              </Select>
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label="Tag"
                value={activeFilters.tag}
                onChange={(e) => dispatch(setHostsFilters({ tag: e.target.value }))}
              >
                <option value="">Tag: All</option>
                {distinctOptions.tagList.map((tg) => (
                  <option key={tg} value={tg}>
                    {tg}
                  </option>
                ))}
              </Select>
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label="Group"
                value={activeFilters.group}
                onChange={(e) => dispatch(setHostsFilters({ group: e.target.value }))}
              >
                <option value="">Group: All</option>
                {distinctOptions.groupList.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </Select>
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label={t('servers.filters.filterSource')}
                value={activeFilters.source}
                onChange={(e) => dispatch(setHostsFilters({ source: e.target.value }))}
              >
                <option value="">{t('servers.filters.filterSource')}: All</option>
                <option value="agent">agent</option>
                <option value="remote">remote</option>
                <option value="simulated">simulated</option>
              </Select>
            </div>

            <div {...stylex.props(localStyles.filterControl)}>
              <Select
                aria-label={t('servers.filters.groupBy')}
                value={activeFilters.groupBy}
                onChange={(e) =>
                  dispatch(setHostsFilters({ groupBy: e.target.value as HostsGroupBy }))
                }
              >
                <option value="none">
                  {t('servers.filters.groupBy')}: {t('servers.filters.groupNone')}
                </option>
                <option value="tag">{t('servers.filters.groupTag')}</option>
                <option value="site">{t('servers.filters.groupSite')}</option>
                <option value="environment">{t('servers.filters.groupEnvironment')}</option>
              </Select>
            </div>
          </div>

          <div {...stylex.props(hostsStyles.toolbarControls)}>
            <label {...stylex.props(hostsStyles.checkboxLabel)}>
              <input
                type="checkbox"
                checked={activeFilters.hasOpenProblem}
                onChange={(e) =>
                  dispatch(setHostsFilters({ hasOpenProblem: e.target.checked }))
                }
              />
              <span>{t('servers.filters.hasOpenProblem')}</span>
            </label>

            <label {...stylex.props(hostsStyles.checkboxLabel)}>
              <input
                type="checkbox"
                checked={activeFilters.outdatedAgents}
                onChange={(e) =>
                  dispatch(setHostsFilters({ outdatedAgents: e.target.checked }))
                }
              />
              <span>{t('servers.filters.outdatedAgents')}</span>
            </label>

            <label {...stylex.props(hostsStyles.checkboxLabel)}>
              <input
                type="checkbox"
                checked={includeSimulated}
                onChange={(e) => setIncludeSimulated(e.target.checked)}
              />
              <span>Show simulated / load-test hosts</span>
            </label>

            {hasAnyFilter ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  dispatch(setHostsSearch(''));
                  dispatch(resetHostsFilters());
                }}
              >
                Reset filters
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      {actionBanner ? (
        <div {...stylex.props(hostsStyles.groupHeaderRow)}>
          <span>{actionBanner}</span>
          <Button type="button" variant="secondary" onClick={() => setActionBanner(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {selectedIds.length > 0 ? (
        <div {...stylex.props(hostsStyles.bulkBar)}>
          <strong>{selectedIds.length} selected</strong>
          <div {...stylex.props(localStyles.toolbarRow)}>
            <Button
              type="button"
              variant="secondary"
              disabled={userRole === 'viewer'}
              onClick={() => setTagModalHosts(selectedHostsList)}
            >
              {t('servers.actions.addTag')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={userRole === 'viewer'}
              onClick={() => {
                const first = selectedHostsList[0];
                if (first) {
                  setMaintTarget({
                    type: 'host',
                    value: first.host_id,
                    label: `${selectedIds.length} selected (starting with ${first.host_id})`,
                  });
                }
              }}
            >
              {t('servers.actions.muteMaintenance')}
            </Button>
            <Button type="button" variant="secondary" onClick={handleBulkExportCsv}>
              {t('servers.csv.exportCsv')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setRowSelection({})}>
              Clear selection
            </Button>
          </div>
        </div>
      ) : null}

      {groupCounts.length > 0 ? (
        <div {...stylex.props(hostsStyles.groupHeaderRow)}>
          <span>Grouped by {activeFilters.groupBy}</span>
          <div {...stylex.props(localStyles.groupSummaryStrip)}>
            {groupCounts.map(([groupName, count]) => (
              <Badge key={groupName} tone="neutral">
                {groupName}: {count}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}

      {error ? (
        <ErrorPanel error={error} onRetry={() => void reload()} context={t('nav.servers')} />
      ) : null}

      {!loading && !error && hosts.length === 0 ? (
        <Card>
          <ServerRackIllustration />
          <EmptyState
            icon="hosts"
            title={t('emptyStates.servers.title')}
            description={t('emptyStates.servers.description')}
            primaryAction={
              <Button
                type="button"
                variant="primary"
                onClick={() => void navigate('/integrations?wizard=add-server')}
              >
                Add your first server
              </Button>
            }
            secondaryAction={
              <Button type="button" onClick={() => dispatch(openHelpDrawer('hosts'))}>
                {t('emptyStates.servers.secondaryAction')}
              </Button>
            }
            sampleAction={
              <Button type="button" onClick={() => dispatch(setDataMode('demo'))}>
                {t('emptyStates.servers.sampleAction')}
              </Button>
            }
          />
        </Card>
      ) : !error || hosts.length > 0 ? (
        <DataTable
          label="Discovered hosts"
          columns={columns}
          queryKey={[
            'hosts-table',
            dataMode,
            search,
            activeFilters,
            includeSimulated,
            hosts.length,
            filtered.length,
            lastFetchedAt,
          ]}
          fetchPage={(page) => Promise.resolve(paginateArray(filtered, page, 50))}
          initialPage={!loading ? paginateArray(filtered, 0, 50) : undefined}
          enabled={!loading}
          isLoading={loading}
          height={520}
          rowHeight={effectiveDensity === 'compact' ? 36 : 44}
          density={effectiveDensity}
          virtualize={true}
          initialSkeletonRows={8}
          nextPageSkeletonRows={4}
          getRowId={(host) => host.host_id}
          onRowActivate={(host) => setSelectedHost(host)}
          enableColumnVisibility={true}
          columnVisibility={columnVisibility}
          onColumnVisibilityChange={setColumnVisibility}
          enableRowSelection={true}
          rowSelection={rowSelection}
          onRowSelectionChange={setRowSelection}
          toolbarExtras={toolbarExtras}
          emptyMessage="No hosts matched the current filter."
        />
      ) : null}

      <Drawer
        open={Boolean(selectedHost)}
        onClose={() => setSelectedHost(null)}
        title={selectedHost ? selectedHost.host_id : 'Host Details'}
        description={selectedHost?.os ?? 'Monitored host telemetry & drill-down'}
        side="right"
        footer={
          selectedHost ? (
            <div {...stylex.props(hostsStyles.drawerActions)}>
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  const id = selectedHost.host_id;
                  setSelectedHost(null);
                  void navigate(`/servers/${encodeURIComponent(id)}`);
                }}
              >
                View full details
              </Button>
              <Button
                type="button"
                onClick={() => drillTo(selectedHost.host_id, 'metrics')}
              >
                Open Metrics
              </Button>
              <Button type="button" onClick={() => drillTo(selectedHost.host_id, 'logs')}>
                Open Logs
              </Button>
            </div>
          ) : null
        }
      >
        {selectedHost ? (
          <div {...stylex.props(hostsStyles.drawerSection)}>
            <StatusPill
              status={hostStatusToKind(selectedHost.status)}
              label={statusToLabel(selectedHost.status, t)}
              pulse={selectedHost.status === 'online'}
            />

            {selectedHost.status === 'stale' || selectedHost.status === 'offline' ? (
              <div {...stylex.props(hostsStyles.notReportingBanner)}>
                <div>
                  <strong>
                    {t('servers.notReporting.notReportingTitle', {
                      minutes: String(notReportingMinutes),
                    })}
                  </strong>
                  <div>{t('servers.notReporting.notReportingCauses')}</div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => dispatch(openHelpDrawer('hosts'))}
                >
                  {t('servers.notReporting.troubleshootLink')}
                </Button>
              </div>
            ) : null}

            <div {...stylex.props(hostsStyles.metaGrid)}>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Host ID</span>
                <span {...stylex.props(hostsStyles.metaValue)}>{selectedHost.host_id}</span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Type</span>
                <span {...stylex.props(hostsStyles.metaValue)}>
                  {formatHostType(selectedHost.host_type)}
                </span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Source</span>
                <span {...stylex.props(hostsStyles.metaValue)}>
                  {selectedHost.source ?? 'agent'}
                </span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Agent Version</span>
                <span {...stylex.props(hostsStyles.metaValue)}>
                  {selectedHost.agent_version ?? 'n/a'}
                </span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>CPU / Mem / Disk</span>
                <span {...stylex.props(hostsStyles.metaValue)}>
                  {typeof selectedHost.cpu_pct === 'number' ? `${Math.round(selectedHost.cpu_pct)}%` : 'n/a'}
                  {' / '}
                  {typeof selectedHost.memory_pct === 'number'
                    ? `${Math.round(selectedHost.memory_pct)}%`
                    : 'n/a'}
                  {' / '}
                  {typeof selectedHost.disk_pct === 'number'
                    ? `${Math.round(selectedHost.disk_pct)}%`
                    : 'n/a'}
                </span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Last Seen</span>
                <span {...stylex.props(hostsStyles.metaValue)} title={selectedHost.last_seen}>
                  {selectedHost.last_seen}
                </span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Platform</span>
                <span {...stylex.props(hostsStyles.metaValue)}>
                  {selectedHost.os ?? 'n/a'}
                </span>
              </div>
              <div {...stylex.props(hostsStyles.metaCard)}>
                <span {...stylex.props(hostsStyles.metaLabel)}>Owner / Group</span>
                <span {...stylex.props(hostsStyles.metaValue)}>
                  {selectedHost.owner ?? 'n/a'} / {selectedHost.group ?? 'n/a'}
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </Drawer>

      <AddTagModal
        open={Boolean(tagModalHosts && tagModalHosts.length > 0)}
        onClose={() => setTagModalHosts(null)}
        hostIds={(tagModalHosts ?? []).map((h) => h.host_id)}
        existingTags={tagModalHosts?.length === 1 ? tagModalHosts[0].tags : undefined}
        initialGroup={tagModalHosts?.length === 1 ? tagModalHosts[0].group : undefined}
        initialOwner={tagModalHosts?.length === 1 ? tagModalHosts[0].owner : undefined}
        token={token}
        dataMode={dataMode}
        userRole={userRole}
        onSaved={() => {
          if (dataMode === 'live') void reload();
        }}
      />

      <MaintenanceWindowModal
        open={Boolean(maintTarget)}
        onClose={() => setMaintTarget(null)}
        targetType={maintTarget?.type ?? 'host'}
        targetValue={maintTarget?.value ?? ''}
        targetLabel={maintTarget?.label}
        token={token}
        dataMode={dataMode}
        userRole={userRole}
        onSaved={() => {
          if (dataMode === 'live') void reload();
        }}
      />

      <CsvImportExportModal
        open={csvModalOpen}
        onClose={() => setCsvModalOpen(false)}
        hosts={filtered}
        token={token}
        dataMode={dataMode}
        userRole={userRole}
        onImported={() => {
          if (dataMode === 'live') void reload();
        }}
      />

      <AgentManagementModal
        open={agentsModalOpen}
        onClose={() => setAgentsModalOpen(false)}
        hosts={hosts}
        token={token}
        dataMode={dataMode}
        userRole={userRole}
        onUpdated={() => {
          if (dataMode === 'live') void reload();
        }}
      />
    </div>
  );
}
