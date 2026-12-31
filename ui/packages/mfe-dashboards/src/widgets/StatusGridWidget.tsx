import { useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { EmptyState } from '@zenvora/design-system';
import { useI18n } from '@zenvora/shell';
import type { DashboardHostItem } from '../dashboardsApi';
import { dashboardsStyles } from '../dashboards.stylex';

export const DEFAULT_STATUS_GRID_PAGE_SIZE = 100;

export interface StatusGridWidgetProps {
  title: string;
  hosts: DashboardHostItem[];
  metric?: 'cpu' | 'mem' | 'disk' | 'status';
  pageSize?: number;
}

type TileHealth = 'ok' | 'warn' | 'crit' | 'neutral';

function resolveTileHealth(status: string): TileHealth {
  const s = status.toLowerCase();
  if (s === 'online' || s === 'healthy' || s === 'ok') {
    return 'ok';
  }
  if (s === 'degraded' || s === 'warning' || s === 'warn') {
    return 'warn';
  }
  if (s === 'offline' || s === 'critical' || s === 'down' || s === 'error') {
    return 'crit';
  }
  return 'neutral';
}

function tileMetaLabel(host: DashboardHostItem, metric: 'cpu' | 'mem' | 'disk' | 'status'): string {
  if (metric === 'cpu' && typeof host.cpu_pct === 'number' && Number.isFinite(host.cpu_pct)) {
    return `CPU ${host.cpu_pct.toFixed(0)}%`;
  }
  if (metric === 'mem' && typeof host.mem_pct === 'number' && Number.isFinite(host.mem_pct)) {
    return `Mem ${host.mem_pct.toFixed(0)}%`;
  }
  if (metric === 'disk' && typeof host.disk_pct === 'number' && Number.isFinite(host.disk_pct)) {
    return `Disk ${host.disk_pct.toFixed(0)}%`;
  }
  return host.status;
}

export function StatusGridWidget({
  title,
  hosts,
  metric = 'status',
  pageSize = DEFAULT_STATUS_GRID_PAGE_SIZE,
}: StatusGridWidgetProps) {
  const { t } = useI18n();
  const safePageSize = Math.max(10, Math.min(200, Math.floor(pageSize)));
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [hosts]);

  const summary = useMemo(() => {
    let ok = 0;
    let warn = 0;
    let crit = 0;
    for (const h of hosts) {
      const health = resolveTileHealth(h.status);
      if (health === 'ok') ok += 1;
      else if (health === 'warn') warn += 1;
      else if (health === 'crit') crit += 1;
    }
    return { total: hosts.length, ok, warn, crit };
  }, [hosts]);

  const totalPages = Math.max(1, Math.ceil(hosts.length / safePageSize));
  const clampedPage = Math.max(0, Math.min(totalPages - 1, page));
  const startIdx = clampedPage * safePageSize;
  const endIdx = Math.min(hosts.length, startIdx + safePageSize);
  const pageHosts = useMemo(
    () => hosts.slice(startIdx, endIdx),
    [hosts, startIdx, endIdx],
  );

  if (hosts.length === 0) {
    return (
      <EmptyState
        title={t('dashboards.statusGrid.noData')}
        description={t('dashboards.statusGrid.noDataDescription')}
      />
    );
  }

  return (
    <div
      data-testid="status-grid-widget"
      aria-label={title}
      {...stylex.props(dashboardsStyles.statusGridRoot)}
    >
      <div
        data-testid="status-grid-summary"
        {...stylex.props(dashboardsStyles.statusGridSummary)}
      >
        <span>{t('dashboards.statusGrid.summaryTotal', { count: summary.total })}</span>
        <span>·</span>
        <span>{t('dashboards.statusGrid.summaryOnline', { count: summary.ok })}</span>
        <span>·</span>
        <span>{t('dashboards.statusGrid.summaryDegraded', { count: summary.warn })}</span>
        <span>·</span>
        <span>{t('dashboards.statusGrid.summaryOffline', { count: summary.crit })}</span>
      </div>

      <div
        role="list"
        aria-label={title}
        data-testid="status-grid-cells"
        {...stylex.props(dashboardsStyles.statusGridCells)}
      >
        {pageHosts.map((host) => {
          const health = resolveTileHealth(host.status);
          const toneStyle =
            health === 'ok'
              ? dashboardsStyles.statusGridTileOk
              : health === 'warn'
                ? dashboardsStyles.statusGridTileWarn
                : health === 'crit'
                  ? dashboardsStyles.statusGridTileCrit
                  : dashboardsStyles.statusGridTileNeutral;
          const meta = tileMetaLabel(host, metric);
          return (
            <a
              key={host.host_id}
              role="listitem"
              href={`#/servers/${encodeURIComponent(host.host_id)}`}
              title={`${host.hostname} — ${host.status}`}
              aria-label={`${host.hostname}: ${meta}`}
              data-testid={`status-tile-${host.host_id}`}
              data-health={health}
              {...stylex.props(dashboardsStyles.statusGridTile, toneStyle)}
            >
              <span {...stylex.props(dashboardsStyles.statusGridTileName)}>
                {host.hostname}
              </span>
              <span {...stylex.props(dashboardsStyles.statusGridTileMeta)}>
                {meta}
              </span>
            </a>
          );
        })}
      </div>

      {totalPages > 1 && (
        <div
          data-testid="status-grid-pager"
          {...stylex.props(dashboardsStyles.statusGridPager)}
        >
          <span>
            {t('dashboards.statusGrid.showingRange', {
              start: startIdx + 1,
              end: endIdx,
              total: hosts.length,
            })}
          </span>
          <div {...stylex.props(dashboardsStyles.toolbarGroup)}>
            <button
              type="button"
              disabled={clampedPage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              {...stylex.props(dashboardsStyles.miniBtn)}
            >
              {t('dashboards.statusGrid.previousPage')}
            </button>
            <span>
              {t('dashboards.statusGrid.pageLabel', {
                page: clampedPage + 1,
                totalPages,
              })}
            </span>
            <button
              type="button"
              disabled={clampedPage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              {...stylex.props(dashboardsStyles.miniBtn)}
            >
              {t('dashboards.statusGrid.nextPage')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
