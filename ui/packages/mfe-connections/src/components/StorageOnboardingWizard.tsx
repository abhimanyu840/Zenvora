import { useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Banner,
  Button,
  Card,
  Input,
  Modal,
  Select,
  Stepper,
  type ToastItem,
} from '@zenvora/design-system';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import { connectionsStyles } from '../connections.stylex';
import {
  STORAGE_TEST_ERROR_DIAGNOSTICS,
  STORAGE_VENDOR_CATALOG,
  createStorageSite,
  createStorageSource,
  fetchStorageSites,
  testStorageSource,
  type DiscoveryPreviewItem,
  type StorageAuthType,
  type StoragePackId,
  type StorageSite,
  type StorageSource,
  type StorageTestResult,
  type StorageTlsMode,
  type StorageVendorSpec,
} from '../storageSourcesApi';
import { validateEndpointUrl, validateSecretRef } from '../validation';
import { AllowPrivateField } from './AllowPrivateField';
import { SecretRefField } from './SecretRefField';

export interface StorageOnboardingWizardProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (source: StorageSource) => void;
  onNotify?: (toast: Omit<ToastItem, 'id'>) => void;
}

const WIZARD_STEPS = [
  { id: 'vendor', label: '1. Vendor & Prerequisites' },
  { id: 'connection', label: '2. Connection & TLS' },
  { id: 'test', label: '3. Test & Discovery' },
  { id: 'schedule', label: '4. Schedule & Save' },
];

export function StorageOnboardingWizard({
  open,
  onClose,
  onCreated,
  onNotify,
}: StorageOnboardingWizardProps) {
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);

  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [selectedPackId, setSelectedPackId] = useState<StoragePackId>(
    'hitachi-configuration-manager',
  );

  const [sites, setSites] = useState<StorageSite[]>([]);
  const [sitesLoading, setSitesLoading] = useState(false);
  const [siteId, setSiteId] = useState('');
  const [showInlineSiteForm, setShowInlineSiteForm] = useState(false);
  const [newSiteName, setNewSiteName] = useState('');
  const [newSiteRegion, setNewSiteRegion] = useState('us-east-1');
  const [creatingSite, setCreatingSite] = useState(false);
  const [siteError, setSiteError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [authType, setAuthType] = useState<StorageAuthType>('session_login');
  const [secretRef, setSecretRef] = useState('');
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [tlsMode, setTlsMode] = useState<StorageTlsMode>('verify');
  const [tlsCaCertRef, setTlsCaCertRef] = useState('');
  const [tlsPinSha256, setTlsPinSha256] = useState('');
  const [tlsInsecureReason, setTlsInsecureReason] = useState('');
  const [tlsInsecureExpiresAt, setTlsInsecureExpiresAt] = useState('');
  const [stepError, setStepError] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<StorageTestResult | null>(null);
  const [selectedScopeIds, setSelectedScopeIds] = useState<Record<string, boolean>>({});

  const [inventoryIntervalSec, setInventoryIntervalSec] = useState('900');
  const [capacityIntervalSec, setCapacityIntervalSec] = useState('300');
  const [perfIntervalSec, setPerfIntervalSec] = useState('60');
  const [perfEnabled, setPerfEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [createdSource, setCreatedSource] = useState<StorageSource | null>(null);

  const selectedVendor: StorageVendorSpec =
    STORAGE_VENDOR_CATALOG.find((v) => v.pack_id === selectedPackId) ??
    STORAGE_VENDOR_CATALOG[0];

  useEffect(() => {
    if (!open) {
      return;
    }
    setStep(1);
    setStepError(null);
    setSiteError(null);
    setTestResult(null);
    setCreatedSource(null);

    if (dataMode === 'demo') {
      const demoSite: StorageSite = {
        id: 'site-demo-dc1',
        tenant_id: 'default',
        name: 'DC-East-1 (Demo)',
        region: 'us-east-1',
      };
      setSites([demoSite]);
      setSiteId(demoSite.id);
      setShowInlineSiteForm(false);
      return;
    }

    const ac = new AbortController();
    setSitesLoading(true);
    fetchStorageSites(token, ac.signal)
      .then((loaded) => {
        setSites(loaded);
        if (loaded.length > 0) {
          setSiteId((prev) => prev || loaded[0].id);
          setShowInlineSiteForm(false);
        } else {
          setSiteId('');
          setShowInlineSiteForm(true);
        }
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        setSiteError(serializeApiError(err).message);
      })
      .finally(() => {
        if (!ac.signal.aborted) {
          setSitesLoading(false);
        }
      });

    return () => ac.abort();
  }, [open, dataMode, token]);

  const handleSelectVendor = (vendor: StorageVendorSpec) => {
    setSelectedPackId(vendor.pack_id);
    setAuthType(vendor.default_auth_type);
    setTestResult(null);
  };

  const handleCreateInlineSite = async () => {
    setSiteError(null);
    if (!newSiteName.trim()) {
      setSiteError('Site name is required');
      return;
    }
    if (!newSiteRegion.trim()) {
      setSiteError('Site region is required');
      return;
    }

    if (dataMode === 'demo') {
      const created: StorageSite = {
        id: `site-demo-${Date.now()}`,
        tenant_id: 'default',
        name: newSiteName.trim(),
        region: newSiteRegion.trim(),
      };
      setSites((prev) => [...prev, created]);
      setSiteId(created.id);
      setNewSiteName('');
      setShowInlineSiteForm(false);
      return;
    }

    setCreatingSite(true);
    try {
      const created = await createStorageSite(
        {
          name: newSiteName.trim(),
          region: newSiteRegion.trim(),
        },
        token,
      );
      setSites((prev) => [...prev, created]);
      setSiteId(created.id);
      setNewSiteName('');
      setShowInlineSiteForm(false);
      onNotify?.({ tone: 'ok', title: `Site "${created.name}" created` });
    } catch (err) {
      setSiteError(serializeApiError(err).message);
    } finally {
      setCreatingSite(false);
    }
  };

  const validateStep2 = (): string | null => {
    if (!siteId.trim()) {
      return 'Select or create a site collector target first';
    }
    if (!name.trim()) {
      return 'Storage source name is required';
    }
    const urlErr = validateEndpointUrl(endpointUrl, { allowedSchemes: ['http', 'https'] });
    if (urlErr) {
      return urlErr;
    }
    if (authType !== 'none' && !secretRef.trim()) {
      return 'Secret reference is required for the selected auth type';
    }
    const secretErr = validateSecretRef(secretRef);
    if (secretErr) {
      return secretErr;
    }
    if (tlsMode === 'custom_ca' && !tlsCaCertRef.trim()) {
      return 'Custom CA certificate reference is required for custom_ca TLS mode';
    }
    if (tlsMode === 'pin' && !tlsPinSha256.trim()) {
      return 'SHA-256 certificate pin is required for pin TLS mode';
    }
    if (tlsMode === 'insecure_expiring') {
      if (!tlsInsecureReason.trim()) {
        return 'TLS insecure reason is required when using insecure_expiring mode';
      }
      if (!tlsInsecureExpiresAt.trim()) {
        return 'TLS insecure expiry timestamp is required when using insecure_expiring mode';
      }
      const parsedExpiry = Date.parse(tlsInsecureExpiresAt.trim());
      if (Number.isNaN(parsedExpiry) || parsedExpiry <= Date.now()) {
        return 'TLS insecure expiry must be a valid future timestamp';
      }
    }
    return null;
  };

  const handleAdvanceFromStep2 = () => {
    const err = validateStep2();
    if (err) {
      setStepError(err);
      return;
    }
    setStepError(null);
    setStep(3);
  };

  const handleTestConnection = async () => {
    setStepError(null);
    setTesting(true);
    try {
      if (dataMode === 'demo') {
        const demoRes: StorageTestResult = {
          ok: true,
          error_class: 'ok',
          latency_ms: 18.4,
          over_privileged_warning: false,
          discovery_preview: {
            arrays: 2,
            pools: 8,
            ports: 16,
            items: [
              { kind: 'array', id: 'arr-01', name: 'VSP-5600-01', selected: true },
              { kind: 'pool', id: 'pool-01', name: 'NVMe-Tier0-Pool', selected: true },
              { kind: 'port', id: 'port-1a', name: 'CL1-A', selected: true },
            ],
          },
        };
        setTestResult(demoRes);
        const scopeMap: Record<string, boolean> = {};
        for (const item of demoRes.discovery_preview?.items ?? []) {
          scopeMap[item.id] = item.selected ?? true;
        }
        setSelectedScopeIds(scopeMap);
        return;
      }

      const res = await testStorageSource(
        {
          site_id: siteId,
          pack_id: selectedPackId,
          endpoint_url: endpointUrl.trim(),
          auth_type: authType,
          secret_ref: secretRef.trim(),
          tls_mode: tlsMode,
          tls_ca_cert_ref: tlsMode === 'custom_ca' ? tlsCaCertRef.trim() : undefined,
          tls_pin_sha256: tlsMode === 'pin' ? tlsPinSha256.trim() : undefined,
          tls_insecure_reason:
            tlsMode === 'insecure_expiring' ? tlsInsecureReason.trim() : undefined,
          tls_insecure_expires_at:
            tlsMode === 'insecure_expiring'
              ? new Date(tlsInsecureExpiresAt.trim()).toISOString()
              : undefined,
          allow_private: allowPrivate,
        },
        token,
      );
      setTestResult(res);
      const scopeMap: Record<string, boolean> = {};
      for (const item of res.discovery_preview?.items ?? []) {
        scopeMap[item.id] = item.selected ?? true;
      }
      setSelectedScopeIds(scopeMap);
    } catch (err) {
      setStepError(serializeApiError(err).message);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setStepError(null);
    const invSec = Number.parseInt(inventoryIntervalSec, 10);
    const capSec = Number.parseInt(capacityIntervalSec, 10);
    const perfSec = Number.parseInt(perfIntervalSec, 10);
    if (!Number.isFinite(invSec) || invSec < 60) {
      setStepError('Inventory interval must be at least 60 seconds');
      return;
    }
    if (!Number.isFinite(capSec) || capSec < 60) {
      setStepError('Capacity interval must be at least 60 seconds');
      return;
    }
    if (!Number.isFinite(perfSec) || perfSec < 15) {
      setStepError('Performance interval must be at least 15 seconds');
      return;
    }

    const selectedIds = Object.entries(selectedScopeIds)
      .filter(([, checked]) => checked)
      .map(([id]) => id);

    setSaving(true);
    try {
      const payload = {
        site_id: siteId,
        pack_id: selectedPackId,
        source_level: selectedVendor.source_level,
        name: name.trim(),
        endpoint_url: endpointUrl.trim(),
        auth_type: authType,
        secret_ref: secretRef.trim(),
        tls_mode: tlsMode,
        tls_ca_cert_ref: tlsMode === 'custom_ca' ? tlsCaCertRef.trim() : undefined,
        tls_pin_sha256: tlsMode === 'pin' ? tlsPinSha256.trim() : undefined,
        tls_insecure_reason:
          tlsMode === 'insecure_expiring' ? tlsInsecureReason.trim() : undefined,
        tls_insecure_expires_at:
          tlsMode === 'insecure_expiring'
            ? new Date(tlsInsecureExpiresAt.trim()).toISOString()
            : undefined,
        allow_private: allowPrivate,
        inventory_interval_sec: invSec,
        capacity_interval_sec: capSec,
        perf_interval_sec: perfSec,
        perf_enabled: perfEnabled,
        enabled: true,
        tags: selectedIds.length > 0 ? { discovery_scope: selectedIds } : undefined,
      };

      const created: StorageSource =
        dataMode === 'demo'
          ? {
              ...payload,
              id: `st-demo-${Date.now()}`,
              tenant_id: 'default',
              has_secret: Boolean(secretRef.trim()),
              poll_state: 'healthy',
              consecutive_auth_failures: 0,
              last_poll_at: new Date().toISOString(),
              last_success_at: new Date().toISOString(),
            }
          : await createStorageSource(payload, token);

      setCreatedSource(created);
      onCreated?.(created);
      onNotify?.({ tone: 'ok', title: `Storage source "${created.name}" saved` });
      setStep(5);
    } catch (err) {
      setStepError(serializeApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const activeStepperIndex = step <= 4 ? step - 1 : 3;
  const diagnosticError =
    testResult && testResult.error_class !== 'ok'
      ? STORAGE_TEST_ERROR_DIAGNOSTICS[testResult.error_class]
      : null;

  const previewItems: DiscoveryPreviewItem[] = testResult?.discovery_preview?.items ?? [];

  return (
    <Modal open={open} onClose={onClose} title="Add Storage Source">
      <div {...stylex.props(connectionsStyles.stack)}>
        <Stepper steps={WIZARD_STEPS} activeIndex={activeStepperIndex} />

        {stepError ? (
          <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
            {stepError}
          </div>
        ) : null}

        {step === 1 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Choose Storage Vendor &amp; Pack
            </h3>
            <div {...stylex.props(connectionsStyles.kpiStrip)}>
              {STORAGE_VENDOR_CATALOG.map((vendor) => {
                const isSelected = vendor.pack_id === selectedPackId;
                return (
                  <Card key={vendor.pack_id}>
                    <div {...stylex.props(connectionsStyles.formStack)}>
                      <div {...stylex.props(connectionsStyles.cardRow)}>
                        <strong>{vendor.label}</strong>
                        <Badge tone={isSelected ? 'ok' : 'neutral'}>
                          {vendor.source_level}
                        </Badge>
                      </div>
                      <p {...stylex.props(connectionsStyles.fieldHint)}>
                        {vendor.vendor} · Port {vendor.default_port}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant={isSelected ? 'primary' : 'secondary'}
                        onClick={() => handleSelectVendor(vendor)}
                      >
                        {isSelected ? 'Selected' : `Select ${vendor.label}`}
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>

            <div {...stylex.props(connectionsStyles.infoBox)}>
              <strong>Prerequisites — {selectedVendor.label}</strong>
              <div>Minimum Read-Only Role: {selectedVendor.min_role}</div>
              <div>
                Default Port: {selectedVendor.default_port} · Auth:{' '}
                <code>{selectedVendor.default_auth_type}</code> · {selectedVendor.api_version}
              </div>
              <div>{selectedVendor.doc_summary}</div>
            </div>

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="button" variant="primary" onClick={() => setStep(2)}>
                Next: Connection &amp; TLS
              </Button>
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Connection, Site &amp; TLS Configuration
            </h3>

            <div {...stylex.props(connectionsStyles.formStack)}>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Site Collector Target</span>
                <Select
                  aria-label="Site Collector Target"
                  value={siteId}
                  disabled={sitesLoading}
                  onChange={(e) => setSiteId(e.target.value)}
                >
                  <option value="">
                    {sitesLoading ? 'Loading sites…' : 'Select a site…'}
                  </option>
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name} ({site.region})
                    </option>
                  ))}
                </Select>
              </label>

              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setShowInlineSiteForm((prev) => !prev)}
                >
                  {showInlineSiteForm ? 'Hide Inline Site Form' : '+ Create Site'}
                </Button>
              </div>

              {showInlineSiteForm ? (
                <Card>
                  <div {...stylex.props(connectionsStyles.formStack)}>
                    <strong>Create Site Collector Target</strong>
                    <div {...stylex.props(connectionsStyles.formGrid)}>
                      <label {...stylex.props(connectionsStyles.fieldLabel)}>
                        <span>Site Name</span>
                        <Input
                          aria-label="New Site Name"
                          value={newSiteName}
                          onChange={(e) => setNewSiteName(e.target.value)}
                          placeholder="dc-east-1"
                        />
                      </label>
                      <label {...stylex.props(connectionsStyles.fieldLabel)}>
                        <span>Site Region</span>
                        <Input
                          aria-label="New Site Region"
                          value={newSiteRegion}
                          onChange={(e) => setNewSiteRegion(e.target.value)}
                          placeholder="us-east-1"
                        />
                      </label>
                    </div>
                    {siteError ? (
                      <p role="alert" {...stylex.props(connectionsStyles.fieldError)}>
                        {siteError}
                      </p>
                    ) : null}
                    <div {...stylex.props(connectionsStyles.actions)}>
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        disabled={creatingSite}
                        onClick={() => void handleCreateInlineSite()}
                      >
                        {creatingSite ? 'Creating…' : 'Create Site'}
                      </Button>
                    </div>
                  </div>
                </Card>
              ) : null}
            </div>

            <div {...stylex.props(connectionsStyles.formGrid)}>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Storage Source Name</span>
                <Input
                  aria-label="Storage Source Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="prod-hitachi-cm-01"
                />
              </label>

              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Storage Endpoint URL</span>
                <Input
                  aria-label="Storage Endpoint URL"
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder={`https://storage.corp.internal:${selectedVendor.default_port}`}
                />
              </label>

              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Auth Type</span>
                <Select
                  aria-label="Auth Type"
                  value={authType}
                  onChange={(e) => setAuthType(e.target.value as StorageAuthType)}
                >
                  <option value="basic">Basic</option>
                  <option value="session_login">Session Login</option>
                  <option value="oauth2_client_credentials">OAuth2 Client Credentials</option>
                  <option value="bearer_static">Bearer Static</option>
                  <option value="client_cert">Client Cert</option>
                  <option value="none">None</option>
                </Select>
              </label>

              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>TLS Mode</span>
                <Select
                  aria-label="TLS Mode"
                  value={tlsMode}
                  onChange={(e) => setTlsMode(e.target.value as StorageTlsMode)}
                >
                  <option value="verify">Verify System CA</option>
                  <option value="custom_ca">Custom CA</option>
                  <option value="pin">Certificate SHA-256 Pin</option>
                  <option value="insecure_expiring">Insecure (Expiring Override)</option>
                </Select>
              </label>
            </div>

            {tlsMode === 'custom_ca' ? (
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Custom CA Certificate Ref</span>
                <Input
                  aria-label="Custom CA Certificate Ref"
                  value={tlsCaCertRef}
                  onChange={(e) => setTlsCaCertRef(e.target.value)}
                  placeholder="pki/corp-storage-ca.pem"
                />
              </label>
            ) : null}

            {tlsMode === 'pin' ? (
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>TLS Pin SHA-256</span>
                <Input
                  aria-label="TLS Pin SHA-256"
                  value={tlsPinSha256}
                  onChange={(e) => setTlsPinSha256(e.target.value)}
                  placeholder="sha256//..."
                />
              </label>
            ) : null}

            {tlsMode === 'insecure_expiring' ? (
              <div {...stylex.props(connectionsStyles.formStack)}>
                <Banner tone="warn">
                  TLS verification bypass is temporary and requires a justification reason and
                  future expiration timestamp.
                </Banner>
                <div {...stylex.props(connectionsStyles.formGrid)}>
                  <label {...stylex.props(connectionsStyles.fieldLabel)}>
                    <span>TLS Insecure Reason</span>
                    <Input
                      aria-label="TLS Insecure Reason"
                      value={tlsInsecureReason}
                      onChange={(e) => setTlsInsecureReason(e.target.value)}
                      placeholder="LAB-1234 pending internal CA issuance"
                    />
                  </label>
                  <label {...stylex.props(connectionsStyles.fieldLabel)}>
                    <span>TLS Insecure Expires At (ISO-8601)</span>
                    <Input
                      aria-label="TLS Insecure Expires At"
                      value={tlsInsecureExpiresAt}
                      onChange={(e) => setTlsInsecureExpiresAt(e.target.value)}
                      placeholder="2099-01-01T00:00:00Z"
                    />
                  </label>
                </div>
              </div>
            ) : null}

            <SecretRefField
              value={secretRef}
              onChange={setSecretRef}
              label="Credential Reference (secret_ref)"
            />

            <AllowPrivateField checked={allowPrivate} onChange={setAllowPrivate} />

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="button" variant="secondary" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button type="button" variant="primary" onClick={handleAdvanceFromStep2}>
                Next: Test &amp; Discover
              </Button>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Test Connection &amp; Discovery Preview
            </h3>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              Run a live probe from the selected site collector before saving.
            </p>

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button
                type="button"
                variant="primary"
                disabled={testing}
                onClick={() => void handleTestConnection()}
              >
                {testing ? 'Testing connection…' : 'Test connection (site collector)'}
              </Button>
            </div>

            {diagnosticError ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                <strong>{diagnosticError.title}</strong>
                <div>{testResult?.message || diagnosticError.guidance}</div>
                <div>{diagnosticError.guidance}</div>
              </div>
            ) : null}

            {testResult?.over_privileged_warning ? (
              <Banner tone="warn">
                Over-privileged account detected: this credential appears to have write/admin
                privileges. Switch to a read-only role ({selectedVendor.min_role}).
              </Banner>
            ) : null}

            {testResult?.ok && testResult.error_class === 'ok' ? (
              <Card>
                <div {...stylex.props(connectionsStyles.formStack)}>
                  <div {...stylex.props(connectionsStyles.cardRow)}>
                    <strong>Discovery Preview</strong>
                    <Badge tone="ok">
                      {testResult.latency_ms != null
                        ? `Connected (${testResult.latency_ms} ms)`
                        : 'Connected'}
                    </Badge>
                  </div>

                  {testResult.discovery_preview ? (
                    <div {...stylex.props(connectionsStyles.actions)}>
                      <Badge tone="neutral">
                        Arrays: {testResult.discovery_preview.arrays}
                      </Badge>
                      <Badge tone="neutral">
                        Pools: {testResult.discovery_preview.pools}
                      </Badge>
                      <Badge tone="neutral">
                        Ports: {testResult.discovery_preview.ports}
                      </Badge>
                    </div>
                  ) : null}

                  {previewItems.length > 0 ? (
                    <div {...stylex.props(connectionsStyles.formStack)}>
                      <span {...stylex.props(connectionsStyles.fieldHint)}>
                        Select discovered scope items to poll:
                      </span>
                      {previewItems.map((item) => (
                        <label key={item.id} {...stylex.props(connectionsStyles.checkboxRow)}>
                          <input
                            type="checkbox"
                            checked={selectedScopeIds[item.id] ?? true}
                            onChange={(e) =>
                              setSelectedScopeIds((prev) => ({
                                ...prev,
                                [item.id]: e.target.checked,
                              }))
                            }
                          />
                          <span>
                            [{item.kind}] {item.name} ({item.id})
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : null}
                </div>
              </Card>
            ) : null}

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="button" variant="secondary" onClick={() => setStep(2)}>
                Back
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={!testResult?.ok || testResult.error_class !== 'ok'}
                onClick={() => setStep(4)}
              >
                Next: Schedule &amp; Save
              </Button>
            </div>
          </div>
        ) : null}

        {step === 4 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Polling Schedule &amp; Save
            </h3>
            <div {...stylex.props(connectionsStyles.formGrid)}>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Inventory Interval (sec)</span>
                <Input
                  aria-label="Inventory Interval (sec)"
                  value={inventoryIntervalSec}
                  onChange={(e) => setInventoryIntervalSec(e.target.value)}
                />
              </label>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Capacity Interval (sec)</span>
                <Input
                  aria-label="Capacity Interval (sec)"
                  value={capacityIntervalSec}
                  onChange={(e) => setCapacityIntervalSec(e.target.value)}
                />
              </label>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Performance Interval (sec)</span>
                <Input
                  aria-label="Performance Interval (sec)"
                  value={perfIntervalSec}
                  onChange={(e) => setPerfIntervalSec(e.target.value)}
                />
              </label>
            </div>
            <label {...stylex.props(connectionsStyles.checkboxRow)}>
              <input
                type="checkbox"
                checked={perfEnabled}
                onChange={(e) => setPerfEnabled(e.target.checked)}
              />
              <span>Enable performance telemetry polling</span>
            </label>

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="button" variant="secondary" onClick={() => setStep(3)}>
                Back
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? 'Saving…' : 'Save Storage Source'}
              </Button>
            </div>
          </div>
        ) : null}

        {step === 5 && createdSource ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <Banner tone="info">
              Storage source &ldquo;{createdSource.name}&rdquo; is onboarded and scheduled.
            </Banner>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              Pack: <code>{createdSource.pack_id}</code> · State:{' '}
              <code>{createdSource.poll_state}</code>
            </p>
            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="button" variant="primary" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
