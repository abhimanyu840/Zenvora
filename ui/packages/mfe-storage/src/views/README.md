# mfe-storage/src/views

## Overview

Page-level views for `@zenvora/mfe-storage`, covering multi-site storage overview, array inventory and filtering, single-array inspection tabs, pool capacity & growth forecasting with CSV export, multipathing & access-group triage, and host initiator login status.

## Interface

- `[StorageOverviewView.tsx:StorageOverviewView]`: Displays raw/usable/used/free/virtual-allocated KPI cards, stale collector warnings banner, and per-site health cards.
- `[StorageArraysView.tsx:StorageArraysView]`: Filterable inventory table (site, vendor, state, text search) linking to array detail views.
- `[StorageArrayDetailView.tsx:StorageArrayDetailView]`: Dynamic `:arrayId` detail page with KPIs and tabbed views for `pools`, `ports`, `access_groups`, `volumes`, and `health` (active health states & change events).
- `[StorageCapacityView.tsx:StorageCapacityView]`: Site/array-filtered pool capacity table with thin-provisioning subscription ratios, days-to-80%/95% runway, forecast status badges, and CSV export (`Export CSV`).
- `[StoragePathsAccessView.tsx:StoragePathsAccessView]`: Multipathing triage summary KPIs, triage filter pills (`healthy`, `degraded`, `no_active_paths`, `unlinked`), expandable rows showing non-destructive remediation steps, mapped LUNs, and linked initiators.
- `[StorageInitiatorsView.tsx:StorageInitiatorsView]`: WWPN/IQN/NQN initiator inventory filtered by protocol (`FC`, `iSCSI`, `NVMe-oF`), login state, site, and search query, with stale-collector banner.

## Invariants

- **Demo/live isolation**: All six views read from `getDemoStorageDataset()` when `uiShell.dataMode === 'demo'` and skip network requests.
- **CSV formula injection neutralization**: `[StorageCapacityView.tsx:sanitizeCsvCell]` prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` characters with `'` and applies RFC-4180 quoting in demo-mode CSV export.
- **Default expansion policy**: `[StoragePathsAccessView.tsx:isExpanded]` expands non-healthy access groups by default (`!collapsedIds[id]`) and collapses `healthy` groups by default (`Boolean(expandedHealthyIds[id])`).
- **Subscription limit convention**: `[StorageArrayDetailView.tsx:StorageArrayDetailView]` and `[StorageCapacityView.tsx:StorageCapacityView]` treat `is_unlimited || subscription_limit === -1` as `Unlimited`.
- **404 handling**: `[StorageArrayDetailView.tsx:load]` renders the "Storage array not found" empty state when `ApiError.status === 404` or `:arrayId` is missing.
- **In-flight cancellation**: All views abort pending requests on unmount via `AbortController` and ignore `AbortError`.

## Side Effects

- **Network HTTP calls**: Calls `fetchStorageOverview`, `fetchStorageArrays`, `fetchStorageArrayDetail`, `fetchStorageCapacity`, `fetchStoragePaths`, and `fetchStorageInitiators` from `../storageApi`; `[StorageCapacityView.tsx:handleExportCsv]` issues an authenticated `fetch` to `buildCapacityExportUrl(...)`.
- **File downloads**: `[StorageCapacityView.tsx:handleExportCsv]` creates an object URL from the CSV blob, clicks a temporary `<a>` element, and revokes the URL.
- **Redux dispatches**: Dispatches `setSelectedSiteId`, `setSelectedArrayVendor`, `setSelectedArrayState`, `setSelectedPathTriage`, `setSearchQuery`, and `resetStorageFilters` into `storageSlice`.
- **Router navigation**: Navigates via `useNavigate` / `Link` to `/integrations`, `/storage/arrays`, `/storage/arrays/:arrayId`, and `/storage/paths`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
