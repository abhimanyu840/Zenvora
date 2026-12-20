import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useSearchParams } from 'react-router';
import {
  ActivityFeedPanel,
  Badge,
  Button,
  Card,
  CardListSkeleton,
  Drawer,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  KpiSparkCard,
  PageHeader,
  Select,
  StatusPill,
  TagEditorBar,
  TechnicalDetails,
  ToastRegion,
  formatRelativeTime,
  type StatusPillTone,
  type ToastItem,
} from '@zenvora/design-system';
import { findCatalogMetric } from '@zenvora/mfe-metrics';
import {
  openHelpDrawer,
  serializeApiError,
  setDataMode,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type SerializedApiError,
} from '@zenvora/shell';
import {
  acknowledgeFiringIncident,
  cancelSilence,
  createAlertRule,
  createChannel,
  createSilence,
  deleteAlertRule,
  deleteChannel,
  fetchAlertRules,
  fetchChannels,
  fetchFiringAlerts,
  fetchSilences,
  isSafeRunbookUrl,
  previewAlertRule,
  testChannel,
  toggleAlertRule,
  updateAlertRule,
  type AlertRule,
  type AlertRuleState,
  type AlertSeverity,
  type AlertSilence,
  type CreateAlertRuleInput,
  type CreateChannelInput,
  type CreateSilenceInput,
  type FiringAlert,
  type NotificationChannel,
  type RulePreviewInput,
  type RulePreviewResponse,
} from './alertsApi';
import {
  addChannel,
  addRule,
  addSilence,
  removeChannel,
  removeRule,
  removeSilence,
  setChannels,
  setChannelsError,
  setFiringAlerts,
  setFiringError,
  setRules,
  setRulesError,
  setRulesLoading,
  setSilences,
  setSilencesError,
  updateChannel,
  updateFiringAlert,
  updateRule,
} from './alertsSlice';
import { alertsStyles } from './alerts.stylex';
import { FiringAlertsPanel } from './FiringAlertsPanel';
import { GuidedRuleBuilder } from './GuidedRuleBuilder';
import { NotificationChannelsPanel } from './NotificationChannelsPanel';
import { buildDemoPreview, RuleBacktestChart } from './RuleBacktestChart';
import { formatRuleCondition, formatScopeLabel } from './ruleTemplates';
import { SilencesPanel, type SilencePrefill } from './SilencesPanel';

type ActiveTab = 'rules' | 'firing' | 'channels' | 'silences';
type StatusFilter = 'all' | AlertRuleState;
type SeverityFilter = 'all' | AlertSeverity;

const DEMO_RULES: AlertRule[] = [
  {
    id: 'demo-rule-1',
    name: 'Core Fleet CPU Saturation',
    metric_name: 'system.cpu.utilization',
    aggregation: 'avg',
    operator: '>',
    threshold: 85,
    window_seconds: 300,
    severity: 'critical',
    enabled: true,
    target_type: 'all',
    channel_ids: ['demo-ch-slack'],
    description: 'Sustained high CPU across production hosts.',
    runbook_url: 'https://runbooks.internal/alerts/cpu-saturation',
    owner: 'sre-platform',
    state: 'firing',
    last_triggered_at: '2026-12-06T11:52:00Z',
  },
  {
    id: 'demo-rule-2',
    name: 'Kafka Consumer Lag Spike',
    metric_name: 'kafka.consumer.lag',
    aggregation: 'max',
    operator: '>',
    threshold: 10000,
    window_seconds: 180,
    severity: 'warning',
    enabled: true,
    target_type: 'group',
    target_value: 'streaming-brokers',
    channel_ids: ['demo-ch-slack'],
    description: 'Consumer group lag exceeding safe backlog threshold.',
    owner: 'data-infra',
    state: 'ok',
    last_triggered_at: '2026-12-05T18:10:00Z',
  },
  {
    id: 'demo-rule-3',
    name: 'Database Disk Usage',
    metric_name: 'system.filesystem.utilization',
    aggregation: 'max',
    operator: '>=',
    threshold: 80,
    window_seconds: 600,
    severity: 'info',
    enabled: false,
    target_type: 'tag',
    target_value: 'role:postgres',
    owner: 'db-ops',
    state: 'muted',
  },
  {
    id: 'demo-rule-4',
    name: 'Payment Gateway Latency Probe',
    metric_name: 'http.server.custom.latency_p99',
    aggregation: 'avg',
    operator: '>',
    threshold: 500,
    window_seconds: 300,
    severity: 'warning',
    enabled: true,
    target_type: 'host',
    target_value: 'pay-gw-01',
    owner: 'payments-team',
    state: 'error',
    last_eval_error: 'Metric not found',
  },
];

const DEMO_CHANNELS: NotificationChannel[] = [
  {
    id: 'demo-ch-slack',
    name: 'SRE On-Call Slack',
    channel_type: 'slack',
    url: 'https://hooks.slack.com/services/T000/B000/DEMO',
    secret_ref: 'vault://secret/alerts/slack-oncall',
    enabled: true,
    last_test_status: 'ok',
    last_tested_at: '2026-12-06T10:15:00Z',
  },
  {
    id: 'demo-ch-pd',
    name: 'PagerDuty Critical Escalations',
    channel_type: 'pagerduty',
    url: '',
    secret_ref: 'vault://secret/alerts/pagerduty-routing-key',
    enabled: true,
    last_test_status: 'ok',
    last_tested_at: '2026-12-05T14:30:00Z',
  },
];

const DEMO_FIRING_ALERTS: FiringAlert[] = [
  {
    id: 'demo-firing-1',
    incident_id: 'inc-demo-101',
    rule_id: 'demo-rule-1',
    rule_name: 'Core Fleet CPU Saturation',
    title: 'Core Fleet CPU Saturation on prod-app-01',
    host_id: 'prod-app-01',
    impact_count: 3,
    severity: 'critical',
    status: 'open',
    since: '2026-12-06T11:52:00Z',
    summary: 'CPU utilization averaged 93.4% across 3 hosts in prod-app cluster.',
  },
];

const DEMO_SILENCES: AlertSilence[] = [
  {
    id: 'demo-silence-1',
    target_type: 'tag',
    target_value: 'role:postgres',
    reason: 'Planned minor Postgres maintenance window',
    starts_at: '2026-12-06T20:00:00Z',
    ends_at: '2099-12-31T23:59:59Z',
    created_by: 'db-ops',
  },
];

function errorToText(err: SerializedApiError | string | null | undefined): string | null {
  if (!err) return null;
  return typeof err === 'string' ? err : err.message;
}

function severityToTone(sev: AlertRule['severity']): StatusPillTone {
  if (sev === 'critical') return 'crit';
  if (sev === 'warning') return 'warn';
  return 'info';
}

function resolveRuleState(rule: AlertRule): AlertRuleState {
  if (rule.last_eval_error || rule.state === 'error') {
    return 'error';
  }
  if (!rule.enabled || rule.state === 'muted') {
    return 'muted';
  }
  if (rule.state === 'firing') {
    return 'firing';
  }
  return 'ok';
}

function stateToPill(state: AlertRuleState): { tone: StatusPillTone; label: string; pulse?: boolean } {
  switch (state) {
    case 'firing':
      return { tone: 'crit', label: 'Firing', pulse: true };
    case 'muted':
      return { tone: 'neutral', label: 'Muted' };
    case 'error':
      return { tone: 'crit', label: 'Error' };
    case 'ok':
    default:
      return { tone: 'ok', label: 'OK' };
  }
}

function getEvalErrorGuidance(errorMessage?: string | null): string {
  const normalized = (errorMessage ?? '').toLowerCase();
  if (normalized.includes('not found') || normalized.includes('no data')) {
    return 'Fix guidance: Verify the metric name in Metrics Explorer or confirm host agents are actively reporting.';
  }
  if (normalized.includes('timeout') || normalized.includes('timed out')) {
    return 'Fix guidance: Narrow the target scope (host, group, or tag) or shorten the evaluation window.';
  }
  return 'Fix guidance: Verify metric name, target scope, and ClickHouse/agent connectivity, then test with 7-day Preview.';
}

export function AlertRuleBuilderView() {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const [searchParams, setSearchParams] = useSearchParams();

  const token = useAppSelector((s) => s.auth.token);
  const role = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const alertsState = useAppSelector((s) => s.alerts);

  const rules = alertsState?.rules ?? [];
  const channels = alertsState?.channels ?? [];
  const firing = alertsState?.firing ?? [];
  const silences = alertsState?.silences ?? [];
  const loading = alertsState?.loading ?? true;
  const error = alertsState?.error ?? null;
  const channelsError = errorToText(alertsState?.channelsError);
  const firingError = errorToText(alertsState?.firingError);
  const silencesError = errorToText(alertsState?.silencesError);
  const lastFetchedAt = alertsState?.lastFetchedAt ?? null;

  const canManageChannels = role === 'admin';

  const deepLinkMetric = searchParams.get('metric')?.trim() ?? '';
  const deepLinkThresholdRaw = searchParams.get('threshold');
  const deepLinkThreshold =
    deepLinkThresholdRaw !== null &&
    deepLinkThresholdRaw.trim() !== '' &&
    Number.isFinite(Number(deepLinkThresholdRaw))
      ? Number(deepLinkThresholdRaw)
      : undefined;

  const [activeTab, setActiveTab] = useState<ActiveTab>('rules');
  const [builderMode, setBuilderMode] = useState<'create' | 'edit' | 'duplicate' | null>(
    deepLinkMetric ? 'create' : null,
  );
  const [editingRule, setEditingRule] = useState<AlertRule | null>(null);
  const [savingRule, setSavingRule] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');

  const [builderPreview, setBuilderPreview] = useState<RulePreviewResponse | null>(null);
  const [builderPreviewLoading, setBuilderPreviewLoading] = useState(false);

  const [drawerRule, setDrawerRule] = useState<AlertRule | null>(null);
  const [drawerPreview, setDrawerPreview] = useState<RulePreviewResponse | null>(null);
  const [drawerPreviewLoading, setDrawerPreviewLoading] = useState(false);

  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [deletingChannelId, setDeletingChannelId] = useState<string | null>(null);
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);
  const [cancellingSilenceId, setCancellingSilenceId] = useState<string | null>(null);
  const [silencePrefill, setSilencePrefill] = useState<SilencePrefill | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const pushToast = useCallback((title: string, tone: ToastItem['tone'] = 'ok') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-2), { id, title, tone }]);
  }, []);

  useEffect(() => {
    if (deepLinkMetric) {
      setActiveTab('rules');
      setBuilderMode('create');
      setEditingRule(null);
    }
  }, [deepLinkMetric]);

  const loadWorkspace = useCallback(async () => {
    if (dataMode === 'demo') {
      epochRef.current += 1;
      dispatch(setRules(DEMO_RULES));
      dispatch(setChannels(DEMO_CHANNELS));
      dispatch(setFiringAlerts(DEMO_FIRING_ALERTS));
      dispatch(setSilences(DEMO_SILENCES));
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    epochRef.current += 1;
    const currentEpoch = epochRef.current;

    dispatch(setRulesLoading(true));

    const [rulesRes, channelsRes, firingRes, silencesRes] = await Promise.allSettled([
      fetchAlertRules(token, controller.signal),
      fetchChannels(token, controller.signal),
      fetchFiringAlerts(token, controller.signal),
      fetchSilences(token, controller.signal),
    ]);

    if (controller.signal.aborted || currentEpoch !== epochRef.current) {
      return;
    }

    if (rulesRes.status === 'fulfilled') {
      dispatch(setRules(rulesRes.value));
    } else {
      dispatch(setRulesError(serializeApiError(rulesRes.reason)));
    }

    if (channelsRes.status === 'fulfilled') {
      dispatch(setChannels(channelsRes.value));
    } else {
      dispatch(setChannelsError(serializeApiError(channelsRes.reason)));
    }

    if (firingRes.status === 'fulfilled') {
      dispatch(setFiringAlerts(firingRes.value));
    } else {
      dispatch(setFiringError(serializeApiError(firingRes.reason)));
    }

    if (silencesRes.status === 'fulfilled') {
      dispatch(setSilences(silencesRes.value));
    } else {
      dispatch(setSilencesError(serializeApiError(silencesRes.reason)));
    }
  }, [dataMode, dispatch, token]);

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode !== 'demo' && prevMode === 'demo') {
      dispatch(setRules([]));
      dispatch(setChannels([]));
      dispatch(setFiringAlerts([]));
      dispatch(setSilences([]));
    }

    void loadWorkspace();
    return () => {
      abortRef.current?.abort();
    };
  }, [dataMode, activeTenantId, dispatch, loadWorkspace]);

  const activeSilences = useMemo(() => {
    const nowMs = Date.now();
    return silences.filter((s) => !s.cancelled_at && new Date(s.ends_at).getTime() > nowMs);
  }, [silences]);

  const kpis = useMemo(() => {
    const activeFiring = firing.filter((a) => a.status !== 'resolved').length;
    const firingRulesCount = rules.filter((r) => resolveRuleState(r) === 'firing').length;
    const firingNow = activeFiring > 0 ? activeFiring : firingRulesCount;
    const rulesEnabled = rules.filter((r) => r.enabled).length;
    const mutedRules = rules.filter((r) => resolveRuleState(r) === 'muted').length;
    const mutedTotal = mutedRules + activeSilences.length;

    return {
      firingNow,
      rulesEnabled,
      mutedTotal,
      mutedRules,
    };
  }, [activeSilences.length, firing, rules]);

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rules.filter((rule) => {
      const state = resolveRuleState(rule);
      if (statusFilter !== 'all' && state !== statusFilter) {
        return false;
      }
      if (severityFilter !== 'all' && rule.severity !== severityFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        rule.name.toLowerCase().includes(q) ||
        rule.metric_name.toLowerCase().includes(q) ||
        (rule.description ?? '').toLowerCase().includes(q) ||
        (rule.owner ?? '').toLowerCase().includes(q)
      );
    });
  }, [rules, searchQuery, severityFilter, statusFilter]);

  const clearDeepLinkParams = () => {
    if (searchParams.has('metric') || searchParams.has('threshold')) {
      const next = new URLSearchParams(searchParams);
      next.delete('metric');
      next.delete('threshold');
      setSearchParams(next, { replace: true });
    }
  };

  const handleBuilderPreview = async (input: RulePreviewInput) => {
    setBuilderPreviewLoading(true);
    try {
      if (dataMode === 'demo') {
        setBuilderPreview(buildDemoPreview(input.threshold, input.operator));
        return;
      }
      const res = await previewAlertRule(input, token);
      setBuilderPreview(res);
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    } finally {
      setBuilderPreviewLoading(false);
    }
  };

  const handleBuilderSubmit = async (input: CreateAlertRuleInput) => {
    setSavingRule(true);
    try {
      if (builderMode === 'edit' && editingRule) {
        if (dataMode === 'demo') {
          const updated: AlertRule = { ...editingRule, ...input };
          dispatch(updateRule(updated));
          pushToast(`Updated rule "${updated.name}"`, 'ok');
        } else {
          const updated = await updateAlertRule(editingRule.id, input, token);
          dispatch(updateRule(updated));
          pushToast(`Updated rule "${updated.name}"`, 'ok');
        }
      } else if (dataMode === 'demo') {
        const created: AlertRule = {
          ...input,
          enabled: input.enabled ?? true,
          id: `demo-rule-${Date.now()}`,
          state: 'ok',
        };
        dispatch(addRule(created));
        pushToast(`Created rule "${created.name}"`, 'ok');
      } else {
        const created = await createAlertRule(input, token);
        dispatch(addRule(created));
        pushToast(`Created rule "${created.name}"`, 'ok');
      }
      setBuilderMode(null);
      setEditingRule(null);
      setBuilderPreview(null);
      clearDeepLinkParams();
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    } finally {
      setSavingRule(false);
    }
  };

  const handleOpenPreviewDrawer = async (rule: AlertRule) => {
    setDrawerRule(rule);
    setDrawerPreview(null);
    setDrawerPreviewLoading(true);
    try {
      if (dataMode === 'demo') {
        setDrawerPreview(buildDemoPreview(rule.threshold, rule.operator));
        return;
      }
      const res = await previewAlertRule(
        {
          metric_name: rule.metric_name,
          aggregation: rule.aggregation,
          operator: rule.operator,
          threshold: rule.threshold,
          window_seconds: rule.window_seconds,
          target_type: rule.target_type,
          target_value: rule.target_value,
        },
        token,
      );
      setDrawerPreview(res);
    } catch (err) {
      pushToast(serializeApiError(err).message, 'warn');
    } finally {
      setDrawerPreviewLoading(false);
    }
  };

  const handleToggle = async (rule: AlertRule) => {
    if (dataMode === 'demo') {
      const nextEnabled = !rule.enabled;
      dispatch(
        updateRule({
          ...rule,
          enabled: nextEnabled,
          state: nextEnabled ? 'ok' : 'muted',
        }),
      );
      pushToast(`${rule.name} ${rule.enabled ? 'disabled' : 'enabled'}`, 'info');
      return;
    }
    try {
      const updated = await toggleAlertRule(rule.id, !rule.enabled, token);
      dispatch(updateRule(updated));
      pushToast(`${updated.name} ${updated.enabled ? 'enabled' : 'disabled'}`, 'info');
    } catch (err) {
      dispatch(setRulesError(serializeApiError(err)));
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (dataMode === 'demo') {
      dispatch(removeRule(id));
      pushToast('Alert rule deleted', 'warn');
      return;
    }
    try {
      await deleteAlertRule(id, token);
      dispatch(removeRule(id));
      pushToast('Alert rule deleted', 'warn');
    } catch (err) {
      dispatch(setRulesError(serializeApiError(err)));
    }
  };

  const handleCreateChannel = async (input: CreateChannelInput) => {
    if (dataMode === 'demo') {
      const created: NotificationChannel = {
        id: `demo-ch-${Date.now()}`,
        name: input.name,
        channel_type: input.channel_type,
        url: input.url ?? '',
        secret_ref: input.secret_ref,
        config: input.config,
        enabled: input.enabled ?? true,
      };
      dispatch(addChannel(created));
      pushToast(`Created channel "${created.name}"`, 'ok');
      return;
    }
    try {
      const created = await createChannel(input, token);
      dispatch(addChannel(created));
      pushToast(`Created channel "${created.name}"`, 'ok');
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    }
  };

  const handleTestChannel = async (id: string) => {
    setTestingChannelId(id);
    try {
      if (dataMode === 'demo') {
        const existing = channels.find((c) => c.id === id);
        if (existing) {
          dispatch(
            updateChannel({
              ...existing,
              last_test_status: 'ok',
              last_tested_at: new Date().toISOString(),
              last_test_error: null,
            }),
          );
        }
        pushToast('Test notification delivered', 'ok');
        return;
      }
      const res = await testChannel(id, token);
      const existing = channels.find((c) => c.id === id);
      if (existing) {
        dispatch(
          updateChannel({
            ...existing,
            last_test_status: res.ok ? 'ok' : 'error',
            last_tested_at: new Date().toISOString(),
            last_test_error: res.ok ? null : res.error ?? 'Delivery failed',
          }),
        );
      }
      pushToast(res.ok ? 'Test notification delivered' : res.error ?? 'Test failed', res.ok ? 'ok' : 'crit');
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    } finally {
      setTestingChannelId(null);
    }
  };

  const handleDeleteChannel = async (id: string) => {
    setDeletingChannelId(id);
    try {
      if (dataMode === 'demo') {
        dispatch(removeChannel(id));
        pushToast('Notification channel deleted', 'warn');
        return;
      }
      await deleteChannel(id, token);
      dispatch(removeChannel(id));
      pushToast('Notification channel deleted', 'warn');
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    } finally {
      setDeletingChannelId(null);
    }
  };

  const handleAcknowledgeFiring = async (alert: FiringAlert) => {
    setAcknowledgingId(alert.id);
    try {
      if (dataMode !== 'demo' && alert.incident_id) {
        await acknowledgeFiringIncident(alert.incident_id, token);
      }
      dispatch(updateFiringAlert({ ...alert, status: 'acknowledged' }));
      pushToast(`Acknowledged "${alert.rule_name}"`, 'ok');
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    } finally {
      setAcknowledgingId(null);
    }
  };

  const handleMuteFiring = (alert: FiringAlert) => {
    setSilencePrefill({
      target_type: alert.host_id ? 'host' : 'rule',
      rule_id: alert.rule_id,
      target_value: alert.host_id ?? '',
      reason: `Muting firing alert: ${alert.rule_name}`,
      key: Date.now(),
    });
    setActiveTab('silences');
  };

  const handleCreateSilence = async (input: CreateSilenceInput) => {
    if (dataMode === 'demo') {
      const created: AlertSilence = {
        id: `demo-silence-${Date.now()}`,
        rule_id: input.rule_id,
        target_type: input.target_type,
        target_value: input.target_value ?? '',
        reason: input.reason,
        starts_at: input.starts_at ?? new Date().toISOString(),
        ends_at: input.ends_at,
        created_by: 'current-user',
      };
      dispatch(addSilence(created));
      pushToast('Silence created', 'ok');
      return;
    }
    try {
      const created = await createSilence(input, token);
      dispatch(addSilence(created));
      pushToast('Silence created', 'ok');
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    }
  };

  const handleCancelSilence = async (id: string) => {
    setCancellingSilenceId(id);
    try {
      if (dataMode !== 'demo') {
        await cancelSilence(id, token);
      }
      dispatch(removeSilence(id));
      pushToast('Silence cancelled', 'warn');
    } catch (err) {
      pushToast(serializeApiError(err).message, 'crit');
    } finally {
      setCancellingSilenceId(null);
    }
  };

  const showBuilder = builderMode !== null || (!loading && rules.length === 0);
  const drawerCatalogEntry = drawerRule ? findCatalogMetric(drawerRule.metric_name) : undefined;

  return (
    <div {...stylex.props(alertsStyles.stack)}>
      <PageHeader
        title={t('nav.alertRules')}
        description={t('pages.alertRules.description')}
        secondaryControls={<FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />}
        helpTo="/help/glossary"
        onInContextHelpClick={() => dispatch(openHelpDrawer('alerts'))}
      />

      <div {...stylex.props(alertsStyles.kpiStrip)}>
        <KpiSparkCard
          label={t('alertRules.kpis.firingNow')}
          value={kpis.firingNow}
          delta={kpis.firingNow > 0 ? 'Active alerts' : 'All clear'}
          deltaTone={kpis.firingNow > 0 ? 'crit' : 'ok'}
          icon="alerts"
        />
        <KpiSparkCard
          label={t('alertRules.kpis.rulesEnabled')}
          value={kpis.rulesEnabled}
          delta={`${rules.length} total`}
          deltaTone="ok"
        />
        <KpiSparkCard
          label={t('alertRules.kpis.muted')}
          value={kpis.mutedTotal}
          delta={`${kpis.mutedRules} disabled · ${activeSilences.length} silenced`}
          deltaTone="neutral"
        />
      </div>

      <div role="tablist" aria-label="Alert Rules sections" {...stylex.props(alertsStyles.tabBar)}>
        <button
          type="button"
          role="tab"
          id="tab-rules"
          aria-selected={activeTab === 'rules'}
          aria-controls="panel-rules"
          onClick={() => setActiveTab('rules')}
          {...stylex.props(
            alertsStyles.tabButton,
            activeTab === 'rules' && alertsStyles.tabButtonActive,
          )}
        >
          <span>{t('alertRules.tabs.rules')}</span>
          <Badge tone="neutral">{rules.length}</Badge>
        </button>

        <button
          type="button"
          role="tab"
          id="tab-firing"
          aria-selected={activeTab === 'firing'}
          aria-controls="panel-firing"
          onClick={() => setActiveTab('firing')}
          {...stylex.props(
            alertsStyles.tabButton,
            activeTab === 'firing' && alertsStyles.tabButtonActive,
          )}
        >
          <span>{t('alertRules.tabs.firing')}</span>
          <Badge tone={kpis.firingNow > 0 ? 'crit' : 'neutral'}>{kpis.firingNow}</Badge>
        </button>

        <button
          type="button"
          role="tab"
          id="tab-channels"
          aria-selected={activeTab === 'channels'}
          aria-controls="panel-channels"
          onClick={() => setActiveTab('channels')}
          {...stylex.props(
            alertsStyles.tabButton,
            activeTab === 'channels' && alertsStyles.tabButtonActive,
          )}
        >
          <span>{t('alertRules.tabs.channels')}</span>
          <Badge tone="neutral">{channels.length}</Badge>
        </button>

        <button
          type="button"
          role="tab"
          id="tab-silences"
          aria-selected={activeTab === 'silences'}
          aria-controls="panel-silences"
          onClick={() => setActiveTab('silences')}
          {...stylex.props(
            alertsStyles.tabButton,
            activeTab === 'silences' && alertsStyles.tabButtonActive,
          )}
        >
          <span>{t('alertRules.tabs.silences')}</span>
          <Badge tone={activeSilences.length > 0 ? 'warn' : 'neutral'}>{activeSilences.length}</Badge>
        </button>
      </div>

      {activeTab === 'rules' ? (
        <div
          id="panel-rules"
          role="tabpanel"
          aria-labelledby="tab-rules"
          {...stylex.props(alertsStyles.stack)}
        >
          <div {...stylex.props(alertsStyles.titleRow)}>
            <h2 {...stylex.props(alertsStyles.title)}>{t('alertRules.tabs.rules')}</h2>
            <div {...stylex.props(alertsStyles.actions)}>
              {builderMode === null && rules.length > 0 ? (
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setEditingRule(null);
                    setBuilderPreview(null);
                    setBuilderMode('create');
                  }}
                >
                  Create alert rule
                </Button>
              ) : null}
            </div>
          </div>

          {showBuilder ? (
            <GuidedRuleBuilder
              channels={channels}
              initialRule={editingRule}
              mode={builderMode ?? 'create'}
              initialMetric={deepLinkMetric || undefined}
              initialThreshold={deepLinkThreshold}
              saving={savingRule}
              preview={builderPreview}
              previewLoading={builderPreviewLoading}
              onPreview={handleBuilderPreview}
              onSubmit={handleBuilderSubmit}
              onCancel={
                rules.length > 0
                  ? () => {
                      setBuilderMode(null);
                      setEditingRule(null);
                      setBuilderPreview(null);
                      clearDeepLinkParams();
                    }
                  : undefined
              }
            />
          ) : null}

          {error ? (
            <ErrorPanel
              error={error}
              onRetry={() => void loadWorkspace()}
              context="Alert Rules"
            />
          ) : null}

          {rules.length > 0 ? (
            <Card>
              <div {...stylex.props(alertsStyles.filterBar)}>
                <label {...stylex.props(alertsStyles.label)}>
                  <span>Search rules</span>
                  <Input
                    aria-label="Search alert rules"
                    placeholder="Filter by name, metric, or owner..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </label>
                <label {...stylex.props(alertsStyles.label)}>
                  <span>Status</span>
                  <Select
                    aria-label="Filter by status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  >
                    <option value="all">All statuses</option>
                    <option value="ok">OK</option>
                    <option value="firing">Firing</option>
                    <option value="muted">Muted</option>
                    <option value="error">Error</option>
                  </Select>
                </label>
                <label {...stylex.props(alertsStyles.label)}>
                  <span>Severity</span>
                  <Select
                    aria-label="Filter by severity"
                    value={severityFilter}
                    onChange={(e) => setSeverityFilter(e.target.value as SeverityFilter)}
                  >
                    <option value="all">All severities</option>
                    <option value="critical">Critical</option>
                    <option value="warning">Warning</option>
                    <option value="info">Info</option>
                  </Select>
                </label>
              </div>
            </Card>
          ) : null}

          {loading ? (
            <CardListSkeleton cards={3} label="Loading alert rules" />
          ) : rules.length === 0 ? (
            <Card>
              <EmptyState
                icon="alerts"
                title={t('emptyStates.alerts.title')}
                description={t('emptyStates.alerts.description')}
                primaryAction={
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      setEditingRule(null);
                      setBuilderMode('create');
                    }}
                  >
                    Create rule from template
                  </Button>
                }
                secondaryAction={
                  <Button type="button" onClick={() => dispatch(openHelpDrawer('alerts'))}>
                    {t('emptyStates.alerts.secondaryAction')}
                  </Button>
                }
                sampleAction={
                  dataMode !== 'demo' ? (
                    <Button type="button" onClick={() => dispatch(setDataMode('demo'))}>
                      {t('emptyStates.alerts.sampleAction')}
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          ) : filteredRules.length === 0 ? (
            <Card>
              <EmptyState
                icon="alerts"
                title="No alert rules match your filters"
                description="Try clearing the search box or resetting status and severity filters."
                primaryAction={
                  <Button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setStatusFilter('all');
                      setSeverityFilter('all');
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            </Card>
          ) : (
            filteredRules.map((rule) => {
              const ruleState = resolveRuleState(rule);
              const pill = stateToPill(ruleState);
              const hasSafeRunbook = isSafeRunbookUrl(rule.runbook_url);
              const expr = `${rule.aggregation}(${rule.metric_name}[${rule.window_seconds}s]) ${rule.operator} ${rule.threshold}`;

              return (
                <Card key={rule.id}>
                  <div {...stylex.props(alertsStyles.ruleCard)}>
                    <div {...stylex.props(alertsStyles.ruleMain)}>
                      <div {...stylex.props(alertsStyles.ruleHeader)}>
                        <h3 {...stylex.props(alertsStyles.ruleTitle)}>{rule.name}</h3>
                        <StatusPill tone={severityToTone(rule.severity)} label={rule.severity} />
                        <StatusPill tone={pill.tone} label={pill.label} pulse={pill.pulse} />
                        <Badge tone="neutral">
                          {formatScopeLabel(rule.target_type, rule.target_value)}
                        </Badge>
                      </div>

                      <p {...stylex.props(alertsStyles.ruleCondition)}>
                        {formatRuleCondition(rule)}
                      </p>

                      {rule.description ? (
                        <p {...stylex.props(alertsStyles.ruleDescription)}>{rule.description}</p>
                      ) : null}

                      <div {...stylex.props(alertsStyles.ruleMetaRow)}>
                        <span>
                          Last triggered:{' '}
                          {rule.last_triggered_at
                            ? formatRelativeTime(rule.last_triggered_at)
                            : 'Never'}
                        </span>
                        <span>Owner: {rule.owner || 'Workspace'}</span>
                        {hasSafeRunbook && rule.runbook_url ? (
                          <a
                            href={rule.runbook_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            {...stylex.props(alertsStyles.runbookLink)}
                          >
                            Runbook
                          </a>
                        ) : null}
                      </div>

                      {ruleState === 'error' ? (
                        <div role="alert" {...stylex.props(alertsStyles.evalErrorCallout)}>
                          <strong>
                            Evaluation error: {rule.last_eval_error || 'Rule evaluation failed'}
                          </strong>
                          <span {...stylex.props(alertsStyles.evalErrorFix)}>
                            {getEvalErrorGuidance(rule.last_eval_error)}
                          </span>
                        </div>
                      ) : null}

                      <TechnicalDetails summary="Show PromQL / metric expression" hideSummary="Hide PromQL / metric expression">
                        <pre {...stylex.props(alertsStyles.codeBlock)}>{expr}</pre>
                      </TechnicalDetails>
                    </div>

                    <div {...stylex.props(alertsStyles.actions)}>
                      <Button type="button" onClick={() => void handleOpenPreviewDrawer(rule)}>
                        Preview
                      </Button>
                      <Button
                        type="button"
                        onClick={() => {
                          setEditingRule(rule);
                          setBuilderPreview(null);
                          setBuilderMode('duplicate');
                        }}
                      >
                        Duplicate
                      </Button>
                      <Button
                        type="button"
                        onClick={() => {
                          setEditingRule(rule);
                          setBuilderPreview(null);
                          setBuilderMode('edit');
                        }}
                      >
                        Edit
                      </Button>
                      <Button type="button" onClick={() => void handleToggle(rule)}>
                        {rule.enabled ? 'Disable' : 'Enable'}
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        onClick={() => void handleDeleteRule(rule.id)}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })
          )}
        </div>
      ) : null}

      {activeTab === 'firing' ? (
        <div id="panel-firing" role="tabpanel" aria-labelledby="tab-firing">
          <FiringAlertsPanel
            alerts={firing}
            error={firingError}
            acknowledgingId={acknowledgingId}
            onAcknowledge={handleAcknowledgeFiring}
            onMuteAlert={handleMuteFiring}
          />
        </div>
      ) : null}

      {activeTab === 'channels' ? (
        <div id="panel-channels" role="tabpanel" aria-labelledby="tab-channels">
          <NotificationChannelsPanel
            channels={channels}
            error={channelsError}
            canManageChannels={canManageChannels}
            testingChannelId={testingChannelId}
            deletingChannelId={deletingChannelId}
            onCreateChannel={handleCreateChannel}
            onTestChannel={handleTestChannel}
            onDeleteChannel={handleDeleteChannel}
          />
        </div>
      ) : null}

      {activeTab === 'silences' ? (
        <div id="panel-silences" role="tabpanel" aria-labelledby="tab-silences">
          <SilencesPanel
            silences={silences}
            rules={rules}
            error={silencesError}
            cancellingId={cancellingSilenceId}
            prefill={silencePrefill}
            onCreateSilence={handleCreateSilence}
            onCancelSilence={handleCancelSilence}
          />
        </div>
      ) : null}

      <div {...stylex.props(alertsStyles.deferredNote)}>
        <strong>Note:</strong> Escalation policies &amp; on-call schedules (U8-08) are deferred to a
        future release. Use Notification Channels for direct Slack, Teams, PagerDuty, ServiceNow,
        Jira, Email, and Webhook routing.
      </div>

      <Drawer
        open={Boolean(drawerRule)}
        onClose={() => {
          setDrawerRule(null);
          setDrawerPreview(null);
        }}
        title={drawerRule ? drawerRule.name : 'Rule Preview'}
        description="7-day backtest preview & compiled PromQL threshold condition"
        side="right"
      >
        {drawerRule ? (
          <div {...stylex.props(alertsStyles.drawerSection)}>
            <div {...stylex.props(alertsStyles.actions)}>
              <StatusPill tone={severityToTone(drawerRule.severity)} label={drawerRule.severity} />
              <StatusPill
                tone={stateToPill(resolveRuleState(drawerRule)).tone}
                label={stateToPill(resolveRuleState(drawerRule)).label}
                pulse={stateToPill(resolveRuleState(drawerRule)).pulse}
              />
              <Badge tone="neutral">
                {formatScopeLabel(drawerRule.target_type, drawerRule.target_value)}
              </Badge>
            </div>

            <p {...stylex.props(alertsStyles.ruleCondition)}>{formatRuleCondition(drawerRule)}</p>

            <div {...stylex.props(alertsStyles.backtestContainer)}>
              <RuleBacktestChart
                preview={drawerPreview}
                loading={drawerPreviewLoading}
                threshold={drawerRule.threshold}
                metricLabel={drawerCatalogEntry?.label ?? drawerRule.metric_name}
                unit={drawerCatalogEntry?.unit ?? ''}
              />
            </div>

            <pre {...stylex.props(alertsStyles.codeBlock)}>
              {`${drawerRule.aggregation}(${drawerRule.metric_name}[${drawerRule.window_seconds}s]) ${drawerRule.operator} ${drawerRule.threshold}`}
            </pre>

            <TagEditorBar
              tags={
                Array.isArray((drawerRule as unknown as { tags?: string[] }).tags)
                  ? ((drawerRule as unknown as { tags?: string[] }).tags ?? [])
                  : []
              }
              ownerTeam={(drawerRule as unknown as { owner_team?: string }).owner_team}
              onChange={() => {
                // Rule tags/team ownership updated via drawer
              }}
            />

            <ActivityFeedPanel
              resourceType="alert_rule"
              resourceId={drawerRule.id}
              token={token}
            />
          </div>
        ) : null}
      </Drawer>

      <ToastRegion
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((toast) => toast.id !== id))}
      />
    </div>
  );
}
