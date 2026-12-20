import { useCallback, useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Link } from 'react-router';
import {
  Badge,
  Button,
  EmptyState,
  ErrorPanel,
  FilterBar,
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
  buildCapacityExportUrl,
  fetchStorageCapacity,
  type ForecastStatus,
  type StoragePoolCapacityItem,
} from '../storageApi';
import { setSelectedSiteId } from '../storageSlice';
import { storageStyles } from '../storage.stylex';
import { formatCapacityBytes, formatPercent, getUnitFamilyLabel } from '../unitFormat';

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function forecastBadge(status: ForecastStatus): { tone: 'ok' | 'warn' | 'crit' | 'neutral'; label: string } {
  switch (status) {
    case 'ok':
      return { tone: 'ok', label: 'On Track' };
    case 'threshold_reached':
      return { tone: 'crit', label: 'Threshold Reached' };
    case 'unlimited':
      return { tone: 'neutral', label: 'Unlimited' };
    default:
      return { tone: 'warn', label: 'Insufficient History' };
  }
}

function formatForecastDays(days: number | null | undefined, status: ForecastStatus): string {
  if (status === 'insufficient_history' || days === null || days === undefined) {
    return 'insufficient_history';
  }
  if (days <= 0) {
    return '0d (reached)';
  }
  return `${Number(days.toFixed(1))}d`;
}

export function StorageCapacityView() {
  const dispatch = useAppDispatch();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const token = useAppSelector((s) => s.auth.token);
  const unitMode = useAppSelector((s) => s.storage?.capacityUnit ?? 'binary');
  const selectedSiteId = useAppSelector((s) => s.storage?.selectedSiteId ?? '');

  const [selectedArrayId, setSelectedArrayId] = useState('');
  const [pools, setPools] = useState<StoragePoolCapacityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        setPools(getDemoStorageDataset().capacityPools);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStorageCapacity(token, {}, signal);
        setPools(res);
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
    for (const p of pools) {
      if (!seen.has(p.site_id)) {
        seen.set(p.site_id, p.site_name || p.site_id);
      }
    }
    return [
      { value: '', label: 'All Sites' },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [pools]);

  const arrayOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of pools) {
      if (selectedSiteId && p.site_id !== selectedSiteId) continue;
      if (!seen.has(p.array_id)) {
        seen.set(p.array_id, p.array_name || p.array_id);
      }
    }
    return [
      { value: '', label: 'All Arrays' },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [pools, selectedSiteId]);

  const filtered = useMemo(() => {
    return pools.filter((p) => {
      if (selectedSiteId && p.site_id !== selectedSiteId) return false;
      if (selectedArrayId && p.array_id !== selectedArrayId) return false;
      return true;
    });
  }, [pools, selectedArrayId, selectedSiteId]);

  const handleExportCsv = async () => {
    setExportError(null);
    const filename = `storage-capacity-${selectedSiteId || 'all-sites'}.csv`;

    if (dataMode === 'demo') {
      const headers = [
        'Site',
        'Array',
        'Pool',
        'Tier',
        `Usable (${unitMode})`,
        `Used (${unitMode})`,
        'Used %',
        'Subscription Ratio',
        'Days to 80%',
        'Days to 95%',
        'Forecast Status',
      ];
      const rows = filtered.map((p) => [
        p.site_name,
        p.array_name,
        p.name,
        p.tier,
        formatCapacityBytes(p.usable_bytes, unitMode),
        formatCapacityBytes(p.used_bytes, unitMode),
        formatPercent(p.used_pct),
        p.subscription_ratio !== null ? `${p.subscription_ratio.toFixed(2)}x` : '',
        formatForecastDays(p.days_to_80_pct, p.forecast_status),
        formatForecastDays(p.days_to_95_pct, p.forecast_status),
        p.forecast_status,
      ]);
      const csv = [headers, ...rows]
        .map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(','))
        .join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    try {
      const url = buildCapacityExportUrl({
        siteId: selectedSiteId || undefined,
        arrayId: selectedArrayId || undefined,
        unit: unitMode,
      });
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        throw new Error(`CSV export failed (${res.status})`);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setExportError((err as Error).message || 'CSV export failed');
    }
  };

  return (
    <div {...stylex.props(storageStyles.page)}>
      <PageHeader
        title="Capacity & Growth Forecast"
        description={`Pool utilization, thin-provisioning subscription ratios, and deterministic runway in ${getUnitFamilyLabel(unitMode)}.`}
        primaryAction={
          <Button
            variant="primary"
            disabled={loading || filtered.length === 0}
            onClick={() => void handleExportCsv()}
          >
            Export CSV ({unitMode === 'binary' ? 'GiB/TiB' : 'GB/TB'})
          </Button>
        }
      />

      <StorageSubNav showUnitToggle />

      <FilterBar aria-label="Filter capacity pools">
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
      </FilterBar>

      {exportError ? (
        <ErrorPanel title="CSV export failed" error={exportError} />
      ) : null}

      {loading ? (
        <TableSkeleton rows={5} label="Loading storage capacity" />
      ) : error ? (
        <ErrorPanel
          title="Unable to load capacity forecast"
          error={error as Error}
          onRetry={() => void load()}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="metrics"
          title="No storage pool capacity data"
          description="Once storage pools are discovered and polled, capacity utilization and growth runway will appear here."
        />
      ) : (
        <TableRegion label="Storage pool capacity and growth forecast">
          <thead>
            <tr>
              <th {...stylex.props(storageStyles.th)}>Pool</th>
              <th {...stylex.props(storageStyles.th)}>Array</th>
              <th {...stylex.props(storageStyles.th)}>Site</th>
              <th {...stylex.props(storageStyles.th)}>Used / Usable</th>
              <th {...stylex.props(storageStyles.th)}>Used %</th>
              <th {...stylex.props(storageStyles.th)}>Subscription Ratio</th>
              <th {...stylex.props(storageStyles.th)}>Days to 80%</th>
              <th {...stylex.props(storageStyles.th)}>Days to 95%</th>
              <th {...stylex.props(storageStyles.th)}>Forecast</th>
              <th {...stylex.props(storageStyles.th)}>State</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((pool) => {
              const fb = forecastBadge(pool.forecast_status);
              return (
                <tr key={pool.pool_id}>
                  <td {...stylex.props(storageStyles.td)}>
                    <div>{pool.name}</div>
                    <div {...stylex.props(storageStyles.metaText)}>
                      {pool.tier} · {pool.pool_type}
                    </div>
                  </td>
                  <td {...stylex.props(storageStyles.td)}>
                    <Link
                      to={`/storage/arrays/${encodeURIComponent(pool.array_id)}`}
                      {...stylex.props(storageStyles.tableLink)}
                    >
                      {pool.array_name}
                    </Link>
                  </td>
                  <td {...stylex.props(storageStyles.td)}>{pool.site_name}</td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {formatCapacityBytes(pool.used_bytes, unitMode)} /{' '}
                    {formatCapacityBytes(pool.usable_bytes, unitMode)}
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {formatPercent(pool.used_pct)}
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {pool.is_unlimited || pool.subscription_limit === -1
                      ? `${pool.subscription_ratio?.toFixed(2) ?? '—'}x (Unlimited)`
                      : pool.subscription_ratio !== null
                        ? `${pool.subscription_ratio.toFixed(2)}x`
                        : '—'}
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {formatForecastDays(pool.days_to_80_pct, pool.forecast_status)}
                  </td>
                  <td {...stylex.props(storageStyles.tdMono)}>
                    {formatForecastDays(pool.days_to_95_pct, pool.forecast_status)}
                  </td>
                  <td {...stylex.props(storageStyles.td)}>
                    <Badge tone={fb.tone}>{fb.label}</Badge>
                  </td>
                  <td {...stylex.props(storageStyles.td)}>
                    <StatusPill status={stateToStatusKind(pool.state)} />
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
