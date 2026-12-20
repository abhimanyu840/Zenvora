import { useEffect, useMemo, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useFormatters } from '@zenvora/shell';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Select,
  StatusPill,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import type {
  AlertRule,
  AlertSilence,
  CreateSilenceInput,
  SilenceTargetType,
} from './alertsApi';
import { alertsStyles } from './alerts.stylex';

export interface SilencePrefill {
  target_type: SilenceTargetType;
  rule_id?: string | null;
  target_value?: string;
  reason?: string;
  key?: number;
}

export interface SilencesPanelProps {
  silences: AlertSilence[];
  rules?: AlertRule[];
  loading?: boolean;
  error?: string | null;
  cancellingId?: string | null;
  prefill?: SilencePrefill | null;
  onCreateSilence: (input: CreateSilenceInput) => Promise<void> | void;
  onCancelSilence: (id: string) => Promise<void> | void;
}

type DurationPreset = '15m' | '1h' | '4h' | '24h' | 'custom';

const TARGET_TYPE_OPTIONS: Array<{ value: SilenceTargetType; label: string }> = [
  { value: 'all', label: 'All alerts' },
  { value: 'rule', label: 'Specific rule' },
  { value: 'host', label: 'Host' },
  { value: 'group', label: 'Group' },
  { value: 'tag', label: 'Tag' },
];

const DURATION_OPTIONS: Array<{ value: DurationPreset; label: string }> = [
  { value: '15m', label: '15 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '4h', label: '4 hours' },
  { value: '24h', label: '24 hours' },
  { value: 'custom', label: 'Custom end time' },
];

const PRESET_MS: Record<Exclude<DurationPreset, 'custom'>, number> = {
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
};

const localStyles = stylex.create({
  sectionStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  fullSpan: {
    gridColumn: '1 / -1',
  },
  submitRow: {
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceMd,
  },
  metaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    marginTop: '6px',
    fontSize: '12px',
    color: tokens.textMuted,
  },
  reasonText: {
    marginTop: '6px',
    marginBottom: 0,
    fontSize: '13px',
    color: tokens.textSecondary,
    lineHeight: 1.45,
  },
});

function formatDefaultCustomEnd(): string {
  const dt = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function formatCountdown(endsAtIso: string, nowMs: number): string {
  const endMs = Date.parse(endsAtIso);
  if (!Number.isFinite(endMs)) {
    return endsAtIso;
  }
  const remainingSec = Math.max(0, Math.floor((endMs - nowMs) / 1000));
  if (remainingSec < 60) {
    return `${remainingSec}s remaining`;
  }
  const remainingMin = Math.floor(remainingSec / 60);
  if (remainingMin < 60) {
    return `${remainingMin}m remaining`;
  }
  const remainingHours = Math.floor(remainingMin / 60);
  if (remainingHours < 24) {
    const remMin = remainingMin % 60;
    return remMin > 0 ? `${remainingHours}h ${remMin}m remaining` : `${remainingHours}h remaining`;
  }
  const remainingDays = Math.floor(remainingHours / 24);
  const remHours = remainingHours % 24;
  return remHours > 0 ? `${remainingDays}d ${remHours}h remaining` : `${remainingDays}d remaining`;
}

function formatSilenceTarget(silence: AlertSilence, rulesById: Map<string, AlertRule>): string {
  if (silence.target_type === 'all') {
    return 'All alerts';
  }
  if (silence.target_type === 'rule') {
    const matchedRule = silence.rule_id ? rulesById.get(silence.rule_id) : undefined;
    const label = matchedRule?.name || silence.target_value || silence.rule_id || 'Selected rule';
    return `Rule: ${label}`;
  }
  return `${silence.target_type}: ${silence.target_value}`;
}

export function SilencesPanel({
  silences,
  rules = [],
  loading = false,
  error = null,
  cancellingId = null,
  prefill = null,
  onCreateSilence,
  onCancelSilence,
}: SilencesPanelProps) {
  const { formatDateTime } = useFormatters();
  const [targetType, setTargetType] = useState<SilenceTargetType>(prefill?.target_type ?? 'all');
  const [ruleId, setRuleId] = useState<string>(prefill?.rule_id ?? '');
  const [targetValue, setTargetValue] = useState<string>(prefill?.target_value ?? '');
  const [durationPreset, setDurationPreset] = useState<DurationPreset>('1h');
  const [customEndsAt, setCustomEndsAt] = useState<string>(() => formatDefaultCustomEnd());
  const [reason, setReason] = useState<string>(prefill?.reason ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!prefill) {
      return;
    }
    setTargetType(prefill.target_type);
    setRuleId(prefill.rule_id ?? '');
    setTargetValue(prefill.target_value ?? '');
    if (prefill.reason !== undefined) {
      setReason(prefill.reason);
    }
    setFormError(null);
  }, [prefill]);

  const rulesById = useMemo(() => {
    const map = new Map<string, AlertRule>();
    for (const rule of rules) {
      map.set(rule.id, rule);
    }
    return map;
  }, [rules]);

  const ruleOptions = useMemo(
    () => rules.map((r) => ({ value: r.id, label: r.name })),
    [rules],
  );

  const activeSilences = useMemo(
    () =>
      silences.filter((silence) => {
        if (silence.cancelled_at) {
          return false;
        }
        const endsMs = Date.parse(silence.ends_at);
        return Number.isFinite(endsMs) ? endsMs > nowMs : true;
      }),
    [silences, nowMs],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const trimmedReason = reason.trim();
    const trimmedTargetValue = targetValue.trim();

    if (!trimmedReason) {
      setFormError('A reason is required to create a silence.');
      return;
    }

    if (targetType === 'rule' && !ruleId && !trimmedTargetValue) {
      setFormError('Select a rule or enter a rule ID.');
      return;
    }

    if (
      (targetType === 'host' || targetType === 'group' || targetType === 'tag') &&
      !trimmedTargetValue
    ) {
      setFormError(`Enter a ${targetType} target value.`);
      return;
    }

    let endsAtIso: string;
    if (durationPreset === 'custom') {
      const parsedEnd = Date.parse(customEndsAt);
      if (!Number.isFinite(parsedEnd) || parsedEnd <= Date.now()) {
        setFormError('Custom end time must be a valid future date and time.');
        return;
      }
      endsAtIso = new Date(parsedEnd).toISOString();
    } else {
      endsAtIso = new Date(Date.now() + PRESET_MS[durationPreset]).toISOString();
    }

    setFormError(null);
    setSubmitting(true);
    try {
      const selectedRule = ruleId ? rulesById.get(ruleId) : undefined;
      await onCreateSilence({
        target_type: targetType,
        rule_id: targetType === 'rule' ? ruleId || trimmedTargetValue || null : null,
        target_value:
          targetType === 'all'
            ? '*'
            : targetType === 'rule'
              ? selectedRule?.name || trimmedTargetValue || ruleId
              : trimmedTargetValue,
        reason: trimmedReason,
        starts_at: new Date().toISOString(),
        ends_at: endsAtIso,
      });
      setReason('');
      if (targetType !== 'all') {
        setTargetValue('');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create silence.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div {...stylex.props(alertsStyles.stack)}>
      <Card>
        <div {...stylex.props(alertsStyles.titleRow)}>
          <h3 {...stylex.props(alertsStyles.title)}>Schedule Silence</h3>
          <Badge tone="neutral">{activeSilences.length} active</Badge>
        </div>

        {error ? (
          <div {...stylex.props(alertsStyles.errorBanner)} role="alert">
            {error}
          </div>
        ) : null}

        {formError ? (
          <div {...stylex.props(alertsStyles.errorBanner)} role="alert">
            {formError}
          </div>
        ) : null}

        <form onSubmit={handleSubmit}>
          <div {...stylex.props(alertsStyles.formGrid)}>
            <label {...stylex.props(alertsStyles.label)}>
              Target scope
              <Select
                aria-label="Target scope"
                value={targetType}
                options={TARGET_TYPE_OPTIONS}
                onValueChange={(value) => {
                  setTargetType(value as SilenceTargetType);
                  setFormError(null);
                }}
                disabled={submitting}
              />
            </label>

            {targetType === 'rule' && ruleOptions.length > 0 ? (
              <label {...stylex.props(alertsStyles.label)}>
                Alert rule
                <Select
                  aria-label="Alert rule"
                  value={ruleId}
                  options={ruleOptions}
                  placeholder="Select rule..."
                  onValueChange={(value) => setRuleId(value)}
                  disabled={submitting}
                />
              </label>
            ) : targetType !== 'all' ? (
              <label {...stylex.props(alertsStyles.label)}>
                Target value
                <Input
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  placeholder={
                    targetType === 'host'
                      ? 'e.g. prod-web-01'
                      : targetType === 'group'
                        ? 'e.g. payments-cluster'
                        : targetType === 'tag'
                          ? 'e.g. env=staging'
                          : 'Rule ID or name'
                  }
                  disabled={submitting}
                  required
                />
              </label>
            ) : null}

            <label {...stylex.props(alertsStyles.label)}>
              Duration
              <Select
                aria-label="Silence duration"
                value={durationPreset}
                options={DURATION_OPTIONS}
                onValueChange={(value) => setDurationPreset(value as DurationPreset)}
                disabled={submitting}
              />
            </label>

            {durationPreset === 'custom' ? (
              <label {...stylex.props(alertsStyles.label)}>
                Ends at
                <Input
                  type="datetime-local"
                  value={customEndsAt}
                  onChange={(e) => setCustomEndsAt(e.target.value)}
                  disabled={submitting}
                  required
                />
              </label>
            ) : null}

            <div {...stylex.props(localStyles.fullSpan)}>
              <label {...stylex.props(alertsStyles.label)}>
                Reason
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Planned kernel maintenance window (CHG-1042)"
                  disabled={submitting}
                  required
                />
              </label>
            </div>
          </div>

          <div {...stylex.props(localStyles.submitRow)}>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Creating...' : 'Create silence'}
            </Button>
          </div>
        </form>
      </Card>

      <div {...stylex.props(localStyles.sectionStack)}>
        {loading && activeSilences.length === 0 ? (
          <Card>
            <EmptyState message="Loading active silences..." />
          </Card>
        ) : activeSilences.length === 0 ? (
          <EmptyState
            icon="bell"
            title="No active silences"
            description="Create a scheduled silence above to suppress notifications for a host, group, tag, rule, or maintenance window."
          />
        ) : (
          activeSilences.map((silence) => {
            const isCancelling = cancellingId === silence.id;
            const endsMs = Date.parse(silence.ends_at);
            const endsLabel = Number.isFinite(endsMs)
              ? formatDateTime(endsMs)
              : silence.ends_at;

            return (
              <Card key={silence.id}>
                <div {...stylex.props(alertsStyles.ruleCard)}>
                  <div>
                    <div {...stylex.props(localStyles.metaRow)}>
                      <h4 {...stylex.props(alertsStyles.ruleTitle)}>
                        {formatSilenceTarget(silence, rulesById)}
                      </h4>
                      <StatusPill
                        tone="warn"
                        label={formatCountdown(silence.ends_at, nowMs)}
                      />
                    </div>
                    <p {...stylex.props(localStyles.reasonText)}>{silence.reason}</p>
                    <div {...stylex.props(localStyles.metaRow)}>
                      {silence.created_by ? <span>By: {silence.created_by}</span> : null}
                      <span>Expires: {endsLabel}</span>
                    </div>
                  </div>

                  <div {...stylex.props(alertsStyles.actions)}>
                    <Button
                      type="button"
                      variant="danger"
                      disabled={isCancelling}
                      onClick={() => onCancelSilence(silence.id)}
                    >
                      {isCancelling ? 'Cancelling...' : 'Cancel silence'}
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
