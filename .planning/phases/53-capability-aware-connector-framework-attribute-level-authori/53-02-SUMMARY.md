---
phase: 53-capability-aware-connector-framework-attribute-level-authori
plan: 02
subsystem: connectors-resolution-and-authority-api
tags: [authority, precedence, stale-fallback, conflicts, overrides, error-taxonomy, rls, rbac]
dependency_graph:
  requires: [53-01]
  provides:
    - resolve_attributes_with_provenance with stale_fallback, manual_override, and conflict extraction
    - instance-aware entity_source_records upsert with 4-timestamp provenance and attribute_conflicts persistence
    - 5-class fail-fast error classification in ServiceNowClient, DynatraceClient, and OpManagerClient
    - /api/v1/authority/* tenant-scoped FastAPI router with RBAC, RLS, and immutable audit_logs
  affects:
    - connectors/resolution/precedence.py
    - connectors/resolution/service.py
    - connectors/servicenow/client.py
    - connectors/dynatrace/client.py
    - connectors/manageengine/client.py
    - api/app/routers/authority.py
    - api/app/main.py
tech-stack:
  added: []
  patterns:
    - ClassifiedConnectorError subclassing per connector client
    - PostgreSQL FORCE ROW LEVEL SECURITY via app.tenant_id + append_audit_log
key-files:
  created:
    - api/app/routers/authority.py
  modified:
    - connectors/resolution/precedence.py
    - connectors/resolution/service.py
    - connectors/tests/test_resolution.py
    - connectors/servicenow/client.py
    - connectors/dynatrace/client.py
    - connectors/manageengine/client.py
    - api/app/main.py
decisions:
  - "Preserved merge_attributes() as a thin wrapper over resolve_attributes_with_provenance() so AUTHORITY_POLICY_ENABLED=false remains 100% backward compatible."
  - "Subclassed ClassifiedConnectorError in ServiceNowClientError, DynatraceClientError, and OpManagerClientError to preserve existing exception names while exposing error_class and status_code."
  - "Recorded immutable audit_logs entries via append_audit_log() on every manual override create and revoke in api/app/routers/authority.py."
status: complete
---

# Phase 53 Plan 02: Attribute-Level Authority Engine, Fail-Fast Connector Clients & Authority API Summary

Implemented the attribute-level authority resolution engine (`stale_fallback`, `manual_override`, and non-destructive `attribute_conflicts`), wired the 5-class error classifier into all three Python connector clients, and exposed the tenant-scoped `/api/v1/authority/*` router with RBAC, Postgres RLS, and immutable `audit_logs`.

## Tasks Completed

1. **Task 1: Attribute-level authority engine & instance-scoped provenance (`connectors/resolution/precedence.py`, `connectors/resolution/service.py`)**
   - Added `resolve_attributes_with_provenance()` supporting active unexpired/unrevoked `manual_overrides`, `stale_fallback` modes (`allow_lower_rank_if_fresh`, `keep_last_known`, `mark_unknown`), per-attribute winning provenance, and `competing_assertions` conflict extraction without dropping non-winning records.
   - Updated `EntityResolutionService._upsert_source_record()` to branch on `entity.source_instance_id` (`ON CONFLICT (tenant_id, source_instance_id, external_id) WHERE source_instance_id IS NOT NULL` vs `(tenant_id, source_system, external_id)`) and persist `source_type`, `source_event_time`, `observed_time`, `collected_time`, and `ingested_time`.
   - Updated `EntityResolutionService._recompute_entity_attributes()` to load `attribute_authority_policies` (when `AUTHORITY_POLICY_ENABLED=true`) and active `attribute_manual_overrides`, call `resolve_attributes_with_provenance()`, and upsert detected conflicts into `attribute_conflicts`.
   - Extended `connectors/tests/test_resolution.py` (9/9 tests passed).

2. **Task 2: 5-class error classifier in connector clients (`connectors/servicenow/client.py`, `connectors/dynatrace/client.py`, `connectors/manageengine/client.py`)**
   - Updated `ServiceNowClientError`, `DynatraceClientError`, and `OpManagerClientError` to subclass `ClassifiedConnectorError` with `error_class`, `status_code`, and `source_type`.
   - Updated `_request_with_retry()` / `_get_with_retry()` in all three clients to classify HTTP >= 400 responses via `classify_http_status()` and fail fast without sleeping/retrying for non-retryable classes (`auth_failed`, `permission_denied`, `unsupported_op`), retrying with bounded backoff only for `rate_limited` (429) and `transient` (5xx / transport errors).

3. **Task 3: `[HUMAN REVIEW]` Tenant-scoped `/api/v1/authority/*` router (`api/app/routers/authority.py`, `api/app/main.py`)**
   - Implemented `GET /api/v1/authority/policies` (`resolution:read`), `PUT /api/v1/authority/policies/{entity_type}/{attribute_name}` (`authority:write`), `GET /api/v1/authority/conflicts` (`resolution:read`, `limit <= 200`), `POST /api/v1/authority/overrides` (`authority:write` + `append_audit_log`), and `DELETE /api/v1/authority/overrides/{override_id}` (`authority:write` + `append_audit_log`).
   - Registered `authority_router.router` in `api/app/main.py`.

## Verification Results

- `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest connectors\tests -v`: **26 passed in 4.64s** (`test_canonical.py`, `test_dynatrace.py`, `test_manageengine.py`, `test_resolution.py`, `test_servicenow.py`).
- `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -c "from app.main import create_app; app = create_app(); paths = set(app.openapi()['paths'].keys()); ..."`: Confirmed all 5 `/api/v1/authority/*` paths registered in OpenAPI schema (`/api/v1/authority/conflicts`, `/api/v1/authority/overrides`, `/api/v1/authority/overrides/{override_id}`, `/api/v1/authority/policies`, `/api/v1/authority/policies/{entity_type}/{attribute_name}`).
  - Note: FastAPI in this environment wraps included routers as `_IncludedRouter` in `app.routes`, so `app.openapi()['paths']` was used to inspect flattened route paths.
- `api\.venv\Scripts\ruff.exe check connectors/resolution connectors/servicenow/client.py connectors/dynatrace/client.py connectors/manageengine/client.py api/app/routers/authority.py api/app/main.py`: **0 errors** in all Plan 53-02 files; **1 pre-existing E501** at `api/app/main.py:60` (untouched CORS `allow_headers` line).

## Deviations from Plan

- Updated `InMemoryResolutionCursor` in `connectors/tests/test_resolution.py` to support the expanded `entity_source_records`, `attribute_authority_policies`, `attribute_manual_overrides`, and `attribute_conflicts` SQL queries, and added 3 new unit tests covering `stale_fallback`, `manual_overrides`, conflict detection, and `source_instance_id` provenance persistence.

## `[HUMAN REVIEW]` Items

- `api/app/routers/authority.py`: RBAC permission enforcement (`resolution:read`, `authority:write`), PostgreSQL RLS tenant isolation (`SELECT set_config('app.tenant_id', ..., true)`), and immutable `audit_logs` writes (`append_audit_log`) for `attribute_manual_overrides` create/revoke.

## Self-Check: PASSED
