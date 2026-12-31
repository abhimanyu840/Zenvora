import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ReactReduxContext } from 'react-redux';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  EmptyState,
  StatusPill,
  type StatusPillTone,
} from '@zenvora/design-system';
import { apiFetch, useI18n } from '@zenvora/shell';
import type { DashboardTimeRange, DashboardVariables } from '../dashboardsApi';
import { dashboardsStyles } from '../dashboards.stylex';
import { isAllowedLinkHref } from '../SafeTextRenderer';

// ---------------------------------------------------------------------------
// Shared live state helpers (supports loading, empty, error, stale, populated)
// ---------------------------------------------------------------------------

export type PanelFetchState = 'loading' | 'empty' | 'error' | 'stale' | 'populated';

interface SafeShellState {
  token: string;
  dataMode: string;
}

const NOOP_SUBSCRIBE = () => () => {};

function useSafeShellAuth(tokenOverride?: string): SafeShellState {
  const reduxCtx = useContext(ReactReduxContext);
  const store = reduxCtx?.store;

  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : NOOP_SUBSCRIBE()),
    [store],
  );
  const getTokenSnapshot = useCallback((): string => {
    if (!store) return '';
    const state = store.getState() as { auth?: { token?: string } } | undefined;
    return state?.auth?.token ?? '';
  }, [store]);
  const getModeSnapshot = useCallback((): string => {
    if (!store) return 'live';
    const state = store.getState() as { uiShell?: { dataMode?: string } } | undefined;
    return state?.uiShell?.dataMode ?? 'live';
  }, [store]);

  const storeToken = useSyncExternalStore(subscribe, getTokenSnapshot, () => '');
  const storeMode = useSyncExternalStore(subscribe, getModeSnapshot, () => 'live');

  return {
    token: tokenOverride ?? storeToken,
    dataMode: storeMode,
  };
}

function severityTone(severity: string): StatusPillTone {
  const s = severity.toLowerCase();
  if (s === 'critical' || s === 'crit' || s === 'error' || s === 'fatal' || s === 'high') {
    return 'crit';
  }
  if (s === 'warning' || s === 'warn' || s === 'medium') {
    return 'warn';
  }
  if (s === 'info' || s === 'low') {
    return 'info';
  }
  return 'neutral';
}

function clampLogWindow(range?: DashboardTimeRange): '15m' | '1h' | '6h' | '24h' {
  if (range === '15m' || range === '1h' || range === '6h' || range === '24h') {
    return range;
  }
  return '24h';
}

// ---------------------------------------------------------------------------
// AlertsListWidget — GET /api/v1/alerts/firing
// ---------------------------------------------------------------------------

export interface FiringAlertItem {
  rule_id?: string;
  rule_name?: string;
  title?: string;
  severity?: string;
  state?: string;
  host_id?: string | null;
  value?: number | null;
  fired_at?: string | null;
}

export interface AlertsListWidgetProps {
  limit?: number;
  severityFilter?: string;
  variables?: DashboardVariables;
  tokenOverride?: string;
  refreshKey?: number;
  initialStateOverride?: PanelFetchState;
  initialDataOverride?: FiringAlertItem[];
}

export function AlertsListWidget({
  limit = 10,
  severityFilter,
  variables,
  tokenOverride,
  refreshKey = 0,
  initialStateOverride,
  initialDataOverride,
}: AlertsListWidgetProps) {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const { token, dataMode } = useSafeShellAuth(tokenOverride);
  const [items, setItems] = useState<FiringAlertItem[]>(initialDataOverride ?? []);
  const [state, setState] = useState<PanelFetchState>(
    initialStateOverride ?? (initialDataOverride ? (initialDataOverride.length > 0 ? 'populated' : 'empty') : 'loading'),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const hasDataRef = useRef(items.length > 0);
  hasDataRef.current = items.length > 0;
  const filterKey = `${variables?.host ?? ''}|${severityFilter ?? ''}`;
  const prevFilterKeyRef = useRef(filterKey);

  const retry = useCallback(() => setReloadTick((n) => n + 1), []);

  useEffect(() => {
    if (initialStateOverride) {
      return;
    }
    if (dataMode === 'demo' && !tokenOverride) {
      setState('empty');
      return;
    }
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      hasDataRef.current = false;
      setItems([]);
    }
    const controller = new AbortController();
    if (!hasDataRef.current) {
      setState('loading');
    }
    setErrorMsg(null);

    apiFetch<{ firing?: FiringAlertItem[] }>('/api/v1/alerts/firing', token, {
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(res?.firing) ? res.firing : [];
        const filtered = list.filter((alert) => {
          if (variables?.host && variables.host !== 'all') {
            if (!alert.host_id || alert.host_id.toLowerCase() !== variables.host.toLowerCase()) {
              return false;
            }
          }
          if (
            severityFilter &&
            severityFilter !== 'all' &&
            (alert.severity ?? '').toLowerCase() !== severityFilter.toLowerCase()
          ) {
            return false;
          }
          return true;
        });
        setItems(filtered);
        setState(filtered.length > 0 ? 'populated' : 'empty');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : tRef.current('dashboards.alertsPanel.errorTitle');
        setErrorMsg(message);
        setState(hasDataRef.current ? 'stale' : 'error');
      });

    return () => controller.abort();
  }, [token, dataMode, tokenOverride, severityFilter, variables?.host, filterKey, refreshKey, reloadTick, initialStateOverride]);

  if (state === 'loading') {
    return (
      <div role="status" data-testid="alerts-panel-loading" {...stylex.props(dashboardsStyles.panelLoading)}>
        {t('dashboards.alertsPanel.loading')}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" data-testid="alerts-panel-error" {...stylex.props(dashboardsStyles.panelBannerError)}>
        <strong>{t('dashboards.alertsPanel.errorTitle')}</strong>
        {errorMsg && <span>{errorMsg}</span>}
        <button type="button" onClick={retry} {...stylex.props(dashboardsStyles.miniBtn)}>
          {t('dashboards.states.retry')}
        </button>
      </div>
    );
  }

  if (state === 'empty' || items.length === 0) {
    return (
      <div data-testid="alerts-panel-empty">
        <EmptyState
          title={t('dashboards.alertsPanel.emptyTitle')}
          description={t('dashboards.alertsPanel.emptyDescription')}
        />
      </div>
    );
  }

  return (
    <div data-testid="alerts-panel-widget" data-panel-state={state} {...stylex.props(dashboardsStyles.panelRoot)}>
      {state === 'stale' && (
        <div role="status" data-testid="alerts-panel-stale" {...stylex.props(dashboardsStyles.panelBannerStale)}>
          <span>{t('dashboards.alertsPanel.staleNotice')}</span>
          <button type="button" onClick={retry} {...stylex.props(dashboardsStyles.miniBtn)}>
            {t('dashboards.states.retry')}
          </button>
        </div>
      )}
      <div {...stylex.props(dashboardsStyles.listStack)}>
        {items.slice(0, limit).map((alert, idx) => {
          const title = alert.rule_name || alert.title || alert.rule_id || `Alert ${idx + 1}`;
          const severity = alert.severity || 'warning';
          const href = alert.host_id ? `#/servers/${encodeURIComponent(alert.host_id)}` : '#/alerts';
          const safeHref = isAllowedLinkHref(href) ? href : undefined;
          return (
            <div key={alert.rule_id ?? `${title}-${idx}`} {...stylex.props(dashboardsStyles.listRow)}>
              <div {...stylex.props(dashboardsStyles.listRowMain)}>
                {safeHref ? (
                  <a href={safeHref} {...stylex.props(dashboardsStyles.listRowLink)}>
                    {title}
                  </a>
                ) : (
                  <span {...stylex.props(dashboardsStyles.listRowLink)}>{title}</span>
                )}
                <span {...stylex.props(dashboardsStyles.listRowMeta)}>
                  {[alert.host_id, alert.fired_at].filter(Boolean).join(' · ')}
                </span>
              </div>
              <StatusPill tone={severityTone(severity)} label={severity} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// LogsPanelWidget — GET /api/v1/logs/query
// ---------------------------------------------------------------------------

export interface LogEntryItem {
  timestamp?: string;
  severity?: string;
  service?: string;
  host_id?: string;
  message?: string;
}

export interface LogsPanelWidgetProps {
  limit?: number;
  timeRange?: DashboardTimeRange;
  variables?: DashboardVariables;
  search?: string;
  severity?: string;
  tokenOverride?: string;
  refreshKey?: number;
  initialStateOverride?: PanelFetchState;
  initialDataOverride?: LogEntryItem[];
}

export function LogsPanelWidget({
  limit = 20,
  timeRange,
  variables,
  search,
  severity,
  tokenOverride,
  refreshKey = 0,
  initialStateOverride,
  initialDataOverride,
}: LogsPanelWidgetProps) {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const { token, dataMode } = useSafeShellAuth(tokenOverride);
  const [logs, setLogs] = useState<LogEntryItem[]>(initialDataOverride ?? []);
  const [truncated, setTruncated] = useState(false);
  const [state, setState] = useState<PanelFetchState>(
    initialStateOverride ?? (initialDataOverride ? (initialDataOverride.length > 0 ? 'populated' : 'empty') : 'loading'),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const hasDataRef = useRef(logs.length > 0);
  hasDataRef.current = logs.length > 0;
  const filterKey = `${timeRange ?? ''}|${variables?.host ?? ''}|${severity ?? ''}|${search ?? ''}`;
  const prevFilterKeyRef = useRef(filterKey);

  const retry = useCallback(() => setReloadTick((n) => n + 1), []);

  useEffect(() => {
    if (initialStateOverride) {
      return;
    }
    if (dataMode === 'demo' && !tokenOverride) {
      setState('empty');
      return;
    }
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      hasDataRef.current = false;
      setLogs([]);
      setTruncated(false);
    }
    const controller = new AbortController();
    if (!hasDataRef.current) {
      setState('loading');
    }
    setErrorMsg(null);

    const params = new URLSearchParams();
    params.set('window', clampLogWindow(timeRange));
    params.set('limit', String(Math.max(1, Math.min(200, limit))));
    if (variables?.host && variables.host !== 'all') {
      params.set('host_id', variables.host);
    }
    if (severity && severity !== 'all') {
      params.set('severity', severity);
    }
    if (search && search.trim()) {
      params.set('search', search.trim());
    }

    apiFetch<{ logs?: LogEntryItem[]; truncated?: boolean }>(
      `/api/v1/logs/query?${params.toString()}`,
      token,
      { signal: controller.signal },
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(res?.logs) ? res.logs : [];
        setLogs(list);
        setTruncated(Boolean(res?.truncated));
        setState(list.length > 0 ? 'populated' : 'empty');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : tRef.current('dashboards.logsPanel.errorTitle');
        setErrorMsg(message);
        setState(hasDataRef.current ? 'stale' : 'error');
      });

    return () => controller.abort();
  }, [token, dataMode, tokenOverride, timeRange, limit, variables?.host, severity, search, filterKey, refreshKey, reloadTick, initialStateOverride]);

  if (state === 'loading') {
    return (
      <div role="status" data-testid="logs-panel-loading" {...stylex.props(dashboardsStyles.panelLoading)}>
        {t('dashboards.logsPanel.loading')}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" data-testid="logs-panel-error" {...stylex.props(dashboardsStyles.panelBannerError)}>
        <strong>{t('dashboards.logsPanel.errorTitle')}</strong>
        {errorMsg && <span>{errorMsg}</span>}
        <button type="button" onClick={retry} {...stylex.props(dashboardsStyles.miniBtn)}>
          {t('dashboards.states.retry')}
        </button>
      </div>
    );
  }

  if (state === 'empty' || logs.length === 0) {
    return (
      <div data-testid="logs-panel-empty">
        <EmptyState
          title={t('dashboards.logsPanel.emptyTitle')}
          description={t('dashboards.logsPanel.emptyDescription')}
        />
      </div>
    );
  }

  return (
    <div data-testid="logs-panel-widget" data-panel-state={state} {...stylex.props(dashboardsStyles.panelRoot)}>
      {state === 'stale' && (
        <div role="status" data-testid="logs-panel-stale" {...stylex.props(dashboardsStyles.panelBannerStale)}>
          <span>{t('dashboards.logsPanel.staleNotice')}</span>
          <button type="button" onClick={retry} {...stylex.props(dashboardsStyles.miniBtn)}>
            {t('dashboards.states.retry')}
          </button>
        </div>
      )}
      {truncated && (
        <Badge tone="warn">
          {t('dashboards.logsPanel.truncatedNotice', { shown: logs.length })}
        </Badge>
      )}
      <div {...stylex.props(dashboardsStyles.listStack)}>
        {logs.slice(0, limit).map((entry, idx) => (
          <div key={`${entry.timestamp ?? ''}-${idx}`} {...stylex.props(dashboardsStyles.logRow)}>
            <div {...stylex.props(dashboardsStyles.logRowHeader)}>
              <span>{[entry.timestamp, entry.host_id, entry.service].filter(Boolean).join(' · ')}</span>
              {entry.severity && (
                <StatusPill tone={severityTone(entry.severity)} label={entry.severity} />
              )}
            </div>
            <div {...stylex.props(dashboardsStyles.logMessage)}>
              {entry.message ?? ''}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SloPanelWidget — GET /api/v1/slos?include_evaluation=true
// ---------------------------------------------------------------------------

export interface SloListItem {
  id: string;
  name: string;
  service_id?: string;
  service_name?: string;
  target_pct?: number;
  target?: number;
  current_pct?: number | null;
  error_budget_remaining_pct?: number | null;
  status?: string;
}

export interface SloPanelWidgetProps {
  limit?: number;
  serviceId?: string;
  tokenOverride?: string;
  refreshKey?: number;
  initialStateOverride?: PanelFetchState;
  initialDataOverride?: SloListItem[];
}

function sloTone(status: string | undefined, budgetPct: number | null | undefined): StatusPillTone {
  const s = (status ?? '').toLowerCase();
  if (s === 'breached' || s === 'critical' || (typeof budgetPct === 'number' && budgetPct <= 0)) {
    return 'crit';
  }
  if (s === 'at_risk' || s === 'warning' || (typeof budgetPct === 'number' && budgetPct < 25)) {
    return 'warn';
  }
  if (s === 'healthy' || s === 'ok' || (typeof budgetPct === 'number' && budgetPct >= 25)) {
    return 'ok';
  }
  return 'neutral';
}

export function SloPanelWidget({
  limit = 10,
  serviceId,
  tokenOverride,
  refreshKey = 0,
  initialStateOverride,
  initialDataOverride,
}: SloPanelWidgetProps) {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const { token, dataMode } = useSafeShellAuth(tokenOverride);
  const [slos, setSlos] = useState<SloListItem[]>(initialDataOverride ?? []);
  const [state, setState] = useState<PanelFetchState>(
    initialStateOverride ?? (initialDataOverride ? (initialDataOverride.length > 0 ? 'populated' : 'empty') : 'loading'),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const hasDataRef = useRef(slos.length > 0);
  hasDataRef.current = slos.length > 0;
  const filterKey = serviceId ?? '';
  const prevFilterKeyRef = useRef(filterKey);

  const retry = useCallback(() => setReloadTick((n) => n + 1), []);

  useEffect(() => {
    if (initialStateOverride) {
      return;
    }
    if (dataMode === 'demo' && !tokenOverride) {
      setState('empty');
      return;
    }
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      hasDataRef.current = false;
      setSlos([]);
    }
    const controller = new AbortController();
    if (!hasDataRef.current) {
      setState('loading');
    }
    setErrorMsg(null);

    const params = new URLSearchParams();
    params.set('include_evaluation', 'true');
    if (serviceId) {
      params.set('service_id', serviceId);
    }

    apiFetch<{ slos?: SloListItem[] }>(`/api/v1/slos?${params.toString()}`, token, {
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(res?.slos) ? res.slos : [];
        setSlos(list);
        setState(list.length > 0 ? 'populated' : 'empty');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : tRef.current('dashboards.sloPanel.errorTitle');
        setErrorMsg(message);
        setState(hasDataRef.current ? 'stale' : 'error');
      });

    return () => controller.abort();
  }, [token, dataMode, tokenOverride, serviceId, filterKey, refreshKey, reloadTick, initialStateOverride]);

  if (state === 'loading') {
    return (
      <div role="status" data-testid="slo-panel-loading" {...stylex.props(dashboardsStyles.panelLoading)}>
        {t('dashboards.sloPanel.loading')}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" data-testid="slo-panel-error" {...stylex.props(dashboardsStyles.panelBannerError)}>
        <strong>{t('dashboards.sloPanel.errorTitle')}</strong>
        {errorMsg && <span>{errorMsg}</span>}
        <button type="button" onClick={retry} {...stylex.props(dashboardsStyles.miniBtn)}>
          {t('dashboards.states.retry')}
        </button>
      </div>
    );
  }

  if (state === 'empty' || slos.length === 0) {
    return (
      <div data-testid="slo-panel-empty">
        <EmptyState
          title={t('dashboards.sloPanel.emptyTitle')}
          description={t('dashboards.sloPanel.emptyDescription')}
        />
      </div>
    );
  }

  return (
    <div data-testid="slo-panel-widget" data-panel-state={state} {...stylex.props(dashboardsStyles.panelRoot)}>
      {state === 'stale' && (
        <div role="status" data-testid="slo-panel-stale" {...stylex.props(dashboardsStyles.panelBannerStale)}>
          <span>{t('dashboards.sloPanel.staleNotice')}</span>
          <button type="button" onClick={retry} {...stylex.props(dashboardsStyles.miniBtn)}>
            {t('dashboards.states.retry')}
          </button>
        </div>
      )}
      <div {...stylex.props(dashboardsStyles.listStack)}>
        {slos.slice(0, limit).map((slo) => {
          const target = slo.target_pct ?? slo.target;
          const budget = slo.error_budget_remaining_pct;
          const tone = sloTone(slo.status, budget);
          const barColor =
            tone === 'crit' ? '#DC2626' : tone === 'warn' ? '#D97706' : '#059669';
          const barWidth =
            typeof budget === 'number' && Number.isFinite(budget)
              ? Math.max(0, Math.min(100, budget))
              : 0;
          return (
            <div key={slo.id} {...stylex.props(dashboardsStyles.listRow)}>
              <div {...stylex.props(dashboardsStyles.listRowMain)}>
                <a href="#/slos" {...stylex.props(dashboardsStyles.listRowLink)}>
                  {slo.name}
                </a>
                <span {...stylex.props(dashboardsStyles.listRowMeta)}>
                  {[
                    slo.service_name,
                    typeof target === 'number'
                      ? t('dashboards.sloPanel.targetLabel', { pct: target.toFixed(2) })
                      : null,
                    typeof budget === 'number'
                      ? t('dashboards.sloPanel.budgetRemaining', { pct: budget.toFixed(1) })
                      : t('dashboards.sloPanel.noEvaluation'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {typeof budget === 'number' && (
                  <div {...stylex.props(dashboardsStyles.sloBarTrack)}>
                    <div
                      style={{ width: `${barWidth.toFixed(1)}%`, backgroundColor: barColor }}
                      {...stylex.props(dashboardsStyles.sloBarFill)}
                    />
                  </div>
                )}
              </div>
              <StatusPill tone={tone} label={slo.status ?? (tone === 'ok' ? 'ok' : tone)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
