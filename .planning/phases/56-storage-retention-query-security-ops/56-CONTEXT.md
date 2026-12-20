# Phase 56: ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations - Context

**Gathered:** 2026-12-18  
**Status:** Ready for planning  
**Baseline Commit:** `ad2a0f7`

<domain>
## Phase Boundary

Deliver Workstreams F and G (`49-22`..`49-27`) from [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md):
- Benchmark ClickHouse `00001_init_telemetry.sql`, `00002_logs_events.sql`, and `00003_flows.sql` (`ZSTD(1)` vs `LZ4` on hot paths, `Gorilla`/`Delta`, async/batched inserts, merge pressure, aggregation precision) (`49-22`).
- Verify `metrics_1m`/`5m`/`1h` and `flows_1m`/`5m` rollup reconciliation, confirm SeaweedFS Apache-2.0 non-paid S3/Filer tiering compliance, and add cold-archive listing + `zstd` JSONL restore/read workflow (`ObjectReader` / `RestoreFlows`) to `storage/writer/flows_cold_archiver.go` (`49-23` -> `docs/implementation/phase-49/storage-benchmark-report.md`).
- Add automated local-first read audit proving zero synchronous vendor HTTP calls on routine GET routes in `api/app/routers/`, enforce pagination/time-range/cardinality query budgets, surface freshness metadata alongside cached/local results, and emit slow-query diagnostics (`49-24`).
- `[HUMAN REVIEW]` Implement automated trust-boundary security test suite (cross-tenant access, forged `source_instance_id`, replay/merge RBAC & immutable `audit_logs`, `secret_ref` log/error redaction, SSRF guards, `cel-go` `10,000` cost cap) and close Phase 48 `threat-and-failure-review.md` items (`49-25` -> `docs/implementation/phase-49/security-review.md`).
- Standardize `/healthz` vs `/readyz` (healthy/degraded/failed without self-monitoring recursion), wire queue/spool lag & drop counters into `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and bounded redacted `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:1683`), and author + simulation-test all 9 operational failure runbooks (`49-26`).
- Implement startup schema/version compatibility checks across gateway, collectors, API, and migrations; document and test staged rollout, DB backup prerequisites, and `lite` <-> `standard` <-> `distributed` upgrade/rollback constraints (`49-27`).

</domain>

<decisions>
## Implementation Decisions

- **D-56-01 (Reuse Existing Health & Diagnostics Endpoints):** Wire standardized dependency health, queue/spool lag, and drop counters into `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and bounded redacted support bundles into `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:289,1683`) instead of creating parallel diagnostics endpoints.
- **D-56-02 (No Paid Object-Store Feature Dependency):** SeaweedFS cold tiering (`storage/writer/flows_cold_archiver.go:34-60`) must use only non-paid Apache-2.0 S3/Filer HTTP APIs; `ObjectReader` / `RestoreFlows` must support listing and restoring `dt=YYYY-MM-DD/*.jsonl.zst` objects without Enterprise-only tiering.
- **D-56-03 (`[HUMAN REVIEW]` Security Gate):** Any changes touching `rbac.py`, `auth.py`, `audit.py`, `ssrf.go`, `secrets.py`, or RLS policies require explicit `[HUMAN REVIEW]` tagging and automated negative tests.
- **D-56-04 (Preserve All Existing Comments/APIs & No Auto-Commit):** Keep existing ClickHouse/Postgres schemas backwards-compatible and do not run `git commit`.

### Agent Discretion
- Exact location of the ClickHouse benchmark runner script (`scripts/` or `tests/load/`) and operational failure runbooks (`docs/runbooks/` or `docs/implementation/phase-49/`).

</decisions>

<canonical_refs>
## Canonical References

- `AGENTS.md` — Multi-tenancy, bounded resources, security human-review gates.
- `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` — Work packages `49-22`..`49-27`.
- `storage/clickhouse/migrations/00001_init_telemetry.sql`, `00002_logs_events.sql`, `00003_flows.sql` — ClickHouse tables, codecs, TTLs, MVs.
- `storage/writer/flows_cold_archiver.go` — Existing SeaweedFS zstd JSONL archiver.
- `api/app/routers/overview.py:419` & `api/app/routers/admin.py:1683` — Existing status & diagnostics bundle endpoints.
- `docs/architecture/phase-48/threat-and-failure-review.md` — Phase 48 security findings to close.

</canonical_refs>

<code_context>
## Existing Code Insights

- `storage/writer/flows_cold_archiver.go:14` already imports `github.com/klauspost/compress/zstd` and `HTTPObjectUploader` (`:29-60`), making `GetObject` / `ListObjects` / `RestoreFlows` natural extensions.
- `api/app/routers/admin.py:289` already has a `[HUMAN REVIEW]` PII/secret redaction helper for diagnostics bundles.

</code_context>

<specifics>
## Specific Ideas

- Cover all 9 failure runbooks named in `49-26`: source unreachable, auth expired, queue full, ClickHouse unavailable, disk full, replay stuck, schema mismatch, collector split-brain, and stale sync.

</specifics>

<deferred>
## Deferred Ideas

- Reproducible TCO benchmark harness, 5-competitor TCO comparison, 17-scenario E2E failure matrix, and Phase 49 release-readiness completion report → **Phase 57**.

</deferred>
