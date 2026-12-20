import { useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  FreshnessBadge,
  Icon,
  StatusPill,
  formatRelativeTime,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useFormatters } from '@zenvora/shell';
import type {
  ConnectorHealthItem,
  DataMode,
  DataSourceHealthItem,
  SubsystemStatus,
} from '@zenvora/shell';

export interface DataFreshnessCardProps {
  metricsPerSec: number;
  activeHosts: number;
  onlineHosts: number;
  staleHosts: number;
  lastFetchedAt: number | null;
  latestHostSeenAt: string | null;
  dataSources: DataSourceHealthItem[];
  connectors: ConnectorHealthItem[];
  dataMode: DataMode;
  readOnly?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

const styles = stylex.create({
  wrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  titleGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  titleIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    color: tokens.accentPrimary,
  },
  title: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  controls: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  details: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    paddingTop: tokens.spaceSm,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: tokens.borderSubtle,
  },
  metricsRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: tokens.spaceSm,
  },
  metricTile: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  metricLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  metricValue: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  groupTitle: {
    margin: 0,
    fontSize: '12px',
    fontWeight: 700,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceXs,
    paddingInline: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  rowMain: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    minWidth: 0,
  },
  rowName: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  rowMeta: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  emptyNote: {
    margin: 0,
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  link: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.accentPrimary,
    textDecoration: 'none',
    fontFamily: tokens.fontSans,
    ':hover': {
      textDecoration: 'underline',
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
      borderRadius: tokens.radiusSm,
    },
  },
});

function toIsoTitle(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return 'Never updated';
  }
  const ts = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : 'Never updated';
}

function mapSubsystemStatus(status: SubsystemStatus): {
  tone: StatusPillTone;
  label: string;
} {
  switch (status) {
    case 'healthy':
      return { tone: 'ok', label: 'Healthy' };
    case 'degraded':
      return { tone: 'warn', label: 'Degraded' };
    case 'error':
      return { tone: 'crit', label: 'Error' };
    case 'unconfigured':
    default:
      return { tone: 'neutral', label: 'Unconfigured' };
  }
}

export function DataFreshnessCard({
  metricsPerSec,
  activeHosts,
  onlineHosts,
  staleHosts,
  lastFetchedAt,
  latestHostSeenAt,
  dataSources,
  connectors,
  dataMode,
  readOnly = false,
  expanded,
  onToggleExpand,
}: DataFreshnessCardProps) {
  const { formatNumber } = useFormatters();
  const [internalExpanded, setInternalExpanded] = useState(false);
  const isExpanded = expanded !== undefined ? expanded : internalExpanded;

  const handleToggle = () => {
    if (onToggleExpand) {
      onToggleExpand();
    } else {
      setInternalExpanded((prev) => !prev);
    }
  };

  let flowTone: StatusPillTone = 'neutral';
  let flowLabel = 'No data';
  if (metricsPerSec > 0) {
    flowTone = 'ok';
    flowLabel = 'Data flowing';
  } else if (onlineHosts > 0 || staleHosts > 0) {
    flowTone = 'warn';
    flowLabel = 'Delayed';
  } else if (activeHosts > 0) {
    flowTone = 'crit';
    flowLabel = 'Stopped';
  }

  const lastIngestValue = latestHostSeenAt ?? lastFetchedAt;
  const lastIngestRelative = formatRelativeTime(lastIngestValue);
  const lastIngestIso = toIsoTitle(lastIngestValue);

  return (
    <Card>
      <section aria-label="Data freshness" data-testid="data-freshness-card" {...stylex.props(styles.wrap)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <span {...stylex.props(styles.titleIcon)}>
              <Icon name="metrics" size={16} />
            </span>
            <h2 {...stylex.props(styles.title)}>Data flowing</h2>
            <StatusPill tone={flowTone} label={flowLabel} pulse={flowTone === 'ok'} />
            {dataMode === 'demo' ? (
              <Badge tone="neutral">Sample workspace</Badge>
            ) : (
              <FreshnessBadge updatedAt={lastIngestValue} />
            )}
          </div>

          <div {...stylex.props(styles.controls)}>
            <Button
              type="button"
              variant="secondary"
              aria-expanded={isExpanded}
              onClick={handleToggle}
            >
              {isExpanded ? 'Hide breakdown' : 'Per-source breakdown'}
            </Button>
          </div>
        </div>

        {isExpanded ? (
          <div {...stylex.props(styles.details)}>
            <div {...stylex.props(styles.metricsRow)}>
              <div {...stylex.props(styles.metricTile)}>
                <span {...stylex.props(styles.metricLabel)}>Last ingest</span>
                <span title={lastIngestIso} {...stylex.props(styles.metricValue)}>
                  {lastIngestRelative}
                </span>
              </div>
              <div {...stylex.props(styles.metricTile)}>
                <span {...stylex.props(styles.metricLabel)}>Ingest rate</span>
                <span {...stylex.props(styles.metricValue)}>
                  {formatNumber(Math.round(metricsPerSec))} metrics/s
                </span>
              </div>
            </div>

            {dataSources.length > 0 ? (
              <>
                <h3 {...stylex.props(styles.groupTitle)}>Data sources</h3>
                <ul {...stylex.props(styles.list)}>
                  {dataSources.map((src) => {
                    const pill = mapSubsystemStatus(src.status);
                    const checkedIso = toIsoTitle(src.last_checked_at);
                    return (
                      <li key={src.id} {...stylex.props(styles.row)}>
                        <div {...stylex.props(styles.rowMain)}>
                          <StatusPill tone={pill.tone} label={pill.label} />
                          <span {...stylex.props(styles.rowName)}>{src.name}</span>
                          <span {...stylex.props(styles.rowMeta)}>{src.kind}</span>
                        </div>
                        <div {...stylex.props(styles.rowMain)}>
                          {typeof src.latency_ms === 'number' ? (
                            <span {...stylex.props(styles.rowMeta)}>{src.latency_ms} ms</span>
                          ) : null}
                          <span title={checkedIso} {...stylex.props(styles.rowMeta)}>
                            {formatRelativeTime(src.last_checked_at ?? null)}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}

            {connectors.length > 0 ? (
              <>
                <h3 {...stylex.props(styles.groupTitle)}>Connectors</h3>
                <ul {...stylex.props(styles.list)}>
                  {connectors.map((conn) => {
                    const pill = mapSubsystemStatus(conn.status);
                    const syncIso = toIsoTitle(conn.last_sync_at);
                    return (
                      <li key={conn.id} {...stylex.props(styles.row)}>
                        <div {...stylex.props(styles.rowMain)}>
                          <StatusPill tone={pill.tone} label={pill.label} />
                          <span {...stylex.props(styles.rowName)}>{conn.name}</span>
                          <span {...stylex.props(styles.rowMeta)}>{conn.kind}</span>
                        </div>
                        <span title={syncIso} {...stylex.props(styles.rowMeta)}>
                          {formatRelativeTime(conn.last_sync_at ?? null)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}

            {dataSources.length === 0 && connectors.length === 0 ? (
              <p {...stylex.props(styles.emptyNote)}>
                No external data sources or connectors configured yet.
              </p>
            ) : null}

            {!readOnly ? (
              <div {...stylex.props(styles.footer)}>
                <a href="#/integrations" {...stylex.props(styles.link)}>
                  Manage integrations
                </a>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </Card>
  );
}
