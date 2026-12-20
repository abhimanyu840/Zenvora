# Phase 56: ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations - Research

**Researched:** 2026-12-18  
**Domain:** ClickHouse storage/codecs/rollups, SeaweedFS Apache-2.0 cold-archive restore, local-first API query budgets, trust-boundary security testing (`[HUMAN REVIEW]`), operational health/diagnostics/runbooks, and startup schema/version compatibility  
**Baseline Commit:** `ad2a0f7`  
**Confidence:** HIGH (all core schemas, archiver, routers, security modules, and test runners inspected directly on disk)

---

## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-56-01 (Reuse Existing Health & Diagnostics Endpoints):** Wire standardized dependency health, queue/spool lag, and drop counters into `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and bounded redacted support bundles into `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:289,1683`) instead of creating parallel diagnostics endpoints.
- **D-56-02 (No Paid Object-Store Feature Dependency):** SeaweedFS cold tiering (`storage/writer/flows_cold_archiver.go:34-60`) must use only non-paid Apache-2.0 S3/Filer HTTP APIs; `ObjectReader` / `RestoreFlows` must support listing and restoring `dt=YYYY-MM-DD/*.jsonl.zst` objects without Enterprise-only tiering.
- **D-56-03 (`[HUMAN REVIEW]` Security Gate):** Any changes touching `rbac.py`, `auth.py`, `audit.py`, `ssrf.go`, `secrets.py`, or RLS policies require explicit `[HUMAN REVIEW]` tagging and automated negative tests.
- **D-56-04 (Preserve All Existing Comments/APIs & No Auto-Commit):** Keep existing ClickHouse/Postgres schemas backwards-compatible and do not run `git commit`.

### Agent Discretion
- Exact location of the ClickHouse benchmark runner script (`scripts/` or `tests/load/`) and operational failure runbooks (`docs/runbooks/` or `docs/implementation/phase-49/`).

### Deferred Ideas (OUT OF SCOPE)
- Reproducible TCO benchmark harness, 5-competitor TCO comparison, 17-scenario E2E failure matrix, and Phase 49 release-readiness completion report → **Phase 57**.

---

## Project Constraints (from AGENTS.md)

- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres).
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/`.
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped.
- **Signed execution (`SEC-15`):** Server-pushed exec/WASM checks require Ed25519 signature verification; unsigned manifests never execute.
- **Security human-review gate:** Auth/SSO/SAML, agent enrollment/tokens, update/check signing, RBAC/RLS tenancy, Vault `secret_ref`, collector connect-time SSRF, and `cel-go` sandbox rules require human review before merge.
- **Honest reporting:** Never claim scale, accuracy, HA, or test results that were not run end to end; always report failures and skipped checks.

---

## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| **P56-01 (`49-22`)** | Repeatable ClickHouse storage/codec/query benchmark harness over `00001_init_telemetry.sql`, `00002_logs_events.sql`, `00003_flows.sql` evaluating `ZSTD(1)` vs `LZ4`, `Gorilla`/`Delta`, async/batched inserts, merge pressure, and aggregation precision. | Schema inventory & codec/TTL/MV baselines documented from `storage/clickhouse/migrations/00001..00003`; `tests/load/` already holds Go load harness (`load_test.go`, `main.go`). |
| **P56-02 (`49-23`)** | Verify rollup reconciliation (`metrics_1m`/`5m`/`1h`, `flows_1m`/`5m`), confirm SeaweedFS Apache-2.0 non-paid S3/Filer tiering compliance, and add cold-archive listing + `zstd` JSONL restore/read workflow (`ObjectReader` / `RestoreFlows`) to `storage/writer/flows_cold_archiver.go` (`docs/implementation/phase-49/storage-benchmark-report.md`). | `deploy/compose/compose.yml:83-91` uses `chrislusf/seaweedfs:4.56` with `-s3`; `flows_cold_archiver.go` already uses `klauspost/compress/zstd` + `HTTPObjectUploader` and partitions by `<tenant_id>/dt=YYYY-MM-DD/part-*.jsonl.zst`. |
| **P56-03 (`49-24`)** | Automated local-first read audit (zero synchronous vendor HTTP calls on routine GET routes in `api/app/routers/`), pagination/time-range/cardinality query budgets, freshness metadata alongside cached/local results, and slow-query diagnostics. | `api/app/storage.py:273-325` enforces `_QUERY_SLOTS = asyncio.Semaphore(8)` and `max_execution_time: 20`; `sources_freshness.py:36-43` defines `FreshnessState`; audit of `api/app/routers/*.py` confirms `httpx` is only used in `metrics.py` (SSE relay), `alerts.py` (test channel), `incidents.py` (ITSM push), `enterprise.py` (OIDC), and `webhooks_alerts.py`. |
| **P56-04 (`49-25`)** | `[HUMAN REVIEW]` Automated trust-boundary security test suite (cross-tenant access, forged `source_instance_id`, replay/merge RBAC & immutable `audit_logs`, `secret_ref` log/error redaction, SSRF guards, `cel-go` `10,000` cost cap) and close Phase 48 `threat-and-failure-review.md` items (`docs/implementation/phase-49/security-review.md`). | All 8 items in `docs/architecture/phase-48/threat-and-failure-review.md:10-22` and 4 open risks (`:39-44`) mapped to `auth.py`, `rbac.py`, `audit.py`, `secrets.py`, `ssrf.py`, `collectors/internal/restapi/ssrf.go`, and `mapper/engine.go:24`. |
| **P56-05 (`49-26`)** | Standardize `/healthz` vs `/readyz` (healthy/degraded/failed without self-monitoring recursion), wire queue/spool lag & drop counters into `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and bounded redacted `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:1683`), and author + simulation-test all 9 operational failure runbooks. | `api/app/main.py:130-177` has `/healthz` and `/readyz`; `gateway/` currently has no `/healthz` or `/readyz` routes; `api/app/services/health_probe.py:20-140` & `admin.py:288-306,1683-1725` provide the exact extension points. |
| **P56-06 (`49-27`)** | Startup schema/version compatibility checks across gateway, collectors, API, and migrations; document and test staged rollout, DB backup prerequisites, and `lite` <-> `standard` <-> `distributed` upgrade/rollback constraints. | `storage/postgres/migrations/` has `00001..00025`, `storage/clickhouse/migrations/` has `00001..00003`, but no startup `goose_db_version` or schema-compatibility check exists in `api/app/main.py`, `gateway/cmd/gateway/main.go`, or `collectors/cmd/collectors/main.go`. |

---

## Summary

Phase 56 closes Workstreams F (`49-22`..`49-24`) and G (`49-25`..`49-27`) of the Phase 49 implementation program. Across the codebase, the foundational primitives are already in place: ClickHouse tables and materialized views (`00001..00003`), the SeaweedFS `zstd` JSONL cold archiver (`flows_cold_archiver.go`), bounded ClickHouse query execution (`api/app/storage.py:273-325`), RBAC/RLS/audit/SSRF/secret-ref modules (`api/app/{auth,rbac,audit,secrets,ssrf}.py`), `cel-go` cost limits (`mapper/engine.go:24`), and `/api/v1/workspace-status` + `/api/v1/admin/diagnostics/bundle`.

The primary gaps to plan are:
1. **Benchmarking & Rollup Verification (`P56-01`, `P56-02`):** No repeatable ClickHouse codec/insert/query benchmark or rollup reconciliation test suite exists yet, and `flows_cold_archiver.go` only implements `PutObject` (no `ListObjects`, `GetObject`, or `RestoreFlows` workflow).
2. **Local-First Audit, Query Budgets & Slow-Query Diagnostics (`P56-03`):** `api/app/storage.py` enforces concurrency and `max_execution_time`, but routine GET routes lack an automated local-first audit test (AST/mock check proving zero vendor HTTP calls), consistent pagination/time-range/cardinality caps across `hosts.py`/`topology.py`/`metrics.py`, unified freshness metadata on cached/local responses, and slow-query diagnostic logging.
3. **Trust-Boundary Security Suite & Health/Version Ops (`P56-04`..`P56-06`):** Phase 48 `threat-and-failure-review.md` items need a consolidated automated negative test suite + `security-review.md`; `gateway/` needs `/healthz`/`/readyz` parity with `api/`; `workspace-status` and `diagnostics/bundle` need queue/spool lag, drop counters, and strict bundle size caps; all 9 failure runbooks need authoring and simulation tests; and `api/`, `gateway/`, and `collectors/` need startup migration/schema compatibility checks.

**Primary recommendation:** Plan Phase 56 as 6 focused, independently verifiable plans (`56-01`..`56-06` mapping 1:1 to `P56-01`..`P56-06`), keeping `[HUMAN REVIEW]` gates explicit on `56-04` and reusing existing `storage/writer/`, `api/app/services/health_probe.py`, `api/app/routers/admin.py`, and `tests/load/` rather than creating parallel subsystems.

---

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| ClickHouse codec/insert/query benchmarks & rollup reconciliation | Database / Storage (`storage/clickhouse/`, `tests/load/`) | Control Plane (`api/app/storage.py`) | Storage schema, codecs, and MVs live in ClickHouse migrations; benchmark runner exercises `clickhouse-go/v2` and `clickhouse-connect` directly. |
| SeaweedFS cold-archive listing & `zstd` JSONL restore (`RestoreFlows`) | Storage Writer (`storage/writer/flows_cold_archiver.go`) | Object Store (`deploy/compose/compose.yml` SeaweedFS S3) | Writer already owns `HTTPObjectUploader`, `FlowRecord`, and `klauspost/compress/zstd` serialization. |
| Local-first read enforcement, query budgets, freshness & slow-query logs | API / Backend (`api/app/routers/`, `api/app/storage.py`) | Browser / Client (`ui/` consumes freshness metadata) | API routers own query validation, ClickHouse execution budgets, and response freshness envelopes. |
| Trust-boundary security suite (`[HUMAN REVIEW]`) | API / Backend (`api/app/{auth,rbac,audit,secrets,ssrf}.py`) & Collectors/Mapper (`ssrf.go`, `mapper/engine.go`) | Database (`storage/postgres/migrations/` RLS) | Security boundaries span ingestion (`gateway/`, `mapper/`), collection (`collectors/`), and control-plane/DB (`api/`, Postgres RLS). |
| Standardized `/healthz`, `/readyz`, `workspace-status`, `diagnostics/bundle`, runbooks | API (`api/app/main.py`, `health_probe.py`, `admin.py`) & Go Services (`gateway/`, `collectors/`) | Docs (`docs/runbooks/` or `docs/implementation/phase-49/`) | Each service exposes its own `/healthz` + `/readyz` without self-monitoring recursion; API aggregates sanitized status and bounded bundles. |
| Startup schema/version compatibility checks & upgrade/rollback docs | Service Entrypoints (`api/app/main.py`, `gateway/cmd/gateway/main.go`, `collectors/cmd/collectors/main.go`) | Migrations (`storage/postgres/`, `storage/clickhouse/`) | Services fail fast at startup if `goose_db_version` or schema version is incompatible. |

---

## Key Findings by Requirement

### P56-01 (`49-22`): ClickHouse Storage & Query Efficiency Baseline
- **Existing Schema Inventory (Verified):**
  - `storage/clickhouse/migrations/00001_init_telemetry.sql`:
    - `metrics_series` (`:3-15`): `ReplacingMergeTree(updated_at)`, `ORDER BY (tenant_id, metric_name, series_id)`, `LowCardinality(String)` on `metric_name`, `unit`, `kind`, `Map(LowCardinality(String), String)` on `labels`.
    - `metrics_samples` (`:17-28`): `MergeTree()`, `PARTITION BY toYYYYMMDD(timestamp)`, `ORDER BY (tenant_id, series_id, timestamp)`, `TTL toDateTime(timestamp) + INTERVAL 30 DAY DELETE`; codecs: `timestamp` `CODEC(Delta(8), ZSTD(1))`, `value` `CODEC(Gorilla, ZSTD(1))`, `counter_value` `CODEC(Delta(8), ZSTD(1))`.
    - `metrics_1m` (`:30-43`, TTL 90d), `metrics_5m` (`:58-71`, TTL 180d), `metrics_1h` (`:86-99`, TTL 365d): `AggregatingMergeTree()`, `PARTITION BY toYYYYMM(window_start)`, `window_start` `CODEC(Delta(4), ZSTD(1))`, fed by chained MVs `mv_metrics_samples_to_1m` (`:45-56`), `mv_metrics_1m_to_5m` (`:73-84`), `mv_metrics_5m_to_1h` (`:101-112`).
  - `storage/clickhouse/migrations/00002_logs_events.sql`:
    - `logs` (`:3-16`) & `events` (`:18-33`): `MergeTree()`, `PARTITION BY toYYYYMM(timestamp)`, `ORDER BY (tenant_id, host_id, timestamp)`, `TTL toDateTime(timestamp) + INTERVAL 30 DAY DELETE`; `timestamp` `CODEC(Delta(8), ZSTD(1))`, `body`/`summary` `CODEC(ZSTD(1))`.
  - `storage/clickhouse/migrations/00003_flows.sql`:
    - `flows_raw` (`:3-29`): `MergeTree()`, `PARTITION BY toYYYYMMDD(timestamp)`, `TTL toDateTime(timestamp) + INTERVAL 7 DAY DELETE`; `bytes`/`packets` `CODEC(Gorilla, ZSTD(1))`, `flows_count` `CODEC(ZSTD(1))`.
    - `flows_1m` (`:31-48`) & `flows_5m` (`:67-84`): `SummingMergeTree()`, `PARTITION BY toYYYYMM(window_start)`, `TTL window_start + INTERVAL 90 DAY DELETE`.
- **Insert Paths:** `storage/writer/writer.go:68-73` (`ClickHouseInserter` using `PrepareBatch`) and `storage/writer/flows_writer.go:43-65` (`ClickHouseFlowInserter` using `PrepareBatch`).
- **Gap to Plan:** No repeatable benchmark harness compares `ZSTD(1)` vs `LZ4` on hot paths (`metrics_samples`, `logs`, `flows_raw`), async vs batched inserts, merge pressure (`system.parts` / `system.merges`), or aggregation precision. Note: `tests/load/` already contains `load_test.go` and `main.go` and is the natural Go home (or `scripts/` for a Python/ClickHouse runner).

### P56-02 (`49-23`): Rollup Reconciliation, SeaweedFS Apache-2.0 Compliance & Cold-Archive Restore
- **SeaweedFS Non-Paid Compliance (Verified):** `deploy/compose/compose.yml:83-91` runs `docker.io/chrislusf/seaweedfs:4.56` with `command: ["server", "-s3", "-s3.config=/etc/seaweedfs/s3.json", "-dir=/data"]` — purely open-source Apache-2.0 Filer/S3 HTTP APIs. No Enterprise-only tiering is configured.
- **Cold Archiver State (Verified):** `storage/writer/flows_cold_archiver.go:24-60` defines `ObjectUploader` (`PutObject(ctx, bucket, key, body)`) and `HTTPObjectUploader` (HTTP `PUT` to `{Endpoint}/{bucket}/{key}` with `Content-Type: application/zstd`). `FlowsColdArchiver` (`:64-177`) buffers `FlowRecord` rows up to `DefaultMaxFlowArchiveBufferBytes = 16 * 1024 * 1024` (`:19`) and writes `<tenant_id>/dt=YYYY-MM-DD/part-<unixnano>-<seq>.jsonl.zst` (`:169`).
- **Gap to Plan:**
  1. Add `ObjectReader` interface (`ListObjects(ctx, bucket, prefix) ([]string, error)` and `GetObject(ctx, bucket, key) ([]byte, error)`) and implement it on `HTTPObjectUploader` (or `HTTPObjectClient`) using standard S3/SeaweedFS HTTP `GET` (`?list-type=2&prefix=...` or Filer JSON listing + `GET /{bucket}/{key}`).
  2. Add `RestoreFlows(ctx, tenantID, startDate, endDate)` to `FlowsColdArchiver` (or a sibling `FlowsColdRestorer`) that lists matching `dt=YYYY-MM-DD/*.jsonl.zst` keys, decodes `zstd` via `klauspost/compress/zstd`, parses JSONL into `[]FlowRecord`, and optionally re-inserts into `FlowBatchInserter` (`flows_writer.go:38-40`) with tenant-scoped filtering.
  3. Add rollup reconciliation tests verifying `metrics_samples` -> `metrics_1m` -> `metrics_5m` -> `metrics_1h` and `flows_raw` -> `flows_1m` -> `flows_5m` totals match within documented tolerances, and write `docs/implementation/phase-49/storage-benchmark-report.md`.

### P56-03 (`49-24`): Local-First Read Audit, Query Budgets, Freshness & Slow-Query Diagnostics
- **HTTP Client Audit in `api/app/routers/` (Verified):** `Select-String` across `api/app/routers/*.py` found `httpx` in only 5 routers:
  - `metrics.py:81` — SSE live relay to internal gateway (`source=gateway`), not a vendor API.
  - `alerts.py:1256` — explicit `POST` test-channel action.
  - `incidents.py:1179` — explicit ITSM ticket creation action.
  - `enterprise.py:643` — OIDC discovery/JWKS fetch.
  - `webhooks_alerts.py:140` — explicit outbound webhook test/dispatch.
  - Routine `GET` routes in `overview.py`, `hosts.py`, `logs.py`, `topology.py`, `sources_freshness.py` make **zero** synchronous vendor HTTP calls.
- **Existing Query Budgets (Verified):** `api/app/storage.py:273-325` enforces `_QUERY_SLOTS = asyncio.Semaphore(8)` (2.0s acquire timeout -> `503`), `max_memory_usage: 512 * 1024 * 1024`, `max_execution_time: 20`, `max_threads: 4`, `max_result_rows: 1_000_000`, `result_overflow_mode: "throw"`. `logs.py:85` caps `limit: int = Query(default=200, ge=1, le=1000)`.
- **Gaps to Plan:**
  1. Add an automated local-first read audit test (e.g. `api/tests/test_local_first_reads.py`) that exercises routine `GET` endpoints across `overview`, `hosts`, `metrics`, `logs`, `topology`, `sources` while patching `httpx.AsyncClient` / `httpx.Client` / `urllib.request.urlopen` to raise if called.
  2. Enforce consistent pagination (`limit`/`offset` or cursor), time-range caps, and cardinality safeguards on `hosts.py`, `metrics.py`, and `topology.py` where unbounded lists could occur.
  3. Surface `freshness` metadata (`fresh`/`delayed`/`stale`/`unavailable` from `sources_freshness.py:36-43`) alongside cached/local responses.
  4. Emit structured slow-query diagnostics (e.g., threshold > 500ms warning log + Prometheus histogram/counter) in `ClickHouseTelemetryStorage._run_bounded` (`api/app/storage.py:303-325`).

### P56-04 (`49-25`): Trust-Boundary Security Suite & Phase 48 Closure (`[HUMAN REVIEW]`)
- **Existing Security Controls Inventory (Verified):**
  - `api/app/auth.py:102-145`: `PostgresTokenVerifier` resolves SHA-256 token via `resolve_api_token(%s)` and sets `app.tenant_id` (`SELECT set_config('app.tenant_id', %s, true)`).
  - `api/app/rbac.py:88-145`: `ROLE_PERMISSIONS` (`viewer`, `operator`, `auditor`, `admin`), `require_role`, `require_permission`, `team_scope_filter`.
  - `api/app/audit.py:67-118`: `append_audit_log` writes to `audit_logs` under `set_config('app.tenant_id', ..., true)`.
  - `api/app/secrets.py:17-64`: `validate_secret_ref` enforces `vault://...`, `<mount>/<key>`, or `env:ZENVORA_[A-Z0-9_]+` and rejects inline passwords/JWTs/PEMs.
  - `api/app/ssrf.py:16-143`: `_ALWAYS_BLOCKED_NETWORKS` (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254/128`, `0.0.0.0/8`, `::/128`), `scrub_url_userinfo`, `ensure_no_url_userinfo`, `resolve_and_pin_url`.
  - `collectors/internal/restapi/ssrf.go:28-96`: `SSRFPolicy` + `ValidateAndResolveURL` connect-time DNS resolution & IP check.
  - `mapper/engine.go:24,64,78`: `defaultCELCostLimit uint64 = 10_000`, `cel.CostLimit(defaultCELCostLimit)`, `cel.ParserRecursionLimit(32)`; `mapper/profile.go:10-14`: `DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`.
- **Phase 48 `threat-and-failure-review.md` Open Items (Verified):**
  - Matrix items `1..8` (`:10-22`): `tenant_id` derivation, `secret_ref` hygiene, Ed25519 signed packs, CIDR SSRF allowlists, `cel-go` `10,000` cost cap, read-only CMDB adapter, deterministic-first correlation, and `00018..00020` + `rbac.py` review.
  - Open risks `1..4` (`:39-44`): uncommitted security surface, Linux `go test -race ./...`, Ed25519 key rotation/offline revocation, SAML 2.0 disabled (`503`) per `ADR-001`.
- **Gap to Plan:** Consolidate automated negative tests covering all trust boundaries (cross-tenant access, forged `source_instance_id`, replay/merge RBAC & immutable `audit_logs` check, `secret_ref` log/error redaction, Python + Go SSRF guards, and `cel-go` `10,000` cost cap) and document closure/mitigations in `docs/implementation/phase-49/security-review.md`.

### P56-05 (`49-26`): Health Standardization, Diagnostics Bundle & 9 Failure Runbooks
- **Current Health Endpoints (Verified):**
  - `api/app/main.py:130-177`: `GET /healthz` returns `{"status": "ok"}` (liveness, no external deps). `GET /readyz` probes Postgres, ClickHouse, Valkey and returns `200 {"status": "ready"}` or `503 {"status": "not_ready", "failing": [...]}`.
  - `gateway/` and `collectors/`: `Select-String` found **zero** `/healthz` or `/readyz` routes in `gateway/cmd/gateway/` or `collectors/cmd/collectors/` (note: Phase 55 `P55-02` covers Site Collector `/healthz` + `/readyz`; `gateway/` still needs standardized `/healthz` and `/readyz` on its HTTP muxes in `gateway/cmd/gateway/listeners.go`).
  - `api/app/routers/overview.py:419-426` (`GET /api/v1/workspace-status`) delegates to `probe_system_health` (`api/app/services/health_probe.py:20-88`) and `sanitize_workspace_status` (`:108-175`), which currently only reports `postgres`, `clickhouse`, `valkey`, and `ingest` (`data_sources_enabled` count). It does **not** yet include queue/spool lag or drop counters.
  - `api/app/routers/admin.py:1683-1725` (`POST /api/v1/admin/diagnostics/bundle`) uses `_redact_value` (`:288-306`) and audits `admin.diagnostics.bundle`, but has **no** explicit byte-size cap on the returned bundle.
- **Gap to Plan:**
  1. Standardize `/healthz` (process alive, no dependency recursion) vs `/readyz` (healthy / degraded / failed dependency states) across API and Gateway.
  2. Wire queue/spool lag and drop counters into `GET /api/v1/workspace-status` (`overview.py:419`).
  3. Enforce a bounded size cap (e.g., max bytes / truncated indicator) on `POST /api/v1/admin/diagnostics/bundle` (`admin.py:1683`).
  4. Author and simulation-test all 9 operational failure runbooks: (1) source unreachable, (2) auth expired, (3) queue full, (4) ClickHouse unavailable, (5) disk full, (6) replay stuck, (7) schema mismatch, (8) collector split-brain, (9) stale sync.

### P56-06 (`49-27`): Startup Schema/Version Compatibility & Upgrade/Rollback Workflows
- **Current State (Verified):** `Select-String` for `goose_db_version` / `schema_version` / `migration` across `api/app/`, `gateway/`, `collectors/`, and `storage/` returned zero startup compatibility checks. `storage/postgres/migrations/` has `00001`..`00025`, and `storage/clickhouse/migrations/` has `00001`..`00003`.
- **Gap to Plan:**
  1. Add startup schema/version compatibility checks (checking expected minimum/maximum `goose_db_version` in Postgres and ClickHouse, plus contract/API version metadata) in API, Gateway, and Collectors with actionable mismatch errors (fail-closed on incompatible schema).
  2. Document and test staged rollout, DB backup prerequisites, and `lite` <-> `standard` <-> `distributed` upgrade/rollback constraints.

---

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|---|---|---|---|---|
| Python (`api\.venv\Scripts\python.exe`) | API tests, local-first/security tests | ✓ | `3.11.9` | — |
| `pytest` | Python test suite | ✓ | `9.2.0` | — |
| Go (`go`) | Storage writer, gateway, collectors, load tests | ✓ | `1.26.1` (`windows/amd64`) | — |
| Rust (`cargo`) | Workspace test suite | ✓ | `1.94.0` | — |
| Podman (`podman`) | Optional live ClickHouse/SeaweedFS/Postgres benchmarks | ✓ | `6.2.0` | Mocked/unit tests (`-short`) when containers are stopped |

---

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Python Framework | `pytest 9.2.0` (`api\.venv\Scripts\python.exe -m pytest`) |
| Go Framework | `go test` (`Go 1.26.1`) |
| Config file | None (`scripts\test-all.ps1` sets `$env:PYTHONPATH = ".;api"`) |
| Quick run command | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_workspace_status_u15.py api/tests/test_admin_u12.py -q` |
| Full suite command | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|---|---|---|---|---|
| P56-01 | ClickHouse codec/insert/query benchmark | benchmark / integration | `Push-Location tests; go test ./load/... -run TestClickHouseBenchmark -v; Pop-Location` | ❌ Wave 0 |
| P56-02 | Rollup reconciliation & `RestoreFlows` zstd JSONL | unit + integration | `Push-Location storage; go test ./writer/... -v; Pop-Location` | ✅ (`flows_writer_test.go` exists; restore tests Wave 0) |
| P56-03 | Local-first read audit, query budgets, slow-query log | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_local_first_reads.py -q` | ❌ Wave 0 |
| P56-04 | Trust-boundary security suite (`[HUMAN REVIEW]`) | unit / negative | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_trust_boundaries.py -q; Push-Location mapper; go test ./...; Pop-Location` | ❌ Wave 0 (`test_trust_boundaries.py`) |
| P56-05 | `/healthz`, `/readyz`, `workspace-status` lag/drops, bounded bundle, 9 runbook sims | unit / simulation | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_workspace_status_u15.py api/tests/test_admin_u12.py -q; Push-Location gateway; go test ./...; Pop-Location` | ✅ (existing files; new cases Wave 0) |
| P56-06 | Startup schema/version compatibility checks | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_schema_compat.py -q` | ❌ Wave 0 |

### Sampling Rate
- **Per task commit:** Run the targeted `pytest` or `go test` file for the modified component.
- **Per wave merge:** Run `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1`.
- **Phase gate:** Full suite green + `[HUMAN REVIEW]` sign-off on `P56-04` before `/gsd:verify-work`.

---

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---|---|---|
| V2 Authentication | yes | SHA-256 Bearer (`resolve_api_token`), OIDC JWT/JWKS, mTLS SPIFFE SAN (`gateway/`), SAML disabled (`503`) |
| V3 Session Management | yes | Stateless JWT / API token expiry & revocation |
| V4 Access Control | yes | `require_role`, `require_permission`, `team_scope_filter`, Postgres `FORCE ROW LEVEL SECURITY` |
| V5 Input Validation | yes | Pydantic v2, `validate_secret_ref`, `resolve_and_pin_url` / `ValidateAndResolveURL`, `cel-go` `10,000` cost cap |
| V6 Cryptography | yes | `ring` / `crypto/ed25519` for signed packs, `klauspost/compress/zstd` (non-crypto), HMAC-SHA256 license check |

### Known Threat Patterns for Phase 56
| Pattern | STRIDE | Standard Mitigation |
|---|---|---|
| Cross-tenant data leak via forged `tenant_id` or `source_instance_id` | Elevation / Info Disclosure | Derive `tenant_id` exclusively from verified auth context + Postgres `FORCE ROW LEVEL SECURITY` |
| SSRF via collector or webhook URL | Tampering / Info Disclosure | Connect-time DNS pinning (`ssrf.py`, `ssrf.go`) + `_ALWAYS_BLOCKED_NETWORKS` |
| Secret leakage in diagnostics bundle or error logs | Info Disclosure | `_redact_value` (`admin.py:288`), `scrub_url_userinfo` (`ssrf.py:40`), `validate_secret_ref` (`secrets.py:17`) |
| Unbounded ClickHouse query / `cel-go` CPU DoS | Denial of Service | `_QUERY_SLOTS`, `max_execution_time: 20`, `max_result_rows: 1_000_000`, `cel.CostLimit(10_000)` |

---

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | SeaweedFS S3 listing (`?list-type=2&prefix=...`) is enabled by default with `-s3` in `chrislusf/seaweedfs:4.56` without extra flags. | P56-02 | If Filer HTTP listing is needed instead of S3 XML `ListObjectsV2`, `HTTPObjectUploader.ListObjects` will need a Filer JSON fallback. |

---

## Open Questions (RESOLVED)

1. **Live ClickHouse/SeaweedFS Benchmark Execution — RESOLVED:**
   - What we know: `podman 6.2.0` is installed and `deploy/compose/compose.yml` defines ClickHouse `26.8.55-alpine` and SeaweedFS `4.56`.
   - RESOLVED: `56-01-PLAN.md` builds `tests/load/ch_benchmark.go` and `tests/load/ch_benchmark_test.go` so benchmarks run against local Podman Compose when live (`testing.Short() == false`) and fall back to deterministic `-short` unit/math checks offline (`TestRollupReconciliationMath`, `TestClickHouseBenchmark` `t.Skip` under `-short`).

---

## Metadata

**Confidence breakdown:**
- Storage & Cold Archive (`P56-01`, `P56-02`): HIGH — all ClickHouse migrations and `flows_cold_archiver.go` read directly.
- Query Budgets & Local-First (`P56-03`): HIGH — `storage.py` and all routers inspected.
- Security & Ops (`P56-04`..`P56-06`): HIGH — all security modules, `threat-and-failure-review.md`, `main.py`, `health_probe.py`, and `admin.py` inspected.

**Research date:** 2026-12-18  
**Valid until:** 2027-01-17
