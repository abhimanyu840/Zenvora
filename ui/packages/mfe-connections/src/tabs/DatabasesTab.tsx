import { useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  DataTable,
  Drawer,
  EmptyState,
  Input,
  paginateArray,
  Select,
  StatusPill,
  TechnicalDetails,
  type ColumnDef,
  type StatusPillTone,
  type ToastItem,
} from '@zenvora/design-system';
import { openHelpDrawer, useAppDispatch, useAppSelector, useI18n } from '@zenvora/shell';
import {
  createSource,
  deleteSource,
  testSource,
  updateSource,
  type DataSourceConnection,
  type DataSourceKind,
  type TlsMode,
} from '../connectionsApi';
import { setSources } from '../connectionsSlice';
import { connectionsStyles } from '../connections.stylex';
import { validateEndpointUrl, validateSecretRef } from '../validation';
import { AllowPrivateField } from '../components/AllowPrivateField';
import { SecretRefField } from '../components/SecretRefField';

const EMPTY_SOURCES: DataSourceConnection[] = [];

const DATA_SOURCE_SCHEMES = [
  'http',
  'https',
  'postgresql',
  'postgres',
  'redis',
  'rediss',
  'clickhouse',
  'tcp',
] as const;

export interface DatabasesTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
}

function statusTone(status: string): StatusPillTone {
  const s = status.toLowerCase();
  if (s === 'healthy' || s === 'ok') return 'ok';
  if (s === 'degraded' || s === 'warn') return 'warn';
  if (s === 'error' || s === 'failed' || s === 'critical') return 'crit';
  return 'neutral';
}

export function DatabasesTab({ onNotify }: DatabasesTabProps) {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const sources = useAppSelector((s) => s.connections?.sources ?? EMPTY_SOURCES);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<DataSourceConnection | null>(null);
  const [kind, setKind] = useState<DataSourceKind>('clickhouse');
  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [tlsMode, setTlsMode] = useState<TlsMode>('verify-full');
  const [secretRef, setSecretRef] = useState('');
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const openAdd = () => {
    setEditing(null);
    setKind('clickhouse');
    setName('');
    setEndpointUrl('');
    setTlsMode('verify-full');
    setSecretRef('');
    setAllowPrivate(false);
    setFormError(null);
    setDrawerOpen(true);
  };

  const openEdit = (src: DataSourceConnection) => {
    setEditing(src);
    setKind(src.kind);
    setName(src.name);
    setEndpointUrl(src.endpoint_url);
    setTlsMode(src.tls_mode);
    setSecretRef(src.secret_ref ?? '');
    setAllowPrivate(Boolean(src.allow_private));
    setFormError(null);
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    if (!saving) {
      setDrawerOpen(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setActionError(null);

    if (!name.trim()) {
      setFormError('Data source name is required');
      return;
    }
    const urlErr = validateEndpointUrl(endpointUrl, { allowedSchemes: DATA_SOURCE_SCHEMES });
    if (urlErr) {
      setFormError(urlErr);
      return;
    }
    const secErr = validateSecretRef(secretRef);
    if (secErr) {
      setFormError(secErr);
      return;
    }

    const payload = {
      kind,
      name: name.trim(),
      endpoint_url: endpointUrl.trim(),
      tls_mode: tlsMode,
      secret_ref: secretRef.trim(),
      allow_private: allowPrivate,
    };

    if (dataMode === 'demo') {
      if (editing) {
        const next = sources.map((item) =>
          item.id === editing.id
            ? {
                ...item,
                ...payload,
                has_secret: payload.secret_ref !== '',
              }
            : item,
        );
        dispatch(setSources(next));
        onNotify({ title: 'Data source updated (Demo)', description: payload.name, tone: 'ok' });
      } else {
        const created: DataSourceConnection = {
          id: `demo-src-${Date.now()}`,
          tenant_id: 'default',
          ...payload,
          has_secret: payload.secret_ref !== '',
          last_status: 'unconfigured',
          last_latency_ms: null,
          last_checked_at: null,
        };
        dispatch(setSources([...sources, created]));
        onNotify({ title: 'Data source added (Demo)', description: payload.name, tone: 'ok' });
      }
      setDrawerOpen(false);
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        const updated = await updateSource(editing.id, payload, token);
        dispatch(setSources(sources.map((item) => (item.id === editing.id ? updated : item))));
        onNotify({ title: 'Data source updated', description: updated.name, tone: 'ok' });
      } else {
        const created = await createSource(payload, token);
        dispatch(setSources([...sources, created]));
        onNotify({ title: 'Data source created', description: created.name, tone: 'ok' });
      }
      setDrawerOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save data source');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (src: DataSourceConnection) => {
    setActionError(null);
    setProbingId(src.id);

    if (dataMode === 'demo') {
      const simulatedLatency = 3.4;
      const now = new Date().toISOString();
      dispatch(
        setSources(
          sources.map((item) =>
            item.id === src.id
              ? {
                  ...item,
                  last_status: 'healthy',
                  last_latency_ms: simulatedLatency,
                  last_checked_at: now,
                }
              : item,
          ),
        ),
      );
      setProbingId(null);
      onNotify({
        title: `Probe healthy (Demo): ${src.name}`,
        description: `Latency ${simulatedLatency} ms`,
        tone: 'ok',
      });
      return;
    }

    try {
      const res = await testSource(src.id, token);
      dispatch(
        setSources(
          sources.map((item) =>
            item.id === src.id
              ? {
                  ...item,
                  last_status: res.status,
                  last_latency_ms: res.latency_ms,
                  last_checked_at: res.checked_at ?? item.last_checked_at,
                }
              : item,
          ),
        ),
      );
      onNotify({
        title: `Probe ${res.status}: ${src.name}`,
        description:
          res.latency_ms != null ? `Latency ${res.latency_ms} ms` : res.detail ?? 'Completed',
        tone: statusTone(res.status) === 'ok' ? 'ok' : 'warn',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection probe failed';
      setActionError(msg);
      onNotify({ title: 'Probe failed', description: msg, tone: 'crit' });
    } finally {
      setProbingId(null);
    }
  };

  const handleDelete = async (src: DataSourceConnection) => {
    setActionError(null);
    if (dataMode === 'demo') {
      dispatch(setSources(sources.filter((item) => item.id !== src.id)));
      onNotify({ title: 'Data source removed (Demo)', description: src.name, tone: 'info' });
      return;
    }

    try {
      await deleteSource(src.id, token);
      dispatch(setSources(sources.filter((item) => item.id !== src.id)));
      onNotify({ title: 'Data source deleted', description: src.name, tone: 'info' });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete data source');
    }
  };

  return (
    <div role="tabpanel" aria-label="Databases & Storage" {...stylex.props(connectionsStyles.stack)}>
      <div {...stylex.props(connectionsStyles.toolbar)}>
        <h3 {...stylex.props(connectionsStyles.sectionTitle)}>Databases &amp; Storage</h3>
        <Button type="button" variant="primary" onClick={openAdd}>
          Add Data Source
        </Button>
      </div>

      {actionError ? (
        <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
          {actionError}
        </div>
      ) : null}

      {sources.length === 0 ? (
        <EmptyState
          icon="admin"
          title="No databases or storage sources configured"
          description="Register ClickHouse, PostgreSQL, Valkey, or SeaweedFS connections using Vault or environment secret references."
          primaryAction={
            <Button type="button" variant="primary" onClick={openAdd}>
              Add Data Source
            </Button>
          }
          secondaryAction={
            <Button
              type="button"
              variant="secondary"
              onClick={() => dispatch(openHelpDrawer('connections'))}
            >
              Learn more
            </Button>
          }
        />
      ) : (
        <DataTable<DataSourceConnection>
          label="Databases and Storage Sources"
        columns={
          [
            { accessorKey: 'name', header: 'Name' },
            {
              accessorKey: 'kind',
              header: 'Kind',
              cell: ({ row }) => (
                <span {...stylex.props(connectionsStyles.monoCell)}>{row.original.kind}</span>
              ),
            },
            {
              accessorKey: 'endpoint_url',
              header: 'Endpoint URL',
              cell: ({ row }) => (
                <span {...stylex.props(connectionsStyles.monoCell)}>
                  {row.original.endpoint_url}
                </span>
              ),
            },
            {
              accessorKey: 'tls_mode',
              header: 'TLS Mode',
              cell: ({ row }) => (
                <span {...stylex.props(connectionsStyles.monoCell)}>{row.original.tls_mode}</span>
              ),
            },
            {
              id: 'has_secret',
              header: 'Secret',
              accessorFn: (s) => (s.has_secret ? 'Secret Ref Set' : 'No Secret'),
              cell: ({ row }) => (
                <StatusPill
                  tone={row.original.has_secret ? 'ok' : 'neutral'}
                  label={row.original.has_secret ? 'Secret Ref Set' : 'No Secret'}
                />
              ),
            },
            {
              accessorKey: 'last_status',
              header: 'Status',
              cell: ({ row }) => (
                <StatusPill
                  tone={statusTone(row.original.last_status)}
                  label={row.original.last_status}
                />
              ),
            },
            {
              id: 'latency',
              header: 'Latency',
              accessorFn: (s) => s.last_latency_ms ?? -1,
              cell: ({ row }) => (
                <span {...stylex.props(connectionsStyles.monoCell)}>
                  {row.original.last_latency_ms != null
                    ? `${row.original.last_latency_ms} ms`
                    : '—'}
                </span>
              ),
            },
            {
              id: 'actions',
              header: 'Actions',
              enableSorting: false,
              cell: ({ row }) => (
                <div {...stylex.props(connectionsStyles.actions)}>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={probingId === row.original.id}
                    onClick={() => void handleTest(row.original)}
                  >
                    {probingId === row.original.id ? 'Testing...' : 'Test'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => openEdit(row.original)}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => void handleDelete(row.original)}
                  >
                    Delete
                  </Button>
                </div>
              ),
            },
          ] satisfies ColumnDef<DataSourceConnection>[]
        }
        queryKey={['connections-databases', sources.length, probingId ?? '']}
        fetchPage={(page) => Promise.resolve(paginateArray(sources, page, 25))}
        initialPage={paginateArray(sources, 0, 25)}
        height={400}
        initialSkeletonRows={8}
        getRowId={(src) => src.id}
        emptyMessage="No databases or storage sources configured yet."
      />
      )}

      {drawerOpen ? (
        <Drawer
          open={true}
          onClose={closeDrawer}
          side="right"
          title={editing ? 'Edit Data Source' : 'Add Data Source'}
          description="Configure a workspace-scoped database or object storage connection."
          footer={
            <>
              <Button type="button" variant="secondary" disabled={saving} onClick={closeDrawer}>
                Cancel
              </Button>
              <Button type="submit" form="data-source-form" variant="primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save Data Source'}
              </Button>
            </>
          }
        >
          <form
            id="data-source-form"
            onSubmit={(e) => void handleSubmit(e)}
            {...stylex.props(connectionsStyles.formStack)}
          >
            {formError ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                {formError}
              </div>
            ) : null}

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Kind</span>
              <Select
                aria-label="Data Source Kind"
                value={kind}
                disabled={saving}
                onChange={(e) => setKind(e.target.value as DataSourceKind)}
              >
                <option value="clickhouse">Metrics Time-Series Store</option>
                <option value="postgres">Relational &amp; Vector Store</option>
                <option value="valkey">In-Memory Cache</option>
                <option value="seaweedfs">Object Storage</option>
              </Select>
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Name</span>
              <Input
                aria-label="Data Source Name"
                value={name}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                placeholder="Primary Metrics Store"
              />
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Endpoint URL</span>
              <Input
                aria-label="Data Source Endpoint URL"
                value={endpointUrl}
                disabled={saving}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://metrics-store.internal:8443"
              />
            </label>

            <TechnicalDetails
              summary={t('common.showTechnicalDetails')}
              hideSummary={t('common.hideTechnicalDetails')}
            >
              <div>
                Supported storage engines: ClickHouse (Gorilla+ZSTD), PostgreSQL + pgvector,
                Valkey, SeaweedFS. Example endpoint: https://clickhouse-prod.internal:8443
              </div>
            </TechnicalDetails>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>TLS Mode</span>
              <Select
                aria-label="TLS Mode"
                value={tlsMode}
                disabled={saving}
                onChange={(e) => setTlsMode(e.target.value as TlsMode)}
              >
                <option value="verify-full">verify-full</option>
                <option value="require">require</option>
                <option value="disable">disable</option>
              </Select>
            </label>

            <SecretRefField value={secretRef} onChange={setSecretRef} disabled={saving} />

            <AllowPrivateField
              checked={allowPrivate}
              onChange={setAllowPrivate}
              disabled={saving}
            />
          </form>
        </Drawer>
      ) : null}
    </div>
  );
}
