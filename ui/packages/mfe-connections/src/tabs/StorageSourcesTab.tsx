import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Banner,
  Button,
  Card,
  DataTable,
  EmptyState,
  Input,
  StatusPill,
  TableRegion,
  paginateArray,
  type StatusPillTone,
  type ToastItem,
} from '@zenvora/design-system';
import type { ColumnDef } from '@tanstack/react-table';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import { connectionsStyles } from '../connections.stylex';
import { StorageOnboardingWizard } from '../components/StorageOnboardingWizard';
import {
  fetchStorageSources,
  importStorageSourcesCsv,
  pollStorageSource,
  retryStorageSource,
  rotateStorageSourceCredential,
  type CsvImportResponse,
  type StoragePollState,
  type StorageSource,
} from '../storageSourcesApi';
import { validateSecretRef } from '../validation';

export interface StorageSourcesTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
  initialSources?: StorageSource[];
}

function pollStateLabel(state: StoragePollState): string {
  switch (state) {
    case 'healthy':
      return 'Healthy';
    case 'degraded':
      return 'Degraded';
    case 'credential_error':
      return 'Credential error';
    case 'unreachable':
      return 'Unreachable';
    case 'disabled':
      return 'Disabled';
    default:
      return 'Pending';
  }
}

function pollStateTone(state: StoragePollState): StatusPillTone {
  switch (state) {
    case 'healthy':
      return 'ok';
    case 'degraded':
      return 'warn';
    case 'credential_error':
    case 'unreachable':
      return 'crit';
    default:
      return 'neutral';
  }
}

export function StorageSourcesTab({
  onNotify,
  initialSources,
}: StorageSourcesTabProps) {
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);

  const [sources, setSources] = useState<StorageSource[]>(initialSources ?? []);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(
    initialSources?.[0]?.id ?? null,
  );
  const [pollingId, setPollingId] = useState<string | null>(null);

  // Credential Health panel state (ST-23)
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateSecretRef, setRotateSecretRef] = useState('');
  const [rotateNote, setRotateNote] = useState('');
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [retrying, setRetrying] = useState(false);

  // Bulk CSV import state (ST-24)
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvResult, setCsvResult] = useState<CsvImportResponse | null>(null);

  const loadSources = useCallback(
    async (signal?: AbortSignal) => {
      if (dataMode === 'demo' || initialSources !== undefined) {
        return;
      }
      setLoading(true);
      setActionError(null);
      try {
        const list = await fetchStorageSources(token, signal);
        setSources(list);
        if (list.length > 0) {
          setSelectedSourceId((prev) => prev ?? list[0].id);
        }
      } catch (err) {
        if (signal?.aborted) return;
        setActionError(serializeApiError(err).message);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [dataMode, initialSources, token],
  );

  useEffect(() => {
    const ac = new AbortController();
    void loadSources(ac.signal);
    return () => ac.abort();
  }, [loadSources]);

  const selectedSource =
    sources.find((s) => s.id === selectedSourceId) ??
    sources.find((s) => s.poll_state === 'credential_error' || s.consecutive_auth_failures >= 3) ??
    sources[0] ??
    null;

  const isLockedOut = Boolean(
    selectedSource &&
      (selectedSource.poll_state === 'credential_error' ||
        selectedSource.consecutive_auth_failures >= 3),
  );

  const handlePollNow = async (src: StorageSource) => {
    setActionError(null);
    if (dataMode === 'demo') {
      onNotify({ tone: 'ok', title: `Polled "${src.name}" (demo)` });
      return;
    }
    setPollingId(src.id);
    try {
      const updated = await pollStorageSource(src.id, token);
      setSources((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      onNotify({ tone: 'ok', title: `Polled "${src.name}"` });
    } catch (err) {
      setActionError(serializeApiError(err).message);
    } finally {
      setPollingId(null);
    }
  };

  const handleRotateSubmit = async () => {
    if (!selectedSource) return;
    setRotateError(null);
    const trimmedRef = rotateSecretRef.trim();
    if (!trimmedRef) {
      setRotateError('New secret_ref pointer is required');
      return;
    }
    const refErr = validateSecretRef(trimmedRef);
    if (refErr) {
      setRotateError(refErr);
      return;
    }

    if (dataMode === 'demo') {
      const updated: StorageSource = {
        ...selectedSource,
        secret_ref: trimmedRef,
        consecutive_auth_failures: 0,
        poll_state: 'pending',
        credential_rotated_at: new Date().toISOString(),
      };
      setSources((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setRotateOpen(false);
      setRotateSecretRef('');
      setRotateNote('');
      onNotify({ tone: 'ok', title: `Credential rotated for "${selectedSource.name}"` });
      return;
    }

    setRotating(true);
    try {
      const updated = await rotateStorageSourceCredential(
        selectedSource.id,
        {
          secret_ref: trimmedRef,
          note: rotateNote.trim() || undefined,
        },
        token,
      );
      setSources((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setRotateOpen(false);
      setRotateSecretRef('');
      setRotateNote('');
      onNotify({ tone: 'ok', title: `Credential rotated for "${selectedSource.name}"` });
    } catch (err) {
      setRotateError(serializeApiError(err).message);
    } finally {
      setRotating(false);
    }
  };

  const handleRetryNow = async () => {
    if (!selectedSource) return;
    setActionError(null);
    if (dataMode === 'demo') {
      const updated: StorageSource = {
        ...selectedSource,
        consecutive_auth_failures: 0,
        poll_state: 'pending',
      };
      setSources((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      onNotify({ tone: 'ok', title: `Lockout cleared for "${selectedSource.name}"` });
      return;
    }

    setRetrying(true);
    try {
      const updated = await retryStorageSource(selectedSource.id, token);
      setSources((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      onNotify({ tone: 'ok', title: `Retry queued for "${selectedSource.name}"` });
    } catch (err) {
      setActionError(serializeApiError(err).message);
    } finally {
      setRetrying(false);
    }
  };

  const handleCsvFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setCsvResult(null);
  };

  const handleCsvRun = async (dryRun: boolean) => {
    setActionError(null);
    if (!csvText.trim()) {
      setActionError('Paste or upload a CSV payload before running validation');
      return;
    }
    setCsvBusy(true);
    try {
      const res = await importStorageSourcesCsv(csvText, dryRun, token);
      setCsvResult(res);
      if (res.errors.length === 0) {
        onNotify({
          tone: 'ok',
          title: dryRun
            ? `CSV dry-run passed (${res.valid_rows.length} valid rows)`
            : `Imported ${res.imported_count ?? res.valid_rows.length} storage sources`,
        });
        if (!dryRun) {
          void loadSources();
        }
      } else {
        onNotify({
          tone: 'warn',
          title: `CSV validation found ${res.errors.length} error(s)`,
        });
      }
    } catch (err) {
      setActionError(serializeApiError(err).message);
    } finally {
      setCsvBusy(false);
    }
  };

  const columns: ColumnDef<StorageSource>[] = [
    {
      id: 'name',
      header: 'Storage Source',
      cell: ({ row }) => {
        const src = row.original;
        return (
          <div>
            <strong>{src.name}</strong>
            <div {...stylex.props(connectionsStyles.itemMeta)}>
              {src.pack_id} · {src.endpoint_url}
            </div>
          </div>
        );
      },
    },
    {
      id: 'health',
      header: 'Health',
      cell: ({ row }) => {
        const src = row.original;
        return (
          <div {...stylex.props(connectionsStyles.actions)}>
            <StatusPill
              label={pollStateLabel(src.poll_state)}
              tone={pollStateTone(src.poll_state)}
            />
            {src.tls_mode === 'insecure_expiring' ? (
              <Badge tone="warn">TLS Expiring Override</Badge>
            ) : null}
          </div>
        );
      },
    },
    {
      id: 'auth',
      header: 'Credential Ref',
      cell: ({ row }) => (
        <span {...stylex.props(connectionsStyles.itemMeta)}>
          {row.original.secret_ref || 'none'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: 'Actions',
      enableSorting: false,
      cell: ({ row }) => {
        const src = row.original;
        return (
          <div {...stylex.props(connectionsStyles.actions)}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setSelectedSourceId(src.id);
                setRotateOpen(false);
                setRotateError(null);
              }}
            >
              Credential Health
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pollingId === src.id}
              onClick={() => void handlePollNow(src)}
            >
              {pollingId === src.id ? 'Polling…' : 'Poll Now'}
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <div {...stylex.props(connectionsStyles.stack)}>
      <div {...stylex.props(connectionsStyles.toolbar)}>
        <div>
          <h2 {...stylex.props(connectionsStyles.title)}>Storage Arrays &amp; Fabrics</h2>
          <p {...stylex.props(connectionsStyles.bodyText)}>
            Onboard SAN/NAS storage arrays via site collectors using pointer-only{' '}
            <code>secret_ref</code> credentials.
          </p>
        </div>
        <div {...stylex.props(connectionsStyles.actions)}>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setCsvOpen((prev) => !prev)}
          >
            {csvOpen ? 'Hide Bulk CSV Import' : 'Bulk CSV Import'}
          </Button>
          <Button type="button" variant="primary" onClick={() => setWizardOpen(true)}>
            Add storage source
          </Button>
        </div>
      </div>

      {actionError ? (
        <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
          {actionError}
        </div>
      ) : null}

      {loading ? (
        <Card>
          <p {...stylex.props(connectionsStyles.bodyText)}>Loading storage sources…</p>
        </Card>
      ) : sources.length === 0 ? (
        <EmptyState
          title="No storage sources configured"
          description="Add a Hitachi, NetApp, Dell PowerStore, or Redfish/Swordfish array to start collecting inventory and capacity telemetry."
          primaryAction={
            <Button type="button" variant="primary" onClick={() => setWizardOpen(true)}>
              Add storage source
            </Button>
          }
        />
      ) : (
        <DataTable<StorageSource>
          label="Storage Sources"
          columns={columns}
          queryKey={['storage-sources', sources.length, pollingId ?? '']}
          fetchPage={(page) => Promise.resolve(paginateArray(sources, page, 25))}
          initialPage={paginateArray(sources, 0, 25)}
          height={400}
          initialSkeletonRows={4}
          getRowId={(src) => src.id}
          emptyMessage="No storage sources configured"
        />
      )}

      {selectedSource ? (
        <Card>
          <div {...stylex.props(connectionsStyles.formStack)}>
            <div {...stylex.props(connectionsStyles.cardRow)}>
              <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
                Credential Health — {selectedSource.name}
              </h3>
              <Badge tone={isLockedOut ? 'crit' : 'ok'}>
                Auth failures: {selectedSource.consecutive_auth_failures}
              </Badge>
            </div>

            {isLockedOut ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                <strong>Credential lockout active:</strong> Polling is paused after{' '}
                {selectedSource.consecutive_auth_failures} consecutive authentication failures.
                Rotate the <code>secret_ref</code> pointer or click Retry now after fixing
                the Vault/env credential.
              </div>
            ) : (
              <p {...stylex.props(connectionsStyles.bodyText)}>
                Active pointer: <code>{selectedSource.secret_ref || 'none'}</code> · State:{' '}
                <code>{pollStateLabel(selectedSource.poll_state)}</code>
              </p>
            )}

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setRotateOpen((prev) => !prev);
                  setRotateError(null);
                }}
              >
                Rotate credential
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={retrying}
                onClick={() => void handleRetryNow()}
              >
                {retrying ? 'Retrying…' : 'Retry now'}
              </Button>
            </div>

            {rotateOpen ? (
              <div {...stylex.props(connectionsStyles.rotatePanel)}>
                <div {...stylex.props(connectionsStyles.formGrid)}>
                  <label {...stylex.props(connectionsStyles.fieldLabel)}>
                    <span>New Secret Reference (secret_ref)</span>
                    <Input
                      aria-label="Rotate Secret Ref"
                      value={rotateSecretRef}
                      onChange={(e) => setRotateSecretRef(e.target.value)}
                      placeholder="prod/storage-array-v2 or env:ZENVORA_STORAGE_KEY"
                    />
                  </label>
                  <label {...stylex.props(connectionsStyles.fieldLabel)}>
                    <span>Rotation Note (optional)</span>
                    <Input
                      aria-label="Rotation Note"
                      value={rotateNote}
                      onChange={(e) => setRotateNote(e.target.value)}
                      placeholder="Q4 service account rotation"
                    />
                  </label>
                </div>
                {rotateError ? (
                  <p role="alert" {...stylex.props(connectionsStyles.fieldError)}>
                    {rotateError}
                  </p>
                ) : null}
                <div {...stylex.props(connectionsStyles.actions)}>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={rotating}
                    onClick={() => void handleRotateSubmit()}
                  >
                    {rotating ? 'Rotating…' : 'Confirm credential rotation'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={rotating}
                    onClick={() => {
                      setRotateOpen(false);
                      setRotateSecretRef('');
                      setRotateError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}

      {csvOpen ? (
        <Card>
          <div {...stylex.props(connectionsStyles.formStack)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Bulk CSV Storage Import (Dry-Run First)
            </h3>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              Required headers: <code>name,site,pack_id,endpoint_url,auth_type,secret_ref</code>.
              Plaintext password/token columns are rejected.
            </p>
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Upload CSV File"
              onChange={(e) => void handleCsvFileUpload(e)}
            />
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>CSV Payload</span>
              <textarea
                aria-label="Bulk CSV Payload"
                value={csvText}
                onChange={(e) => {
                  setCsvText(e.target.value);
                  setCsvResult(null);
                }}
                placeholder="name,site,pack_id,endpoint_url,auth_type,secret_ref"
                {...stylex.props(connectionsStyles.textarea)}
              />
            </label>

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                disabled={csvBusy}
                onClick={() => void handleCsvRun(true)}
              >
                {csvBusy ? 'Validating…' : 'Validate CSV (Dry-Run)'}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={
                  csvBusy ||
                  !csvResult ||
                  csvResult.errors.length > 0 ||
                  csvResult.valid_rows.length === 0
                }
                onClick={() => void handleCsvRun(false)}
              >
                Commit CSV Import
              </Button>
            </div>

            {csvResult ? (
              <div {...stylex.props(connectionsStyles.formStack)}>
                <Banner tone={csvResult.errors.length > 0 ? 'warn' : 'info'}>
                  Rows scanned: {csvResult.total_rows} · Valid: {csvResult.valid_rows.length} ·
                  Errors: {csvResult.errors.length}
                </Banner>

                {csvResult.errors.length > 0 ? (
                  <TableRegion label="CSV Validation Errors">
                    <thead>
                      <tr>
                        <th {...stylex.props(connectionsStyles.th)}>Row</th>
                        <th {...stylex.props(connectionsStyles.th)}>Field</th>
                        <th {...stylex.props(connectionsStyles.th)}>Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {csvResult.errors.map((err, idx) => (
                        <tr key={`${err.row}-${err.field}-${idx}`}>
                          <td {...stylex.props(connectionsStyles.td)}>{err.row}</td>
                          <td {...stylex.props(connectionsStyles.td)}>
                            <code>{err.field}</code>
                          </td>
                          <td {...stylex.props(connectionsStyles.td)}>{err.error}</td>
                        </tr>
                      ))}
                    </tbody>
                  </TableRegion>
                ) : null}
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}

      <StorageOnboardingWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onNotify={onNotify}
        onCreated={(created) => {
          setSources((prev) => [created, ...prev]);
          setSelectedSourceId(created.id);
        }}
      />
    </div>
  );
}
