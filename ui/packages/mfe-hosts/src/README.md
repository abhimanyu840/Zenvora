# mfe-hosts/src

## Overview

Core implementation of the `@zenvora/mfe-hosts` micro-frontend providing server/host inventory management, per-host detail drilldowns, maintenance windows, CSV import/export, tag management, enrolled agent updates, and canary rollout policy controls.

## Interface

- `[index.ts:HostInventoryView]` — Main inventory directory view with search, facet filtering, saved views, pagination, bulk actions, CSV export, and rollout policy toolbar.
- `[index.ts:HostDetailView]` — Per-host detail view with 7 tabs (`overview`, `metrics`, `logs`, `processes`, `connections`, `properties`, `history`), resource mini-charts, metadata editing, agent update requests, and rollout ring switching.
- `[index.ts:MaintenanceWindowModal]` — Modal for viewing, creating, and cancelling host maintenance windows (`/api/v1/hosts/maintenance`).
- `[index.ts:AddTagModal]` — Modal for single-host metadata tag updates (`updateHostMetadata`) and multi-host bulk tag updates (`bulkUpdateHostTags`).
- `[index.ts:CsvImportExportModal]` — Modal displaying CMDB sync status (`fetchCmdbSyncStatus`), CSV host export download, and tag import parsing/submission.
- `[index.ts:AgentManagementModal]` — Modal listing enrolled agents (`/api/v1/connections/agents`) with admin-gated agent update triggers (`requestAgentUpdate`).
- `[index.ts:sanitizeCsvCell]` — Formula-injection neutralization (`^[=+\-@\t\r]` prefixed with `'`) and RFC-4180 CSV cell quoting.
- `[index.ts:buildHostsCsv]` — Formats 15-column CSV output with `\r\n` line endings for host inventory export.
- `[index.ts:parseTagImportInput]` — Parses tag import payloads from JSON arrays, JSON maps, or CSV lines (`host_id,key,value`).
- `[index.ts:hostsSlice]` — Redux Toolkit slice lazy-injected into `@zenvora/shell` `rootReducer` (`[hostsSlice.ts:injectedHostsReducer]`).
- `[index.ts:DEFAULT_HOSTS_FILTERS]` — Default filter state (`status: 'all'`, `type: 'all'`, `groupBy: 'none'`, boolean toggles `false`).
- `[index.ts:setHosts]`, `[index.ts:setHostsLoading]`, `[index.ts:setHostsError]`, `[index.ts:setHostsSearch]`, `[index.ts:setHostsFilters]`, `[index.ts:resetHostsFilters]` — Exported Redux action creators.
- `[index.ts:HostsFilters]`, `[index.ts:HostsGroupBy]`, `[index.ts:HostsState]` — Exported slice state types.
- `[index.ts:fetchHosts]`, `[index.ts:fetchHostDetail]`, `[index.ts:updateHostMetadata]`, `[index.ts:bulkUpdateHostTags]`, `[index.ts:decommissionHost]`, `[index.ts:fetchMaintenanceWindows]`, `[index.ts:createMaintenanceWindow]`, `[index.ts:cancelMaintenanceWindow]`, `[index.ts:fetchEnrolledAgents]`, `[index.ts:requestAgentUpdate]`, `[index.ts:fetchCmdbSyncStatus]` — Re-exported API helpers (plus `[hostsApi.ts:updateAgentRolloutRing]`, `[hostsApi.ts:fetchAgentRolloutPolicy]`, `[hostsApi.ts:upsertAgentRolloutPolicy]`, `[hostsApi.ts:promoteCanaryRollout]` defined in `hostsApi.ts` and used internally).
- `[index.ts:HostType]`, `[index.ts:HostSummary]`, `[index.ts:HostDetailResponse]`, `[index.ts:HostOpenProblem]`, `[index.ts:HostLogEntry]`, `[index.ts:HostAuditChange]`, `[index.ts:HostTopologyNeighbor]`, `[index.ts:HostAgentInfo]`, `[index.ts:MaintenanceWindowItem]`, `[index.ts:HostMetadataUpdatePayload]`, `[index.ts:BulkTagsPayload]`, `[index.ts:MaintenanceWindowCreatePayload]`, `[index.ts:EnrolledAgentItem]`, `[index.ts:CmdbSyncStatus]` — Re-exported API DTO types.

## Invariants

- `[HostInventoryModals.tsx:sanitizeCsvCell]` — Prefixes any cell starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with `'` before RFC-4180 quoting to prevent spreadsheet formula injection.
- `[HostInventoryModals.tsx:MaintenanceWindowModal]` — Requires non-`viewer` role, non-empty reason, and strictly future timestamp for `custom` duration presets.
- `[HostInventoryModals.tsx:AddTagModal]` — Disables tag mutation controls when the user role is `viewer`.
- `[HostInventoryModals.tsx:AgentManagementModal]` — Gates `requestAgentUpdate` strictly to `userRole === 'admin'`.
- `[HostDetailView.tsx:ResourceMiniChart]` — Clamps rendered chart series values to `0..100`, attaches a resize listener, and disposes the ECharts instance on cleanup.
- `[HostDetailView.tsx:HostDetailView]` — Gates `handleSaveProperties` to non-`viewer` roles and gates `handleRequestAgentUpdate` / `handleChangeRolloutRing` strictly to `isAdmin` (with optimistic rollback on API error).
- `[HostInventoryView.tsx:HostInventoryView]` — Hydrates filters/search from URL query/hash via `extractServersQueryString` constrained to `ALLOWED_HOST_STATUSES`, `ALLOWED_HOST_TYPES`, and `ALLOWED_GROUP_BY`; guards async reloads with `epochRef` and `AbortSignal`; gates decommissioning (`handleRemoveHost`) to non-`viewer` roles and rollout policy mutations (`Save Policy`, `Promote Canary`) to `isAdmin`.
- `[HostInventoryView.tsx:HostInventoryView]` — Virtualizes host inventory via `DataTable` using `paginateArray` (page size `50`, row height `36` compact / `44` comfortable) and generates `10,000` synthetic hosts (`generateDemoHosts(10_000)`) only in demo mode.

## Side Effects

- `[hostsSlice.ts:injectedHostsReducer]` — Mutates the `@zenvora/shell` Redux store root reducer on module load via `hostsSlice.injectInto(rootReducer)`.
- `[hostsApi.ts:fetchHosts]`, `[hostsApi.ts:fetchHostDetail]`, `[hostsApi.ts:updateHostMetadata]`, `[hostsApi.ts:bulkUpdateHostTags]`, `[hostsApi.ts:decommissionHost]`, `[hostsApi.ts:fetchMaintenanceWindows]`, `[hostsApi.ts:createMaintenanceWindow]`, `[hostsApi.ts:cancelMaintenanceWindow]`, `[hostsApi.ts:fetchEnrolledAgents]`, `[hostsApi.ts:requestAgentUpdate]`, `[hostsApi.ts:fetchCmdbSyncStatus]` — Issue authenticated HTTP requests to `/api/v1/hosts/*` and `/api/v1/connections/agents` (plus rollout ring/policy endpoints in `hostsApi.ts`).
- `[HostInventoryModals.tsx:CsvImportExportModal]` & `[HostInventoryView.tsx:handleBulkExportCsv]` — Create temporary Blob object URLs and trigger browser downloads (`zenvora-hosts.csv`, `zenvora-selected-hosts.csv`).
- `[HostInventoryView.tsx:HostInventoryView]` — Displays `window.confirm` before decommissioning a host, reads/listens to `location.search` and `hashchange`, and copies host IDs via `navigator.clipboard.writeText`.
- `[HostDetailView.tsx:drillTo]` — Dispatches `navigateToHost` and navigates to `/logs?host=...` or `/metrics`.

## Verification

- `npm --prefix ui test`
