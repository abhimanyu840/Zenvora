---
phase: 49-canonical-envelope-lite-migration
plan: 05
subsystem: api
tags: [fastapi, freshness, local-first, rls, postgres, rbac]
requires:
  - phase: 49-02
    provides: Postgres migration 00021 tables (`source_instances`, `freshness_states`, `sync_checkpoints`)
provides:
  - Local-first read-only `GET /api/v1/sources/freshness` endpoint with cadence-derived 6-state evaluator
  - Unit tests covering all 6 freshness states, threshold floors, auth enforcement, and zero outbound HTTP imports
affects:
  - api/app/main.py
  - Phase 51 (ClickHouse `00003` deferred for `network_flows` and cold Parquet tiering)
tech-stack:
  added: []
  patterns:
    - Pure `compute_thresholds` and `compute_freshness_state` functions decoupled from FastAPI/DB I/O
    - Tenant-scoped `set_config('app.tenant_id', ..., true)` RLS query with `SourcesFreshnessStore` Protocol
key-files:
  created:
    - api/app/routers/sources_freshness.py
    - api/tests/test_sources_freshness.py
  modified:
    - api/app/main.py
key-decisions:
  - "Used `require_permission('telemetry:read')` so all 4 authenticated roles (viewer, operator, auditor, admin) can read freshness while satisfying `__authz__` enforcement in `test_no_endpoint_missing_auth_dependency`."
  - "Aggregated `sync_checkpoints` via `GROUP BY tenant_id, source_instance_id, signal_type` subquery to prevent row duplication when multiple streams exist for one signal."
  - "ClickHouse migration `00003` explicitly deferred to Phase 51 per `ADR-013:14` and `49-RESEARCH.md:117`."
status: complete
completed: 2026-12-16
actuals:
  tasks: 2
  commits: 0
  note: "Commits intentionally omitted per orchestrator instruction (no git commit/checkout/reset)."
---

# Phase 49 Plan 05: Local-First Sources Freshness Endpoint Summary

Exposed the authenticated, tenant-scoped, local-first `GET /api/v1/sources/freshness` endpoint backed by Postgres `00021` tables (`source_instances`, `freshness_states`, `sync_checkpoints`) with cadence-derived freshness evaluation separate from operational `health_status`.

## What Was Built

1. **`api/app/routers/sources_freshness.py`**
   - Pure Pydantic v2 models `SourceFreshnessItem` (`extra="forbid"`, matching `contracts/v1/freshness-state.v1.schema.json`) and `SourcesFreshnessResponse`.
   - Pure `compute_thresholds(cadence_seconds: int | None)` returning `(delayed_after_seconds, stale_after_seconds)` with default cadence `60s`, `delayed = max(30, ceil(cadence * 1.5))`, `stale = max(120, ceil(cadence * 3.0))`.
   - Pure `compute_freshness_state(...)` implementing precedence: `paused` > `unavailable` (`enabled=False` or `health_status` in `credential_error`/`unreachable`) > `never_seen` > `fresh` > `delayed` > `stale` (explicitly preserving `stale` even when `health_status == "healthy"`).
   - `PostgresSourcesFreshnessStore` setting `app.tenant_id` via `set_config('app.tenant_id', ..., true)` inside a transaction and reading strictly from local Postgres (`source_instances` LEFT JOIN `freshness_states` and aggregated `sync_checkpoints`). Zero outbound HTTP client imports.
   - `GET /api/v1/sources/freshness` authenticated via `require_permission("telemetry:read")`, supporting optional `source_type` and `signal_type` query filters.

2. **`api/app/main.py`**
   - Imported and registered `sources_freshness_router.router` alongside `service_health_router`.

3. **`api/tests/test_sources_freshness.py`**
   - Tests `compute_thresholds` floors and defaults.
   - Tests all 6 freshness states including `paused` precedence over `unavailable` and `health_status="healthy"` + old `last_observed_time` => `stale`.
   - Tests unauthenticated `GET /api/v1/sources/freshness` returns `401` / `403`.
   - Tests authenticated response shape and filter forwarding via dependency overrides.
   - AST check asserting no outbound HTTP client imports (`httpx`, `requests`, `urllib`, `aiohttp`, `http`) in `sources_freshness.py`.

## ClickHouse `00003` Decision

**SKIPPED in Phase 49 (deferred to Phase 51).** Per `49-RESEARCH.md:117` and `ADR-013:14`, ClickHouse migrations `00001_init_telemetry.sql` and `00002_logs_events.sql` already provide compression and `1m`/`5m`/`1h` rollups for metrics, logs, and events. `network_flows` and cold Parquet tiering belong to Phase 51.

## Verification

- Command: `api\.venv\Scripts\python.exe -m pytest tests/api/pytest/test_rbac_matrix_api.py -k test_no_endpoint_missing_auth_dependency -q`
  - Result: `1 passed, 48 deselected, 1 warning in 1.57s`
- Command: `api\.venv\Scripts\python.exe -m pytest api/tests/test_sources_freshness.py tests/api/pytest/test_rbac_matrix_api.py -k "sources_freshness or test_no_endpoint_missing_auth_dependency" -q`
  - Result: `6 passed, 48 deselected, 2 warnings in 2.66s`

## Deviations from Plan

- Invoked pytest via `api\.venv\Scripts\python.exe` because system `python` lacked `clickhouse_connect` (`tests/api/pytest/conftest.py:12`).
- Skipped `git commit` per orchestrator constraint (do not run git commit/checkout/reset).
- Live Postgres query against `00021` tables was not executed against a running database; the endpoint response path was verified with `_StubFreshnessStore` dependency override.

## Self-Check: PASSED

- `api/app/routers/sources_freshness.py` exists and imports cleanly.
- `api/app/main.py` registers `sources_freshness_router.router`.
- `api/tests/test_sources_freshness.py` exists and passes all 5 tests alongside `test_no_endpoint_missing_auth_dependency`.
