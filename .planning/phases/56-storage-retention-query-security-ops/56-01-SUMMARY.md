---
phase: 56-storage-retention-query-security-ops
plan: 01
subsystem: storage
tags: [clickhouse, seaweedfs, zstd, benchmark, cold-archive, rollup]
status: complete
requires: []
provides:
  - Repeatable ClickHouse codec/insert/rollup benchmark harness (tests/load/ch_benchmark.go)
  - Deterministic offline rollup reconciliation tests (tests/load/ch_benchmark_test.go)
  - Apache-2.0 SeaweedFS ObjectReader (ListObjects, GetObject) and tenant-scoped RestoreFlows (storage/writer/flows_cold_archiver.go)
  - Storage benchmark and SeaweedFS Apache-2.0 compliance report (docs/implementation/phase-49/storage-benchmark-report.md)
affects:
  - storage/writer
  - tests/load
  - docs/implementation/phase-49
tech-stack:
  added: []
  patterns:
    - Bounded S3 HTTP ListObjectsV2 pagination with stdlib encoding/xml
    - Defense-in-depth tenant filtering on cold-archive JSONL zstd restore
    - Offline SIMULATED proxy vs opt-in LIVE_COMPOSE ClickHouse benchmark split
key-files:
  created:
    - tests/load/ch_benchmark.go
    - tests/load/ch_benchmark_test.go
    - storage/writer/flows_cold_archiver_test.go
    - docs/implementation/phase-49/storage-benchmark-report.md
  modified:
    - storage/writer/flows_cold_archiver.go
decisions:
  - No git commit executed (D-56-04).
  - Existing ClickHouse/Postgres migration SQL files untouched (D-56-04).
  - Zero new Go module dependencies added; reused stdlib encoding/xml, net/url, compress/flate, and existing clickhouse-go/v2 + klauspost/compress/zstd.
metrics:
  tasks: 3
  commits: 0
  completed: "2026-12-23"
---

# Phase 56 Plan 01: Storage Benchmark & Cold-Archive Restore Summary

Built the repeatable ClickHouse codec/insert/rollup benchmark harness (`tests/load/ch_benchmark.go`, `tests/load/ch_benchmark_test.go`), extended `storage/writer/flows_cold_archiver.go` with Apache-2.0 SeaweedFS S3 `ObjectReader` (`ListObjects`, `GetObject`) and tenant-isolated `RestoreFlows`, and authored `docs/implementation/phase-49/storage-benchmark-report.md`.

## Tasks Completed

1. **Task 1 — ClickHouse benchmark & rollup reconciliation harness**
   - Created [ch_benchmark.go](file:///c:/Users/abhim/code_playground/Zenvora/tests/load/ch_benchmark.go) defining `CodecComparisonConfig`, `BenchmarkReport`, `RollupTotals`, `RollupReconciliationResult`, `EvaluateSyntheticCompressionRatio`, `ReconcileRollupTotals`, and `RunClickHouseBenchmark`.
   - Created [ch_benchmark_test.go](file:///c:/Users/abhim/code_playground/Zenvora/tests/load/ch_benchmark_test.go) with `TestRollupReconciliationMath` (always runs) and `TestClickHouseBenchmark` (cleanly skipped under `-short` or when `ZENVORA_CH_DSN` is unset).
2. **Task 2 — Apache-2.0 SeaweedFS `ObjectReader` and `RestoreFlows`**
   - Updated [flows_cold_archiver.go](file:///c:/Users/abhim/code_playground/Zenvora/storage/writer/flows_cold_archiver.go) preserving existing `ObjectUploader`, `(*HTTPObjectUploader).PutObject`, `ArchiveFlows`, `Flush`, and `NewFlowsColdArchiver` signatures.
   - Added `ObjectReader` (`ListObjects`, `GetObject`), implemented both on `*HTTPObjectUploader` (`?list-type=2&prefix=...` XML parsing via stdlib `encoding/xml`, bounded to `1000` pages, `64 MiB` read cap via `io.LimitReader`, URL-escaped segments, `..` traversal rejection, `30s` default timeout), and added `(*FlowsColdArchiver).RestoreFlows` (strict `tenantID` validation, inclusive UTC day range, `zstd.NewReader` with `256 MiB` decompressed cap, defense-in-depth `r.TenantID == tenantID` filter, optional `FlowBatchInserter` insert).
   - Created [flows_cold_archiver_test.go](file:///c:/Users/abhim/code_playground/Zenvora/storage/writer/flows_cold_archiver_test.go) verifying `PutObject` -> `ListObjects` -> `GetObject` -> `RestoreFlows` round-trip, poisoned cross-tenant record filtering, and input validation rejections.
3. **Task 3 — Storage benchmark & Apache-2.0 compliance report**
   - Created [storage-benchmark-report.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/implementation/phase-49/storage-benchmark-report.md) inventorying all four ClickHouse migrations (`00001..00004`, including `flows_raw` `CODEC(T64, ZSTD(1))` for `bytes`/`packets`, `7 DAY` TTL, `mv_flows_raw_to_1m`/`5m`, and `00004_otel_traces.sql`), reproducible commands, and `chrislusf/seaweedfs:4.56 -s3` Apache-2.0 compliance (`deploy/compose/compose.yml:83-91`).

## Verification Results

### Executed (`UNIT` / `-short`)

- `Push-Location tests; go test -short -count=1 ./load/... -v; Pop-Location` — **PASS** (`0.414s`; `TestClickHouseBenchmark` cleanly `SKIP`ped in `-short` mode).
- `Push-Location storage; go test -count=1 ./writer/... -v; Pop-Location` — **PASS** (`0.296s`; includes `TestFlowsColdArchiverRoundTripAndTenantIsolation` and `TestFlowsColdArchiverValidationErrors`).
- `Test-Path "docs\implementation\phase-49\storage-benchmark-report.md"` + `Select-String -Pattern "RestoreFlows|ZSTD\(1\)|Apache-2\.0"` — **PASS** (`True`, `Matches=15`).

### Deferred (`LIVE_COMPOSE` / Production Scale)

- `TestClickHouseBenchmark` against a live Compose ClickHouse instance (`ZENVORA_CH_DSN`) was **not run** (no live Compose stack / DSN supplied in this session).
- Production-scale compression ratios, merge pressure (`system.parts`), async vs batched insert throughput, and live SeaweedFS S3 round-trips remain deferred to real-server validation.

## Deviations from Plan

- **None requiring architectural change.** Per orchestrator instructions, `docs/implementation/phase-49/storage-benchmark-report.md` also documents `00004_otel_traces.sql` and accurately records `flows_raw` `bytes`/`packets` as `CODEC(T64, ZSTD(1))` (not Gorilla).
- No `git commit` was executed per D-56-04.

## Self-Check: PASSED

- All 5 target files exist on disk (`tests/load/ch_benchmark.go`, `tests/load/ch_benchmark_test.go`, `storage/writer/flows_cold_archiver.go`, `storage/writer/flows_cold_archiver_test.go`, `docs/implementation/phase-49/storage-benchmark-report.md`).
- No migration SQL files under `storage/clickhouse/migrations/` or Postgres migrations were modified.
- Zero new Go module dependencies added (`storage/go.mod` and `tests/go.mod` untouched).
