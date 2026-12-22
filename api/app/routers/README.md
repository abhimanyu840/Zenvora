# API Routers (`api/app/routers`)

## Overview

FastAPI router package exposing Zenvora's HTTP control-plane API across 29 router modules (30 `.py` files including `__init__.py`), all mounted by [main.py:create_app](../main.py#L71-L99). Routers enforce bearer/OIDC/SAML authentication, RBAC roles/permissions, tenant-scoped PostgreSQL Row-Level Security (`set_config('app.tenant_id', ...)`), ClickHouse parameterized queries, SSRF URL validation, PII masking, and append-only audit logging.

> **Security Review Gate:** Per `AGENTS.md`, authentication/SSO/SAML, agent enrollment/tokens, update/check signing, RBAC/RLS tenancy, Vault `secret_ref`, and SSRF rules carry `[HUMAN REVIEW]` markers and remain deferred to real-server validation (`docs/validation/real-server-validation-register.md`).

## Interface

All 29 mounted router modules and their prefixes, tags, HTTP endpoints, and key exported helpers/stores:

- **`__init__.py`** — package marker.
- **`admin.py`** (prefix `/api/v1/admin`, tag `admin`):
  - `GET /users`, `PATCH /users/{user_id}`, `POST /users/{user_id}/reset-access`, `POST /users/import-csv`
  - `GET /teams`, `POST /teams`, `GET /roles`, `GET /auth-capabilities`
  - `GET /tenants`, `POST /tenants`, `PATCH /tenants/{tenant_id}` (gated by `_require_platform_admin`)
  - `GET /privacy`, `PUT /privacy`, `GET /privacy/egress-check`, `POST /privacy/export`, `POST /privacy/delete`
  - `GET /settings`, `PUT /settings`, `GET /license`, `POST /license/upload` (`_verify_license_hmac`)
  - `GET /system-health`, `POST /diagnostics/bundle` (`_redact_value`), `GET /system-info`, `GET /usage` ([admin.py:get_tenant_usage](./admin.py#L1787-L1806))
- **`alerts.py`** (prefix `/api/v1`, tag `alerts`):
  - `GET/POST /alerts/rules`, `PATCH/DELETE /alerts/rules/{rule_id}`, `POST /alerts/rules/preview`
  - `GET /alerts/firing`, `GET/POST /alerts/silences`, `DELETE /alerts/silences/{silence_id}`
  - `GET/POST /alerts/channels`, `DELETE /alerts/channels/{channel_id}`, `POST /alerts/channels/{channel_id}/test`
  - `GET/POST /alerts/webhooks`, `DELETE /alerts/webhooks/{webhook_id}`
  - `GET /incidents`, `PATCH /incidents/{incident_id}`, `POST /incidents/{incident_id}/acknowledge`, `POST /incidents/{incident_id}/resolve`
  - Store: `PostgresAlertStore` ([alerts.py:_run_tx_sync](./alerts.py#L644-L655))
- **`authority.py`** (prefix `/api/v1/authority`, tag `authority`):
  - `GET /policies`, `PUT /policies/{entity_type}/{attribute_name}`, `GET /conflicts`, `POST /overrides`, `DELETE /overrides/{override_id}`
- **`autodiscovery.py`** (prefix `/api/v1/autodiscovery`, tag `autodiscovery`):
  - `GET/POST /policies` ([autodiscovery.py:upsert_policy](./autodiscovery.py#L297-L312)), `GET /runs` ([autodiscovery.py:list_runs](./autodiscovery.py#L315-L322)), `GET /staged` ([autodiscovery.py:list_staged_entities](./autodiscovery.py#L325-L333)), `POST /staged/{entity_id}/approve` ([autodiscovery.py:approve_staged_entity](./autodiscovery.py#L336-L362)), `POST /staged/{entity_id}/ignore` ([autodiscovery.py:ignore_staged_entity](./autodiscovery.py#L365-L391))
- **`connections.py`** (prefix `/api/v1/connections`, tag `connections`):
  - `GET/POST /sources`, `PUT/DELETE /sources/{source_id}`, `POST /sources/{source_id}/test`
  - `POST /connectors/test`, `GET/POST /connectors`, `PUT/DELETE /connectors/{connector_id}`, `POST /connectors/{connector_id}/sync`, `GET /connectors/{connector_id}/logs`
  - `GET/POST /agents/enrollment-tokens`, `DELETE /agents/enrollment-tokens/{token_id}`, `POST /agents/enroll` (unauthenticated, single-use `consume_enrollment_token`), `GET /agents`, `POST /agents/{host_id}/update`, `PATCH /agents/{host_id}/ring`, `GET/PUT /agents/rollout-policy`, `POST /agents/rollout-promote`
  - `GET/PUT /ai-engine`, `GET /secrets/refs`, `POST /secrets/rotate`, `GET/PUT /retention`
- **`connectors_manifests.py`** (prefix `/api/v1/connectors`, tag `connectors`):
  - `GET /manifests`, `GET /manifests/{connector_id}`, `POST /manifests/validate`, `POST /{connector_id}/probe`
- **`correlation_policies.py`** (prefix `/api/v1/correlation`, tag `correlation`):
  - `GET/PUT /policy`, `POST /policy/dry-run`, `GET /events`, `GET /events/{alert_event_id}`
- **`dashboards.py`** (no router prefix; full paths under `/api/v1/...`, tag `dashboards`):
  - `GET /api/v1/dashboards/templates`, `GET /api/v1/dashboards/teams`, `GET/POST /api/v1/dashboards`, `GET/PUT/DELETE /api/v1/dashboards/{dashboard_id}`, `POST /api/v1/dashboards/{dashboard_id}/duplicate`
  - `GET /api/v1/dashboards/{dashboard_id}/versions`, `POST /api/v1/dashboards/{dashboard_id}/versions/{version_number}/restore`
  - `GET/POST /api/v1/dashboards/{dashboard_id}/kiosk-tokens`, `DELETE /api/v1/dashboards/{dashboard_id}/kiosk-tokens/{token_id}` ([dashboards.py:revoke_kiosk_token](./dashboards.py#L3078-L3100)), `GET /api/v1/kiosk/dashboards/{dashboard_id}` (`require_kiosk_token`)
  - `GET/POST /api/v1/saved-views`, `PATCH/DELETE /api/v1/saved-views/{view_id}`
  - `GET/POST /api/v1/reports`, `GET /api/v1/reports/runs/{run_id}/download`, `PUT/DELETE /api/v1/reports/{report_id}`, `POST /api/v1/reports/{report_id}/run`, `GET /api/v1/reports/{report_id}/runs`
- **`enterprise.py`** (prefix `/api/v1`, tag `enterprise`):
  - `GET /audit-logs`, `GET /audit-logs/export`
  - `GET/POST /sso/providers`, `POST /sso/providers/{provider_id}/test`, `POST /sso/saml/exchange`
  - `POST /connectors/dynatrace/sync`, `POST /connectors/manageengine/sync`
  - `POST/GET /auth/tokens`, `DELETE /auth/tokens/{token_id}`, `POST /auth/sso/discover` (unauthenticated, IP rate-limited), `POST/GET /auth/invites`, `POST /auth/invites/accept` (unauthenticated)
- **`flows.py`** (prefix `/api/v1/flows`, tag `flows`):
  - `GET /top-talkers`, `GET /conversations`, `GET /exporters`, `PUT /policies`
- **`hosts.py`** (prefix `/api/v1/hosts`, tag `hosts`):
  - `GET ""`, `GET/POST /maintenance`, `DELETE /maintenance/{window_id}`, `POST /bulk-tags`, `GET /{host_id}`, `PATCH /{host_id}/metadata`, `DELETE /{host_id}`
- **`incidents.py`** (prefix `/api/v1`, tag `incidents-u9`):
  - `POST /incidents/bulk-acknowledge`, `POST /incidents/simulate`, `GET /incidents/{incident_id}`, `POST /incidents/{incident_id}/mute`, `PATCH /incidents/{incident_id}/assign`, `POST /incidents/{incident_id}/comments`, `POST /incidents/{incident_id}/tickets`, `POST /incidents/{incident_id}/tickets/{ticket_id}/approve`, `POST /incidents/{incident_id}/rca/feedback`
- **`logs.py`** (prefix `/api/v1/logs`, tag `logs`):
  - `GET /query`, `GET /stream` (SSE), `GET /context`, `POST /reveal`
- **`metrics.py`** (prefix `/api/v1/metrics`, tag `metrics`):
  - `GET /query`, `GET /stream` (SSE)
- **`overview.py`** (prefix `/api/v1`, tag `overview`):
  - `GET /overview`, `GET /workspace-status`
- **`profile_packs.py`** (prefix `/api/v1/profile-packs`, tag `profile-packs`):
  - `GET ""`, `GET /{pack_id}`, `POST ""` ([profile_packs.py:upsert_profile_pack](./profile_packs.py#L262-L277)), `DELETE /{pack_id}/{version}` ([profile_packs.py:delete_profile_pack](./profile_packs.py#L280-L298))
- **`promql.py`** (prefix `/api/v1`, tag `promql`):
  - `GET/POST /query`, `GET/POST /query_range`, `GET/POST /series`, `GET/POST /labels`, `GET /label/{name}/values`
- **`rca.py`** (prefix `/api/v1`, tag `rca`):
  - `POST /incidents/{incident_id}/rca`, `GET /incidents/{incident_id}/rca`
- **`reconciliation.py`** (prefix `/api/v1`, tag `reconciliation`):
  - `GET/POST /inventory/adapters`, `POST/GET /reconciliation/plans`, `GET /reconciliation/plans/{plan_id}`, `POST /reconciliation/plans/{plan_id}/approve`, `POST /reconciliation/plans/{plan_id}/apply` ([reconciliation.py:apply_reconciliation_plan](./reconciliation.py#L649-L665))
- **`resolution.py`** (prefix `/api/v1`, tag `resolution`):
  - `GET /resolution/candidates`, `POST /resolution/merge`, `POST /resolution/{link_id}/split`, `POST /resolution/candidates/{candidate_id}/reject`, `POST /resolution/candidates/{candidate_id}/undo`
- **`saas_completeness.py`** (prefix `/api/v1`, tag `saas-completeness`):
  - `GET /notifications`, `POST /notifications/{notification_id}/read`, `POST /notifications/read-all`, `GET/PUT /users/me/preferences`, `GET /activity`, `GET /workspaces`, `GET /status-page` ([saas_completeness.py:get_status_page](./saas_completeness.py#L667-L683)), `POST /config/export` ([saas_completeness.py:export_workspace_config](./saas_completeness.py#L737-L750)), `POST /config/import` ([saas_completeness.py:import_workspace_config](./saas_completeness.py#L753-L785))
  - Exported helper: `emit_notification`
- **`service_health.py`** (prefix `/api/v1`, tag `service-health`):
  - `GET /services/executive-summary`, `GET /services/executive-summary/export`, `GET/POST /services`, `PUT/DELETE /services/{service_id}`
  - `GET/POST /slos`, `PUT/DELETE /slos/{slo_id}`, `GET /slos/{slo_id}/evaluation`
  - `GET /capacity/forecasts`, `GET /changes/correlations`, `GET/POST /changes`, `DELETE /changes/{change_id}`
  - Store: `PostgresServiceHealthStore` ([service_health.py:query_slo_buckets](./service_health.py#L1186-L1277), [service_health.py:query_capacity_series](./service_health.py#L1279-L1331))
- **`sources_freshness.py`** (prefix `/api/v1/sources`, tag `sources-freshness`):
  - `GET /freshness` (helpers: `compute_thresholds`, `compute_freshness_state`)
- **`storage_inventory.py`** (prefix `/api/v1/storage`, tag `storage-inventory`):
  - `GET /overview`, `GET /arrays`, `GET /arrays/{array_id}`, `GET /volumes`, `GET /capacity`, `GET /capacity/export`, `GET /paths`, `GET /initiators`
  - Store: `PostgresStorageInventoryStore` ([storage_inventory.py:PostgresStorageInventoryStore](./storage_inventory.py#L1170-L1796))
- **`storage_sources.py`** (prefix `/api/v1/storage`, tag `storage`):
  - `GET/POST /sites`, `GET/POST /sources`, `POST /sources/test`, `POST /sources/import-csv`, `GET/PATCH/DELETE /sources/{source_id}`, `POST /sources/{source_id}/poll`, `POST /sources/{source_id}/credentials/rotate`, `POST /sources/{source_id}/retry`
- **`telemetry_profiles.py`** (prefix `/api/v1/telemetry`, tag `telemetry-profiles`):
  - `GET/POST /profiles`, `POST /profiles/seed-presets`, `POST /profiles/test`, `DELETE /profiles/{profile_id}`, `GET/POST /targets`, `DELETE /targets/{target_id}`, `GET/POST /json-endpoints`
- **`topology.py`** (prefix `/api/v1`, tag `topology`):
  - `GET /topology` ([topology.py:get_topology](./topology.py#L821-L855)) — `limit` 1..2000, optional edge filters (`source`, `min_confidence`, `freshness`, `relationship_type`), `include_storage`
  - `GET /topology/cmdb-diff` ([topology.py:get_cmdb_diff](./topology.py#L858-L863))
  - `GET /topology/blast-radius` ([topology.py:get_topology_blast_radius](./topology.py#L867-L873))
  - `POST /connectors/servicenow/sync` ([topology.py:trigger_servicenow_sync](./topology.py#L876-L914))
  - `POST /connectors/servicenow/webhook` ([topology.py:receive_servicenow_webhook](./topology.py#L917-L932))
  - `POST /topology/cmdb-diff/create-record` ([topology.py:create_cmdb_record](./topology.py#L944-L1087))
  - Store dependency: `get_topology_store` ([topology.py:get_topology_store](./topology.py#L817-L818))
- **`traces.py`** (prefix `/api/v1/traces`, tag `traces`):
  - `GET ""`, `GET /{trace_id}`
- **`webhooks_alerts.py`** (prefix `/api/v1/webhooks/alerts`, tag `alert-webhooks`):
  - `GET /catalog`, `GET/POST /endpoints`, `PATCH/DELETE /endpoints/{endpoint_id}`, `POST /{source_type}/{endpoint_id}` (unauthenticated inbound receiver)

## Invariants

- **Auth & RBAC:** Authenticated endpoints depend on `require_permission(...)` or `require_role(...)` from `app.rbac`. Intentionally unauthenticated endpoints are `POST /api/v1/connections/agents/enroll` (single-use enrollment token), `POST /api/v1/auth/sso/discover` (IP rate-limited), `POST /api/v1/auth/invites/accept` (invite token), `GET /api/v1/kiosk/dashboards/{dashboard_id}` (header-only `X-Kiosk-Token`), and `POST /api/v1/webhooks/alerts/{source_type}/{endpoint_id}` (IP allowlist + HMAC/Bearer/Basic + replay window + `_STORM_BREAKER`).
- **Tenant Isolation (RLS):** PostgreSQL stores set `SELECT set_config('app.tenant_id', %s, true)` inside transactions ([service_health.py:814-817](./service_health.py#L814-L817), [storage_inventory.py:1176-1183](./storage_inventory.py#L1176-L1183)). ClickHouse queries filter explicitly by `tenant_id = %(tenant_id)s` ([service_health.py:1215-1216](./service_health.py#L1215-L1216), [service_health.py:1245-1246](./service_health.py#L1245-L1246)).
- **SSRF & Secret Safety:** Outbound URLs (webhooks, ServiceNow sync/writeback, reconciliation apply, storage probes, config import, alert channel test) pass through `validate_webhook_url` or pinned-IP probes ([topology.py:883](./topology.py#L883), [topology.py:1004](./topology.py#L1004), [reconciliation.py:642](./reconciliation.py#L642), [saas_completeness.py:772](./saas_completeness.py#L772)).
- **Bounded Resources & Limits:**
  - `admin.py`: CSV import capped at 256 KiB / 500 rows; branding logo `<= 128 KiB` (hex color, no `http(s)`); offline manifest `<= 256 KiB`; privacy delete requires `confirm_tenant_id`.
  - `dashboards.py`: `MAX_WIDGETS_PER_DASHBOARD = 40`, `MAX_VERSION_HISTORY_LIMIT = 50`, `MAX_REPORT_RECIPIENTS = 50`, `MAX_REPORT_BYTES`.
  - `hosts.py`: bulk tags capped at 500 `host_id`s.
  - `profile_packs.py`: `cel_cost_limit <= 10000`, `max_labels <= 16`, `max_label_value_bytes <= 128`, `local_json.max_body_bytes <= 1048576`.
  - `correlation_policies.py`: enforces `llm_enabled=False`, `require_explanation=True`.
  - `reconciliation.py`: dry-run-first, `max_tombstone_ratio` circuit breaker, apply requires `confirm_writeback=true`.
  - `saas_completeness.py`: `POST /config/import` enforces `MAX_CONFIG_IMPORT_BYTES` (413 on overflow, [saas_completeness.py:760-765](./saas_completeness.py#L760-L765)).
  - `service_health.py`: `list_changes` capped to `MAX_CHANGES_LIMIT`; `list_incidents` capped to `200`; `query_slo_buckets` SQL `LIMIT 50000`; `query_capacity_series` SQL `LIMIT 100000` ([service_health.py:972](./service_health.py#L972), [service_health.py:1114](./service_health.py#L1114), [service_health.py:1221](./service_health.py#L1221), [service_health.py:1310](./service_health.py#L1310)).
  - `storage_inventory.py`: `get_array_detail` limits volumes to `1000`, health states to `500`, change events to `200`; `list_volumes` limits to `2000` ([storage_inventory.py:1534](./storage_inventory.py#L1534), [storage_inventory.py:1547](./storage_inventory.py#L1547), [storage_inventory.py:1559](./storage_inventory.py#L1559), [storage_inventory.py:1757](./storage_inventory.py#L1757)).
  - `topology.py`: `GET /topology` bounds `limit` to `1..2000`; `entity_id` max length `128`; `POST /topology/cmdb-diff/create-record` resolves bearer tokens only from `env:ZENVORA_*` ([topology.py:823](./topology.py#L823), [topology.py:935-939](./topology.py#L935-L939)).
  - `traces.py`: `trace_id` validated as 16–32 hex chars; identical 404 for missing or cross-tenant traces; `mask_pii` applied to log queries/streams/context and trace attributes/events.
  - `webhooks_alerts.py`: 1 MiB body cap, 300s replay window, anti-tenant spoofing check.
- **Known Implementation Gaps & Subtle Defects:**
  - `autodiscovery.py` ([lines 305, 355, 384](./autodiscovery.py#L305-L384)) and `profile_packs.py` ([lines 270, 291](./profile_packs.py#L270-L291)) call synchronous `audit.emit(...)`, which does **not** exist on `AuditLogger` or `PostgresAuditLogger` (`api/app/audit.py` only defines `async def log(...)`).
  - `admin.py:1794`: `get_tenant_usage` calls `store.list_api_tokens(auth.tenant_id)` inside `try/except Exception` returning `0.0`, while the other 5 usage meters return static constants (`0.0`, `0.0`, `30.0`, `0.0`, `1.0`).
  - `alerts.py:642`: `PostgresAlertStore._run_tx` contains dead `raise AssertionError("unreachable")` on the non-`win32` async branch because `_exec` (`alerts.py:654-655`) always calls `asyncio.to_thread(self._run_tx_sync, ...)`.
  - `dashboards.py:3070`: `create_kiosk_token` returns `kiosk_url` with raw token in the hash fragment (`#/dashboards/{dashboard_id}?kiosk=1&token={raw_token}`), whereas the API endpoint strictly requires header-only `X-Kiosk-Token`.
  - `reconciliation.py:649-651`: `connector_id` is hardcoded to `"servicenow"` in both branches.
  - `saas_completeness.py`: `GET /status-page` ([lines 667-683](./saas_completeness.py#L667-L683)) returns static operational metrics; `POST /config/export` ([lines 737-750](./saas_completeness.py#L737-L750)) returns empty category lists on a fresh `ConfigExportBundle`; `POST /config/import` ([lines 753-785](./saas_completeness.py#L753-L785)) validates URLs and counts items without persisting them.
  - `service_health.py`: `list_incidents` ([lines 1157-1158, 1180-1181](./service_health.py#L1157-L1181)), `query_slo_buckets` ([lines 1274-1275](./service_health.py#L1274-L1275)), `query_capacity_series` ([lines 1328-1329](./service_health.py#L1328-L1329)), and `get_workspace_name` ([lines 1347-1349](./service_health.py#L1347-L1349)) swallow exceptions and fall back to empty results or `"Zenvora"`.
  - `storage_inventory.py`: catches `psycopg.errors.UndefinedTable` across read methods and returns empty/zeroed payloads ([storage_inventory.py:1250](./storage_inventory.py#L1250), [1424](./storage_inventory.py#L1424), [1564](./storage_inventory.py#L1564), [1762](./storage_inventory.py#L1762)).

## Side Effects

- **PostgreSQL Reads/Writes:** Mutates tenant-scoped control-plane tables (`alert_rules`, `service_definitions`, `service_slos`, `change_events`, `entities`, `audit_logs`, `connector_configs`, dashboards, reports, kiosk tokens, storage sources/sites, users, teams, tenants, SSO providers, tokens, invites, reconciliation plans, authority policies/overrides, autodiscovery policies/staged entities, telemetry profiles/targets/packs, flow configs).
- **ClickHouse Queries:** Read-only queries against `metrics_samples`, `metrics_series`, `metrics_1m`, `metrics_5m`, `metrics_1h`, `logs`, `otel_traces`, and `zenvora.flows_1m`.
- **Outbound Network Calls:** ServiceNow CMDB sync/CI creation (`topology.py:900-909`, `1031-1032`), Dynatrace/ManageEngine sync, alert webhook/channel test dispatches, storage/source connectivity probes, gateway SSE relay (`/v1/live/stream`), and ticket creation.
- **Audit Logging & Notifications:** Appends immutable `audit_logs` records (except `autodiscovery.py` / `profile_packs.py` calling missing `audit.emit`), emits in-app notifications via `saas_completeness.emit_notification`, and invokes `ai.llm.rag.RagRetriever` / `ai.llm.explainer.RcaExplainer` / `ai.rca.engine.DeterministicRcaEngine` / `ai.correlation.pipeline.evaluate_policy_dry_run` where applicable.
- **In-Memory Fallback State:** `saas_completeness.py`, `storage_sources.py`, `storage_inventory.py` provide in-memory store implementations used in tests or overrides; `webhooks_alerts.py` keeps module-level `_STORM_BREAKER`; `enterprise.py` keeps module-level `_discover_rate_limiter`.

## Verification

Run control-plane API tests from repository root with:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest api/tests -q
```

*(Note: Not executed during documentation bootstrap because no shell tool was available in this worker session.)*
