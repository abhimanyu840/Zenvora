import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  CardListSkeleton,
  ErrorPanel,
  Input,
  Select,
  StatusPill,
  TechnicalDetails,
} from '@zenvora/design-system';
import {
  serializeApiError,
  uiShellSlice,
  useAppDispatch,
  useAppSelector,
  useI18n,
  useFormatters,
} from '@zenvora/shell';
import {
  downloadDiagnosticsBundle,
  exportConfigBundle,
  fetchAdminUsage,
  fetchLicenseStatus,
  fetchSystemHealth,
  fetchSystemInfo,
  fetchWorkspaceSettings,
  importConfigBundle,
  updateWorkspaceSettings,
  uploadOfflineLicense,
  type AdminUsageResponse,
  type ConfigCategory,
  type ConfigImportResponse,
  type LicenseStatus,
  type SystemHealthStatus,
  type SystemInfo,
  type WorkspaceSettings,
} from '../adminApi';
import {
  setAdminError,
  setLicenseStatus,
  setSystemHealth,
  setSystemInfo,
  setWorkspaceSettings,
} from '../adminSlice';
import { adminStyles } from '../admin.stylex';

const DEMO_WORKSPACE_SETTINGS: WorkspaceSettings = {
  workspace_name: 'Zenvora Air-Gap Ops',
  logo_data_uri: '',
  primary_color: '#14B8A6',
  accent_color: '#14B8A6',
  timezone: 'UTC',
  language: 'en',
  default_landing_page: '/home',
  notification_defaults: { email_incidents: true, digest_daily: false },
  require_sso: false,
};

const DEMO_LICENSE: LicenseStatus = {
  status: 'active',
  license_key_id: 'HB-ENT-2026-0042',
  customer_name: 'Internal Platform Ops',
  tier: 'Enterprise Air-Gap',
  max_hosts: 10000,
  current_hosts: 4280,
  features: ['multi-tenant-rls', 'ai-local-rca', 'universal-json', 'saml-oidc'],
  issued_at: '2026-01-01T00:00:00Z',
  expires_at: '2027-01-01T00:00:00Z',
  days_remaining: 25,
  signature_valid: true,
};

const DEMO_SYSTEM_HEALTH: SystemHealthStatus = {
  overall_status: 'healthy',
  ingest_rate_per_sec: 214500,
  queue_lag: 12,
  storage_used_bytes: 182 * 1024 * 1024 * 1024,
  storage_total_bytes: 512 * 1024 * 1024 * 1024,
  collectors_active: 14,
  collectors_total: 14,
  components: [
    { name: 'ClickHouse 26.8 LTS', status: 'healthy', detail: 'Gorilla+ZSTD active', latency_ms: 4 },
    { name: 'Kafka 4.3 KRaft', status: 'healthy', detail: 'Consumer lag 12 msgs', latency_ms: 2 },
    { name: 'Gateway mTLS (:9443)', status: 'healthy', detail: 'SPIFFE SAN verified', latency_ms: 1 },
    { name: 'PostgreSQL 19 + pgvector', status: 'healthy', detail: 'FORCE RLS enabled', latency_ms: 3 },
  ],
  checked_at: '2026-12-07T00:00:00Z',
};

const DEMO_SYSTEM_INFO: SystemInfo = {
  version: '2.3.0-pilot',
  build_sha: '85e4df2',
  offline_update_available: true,
  offline_bundle_path: '/opt/zenvora/bundles/zenvora-2.3.1-airgap.tar.zst',
  available_version: '2.3.1',
  last_backup_at: '2026-12-07T02:00:00Z',
  last_backup_status: 'success',
};

const DEMO_USAGE: AdminUsageResponse = {
  hosts: { used: 4280, limit: 10000, unit: 'hosts' },
  ingest_gb_per_day: { used: 184, limit: 250, unit: 'GB/day' },
  retention_days: { used: 30, limit: 90, unit: 'days' },
  ai_queries_30d: { used: 1420, limit: 5000, unit: 'queries' },
  users: { used: 38, limit: 100, unit: 'users' },
  api_tokens: { used: 19, limit: 20, unit: 'tokens' },
  checked_at: '2026-12-07T00:00:00Z',
};

const CONFIG_CATEGORIES: Array<{ id: ConfigCategory; label: string }> = [
  { id: 'alert_rules', label: 'Alert Rules' },
  { id: 'dashboards', label: 'Dashboards' },
  { id: 'notification_channels', label: 'Notification Channels' },
  { id: 'telemetry_profiles', label: 'Telemetry Profiles' },
];

function validateLogoDataUri(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('//') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('data:image/svg+xml')
  ) {
    return 'External http(s):// URLs, protocol-relative URLs, and SVG data URIs are blocked for air-gapped security. Use a local /assets/... path or a base64 PNG/WebP/JPEG/GIF data URI.';
  }
  if (trimmed.length > 131072) {
    return 'Logo data URI exceeds the 128 KiB limit.';
  }
  const isLocalPath = trimmed.startsWith('/') && !trimmed.startsWith('//');
  const isBase64Image = /^data:image\/(png|webp|jpeg|jpg|gif);base64,[A-Za-z0-9+/=]+$/i.test(
    trimmed,
  );
  if (!isLocalPath && !isBase64Image) {
    return 'Logo must be empty, a local path (/assets/...), or a base64 image data URI (data:image/png;base64,...).';
  }
  return null;
}

function formatGigabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 GB';
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function triggerJsonDownload(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function SettingsLicenseSection() {
  const { formatNumber } = useFormatters();
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const brandName = useAppSelector((s) => s.uiShell.brandName || 'Zenvora');
  const adminState = useAppSelector((s) => s.admin);

  const license = adminState?.license ?? null;
  const systemHealth = adminState?.systemHealth ?? null;
  const systemInfo = adminState?.systemInfo ?? null;

  const [loading, setLoading] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [workspaceName, setWorkspaceName] = useState(brandName);
  const [logoDataUri, setLogoDataUri] = useState('');
  const [logoValidationError, setLogoValidationError] = useState<string | null>(null);
  const [primaryColor, setPrimaryColor] = useState('#14B8A6');
  const [accentColor, setAccentColor] = useState('#14B8A6');
  const [timezone, setTimezone] = useState('UTC');
  const [language, setLanguage] = useState('en');
  const [defaultLandingPage, setDefaultLandingPage] = useState('/home');
  const [usage, setUsage] = useState<AdminUsageResponse | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<ConfigCategory[]>([
    'alert_rules',
    'dashboards',
    'notification_channels',
    'telemetry_profiles',
  ]);
  const [exportingConfig, setExportingConfig] = useState(false);
  const [importBundleText, setImportBundleText] = useState('');
  const [importPreview, setImportPreview] = useState<ConfigImportResponse | null>(null);
  const [importingConfig, setImportingConfig] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [notifyIncidents, setNotifyIncidents] = useState(true);
  const [notifyDigest, setNotifyDigest] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const [licensePayloadInput, setLicensePayloadInput] = useState('');
  const [uploadingLicense, setUploadingLicense] = useState(false);
  const [downloadingDiagnostics, setDownloadingDiagnostics] = useState(false);

  const syncSettingsForm = useCallback((settings: WorkspaceSettings) => {
    setWorkspaceName(settings.workspace_name || brandName);
    setLogoDataUri(settings.logo_data_uri || '');
    setPrimaryColor(settings.primary_color || '#14B8A6');
    setAccentColor(settings.accent_color || '#14B8A6');
    setTimezone(settings.timezone || 'UTC');
    setLanguage(settings.language || 'en');
    setDefaultLandingPage(settings.default_landing_page || '/home');
    setNotifyIncidents(Boolean(settings.notification_defaults?.email_incidents ?? true));
    setNotifyDigest(Boolean(settings.notification_defaults?.digest_daily ?? false));
  }, [brandName]);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLocalError(null);
      if (dataMode === 'demo') {
        dispatch(setWorkspaceSettings(DEMO_WORKSPACE_SETTINGS));
        dispatch(setLicenseStatus(DEMO_LICENSE));
        dispatch(setSystemHealth(DEMO_SYSTEM_HEALTH));
        dispatch(setSystemInfo(DEMO_SYSTEM_INFO));
        setUsage(DEMO_USAGE);
        syncSettingsForm(DEMO_WORKSPACE_SETTINGS);
        setLoading(false);
        return;
      }
      if (!token) {
        setLoading(false);
        return;
      }
      try {
        const [ws, lic, health, info, usageRes] = await Promise.all([
          fetchWorkspaceSettings(token, signal),
          fetchLicenseStatus(token, signal),
          fetchSystemHealth(token, signal),
          fetchSystemInfo(token, signal),
          fetchAdminUsage(token, signal).catch(() => null),
        ]);
        if (signal?.aborted) {
          return;
        }
        dispatch(setWorkspaceSettings(ws));
        dispatch(setLicenseStatus(lic));
        dispatch(setSystemHealth(health));
        dispatch(setSystemInfo(info));
        setUsage(usageRes);
        syncSettingsForm(ws);
      } catch (err) {
        if (signal?.aborted) {
          return;
        }
        const serialized = serializeApiError(err);
        setLocalError(serialized.message);
        dispatch(setAdminError(serialized));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [dataMode, dispatch, syncSettingsForm, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  async function handleSaveSettings(event: FormEvent) {
    event.preventDefault();
    setLocalError(null);
    setStatusMessage(null);
    const logoErr = validateLogoDataUri(logoDataUri);
    if (logoErr) {
      setLogoValidationError(logoErr);
      return;
    }
    setLogoValidationError(null);

    const payload: WorkspaceSettings = {
      workspace_name: workspaceName.trim() || brandName,
      logo_data_uri: logoDataUri.trim(),
      primary_color: primaryColor.trim() || '#14B8A6',
      accent_color: accentColor.trim() || '#14B8A6',
      timezone: timezone.trim() || 'UTC',
      language: language.trim() || 'en',
      default_landing_page: defaultLandingPage.trim().startsWith('/')
        ? defaultLandingPage.trim()
        : '/home',
      notification_defaults: {
        email_incidents: notifyIncidents,
        digest_daily: notifyDigest,
      },
      require_sso: adminState?.workspaceSettings?.require_sso ?? false,
    };

    setSavingSettings(true);
    try {
      let saved = payload;
      if (dataMode !== 'demo' && token) {
        saved = await updateWorkspaceSettings(payload, token);
      }
      dispatch(setWorkspaceSettings(saved));
      dispatch(
        uiShellSlice.actions.setWhiteLabelSettings({
          brandName: saved.workspace_name,
          brandLogoDataUri: saved.logo_data_uri,
          brandAccent: saved.accent_color,
          timezone: saved.timezone,
          language: saved.language,
          defaultLandingPage: saved.default_landing_page,
          notificationDefaults: saved.notification_defaults,
        }),
      );
      setStatusMessage(
        dataMode === 'demo'
          ? 'Workspace white-label settings updated (demo).'
          : 'Workspace white-label settings saved.',
      );
    } catch (err) {
      setLocalError(serializeApiError(err).message);
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleLicenseFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    const text = await file.text();
    setLicensePayloadInput(text);
  }

  async function handleUploadLicense(event: FormEvent) {
    event.preventDefault();
    const trimmed = licensePayloadInput.trim();
    if (!trimmed) {
      return;
    }
    setLocalError(null);
    setStatusMessage(null);
    setUploadingLicense(true);
    try {
      if (dataMode === 'demo' || !token) {
        dispatch(
          setLicenseStatus({
            ...(license ?? DEMO_LICENSE),
            status: 'active',
            days_remaining: 365,
            signature_valid: true,
          }),
        );
        setLicensePayloadInput('');
        setStatusMessage('Offline license verified and applied (demo).');
        return;
      }
      const updated = await uploadOfflineLicense(trimmed, token);
      dispatch(setLicenseStatus(updated));
      setLicensePayloadInput('');
      setStatusMessage('Offline license uploaded and verified.');
    } catch (err) {
      setLocalError(serializeApiError(err).message);
    } finally {
      setUploadingLicense(false);
    }
  }

  async function handleDownloadDiagnostics() {
    setLocalError(null);
    setStatusMessage(null);
    setDownloadingDiagnostics(true);
    try {
      if (dataMode === 'demo' || !token) {
        triggerJsonDownload('zenvora-diagnostics-redacted.json', {
          generated_at: new Date().toISOString(),
          redacted: true,
          system_health: systemHealth ?? DEMO_SYSTEM_HEALTH,
          system_info: systemInfo ?? DEMO_SYSTEM_INFO,
        });
        setStatusMessage('Redacted diagnostics bundle downloaded.');
        return;
      }
      const bundle = await downloadDiagnosticsBundle(token);
      triggerJsonDownload('zenvora-diagnostics-redacted.json', bundle);
      setStatusMessage('Redacted diagnostics bundle downloaded.');
    } catch (err) {
      setLocalError(serializeApiError(err).message);
    } finally {
      setDownloadingDiagnostics(false);
    }
  }

  if (loading) {
    return <CardListSkeleton cards={4} label="Loading workspace settings and license" />;
  }

  const hostUsagePct =
    license && license.max_hosts > 0
      ? Math.min(100, Math.round((license.current_hosts / license.max_hosts) * 100))
      : 0;
  const daysRemaining = license?.days_remaining ?? null;
  const licenseExpired = license?.status === 'expired' || (daysRemaining !== null && daysRemaining <= 0);
  const licenseCriticalSoon = !licenseExpired && daysRemaining !== null && daysRemaining <= 7;
  const licenseExpiringSoon =
    !licenseExpired &&
    (license?.status === 'expiring_soon' || (daysRemaining !== null && daysRemaining <= 30));

  const licenseTone = licenseExpired
    ? 'crit'
    : licenseExpiringSoon
      ? 'warn'
      : license?.status === 'active'
        ? 'ok'
        : 'neutral';

  const healthTone =
    systemHealth?.overall_status === 'healthy'
      ? 'ok'
      : systemHealth?.overall_status === 'degraded'
        ? 'warn'
        : systemHealth?.overall_status === 'down'
          ? 'crit'
          : 'neutral';

  return (
    <div {...stylex.props(adminStyles.stack)}>
      {localError ? (
        <ErrorPanel
          title="Settings or license action failed"
          error={{ message: localError }}
          onRetry={() => void loadAll()}
        />
      ) : null}

      {statusMessage ? (
        <div role="status" {...stylex.props(adminStyles.secretBanner)}>
          {statusMessage}
        </div>
      ) : null}

      <Card>
        <h2 {...stylex.props(adminStyles.title)}>{t('admin.settings.title')}</h2>
        <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.settings.description')}</p>
        <form onSubmit={handleSaveSettings}>
          <div {...stylex.props(adminStyles.formGrid)}>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Workspace name</span>
              <Input
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                required
              />
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Logo path or data URI</span>
              <Input
                value={logoDataUri}
                onChange={(e) => {
                  setLogoDataUri(e.target.value);
                  setLogoValidationError(validateLogoDataUri(e.target.value));
                }}
                placeholder="/assets/logo.png or data:image/png;base64,..."
              />
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Primary color</span>
              <Input
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                placeholder="#14B8A6"
              />
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Accent color</span>
              <Input
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                placeholder="#14B8A6"
              />
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Time zone</span>
              <Select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                <option value="UTC">UTC</option>
                <option value="America/New_York">America/New_York</option>
                <option value="Europe/London">Europe/London</option>
                <option value="Asia/Kolkata">Asia/Kolkata</option>
                <option value="Asia/Tokyo">Asia/Tokyo</option>
              </Select>
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Language</span>
              <Select value={language} onChange={(e) => setLanguage(e.target.value)}>
                <option value="en">English (en)</option>
              </Select>
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Default landing page</span>
              <Select
                value={defaultLandingPage}
                onChange={(e) => setDefaultLandingPage(e.target.value)}
              >
                <option value="/home">Home (/home)</option>
                <option value="/servers">Servers & Devices (/servers)</option>
                <option value="/problems">Problems (/problems)</option>
                <option value="/service-map">Service Map (/service-map)</option>
                <option value="/metrics">Metrics (/metrics)</option>
              </Select>
            </label>
            <label
              {...stylex.props(adminStyles.fieldLabel)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={notifyIncidents}
                onChange={(e) => setNotifyIncidents(e.target.checked)}
              />
              <span>Incident email notifications</span>
            </label>
            <label
              {...stylex.props(adminStyles.fieldLabel)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={notifyDigest}
                onChange={(e) => setNotifyDigest(e.target.checked)}
              />
              <span>Daily digest summary</span>
            </label>
          </div>
          <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.settings.logoAirgapNote')}</p>
          {logoValidationError ? (
            <div role="alert" {...stylex.props(adminStyles.errorBanner)}>
              {logoValidationError}
            </div>
          ) : null}
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="submit"
              variant="primary"
              disabled={savingSettings || Boolean(logoValidationError)}
            >
              {savingSettings ? 'Saving…' : t('admin.settings.saveButton')}
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <div>
            <h2 {...stylex.props(adminStyles.title)}>{t('admin.license.title')}</h2>
            <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.license.description')}</p>
          </div>
          <StatusPill
            tone={licenseTone}
            label={`${license?.status ?? 'unknown'} · ${license?.tier ?? 'standard'}`}
            icon="shield"
          />
        </div>

        {licenseExpired ? (
          <div role="alert" {...stylex.props(adminStyles.errorBanner)}>
            License has expired. Upload a signed offline license JSON file to restore full capacity.
          </div>
        ) : licenseExpiringSoon ? (
          <div role="alert" {...stylex.props(adminStyles.warningBanner)}>
            {t('admin.license.expiryWarning')}: {daysRemaining} day(s) remaining
            {licenseCriticalSoon ? ' (urgent — less than 7 days)' : ''}.
          </div>
        ) : null}

        <div {...stylex.props(adminStyles.twoColCompare)}>
          <div>
            <div {...stylex.props(adminStyles.itemTitle)}>
              {license?.customer_name ?? 'Workspace license'}
            </div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              Key: {license?.license_key_id ?? '—'} · Expires: {license?.expires_at ?? '—'}
            </div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              Features: {license?.features?.join(', ') || 'base'}
            </div>
          </div>
          <div>
            <div {...stylex.props(adminStyles.itemTitle)}>
              Host capacity: {license?.current_hosts ?? 0} / {license?.max_hosts ?? 0} ({hostUsagePct}%)
            </div>
            <div {...stylex.props(adminStyles.progressTrack)} role="progressbar" aria-label="Host license usage">
              <div
                {...stylex.props(adminStyles.progressFill)}
                style={{ width: `${hostUsagePct}%` }}
              />
            </div>
          </div>
        </div>

        <form onSubmit={handleUploadLicense}>
          <div {...stylex.props(adminStyles.formGrid)}>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Select offline license JSON file</span>
              <input type="file" accept=".json,application/json" onChange={handleLicenseFileChange} />
            </label>
            <label {...stylex.props(adminStyles.fieldLabel)}>
              <span>Or paste signed license JSON payload</span>
              <Input
                value={licensePayloadInput}
                onChange={(e) => setLicensePayloadInput(e.target.value)}
                placeholder='{"license_key_id":"...","signature":"..."}'
              />
            </label>
          </div>
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="submit"
              variant="secondary"
              disabled={uploadingLicense || !licensePayloadInput.trim()}
            >
              {uploadingLicense ? 'Uploading…' : t('admin.license.uploadButton')}
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <div>
            <h2 {...stylex.props(adminStyles.title)}>{t('admin.systemHealth.title')}</h2>
            <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.systemHealth.description')}</p>
          </div>
          <StatusPill
            tone={healthTone}
            label={`Overall: ${systemHealth?.overall_status ?? 'unknown'}`}
          />
        </div>
        <div {...stylex.props(adminStyles.kpiStrip)}>
          <div {...stylex.props(adminStyles.twoColCompare)}>
            <div {...stylex.props(adminStyles.itemTitle)}>Ingest rate</div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              {formatNumber(systemHealth?.ingest_rate_per_sec ?? 0)} metrics/sec
            </div>
          </div>
          <div {...stylex.props(adminStyles.twoColCompare)}>
            <div {...stylex.props(adminStyles.itemTitle)}>Queue lag</div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              {formatNumber(systemHealth?.queue_lag ?? 0)} msgs
            </div>
          </div>
          <div {...stylex.props(adminStyles.twoColCompare)}>
            <div {...stylex.props(adminStyles.itemTitle)}>Storage used</div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              {formatGigabytes(systemHealth?.storage_used_bytes ?? 0)} /{' '}
              {formatGigabytes(systemHealth?.storage_total_bytes ?? 0)}
            </div>
          </div>
          <div {...stylex.props(adminStyles.twoColCompare)}>
            <div {...stylex.props(adminStyles.itemTitle)}>Collectors</div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              {systemHealth?.collectors_active ?? 0} / {systemHealth?.collectors_total ?? 0} active
            </div>
          </div>
        </div>
        <TechnicalDetails summary="Show ClickHouse, Kafka, and mTLS component details">
          {(Array.isArray(systemHealth?.components) ? systemHealth.components : []).map((comp) => (
            <div key={comp.name}>
              <strong>{comp.name}</strong> [{comp.status}] — {comp.detail ?? 'OK'}
              {typeof comp.latency_ms === 'number' ? ` (${comp.latency_ms} ms)` : ''}
            </div>
          ))}
        </TechnicalDetails>
      </Card>

      <div {...stylex.props(adminStyles.sectionGrid)}>
        <Card>
          <div {...stylex.props(adminStyles.cardRow)}>
            <div>
              <h2 {...stylex.props(adminStyles.title)}>{t('admin.diagnostics.title')}</h2>
              <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.diagnostics.description')}</p>
            </div>
            <Button
              type="button"
              variant="secondary"
              disabled={downloadingDiagnostics}
              onClick={() => void handleDownloadDiagnostics()}
            >
              {downloadingDiagnostics
                ? 'Preparing bundle…'
                : t('admin.diagnostics.downloadButton')}
            </Button>
          </div>
          <div {...stylex.props(adminStyles.secretBanner)}>
            {t('admin.diagnostics.redactionNotice')}
          </div>
        </Card>

        <Card>
          <h2 {...stylex.props(adminStyles.title)}>{t('admin.backupUpgrade.title')}</h2>
          <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.backupUpgrade.description')}</p>
          <div {...stylex.props(adminStyles.stack)}>
            <div {...stylex.props(adminStyles.itemMeta)}>
              Current version: <strong>{systemInfo?.version ?? 'unknown'}</strong>
              {systemInfo?.build_sha ? ` (${systemInfo.build_sha})` : ''}
            </div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              Offline update bundle:{' '}
              {systemInfo?.offline_update_available
                ? `Available (${systemInfo.available_version ?? 'new'}) — ${systemInfo.offline_bundle_path ?? ''}`
                : 'Up to date'}
            </div>
            <div {...stylex.props(adminStyles.itemMeta)}>
              Last backup: {systemInfo?.last_backup_status ?? 'unknown'} at{' '}
              {systemInfo?.last_backup_at ?? '—'}
            </div>
          </div>
        </Card>
      </div>

      <Card>
        <h2 {...stylex.props(adminStyles.title)}>{t('admin.usage.title')}</h2>
        <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.usage.description')}</p>
        {usage && usage.hosts ? (
          <div {...stylex.props(adminStyles.sectionGrid)}>
            {(
              [
                ['Hosts', usage.hosts],
                ['Ingest Volume (GB/day)', usage.ingest_gb_per_day],
                ['Retention (days)', usage.retention_days],
                ['AI Queries (30d)', usage.ai_queries_30d],
                ['Users', usage.users],
                ['API Tokens', usage.api_tokens],
              ] as const
            ).map(([label, metric]) => {
              const used = metric?.used ?? 0;
              const limit = metric?.limit ?? 0;
              const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
              const status = pct >= 95 ? 'critical' : pct >= 80 ? 'warning' : 'healthy';
              return (
                <div key={label} style={{ display: 'grid', gap: '6px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>{label}</strong>
                    <StatusPill status={status} label={`${pct}%`} />
                  </div>
                  <div
                    role="progressbar"
                    aria-label={label}
                    aria-valuenow={used}
                    aria-valuemin={0}
                    aria-valuemax={limit}
                    style={{
                      height: '8px',
                      borderRadius: '999px',
                      background: 'rgba(148, 163, 184, 0.25)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        background:
                          pct >= 95 ? '#ef4444' : pct >= 80 ? '#f59e0b' : '#14b8a6',
                      }}
                    />
                  </div>
                  <div {...stylex.props(adminStyles.itemMeta)}>
                    {used.toLocaleString()} / {limit.toLocaleString()} {metric?.unit ?? ''}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div {...stylex.props(adminStyles.itemMeta)}>Usage metrics unavailable.</div>
        )}
      </Card>

      <Card>
        <h2 {...stylex.props(adminStyles.title)}>{t('admin.configPromotion.title')}</h2>
        <p {...stylex.props(adminStyles.itemMeta)}>{t('admin.configPromotion.description')}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '12px' }}>
          {CONFIG_CATEGORIES.map((cat) => {
            const checked = selectedCategories.includes(cat.id);
            return (
              <label key={cat.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    setSelectedCategories((prev) =>
                      checked ? prev.filter((c) => c !== cat.id) : [...prev, cat.id],
                    )
                  }
                />
                <span>{cat.label}</span>
              </label>
            );
          })}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '12px' }}>
          <Button
            type="button"
            variant="secondary"
            disabled={exportingConfig || selectedCategories.length === 0}
            onClick={() => {
              void (async () => {
                setExportingConfig(true);
                setImportNotice(null);
                try {
                  const data =
                    dataMode === 'demo' || !token
                      ? {
                          schema_version: '1.0',
                          exported_at: new Date().toISOString(),
                          categories: selectedCategories,
                          bundle: Object.fromEntries(selectedCategories.map((c) => [c, []])),
                        }
                      : await exportConfigBundle(token, selectedCategories);
                  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `zenvora-config-bundle-${new Date().toISOString().slice(0, 10)}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                  setImportNotice('Config bundle exported.');
                } catch (err) {
                  setLocalError(serializeApiError(err).message);
                } finally {
                  setExportingConfig(false);
                }
              })();
            }}
          >
            {exportingConfig ? 'Exporting…' : t('admin.configPromotion.exportButton')}
          </Button>
          <input
            type="file"
            accept="application/json,.json"
            aria-label="Upload config bundle JSON"
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void file.text().then((text) => {
                setImportBundleText(text);
                setImportPreview(null);
                setImportNotice(null);
              });
            }}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={importingConfig || !importBundleText.trim()}
            onClick={() => {
              void (async () => {
                setImportingConfig(true);
                setImportNotice(null);
                try {
                  const parsed = JSON.parse(importBundleText) as {
                    bundle?: Record<string, unknown[]>;
                    categories?: ConfigCategory[];
                  };
                  const bundle = parsed.bundle ?? (parsed as unknown as Record<string, unknown[]>);
                  const res =
                    dataMode === 'demo' || !token
                      ? {
                          dry_run: true,
                          applied: false,
                          summary: Object.fromEntries(
                            selectedCategories.map((c) => [c, { create: 1, update: 0, skip: 0 }]),
                          ),
                          warnings: ['notification_channels: requires_secret_binding'],
                        }
                      : await importConfigBundle(token, {
                          dry_run: true,
                          categories: selectedCategories,
                          bundle,
                        });
                  setImportPreview(res);
                } catch (err) {
                  setLocalError(serializeApiError(err).message);
                } finally {
                  setImportingConfig(false);
                }
              })();
            }}
          >
            {t('admin.configPromotion.previewButton')}
          </Button>
          {importPreview ? (
            <Button
              type="button"
              variant="primary"
              disabled={importingConfig}
              onClick={() => {
                void (async () => {
                  setImportingConfig(true);
                  try {
                    const parsed = JSON.parse(importBundleText) as {
                      bundle?: Record<string, unknown[]>;
                    };
                    const bundle = parsed.bundle ?? (parsed as unknown as Record<string, unknown[]>);
                    if (dataMode !== 'demo' && token) {
                      await importConfigBundle(token, {
                        dry_run: false,
                        categories: selectedCategories,
                        bundle,
                      });
                    }
                    setImportNotice('Configuration bundle imported.');
                    setImportPreview(null);
                  } catch (err) {
                    setLocalError(serializeApiError(err).message);
                  } finally {
                    setImportingConfig(false);
                  }
                })();
              }}
            >
              {t('admin.configPromotion.applyButton')}
            </Button>
          ) : null}
        </div>
        {importNotice ? <div {...stylex.props(adminStyles.itemMeta)}>{importNotice}</div> : null}
        {importPreview ? (
          <div style={{ display: 'grid', gap: '8px', marginTop: '8px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr>
                  <th align="left">Category</th>
                  <th align="right">Create</th>
                  <th align="right">Update</th>
                  <th align="right">Skip</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(importPreview.summary).map(([cat, counts]) => (
                  <tr key={cat}>
                    <td>{cat}</td>
                    <td align="right">{counts.create}</td>
                    <td align="right">{counts.update}</td>
                    <td align="right">{counts.skip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {importPreview.warnings.length > 0 ? (
              <div {...stylex.props(adminStyles.secretBanner)}>
                {importPreview.warnings.map((w, idx) => (
                  <div key={idx}>{w}</div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
