import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type { BlastRadiusResponse, CmdbDiffData, TopologyGraphData } from './topologyApi';

export type TopologyTab = 'map' | 'cmdb-diff';
export type TopologyLayoutName = 'cose' | 'breadthfirst' | 'concentric';
export type TopologyGroupBy = 'none' | 'environment' | 'site' | 'service';
export type TopologyHealthFilter = 'all' | 'healthy' | 'warning' | 'critical' | 'unknown';

export interface TopologyState {
  topology: TopologyGraphData;
  cmdbDiff: CmdbDiffData;
  activeTab: TopologyTab;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  layoutName: TopologyLayoutName;
  searchQuery: string;
  healthFilter: TopologyHealthFilter;
  typeFilter: string;
  environmentFilter: string;
  tagFilter: string;
  groupBy: TopologyGroupBy;
  expandedGroupIds: string[];
  blastRadiusNodeId: string | null;
  blastRadius: BlastRadiusResponse | null;
  activeProblemId: string | null;
  showProblemPath: boolean;
  loading: boolean;
  error: SerializedApiError | string | null;
  lastFetchedAt: number | null;
}

const initialState: TopologyState = {
  topology: { nodes: [], edges: [], incidents: [] },
  cmdbDiff: { monitored_missing_from_cmdb: [], cmdb_unmonitored: [], matched_count: 0 },
  activeTab: 'map',
  selectedNodeId: null,
  selectedEdgeId: null,
  layoutName: 'cose',
  searchQuery: '',
  healthFilter: 'all',
  typeFilter: 'all',
  environmentFilter: 'all',
  tagFilter: '',
  groupBy: 'none',
  expandedGroupIds: [],
  blastRadiusNodeId: null,
  blastRadius: null,
  activeProblemId: null,
  showProblemPath: false,
  loading: true,
  error: null,
  lastFetchedAt: null,
};

export const topologySlice = createSlice({
  name: 'topology',
  initialState,
  reducers: {
    setTopologyLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setTopologyData(
      state,
      action: PayloadAction<{ topology: TopologyGraphData; cmdbDiff: CmdbDiffData }>,
    ) {
      state.topology = action.payload.topology;
      state.cmdbDiff = action.payload.cmdbDiff;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    setTopologyError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.loading = false;
    },
    setActiveTab(state, action: PayloadAction<TopologyTab>) {
      state.activeTab = action.payload;
    },
    setSelectedNodeId(state, action: PayloadAction<string | null>) {
      state.selectedNodeId = action.payload;
      if (action.payload !== null) {
        state.selectedEdgeId = null;
      }
    },
    setSelectedEdgeId(state, action: PayloadAction<string | null>) {
      state.selectedEdgeId = action.payload;
      if (action.payload !== null) {
        state.selectedNodeId = null;
      }
    },
    setLayoutName(state, action: PayloadAction<TopologyLayoutName>) {
      state.layoutName = action.payload;
    },
    setSearchQuery(state, action: PayloadAction<string>) {
      state.searchQuery = action.payload;
    },
    setHealthFilter(state, action: PayloadAction<TopologyHealthFilter>) {
      state.healthFilter = action.payload;
    },
    setTypeFilter(state, action: PayloadAction<string>) {
      state.typeFilter = action.payload;
    },
    setEnvironmentFilter(state, action: PayloadAction<string>) {
      state.environmentFilter = action.payload;
    },
    setTagFilter(state, action: PayloadAction<string>) {
      state.tagFilter = action.payload;
    },
    setGroupBy(state, action: PayloadAction<TopologyGroupBy>) {
      state.groupBy = action.payload;
      state.expandedGroupIds = [];
    },
    toggleExpandedGroup(state, action: PayloadAction<string>) {
      const idx = state.expandedGroupIds.indexOf(action.payload);
      if (idx >= 0) {
        state.expandedGroupIds.splice(idx, 1);
      } else {
        state.expandedGroupIds.push(action.payload);
      }
    },
    setBlastRadius(
      state,
      action: PayloadAction<{ nodeId: string; blastRadius: BlastRadiusResponse }>,
    ) {
      state.blastRadiusNodeId = action.payload.nodeId;
      state.blastRadius = action.payload.blastRadius;
    },
    clearBlastRadius(state) {
      state.blastRadiusNodeId = null;
      state.blastRadius = null;
    },
    setProblemPath(
      state,
      action: PayloadAction<{ problemId: string | null; show?: boolean }>,
    ) {
      state.activeProblemId = action.payload.problemId;
      state.showProblemPath = action.payload.show ?? action.payload.problemId !== null;
    },
    resetFilters(state) {
      state.searchQuery = '';
      state.healthFilter = 'all';
      state.typeFilter = 'all';
      state.environmentFilter = 'all';
      state.tagFilter = '';
    },
    clearSelection(state) {
      state.selectedNodeId = null;
      state.selectedEdgeId = null;
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof topologySlice> {}
}

export const injectedTopologyReducer = topologySlice.injectInto(rootReducer);
export const {
  setTopologyLoading,
  setTopologyData,
  setTopologyError,
  setActiveTab,
  setSelectedNodeId,
  setSelectedEdgeId,
  setLayoutName,
  setSearchQuery,
  setHealthFilter,
  setTypeFilter,
  setEnvironmentFilter,
  setTagFilter,
  setGroupBy,
  toggleExpandedGroup,
  setBlastRadius,
  clearBlastRadius,
  setProblemPath,
  resetFilters,
  clearSelection,
} = topologySlice.actions;
