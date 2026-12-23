---
phase: 57-tco-benchmarks-verification-release-gate
plan: 01
subsystem: infra, benchmarks, tooling
tags: [compose, powershell, clickhouse, load-harness, phase-57, tco]
requires:
  - e4cd2d8 (Phase 56 baseline)
provides:
  - Aligned Compose lite/standard profiles and opt-in compose.bench.yml (7,424 MiB)
  - Hardened scripts/check-agent-footprint.ps1 (-SkipBuild, -JsonOut)
  - New scripts/collect-bench-env.ps1 (LOCAL_WINDOWS_PODMAN pre-flight metadata)
  - Extended tests/load/main.go (ScaleReport, StageSnapshot post-drain, -env-json, -step-fraction, -ch-bench*)
  - Extended tests/load/ch_benchmark.go (snake_case json tags + evidence_label)
affects:
  - 57-02-PLAN.md (Wave 2 load/storage/WAN benchmarks)
  - 57-04-PLAN.md (TCO calculator consuming JSON schemas)
  - 57-05-PLAN.md (E2E matrix and release gate)
key-files:
  created:
    - deploy/compose/compose.bench.yml
    - scripts/collect-bench-env.ps1
  modified:
    - README.md
    - AGENTS.md
    - docs/implementation/phase-49/upgrade-and-rollback-guide.md
    - deploy/compose/compose.yml
    - scripts/check-agent-footprint.ps1
    - tests/load/main.go
    - tests/load/ch_benchmark.go
    - tests/load/load_test.go
decisions:
  - Left changes uncommitted in the working tree per orchestrator instruction (no git commit run; baseline HEAD remains e4cd2d8).
  - Stripped UTF-8 BOM in loadBenchEnv because Windows PowerShell 5.1 Set-Content -Encoding UTF8 emits a leading BOM.
  - Used .ToArray() on generic List[T] inside [ordered]@{} in collect-bench-env.ps1 to avoid Windows PowerShell 5.1 PSToObjectArrayBinder ArgumentException.
metrics:
  tasks: 3
  files_modified: 8
  files_created: 2
  commits: 0
status: complete
---

# Phase 57 Plan 01: Contracts, Compose Parity, Pre-Flight Tooling & Load Harness Summary

Aligned repository contract docs and Compose `lite`/`standard` profiles with opt-in `compose.bench.yml`, hardened `scripts/check-agent-footprint.ps1`, added `scripts/collect-bench-env.ps1`, and extended `tests/load/` (`main.go`, `ch_benchmark.go`, `load_test.go`) with typed snake_case JSON outputs, post-drain leak detection, and the 3-outcome benchmark classifier.

**Baseline HEAD:** `e4cd2d8` (`feat(phase-56): implement storage recovery, bounded reads, schema compat, and ops diagnostics [HUMAN REVIEW]`)  
**Commit status:** Changes intentionally left uncommitted in working tree per orchestrator instructions. Unrelated pre-existing dirty files were left untouched.

## Files Modified / Created

### Task 1: Contract Docs, ClickHouse Rollback Tables & Compose Profile Parity
- [README.md](file:///c:/Users/abhim/code_playground/Zenvora/README.md) (`+1/-1`, line 44): Removed stale `netflow` JSON written to protobuf `sitebuf` warning.
- [AGENTS.md](file:///c:/Users/abhim/code_playground/Zenvora/AGENTS.md) (`+1/-1`, line 29): Updated local dev stack command to `--profile standard up -d` and noted `--profile lite` excludes Kafka and SeaweedFS.
- [docs/implementation/phase-49/upgrade-and-rollback-guide.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/implementation/phase-49/upgrade-and-rollback-guide.md) (`+4/-4`, lines 42-46): Replaced nonexistent `metrics_raw`, `logs_raw`, `events_raw`, `traces_raw` with verified ClickHouse migration table names (`metrics_samples`, `logs`, `events`, `otel_traces`), keeping valid `flows_raw` on line 45. Verified against `storage/clickhouse/migrations/00001_init_telemetry.sql:17`, `00002_logs_events.sql:3,18`, `00003_flows.sql:3`, and `00004_otel_traces.sql:3`.
- [deploy/compose/compose.yml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/compose/compose.yml) (`+2/-0`, lines 83-87): Added `profiles: [standard]` to `seaweedfs` matching `kafka` (`:4-5`) and `deploy/helm/zenvora/values-lite.yaml:7-8`, preserving stock `mem_limit` values (`2,304 MiB` total).
- [deploy/compose/compose.bench.yml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/compose/compose.bench.yml) (created): Opt-in benchmark memory override (`kafka: 1536m` with `KAFKA_HEAP_OPTS: "-Xmx1024m -Xms512m"` = 66.7%, `clickhouse: 4096m`, `postgres: 1024m`, `valkey: 256m`, `seaweedfs: 512m`; total `7,424 MiB` standard / `5,376 MiB` lite).

### Task 2: Pre-Flight PowerShell Tooling
- [scripts/check-agent-footprint.ps1](file:///c:/Users/abhim/code_playground/Zenvora/scripts/check-agent-footprint.ps1) (`+69` lines): Added optional `-SkipBuild` (fails fast with exit 1 if binary missing) and `-JsonOut <path>` (auto-creates parent dir; emits secret-free JSON with `timestamp`, `git_head`, `binary_path`, `binary_sha256`, `binary_mtime_utc`, `measured_process`, `binary_bytes`, `working_set_bytes`, `private_bytes`, `max_binary_bytes`, `max_rss_bytes`, `pass`). Preserves console output and exit codes when `-JsonOut` is omitted.
- [scripts/collect-bench-env.ps1](file:///c:/Users/abhim/code_playground/Zenvora/scripts/collect-bench-env.ps1) (created): Captures `LOCAL_WINDOWS_PODMAN` metadata, host CPU/RAM, `.wslconfig` / 50% default WSL2 RAM limit, merged Compose `total_mem_limit_mb`, `wsl2_ram_headroom_ok` (`<= 0.85 * wsl2_mem_limit_mb`), array+NDJSON `podman stats --no-stream --format json` parsing, and graceful missing-tool warnings.

### Task 3: Extended `tests/load/` Harness
- [tests/load/ch_benchmark.go](file:///c:/Users/abhim/code_playground/Zenvora/tests/load/ch_benchmark.go) (`+27/-12` lines): Added snake_case `json` tags on all `BenchmarkReport` fields, `EvidenceLabel` field, and `EvidenceLabelForBenchmarkMode` mapping (`SIMULATED` -> `SIMULATED`, `LIVE_COMPOSE` -> `LOCAL_INTEGRATION_TESTED`).
- [tests/load/main.go](file:///c:/Users/abhim/code_playground/Zenvora/tests/load/main.go) (`+248/-36` lines):
  - Added `BenchEnv` & `BenchContainer` structs and `loadBenchEnv` (with UTF-8 BOM stripping).
  - Extended `StageSnapshot` with `phase`, `step_fraction`, `baseline_rss_mb`, `post_drain_rss_mb`, `post_drain_queue_depth`, `drain_duration_ms`.
  - Extended `ScaleReport` with `evidence_label` (`LOAD_TESTED`), `outcome` (`PASS` | `FAIL_ZENVORA` | `INCONCLUSIVE_HOST_LIMIT`), `step_fraction`, `environment`, `cpu_ms_per_1k_samples`, `rss_mb_per_10k_series`.
  - Added `ComputeCPUMsPer1kSamples`, `ComputeRSSMBPer10kSeries`, `DetectPostDrainLeak` (>5% monotonic growth across `25% -> 50%`), `ClassifyOutcome`, and `writeBenchmarkReport`.
  - Added CLI flags `-env-json`, `-step-fraction`, `-ch-bench`, `-ch-bench-json`, `-ch-bench-mode`, `-ch-bench-rows`, `-ch-bench-batch-size`, `-ch-bench-codec`, `-ch-bench-async-insert` (reusing existing `-report-path`, `-series-target`, `-churn-interval`).
- [tests/load/load_test.go](file:///c:/Users/abhim/code_playground/Zenvora/tests/load/load_test.go) (`+157/-0` lines): Added `TestPhase57UnitRatios`, `TestPhase57OutcomeMatrixAndPostDrainLeak`, `TestPhase57JSONTagsAndEvidenceLabels`, and `TestLoadBenchEnvStripsUTF8BOM`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed Windows PowerShell 5.1 `PSToObjectArrayBinder` crash in `collect-bench-env.ps1`**
- **Found during:** Task 2 verification
- **Issue:** `@($List)` on `System.Collections.Generic.List[T]` inside `[ordered]@{}` threw `System.ArgumentException: Argument types do not match`.
- **Fix:** Replaced `@($NormalizedComposeFiles)`, `@($Containers)`, `@($Warnings)` with `.ToArray()`.

**2. [Rule 1 - Bug] Fixed 1000x unit conversion error in `Convert-SizeToMB` in `collect-bench-env.ps1`**
- **Found during:** Task 2 live smoke check against `podman stats --no-stream --format json`
- **Issue:** `"MB"` multiplied by `1000.0` instead of `1000000.0` (and `"GB"`/`"TB"`/`"KB"` were off by 1000x), causing `mem_limit_mb` to report `1.02` instead of `1024.25`.
- **Fix:** Corrected SI decimal multipliers (`KB`: `1000`, `MB`: `1000000`, `GB`: `1000000000`, `TB`: `1000000000000`) divided by `1048576.0` MiB.

**3. [Rule 2 - Missing Critical Functionality] UTF-8 BOM stripping in `tests/load/main.go:loadBenchEnv`**
- **Found during:** Task 3 implementation
- **Issue:** Windows PowerShell 5.1 `Set-Content -Encoding UTF8` emits a leading UTF-8 BOM (`0xEF 0xBB 0xBF`), which causes Go `json.Unmarshal` to fail.
- **Fix:** Added `bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})` in `loadBenchEnv` and covered it with `TestLoadBenchEnvStripsUTF8BOM`.

## Verification Results

### 1. Compose Profile Parity & Stale ClickHouse Table Check (Task 1)
```text
LITE EXIT=0 SERVICES=clickhouse,postgres,valkey
STD EXIT=0 SERVICES=clickhouse,kafka,postgres,seaweedfs,valkey
STALE_COUNT=0
```

### 2. PowerShell Syntax (`PSParser`) & `collect-bench-env.ps1` Smoke Run (Task 2)
```text
PSPARSER OK: scripts\check-agent-footprint.ps1
PSPARSER OK: scripts\collect-bench-env.ps1
[bench-env] Wrote environment metadata to ai-workspace\scratch\bench-env-check.json (total_mem_limit_mb=7424, wsl2_mem_limit_mb=16047, headroom_ok=True)
```
Sample container output after unit fix:
- `compose-valkey-1`: `mem_limit_mb=127.98`, `mem_usage_mb=7.51`
- `compose-postgres-1`: `mem_limit_mb=384.04`, `mem_usage_mb=62.83`
- `compose-clickhouse-1`: `mem_limit_mb=1024.25`, `mem_usage_mb=677.3`
- `compose-seaweedfs-1`: `mem_limit_mb=255.97`, `mem_usage_mb=191.31`
- `compose-kafka-1`: `mem_limit_mb=512.03`, `mem_usage_mb=392.82`

### 3. Go Unit Tests, `go vet`, and Simulated `-ch-bench` Smoke Run (Task 3)
```text
go -C tests test -v -count=1 ./load
=== RUN   TestRollupReconciliationMath
--- PASS: TestRollupReconciliationMath (0.01s)
=== RUN   TestClickHouseBenchmark
    ch_benchmark_test.go:121: skipping live ClickHouse benchmark: ZENVORA_CH_DSN is not set
--- SKIP: TestClickHouseBenchmark (0.00s)
=== RUN   TestBuildHostIdentities
--- PASS: TestBuildHostIdentities (0.00s)
=== RUN   TestBuildMetricBatchEnvelope
--- PASS: TestBuildMetricBatchEnvelope (0.00s)
=== RUN   TestComputeMetricsRate
--- PASS: TestComputeMetricsRate (0.00s)
=== RUN   TestComputeLatencyPercentiles
--- PASS: TestComputeLatencyPercentiles (0.00s)
=== RUN   TestComputeDropRate
--- PASS: TestComputeDropRate (0.00s)
=== RUN   TestCheckSoakSLO
--- PASS: TestCheckSoakSLO (0.00s)
=== RUN   TestSeriesChurnGeneration
--- PASS: TestSeriesChurnGeneration (0.00s)
=== RUN   TestParsePrometheusCounters
--- PASS: TestParsePrometheusCounters (0.00s)
=== RUN   TestCheckIngestToQueryLagAndQuerySLO
--- PASS: TestCheckIngestToQueryLagAndQuerySLO (0.00s)
=== RUN   TestPromQLRunnerAgainstMockServer
--- PASS: TestPromQLRunnerAgainstMockServer (0.20s)
=== RUN   TestVerifySoakCounts
--- PASS: TestVerifySoakCounts (0.00s)
=== RUN   TestPhase57UnitRatios
--- PASS: TestPhase57UnitRatios (0.00s)
=== RUN   TestPhase57OutcomeMatrixAndPostDrainLeak
--- PASS: TestPhase57OutcomeMatrixAndPostDrainLeak (0.00s)
=== RUN   TestPhase57JSONTagsAndEvidenceLabels
--- PASS: TestPhase57JSONTagsAndEvidenceLabels (0.00s)
=== RUN   TestLoadBenchEnvStripsUTF8BOM
--- PASS: TestLoadBenchEnvStripsUTF8BOM (0.02s)
PASS
ok  	github.com/abhimanyu840/Zenvora/tests/load	0.441s
TEST_EXIT=0
VET_EXIT=0
2026/12/24 03:28:25 CH-BENCH PASS: mode=SIMULATED evidence=SIMULATED codec=ZSTD(1) rows=1000 ratio=1.97x insert_rps=628299 p95=0.00ms
SIM_EXIT=0
```

## Notes / Skipped Checks
- `TestClickHouseBenchmark` was skipped because `ZENVORA_CH_DSN` is not set (expected for unit tests; live ClickHouse benchmarks run in Wave 2 / Plan 02).
- `check-agent-footprint.ps1 -SkipBuild` was verified by `PSParser` only; live execution of `agent-core.exe` was not run in Plan 01 (scheduled in Wave 2).

## Self-Check: PASSED
- All 10 files listed in `57-01-PLAN.md` exist and were modified/created strictly within scope.
- `podman compose` profile checks, `PSParser`, `collect-bench-env.ps1` smoke test, `go -C tests test -v -count=1 ./load`, `go -C tests vet ./load`, and simulated `-ch-bench` smoke test all passed with exit code 0.
- Unrelated pre-existing dirty files were untouched; no `git commit` was executed.
