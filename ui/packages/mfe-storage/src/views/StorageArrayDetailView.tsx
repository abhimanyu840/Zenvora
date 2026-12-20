import { useCallback, useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorPanel,
  KpiCard,
  PageHeader,
  StatusPill,
  TableRegion,
  TableSkeleton,
  Tabs,
} from '@zenvora/design-system';
import { ApiError, useAppSelector } from '@zenvora/shell';
import { StorageSubNav, stateToStatusKind } from '../components/StorageSubNav';
import { getDemoStorageDataset } from '../demoFixtures';
import { fetchStorageArrayDetail, type StorageArrayDetailResponse } from '../storageApi';
import { storageStyles } from '../storage.stylex';
import { formatCapacityBytes, formatPercent } from '../unitFormat';

type DetailTabId = 'pools' | 'ports' | 'access_groups' | 'volumes' | 'health';

export function StorageArrayDetailView() {
  const { arrayId } = useParams<{ arrayId: string }>();
  const navigate = useNavigate();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const token = useAppSelector((s) => s.auth.token);
  const unitMode = useAppSelector((s) => s.storage?.capacityUnit ?? 'binary');

  const [activeTab, setActiveTab] = useState<DetailTabId>('pools');
  const [detail, setDetail] = useState<StorageArrayDetailResponse | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!arrayId) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      if (dataMode === 'demo') {
        const dataset = getDemoStorageDataset();
        const found = dataset.arrayDetails[arrayId] ?? null;
        setDetail(found);
        setNotFound(!found);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      setNotFound(false);
      try {
        const res = await fetchStorageArrayDetail(arrayId, token, signal);
        setDetail(res);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err);
        }
      } finally {
        setLoading(false);
      }
    },
    [arrayId, dataMode, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const tabItems = detail
    ? [
        { id: 'pools', label: 'Pools', count: detail.pools.length },
        { id: 'ports', label: 'Ports', count: detail.ports.length },
        { id: 'access_groups', label: 'Access Groups', count: detail.access_groups.length },
        { id: 'volumes', label: 'Volumes / LUNs', count: detail.volumes.length },
        {
          id: 'health',
          label: 'Health & Changes',
          count: detail.health_states.length + detail.change_events.length,
        },
      ]
    : [];

  return (
    <div {...stylex.props(storageStyles.page)}>
      <Link to="/storage/arrays" {...stylex.props(storageStyles.backLink)}>
        ← Back to Storage Arrays
      </Link>

      <StorageSubNav showUnitToggle />

      {loading ? (
        <TableSkeleton rows={6} label="Loading storage array detail" />
      ) : notFound || !detail ? (
        <EmptyState
          icon="hosts"
          title="Storage array not found"
          description={`No storage array matching "${arrayId ?? ''}" was found in this tenant.`}
          primaryAction={
            <Button variant="primary" onClick={() => navigate('/storage/arrays')}>
              Return to Arrays
            </Button>
          }
        />
      ) : error ? (
        <ErrorPanel
          title="Unable to load array details"
          error={error as Error}
          onRetry={() => void load()}
        />
      ) : (
        <>
          <PageHeader
            title={detail.array.name}
            description={`${detail.array.vendor} ${detail.array.model} · Serial ${detail.array.serial} · Firmware ${detail.array.firmware} · Site ${detail.array.site_name}`}
            primaryAction={<StatusPill status={stateToStatusKind(detail.array.state)} />}
          />

          <div {...stylex.props(storageStyles.kpiGrid)}>
            <KpiCard
              label="Usable Capacity"
              value={formatCapacityBytes(detail.array.usable_bytes, unitMode)}
            />
            <KpiCard
              label="Used Capacity"
              value={formatCapacityBytes(detail.array.used_bytes, unitMode)}
              delta={
                detail.array.usable_bytes > 0
                  ? formatPercent(
                      (detail.array.used_bytes / detail.array.usable_bytes) * 100,
                    )
                  : undefined
              }
            />
            <KpiCard
              label="Free Capacity"
              value={formatCapacityBytes(detail.array.free_bytes, unitMode)}
            />
            <KpiCard
              label="Virtual Allocated"
              value={formatCapacityBytes(detail.array.virtual_alloc_bytes, unitMode)}
            />
          </div>

          <Tabs
            ariaLabel="Array inspection tabs"
            items={tabItems}
            activeId={activeTab}
            onChange={(id) => setActiveTab(id as DetailTabId)}
          />

          {activeTab === 'pools' ? (
            detail.pools.length === 0 ? (
              <EmptyState message="No storage pools reported for this array." />
            ) : (
              <TableRegion label="Array pools">
                <thead>
                  <tr>
                    <th {...stylex.props(storageStyles.th)}>Pool</th>
                    <th {...stylex.props(storageStyles.th)}>Tier / Type</th>
                    <th {...stylex.props(storageStyles.th)}>Used / Usable</th>
                    <th {...stylex.props(storageStyles.th)}>Virtual Alloc</th>
                    <th {...stylex.props(storageStyles.th)}>Subscription Limit</th>
                    <th {...stylex.props(storageStyles.th)}>State</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.pools.map((pool) => {
                    const usedPct =
                      pool.usable_bytes > 0 ? (pool.used_bytes / pool.usable_bytes) * 100 : null;
                    return (
                      <tr key={pool.id}>
                        <td {...stylex.props(storageStyles.td)}>{pool.name}</td>
                        <td {...stylex.props(storageStyles.td)}>
                          {pool.tier} · {pool.pool_type}
                        </td>
                        <td {...stylex.props(storageStyles.tdMono)}>
                          {formatCapacityBytes(pool.used_bytes, unitMode)} /{' '}
                          {formatCapacityBytes(pool.usable_bytes, unitMode)} (
                          {formatPercent(usedPct)})
                        </td>
                        <td {...stylex.props(storageStyles.tdMono)}>
                          {formatCapacityBytes(pool.virtual_alloc_bytes, unitMode)}
                        </td>
                        <td {...stylex.props(storageStyles.td)}>
                          {pool.is_unlimited || pool.subscription_limit === -1 ? (
                            <Badge tone="neutral">Unlimited</Badge>
                          ) : pool.subscription_limit !== null ? (
                            `${pool.subscription_limit}%`
                          ) : (
                            '—'
                          )}
                        </td>
                        <td {...stylex.props(storageStyles.td)}>
                          <StatusPill status={stateToStatusKind(pool.state)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </TableRegion>
            )
          ) : null}

          {activeTab === 'ports' ? (
            detail.ports.length === 0 ? (
              <EmptyState message="No front-end or back-end ports reported for this array." />
            ) : (
              <TableRegion label="Array ports">
                <thead>
                  <tr>
                    <th {...stylex.props(storageStyles.th)}>Port</th>
                    <th {...stylex.props(storageStyles.th)}>Protocol</th>
                    <th {...stylex.props(storageStyles.th)}>WWN / IQN</th>
                    <th {...stylex.props(storageStyles.th)}>Speed</th>
                    <th {...stylex.props(storageStyles.th)}>Link</th>
                    <th {...stylex.props(storageStyles.th)}>State</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.ports.map((port) => (
                    <tr key={port.id}>
                      <td {...stylex.props(storageStyles.td)}>{port.name}</td>
                      <td {...stylex.props(storageStyles.td)}>{port.protocol}</td>
                      <td {...stylex.props(storageStyles.tdMono)}>{port.wwn_or_iqn}</td>
                      <td {...stylex.props(storageStyles.tdMono)}>
                        {port.speed_gbps !== null ? `${port.speed_gbps} Gbps` : '—'}
                      </td>
                      <td {...stylex.props(storageStyles.td)}>
                        <Badge tone={port.link_state === 'up' ? 'ok' : 'crit'}>
                          {port.link_state}
                        </Badge>
                      </td>
                      <td {...stylex.props(storageStyles.td)}>
                        <StatusPill status={stateToStatusKind(port.state)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableRegion>
            )
          ) : null}

          {activeTab === 'access_groups' ? (
            detail.access_groups.length === 0 ? (
              <EmptyState message="No host access groups reported for this array." />
            ) : (
              <TableRegion label="Array access groups">
                <thead>
                  <tr>
                    <th {...stylex.props(storageStyles.th)}>Access Group</th>
                    <th {...stylex.props(storageStyles.th)}>Kind</th>
                    <th {...stylex.props(storageStyles.th)}>OS Personality</th>
                    <th {...stylex.props(storageStyles.th)}>Active / Configured Paths</th>
                    <th {...stylex.props(storageStyles.th)}>LUNs / Initiators</th>
                    <th {...stylex.props(storageStyles.th)}>State</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.access_groups.map((ag) => (
                    <tr key={ag.id}>
                      <td {...stylex.props(storageStyles.td)}>{ag.name}</td>
                      <td {...stylex.props(storageStyles.td)}>{ag.vendor_kind}</td>
                      <td {...stylex.props(storageStyles.td)}>{ag.os_personality}</td>
                      <td {...stylex.props(storageStyles.tdMono)}>
                        {ag.active_paths} / {ag.configured_paths}
                      </td>
                      <td {...stylex.props(storageStyles.tdMono)}>
                        {ag.mapped_volume_count} LUNs · {ag.initiator_count} init
                      </td>
                      <td {...stylex.props(storageStyles.td)}>
                        <StatusPill status={stateToStatusKind(ag.state)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableRegion>
            )
          ) : null}

          {activeTab === 'volumes' ? (
            detail.volumes.length === 0 ? (
              <EmptyState message="No volumes or LUNs reported for this array." />
            ) : (
              <TableRegion label="Array volumes and LUNs">
                <thead>
                  <tr>
                    <th {...stylex.props(storageStyles.th)}>Volume / LUN</th>
                    <th {...stylex.props(storageStyles.th)}>External ID</th>
                    <th {...stylex.props(storageStyles.th)}>WWN</th>
                    <th {...stylex.props(storageStyles.th)}>Capacity</th>
                    <th {...stylex.props(storageStyles.th)}>Used</th>
                    <th {...stylex.props(storageStyles.th)}>Mapped</th>
                    <th {...stylex.props(storageStyles.th)}>State</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.volumes.map((vol) => (
                    <tr key={vol.id}>
                      <td {...stylex.props(storageStyles.td)}>{vol.name}</td>
                      <td {...stylex.props(storageStyles.tdMono)}>{vol.external_id}</td>
                      <td {...stylex.props(storageStyles.tdMono)}>{vol.wwn}</td>
                      <td {...stylex.props(storageStyles.tdMono)}>
                        {formatCapacityBytes(vol.capacity_bytes, unitMode)}
                      </td>
                      <td {...stylex.props(storageStyles.tdMono)}>
                        {formatCapacityBytes(vol.used_bytes, unitMode)}
                      </td>
                      <td {...stylex.props(storageStyles.tdMono)}>{vol.mapped_count}</td>
                      <td {...stylex.props(storageStyles.td)}>
                        <StatusPill status={stateToStatusKind(vol.state)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableRegion>
            )
          ) : null}

          {activeTab === 'health' ? (
            <div {...stylex.props(storageStyles.listStack)}>
              <Card>
                <div {...stylex.props(storageStyles.cardHeader)}>
                  <h3 {...stylex.props(storageStyles.cardTitle)}>
                    Active Health States ({detail.health_states.length})
                  </h3>
                </div>
                {detail.health_states.length === 0 ? (
                  <p {...stylex.props(storageStyles.bodyText)}>No active storage health issues.</p>
                ) : (
                  <div {...stylex.props(storageStyles.listStack)}>
                    {detail.health_states.map((hs) => (
                      <div key={hs.id} {...stylex.props(storageStyles.listItem)}>
                        <div {...stylex.props(storageStyles.cardHeader)}>
                          <strong>
                            [{hs.rule_id}] {hs.summary}
                          </strong>
                          <StatusPill status={stateToStatusKind(hs.severity)} />
                        </div>
                        <p {...stylex.props(storageStyles.bodyText)}>{hs.detail}</p>
                        <p {...stylex.props(storageStyles.metaText)}>
                          {hs.entity_type}: {hs.entity_name ?? hs.entity_id} · Last seen{' '}
                          {new Date(hs.last_seen).toLocaleString()}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card>
                <div {...stylex.props(storageStyles.cardHeader)}>
                  <h3 {...stylex.props(storageStyles.cardTitle)}>
                    Change Timeline ({detail.change_events.length})
                  </h3>
                </div>
                {detail.change_events.length === 0 ? (
                  <p {...stylex.props(storageStyles.bodyText)}>No recent configuration changes.</p>
                ) : (
                  <div {...stylex.props(storageStyles.listStack)}>
                    {detail.change_events.map((ev) => (
                      <div key={ev.id} {...stylex.props(storageStyles.listItem)}>
                        <div {...stylex.props(storageStyles.cardHeader)}>
                          <strong>{ev.summary}</strong>
                          <Badge tone="neutral">{ev.event_type}</Badge>
                        </div>
                        <p {...stylex.props(storageStyles.metaText)}>
                          {ev.actor} · {new Date(ev.occurred_at).toLocaleString()}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
