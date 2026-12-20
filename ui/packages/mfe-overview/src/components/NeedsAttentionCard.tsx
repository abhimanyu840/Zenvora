import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Icon,
  SkeletonBlock,
  StatusPill,
  formatRelativeTime,
  type IconName,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';

export interface AttentionRowItem {
  id: string;
  kind: 'incident' | 'host' | 'source' | 'connector' | 'token';
  severity: 'critical' | 'warning' | 'info';
  title: string;
  impact: string;
  since: string | null;
  href: string;
  incidentId?: string;
  status?: string;
}

export interface NeedsAttentionCardProps {
  items: AttentionRowItem[];
  loading?: boolean;
  readOnly?: boolean;
  acknowledgingId?: string | null;
  ackError?: string | null;
  onAcknowledge?: (incidentId: string) => void;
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
    flexDirection: 'column',
    gap: '2px',
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  title: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  subtitle: {
    margin: 0,
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  skeletonList: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  rowMain: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
    flexGrow: 1,
    flexBasis: '240px',
  },
  rowTop: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  severityIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    color: tokens.textSecondary,
  },
  itemTitle: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  rowMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  sinceText: {
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  viewLink: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '34px',
    paddingBlock: '6px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    fontSize: '13px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    textDecoration: 'none',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  ackError: {
    paddingBlock: tokens.spaceXs,
    paddingInline: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
    fontSize: '12px',
    fontFamily: tokens.fontSans,
  },
});

function toIsoTitle(value: string | null): string {
  if (!value) {
    return 'Unknown time';
  }
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : value;
}

function mapSeverity(severity: AttentionRowItem['severity']): {
  tone: StatusPillTone;
  label: string;
  icon: IconName;
} {
  switch (severity) {
    case 'critical':
      return { tone: 'crit', label: 'Critical', icon: 'incidents' };
    case 'warning':
      return { tone: 'warn', label: 'Warning', icon: 'alerts' };
    case 'info':
    default:
      return { tone: 'info', label: 'Info', icon: 'info' };
  }
}

export function NeedsAttentionCard({
  items,
  loading = false,
  readOnly = false,
  acknowledgingId = null,
  ackError = null,
  onAcknowledge,
}: NeedsAttentionCardProps) {
  const visibleItems = items.slice(0, 10);

  return (
    <Card>
      <section
        aria-label="Needs attention"
        data-testid="needs-attention-card"
        {...stylex.props(styles.wrap)}
      >
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <div {...stylex.props(styles.titleRow)}>
              <h2 {...stylex.props(styles.title)}>Needs attention</h2>
              <Badge tone={visibleItems.length > 0 ? 'warn' : 'ok'}>
                {visibleItems.length}
              </Badge>
            </div>
            <p {...stylex.props(styles.subtitle)}>
              Prioritized open problems, stale hosts, and failing integrations
            </p>
          </div>
        </div>

        {ackError ? (
          <div role="status" {...stylex.props(styles.ackError)}>
            {ackError}
          </div>
        ) : null}

        {loading ? (
          <div role="status" aria-label="Loading attention items" {...stylex.props(styles.skeletonList)}>
            <SkeletonBlock height="h36" width="wFull" />
            <SkeletonBlock height="h36" width="wFull" />
            <SkeletonBlock height="h36" width="w75" />
          </div>
        ) : visibleItems.length === 0 ? (
          <EmptyState message="Nothing needs attention right now." />
        ) : (
          <ul {...stylex.props(styles.list)}>
            {visibleItems.map((item) => {
              const sev = mapSeverity(item.severity);
              const canAck =
                item.kind === 'incident' &&
                Boolean(item.incidentId) &&
                item.status !== 'acknowledged' &&
                !readOnly &&
                Boolean(onAcknowledge);
              const isAcknowledging = Boolean(
                item.incidentId && acknowledgingId === item.incidentId,
              );

              return (
                <li key={item.id} {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.rowMain)}>
                    <div {...stylex.props(styles.rowTop)}>
                      <span {...stylex.props(styles.severityIcon)}>
                        <Icon name={sev.icon} size={14} />
                      </span>
                      <StatusPill tone={sev.tone} label={sev.label} />
                      <span {...stylex.props(styles.itemTitle)}>{item.title}</span>
                    </div>
                    <div {...stylex.props(styles.rowMeta)}>
                      <span>{item.impact}</span>
                      {item.since ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span title={toIsoTitle(item.since)} {...stylex.props(styles.sinceText)}>
                            {formatRelativeTime(item.since)}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div {...stylex.props(styles.actions)}>
                    <a href={item.href} {...stylex.props(styles.viewLink)}>
                      View
                    </a>
                    {canAck && item.incidentId ? (
                      <Button
                        type="button"
                        variant="primary"
                        disabled={isAcknowledging}
                        onClick={() => onAcknowledge?.(item.incidentId!)}
                      >
                        {isAcknowledging ? 'Acknowledging...' : 'Acknowledge'}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </Card>
  );
}
