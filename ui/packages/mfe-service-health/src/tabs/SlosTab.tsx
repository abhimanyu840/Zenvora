import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  Drawer,
  EmptyState,
  ErrorPanel,
  Input,
  Modal,
  Select,
  StatusPill,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import { SloBurnChart } from '../charts/SloBurnChart';
import { DEMO_SERVICES, DEMO_SLOS } from '../demoData';
import {
  createSlo,
  deleteSlo,
  listServices,
  listSlos,
  updateSlo,
  type BudgetStatus,
  type ServiceDefinition,
  type ServiceSlo,
  type SliComparator,
  type SliIndicator,
  type SloCreateInput,
  type SloEvaluation,
  type SloUpdateInput,
} from '../serviceHealthApi';

const styles = stylex.create({
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  toolbarLeft: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  actionsRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
    gap: tokens.spaceMd,
  },
  sloCardBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  cardHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  titleBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
  },
  sloTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  serviceSubtitle: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  badgesRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
  metricsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: tokens.spaceSm,
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgCanvas,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  metricItem: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  metricLabel: {
    fontSize: '11px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  metricValue: {
    fontSize: '14px',
    fontWeight: 700,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    color: tokens.textPrimary,
  },
  cardFooter: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceXs,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: tokens.borderSubtle,
  },
  metricRef: {
    fontSize: '11px',
    fontFamily: tokens.fontMono,
    color: tokens.textMuted,
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  label: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  hint: {
    fontSize: '11px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
    lineHeight: 1.4,
  },
  drawerFooter: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: tokens.spaceSm,
  },
  formError: {
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusCrit,
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
    fontSize: '12px',
    fontFamily: tokens.fontSans,
  },
});

const INDICATOR_OPTIONS: readonly { value: SliIndicator; label: string }[] = [
  { value: 'availability', label: 'Availability (%)' },
  { value: 'latency', label: 'Latency (threshold)' },
  { value: 'errors', label: 'Errors (rate/count)' },
];

const WINDOW_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
];

const COMPARATOR_OPTIONS: readonly { value: SliComparator; label: string }[] = [
  { value: '<=', label: '<=' },
  { value: '<', label: '<' },
  { value: '>=', label: '>=' },
  { value: '>', label: '>' },
];

function budgetTone(status: BudgetStatus): StatusPillTone {
  if (status === 'healthy') return 'ok';
  if (status === 'warning') return 'warn';
  if (status === 'breached') return 'crit';
  return 'neutral';
}

function budgetLabel(status: BudgetStatus): string {
  if (status === 'healthy') return 'Healthy';
  if (status === 'warning') return 'Warning';
  if (status === 'breached') return 'Breached';
  return 'No data';
}

function burnBadgeTone(burnRate: number | null): 'ok' | 'warn' | 'crit' | 'neutral' {
  if (burnRate === null || !Number.isFinite(burnRate)) return 'neutral';
  if (burnRate >= 6) return 'crit';
  if (burnRate > 2) return 'warn';
  return 'ok';
}

interface SloFormState {
  service_id: string;
  name: string;
  indicator: SliIndicator;
  target_pct: string;
  window_days: '1' | '7' | '30';
  metric_name: string;
  comparator: SliComparator;
  threshold_value: string;
}

const EMPTY_FORM: SloFormState = {
  service_id: '',
  name: '',
  indicator: 'availability',
  target_pct: '99.9',
  window_days: '30',
  metric_name: '',
  comparator: '<=',
  threshold_value: '',
};

export function SlosTab() {
  const token = useAppSelector((state) => state.auth.token);
  const role = useAppSelector((state) => state.auth.role);
  const dataMode = useAppSelector((state) => state.uiShell.dataMode);
  const isDemo = dataMode === 'demo';
  const canWrite = role === 'admin' || role === 'operator';

  const [services, setServices] = useState<ServiceDefinition[]>([]);
  const [evaluations, setEvaluations] = useState<SloEvaluation[]>([]);
  const [serviceFilter, setServiceFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof serializeApiError> | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingSlo, setEditingSlo] = useState<ServiceSlo | null>(null);
  const [form, setForm] = useState<SloFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ServiceSlo | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (isDemo) {
      setServices(DEMO_SERVICES);
      setEvaluations(DEMO_SLOS);
      setLoading(false);
      return;
    }
    try {
      const [svcList, sloList] = await Promise.all([
        listServices(token),
        listSlos(token, { includeEvaluation: true }),
      ]);
      setServices(svcList);
      setEvaluations(sloList);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setLoading(false);
    }
  }, [token, isDemo]);

  useEffect(() => {
    void load();
  }, [load]);

  const serviceFilterOptions = useMemo(
    () => [
      { value: 'all', label: 'All services' },
      ...services.map((s) => ({ value: s.id, label: s.name })),
    ],
    [services],
  );

  const serviceSelectOptions = useMemo(
    () => services.map((s) => ({ value: s.id, label: s.name })),
    [services],
  );

  const filteredEvaluations = useMemo(() => {
    if (serviceFilter === 'all') return evaluations;
    return evaluations.filter((ev) => ev.slo.service_id === serviceFilter);
  }, [evaluations, serviceFilter]);

  const openCreateDrawer = () => {
    setEditingSlo(null);
    setForm({
      ...EMPTY_FORM,
      service_id: serviceFilter !== 'all' ? serviceFilter : (services[0]?.id ?? ''),
    });
    setFormError(null);
    setDrawerOpen(true);
  };

  const openEditDrawer = (slo: ServiceSlo) => {
    setEditingSlo(slo);
    setForm({
      service_id: slo.service_id,
      name: slo.name,
      indicator: slo.indicator,
      target_pct: String(slo.target_pct),
      window_days: String(slo.window_days) as '1' | '7' | '30',
      metric_name: slo.metric_name,
      comparator: slo.comparator,
      threshold_value:
        slo.threshold_value !== null && slo.threshold_value !== undefined
          ? String(slo.threshold_value)
          : '',
    });
    setFormError(null);
    setDrawerOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = form.name.trim();
    const parsedTarget = Number(form.target_pct);
    if (!trimmedName) {
      setFormError('SLO name is required.');
      return;
    }
    if (!Number.isFinite(parsedTarget) || parsedTarget <= 0 || parsedTarget > 100) {
      setFormError('Target percentage must be greater than 0 and at most 100.');
      return;
    }
    if (!editingSlo && !form.service_id) {
      setFormError('Please select a business service.');
      return;
    }

    const parsedThreshold =
      form.threshold_value.trim() !== '' ? Number(form.threshold_value.trim()) : null;
    if (parsedThreshold !== null && !Number.isFinite(parsedThreshold)) {
      setFormError('Threshold value must be a valid number.');
      return;
    }

    const windowDays = Number(form.window_days) as 1 | 7 | 30;

    setSubmitting(true);
    setFormError(null);
    try {
      if (editingSlo) {
        const payload: SloUpdateInput = {
          name: trimmedName,
          indicator: form.indicator,
          target_pct: parsedTarget,
          window_days: windowDays,
          metric_name: form.metric_name.trim(),
          comparator: form.comparator,
          threshold_value: parsedThreshold,
        };
        await updateSlo(token, editingSlo.id, payload);
      } else {
        const payload: SloCreateInput = {
          service_id: form.service_id,
          name: trimmedName,
          indicator: form.indicator,
          target_pct: parsedTarget,
          window_days: windowDays,
          metric_name: form.metric_name.trim(),
          comparator: form.comparator,
          threshold_value: parsedThreshold,
        };
        await createSlo(token, payload);
      }
      setDrawerOpen(false);
      await load();
    } catch (err) {
      setFormError(serializeApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteSlo(token, deleteTarget.id);
      setDeleteTarget(null);
      await load();
    } catch (err) {
      setError(serializeApiError(err));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Card>
        <div {...stylex.props(styles.toolbar)}>
          <div {...stylex.props(styles.toolbarLeft)}>
            <Select
              aria-label="Filter SLOs by service"
              value={serviceFilter}
              options={serviceFilterOptions}
              onValueChange={setServiceFilter}
            />
            <Badge tone="neutral">{filteredEvaluations.length} SLOs</Badge>
          </div>
          <div {...stylex.props(styles.actionsRow)}>
            <Button variant="secondary" onClick={() => void load()} disabled={loading}>
              Refresh
            </Button>
            {canWrite ? (
              <Button
                variant="primary"
                onClick={openCreateDrawer}
                disabled={services.length === 0}
              >
                Define SLO
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      {error ? (
        <ErrorPanel error={error} title="Unable to load SLOs" onRetry={() => void load()} />
      ) : null}

      {loading ? (
        <CardListSkeleton cards={4} />
      ) : filteredEvaluations.length === 0 ? (
        <EmptyState
          icon="metrics"
          title={evaluations.length === 0 ? 'No SLOs defined yet' : 'No SLOs for selected service'}
          description={
            services.length === 0
              ? 'Create a business service in the Services tab first, then define availability, latency, or error SLOs.'
              : 'Define an SLO with a target percentage and rolling 1d, 7d, or 30d window to track error budgets and burn rate.'
          }
          primaryAction={
            canWrite && services.length > 0 && evaluations.length === 0 ? (
              <Button variant="primary" onClick={openCreateDrawer}>
                Define SLO
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div {...stylex.props(styles.grid)}>
          {filteredEvaluations.map((ev) => {
            const { slo } = ev;
            const observedText =
              ev.observed_pct !== null && ev.observed_pct !== undefined
                ? `${ev.observed_pct.toFixed(2)}%`
                : 'No data yet';
            const remainingText =
              ev.error_budget_remaining_pct !== null &&
              ev.error_budget_remaining_pct !== undefined
                ? `${ev.error_budget_remaining_pct.toFixed(1)}%`
                : 'No data yet';
            const burnText =
              ev.burn_rate !== null && ev.burn_rate !== undefined
                ? `${ev.burn_rate.toFixed(2)}x`
                : 'No data';

            return (
              <Card key={slo.id}>
                <div {...stylex.props(styles.sloCardBody)}>
                  <div {...stylex.props(styles.cardHeader)}>
                    <div {...stylex.props(styles.titleBlock)}>
                      <h3 {...stylex.props(styles.sloTitle)}>{slo.name}</h3>
                      <span {...stylex.props(styles.serviceSubtitle)}>
                        {slo.service_name || slo.service_id}
                      </span>
                    </div>
                    <StatusPill tone={budgetTone(ev.status)} label={budgetLabel(ev.status)} />
                  </div>

                  <div {...stylex.props(styles.badgesRow)}>
                    <Badge tone="neutral">{slo.indicator}</Badge>
                    <Badge tone="neutral">Target {slo.target_pct}%</Badge>
                    <Badge tone="neutral">{slo.window_days}d window</Badge>
                    <Badge tone={burnBadgeTone(ev.burn_rate)}>Burn {burnText}</Badge>
                  </div>

                  <div {...stylex.props(styles.metricsGrid)}>
                    <div {...stylex.props(styles.metricItem)}>
                      <span {...stylex.props(styles.metricLabel)}>Observed</span>
                      <span {...stylex.props(styles.metricValue)}>{observedText}</span>
                    </div>
                    <div {...stylex.props(styles.metricItem)}>
                      <span {...stylex.props(styles.metricLabel)}>Budget Left</span>
                      <span {...stylex.props(styles.metricValue)}>{remainingText}</span>
                    </div>
                    <div {...stylex.props(styles.metricItem)}>
                      <span {...stylex.props(styles.metricLabel)}>Good / Total</span>
                      <span {...stylex.props(styles.metricValue)}>
                        {ev.total_buckets > 0 ? `${ev.good_buckets}/${ev.total_buckets}` : '0/0'}
                      </span>
                    </div>
                  </div>

                  <SloBurnChart
                    sloName={slo.name}
                    observedPct={ev.observed_pct}
                    errorBudgetRemainingPct={ev.error_budget_remaining_pct}
                    burnRate={ev.burn_rate}
                    status={ev.status}
                  />

                  <div {...stylex.props(styles.cardFooter)}>
                    <span {...stylex.props(styles.metricRef)}>
                      {slo.metric_name
                        ? `${slo.metric_name} ${slo.comparator} ${slo.threshold_value ?? ''}`
                        : 'Host uptime / default SLI'}
                    </span>
                    {canWrite ? (
                      <div {...stylex.props(styles.actionsRow)}>
                        <Button variant="secondary" onClick={() => openEditDrawer(slo)}>
                          Edit
                        </Button>
                        <Button variant="danger" onClick={() => setDeleteTarget(slo)}>
                          Delete
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingSlo ? `Edit SLO: ${editingSlo.name}` : 'Define Service Level Objective'}
        description="Configure target compliance and rolling evaluation window."
        footer={
          <div {...stylex.props(styles.drawerFooter)}>
            <Button variant="secondary" onClick={() => setDrawerOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="slo-crud-form" variant="primary" disabled={submitting}>
              {submitting ? 'Saving...' : editingSlo ? 'Save Changes' : 'Create SLO'}
            </Button>
          </div>
        }
      >
        <form id="slo-crud-form" onSubmit={handleSave} {...stylex.props(styles.form)}>
          {formError ? <div {...stylex.props(styles.formError)}>{formError}</div> : null}

          {!editingSlo ? (
            <div {...stylex.props(styles.fieldGroup)}>
              <label htmlFor="slo-service" {...stylex.props(styles.label)}>
                Business Service
              </label>
              <Select
                id="slo-service"
                aria-label="Business Service"
                value={form.service_id}
                options={serviceSelectOptions}
                onValueChange={(value) => setForm((prev) => ({ ...prev, service_id: value }))}
              />
            </div>
          ) : null}

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-name" {...stylex.props(styles.label)}>
              SLO Name
            </label>
            <Input
              id="slo-name"
              required
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="API Availability 99.9%"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-indicator" {...stylex.props(styles.label)}>
              Indicator
            </label>
            <Select
              id="slo-indicator"
              aria-label="SLI Indicator"
              value={form.indicator}
              options={INDICATOR_OPTIONS}
              onValueChange={(value) =>
                setForm((prev) => ({ ...prev, indicator: value as SliIndicator }))
              }
            />
            {form.indicator === 'latency' || form.indicator === 'errors' ? (
              <span {...stylex.props(styles.hint)}>
                Latency and error-rate SLOs require a matching telemetry metric name and threshold
                below to evaluate buckets.
              </span>
            ) : null}
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-target" {...stylex.props(styles.label)}>
              Target (%)
            </label>
            <Input
              id="slo-target"
              type="number"
              step="0.01"
              min="0.01"
              max="100"
              required
              value={form.target_pct}
              onChange={(e) => setForm((prev) => ({ ...prev, target_pct: e.target.value }))}
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-window" {...stylex.props(styles.label)}>
              Rolling Window
            </label>
            <Select
              id="slo-window"
              aria-label="Rolling Window"
              value={form.window_days}
              options={WINDOW_OPTIONS}
              onValueChange={(value) =>
                setForm((prev) => ({ ...prev, window_days: value as '1' | '7' | '30' }))
              }
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-metric" {...stylex.props(styles.label)}>
              Metric Name (optional)
            </label>
            <Input
              id="slo-metric"
              value={form.metric_name}
              onChange={(e) => setForm((prev) => ({ ...prev, metric_name: e.target.value }))}
              placeholder="http.server.duration_ms"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-comparator" {...stylex.props(styles.label)}>
              Comparator
            </label>
            <Select
              id="slo-comparator"
              aria-label="Threshold Comparator"
              value={form.comparator}
              options={COMPARATOR_OPTIONS}
              onValueChange={(value) =>
                setForm((prev) => ({ ...prev, comparator: value as SliComparator }))
              }
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="slo-threshold" {...stylex.props(styles.label)}>
              Threshold Value (optional)
            </label>
            <Input
              id="slo-threshold"
              type="number"
              step="any"
              value={form.threshold_value}
              onChange={(e) => setForm((prev) => ({ ...prev, threshold_value: e.target.value }))}
              placeholder="250"
            />
          </div>
        </form>
      </Drawer>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete SLO"
        size="sm"
        footer={
          <div {...stylex.props(styles.drawerFooter)}>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void handleConfirmDelete()} disabled={deleting}>
              {deleting ? 'Deleting...' : 'Delete'}
            </Button>
          </div>
        }
      >
        <p>
          Delete SLO <strong>{deleteTarget?.name}</strong>?
        </p>
      </Modal>
    </>
  );
}
