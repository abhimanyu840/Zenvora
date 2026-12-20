import * as stylex from '@stylexjs/stylex';
import { Badge, Card, StatusPill } from '@zenvora/design-system';
import { useFormatters } from '@zenvora/shell';
import { tokens } from '@zenvora/design-system/tokens.stylex';

export interface CompactFleetHostItem {
  host_id: string;
  status: string;
  source?: string;
}

export interface CompactFleetMapProps {
  activeHosts: number;
  onlineHosts: number;
  staleHosts: number;
  offlineHosts: number;
  agentHosts: number;
  agentlessHosts: number;
  hosts?: CompactFleetHostItem[];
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
  barTrack: {
    display: 'flex',
    width: '100%',
    height: '10px',
    borderRadius: tokens.radiusPill,
    overflow: 'hidden',
    backgroundColor: tokens.bgSurfaceElevated,
  },
  segOk: {
    backgroundColor: tokens.statusOk,
  },
  segWarn: {
    backgroundColor: tokens.statusWarn,
  },
  segCrit: {
    backgroundColor: tokens.statusCrit,
  },
  tilesGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
    gap: tokens.spaceSm,
  },
  tile: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  tileCount: {
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  coverageRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  sourceChips: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceXs,
  },
  sourceChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    fontSize: '11px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
});

export function CompactFleetMap({
  activeHosts,
  onlineHosts,
  staleHosts,
  offlineHosts,
  agentHosts,
  agentlessHosts,
  hosts,
}: CompactFleetMapProps) {
  const { formatNumber } = useFormatters();
  if (activeHosts <= 0) {
    return null;
  }

  const totalForBar = Math.max(activeHosts, onlineHosts + staleHosts + offlineHosts, 1);
  const onlinePct = (onlineHosts / totalForBar) * 100;
  const stalePct = (staleHosts / totalForBar) * 100;
  const offlinePct = (offlineHosts / totalForBar) * 100;

  const sourceCounts = new Map<string, number>();
  if (hosts && hosts.length > 0) {
    for (const host of hosts) {
      const key = host.source?.trim() || 'agent';
      sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1);
    }
  }

  return (
    <Card>
      <section
        aria-label="Fleet summary"
        data-testid="compact-fleet-map"
        {...stylex.props(styles.wrap)}
      >
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <h2 {...stylex.props(styles.title)}>Fleet summary</h2>
            <Badge tone="neutral">{formatNumber(activeHosts)} total</Badge>
          </div>
          <a href="#/servers" {...stylex.props(styles.link)}>
            Open Servers &amp; Devices
          </a>
        </div>

        <div
          role="img"
          aria-label={`${onlineHosts} online, ${staleHosts} stale, ${offlineHosts} offline of ${activeHosts} total hosts`}
          {...stylex.props(styles.barTrack)}
        >
          {onlineHosts > 0 ? (
            <div {...stylex.props(styles.segOk)} style={{ width: `${onlinePct}%` }} />
          ) : null}
          {staleHosts > 0 ? (
            <div {...stylex.props(styles.segWarn)} style={{ width: `${stalePct}%` }} />
          ) : null}
          {offlineHosts > 0 ? (
            <div {...stylex.props(styles.segCrit)} style={{ width: `${offlinePct}%` }} />
          ) : null}
        </div>

        <div {...stylex.props(styles.tilesGrid)}>
          <div {...stylex.props(styles.tile)}>
            <StatusPill tone="ok" label="Online" />
            <span {...stylex.props(styles.tileCount)}>{formatNumber(onlineHosts)}</span>
          </div>
          <div {...stylex.props(styles.tile)}>
            <StatusPill tone="warn" label="Stale" />
            <span {...stylex.props(styles.tileCount)}>{formatNumber(staleHosts)}</span>
          </div>
          <div {...stylex.props(styles.tile)}>
            <StatusPill tone="crit" label="Offline" />
            <span {...stylex.props(styles.tileCount)}>{formatNumber(offlineHosts)}</span>
          </div>
        </div>

        <div {...stylex.props(styles.coverageRow)}>
          <span>
            {formatNumber(agentHosts)} agent · {formatNumber(agentlessHosts)} remote monitoring
          </span>
          {sourceCounts.size > 0 ? (
            <div {...stylex.props(styles.sourceChips)}>
              {Array.from(sourceCounts.entries()).map(([source, count]) => (
                <span key={source} {...stylex.props(styles.sourceChip)}>
                  <span>{source}</span>
                  <strong>{count}</strong>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </section>
    </Card>
  );
}
