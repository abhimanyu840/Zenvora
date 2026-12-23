# Phase 56: Storage Reliability, Recovery & Operational Safety

*   **Author:** Abhimanyu Kumar
*   **Status:** Implemented (`e4cd2d8`; human/real-server reviews deferred). See `docs/designs/2026-12-24_DRIFT_REPORT.md` for deferred hardening items (`FlowsColdArchiver` SigV4/manifest/`00005_flows_restored.sql`, `health_probe.py` TTL cache & HTTP fan-out, and `25..35`/`3..15` compat bounds).
*   **Date:** 2026-12-23
*   **Baseline Commit:** `e4cd2d8` (prior planning baseline: `576ba11`)

--------------------------------------------------------------------------------

## Overview

Phase 56 produces measurable evidence that Zenvora keeps telemetry recoverable, queryable, and operationally safe across storage lifecycle transitions, schema upgrades, and component failures. It builds on existing components at `HEAD 576ba11`—without rebuilding working health probes or adding new infrastructure dependencies—using live local Compose tests for ClickHouse (`00001..00004`) and SeaweedFS (`4.56`), deterministic unit and integration tests for failure modes, and automated security tests.

Production-scale throughput certification (10k hosts / 500k metrics/sec) and human security or architecture reviews remain separate, deferred gates tracked outside Phase 56 completion.

## The Problem

Zenvora archives historical flow telemetry to cold object storage and serves observability data through local ClickHouse and Postgres stores, but today the lifecycle has four concrete reliability gaps:

1. **Unverified and unsafe cold-archive recovery:** `storage/writer/flows_cold_archiver.go:119-122` silently rewrites empty or whitespace `r.TenantID` to `"unknown"`, mixing unattributed rows from different callers under one prefix. The uploader (`:24-60`) is write-only with no `ListObjects`, `GetObject`, checksum, or manifest, and `flushLocked` (`:163-175`) clears buffers only after all partitions upload—so retrying a partial failure duplicates earlier partitions under new keys. Re-inserting archived flows older than 7 days back into `flows_raw` (`storage/clickhouse/migrations/00003_flows.sql:29`) hits 7-day TTL deletion and re-fires `mv_flows_raw_to_1m` / `mv_flows_raw_to_5m` (`:50-65,86-101`), double-counting `SummingMergeTree` rollups.
2. **Stale migration baselines and unverified storage behavior:** Existing Phase 56 plans (`.planning/phases/56-storage-retention-query-security-ops/`) assume baseline `ad2a0f7`, Postgres `00025`, and ClickHouse `00003` with an arbitrary `MAX_PG_SCHEMA_VERSION = 35`. On disk, Postgres ends at `00027_entity_relationships_provenance.sql` and ClickHouse includes `00004_otel_traces.sql`. `56-RESEARCH.md:87` also states `flows_raw` uses `CODEC(Gorilla, ZSTD(1))`, whereas `00003_flows.sql:14-15` uses `CODEC(T64, ZSTD(1))`.
3. **Unbounded read and diagnostic paths:** `api/app/services/health_probe.py:25-51` opens new Postgres, ClickHouse, and Valkey connections on every call to `probe_system_health()`. `api/app/routers/admin.py:1683-1725` returns diagnostics bundles without a byte-size cap or truncation flag, and `_redact_value` (`:288-306`) recurses without a depth cap. `api/app/storage.py:326` caps query concurrency per process (`asyncio.Semaphore(8)`), not globally.
4. **Unproven local-first and trust-boundary guarantees:** Automated verification is missing to prove zero synchronous vendor HTTP calls on routine `GET` routes, cross-tenant isolation during archive/restore, and consistent enforcement of SSRF, RBAC, audit, and `cel-go` cost caps.

## Goals

*   **Storage integrity and cold-archive recovery:** Enforce strict tenant isolation and key validation in `storage/writer/flows_cold_archiver.go`, make multi-partition flushes idempotent per partition, attach SHA-256 and row-count manifests, and implement `ObjectReader` (`ListObjects`, `GetObject`) plus tenant-scoped `RestoreFlows` that never triggers `flows_raw` TTL loss or materialized-view double-counting.
*   **Storage efficiency and bounded query performance:** Verify ClickHouse `00001..00004` schemas, codecs (correcting `T64` vs. `Gorilla` documentation), and rollup reconciliation against live local Compose. Enforce pagination, time-range, and cardinality budgets on API reads, emit freshness metadata and slow-query diagnostics, and verify zero synchronous vendor HTTP calls on routine `GET` routes.
*   **Schema compatibility and safe rolling upgrades:** Check Postgres (`>= 27`, `00027_entity_relationships_provenance.sql`) and ClickHouse (`>= 4`, `00004_otel_traces.sql`) versions at startup, fail closed with exact migration guidance when behind minimum required versions, and document rolling-upgrade and rollback constraints without relying on an arbitrary `MAX_PG_SCHEMA_VERSION = 35` cap.
*   **Operational health, diagnostics, and automated security validation:** Wire existing gateway (`gateway/cmd/gateway/listeners.go:130-169`) and collector (`collectors/cmd/collectors/main.go:644-660`) health endpoints into `GET /api/v1/workspace-status` (`api/app/routers/overview.py:422-431`) with short-TTL caching; enforce byte-size and recursion-depth caps on `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:1683-1725`); add automated negative security tests covering cross-tenant archive isolation, path traversal, redaction bounds, SSRF guards, RBAC/audit, and `cel-go` cost limits; and author 9 operational failure runbooks.
*   **Honest verification boundary:** Separate what is verified in live local Compose and automated tests from production-scale measurements and human security/architecture reviews tracked as deferred items in `docs/validation/real-server-validation-register.md`.

## Non-Goals

*   Multi-node production HA implementation or full disaster-recovery certification.
*   Production-scale (10k-host / 500k metrics/sec) performance or merge-pressure certification (deferred to real-server validation and Phase 57).
*   Full enterprise penetration testing or marking deferred human security reviews complete.
*   Rebuilding already-functional `/healthz` or `/readyz` probes in `gateway/` or `collectors/`.
*   Cold-archiving `otel_traces` (`00004_otel_traces.sql`) in this phase (included in schema compatibility and migration checks only).
*   Adding new infrastructure dependencies or Enterprise-only object-store features.
*   Unrelated UI or product feature expansion.

## Open Questions

*   **Question 1 (Empty/invalid `TenantID` policy):** Should `FlowsColdArchiver.ArchiveFlows` return an error and reject the entire batch when any row has an empty or non-UUID `TenantID`, or drop only invalid rows while incrementing a drop counter and logging?
*   **Question 2 (Restore destination for >7-day flows):** Should `RestoreFlows` return a bounded `[]FlowRecord` stream (read-only restore), or write into a dedicated non-MV ClickHouse table introduced in migration `00005`?
*   **Question 3 (SeaweedFS S3 authentication posture — resolved by inspection):** `deploy/compose/seaweedfs/s3.json:1-20` configures a single credentialed identity (`zenvora-dev`) with `Admin`, `Read`, `List`, `Tagging`, and `Write` actions and no anonymous rule. `HTTPObjectUploader` (`storage/writer/flows_cold_archiver.go:35-60`) currently sends unsigned HTTP `PUT` requests. It must add minimal stdlib AWS SigV4 signing (reading access/secret keys from environment variables, zero new dependencies) to work against the live Compose SeaweedFS S3 endpoint.
*   **Question 4 (Schema upper-bound rule):** Should startup checks enforce a hard fail-closed lower bound only (`PG >= 27`, `CH >= 4`) plus a warning when ahead, or track an explicit `COMPAT_MAX` constant bumped only on breaking migrations?
*   **Question 5 (Diagnostics bounds and cache TTL):** Confirm concrete numeric caps for `POST /api/v1/admin/diagnostics/bundle` (for example, `1 MiB` max payload and recursion depth `8` with `truncated: true`) and `probe_system_health` cache TTL (for example, `5s`).
*   **Question 6 (Artifact reconciliation):** Once this design document is approved, should we refresh `.planning/phases/56-storage-retention-query-security-ops/` plans in place to match it?

## Critical User Journeys (CUJs)

### CUJ 1: Safe Cold-Archive Backup and Tenant-Isolated Restore

*   **Given**: Live ClickHouse (`00001..00004`) and SeaweedFS (`4.56`) running via local Compose, with archived flow records for Tenant A and Tenant B.
*   **When**: An operator lists and restores Tenant A's `dt=YYYY-MM-DD` partition, including a simulated corrupted `.jsonl.zst` object and a retry after a partial multi-partition flush failure.
*   **Then**: Only Tenant A's records are returned; checksum/row-count mismatch fails loudly with an explicit integrity error; retrying the partial flush does not duplicate earlier partitions; and `flows_1m`/`flows_5m` rollup counts are not double-counted.

### CUJ 2: Startup Rejection of Incompatible Schemas

*   **Given**: A database initialized below the minimum required migration (`PG < 27` or `CH < 4`).
*   **When**: Control-plane API, gateway, or collector services start up.
*   **Then**: Startup fails closed with an error naming the current version, required minimum version, and migration command needed to recover.

### CUJ 3: Incident Triage Without Overloading Degraded Stores

*   **Given**: A degraded dependency (for example, unreachable ClickHouse or full collector spool) and repeated dashboard polling.
*   **When**: An operator queries `GET /api/v1/workspace-status` and requests `POST /api/v1/admin/diagnostics/bundle`.
*   **Then**: Status reflects existing gateway/collector probe states without spawning a new DB connection per poll; the diagnostics bundle omits secrets, stays within its byte and depth caps, marks `truncated: true` if capped, and points to the matching failure runbook.

## Technical Plan (Architecture)

Phase 56 hardens four existing boundaries in Zenvora without adding infrastructure services or rebuilding working health endpoints.

```text
+--------------------+     SigV4 PUT/GET/List      +------------------------+
| FlowsColdArchiver  | --------------------------> | SeaweedFS 4.56 (-s3)   |
| (tenant + SHA-256  |   <tenant>/dt=YYYY-MM-DD/   | Apache-2.0 S3/Filer    |
|  manifest, stdlib) |   part-*.jsonl.zst + .json  | (compose s3.json auth) |
+--------------------+                             +------------------------+
          |
          | RestoreFlows (bounded stream OR non-MV target table)
          v
+--------------------+     Startup version gate    +------------------------+
| ClickHouse         | <-------------------------- | gateway / collectors / |
| 00001..00004       |   PG >= 27, CH >= 4         | api startup checks     |
| (flows_raw: T64,   |   (fail closed if behind)   +------------------------+
|  7d TTL; MVs 1m/5m)|
+--------------------+                             +------------------------+
          ^                                        | Existing Go probes:    |
          | bounded queries + freshness            | gateway listeners.go   |
+--------------------+   cached 5s probe snapshot  | collectors main.go:644 |
| api/app            | <-------------------------- +------------------------+
| overview.py:422    |
| admin.py:1683      |   max byte cap + depth cap + truncated: true
+--------------------+
```

### 1. Cold-Archive Integrity, Tenant Isolation & Restore (`storage/writer/`)

*   **Strict tenant validation:** Remove the silent `"unknown"` fallback at `storage/writer/flows_cold_archiver.go:119-122`. Validate `r.TenantID` as a strict UUID before buffering and URL-escape object key segments in `HTTPObjectUploader` (`:40`) to prevent path traversal (`/` or `..`). (Pending author choice on **Question 1**: reject batch vs. drop invalid rows with counter.)
*   **Per-partition idempotent flush & manifest:** Replace the loop-then-clear behavior in `flushLocked` (`:163-175`) so each partition is hashed (`SHA-256`), uploaded under a deterministic idempotency key, paired with a small JSON manifest (`tenant_id`, `date`, `part_key`, `row_count`, `min_ts`, `max_ts`, `sha256`, `schema_version`), and deleted from `a.buffers` immediately upon success. A retry after partial failure only re-uploads remaining partitions.
*   **Stdlib SigV4 + `ObjectReader` / `RestoreFlows`:** Extend `storage/writer/flows_cold_archiver.go` with `ObjectReader` (`ListObjects`, `GetObject`) using standard-library `net/http`, `crypto/hmac`, and `crypto/sha256` (no new S3 SDK dependency) so it authenticates against `deploy/compose/seaweedfs/s3.json:1-20` via environment-supplied credentials. Never embed credentials in code or logs.
*   **MV-safe restore path:** `RestoreFlows(ctx, tenantID, date)` lists only `<tenantID>/dt=<date>/` manifests, verifies every `.jsonl.zst` payload's SHA-256 and decoded JSONL row count, and rejects truncated or mismatched parts with an explicit integrity error. To avoid `flows_raw` 7-day TTL deletion (`00003_flows.sql:29`) and `mv_flows_raw_to_1m`/`5m` double-counting (`:50-65,86-101`), `RestoreFlows` never writes directly into `flows_raw`. (Pending author choice on **Question 2**: bounded stream vs. dedicated non-MV ClickHouse table `00005`.)

### 2. ClickHouse Verification & Bounded Local-First API Reads

*   **Live Compose codec and rollup checks:** Benchmark and verify ClickHouse `00001..00004` against live local Compose (correcting `56-RESEARCH.md:87` from `Gorilla` to `T64` for `flows_raw` `bytes`/`packets` at `00003_flows.sql:14-15`). Reconcile `metrics_1m`/`5m`/`1h` and `flows_1m`/`5m` rollups against raw inserts and emit `docs/implementation/phase-49/storage-benchmark-report.md` with explicit separation between local Compose results and deferred production-scale measurements.
*   **Local-first read audit & query budgets:** Add an automated test asserting zero synchronous vendor HTTP calls on routine `GET` routes in `api/app/routers/`. Audit pagination, time-range, and cardinality caps alongside freshness metadata and slow-query warning logs. Document that `api/app/storage.py:326` (`_QUERY_SLOTS = asyncio.Semaphore(8)`) enforces concurrency per Python process (`8 * workers * replicas` cluster-wide).

### 3. Startup Schema Compatibility & Rolling-Upgrade Safety

*   **Baseline version gate:** Check Postgres and ClickHouse migration versions at startup in the API, gateway, and collectors against the actual HEAD baseline: Postgres `>= 27` (`00027_entity_relationships_provenance.sql`) and ClickHouse `>= 4` (`00004_otel_traces.sql`). Fail closed with an error naming current version, required minimum version, and the migration command.
*   **Upper-bound policy:** Remove the arbitrary `MAX_PG_SCHEMA_VERSION = 35` ceiling from `56-05-PLAN.md:76`. (Pending author choice on **Question 4**: lower-bound-only + warn when ahead vs. explicit `COMPAT_MAX` bumped only on breaking migrations.)
*   **Upgrade/rollback doc:** Document staged rollout order, backup prerequisites, and `lite` <-> `standard` <-> `distributed` constraints across additive expand-and-contract migrations.

### 4. Operational Health Reuse, Bounded Diagnostics & Automated Security Tests

*   **Reuse existing probes with short-TTL cache:** Keep existing Go probes in `gateway/cmd/gateway/listeners.go:130-169` (`registerHealthz`, `registerObservability`) and `collectors/cmd/collectors/main.go:644-660` (`buildCollectorHealthMuxWithState`). Add a short-TTL in-process cache in `api/app/services/health_probe.py:25-51` so repeated polls to `GET /api/v1/workspace-status` (`api/app/routers/overview.py:422-431`) do not open new Postgres, ClickHouse, and Valkey connections on every request, and wire gateway/collector health/spool/drop counters into the response.
*   **Bounded redacted diagnostics bundle:** Enforce a hard byte-size cap and recursion-depth cap in `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:1683-1725`) and `_redact_value` (`:288-306`), returning `truncated: true` when trimmed. (Pending author choice on **Question 5**: exact limits.)
*   **Runbooks:** Author 9 operational failure runbooks covering source unreachable, auth expired, queue full, ClickHouse unavailable, disk full, replay stuck, schema mismatch, collector split-brain, and stale sync.
*   **Automated security test suite (`[HUMAN REVIEW]` deferred):** Add negative tests covering cross-tenant archive isolation, path traversal in object keys, diagnostics bundle redaction/bounds, SSRF guards, RBAC/audit immutability, and `cel-go` `10,000` cost cap. Write `docs/implementation/phase-49/security-review.md` while keeping human security sign-off explicitly deferred in `docs/validation/real-server-validation-register.md`.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Re-insert restored >7-day flows directly into `flows_raw`

*   **Pros**: Reuses the existing `flows_raw` table and query endpoints with no new table or export stream.
*   **Cons**: `flows_raw` has a 7-day TTL (`storage/clickhouse/migrations/00003_flows.sql:29`), so historical rows risk immediate deletion on merge. Inserts into `flows_raw` also re-fire `mv_flows_raw_to_1m` (`:50-65`) and `mv_flows_raw_to_5m` (`:86-101`) into `SummingMergeTree` tables, double-counting historical traffic. Overlapping restores duplicate raw rows.
*   **Reason for Rejection**: Rejected to prevent silent data loss and corrupted rollup totals.

### Alternative B: Keep the `"unknown"` tenant prefix fallback for empty `TenantID`

*   **Pros**: Avoids failing or dropping records from misconfigured callers during archival.
*   **Cons**: Violates Zenvora's multi-tenancy invariant (`AGENTS.md`) by mixing unattributed records from multiple callers under `<bucket>/unknown/dt=YYYY-MM-DD/`. Restoring or listing cannot attribute those rows to a tenant.
*   **Reason for Rejection**: Rejected to eliminate cross-tenant data bleed in cold storage.

### Alternative C: Build new `/healthz`, `/readyz`, and diagnostics endpoints

*   **Pros**: Clean-slate contract without touching existing Go listeners or FastAPI routers.
*   **Cons**: Duplicates working endpoints already mounted at `gateway/cmd/gateway/listeners.go:130-169`, `collectors/cmd/collectors/main.go:644-660`, `api/app/routers/overview.py:422-431`, and `api/app/routers/admin.py:1683-1725`.
*   **Reason for Rejection**: Rejected by author (explicit non-goal: do not rebuild already-functional health endpoints).

### Alternative D: Enforce an arbitrary `MAX_PG_SCHEMA_VERSION = 35` cap

*   **Pros**: Simple integer comparison matching the stale `56-05-PLAN.md:76` draft.
*   **Cons**: Fails to detect breaking changes within versions `25..35` while risking startup outages during legitimate additive rolling upgrades once migrations pass `35`.
*   **Reason for Rejection**: Rejected in favor of a fail-closed minimum bound anchored to `HEAD` (`PG >= 27`, `CH >= 4`) plus an explicit breaking-change policy.

### Alternative E: Add an S3 SDK or MinIO client dependency for SeaweedFS cold restore

*   **Pros**: Built-in SigV4 signing and `ListObjectsV2` XML helpers.
*   **Cons**: Adds an external dependency tree when `storage/writer/flows_cold_archiver.go` already uses stdlib `net/http` and `github.com/klauspost/compress/zstd`.
*   **Reason for Rejection**: Rejected by author constraint (no new infrastructure or unnecessary dependencies). Minimal stdlib SigV4 signing (`crypto/hmac` + `crypto/sha256`) and XML parsing cover required PUT/GET/List calls.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy**: All cold-archive objects are scoped strictly by validated UUID `tenant_id` and escaped path segments. SeaweedFS credentials come exclusively from environment variables—never hardcoded or logged. Diagnostics bundles enforce redaction, a hard byte cap, and a recursion-depth cap. Human security review remains deferred and tracked in `docs/validation/real-server-validation-register.md`.
*   **Performance & Latency**: Health probes in `api/app/services/health_probe.py` use short-TTL caching to prevent connection churn during outages. Routine `GET` routes perform zero synchronous vendor HTTP calls and respect query/pagination/time-range caps. Local Compose measurements do not substitute for 10k-host / 500k metrics/sec real-server benchmarks.
*   **Rollout & Rollback**: Schema compatibility checks fail closed below `PG >= 27` and `CH >= 4` with explicit recovery commands. Changes preserve existing ClickHouse (`00001..00004`) and Postgres (`00001..00027`) tables and columns.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

> Implementation items touching **Open Questions 1, 2, 4, and 5** note the unresolved choice directly so no hidden decision is made during execution.

### Target Files to Create/Modify

#### 1. `storage/writer/flows_cold_archiver.go` (Modify)

*   **Type / Scope**: Go library (`storage/writer`)
*   **Proposed Changes**:
    *   Remove the silent `"unknown"` fallback at lines `119-122`. Validate `r.TenantID` as a strict UUID before buffering and URL-escape key segments in `HTTPObjectUploader` (`:40`) to block `/` and `..` traversal. *(Contingent on Question 1: reject whole batch vs. drop invalid rows with counter.)*
    *   Add stdlib AWS SigV4 request signing (`crypto/hmac`, `crypto/sha256`, `net/http`) reading access/secret keys from environment variables so `HTTPObjectUploader` authenticates against `deploy/compose/seaweedfs/s3.json:1-20` with zero new dependencies.
    *   Replace loop-then-clear in `flushLocked` (`:163-175`) with per-partition SHA-256 hashing, deterministic part keys, JSON manifest upload (`tenant_id`, `date`, `part_key`, `row_count`, `min_ts`, `max_ts`, `sha256`, `schema_version`), and immediate deletion of each partition buffer after upload succeeds.
    *   Add `ObjectReader` interface (`ListObjects(ctx, bucket, prefix) ([]string, error)`, `GetObject(ctx, bucket, key) ([]byte, error)`) implemented on `HTTPObjectUploader`, plus `RestoreFlows(ctx, tenantID, date)` that verifies manifest SHA-256 and decoded JSONL row count and fails loudly on mismatch. *(Contingent on Question 2: return bounded `[]FlowRecord` stream vs. insert into a dedicated non-MV table.)*

#### 2. `storage/writer/flows_cold_archiver_test.go` (Create / Modify)

*   **Type / Scope**: Go unit + live Compose integration test
*   **Proposed Changes**:
    *   Deterministic unit tests: empty/invalid/path-traversal `TenantID` rejection; partial multi-partition flush retry yields zero duplicate objects; corrupted `.jsonl.zst` or mismatched row count fails restore; cross-tenant listing/restore returns only the requested tenant's rows.
    *   Live local Compose integration test (gated by Compose env var / build tag): upload, SigV4-authenticated list, download, verify SHA-256/row count, and confirm corrupt-object rejection against `chrislusf/seaweedfs:4.56` (`deploy/compose/compose.yml:84-91`).

#### 3. `storage/clickhouse/migrations/00005_flows_restored.sql` (Conditional — Create only if Question 2 selects table target)

*   **Type / Scope**: ClickHouse migration
*   **Proposed Changes**:
    *   If Question 2 chooses a dedicated ClickHouse sink over a bounded stream, create a non-MV `flows_restored` table with `restore_batch_id`, `tenant_id`, and no attached rollup MVs or 7-day TTL. Leave `00003_flows.sql` (`flows_raw`, `flows_1m`, `flows_5m`) unchanged.

#### 4. `scripts/bench-clickhouse-storage.ps1` (or `tests/load/clickhouse_bench.py`) (Create)

*   **Type / Scope**: Live Compose benchmark and reconciliation harness
*   **Proposed Changes**:
    *   Exercise ClickHouse `00001..00004` against live local Compose: measure insert/query size and codec compression (`T64` + `ZSTD(1)` vs `LZ4` on `flows_raw` at `00003_flows.sql:14-15`), verify `metrics_1m`/`5m`/`1h` and `flows_1m`/`5m` rollup reconciliation against raw rows, and verify `00004_otel_traces.sql` migration applies cleanly.

#### 5. `api/app/services/schema_compat.py` (Create) + startup hooks in `api/app/main.py`, `gateway/cmd/gateway/main.go`, `collectors/cmd/collectors/main.go` (Modify)

*   **Type / Scope**: Python API & Go startup checks
*   **Proposed Changes**:
    *   Check Postgres version `>= 27` (`00027_entity_relationships_provenance.sql`) and ClickHouse version `>= 4` (`00004_otel_traces.sql`) at startup.
    *   Fail closed with an error naming current version, minimum required version, and migration command.
    *   Remove arbitrary `MAX_PG_SCHEMA_VERSION = 35` ceiling. *(Contingent on Question 4: lower-bound-only + warn when ahead vs. explicit `COMPAT_MAX` bumped only on breaking migrations.)*

#### 6. `api/app/services/health_probe.py` (Modify)

*   **Type / Scope**: Python control-plane service
*   **Proposed Changes**:
    *   Wrap `probe_system_health` (`:20-87`) with an in-process short-TTL cache *(contingent on Question 5, e.g., `5s`)* so repeated polls do not open fresh Postgres, ClickHouse, and Valkey connections per request.
    *   Add bounded HTTP fetches against existing gateway (`gateway/cmd/gateway/listeners.go:130-169`) and collector (`collectors/cmd/collectors/main.go:644-660`) health endpoints to report queue/spool lag and drop counters inside `GET /api/v1/workspace-status` (`api/app/routers/overview.py:422-431`).

#### 7. `api/app/routers/admin.py` (Modify)

*   **Type / Scope**: Python FastAPI router (`[HUMAN REVIEW]` redaction path)
*   **Proposed Changes**:
    *   Add a hard recursion-depth cap to `_redact_value` (`:288-306`) and a hard byte-size cap to `POST /api/v1/admin/diagnostics/bundle` (`:1683-1725`), setting `truncated: true` when trimmed. *(Contingent on Question 5: e.g., `1 MiB` max bytes, depth `8`.)*

#### 8. `api/app/storage.py` & `api/app/routers/*` query-budget audit (Modify)

*   **Type / Scope**: Python storage layer & routers
*   **Proposed Changes**:
    *   Verify pagination, time-range, and cardinality caps on routine telemetry `GET` endpoints; emit freshness metadata alongside cached/local results and structured slow-query warnings.
    *   Document that `_QUERY_SLOTS = asyncio.Semaphore(8)` (`api/app/storage.py:326`) caps concurrency per worker process (`8 * workers * replicas` cluster-wide).

#### 9. Automated Security, Local-First & Failure Test Suites (Create)

*   **Type / Scope**: `api/tests/` (`pytest`) and Go tests (`go test`)
*   **Proposed Changes**:
    *   Local-first read audit proving zero synchronous vendor HTTP calls on routine `GET` routes.
    *   `[HUMAN REVIEW]` security negative tests: cross-tenant archive/restore isolation, path traversal in object keys, diagnostics bundle secret redaction and byte/depth truncation, SSRF guards, RBAC/immutable `audit_logs`, and `cel-go` `10,000` cost cap.
    *   Startup schema compatibility tests (`PG < 27`, `CH < 4`, ahead-of-version behavior).

#### 10. Documentation, Runbooks & Planning Refresh (Create / Modify)

*   **Type / Scope**: Markdown docs
*   **Proposed Changes**:
    *   `docs/implementation/phase-49/storage-benchmark-report.md` (Create): Live Compose results, `T64` codec correction, rollup reconciliation, and explicit deferred prod-scale section.
    *   `docs/implementation/phase-49/security-review.md` (Create): Automated security test summary with explicit note that human review remains deferred.
    *   `docs/runbooks/` (Create 9 files): source unreachable, auth expired, queue full, ClickHouse unavailable, disk full, replay stuck, schema mismatch, collector split-brain, stale sync.
    *   `docs/validation/real-server-validation-register.md` (Modify): Ensure all deferred production-scale and `[HUMAN REVIEW]` items remain explicitly tracked as open.
    *   `.planning/phases/56-storage-retention-query-security-ops/` (Modify, contingent on Question 6): Refresh `56-CONTEXT.md`, `56-RESEARCH.md` (fix `T64` codec, `overview.py:422-431`, existing Go probes), `56-VALIDATION.md` (reconcile plan count), and `56-01..05-PLAN.md` (baseline `576ba11`, `PG >= 27`, `CH >= 4`).

### Verification Plan

*   **Go tests (unit + live Compose integration):**
    *   `go test ./storage/writer/... ./gateway/... ./collectors/...`
    *   Live Compose run with `deploy/compose/compose.yml` up (`seaweedfs:4.56` + `clickhouse`): run tagged integration tests verifying SigV4 put/list/get/corrupt-rejection and ClickHouse `00001..00004` migrations + rollup reconciliation.
*   **Python API tests:**
    *   `api\.venv\Scripts\python.exe -m pytest api/tests/` (covering local-first read audit, schema compat, health probe caching, diagnostics bundle bounds/redaction, and security negative tests).
*   **Static analysis & repo checks:**
    *   `go vet ./...`, `ruff check`, and `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` where applicable.
*   **Explicitly deferred (must NOT be claimed passed):**
    *   Production-scale 10k-host / 500k metrics/sec benchmarks, `go test -race` if run only on Windows without CGO/race environment, multi-node HA failover, and human security/architecture sign-off.

--------------------------------------------------------------------------------

*Drafted with EGM*
