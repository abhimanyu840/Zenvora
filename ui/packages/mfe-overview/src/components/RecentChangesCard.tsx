import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Card,
  EmptyState,
  SkeletonBlock,
  formatRelativeTime,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';

export interface RecentChangeRow {
  id: string;
  actor: string;
  action: string;
  resourceType: string;
  resourceId: string;
  createdAt: string;
}

export interface RecentChangesCardProps {
  items: RecentChangeRow[];
  status: 'loading' | 'ok' | 'forbidden' | 'empty' | 'error';
}

const styles = stylex.create({
  wrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  title: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  skeletonList: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  calmMessage: {
    margin: 0,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    color: tokens.textSecondary,
    fontSize: '13px',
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
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurfaceElevated,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: tokens.accentPrimary,
  },
  rowMain: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
  },
  actionText: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  resourceText: {
    fontFamily: tokens.fontMono,
    fontSize: '12px',
    color: tokens.textSecondary,
  },
  actorText: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  timeText: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
});

function toIsoTitle(value: string): string {
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : value;
}

export function RecentChangesCard({ items, status }: RecentChangesCardProps) {
  return (
    <Card>
      <section
        aria-label="What changed recently"
        data-testid="recent-changes-card"
        {...stylex.props(styles.wrap)}
      >
        <div {...stylex.props(styles.header)}>
          <h2 {...stylex.props(styles.title)}>What changed recently</h2>
          {status === 'ok' && items.length > 0 ? (
            <Badge tone="neutral">{items.length}</Badge>
          ) : null}
        </div>

        {status === 'loading' ? (
          <div role="status" aria-label="Loading recent changes" {...stylex.props(styles.skeletonList)}>
            <SkeletonBlock height="h28" width="wFull" />
            <SkeletonBlock height="h28" width="wFull" />
            <SkeletonBlock height="h28" width="w75" />
          </div>
        ) : status === 'forbidden' ? (
          <p {...stylex.props(styles.calmMessage)}>
            Audit activity is visible to auditors and administrators.
          </p>
        ) : status === 'error' ? (
          <p {...stylex.props(styles.calmMessage)}>
            Recent activity could not be loaded right now.
          </p>
        ) : status === 'empty' || items.length === 0 ? (
          <EmptyState message="No recent changes recorded." />
        ) : (
          <ul {...stylex.props(styles.list)}>
            {items.map((item) => (
              <li key={item.id} {...stylex.props(styles.row)}>
                <div {...stylex.props(styles.rowMain)}>
                  <span {...stylex.props(styles.actionText)}>
                    {item.action}{' '}
                    <span {...stylex.props(styles.resourceText)}>
                      {item.resourceType}
                      {item.resourceId ? ` (${item.resourceId})` : ''}
                    </span>
                  </span>
                  <span {...stylex.props(styles.actorText)}>by {item.actor}</span>
                </div>
                <span title={toIsoTitle(item.createdAt)} {...stylex.props(styles.timeText)}>
                  {formatRelativeTime(item.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}
