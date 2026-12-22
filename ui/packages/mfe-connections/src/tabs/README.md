# mfe-connections tabs

## Overview

Tab panel components rendered by `ConnectionsHubView`: agent onboarding and fleet update rollout, AI engine config, connectors/collectors catalog and CRUD, database/storage source CRUD, notification channel management, data retention policy, storage array onboarding/credential-health/CSV import, and Universal Telemetry mapping studio.

## Interface

- `[AgentOnboardingTab.tsx:AgentOnboardingTab]` — Displays footprint budget KPIs, one-time enrollment token generator (`AGT-19`, TTL presets `15m`/`1h`/`24h`), OS-tabbed install scripts, searchable enrolled agents table with admin-gated update rollout, and enrollment tokens table with Revoke action.
- `[AiEngineTab.tsx:AiEngineTab]` — Form for configuring `vllm`, `ollama`, or `template` AI provider with endpoint URL, model name, `secret_ref`, `allow_private`, PII masking, and pgvector RAG flags.
- `[ConnectorsTab.tsx:ConnectorsTab]` — Renders filtered catalog cards (`network`, `cloud`, `tools`), connector table with enable toggle/sync/logs/edit/delete actions, CRUD drawer, and sync-logs drawer with classified error remediation.
- `[DatabasesTab.tsx:DatabasesTab]` — CRUD and live probe UI for `clickhouse`, `postgres`, `valkey`, and `seaweedfs` data sources.
- `[NotificationsTab.tsx:NotificationsTab]` — Notification catalog cards and CRUD/test table for `slack`, `pagerduty`, `teams`, `webhook`, and `email` channels.
- `[StorageRetentionTab.tsx:StorageRetentionTab]` — Composes `DatabasesTab` with the admin-editable per-tenant data retention policy form (`1–3650` days).
- `[StorageSourcesTab.tsx:StorageSourcesTab]` — Storage arrays table, Credential Health / lockout panel with pointer-only credential rotation and retry, dry-run-first bulk CSV import panel, and `StorageOnboardingWizard` trigger.
- `[UniversalTelemetryTab.tsx:UniversalTelemetryTab]` — Split-pane Mapping Profile Studio (rule builder and raw JSON modes, sample JSON field picker, dry-run sandbox, label budget meter), Poll Targets table/drawer, and JSON Push Endpoints quick-creator.

## Invariants

- `[AgentOnboardingTab.tsx:AgentOnboardingTab]` — Keeps plaintext enrollment token strictly in local `useState` (cleared on unmount, `dataMode`, or `activeTenantId` change); uses `epochRef` to discard stale async completions; gates agent rollout actions (`handleRolloutAgent`, `handleRolloutAll`) to `role === 'admin'`.
- `[AiEngineTab.tsx:handleSubmit]` — Allows empty `endpointUrl` only when `provider === 'template'`; validates non-empty URLs via `validateEndpointUrl` (`['http', 'https']`) and `secret_ref` via `validateSecretRef`.
- `[ConnectorsTab.tsx:handleSubmit]` — Validates non-empty name, `http`/`https` `base_url`, and `secret_ref`.
- `[DatabasesTab.tsx:DATA_SOURCE_SCHEMES]` — Restricts `endpoint_url` schemes to `http`, `https`, `postgresql`, `postgres`, `redis`, `rediss`, `clickhouse`, `tcp`.
- `[NotificationsTab.tsx:handleCreate]` — `[HUMAN REVIEW]` (`T-32-09`) validates webhook URL via `validateEndpointUrl` (`['http', 'https']`) and `secret_ref` via `validateSecretRef`; backend enforces `validate_webhook_url` SSRF guard.
- `[StorageRetentionTab.tsx:handleSaveRetention]` — `[HUMAN REVIEW]` (`T-32-08`) gates retention mutations to `auth.role === 'admin'` and clamps all day fields via `clampDays` to `[1, 3650]`.
- `[StorageSourcesTab.tsx:isLockedOut]` — Marks source as locked out when `poll_state === 'credential_error'` or `consecutive_auth_failures >= 3`; disables CSV commit unless dry-run succeeded with `errors.length === 0` and `valid_rows.length > 0`.
- `[UniversalTelemetryTab.tsx:UniversalTelemetryTab]` — `[HUMAN REVIEW]` (`T-32-12`) caps `label_budget` to `max_labels` in `[1, 16]` and `max_value_bytes` in `[16, 128]`, `paginationConfig.max_pages` to `[1, 100]`, `interval_sec` to `[5, 86400]`, JSON endpoint slugs to `^[a-z0-9][a-z0-9_-]*$`, and extracted sample paths to `MAX_EXTRACTED_PATHS` (`100`, max depth `6`). Notes that server-side `cel-go` sandbox enforces cost cap `10,000`.
- `[UniversalTelemetryTab.tsx:handleRulesModeToggle]` — Prevents switching from `raw` back to `builder` while `rawRulesError` is non-null.

## Side Effects

- `[AgentOnboardingTab.tsx:AgentOnboardingTab]` — Calls `createEnrollmentToken`, `revokeEnrollmentToken`, and `requestAgentUpdate`; updates Redux `connections` slice; copies tokens/scripts via `navigator.clipboard.writeText`; dispatches `openHelpDrawer('connections')`.
- `[AiEngineTab.tsx:handleSubmit]` — Calls `PUT /api/v1/connections/ai-engine` and dispatches `setAiEngine`.
- `[ConnectorsTab.tsx:*]` — Calls `createConnector`, `updateConnector`, `deleteConnector`, `syncConnector`, and `fetchConnectorLogs`; updates Redux `connections.connectors`.
- `[DatabasesTab.tsx:*]` — Calls `createSource`, `updateSource`, `deleteSource`, and `testSource`; updates Redux `connections.sources`.
- `[NotificationsTab.tsx:*]` — Calls `createNotificationChannel`, `testNotificationChannel`, and `deleteNotificationChannel`; updates Redux `connections.notificationChannels`.
- `[StorageRetentionTab.tsx:handleSaveRetention]` — Calls `PUT /api/v1/connections/retention` and dispatches `setRetentionPolicy`.
- `[StorageSourcesTab.tsx:*]` — Fetches storage sources on mount; calls `pollStorageSource`, `rotateStorageSourceCredential`, `retryStorageSource`, and `importStorageSourcesCsv`; reads uploaded CSV files via `file.text()`.
- `[UniversalTelemetryTab.tsx:*]` — Aborts superseded requests via `abortRef`/`epochRef`; calls `upsertProfile`, `seedPresetProfiles` (followed by full `fetchProfiles` re-fetch), `deleteProfile`, `testProfileMapping`, `upsertPollTarget`, `deletePollTarget`, and `upsertJsonEndpoint`; copies `/api/v1/ingest/json/<slug>` via `navigator.clipboard.writeText`.

## Verification

- `npm --prefix ui test`
