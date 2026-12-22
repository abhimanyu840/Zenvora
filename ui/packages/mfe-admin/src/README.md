# mfe-admin src

## Overview

Source implementation for `@zenvora/mfe-admin`: typed REST API client (`adminApi.ts`), Redux Toolkit lazy-loaded slice (`adminSlice.ts`), top-level tabbed container view (`AdminView.tsx`), StyleX styles (`admin.stylex.ts`), and domain section components in [`./sections/README.md`](./sections/README.md).

## Interface

- `[index.ts:AdminView]` — Re-exported root admin console view component.
- `[index.ts:adminSlice]` — Re-exported Redux slice plus actions `setActiveTab`, `setAdminLoading`, `setResolutionData`, `setAuditLogs`, `setSsoProviders`, `addSsoProvider`, `setUsers`, `setTeams`, `setRoles`, `setApiTokens`, `addApiToken`, `removeApiToken`, `setAdminTenants`, `setPrivacySettings`, `setRetentionPolicy`, `setAiEngineConfig`, `setEgressCheck`, `setWorkspaceSettings`, `setLicenseStatus`, `setSystemHealth`, `setSystemInfo`, `setAuthCapabilities`, `setAdminError`, `resetAdminData` (subset re-exported from `index.ts`: `setActiveTab`, `setAdminLoading`, `setResolutionData`, `setAuditLogs`, `setSsoProviders`, `addSsoProvider`, `setAdminError`).
- `[index.ts:adminApi]` — Re-exports `fetchResolutionCandidates`, `mergeEntities`, `splitEntityLink`, `fetchAuditLogs`, `fetchSsoProviders`, `createSsoProvider`, and core types (`ResolutionCandidate`, `EntityMergeLink`, `ResolutionQueueResponse`, `AuditLogEntry`, `SsoProviderConfig`, `CreateSsoProviderInput`).
- `[adminApi.ts:*]` — Full HTTP client covering resolution (`/api/v1/resolution/*`), audit logs (`/api/v1/audit-logs*`), SSO & auth capabilities (`/api/v1/sso/providers*`, `/api/v1/admin/auth-capabilities`), invites & tokens (`/api/v1/auth/invites`, `/api/v1/auth/tokens*`), users/teams/roles/tenants (`/api/v1/admin/users*`, `/api/v1/admin/teams`, `/api/v1/admin/roles`, `/api/v1/admin/tenants*`), retention/AI engine (`/api/v1/connections/retention`, `/api/v1/connections/ai-engine`), privacy/egress/export/delete (`/api/v1/admin/privacy*`), settings/license/health/diagnostics/info/usage (`/api/v1/admin/settings`, `/api/v1/admin/license*`, `/api/v1/admin/system-health`, `/api/v1/admin/diagnostics/bundle`, `/api/v1/admin/system-info`, `/api/v1/admin/usage`), and config promotion (`/api/v1/config/export`, `/api/v1/config/import`).
- `[adminSlice.ts:AdminTab]` — `'users' | 'duplicates' | 'privacy' | 'audit' | 'settings' | 'resolution' | 'sso'`.
- `[adminSlice.ts:injectedAdminReducer]` — Injects `adminSlice` into `@zenvora/shell`'s `rootReducer` and augments `LazyLoadedSlices`.
- `[AdminView.tsx:AdminView]` — Top-level tabbed container mapping `/admin/*` paths to section views and rendering the local usage analytics (`hb_local_analytics`) control card under the `privacy` tab.
- `[admin.stylex.ts:adminStyles]` — Shared StyleX layout, table, banner, badge, and progress bar styles.

## Invariants

- `[AdminView.tsx:AdminView]` — Restricts users with `authRole === 'auditor'` to the `audit` tab only (`visibleTabs` filters by `auditorVisible`, and effect redirects `activeTab` to `'audit'`).
- `[AdminView.tsx:tabFromPath]` — Maps `/admin/privacy`, `/admin/audit`, `/admin/settings`, `/admin/resolution`, `/admin/sso`, and `/admin/users` (plus `/admin` and `/admin/`) to their corresponding `AdminTab`.
- `[AdminView.tsx:loadTabData]` — Skips network fetches when `dataMode === 'demo'`. Note: in non-demo mode, `loadTabData` passes `activeTenantId` as the `token` argument to `adminApi` helpers (`fetchResolutionCandidates`, `fetchAuditLogs`, etc.).
- `[adminApi.ts:exportAuditLogs]` — Throws `ApiError(response.status, ...)` on non-OK HTTP responses instead of calling `apiFetch`.
- `[adminApi.ts:fetchResolutionCandidates]` — Normalizes either `payload.merge_links` or `payload.active_links` into `merge_links`, defaulting missing arrays to `[]`.
- `[adminApi.ts:fetchRoleMatrix]` — Defaults missing `role` to `'viewer'`, missing `label` to capitalized role name, missing `summary` to `description ?? ''`, and missing `plain_capabilities` to `permissions`.
- `[adminApi.ts:fetchSystemHealth]` — Normalizes `components` from either an array or record map, coercing unknown statuses to `'healthy'` and defaulting missing numeric metrics to `0`.
- `[adminSlice.ts:removeApiToken]` — Soft-marks revoked tokens by setting `revoked_at` to an ISO timestamp rather than removing the row.

## Side Effects

- `[adminSlice.ts:injectedAdminReducer]` — Mutates `@zenvora/shell`'s `rootReducer` at module import time via `adminSlice.injectInto(rootReducer)`.
- `[AdminView.tsx:AdminView]` — Calls `resetAdminData()` and `loadTabData()` whenever `activeTab`, `activeTenantId`, or `dataMode` changes; navigates routes via `react-router` `useNavigate`; dispatches `openHelpDrawer('admin')`.
- `[AdminView.tsx:AdminView]` — Mutates local browser analytics state via `@zenvora/shell` `setAnalyticsEnabled` and `resetAnalytics` (`localStorage` key `hb_local_analytics`).
- `[adminApi.ts:*]` — Executes `GET`, `POST`, `PUT`, `PATCH`, and `DELETE` HTTP requests via `@zenvora/shell`'s `apiFetch` (and direct `fetch` in `exportAuditLogs`).

## Verification

- `npm --prefix ui test`
