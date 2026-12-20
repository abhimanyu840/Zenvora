import { useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Input,
  KpiSparkCard,
  paginateArray,
  Select,
  StatusPill,
  type ColumnDef,
  type StatusPillTone,
  type ToastItem,
} from '@zenvora/design-system';
import { openHelpDrawer, useAppDispatch, useAppSelector } from '@zenvora/shell';
import {
  createEnrollmentToken,
  requestAgentUpdate,
  revokeEnrollmentToken,
  type AgentFootprintSummary,
  type EnrolledAgent,
  type EnrollmentTokenCreated,
  type EnrollmentTokenRecord,
  type OsTarget,
} from '../connectionsApi';
import { setEnrolledAgents, setEnrollmentTokens } from '../connectionsSlice';
import { connectionsStyles } from '../connections.stylex';

const EMPTY_TOKENS: EnrollmentTokenRecord[] = [];
const EMPTY_AGENTS: EnrolledAgent[] = [];
const DEFAULT_FOOTPRINT: AgentFootprintSummary = {
  max_binary_mb: 7.0,
  max_rss_mb: 10.0,
  enrolled_agents: 0,
};

const TTL_PRESETS: ReadonlyArray<{ label: string; seconds: number }> = [
  { label: '15m', seconds: 900 },
  { label: '1h', seconds: 3600 },
  { label: '24h', seconds: 86400 },
];

const OS_TABS: ReadonlyArray<{ id: OsTarget; label: string }> = [
  { id: 'linux_amd64', label: 'Linux x86_64' },
  { id: 'linux_arm64', label: 'Linux ARM64' },
  { id: 'windows_amd64', label: 'Windows PowerShell' },
];

export interface AgentOnboardingTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
  onOpenAddServer?: () => void;
}

function getTokenStatus(tok: EnrollmentTokenRecord): {
  label: 'Revoked' | 'Consumed' | 'Expired' | 'Active';
  tone: StatusPillTone;
} {
  if (tok.revoked_at) {
    return { label: 'Revoked', tone: 'neutral' };
  }
  if (tok.used_at) {
    return { label: 'Consumed', tone: 'ok' };
  }
  const expiresMs = Date.parse(tok.expires_at);
  if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
    return { label: 'Expired', tone: 'warn' };
  }
  return { label: 'Active', tone: 'info' };
}

function randomDemoHex(len = 24): string {
  const bytes = new Uint8Array(len / 2);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function buildDemoInstallCommands(tokenValue: string): Record<OsTarget, string> {
  return {
    linux_amd64: `curl -fsSL https://gateway.zenvora.local/install/linux-amd64.sh | sudo sh -s -- --enroll-token "${tokenValue}"`,
    linux_arm64: `curl -fsSL https://gateway.zenvora.local/install/linux-arm64.sh | sudo sh -s -- --enroll-token "${tokenValue}"`,
    windows_amd64: `powershell -ExecutionPolicy Bypass -Command "irm https://gateway.zenvora.local/install/windows-amd64.ps1 | iex; zenvora-agent enroll --token '${tokenValue}'"`,
  };
}

function isAgentUpToDate(agentVersion: string | null | undefined, targetVersion: string): boolean {
  const cur = (agentVersion ?? '').trim().replace(/^v/i, '');
  const tgt = targetVersion.trim().replace(/^v/i, '');
  return Boolean(cur && tgt && cur === tgt);
}

function agentHealthTone(status: string | undefined): StatusPillTone {
  const s = (status ?? '').toLowerCase();
  if (s === 'online' || s === 'healthy') return 'ok';
  if (s === 'degraded' || s === 'updating') return 'warn';
  if (s === 'offline' || s === 'error') return 'crit';
  return 'neutral';
}

export function AgentOnboardingTab({ onNotify, onOpenAddServer }: AgentOnboardingTabProps) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const role = useAppSelector((s) => s.auth.role);
  const isAdmin = role === 'admin';
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const brandName = useAppSelector((s) => s.uiShell.brandName || 'Zenvora');
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const enrollmentTokens = useAppSelector(
    (s) => s.connections?.enrollmentTokens ?? EMPTY_TOKENS,
  );
  const enrolledAgents = useAppSelector(
    (s) => s.connections?.enrolledAgents ?? EMPTY_AGENTS,
  );
  const agentFootprint = useAppSelector(
    (s) => s.connections?.agentFootprint ?? DEFAULT_FOOTPRINT,
  );
  const requestEpoch = useAppSelector((s) => s.connections?.requestEpoch ?? 0);

  // Ephemeral plaintext enrollment token — component local useState ONLY (never localStorage or Redux)
  const [revealedToken, setRevealedToken] = useState<EnrollmentTokenCreated | null>(null);
  const [ttlSeconds, setTtlSeconds] = useState<number>(900);
  const [osTarget, setOsTarget] = useState<OsTarget>('linux_amd64');
  const [scriptOsTab, setScriptOsTab] = useState<OsTarget>('linux_amd64');
  const [search, setSearch] = useState('');
  const [generating, setGenerating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [targetVersion, setTargetVersion] = useState('2.3.1');
  const [updatingHostId, setUpdatingHostId] = useState<string | null>(null);
  const [bulkUpdating, setBulkUpdating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const epochRef = useRef(requestEpoch);
  useEffect(() => {
    epochRef.current = requestEpoch;
  }, [requestEpoch]);

  useEffect(() => () => setRevealedToken(null), []);

  useEffect(() => {
    setRevealedToken(null);
  }, [dataMode, activeTenantId]);

  const activeTokenCount = useMemo(
    () => enrollmentTokens.filter((t) => getTokenStatus(t).label === 'Active').length,
    [enrollmentTokens],
  );

  const filteredAgents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return enrolledAgents;
    return enrolledAgents.filter((a) =>
      [a.host_id, a.hostname, a.os_target, a.agent_version, a.enrolled_at, a.last_seen_at]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [enrolledAgents, search]);

  const filteredTokens = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return enrollmentTokens;
    return enrollmentTokens.filter((t) =>
      [t.id, t.os_target, t.bound_host_id, t.created_at, t.expires_at]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [enrollmentTokens, search]);

  const handleGenerate = async () => {
    setActionError(null);
    if (dataMode === 'demo') {
      const nowMs = Date.now();
      const id = `demo-tok-${nowMs}`;
      const plaintext = `hb_enroll_demo_${randomDemoHex(24)}`;
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
      const demoCreated: EnrollmentTokenCreated = {
        id,
        token_id: id,
        token: plaintext,
        os_target: osTarget,
        ttl_seconds: ttlSeconds,
        created_at: createdAt,
        expires_at: expiresAt,
        install_commands: buildDemoInstallCommands(plaintext),
      };
      const metadataOnly: EnrollmentTokenRecord = {
        id,
        os_target: osTarget,
        created_at: createdAt,
        expires_at: expiresAt,
        used_at: null,
        revoked_at: null,
        bound_host_id: null,
      };
      dispatch(setEnrollmentTokens([metadataOnly, ...enrollmentTokens]));
      setRevealedToken(demoCreated);
      setScriptOsTab(osTarget);
      onNotify({ title: 'Demo enrollment token generated', tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    setGenerating(true);
    try {
      const created = await createEnrollmentToken(
        { os_target: osTarget, ttl_seconds: ttlSeconds },
        token,
      );
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      const metadataOnly: EnrollmentTokenRecord = {
        id: created.token_id || created.id,
        os_target: created.os_target,
        created_at: created.created_at,
        expires_at: created.expires_at,
        used_at: null,
        revoked_at: null,
        bound_host_id: null,
      };
      dispatch(setEnrollmentTokens([metadataOnly, ...enrollmentTokens]));
      setRevealedToken(created);
      setScriptOsTab(created.os_target);
      onNotify({ title: 'Enrollment token generated', tone: 'ok' });
    } catch (err) {
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      setActionError(
        err instanceof Error ? err.message : 'Failed to generate enrollment token',
      );
    } finally {
      if (epochRef.current === capturedEpoch) {
        setGenerating(false);
      }
    }
  };

  const handleCopy = async (text: string, title: string) => {
    if (!navigator.clipboard?.writeText) {
      onNotify({ title: 'Clipboard API unavailable', tone: 'warn' });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onNotify({ title, tone: 'ok' });
    } catch {
      onNotify({ title: 'Failed to copy to clipboard', tone: 'warn' });
    }
  };

  const handleRevoke = async (tok: EnrollmentTokenRecord) => {
    setActionError(null);
    if (dataMode === 'demo') {
      const revokedAt = new Date().toISOString();
      dispatch(
        setEnrollmentTokens(
          enrollmentTokens.map((item) =>
            item.id === tok.id ? { ...item, revoked_at: revokedAt } : item,
          ),
        ),
      );
      onNotify({ title: 'Demo token revoked', description: tok.id, tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    setRevokingId(tok.id);
    try {
      await revokeEnrollmentToken(tok.id, token);
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      const revokedAt = new Date().toISOString();
      dispatch(
        setEnrollmentTokens(
          enrollmentTokens.map((item) =>
            item.id === tok.id ? { ...item, revoked_at: revokedAt } : item,
          ),
        ),
      );
      onNotify({ title: 'Enrollment token revoked', description: tok.id, tone: 'ok' });
    } catch (err) {
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      setActionError(err instanceof Error ? err.message : 'Failed to revoke token');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setRevokingId(null);
      }
    }
  };

  const handleRolloutAgent = async (agent: EnrolledAgent) => {
    if (!isAdmin) {
      return;
    }
    const trimmedTarget = targetVersion.trim();
    if (!trimmedTarget) {
      setActionError('Target agent version is required for rollout');
      return;
    }
    setActionError(null);
    if (dataMode === 'demo') {
      dispatch(
        setEnrolledAgents(
          enrolledAgents.map((item) =>
            item.host_id === agent.host_id
              ? { ...item, agent_version: trimmedTarget, status: 'online' }
              : item,
          ),
        ),
      );
      onNotify({
        title: 'Agent update queued (demo)',
        description: `${agent.host_id} -> v${trimmedTarget}`,
        tone: 'ok',
      });
      return;
    }

    const capturedEpoch = epochRef.current;
    setUpdatingHostId(agent.host_id);
    try {
      await requestAgentUpdate(agent.host_id, { target_version: trimmedTarget }, token);
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      dispatch(
        setEnrolledAgents(
          enrolledAgents.map((item) =>
            item.host_id === agent.host_id
              ? { ...item, status: 'updating' }
              : item,
          ),
        ),
      );
      onNotify({
        title: 'Agent update requested',
        description: `${agent.host_id} -> v${trimmedTarget}`,
        tone: 'ok',
      });
    } catch (err) {
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      setActionError(err instanceof Error ? err.message : 'Failed to request agent update');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setUpdatingHostId(null);
      }
    }
  };

  const handleRolloutAll = async () => {
    if (!isAdmin) {
      return;
    }
    const trimmedTarget = targetVersion.trim();
    if (!trimmedTarget) {
      setActionError('Target agent version is required for rollout');
      return;
    }
    const outdated = filteredAgents.filter((a) => !isAgentUpToDate(a.agent_version, trimmedTarget));
    if (outdated.length === 0) {
      onNotify({
        title: 'Fleet already up to date',
        description: `All visible agents are on v${trimmedTarget}`,
        tone: 'info',
      });
      return;
    }
    setActionError(null);

    if (dataMode === 'demo') {
      const targetIds = new Set(outdated.map((a) => a.host_id));
      dispatch(
        setEnrolledAgents(
          enrolledAgents.map((item) =>
            targetIds.has(item.host_id)
              ? { ...item, agent_version: trimmedTarget, status: 'online' }
              : item,
          ),
        ),
      );
      onNotify({
        title: 'Fleet update queued (demo)',
        description: `Updated ${outdated.length} agent(s) to v${trimmedTarget}`,
        tone: 'ok',
      });
      return;
    }

    const capturedEpoch = epochRef.current;
    setBulkUpdating(true);
    try {
      const results = await Promise.allSettled(
        outdated.map((agent) =>
          requestAgentUpdate(agent.host_id, { target_version: trimmedTarget }, token),
        ),
      );
      if (epochRef.current !== capturedEpoch) {
        return;
      }
      const succeededIds = new Set<string>();
      let failedCount = 0;
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          succeededIds.add(outdated[idx].host_id);
        } else {
          failedCount += 1;
        }
      });
      if (succeededIds.size > 0) {
        dispatch(
          setEnrolledAgents(
            enrolledAgents.map((item) =>
              succeededIds.has(item.host_id) ? { ...item, status: 'updating' } : item,
            ),
          ),
        );
      }
      if (failedCount > 0) {
        setActionError(
          `Requested update on ${succeededIds.size} agent(s); ${failedCount} failed.`,
        );
      } else {
        onNotify({
          title: 'Fleet update requested',
          description: `Queued v${trimmedTarget} for ${succeededIds.size} agent(s)`,
          tone: 'ok',
        });
      }
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBulkUpdating(false);
      }
    }
  };

  return (
    <div {...stylex.props(connectionsStyles.stack)}>
      <div {...stylex.props(connectionsStyles.kpiStrip)}>
        <KpiSparkCard
          label="Release Binary Budget"
          value={`${agentFootprint.max_binary_mb.toFixed(1)} MiB`}
          delta="Target <= 7.0 MiB"
          deltaTone="ok"
          icon="shield"
        />
        <KpiSparkCard
          label="Idle RSS Budget"
          value={`${agentFootprint.max_rss_mb.toFixed(1)} MiB`}
          delta="Target <= 10.0 MiB"
          deltaTone="ok"
          icon="metrics"
        />
        <KpiSparkCard
          label="Enrolled Agents"
          value={enrolledAgents.length}
          delta={`${activeTokenCount} active tokens`}
          deltaTone="neutral"
          icon="hosts"
        />
      </div>

      <Card>
        <div {...stylex.props(connectionsStyles.formStack)}>
          <div {...stylex.props(connectionsStyles.toolbar)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Agent Enrollment Token Generator (AGT-19)
            </h3>
            <div {...stylex.props(connectionsStyles.actions)}>
              <span {...stylex.props(connectionsStyles.fieldHint)}>TTL:</span>
              {TTL_PRESETS.map((preset) => (
                <Button
                  key={preset.seconds}
                  type="button"
                  variant={ttlSeconds === preset.seconds ? 'primary' : 'secondary'}
                  aria-pressed={ttlSeconds === preset.seconds}
                  onClick={() => setTtlSeconds(preset.seconds)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>

          <div {...stylex.props(connectionsStyles.toolbar)}>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Target OS</span>
              <Select
                aria-label="Target OS"
                value={osTarget}
                onChange={(e) => setOsTarget(e.target.value as OsTarget)}
              >
                <option value="linux_amd64">Linux x86_64 (linux_amd64)</option>
                <option value="linux_arm64">Linux ARM64 (linux_arm64)</option>
                <option value="windows_amd64">Windows PowerShell (windows_amd64)</option>
              </Select>
            </label>

            <Button
              type="button"
              variant="primary"
              disabled={generating}
              onClick={() => void handleGenerate()}
            >
              {generating ? 'Generating...' : 'Generate Enrollment Token'}
            </Button>
          </div>

          {actionError ? (
            <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
              {actionError}
            </div>
          ) : null}

          {revealedToken ? (
            <div role="region" aria-label="One-time enrollment token" {...stylex.props(connectionsStyles.revealCard)}>
              <div {...stylex.props(connectionsStyles.toolbar)}>
                <Badge tone="warn">Shown once — copy now</Badge>
                <div {...stylex.props(connectionsStyles.actions)}>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void handleCopy(revealedToken.token, 'Enrollment token copied')}
                  >
                    Copy Token
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setRevealedToken(null)}
                  >
                    Dismiss
                  </Button>
                </div>
              </div>

              <pre {...stylex.props(connectionsStyles.codeBlock)}>{revealedToken.token}</pre>

              <div {...stylex.props(connectionsStyles.toolbar)}>
                <div role="tablist" aria-label="Install script OS" {...stylex.props(connectionsStyles.tabRow)}>
                  {OS_TABS.map((tab) => (
                    <Button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={scriptOsTab === tab.id}
                      variant={scriptOsTab === tab.id ? 'primary' : 'secondary'}
                      onClick={() => setScriptOsTab(tab.id)}
                    >
                      {tab.label}
                    </Button>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() =>
                    void handleCopy(
                      revealedToken.install_commands[scriptOsTab] ?? '',
                      'Install script copied',
                    )
                  }
                >
                  Copy Script
                </Button>
              </div>

              <pre {...stylex.props(connectionsStyles.codeBlock)}>
                {revealedToken.install_commands[scriptOsTab] ?? ''}
              </pre>
            </div>
          ) : null}
        </div>
      </Card>

      <Card>
        <div {...stylex.props(connectionsStyles.formStack)}>
          <div {...stylex.props(connectionsStyles.toolbar)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Enrolled Fleet &amp; Enrollment Tokens
            </h3>
            <Input
              aria-label="Search fleet and tokens"
              placeholder="Filter by host_id, hostname, OS, or token ID..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div {...stylex.props(connectionsStyles.infoBox)}>
            <div {...stylex.props(connectionsStyles.toolbar)}>
              <div>
                <strong>Fleet Update Rollout</strong>
                <div {...stylex.props(connectionsStyles.fieldHint)}>
                  Target version: v{targetVersion.trim() || '—'} · Signed Ed25519 manifests only
                </div>
              </div>
              {isAdmin ? (
                <div {...stylex.props(connectionsStyles.actions)}>
                  <Input
                    aria-label="Target Agent Version"
                    value={targetVersion}
                    onChange={(e) => setTargetVersion(e.target.value)}
                    placeholder="2.3.1"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={bulkUpdating || filteredAgents.length === 0 || !targetVersion.trim()}
                    onClick={() => void handleRolloutAll()}
                  >
                    {bulkUpdating ? 'Rolling out...' : 'Roll out to all'}
                  </Button>
                </div>
              ) : (
                <Badge tone="neutral">
                  Read-only (admin role required for update rollout)
                </Badge>
              )}
            </div>
          </div>

          {enrolledAgents.length === 0 && !search.trim() ? (
            <EmptyState
              icon="hosts"
              title="No servers connected yet"
              description={`Install the lightweight ${brandName} agent on a Linux or Windows server to start streaming metrics and logs in under a minute.`}
              primaryAction={
                onOpenAddServer ? (
                  <Button type="button" variant="primary" onClick={onOpenAddServer}>
                    Add a server
                  </Button>
                ) : undefined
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
            <DataTable<EnrolledAgent>
              label="Enrolled Agents"
              columns={
                [
                  {
                    accessorKey: 'host_id',
                    header: 'Host ID',
                    cell: ({ row }) => (
                      <span {...stylex.props(connectionsStyles.monoCell)}>
                        {row.original.host_id}
                      </span>
                    ),
                  },
                  {
                    id: 'hostname',
                    header: 'Hostname',
                    accessorFn: (a) => a.hostname ?? '—',
                  },
                  {
                    id: 'os_target',
                    header: 'OS',
                    accessorFn: (a) => a.os_target ?? '—',
                    cell: ({ row }) => (
                      <span {...stylex.props(connectionsStyles.monoCell)}>
                        {row.original.os_target ?? '—'}
                      </span>
                    ),
                  },
                  {
                    id: 'agent_version',
                    header: 'Version',
                    accessorFn: (a) => a.agent_version ?? '—',
                    cell: ({ row }) => {
                      const upToDate = isAgentUpToDate(row.original.agent_version, targetVersion);
                      return (
                        <div {...stylex.props(connectionsStyles.actions)}>
                          <span {...stylex.props(connectionsStyles.monoCell)}>
                            {row.original.agent_version ?? '—'}
                          </span>
                          <Badge tone={upToDate ? 'ok' : 'warn'}>
                            {upToDate ? 'Up to date' : 'Update available'}
                          </Badge>
                        </div>
                      );
                    },
                  },
                  {
                    id: 'status',
                    header: 'Status',
                    accessorFn: (a) => a.status ?? 'enrolled',
                    cell: ({ row }) => (
                      <StatusPill
                        tone={agentHealthTone(row.original.status)}
                        label={row.original.status ?? 'enrolled'}
                      />
                    ),
                  },
                  {
                    id: 'actions',
                    header: 'Rollout',
                    enableSorting: false,
                    cell: ({ row }) =>
                      isAdmin ? (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={
                            updatingHostId === row.original.host_id ||
                            bulkUpdating ||
                            !targetVersion.trim()
                          }
                          onClick={() => void handleRolloutAgent(row.original)}
                        >
                          {updatingHostId === row.original.host_id
                            ? 'Rolling out...'
                            : 'Roll out update'}
                        </Button>
                      ) : (
                        <span {...stylex.props(connectionsStyles.fieldHint)}>Admin only</span>
                      ),
                  },
                ] satisfies ColumnDef<EnrolledAgent>[]
              }
              queryKey={[
                'connections-enrolled-agents',
                filteredAgents.length,
                targetVersion,
                updatingHostId ?? '',
                String(bulkUpdating),
                String(isAdmin),
                enrolledAgents.map((a) => `${a.host_id}:${a.agent_version ?? ''}:${a.status ?? ''}`).join(','),
              ]}
              fetchPage={(page) => Promise.resolve(paginateArray(filteredAgents, page, 25))}
              initialPage={paginateArray(filteredAgents, 0, 25)}
              height={300}
              initialSkeletonRows={8}
              getRowId={(agent) => agent.id ?? agent.host_id}
              emptyMessage="No enrolled agents match the current filter."
            />
          )}

          <DataTable<EnrollmentTokenRecord>
            label="Enrollment Tokens"
            columns={
              [
                {
                  accessorKey: 'id',
                  header: 'Token ID',
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>{row.original.id}</span>
                  ),
                },
                {
                  accessorKey: 'os_target',
                  header: 'OS Target',
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {row.original.os_target}
                    </span>
                  ),
                },
                {
                  id: 'status',
                  header: 'Status',
                  accessorFn: (t) => getTokenStatus(t).label,
                  cell: ({ row }) => {
                    const status = getTokenStatus(row.original);
                    return <StatusPill tone={status.tone} label={status.label} />;
                  },
                },
                {
                  id: 'bound_host_id',
                  header: 'Bound Host',
                  accessorFn: (t) => t.bound_host_id ?? '—',
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {row.original.bound_host_id ?? '—'}
                    </span>
                  ),
                },
                {
                  accessorKey: 'expires_at',
                  header: 'Expires',
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {row.original.expires_at}
                    </span>
                  ),
                },
                {
                  id: 'actions',
                  header: 'Actions',
                  enableSorting: false,
                  cell: ({ row }) => {
                    const status = getTokenStatus(row.original);
                    return status.label === 'Active' ? (
                      <Button
                        type="button"
                        variant="danger"
                        disabled={revokingId === row.original.id}
                        onClick={() => void handleRevoke(row.original)}
                      >
                        {revokingId === row.original.id ? 'Revoking...' : 'Revoke'}
                      </Button>
                    ) : (
                      <span {...stylex.props(connectionsStyles.fieldHint)}>—</span>
                    );
                  },
                },
              ] satisfies ColumnDef<EnrollmentTokenRecord>[]
            }
            queryKey={['connections-enrollment-tokens', filteredTokens.length, revokingId ?? '']}
            fetchPage={(page) => Promise.resolve(paginateArray(filteredTokens, page, 25))}
            initialPage={paginateArray(filteredTokens, 0, 25)}
            height={300}
            initialSkeletonRows={8}
            getRowId={(tok) => tok.id}
            emptyMessage="No enrollment tokens match the current filter."
          />
        </div>
      </Card>
    </div>
  );
}
