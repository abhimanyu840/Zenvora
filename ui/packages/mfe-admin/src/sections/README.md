# mfe-admin sections

## Overview

Domain-specific administrative section components rendered by `AdminView`. Covers audit log search/export, data retention and privacy/egress controls, entity resolution candidate review, white-label settings/offline licensing/system health/config promotion, and user/team/SSO/LDAP/API-token/tenant administration.

## Interface

- `[AuditLogSection.tsx:AuditLogSection]` — Renders filterable, immutable audit log table with CSV/JSON export and deep links (`resolveResourceLink`) to `/servers`, `/problems`, `/alert-rules`, and `/integrations`.
- `[DataPrivacySection.tsx:DataPrivacySection]` — Renders storage location summary, retention policy form, PII masking toggles, air-gapped AI engine/egress check panel, demo workspace controls, and workspace data export/deletion modal.
- `[ResolutionSection.tsx:ResolutionSection]` — Renders pending duplicate-entity comparison cards (Confirm / Not the same), recent review undo list, and active merged-link table with Split action.
- `[SettingsLicenseSection.tsx:SettingsLicenseSection]` — Renders workspace white-label settings form, offline signed license upload and capacity progress bar, system health/component telemetry, redacted diagnostics download, backup/upgrade info, usage quotas, and config export/dry-run/import controls.
- `[UsersAccessSection.tsx:UsersAccessSection]` — Renders users table, invite creation (air-gapped one-time URL), CSV bulk import modal, teams management, plain-language role matrix, OIDC/SAML SSO provider management, UI-only LDAP directory form, copy-once API token issuance/revocation, and platform-admin tenant quota/status management.

## Invariants

- `[AuditLogSection.tsx:buildFilters]` — Caps default and filtered audit log queries at `limit: 100` entries and treats audit records as append-only/immutable.
- `[DataPrivacySection.tsx:handleDeleteData]` — Requires `deleteConfirmText.trim() === tenantId` before enabling or submitting workspace deletion. Note: calls `deleteTenantData(token, deleteConfirmText.trim())`, which reverses the `(confirmPhrase, token)` parameter order defined in `adminApi.ts:deleteTenantData`.
- `[DataPrivacySection.tsx:DEFAULT_RETENTION]` — Numeric retention inputs clamp empty/invalid values to `1` (`min={1}`, `max={3650}`).
- `[ResolutionSection.tsx:loadData]` — Uses `epochRef` and `AbortSignal` to discard stale resolution queue responses on rapid reloads or tenant switches.
- `[SettingsLicenseSection.tsx:validateLogoDataUri]` — Blocks external `http://`, `https://`, `//`, `javascript:`, and `data:image/svg+xml` URLs; requires empty string, local `/...` path, or base64 `png`/`webp`/`jpeg`/`jpg`/`gif` data URI no longer than `131072` characters (128 KiB).
- `[SettingsLicenseSection.tsx:handleSaveSettings]` — Forces `default_landing_page` to start with `/` (falling back to `/home`).
- `[SettingsLicenseSection.tsx:hostUsagePct]` — Caps rendered license and usage progress bar percentages at `100`.
- `[UsersAccessSection.tsx:UsersAccessSection]` — Clears copy-once ephemeral secrets (`createdToken`, `latestInvite`) on unmount (`T-33-14`) so raw tokens never persist in Redux or browser storage.
- `[UsersAccessSection.tsx:handleCsvImport]` — Rejects empty CSV payloads and caps bulk user imports at `501` non-empty lines (500 data rows plus header).
- `[UsersAccessSection.tsx:handleCreateSso]` — Blocks SAML provider creation when `authCapabilities.saml_enabled === false` (`SEC-10a`).
- `[UsersAccessSection.tsx:UsersAccessSection]` — Marks LDAP bind configuration as UI-only pending backend enablement and `[HUMAN REVIEW]` (LDAPS/StartTLS cert verification, parameterized filter escaping, Vault `secret_ref`).
- `[UsersAccessSection.tsx:handleAddLdap]` — Clamps LDAP port to `[1, 65535]`.
- `[UsersAccessSection.tsx:handleCreateToken]` — Clamps API token TTL to `[1, 365]` days (default `90`) and defaults empty scopes to `['read:metrics']`.
- `[UsersAccessSection.tsx:handleCreateTenant]` — Enforces quota minimums of `>= 1` for `max_hosts`, `max_users`, and `max_tokens`.

## Side Effects

- `[AuditLogSection.tsx:loadLogs]` — Calls `GET /api/v1/audit-logs` on mount and filter submit (aborted on unmount).
- `[AuditLogSection.tsx:handleExport]` — Calls `GET /api/v1/audit-logs/export`, creates a `Blob` object URL, triggers a synthetic `<a download>` click, and revokes the URL.
- `[DataPrivacySection.tsx:loadAll]` — Fires parallel `fetchRetentionPolicy`, `fetchPrivacySettings`, `fetchAiEngineConfig`, and `fetchPrivacyEgressCheck` calls on mount.
- `[DataPrivacySection.tsx:handleSaveRetention]` — Mutates retention policy via `PUT /api/v1/connections/retention`.
- `[DataPrivacySection.tsx:handleToggleRule]` — Mutates PII masking rules via `PUT /api/v1/admin/privacy`.
- `[DataPrivacySection.tsx:handleSaveAiConfig]` — Mutates AI engine config via `PUT /api/v1/connections/ai-engine` and re-runs `GET /api/v1/admin/privacy/egress-check`.
- `[DataPrivacySection.tsx:handleExportData]` — Calls `POST /api/v1/admin/privacy/export` and downloads JSON via synthetic anchor click.
- `[DataPrivacySection.tsx:handleDeleteData]` — Calls `POST /api/v1/admin/privacy/delete`.
- `[DataPrivacySection.tsx:DataPrivacySection]` — Dispatches `setDataMode` and `resetDemoWorkspace` to `@zenvora/shell`.
- `[ResolutionSection.tsx:handleConfirm]` — Calls `POST /api/v1/resolution/merge` and updates Redux `admin` slice.
- `[ResolutionSection.tsx:handleReject]` — Calls `POST /api/v1/resolution/candidates/{id}/reject` and updates Redux `admin` slice.
- `[ResolutionSection.tsx:handleUndoRecent]` — Calls `POST /api/v1/resolution/candidates/{id}/undo` and re-fetches `/api/v1/resolution/candidates`.
- `[ResolutionSection.tsx:handleSplitLink]` — Calls `POST /api/v1/resolution/{linkId}/split` and updates Redux `admin` slice.
- `[SettingsLicenseSection.tsx:loadAll]` — Fetches workspace settings, license status, system health, system info, and admin usage in parallel; updates Redux `admin` slice.
- `[SettingsLicenseSection.tsx:handleSaveSettings]` — Calls `PUT /api/v1/admin/settings` and dispatches `setWorkspaceSettings` and `uiShellSlice.actions.setWhiteLabelSettings`.
- `[SettingsLicenseSection.tsx:handleUploadLicense]` — Reads selected file via `file.text()` and calls `POST /api/v1/admin/license/upload`.
- `[SettingsLicenseSection.tsx:handleDownloadDiagnostics]` — Calls `POST /api/v1/admin/diagnostics/bundle` and triggers JSON download via `triggerJsonDownload`.
- `[SettingsLicenseSection.tsx:SettingsLicenseSection]` — Calls `exportConfigBundle` (`POST /api/v1/config/export`) with blob download and `importConfigBundle` (`POST /api/v1/config/import`) for dry-run preview and apply.
- `[UsersAccessSection.tsx:loadAll]` — Fetches users, teams, role matrix, invites, SSO providers, auth capabilities, API tokens, workspace settings, and tenants; syncs tenants into `uiShellSlice.actions.setTenants`.
- `[UsersAccessSection.tsx:UsersAccessSection]` — Mutates users (`PATCH`), resets access (`POST`), creates invites (`POST`), imports CSV (`POST`), creates teams (`POST`), creates/tests SSO providers (`POST`), toggles `require_sso` (`PUT`), creates/revokes API tokens (`POST`/`DELETE`), creates/updates tenants (`POST`/`PATCH`), writes LDAP configs to `uiShellSlice` (`addLdapServer`/`toggleLdapServer`/`removeLdapServer`), and copies invite URLs/API tokens via `navigator.clipboard.writeText`.

## Verification

- `npm --prefix ui test`
