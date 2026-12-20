import * as stylex from '@stylexjs/stylex';
import { Link } from 'react-router';
import { useFormatters } from '@zenvora/shell';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  StatusPill,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import type { AlertSeverity, FiringAlert } from './alertsApi';
import { alertsStyles } from './alerts.stylex';

export interface FiringAlertsPanelProps {
  alerts: FiringAlert[];
  loading?: boolean;
  error?: string | null;
  acknowledgingId?: string | null;
  onAcknowledge: (alert: FiringAlert) => Promise<void> | void;
  onMuteAlert: (alert: FiringAlert) => void;
}

const localStyles = stylex.create({
  metaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    marginTop: '6px',
    fontSize: '12px',
    color: tokens.textMuted,
  },
  summaryText: {
    marginTop: '6px',
    marginBottom: 0,
    fontSize: '13px',
    color: tokens.textSecondary,
    lineHeight: 1.45,
  },
  problemLink: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '34px',
    paddingBlock: '7px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.accentPrimary,
    fontSize: '13px',
    fontWeight: 600,
    textDecoration: 'none',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
});

function severityToTone(severity: AlertSeverity): StatusPillTone {
  if (severity === 'critical') return 'crit';
  if (severity === 'warning') return 'warn';
  return 'info';
}

function statusToTone(status: FiringAlert['status']): StatusPillTone {
  if (status === 'open') return 'crit';
  if (status === 'acknowledged') return 'warn';
  return 'ok';
}

function statusLabel(status: FiringAlert['status']): string {
  if (status === 'acknowledged') return 'Acknowledged';
  if (status === 'resolved') return 'Resolved';
  return 'Open';
}

function formatSinceDuration(sinceIso: string): string {
  const parsed = Date.parse(sinceIso);
  if (!Number.isFinite(parsed)) {
    return sinceIso;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 60) {
    return `${diffSec}s`;
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    const remMin = diffMin % 60;
    return remMin > 0 ? `${diffHours}h ${remMin}m` : `${diffHours}h`;
  }
  const diffDays = Math.floor(diffHours / 24);
  const remHours = diffHours % 24;
  return remHours > 0 ? `${diffDays}d ${remHours}h` : `${diffDays}d`;
}

export function FiringAlertsPanel({
  alerts,
  loading = false,
  error = null,
  acknowledgingId = null,
  onAcknowledge,
  onMuteAlert,
}: FiringAlertsPanelProps) {
  const { formatDateTime } = useFormatters();
  return (
    <div {...stylex.props(alertsStyles.stack)}>
      {error ? (
        <div {...stylex.props(alertsStyles.errorBanner)} role="alert">
          {error}
        </div>
      ) : null}

      {loading && alerts.length === 0 ? (
        <Card>
          <EmptyState message="Loading firing alerts..." />
        </Card>
      ) : alerts.length === 0 ? (
        <EmptyState
          icon="bell"
          title="No alerts currently firing"
          description="All monitored rules are within threshold. When an alert fires, you can acknowledge, mute, or inspect the correlated problem from here."
        />
      ) : (
        alerts.map((alert) => {
          const isAcknowledged =
            alert.status === 'acknowledged' || alert.status === 'resolved';
          const isAcknowledging = acknowledgingId === alert.id;
          const impactCount =
            typeof alert.impact_count === 'number' ? alert.impact_count : alert.host_id ? 1 : 0;
          const sinceParsed = Date.parse(alert.since);
          const sinceTimestamp = Number.isFinite(sinceParsed)
            ? formatDateTime(sinceParsed)
            : alert.since;

          return (
            <Card key={alert.id}>
              <div {...stylex.props(alertsStyles.ruleCard)}>
                <div>
                  <div {...stylex.props(localStyles.metaRow)}>
                    <h4 {...stylex.props(alertsStyles.ruleTitle)}>
                      {alert.title || alert.rule_name || 'Firing Alert'}
                    </h4>
                    <StatusPill
                      tone={severityToTone(alert.severity)}
                      label={alert.severity.toUpperCase()}
                    />
                    <StatusPill
                      tone={statusToTone(alert.status)}
                      label={statusLabel(alert.status)}
                      pulse={alert.status === 'open'}
                    />
                  </div>

                  {alert.summary ? (
                    <p {...stylex.props(localStyles.summaryText)}>{alert.summary}</p>
                  ) : null}

                  <div {...stylex.props(localStyles.metaRow)}>
                    <span title={alert.since}>
                      Firing for {formatSinceDuration(alert.since)} ({sinceTimestamp})
                    </span>
                    <Badge tone="neutral">
                      {impactCount} {impactCount === 1 ? 'host impacted' : 'hosts impacted'}
                    </Badge>
                    {alert.host_id ? <span>Host: {alert.host_id}</span> : null}
                  </div>
                </div>

                <div {...stylex.props(alertsStyles.actions)}>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={isAcknowledged || isAcknowledging}
                    onClick={() => onAcknowledge(alert)}
                  >
                    {isAcknowledging
                      ? 'Acknowledging...'
                      : alert.status === 'acknowledged'
                        ? 'Acknowledged'
                        : 'Acknowledge'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => onMuteAlert(alert)}
                  >
                    Mute
                  </Button>
                  <Link to="/problems" {...stylex.props(localStyles.problemLink)}>
                    View Problem
                  </Link>
                </div>
              </div>
            </Card>
          );
        })
      )}
    </div>
  );
}
