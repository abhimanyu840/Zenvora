import { useCallback, useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Link, useNavigate } from 'react-router';
import {
  Badge,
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
import { fetchStorageArrays, type StorageArraySummary } from '../storageApi';
import {
  resetStorageFilters,
  setSearchQuery,
  setSelectedArrayState,
  setSelectedArrayVendor,
  setSelectedSiteId,
} from '../storageSlice';
import { storageStyles } from '../storage.stylex';
import { formatCapacityBytes, formatPercent } from '../unitFormat';

export function StorageArraysView() {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const token = useAppSelector((s) => s.auth.token);
  const unitMode = useAppSelector((s) => s.storage?.capacityUnit ?? 'binary');
  const selectedSiteId = useAppSelector((s) => s.storage?.selectedSiteId ?? '');
  const selectedVendor = useAppSelector((s) => s.storage?.selectedArrayVendor ?? '');
  const selectedState = useAppSelector((s) => s.storage?.selectedArrayState ?? '');
  const searchQuery = useAppSelector((s) => s.storage?.searchQuery ?? '');

  const [arrays, setArrays] = useState<StorageArraySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        setArrays(getDemoStorageDataset().arrays);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStorageArrays(token, {}, signal);
        setArrays(res);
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
    for (const arr of arrays) {
      if (!seen.has(arr.site_id)) {
        seen.set(arr.site_id, arr.site_name || arr.site_id);
      }
    }
    return [
      { value: '', label: 'All Sites' },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [arrays]);

  const vendorOptions = useMemo(() => {
    const vendors = Array.from(new Set(arrays.map((a) => a.vendor).filter(Boolean))).sort();
    return [
      { value: '', label: 'All Vendors' },
      ...vendors.map((v) => ({ value: v, label: v })),
    ];
  }, [arrays]);

  const stateOptions = [
    { value: '', label: 'All States' },
    { value: 'ok', label: 'Healthy (ok)' },
    { value: 'warning', label: 'Warning' },
    { value: 'critical', label: 'Critical' },
    { value: 'unknown', label: 'Unknown' },
    { value: 'not_reporting', label: 'Not reporting' },
  ];

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return arrays.filter((arr) => {
      if (selectedSiteId && arr.site_id !== selectedSiteId) return false;
      if (selectedVendor && arr.vendor !== selectedVendor) return false;
      if (selectedState && arr.state !== selectedState) return false;
      if (q) {
        const hay = `${arr.name} ${arr.vendor} ${arr.model} ${arr.serial} ${arr.site_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [arrays, searchQuery, selectedSiteId, selectedState, selectedVendor]);

  const hasFilters = Boolean(selectedSiteId || selectedVendor || selectedState || searchQuery);

  return (
    <div {...stylex.props(storageStyles.page)}>
      <PageHeader
        title="Storage Arrays"
        description="Unified inventory of SAN, NAS, and NVMe-oF storage arrays across all sites."
        primaryAction={
          <Button variant="primary" onClick={() => navigate('/integrations')}>
            Onboard Storage Source
          </Button>
        }
      />

      <StorageSubNav showUnitToggle />

      <FilterBar
        aria-label="Filter storage arrays"
        actions={
          hasFilters ? (
            <Button size="sm" onClick={() => dispatch(resetStorageFilters())}>
              Clear filters
            </Button>
          ) : null
        }
      >
        <Select
          aria-label="Filter by site"
          value={selectedSiteId}
          options={siteOptions}
          onValueChange={(v) => dispatch(setSelectedSiteId(v))}
        />
        <Select
          aria-label="Filter by vendor"
          value={selectedVendor}
          options={vendorOptions}
          onValueChange={(v) => dispatch(setSelectedArrayVendor(v))}
        />
        <Select
          aria-label="Filter by state"
          value={selectedState}
          options={stateOptions}
          onValueChange={(v) => dispatch(setSelectedArrayState(v))}
        />
        <Input
          aria-label="Search arrays"
          placeholder="Search array, model, serial..."
          value={searchQuery}
          onChange={(e) => dispatch(setSearchQuery(e.target.value))}
        />
      </FilterBar>

      {loading ? (
        <TableSkeleton rows={5} label="Loading storage arrays" />
      ) : error ? (
        <ErrorPanel
          title="Unable to load storage arrays"
          error={error as Error}
          onRetry={() => void load()}
        />
      ) : arrays.length === 0 ? (
        <EmptyState
          icon="hosts"
          title="No storage arrays discovered"
          description="Add a storage source in Integrations to discover arrays, pools, ports, and volumes."
          primaryAction={
            <Button variant="primary" onClick={() => navigate('/integrations')}>
              Add Storage Source
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="search"
          title="No arrays match the current filters"
          description="Try clearing one or more filters to view all discovered storage arrays."
          primaryAction={
            <Button onClick={() => dispatch(resetStorageFilters())}>Reset Filters</Button>
          }
        />
      ) : (
        <TableRegion label="Storage arrays table">
          <thead>
            <tr>
              <th {...stylex.props(storageStyles.th)}>Array</th>
              <th {...stylex.props(storageStyles.th)}>Site</th>
              <th {...stylex.props(storageStyles.th)}>Vendor / Model</th>
              <th {...stylex.props(storageStyles.th)}>Serial / Firmware</th>
              <th {...stylex.props(storageStyles.th)}>State</th>
              <th {...stylex.props(storageStyles.th)}>Used / Usable</th>
              <th {...stylex.props(storageStyles.th)}>Pools / Ports</th>
              <th {...stylex.props(storageStyles.th)}>Issues</th>
              <th {...stylex.props(storageStyles.th)}>Last Seen</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((arr) => {
              const usedPct =
                arr.usable_bytes > 0 ? (arr.used_bytes / arr.usable_bytes) * 100 : null;
              return (
                <tr key={arr.id}>
                  <td {...stylex.props(storageStyles.td)}>
                    <Link
                      to={`/storage/arrays/${encodeURIComponent(arr.id)}`}
                      {...stylex.props(storageStyles.tableLink)}
                    >
                      {arr.name}
                    </Link>
                  </td>
                  <td {...stylex.props(storageStyles.td)}>{arr.site_name}</td>
                  <td {...stylex.props(storageStyles.td)}>
                    {arr.vendor} {arr.model}
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {arr.serial} · {arr.firmware}
                  </td>
                  <td {...stylex.props(storageStyles.td)}>
                    <StatusPill status={stateToStatusKind(arr.state)} />
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {formatCapacityBytes(arr.used_bytes, unitMode)} /{' '}
                    {formatCapacityBytes(arr.usable_bytes, unitMode)} ({formatPercent(usedPct)})
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {arr.pool_count}p / {arr.port_count}pt
                  </td>
                  <td {...stylex.props(storageStyles.td)}>
                    {arr.health_issue_count > 0 ? (
                      <Badge tone={arr.state === 'critical' ? 'crit' : 'warn'}>
                        {arr.health_issue_count}
                      </Badge>
                    ) : (
                      <Badge tone="ok">0</Badge>
                    )}
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {arr.last_seen ? new Date(arr.last_seen).toLocaleString() : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </TableRegion>
      )}
    </div>
  );
}
