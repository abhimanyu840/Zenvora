import { useCallback, useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  Select,
  StatusPill,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import { ForecastChart } from '../charts/ForecastChart';
import { DEMO_CAPACITY } from '../demoData';
import {
  listCapacityForecasts,
  type CapacityForecastItem,
  type CapacityMetricKind,
  type ForecastStatus,
} from '../serviceHealthApi';

const styles = stylex.create({
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  controlsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: tokens.spaceSm,
  },
  controlGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: '140px',
  },
  controlLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  provenanceNote: {
    fontSize: '12px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
    paddingBlock: '6px',
    paddingInline: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
    gap: tokens.spaceMd,
  },
  cardBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  cardHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  titleBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
  },
  hostTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
  },
  metricSubtitle: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  headline: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  statsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: tokens.spaceSm,
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgCanvas,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  statCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  statLabel: {
    fontSize: '11px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  statValue: {
    fontSize: '13px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  footerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  fitNote: {
    fontSize: '11px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
});

const METRIC_LABELS: Record<CapacityMetricKind, string> = {
  disk: 'Disk Utilization',
  cpu: 'CPU Utilization',
  memory: 'Memory Utilization',
};

function statusTone(status: ForecastStatus): StatusPillTone {
  if (status === 'critical') return 'crit';
  if (status === 'warning') return 'warn';
  if (status === 'healthy' || status === 'stable') return 'ok';
  return 'neutral';
}

function statusLabel(status: ForecastStatus): string {
  if (status === 'critical') return 'Critical';
  if (status === 'warning') return 'Warning';
  if (status === 'healthy') return 'Healthy';
  if (status === 'stable') return 'Stable';
  return 'Insufficient data';
}

function formatForecastHeadline(item: CapacityForecastItem): string {
  if (item.summary_text && item.summary_text.trim().length > 0) {
    return item.summary_text;
  }
  if (item.status === 'insufficient_data') {
    return 'Not enough historical data';
  }
  if (item.current_pct !== null && item.current_pct >= 100) {
    return 'Already at capacity';
  }
  if (item.days_to_full !== null) {
    const label = item.metric.charAt(0).toUpperCase() + item.metric.slice(1);
    const days = Math.round(item.days_to_full);
    if (item.days_to_full_low !== null && item.days_to_full_high !== null) {
      return `${label} full in ~${days} days (range ${Math.round(item.days_to_full_low)}–${Math.round(item.days_to_full_high)} days)`;
    }
    return `${label} full in ~${days} days`;
  }
  return 'Usage is flat or decreasing';
}

export function CapacityTab() {
  const token = useAppSelector((state) => state.auth.token);
  const dataMode = useAppSelector((state) => state.uiShell.dataMode);
  const isDemo = dataMode === 'demo';

  const [metric, setMetric] = useState<CapacityMetricKind>('disk');
  const [windowDays, setWindowDays] = useState<7 | 14 | 30>(14);
  const [horizonDays, setHorizonDays] = useState<14 | 30 | 60 | 90>(30);
  const [forecasts, setForecasts] = useState<CapacityForecastItem[]>([]);
  const [metricName, setMetricName] = useState<string>('');
  const [expandedHost, setExpandedHost] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof serializeApiError> | null>(null);

  const loadForecasts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = isDemo
        ? { ...DEMO_CAPACITY, metric, window_days: windowDays, horizon_days: horizonDays }
        : await listCapacityForecasts(token, {
            metric,
            windowDays,
            horizonDays,
          });
      const items = Array.isArray(res.forecasts) ? res.forecasts : [];
      setForecasts(items);
      setMetricName(res.metric_name ?? '');
      const firstChartable = items.find(
        (item) => item.status !== 'insufficient_data' && item.projection.length > 0,
      );
      setExpandedHost((prev) => {
        if (prev && items.some((i) => i.host_id === prev)) {
          return prev;
        }
        return firstChartable ? firstChartable.host_id : (items[0]?.host_id ?? null);
      });
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setLoading(false);
    }
  }, [token, metric, windowDays, horizonDays, isDemo]);

  useEffect(() => {
    void loadForecasts();
  }, [loadForecasts]);

  const insufficientCount = useMemo(
    () => forecasts.filter((f) => f.status === 'insufficient_data').length,
    [forecasts],
  );

  return (
    <>
      <div {...stylex.props(styles.toolbar)}>
        <div {...stylex.props(styles.controlsRow)}>
          <div {...stylex.props(styles.controlGroup)}>
            <label htmlFor="capacity-metric-select" {...stylex.props(styles.controlLabel)}>
              Metric
            </label>
            <Select
              id="capacity-metric-select"
              aria-label="Capacity metric"
              value={metric}
              onChange={(e) => setMetric(e.target.value as CapacityMetricKind)}
            >
              <option value="disk">Disk</option>
              <option value="cpu">CPU</option>
              <option value="memory">Memory</option>
            </Select>
          </div>

          <div {...stylex.props(styles.controlGroup)}>
            <label htmlFor="capacity-window-select" {...stylex.props(styles.controlLabel)}>
              Lookback Window
            </label>
            <Select
              id="capacity-window-select"
              aria-label="Lookback window"
              value={String(windowDays)}
              onChange={(e) => setWindowDays(Number(e.target.value) as 7 | 14 | 30)}
            >
              <option value="7">7 days</option>
              <option value="14">14 days</option>
              <option value="30">30 days</option>
            </Select>
          </div>

          <div {...stylex.props(styles.controlGroup)}>
            <label htmlFor="capacity-horizon-select" {...stylex.props(styles.controlLabel)}>
              Forecast Horizon
            </label>
            <Select
              id="capacity-horizon-select"
              aria-label="Forecast horizon"
              value={String(horizonDays)}
              onChange={(e) => setHorizonDays(Number(e.target.value) as 14 | 30 | 60 | 90)}
            >
              <option value="14">14 days</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
              <option value="90">90 days</option>
            </Select>
          </div>

          <Badge tone="neutral">{METRIC_LABELS[metric]}</Badge>
          {metricName ? <Badge tone="neutral">{metricName}</Badge> : null}
        </div>

        <Button
          type="button"
          variant="secondary"
          onClick={() => void loadForecasts()}
        >
          Refresh
        </Button>
      </div>

      <div {...stylex.props(styles.provenanceNote)}>
        Deterministic OLS linear regression over real ClickHouse host telemetry with 95%
        confidence intervals. Hosts without sufficient history report &quot;Not enough
        historical data&quot;.
        {insufficientCount > 0
          ? ` (${insufficientCount} host${insufficientCount === 1 ? '' : 's'} awaiting history)`
          : ''}
      </div>

      {error ? (
        <ErrorPanel
          error={error}
          title="Unable to load capacity forecasts"
          onRetry={() => void loadForecasts()}
        />
      ) : null}

      {loading ? <CardListSkeleton cards={3} /> : null}

      {!loading && !error && forecasts.length === 0 ? (
        <Card>
          <EmptyState
            icon="metrics"
            title="No capacity telemetry yet"
            description="No host samples were found for the selected metric and lookback window. Forecasts appear once agents report utilization samples."
          />
        </Card>
      ) : null}

      {!loading && !error && forecasts.length > 0 ? (
        <div {...stylex.props(styles.grid)}>
          {forecasts.map((item) => {
            const isExpanded = expandedHost === item.host_id;
            const headline = formatForecastHeadline(item);
            return (
              <Card key={`${item.host_id}-${item.metric}`}>
                <div {...stylex.props(styles.cardBody)}>
                  <div {...stylex.props(styles.cardHeader)}>
                    <div {...stylex.props(styles.titleBlock)}>
                      <h3 {...stylex.props(styles.hostTitle)}>{item.host_id}</h3>
                      <span {...stylex.props(styles.metricSubtitle)}>
                        {item.metric_name || item.metric}
                      </span>
                    </div>
                    <StatusPill tone={statusTone(item.status)} label={statusLabel(item.status)} />
                  </div>

                  <div {...stylex.props(styles.headline)}>{headline}</div>

                  <div {...stylex.props(styles.statsGrid)}>
                    <div {...stylex.props(styles.statCell)}>
                      <span {...stylex.props(styles.statLabel)}>Current</span>
                      <span {...stylex.props(styles.statValue)}>
                        {item.current_pct !== null ? `${item.current_pct.toFixed(1)}%` : 'No data'}
                      </span>
                    </div>
                    <div {...stylex.props(styles.statCell)}>
                      <span {...stylex.props(styles.statLabel)}>Slope / day</span>
                      <span {...stylex.props(styles.statValue)}>
                        {item.slope_per_day !== null
                          ? `${item.slope_per_day >= 0 ? '+' : ''}${item.slope_per_day.toFixed(2)}%`
                          : 'n/a'}
                      </span>
                    </div>
                    <div {...stylex.props(styles.statCell)}>
                      <span {...stylex.props(styles.statLabel)}>Goodness of fit</span>
                      <span {...stylex.props(styles.statValue)}>
                        {item.r_squared !== null ? `R² ${item.r_squared.toFixed(2)}` : 'R² n/a'}
                      </span>
                    </div>
                  </div>

                  <div {...stylex.props(styles.footerRow)}>
                    <span {...stylex.props(styles.fitNote)}>
                      {item.sample_count} samples over {item.span_days.toFixed(1)}d
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedHost((prev) => (prev === item.host_id ? null : item.host_id))
                      }
                    >
                      {isExpanded ? 'Hide chart' : 'Show chart'}
                    </Button>
                  </div>

                  {isExpanded ? <ForecastChart forecast={item} /> : null}
                </div>
              </Card>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
