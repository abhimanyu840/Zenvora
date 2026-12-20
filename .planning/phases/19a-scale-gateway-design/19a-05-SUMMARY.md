---
phase: 19a-scale-gateway-design
plan: "05"
status: complete
files_modified:
  - tests/load/main.go
  - tests/load/load_test.go
  - scripts/run-scale-benchmark.sh
  - scripts/run-scale-benchmark.ps1
  - docs/sizing.md
commits: []
verification:
  - "Push-Location tests\\load; go test -count=1 -v .; Pop-Location -> PASS (11/11 tests, 0.390s)"
  - "Push-Location tests\\load; go test -count=1 ./...; go vet ./...; go build ./... -> PASS (test=0, vet=0, build=0; emitted load.exe removed)"
  - "C:\\Program Files\\Git\\bin\\bash.exe -n scripts/run-scale-benchmark.sh -> PASS (exit 0)"
  - "PowerShell 5.1 Parser::ParseFile scripts/run-scale-benchmark.ps1 -> PASS (0 errors)"
  - "docs/sizing.md token verification -> PASS (8/8 required tokens present)"
  - "powershell -ExecutionPolicy Bypass -File scripts\\run-scale-benchmark.ps1 -Profile smoke -> SKIPPED (gateway unreachable at 127.0.0.1:9443, local Compose stack not running)"
deviations:
  - "Removed pre-existing final-scrape cancelled-context bug caught during Task 1 review: runStageProfiler now runs its final post-cancel scrape with a fresh 5s context.WithTimeout(context.Background(), 5*time.Second) instead of the cancelled ctx."
  - "ai-workspace/scale-reports/ is not yet listed in .gitignore; left .gitignore untouched (outside plan files_modified) and flagged as a follow-up."
human_review_items: []
---

# Phase 19a Plan 05: Scale Harness & Sizing Guide Summary

Built the repeatable Linux scale/soak benchmark harness (`tests/load/` + `scripts/run-scale-benchmark.{sh,ps1}`) and the 3-tier `docs/sizing.md` guide (`SCALE-10..17`) with zero new Go dependencies and honest `ESTIMATED`/`PENDING_RUN` status markers.

## What Was Built

### Task 1: `tests/load/main.go` & `tests/load/load_test.go` (TDD)
- **TDD RED first:** Added 5 unit tests (`TestSeriesChurnGeneration`, `TestParsePrometheusCounters`, `TestCheckIngestToQueryLagAndQuerySLO`, `TestPromQLRunnerAgainstMockServer`, `TestVerifySoakCounts`) and confirmed compilation failure before implementing helpers.
- **1M+ series churn generation:** Added `BuildChurnMetricBatchEnvelope(tenantID, hostID, sampleCount, seriesCursor, seriesTarget, ts)` plus `churnConfig` (`--series-target`, `--churn-interval`) rotating `(metric_name, pod_id, rev)` deterministically without unbounded generator memory. Emits a warning (and report flag) when `--series-target > 100_000`, citing `storage/writer/writer.go:17` `maxSeenSeriesEntries = 100_000`.
- **Stage-by-stage bottleneck profiler:** Added `--profile-stages`, `--gateway-metrics-url`, `--writer-metrics-url`, `--report-path`, `ParsePrometheusCounters` (Prometheus `0.0.4` text format), `queryClickHouseStageStats` (`system.parts` active count + `metrics_samples` ingest-to-query lag), `CheckIngestToQueryLag(lag, maxLag)` (`<= 5s` gate), and secret-free JSON report output (`ScaleReport` with `sanitizeURLForLog`).
- **Concurrent PromQL runner:** Added `--query-concurrency`, `--api-url`, `--api-token` (falling back to `ZENVORA_API_TOKEN` env; never logged or serialized), `--promql-p95-max` (default `1s`), `--tenant-id`, `CheckQuerySLO(p95, maxP95)` (strict `< maxP95`), and `runPromQLBench` hitting `/api/v1/query` and `/api/v1/query_range` with a separate `latencyReservoir`.
- **Post-soak `sent == stored` verification:** Updated `runSoak` to return `(uint64, error)` and added `verifySoakCounts` (delegating to `CheckScaleSLO`). When `--verify-clickhouse` is enabled in soak mode, `main()` polls ClickHouse until `chDelta >= soakAccepted` or `--settle-timeout` expires, validates `sent == stored`, and enforces `CheckIngestToQueryLag`.
- **Zero new Go dependencies:** Confirmed `git diff tests/go.mod` contains only the pre-existing `HummingBird -> Zenvora` module rename.

### Task 2: `scripts/run-scale-benchmark.sh` & `scripts/run-scale-benchmark.ps1`
- **`scripts/run-scale-benchmark.sh`:** `bash` (`set -euo pipefail`) harness supporting `--profile smoke|1h-500k|24h-soak|churn-1m`, host snapshot (`uname -a`, CPU count, RAM, periodic `ps`/cgroup RSS snapshots for `1h-500k`/`24h-soak`), explicit non-certification warning on non-Linux or `< 16 CPUs / 32 GiB RAM` hosts, secret-free `ZENVORA_API_TOKEN` env pass-through, and timestamped JSON + Markdown reports under `ai-workspace/scale-reports/`.
- **`scripts/run-scale-benchmark.ps1`:** PowerShell 5.1 script accepting `-Profile smoke` only (refusing `1h-500k`, `24h-soak`, and `churn-1m` as `PENDING_RUN` with pointer to `scripts/run-scale-benchmark.sh`). Checks gateway TCP reachability and dev CA cert presence; exits cleanly with explicit `SKIPPED` report when the Compose stack is stopped.

### Task 3: `docs/sizing.md` & Local Smoke Check
- Structured 3 sizing tiers (**Small/Lite**, **Medium**, **Target Enterprise**) referencing actual Helm chart defaults from `deploy/helm/zenvora/values.yaml` and `values-lite.yaml`.
- Added explicit SLO pass/fail table (`sent == stored`, `p99` ingest-to-query lag `<= 5s`, concurrent PromQL `p95 < 1s`, 24h RSS/lag drift stability, 1M+ churn stability).
- Recorded only verified repository metrics (Phase 3 `91,737.41 metrics/sec` across 1,000 hosts from `.planning/STATE.md:96`, plus Phase 19a local smoke `SKIPPED`). Marked every unmeasured target-hardware cell `ESTIMATED` or `PENDING_RUN` with zero fabricated numbers.
- Documented the `storage/writer/writer.go:17` `maxSeenSeriesEntries = 100_000` thrash boundary and exact Linux benchmark commands.

## Verification Outputs

1. **`tests/load` TDD RED -> GREEN + vet + build:**
   - RED: `FAIL github.com/abhimanyu840/Zenvora/tests/load [build failed]` (undefined new helpers).
   - GREEN: `PASS ok github.com/abhimanyu840/Zenvora/tests/load 0.390s` (`11/11` tests).
   - `go test -count=1 ./...` -> `ok github.com/abhimanyu840/Zenvora/tests/load 0.393s` (`test=0 vet=0 build=0`; removed emitted `tests/load/load.exe`).
2. **Script syntax checks:**
   - `& "C:\Program Files\Git\bin\bash.exe" -n scripts/run-scale-benchmark.sh` -> exit `0`.
   - `[System.Management.Automation.Language.Parser]::ParseFile("...\scripts\run-scale-benchmark.ps1")` -> `0` parse errors.
3. **Windows smoke benchmark check:**
   - `powershell -ExecutionPolicy Bypass -File scripts\run-scale-benchmark.ps1 -Profile smoke` -> exit `0`:
     `SKIPPED: gateway unreachable at 127.0.0.1:9443 (local Compose stack not running)`
     `Note: Full 500k metrics/sec 1h and 24h soak remain PENDING_RUN on dedicated Linux benchmark hardware (scripts/run-scale-benchmark.sh).`
4. **`docs/sizing.md` required tokens:**
   - `docs/sizing.md verified (8/8 tokens present)`.

## Deviations from Plan

1. **[Rule 1 - Bug] Final stage-profiler scrape context:** Caught that `runStageProfiler`'s shutdown closure called `record()` with the already-cancelled `ctx` after `profCancel()`. Updated `record(scrapeCtx)` so the final post-cancel snapshot uses a fresh `context.WithTimeout(context.Background(), 5*time.Second)`.
2. **Follow-up note (out of scope):** `.gitignore` ignores `ai-workspace/scratch/` and `ai-workspace/e2e-seed/` but does not yet list `ai-workspace/scale-reports/`. Did not edit `.gitignore` since it is outside `19a-05-PLAN.md` `files_modified`.

## Target-Hardware Gates Remaining `PENDING_RUN`

- `bash scripts/run-scale-benchmark.sh --profile 1h-500k`
- `bash scripts/run-scale-benchmark.sh --profile 24h-soak`
- `bash scripts/run-scale-benchmark.sh --profile churn-1m`

## Self-Check: PASSED

- All 5 target files exist on disk (`tests/load/main.go`, `tests/load/load_test.go`, `scripts/run-scale-benchmark.sh`, `scripts/run-scale-benchmark.ps1`, `docs/sizing.md`).
- Zero commits created (`commits: []`) per hold-commit instruction.
- `STATE.md` and `ROADMAP.md` untouched.
