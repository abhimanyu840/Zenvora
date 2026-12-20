import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  LogEntry,
  LogFacets,
  LogHistogramBucket,
  LogLevel,
  LogSeverity,
  LogsQueryResult,
  LogSummary,
  LogsWindow,
} from './logsApi';
import type { ParsedLogsHashParams } from './logsUtils';

export const MAX_LOG_ENTRIES = 500;
const SAVED_SEARCHES_KEY_PREFIX = 'hb.logs.savedSearches.';

export interface SavedLogSearch {
  id: string;
  name: string;
  hostFilter: string;
  severities: LogLevel[];
  serviceFilter: string;
  sourceFilter: string;
  search: string;
  window: LogsWindow;
  createdAt: string;
}

export interface LogsState {
  entries: LogEntry[];
  hostFilter: string;
  severity: LogSeverity;
  severities: LogLevel[];
  serviceFilter: string;
  sourceFilter: string;
  search: string;
  window: LogsWindow;
  start: string | null;
  end: string | null;
  live: boolean;
  paused: boolean;
  pausedBufferedCount: number;
  summary: LogSummary | null;
  histogram: LogHistogramBucket[];
  facets: LogFacets;
  hasAnyLogs: boolean | null;
  truncated: boolean;
  loading: boolean;
  error: SerializedApiError | string | null;
  lastFetchedAt: number | null;
  savedSearches: SavedLogSearch[];
}

function logEntryKey(entry: LogEntry): string {
  return `${entry.timestamp}|${entry.host_id}|${entry.source ?? ''}|${entry.body}`;
}

function savedSearchesStorageKey(tenantId: string): string {
  const safeTenant = tenantId.trim() || 'default';
  return `${SAVED_SEARCHES_KEY_PREFIX}${safeTenant}`;
}

function readSavedSearches(tenantId: string): SavedLogSearch[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(savedSearchesStorageKey(tenantId));
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is SavedLogSearch =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as SavedLogSearch).id === 'string' &&
        typeof (item as SavedLogSearch).name === 'string',
    );
  } catch {
    return [];
  }
}

function writeSavedSearches(tenantId: string, items: SavedLogSearch[]): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(savedSearchesStorageKey(tenantId), JSON.stringify(items));
  } catch {
    // Ignore storage quota or private browsing failures
  }
}

const initialState: LogsState = {
  entries: [],
  hostFilter: '',
  severity: 'ALL',
  severities: [],
  serviceFilter: '',
  sourceFilter: '',
  search: '',
  window: '1h',
  start: null,
  end: null,
  live: false,
  paused: false,
  pausedBufferedCount: 0,
  summary: null,
  histogram: [],
  facets: { hosts: [], sources: [], services: [] },
  hasAnyLogs: null,
  truncated: false,
  loading: true,
  error: null,
  lastFetchedAt: null,
  savedSearches: [],
};

export const logsSlice = createSlice({
  name: 'logs',
  initialState,
  reducers: {
    setLogsLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setLogsResult(state, action: PayloadAction<LogsQueryResult>) {
      state.entries = action.payload.logs.slice(0, MAX_LOG_ENTRIES);
      state.summary = action.payload.summary;
      state.histogram = action.payload.histogram;
      state.facets = action.payload.facets;
      state.hasAnyLogs = action.payload.has_any_logs;
      state.truncated = action.payload.truncated;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    /** Backward-compatible setter for callers passing a raw LogEntry array. */
    setLogs(state, action: PayloadAction<LogEntry[]>) {
      state.entries = action.payload.slice(0, MAX_LOG_ENTRIES);
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setLogsError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.loading = false;
    },
    appendLiveLogs(state, action: PayloadAction<LogEntry[]>) {
      if (action.payload.length === 0) {
        return;
      }
      const existingKeys = new Set(state.entries.map(logEntryKey));
      const incoming: LogEntry[] = [];
      for (const entry of action.payload) {
        const key = logEntryKey(entry);
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          incoming.push(entry);
        }
      }
      if (incoming.length === 0) {
        return;
      }
      // Keep newest-first order while capping total entries at MAX_LOG_ENTRIES.
      incoming.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
      state.entries = [...incoming, ...state.entries].slice(0, MAX_LOG_ENTRIES);
      state.hasAnyLogs = true;
      state.lastFetchedAt = Date.now();
    },
    incrementPausedBuffer(state, action: PayloadAction<number | undefined>) {
      state.pausedBufferedCount += action.payload ?? 1;
    },
    resetPausedBuffer(state) {
      state.pausedBufferedCount = 0;
    },
    setHostFilter(state, action: PayloadAction<string>) {
      state.hostFilter = action.payload;
    },
    toggleSeverity(state, action: PayloadAction<LogLevel>) {
      const idx = state.severities.indexOf(action.payload);
      if (idx >= 0) {
        state.severities.splice(idx, 1);
      } else {
        state.severities.push(action.payload);
      }
      state.severity = state.severities.length === 1 ? state.severities[0] : 'ALL';
    },
    setSeverities(state, action: PayloadAction<LogLevel[]>) {
      state.severities = Array.from(new Set(action.payload));
      state.severity = state.severities.length === 1 ? state.severities[0] : 'ALL';
    },
    /** Backward-compatible single-severity setter. */
    setLogSeverity(state, action: PayloadAction<LogSeverity>) {
      state.severity = action.payload;
      state.severities = action.payload === 'ALL' ? [] : [action.payload];
    },
    setServiceFilter(state, action: PayloadAction<string>) {
      state.serviceFilter = action.payload;
    },
    setSourceFilter(state, action: PayloadAction<string>) {
      state.sourceFilter = action.payload;
    },
    setLogSearch(state, action: PayloadAction<string>) {
      state.search = action.payload;
    },
    setTimeRange(
      state,
      action: PayloadAction<{ window: LogsWindow; start?: string | null; end?: string | null }>,
    ) {
      state.window = action.payload.window;
      state.start = action.payload.start ?? null;
      state.end = action.payload.end ?? null;
    },
    setLive(state, action: PayloadAction<boolean>) {
      state.live = action.payload;
      if (!action.payload) {
        state.paused = false;
        state.pausedBufferedCount = 0;
      }
    },
    setPaused(state, action: PayloadAction<boolean>) {
      state.paused = action.payload;
      if (!action.payload) {
        state.pausedBufferedCount = 0;
      }
    },
    clearAllFilters(state) {
      state.hostFilter = '';
      state.severity = 'ALL';
      state.severities = [];
      state.serviceFilter = '';
      state.sourceFilter = '';
      state.search = '';
      state.window = '1h';
      state.start = null;
      state.end = null;
    },
    hydrateFiltersFromHash(state, action: PayloadAction<ParsedLogsHashParams>) {
      const p = action.payload;
      if (p.hostFilter !== undefined) {
        state.hostFilter = p.hostFilter;
      }
      if (p.severities !== undefined) {
        state.severities = p.severities;
      }
      if (p.serviceFilter !== undefined) {
        state.serviceFilter = p.serviceFilter;
      }
      if (p.sourceFilter !== undefined) {
        state.sourceFilter = p.sourceFilter;
      }
      if (p.search !== undefined) {
        state.search = p.search;
      }
      if (p.window !== undefined) {
        state.window = p.window;
      }
      if (p.start !== undefined) {
        state.start = p.start;
      }
      if (p.end !== undefined) {
        state.end = p.end;
      }
    },
    loadSavedSearchesForTenant(state, action: PayloadAction<string>) {
      state.savedSearches = readSavedSearches(action.payload);
    },
    saveCurrentSearch(state, action: PayloadAction<{ tenantId: string; name: string }>) {
      const trimmedName = action.payload.name.trim();
      if (!trimmedName) {
        return;
      }
      const entry: SavedLogSearch = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: trimmedName.slice(0, 80),
        hostFilter: state.hostFilter,
        severities: [...state.severities],
        serviceFilter: state.serviceFilter,
        sourceFilter: state.sourceFilter,
        search: state.search,
        window: state.window,
        createdAt: new Date().toISOString(),
      };
      state.savedSearches = [entry, ...state.savedSearches].slice(0, 50);
      writeSavedSearches(action.payload.tenantId, state.savedSearches);
    },
    deleteSavedSearch(state, action: PayloadAction<{ tenantId: string; id: string }>) {
      state.savedSearches = state.savedSearches.filter((s) => s.id !== action.payload.id);
      writeSavedSearches(action.payload.tenantId, state.savedSearches);
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof logsSlice> {}
}

export const injectedLogsReducer = logsSlice.injectInto(rootReducer);
export const {
  setLogsLoading,
  setLogsResult,
  setLogs,
  setLogsError,
  appendLiveLogs,
  incrementPausedBuffer,
  resetPausedBuffer,
  setHostFilter,
  toggleSeverity,
  setSeverities,
  setLogSeverity,
  setServiceFilter,
  setSourceFilter,
  setLogSearch,
  setTimeRange,
  setLive,
  setPaused,
  clearAllFilters,
  hydrateFiltersFromHash,
  loadSavedSearchesForTenant,
  saveCurrentSearch,
  deleteSavedSearch,
} = logsSlice.actions;
