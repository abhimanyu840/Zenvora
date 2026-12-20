import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type { HostSummary, HostType } from './hostsApi';

export type HostsGroupBy = 'none' | 'tag' | 'site' | 'environment';

export interface HostsFilters {
  status: 'all' | HostSummary['status'];
  type: 'all' | HostType;
  os: string;
  tag: string;
  group: string;
  source: string;
  hasOpenProblem: boolean;
  outdatedAgents: boolean;
  groupBy: HostsGroupBy;
}

export const DEFAULT_HOSTS_FILTERS: HostsFilters = {
  status: 'all',
  type: 'all',
  os: '',
  tag: '',
  group: '',
  source: '',
  hasOpenProblem: false,
  outdatedAgents: false,
  groupBy: 'none',
};

export interface HostsState {
  hosts: HostSummary[];
  search: string;
  filters: HostsFilters;
  loading: boolean;
  error: SerializedApiError | string | null;
  lastFetchedAt: number | null;
}

const initialState: HostsState = {
  hosts: [],
  search: '',
  filters: { ...DEFAULT_HOSTS_FILTERS },
  loading: true,
  error: null,
  lastFetchedAt: null,
};

export const hostsSlice = createSlice({
  name: 'hosts',
  initialState,
  reducers: {
    setHostsLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setHosts(state, action: PayloadAction<HostSummary[]>) {
      state.hosts = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setHostsError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.loading = false;
    },
    setHostsSearch(state, action: PayloadAction<string>) {
      state.search = action.payload;
    },
    setHostsFilters(state, action: PayloadAction<Partial<HostsFilters>>) {
      state.filters = { ...state.filters, ...action.payload };
    },
    resetHostsFilters(state) {
      state.filters = { ...DEFAULT_HOSTS_FILTERS };
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof hostsSlice> {}
}

export const injectedHostsReducer = hostsSlice.injectInto(rootReducer);
export const {
  setHostsLoading,
  setHosts,
  setHostsError,
  setHostsSearch,
  setHostsFilters,
  resetHostsFilters,
} = hostsSlice.actions;
