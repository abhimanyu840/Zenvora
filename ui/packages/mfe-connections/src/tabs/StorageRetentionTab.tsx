import { useEffect, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Badge, Button, Card, Input, type ToastItem } from '@zenvora/design-system';
import { useAppDispatch, useAppSelector } from '@zenvora/shell';
import { updateRetentionPolicy, type RetentionPolicy } from '../connectionsApi';
import { connectionsStyles } from '../connections.stylex';
import { setRetentionPolicy } from '../connectionsSlice';
import { DatabasesTab } from './DatabasesTab';

const DEFAULT_RETENTION: RetentionPolicy = {
  metrics_raw_days: 30,
  metrics_rollup_days: 365,
  logs_days: 30,
  traces_days: 14,
  audit_days: 365,
};

export interface StorageRetentionTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
}

function clampDays(raw: string, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(3650, Math.max(1, n));
}

export function StorageRetentionTab({ onNotify }: StorageRetentionTabProps) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const role = useAppSelector((s) => s.auth.role);
  const isAdmin = role === 'admin';
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const retentionPolicy = useAppSelector(
    (s) => s.connections?.retentionPolicy ?? DEFAULT_RETENTION,
  );

  const [metricsRawDays, setMetricsRawDays] = useState(
    String(retentionPolicy.metrics_raw_days),
  );
  const [metricsRollupDays, setMetricsRollupDays] = useState(
    String(retentionPolicy.metrics_rollup_days),
  );
  const [logsDays, setLogsDays] = useState(String(retentionPolicy.logs_days));
  const [tracesDays, setTracesDays] = useState(String(retentionPolicy.traces_days));
  const [auditDays, setAuditDays] = useState(String(retentionPolicy.audit_days));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setMetricsRawDays(String(retentionPolicy.metrics_raw_days));
    setMetricsRollupDays(String(retentionPolicy.metrics_rollup_days));
    setLogsDays(String(retentionPolicy.logs_days));
    setTracesDays(String(retentionPolicy.traces_days));
    setAuditDays(String(retentionPolicy.audit_days));
  }, [retentionPolicy]);

  // [HUMAN REVIEW] T-32-08: Retention policy mutations are gated to auth.role === 'admin' in UI and require_role("admin") on PUT /api/v1/connections/retention
  const handleSaveRetention = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      return;
    }
    setFormError(null);

    const payload: RetentionPolicy = {
      metrics_raw_days: clampDays(metricsRawDays, retentionPolicy.metrics_raw_days),
      metrics_rollup_days: clampDays(metricsRollupDays, retentionPolicy.metrics_rollup_days),
      logs_days: clampDays(logsDays, retentionPolicy.logs_days),
      traces_days: clampDays(tracesDays, retentionPolicy.traces_days),
      audit_days: clampDays(auditDays, retentionPolicy.audit_days),
    };

    if (dataMode === 'demo') {
      const next: RetentionPolicy = {
        ...retentionPolicy,
        ...payload,
        updated_at: new Date().toISOString(),
      };
      dispatch(setRetentionPolicy(next));
      onNotify({ title: 'Retention policy updated (demo)', tone: 'ok' });
      return;
    }

    setSaving(true);
    try {
      const saved = await updateRetentionPolicy(payload, token);
      dispatch(setRetentionPolicy(saved));
      onNotify({ title: 'Data retention policy saved', tone: 'ok' });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to update retention policy');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div {...stylex.props(connectionsStyles.stack)}>
      <DatabasesTab onNotify={onNotify} />

      <Card>
        <form
          onSubmit={(e) => void handleSaveRetention(e)}
          {...stylex.props(connectionsStyles.formStack)}
        >
          <div {...stylex.props(connectionsStyles.toolbar)}>
            <div>
              <h3 {...stylex.props(connectionsStyles.sectionTitle)}>Data Retention Policy</h3>
              <p {...stylex.props(connectionsStyles.fieldHint)}>
                Configure per-tenant TTL windows (1–3650 days) for ClickHouse raw/rollup metrics, logs, traces, and audit records.
              </p>
            </div>
            <Badge tone={isAdmin ? 'ok' : 'neutral'}>
              {isAdmin ? 'Admin Editable' : 'Read-Only'}
            </Badge>
          </div>

          {!isAdmin ? (
            <div {...stylex.props(connectionsStyles.infoBox)}>
              Read-only view: administrator role is required to modify tenant data retention policies (current role: {role || 'viewer'}).
            </div>
          ) : null}

          <div {...stylex.props(connectionsStyles.formGrid)}>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Raw Metrics (days)</span>
              <Input
                aria-label="Raw Metrics Retention Days"
                type="number"
                min={1}
                max={3650}
                disabled={!isAdmin || saving}
                value={metricsRawDays}
                onChange={(e) => setMetricsRawDays(e.target.value)}
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Rollup Metrics (days)</span>
              <Input
                aria-label="Rollup Metrics Retention Days"
                type="number"
                min={1}
                max={3650}
                disabled={!isAdmin || saving}
                value={metricsRollupDays}
                onChange={(e) => setMetricsRollupDays(e.target.value)}
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Logs (days)</span>
              <Input
                aria-label="Logs Retention Days"
                type="number"
                min={1}
                max={3650}
                disabled={!isAdmin || saving}
                value={logsDays}
                onChange={(e) => setLogsDays(e.target.value)}
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Traces (days)</span>
              <Input
                aria-label="Traces Retention Days"
                type="number"
                min={1}
                max={3650}
                disabled={!isAdmin || saving}
                value={tracesDays}
                onChange={(e) => setTracesDays(e.target.value)}
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Audit Logs (days)</span>
              <Input
                aria-label="Audit Retention Days"
                type="number"
                min={1}
                max={3650}
                disabled={!isAdmin || saving}
                value={auditDays}
                onChange={(e) => setAuditDays(e.target.value)}
              />
            </label>
          </div>

          {formError ? (
            <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
              {formError}
            </div>
          ) : null}

          {isAdmin ? (
            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save Retention Policy'}
              </Button>
            </div>
          ) : null}
        </form>
      </Card>
    </div>
  );
}
