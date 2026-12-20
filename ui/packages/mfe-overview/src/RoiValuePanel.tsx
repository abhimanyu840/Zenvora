import * as stylex from '@stylexjs/stylex';
import { Badge, Card } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import type { DataMode } from '@zenvora/shell';

export interface RoiValuePanelProps {
  dataMode: DataMode;
  activeHosts: number;
  alertsTotal: number;
  problemsTotal: number;
  medianTtfcLabel: string;
}

const styles = stylex.create({
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  titleGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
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
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  kpiGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: tokens.spaceMd,
  },
  kpiCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  kpiLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  kpiValue: {
    fontSize: '22px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
  },
  kpiDetail: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
});

export function RoiValuePanel({
  dataMode,
  activeHosts,
  alertsTotal,
  problemsTotal,
  medianTtfcLabel,
}: RoiValuePanelProps) {
  // Truthfulness rule: never render or fabricate ROI metrics in an empty live workspace.
  if (dataMode === 'live' && activeHosts === 0 && alertsTotal === 0) {
    return null;
  }

  const reductionPct =
    alertsTotal > 0 && problemsTotal >= 0 && problemsTotal <= alertsTotal
      ? Math.round(((alertsTotal - problemsTotal) / alertsTotal) * 100)
      : null;

  const alertsGroupedValue =
    alertsTotal > 0 ? `${alertsTotal} -> ${problemsTotal}` : `${problemsTotal}`;
  const alertsGroupedDetail =
    reductionPct !== null
      ? `${reductionPct}% noise reduction into correlated problems`
      : 'Correlated from ingested alert events';

  return (
    <Card>
      <section
        aria-label="ROI and Operational Value"
        data-testid="roi-value-panel"
        {...stylex.props(styles.panel)}
      >
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <h3 {...stylex.props(styles.title)}>Operational Value</h3>
            <p {...stylex.props(styles.subtitle)}>
              {dataMode === 'demo'
                ? 'Sample correlation and coverage metrics for evaluation'
                : 'Measured from active workspace telemetry and problem correlation'}
            </p>
          </div>
          {dataMode === 'demo' ? <Badge tone="warn">Demo sample</Badge> : null}
        </div>

        <div {...stylex.props(styles.kpiGrid)}>
          <div {...stylex.props(styles.kpiCard)} data-testid="roi-kpi-alerts-grouped">
            <span {...stylex.props(styles.kpiLabel)}>Alerts grouped</span>
            <span {...stylex.props(styles.kpiValue)}>{alertsGroupedValue}</span>
            <span {...stylex.props(styles.kpiDetail)}>{alertsGroupedDetail}</span>
          </div>

          <div {...stylex.props(styles.kpiCard)} data-testid="roi-kpi-ttfc">
            <span {...stylex.props(styles.kpiLabel)}>Time to find cause</span>
            <span {...stylex.props(styles.kpiValue)}>{medianTtfcLabel}</span>
            <span {...stylex.props(styles.kpiDetail)}>
              Deterministic topology BFS + z-score RCA
            </span>
          </div>

          <div {...stylex.props(styles.kpiCard)} data-testid="roi-kpi-servers-covered">
            <span {...stylex.props(styles.kpiLabel)}>Servers covered</span>
            <span {...stylex.props(styles.kpiValue)}>{activeHosts}</span>
            <span {...stylex.props(styles.kpiDetail)}>
              Active hosts across agent &amp; agentless sources
            </span>
          </div>
        </div>
      </section>
    </Card>
  );
}
