---
phase: 56-storage-retention-query-security-ops
plan: 02
subsystem: local-first-reads-query-bounds
tags: [local-first, pagination, cardinality, freshness, slow-query, P56-03]
requires: []
provides:
  - Automated local-first read audit proving zero outbound HTTP calls on routine GET routes
  - Structured slow-query diagnostic logging and Prometheus metrics in ClickHouseTelemetryStorage._run_bounded
  - Bounded limit/offset pagination, truncation flags, and freshness metadata across hosts, metrics, and topology GET routes
affects:
  - api/app/storage.py
  - api/app/routers/hosts.py
  - api/app/routers/metrics.py
  - api/app/routers/topology.py
  - api/tests/test_local_first_reads.py
key-files:
  created:
    - api/tests/test_local_first_reads.py
  modified:
    - api/app/storage.py
    - api/app/routers/hosts.py
    - api/app/routers/metrics.py
    - api/app/routers/topology.py
decisions:
  - Added SLOW_QUERY_THRESHOLD_SECONDS = 0.5 with structured warning logs (operation name + duration_ms only, no raw params/secrets) and Prometheus histogram/counter in api/app/storage.py.
  - Enforced hard query caps (hosts limit <= 1000, metrics limit <= 10000, topology limit <= 2000) and surfaced truncated + freshness metadata while preserving existing response fields (D-56-04).
  - Deferred git commit per D-56-04 (working tree changes left uncommitted for orchestrator review).
status: complete
commits: 0
completed: 2026-12-23
---

# Phase 56 Plan 02: Local-First Read Audit, Query Bounds & Slow-Query Diagnostics Summary

Implemented the automated local-first read audit proving zero synchronous outbound HTTP calls on routine GET endpoints, added slow-query diagnostic logging and Prometheus metrics to `ClickHouseTelemetryStorage._run_bounded`, and enforced bounded pagination/cardinality caps plus `freshness` metadata across `hosts`, `metrics`, and `topology` routers.

## Changes Implemented

### Task 1: Automated Local-First Read Audit (`api/tests/test_local_first_reads.py`)
- Monkeypatched `httpx.AsyncClient.request`, `httpx.Client.request`, and `urllib.request.urlopen` to fail immediately on any outbound HTTP attempt.
- Verified routine `GET` endpoints (`/api/v1/overview`, `/api/v1/hosts`, `/api/v1/metrics/query`, `/api/v1/logs`, `/api/v1/topology`, and `/api/v1/sources/freshness`) return `200 OK` strictly from local stores.

### Task 2: Slow-Query Diagnostics (`api/app/storage.py`)
- Added `SLOW_QUERY_THRESHOLD_SECONDS = 0.5`, `zenvora_clickhouse_query_duration_seconds` Histogram, and `zenvora_clickhouse_slow_queries_total` Counter.
- Updated `ClickHouseTelemetryStorage._run_bounded` to time query execution, observe the histogram, increment the slow-query counter, and emit sanitized `slow_clickhouse_query` warning logs (function name + `duration_ms` only).

### Task 3: Bounded Pagination, Cardinality Caps & Freshness Metadata (`hosts.py`, `metrics.py`, `topology.py`)
- **`api/app/routers/hosts.py`**: Added `limit` (`1..1000`, default `200`), `offset` (`0..50000`), `total`, `truncated`, and `freshness` to `HostsListResponse` and `GET /api/v1/hosts`.
- **`api/app/routers/metrics.py`**: Added `limit` (`1..10000`, default `1000`), `truncated`, and `freshness` to `MetricsQueryResponse` and `GET /api/v1/metrics/query`.
- **`api/app/routers/topology.py`**: Added `offset` (`0..10000`) and `freshness` to `TopologyResponse` and `GET /api/v1/topology`.

## Deviations from Plan

- **Commit deferred (D-56-04):** Per orchestrator constraint, no `git commit` was executed (`commits: 0`).

## Verification Results

All verification commands executed in Windows PowerShell 5.1:

1. **Pytest suite (`test_local_first_reads.py` + `test_topology.py`):**
   ```text
   $env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_local_first_reads.py api/tests/test_topology.py -q
   24 passed, 5 warnings in 4.68s
   ```

2. **Ruff lint check:**
   ```text
   api\.venv\Scripts\ruff.exe check api/app/storage.py api/app/routers/hosts.py api/app/routers/metrics.py api/app/routers/topology.py api/tests/test_local_first_reads.py
   All checks passed!
   ```

## Self-Check: PASSED

- All 5 created/modified files exist on disk and pass pytest (`24 passed`) and ruff (`All checks passed!`).
- Zero new packages installed; no `git commit` executed (D-56-04).
