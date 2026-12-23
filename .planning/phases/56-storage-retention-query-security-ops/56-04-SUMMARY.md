---
phase: 56-storage-retention-query-security-ops
plan: 04
subsystem: ops-health-diagnostics-runbooks
tags: [healthz, readyz, workspace-status, diagnostics-bundle, runbooks, P56-05]
requires:
  - 56-02
provides:
  - Standardized gateway /healthz and /readyz (ReadinessChecker + registerReadyz)
  - Sanitized queue/spool lag and drop counters in GET /api/v1/workspace-status
  - Bounded (256 KiB), depth-capped, redacted POST /api/v1/admin/diagnostics/bundle [HUMAN REVIEW]
  - All 9 operational failure runbooks and parameterized simulation tests
affects:
  - gateway/cmd/gateway/listeners.go
  - gateway/cmd/gateway/metrics.go
  - gateway/cmd/gateway/listeners_test.go
  - api/app/services/health_probe.py
  - api/app/routers/overview.py
  - api/app/routers/admin.py
  - docs/implementation/phase-49/operational-runbooks.md
  - api/tests/test_workspace_status_u15.py
  - api/tests/test_admin_u12.py
key-files:
  created:
    - docs/implementation/phase-49/operational-runbooks.md
  modified:
    - gateway/cmd/gateway/listeners.go
    - gateway/cmd/gateway/metrics.go
    - gateway/cmd/gateway/listeners_test.go
    - api/app/services/health_probe.py
    - api/app/routers/overview.py
    - api/app/routers/admin.py
    - api/tests/test_workspace_status_u15.py
    - api/tests/test_admin_u12.py
decisions:
  - Unified /readyz JSON response writing via writeReadyzResponse in gateway/cmd/gateway/listeners.go while preserving registerObservability(mux, readyFn, metrics) in metrics.go so no http.ServeMux registers /readyz twice.
  - Added queue_spool component and QueueSpoolStatus summary to GET /api/v1/workspace-status via health_probe.py without creating parallel diagnostics endpoints (D-56-01).
  - Enforced MAX_DIAGNOSTICS_BUNDLE_BYTES = 256 * 1024 with deterministic stage-by-stage trimming (trimming tenant_settings before runtime_config and keeping system_health intact whenever possible) and _MAX_REDACT_DEPTH = 8 recursion cap in _redact_value ([HUMAN REVIEW]).
  - Deferred git commit per D-56-04 (working tree changes left uncommitted for orchestrator review).
status: complete
commits: 0
completed: 2026-12-23
---

# Phase 56 Plan 04: Health Probes, Bounded Diagnostics & Operational Runbooks Summary

Standardized non-recursive `/healthz` and `/readyz` across Gateway HTTP muxes, wired sanitized queue/spool lag and drop counters into `GET /api/v1/workspace-status`, bounded and depth-capped `POST /api/v1/admin/diagnostics/bundle` at 256 KiB (`[HUMAN REVIEW]`), and authored + simulation-tested all 9 operational failure runbooks.

## Changes Implemented

### Task 1: Gateway `/healthz` & `/readyz` + `GET /api/v1/workspace-status` Queue/Spool Telemetry
- **`gateway/cmd/gateway/listeners.go`**: Added `ReadinessChecker`, `readyStatus` (with `failing` list), `writeReadyzResponse`, and `registerReadyz(mux, checker)` returning `200 {"status":"ready"}`, `200 {"status":"degraded","failing":[...]}`, or `503 {"status":"not_ready","failing":[...]}` without self-monitoring recursion.
- **`gateway/cmd/gateway/metrics.go`**: Refactored `registerObservability` to delegate to `registerReadyzFromFunc` -> `writeReadyzResponse`, unifying the `/readyz` payload format while avoiding duplicate `/readyz` pattern registration on `http.ServeMux` across `buildIngestHTTPMux`, `buildLiveHTTPMux`, `buildCombinedHTTPMux`, and per-surface `*WithObs` builders.
- **`gateway/cmd/gateway/listeners_test.go`**: Added `TestRegisterReadyzCheckerStatesAndHealthzNonRecursive` verifying `nil`, `ready`, `degraded` (HTTP 200 + `failing`), `not_ready` (HTTP 503 + `failing`), `405` on non-GET, and zero `ReadinessChecker` invocations during `GET /healthz`.
- **`api/app/services/health_probe.py`**: Normalized `queue_lag_seconds`, `spool_bytes`, and `dropped_records` in `probe_system_health` (defaulting to `0`), added `"queue_spool"` component classification (`healthy` / `degraded` / `unavailable`) and sanitized `queue_spool` counters to `sanitize_workspace_status`, and degraded `overall_status` when `queue_spool` is not healthy.
- **`api/app/routers/overview.py`**: Added `QueueSpoolStatus` model and `queue_spool` field to `WorkspaceStatusResponse` returned by `GET /api/v1/workspace-status`.

### Task 2: `[HUMAN REVIEW]` Bounded & Redacted `POST /api/v1/admin/diagnostics/bundle`
- **`api/app/routers/admin.py`**:
  - Defined `MAX_DIAGNOSTICS_BUNDLE_BYTES = 256 * 1024` and `_MAX_REDACT_DEPTH = 8`.
  - Updated `_redact_value` with recursion depth cap (`"[TRUNCATED_DEPTH]"`) while preserving secret key masking (`password`, `secret`, `token`, `dsn`, `api_key`, `private_key`) and `mask_pii` redaction.
  - Added `_bound_diagnostics_bundle` enforcing serialized UTF-8 byte size `<= MAX_DIAGNOSTICS_BUNDLE_BYTES` with deterministic staged trimming (trimming `tenant_settings` first to keep `system_health` intact, then `runtime_config`, then compacting `system_health`, then minimal envelope).
  - Updated `POST /api/v1/admin/diagnostics/bundle` to return `{"bundle": ..., "truncated": bool, "size_bytes": int, "max_bytes": MAX_DIAGNOSTICS_BUNDLE_BYTES}` and log `truncated` and `size_bytes` in `admin.diagnostics.bundle` audit events.
- **`api/tests/test_admin_u12.py`**: Added `test_diagnostics_bundle_bounded_size_and_truncation` and `test_redact_value_masks_secrets_pii_and_caps_recursion_depth`.

### Task 3: Operational Failure Runbooks & Simulation Tests
- **`docs/implementation/phase-49/operational-runbooks.md`**: Authored all 9 operational failure runbooks (`source_unreachable`, `auth_expired`, `queue_full`, `clickhouse_unavailable`, `disk_full`, `replay_stuck`, `schema_mismatch`, `collector_split_brain`, `stale_sync`) with detection signals, immediate triage/mitigation, and recovery verification commands.
- **`api/tests/test_workspace_status_u15.py`**: Updated component list assertion for `queue_spool`, added parameterized `test_workspace_status_failure_simulations` covering ClickHouse down, queue/spool dropping, disk full / replay stuck, stale sync / source unreachable, and all-core-stores-unavailable, and added `test_operational_runbooks_cover_all_nine_failure_modes`.

## Deviations from Plan

- **[Rule 3 - Blocking] Unified `registerReadyz` across `listeners.go` and `metrics.go`:** `gateway/cmd/gateway/metrics.go` already defined `registerReadyz(mux, ReadyFunc)` in `package main` and mounted `/readyz` via `registerObservability`. Defining a duplicate `registerReadyz` or mounting `/readyz` twice on the same `http.ServeMux` would fail compilation or panic at runtime. Unified response serialization via `writeReadyzResponse` in `listeners.go` and renamed the `ReadyFunc` adapter in `metrics.go` to `registerReadyzFromFunc`.
- **Commit deferred (D-56-04):** Per explicit orchestrator instruction, no `git commit` was executed (`commits: 0`).

## Verification Results

All verification commands executed in Windows PowerShell 5.1:

1. **Gateway Go tests:**
   ```text
   Push-Location gateway; go test -count=1 ./cmd/gateway/... -v; Pop-Location
   PASS
   ok  	github.com/abhimanyu840/Zenvora/gateway/cmd/gateway	0.164s
   ```
   (All 14 test suites including `TestRegisterReadyzCheckerStatesAndHealthzNonRecursive` passed.)

2. **API Pytest suite:**
   ```text
   $env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_workspace_status_u15.py api/tests/test_admin_u12.py -q
   40 passed, 3 warnings in 6.36s
   ```

3. **Ruff lint check:**
   ```text
   api\.venv\Scripts\ruff.exe check api/app/services/health_probe.py api/app/routers/overview.py api/app/routers/admin.py api/tests/test_workspace_status_u15.py api/tests/test_admin_u12.py
   All checks passed!
   ```

4. **Runbook coverage check:**
   ```text
   Select-String -Path "docs\implementation\phase-49\operational-runbooks.md" -Pattern "source_unreachable|auth_expired|queue_full|clickhouse_unavailable|disk_full|replay_stuck|schema_mismatch|collector_split_brain|stale_sync" | Measure-Object
   Count: 11 (all 9 distinct runbook IDs verified by pytest)
   ```

## Self-Check: PASSED

- All 9 created/modified files exist on disk and passed Go tests, pytest (40 passed), and ruff (`All checks passed!`).
- `[HUMAN REVIEW]` markers retained on `_redact_value`, `MAX_DIAGNOSTICS_BUNDLE_BYTES`, and `_bound_diagnostics_bundle` in `api/app/routers/admin.py`; human security review remains deferred per `AGENTS.md`.
- Zero new packages installed; no `git commit` executed (D-56-04).
