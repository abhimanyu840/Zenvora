---
phase: 53-capability-aware-connector-framework-attribute-level-authori
plan: 03
subsystem: connectors-inventory-reconciliation
tags: [cmdb, inventory, allowlisted-sql, ssrf, secret-ref, rbac, rls, audit-logs]
requires:
  - phase: 53-01
    provides: connector-manifest.v1 registry, assert_capability_supported, ClassifiedConnectorError
  - phase: 53-02
    provides: attribute authority policies and PostgreSQL 00025 schema (inventory_adapters, reconciliation_plans)
provides:
  - Static immutable ALLOWLISTED_QUERY_TEMPLATES registry with typed parameter binding (arbitrary SQL forbidden)
  - inventory-adapter.v1 config validator and runtime adapters (standalone_no_cmdb, readonly_db_allowlisted, csv_file_drop, cmdb_generic_api, cmdb_servicenow)
  - Dry-run-first ReconciliationEngine with max_tombstone_ratio circuit breaker and opt-in-only CMDB writeback
  - Tenant-scoped /api/v1/inventory/adapters and /api/v1/reconciliation/plans endpoints with cmdb:writeback RBAC and audit_logs
affects: [connectors, api, reconciliation, cmdb]
tech-stack:
  added: []
  patterns:
    - MappingProxyType static query template registry (zero raw SQL interpolation)
    - Dry-run-first plan -> approve -> apply state machine with max_tombstone_ratio circuit breaker
    - Opt-in cmdb_writeback gated via adapter.mode / cmdb_writeback_enabled + cmdb:writeback RBAC (no invalid manifest enum)
key-files:
  created:
    - connectors/inventory/__init__.py
    - connectors/inventory/templates.py
    - connectors/inventory/adapters.py
    - connectors/inventory/reconciler.py
    - api/app/routers/reconciliation.py
  modified:
    - api/app/main.py
decisions:
  - "Gated cmdb_writeback via adapter.mode='authoritative_sync' / explicit cmdb_writeback_enabled=True and RBAC cmdb:writeback rather than adding an invalid capability to connector-manifest.v1.schema.json."
  - "Handled nullable/omitted source_instance_id in validate_inventory_adapter_config() for standalone_no_cmdb and csv_file_drop, validating against inventory-adapter.v1.schema.json when full contract envelope + source_instance_id are present."
status: complete
actuals:
  tasks: 3
  commits: 0
notes:
  - "Per orchestrator instructions, git commit was not executed and unrelated dirty files were not touched."
---

# Phase 53 Plan 03: Optional CMDB & Read-Only Inventory Reconciliation Summary

Implemented the optional CMDB and generic read-only inventory adapter runtime (`connectors/inventory/`) with static allowlisted query templates, dry-run-first `plan -> approve -> apply` reconciliation with `max_tombstone_ratio` circuit breaking, and tenant-scoped `/api/v1/inventory/*` & `/api/v1/reconciliation/*` endpoints (`api/app/routers/reconciliation.py`).

## Tasks Completed

1. **Task 1 `[HUMAN REVIEW]` — Allowlisted template registry & `inventory-adapter.v1` runtime**
   - `connectors/inventory/templates.py`: Immutable `MappingProxyType` `ALLOWLISTED_QUERY_TEMPLATES` (`generic_hosts_v1`, `generic_services_v1`, `generic_relationships_v1`, `servicenow_cmdb_ci_v1`) with typed parameter validation (`string`, `integer`, `timestamp`, `uuid`), `max_rows <= 50000`, `timeout_seconds <= 60`, and strict rejection of arbitrary SQL or unknown `template_ref`s.
   - `connectors/inventory/adapters.py`: `validate_inventory_adapter_config()` enforcing `read_only=True`, `arbitrary_sql_forbidden=True`, Vault `secret_ref` validation (`validate_secret_ref`), SSRF URL validation (`validate_webhook_url`), nullable `source_instance_id` for `standalone_no_cmdb` / `csv_file_drop`, `parse_csv_inventory_rows()`, and runtime adapters (`StandaloneNoCmdbAdapter`, `ReadonlyDbAllowlistedAdapter`, `CsvFileDropAdapter`, `CmdbGenericApiAdapter`, `CmdbServiceNowAdapter`).
2. **Task 2 — Dry-run-first `ReconciliationEngine`**
   - `connectors/inventory/reconciler.py`: `build_reconciliation_plan()`, `approve_plan_transition()`, `apply_reconciliation_plan()`, and `ReconciliationEngine` enforcing `dry_run=True` on creation, `max_tombstone_ratio` (default `0.20`) circuit breaking (`blocked_mass_delete`), bounded `diff_items` & `max_batch_size <= 500`, and opt-in-only `cmdb_writeback` (`ClassifiedConnectorError('unsupported_op', status_code=501)` when disabled).
3. **Task 3 `[HUMAN REVIEW]` — Tenant-scoped reconciliation router**
   - `api/app/routers/reconciliation.py`: Exposes `GET/POST /api/v1/inventory/adapters`, `POST/GET /api/v1/reconciliation/plans`, `GET /api/v1/reconciliation/plans/{plan_id}`, `POST /api/v1/reconciliation/plans/{plan_id}/approve`, and `POST /api/v1/reconciliation/plans/{plan_id}/apply` under `app.tenant_id` RLS, `cmdb:writeback` RBAC, SSRF/secret_ref checks, and immutable `audit_logs`.
   - `api/app/main.py`: Registered `reconciliation_router`.

## `[HUMAN REVIEW]` Items for Phase Completion Gate

- `connectors/inventory/templates.py`: Static `ALLOWLISTED_QUERY_TEMPLATES` SQL/endpoint definitions and parameter binding rules (T-53-07).
- `connectors/inventory/adapters.py`: SSRF (`validate_webhook_url`) and Vault `secret_ref` (`validate_secret_ref`) enforcement on adapter configs (T-53-08).
- `api/app/routers/reconciliation.py`: PostgreSQL `app.tenant_id` RLS queries, `cmdb:writeback` RBAC gating on `/approve` & `/apply`, `confirm_writeback` + opt-in checks, and immutable `audit_logs` entries (T-53-09).

## Verification Results

- `connectors/inventory/templates.py` & `adapters.py` smoke check + `api\.venv\Scripts\ruff.exe check connectors/inventory/templates.py connectors/inventory/adapters.py`: **passed** (`Inventory templates & adapters verified`, `All checks passed!`).
- `connectors/inventory/reconciler.py` circuit breaker check + `api\.venv\Scripts\ruff.exe check connectors/inventory`: **passed** (`Reconciler circuit breaker verified`, `All checks passed!`).
- `api/app/main.py` route registration check + `api\.venv\Scripts\ruff.exe check connectors/inventory api/app/routers/reconciliation.py`: **passed** (`reconciliation router registered`, `All checks passed!`). Note: `api/app/main.py` has a pre-existing E501 on line 61 (CORS headers), untouched per scope boundary.
- Functional suite (arbitrary SQL rejection, SSRF/secret_ref rejection, `standalone_no_cmdb`, CSV parsing, `plan -> approve -> apply` 501 `unsupported_op` gate): **passed** (`All functional checks passed`).
- `python -m pytest tests\contracts\test_phase48_conformance.py -v`: **55 passed in 1.09s** (using system `python` where `jsonschema` is installed; `api\.venv\Scripts\python.exe` lacks `jsonschema`).

## Self-Check: PASSED

- `connectors/inventory/__init__.py`: FOUND
- `connectors/inventory/templates.py`: FOUND
- `connectors/inventory/adapters.py`: FOUND
- `connectors/inventory/reconciler.py`: FOUND
- `api/app/routers/reconciliation.py`: FOUND
- `api/app/main.py`: MODIFIED & VERIFIED
- `.planning/phases/53-capability-aware-connector-framework-attribute-level-authori/53-03-SUMMARY.md`: FOUND
