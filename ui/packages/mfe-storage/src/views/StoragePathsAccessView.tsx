import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Link, useNavigate } from 'react-router';
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorPanel,
  FilterBar,
  Input,
  KpiCard,
  PageHeader,
  Select,
  StatusPill,
  TableRegion,
  TableSkeleton,
} from '@zenvora/design-system';
import { useAppDispatch, useAppSelector } from '@zenvora/shell';
import { StorageSubNav, stateToStatusKind } from '../components/StorageSubNav';
import { getDemoStorageDataset } from '../demoFixtures';
import {
  fetchStoragePaths,
  type PathTriageStatus,
  type StoragePathAccessItem,
} from '../storageApi';
import {
  resetStorageFilters,
  setSearchQuery,
  setSelectedPathTriage,
  setSelectedSiteId,
} from '../storageSlice';
import { storageStyles } from '../storage.stylex';
import { formatCapacityBytes } from '../unitFormat';

const localStyles = stylex.create({
  triagePanel: {
    padding: '12px 16px',
    backgroundColor: 'rgba(255, 255, 255, 0.02)',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  triageColumns: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: '12px',
  },
  stepList: {
    marginTop: '4px',
    marginBottom: 0,
    paddingLeft: '18px',
    fontSize: '12px',
    lineHeight: 1.5,
  },
});

function classifyPathTriage(item: StoragePathAccessItem): PathTriageStatus {
  if (
    item.triage_status === 'healthy' ||
    item.triage_status === 'degraded' ||
    item.triage_status === 'no_active_paths' ||
    item.triage_status === 'unlinked'
  ) {
    return item.triage_status;
  }
  if (item.active_paths === 0) return 'no_active_paths';
  if (item.initiator_count === 0) return 'unlinked';
  if (item.active_paths < item.configured_paths) return 'degraded';
  return 'healthy';
}

function getDerivedRemediationSteps(
  item: StoragePathAccessItem,
  triage: PathTriageStatus,
): string[] {
  if (item.remediation_steps && item.remediation_steps.length > 0) {
    return item.remediation_steps;
  }
  switch (triage) {
    case 'no_active_paths':
      return [
        `Verify host connectivity and initiator logins for ${item.name} (${item.os_personality}).`,
        `Check fabric zoning and target ports on ${item.array_name}; confirm whether mapped LUNs are still active before retiring.`,
      ];
    case 'degraded':
      return [
        `Inspect offline initiator/fabric path (${item.active_paths}/${item.configured_paths} active) for ${item.name}.`,
        `Verify redundant SAN switch zones and SFP transceiver link state on ${item.array_name}.`,
      ];
    case 'unlinked':
      return [
        `Confirm whether ${item.name} has been decommissioned or if collector discovery is stale on ${item.array_name}.`,
        `Verify initiator WWPN/IQN registration in ${item.vendor_kind} ${item.name} before mapping new volumes.`,
      ];
    default:
      return ['All configured multipathing links are active and logged in. No action required.'];
  }
}

function triageBadge(triage: PathTriageStatus): {
  tone: 'ok' | 'warn' | 'crit' | 'neutral';
  label: string;
} {
  switch (triage) {
    case 'healthy':
      return { tone: 'ok', label: 'Healthy' };
    case 'degraded':
      return { tone: 'warn', label: 'Degraded' };
    case 'no_active_paths':
      return { tone: 'crit', label: 'Zero Active Paths' };
    case 'unlinked':
      return { tone: 'neutral', label: 'Unlinked Initiators' };
  }
}

const TRIAGE_PILLS: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: 'All' },
  { id: 'degraded', label: 'Degraded' },
  { id: 'no_active_paths', label: 'Zero Active Paths' },
  { id: 'unlinked', label: 'Unlinked Initiators' },
];

export function StoragePathsAccessView() {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const token = useAppSelector((s) => s.auth.token);
  const unitMode = useAppSelector((s) => s.storage?.capacityUnit ?? 'binary');
  const selectedSiteId = useAppSelector((s) => s.storage?.selectedSiteId ?? '');
  const selectedTriage = useAppSelector((s) => s.storage?.selectedPathTriage ?? '');
  const searchQuery = useAppSelector((s) => s.storage?.searchQuery ?? '');

  const [selectedArrayId, setSelectedArrayId] = useState('');
  const [paths, setPaths] = useState<StoragePathAccessItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [expandedHealthyIds, setExpandedHealthyIds] = useState<Record<string, boolean>>({});

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        setPaths(getDemoStorageDataset().paths);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStoragePaths(token, {}, signal);
        setPaths(res);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setError(err);
      } finally {
        setLoading(false);
      }
    },
    [dataMode, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const counts = useMemo(() => {
    let healthy = 0;
    let degraded = 0;
    let zeroActive = 0;
    let unlinked = 0;
    let stale = 0;
    for (const item of paths) {
      const triage = classifyPathTriage(item);
      if (triage === 'healthy') healthy += 1;
      if (triage === 'degraded') degraded += 1;
      if (triage === 'no_active_paths') zeroActive += 1;
      if (triage === 'unlinked') unlinked += 1;
      if (item.state === 'not_reporting') stale += 1;
    }
    return { healthy, degraded, zeroActive, unlinked, stale };
  }, [paths]);

  const siteOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of paths) {
      if (!seen.has(p.site_id)) {
        seen.set(p.site_id, p.site_name || p.site_id);
      }
    }
    return [
      { value: '', label: 'All Sites' },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [paths]);

  const arrayOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of paths) {
      if (selectedSiteId && p.site_id !== selectedSiteId) continue;
      if (!seen.has(p.array_id)) {
        seen.set(p.array_id, p.array_name || p.array_id);
      }
    }
    return [
      { value: '', label: 'All Arrays' },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [paths, selectedSiteId]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return paths.filter((item) => {
      if (selectedSiteId && item.site_id !== selectedSiteId) return false;
      if (selectedArrayId && item.array_id !== selectedArrayId) return false;
      const triage = classifyPathTriage(item);
      if (selectedTriage && triage !== selectedTriage) return false;
      if (q) {
        const lunNames = item.sample_luns.map((l) => l.name).join(' ');
        const initAddrs = item.initiators.map((i) => i.initiator_addr).join(' ');
        const hay = `${item.name} ${item.array_name} ${item.vendor_kind} ${item.os_personality} ${lunNames} ${initAddrs}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [paths, searchQuery, selectedArrayId, selectedSiteId, selectedTriage]);

  const hasFilters = Boolean(
    selectedSiteId || selectedArrayId || selectedTriage || searchQuery,
  );

  const isExpanded = (item: StoragePathAccessItem, triage: PathTriageStatus): boolean => {
    if (triage === 'healthy') {
      return Boolean(expandedHealthyIds[item.access_group_id]);
    }
    return !collapsedIds[item.access_group_id];
  };

  const toggleExpand = (item: StoragePathAccessItem, triage: PathTriageStatus) => {
    if (triage === 'healthy') {
      setExpandedHealthyIds((prev) => ({
        ...prev,
        [item.access_group_id]: !prev[item.access_group_id],
      }));
    } else {
      setCollapsedIds((prev) => ({
        ...prev,
        [item.access_group_id]: !prev[item.access_group_id],
      }));
    }
  };

  return (
    <div {...stylex.props(storageStyles.page)}>
      <PageHeader
        title="Paths & Access Triage"
        description="OneView-parity host group, igroup, and storage group multipathing health with non-destructive remediation."
        primaryAction={
          <Button variant="primary" onClick={() => navigate('/integrations')}>
            Storage Sources
          </Button>
        }
      />

      <StorageSubNav showUnitToggle />

      <div {...stylex.props(storageStyles.kpiGrid)} aria-label="Path triage summary">
        <KpiCard
          label="Healthy"
          value={String(counts.healthy)}
          subtitle="All configured paths active"
        />
        <KpiCard
          label="Degraded"
          value={String(counts.degraded)}
          subtitle="Active paths < configured"
          deltaTone={counts.degraded > 0 ? 'warn' : undefined}
        />
        <KpiCard
          label="Zero Active Paths"
          value={String(counts.zeroActive)}
          subtitle="Active paths === 0"
          deltaTone={counts.zeroActive > 0 ? 'crit' : undefined}
        />
        <KpiCard
          label="Unlinked Initiators"
          value={String(counts.unlinked)}
          subtitle="No linked host initiators"
        />
      </div>

      <div {...stylex.props(storageStyles.pillGroup)} role="group" aria-label="Path triage filter">
        {TRIAGE_PILLS.map((pill) => {
          const active = selectedTriage === pill.id;
          return (
            <button
              key={pill.id || 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => dispatch(setSelectedPathTriage(pill.id))}
              {...stylex.props(
                storageStyles.navLink,
                active && storageStyles.navLinkActive,
              )}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      <FilterBar
        aria-label="Filter paths and access groups"
        actions={
          hasFilters ? (
            <Button
              size="sm"
              onClick={() => {
                setSelectedArrayId('');
                dispatch(resetStorageFilters());
              }}
            >
              Clear filters
            </Button>
          ) : null
        }
      >
        <Select
          aria-label="Filter by site"
          value={selectedSiteId}
          options={siteOptions}
          onValueChange={(v) => {
            dispatch(setSelectedSiteId(v));
            setSelectedArrayId('');
          }}
        />
        <Select
          aria-label="Filter by array"
          value={selectedArrayId}
          options={arrayOptions}
          onValueChange={setSelectedArrayId}
        />
        <Input
          aria-label="Search access groups"
          placeholder="Search group, array, LUN, initiator..."
          value={searchQuery}
          onChange={(e) => dispatch(setSearchQuery(e.target.value))}
        />
      </FilterBar>

      {!loading && !error && counts.stale > 0 ? (
        <Banner
          tone="warn"
          title={`${counts.stale} access group${counts.stale === 1 ? '' : 's'} reporting stale collector state`}
        >
          Path and initiator login counts for not-reporting arrays reflect the last successful poll.
        </Banner>
      ) : null}

      {loading ? (
        <TableSkeleton rows={5} label="Loading paths and access groups" />
      ) : error ? (
        <ErrorPanel
          title="Unable to load paths & access triage"
          error={error as Error}
          onRetry={() => void load()}
        />
      ) : paths.length === 0 ? (
        <EmptyState
          icon="hosts"
          title="No host access groups discovered"
          description="Onboard a storage array source to inspect HostGroups, igroups, mapped LUNs, and multipathing health."
          primaryAction={
            <Button variant="primary" onClick={() => navigate('/integrations')}>
              Add Storage Source
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="search"
          title="No access groups match the current triage filter"
          description="Clear the active triage or search filter to inspect all access groups."
          primaryAction={
            <Button
              onClick={() => {
                setSelectedArrayId('');
                dispatch(resetStorageFilters());
              }}
            >
              Reset Filters
            </Button>
          }
        />
      ) : (
        <TableRegion label="Paths and access groups table">
          <thead>
            <tr>
              <th {...stylex.props(storageStyles.th)}>Access Group</th>
              <th {...stylex.props(storageStyles.th)}>Array</th>
              <th {...stylex.props(storageStyles.th)}>Vendor Kind</th>
              <th {...stylex.props(storageStyles.th)}>OS Personality</th>
              <th {...stylex.props(storageStyles.th)}>Paths (Active / Config)</th>
              <th {...stylex.props(storageStyles.th)}>Mapped LUNs</th>
              <th {...stylex.props(storageStyles.th)}>Initiators</th>
              <th {...stylex.props(storageStyles.th)}>Triage</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((item) => {
              const triage = classifyPathTriage(item);
              const badge = triageBadge(triage);
              const expanded = isExpanded(item, triage);
              const steps = getDerivedRemediationSteps(item, triage);

              return (
                <Fragment key={item.access_group_id}>
                  <tr>
                    <td {...stylex.props(storageStyles.td)}>
                      <div>{item.name}</div>
                      <div {...stylex.props(storageStyles.metaText)}>{item.site_name}</div>
                    </td>
                    <td {...stylex.props(storageStyles.td)}>
                      <Link
                        to={`/storage/arrays/${encodeURIComponent(item.array_id)}`}
                        {...stylex.props(storageStyles.tableLink)}
                      >
                        {item.array_name}
                      </Link>
                    </td>
                    <td {...stylex.props(storageStyles.tdMono)}>{item.vendor_kind}</td>
                    <td {...stylex.props(storageStyles.td)}>{item.os_personality}</td>
                    <td {...stylex.props(storageStyles.tdMono)}>
                      <div {...stylex.props(storageStyles.pillGroup)}>
                        <span>
                          {item.active_paths} / {item.configured_paths}
                        </span>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                        <StatusPill status={stateToStatusKind(item.state)} />
                      </div>
                    </td>
                    <td {...stylex.props(storageStyles.tdMono)}>
                      <div>{item.mapped_volume_count} LUNs</div>
                      {item.sample_luns.length > 0 ? (
                        <div {...stylex.props(storageStyles.metaText)}>
                          {item.sample_luns.map((l) => l.name).join(', ')}
                        </div>
                      ) : null}
                    </td>
                    <td {...stylex.props(storageStyles.tdMono)}>
                      {item.logged_in_initiator_count} / {item.initiator_count} logged in
                    </td>
                    <td {...stylex.props(storageStyles.td)}>
                      <Button
                        size="sm"
                        onClick={() => toggleExpand(item, triage)}
                        aria-expanded={expanded}
                      >
                        {expanded ? 'Hide Triage' : 'Inspect Triage'}
                      </Button>
                    </td>
                  </tr>
                  {expanded ? (
                    <tr>
                      <td colSpan={8} {...stylex.props(storageStyles.td)}>
                        <div {...stylex.props(localStyles.triagePanel)}>
                          <div {...stylex.props(localStyles.triageColumns)}>
                            <div>
                              <strong {...stylex.props(storageStyles.bodyText)}>
                                Non-Destructive Remediation Guidance ({item.name})
                              </strong>
                              <ol {...stylex.props(localStyles.stepList)}>
                                {steps.map((step, idx) => (
                                  <li key={idx}>{step}</li>
                                ))}
                              </ol>
                            </div>
                            <div>
                              <strong {...stylex.props(storageStyles.bodyText)}>
                                Mapped LUNs ({item.mapped_volume_count})
                              </strong>
                              {item.sample_luns.length === 0 ? (
                                <p {...stylex.props(storageStyles.metaText)}>No sample LUNs reported.</p>
                              ) : (
                                <ul {...stylex.props(localStyles.stepList)}>
                                  {item.sample_luns.map((lun) => (
                                    <li key={lun.id}>
                                      {lun.name}
                                      {lun.capacity_bytes !== undefined
                                        ? ` (${formatCapacityBytes(lun.capacity_bytes, unitMode)})`
                                        : ''}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            <div>
                              <strong {...stylex.props(storageStyles.bodyText)}>
                                Linked Initiators ({item.initiator_count})
                              </strong>
                              {item.initiators.length === 0 ? (
                                <p {...stylex.props(storageStyles.metaText)}>
                                  No initiators linked to this access group.
                                </p>
                              ) : (
                                <ul {...stylex.props(localStyles.stepList)}>
                                  {item.initiators.map((init) => (
                                    <li key={init.id}>
                                      {init.initiator_addr} · {init.protocol} ·{' '}
                                      {init.logged_in
                                        ? `Logged in (${init.login_port_name ?? 'port unknown'})`
                                        : 'Not logged in'}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </TableRegion>
      )}
    </div>
  );
}
