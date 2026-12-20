import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import {
  ActivityFeedPanel,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  PageHeader,
  Select,
  SkeletonBlock,
  StatusPill,
  TagEditorBar,
  getBaseChartTheme,
  prefersReducedMotion,
} from '@zenvora/design-system';
import {
  navigateToHost,
  openHelpDrawer,
  resolveTheme,
  serializeApiError,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type ResolvedTheme,
  type SerializedApiError,
  useFormatters,
} from '@zenvora/shell';
import {
  fetchHostDetail,
  requestAgentUpdate,
  updateAgentRolloutRing,
  updateHostMetadata,
  type HostDetailResponse,
  type HostSummary,
  type HostType,
  type RolloutRing,
} from './hostsApi';
import { MaintenanceWindowModal } from './HostInventoryModals';
import { hostsStyles } from './hosts.stylex';

type DetailTab =
  | 'overview'
  | 'metrics'
  | 'logs'
  | 'processes'
  | 'connections'
  | 'properties'
  | 'history';

function statusToPillProps(status: HostSummary['status']): {
  tone: 'ok' | 'warn' | 'crit';
  icon: 'check' | 'info' | 'close';
  label: string;
} {
  if (status === 'online') {
    return { tone: 'ok', icon: 'check', label: 'Online' };
  }
  if (status === 'stale') {
    return { tone: 'warn', icon: 'info', label: 'Stale' };
  }
  return { tone: 'crit', icon: 'close', label: 'Offline' };
}

function buildDemoDetail(hostId: string): HostDetailResponse {
  const numMatch = hostId.match(/(\d+)$/);
  const idx = numMatch ? Number.parseInt(numMatch[1], 10) : 1;
  const mod = idx % 25;
  const status: HostSummary['status'] =
    mod === 0 ? 'offline' : mod === 7 || mod === 19 ? 'stale' : 'online';
  const lastSeenMs =
    status === 'offline'
      ? Date.now() - 42 * 60_000
      : status === 'stale'
        ? Date.now() - 12 * 60_000
        : Date.now() - 18_000;

  return {
    tenant_id: 'demo',
    host: {
      host_id: hostId,
      hostname: hostId,
      ip_address: `10.24.${(idx % 12) + 1}.${(idx % 200) + 10}`,
      host_type: idx % 7 === 0 ? 'database' : 'server',
      status,
      last_seen: new Date(lastSeenMs).toISOString(),
      series_count: 420 + (idx % 120),
      metrics_per_sec: status === 'offline' ? 0 : 48.5,
      source: 'agent',
      os: 'Ubuntu 24.04 LTS (Linux 6.8)',
      cpu_pct: status === 'offline' ? null : 28 + (idx % 45),
      memory_pct: status === 'offline' ? null : 52 + (idx % 30),
      disk_pct: status === 'offline' ? null : 41 + (idx % 35),
      agent_version: idx % 3 === 0 ? '2.0.4' : '2.1.0',
      tags: { env: 'prod', site: 'us-east-1' },
      group: 'core-infra',
      owner: 'sre-core',
      open_problems: status === 'online' ? 0 : 1,
    },
    open_problems:
      status === 'online'
        ? []
        : [
            {
              id: `demo-prob-${idx}`,
              title: status === 'offline' ? 'Host heartbeat lost' : 'Delayed telemetry ingestion',
              status: 'open',
              severity: status === 'offline' ? 'critical' : 'warning',
              summary: 'No metrics received within expected heartbeat interval.',
              created_at: new Date(lastSeenMs).toISOString(),
            },
          ],
    recent_logs: [
      {
        timestamp: new Date(lastSeenMs).toISOString(),
        host_id: hostId,
        severity: status === 'offline' ? 'error' : 'info',
        service: 'zenvora-agent',
        message:
          status === 'offline'
            ? 'mTLS gateway connection timed out after 30s'
            : 'Flushed batch of 48 metric series to gateway',
      },
    ],
    recent_changes: [
      {
        id: `demo-chg-${idx}`,
        actor_id: 'sre-core',
        action: 'host.metadata.update',
        resource_type: 'host',
        resource_id: hostId,
        metadata: { group: 'core-infra' },
        created_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
      },
    ],
    topology_neighbors: [
      {
        external_id: 'pg-primary-01',
        name: 'pg-primary-01',
        entity_type: 'database',
        relationship_type: 'depends_on',
        confidence: 0.96,
      },
    ],
    active_maintenance: null,
    agent_info: {
      token_id: `demo-tok-${idx}`,
      os_target: 'linux',
      enrolled_at: new Date(Date.now() - 14 * 86400_000).toISOString(),
      agent_version: idx % 3 === 0 ? '2.0.4' : '2.1.0',
      desired_agent_version: '2.1.0',
      update_status: idx % 3 === 0 ? 'update_available' : 'up_to_date',
      config_state: 'synced',
      rollout_ring: idx % 5 === 0 ? 'canary' : 'stable',
    },
  };
}

interface ResourceMiniChartProps {
  label: string;
  value: number | null | undefined;
  notReportedLabel: string;
  resolvedTheme: ResolvedTheme;
}

function ResourceMiniChart({
  label,
  value,
  notReportedLabel,
  resolvedTheme,
}: ResourceMiniChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || value === null || value === undefined || !Number.isFinite(value)) {
      return;
    }
    const chart = echarts.init(el);
    chartRef.current = chart;
    const baseTheme = getBaseChartTheme(resolvedTheme, {
      reducedMotion: prefersReducedMotion(),
    });
    const clamped = Math.max(0, Math.min(100, value));
    const color = clamped >= 85 ? '#ef4444' : clamped >= 70 ? '#f59e0b' : baseTheme.color[0];

    chart.setOption({
      ...baseTheme,
      grid: { ...baseTheme.grid, left: 8, right: 8, top: 16, bottom: 20, containLabel: false },
      xAxis: {
        ...baseTheme.xAxis,
        type: 'category',
        data: ['-4m', '-3m', '-2m', '-1m', 'now'],
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { ...baseTheme.xAxis.axisLabel, fontSize: 10 },
      },
      yAxis: {
        ...baseTheme.yAxis,
        type: 'value',
        min: 0,
        max: 100,
        axisLabel: { show: false },
      },
      series: [
        {
          type: 'line',
          smooth: true,
          symbol: 'none',
          lineStyle: { color, width: 2 },
          areaStyle: { color, opacity: 0.16 },
          data: [
            Math.max(0, Math.round(clamped - 4)),
            Math.max(0, Math.round(clamped - 2)),
            Math.max(0, Math.round(clamped - 1)),
            Math.max(0, Math.round(clamped + 1)),
            Math.round(clamped),
          ],
        },
      ],
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, [resolvedTheme, value]);

  return (
    <Card>
      <div {...stylex.props(hostsStyles.metaLabel)}>{label}</div>
      {value === null || value === undefined || !Number.isFinite(value) ? (
        <div style={{ paddingBlock: '28px', textAlign: 'center', opacity: 0.7 }}>
          {notReportedLabel}
        </div>
      ) : (
        <>
          <div {...stylex.props(hostsStyles.metaValue)}>{value.toFixed(1)}%</div>
          <div ref={containerRef} {...stylex.props(hostsStyles.miniChartBox)} />
        </>
      )}
    </Card>
  );
}

export function HostDetailView() {
  const { formatDateTime, formatTime } = useFormatters();
  const { hostId = '' } = useParams<{ hostId: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { t } = useI18n();

  const token = useAppSelector((s) => s.auth.token);
  const userRole = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const brandName = useAppSelector((s) => s.uiShell.brandName || 'Zenvora');
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const isViewer = userRole === 'viewer';
  const isAdmin = userRole === 'admin';

  const [detail, setDetail] = useState<HostDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<SerializedApiError | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [mwOpen, setMwOpen] = useState(false);

  // Editable Properties/Tags form state
  const [editGroup, setEditGroup] = useState('');
  const [editOwner, setEditOwner] = useState('');
  const [editHostType, setEditHostType] = useState<HostType>('server');
  const [editTagsText, setEditTagsText] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaStatus, setMetaStatus] = useState<string | null>(null);

  // Agent update state
  const [targetVersion, setTargetVersion] = useState('2.1.0');
  const [updatingAgent, setUpdatingAgent] = useState(false);
  const [updatingRing, setUpdatingRing] = useState(false);
  const [agentStatusMsg, setAgentStatusMsg] = useState<string | null>(null);

  const loadDetail = useCallback(
    async (signal?: AbortSignal) => {
      if (!hostId) return;
      if (dataMode === 'demo') {
        const demo = buildDemoDetail(hostId);
        setDetail(demo);
        setLoading(false);
        setError(null);
        setLastFetchedAt(Date.now());
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const resp = await fetchHostDetail(token, hostId, signal);
        if (!signal?.aborted) {
          setDetail(resp);
          setLastFetchedAt(Date.now());
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(serializeApiError(err));
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [hostId, dataMode, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadDetail(controller.signal);
    return () => controller.abort();
  }, [loadDetail]);

  useEffect(() => {
    if (!detail) return;
    setEditGroup(detail.host.group ?? '');
    setEditOwner(detail.host.owner ?? '');
    setEditHostType(detail.host.host_type ?? 'server');
    const tagPairs = Object.entries(detail.host.tags ?? {}).map(([k, v]) => `${k}=${v}`);
    setEditTagsText(tagPairs.join(', '));
  }, [detail]);

  const notReportingMinutes = useMemo(() => {
    if (!detail) return 0;
    const ms = Date.parse(detail.host.last_seen);
    if (Number.isNaN(ms)) return 0;
    return Math.max(1, Math.round((Date.now() - ms) / 60_000));
  }, [detail]);

  const drillTo = (route: 'metrics' | 'logs') => {
    dispatch(navigateToHost({ hostId, route }));
    if (route === 'logs') {
      void navigate(`/logs?host=${encodeURIComponent(hostId)}`);
      return;
    }
    void navigate(`/${route}`);
  };

  const handleSaveProperties = async () => {
    if (!detail || isViewer) return;
    const parsedTags: Record<string, string> = {};
    for (const part of editTagsText.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        parsedTags[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
      }
    }
    setSavingMeta(true);
    setMetaStatus(null);
    try {
      if (dataMode !== 'demo') {
        await updateHostMetadata(token, detail.host.host_id, {
          host_type: editHostType,
          group: editGroup.trim() || null,
          owner: editOwner.trim() || null,
          tags: parsedTags,
        });
      }
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              host: {
                ...prev.host,
                host_type: editHostType,
                group: editGroup.trim() || null,
                owner: editOwner.trim() || null,
                tags: parsedTags,
              },
            }
          : prev,
      );
      setMetaStatus('Host properties updated.');
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleRequestAgentUpdate = async () => {
    if (!detail || !isAdmin || !targetVersion.trim()) return;
    setUpdatingAgent(true);
    setAgentStatusMsg(null);
    try {
      if (dataMode !== 'demo') {
        await requestAgentUpdate(token, detail.host.host_id, targetVersion.trim());
      }
      setAgentStatusMsg(`Agent update to v${targetVersion.trim()} requested.`);
      setDetail((prev) =>
        prev && prev.agent_info
          ? {
              ...prev,
              agent_info: {
                ...prev.agent_info,
                desired_agent_version: targetVersion.trim(),
                update_status: 'pending',
              },
            }
          : prev,
      );
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setUpdatingAgent(false);
    }
  };

  const handleChangeRolloutRing = async (nextRing: RolloutRing) => {
    if (!detail || !isAdmin) return;
    const prevRing = detail.agent_info?.rollout_ring ?? 'stable';
    setUpdatingRing(true);
    setAgentStatusMsg(null);
    setDetail((prev) =>
      prev && prev.agent_info
        ? {
            ...prev,
            agent_info: {
              ...prev.agent_info,
              rollout_ring: nextRing,
            },
          }
        : prev,
    );
    try {
      if (dataMode !== 'demo') {
        await updateAgentRolloutRing(token, detail.host.host_id, nextRing);
      }
      setAgentStatusMsg(`Rollout ring updated to ${nextRing}.`);
    } catch (err) {
      setDetail((prev) =>
        prev && prev.agent_info
          ? {
              ...prev,
              agent_info: {
                ...prev.agent_info,
                rollout_ring: prevRing,
              },
            }
          : prev,
      );
      setError(serializeApiError(err));
    } finally {
      setUpdatingRing(false);
    }
  };

  const host = detail?.host;
  const pill = host ? statusToPillProps(host.status) : null;

  return (
    <div {...stylex.props(hostsStyles.stack)}>
      <PageHeader
        title={host?.hostname || hostId || 'Host Detail'}
        description={
          host
            ? `${host.host_id} · ${host.os ?? 'OS not reported'} · ${host.ip_address ?? 'IP not reported'}`
            : 'Inspect host health, telemetry, topology, and configuration.'
        }
        secondaryControls={
          <div {...stylex.props(hostsStyles.actions)}>
            {pill ? <StatusPill tone={pill.tone} icon={pill.icon} label={pill.label} /> : null}
            {dataMode === 'demo' ? (
              <StatusPill tone="info" label="Demo" />
            ) : (
              <FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />
            )}
          </div>
        }
        primaryAction={
          <div {...stylex.props(hostsStyles.actions)}>
            <Button variant="secondary" onClick={() => void navigate('/servers')}>
              ← {t('nav.servers')}
            </Button>
            <Button variant="secondary" onClick={() => drillTo('metrics')}>
              {t('servers.actions.openMetrics')}
            </Button>
            <Button variant="secondary" onClick={() => drillTo('logs')}>
              {t('servers.actions.openLogs')}
            </Button>
            <Button
              variant="secondary"
              disabled={isViewer}
              title={isViewer ? 'Operator or Admin role required' : undefined}
              onClick={() => setMwOpen(true)}
            >
              {t('servers.actions.muteMaintenance')}
            </Button>
            <Button
              variant="primary"
              disabled={!isAdmin || updatingAgent}
              title={!isAdmin ? t('servers.agent.adminRequired') : undefined}
              onClick={() => void handleRequestAgentUpdate()}
            >
              {updatingAgent ? 'Requesting...' : t('servers.agent.updateAgent')}
            </Button>
          </div>
        }
        helpTo="/help/guides"
        onInContextHelpClick={() => dispatch(openHelpDrawer('hosts'))}
      />

      {error ? (
        <ErrorPanel error={error} onRetry={() => void loadDetail()} context={hostId} />
      ) : null}

      {loading && !detail ? (
        <Card>
          <SkeletonBlock height="h320" />
        </Card>
      ) : null}

      {host && (host.status === 'stale' || host.status === 'offline') ? (
        <div {...stylex.props(hostsStyles.notReportingBanner)} role="status">
          <div>
            <strong>
              {t('servers.notReporting.notReportingTitle').replace(
                '{{minutes}}',
                String(notReportingMinutes),
              )}
            </strong>{' '}
            <span>{t('servers.notReporting.notReportingCauses')}</span>
          </div>
          <div {...stylex.props(hostsStyles.actions)}>
            <Button variant="secondary" onClick={() => dispatch(openHelpDrawer('hosts'))}>
              {t('servers.notReporting.troubleshootLink')}
            </Button>
            <a href="#/help/guides" style={{ alignSelf: 'center', fontSize: '13px' }}>
              Help guides →
            </a>
          </div>
        </div>
      ) : null}

      {detail && host ? (
        <>
          <div {...stylex.props(hostsStyles.tabBar)} role="tablist">
            {(
              [
                ['overview', t('servers.detail.tabs.overview')],
                ['metrics', t('servers.detail.tabs.metrics')],
                ['logs', t('servers.detail.tabs.logs')],
                ['processes', t('servers.detail.tabs.processes')],
                ['connections', t('servers.detail.tabs.connections')],
                ['properties', t('servers.detail.tabs.properties')],
                ['history', t('servers.detail.tabs.history')],
              ] as [DetailTab, string][]
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={activeTab === tabId}
                onClick={() => setActiveTab(tabId)}
                {...stylex.props(
                  hostsStyles.tabButton,
                  activeTab === tabId && hostsStyles.tabButtonActive,
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {activeTab === 'overview' ? (
            <div {...stylex.props(hostsStyles.stack)}>
              <TagEditorBar
                tags={Object.entries(host.tags ?? {}).map(([k, v]) => `${k}=${v}`)}
                onChange={({ tags: nextTags }) => {
                  setEditTagsText(nextTags.join(', '));
                }}
              />

              <ActivityFeedPanel
                resourceType="host"
                resourceId={host.host_id ?? hostId ?? ''}
                token={token}
              />

              <div {...stylex.props(hostsStyles.overviewGrid)}>
                <ResourceMiniChart
                  label={t('servers.columns.cpu')}
                  value={host.cpu_pct}
                  notReportedLabel={t('servers.columns.notReportedYet')}
                  resolvedTheme={resolvedTheme}
                />
                <ResourceMiniChart
                  label={t('servers.columns.memory')}
                  value={host.memory_pct}
                  notReportedLabel={t('servers.columns.notReportedYet')}
                  resolvedTheme={resolvedTheme}
                />
                <ResourceMiniChart
                  label={t('servers.columns.disk')}
                  value={host.disk_pct}
                  notReportedLabel={t('servers.columns.notReportedYet')}
                  resolvedTheme={resolvedTheme}
                />
              </div>

              <TagEditorBar
                tags={Object.entries(host.tags ?? {}).map(([k, v]) => `${k}=${v}`)}
                onChange={({ tags: nextTags }) => {
                  setEditTagsText(nextTags.join(', '));
                }}
              />

              <ActivityFeedPanel
                resourceType="host"
                resourceId={host.host_id ?? hostId ?? ''}
                token={token}
              />

              <div {...stylex.props(hostsStyles.overviewGrid)}>
                <Card>
                  <h3 {...stylex.props(hostsStyles.title)}>Open Problems</h3>
                  {detail.open_problems.length === 0 ? (
                    <p style={{ fontSize: '13px', opacity: 0.75 }}>No open problems on this host.</p>
                  ) : (
                    <div {...stylex.props(hostsStyles.listStack)}>
                      {detail.open_problems.map((p) => (
                        <div key={p.id} {...stylex.props(hostsStyles.listItemRow)}>
                          <div>
                            <strong>{p.title}</strong>
                            <div style={{ fontSize: '12px', opacity: 0.8 }}>
                              {p.severity} · {p.status}
                            </div>
                          </div>
                          <Badge tone={p.severity === 'critical' ? 'crit' : 'warn'}>
                            {p.severity}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card>
                  <h3 {...stylex.props(hostsStyles.title)}>Topology Neighbors</h3>
                  {detail.topology_neighbors.length === 0 ? (
                    <p style={{ fontSize: '13px', opacity: 0.75 }}>
                      No topology relationships reported yet.
                    </p>
                  ) : (
                    <div {...stylex.props(hostsStyles.listStack)}>
                      {detail.topology_neighbors.map((n) => (
                        <div
                          key={`${n.external_id}-${n.relationship_type}`}
                          {...stylex.props(hostsStyles.listItemRow)}
                        >
                          <span {...stylex.props(hostsStyles.monoCell)}>{n.name}</span>
                          <Badge tone="neutral">
                            {n.relationship_type} ({Math.round(n.confidence * 100)}%)
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>

              <TagEditorBar
                tags={Object.entries(host.tags ?? {}).map(([k, v]) => `${k}=${v}`)}
                onChange={({ tags: nextTags }) => {
                  setEditTagsText(nextTags.join(', '));
                }}
              />

              <ActivityFeedPanel
                resourceType="host"
                resourceId={host.host_id ?? hostId ?? ''}
                token={token}
              />

              <div {...stylex.props(hostsStyles.overviewGrid)}>
                <Card>
                  <h3 {...stylex.props(hostsStyles.title)}>Recent Logs</h3>
                  {detail.recent_logs.length === 0 ? (
                    <p style={{ fontSize: '13px', opacity: 0.75 }}>No recent logs for this host.</p>
                  ) : (
                    <div {...stylex.props(hostsStyles.listStack)}>
                      {detail.recent_logs.slice(0, 5).map((l, idx) => (
                        <div key={`${l.timestamp}-${idx}`} {...stylex.props(hostsStyles.listItemRow)}>
                          <div {...stylex.props(hostsStyles.monoCell)}>
                            [{l.severity}] {l.service}: {l.message}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card>
                  <h3 {...stylex.props(hostsStyles.title)}>Recent Changes</h3>
                  {detail.recent_changes.length === 0 ? (
                    <p style={{ fontSize: '13px', opacity: 0.75 }}>No recent audit changes.</p>
                  ) : (
                    <div {...stylex.props(hostsStyles.listStack)}>
                      {detail.recent_changes.slice(0, 5).map((c) => (
                        <div key={c.id} {...stylex.props(hostsStyles.listItemRow)}>
                          <span {...stylex.props(hostsStyles.monoCell)}>{c.action}</span>
                          <span style={{ fontSize: '12px', opacity: 0.75 }}>
                            {formatDateTime(c.created_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            </div>
          ) : null}

          {activeTab === 'metrics' ? (
            <Card>
              <div {...stylex.props(hostsStyles.toolbar)}>
                <div>
                  <h3 {...stylex.props(hostsStyles.title)}>Host Metrics</h3>
                  <p style={{ fontSize: '13px', opacity: 0.8 }}>
                    Active series: {host.series_count} · Rate: {host.metrics_per_sec.toFixed(1)}/s
                  </p>
                </div>
                <Button variant="primary" onClick={() => drillTo('metrics')}>
                  Open in Metrics Explorer
                </Button>
              </div>
            </Card>
          ) : null}

          {activeTab === 'logs' ? (
            <Card>
              <div {...stylex.props(hostsStyles.toolbar)}>
                <h3 {...stylex.props(hostsStyles.title)}>Recent Logs ({detail.recent_logs.length})</h3>
                <Button variant="primary" onClick={() => drillTo('logs')}>
                  Open in Logs
                </Button>
              </div>
              {detail.recent_logs.length === 0 ? (
                <p style={{ fontSize: '13px', opacity: 0.75 }}>No log entries found for this host.</p>
              ) : (
                <div {...stylex.props(hostsStyles.listStack)}>
                  {detail.recent_logs.map((l, idx) => (
                    <div key={`${l.timestamp}-${idx}`} {...stylex.props(hostsStyles.listItemRow)}>
                      <div {...stylex.props(hostsStyles.monoCell)}>
                        {formatTime(l.timestamp)} [{l.severity}] {l.service}:{' '}
                        {l.message}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ) : null}

          {activeTab === 'processes' ? (
            <Card>
              <EmptyState
                icon="hosts"
                title="No process telemetry reported yet"
                description={`Enable process collection in the ${brandName} agent configuration (process_metrics = true) to inspect running processes and services on this host.`}
                primaryAction={
                  <Button variant="secondary" onClick={() => dispatch(openHelpDrawer('hosts'))}>
                    View agent configuration guide
                  </Button>
                }
              />
            </Card>
          ) : null}

          {activeTab === 'connections' ? (
            <div {...stylex.props(hostsStyles.stack)}>
              <Card>
                <h3 {...stylex.props(hostsStyles.title)}>Topology Neighbors</h3>
                {detail.topology_neighbors.length === 0 ? (
                  <p style={{ fontSize: '13px', opacity: 0.75 }}>
                    No topology neighbors recorded for this host.
                  </p>
                ) : (
                  <div {...stylex.props(hostsStyles.listStack)}>
                    {detail.topology_neighbors.map((n) => (
                      <div
                        key={`${n.external_id}-${n.relationship_type}`}
                        {...stylex.props(hostsStyles.listItemRow)}
                      >
                        <span {...stylex.props(hostsStyles.monoCell)}>
                          {n.name} ({n.entity_type})
                        </span>
                        <Badge tone="neutral">{n.relationship_type}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card>
                <h3 {...stylex.props(hostsStyles.title)}>{t('servers.agent.agentPanelTitle')}</h3>
                {agentStatusMsg ? <StatusPill tone="ok" label={agentStatusMsg} icon="check" /> : null}
                {detail.agent_info ? (
                  <div {...stylex.props(hostsStyles.metaGrid)}>
                    <div {...stylex.props(hostsStyles.metaCard)}>
                      <span {...stylex.props(hostsStyles.metaLabel)}>Current Version</span>
                      <span {...stylex.props(hostsStyles.metaValue)}>
                        {detail.agent_info.agent_version ?? host.agent_version ?? 'n/a'}
                      </span>
                    </div>
                    <div {...stylex.props(hostsStyles.metaCard)}>
                      <span {...stylex.props(hostsStyles.metaLabel)}>Update Status</span>
                      <span {...stylex.props(hostsStyles.metaValue)}>
                        {detail.agent_info.update_status}
                      </span>
                    </div>
                    <div {...stylex.props(hostsStyles.metaCard)}>
                      <span {...stylex.props(hostsStyles.metaLabel)}>Config State</span>
                      <span {...stylex.props(hostsStyles.metaValue)}>
                        {detail.agent_info.config_state}
                      </span>
                    </div>
                    <div {...stylex.props(hostsStyles.metaCard)}>
                      <label htmlFor="agent-rollout-ring" {...stylex.props(hostsStyles.metaLabel)}>
                        Rollout Ring
                      </label>
                      <Select
                        id="agent-rollout-ring"
                        aria-label="Rollout Ring"
                        value={detail.agent_info.rollout_ring ?? 'stable'}
                        disabled={!isAdmin || updatingRing}
                        onChange={(e) => void handleChangeRolloutRing(e.target.value as RolloutRing)}
                      >
                        <option value="canary">canary</option>
                        <option value="stable">stable</option>
                        <option value="pinned">pinned</option>
                      </Select>
                    </div>
                    <div {...stylex.props(hostsStyles.metaCard)}>
                      <span {...stylex.props(hostsStyles.metaLabel)}>Target Version</span>
                      <div {...stylex.props(hostsStyles.actions)}>
                        <Input
                          value={targetVersion}
                          onChange={(e) => setTargetVersion(e.target.value)}
                          aria-label="Target agent version"
                        />
                        <Button
                          variant="primary"
                          disabled={!isAdmin || updatingAgent}
                          title={!isAdmin ? t('servers.agent.adminRequired') : undefined}
                          onClick={() => void handleRequestAgentUpdate()}
                        >
                          {t('servers.agent.updateAgent')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p style={{ fontSize: '13px', opacity: 0.75 }}>
                    No enrolled agent record bound to this host.
                  </p>
                )}
              </Card>
            </div>
          ) : null}

          {activeTab === 'properties' ? (
            <Card>
              <div {...stylex.props(hostsStyles.modalForm)}>
                <h3 {...stylex.props(hostsStyles.title)}>Properties &amp; Tags</h3>
                {metaStatus ? <StatusPill tone="ok" label={metaStatus} icon="check" /> : null}
                <div {...stylex.props(hostsStyles.metaGrid)}>
                  <div {...stylex.props(hostsStyles.formField)}>
                    <label htmlFor="prop-host-type" {...stylex.props(hostsStyles.fieldLabel)}>
                      {t('servers.columns.type')}
                    </label>
                    <Select
                      id="prop-host-type"
                      value={editHostType}
                      disabled={isViewer}
                      onChange={(e) => setEditHostType(e.target.value as HostType)}
                    >
                      <option value="server">Server</option>
                      <option value="network_device">Network device</option>
                      <option value="database">Database</option>
                      <option value="container_host">Container host</option>
                    </Select>
                  </div>
                  <div {...stylex.props(hostsStyles.formField)}>
                    <label htmlFor="prop-group" {...stylex.props(hostsStyles.fieldLabel)}>
                      Group
                    </label>
                    <Input
                      id="prop-group"
                      value={editGroup}
                      disabled={isViewer}
                      onChange={(e) => setEditGroup(e.target.value)}
                    />
                  </div>
                  <div {...stylex.props(hostsStyles.formField)}>
                    <label htmlFor="prop-owner" {...stylex.props(hostsStyles.fieldLabel)}>
                      {t('servers.columns.owner')}
                    </label>
                    <Input
                      id="prop-owner"
                      value={editOwner}
                      disabled={isViewer}
                      onChange={(e) => setEditOwner(e.target.value)}
                    />
                  </div>
                  <div {...stylex.props(hostsStyles.formField)}>
                    <label htmlFor="prop-tags" {...stylex.props(hostsStyles.fieldLabel)}>
                      Tags (comma-separated key=value)
                    </label>
                    <Input
                      id="prop-tags"
                      value={editTagsText}
                      disabled={isViewer}
                      onChange={(e) => setEditTagsText(e.target.value)}
                      placeholder="env=prod, site=us-east-1"
                    />
                  </div>
                </div>
                <div>
                  <Button
                    variant="primary"
                    disabled={isViewer || savingMeta}
                    title={isViewer ? 'Operator or Admin role required' : undefined}
                    onClick={() => void handleSaveProperties()}
                  >
                    {savingMeta ? 'Saving...' : 'Save properties'}
                  </Button>
                </div>
              </div>
            </Card>
          ) : null}

          {activeTab === 'history' ? (
            <Card>
              <h3 {...stylex.props(hostsStyles.title)}>Audit &amp; Change History</h3>
              {detail.recent_changes.length === 0 ? (
                <p style={{ fontSize: '13px', opacity: 0.75 }}>No audit history recorded for this host.</p>
              ) : (
                <div {...stylex.props(hostsStyles.listStack)}>
                  {detail.recent_changes.map((c) => (
                    <div key={c.id} {...stylex.props(hostsStyles.listItemRow)}>
                      <div>
                        <div {...stylex.props(hostsStyles.monoCell)}>{c.action}</div>
                        <div style={{ fontSize: '12px', opacity: 0.75 }}>
                          Actor: {c.actor_id ?? 'system'}
                        </div>
                      </div>
                      <span style={{ fontSize: '12px', opacity: 0.75 }}>
                        {formatDateTime(c.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ) : null}

          <MaintenanceWindowModal
            open={mwOpen}
            onClose={() => setMwOpen(false)}
            targetType="host"
            targetValue={host.host_id}
            targetLabel={host.hostname ?? host.host_id}
            token={token}
            dataMode={dataMode}
            userRole={userRole}
            onSaved={() => void loadDetail()}
          />
        </>
      ) : null}
    </div>
  );
}
