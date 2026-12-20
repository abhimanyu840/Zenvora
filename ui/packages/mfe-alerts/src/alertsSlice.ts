import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer, type SerializedApiError } from '@zenvora/shell';
import type {
  AlertRule,
  AlertSilence,
  FiringAlert,
  NotificationChannel,
} from './alertsApi';

export interface AlertsState {
  rules: AlertRule[];
  channels: NotificationChannel[];
  firing: FiringAlert[];
  silences: AlertSilence[];
  loading: boolean;
  error: SerializedApiError | string | null;
  channelsError: SerializedApiError | string | null;
  firingError: SerializedApiError | string | null;
  silencesError: SerializedApiError | string | null;
  lastFetchedAt: number | null;
}

const initialState: AlertsState = {
  rules: [],
  channels: [],
  firing: [],
  silences: [],
  loading: true,
  error: null,
  channelsError: null,
  firingError: null,
  silencesError: null,
  lastFetchedAt: null,
};

export const alertsSlice = createSlice({
  name: 'alerts',
  initialState,
  reducers: {
    setRulesLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload;
    },
    setRules(state, action: PayloadAction<AlertRule[]>) {
      state.rules = action.payload;
      state.loading = false;
      state.error = null;
      state.lastFetchedAt = Date.now();
    },
    addRule(state, action: PayloadAction<AlertRule>) {
      state.rules.unshift(action.payload);
    },
    updateRule(state, action: PayloadAction<AlertRule>) {
      const idx = state.rules.findIndex((r) => r.id === action.payload.id);
      if (idx >= 0) {
        state.rules[idx] = action.payload;
      }
    },
    removeRule(state, action: PayloadAction<string>) {
      state.rules = state.rules.filter((r) => r.id !== action.payload);
    },
    setRulesError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.error = action.payload;
      state.loading = false;
    },
    setChannels(state, action: PayloadAction<NotificationChannel[]>) {
      state.channels = action.payload;
      state.channelsError = null;
    },
    addChannel(state, action: PayloadAction<NotificationChannel>) {
      state.channels.unshift(action.payload);
    },
    updateChannel(state, action: PayloadAction<NotificationChannel>) {
      const idx = state.channels.findIndex((c) => c.id === action.payload.id);
      if (idx >= 0) {
        state.channels[idx] = action.payload;
      }
    },
    removeChannel(state, action: PayloadAction<string>) {
      state.channels = state.channels.filter((c) => c.id !== action.payload);
    },
    setChannelsError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.channelsError = action.payload;
    },
    setFiringAlerts(state, action: PayloadAction<FiringAlert[]>) {
      state.firing = action.payload;
      state.firingError = null;
    },
    updateFiringAlert(state, action: PayloadAction<FiringAlert>) {
      const idx = state.firing.findIndex((f) => f.id === action.payload.id);
      if (idx >= 0) {
        state.firing[idx] = action.payload;
      }
    },
    setFiringError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.firingError = action.payload;
    },
    setSilences(state, action: PayloadAction<AlertSilence[]>) {
      state.silences = action.payload;
      state.silencesError = null;
    },
    addSilence(state, action: PayloadAction<AlertSilence>) {
      state.silences.unshift(action.payload);
    },
    removeSilence(state, action: PayloadAction<string>) {
      state.silences = state.silences.filter((s) => s.id !== action.payload);
    },
    setSilencesError(state, action: PayloadAction<SerializedApiError | string | null>) {
      state.silencesError = action.payload;
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof alertsSlice> {}
}

export const injectedAlertsReducer = alertsSlice.injectInto(rootReducer);
export const {
  setRulesLoading,
  setRules,
  addRule,
  updateRule,
  removeRule,
  setRulesError,
  setChannels,
  addChannel,
  updateChannel,
  removeChannel,
  setChannelsError,
  setFiringAlerts,
  updateFiringAlert,
  setFiringError,
  setSilences,
  addSilence,
  removeSilence,
  setSilencesError,
} = alertsSlice.actions;
