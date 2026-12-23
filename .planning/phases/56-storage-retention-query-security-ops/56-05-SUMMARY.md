---
phase: 56-storage-retention-query-security-ops
plan: 05
subsystem: schema-compatibility-upgrades
tags: [schema-compat, goose_db_version, startup-checks, upgrade-guide, rollback, P56-06]
requires:
  - 56-04
provides:
  - Fail-closed startup PostgreSQL and ClickHouse goose_db_version compatibility checker in API (api/app/schema_compat.py, api/app/main.py)
  - Startup PostgreSQL goose_db_version compatibility check in Gateway (gateway/cmd/gateway/main.go)
  - Startup wire contract compatibility check in Collectors (collectors/cmd/collectors/main.go, no DB drivers per SEC-11)
  - Unit tests covering compatible, behind-minimum, ahead-incompatible, missing-table, and override flows
  - Staged rollout, DB backup prerequisites, and lite <-> standard <-> distributed upgrade/rollback guide
affects:
  - api/app/schema_compat.py
  - api/app/main.py
  - api/tests/test_schema_compat.py
  - gateway/cmd/gateway/main.go
  - gateway/cmd/gateway/listeners_test.go
  - collectors/cmd/collectors/main.go
  - collectors/cmd/collectors/main_test.go
  - docs/implementation/phase-49/upgrade-and-rollback-guide.md
key-files:
  created:
    - api/app/schema_compat.py
    - api/tests/test_schema_compat.py
    - docs/implementation/phase-49/upgrade-and-rollback-guide.md
  modified:
    - api/app/main.py
    - gateway/cmd/gateway/main.go
    - gateway/cmd/gateway/listeners_test.go
    - collectors/cmd/collectors/main.go
    - collectors/cmd/collectors/main_test.go
decisions:
  - Recorded exact repo HEAD (576ba11) migration versions (Postgres HEAD 27, N-2 floor 25..35; ClickHouse HEAD 4, floor 3..15) in api/app/schema_compat.py and upgrade-and-rollback-guide.md without modifying any migration SQL files (D-56-04).
  - Wired check_schema_compatibility into FastAPI lifespan in api/app/main.py, skipping automatically when ZENVORA_SKIP_SCHEMA_CHECK=true or PYTEST_CURRENT_TEST is set (unless ZENVORA_FORCE_SCHEMA_CHECK=true) so DB-less API unit test suites remain unaffected.
  - Kept collectors/cmd/collectors/main.go strictly free of database drivers (SEC-11), validating collectorContractVersion = "v1" against ZENVORA_EXPECTED_CONTRACT_VERSION before dialing the gateway.
  - Deferred git commit per D-56-04 (working tree changes left uncommitted for orchestrator review).
status: complete
commits: 0
completed: 2026-12-23
---

# Phase 56 Plan 05: Startup Schema/Contract Compatibility & Upgrade/Rollback Guide Summary

Implemented fail-closed startup schema and contract compatibility checks across API (`api/app/schema_compat.py`, `api/app/main.py`), Gateway (`gateway/cmd/gateway/main.go`), and Collectors (`collectors/cmd/collectors/main.go`), added automated unit tests across Python and Go, and authored `docs/implementation/phase-49/upgrade-and-rollback-guide.md`.

## Changes Implemented

### Task 1: API Startup Schema Compatibility Check (`api/app/schema_compat.py`, `api/app/main.py`, `api/tests/test_schema_compat.py`)
- Created `api/app/schema_compat.py` defining:
  - Baseline constants matching HEAD `576ba11`: `CURRENT_PG_SCHEMA_HEAD = 27`, `MIN_PG_SCHEMA_VERSION = 25`, `MAX_PG_SCHEMA_VERSION = 35`, `CURRENT_CH_SCHEMA_HEAD = 4`, `MIN_CH_SCHEMA_VERSION = 3`, `MAX_CH_SCHEMA_VERSION = 15`, `CONTRACT_VERSION = "v1"`.
  - `SchemaCompatResult`, `should_skip_schema_check()`, `evaluate_version_range()`, and `check_schema_compatibility()` querying `goose_db_version` on both PostgreSQL and ClickHouse and failing closed with actionable `RuntimeError` messages on missing tables, out-of-range versions, or connection failures.
- Wired `check_schema_compatibility` into `create_app()` FastAPI `lifespan` in `api/app/main.py` (skipped when `ZENVORA_SKIP_SCHEMA_CHECK=true` or `PYTEST_CURRENT_TEST` is set unless `ZENVORA_FORCE_SCHEMA_CHECK=true`).
- Created `api/tests/test_schema_compat.py` with 17 test cases covering constants, compatible/behind-minimum/ahead-incompatible/missing-table evaluations, env override precedence, connection failure fail-closed behavior, and FastAPI lifespan integration.

### Task 2: Gateway & Collectors Startup Compatibility Checks (`gateway/cmd/gateway/main.go`, `collectors/cmd/collectors/main.go`)
- **`gateway/cmd/gateway/main.go`**: Added `minPGSchemaVersion = 25`, `maxPGSchemaVersion = 35`, `shouldSkipSchemaCheck`, `evaluatePostgresSchemaVersion`, and `checkPostgresSchemaVersion(ctx, pgPool, minVersion, maxVersion)` invoked on startup only when `pgPool != nil` (skippable via `ZENVORA_SKIP_SCHEMA_CHECK=true`), calling `log.Fatalf` on incompatible `goose_db_version`.
- **`gateway/cmd/gateway/listeners_test.go`**: Added `TestPostgresSchemaVersionCompatibility` verifying nil pool no-op, skip flag, and version range evaluation.
- **`collectors/cmd/collectors/main.go`**: Added `collectorContractVersion = "v1"` and `validateCollectorStartupCompatibility(os.Getenv)` checking `ZENVORA_EXPECTED_CONTRACT_VERSION` (default `"v1"`) before dialing the gateway, keeping collectors free of DB drivers (`SEC-11`).
- **`collectors/cmd/collectors/main_test.go`**: Added `TestValidateCollectorStartupCompatibility` verifying default, matching, and mismatched contract versions.

### Task 3: Upgrade & Rollback Guide (`docs/implementation/phase-49/upgrade-and-rollback-guide.md`)
- Authored `docs/implementation/phase-49/upgrade-and-rollback-guide.md` covering pre-upgrade `pg_dump`, ClickHouse `FREEZE`, and SeaweedFS bucket backup prerequisites; N-2 expand-and-contract migration rules and startup `goose_db_version` compatibility matrix; staged rollout order; `lite` <-> `standard` <-> `distributed` profile transitions (including WAL spool drain and Kafka lag drain); and binary vs. full DB rollback procedures.

## Deviations from Plan

- **Commit deferred (D-56-04):** Per orchestrator constraint, no `git commit` was executed (`commits: 0`).
- **Additional Go unit tests:** Added `TestPostgresSchemaVersionCompatibility` in `gateway/cmd/gateway/listeners_test.go` and `TestValidateCollectorStartupCompatibility` in `collectors/cmd/collectors/main_test.go` to directly verify Go compatibility helpers.

## Verification Results

All verification commands executed in Windows PowerShell 5.1:

1. **API Pytest & Ruff:**
   ```text
   $env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_schema_compat.py -q; api\.venv\Scripts\ruff.exe check api/app/schema_compat.py api/app/main.py api/tests/test_schema_compat.py
   17 passed, 2 warnings in 2.10s
   All checks passed!
   ```

2. **Gateway & Collectors Go Tests:**
   ```text
   Push-Location gateway; go test -count=1 ./...; Pop-Location; Push-Location collectors; go test -count=1 ./cmd/collectors/...; Pop-Location
   ok  	github.com/abhimanyu840/Zenvora/gateway/cmd/gateway	0.433s
   ?   	github.com/abhimanyu840/Zenvora/gateway/cmd/pki	[no test files]
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/auth	0.618s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/budget	1.191s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/config	0.348s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/ingest	0.513s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/jsoningest	0.365s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/live	2.403s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/otlp	0.400s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/promwrite	0.258s
   ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.480s
   ok  	github.com/abhimanyu840/Zenvora/collectors/cmd/collectors	0.183s
   ```

3. **Upgrade & Rollback Guide Check:**
   ```text
   Test-Path "docs\implementation\phase-49\upgrade-and-rollback-guide.md" -> True
   Select-String ... -Pattern "goose_db_version|lite|standard|distributed|rollback" -> MatchCount=28 (>= 5)
   ```

## Self-Check: PASSED

- All created/modified files exist on disk and pass pytest (`17 passed`), ruff (`All checks passed!`), Go tests (`gateway/...` and `collectors/cmd/collectors/...`), and guide section verification (`MatchCount=28`).
- Zero migration SQL files modified; zero new dependencies installed; no `git commit` executed (D-56-04).
