import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  ErrorPanel,
  Input,
  Modal,
  Select,
  StatusPill,
  TableRegion,
  TableSkeleton,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import { DEMO_SERVICES } from '../demoData';
import {
  createService,
  deleteService,
  listServices,
  updateService,
  type ServiceCreateInput,
  type ServiceDefinition,
  type ServiceHealthStatus,
  type ServiceTier,
  type ServiceUpdateInput,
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
  th: {
    paddingBlock: '10px',
    paddingInline: tokens.spaceMd,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    color: tokens.textMuted,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    whiteSpace: 'nowrap',
  },
  td: {
    paddingBlock: '12px',
    paddingInline: tokens.spaceMd,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    color: tokens.textPrimary,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    verticalAlign: 'middle',
  },
  nameCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  serviceName: {
    fontWeight: 600,
    color: tokens.textPrimary,
  },
  serviceSlug: {
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textMuted,
  },
  monoCell: {
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  actionsCell: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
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
  },
  textarea: {
    minHeight: '72px',
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusSm,
    paddingBlock: '8px',
    paddingInline: '10px',
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    resize: 'vertical',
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

const TIER_OPTIONS: readonly { value: ServiceTier; label: string }[] = [
  { value: 'critical', label: 'Critical' },
  { value: 'standard', label: 'Standard' },
  { value: 'internal', label: 'Internal' },
];

function healthTone(status?: ServiceHealthStatus): StatusPillTone {
  if (status === 'healthy') return 'ok';
  if (status === 'degraded') return 'warn';
  if (status === 'critical') return 'crit';
  return 'neutral';
}

function healthLabel(status?: ServiceHealthStatus): string {
  if (status === 'healthy') return 'Healthy';
  if (status === 'degraded') return 'Degraded';
  if (status === 'critical') return 'Critical';
  return 'No data';
}

function tierTone(tier: ServiceTier): 'crit' | 'warn' | 'neutral' {
  if (tier === 'critical') return 'crit';
  if (tier === 'standard') return 'warn';
  return 'neutral';
}

function formatSloCompliance(svc: ServiceDefinition): string {
  if ((svc.slo_count ?? 0) === 0) {
    return 'No SLOs';
  }
  if (svc.slo_compliance_pct === null || svc.slo_compliance_pct === undefined) {
    return 'No data';
  }
  return `${svc.slo_compliance_pct.toFixed(2)}%`;
}

function parseCsvIds(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

interface ServiceFormState {
  name: string;
  slug: string;
  owner: string;
  tier: ServiceTier;
  description: string;
  hostIdsText: string;
  entityIdsText: string;
}

const EMPTY_FORM: ServiceFormState = {
  name: '',
  slug: '',
  owner: '',
  tier: 'standard',
  description: '',
  hostIdsText: '',
  entityIdsText: '',
};

export function ServicesTab() {
  const token = useAppSelector((state) => state.auth.token);
  const role = useAppSelector((state) => state.auth.role);
  const dataMode = useAppSelector((state) => state.uiShell.dataMode);
  const isDemo = dataMode === 'demo';
  const canWrite = role === 'admin' || role === 'operator';

  const [services, setServices] = useState<ServiceDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof serializeApiError> | null>(null);
  const [search, setSearch] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceDefinition | null>(null);
  const [form, setForm] = useState<ServiceFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ServiceDefinition | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (isDemo) {
      setServices(DEMO_SERVICES);
      setLoading(false);
      return;
    }
    try {
      const items = await listServices(token);
      setServices(items);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setLoading(false);
    }
  }, [token, isDemo]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (svc) =>
        svc.name.toLowerCase().includes(q) ||
        svc.slug.toLowerCase().includes(q) ||
        svc.owner.toLowerCase().includes(q),
    );
  }, [services, search]);

  const openCreateDrawer = () => {
    setEditingService(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setDrawerOpen(true);
  };

  const openEditDrawer = (svc: ServiceDefinition) => {
    setEditingService(svc);
    setForm({
      name: svc.name,
      slug: svc.slug,
      owner: svc.owner,
      tier: svc.tier,
      description: svc.description,
      hostIdsText: svc.host_ids.join(', '),
      entityIdsText: svc.entity_ids.join(', '),
    });
    setFormError(null);
    setDrawerOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      setFormError('Service name is required.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const hostIds = parseCsvIds(form.hostIdsText);
      const entityIds = parseCsvIds(form.entityIdsText);
      if (editingService) {
        const payload: ServiceUpdateInput = {
          name: trimmedName,
          description: form.description.trim(),
          owner: form.owner.trim(),
          tier: form.tier,
          host_ids: hostIds,
          entity_ids: entityIds,
        };
        await updateService(token, editingService.id, payload);
      } else {
        const payload: ServiceCreateInput = {
          name: trimmedName,
          slug: form.slug.trim() ? form.slug.trim().toLowerCase() : null,
          description: form.description.trim(),
          owner: form.owner.trim(),
          tier: form.tier,
          host_ids: hostIds,
          entity_ids: entityIds,
        };
        await createService(token, payload);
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
      await deleteService(token, deleteTarget.id);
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
            <Input
              type="search"
              aria-label="Filter business services"
              placeholder="Filter by name, slug, or owner..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Badge tone="neutral">{services.length} services</Badge>
          </div>
          <div {...stylex.props(styles.actionsCell)}>
            <Button variant="secondary" onClick={() => void load()} disabled={loading}>
              Refresh
            </Button>
            {canWrite ? (
              <Button variant="primary" onClick={openCreateDrawer}>
                Add Service
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      {error ? (
        <ErrorPanel
          error={error}
          title="Unable to load business services"
          onRetry={() => void load()}
        />
      ) : null}

      {loading ? (
        <TableSkeleton rows={5} />
      ) : filteredServices.length === 0 ? (
        <EmptyState
          icon="topology"
          title={services.length === 0 ? 'No business services defined yet' : 'No matching services'}
          description={
            services.length === 0
              ? 'Define business services and map host or entity IDs to track SLO compliance and open problems.'
              : 'Try adjusting your search filter.'
          }
          primaryAction={
            canWrite && services.length === 0 ? (
              <Button variant="primary" onClick={openCreateDrawer}>
                Add Service
              </Button>
            ) : undefined
          }
        />
      ) : (
        <TableRegion label="Business services">
          <thead>
            <tr>
              <th {...stylex.props(styles.th)}>Service</th>
              <th {...stylex.props(styles.th)}>Tier</th>
              <th {...stylex.props(styles.th)}>Health</th>
              <th {...stylex.props(styles.th)}>SLO Compliance</th>
              <th {...stylex.props(styles.th)}>Open Problems</th>
              <th {...stylex.props(styles.th)}>Owner</th>
              {canWrite ? <th {...stylex.props(styles.th)}>Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {filteredServices.map((svc) => {
              const openProblems = svc.open_problems ?? 0;
              return (
                <tr key={svc.id}>
                  <td {...stylex.props(styles.td)}>
                    <div {...stylex.props(styles.nameCell)}>
                      <span {...stylex.props(styles.serviceName)}>{svc.name}</span>
                      <span {...stylex.props(styles.serviceSlug)}>{svc.slug}</span>
                    </div>
                  </td>
                  <td {...stylex.props(styles.td)}>
                    <Badge tone={tierTone(svc.tier)}>{svc.tier}</Badge>
                  </td>
                  <td {...stylex.props(styles.td)}>
                    <StatusPill
                      tone={healthTone(svc.health_status)}
                      label={healthLabel(svc.health_status)}
                    />
                  </td>
                  <td {...stylex.props(styles.td, styles.monoCell)}>
                    {formatSloCompliance(svc)}
                  </td>
                  <td {...stylex.props(styles.td, styles.monoCell)}>
                    {openProblems > 0 ? (
                      <Badge tone={(svc.critical_problems ?? 0) > 0 ? 'crit' : 'warn'}>
                        {openProblems}
                      </Badge>
                    ) : (
                      '0'
                    )}
                  </td>
                  <td {...stylex.props(styles.td)}>
                    {svc.owner ? svc.owner : 'Unassigned'}
                  </td>
                  {canWrite ? (
                    <td {...stylex.props(styles.td)}>
                      <div {...stylex.props(styles.actionsCell)}>
                        <Button variant="secondary" onClick={() => openEditDrawer(svc)}>
                          Edit
                        </Button>
                        <Button variant="danger" onClick={() => setDeleteTarget(svc)}>
                          Delete
                        </Button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </TableRegion>
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingService ? `Edit ${editingService.name}` : 'Create Business Service'}
        description="Map hosts and topology entities to a business service for SLO and incident rollups."
        footer={
          <div {...stylex.props(styles.drawerFooter)}>
            <Button variant="secondary" onClick={() => setDrawerOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="service-crud-form" variant="primary" disabled={submitting}>
              {submitting ? 'Saving...' : editingService ? 'Save Changes' : 'Create Service'}
            </Button>
          </div>
        }
      >
        <form id="service-crud-form" onSubmit={handleSave} {...stylex.props(styles.form)}>
          {formError ? <div {...stylex.props(styles.formError)}>{formError}</div> : null}

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-name" {...stylex.props(styles.label)}>
              Service Name
            </label>
            <Input
              id="svc-name"
              required
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="Checkout API"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-slug" {...stylex.props(styles.label)}>
              Slug
            </label>
            <Input
              id="svc-slug"
              value={form.slug}
              disabled={Boolean(editingService)}
              onChange={(e) => setForm((prev) => ({ ...prev, slug: e.target.value }))}
              placeholder="checkout-api (auto-generated if blank)"
            />
            <span {...stylex.props(styles.hint)}>
              Lowercase alphanumeric and hyphens only. Immutable after creation.
            </span>
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-tier" {...stylex.props(styles.label)}>
              Tier
            </label>
            <Select
              id="svc-tier"
              aria-label="Service tier"
              value={form.tier}
              options={TIER_OPTIONS}
              onValueChange={(value) =>
                setForm((prev) => ({ ...prev, tier: value as ServiceTier }))
              }
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-owner" {...stylex.props(styles.label)}>
              Owner
            </label>
            <Input
              id="svc-owner"
              value={form.owner}
              onChange={(e) => setForm((prev) => ({ ...prev, owner: e.target.value }))}
              placeholder="Platform SRE"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-description" {...stylex.props(styles.label)}>
              Description
            </label>
            <textarea
              id="svc-description"
              value={form.description}
              onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="Customer-facing checkout and payment orchestration."
              {...stylex.props(styles.textarea)}
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-hosts" {...stylex.props(styles.label)}>
              Host IDs (comma-separated)
            </label>
            <Input
              id="svc-hosts"
              value={form.hostIdsText}
              onChange={(e) => setForm((prev) => ({ ...prev, hostIdsText: e.target.value }))}
              placeholder="web-01, web-02"
            />
          </div>

          <div {...stylex.props(styles.fieldGroup)}>
            <label htmlFor="svc-entities" {...stylex.props(styles.label)}>
              Entity IDs (comma-separated)
            </label>
            <Input
              id="svc-entities"
              value={form.entityIdsText}
              onChange={(e) => setForm((prev) => ({ ...prev, entityIdsText: e.target.value }))}
              placeholder="svc:checkout, db:orders"
            />
          </div>
        </form>
      </Drawer>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Business Service"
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
          Delete <strong>{deleteTarget?.name}</strong> and its associated SLO definitions?
        </p>
      </Modal>
    </>
  );
}
