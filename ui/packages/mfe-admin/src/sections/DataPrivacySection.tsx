import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  CardListSkeleton,
  ErrorPanel,
  Input,
  Modal,
  Select,
  StatusPill,
} from '@zenvora/design-system';
import {
  resetDemoWorkspace,
  serializeApiError,
  setDataMode,
  useAppDispatch,
  useAppSelector,
} from '@zenvora/shell';
import {
  deleteTenantData,
  exportTenantData,
  fetchAiEngineConfig,
  fetchPrivacyEgressCheck,
  fetchPrivacySettings,
  fetchRetentionPolicy,
  updateAiEngineConfig,
  updatePrivacySettings,
  updateRetentionPolicy,
  type AiEngineConfig,
  type PrivacyEgressCheck,
  type PrivacySettings,
  type RetentionPolicy,
} from '../adminApi';
import { adminStyles } from '../admin.stylex';

const DEFAULT_RETENTION: RetentionPolicy = {
  metrics_raw_days: 30,
  metrics_rollup_days: 365,
  logs_days: 30,
  traces_days: 14,
  audit_days: 365,
};

const DEFAULT_AI_CONFIG: AiEngineConfig = {
  provider: 'template',
  endpoint_url: 'http://127.0.0.1:11434',
  model_name: '',
  pii_masking_enabled: true,
  rag_enabled: true,
};

const DEFAULT_PII_RULES: Record<string, boolean> = {
  mask_emails: true,
  mask_ips: true,
  mask_tokens: true,
  mask_keys: true,
};

const DEFAULT_STORAGE_LOCATIONS = [
  {
    store: 'ClickHouse (Local)',
    purpose: 'Time-series metrics, logs, and traces',
    location: 'Self-hosted local cluster',
  },
  {
    store: 'PostgreSQL (Local)',
    purpose: 'Tenant metadata, RBAC, and immutable audit logs',
    location: 'Self-hosted local cluster',
  },
  {
    store: 'Valkey (Local)',
    purpose: 'Ephemeral session and query cache',
    location: 'Self-hosted local cluster',
  },
  {
    store: 'SeaweedFS (Local)',
    purpose: 'Diagnostic bundles and local attachments',
    location: 'Self-hosted local cluster',
  },
];

export function DataPrivacySection() {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token) ?? '';
  const tenantId = useAppSelector((s) => s.uiShell.tenants[0]?.id) ?? 'default';
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const scenarioStep = useAppSelector((s) => s.uiShell.scenarioStep);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [retention, setRetention] = useState<RetentionPolicy>(DEFAULT_RETENTION);
  const [savingRetention, setSavingRetention] = useState(false);

  const [privacy, setPrivacy] = useState<PrivacySettings>({
    pii_masking_rules: DEFAULT_PII_RULES,
    storage_locations: DEFAULT_STORAGE_LOCATIONS,
  });
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  const [aiConfig, setAiConfig] = useState<AiEngineConfig>(DEFAULT_AI_CONFIG);
  const [savingAi, setSavingAi] = useState(false);

  const [egressCheck, setEgressCheck] = useState<PrivacyEgressCheck | null>(null);
  const [checkingEgress, setCheckingEgress] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      if (!token) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const [retRes, privRes, aiRes, egressRes] = await Promise.allSettled([
          fetchRetentionPolicy(token, signal),
          fetchPrivacySettings(token, signal),
          fetchAiEngineConfig(token, signal),
          fetchPrivacyEgressCheck(token, signal),
        ]);
        if (signal?.aborted) return;

        if (retRes.status === 'fulfilled') {
          setRetention(retRes.value);
        }
        if (privRes.status === 'fulfilled') {
          setPrivacy({
            pii_masking_rules: {
              ...DEFAULT_PII_RULES,
              ...(privRes.value.pii_masking_rules ?? {}),
            },
            storage_locations:
              privRes.value.storage_locations && privRes.value.storage_locations.length > 0
                ? privRes.value.storage_locations
                : DEFAULT_STORAGE_LOCATIONS,
          });
        }
        if (aiRes.status === 'fulfilled') {
          setAiConfig(aiRes.value);
        }
        if (egressRes.status === 'fulfilled') {
          setEgressCheck(egressRes.value);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(serializeApiError(err).message);
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const handleSaveRetention = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSavingRetention(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateRetentionPolicy(retention, token);
      setRetention(updated);
      setNotice('Retention policy saved.');
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setSavingRetention(false);
    }
  };

  const handleToggleRule = async (ruleKey: string) => {
    if (!token) return;
    const nextRules = {
      ...privacy.pii_masking_rules,
      [ruleKey]: !privacy.pii_masking_rules[ruleKey],
    };
    setSavingPrivacy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updatePrivacySettings({ pii_masking_rules: nextRules }, token);
      setPrivacy((prev) => ({
        ...prev,
        pii_masking_rules: {
          ...DEFAULT_PII_RULES,
          ...(updated.pii_masking_rules ?? nextRules),
        },
      }));
      setNotice('PII masking rules updated.');
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setSavingPrivacy(false);
    }
  };

  const handleSaveAiConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSavingAi(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateAiEngineConfig(aiConfig, token);
      setAiConfig(updated);
      const egress = await fetchPrivacyEgressCheck(token);
      setEgressCheck(egress);
      setNotice('AI engine configuration saved and egress verified.');
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setSavingAi(false);
    }
  };

  const handleRunEgressCheck = async () => {
    if (!token) return;
    setCheckingEgress(true);
    setError(null);
    try {
      const res = await fetchPrivacyEgressCheck(token);
      setEgressCheck(res);
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setCheckingEgress(false);
    }
  };

  const handleExportData = async () => {
    if (!token) return;
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const data = await exportTenantData(token);
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `zenvora-tenant-${tenantId}-export.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice('Workspace data exported.');
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteData = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || deleteConfirmText.trim() !== tenantId) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      await deleteTenantData(token, deleteConfirmText.trim());
      setDeleteModalOpen(false);
      setDeleteConfirmText('');
      setNotice('Workspace data deletion scheduled.');
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return <CardListSkeleton cards={4} />;
  }

  const locations = privacy.storage_locations ?? DEFAULT_STORAGE_LOCATIONS;

  return (
    <div {...stylex.props(adminStyles.stack)}>
      {error && <ErrorPanel title="Data & Privacy Error" error={error} />}
      {notice && (
        <div {...stylex.props(adminStyles.secretBanner)} role="status">
          {notice}
        </div>
      )}

      {/* 1. Where data is stored */}
      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <div {...stylex.props(adminStyles.titleGroup)}>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>Where Data Is Stored</h2>
            <StatusPill tone="ok" label="Self-Hosted On-Prem" />
          </div>
        </div>
        <p {...stylex.props(adminStyles.itemMeta)}>
          All telemetry, metadata, and AI inference remain inside your local network.
        </p>
        <div {...stylex.props(adminStyles.kpiStrip)}>
          {locations.map((loc) => (
            <Card key={loc.store}>
              <div {...stylex.props(adminStyles.itemTitle)}>{loc.store}</div>
              <div {...stylex.props(adminStyles.itemMeta)}>{loc.purpose}</div>
              <div {...stylex.props(adminStyles.itemMeta)}>{loc.location}</div>
            </Card>
          ))}
        </div>
      </Card>

      {/* 2. Retention per data type */}
      <Card>
        <form onSubmit={handleSaveRetention} {...stylex.props(adminStyles.stack)}>
          <div {...stylex.props(adminStyles.toolbar)}>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>
              Data Retention Policy (Days)
            </h2>
            <Button type="submit" variant="primary" disabled={savingRetention}>
              {savingRetention ? 'Saving…' : 'Save Retention'}
            </Button>
          </div>
          <div {...stylex.props(adminStyles.formGrid)}>
            <div>
              <label htmlFor="ret-raw" {...stylex.props(adminStyles.fieldLabel)}>
                Raw Metrics (days)
              </label>
              <Input
                id="ret-raw"
                type="number"
                min={1}
                max={3650}
                value={String(retention.metrics_raw_days)}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setRetention((prev) => ({
                    ...prev,
                    metrics_raw_days: Number(e.target.value) || 1,
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="ret-rollup" {...stylex.props(adminStyles.fieldLabel)}>
                Rollup Metrics (days)
              </label>
              <Input
                id="ret-rollup"
                type="number"
                min={1}
                max={3650}
                value={String(retention.metrics_rollup_days)}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setRetention((prev) => ({
                    ...prev,
                    metrics_rollup_days: Number(e.target.value) || 1,
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="ret-logs" {...stylex.props(adminStyles.fieldLabel)}>
                Logs (days)
              </label>
              <Input
                id="ret-logs"
                type="number"
                min={1}
                max={3650}
                value={String(retention.logs_days)}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setRetention((prev) => ({
                    ...prev,
                    logs_days: Number(e.target.value) || 1,
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="ret-traces" {...stylex.props(adminStyles.fieldLabel)}>
                Traces (days)
              </label>
              <Input
                id="ret-traces"
                type="number"
                min={1}
                max={3650}
                value={String(retention.traces_days)}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setRetention((prev) => ({
                    ...prev,
                    traces_days: Number(e.target.value) || 1,
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="ret-audit" {...stylex.props(adminStyles.fieldLabel)}>
                Audit Logs (days)
              </label>
              <Input
                id="ret-audit"
                type="number"
                min={1}
                max={3650}
                value={String(retention.audit_days)}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setRetention((prev) => ({
                    ...prev,
                    audit_days: Number(e.target.value) || 1,
                  }))
                }
              />
            </div>
          </div>
        </form>
      </Card>

      {/* 3. PII Masking Rules */}
      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <h2 {...stylex.props(adminStyles.sectionTitle)}>PII Masking Rules</h2>
        </div>
        <div {...stylex.props(adminStyles.formGrid)}>
          {(
            [
              ['mask_emails', 'Mask Email Addresses'],
              ['mask_ips', 'Mask IP Addresses'],
              ['mask_tokens', 'Mask Bearer / API Tokens'],
              ['mask_keys', 'Mask Private Keys & Secrets'],
            ] as const
          ).map(([key, label]) => {
            const enabled = Boolean(privacy.pii_masking_rules[key]);
            return (
              <Card key={key}>
                <div {...stylex.props(adminStyles.cardRow)}>
                  <span {...stylex.props(adminStyles.itemTitle)}>{label}</span>
                  <Button
                    type="button"
                    variant={enabled ? 'primary' : 'secondary'}
                    disabled={savingPrivacy}
                    onClick={() => void handleToggleRule(key)}
                  >
                    {enabled ? 'Enabled' : 'Disabled'}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      </Card>

      {/* 4. AI Settings & Egress Check */}
      <Card>
        <form onSubmit={handleSaveAiConfig} {...stylex.props(adminStyles.stack)}>
          <div {...stylex.props(adminStyles.toolbar)}>
            <div {...stylex.props(adminStyles.titleGroup)}>
              <h2 {...stylex.props(adminStyles.sectionTitle)}>
                Air-Gapped AI Engine & Egress Check
              </h2>
              <StatusPill
                tone={egressCheck?.data_never_leaves !== false ? 'ok' : 'warn'}
                label={
                  egressCheck?.data_never_leaves !== false
                    ? 'Data never leaves'
                    : 'External egress detected'
                }
              />
            </div>
            <div {...stylex.props(adminStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                disabled={checkingEgress}
                onClick={() => void handleRunEgressCheck()}
              >
                {checkingEgress ? 'Checking…' : 'Verify Egress'}
              </Button>
              <Button type="submit" variant="primary" disabled={savingAi}>
                {savingAi ? 'Saving…' : 'Save AI Settings'}
              </Button>
            </div>
          </div>

          {egressCheck && egressCheck.warnings.length > 0 && (
            <div {...stylex.props(adminStyles.warningBanner)}>
              {egressCheck.warnings.join(' ')}
            </div>
          )}

          <div {...stylex.props(adminStyles.formGrid)}>
            <div>
              <label htmlFor="ai-provider" {...stylex.props(adminStyles.fieldLabel)}>
                AI Provider
              </label>
              <Select
                id="ai-provider"
                value={aiConfig.provider}
                onChange={(e) =>
                  setAiConfig((prev) => ({
                    ...prev,
                    provider: String(e.currentTarget.value ?? prev.provider) as AiEngineConfig['provider'],
                  }))
                }
                options={[
                  { value: 'template', label: 'Deterministic Template (No LLM)' },
                  { value: 'ollama', label: 'Local Ollama' },
                  { value: 'vllm', label: 'Local vLLM' },
                  { value: 'disabled', label: 'Disabled' },
                ]}
              />
            </div>
            <div>
              <label htmlFor="ai-endpoint" {...stylex.props(adminStyles.fieldLabel)}>
                Endpoint URL
              </label>
              <Input
                id="ai-endpoint"
                value={aiConfig.endpoint_url}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setAiConfig((prev) => ({ ...prev, endpoint_url: e.target.value }))
                }
                placeholder="http://127.0.0.1:11434"
              />
            </div>
            <div>
              <label htmlFor="ai-model" {...stylex.props(adminStyles.fieldLabel)}>
                Model Name
              </label>
              <Input
                id="ai-model"
                value={aiConfig.model_name}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setAiConfig((prev) => ({ ...prev, model_name: e.target.value }))
                }
                placeholder="llama3.1:8b"
              />
            </div>
            <Card>
              <div {...stylex.props(adminStyles.cardRow)}>
                <span {...stylex.props(adminStyles.itemTitle)}>
                  Mask PII Before AI Prompt
                </span>
                <Button
                  type="button"
                  variant={aiConfig.pii_masking_enabled ? 'primary' : 'secondary'}
                  onClick={() =>
                    setAiConfig((prev) => ({
                      ...prev,
                      pii_masking_enabled: !prev.pii_masking_enabled,
                    }))
                  }
                >
                  {aiConfig.pii_masking_enabled ? 'Enabled' : 'Disabled'}
                </Button>
              </div>
            </Card>
          </div>
        </form>
      </Card>

      {/* 5. Demo & Evaluation Workspace */}
      <Card data-testid="demo-workspace-admin-card">
        <div {...stylex.props(adminStyles.toolbar)}>
          <div>
            <div {...stylex.props(adminStyles.titleGroup)}>
              <h2 {...stylex.props(adminStyles.sectionTitle)}>
                Demo &amp; Evaluation Workspace
              </h2>
              <StatusPill
                tone={dataMode === 'demo' ? 'warn' : 'ok'}
                label={dataMode === 'demo' ? 'Demo Mode Active' : 'Live Mode'}
              />
            </div>
            <p {...stylex.props(adminStyles.itemMeta)}>
              Opt into sample demo data (&ldquo;Checkout is slow&rdquo; scenario, step {scenarioStep + 1}/6) or reset the evaluation workspace to step 1.
            </p>
          </div>
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="button"
              variant={dataMode === 'demo' ? 'primary' : 'secondary'}
              data-testid="admin-toggle-demo-mode-btn"
              onClick={() => {
                const next = dataMode === 'demo' ? 'live' : 'demo';
                dispatch(setDataMode(next));
                setNotice(
                  next === 'demo'
                    ? 'Demo Mode enabled (sample workspace).'
                    : 'Switched back to Live Mode.',
                );
              }}
            >
              {dataMode === 'demo' ? 'Switch to Live Mode' : 'Enable Demo Mode'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              data-testid="admin-reset-demo-workspace-btn"
              onClick={() => {
                dispatch(resetDemoWorkspace());
                setNotice('Sample workspace reset to step 1.');
              }}
            >
              Reset sample workspace
            </Button>
          </div>
        </div>
      </Card>

      {/* 6. Data Export & Delete */}
      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <div>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>
              Workspace Data Export & Deletion
            </h2>
            <p {...stylex.props(adminStyles.itemMeta)}>
              Export a JSON snapshot of your workspace or permanently delete tenant data.
            </p>
          </div>
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="button"
              variant="secondary"
              disabled={exporting}
              onClick={() => void handleExportData()}
            >
              {exporting ? 'Exporting…' : 'Export workspace data'}
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                setDeleteConfirmText('');
                setDeleteModalOpen(true);
              }}
            >
              Delete workspace data
            </Button>
          </div>
        </div>
      </Card>

      <Modal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="Confirm Workspace Data Deletion"
      >
        <form onSubmit={handleDeleteData} {...stylex.props(adminStyles.stack)}>
          <p {...stylex.props(adminStyles.warningBanner)}>
            This action permanently deletes telemetry and configuration for tenant{' '}
            <strong>{tenantId}</strong>. Type <strong>{tenantId}</strong> below to confirm.
          </p>
          <div>
            <label htmlFor="delete-confirm" {...stylex.props(adminStyles.fieldLabel)}>
              {`Type "${tenantId}" to confirm`}
            </label>
            <Input
              id="delete-confirm"
              value={deleteConfirmText}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setDeleteConfirmText(e.target.value)
              }
              placeholder={tenantId}
            />
          </div>
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDeleteModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={deleting || deleteConfirmText.trim() !== tenantId}
            >
              {deleting ? 'Deleting…' : 'Permanently Delete Data'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
