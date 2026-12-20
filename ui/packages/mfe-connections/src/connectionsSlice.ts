import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  AgentFootprintSummary,
  AiEngineConfig,
  ConnectorConfig,
  DataSourceConnection,
  EnrolledAgent,
  EnrollmentTokenRecord,
  JsonIngestEndpoint,
  MappingProfile,
  NotificationChannel,
  PollTarget,
  RetentionPolicy,
} from './connectionsApi';

export type ConnectionsTab =
  | 'servers'
  | 'network'
  | 'cloud'
  | 'tools'
  | 'custom'
  | 'notifications'
  | 'ai'
  | 'storage_sources'
  | 'storage';

export interface ConnectionsPartialError {
  source: string;
  error: SerializedApiError;
}

export interface ConnectionsState {
  activeTab: ConnectionsTab;
  sources: DataSourceConnection[];
  connectors: ConnectorConfig[];
  profiles: MappingProfile[];
  selectedProfileId: string | null;
  pollTargets: PollTarget[];
  jsonEndpoints: JsonIngestEndpoint[];
  enrollmentTokens: EnrollmentTokenRecord[];
  enrolledAgents: EnrolledAgent[];
  aiEngine: AiEngineConfig | null;
  agentFootprint: AgentFootprintSummary | null;
  notificationChannels: NotificationChannel[];
  secretRefs: string[];
  retentionPolicy: RetentionPolicy | null;
  requestEpoch: number;
  loading: boolean;
  error: SerializedApiError | string | null;
  partialErrors: ConnectionsPartialError[];
  lastFetchedAt: number | null;
}

const initialState: ConnectionsState = {
  activeTab: 'servers',
  sources: [],
  connectors: [],
  profiles: [],
  selectedProfileId: null,
  pollTargets: [],
  jsonEndpoints: [],
  enrollmentTokens: [],
  enrolledAgents: [],
  aiEngine: null,
  agentFootprint: null,
  notificationChannels: [],
  secretRefs: [],
  retentionPolicy: null,
  requestEpoch: 0,
  loading: false,
  error: null,
  partialErrors: [],
  lastFetchedAt: null,
};

export const connectionsSlice = createSlice({
  name: 'connections',
  initialState,
  reducers: {
    setActiveTab(state, action: PayloadAction<ConnectionsTab>) {
      state.activeTab = action.payload;
    },
    setSelectedProfileId(state, action: PayloadAction<string | null>) {
      state.selectedProfileId = action.payload;
    },
    setConnectionsLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setConnectionsError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.partialErrors = [];
      state.loading = false;
    },
    bumpRequestEpoch(state) {
      state.requestEpoch += 1;
    },
    setConnectionsData(
      state,
      action: PayloadAction<
        Partial<
          Pick<
            ConnectionsState,
            | 'sources'
            | 'connectors'
            | 'profiles'
            | 'selectedProfileId'
            | 'pollTargets'
            | 'jsonEndpoints'
            | 'enrollmentTokens'
            | 'enrolledAgents'
            | 'aiEngine'
            | 'agentFootprint'
            | 'notificationChannels'
            | 'secretRefs'
            | 'retentionPolicy'
            | 'partialErrors'
          >
        >
      >,
    ) {
      if (action.payload.sources !== undefined) state.sources = action.payload.sources;
      if (action.payload.connectors !== undefined) state.connectors = action.payload.connectors;
      if (action.payload.profiles !== undefined) state.profiles = action.payload.profiles;
      if (action.payload.selectedProfileId !== undefined) {
        state.selectedProfileId = action.payload.selectedProfileId;
      }
      if (action.payload.pollTargets !== undefined) state.pollTargets = action.payload.pollTargets;
      if (action.payload.jsonEndpoints !== undefined) {
        state.jsonEndpoints = action.payload.jsonEndpoints;
      }
      if (action.payload.enrollmentTokens !== undefined) {
        state.enrollmentTokens = action.payload.enrollmentTokens;
      }
      if (action.payload.enrolledAgents !== undefined) {
        state.enrolledAgents = action.payload.enrolledAgents;
      }
      if (action.payload.aiEngine !== undefined) state.aiEngine = action.payload.aiEngine;
      if (action.payload.agentFootprint !== undefined) {
        state.agentFootprint = action.payload.agentFootprint;
      }
      if (action.payload.notificationChannels !== undefined) {
        state.notificationChannels = action.payload.notificationChannels;
      }
      if (action.payload.secretRefs !== undefined) {
        state.secretRefs = action.payload.secretRefs;
      }
      if (action.payload.retentionPolicy !== undefined) {
        state.retentionPolicy = action.payload.retentionPolicy;
      }
      state.partialErrors = action.payload.partialErrors ?? [];
      state.lastFetchedAt = Date.now();
      state.loading = false;
      state.error = null;
    },
    setSources(state, action: PayloadAction<DataSourceConnection[]>) {
      state.sources = action.payload;
      state.loading = false;
      state.error = null;
    },
    setConnectors(state, action: PayloadAction<ConnectorConfig[]>) {
      state.connectors = action.payload;
      state.loading = false;
      state.error = null;
    },
    setProfiles(state, action: PayloadAction<MappingProfile[]>) {
      state.profiles = action.payload;
      state.loading = false;
      state.error = null;
    },
    setPollTargets(state, action: PayloadAction<PollTarget[]>) {
      state.pollTargets = action.payload;
      state.loading = false;
      state.error = null;
    },
    setJsonEndpoints(state, action: PayloadAction<JsonIngestEndpoint[]>) {
      state.jsonEndpoints = action.payload;
      state.loading = false;
      state.error = null;
    },
    setEnrollmentTokens(state, action: PayloadAction<EnrollmentTokenRecord[]>) {
      state.enrollmentTokens = action.payload;
      state.loading = false;
      state.error = null;
    },
    setEnrolledAgents(state, action: PayloadAction<EnrolledAgent[]>) {
      state.enrolledAgents = action.payload;
      state.loading = false;
      state.error = null;
    },
    setAiEngine(state, action: PayloadAction<AiEngineConfig | null>) {
      state.aiEngine = action.payload;
      state.loading = false;
      state.error = null;
    },
    setAgentFootprint(state, action: PayloadAction<AgentFootprintSummary | null>) {
      state.agentFootprint = action.payload;
    },
    setNotificationChannels(state, action: PayloadAction<NotificationChannel[]>) {
      state.notificationChannels = action.payload;
      state.loading = false;
      state.error = null;
    },
    setSecretRefs(state, action: PayloadAction<string[]>) {
      state.secretRefs = action.payload;
    },
    setRetentionPolicy(state, action: PayloadAction<RetentionPolicy | null>) {
      state.retentionPolicy = action.payload;
    },
    resetConnectionsState(state) {
      const nextEpoch = state.requestEpoch + 1;
      return {
        ...initialState,
        activeTab: state.activeTab,
        requestEpoch: nextEpoch,
      };
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof connectionsSlice> {}
}

export const injectedConnectionsReducer = connectionsSlice.injectInto(rootReducer);
export const {
  setActiveTab,
  setSelectedProfileId,
  setConnectionsLoading,
  setConnectionsError,
  bumpRequestEpoch,
  setConnectionsData,
  setSources,
  setConnectors,
  setProfiles,
  setPollTargets,
  setJsonEndpoints,
  setEnrollmentTokens,
  setEnrolledAgents,
  setAiEngine,
  setAgentFootprint,
  setNotificationChannels,
  setSecretRefs,
  setRetentionPolicy,
  resetConnectionsState,
} = connectionsSlice.actions;
