import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  Incident,
  IncidentSeverity,
  IncidentStatus,
  IncidentsSummary,
  SavedProblemView,
} from './incidentsApi';

function storageKeyForTenant(tenantId?: string): string {
  const safeTenant = (tenantId ?? '').trim() || 'default';
  return `hb.problems.savedViews.${safeTenant}`;
}

function loadSavedViews(tenantId?: string): SavedProblemView[] {
  try {
    if (typeof localStorage === 'undefined') {
      return [];
    }
    const raw = localStorage.getItem(storageKeyForTenant(tenantId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is SavedProblemView =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as SavedProblemView).id === 'string' &&
        typeof (item as SavedProblemView).name === 'string',
    );
  } catch {
    return [];
  }
}

function persistSavedViews(views: SavedProblemView[], tenantId?: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKeyForTenant(tenantId), JSON.stringify(views));
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface IncidentsState {
  incidents: Incident[];
  summary: IncidentsSummary | null;
  selectedIds: string[];
  statusFilter: 'all' | IncidentStatus;
  severityFilter: 'all' | IncidentSeverity;
  ownerFilter: string;
  searchQuery: string;
  savedViews: SavedProblemView[];
  loadedTenantId: string;
  activeViewId: string | null;
  loading: boolean;
  error: SerializedApiError | string | null;
  lastFetchedAt: number | null;
}

const initialState: IncidentsState = {
  incidents: [],
  summary: null,
  selectedIds: [],
  statusFilter: 'all',
  severityFilter: 'all',
  ownerFilter: '',
  searchQuery: '',
  savedViews: loadSavedViews('default'),
  loadedTenantId: 'default',
  activeViewId: null,
  loading: true,
  error: null,
  lastFetchedAt: null,
};

export const incidentsSlice = createSlice({
  name: 'incidents',
  initialState,
  reducers: {
    setIncidentsLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setIncidents(state, action: PayloadAction<Incident[]>) {
      state.incidents = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setIncidentsSummary(state, action: PayloadAction<IncidentsSummary | null>) {
      state.summary = action.payload;
    },
    patchIncident(state, action: PayloadAction<Incident>) {
      const idx = state.incidents.findIndex((i) => i.id === action.payload.id);
      if (idx >= 0) {
        state.incidents[idx] = action.payload;
      }
    },
    toggleSelectIncident(state, action: PayloadAction<string>) {
      const id = action.payload;
      if (state.selectedIds.includes(id)) {
        state.selectedIds = state.selectedIds.filter((item) => item !== id);
      } else {
        state.selectedIds.push(id);
      }
    },
    setSelectedIncidents(state, action: PayloadAction<string[]>) {
      state.selectedIds = action.payload;
    },
    setStatusFilter(state, action: PayloadAction<'all' | IncidentStatus>) {
      state.statusFilter = action.payload;
      state.activeViewId = null;
    },
    setSeverityFilter(state, action: PayloadAction<'all' | IncidentSeverity>) {
      state.severityFilter = action.payload;
      state.activeViewId = null;
    },
    setOwnerFilter(state, action: PayloadAction<string>) {
      state.ownerFilter = action.payload;
      state.activeViewId = null;
    },
    setSearchQuery(state, action: PayloadAction<string>) {
      state.searchQuery = action.payload;
      state.activeViewId = null;
    },
    loadTenantProblemViews(state, action: PayloadAction<string>) {
      const tenantId = (action.payload || '').trim() || 'default';
      state.loadedTenantId = tenantId;
      state.savedViews = loadSavedViews(tenantId);
      state.activeViewId = null;
    },
    saveProblemView(state, action: PayloadAction<{ name: string; tenantId?: string }>) {
      const trimmed = action.payload.name.trim();
      if (!trimmed) {
        return;
      }
      const tenantId = (action.payload.tenantId ?? state.loadedTenantId).trim() || 'default';
      state.loadedTenantId = tenantId;
      const view: SavedProblemView = {
        id: `view-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmed,
        statusFilter: state.statusFilter,
        severityFilter: state.severityFilter,
        ownerFilter: state.ownerFilter,
        searchQuery: state.searchQuery,
      };
      state.savedViews.push(view);
      state.activeViewId = view.id;
      persistSavedViews(state.savedViews, tenantId);
    },
    deleteProblemView(state, action: PayloadAction<string | { id: string; tenantId?: string }>) {
      const id = typeof action.payload === 'string' ? action.payload : action.payload.id;
      const tenantId =
        (typeof action.payload === 'string' ? state.loadedTenantId : action.payload.tenantId ?? state.loadedTenantId).trim() ||
        'default';
      state.loadedTenantId = tenantId;
      state.savedViews = state.savedViews.filter((v) => v.id !== id);
      if (state.activeViewId === id) {
        state.activeViewId = null;
      }
      persistSavedViews(state.savedViews, tenantId);
    },
    applySavedView(state, action: PayloadAction<string>) {
      const view = state.savedViews.find((v) => v.id === action.payload);
      if (!view) {
        return;
      }
      state.statusFilter = view.statusFilter;
      state.severityFilter = view.severityFilter;
      state.ownerFilter = view.ownerFilter;
      state.searchQuery = view.searchQuery;
      state.activeViewId = view.id;
    },
    setIncidentsError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.loading = false;
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof incidentsSlice> {}
}

export const injectedIncidentsReducer = incidentsSlice.injectInto(rootReducer);
export const {
  setIncidentsLoading,
  setIncidents,
  setIncidentsSummary,
  patchIncident,
  toggleSelectIncident,
  setSelectedIncidents,
  setStatusFilter,
  setSeverityFilter,
  setOwnerFilter,
  setSearchQuery,
  loadTenantProblemViews,
  saveProblemView,
  deleteProblemView,
  applySavedView,
  setIncidentsError,
} = incidentsSlice.actions;
