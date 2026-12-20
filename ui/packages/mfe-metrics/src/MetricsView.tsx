import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  ChartSkeleton,
  ErrorPanel,
  FreshnessBadge,
  Input,
  PageHeader,
  Select,
  TechnicalDetails,
} from '@zenvora/design-system';
import {
  apiFetch,
  createSavedView,
  openHelpDrawer,
  removeSavedView,
  resolveTheme,
  selectSavedViewsByScope,
  serializeApiError,
  setSelectedHostId,
  togglePinSavedView,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type SavedViewItem,
} from '@zenvora/shell';
import {
  buildMetricsPromql,
  computeTimeBounds,
  fetchMetricsQuery,
  fetchMetricChangeMarkers,
  fetchMetricTargets,
  fetchMetricThresholds,
  fetchPromqlLabels,
  fetchPromqlLabelValues,
  fetchPromqlQuery,
  fetchPromqlQueryRange,
  fetchPromqlSeries,
  streamMetrics,
  type AutoRefreshInterval,
  type GroupByMode,
  type PromqlAggregation,
  type PromqlMatrixSeries,
  type ResultViewMode,
  type TargetFilterState,
  type TimeWindow,
} from './metricsApi';
import {
  DEMO_LABELS,
  DEMO_SERIES,
  DEMO_TARGETS,
  DEMO_THRESHOLDS,
  appendSample,
  buildDemoComparisonMatrix,
  buildDemoMatrix,
  buildDemoPoints,
  buildDemoVector,
  resetPromqlData,
  setAggregation,
  setAutoRefreshSec,
  setAvailableTargets,
  setBackfill,
  setChangeMarkers,
  setComparePrevious,
  setComparisonSeries,
  setCustomRange,
  setDiscoveredMetrics,
  setGroupBy,
  setInstantSamples,
  setLabels,
  setLoading,
  setMatrixSeries,
  setMetricName,
  setPromqlExpr,
  setQueryError,
  setResultView,
  setSeriesList,
  setStreamStatus,
  setStudioOpen,
  setTargets,
  setThresholds,
  setWindowRange,
} from './metricsSlice';
import {
  STARTER_VIEWS,
  findCatalogMetric,
  mergeLiveMetricCatalog,
  type StarterViewPreset,
} from './metricCatalog';
import { MetricChart, type MetricChartApi } from './MetricChart';
import { MetricPicker } from './MetricPicker';
import { MetricsTable } from './MetricsTable';
import { PromqlStudio } from './PromqlStudio';
import { TargetPicker } from './TargetPicker';
import { metricsStyles } from './metrics.stylex';

const AGGREGATION_OPTIONS: { value: PromqlAggregation; label: string }[] = [
  { value: 'none', label: 'Each reading' },
  { value: 'avg', label: 'Average' },
  { value: 'max', label: 'Max' },
  { value: 'min', label: 'Min' },
  { value: 'p95', label: '95th percentile' },
];

const GROUP_BY_OPTIONS: { value: GroupByMode; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'host', label: 'Host' },
  { value: 'tag', label: 'Tag' },
];

const TIME_WINDOWS: TimeWindow[] = ['5m', '15m', '1h', '6h', '24h', '7d', '30d', 'custom'];

const AUTO_REFRESH_OPTIONS: { value: AutoRefreshInterval; label: string }[] = [
  { value: 0, label: 'Off' },
  { value: 10, label: '10s' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
];

const ALLOWED_WINDOWS = new Set<string>(TIME_WINDOWS);
const ALLOWED_AGGS = new Set<string>(['none', 'avg', 'sum', 'min', 'max', 'p95']);
const ALLOWED_GROUP_BYS = new Set<string>(['none', 'host', 'tag']);
const SAFE_METRIC_NAME_RE = /^[a-zA-Z0-9_.:-]+$/;

interface RouterBridgeProps {
  onNavigateReady: (fn: (to: string) => void) => void;
}

function RouterBridge({ onNavigateReady }: RouterBridgeProps) {
  const navigate = useNavigate();
  useEffect(() => {
    onNavigateReady((to: string) => {
      navigate(to);
    });
  }, [navigate, onNavigateReady]);
  return null;
}

function toDatetimeLocalValue(iso: string): string {
  if (!iso) {
    return '';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return '';
  }
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalValue(localVal: string): string {
  if (!localVal) {
    return '';
  }
  const ms = Date.parse(localVal);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

function sanitizeCsvCell(raw: string): string {
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function sanitizeFilename(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'metrics';
}

function triggerDownload(filename: string, href: string) {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function shiftComparisonSeries(
  series: PromqlMatrixSeries[],
  durationSec: number,
): PromqlMatrixSeries[] {
  return series.map((item) => ({
    metric: {
      ...item.metric,
      host_id: `${item.metric.host_id ?? 'series'} (prev)`,
      comparison: 'previous',
    },
    values: item.values.map(([ts, val]) => [ts + durationSec, val] as [number, string]),
  }));
}

export function MetricsView() {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const inRouter = useInRouterContext();
  const navigateRef = useRef<((to: string) => void) | null>(null);

  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const hostId = useAppSelector((s) => s.uiShell.selectedHostId);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const metricsState = useAppSelector((s) => s.metrics);
  const metricName = metricsState?.metricName ?? 'system.cpu.utilization';
  const aggregation = metricsState?.aggregation ?? 'none';
  const groupBy = metricsState?.groupBy ?? 'none';
  const groupTagKey = metricsState?.groupTagKey ?? 'env';
  const targets = useMemo(
    () => metricsState?.targets ?? { hosts: [], groups: [], tags: [] },
    [metricsState?.targets],
  );
  const windowRange = metricsState?.windowRange ?? '15m';
  const customStart = metricsState?.customStart ?? '';
  const customEnd = metricsState?.customEnd ?? '';
  const comparePrevious = metricsState?.comparePrevious ?? false;
  const autoRefreshSec = metricsState?.autoRefreshSec ?? 0;
  const resultView = metricsState?.resultView ?? 'range';
  const promqlExpr = metricsState?.promqlExpr ?? metricName;
  const studioOpen = metricsState?.studioOpen ?? false;
  const points = useMemo(() => metricsState?.points ?? [], [metricsState?.points]);
  const matrixSeries = useMemo(
    () => metricsState?.matrixSeries ?? [],
    [metricsState?.matrixSeries],
  );
  const comparisonSeries = useMemo(
    () => metricsState?.comparisonSeries ?? [],
    [metricsState?.comparisonSeries],
  );
  const instantSamples = useMemo(
    () => metricsState?.instantSamples ?? [],
    [metricsState?.instantSamples],
  );
  const availableTargets = useMemo(
    () => metricsState?.availableTargets ?? [],
    [metricsState?.availableTargets],
  );
  const thresholds = useMemo(() => metricsState?.thresholds ?? [], [metricsState?.thresholds]);
  const changeMarkers = useMemo(
    () => metricsState?.changeMarkers ?? [],
    [metricsState?.changeMarkers],
  );
  const discoveredMetrics = useMemo(
    () => metricsState?.discoveredMetrics ?? [],
    [metricsState?.discoveredMetrics],
  );
  const labels = useMemo(() => metricsState?.labels ?? [], [metricsState?.labels]);
  const seriesList = useMemo(() => metricsState?.seriesList ?? [], [metricsState?.seriesList]);
  const loading = metricsState?.loading ?? true;
  const streamStatus = metricsState?.streamStatus ?? 'connecting';
  const queryError = metricsState?.error ?? null;
  const lastFetchedAt = metricsState?.lastFetchedAt ?? null;

  const [studioRunning, setStudioRunning] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [pinnedDashboardId, setPinnedDashboardId] = useState<string | null>(null);
  const [availableDashboards, setAvailableDashboards] = useState<Array<{ id: string; name: string }>>([]);
  const [targetDashboardId, setTargetDashboardId] = useState<string>('');
  const [newViewName, setNewViewName] = useState('');
  const savedMetricsViews = useAppSelector((s) => selectSavedViewsByScope(s, 'metrics'));
  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const chartApiRef = useRef<MetricChartApi | null>(null);
  const lastAppliedHashRef = useRef<string | null>(null);

  const navigateSafe = useCallback((to: string) => {
    if (navigateRef.current) {
      navigateRef.current(to);
      return;
    }
    window.location.hash = to.startsWith('#') ? to : `#${to}`;
  }, []);

  // Hydrate URL hash query params on mount & hashchange with strict allowlist validation (T-27-06, U13-04)
  const hydrateFromHash = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const rawHash = window.location.hash || '';
    if (rawHash === lastAppliedHashRef.current) {
      return;
    }
    const qIdx = rawHash.indexOf('?');
    if (qIdx === -1) {
      return;
    }
    lastAppliedHashRef.current = rawHash;
    const params = new URLSearchParams(rawHash.slice(qIdx + 1));
    const metricParam = params.get('metric')?.trim();
    if (metricParam && SAFE_METRIC_NAME_RE.test(metricParam)) {
      dispatch(setMetricName(metricParam));
    }
    const winParam = params.get('window')?.trim();
    if (winParam && ALLOWED_WINDOWS.has(winParam)) {
      dispatch(setWindowRange(winParam as TimeWindow));
    }
    const aggParam = params.get('agg')?.trim();
    if (aggParam && ALLOWED_AGGS.has(aggParam)) {
      dispatch(setAggregation(aggParam as PromqlAggregation));
    }
    const groupByParam = params.get('groupBy')?.trim();
    if (groupByParam && ALLOWED_GROUP_BYS.has(groupByParam)) {
      dispatch(setGroupBy(groupByParam as GroupByMode));
    }
    const hostsParam = params.get('hosts');
    if (hostsParam) {
      const parsedHosts = hostsParam
        .split(',')
        .map((h) => h.trim())
        .filter((h) => h.length > 0 && SAFE_METRIC_NAME_RE.test(h));
      if (parsedHosts.length > 0) {
        dispatch(setTargets({ hosts: parsedHosts, groups: [], tags: [] }));
        if (parsedHosts.length === 1) {
          dispatch(setSelectedHostId(parsedHosts[0]));
        }
      }
    }
    const startParam = params.get('start')?.trim();
    const endParam = params.get('end')?.trim();
    if (
      startParam &&
      endParam &&
      Number.isFinite(Date.parse(startParam)) &&
      Number.isFinite(Date.parse(endParam))
    ) {
      dispatch(setCustomRange({ start: startParam, end: endParam }));
    }
  }, [dispatch]);

  useEffect(() => {
    hydrateFromHash();
    window.addEventListener('hashchange', hydrateFromHash);
    return () => window.removeEventListener('hashchange', hydrateFromHash);
  }, [hydrateFromHash]);

  const resolvedHostIdsRef = useRef<string[]>([]);
  const resolvedHostIds = useMemo(() => {
    const hasPickerSelection =
      targets.hosts.length > 0 || targets.groups.length > 0 || targets.tags.length > 0;
    let next: string[];
    if (!hasPickerSelection) {
      const trimmed = hostId.trim();
      next = trimmed ? [trimmed] : [];
    } else {
      const selected = new Set<string>(targets.hosts.map((h) => h.trim()).filter(Boolean));
      for (const target of availableTargets) {
        if (target.group && targets.groups.includes(target.group)) {
          selected.add(target.host_id);
        }
        for (const rawTag of targets.tags) {
          const eqIdx = rawTag.indexOf('=');
          if (eqIdx <= 0) {
            continue;
          }
          const k = rawTag.slice(0, eqIdx);
          const v = rawTag.slice(eqIdx + 1);
          if (target.tags[k] === v) {
            selected.add(target.host_id);
          }
        }
      }
      next = Array.from(selected);
    }
    const prev = resolvedHostIdsRef.current;
    if (prev.length === next.length && prev.every((v, i) => v === next[i])) {
      return prev;
    }
    resolvedHostIdsRef.current = next;
    return next;
  }, [availableTargets, hostId, targets]);

  const effectiveTargets = useMemo<TargetFilterState>(() => {
    if (targets.hosts.length > 0 || targets.groups.length > 0 || targets.tags.length > 0) {
      return targets;
    }
    const trimmed = hostId.trim();
    return trimmed ? { hosts: [trimmed], groups: [], tags: [] } : targets;
  }, [hostId, targets]);

  const catalog = useMemo(
    () => mergeLiveMetricCatalog(discoveredMetrics),
    [discoveredMetrics],
  );

  const activeCatalogEntry = useMemo(
    () => findCatalogMetric(metricName, catalog),
    [catalog, metricName],
  );

  const activeUnit = useMemo(() => {
    return points.at(-1)?.unit ?? activeCatalogEntry?.unit ?? '';
  }, [activeCatalogEntry, points]);

  const isAutoLiveMode = useMemo(() => {
    return (
      (windowRange === '5m' || windowRange === '15m') &&
      aggregation === 'none' &&
      groupBy === 'none' &&
      !comparePrevious &&
      resolvedHostIds.length <= 1 &&
      targets.tags.length === 0
    );
  }, [aggregation, comparePrevious, groupBy, resolvedHostIds.length, targets.tags.length, windowRange]);

  const compiledBuilderExpr = useMemo(
    () =>
      buildMetricsPromql({
        metric: metricName,
        aggregation,
        groupBy,
        groupTagKey,
        targets,
        resolvedHostIds,
      }),
    [aggregation, groupBy, groupTagKey, metricName, resolvedHostIds, targets],
  );

  useEffect(() => {
    dispatch(setPromqlExpr(compiledBuilderExpr));
  }, [compiledBuilderExpr, dispatch]);

  useEffect(() => {
    if (!actionFeedback) {
      return;
    }
    const timer = window.setTimeout(() => setActionFeedback(null), 3000);
    return () => window.clearTimeout(timer);
  }, [actionFeedback]);

  const runQuery = useCallback(
    async (prevMode?: string) => {
      const singleHost = resolvedHostIds.length === 1 ? resolvedHostIds[0] : undefined;

      if (dataMode === 'demo') {
        epochRef.current += 1;
        dispatch(setQueryError(null));
        dispatch(setAvailableTargets(DEMO_TARGETS));
        dispatch(setThresholds(DEMO_THRESHOLDS[metricName] ?? []));
        dispatch(setChangeMarkers([]));
        dispatch(setBackfill(buildDemoPoints(metricName, singleHost, windowRange)));
        dispatch(
          setMatrixSeries(
            buildDemoMatrix({
              metric: metricName,
              aggregation,
              hostId: singleHost,
              hosts: resolvedHostIds,
              window: windowRange,
            }),
          ),
        );
        dispatch(
          setComparisonSeries(
            comparePrevious
              ? buildDemoComparisonMatrix({
                  metric: metricName,
                  aggregation,
                  hostId: singleHost,
                  hosts: resolvedHostIds,
                  window: windowRange,
                })
              : [],
          ),
        );
        dispatch(
          setInstantSamples(
            buildDemoVector({
              metric: metricName,
              aggregation,
              hostId: singleHost,
              hosts: resolvedHostIds,
            }),
          ),
        );
        dispatch(setLabels(DEMO_LABELS));
        dispatch(setSeriesList(DEMO_SERIES));
        dispatch(setStreamStatus('live'));
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      epochRef.current += 1;
      const currentEpoch = epochRef.current;

      dispatch(setLoading(true));
      dispatch(setQueryError(null));
      dispatch(setStreamStatus('connecting'));

      const bounds = computeTimeBounds(windowRange, customStart, customEnd);

      const auxPromise = Promise.allSettled([
        fetchMetricTargets(token, controller.signal),
        fetchMetricThresholds(metricName, token, controller.signal),
        fetchMetricChangeMarkers(bounds.startSec, bounds.endSec, token, controller.signal),
        fetchPromqlLabelValues('__name__', token, controller.signal),
      ]);

      try {
        if (isAutoLiveMode) {
          if (prevMode === 'demo' || resultView === 'table' || resultView === 'instant') {
            const [rangeRes, instantRes, labelsRes, seriesRes] = await Promise.allSettled([
              fetchPromqlQueryRange(
                {
                  query: compiledBuilderExpr,
                  start: String(bounds.startSec),
                  end: String(bounds.endSec),
                  step: String(bounds.stepSec),
                },
                token,
                controller.signal,
              ),
              fetchPromqlQuery({ query: compiledBuilderExpr }, token, controller.signal),
              fetchPromqlLabels(token, controller.signal),
              fetchPromqlSeries(metricName, token, controller.signal),
            ]);

            if (controller.signal.aborted || currentEpoch !== epochRef.current) {
              return;
            }
            if (rangeRes.status === 'fulfilled') {
              dispatch(setMatrixSeries(rangeRes.value));
            }
            if (instantRes.status === 'fulfilled') {
              dispatch(setInstantSamples(instantRes.value));
            }
            if (labelsRes.status === 'fulfilled') {
              dispatch(setLabels(labelsRes.value));
            }
            if (seriesRes.status === 'fulfilled') {
              dispatch(setSeriesList(seriesRes.value));
            }
          }

          dispatch(setComparisonSeries([]));

          const backfill = await fetchMetricsQuery(
            { metric_name: metricName, host_id: singleHost, window: windowRange },
            token,
            controller.signal,
          );

          if (controller.signal.aborted || currentEpoch !== epochRef.current) {
            return;
          }
          dispatch(setBackfill(backfill));

          const [targetsRes, thresholdsRes, markersRes, namesRes] = await auxPromise;
          if (!controller.signal.aborted && currentEpoch === epochRef.current) {
            if (targetsRes.status === 'fulfilled' && Array.isArray(targetsRes.value)) {
              dispatch(setAvailableTargets(targetsRes.value));
            }
            if (thresholdsRes.status === 'fulfilled' && Array.isArray(thresholdsRes.value)) {
              dispatch(setThresholds(thresholdsRes.value));
            }
            if (markersRes.status === 'fulfilled' && Array.isArray(markersRes.value)) {
              dispatch(setChangeMarkers(markersRes.value));
            }
            if (namesRes.status === 'fulfilled' && Array.isArray(namesRes.value)) {
              dispatch(setDiscoveredMetrics(namesRes.value));
            }
          }

          const lastTimestamp = backfill.at(-1)?.timestamp;
          await streamMetrics(
            {
              metric_name: metricName,
              host_id: singleHost,
              since: lastTimestamp,
              source: 'gateway',
            },
            token,
            (sample) => {
              if (!controller.signal.aborted && currentEpoch === epochRef.current) {
                dispatch(appendSample(sample));
              }
            },
            (status) => {
              if (!controller.signal.aborted && currentEpoch === epochRef.current) {
                dispatch(setStreamStatus(status));
              }
            },
            controller.signal,
          );
          return;
        }

        // Historical / aggregated / multi-host / compare mode via PromQL query_range
        const prevStart = bounds.startSec - bounds.durationSec;
        const prevEnd = bounds.endSec - bounds.durationSec;

        const [rangeResult, prevResult, instantResult, auxResults] = await Promise.all([
          fetchPromqlQueryRange(
            {
              query: compiledBuilderExpr,
              start: String(bounds.startSec),
              end: String(bounds.endSec),
              step: String(bounds.stepSec),
            },
            token,
            controller.signal,
          ),
          comparePrevious
            ? fetchPromqlQueryRange(
                {
                  query: compiledBuilderExpr,
                  start: String(prevStart),
                  end: String(prevEnd),
                  step: String(bounds.stepSec),
                },
                token,
                controller.signal,
              ).catch(() => [] as PromqlMatrixSeries[])
            : Promise.resolve([] as PromqlMatrixSeries[]),
          resultView === 'table' || resultView === 'instant'
            ? fetchPromqlQuery({ query: compiledBuilderExpr }, token, controller.signal).catch(
                () => [],
              )
            : Promise.resolve([]),
          auxPromise,
        ]);

        if (controller.signal.aborted || currentEpoch !== epochRef.current) {
          return;
        }

        dispatch(setMatrixSeries(rangeResult));
        dispatch(
          setComparisonSeries(
            comparePrevious ? shiftComparisonSeries(prevResult, bounds.durationSec) : [],
          ),
        );
        if (resultView === 'table' || resultView === 'instant') {
          dispatch(setInstantSamples(instantResult));
        }
        dispatch(setStreamStatus('connecting'));

        const [targetsRes, thresholdsRes, markersRes, namesRes] = auxResults;
        if (targetsRes.status === 'fulfilled' && Array.isArray(targetsRes.value)) {
          dispatch(setAvailableTargets(targetsRes.value));
        }
        if (thresholdsRes.status === 'fulfilled' && Array.isArray(thresholdsRes.value)) {
          dispatch(setThresholds(thresholdsRes.value));
        }
        if (markersRes.status === 'fulfilled' && Array.isArray(markersRes.value)) {
          dispatch(setChangeMarkers(markersRes.value));
        }
        if (namesRes.status === 'fulfilled' && Array.isArray(namesRes.value)) {
          dispatch(setDiscoveredMetrics(namesRes.value));
        }
      } catch (err) {
        if (controller.signal.aborted || currentEpoch !== epochRef.current) {
          return;
        }
        dispatch(setStreamStatus('error'));
        dispatch(setQueryError(serializeApiError(err)));
      }
    },
    [
      aggregation,
      comparePrevious,
      compiledBuilderExpr,
      customEnd,
      customStart,
      dataMode,
      dispatch,
      isAutoLiveMode,
      metricName,
      resolvedHostIds,
      resultView,
      token,
      windowRange,
    ],
  );

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode !== 'demo' && prevMode === 'demo') {
      dispatch(resetPromqlData());
    }

    void runQuery(prevMode);

    return () => {
      abortRef.current?.abort();
    };
  }, [dataMode, dispatch, runQuery]);

  // Auto-refresh interval timer (U6-03)
  useEffect(() => {
    if (autoRefreshSec <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      void runQuery();
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(timer);
  }, [autoRefreshSec, runQuery]);

  useEffect(() => {
    if (dataMode === 'demo' || !studioOpen || labels.length > 0) {
      return;
    }
    const controller = new AbortController();
    void Promise.allSettled([
      fetchPromqlLabels(token, controller.signal),
      fetchPromqlSeries(metricName, token, controller.signal),
    ]).then(([labelsRes, seriesRes]) => {
      if (controller.signal.aborted) {
        return;
      }
      if (labelsRes.status === 'fulfilled') {
        dispatch(setLabels(labelsRes.value));
      }
      if (seriesRes.status === 'fulfilled') {
        dispatch(setSeriesList(seriesRes.value));
      }
    });

    return () => controller.abort();
  }, [dataMode, studioOpen, labels.length, metricName, token, dispatch]);

  const handleTargetsChange = useCallback(
    (next: TargetFilterState) => {
      dispatch(setTargets(next));
      if (next.hosts.length === 1 && next.groups.length === 0 && next.tags.length === 0) {
        dispatch(setSelectedHostId(next.hosts[0]));
      } else if (next.hosts.length === 0 && next.groups.length === 0 && next.tags.length === 0) {
        dispatch(setSelectedHostId(''));
      }
    },
    [dispatch],
  );

  const handleApplyStarter = useCallback(
    (preset: StarterViewPreset) => {
      dispatch(setMetricName(preset.metric));
      dispatch(setAggregation(preset.aggregation));
      dispatch(setGroupBy(preset.groupBy));
      dispatch(setWindowRange(preset.windowRange));
      dispatch(setResultView('range'));
    },
    [dispatch],
  );

  const handleBrushRangeSelect = useCallback(
    (startIso: string, endIso: string) => {
      dispatch(setCustomRange({ start: startIso, end: endIso }));
      dispatch(setWindowRange('custom'));
    },
    [dispatch],
  );

  const handleRunStudioQuery = useCallback(
    async (expr: string, mode: ResultViewMode) => {
      const trimmed = expr.trim();
      if (!trimmed) {
        return;
      }
      dispatch(setPromqlExpr(trimmed));
      dispatch(setResultView(mode));
      dispatch(setQueryError(null));

      const singleHost = resolvedHostIds.length === 1 ? resolvedHostIds[0] : undefined;

      if (dataMode === 'demo') {
        if (mode === 'range') {
          dispatch(
            setMatrixSeries(
              buildDemoMatrix({
                metric: metricName,
                aggregation,
                hostId: singleHost,
                hosts: resolvedHostIds,
                window: windowRange,
              }),
            ),
          );
        } else {
          dispatch(
            setInstantSamples(
              buildDemoVector({
                metric: metricName,
                aggregation,
                hostId: singleHost,
                hosts: resolvedHostIds,
              }),
            ),
          );
        }
        return;
      }

      setStudioRunning(true);
      try {
        if (mode === 'range') {
          const bounds = computeTimeBounds(windowRange, customStart, customEnd);
          const matrix = await fetchPromqlQueryRange(
            {
              query: trimmed,
              start: String(bounds.startSec),
              end: String(bounds.endSec),
              step: String(bounds.stepSec),
            },
            token,
          );
          dispatch(setMatrixSeries(matrix));
        } else {
          const vector = await fetchPromqlQuery({ query: trimmed }, token);
          dispatch(setInstantSamples(vector));
        }
      } catch (err) {
        dispatch(setQueryError(serializeApiError(err)));
      } finally {
        setStudioRunning(false);
      }
    },
    [
      aggregation,
      customEnd,
      customStart,
      dataMode,
      dispatch,
      metricName,
      resolvedHostIds,
      token,
      windowRange,
    ],
  );

  const handleCreateAlert = useCallback(() => {
    const firstThreshold = thresholds[0]?.threshold;
    const params = new URLSearchParams({ metric: metricName });
    if (firstThreshold !== undefined) {
      params.set('threshold', String(firstThreshold));
    }
    navigateSafe(`/alert-rules?${params.toString()}`);
  }, [metricName, navigateSafe, thresholds]);

  const handleSaveMetricsView = useCallback(() => {
    const trimmed = newViewName.trim();
    if (!trimmed) {
      return;
    }
    void dispatch(
      createSavedView({
        scope: 'metrics',
        name: trimmed,
        filters: {
          metric: metricName,
          window: windowRange,
          agg: aggregation,
          groupBy,
          hosts: resolvedHostIds,
        },
      }),
    );
    setNewViewName('');
  }, [aggregation, dispatch, groupBy, metricName, newViewName, resolvedHostIds, windowRange]);

  const handleApplyMetricsSavedView = useCallback(
    (view: SavedViewItem) => {
      const f = view.filters ?? {};
      const m = typeof f.metric === 'string' ? f.metric.trim() : '';
      if (m && SAFE_METRIC_NAME_RE.test(m)) {
        dispatch(setMetricName(m));
      }
      const w = typeof f.window === 'string' ? f.window.trim() : '';
      if (w && ALLOWED_WINDOWS.has(w)) {
        dispatch(setWindowRange(w as TimeWindow));
      }
      const agg = typeof f.agg === 'string' ? f.agg.trim() : '';
      if (agg && ALLOWED_AGGS.has(agg)) {
        dispatch(setAggregation(agg as PromqlAggregation));
      }
      const gb = typeof f.groupBy === 'string' ? f.groupBy.trim() : '';
      if (gb && ALLOWED_GROUP_BYS.has(gb)) {
        dispatch(setGroupBy(gb as GroupByMode));
      }
      const rawHosts = f.hosts;
      const parsedHosts = Array.isArray(rawHosts)
        ? rawHosts
            .map((h) => String(h).trim())
            .filter((h) => h.length > 0 && SAFE_METRIC_NAME_RE.test(h))
        : typeof rawHosts === 'string'
          ? rawHosts
              .split(',')
              .map((h) => h.trim())
              .filter((h) => h.length > 0 && SAFE_METRIC_NAME_RE.test(h))
          : [];
      if (parsedHosts.length > 0) {
        dispatch(setTargets({ hosts: parsedHosts, groups: [], tags: [] }));
        if (parsedHosts.length === 1) {
          dispatch(setSelectedHostId(parsedHosts[0]));
        }
      }
    },
    [dispatch],
  );

  const handleAddToDashboard = useCallback(() => {
    const widgetTitle = activeCatalogEntry?.label ?? metricName;
    try {
      const key = 'zenvora.pinnedCharts';
      const existingRaw = window.localStorage.getItem(key);
      const existing = existingRaw ? (JSON.parse(existingRaw) as unknown[]) : [];
      const list = Array.isArray(existing) ? existing : [];
      list.push({
        id: `${metricName}-${Date.now()}`,
        metricName,
        label: widgetTitle,
        windowRange,
        aggregation,
        groupBy,
        hosts: resolvedHostIds,
        pinnedAt: Date.now(),
      });
      window.localStorage.setItem(key, JSON.stringify(list));
      setActionFeedback('Pinned to dashboard');
    } catch {
      setActionFeedback('Could not save to dashboard');
    }

    if (dataMode === 'live' && token) {
      const widgetDef = {
        id: `chart-${Date.now()}`,
        type: 'chart',
        title: widgetTitle,
        x: 0,
        y: 0,
        w: 6,
        h: 4,
        config: {
          metric: metricName,
          window: windowRange,
          aggregation,
          groupBy,
          hosts: resolvedHostIds,
        },
      };

      void (async () => {
        try {
          const listRes = await apiFetch<{ dashboards?: Array<{ id: string; name: string }> }>(
            '/api/v1/dashboards',
            token,
            { method: 'GET' },
          );
          const dashboards = Array.isArray(listRes?.dashboards) ? listRes.dashboards : [];
          setAvailableDashboards(dashboards);
          const chosen =
            dashboards.find((d) => d.id === targetDashboardId) ??
            dashboards.find((d) => d.name === 'Metrics pins');

          if (chosen) {
            const detailRes = await apiFetch<{
              dashboard?: {
                id: string;
                name: string;
                description?: string;
                visibility?: string;
                layout_json?: { widgets?: Array<{ y?: number; h?: number }> };
              };
            }>(`/api/v1/dashboards/${encodeURIComponent(chosen.id)}`, token, { method: 'GET' });
            const existingWidgets = Array.isArray(detailRes?.dashboard?.layout_json?.widgets)
              ? detailRes.dashboard.layout_json.widgets
              : [];
            const nextY = existingWidgets.reduce(
              (maxY, w) => Math.max(maxY, (w.y ?? 0) + (w.h ?? 4)),
              0,
            );
            await apiFetch(`/api/v1/dashboards/${encodeURIComponent(chosen.id)}`, token, {
              method: 'PUT',
              body: JSON.stringify({
                name: detailRes?.dashboard?.name ?? chosen.name,
                description: detailRes?.dashboard?.description ?? '',
                visibility: detailRes?.dashboard?.visibility ?? 'private',
                layout_json: {
                  widgets: [...existingWidgets, { ...widgetDef, y: nextY }],
                },
              }),
            });
            setPinnedDashboardId(chosen.id);
            setTargetDashboardId(chosen.id);
            setActionFeedback(`Pinned to dashboard "${chosen.name}"`);
          } else {
            const created = await apiFetch<{ dashboard?: { id: string; name: string }; id?: string }>(
              '/api/v1/dashboards',
              token,
              {
                method: 'POST',
                body: JSON.stringify({
                  name: 'Metrics pins',
                  description: 'Charts pinned from Metrics Explorer',
                  visibility: 'private',
                  layout_json: { widgets: [widgetDef] },
                }),
              },
            );
            const newId = created?.dashboard?.id ?? created?.id ?? null;
            if (newId) {
              setPinnedDashboardId(newId);
              setTargetDashboardId(newId);
              setActionFeedback('Pinned to dashboard "Metrics pins"');
            }
          }
        } catch {
          // Keep synchronous localStorage pin feedback intact on offline/404 backends
        }
      })();
    }
  }, [
    activeCatalogEntry?.label,
    aggregation,
    dataMode,
    groupBy,
    metricName,
    resolvedHostIds,
    targetDashboardId,
    token,
    windowRange,
  ]);

  const handleCopyLink = useCallback(() => {
    const params = new URLSearchParams({
      metric: metricName,
      window: windowRange,
      agg: aggregation,
      groupBy,
    });
    if (resolvedHostIds.length > 0) {
      params.set('hosts', resolvedHostIds.join(','));
    }
    if (windowRange === 'custom' && customStart && customEnd) {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    const nextHash = `#/metrics?${params.toString()}`;
    window.location.hash = nextHash;
    const fullUrl = `${window.location.origin}${window.location.pathname}${nextHash}`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(fullUrl).catch(() => undefined);
    }
    setActionFeedback('Link copied');
  }, [aggregation, customEnd, customStart, groupBy, metricName, resolvedHostIds, windowRange]);

  const handleExportCsv = useCallback(() => {
    const rows: string[] = [];
    if (dataMode === 'demo') {
      rows.push('# DEMO DATA');
    }
    rows.push('timestamp,series,host_id,value,unit');

    const useMatrix = !isAutoLiveMode || matrixSeries.length > 0;
    if (useMatrix && matrixSeries.length > 0) {
      for (const s of matrixSeries) {
        const seriesLabel = s.metric.__name__ ?? metricName;
        const h = s.metric.host_id ?? '';
        for (const [ts, val] of s.values) {
          const iso = new Date(ts * 1000).toISOString();
          rows.push(
            [
              sanitizeCsvCell(iso),
              sanitizeCsvCell(seriesLabel),
              sanitizeCsvCell(h),
              sanitizeCsvCell(val),
              sanitizeCsvCell(activeUnit),
            ].join(','),
          );
        }
      }
    } else {
      for (const pt of points) {
        rows.push(
          [
            sanitizeCsvCell(pt.timestamp),
            sanitizeCsvCell(pt.metric_name),
            sanitizeCsvCell(pt.host_id),
            sanitizeCsvCell(String(pt.value)),
            sanitizeCsvCell(pt.unit),
          ].join(','),
        );
      }
    }

    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    triggerDownload(`${sanitizeFilename(metricName)}-${windowRange}.csv`, url);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [activeUnit, dataMode, isAutoLiveMode, matrixSeries, metricName, points, windowRange]);

  const handleExportPng = useCallback(() => {
    const dataUrl = chartApiRef.current?.getPngDataUrl();
    if (!dataUrl) {
      setActionFeedback('Chart image not ready');
      return;
    }
    triggerDownload(`${sanitizeFilename(metricName)}-${windowRange}.png`, dataUrl);
  }, [metricName, windowRange]);

  const handleOpenRelatedLogs = useCallback(() => {
    const bounds = computeTimeBounds(windowRange, customStart, customEnd);
    const params = new URLSearchParams({
      start: new Date(bounds.startSec * 1000).toISOString(),
      end: new Date(bounds.endSec * 1000).toISOString(),
    });
    if (resolvedHostIds.length === 1) {
      dispatch(setSelectedHostId(resolvedHostIds[0]));
      params.set('host', resolvedHostIds[0]);
    } else if (resolvedHostIds.length > 1) {
      params.set('host', resolvedHostIds[0]);
    }
    navigateSafe(`/logs?${params.toString()}`);
  }, [customEnd, customStart, dispatch, navigateSafe, resolvedHostIds, windowRange]);

  const showMatrixOnChart =
    !isAutoLiveMode ||
    aggregation !== 'none' ||
    groupBy !== 'none' ||
    resolvedHostIds.length > 1 ||
    targets.tags.length > 0;

  const isTableView = resultView === 'table' || resultView === 'instant';
  const chartHeading = activeCatalogEntry ? activeCatalogEntry.label : metricName;
  const hostSuffix =
    resolvedHostIds.length === 1
      ? `@ ${resolvedHostIds[0]}`
      : resolvedHostIds.length > 1
        ? `(${resolvedHostIds.length} targets)`
        : '';

  return (
    <div {...stylex.props(metricsStyles.stack)}>
      {inRouter && (
        <RouterBridge
          onNavigateReady={(fn) => {
            navigateRef.current = fn;
          }}
        />
      )}

      <PageHeader
        title={t('nav.metrics')}
        description={t('pages.metrics.description')}
        secondaryControls={
          <FreshnessBadge
            updatedAt={lastFetchedAt}
            streamConnected={
              streamStatus === 'live' && dataMode === 'live' && isAutoLiveMode && !queryError
            }
            hasError={Boolean(queryError)}
          />
        }
        helpTo="/help/glossary"
        onInContextHelpClick={() => dispatch(openHelpDrawer('metrics'))}
      />

      <Card>
        <div {...stylex.props(metricsStyles.starterBar)}>
          <div role="group" aria-label="Starter views" {...stylex.props(metricsStyles.starterRow)}>
            <span {...stylex.props(metricsStyles.starterLabel)}>Starter views</span>
            {STARTER_VIEWS.map((preset) => {
              const isActive =
                metricName === preset.metric &&
                aggregation === preset.aggregation &&
                groupBy === preset.groupBy &&
                windowRange === preset.windowRange;
              return (
                <Button
                  key={preset.id}
                  type="button"
                  variant={isActive ? 'primary' : 'secondary'}
                  aria-pressed={isActive}
                  onClick={() => handleApplyStarter(preset)}
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => dispatch(setStudioOpen(true))}
          >
            Advanced query
          </Button>
        </div>

        <div data-testid="metrics-saved-views" {...stylex.props(metricsStyles.starterBar)}>
          <div role="group" aria-label={t('savedViews.title')} {...stylex.props(metricsStyles.starterRow)}>
            <span {...stylex.props(metricsStyles.starterLabel)}>{t('savedViews.title')}</span>
            {savedMetricsViews.map((view) => (
              <div key={view.id} {...stylex.props(metricsStyles.starterRow)}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => handleApplyMetricsSavedView(view)}
                >
                  {view.name}
                </Button>
                <Button
                  type="button"
                  variant={view.pinned_nav ? 'primary' : 'secondary'}
                  aria-pressed={view.pinned_nav}
                  aria-label={
                    view.pinned_nav
                      ? t('savedViews.unpinFromSidebar')
                      : t('savedViews.pinToSidebar')
                  }
                  onClick={() =>
                    void dispatch(
                      togglePinSavedView({
                        id: view.id,
                        target: 'nav',
                        value: !view.pinned_nav,
                      }),
                    )
                  }
                >
                  {view.pinned_nav ? '★Nav' : '☆Nav'}
                </Button>
                <Button
                  type="button"
                  variant={view.pinned_home ? 'primary' : 'secondary'}
                  aria-pressed={view.pinned_home}
                  aria-label={
                    view.pinned_home
                      ? t('savedViews.unpinFromHome')
                      : t('savedViews.pinToHome')
                  }
                  onClick={() =>
                    void dispatch(
                      togglePinSavedView({
                        id: view.id,
                        target: 'home',
                        value: !view.pinned_home,
                      }),
                    )
                  }
                >
                  {view.pinned_home ? '★Home' : '☆Home'}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  aria-label={`${t('savedViews.delete')} ${view.name}`}
                  onClick={() => void dispatch(removeSavedView(view.id))}
                >
                  ×
                </Button>
              </div>
            ))}
            <Input
              aria-label="New metrics view name"
              placeholder={t('savedViews.namePlaceholder')}
              value={newViewName}
              onChange={(e) => setNewViewName(e.target.value)}
            />
            <Button
              type="button"
              variant="secondary"
              disabled={newViewName.trim().length === 0}
              onClick={handleSaveMetricsView}
            >
              {t('savedViews.saveCurrent')}
            </Button>
          </div>
        </div>

        <div {...stylex.props(metricsStyles.toolbar)}>
          <div {...stylex.props(metricsStyles.fieldGroup)}>
            <MetricPicker
              catalog={catalog}
              value={metricName}
              onChange={(id) => dispatch(setMetricName(id))}
              label="Metric"
            />

            <TargetPicker
              targets={availableTargets}
              value={effectiveTargets}
              onChange={handleTargetsChange}
              label="Targets"
            />

            <label {...stylex.props(metricsStyles.label)}>
              <span>Show</span>
              <Select
                aria-label="Aggregation"
                value={aggregation}
                onChange={(e) => dispatch(setAggregation(e.target.value as PromqlAggregation))}
              >
                {AGGREGATION_OPTIONS.map((agg) => (
                  <option key={agg.value} value={agg.value}>
                    {agg.label}
                  </option>
                ))}
              </Select>
            </label>

            <label {...stylex.props(metricsStyles.label)}>
              <span>Group by</span>
              <Select
                aria-label="Group by"
                value={groupBy}
                onChange={(e) => dispatch(setGroupBy(e.target.value as GroupByMode))}
              >
                {GROUP_BY_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </Select>
            </label>

            <div {...stylex.props(metricsStyles.label)}>
              <span>Window</span>
              <div role="group" aria-label="Time window" {...stylex.props(metricsStyles.windowRow)}>
                {TIME_WINDOWS.map((w) => (
                  <Button
                    key={w}
                    type="button"
                    variant={windowRange === w ? 'primary' : 'secondary'}
                    aria-pressed={windowRange === w}
                    onClick={() => dispatch(setWindowRange(w))}
                  >
                    {w}
                  </Button>
                ))}
              </div>
            </div>

            <div {...stylex.props(metricsStyles.toggleRow)}>
              <Button
                type="button"
                variant={comparePrevious ? 'primary' : 'secondary'}
                aria-pressed={comparePrevious}
                onClick={() => dispatch(setComparePrevious(!comparePrevious))}
              >
                Compare to previous period
              </Button>

              <label {...stylex.props(metricsStyles.label)}>
                <span>Auto-refresh</span>
                <Select
                  aria-label="Auto-refresh"
                  value={String(autoRefreshSec)}
                  onChange={(e) =>
                    dispatch(setAutoRefreshSec(Number(e.target.value) as AutoRefreshInterval))
                  }
                >
                  {AUTO_REFRESH_OPTIONS.map((opt) => (
                    <option key={opt.value} value={String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </label>

              <div {...stylex.props(metricsStyles.label)}>
                <span>View</span>
                <div role="group" aria-label="Result view" {...stylex.props(metricsStyles.windowRow)}>
                  <Button
                    type="button"
                    variant={!isTableView ? 'primary' : 'secondary'}
                    aria-pressed={!isTableView}
                    onClick={() => dispatch(setResultView('range'))}
                  >
                    Chart
                  </Button>
                  <Button
                    type="button"
                    variant={isTableView ? 'primary' : 'secondary'}
                    aria-pressed={isTableView}
                    onClick={() => dispatch(setResultView('table'))}
                  >
                    Table
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {windowRange === 'custom' && (
          <div {...stylex.props(metricsStyles.customRangeRow)}>
            <label {...stylex.props(metricsStyles.label)}>
              <span>Start</span>
              <input
                type="datetime-local"
                aria-label="Custom start time"
                value={toDatetimeLocalValue(customStart)}
                onChange={(e) =>
                  dispatch(
                    setCustomRange({
                      start: fromDatetimeLocalValue(e.target.value),
                      end: customEnd,
                    }),
                  )
                }
                {...stylex.props(metricsStyles.dateInput)}
              />
            </label>
            <label {...stylex.props(metricsStyles.label)}>
              <span>End</span>
              <input
                type="datetime-local"
                aria-label="Custom end time"
                value={toDatetimeLocalValue(customEnd)}
                onChange={(e) =>
                  dispatch(
                    setCustomRange({
                      start: customStart,
                      end: fromDatetimeLocalValue(e.target.value),
                    }),
                  )
                }
                {...stylex.props(metricsStyles.dateInput)}
              />
            </label>
          </div>
        )}
      </Card>

      {queryError && (
        <ErrorPanel
          error={queryError}
          onRetry={() => void runQuery()}
          context="Metrics"
        />
      )}

      {loading ? (
        <ChartSkeleton />
      ) : !isTableView ? (
        <Card>
          <div {...stylex.props(metricsStyles.metaRow)}>
            <h3 {...stylex.props(metricsStyles.chartTitle)}>
              {chartHeading} {hostSuffix}
            </h3>
            <span {...stylex.props(metricsStyles.pointCount)}>
              {activeUnit ? `Unit: ${activeUnit}` : metricName}
            </span>
          </div>

          <MetricChart
            points={points}
            matrixSeries={showMatrixOnChart ? matrixSeries : undefined}
            comparisonSeries={comparePrevious ? comparisonSeries : undefined}
            thresholds={thresholds}
            changeMarkers={changeMarkers}
            metricName={metricName}
            unit={activeUnit}
            theme={resolvedTheme}
            onBrushRangeSelect={handleBrushRangeSelect}
            onChartReady={(api) => {
              chartApiRef.current = api;
            }}
          />

          <div {...stylex.props(metricsStyles.actionBar)}>
            <Button type="button" variant="secondary" onClick={handleCreateAlert}>
              Create alert from this
            </Button>
            {availableDashboards.length > 0 && (
              <Select
                aria-label="Target dashboard"
                value={targetDashboardId}
                onChange={(e) => setTargetDashboardId(e.target.value)}
              >
                <option value="">Metrics pins (auto)</option>
                {availableDashboards.map((dash) => (
                  <option key={dash.id} value={dash.id}>
                    {dash.name}
                  </option>
                ))}
              </Select>
            )}
            <Button type="button" variant="secondary" onClick={handleAddToDashboard}>
              Add to dashboard
            </Button>
            <Button type="button" variant="secondary" onClick={handleCopyLink}>
              Copy link
            </Button>
            <Button type="button" variant="secondary" onClick={handleExportCsv}>
              Export CSV
            </Button>
            <Button type="button" variant="secondary" onClick={handleExportPng}>
              Export PNG
            </Button>
            <Button type="button" variant="secondary" onClick={handleOpenRelatedLogs}>
              Open related logs
            </Button>
            {actionFeedback && (
              <span role="status" {...stylex.props(metricsStyles.feedbackBanner)}>
                {actionFeedback}
                {pinnedDashboardId ? (
                  <>
                    {' · '}
                    <a href={`#/dashboards/${encodeURIComponent(pinnedDashboardId)}`}>
                      Open dashboard
                    </a>
                  </>
                ) : null}
              </span>
            )}
          </div>

          <TechnicalDetails
            summary={t('common.showTechnicalDetails')}
            hideSummary={t('common.hideTechnicalDetails')}
          >
            <div>
              {points.length > 0 ? `${points.length} samples` : `${matrixSeries.length} series`} ·
              Metric: {metricName} · PromQL: {promqlExpr}
            </div>
          </TechnicalDetails>
        </Card>
      ) : (
        <Card>
          <div {...stylex.props(metricsStyles.metaRow)}>
            <h3 {...stylex.props(metricsStyles.chartTitle)}>
              {chartHeading} {hostSuffix}
            </h3>
          </div>
          <MetricsTable
            points={points}
            matrixSeries={matrixSeries}
            instantSamples={instantSamples}
            metricName={metricName}
            unit={activeUnit}
          />
          <TechnicalDetails
            summary={t('common.showTechnicalDetails')}
            hideSummary={t('common.hideTechnicalDetails')}
          >
            <div>
              {instantSamples.length > 0
                ? `${instantSamples.length} series`
                : `${matrixSeries.length} series`}{' '}
              · Metric: {metricName} · PromQL: {promqlExpr}
            </div>
          </TechnicalDetails>
        </Card>
      )}

      <PromqlStudio
        open={studioOpen}
        onClose={() => dispatch(setStudioOpen(false))}
        expression={promqlExpr}
        onExpressionChange={(expr) => dispatch(setPromqlExpr(expr))}
        labels={labels}
        seriesList={seriesList}
        resultView={resultView}
        onResultViewChange={(mode) => dispatch(setResultView(mode))}
        onRunQuery={(expr, mode) => void handleRunStudioQuery(expr, mode)}
        running={studioRunning}
        error={typeof queryError === 'string' ? queryError : (queryError?.message ?? null)}
        catalog={catalog}
      />
    </div>
  );
}
