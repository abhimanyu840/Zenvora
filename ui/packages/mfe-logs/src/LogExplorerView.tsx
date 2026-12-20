import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type UIEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  KpiSparkCard,
  PageHeader,
  paginateArray,
  Select,
  StatusPill,
  type ColumnDef,
} from '@zenvora/design-system';
import {
  apiFetch,
  createSavedView,
  openHelpDrawer,
  removeSavedView,
  resolveTheme,
  selectSavedViewsByScope,
  serializeApiError,
  setDataMode,
  togglePinSavedView,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type SavedViewItem,
  useFormatters,
} from '@zenvora/shell';
import {
  fetchLogsQuery,
  streamLogs,
  type LogEntry,
  type LogHistogramBucket,
  type LogLevel,
  type LogsQueryResult,
  type LogsWindow,
} from './logsApi';
import {
  appendLiveLogs,
  clearAllFilters,
  deleteSavedSearch,
  hydrateFiltersFromHash,
  incrementPausedBuffer,
  loadSavedSearchesForTenant,
  MAX_LOG_ENTRIES,
  resetPausedBuffer,
  saveCurrentSearch,
  setHostFilter,
  setLive,
  setLogSearch,
  setLogsError,
  setLogsLoading,
  setLogsResult,
  setPaused,
  setSeverities,
  setServiceFilter,
  setSourceFilter,
  setTimeRange,
  toggleSeverity,
  type SavedLogSearch,
} from './logsSlice';
import {
  AGENT_LOG_SETUP_SNIPPET,
  buildLogsCsv,
  buildLogsHashQuery,
  buildLogsJsonl,
  OTLP_LOG_SETUP_SNIPPET,
  parseLogsHashParams,
  splitHighlightParts,
} from './logsUtils';
import { LogHistogram } from './LogHistogram';
import { LogDetailDrawer } from './LogDetailDrawer';
import { logsStyles } from './logs.stylex';

const LOG_LEVELS: LogLevel[] = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'];
const TIME_WINDOWS: LogsWindow[] = ['15m', '1h', '6h', '24h', 'custom'];
const FLUSH_INTERVAL_MS = 200;
const MAX_FLUSH_BATCH = 100;
const DEBOUNCE_MS = 300;

function generateDemoResult(
  hostFilter: string,
  severities: LogLevel[],
  serviceFilter: string,
  sourceFilter: string,
  search: string,
): LogsQueryResult {
  const templates: Array<{ severity: LogLevel; service: string; source: string; body: string }> = [
    {
      severity: 'FATAL',
      service: 'pg-pooler',
      source: 'systemd:pgbouncer',
      body: 'connection pool exhausted on primary-db-01 (active=200/200, wait_ms=5021)',
    },
    {
      severity: 'ERROR',
      service: 'checkout-api',
      source: 'otlp:checkout-api',
      body: 'upstream timeout calling payment-gateway after 3000ms trace_id=9f81c2a',
    },
    {
      severity: 'WARN',
      service: 'kafka-ingest',
      source: '/var/log/kafka/server.log',
      body: 'consumer lag exceeded threshold partition=4 lag=14820',
    },
    {
      severity: 'INFO',
      service: 'zenvora-agent',
      source: 'syslog',
      body: 'Server check-in received',
    },
    {
      severity: 'DEBUG',
      service: 'auth-proxy',
      source: 'otlp:auth-proxy',
      body: 'token validation completed in 2ms for [REDACTED_EMAIL]',
    },
  ];

  const baseMs = Date.parse('2026-12-06T00:10:00Z');
  const all: LogEntry[] = [];
  const hostsSet = new Set<string>();
  const sourcesSet = new Set<string>();
  const servicesSet = new Set<string>();

  for (let i = 0; i < 120; i += 1) {
    const tpl = templates[i % templates.length];
    const hostSeq = String((i % 10) + 1).padStart(2, '0');
    const host = `prod-core-${hostSeq}`;
    hostsSet.add(host);
    sourcesSet.add(tpl.source);
    servicesSet.add(tpl.service);
    all.push({
      timestamp: new Date(baseMs - i * 15_000).toISOString(),
      host_id: host,
      severity: tpl.severity,
      service: tpl.service,
      source: tpl.source,
      body: `${tpl.body} [seq=${i + 1}]`,
      pii_redacted: tpl.severity === 'DEBUG',
      attributes: {
        'service.name': tpl.service,
        'log.source': tpl.source,
      },
    });
  }

  const hq = hostFilter.trim().toLowerCase();
  const sq = search.trim().toLowerCase();
  const filtered = all.filter((entry) => {
    if (hq && entry.host_id.toLowerCase() !== hq) return false;
    if (severities.length > 0 && !severities.includes(entry.severity.toUpperCase() as LogLevel)) {
      return false;
    }
    if (serviceFilter && entry.service !== serviceFilter) return false;
    if (sourceFilter && entry.source !== sourceFilter) return false;
    if (sq && !entry.body.toLowerCase().includes(sq) && !entry.host_id.toLowerCase().includes(sq)) {
      return false;
    }
    return true;
  });

  let errors = 0;
  let warns = 0;
  const fHosts = new Set<string>();
  const fSources = new Set<string>();
  const bucketMap = new Map<string, LogHistogramBucket>();

  for (const entry of filtered) {
    const upper = entry.severity.toUpperCase();
    if (upper === 'FATAL' || upper === 'ERROR') errors += 1;
    else if (upper === 'WARN') warns += 1;
    fHosts.add(entry.host_id);
    if (entry.source) fSources.add(entry.source);

    const ms = Date.parse(entry.timestamp);
    const bucketIso = new Date(Math.floor(ms / 300_000) * 300_000).toISOString();
    const existing = bucketMap.get(bucketIso) ?? {
      bucket: bucketIso,
      fatal: 0,
      error: 0,
      warn: 0,
      info: 0,
      debug: 0,
      trace: 0,
    };
    if (upper === 'FATAL') existing.fatal += 1;
    else if (upper === 'ERROR') existing.error += 1;
    else if (upper === 'WARN') existing.warn += 1;
    else if (upper === 'INFO') existing.info += 1;
    else if (upper === 'DEBUG') existing.debug += 1;
    else existing.trace += 1;
    bucketMap.set(bucketIso, existing);
  }

  return {
    logs: filtered,
    summary: {
      total: filtered.length,
      errors,
      warns,
      distinct_hosts: fHosts.size,
      distinct_sources: fSources.size,
    },
    has_any_logs: true,
    facets: {
      hosts: Array.from(hostsSet).sort(),
      sources: Array.from(sourcesSet).sort(),
      services: Array.from(servicesSet).sort(),
    },
    histogram: Array.from(bucketMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
    truncated: false,
  };
}

function severityToTone(sev: string): 'crit' | 'warn' | 'info' | 'neutral' {
  const upper = sev.toUpperCase();
  if (upper === 'FATAL' || upper === 'ERROR') return 'crit';
  if (upper === 'WARN') return 'warn';
  if (upper === 'INFO') return 'info';
  return 'neutral';
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function LogExplorerView() {
  const { formatNumber } = useFormatters();
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const userRole = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const logsState = useAppSelector((s) => s.logs);
  const entries = logsState?.entries ?? [];
  const hostFilter = logsState?.hostFilter ?? '';
  const severities = logsState?.severities ?? [];
  const serviceFilter = logsState?.serviceFilter ?? '';
  const sourceFilter = logsState?.sourceFilter ?? '';
  const search = logsState?.search ?? '';
  const logWindow = logsState?.window ?? '1h';
  const start = logsState?.start ?? null;
  const end = logsState?.end ?? null;
  const live = logsState?.live ?? false;
  const paused = logsState?.paused ?? false;
  const pausedBufferedCount = logsState?.pausedBufferedCount ?? 0;
  const summary = logsState?.summary ?? null;
  const histogram = logsState?.histogram ?? [];
  const facets = logsState?.facets ?? { hosts: [], sources: [], services: [] };
  const hasAnyLogs = logsState?.hasAnyLogs ?? null;
  const truncated = logsState?.truncated ?? false;
  const loading = logsState?.loading ?? true;
  const error = logsState?.error ?? null;
  const lastFetchedAt = logsState?.lastFetchedAt ?? null;
  const savedSearches = logsState?.savedSearches ?? [];
  const unifiedLogViews = useAppSelector((s) => selectSavedViewsByScope(s, 'logs'));

  const [selectedEntry, setSelectedEntry] = useState<LogEntry | null>(null);
  const [fallbackHosts, setFallbackHosts] = useState<string[]>([]);
  const [autoScrollPaused, setAutoScrollPaused] = useState(false);
  const [saveFormOpen, setSaveFormOpen] = useState(false);
  const [saveVisibility, setSaveVisibility] = useState<'private' | 'team' | 'workspace'>('private');
  const [saveSharedTeamIds, setSaveSharedTeamIds] = useState<string[]>([]);
  const [savePermissionLevel, setSavePermissionLevel] = useState<'view' | 'edit'>('view');
  const [saveSearchName, setSaveSearchName] = useState('');
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [snippetCopied, setSnippetCopied] = useState<'agent' | 'otlp' | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const liveQueueRef = useRef<LogEntry[]>([]);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const epochRef = useRef(0);
  const queryAbortRef = useRef<AbortController | null>(null);
  const isFirstQueryRef = useRef(true);

  // Hydrate URL hash params on mount & hashchange (U7-02, U7-08)
  useEffect(() => {
    const syncFromHash = () => {
      if (typeof window === 'undefined') {
        return;
      }
      const parsed = parseLogsHashParams(window.location.hash);
      if (Object.keys(parsed).length > 0) {
        dispatch(hydrateFiltersFromHash(parsed));
      }
    };
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, [dispatch]);

  // Load tenant-scoped saved searches
  useEffect(() => {
    dispatch(loadSavedSearchesForTenant(activeTenantId));
  }, [dispatch, activeTenantId]);

  // Fallback host list from /api/v1/hosts when facets.hosts is empty
  useEffect(() => {
    if (dataMode === 'demo' || facets.hosts.length > 0) {
      return;
    }
    const controller = new AbortController();
    void apiFetch<Array<{ host_id: string }> | { hosts?: Array<{ host_id: string }> }>(
      '/api/v1/hosts',
      token,
      { method: 'GET', signal: controller.signal },
    )
      .then((res) => {
        if (controller.signal.aborted) {
          return;
        }
        const list = Array.isArray(res) ? res : Array.isArray(res?.hosts) ? res.hosts : [];
        setFallbackHosts(list.map((h) => h.host_id).filter(Boolean));
      })
      .catch(() => {
        // Non-fatal fallback
      });
    return () => controller.abort();
  }, [dataMode, facets.hosts.length, token]);

  const executeQuery = useCallback(async () => {
    queryAbortRef.current?.abort();
    const controller = new AbortController();
    queryAbortRef.current = controller;

    epochRef.current += 1;
    const currentEpoch = epochRef.current;

    if (dataMode === 'demo') {
      dispatch(
        setLogsResult(
          generateDemoResult(hostFilter, severities, serviceFilter, sourceFilter, search),
        ),
      );
      return;
    }

    dispatch(setLogsLoading(true));
    try {
      const result = await fetchLogsQuery(
        {
          host_id: hostFilter || undefined,
          severity: severities.length > 0 ? severities : 'ALL',
          service: serviceFilter || undefined,
          source: sourceFilter || undefined,
          search: search || undefined,
          window: logWindow,
          start,
          end,
          limit: MAX_LOG_ENTRIES,
        },
        token,
        controller.signal,
      );
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        dispatch(setLogsResult(result));
      }
    } catch (err) {
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        dispatch(setLogsError(serializeApiError(err)));
      }
    }
  }, [
    dataMode,
    dispatch,
    end,
    hostFilter,
    logWindow,
    search,
    serviceFilter,
    severities,
    sourceFilter,
    start,
    token,
  ]);

  // Debounced auto-run on filter/search/time-range changes (U7-03)
  useEffect(() => {
    const delay = isFirstQueryRef.current ? 0 : DEBOUNCE_MS;
    isFirstQueryRef.current = false;

    const timer = window.setTimeout(() => {
      void executeQuery();
    }, delay);

    return () => {
      window.clearTimeout(timer);
    };
  }, [executeQuery]);

  // Abort in-flight query on unmount
  useEffect(() => {
    return () => {
      queryAbortRef.current?.abort();
    };
  }, []);

  // Live SSE streaming + 200ms batched flush (U7-01)
  useEffect(() => {
    if (!live || dataMode === 'demo') {
      return;
    }
    const controller = new AbortController();
    liveQueueRef.current = [];

    const flushTimer = window.setInterval(() => {
      if (pausedRef.current || liveQueueRef.current.length === 0) {
        return;
      }
      const batch = liveQueueRef.current.splice(0, MAX_FLUSH_BATCH);
      if (batch.length > 0) {
        dispatch(appendLiveLogs(batch));
      }
    }, FLUSH_INTERVAL_MS);

    void streamLogs(
      {
        host_id: hostFilter || undefined,
        severity: severities.length > 0 ? severities : undefined,
        service: serviceFilter || undefined,
        source: sourceFilter || undefined,
        search: search || undefined,
      },
      token,
      (batch) => {
        if (batch.length === 0) {
          return;
        }
        const combined = [...batch, ...liveQueueRef.current].slice(0, MAX_LOG_ENTRIES);
        liveQueueRef.current = combined;
        if (pausedRef.current) {
          dispatch(incrementPausedBuffer(batch.length));
        }
      },
      (err) => {
        if (!controller.signal.aborted) {
          dispatch(setLogsError(serializeApiError(err)));
        }
      },
      controller.signal,
    ).catch((err) => {
      if (!controller.signal.aborted) {
        dispatch(setLogsError(serializeApiError(err)));
      }
    });

    return () => {
      controller.abort();
      window.clearInterval(flushTimer);
      liveQueueRef.current = [];
    };
  }, [live, dataMode, hostFilter, severities, serviceFilter, sourceFilter, search, token, dispatch]);

  const handleTogglePause = () => {
    if (paused) {
      if (liveQueueRef.current.length > 0) {
        const pending = liveQueueRef.current.splice(0, MAX_LOG_ENTRIES);
        dispatch(appendLiveLogs(pending));
      }
      dispatch(resetPausedBuffer());
      dispatch(setPaused(false));
    } else {
      dispatch(setPaused(true));
    }
  };

  const handleTableScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!live) {
      return;
    }
    const scrolledAway = e.currentTarget.scrollTop > 24;
    if (scrolledAway !== autoScrollPaused) {
      setAutoScrollPaused(scrolledAway);
    }
  };

  const handleJumpToLatest = () => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    setAutoScrollPaused(false);
  };

  const hostOptions = useMemo(() => {
    const merged = new Set<string>(facets.hosts.length > 0 ? facets.hosts : fallbackHosts);
    if (hostFilter) {
      merged.add(hostFilter);
    }
    return Array.from(merged).sort();
  }, [facets.hosts, fallbackHosts, hostFilter]);

  const serviceOptions = useMemo(() => {
    const merged = new Set<string>(facets.services);
    if (serviceFilter) {
      merged.add(serviceFilter);
    }
    return Array.from(merged).sort();
  }, [facets.services, serviceFilter]);

  const sourceOptions = useMemo(() => {
    const merged = new Set<string>(facets.sources);
    if (sourceFilter) {
      merged.add(sourceFilter);
    }
    return Array.from(merged).sort();
  }, [facets.sources, sourceFilter]);

  const mergedSavedSearches = useMemo(() => {
    const unifiedNames = new Set(unifiedLogViews.map((v) => v.name.toLowerCase()));
    const list: Array<{ id: string; name: string; unified?: SavedViewItem; legacy?: SavedLogSearch }> =
      unifiedLogViews.map((v) => ({
        id: v.id,
        name: v.name,
        unified: v,
        legacy: savedSearches.find((ls) => ls.name.toLowerCase() === v.name.toLowerCase()),
      }));
    for (const ls of savedSearches) {
      if (!unifiedNames.has(ls.name.toLowerCase())) {
        list.push({ id: ls.id, name: ls.name, legacy: ls });
      }
    }
    return list;
  }, [unifiedLogViews, savedSearches]);

  const handleSaveSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = saveSearchName.trim();
    if (!trimmed) {
      return;
    }
    dispatch(saveCurrentSearch({ tenantId: activeTenantId, name: trimmed }));
    void dispatch(
      createSavedView({
        scope: 'logs',
        name: trimmed,
        visibility: saveVisibility,
        shared_team_ids: saveVisibility === 'team' ? saveSharedTeamIds : undefined,
        permission_level: saveVisibility === 'team' ? savePermissionLevel : undefined,
        filters: {
          host: hostFilter,
          severity: severities,
          service: serviceFilter,
          source: sourceFilter,
          search,
          window: logWindow,
          start,
          end,
        },
      }),
    );
    setSaveSearchName('');
    setSaveFormOpen(false);
  };

  const handleApplySavedSearch = (saved: SavedLogSearch) => {
    dispatch(setHostFilter(saved.hostFilter));
    dispatch(setSeverities(saved.severities));
    dispatch(setServiceFilter(saved.serviceFilter));
    dispatch(setSourceFilter(saved.sourceFilter));
    dispatch(setLogSearch(saved.search));
    dispatch(setTimeRange({ window: saved.window, start: null, end: null }));
  };

  const handleApplyUnifiedSavedView = (view: SavedViewItem) => {
    const f = view.filters ?? {};
    const hostVal = typeof f.host === 'string' ? f.host : typeof f.hostFilter === 'string' ? f.hostFilter : '';
    const rawSev = f.severity ?? f.severities;
    const sevList: LogLevel[] = Array.isArray(rawSev)
      ? rawSev
          .map((s) => String(s).toUpperCase())
          .filter((s): s is LogLevel => LOG_LEVELS.includes(s as LogLevel))
      : typeof rawSev === 'string' && rawSev.trim().length > 0
        ? rawSev
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter((s): s is LogLevel => LOG_LEVELS.includes(s as LogLevel))
        : [];
    const svcVal = typeof f.service === 'string' ? f.service : typeof f.serviceFilter === 'string' ? f.serviceFilter : '';
    const srcVal = typeof f.source === 'string' ? f.source : typeof f.sourceFilter === 'string' ? f.sourceFilter : '';
    const searchVal = typeof f.search === 'string' ? f.search : typeof f.q === 'string' ? f.q : '';
    const winRaw = typeof f.window === 'string' ? f.window : '1h';
    const winVal: LogsWindow = TIME_WINDOWS.includes(winRaw as LogsWindow)
      ? (winRaw as LogsWindow)
      : '1h';
    const startVal = typeof f.start === 'string' ? f.start : null;
    const endVal = typeof f.end === 'string' ? f.end : null;

    dispatch(setHostFilter(hostVal));
    dispatch(setSeverities(sevList));
    dispatch(setServiceFilter(svcVal));
    dispatch(setSourceFilter(srcVal));
    dispatch(setLogSearch(searchVal));
    dispatch(setTimeRange({ window: winVal, start: startVal, end: endVal }));
  };

  const handleExport = (format: 'csv' | 'jsonl') => {
    if (format === 'csv') {
      triggerDownload('logs.csv', buildLogsCsv(entries), 'text/csv;charset=utf-8');
    } else {
      triggerDownload(
        'logs.jsonl',
        buildLogsJsonl(entries),
        'application/x-ndjson;charset=utf-8',
      );
    }
    const totalMatched = summary?.total ?? entries.length;
    if (truncated || totalMatched > entries.length || entries.length >= MAX_LOG_ENTRIES) {
      setExportNotice(
        t('logs.exportLimitNotice', {
          exported: entries.length,
          total: totalMatched,
          limit: MAX_LOG_ENTRIES,
        }),
      );
    } else {
      setExportNotice(null);
    }
  };

  const handleCopyLink = async () => {
    const hash = buildLogsHashQuery({
      hostFilter,
      severities,
      serviceFilter,
      sourceFilter,
      search,
      window: logWindow,
      start,
      end,
    });
    if (typeof window !== 'undefined') {
      window.location.hash = hash;
      const fullUrl = `${window.location.origin}${window.location.pathname}${hash}`;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(fullUrl);
        } catch {
          // Ignore clipboard errors in restricted environments
        }
      }
    }
    setLinkCopied(true);
    window.setTimeout(() => setLinkCopied(false), 2000);
  };

  const handleCopySnippet = async (kind: 'agent' | 'otlp', snippet: string) => {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(snippet);
      } catch {
        // Ignore clipboard errors
      }
    }
    setSnippetCopied(kind);
    window.setTimeout(() => setSnippetCopied(null), 2000);
  };

  const columns = useMemo<ColumnDef<LogEntry>[]>(
    () => [
      {
        accessorKey: 'timestamp',
        header: 'Timestamp',
        size: 200,
        cell: ({ row }) => (
          <span {...stylex.props(logsStyles.mono)}>{row.original.timestamp}</span>
        ),
      },
      {
        accessorKey: 'host_id',
        header: 'Host',
        size: 160,
        cell: ({ row }) => (
          <span {...stylex.props(logsStyles.mono)}>{row.original.host_id}</span>
        ),
      },
      {
        accessorKey: 'severity',
        header: 'Severity',
        size: 120,
        cell: ({ row }) => {
          const sev = row.original.severity.toUpperCase();
          return (
            <StatusPill
              tone={severityToTone(sev)}
              label={sev}
              pulse={sev === 'FATAL' || sev === 'ERROR'}
            />
          );
        },
      },
      {
        accessorKey: 'source',
        header: 'Source',
        size: 140,
        cell: ({ row }) => (
          <span {...stylex.props(logsStyles.mono)}>
            {row.original.source || row.original.service || '—'}
          </span>
        ),
      },
      {
        accessorKey: 'body',
        header: 'Message',
        cell: ({ row }) => {
          const parts = splitHighlightParts(row.original.body, search);
          const isMasked = Boolean(row.original.pii_redacted || row.original.attributes_redacted);
          return (
            <div {...stylex.props(logsStyles.actionGroup)}>
              {isMasked ? <Badge tone="warn">Masked</Badge> : null}
              <span {...stylex.props(logsStyles.bodyCell)}>
                {parts.map((part, idx) =>
                  part.match ? (
                    <mark key={idx} {...stylex.props(logsStyles.highlightMark)}>
                      {part.text}
                    </mark>
                  ) : (
                    part.text
                  ),
                )}
              </span>
            </div>
          );
        },
      },
    ],
    [search],
  );

  return (
    <div {...stylex.props(logsStyles.stack)}>
      <PageHeader
        title={t('nav.logs')}
        description={t('pages.logs.description')}
        secondaryControls={<FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />}
        helpTo="/help/glossary"
        onInContextHelpClick={() => dispatch(openHelpDrawer('logs'))}
      />

      {summary ? (
        <div {...stylex.props(logsStyles.kpiStrip)}>
          <KpiSparkCard
            label={t('logs.kpiTotal')}
            value={formatNumber(summary.total)}
            delta={dataMode === 'demo' ? 'Demo Stream' : t('common.history')}
            deltaTone="neutral"
            icon="logs"
          />
          <KpiSparkCard
            label={t('logs.kpiErrors')}
            value={formatNumber(summary.errors)}
            deltaTone={summary.errors > 0 ? 'crit' : 'ok'}
          />
          <KpiSparkCard
            label={t('logs.kpiWarns')}
            value={formatNumber(summary.warns)}
            deltaTone={summary.warns > 0 ? 'warn' : 'ok'}
          />
          <KpiSparkCard
            label={t('logs.kpiHosts')}
            value={formatNumber(summary.distinct_hosts)}
            deltaTone="neutral"
          />
          <KpiSparkCard
            label={t('logs.kpiSources')}
            value={formatNumber(summary.distinct_sources)}
            deltaTone="neutral"
          />
        </div>
      ) : null}

      <Card>
        <div {...stylex.props(logsStyles.toolbarStack)}>
          <div {...stylex.props(logsStyles.toolbar)}>
            <label {...stylex.props(logsStyles.label, logsStyles.searchField)}>
              <span>Search</span>
              <Input
                aria-label="Log Search"
                value={search}
                onChange={(e) => dispatch(setLogSearch(e.target.value))}
                placeholder={t('logs.searchPlaceholder')}
              />
            </label>

            <label {...stylex.props(logsStyles.label)}>
              <span>{t('logs.hostFilter')}</span>
              <Select
                aria-label={t('logs.hostFilter')}
                value={hostFilter}
                onChange={(e) => dispatch(setHostFilter(e.target.value))}
              >
                <option value="">{t('logs.allHosts')}</option>
                {hostOptions.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </Select>
            </label>

            <label {...stylex.props(logsStyles.label)}>
              <span>{t('logs.serviceFilter')}</span>
              <Select
                aria-label={t('logs.serviceFilter')}
                value={serviceFilter}
                onChange={(e) => dispatch(setServiceFilter(e.target.value))}
              >
                <option value="">{t('logs.allServices')}</option>
                {serviceOptions.map((svc) => (
                  <option key={svc} value={svc}>
                    {svc}
                  </option>
                ))}
              </Select>
            </label>

            <label {...stylex.props(logsStyles.label)}>
              <span>{t('logs.sourceFilter')}</span>
              <Select
                aria-label={t('logs.sourceFilter')}
                value={sourceFilter}
                onChange={(e) => dispatch(setSourceFilter(e.target.value))}
              >
                <option value="">{t('logs.allSources')}</option>
                {sourceOptions.map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
              </Select>
            </label>

            <label {...stylex.props(logsStyles.label)}>
              <span>{t('logs.timeRange')}</span>
              <Select
                aria-label={t('logs.timeRange')}
                value={logWindow}
                onChange={(e) =>
                  dispatch(
                    setTimeRange({
                      window: e.target.value as LogsWindow,
                      start: null,
                      end: null,
                    }),
                  )
                }
              >
                {TIME_WINDOWS.map((win) => (
                  <option key={win} value={win}>
                    {win}
                  </option>
                ))}
              </Select>
            </label>
          </div>

          <div {...stylex.props(logsStyles.toolbarActions)}>
            <div {...stylex.props(logsStyles.chipRow)} role="group" aria-label="Severity filters">
              {LOG_LEVELS.map((level) => {
                const active = severities.includes(level);
                return (
                  <button
                    key={level}
                    type="button"
                    aria-pressed={active}
                    onClick={() => dispatch(toggleSeverity(level))}
                    {...stylex.props(
                      logsStyles.severityChip,
                      active && logsStyles.severityChipActive,
                    )}
                  >
                    {level}
                  </button>
                );
              })}
            </div>

            <div {...stylex.props(logsStyles.actionGroup)}>
              <Button
                type="button"
                variant={live ? 'primary' : 'secondary'}
                aria-pressed={live}
                onClick={() => dispatch(setLive(!live))}
              >
                {t('logs.live')}
              </Button>
              {live ? (
                <Button type="button" variant="secondary" onClick={handleTogglePause}>
                  {paused ? t('logs.resume') : t('logs.pause')}
                </Button>
              ) : null}
              {live && paused && pausedBufferedCount > 0 ? (
                <Badge tone="neutral">
                  {t('logs.pausedBuffered', { count: pausedBufferedCount })}
                </Badge>
              ) : null}
              <Button type="button" variant="secondary" onClick={() => void executeQuery()}>
                {t('logs.refresh')}
              </Button>
              <Button type="button" variant="secondary" onClick={() => handleExport('csv')}>
                {t('logs.exportCsv')}
              </Button>
              <Button type="button" variant="secondary" onClick={() => handleExport('jsonl')}>
                {t('logs.exportJsonl')}
              </Button>
              <Button type="button" variant="secondary" onClick={() => void handleCopyLink()}>
                {linkCopied ? t('logs.linkCopied') : t('logs.copyLink')}
              </Button>
            </div>
          </div>

          <div {...stylex.props(logsStyles.savedSearchBar)}>
            <span {...stylex.props(logsStyles.savedSearchLabel)}>{t('logs.savedSearches')}:</span>
            {mergedSavedSearches.map((entry) => (
              <span key={entry.id} {...stylex.props(logsStyles.savedSearchPill)}>
                <button
                  type="button"
                  onClick={() => {
                    if (entry.unified) {
                      handleApplyUnifiedSavedView(entry.unified);
                    } else if (entry.legacy) {
                      handleApplySavedSearch(entry.legacy);
                    }
                  }}
                  {...stylex.props(logsStyles.savedSearchBtn)}
                >
                  {entry.name}
                </button>
                {entry.unified ? (
                  <>
                    <button
                      type="button"
                      aria-pressed={entry.unified.pinned_nav}
                      aria-label={
                        entry.unified.pinned_nav
                          ? t('savedViews.unpinFromSidebar')
                          : t('savedViews.pinToSidebar')
                      }
                      title={
                        entry.unified.pinned_nav
                          ? t('savedViews.unpinFromSidebar')
                          : t('savedViews.pinToSidebar')
                      }
                      onClick={() => {
                        if (!entry.unified) return;
                        void dispatch(
                          togglePinSavedView({
                            id: entry.unified.id,
                            target: 'nav',
                            value: !entry.unified.pinned_nav,
                          }),
                        );
                      }}
                      {...stylex.props(logsStyles.savedSearchBtn)}
                    >
                      {entry.unified.pinned_nav ? '★Nav' : '☆Nav'}
                    </button>
                    <button
                      type="button"
                      aria-pressed={entry.unified.pinned_home}
                      aria-label={
                        entry.unified.pinned_home
                          ? t('savedViews.unpinFromHome')
                          : t('savedViews.pinToHome')
                      }
                      title={
                        entry.unified.pinned_home
                          ? t('savedViews.unpinFromHome')
                          : t('savedViews.pinToHome')
                      }
                      onClick={() => {
                        if (!entry.unified) return;
                        void dispatch(
                          togglePinSavedView({
                            id: entry.unified.id,
                            target: 'home',
                            value: !entry.unified.pinned_home,
                          }),
                        );
                      }}
                      {...stylex.props(logsStyles.savedSearchBtn)}
                    >
                      {entry.unified.pinned_home ? '★Home' : '☆Home'}
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  aria-label={t('logs.deleteSavedSearch')}
                  onClick={() => {
                    if (entry.unified) {
                      void dispatch(removeSavedView(entry.unified.id));
                    }
                    if (entry.legacy) {
                      dispatch(deleteSavedSearch({ tenantId: activeTenantId, id: entry.legacy.id }));
                    }
                  }}
                  {...stylex.props(logsStyles.savedSearchDeleteBtn)}
                >
                  ×
                </button>
              </span>
            ))}
            {saveFormOpen ? (
              <form onSubmit={handleSaveSearchSubmit} {...stylex.props(logsStyles.saveSearchForm)}>
                <Input
                  aria-label={t('logs.savedSearchNamePrompt')}
                  value={saveSearchName}
                  onChange={(e) => setSaveSearchName(e.target.value)}
                  placeholder={t('logs.savedSearchNamePrompt')}
                />
                <Select
                  aria-label="View visibility"
                  value={saveVisibility}
                  onChange={(e) =>
                    setSaveVisibility(e.target.value as 'private' | 'team' | 'workspace')
                  }
                >
                  <option value="private">Private</option>
                  <option value="team">Team</option>
                  <option value="workspace">Workspace</option>
                </Select>
                {saveVisibility === 'team' ? (
                  <>
                    <Select
                      aria-label="Team permission level"
                      value={savePermissionLevel}
                      onChange={(e) =>
                        setSavePermissionLevel(e.target.value as 'view' | 'edit')
                      }
                    >
                      <option value="view">View</option>
                      <option value="edit">Edit</option>
                    </Select>
                    <Input
                      aria-label="Shared team IDs"
                      placeholder="team-sre, team-platform"
                      value={saveSharedTeamIds.join(', ')}
                      onChange={(e) =>
                        setSaveSharedTeamIds(
                          e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        )
                      }
                    />
                  </>
                ) : null}
                <Button type="submit" variant="primary">
                  Save
                </Button>
                <Button type="button" variant="secondary" onClick={() => setSaveFormOpen(false)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <Button type="button" variant="secondary" onClick={() => setSaveFormOpen(true)}>
                {t('logs.saveSearch')}
              </Button>
            )}
          </div>
        </div>
      </Card>

      {exportNotice ? (
        <div role="status" {...stylex.props(logsStyles.noticeBanner)}>
          <span>{exportNotice}</span>
          <Button type="button" variant="secondary" onClick={() => setExportNotice(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {live && autoScrollPaused ? (
        <div {...stylex.props(logsStyles.liveBanner)}>
          <span>{t('logs.liveOn')}</span>
          <Button type="button" variant="primary" onClick={handleJumpToLatest}>
            {t('logs.jumpToLatest')}
          </Button>
        </div>
      ) : null}

      <LogHistogram
        buckets={histogram}
        theme={resolvedTheme}
        activeStart={start}
        activeEnd={end}
        onSelectBucket={(bucketStart, bucketEnd, sev) => {
          dispatch(setTimeRange({ window: 'custom', start: bucketStart, end: bucketEnd }));
          if (sev) {
            dispatch(setSeverities([sev]));
          }
        }}
        onClearBucket={() =>
          dispatch(setTimeRange({ window: '1h', start: null, end: null }))
        }
      />

      {error ? (
        <ErrorPanel error={error} onRetry={() => void executeQuery()} context="Log Stream" />
      ) : !loading && hasAnyLogs === false ? (
        <Card>
          <EmptyState
            icon="logs"
            title={t('logs.noLogsCollectedTitle')}
            description={t('logs.noLogsCollectedDesc')}
            primaryAction={
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  window.location.hash = '#/integrations?wizard=add-server';
                }}
              >
                {t('logs.enableLogCollection')}
              </Button>
            }
            secondaryAction={
              <Button type="button" onClick={() => dispatch(openHelpDrawer('logs'))}>
                {t('emptyStates.logs.secondaryAction')}
              </Button>
            }
            sampleAction={
              dataMode !== 'demo' ? (
                <Button type="button" onClick={() => dispatch(setDataMode('demo'))}>
                  {t('emptyStates.logs.sampleAction')}
                </Button>
              ) : undefined
            }
          />
          <div {...stylex.props(logsStyles.setupSnippets)}>
            <div {...stylex.props(logsStyles.snippetCard)}>
              <div {...stylex.props(logsStyles.snippetHeader)}>
                <span>{t('logs.agentConfigLabel')}</span>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleCopySnippet('agent', AGENT_LOG_SETUP_SNIPPET)}
                >
                  {snippetCopied === 'agent' ? t('logs.copied') : t('logs.copySnippet')}
                </Button>
              </div>
              <pre {...stylex.props(logsStyles.drawerJson)}>{AGENT_LOG_SETUP_SNIPPET}</pre>
            </div>
            <div {...stylex.props(logsStyles.snippetCard)}>
              <div {...stylex.props(logsStyles.snippetHeader)}>
                <span>{t('logs.otlpConfigLabel')}</span>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleCopySnippet('otlp', OTLP_LOG_SETUP_SNIPPET)}
                >
                  {snippetCopied === 'otlp' ? t('logs.copied') : t('logs.copySnippet')}
                </Button>
              </div>
              <pre {...stylex.props(logsStyles.drawerJson)}>{OTLP_LOG_SETUP_SNIPPET}</pre>
            </div>
          </div>
        </Card>
      ) : !loading && entries.length === 0 ? (
        <Card>
          <EmptyState
            icon="logs"
            title={t('logs.noMatchingLogsTitle')}
            description={t('logs.noMatchingLogsDesc')}
            primaryAction={
              <Button
                type="button"
                variant="primary"
                onClick={() => dispatch(clearAllFilters())}
              >
                {t('logs.clearFilters')}
              </Button>
            }
          />
        </Card>
      ) : (
        <DataTable
          label="Log records"
          columns={columns}
          queryKey={[
            'logs-table',
            dataMode,
            hostFilter,
            severities.join(','),
            serviceFilter,
            sourceFilter,
            search,
            logWindow,
            start ?? '',
            end ?? '',
            entries.length,
          ]}
          fetchPage={(page) => Promise.resolve(paginateArray(entries, page, 50))}
          initialPage={!loading ? paginateArray(entries, 0, 50) : undefined}
          enabled={!loading}
          isLoading={loading}
          height={520}
          rowHeight={44}
          virtualize={true}
          initialSkeletonRows={8}
          nextPageSkeletonRows={4}
          getRowId={(entry, idx) => `${entry.timestamp}-${entry.host_id}-${idx}`}
          onRowActivate={(entry) => setSelectedEntry(entry)}
          onScroll={handleTableScroll}
          scrollContainerRef={scrollContainerRef}
          emptyMessage={t('logs.noMatchingLogsTitle')}
        />
      )}

      <LogDetailDrawer
        entry={selectedEntry}
        onClose={() => setSelectedEntry(null)}
        role={userRole}
        token={token}
        dataMode={dataMode}
      />
    </div>
  );
}
