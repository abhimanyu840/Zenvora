# mfe-storage/src

## Overview

Core source for `@zenvora/mfe-storage`, combining storage views, sub-navigation, binary/decimal capacity unit formatting, REST API client helpers, multi-vendor demo fixtures (Hitachi VSP, NetApp ONTAP, Dell PowerStore), StyleX styles, and the lazy-injected `storage` Redux Toolkit slice.

## Subdirectories & Boundaries

- [`./components/README.md`](./components/README.md) — `StorageSubNav` and `stateToStatusKind`.
- [`./views/README.md`](./views/README.md) — `StorageOverviewView`, `StorageArraysView`, `StorageArrayDetailView`, `StorageCapacityView`, `StoragePathsAccessView`, and `StorageInitiatorsView`.

## Interface

- **Public entry (`index.ts`)**: Re-exports all 6 views, `StorageSubNav`, `stateToStatusKind`, unit formatters, `getDemoStorageDataset`, `storageSlice` actions/reducer, and all `storageApi` functions/types.
- **Unit formatting (`unitFormat.ts`)**:
  - `[unitFormat.ts:formatCapacityBytes]`: Formats byte counts using base `1024` (`B..PiB`) for `'binary'` or base `1000` (`B..PB`) for `'decimal'`.
  - `[unitFormat.ts:formatPercent]`, `[unitFormat.ts:getUnitFamilyLabel]`, `[unitFormat.ts:CapacityUnitMode]`.
- **API client (`storageApi.ts`)**:
  - `[storageApi.ts:fetchStorageOverview]`, `[storageApi.ts:fetchStorageArrays]`, `[storageApi.ts:fetchStorageArrayDetail]`, `[storageApi.ts:fetchStorageVolumes]`, `[storageApi.ts:fetchStorageCapacity]`, `[storageApi.ts:buildCapacityExportUrl]`, `[storageApi.ts:fetchStoragePaths]`, `[storageApi.ts:fetchStorageInitiators]`.
  - Types: `StorageEntityState`, `ForecastStatus`, `PathTriageStatus`, `StorageSiteHealthSummary`, `StorageTotals`, `StaleSourceWarning`, `StorageOverviewResponse`, `StorageArraySummary`, `StoragePoolSummary`, `StoragePortSummary`, `StorageAccessGroupSummary`, `StorageVolumeSummary`, `StorageHealthStateItem`, `StorageChangeEventItem`, `StorageArrayDetailResponse`, `StoragePoolCapacityItem`, `StoragePathSampleLun`, `StoragePathInitiatorBrief`, `StoragePathAccessItem`, `StorageInitiatorItem`.
- **State (`storageSlice.ts`)**: `[storageSlice.ts:storageSlice]`, `[storageSlice.ts:injectedStorageReducer]`, `[storageSlice.ts:StorageUiState]`, and action creators (`setCapacityUnit`, `setSelectedSiteId`, `setSelectedArrayVendor`, `setSelectedArrayState`, `setSelectedPathTriage`, `setSearchQuery`, `resetStorageFilters`).
- **Demo fixtures (`demoFixtures.ts`)**: `[demoFixtures.ts:getDemoStorageDataset]`, `[demoFixtures.ts:DemoStorageDataset]`.
- **Styles (`storage.stylex.ts`)**: `[storage.stylex.ts:storageStyles]`.

## Invariants

- **Non-finite formatting guard**: `[unitFormat.ts:formatCapacityBytes]` and `[unitFormat.ts:formatPercent]` return `'—'` for `null`, `undefined`, or non-finite inputs, and `'0 B'` for `0`.
- **Filter reset preserves unit mode**: `[storageSlice.ts:resetStorageFilters]` clears site, vendor, state, path triage, and search filters while keeping `capacityUnit` intact.
- **Redux slice registration**: `[storageSlice.ts:injectedStorageReducer]` injects the `storage` slice into `rootReducer` from `@zenvora/shell`.
- **Dual API envelope tolerance**: List fetchers in `[storageApi.ts]` accept either a bare array or an object wrapper (`{ arrays }`, `{ volumes }`, `{ pools }`, `{ paths }`, `{ initiators }`).

## Side Effects

- **Network HTTP calls**: `GET /api/v1/storage/overview`, `/arrays`, `/arrays/{id}`, `/volumes`, `/capacity`, `/paths`, and `/initiators` via `@zenvora/shell` `apiFetch` in `[storageApi.ts]`.
- **Redux registration**: Mutates the global `rootReducer` registry on module import via `storageSlice.injectInto(rootReducer)`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
