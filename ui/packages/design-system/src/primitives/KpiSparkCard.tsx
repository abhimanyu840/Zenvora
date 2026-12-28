import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon, type IconName } from './Icon';
import { Sparkline, type SparklineTone } from './Sparkline';

export interface KpiSparkCardProps {
  label: string;
  value: string | number;
  unit?: string;
  delta?: string;
  deltaTone?: 'ok' | 'warn' | 'crit' | 'neutral';
  icon?: IconName;
  sparkline?: number[];
  sparklineTone?: SparklineTone;
  subtitle?: string;
}

const styles = stylex.create({
  card: {
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusLg,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceMd,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    minWidth: 0,
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceXs,
    minWidth: 0,
  },
  labelRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontWeight: 500,
    fontFamily: tokens.fontSans,
    minWidth: 0,
  },
  iconWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: tokens.accentPrimary,
  },
  body: {
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
  },
  metricCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
  },
  valueRow: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '6px',
  },
  value: {
    fontSize: '24px',
    fontWeight: 700,
    lineHeight: 1.15,
    letterSpacing: '-0.02em',
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  unit: {
    fontSize: '12px',
    fontWeight: 500,
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  subtitle: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  deltaBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: tokens.radiusPill,
    fontSize: '11px',
    fontWeight: 600,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  deltaOk: {
    backgroundColor: tokens.statusOkSoft,
    color: tokens.statusOk,
  },
  deltaWarn: {
    backgroundColor: tokens.statusWarnSoft,
    color: tokens.statusWarn,
  },
  deltaCrit: {
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
  },
  deltaNeutral: {
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
  },
});

export function KpiSparkCard({
  label,
  value,
  unit,
  delta,
  deltaTone = 'neutral',
  icon,
  sparkline,
  sparklineTone = 'accent',
  subtitle,
}: KpiSparkCardProps) {
  const deltaStyle =
    deltaTone === 'ok'
      ? styles.deltaOk
      : deltaTone === 'warn'
        ? styles.deltaWarn
        : deltaTone === 'crit'
          ? styles.deltaCrit
          : styles.deltaNeutral;

  return (
    <section {...stylex.props(styles.card)} aria-label={label}>
      <div {...stylex.props(styles.header)}>
        <span {...stylex.props(styles.labelRow)}>
          {icon ? (
            <span {...stylex.props(styles.iconWrap)}>
              <Icon name={icon} size={16} />
            </span>
          ) : null}
          <span>{label}</span>
        </span>
        {delta ? <span {...stylex.props(styles.deltaBadge, deltaStyle)}>{delta}</span> : null}
      </div>

      <div {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.metricCol)}>
          <div {...stylex.props(styles.valueRow)}>
            <span {...stylex.props(styles.value)}>{value}</span>
            {unit ? <span {...stylex.props(styles.unit)}>{unit}</span> : null}
          </div>
          {subtitle ? <span {...stylex.props(styles.subtitle)}>{subtitle}</span> : null}
        </div>
        {sparkline ? <Sparkline values={sparkline} tone={sparklineTone} /> : null}
      </div>
    </section>
  );
}

export const KpiCard = KpiSparkCard;
export type KpiCardProps = KpiSparkCardProps;
