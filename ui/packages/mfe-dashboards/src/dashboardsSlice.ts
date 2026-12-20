import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  DashboardRecord,
  DashboardTeamOption,
  DashboardTemplate,
  DashboardVersion,
  ReportRunRecord,
  ScheduledReportRecord,
} from './dashboardsApi';

export interface DashboardsState {
  dashboards: DashboardRecord[];
  templates: DashboardTemplate[];
  teams: DashboardTeamOption[];
  activeDashboard: DashboardRecord | null;
  versions: DashboardVersion[];
  reports: ScheduledReportRecord[];
  runsByReportId: Record<string, ReportRunRecord[]>;
  loading: boolean;
  error: SerializedApiError | null;
  lastFetchedAt: string | null;
}

const initialState: DashboardsState = {
  dashboards: [],
  templates: [],
  teams: [],
  activeDashboard: null,
  versions: [],
  reports: [],
  runsByReportId: {},
  loading: false,
  error: null,
  lastFetchedAt: null,
};

export const dashboardsSlice = createSlice({
  name: 'dashboards',
  initialState,
  reducers: {
    setDashboardsLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setDashboardsError(state, action: PayloadAction<SerializedApiError | null>) {
      state.error = action.payload;
    },
    setDashboardsList(state, action: PayloadAction<DashboardRecord[]>) {
      state.dashboards = action.payload;
      state.lastFetchedAt = new Date().toISOString();
      state.error = null;
    },
    setTemplatesList(state, action: PayloadAction<DashboardTemplate[]>) {
      state.templates = action.payload;
    },
    setDashboardTeams(state, action: PayloadAction<DashboardTeamOption[]>) {
      state.teams = action.payload;
    },
    setActiveDashboard(state, action: PayloadAction<DashboardRecord | null>) {
      state.activeDashboard = action.payload;
    },
    upsertDashboard(state, action: PayloadAction<DashboardRecord>) {
      const next = action.payload;
      const idx = state.dashboards.findIndex((d) => d.id === next.id);
      if (idx >= 0) {
        state.dashboards[idx] = next;
      } else {
        state.dashboards.unshift(next);
      }
      if (state.activeDashboard?.id === next.id) {
        state.activeDashboard = next;
      }
    },
    removeDashboardFromState(state, action: PayloadAction<string>) {
      const id = action.payload;
      state.dashboards = state.dashboards.filter((d) => d.id !== id);
      if (state.activeDashboard?.id === id) {
        state.activeDashboard = null;
      }
    },
    setDashboardVersions(state, action: PayloadAction<DashboardVersion[]>) {
      state.versions = action.payload;
    },
    setScheduledReports(state, action: PayloadAction<ScheduledReportRecord[]>) {
      state.reports = action.payload;
      state.lastFetchedAt = new Date().toISOString();
      state.error = null;
    },
    upsertScheduledReport(state, action: PayloadAction<ScheduledReportRecord>) {
      const next = action.payload;
      const idx = state.reports.findIndex((r) => r.id === next.id);
      if (idx >= 0) {
        state.reports[idx] = next;
      } else {
        state.reports.unshift(next);
      }
    },
    removeScheduledReportFromState(state, action: PayloadAction<string>) {
      const id = action.payload;
      state.reports = state.reports.filter((r) => r.id !== id);
      delete state.runsByReportId[id];
    },
    setReportRuns(
      state,
      action: PayloadAction<{ reportId: string; runs: ReportRunRecord[] }>,
    ) {
      state.runsByReportId[action.payload.reportId] = action.payload.runs;
    },
    prependReportRun(
      state,
      action: PayloadAction<{ reportId: string; run: ReportRunRecord }>,
    ) {
      const existing = state.runsByReportId[action.payload.reportId] ?? [];
      state.runsByReportId[action.payload.reportId] = [
        action.payload.run,
        ...existing.filter((r) => r.id !== action.payload.run.id),
      ];
    },
    resetDashboardsState(state) {
      state.dashboards = [];
      state.activeDashboard = null;
      state.versions = [];
      state.reports = [];
      state.runsByReportId = {};
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = null;
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof dashboardsSlice> {}
}

export const injectedDashboardsReducer = dashboardsSlice.injectInto(rootReducer);

export const {
  setDashboardsLoading,
  setDashboardsError,
  setDashboardsList,
  setTemplatesList,
  setDashboardTeams,
  setActiveDashboard,
  upsertDashboard,
  removeDashboardFromState,
  setDashboardVersions,
  setScheduledReports,
  upsertScheduledReport,
  removeScheduledReportFromState,
  setReportRuns,
  prependReportRun,
  resetDashboardsState,
} = dashboardsSlice.actions;
