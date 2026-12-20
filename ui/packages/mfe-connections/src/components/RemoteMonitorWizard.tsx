import { useCallback, useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Input,
  Modal,
  Select,
  StatusPill,
} from '@zenvora/design-system';
import { serializeApiError, useAppDispatch, useAppSelector } from '@zenvora/shell';
import {
  INTEGRATION_CATALOG,
  type IntegrationIconId,
} from '../catalog/integrationCatalog';
import {
  createConnector,
  testConnectorConnection,
  upsertPollTarget,
  type ConnectorConfig,
  type ConnectorKind,
  type ConnectorTestResult,
  type PollTarget,
} from '../connectionsApi';
import { setConnectors, setPollTargets } from '../connectionsSlice';
import { connectionsStyles } from '../connections.stylex';
import { classifyConnectorError } from '../errorClassifier';
import { validateEndpointUrl, validateSecretRef } from '../validation';
import { AllowPrivateField } from './AllowPrivateField';
import { IntegrationIcon } from './IntegrationIcon';
import { SecretRefField } from './SecretRefField';
import { SecurityAccessPanel } from './SecurityAccessPanel';

export type RemoteSourceType =
  | 'snmp'
  | 'winrm'
  | 'ssh'
  | 'rest_redfish'
  | 'cloud'
  | 'servicenow'
  | 'dynatrace'
  | 'manageengine'
  | 'k8s';

export interface RemoteMonitorWizardProps {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
  initialKind?: ConnectorKind;
}

export type ConnectionSetupWizardProps = RemoteMonitorWizardProps;

interface SourceTypeMeta {
  id: RemoteSourceType;
  label: string;
  description: string;
  connectorKind: ConnectorKind;
  catalogId: string;
  iconId: IntegrationIconId;
  placeholderUrl: string;
  allowedSchemes: readonly string[];
  discoveredData: readonly string[];
}

const SOURCE_TYPES: ReadonlyArray<SourceTypeMeta> = [
  {
    id: 'snmp',
    label: 'SNMP device',
    description: 'Switches, routers, UPS, or storage appliances over SNMPv2c/v3',
    connectorKind: 'snmp',
    catalogId: 'snmp-v3',
    iconId: 'snmp',
    placeholderUrl: 'https://switch-core-01.corp.internal:161',
    allowedSchemes: ['http', 'https', 'snmp', 'udp', 'tcp'],
    discoveredData: [
      'Interface counters (ifInOctets, ifOutOctets, ifOperStatus, packet drops)',
      'System uptime, CPU load, and memory pool MIB-II OIDs',
      'Hardware temperature, fan speed, and power supply sensors',
    ],
  },
  {
    id: 'winrm',
    label: 'Windows via WinRM',
    description: 'Agentless Windows Server monitoring over WinRM / HTTPS',
    connectorKind: 'winrm',
    catalogId: 'winrm-collector',
    iconId: 'winrm',
    placeholderUrl: 'https://win-app-01.corp.internal:5986',
    allowedSchemes: ['http', 'https', 'winrm'],
    discoveredData: [
      'Windows CPU, memory, and logical disk PDH counters',
      'Win32 service inventory and running/stopped state',
      'System & Application Event Log warning/error signal counts',
    ],
  },
  {
    id: 'ssh',
    label: 'Linux via SSH',
    description: 'Agentless Linux/Unix host polling over SSH',
    connectorKind: 'ssh',
    catalogId: 'ssh-collector',
    iconId: 'ssh',
    placeholderUrl: 'ssh://linux-edge-01.corp.internal:22',
    allowedSchemes: ['http', 'https', 'ssh', 'tcp'],
    discoveredData: [
      'Linux /proc CPU, loadavg, memory, and filesystem utilization',
      'Systemd unit health and process summary',
      'Network interface throughput and TCP socket counters',
    ],
  },
  {
    id: 'rest_redfish',
    label: 'REST / Redfish',
    description: 'BMC / iDRAC / iLO / storage array REST polling target',
    connectorKind: 'otlp',
    catalogId: 'redfish-storage',
    iconId: 'redfish',
    placeholderUrl: 'https://bmc-node-01.corp.internal',
    allowedSchemes: ['http', 'https'],
    discoveredData: [
      'Chassis power draw and thermal sensors (/redfish/v1/Chassis)',
      'Storage pool/volume IOPS, throughput, and latency metrics',
      'Hardware controller health and firmware inventory',
    ],
  },
  {
    id: 'cloud',
    label: 'Cloud account',
    description: 'AWS, Azure, GCP, or private cloud telemetry collector',
    connectorKind: 'cloud',
    catalogId: 'cloud-aws',
    iconId: 'cloud',
    placeholderUrl: 'https://monitoring.amazonaws.com',
    allowedSchemes: ['http', 'https'],
    discoveredData: [
      'Compute, managed database, and load balancer time-series metrics',
      'VPC, subnet, and cloud resource inventory metadata',
      'Account/region tags for unified service topology correlation',
    ],
  },
  {
    id: 'servicenow',
    label: 'ServiceNow CMDB',
    description: 'Sync business services, CI relationships, and change windows',
    connectorKind: 'servicenow',
    catalogId: 'tool-servicenow',
    iconId: 'servicenow',
    placeholderUrl: 'https://instance.service-now.com',
    allowedSchemes: ['http', 'https'],
    discoveredData: [
      'CMDB Configuration Items (cmdb_ci) and ownership metadata',
      'Service-to-CI dependency relationships (cmdb_rel_ci)',
      'Active and scheduled change_request windows for RCA context',
    ],
  },
  {
    id: 'dynatrace',
    label: 'Dynatrace',
    description: 'Correlate Smartscape topology, services, and problems',
    connectorKind: 'dynatrace',
    catalogId: 'tool-dynatrace',
    iconId: 'dynatrace',
    placeholderUrl: 'https://dynatrace.corp.internal/e/prod',
    allowedSchemes: ['http', 'https'],
    discoveredData: [
      'Smartscape host, process, and service entities',
      'Service response time, throughput, and failure rate metrics',
      'Open Dynatrace problems for cross-tool RCA correlation',
    ],
  },
  {
    id: 'manageengine',
    label: 'ManageEngine OpManager',
    description: 'Import managed devices, interfaces, and alarm state',
    connectorKind: 'manageengine',
    catalogId: 'tool-manageengine',
    iconId: 'manageengine',
    placeholderUrl: 'https://opmanager.corp.internal:8061',
    allowedSchemes: ['http', 'https'],
    discoveredData: [
      'Managed devices, availability, and response time metrics',
      'Network interface utilization and link status',
      'Active OpManager alarms and threshold events',
    ],
  },
  {
    id: 'k8s',
    label: 'Kubernetes / OpenShift',
    description: 'Cluster nodes, pods, deployments, and namespace topology',
    connectorKind: 'k8s',
    catalogId: 'kubernetes-cluster',
    iconId: 'k8s',
    placeholderUrl: 'https://api.cluster.corp.internal:6443',
    allowedSchemes: ['http', 'https'],
    discoveredData: [
      'Cluster node, pod, and deployment resource inventory',
      'Container CPU/memory requests, limits, and usage metrics',
      'Namespace service topology and recent Kubernetes warning events',
    ],
  },
];

const POLL_INTERVAL_OPTIONS = [
  { value: '30', label: 'Every 30 seconds' },
  { value: '60', label: 'Every 1 minute (60s)' },
  { value: '300', label: 'Every 5 minutes (300s)' },
  { value: '900', label: 'Every 15 minutes (900s)' },
] as const;

const STEP_LABELS: ReadonlyArray<{ step: 1 | 2 | 3 | 4 | 5; label: string }> = [
  { step: 1, label: '1. Choose' },
  { step: 2, label: '2. Enter details' },
  { step: 3, label: '3. Test connection' },
  { step: 4, label: '4. Data found' },
  { step: 5, label: '5. Schedule & scope' },
];

const EMPTY_CONNECTORS: ConnectorConfig[] = [];
const EMPTY_TARGETS: PollTarget[] = [];

function resolveInitialSourceType(initialKind?: ConnectorKind): RemoteSourceType {
  if (!initialKind) {
    return 'snmp';
  }
  if (initialKind === 'otlp') {
    return 'rest_redfish';
  }
  const match = SOURCE_TYPES.find((item) => item.connectorKind === initialKind);
  return match ? match.id : 'snmp';
}

export function ConnectionSetupWizard({
  open,
  onClose,
  onSaved,
  initialKind,
}: ConnectionSetupWizardProps) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const connectors = useAppSelector((s) => s.connections?.connectors ?? EMPTY_CONNECTORS);
  const pollTargets = useAppSelector((s) => s.connections?.pollTargets ?? EMPTY_TARGETS);

  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [sourceType, setSourceType] = useState<RemoteSourceType>(() =>
    resolveInitialSourceType(initialKind),
  );
  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [endpointPath, setEndpointPath] = useState('/redfish/v1/Chassis/1/Power');
  const [pollIntervalSec, setPollIntervalSec] = useState('60');
  const [enabled, setEnabled] = useState(true);
  const [secretRef, setSecretRef] = useState('');
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [allowOverride, setAllowOverride] = useState(false);

  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectorTestResult | null>(null);
  const [testHttpStatus, setTestHttpStatus] = useState<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  const resetWizard = useCallback(
    (kind?: ConnectorKind) => {
      setStep(1);
      setSourceType(resolveInitialSourceType(kind));
      setName('');
      setEndpointUrl('');
      setEndpointPath('/redfish/v1/Chassis/1/Power');
      setPollIntervalSec('60');
      setEnabled(true);
      setSecretRef('');
      setAllowPrivate(false);
      setAllowOverride(false);
      setFormError(null);
      setTesting(false);
      setTestResult(null);
      setTestHttpStatus(undefined);
      setSaving(false);
    },
    [],
  );

  useEffect(() => {
    if (open) {
      setSourceType(resolveInitialSourceType(initialKind));
    } else {
      resetWizard(initialKind);
    }
  }, [open, initialKind, resetWizard]);

  const selectedMeta = SOURCE_TYPES.find((item) => item.id === sourceType) ?? SOURCE_TYPES[0];
  const selectedCatalogItem = INTEGRATION_CATALOG.find(
    (item) => item.id === selectedMeta.catalogId,
  );
  const readOnlyAccessSummary =
    selectedCatalogItem?.readOnlyAccessSummary ??
    'Read-only least-privilege telemetry collection using secret_ref credentials only.';

  const validateDetails = (): string | null => {
    if (!name.trim()) {
      return 'Connection name is required';
    }
    const urlErr = validateEndpointUrl(endpointUrl, {
      allowedSchemes: selectedMeta.allowedSchemes,
    });
    if (urlErr) {
      return urlErr;
    }
    const secErr = validateSecretRef(secretRef);
    if (secErr) {
      return secErr;
    }
    const parsedInterval = Number.parseInt(pollIntervalSec, 10);
    if (!Number.isFinite(parsedInterval) || parsedInterval < 5) {
      return 'Poll interval must be at least 5 seconds';
    }
    return null;
  };

  const handleNextToTest = () => {
    const err = validateDetails();
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);
    setTestResult(null);
    setTestHttpStatus(undefined);
    setStep(3);
  };

  const handleTestConnection = async () => {
    setFormError(null);
    setTesting(true);
    setTestHttpStatus(undefined);
    try {
      if (dataMode === 'demo') {
        setTestResult({
          status: 'healthy',
          latency_ms: 18,
          checked_at: new Date().toISOString(),
          resolved_ip: '10.20.30.40',
          error: null,
        });
        return;
      }

      const res = await testConnectorConnection(token, {
        kind: selectedMeta.connectorKind,
        base_url: endpointUrl.trim(),
        secret_ref: secretRef.trim(),
        allow_private: allowPrivate,
      });
      setTestResult(res);
    } catch (err) {
      const serialized = serializeApiError(err);
      setTestHttpStatus(serialized.status);
      setTestResult({
        status: 'unreachable',
        latency_ms: null,
        checked_at: new Date().toISOString(),
        error: serialized.detail ?? serialized.message ?? 'Connection test failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const isTestHealthy = testResult?.status === 'healthy';
  const canSave = !saving && (isTestHealthy || allowOverride);

  const handleSave = async () => {
    const err = validateDetails();
    if (err) {
      setFormError(err);
      return;
    }
    if (!isTestHealthy && !allowOverride) {
      setFormError('Run a successful connection test or check the explicit override box.');
      return;
    }

    setFormError(null);
    setSaving(true);
    try {
      const trimmedName = name.trim();
      const trimmedUrl = endpointUrl.trim();
      const trimmedSecret = secretRef.trim();
      const parsedInterval = Number.parseInt(pollIntervalSec, 10) || 60;
      const overrideUntested = !isTestHealthy && allowOverride;

      if (sourceType === 'rest_redfish') {
        const slugId = trimmedName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
        if (dataMode === 'demo') {
          const demoTarget: PollTarget = {
            id: `demo-target-${Date.now()}`,
            site_id: 'default-site',
            target_id: slugId || 'redfish-target',
            profile_id: 'preset-redfish',
            base_url: trimmedUrl,
            endpoint_path: endpointPath.trim() || '/',
            secret_ref: trimmedSecret,
            allow_private: allowPrivate,
            interval_sec: parsedInterval,
            enabled,
          };
          dispatch(setPollTargets([...pollTargets, demoTarget]));
        } else {
          const created = await upsertPollTarget(
            {
              site_id: 'default-site',
              target_id: slugId || 'redfish-target',
              profile_id: 'preset-redfish',
              base_url: trimmedUrl,
              endpoint_path: endpointPath.trim() || '/',
              secret_ref: trimmedSecret,
              allow_private: allowPrivate,
              interval_sec: parsedInterval,
              enabled,
            },
            token,
          );
          dispatch(setPollTargets([...pollTargets, created]));
        }
      } else if (dataMode === 'demo') {
        const demoConn: ConnectorConfig = {
          id: `demo-conn-${Date.now()}`,
          tenant_id: 'default',
          kind: selectedMeta.connectorKind,
          name: trimmedName,
          base_url: trimmedUrl,
          secret_ref: trimmedSecret,
          has_secret: Boolean(trimmedSecret),
          allow_private: allowPrivate,
          enabled,
          poll_interval_sec: parsedInterval,
          last_sync_at: new Date().toISOString(),
          last_status: isTestHealthy ? 'healthy' : 'unconfigured',
        };
        dispatch(setConnectors([...connectors, demoConn]));
      } else {
        const created = await createConnector(
          {
            kind: selectedMeta.connectorKind,
            name: trimmedName,
            base_url: trimmedUrl,
            secret_ref: trimmedSecret,
            allow_private: allowPrivate,
            enabled,
            poll_interval_sec: parsedInterval,
            override_untested: overrideUntested,
          },
          token,
        );
        dispatch(setConnectors([...connectors, created]));
      }

      onSaved?.();
      resetWizard(initialKind);
      onClose();
    } catch (err) {
      const serialized = serializeApiError(err);
      setFormError(serialized.detail ?? serialized.message ?? 'Failed to save connection');
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    if (!saving) {
      resetWizard(initialKind);
      onClose();
    }
  };

  const classifiedError =
    testResult && testResult.status !== 'healthy'
      ? classifyConnectorError(testResult.error, testHttpStatus)
      : null;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Monitor without installing anything"
      description="Connect agentless devices, OS targets, external tools, or cloud accounts using secret references."
      size="lg"
      footer={
        <div {...stylex.props(connectionsStyles.actions)}>
          {step === 1 ? (
            <>
              <Button type="button" variant="secondary" onClick={handleClose}>
                Cancel
              </Button>
              <Button type="button" variant="primary" onClick={() => setStep(2)}>
                Continue
              </Button>
            </>
          ) : step === 2 ? (
            <>
              <Button type="button" variant="secondary" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button type="button" variant="primary" onClick={handleNextToTest}>
                Continue to test
              </Button>
            </>
          ) : step === 3 ? (
            <>
              <Button type="button" variant="secondary" onClick={() => setStep(2)}>
                Back
              </Button>
              <Button type="button" variant="primary" onClick={() => setStep(4)}>
                Continue to data preview
              </Button>
            </>
          ) : step === 4 ? (
            <>
              <Button type="button" variant="secondary" onClick={() => setStep(3)}>
                Back
              </Button>
              <Button type="button" variant="primary" onClick={() => setStep(5)}>
                Continue to schedule
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() => setStep(4)}
              >
                Back
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={!canSave}
                onClick={() => void handleSave()}
              >
                {saving ? 'Saving...' : 'Save'}
              </Button>
            </>
          )}
        </div>
      }
    >
      <div {...stylex.props(connectionsStyles.formStack)}>
        <div {...stylex.props(connectionsStyles.wizardStepBar)}>
          {STEP_LABELS.map((item) => (
            <span
              key={item.step}
              {...stylex.props(
                connectionsStyles.wizardStepBadge,
                step === item.step ? connectionsStyles.wizardStepBadgeActive : undefined,
              )}
            >
              {item.label}
            </span>
          ))}
        </div>

        {formError ? (
          <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
            {formError}
          </div>
        ) : null}

        {step === 1 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <div
              role="radiogroup"
              aria-label="Remote Monitoring Type"
              {...stylex.props(connectionsStyles.formStack)}
            >
              {SOURCE_TYPES.map((item) => (
                <label key={item.id} {...stylex.props(connectionsStyles.checkboxRow)}>
                  <input
                    type="radio"
                    name="remote-source-type"
                    value={item.id}
                    checked={sourceType === item.id}
                    onChange={() => setSourceType(item.id)}
                  />
                  <IntegrationIcon iconId={item.iconId} size={18} />
                  <span>
                    <strong>{item.label}</strong> — {item.description}
                  </span>
                </label>
              ))}
            </div>

            <SecurityAccessPanel readOnlyAccessSummary={readOnlyAccessSummary} defaultOpen={true} />
          </div>
        ) : null}

        {step === 2 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Name</span>
              <Input
                aria-label="Remote Monitor Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={`${selectedMeta.label} Prod`}
              />
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Endpoint URL</span>
              <Input
                aria-label="Remote Monitor Endpoint URL"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder={selectedMeta.placeholderUrl}
              />
            </label>

            {sourceType === 'rest_redfish' ? (
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Endpoint Path</span>
                <Input
                  aria-label="Redfish Endpoint Path"
                  value={endpointPath}
                  onChange={(e) => setEndpointPath(e.target.value)}
                  placeholder="/redfish/v1/Chassis/1/Power"
                />
              </label>
            ) : null}

            <AllowPrivateField checked={allowPrivate} onChange={setAllowPrivate} />

            <SecretRefField value={secretRef} onChange={setSecretRef} />
          </div>
        ) : null}

        {step === 3 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              Verify connectivity to <strong>{name}</strong> (<code>{endpointUrl}</code>) before
              saving.
            </p>

            <div {...stylex.props(connectionsStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                disabled={testing}
                onClick={() => void handleTestConnection()}
              >
                {testing ? 'Testing connection...' : 'Test connection'}
              </Button>
            </div>

            {testResult ? (
              isTestHealthy ? (
                <div role="status" {...stylex.props(connectionsStyles.cardRow)}>
                  <div>
                    <StatusPill tone="ok" label="Healthy" />
                    <p {...stylex.props(connectionsStyles.itemTitle)}>
                      Connection succeeded
                      {testResult.latency_ms !== null ? ` (${testResult.latency_ms} ms)` : ''}
                    </p>
                    {testResult.resolved_ip ? (
                      <p {...stylex.props(connectionsStyles.itemMeta)}>
                        Resolved IP: {testResult.resolved_ip}
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : classifiedError ? (
                <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                  <div {...stylex.props(connectionsStyles.actions)}>
                    <StatusPill tone="crit" label="Unreachable" />
                    <Badge tone="crit">{classifiedError.cause}</Badge>
                  </div>
                  <p {...stylex.props(connectionsStyles.itemTitle)}>{classifiedError.title}</p>
                  <p {...stylex.props(connectionsStyles.bodyText)}>{classifiedError.summary}</p>
                  <p {...stylex.props(connectionsStyles.bodyText)}>
                    <strong>Remediation:</strong> {classifiedError.remediation}
                  </p>
                </div>
              ) : null
            ) : null}
          </div>
        ) : null}

        {step === 4 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <div {...stylex.props(connectionsStyles.cardRow)}>
              <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
                Discovered telemetry &amp; entities for {selectedMeta.label}
              </h3>
              <StatusPill
                tone={isTestHealthy ? 'ok' : 'warn'}
                label={isTestHealthy ? 'Probe verified' : 'Preview (untested)'}
              />
            </div>

            {isTestHealthy && testResult?.resolved_ip ? (
              <p {...stylex.props(connectionsStyles.itemMeta)}>
                Target {endpointUrl} resolved to {testResult.resolved_ip}
                {testResult.latency_ms !== null ? ` (${testResult.latency_ms} ms)` : ''}
              </p>
            ) : null}

            <div {...stylex.props(connectionsStyles.infoBox)}>
              <ul style={{ margin: 0, paddingLeft: '18px' }}>
                {selectedMeta.discoveredData.map((entry) => (
                  <li key={entry}>{entry}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {step === 5 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Poll Interval</span>
              <Select
                aria-label="Poll Interval"
                value={pollIntervalSec}
                options={POLL_INTERVAL_OPTIONS}
                onChange={(e) => setPollIntervalSec(e.target.value)}
              />
            </label>

            <label {...stylex.props(connectionsStyles.checkboxRow)}>
              <input
                type="checkbox"
                aria-label="Enable connection immediately"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>Enable connection immediately after saving</span>
            </label>

            {!isTestHealthy ? (
              <div {...stylex.props(connectionsStyles.formStack)}>
                <div {...stylex.props(connectionsStyles.warningNote)}>
                  Connection test has not passed yet. Save is disabled until the test succeeds or
                  you confirm an explicit audited override below.
                </div>
                <label {...stylex.props(connectionsStyles.checkboxRow)}>
                  <input
                    type="checkbox"
                    aria-label="Save without passing connection test (records override in audit log)"
                    checked={allowOverride}
                    onChange={(e) => setAllowOverride(e.target.checked)}
                  />
                  <span>
                    Save without passing connection test (records override in audit log)
                  </span>
                </label>
              </div>
            ) : (
              <div role="status" {...stylex.props(connectionsStyles.infoBox)}>
                Connection test passed — ready to save with {pollIntervalSec}s polling cadence.
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

export const RemoteMonitorWizard = ConnectionSetupWizard;
