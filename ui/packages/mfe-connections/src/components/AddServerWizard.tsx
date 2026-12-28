import { useCallback, useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Modal,
  StatusPill,
  TechnicalDetails,
} from '@zenvora/design-system';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import {
  buildDemoInstallCommands,
  createEnrollmentToken,
  fetchHostsCountOrList,
  type EnrollmentTokenCreated,
  type OsTarget,
} from '../connectionsApi';
import { connectionsStyles } from '../connections.stylex';

export type WizardOsChoice = 'linux_amd64' | 'linux_arm64' | 'windows_amd64' | 'other';

export interface AddServerWizardProps {
  open: boolean;
  onClose: () => void;
  onEnrolled?: (hostId: string) => void;
}

const OS_CHOICES: ReadonlyArray<{
  id: WizardOsChoice;
  label: string;
  osTarget: OsTarget;
  subtitle: string;
}> = [
  {
    id: 'linux_amd64',
    label: 'Linux (x86_64)',
    osTarget: 'linux_amd64',
    subtitle: 'Ubuntu, Debian, RHEL, Rocky, Amazon Linux on x64',
  },
  {
    id: 'linux_arm64',
    label: 'Linux (ARM64)',
    osTarget: 'linux_arm64',
    subtitle: 'AWS Graviton, Ampere, Raspberry Pi 64-bit',
  },
  {
    id: 'windows_amd64',
    label: 'Windows (PowerShell)',
    osTarget: 'windows_amd64',
    subtitle: 'Windows Server 2019/2022 or Windows 11',
  },
  {
    id: 'other',
    label: 'Other / Container',
    osTarget: 'linux_amd64',
    subtitle: 'Docker, Podman, or custom Linux container image',
  },
];

const POLL_INTERVAL_MS = 3000;
const MAX_POLL_WINDOW_MS = 15 * 60 * 1000;

export function AddServerWizard({ open, onClose, onEnrolled }: AddServerWizardProps) {
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const brandName = useAppSelector((s) => s.uiShell.brandName || 'Zenvora');
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [osChoice, setOsChoice] = useState<WizardOsChoice>('linux_amd64');
  const [alreadyInstalled, setAlreadyInstalled] = useState(false);
  // Ephemeral plaintext enrollment token — component-local useState ONLY (never localStorage or Redux)
  const [createdToken, setCreatedToken] = useState<EnrollmentTokenCreated | null>(null);
  const [generating, setGenerating] = useState(false);
  const [checkingExisting, setCheckingExisting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [initialHostIds, setInitialHostIds] = useState<string[] | null>(null);
  const [existingHostIds, setExistingHostIds] = useState<string[]>([]);
  const [arrivedHostId, setArrivedHostId] = useState<string | null>(null);
  const [pollTimedOut, setPollTimedOut] = useState(false);

  const tokenAbortRef = useRef<AbortController | null>(null);

  const resetWizardState = useCallback(() => {
    tokenAbortRef.current?.abort();
    setStep(1);
    setOsChoice('linux_amd64');
    setAlreadyInstalled(false);
    setCreatedToken(null);
    setGenerating(false);
    setCheckingExisting(false);
    setError(null);
    setCopied(false);
    setInitialHostIds(null);
    setExistingHostIds([]);
    setArrivedHostId(null);
    setPollTimedOut(false);
  }, []);

  // Clear ephemeral token and wizard state on close, unmount, dataMode change, or activeTenantId change
  useEffect(() => {
    if (!open) {
      resetWizardState();
    }
  }, [open, resetWizardState]);

  useEffect(() => {
    resetWizardState();
  }, [dataMode, activeTenantId, resetWizardState]);

  useEffect(() => {
    return () => {
      tokenAbortRef.current?.abort();
      setCreatedToken(null);
    };
  }, []);

  const selectedConfig = OS_CHOICES.find((c) => c.id === osChoice) ?? OS_CHOICES[0];

  const handleGenerateCommand = async () => {
    setError(null);
    setCopied(false);
    setGenerating(true);
    tokenAbortRef.current?.abort();
    const controller = new AbortController();
    tokenAbortRef.current = controller;

    try {
      if (dataMode === 'demo') {
        const now = new Date();
        const expires = new Date(now.getTime() + 15 * 60 * 1000);
        const demoTok = `hb_enroll_demo_${selectedConfig.osTarget}_15m`;
        setCreatedToken({
          id: `tok-demo-${selectedConfig.osTarget}`,
          token_id: `tok-demo-${selectedConfig.osTarget}`,
          token: demoTok,
          os_target: selectedConfig.osTarget,
          ttl_seconds: 900,
          created_at: now.toISOString(),
          expires_at: expires.toISOString(),
          install_commands: buildDemoInstallCommands(demoTok),
        });
        setInitialHostIds(['demo-host-1']);
        setStep(2);
        return;
      }

      const [tokRes, existingHosts] = await Promise.all([
        createEnrollmentToken(
          { os_target: selectedConfig.osTarget, ttl_seconds: 900 },
          token,
          controller.signal,
        ),
        fetchHostsCountOrList(token, controller.signal).catch(() => []),
      ]);

      if (controller.signal.aborted) {
        return;
      }

      setCreatedToken(tokRes);
      setAlreadyInstalled(false);
      setInitialHostIds(existingHosts.map((h) => h.host_id));
      setExistingHostIds(existingHosts.map((h) => h.host_id));
      setStep(2);
    } catch (err) {
      if (!controller.signal.aborted) {
        const serialized = serializeApiError(err);
        setError(serialized.detail ?? 'Failed to generate enrollment token');
      }
    } finally {
      if (!controller.signal.aborted) {
        setGenerating(false);
      }
    }
  };

  const handleAlreadyInstalled = async () => {
    setError(null);
    setCopied(false);
    setCreatedToken(null);
    setArrivedHostId(null);
    setPollTimedOut(false);
    setCheckingExisting(true);
    tokenAbortRef.current?.abort();
    const controller = new AbortController();
    tokenAbortRef.current = controller;

    try {
      if (dataMode === 'demo') {
        setAlreadyInstalled(true);
        setInitialHostIds(['demo-host-1']);
        setExistingHostIds(['demo-host-1']);
        setStep(3);
        return;
      }

      const existingHosts = await fetchHostsCountOrList(token, controller.signal).catch(() => []);
      if (controller.signal.aborted) {
        return;
      }
      const ids = existingHosts.map((h) => h.host_id);
      setAlreadyInstalled(true);
      setInitialHostIds(ids);
      setExistingHostIds(ids);
      setStep(3);
    } finally {
      if (!controller.signal.aborted) {
        setCheckingExisting(false);
      }
    }
  };

  const installCommand = createdToken
    ? createdToken.install_commands[selectedConfig.osTarget] ??
      Object.values(createdToken.install_commands)[0] ??
      ''
    : '';

  const handleCopyCommand = async () => {
    if (!installCommand) return;
    try {
      await navigator.clipboard?.writeText(installCommand);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  // Step 3: Poll GET /api/v1/hosts every 3000ms (bounded to 15 min) in live mode
  useEffect(() => {
    if (!open || step !== 3 || dataMode === 'demo' || arrivedHostId || pollTimedOut) {
      return;
    }

    const baseline = new Set(initialHostIds ?? []);
    const startedAt = Date.now();
    const controller = new AbortController();

    const pollOnce = async () => {
      if (Date.now() - startedAt >= MAX_POLL_WINDOW_MS) {
        setPollTimedOut(true);
        return;
      }
      try {
        const hosts = await fetchHostsCountOrList(token, controller.signal);
        if (controller.signal.aborted) return;
        const newlyArrived = hosts.find((h) => !baseline.has(h.host_id));
        if (newlyArrived) {
          setArrivedHostId(newlyArrived.host_id);
          onEnrolled?.(newlyArrived.host_id);
        }
      } catch {
        // Keep polling transiently until timeout or abort
      }
    };

    void pollOnce();
    const timer = window.setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [open, step, dataMode, arrivedHostId, pollTimedOut, initialHostIds, token, onEnrolled]);

  const handleSimulateCheckIn = () => {
    const simId = 'demo-server-new-01';
    setArrivedHostId(simId);
    onEnrolled?.(simId);
  };

  const handleViewServers = () => {
    onClose();
    if (typeof window !== 'undefined') {
      window.location.hash = '#/servers';
    }
  };

  const handleClose = () => {
    resetWizardState();
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Add a server"
      description={`Install the lightweight ${brandName} agent to stream CPU, memory, disk, and log telemetry.`}
      size="lg"
      footer={
        <div {...stylex.props(connectionsStyles.actions)}>
          {step === 1 ? (
            <>
              <Button type="button" variant="secondary" onClick={handleClose}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={generating || checkingExisting}
                onClick={() => void handleAlreadyInstalled()}
              >
                {checkingExisting ? 'Checking...' : 'I already installed the agent'}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={generating || checkingExisting}
                onClick={() => void handleGenerateCommand()}
              >
                {generating ? 'Generating...' : 'Generate install command'}
              </Button>
            </>
          ) : step === 2 ? (
            <>
              <Button type="button" variant="secondary" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button type="button" variant="primary" onClick={() => setStep(3)}>
                Next: Wait for first data
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep(alreadyInstalled ? 1 : 2)}
              >
                {alreadyInstalled ? 'Back' : 'Back to command'}
              </Button>
              {arrivedHostId || (alreadyInstalled && existingHostIds.length > 0) ? (
                <Button type="button" variant="primary" onClick={handleViewServers}>
                  View Servers &amp; Devices
                </Button>
              ) : (
                <Button type="button" variant="secondary" onClick={handleClose}>
                  Close
                </Button>
              )}
            </>
          )}
        </div>
      }
    >
      <div {...stylex.props(connectionsStyles.formStack)}>
        <div {...stylex.props(connectionsStyles.actions)}>
          <Badge tone={step === 1 ? 'ok' : 'neutral'}>1. Choose OS</Badge>
          <Badge tone={step === 2 ? 'ok' : 'neutral'}>
            {alreadyInstalled ? '2. Already installed' : '2. Run command'}
          </Badge>
          <Badge tone={step === 3 ? (arrivedHostId ? 'ok' : 'warn') : 'neutral'}>
            3. Verify check-in
          </Badge>
        </div>

        {error ? (
          <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
            {error}
          </div>
        ) : null}

        {step === 1 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              Select the operating system of the server you want to monitor. We will generate a
              single-use 15-minute enrollment token.
            </p>
            <div role="radiogroup" aria-label="Server Operating System" {...stylex.props(connectionsStyles.formStack)}>
              {OS_CHOICES.map((choice) => (
                <label key={choice.id} {...stylex.props(connectionsStyles.checkboxRow)}>
                  <input
                    type="radio"
                    name="wizard-os-choice"
                    value={choice.id}
                    checked={osChoice === choice.id}
                    onChange={() => setOsChoice(choice.id)}
                  />
                  <span>
                    <strong>{choice.label}</strong> — {choice.subtitle}
                  </span>
                </label>
              ))}
            </div>
          </div>
        ) : null}

        {step === 2 && createdToken ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            <div {...stylex.props(connectionsStyles.warningNote)}>
              Single-use enrollment token expires in 15 minutes ({createdToken.expires_at}). Keep
              this command private — it is held in memory only and cleared when you close this
              dialog.
            </div>
            {selectedConfig.osTarget === 'windows_amd64' ? (
              <div role="status" {...stylex.props(connectionsStyles.warningNote)}>
                <Badge tone="warn">Preview / Manual</Badge>{' '}
                Automated Windows one-line enrollment is not yet enabled. Configure the agent
                manually using mTLS certificates (<code>ZENVORA_CA_CERT</code>,{' '}
                <code>ZENVORA_CLIENT_CERT</code>, <code>ZENVORA_CLIENT_KEY</code>).
              </div>
            ) : createdToken.enrollment_configured === false || !installCommand ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                Self-service enrollment is not configured on this server. Set{' '}
                <code>ZENVORA_ENROLL_CA_CERT</code>, <code>ZENVORA_ENROLL_CA_KEY</code>,{' '}
                <code>ZENVORA_PUBLIC_BASE_URL</code>, and <code>ZENVORA_GATEWAY_MTLS_URL</code> on
                the API service.
              </div>
            ) : (
              <>
                <pre {...stylex.props(connectionsStyles.codeBlock)}>{installCommand}</pre>
                <div {...stylex.props(connectionsStyles.actions)}>
                  <Button type="button" variant="primary" onClick={() => void handleCopyCommand()}>
                    {copied ? 'Copied command' : 'Copy command'}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}

        {step === 3 ? (
          <div {...stylex.props(connectionsStyles.formStack)}>
            {arrivedHostId ? (
              <div role="status" {...stylex.props(connectionsStyles.cardRow)}>
                <div>
                  <StatusPill tone="ok" label="Connected" />
                  <p {...stylex.props(connectionsStyles.itemTitle)}>
                    Server checked in: {arrivedHostId}
                  </p>
                  <p {...stylex.props(connectionsStyles.bodyText)}>
                    Your server is now streaming telemetry to {brandName}.
                  </p>
                </div>
              </div>
            ) : pollTimedOut ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                Enrollment window (15 minutes) elapsed before the server checked in. Generate a new
                command or check the troubleshooting steps below.
              </div>
            ) : (
              <div role="status" {...stylex.props(connectionsStyles.formStack)}>
                <div {...stylex.props(connectionsStyles.actions)}>
                  <StatusPill tone="warn" label="Waiting for first data..." />
                </div>
                <p {...stylex.props(connectionsStyles.bodyText)}>
                  {alreadyInstalled
                    ? `Listening for your already-installed ${selectedConfig.label} agent to check in over mTLS (:9443).`
                    : `Listening for your new ${selectedConfig.label} server to connect over mTLS (:9443). This usually takes 10–30 seconds after running the install command.`}
                </p>
                {alreadyInstalled && existingHostIds.length > 0 ? (
                  <div {...stylex.props(connectionsStyles.cardRow)}>
                    <div>
                      <StatusPill tone="ok" label={`${existingHostIds.length} already connected`} />
                      <p {...stylex.props(connectionsStyles.itemTitle)}>
                        Currently reporting servers
                      </p>
                      <p {...stylex.props(connectionsStyles.bodyText)}>
                        {existingHostIds.slice(0, 5).join(', ')}
                        {existingHostIds.length > 5
                          ? ` (+${existingHostIds.length - 5} more)`
                          : ''}
                      </p>
                    </div>
                  </div>
                ) : null}
                {dataMode === 'demo' ? (
                  <div {...stylex.props(connectionsStyles.actions)}>
                    <Button type="button" variant="primary" onClick={handleSimulateCheckIn}>
                      Simulate server check-in
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        <TechnicalDetails summary="Troubleshooting" hideSummary="Hide troubleshooting">
          <div {...stylex.props(connectionsStyles.formStack)}>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              <strong>Firewall:</strong> Ensure outbound TCP port <code>9443</code> is allowed from
              the server to the {brandName} ingestion gateway.
            </p>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              <strong>DNS:</strong> Verify the gateway hostname resolves from the target server
              (<code>nslookup</code> or <code>getent hosts</code>).
            </p>
            <p {...stylex.props(connectionsStyles.bodyText)}>
              <strong>TLS certificates:</strong> If using an internal CA, ensure the {brandName}{' '}
              gateway CA certificate is installed in the host trust store.
            </p>
          </div>
        </TechnicalDetails>
      </div>
    </Modal>
  );
}
