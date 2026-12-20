import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer } from '@zenvora/shell';
import type { CapacityUnitMode } from './unitFormat';

export interface StorageUiState {
  capacityUnit: CapacityUnitMode;
  selectedSiteId: string;
  selectedArrayVendor: string;
  selectedArrayState: string;
  selectedPathTriage: string;
  searchQuery: string;
}

const initialState: StorageUiState = {
  capacityUnit: 'binary',
  selectedSiteId: '',
  selectedArrayVendor: '',
  selectedArrayState: '',
  selectedPathTriage: '',
  searchQuery: '',
};

export const storageSlice = createSlice({
  name: 'storage',
  initialState,
  reducers: {
    setCapacityUnit(state, action: PayloadAction<CapacityUnitMode>) {
      state.capacityUnit = action.payload;
    },
    setSelectedSiteId(state, action: PayloadAction<string>) {
      state.selectedSiteId = action.payload;
    },
    setSelectedArrayVendor(state, action: PayloadAction<string>) {
      state.selectedArrayVendor = action.payload;
    },
    setSelectedArrayState(state, action: PayloadAction<string>) {
      state.selectedArrayState = action.payload;
    },
    setSelectedPathTriage(state, action: PayloadAction<string>) {
      state.selectedPathTriage = action.payload;
    },
    setSearchQuery(state, action: PayloadAction<string>) {
      state.searchQuery = action.payload;
    },
    resetStorageFilters(state) {
      state.selectedSiteId = '';
      state.selectedArrayVendor = '';
      state.selectedArrayState = '';
      state.selectedPathTriage = '';
      state.searchQuery = '';
    },
  },
});

declare module '@zenvora/shell' {
  interface LazyLoadedSlices extends WithSlice<typeof storageSlice> {}
}

export const injectedStorageReducer = storageSlice.injectInto(rootReducer);

export const {
  setCapacityUnit,
  setSelectedSiteId,
  setSelectedArrayVendor,
  setSelectedArrayState,
  setSelectedPathTriage,
  setSearchQuery,
  resetStorageFilters,
} = storageSlice.actions;
