import { useCallback, useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Link, useNavigate } from 'react-router';
import {
  Badge,
  Banner,
  Button,
  Card,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  KpiCard,
  PageHeader,
  StatusPill,
} from '@zenvora/design-system';
import { useAppSelector } from '@zenvora/shell';
import { StorageSubNav } from '../components/StorageSubNav';
import { getDemoStorageDataset } from '../demoFixtures';
import { fetchStorageOverview, type StorageOverviewResponse } from '../storageApi';
import '../storageSlice';
import { storageStyles } from '../storage.stylex';
import { formatCapacityBytes, formatPercent } from '../unitFormat';

export function StorageOverviewView() {
  const navigate = useNavigate();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const token = useAppSelector((s) => s.auth.token);
  const unitMode = useAppSelector((s) => s.storage?.capacityUnit ?? 'binary');

  const [overview, setOverview] = useState<StorageOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo') {
        setOverview(getDemoStorageDataset().overview);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStorageOverview(token, {}, signal);
        setOverview(res);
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

  const isEmpty =
    overview !== null && overview.totals.arrays === 0 && overview.sites.length === 0;

  return (
    <div {...stylex.props(storageStyles.page)}>
      <PageHeader
        title="Storage Overview"
        description="Multi-site array health, usable vs. virtual capacity, and collector freshness."
        primaryAction={
          !isEmpty ? (
            <Button variant="primary" onClick={() => navigate('/integrations')}>
              Onboard Storage Source
            </Button>
          ) : undefined
        }
      />

      <StorageSubNav showUnitToggle />

      {loading ? (
        <CardListSkeleton cards={3} label="Loading storage overview" />
      ) : error ? (
        <ErrorPanel
          title="Unable to load storage overview"
          error={error as Error}
          onRetry={() => void load()}
        />
      ) : isEmpty || !overview ? (
        <EmptyState
          icon="hosts"
          title="No storage arrays onboarded yet"
          description="Connect a Hitachi, NetApp ONTAP, Dell PowerStore, or Redfish/Swordfish storage source to begin collecting inventory, capacity, and multipathing health."
          primaryAction={
            <Button variant="primary" onClick={() => navigate('/integrations')}>
              Add Storage Source
            </Button>
          }
        />
      ) : (
        <>
          {overview.stale_sources.length > 0 ? (
            <Banner
              tone="warn"
              title={`${overview.stale_sources.length} storage collector source${overview.stale_sources.length === 1 ? '' : 's'} stale or not reporting`}
              actions={
                <Button size="sm" onClick={() => navigate('/integrations')}>
                  Inspect Sources
                </Button>
              }
            >
              {overview.stale_sources
                .map((s) => `${s.source_name} (${s.site_name} — ${s.poll_state})`)
                .join(', ')}
            </Banner>
          ) : null}

          <div {...stylex.props(storageStyles.kpiGrid)}>
            <KpiCard
              label="Raw Capacity"
              value={formatCapacityBytes(overview.totals.raw_bytes, unitMode)}
              subtitle={`${overview.totals.arrays} arrays · ${overview.totals.pools} pools`}
              icon="hosts"
            />
            <KpiCard
              label="Usable Capacity"
              value={formatCapacityBytes(overview.totals.usable_bytes, unitMode)}
              subtitle={`${overview.totals.volumes} volumes / LUNs`}
              icon="metrics"
            />
            <KpiCard
              label="Used Capacity"
              value={formatCapacityBytes(overview.totals.used_bytes, unitMode)}
              delta={
                overview.totals.usable_bytes > 0
                  ? formatPercent(
                      (overview.totals.used_bytes / overview.totals.usable_bytes) * 100,
                    )
                  : undefined
              }
              deltaTone="warn"
            />
            <KpiCard
              label="Free Capacity"
              value={formatCapacityBytes(overview.totals.free_bytes, unitMode)}
              subtitle={`${overview.totals.ports} ports · ${overview.totals.initiators} initiators`}
            />
            <KpiCard
              label="Virtual Allocated"
              value={formatCapacityBytes(overview.totals.virtual_alloc_bytes, unitMode)}
              subtitle={
                overview.totals.usable_bytes > 0
                  ? `Sub ratio ${(overview.totals.virtual_alloc_bytes / overview.totals.usable_bytes).toFixed(2)}x`
                  : undefined
              }
            />
          </div>

          <section aria-label="Site health summary">
            <div {...stylex.props(storageStyles.cardHeader)}>
              <h2 {...stylex.props(storageStyles.sectionTitle)}>Sites ({overview.sites.length})</h2>
              <Link to="/storage/arrays" {...stylex.props(storageStyles.tableLink)}>
                View all arrays →
              </Link>
            </div>
            <div {...stylex.props(storageStyles.siteGrid)}>
              {overview.sites.map((site) => {
                const usedPct =
                  site.usable_bytes > 0 ? (site.used_bytes / site.usable_bytes) * 100 : null;
                const siteStatus =
                  site.critical_arrays > 0
                    ? 'critical'
                    : site.degraded_arrays > 0 || site.stale_sources > 0
                      ? 'warning'
                      : 'healthy';
                return (
                  <Card key={site.site_id}>
                    <div {...stylex.props(storageStyles.cardHeader)}>
                      <div>
                        <h3 {...stylex.props(storageStyles.cardTitle)}>{site.site_name}</h3>
                        <p {...stylex.props(storageStyles.metaText)}>
                          {site.site_id} · {site.region}
                        </p>
                      </div>
                      <StatusPill status={siteStatus} />
                    </div>
                    <p {...stylex.props(storageStyles.bodyText)}>
                      Used {formatCapacityBytes(site.used_bytes, unitMode)} of{' '}
                      {formatCapacityBytes(site.usable_bytes, unitMode)} ({formatPercent(usedPct)})
                    </p>
                    <div {...stylex.props(storageStyles.metricRow)}>
                      <Badge tone="ok">{site.healthy_arrays} healthy</Badge>
                      {site.degraded_arrays > 0 ? (
                        <Badge tone="warn">{site.degraded_arrays} degraded</Badge>
                      ) : null}
                      {site.critical_arrays > 0 ? (
                        <Badge tone="crit">{site.critical_arrays} critical</Badge>
                      ) : null}
                      {site.stale_sources > 0 ? (
                        <Badge tone="warn">{site.stale_sources} stale</Badge>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
