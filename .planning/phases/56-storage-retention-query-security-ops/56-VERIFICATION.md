---
phase: 56-storage-retention-query-security-ops
verified: 2026-12-23T20:58:00Z
status: human_needed
score: 17/17 must-haves verified
covered_files:
  - ".planning/phases/56-storage-retention-query-security-ops/56-01-PLAN.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-01-SUMMARY.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-02-PLAN.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-02-SUMMARY.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-03-PLAN.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-03-SUMMARY.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-04-PLAN.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-04-SUMMARY.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-05-PLAN.md"
  - ".planning/phases/56-storage-retention-query-security-ops/56-05-SUMMARY.md"
  - "api/app/main.py"
  - "api/app/routers/admin.py"
  - "api/app/routers/hosts.py"
  - "api/app/routers/metrics.py"
  - "api/app/routers/overview.py"
  - "api/app/routers/topology.py"
  - "api/app/schema_compat.py"
  - "api/app/services/health_probe.py"
  - "api/app/storage.py"
  - "api/tests/test_admin_u12.py"
  - "api/tests/test_local_first_reads.py"
  - "api/tests/test_schema_compat.py"
  - "api/tests/test_trust_boundaries.py"
  - "api/tests/test_workspace_status_u15.py"
  - "collectors/cmd/collectors/main.go"
  - "collectors/cmd/collectors/main_test.go"
  - "docs/implementation/phase-49/operational-runbooks.md"
  - "docs/implementation/phase-49/security-review.md"
  - "docs/implementation/phase-49/storage-benchmark-report.md"
  - "docs/implementation/phase-49/upgrade-and-rollback-guide.md"
  - "gateway/cmd/gateway/listeners.go"
  - "gateway/cmd/gateway/listeners_test.go"
  - "gateway/cmd/gateway/main.go"
  - "gateway/cmd/gateway/metrics.go"
  - "storage/writer/flows_cold_archiver.go"
  - "storage/writer/flows_cold_archiver_test.go"
  - "tests/load/ch_benchmark.go"
  - "tests/load/ch_benchmark_test.go"
covered_digest: "v4:sha256:27b361248308319eb75b3b87f7a2336a83fee685f6432ed87435a55634092060"
behavior_unverified: 0
overrides_applied: 0
human_verification:
  - test: "[HUMAN REVIEW] Review Phase 56-03 trust-boundary negative security test suite (api/tests/test_trust_boundaries.py) and Phase 48 threat-and-failure-review closure report (docs/implementation/phase-49/security-review.md)"
    expected: "Human security reviewer confirms cross-tenant isolation, forged source_instance_id rejection, RBAC & immutable audit_logs, pointer-only secret_ref & redaction, Python/Go SSRF connect-time DNS pinning, and cel-go 10,000 cost cap meet production security bar (tracked in docs/validation/real-server-validation-register.md)."
    why_human: "AGENTS.md mandates human security review for Auth/SSO/SAML, RBAC/RLS tenancy, Vault secret_ref, connect-time SSRF, and cel-go sandbox rules; automated tests cannot substitute for human security sign-off."
  - test: "[HUMAN REVIEW] Review POST /api/v1/admin/diagnostics/bundle redaction and 256 KiB bounding in api/app/routers/admin.py"
    expected: "Human security reviewer confirms _redact_value and _bound_diagnostics_bundle never leak secrets/PII or exceed MAX_DIAGNOSTICS_BUNDLE_BYTES (256 KiB) and preserve admin.diagnostics.bundle audit logging."
    why_human: "Diagnostics bundle touches admin-only secret/PII redaction and audit surfaces gated by [HUMAN REVIEW] (D-56-01, D-56-03)."
  - test: "Execute live Compose ClickHouse codec/rollup benchmark (TestClickHouseBenchmark with ZENVORA_CH_DSN) and live SeaweedFS S3 cold-archive restore"
    expected: "Run `podman compose -f deploy/compose/compose.yml up -d clickhouse seaweedfs` and `go test -count=1 -run TestClickHouseBenchmark ./load/... -v` with `ZENVORA_CH_DSN` set; confirm live compression ratios, system.parts counts, and rollup reconciliation tolerances."
    why_human: "Live ClickHouse and SeaweedFS containers are not running in this Windows offline verification session; live benchmarks are deferred to real-server validation (docs/validation/real-server-validation-register.md)."
  - test: "Run Linux CI `go test -race -count=1 ./...` across storage/, gateway/, mapper/, collectors/, and tests/ and approve git commit (D-56-04)"
    expected: "Race detector passes with zero data races on Linux 64-bit CI and human approves committing Phase 56 working-tree changes."
    why_human: "Windows host lacks CGO race-detector environment and D-56-04 explicitly prohibits automated git commit."
---

# Phase 56: ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations — Verification Report

**Phase Goal:** Benchmark ClickHouse codecs/TTLs/rollups, implement SeaweedFS cold-archive restore/read workflows, enforce local-first query budgets and slow-query diagnostics, close Phase 48 trust-boundary security tests (`[HUMAN REVIEW]`), standardize `/healthz`/`/readyz` and diagnostics runbooks, and add startup version/schema compatibility + upgrade/rollback workflows.
**Verified:** 2026-12-23T20:58:00Z
**Baseline Commit:** `576ba11` (`feat(phase-55): implement site collector, WAN edge buffer, and fenced HA [HUMAN REVIEW]`)
**Status:** `human_needed`
**Re-verification:** No — initial verification

---

## Goal Achievement

### Observable Truths

| # | Plan | Truth | Status | Evidence |
| --- | --- | --- | --- | --- |
| 1 | 56-01 | Repeatable ClickHouse storage/codec/query benchmark harness evaluates `ZSTD(1)` vs `LZ4`, `Gorilla`/`Delta`, async vs batched inserts, merge pressure (`system.parts`), and aggregation precision (`P56-01`). | ✓ VERIFIED | `tests/load/ch_benchmark.go:19-160` (`CodecComparisonConfig`, `BenchmarkReport`, `EvaluateSyntheticCompressionRatio`, `RunClickHouseBenchmark`); `tests/load/ch_benchmark_test.go` passes `12` tests under `-short` (`TestClickHouseBenchmark` cleanly skipped without `ZENVORA_CH_DSN`). |
| 2 | 56-01 | Rollup reconciliation verifies `metrics_samples -> metrics_1m/5m/1h` and `flows_raw -> flows_1m/5m` totals match within documented tolerances (`P56-02`). | ✓ VERIFIED | `tests/load/ch_benchmark.go:42-123` (`RollupTotals`, `ReconcileRollupTotals`) verified by `TestRollupReconciliationMath` (exact match, drift bounds, zero-raw/non-zero-rollup, negative tolerance rejection). |
| 3 | 56-01 | SeaweedFS cold tiering uses only Apache-2.0 S3/Filer HTTP APIs and `HTTPObjectUploader`/`FlowsColdArchiver` implements `ObjectReader` (`ListObjects`, `GetObject`) and `RestoreFlows` for `dt=YYYY-MM-DD/*.jsonl.zst` (`D-56-02`, `P56-02`). | ✓ VERIFIED | `storage/writer/flows_cold_archiver.go:140-443` implements `ListObjects`, `GetObject` (`64 MiB` cap), and `RestoreFlows` (`zstd` JSONL decode, `256 MiB` cap, strict `r.TenantID == tenantID` filter); `storage/writer/flows_cold_archiver_test.go` passes round-trip and poisoned cross-tenant isolation (`15` PASS in `storage/writer`). |
| 4 | 56-01 | `docs/implementation/phase-49/storage-benchmark-report.md` documents schema codec inventory, reproducible commands, and honestly separates `SIMULATED`/`UNIT` vs deferred `LIVE_COMPOSE` measurements. | ✓ VERIFIED | `docs/implementation/phase-49/storage-benchmark-report.md:1-65` verified on disk with exact migration citations and Apache-2.0 SeaweedFS compliance record. |
| 5 | 56-01 | Existing ClickHouse/Postgres migrations and `go.mod` files remain unmodified and no `git commit` was executed (`D-56-04`). | ✓ VERIFIED | `git status --porcelain` confirms zero modified `storage/clickhouse/migrations/*.sql`, `storage/postgres/migrations/*.sql`, or `go.mod` files; `HEAD` remains `576ba11`. |
| 6 | 56-02 | Automated local-first read audit proves zero synchronous vendor HTTP calls on routine GET routes (`overview`, `hosts`, `metrics`, `logs`, `topology`, `sources/freshness`) (`P56-03`). | ✓ VERIFIED | `api/tests/test_local_first_reads.py:1-120` patches `httpx` and `urllib.request.urlopen` to raise on outbound calls; passes in `pytest` (`139 passed`). |
| 7 | 56-02 | `hosts.py`, `metrics.py`, and `topology.py` enforce bounded pagination (`limit`/`offset`), time-range/cardinality caps, and surface `freshness` metadata without breaking existing fields (`P56-03`, `D-56-04`). | ✓ VERIFIED | `api/app/routers/hosts.py:665-695` (`limit<=1000`, `offset<=50000`, `truncated`, `freshness`), `api/app/routers/metrics.py:29-62` (`limit<=10000`, `truncated`, `freshness`), `api/app/routers/topology.py:128-133,822-866` (`limit<=2000`, `offset<=10000`, `freshness`). |
| 8 | 56-02 | `ClickHouseTelemetryStorage._run_bounded` emits structured slow-query diagnostics (warning log + Prometheus histogram/counter) when execution exceeds `SLOW_QUERY_THRESHOLD_SECONDS` (`P56-03`). | ✓ VERIFIED | `api/app/storage.py:390-424` observes `CH_QUERY_DURATION_SECONDS`, increments `CH_SLOW_QUERIES_TOTAL`, and logs `slow_clickhouse_query operation=%s duration_ms=%.1f` without logging raw parameters. |
| 9 | 56-03 | `[HUMAN REVIEW]` Automated trust-boundary security test suite (`api/tests/test_trust_boundaries.py`) verifies cross-tenant isolation, forged `source_instance_id`, replay/merge RBAC & immutable `audit_logs`, `secret_ref` redaction, and Python SSRF guards (`D-56-03`, `P56-04`). | ✓ VERIFIED | `api/tests/test_trust_boundaries.py` (647 lines) + `api/tests/test_enterprise_security.py` pass in combined `pytest` (`139 passed`, exit 0); human security sign-off routed to `human_verification`. |
| 10 | 56-03 | `[HUMAN REVIEW]` Go SSRF connect-time DNS pinning (`collectors/internal/restapi/ssrf.go`) and `cel-go` `10,000` cost cap + label budget (`mapper/engine.go`, `mapper/profile.go`) pass `go test` (`D-56-03`, `P56-04`). | ✓ VERIFIED | `mapper/` (`4` PASS) and `collectors/internal/restapi` + `cmd/collectors` (`22` PASS) exit 0; human security sign-off routed to `human_verification`. |
| 11 | 56-03 | `docs/implementation/phase-49/security-review.md` closes all 8 matrix items and 4 open risks from `threat-and-failure-review.md` with exact evidence and `[HUMAN REVIEW]` sign-off gate (`P56-04`, `D-56-04`). | ✓ VERIFIED | `docs/implementation/phase-49/security-review.md:1-98` maps all 8 matrix items and 4 open risks; all 8 `[HUMAN REVIEW]` checkboxes remain explicitly `PENDING — DEFERRED TO REAL-SERVER VALIDATION`. |
| 12 | 56-04 | Gateway HTTP muxes expose standardized `/healthz` (process alive, zero dependency recursion) and `/readyz` (`ready`/`degraded`/`not_ready`) (`P56-05`). | ✓ VERIFIED | `gateway/cmd/gateway/listeners.go:310-395` mounts `registerObservability` across all HTTP muxes; `gateway/` passes `95` Go tests across 10 packages. |
| 13 | 56-04 | Queue/spool lag and drop counters are wired into `GET /api/v1/workspace-status` via `health_probe.py` without parallel endpoints (`D-56-01`, `P56-05`). | ✓ VERIFIED | `api/app/services/health_probe.py:95-180` extracts `queue_lag_seconds`, `spool_bytes`, `dropped_records` and emits sanitized `queue_spool` component; verified by `api/tests/test_workspace_status_u15.py`. |
| 14 | 56-04 | `[HUMAN REVIEW]` `POST /api/v1/admin/diagnostics/bundle` enforces bounded byte-size cap (`MAX_DIAGNOSTICS_BUNDLE_BYTES`) with `truncated` indicator and `_redact_value` PII/secret redaction (`D-56-01`, `D-56-03`, `P56-05`). | ✓ VERIFIED | `api/app/routers/admin.py:1788-1805` applies `_redact_value`, `_bound_diagnostics_bundle(..., MAX_DIAGNOSTICS_BUNDLE_BYTES)`, logs `admin.diagnostics.bundle`, and returns `truncated`, `size_bytes`, `max_bytes`; verified by `api/tests/test_admin_u12.py`; human review routed to `human_verification`. |
| 15 | 56-04 | All 9 operational failure runbooks are authored and simulation-tested (`P56-05`). | ✓ VERIFIED | `docs/implementation/phase-49/operational-runbooks.md` (191 lines) documents all 9 failure modes; verified by `api/tests/test_workspace_status_u15.py`. |
| 16 | 56-05 | API, Gateway, and Collectors perform startup schema/version compatibility checks (`goose_db_version` `25..35` Postgres, `3..15` ClickHouse, `"v1"` collector contract) failing closed on mismatch (`P56-06`). | ✓ VERIFIED | `api/app/schema_compat.py:1-160`, `api/app/main.py:50-65`, `gateway/cmd/gateway/main.go:123-125,462-485`, `collectors/cmd/collectors/main.go:47-76,539-542`; verified by `api/tests/test_schema_compat.py`, `gateway/cmd/gateway` tests, and `collectors/cmd/collectors` tests. |
| 17 | 56-05 | `docs/implementation/phase-49/upgrade-and-rollback-guide.md` documents DB backup prerequisites, N-2 migration rules, staged rollout, and `lite` <-> `standard` <-> `distributed` transitions (`P56-06`, `D-56-04`). | ✓ VERIFIED | `docs/implementation/phase-49/upgrade-and-rollback-guide.md:1-153` verified on disk covering `pg_dump`, ClickHouse `FREEZE`, SeaweedFS sync, compatibility matrix, staged rollout, and profile transitions. |

**Score:** 17/17 truths verified (`0` behavior-unverified, `4` human verification / real-server validation items pending)

---

## Required Artifacts & Plan Summaries

| Plan | Artifact | Exists | Substantive | Wired | Status |
| --- | --- | --- | --- | --- | --- |
| 56-01 | `.planning/phases/56-storage-retention-query-security-ops/56-01-SUMMARY.md` | ✓ | ✓ (6,154 B) | ✓ | ✓ VERIFIED |
| 56-01 | `tests/load/ch_benchmark.go` & `tests/load/ch_benchmark_test.go` | ✓ | ✓ (379 / 140 lines) | ✓ | ✓ VERIFIED |
| 56-01 | `storage/writer/flows_cold_archiver.go` & `flows_cold_archiver_test.go` | ✓ | ✓ (443 / 212 lines) | ✓ | ✓ VERIFIED |
| 56-01 | `docs/implementation/phase-49/storage-benchmark-report.md` | ✓ | ✓ (65 lines) | ✓ | ✓ VERIFIED |
| 56-02 | `.planning/phases/56-storage-retention-query-security-ops/56-02-SUMMARY.md` | ✓ | ✓ (4,309 B) | ✓ | ✓ VERIFIED |
| 56-02 | `api/app/storage.py`, `api/app/routers/{hosts,metrics,topology}.py`, `api/tests/test_local_first_reads.py` | ✓ | ✓ | ✓ | ✓ VERIFIED |
| 56-03 | `.planning/phases/56-storage-retention-query-security-ops/56-03-SUMMARY.md` | ✓ | ✓ (6,875 B) | ✓ | ✓ VERIFIED |
| 56-03 | `api/tests/test_trust_boundaries.py` & `docs/implementation/phase-49/security-review.md` | ✓ | ✓ (647 / 98 lines) | ✓ | ✓ VERIFIED (Human review pending) |
| 56-04 | `.planning/phases/56-storage-retention-query-security-ops/56-04-SUMMARY.md` | ✓ | ✓ (8,403 B) | ✓ | ✓ VERIFIED |
| 56-04 | `gateway/cmd/gateway/listeners.go`, `listeners_test.go`, `api/app/services/health_probe.py`, `api/app/routers/{overview,admin}.py`, `docs/implementation/phase-49/operational-runbooks.md` | ✓ | ✓ | ✓ | ✓ VERIFIED (Human review pending on `admin.py`) |
| 56-05 | `.planning/phases/56-storage-retention-query-security-ops/56-05-SUMMARY.md` | ✓ | ✓ (8,094 B) | ✓ | ✓ VERIFIED |
| 56-05 | `api/app/schema_compat.py`, `api/app/main.py`, `gateway/cmd/gateway/main.go`, `collectors/cmd/collectors/main.go`, `api/tests/test_schema_compat.py`, `docs/implementation/phase-49/upgrade-and-rollback-guide.md` | ✓ | ✓ | ✓ | ✓ VERIFIED |

---

## Behavioral Spot-Checks (Combined Automated Test Suites Executed 2026-12-23)

| Suite | Command | Exact Result | Status |
| --- | --- | --- | --- |
| Storage Writer (Go) | `Push-Location storage; go test -count=1 ./writer/...; Pop-Location` | `15 PASS` (`ok github.com/abhimanyu840/Zenvora/storage/writer 0.240s`, exit 0) | ✓ PASS |
| Load & ClickHouse Benchmark (Go) | `Push-Location tests; go test -short -count=1 ./load/...; Pop-Location` | `12 PASS, 1 SKIP` (`TestClickHouseBenchmark` skipped under `-short`, `ok github.com/abhimanyu840/Zenvora/tests/load 0.381s`, exit 0) | ✓ PASS |
| Mapper CEL Sandbox (Go) | `Push-Location mapper; go test -count=1 ./...; Pop-Location` | `4 PASS` (`ok github.com/abhimanyu840/Zenvora/mapper 0.210s`, exit 0) | ✓ PASS |
| Collectors SSRF & Startup (Go) | `Push-Location collectors; go test -count=1 ./internal/restapi/... ./cmd/collectors/...; Pop-Location` | `22 PASS` (`internal/restapi` `0.415s`, `cmd/collectors` `0.301s`, exit 0) | ✓ PASS |
| Gateway Listeners & Startup (Go) | `Push-Location gateway; go test -count=1 ./...; Pop-Location` | `95 PASS` across 10 tested packages (`cmd/pki` `[no test files]`, exit 0) | ✓ PASS |
| Control Plane Combined Suite (Python) | `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_local_first_reads.py api/tests/test_topology.py api/tests/test_trust_boundaries.py api/tests/test_enterprise_security.py api/tests/test_workspace_status_u15.py api/tests/test_admin_u12.py api/tests/test_schema_compat.py -q` | `139 passed, 7 warnings in 14.54s` (exit 0) | ✓ PASS |
| Python Lint (`ruff`) | `api\.venv\Scripts\ruff.exe check api/app/storage.py api/app/schema_compat.py api/app/main.py api/app/services/health_probe.py api/app/routers/hosts.py api/app/routers/metrics.py api/app/routers/topology.py api/app/routers/overview.py api/app/routers/admin.py api/tests/test_local_first_reads.py api/tests/test_trust_boundaries.py api/tests/test_workspace_status_u15.py api/tests/test_admin_u12.py api/tests/test_schema_compat.py` | `All checks passed!` (exit 0) | ✓ PASS |

**Aggregate Automated Totals:** `148` Go tests passed (`1` cleanly skipped under `-short`), `139` Python pytest tests passed (`0` failed), `0` Ruff lint errors.

---

## Requirements Coverage (`P56-01`..`P56-06`)

| Requirement | Source Plan | Description | Status | Evidence |
| --- | --- | --- | --- | --- |
| `P56-01` (`49-22`) | `56-01` | Repeatable ClickHouse storage/codec/query benchmark harness (`ZSTD(1)` vs `LZ4`, `Gorilla`/`Delta`, async/batched inserts, merge pressure, aggregation precision) | ✓ SATISFIED (Offline) / ? HUMAN (Live Compose) | `tests/load/ch_benchmark.go`, `ch_benchmark_test.go` (`12 PASS, 1 SKIP`), `storage-benchmark-report.md`. Live Compose execution deferred to real-server validation. |
| `P56-02` (`49-23`) | `56-01` | Rollup reconciliation, SeaweedFS Apache-2.0 non-paid S3/Filer compliance, and `ObjectReader`/`RestoreFlows` cold-archive restore | ✓ SATISFIED (Offline) / ? HUMAN (Live Compose) | `storage/writer/flows_cold_archiver.go`, `flows_cold_archiver_test.go` (`15 PASS`), `storage-benchmark-report.md`. |
| `P56-03` (`49-24`) | `56-02` | Automated local-first read audit, pagination/time-range/cardinality query budgets, freshness metadata, and slow-query diagnostics | ✓ SATISFIED | `api/tests/test_local_first_reads.py`, `api/app/storage.py`, `api/app/routers/{hosts,metrics,topology}.py` (`139 passed` combined pytest, `ruff` clean). |
| `P56-04` (`49-25`) | `56-03` | `[HUMAN REVIEW]` Automated trust-boundary security test suite & Phase 48 `threat-and-failure-review.md` closure (`security-review.md`) | ? NEEDS HUMAN (Automated PASS) | `api/tests/test_trust_boundaries.py`, `test_enterprise_security.py`, `mapper/` (`4 PASS`), `collectors/internal/restapi` (`PASS`), `security-review.md`. Human security sign-off deferred to real-server validation. |
| `P56-05` (`49-26`) | `56-04` | Standardized `/healthz`/`/readyz`, queue/spool lag & drop counters in `/api/v1/workspace-status`, bounded redacted `/api/v1/admin/diagnostics/bundle`, and 9 simulation-tested failure runbooks | ? NEEDS HUMAN (`admin.py` review; Automated PASS) | `gateway/cmd/gateway/listeners.go`, `api/app/services/health_probe.py`, `api/app/routers/{overview,admin}.py`, `operational-runbooks.md`, `gateway/` (`95 PASS`), `test_workspace_status_u15.py`, `test_admin_u12.py`. |
| `P56-06` (`49-27`) | `56-05` | Startup schema/version compatibility checks across API, Gateway, Collectors & upgrade/rollback guide | ✓ SATISFIED | `api/app/schema_compat.py`, `api/app/main.py`, `gateway/cmd/gateway/main.go`, `collectors/cmd/collectors/main.go`, `api/tests/test_schema_compat.py`, `upgrade-and-rollback-guide.md`. |

---

## Anti-Patterns & Guardrail Checks

- **Debt markers (`TBD|FIXME|XXX`) across all 28 Phase 56 files:** `NONE` (`0` matches).
- **Forbidden migration SQL edits (`storage/clickhouse/migrations/*.sql`, `storage/postgres/migrations/*.sql`):** `NONE` (`0` files modified).
- **Forbidden `go.mod` edits:** `NONE` (`0` files modified).
- **Git commit guardrail (`D-56-04`):** Respected (`HEAD` remains `576ba11`; no commit executed).

---

## Human Verification Required

### 1. `[HUMAN REVIEW]` Trust-Boundary Security Suite & Phase 48 Closure (`P56-04`)

**Test:** Review `api/tests/test_trust_boundaries.py` and `docs/implementation/phase-49/security-review.md` against `docs/architecture/phase-48/threat-and-failure-review.md` and `docs/validation/real-server-validation-register.md`.
**Expected:** Security reviewer signs off on cross-tenant isolation, forged `source_instance_id` rejection, RBAC & immutable `audit_logs`, Vault `secret_ref` & redaction, Python/Go SSRF connect-time DNS pinning, and `cel-go` `10,000` cost cap.
**Why human:** `AGENTS.md` mandates human security review for all trust-boundary surfaces; automated tests cannot substitute for human sign-off.

### 2. `[HUMAN REVIEW]` Bounded Redacted Diagnostics Bundle (`P56-05`)

**Test:** Review `POST /api/v1/admin/diagnostics/bundle`, `_redact_value`, and `_bound_diagnostics_bundle` (`MAX_DIAGNOSTICS_BUNDLE_BYTES = 256 KiB`) in `api/app/routers/admin.py`.
**Expected:** Reviewer confirms no secrets or PII can leak through diagnostics bundle serialization or truncation and audit logging remains intact.
**Why human:** Security-sensitive redaction and admin diagnostics surface (`D-56-01`, `D-56-03`).

### 3. Live Compose ClickHouse Benchmark & SeaweedFS Restore (`P56-01`, `P56-02`)

**Test:** Start `podman compose -f deploy/compose/compose.yml up -d clickhouse seaweedfs`, export `ZENVORA_CH_DSN`, and run `Push-Location tests; go test -count=1 -run TestClickHouseBenchmark ./load/... -v; Pop-Location`.
**Expected:** Live ClickHouse `system.parts` compression ratios, `QueryP95Ms`, and `metrics_*`/`flows_*` rollup reconciliation pass within tolerance, and live SeaweedFS S3 restore round-trips cleanly.
**Why human:** Live Compose containers are not running in this offline Windows verification environment; tracked in `docs/validation/real-server-validation-register.md`.

### 4. Linux CI Race Detector & Commit Approval (`D-56-04`)

**Test:** Run `go test -race -count=1 ./...` on Linux 64-bit CI across `storage/`, `gateway/`, `mapper/`, `collectors/`, and `tests/`, and approve committing Phase 56 changes.
**Expected:** Zero data races and clean commit approval.
**Why human:** Windows host lacks Linux CGO race detector and `D-56-04` prohibits automated `git commit`.

---

_Verified: 2026-12-23T20:58:00Z_
_Verifier: the agent (gsd-verifier)_
