import * as stylex from '@stylexjs/stylex';
import { KpiSparkCard, StatusPill, type StatusKind } from '@zenvora/design-system';
import { formatNumber as formatIntlNumber, useFormatters } from '@zenvora/shell';
import { tokens } from '@zenvora/design-system/tokens.stylex';

export interface HealthSummaryStripProps {
  activeHosts: number;
  onlineHosts: number;
  staleHosts: number;
  offlineHosts: number;
  agentHosts: number;
  agentlessHosts: number;
  openIncidents: number;
  incidentsBySeverity?: Record<string, number>;
  firingRules: number;
  alertsTotal: number;
  metricsPerSec: number;
  wallboardActive?: boolean;
  onDataFlowingClick?: () => void;
}

type FlowStatus = 'yes' | 'delayed' | 'stopped' | 'none';

const styles = stylex.create({
  wrapper: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  statusRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: tokens.spaceMd,
  },
  gridWallboard: {
    gap: tokens.spaceLg,
  },
  cardLink: {
    display: 'block',
    textDecoration: 'none',
    color: 'inherit',
    borderRadius: tokens.radiusLg,
    transitionProperty: {
      default: 'transform, box-shadow',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    transitionDuration: {
      default: '140ms',
      '@media (prefers-reduced-motion: reduce)': '0ms',
    },
    transitionTimingFunction: 'ease-out',
    ':hover': {
      transform: {
        default: 'translateY(-1px)',
        '@media (prefers-reduced-motion: reduce)': 'none',
      },
      boxShadow: `0 0 0 1px ${tokens.borderStrong}`,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  cardLinkWallboard: {
    fontSize: '18px',
    boxShadow: `0 0 0 1px ${tokens.borderStrong}`,
  },
});

function formatSeverityBreakdown(
  incidentsBySeverity: Record<string, number> | undefined,
  openIncidents: number,
  alertsTotal: number,
): string {
  if (incidentsBySeverity) {
    const order = ['critical', 'high', 'warning', 'medium', 'low', 'info'];
    const entries = Object.entries(incidentsBySeverity)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => {
        const ia = order.indexOf(a.toLowerCase());
        const ib = order.indexOf(b.toLowerCase());
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
    if (entries.length > 0) {
      return entries.map(([sev, count]) => `${count} ${sev}`).join(' · ');
    }
  }
  if (openIncidents === 0) {
    return 'No active problems';
  }
  if (alertsTotal > 0) {
    return `${formatIntlNumber(alertsTotal)} alert events`;
  }
  return 'Investigate open problems';
}

export function HealthSummaryStrip({
  activeHosts,
  onlineHosts,
  staleHosts,
  offlineHosts,
  agentHosts,
  agentlessHosts,
  openIncidents,
  incidentsBySeverity,
  firingRules,
  alertsTotal,
  metricsPerSec,
  wallboardActive = false,
  onDataFlowingClick,
}: HealthSummaryStripProps) {
  const { formatNumber } = useFormatters();
  let dataFlowStatus: FlowStatus = 'none';
  let dataFlowTone: 'ok' | 'warn' | 'crit' | 'neutral' = 'neutral';
  let dataFlowLabel = 'No data';

  if (metricsPerSec > 0) {
    dataFlowStatus = 'yes';
    dataFlowTone = 'ok';
    dataFlowLabel = 'Yes';
  } else if (onlineHosts > 0 || staleHosts > 0) {
    dataFlowStatus = 'delayed';
    dataFlowTone = 'warn';
    dataFlowLabel = 'Delayed';
  } else if (activeHosts > 0) {
    dataFlowStatus = 'stopped';
    dataFlowTone = 'crit';
    dataFlowLabel = 'Stopped';
  }

  const hostsSubtitle =
    staleHosts > 0 || offlineHosts > 0
      ? `${formatNumber(staleHosts)} stale · ${formatNumber(offlineHosts)} offline`
      : `${formatNumber(agentHosts)} agent · ${formatNumber(agentlessHosts)} remote`;

  const hostsDelta =
    offlineHosts > 0
      ? `${offlineHosts} offline`
      : staleHosts > 0
        ? `${staleHosts} stale`
        : activeHosts > 0
          ? 'Healthy'
          : undefined;
  const hostsDeltaTone: 'ok' | 'warn' | 'crit' | 'neutral' =
    offlineHosts > 0 ? 'crit' : staleHosts > 0 ? 'warn' : activeHosts > 0 ? 'ok' : 'neutral';

  const problemsSubtitle = formatSeverityBreakdown(
    incidentsBySeverity,
    openIncidents,
    alertsTotal,
  );

  const alertsSubtitle =
    alertsTotal > 0 ? `${formatNumber(alertsTotal)} alert events` : 'No alert events';

  const dataFlowSubtitle =
    dataFlowStatus === 'yes'
      ? 'Ingest active'
      : dataFlowStatus === 'delayed'
        ? 'No recent metric samples'
        : dataFlowStatus === 'stopped'
          ? 'No reporting hosts'
          : 'Connect a host or source';

  const overallStatus: StatusKind =
    offlineHosts > 0 || openIncidents > 0
      ? 'critical'
      : staleHosts > 0 || dataFlowStatus === 'delayed' || firingRules > 0
        ? 'warning'
        : activeHosts > 0
          ? 'healthy'
          : 'unknown';

  return (
    <div {...stylex.props(styles.wrapper)}>
      <div {...stylex.props(styles.statusRow)}>
        <StatusPill status={overallStatus} />
      </div>
      <div
        data-testid="health-summary-strip"
        data-wallboard={wallboardActive ? 'true' : undefined}
        {...stylex.props(styles.grid, wallboardActive && styles.gridWallboard)}
      >
      <a
        href="#/servers"
        aria-label={`Servers & devices: ${onlineHosts} of ${activeHosts} online`}
        {...stylex.props(styles.cardLink, wallboardActive && styles.cardLinkWallboard)}
      >
        <KpiSparkCard
          label="Servers & devices"
          value={`${formatNumber(onlineHosts)} / ${formatNumber(activeHosts)}`}
          subtitle={hostsSubtitle}
          delta={hostsDelta}
          deltaTone={hostsDeltaTone}
          icon="hosts"
        />
      </a>

      <a
        href="#/problems"
        aria-label={`Open problems: ${openIncidents}`}
        {...stylex.props(styles.cardLink, wallboardActive && styles.cardLinkWallboard)}
      >
        <KpiSparkCard
          label="Open problems"
          value={formatNumber(openIncidents)}
          subtitle={problemsSubtitle}
          delta={openIncidents > 0 ? 'Action needed' : 'Clear'}
          deltaTone={openIncidents > 0 ? 'crit' : 'ok'}
          icon="incidents"
        />
      </a>

      <a
        href="#/alert-rules"
        aria-label={`Alerts firing: ${firingRules}`}
        {...stylex.props(styles.cardLink, wallboardActive && styles.cardLinkWallboard)}
      >
        <KpiSparkCard
          label="Alerts firing"
          value={formatNumber(firingRules)}
          subtitle={alertsSubtitle}
          delta={firingRules > 0 ? 'Firing' : 'Quiet'}
          deltaTone={firingRules > 0 ? 'warn' : 'neutral'}
          icon="alerts"
        />
      </a>

      <a
        href="#/integrations"
        aria-label={`Data flowing: ${dataFlowLabel}`}
        onClick={(event) => {
          if (onDataFlowingClick) {
            event.preventDefault();
            onDataFlowingClick();
          }
        }}
        {...stylex.props(styles.cardLink, wallboardActive && styles.cardLinkWallboard)}
      >
        <KpiSparkCard
          label="Data flowing"
          value={dataFlowLabel}
          unit={metricsPerSec > 0 ? `${formatNumber(Math.round(metricsPerSec))} /s` : undefined}
          subtitle={dataFlowSubtitle}
          delta={dataFlowStatus === 'yes' ? 'Live' : dataFlowLabel}
          deltaTone={dataFlowTone}
          icon="metrics"
        />
      </a>
      </div>
    </div>
  );
}
