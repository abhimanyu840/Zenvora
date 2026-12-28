import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon, type IconName } from './Icon';

export type StatusPillTone = 'ok' | 'warn' | 'crit' | 'info' | 'neutral';

export type StatusKind =
  | 'healthy'
  | 'warning'
  | 'critical'
  | 'unknown'
  | 'muted'
  | 'not_reporting';

export const STATUS_CONFIG: Record<
  StatusKind,
  { tone: StatusPillTone; icon: IconName; label: string }
> = {
  healthy: { tone: 'ok', icon: 'check', label: 'Healthy' },
  warning: { tone: 'warn', icon: 'incidents', label: 'Warning' },
  critical: { tone: 'crit', icon: 'close', label: 'Critical' },
  unknown: { tone: 'info', icon: 'info', label: 'Unknown' },
  muted: { tone: 'neutral', icon: 'bell', label: 'Muted' },
  not_reporting: { tone: 'neutral', icon: 'info', label: 'Not reporting' },
};

const TONE_DEFAULT_ICON: Record<StatusPillTone, IconName> = {
  ok: 'check',
  warn: 'incidents',
  crit: 'close',
  info: 'info',
  neutral: 'info',
};

export interface StatusPillProps {
  status?: StatusKind;
  tone?: StatusPillTone;
  label?: string;
  pulse?: boolean;
  icon?: IconName;
}

const styles = stylex.create({
  pill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '3px',
    paddingInline: '10px',
    borderRadius: tokens.radiusPill,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    lineHeight: 1.3,
    whiteSpace: 'nowrap',
  },
  toneOk: {
    backgroundColor: tokens.statusOkSoft,
    borderColor: tokens.statusOkSoft,
    color: tokens.statusOk,
  },
  toneWarn: {
    backgroundColor: tokens.statusWarnSoft,
    borderColor: tokens.statusWarnSoft,
    color: tokens.statusWarn,
  },
  toneCrit: {
    backgroundColor: tokens.statusCritSoft,
    borderColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
  },
  toneInfo: {
    backgroundColor: tokens.accentSecondarySoft,
    borderColor: tokens.accentSecondarySoft,
    color: tokens.accentSecondary,
  },
  toneNeutral: {
    backgroundColor: tokens.bgSurfaceElevated,
    borderColor: tokens.borderSubtle,
    color: tokens.textSecondary,
  },
});

export function StatusPill({
  status,
  tone,
  label,
  pulse: _pulse = false,
  icon,
}: StatusPillProps) {
  const statusConfig = status ? STATUS_CONFIG[status] : undefined;
  const resolvedTone: StatusPillTone = tone ?? statusConfig?.tone ?? 'neutral';
  const resolvedIcon: IconName =
    icon ?? statusConfig?.icon ?? TONE_DEFAULT_ICON[resolvedTone];
  const resolvedLabel = label ?? statusConfig?.label ?? '';

  const pillToneStyle =
    resolvedTone === 'ok'
      ? styles.toneOk
      : resolvedTone === 'warn'
        ? styles.toneWarn
        : resolvedTone === 'crit'
          ? styles.toneCrit
          : resolvedTone === 'info'
            ? styles.toneInfo
            : styles.toneNeutral;

  return (
    <span
      data-tone={resolvedTone}
      data-status={status}
      {...stylex.props(styles.pill, pillToneStyle)}
    >
      <Icon name={resolvedIcon} size={14} />
      <span>{resolvedLabel}</span>
    </span>
  );
}
