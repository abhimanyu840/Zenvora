import { useCallback, useEffect, useState, type FormEvent } from 'react';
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
  Select,
  StatusPill,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import { DEMO_CHANGES, DEMO_CHANGE_CORRELATIONS, DEMO_SERVICES } from '../demoData';
import {
  createChange,
  deleteChange,
  listChangeCorrelations,
  listChanges,
  listServices,
  type ChangeEvent,
  type ChangeEventCreateInput,
  type ChangeEventType,
  type IncidentCorrelation,
  type ServiceDefinition,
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
  provenanceNote: {
    fontSize: '12px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
    paddingBlock: '6px',
    paddingInline: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  sectionHeading: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  splitGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
    gap: tokens.spaceMd,
    alignItems: 'start',
  },
  listStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  itemCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  itemHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  itemTitle: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  itemMeta: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  badgesRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
  correlationBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgCanvas,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  correlationText: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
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

const EVENT_TYPE_OPTIONS: readonly { value: ChangeEventType; label: string }[] = [
  { value: 'deploy', label: 'Deploy' },
  { value: 'config', label: 'Config' },
  { value: 'schema', label: 'Schema' },
  { value: 'rollback', label: 'Rollback' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'other', label: 'Other' },
];

function severityTone(severity: string): StatusPillTone {
  const norm = severity.toLowerCase();
  if (norm === 'critical' || norm === 'high') return 'crit';
  if (norm === 'warning' || norm === 'medium') return 'warn';
  return 'neutral';
}

interface ChangeFormState {
  title: string;
  event_type: ChangeEventType;
  version: string;
  environment: string;
  service_id: string;
  host_id: string;
  occurred_at: string;
}

const EMPTY_FORM: ChangeFormState = {
  title: '',
  event_type: 'deploy',
  version: '',
  environment: 'production',
  service_id: '',
  host_id: '',
  occurred_at: '',
};

export function ChangesTab() {
  const token = useAppSelector((state) => state.auth.token);
  const role = useAppSelector((state) => state.auth.role);
  const dataMode = useAppSelector((state) => state.uiShell.dataMode);
  const isDemo = dataMode === 'demo';
  const canWrite = role === 'admin' || role === 'operator';

  const [correlations, setCorrelations] = useState<IncidentCorrelation[]>([]);
  const [changes, setChanges] = useState<ChangeEvent[]>([]);
  const [services, setServices] = useState<ServiceDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof serializeApiError> | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState<ChangeFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (isDemo) {
      setCorrelations(DEMO_CHANGE_CORRELATIONS.items);
      setChanges(DEMO_CHANGES);
      setServices(DEMO_SERVICES);
      setLoading(false);
      return;
    }
    try {
      const [corrRes, changesRes, servicesRes] = await Promise.all([
        listChangeCorrelations(token),
        listChanges(token),
        listServices(token),
      ]);
      setCorrelations(Array.isArray(corrRes.items) ? corrRes.items : []);
      setChanges(Array.isArray(changesRes) ? changesRes : []);
      setServices(Array.isArray(servicesRes) ? servicesRes : []);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setLoading(false);
    }
  }, [token, isDemo]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleOpenCreate = () => {
    setForm(EMPTY_FORM);
    setFormError(null);
    setDrawerOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    const trimmedTitle = form.title.trim();
    if (!trimmedTitle) {
      setFormError('Change title is required.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const payload: ChangeEventCreateInput = {
        title: trimmedTitle,
        event_type: form.event_type,
        version: form.version.trim() || undefined,
        environment: form.environment.trim() || undefined,
        service_id: form.service_id || null,
        host_id: form.host_id.trim() || undefined,
        occurred_at: form.occurred_at.trim() || null,
      };
      await createChange(token, payload);
      setDrawerOpen(false);
      await loadData();
    } catch (err) {
      setFormError(serializeApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (changeId: string) => {
    if (!canWrite) return;
    setDeletingId(changeId);
    try {
      await deleteChange(token, changeId);
      await loadData();
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <>
      <div {...stylex.props(styles.toolbar)}>
        <div {...stylex.props(styles.toolbarLeft)}>
          <Badge tone="neutral">{correlations.length} correlated problems</Badge>
          <Badge tone="neutral">{changes.length} recorded changes</Badge>
        </div>

        <div {...stylex.props(styles.toolbarLeft)}>
          <Button type="button" variant="secondary" onClick={() => void loadData()}>
            Refresh
          </Button>
          {canWrite ? (
            <Button type="button" variant="primary" onClick={handleOpenCreate}>
              Record Change Event
            </Button>
          ) : null}
        </div>
      </div>

      <div {...stylex.props(styles.provenanceNote)}>
        Correlations use recorded change events (manual API/UI ingest). Incidents are matched to
        preceding or near-concurrent changes by service, host, or workspace scope.
      </div>

      {error ? (
        <ErrorPanel
          error={error}
          title="Unable to load change correlations"
          onRetry={() => void loadData()}
        />
      ) : null}

      {loading ? <CardListSkeleton cards={3} /> : null}

      {!loading && !error ? (
        <div {...stylex.props(styles.splitGrid)}>
          <div {...stylex.props(styles.listStack)}>
            <h3 {...stylex.props(styles.sectionHeading)}>Correlated Problems</h3>
            {correlations.length === 0 ? (
              <Card>
                <EmptyState
                  icon="alerts"
                  title="No correlated problems"
                  description="No open or recent incidents matched recorded change events in the correlation window."
                />
              </Card>
            ) : (
              correlations.map((incident) => (
                <Card key={incident.incident_id}>
                  <div {...stylex.props(styles.itemCard)}>
                    <div {...stylex.props(styles.itemHeader)}>
                      <div>
                        <h4 {...stylex.props(styles.itemTitle)}>{incident.title}</h4>
                        <span {...stylex.props(styles.itemMeta)}>
                          Host: {incident.host_id || 'workspace'} • {incident.created_at}
                        </span>
                      </div>
                      <StatusPill
                        tone={severityTone(incident.severity)}
                        label={incident.severity}
                      />
                    </div>

                    {incident.correlations.length > 0 ? (
                      incident.correlations.map((corr) => (
                        <div
                          key={`${incident.incident_id}-${corr.change_id}`}
                          {...stylex.props(styles.correlationBox)}
                        >
                          <div {...stylex.props(styles.badgesRow)}>
                            <Badge tone="warn">{corr.annotation}</Badge>
                            {corr.match_reason ? (
                              <Badge tone="neutral">scope: {corr.match_reason}</Badge>
                            ) : null}
                          </div>
                          <span {...stylex.props(styles.itemMeta)}>
                            {corr.event_type} {corr.version ? `v${corr.version}` : ''} •{' '}
                            {corr.occurred_at}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div {...stylex.props(styles.badgesRow)}>
                        {incident.annotations.map((note, idx) => (
                          <Badge key={idx} tone="warn">
                            {note}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>
              ))
            )}
          </div>

          <div {...stylex.props(styles.listStack)}>
            <h3 {...stylex.props(styles.sectionHeading)}>Recorded Change Events</h3>
            {changes.length === 0 ? (
              <Card>
                <EmptyState
                  icon="logs"
                  title="No change events recorded"
                  description="Record a deployment, configuration, or schema change to correlate against future incidents."
                />
              </Card>
            ) : (
              changes.map((chg) => (
                <Card key={chg.id}>
                  <div {...stylex.props(styles.itemCard)}>
                    <div {...stylex.props(styles.itemHeader)}>
                      <div>
                        <h4 {...stylex.props(styles.itemTitle)}>{chg.title}</h4>
                        <span {...stylex.props(styles.itemMeta)}>
                          {chg.service_name || chg.host_id || 'workspace'} • {chg.occurred_at}
                        </span>
                      </div>
                      <div {...stylex.props(styles.badgesRow)}>
                        <Badge tone="neutral">{chg.event_type}</Badge>
                        {chg.version ? <Badge tone="neutral">{chg.version}</Badge> : null}
                        {chg.environment ? <Badge tone="neutral">{chg.environment}</Badge> : null}
                      </div>
                    </div>

                    <div {...stylex.props(styles.itemHeader)}>
                      <span {...stylex.props(styles.itemMeta)}>
                        Source: {chg.source || 'ui'} {chg.actor ? `• Actor: ${chg.actor}` : ''}
                      </span>
                      {canWrite ? (
                        <Button
                          type="button"
                          variant="danger"
                          disabled={deletingId === chg.id}
                          onClick={() => void handleDelete(chg.id)}
                        >
                          {deletingId === chg.id ? 'Deleting…' : 'Delete'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </Card>
              ))
            )}
          </div>
        </div>
      ) : null}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Record Change Event"
        description="Log a deployment, configuration, or schema change for deterministic incident correlation."
      >
        <form onSubmit={(e) => void handleSubmit(e)} {...stylex.props(styles.form)}>
          {formError ? <div {...stylex.props(styles.formError)}>{formError}</div> : null}

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-title" {...stylex.props(styles.label)}>
              Title *
            </label>
            <Input
              id="change-title"
              value={form.title}
              onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="e.g. Deploy payments-api v2.14.0"
              required
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-type" {...stylex.props(styles.label)}>
              Event Type
            </label>
            <Select
              id="change-type"
              value={form.event_type}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, event_type: e.target.value as ChangeEventType }))
              }
            >
              {EVENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-version" {...stylex.props(styles.label)}>
              Version
            </label>
            <Input
              id="change-version"
              value={form.version}
              onChange={(e) => setForm((prev) => ({ ...prev, version: e.target.value }))}
              placeholder="e.g. 2.14.0"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-env" {...stylex.props(styles.label)}>
              Environment
            </label>
            <Input
              id="change-env"
              value={form.environment}
              onChange={(e) => setForm((prev) => ({ ...prev, environment: e.target.value }))}
              placeholder="production"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-service" {...stylex.props(styles.label)}>
              Service (optional)
            </label>
            <Select
              id="change-service"
              value={form.service_id}
              onChange={(e) => setForm((prev) => ({ ...prev, service_id: e.target.value }))}
            >
              <option value="">Workspace-wide / Unassigned</option>
              {services.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.name}
                </option>
              ))}
            </Select>
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-host" {...stylex.props(styles.label)}>
              Host ID (optional)
            </label>
            <Input
              id="change-host"
              value={form.host_id}
              onChange={(e) => setForm((prev) => ({ ...prev, host_id: e.target.value }))}
              placeholder="e.g. prod-api-01"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="change-occurred" {...stylex.props(styles.label)}>
              Occurred At (ISO-8601, optional — defaults to now)
            </label>
            <Input
              id="change-occurred"
              value={form.occurred_at}
              onChange={(e) => setForm((prev) => ({ ...prev, occurred_at: e.target.value }))}
              placeholder="2026-12-12T20:00:00Z"
            />
          </div>

          <div {...stylex.props(styles.drawerFooter)}>
            <Button type="button" variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Saving…' : 'Save Change Event'}
            </Button>
          </div>
        </form>
      </Drawer>
    </>
  );
}
