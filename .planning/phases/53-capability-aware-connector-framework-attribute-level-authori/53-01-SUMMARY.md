---
phase: 53-capability-aware-connector-framework-attribute-level-authori
plan: 01
subsystem: connectors-and-api
tags: [postgres, rls, rbac, connector-manifest, error-taxonomy, fastapi]
requires: []
provides:
  - "00025_phase53_connector_authority_cmdb.sql (6 tenant-scoped tables with FORCE ROW LEVEL SECURITY and zenvora_app grants)"
  - "authority:write and admin-only cmdb:writeback RBAC permissions in api/app/rbac.py"
  - "connectors/manifests/ 5-class error taxonomy and Draft 2020-12 validated connector-manifest.v1 registry"
  - "Tenant-scoped /api/v1/connectors/manifests* and /api/v1/connectors/{connector_id}/probe FastAPI endpoints"
affects:
  - storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql
  - api/app/rbac.py
  - connectors/manifests/__init__.py
  - connectors/manifests/errors.py
  - connectors/manifests/registry.py
  - api/app/routers/connectors_manifests.py
  - api/app/main.py
tech-stack:
  added: []
  patterns:
    - "5-class fail-fast connector error taxonomy (retryable strictly rate_limited and transient)"
    - "connector-manifest.v1 registry validated against contracts/v1/connector-manifest.v1.schema.json"
    - "Tenant-isolated Postgres RLS via app.tenant_id and zenvora_app grants"
key-files:
  created:
    - storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql
    - connectors/manifests/__init__.py
    - connectors/manifests/errors.py
    - connectors/manifests/registry.py
    - api/app/routers/connectors_manifests.py
  modified:
    - api/app/rbac.py
    - api/app/main.py
key-decisions:
  - "Kept built-in connector-manifest.v1 capabilities[] strictly within the 18 schema-allowed enum values in contracts/v1/connector-manifest.v1.schema.json; cmdb_writeback is gated via explicit authoritative_sync opt-in + admin-only cmdb:writeback RBAC."
  - "Mounted api/app/routers/connectors_manifests.py with prefix='/api/v1/connectors' so /manifests, /manifests/validate, /manifests/{connector_id}, and /{connector_id}/probe all resolve under /api/v1/connectors/..."
status: complete
commits: 0
---

# Phase 53 Plan 01: Capability-Aware Connector Manifests, 5-Class Error Taxonomy & Phase 53 Schema Summary

**Additive Phase 53 PostgreSQL schema (6 RLS-enforced tables), admin-only `cmdb:writeback` RBAC, 5-class connector error taxonomy, `connector-manifest.v1` registry, and `/api/v1/connectors/manifests*` + `/{connector_id}/probe` FastAPI endpoints.**

## Performance

- **Tasks:** 3/3 completed (git commits intentionally omitted per orchestrator instruction)
- **Files created:** 5
- **Files modified:** 2

## Accomplishments

1. **Task 1 (`[HUMAN REVIEW]`) — Additive Postgres Migration & RBAC:**
   - Created `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql` (`-- +goose Up` / `-- +goose Down`, zero edits to `00001..00024`) defining `connector_manifests`, `attribute_authority_policies`, `attribute_manual_overrides`, `attribute_conflicts`, `inventory_adapters` (enforcing `CHECK (read_only = true)` and `CHECK (arbitrary_sql_forbidden = true)`), and `reconciliation_plans` (`dry_run BOOLEAN NOT NULL DEFAULT true`, constrained `status`).
   - Enabled and forced RLS (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`) with `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid` policies and `GRANT SELECT, INSERT, UPDATE, DELETE TO zenvora_app` on all 6 tables.
   - Updated `api/app/rbac.py` to add `"authority:write"` to `_OPERATOR_PERMISSIONS` and `"cmdb:writeback"` to `_ADMIN_PERMISSIONS` only.

2. **Task 2 — `connectors/manifests/` 5-Class Error Taxonomy & `connector-manifest.v1` Registry:**
   - Created `connectors/manifests/errors.py` with `ConnectorErrorClass` (`auth_failed`, `permission_denied`, `rate_limited`, `unsupported_op`, `transient`), `RETRYABLE_ERROR_CLASSES = frozenset({'rate_limited', 'transient'})`, `ClassifiedConnectorError`, `classify_http_status()`, and `health_status_for_error()`.
   - Created `connectors/manifests/registry.py` with built-in `connector-manifest.v1` documents for `servicenow`, `dynatrace`, `manageengine`, `readonly_db_allowlisted`, `csv_file_drop`, and `cmdb_generic_api`, Draft 2020-12 JSON Schema validation against `contracts/v1/connector-manifest.v1.schema.json` (plus structural fallback), and `assert_capability_supported()` failing fast with `ClassifiedConnectorError(error_class="unsupported_op", status_code=501)`.
   - Created `connectors/manifests/__init__.py` exporting the public API.

3. **Task 3 (`[HUMAN REVIEW]`) — Tenant-Scoped FastAPI Router:**
   - Created `api/app/routers/connectors_manifests.py` with `prefix="/api/v1/connectors"`, implementing:
     - `GET /api/v1/connectors/manifests` (`topology:read`, merges built-in manifests with RLS-scoped `connector_manifests` overrides)
     - `GET /api/v1/connectors/manifests/{connector_id}` (`topology:read`, 404 if unknown)
     - `POST /api/v1/connectors/manifests/validate` (`connectors:sync`, 422 on schema/invariant failure)
     - `POST /api/v1/connectors/{connector_id}/probe` (`connectors:sync`, returns HTTP 501 `error_class="unsupported_op"` on unsupported capabilities and never simulates success)
   - Registered `connectors_manifests_router.router` in `api/app/main.py`.

## `[HUMAN REVIEW]` Items Requiring Gate Sign-Off

Per `AGENTS.md` security human-review gate:
1. `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql` — 6 new tables with `FORCE ROW LEVEL SECURITY` (`app.tenant_id` policies) and `zenvora_app` grants.
2. `api/app/rbac.py` — New permissions `"authority:write"` (`_OPERATOR_PERMISSIONS`) and `"cmdb:writeback"` (`_ADMIN_PERMISSIONS` only).
3. `api/app/routers/connectors_manifests.py` — New tenant-scoped API endpoints enforcing `require_permission` and Postgres RLS (`app.tenant_id`).

## Verification Outputs

- **Migration & RBAC check (PowerShell):** `Select-String` confirmed 6 `FORCE ROW LEVEL SECURITY` statements and >= 6 `zenvora_app` grants; `ROLE_PERMISSIONS` assertions passed (`00025 + RBAC verified`); `api\.venv\Scripts\ruff.exe check api/app/rbac.py` passed.
- **Manifests & Error Taxonomy check:** `python -c` assertions on `classify_http_status`, `is_retryable_error_class`, `get_manifest('servicenow')` passed; `api\.venv\Scripts\ruff.exe check connectors/manifests` passed.
- **Schema Conformance (system `python` with `jsonschema`):** All 6 built-in manifests validated with 0 errors against `contracts/v1/connector-manifest.v1.schema.json`; `python -m pytest tests\contracts\test_phase48_conformance.py -v` -> **55 passed in 0.85s**. (Note: `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py` fails collection with `ModuleNotFoundError: No module named 'jsonschema'` because `jsonschema` is installed in system Python rather than `api\.venv`.)
- **Router OpenAPI & TestClient check:** Confirmed `/api/v1/connectors/manifests`, `/api/v1/connectors/manifests/validate`, `/api/v1/connectors/manifests/{connector_id}`, and `/api/v1/connectors/{connector_id}/probe` in `app.openapi()['paths']`; 8/8 `TestClient` assertions passed (200/404/422/501 `unsupported_op`).
- **Ruff check on new/modified Python files:** `api\.venv\Scripts\ruff.exe check api/app/rbac.py api/app/routers/connectors_manifests.py connectors/manifests` -> `All checks passed!`. (Note: `api/app/main.py` has 1 pre-existing `E501` at line 59 on `allow_headers`.)

## Deviations from Plan

- **Plan-checker notes applied:**
  1. Kept built-in `capabilities[]` strictly within the 18 schema-allowed enum values; gated `cmdb_writeback` via explicit `cmdb_writeback_opted_in` flag and admin-only `cmdb:writeback` RBAC.
  2. Used `prefix="/api/v1/connectors"` on `api/app/routers/connectors_manifests.py` so all 4 endpoints mount under `/api/v1/connectors/...`.
- **Git commits:** Not run per orchestrator instruction (`Do NOT run git commit or touch unrelated dirty files`).

## Self-Check: PASSED

- Verified `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql` exists on disk.
- Verified `api/app/rbac.py`, `api/app/main.py`, `api/app/routers/connectors_manifests.py`, `connectors/manifests/__init__.py`, `connectors/manifests/errors.py`, and `connectors/manifests/registry.py` exist on disk and pass verification checks.
