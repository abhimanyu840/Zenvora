import { useCallback, useEffect, useMemo, useState } from 'react';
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
  PageHeader,
  Select,
  StatusPill,
  TableRegion,
  TableSkeleton,
} from '@zenvora/design-system';
import { useAppDispatch, useAppSelector } from '@zenvora/shell';
import { StorageSubNav, stateToStatusKind } from '../components/StorageSubNav';
import { getDemoStorageDataset } from '../demoFixtures';
import { fetchStorageInitiators, type StorageInitiatorItem } from '../storageApi';
import {
  resetStorageFilters,
  setSearchQuery,
  setSelectedSiteId,
} from '../storageSlice';
import { storageStyles } from '../storage.stylex';

type LoginFilter = '' | 'logged_in' | 'not_logged_in';

export function StorageInitiatorsView() {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const token = useAppSelector((s) => s.auth.token);
  const selectedSiteId = useAppSelector((s) => s.storage?.selectedSiteId ?? '');
  const searchQuery = useAppSelector((s) => s.storage?.searchQuery ?? '');

  const [protocolFilter, setProtocolFilter] = useState('');
  const [loginFilter, setLoginFilter] = useState<LoginFilter>('');
  const [initiators, setInitiators] = useState<StorageInitiatorItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        setInitiators(getDemoStorageDataset().initiators);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStorageInitiators(token, {}, signal);
        setInitiators(res);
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

  const siteOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of initiators) {
      if (!seen.has(item.site_id)) {
        seen.set(item.site_id, item.site_name || item.site_id);
      }
    }
    return [
      { value: '', label: 'All Sites' },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [initiators]);

  const protocolOptions = useMemo(() => {
    const base = new Set(['FC', 'iSCSI', 'NVMe-oF']);
    for (const item of initiators) {
      if (item.protocol) base.add(item.protocol);
    }
    return [
      { value: '', label: 'All Protocols' },
      ...Array.from(base).map((p) => ({ value: p, label: p })),
    ];
  }, [initiators]);

  const loginOptions = [
    { value: '', label: 'All Login States' },
    { value: 'logged_in', label: 'Logged In' },
    { value: 'not_logged_in', label: 'Not Logged In' },
  ];

  const staleCount = useMemo(
    () => initiators.filter((i) => i.state === 'not_reporting').length,
    [initiators],
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return initiators.filter((item) => {
      if (selectedSiteId && item.site_id !== selectedSiteId) return false;
      if (protocolFilter && item.protocol !== protocolFilter) return false;
      if (loginFilter === 'logged_in' && !item.logged_in) return false;
      if (loginFilter === 'not_logged_in' && item.logged_in) return false;
      if (q) {
        const hay = `${item.initiator_addr} ${item.protocol} ${item.access_group_name ?? ''} ${item.array_name} ${item.login_port_name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [initiators, loginFilter, protocolFilter, searchQuery, selectedSiteId]);

  const hasFilters = Boolean(
    selectedSiteId || protocolFilter || loginFilter || searchQuery,
  );

  const clearAllFilters = () => {
    setProtocolFilter('');
    setLoginFilter('');
    dispatch(resetStorageFilters());
  };

  return (
    <div {...stylex.props(storageStyles.page)}>
      <PageHeader
        title="Storage Initiators"
        description="Host WWPN, iSCSI IQN, and NVMe-oF NQN initiators with fabric login status and access group mapping."
        primaryAction={
          <Button variant="primary" onClick={() => navigate('/storage/paths')}>
            Paths & Access Triage
          </Button>
        }
      />

      <StorageSubNav />

      <FilterBar
        aria-label="Filter storage initiators"
        actions={
          hasFilters ? (
            <Button size="sm" onClick={clearAllFilters}>
              Clear filters
            </Button>
          ) : null
        }
      >
        <Select
          aria-label="Filter by protocol"
          value={protocolFilter}
          options={protocolOptions}
          onValueChange={setProtocolFilter}
        />
        <Select
          aria-label="Filter by login status"
          value={loginFilter}
          options={loginOptions}
          onValueChange={(v) => setLoginFilter(v as LoginFilter)}
        />
        <Select
          aria-label="Filter by site"
          value={selectedSiteId}
          options={siteOptions}
          onValueChange={(v) => dispatch(setSelectedSiteId(v))}
        />
        <Input
          aria-label="Search initiators"
          placeholder="Search WWPN, IQN, NQN, port..."
          value={searchQuery}
          onChange={(e) => dispatch(setSearchQuery(e.target.value))}
        />
      </FilterBar>

      {!loading && !error && staleCount > 0 ? (
        <Banner
          tone="warn"
          title={`${staleCount} initiator${staleCount === 1 ? '' : 's'} from stale collector sources`}
        >
          Login status for not-reporting arrays reflects the most recent successful inventory poll.
        </Banner>
      ) : null}

      {loading ? (
        <TableSkeleton rows={6} label="Loading storage initiators" />
      ) : error ? (
        <ErrorPanel
          title="Unable to load storage initiators"
          error={error as Error}
          onRetry={() => void load()}
        />
      ) : initiators.length === 0 ? (
        <EmptyState
          icon="hosts"
          title="No storage initiators discovered"
          description="Onboard a storage array source to discover host WWPN, IQN, and NQN initiators."
          primaryAction={
            <Button variant="primary" onClick={() => navigate('/integrations')}>
              Add Storage Source
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="search"
          title="No initiators match the current filters"
          description="Clear protocol, login status, site, or search filters to view all initiators."
          primaryAction={<Button onClick={clearAllFilters}>Reset Filters</Button>}
        />
      ) : (
        <TableRegion label="Storage initiators table">
          <thead>
            <tr>
              <th {...stylex.props(storageStyles.th)}>Initiator Address</th>
              <th {...stylex.props(storageStyles.th)}>Protocol</th>
              <th {...stylex.props(storageStyles.th)}>Login Status</th>
              <th {...stylex.props(storageStyles.th)}>Login Port</th>
              <th {...stylex.props(storageStyles.th)}>Access Group</th>
              <th {...stylex.props(storageStyles.th)}>Array</th>
              <th {...stylex.props(storageStyles.th)}>State</th>
              <th {...stylex.props(storageStyles.th)}>Last Seen</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((item) => (
              <tr key={item.id}>
                <td {...stylex.props(storageStyles.tdMono)}>{item.initiator_addr}</td>
                <td {...stylex.props(storageStyles.td)}>
                  <Badge tone="neutral">{item.protocol}</Badge>
                </td>
                <td {...stylex.props(storageStyles.td)}>
                  <Badge tone={item.logged_in ? 'ok' : 'crit'}>
                    {item.logged_in ? 'Logged In' : 'Not Logged In'}
                  </Badge>
                </td>
                <td {...stylex.props(storageStyles.tdMono)}>
                  {item.login_port_name ?? '—'}
                </td>
                <td {...stylex.props(storageStyles.td)}>
                  {item.access_group_name ?? 'Unlinked'}
                </td>
                <td {...stylex.props(storageStyles.td)}>
                  <Link
                    to={`/storage/arrays/${encodeURIComponent(item.array_id)}`}
                    {...stylex.props(storageStyles.tableLink)}
                  >
                    {item.array_name}
                  </Link>
                </td>
                <td {...stylex.props(storageStyles.td)}>
                  <StatusPill status={stateToStatusKind(item.state)} />
                </td>
                <td {...stylex.props(storageStyles.tdMono)}>
                  {item.last_seen ? new Date(item.last_seen).toLocaleString() : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </TableRegion>
      )}
    </div>
  );
}
