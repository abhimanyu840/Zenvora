---
phase: 19a-scale-gateway-design
plan: "05"
type: execute
wave: 3
depends_on:
  - "19a-02"
files_modified:
  - tests/load/main.go
  - tests/load/load_test.go
  - scripts/run-scale-benchmark.sh
  - scripts/run-scale-benchmark.ps1
  - docs/sizing.md
autonomous: true
requirements:
  - SCALE-10
  - SCALE-11
  - SCALE-12
  - SCALE-13
  - SCALE-14
  - SCALE-15
  - SCALE-16
  - SCALE-17

estimate:
  tokens: 58000
  raw_tokens: 42000
  tasks: 3
  confidence: med

must_haves:
  truths:
    - "tests/load/main.go supports 1M+ active series churn generation (--series-target, --churn-interval), stage-by-stage bottleneck profiling (--profile-stages scraping gateway :8081, writer :8083, ClickHouse system.parts & ingest-to-query lag <= 5s), post-soak ClickHouse sent == stored verification when *verifyCH is true, and concurrent PromQL p95 < 1s query runner (--query-concurrency, --api-url, --api-token, --promql-p95-max)"
    - "scripts/run-scale-benchmark.sh supports smoke, 1h-500k, 24h-soak, and churn-1m profiles writing timestamped reports under ai-workspace/scale-reports/ and passes bash -n; scripts/run-scale-benchmark.ps1 supports smoke only and explicitly states full 500k/s 1h and 24h soak require dedicated Linux benchmark hardware"
    - "docs/sizing.md covers 3 tiers (Small/Lite <= 250 hosts, Medium 2,500 hosts ~125k/s, Target Enterprise 10,000 hosts 500k/s) with explicit SLO table, notes BatchWriter seenSeries maxSeenSeriesEntries=100_000 thrash under 1M+ churn, and labels every unmeasured target-hardware cell ESTIMATED or PENDING_RUN with zero fabricated numbers"
  artifacts:
    - path: "tests/load/main.go"
      provides: "Series churn mode, stage-by-stage bottleneck profiler, CheckIngestToQueryLag, CheckQuerySLO, and concurrent PromQL runner"
      contains: "CheckQuerySLO"
    - path: "scripts/run-scale-benchmark.sh"
      provides: "Runnable Linux scale/soak harness (smoke, 1h-500k, 24h-soak, churn-1m)"
      contains: "churn-1m"
    - path: "scripts/run-scale-benchmark.ps1"
      provides: "Windows scaled-down smoke benchmark runner"
      contains: "PENDING_RUN"
    - path: "docs/sizing.md"
      provides: "3-tier sizing guide with explicit SLOs and honest ESTIMATED/PENDING_RUN markers"
      contains: "PENDING_RUN"
  key_links:
    - from: "scripts/run-scale-benchmark.sh"
      to: "tests/load/main.go"
      via: "go run ./load invocations for smoke, 1h-500k, 24h-soak, and churn-1m profiles"
    - from: "tests/load/main.go"
      to: "gateway/cmd/gateway/metrics.go"
      via: "HTTP scrape of :8081 /metrics including zenvora_pipeline_gateway_budget_rejections_total"
---

<objective>
Build the repeatable Linux scale/soak benchmark harness (`tests/load/` + `scripts/run-scale-benchmark.{sh,ps1}`) covering `1M+` active series churn, stage-by-stage bottleneck profiling, concurrent PromQL `p95 < 1s` queries, and `1h 500k metrics/sec` + `24h` soak scripts, plus the 3-tier `docs/sizing.md` guide (`SCALE-10..17`).

Purpose: Give operators and CI a single, honest, reproducible harness to measure real pipeline bottlenecks and size Zenvora across `Small/Lite`, `Medium`, and `Target Enterprise` clusters without fabricating unrun benchmark results.
Output: Extended `tests/load/main.go` + `load_test.go`, `scripts/run-scale-benchmark.{sh,ps1}`, `docs/sizing.md`, and local smoke check result (or explicit skip if Compose stack is stopped).
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md
@.planning/phases/19a-scale-gateway-design/19a-RESEARCH.md
@.planning/phases/19a-scale-gateway-design/19a-PATTERNS.md

@tests/load/main.go
@tests/load/load_test.go
@storage/writer/writer.go (lines 1-30, 395-415, maxSeenSeriesEntries = 100_000)
@storage/cmd/writer/metrics.go (lines 60-80)
@api/app/routers/promql.py (lines 165-215)
@scripts/verify-phase3-scale.sh
@scripts/verify-phase3-scale.ps1
@docs/promql-support.md
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Extend tests/load with 1M+ series churn, stage profiler, and concurrent PromQL p95 runner</name>
  <files>tests/load/main.go, tests/load/load_test.go</files>
  <read_first>
    - tests/load/main.go
    - tests/load/load_test.go
    - storage/writer/writer.go (lines 14-25, 398-412)
    - storage/cmd/writer/metrics.go (lines 60-80)
    - api/app/routers/promql.py (lines 165-215)
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-18, D-19)
  </read_first>
  <behavior>
    - TestSeriesChurnGeneration: deterministic rotating series keys reach target distinct cardinality (e.g., unit test verifies exact cardinality and rotation across churn intervals without unbounded memory growth).
    - TestParsePrometheusCounters: extracts gateway (`ingest_requests_total`, `rate_limited_total`, `budget_rejections_total`, `sink_errors_total`, `inflight_requests`) and writer (`batch_rows_total`, `insert_errors_total`, `kafka_fetch_errors_total`, `last_batch_timestamp_seconds`) metrics from Prometheus text format `0.0.4`.
    - TestCheckIngestToQueryLagAndQuerySLO: `CheckIngestToQueryLag(lag, maxLag)` enforces `<= 5s`; `CheckQuerySLO(p95, maxP95)` enforces `p95 < 1s`.
    - TestPromQLRunnerAgainstMockServer: concurrent workers hit `/api/v1/query` and `/api/v1/query_range` with Bearer auth header, record latencies in a separate `latencyReservoir`, and report `p50/p95/p99` + error count.
    - TestVerifySoakCounts: post-soak `sent == stored` check passes when `chDelta == soakAccepted` and returns an explicit error on any mismatch/drop.
  </behavior>
  <action>
Extend `tests/load/main.go` (zero new external packages, per D-18, D-19):
1. Series churn mode (`--series-target`, `--churn-interval`):
   - Add `BuildChurnMetricBatchEnvelope(tenantID, hostID, sampleCount, seriesCursor, seriesTarget int, ts time.Time)` generating deterministic rotating series keys across metric names and ephemeral label values (`pod_id` / `rev`) to reach `1,000,000+` active series when `--series-target=1000000`.
   - Track distinct active series emitted and document the `storage/writer/writer.go:17` `maxSeenSeriesEntries = 100_000` thrash boundary when `--series-target > 100000`.
2. Stage-by-stage bottleneck profiler (`--profile-stages`, `--gateway-metrics-url`, `--writer-metrics-url`, `--report-path`):
   - Reuse stdlib `net/http` to scrape Prometheus `0.0.4` text from gateway `:8081/metrics` and writer `:8083/metrics` every `10s`.
   - Parse key pipeline counters (`ingest_requests_total`, `rate_limited_total`, `budget_rejections_total`, `sink_errors_total`, `inflight_requests`, `batch_rows_total`, `insert_errors_total`, `kafka_fetch_errors_total`, `last_batch_timestamp_seconds`).
   - Optionally query ClickHouse `system.parts` (active parts count) and `metrics_samples` ingest-to-query lag (`now() - max(timestamp)`) when `--ch-dsn` is supplied.
   - Add `CheckIngestToQueryLag(lag, maxLag time.Duration) error` (`<= 5s` p99 gate) and emit structured JSON report to `--report-path` when specified.
3. Concurrent PromQL / dashboard query runner (`--query-concurrency`, `--api-url`, `--api-token`, `--promql-p95-max`, default `1s`):
   - Support optional `--tenant-id` so mTLS loadgen and API Bearer token can align on the same seeded tenant when benchmarking live queries.
   - Spawn `queryConcurrency` workers issuing a realistic mix of `GET /api/v1/query` and `GET /api/v1/query_range` (1h window) with `Authorization: Bearer <token>` while ingest runs.
   - Track query latencies in a separate `latencyReservoir` and evaluate `CheckQuerySLO(p95, maxP95)`.
   - Never log `--api-token` in stdout or JSON reports!
4. Post-soak `sent == stored` verification (`tests/load/main.go:570-577`): update `runSoak` (`tests/load/main.go:371-381`) to return `(accepted uint64, err error)`; when `*verifyCH` is true in soak mode, poll `queryClickHouseCount(ctx, *chDSN, tenants)` until `chDelta >= soakAccepted` or `*settleTimeout` expires (mirroring lines `608-620`) and validate `CheckScaleSLO` (`sent == stored`) alongside `CheckSoakSLO`.
5. Add unit tests in `tests/load/load_test.go` covering all `<behavior>` cases.
  </action>
  <acceptance_criteria>
    - All existing `tests/load/load_test.go` tests continue passing unchanged.
    - `tests/load/main.go:570-577` runs ClickHouse `sent == stored` verification after `runSoak` when `*verifyCH` is true.
    - New unit tests verify churn cardinality, Prometheus text parsing, `CheckIngestToQueryLag`, `CheckQuerySLO`, post-soak count check, and concurrent PromQL runner against `httptest.NewServer`.
    - `--api-token` is never printed or written into reports.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location tests; go test -short -v ./load/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any test failure in `tests/load`, or panic/timeout.</fails_when>
  </verify>
  <done>`tests/load` supports `1M+` series churn, stage-by-stage profiling, and concurrent PromQL `p95 < 1s` benchmarking with passing unit tests.</done>
</task>

<task type="auto">
  <name>Task 2: Add runnable scripts/run-scale-benchmark.{sh,ps1} with syntax checks</name>
  <files>scripts/run-scale-benchmark.sh, scripts/run-scale-benchmark.ps1</files>
  <read_first>
    - scripts/verify-phase3-scale.sh
    - scripts/verify-phase3-scale.ps1
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decision D-18)
  </read_first>
  <action>
Create paired Linux and Windows benchmark runner scripts (per D-18):
1. `scripts/run-scale-benchmark.sh`:
   - `#!/usr/bin/env bash` + `set -euo pipefail`.
   - Accept `--profile smoke|1h-500k|24h-soak|churn-1m` (default `smoke`), optional env overrides for gateway/API/ClickHouse/metrics URLs and `ZENVORA_API_TOKEN` (never echoed).
   - Output timestamped JSON + Markdown summary into `ai-workspace/scale-reports/`.
   - Capture host snapshot (`uname -a`, CPU count, RAM, optional `ps`/cgroup RSS snapshot) and run `go run ./load` with profile-specific flags:
     - `smoke`: scaled-down local proof (e.g., `100` hosts, `30s`, `--profile-stages`).
     - `1h-500k`: `10000` hosts, `1h`, `--target-rps=500000`, `--profile-stages`, `--query-concurrency=16`.
     - `24h-soak`: `10000` hosts, `24h`, `--target-rps=500000`, `--profile-stages`, `--query-concurrency=16`, periodic RSS/lag snapshots.
     - `churn-1m`: `--series-target=1000000`, `--churn-interval=60s`, `--profile-stages`.
   - Warn explicitly on non-Linux or insufficient CPU/RAM hosts that `1h-500k` / `24h-soak` results are not target-hardware certification.
2. `scripts/run-scale-benchmark.ps1`:
   - PowerShell 5.1 compatible (`$ErrorActionPreference = "Stop"`, `;` chaining, `$LASTEXITCODE` checks, never `&&`/`||`).
   - Accept `-Profile smoke` only (refuse `1h-500k` / `24h-soak` with clear message pointing to `scripts/run-scale-benchmark.sh` on dedicated Linux benchmark hardware, marking them `PENDING_RUN`).
   - Run local scaled-down smoke check if gateway/stack is reachable, or exit cleanly with explicit `SKIPPED` notice if Compose stack is not running (never claim smoke passed if skipped).
   - Output report under `ai-workspace\scale-reports\`.
  </action>
  <acceptance_criteria>
    - `scripts/run-scale-benchmark.sh` passes Git Bash `bash -n` syntax check.
    - `scripts/run-scale-benchmark.ps1` parses cleanly in PowerShell 5.1 and never leaks tokens/secrets.
    - Both scripts write outputs under `ai-workspace/scale-reports/` (gitignored).
  </acceptance_criteria>
  <verify>
    <automated>& "C:\Program Files\Git\bin\bash.exe" -n scripts/run-scale-benchmark.sh; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; $errs = $null; [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path "scripts\run-scale-benchmark.ps1").Path, [ref]$null, [ref]$errs) | Out-Null; if ($errs -and $errs.Count -gt 0) { $errs | ForEach-Object { Write-Error $_ }; exit 1 }</automated>
    <fails_when>Non-zero exit code from `bash -n` or any PowerShell parse error in `scripts/run-scale-benchmark.ps1`.</fails_when>
  </verify>
  <done>Both `scripts/run-scale-benchmark.sh` and `scripts/run-scale-benchmark.ps1` pass syntax verification.</done>
</task>

<task type="auto">
  <name>Task 3: Author 3-tier docs/sizing.md with honest ESTIMATED / PENDING_RUN status and run local smoke check</name>
  <files>docs/sizing.md</files>
  <read_first>
    - docs/promql-support.md
    - .planning/STATE.md (historical Phase 3 `91,737.41 metrics/sec` benchmark note)
    - storage/writer/writer.go (line 17, `maxSeenSeriesEntries = 100_000`)
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-18, D-19)
  </read_first>
  <action>
Create `docs/sizing.md` following `docs/promql-support.md` style (per D-18, D-19):
1. Document 3 explicit sizing tiers in structured tables:
   - **Small/Lite** (`<= 250` hosts, single-node `values-lite.yaml`, combined `all` gateway, `LiteSink` direct ClickHouse, no Kafka).
   - **Medium** (`2,500` hosts, `~125k metrics/sec`, `splitProfiles=true`, Kafka KRaft, dedicated `storage-writer`).
   - **Target Enterprise** (`10,000` hosts, `500k metrics/sec`, `splitProfiles=true` per-profile replica counts, Kafka partitions, ClickHouse shards/disks, Postgres, Valkey, API, UI).
2. Include explicit SLO pass/fail criteria table:
   - `sent == stored` (zero silent drop)
   - `p99` ingest-to-query lag `<= 5s`
   - Concurrent PromQL/dashboard `p95 < 1s`
   - Zero unbounded RSS or Kafka consumer-lag drift over `24h`
   - `1M+` active series churn stability
3. Label every unmeasured target-hardware cell honestly as **`ESTIMATED`** or **`PENDING_RUN`** (zero invented/fabricated benchmark results). Reference only previously verified repository measurements accurately (e.g., Phase 3 `91,737.41 metrics/sec` across 1,000 hosts recorded in `.planning/STATE.md`).
4. Call out the verified `storage/writer/writer.go:17` `maxSeenSeriesEntries = 100_000` tuning note under `1M+` active series churn (watching `metrics_series` insert rate and `system.parts` count in the stage profiler).
5. Include exact runnable commands (`bash scripts/run-scale-benchmark.sh --profile 1h-500k`, `24h-soak`, `churn-1m`) to convert `PENDING_RUN` rows into `VERIFIED`.
6. Execute `powershell -ExecutionPolicy Bypass -File scripts\run-scale-benchmark.ps1 -Profile smoke` during plan execution and record its exact output (or honest `SKIPPED — local Compose stack not running` output) in `19a-05-SUMMARY.md` and `docs/sizing.md`.
  </action>
  <acceptance_criteria>
    - `docs/sizing.md` includes all 3 tiers, the SLO table, exact runnable benchmark commands, and the `maxSeenSeriesEntries = 100_000` tuning note.
    - Every unmeasured target-hardware cell is labeled `ESTIMATED` or `PENDING_RUN` (zero fabricated numbers).
    - Local smoke check outcome is recorded honestly in `19a-05-SUMMARY.md`.
  </acceptance_criteria>
  <verify>
    <automated>$c = Get-Content -Raw docs\sizing.md; $req = @("Small/Lite","Medium","Target Enterprise","PENDING_RUN","ESTIMATED","maxSeenSeriesEntries","run-scale-benchmark.sh","p95 < 1s"); $miss = $req | Where-Object { $c -notmatch [regex]::Escape($_) }; if ($miss) { Write-Error "Missing required tokens in docs/sizing.md: $($miss -join ', ')"; exit 1 }; Write-Host "docs/sizing.md verified ($($req.Count)/$($req.Count) tokens present)"</automated>
    <fails_when>Missing any of the 3 tiers, `PENDING_RUN`/`ESTIMATED` honesty markers, `maxSeenSeriesEntries` tuning note, or runnable benchmark command in `docs/sizing.md`.</fails_when>
  </verify>
  <done>`docs/sizing.md` documents all 3 tiers, SLOs, tuning notes, and exact Linux benchmark commands with honest `ESTIMATED`/`PENDING_RUN` status.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Operator shell → `scripts/run-scale-benchmark.{sh,ps1}` | Supplies API tokens and DSNs to load generator |
| Load generator → gateway/API/ClickHouse | Must never accidentally target production endpoints or leak credentials |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-18 | Information Disclosure | `tests/load/main.go` & `scripts/run-scale-benchmark.{sh,ps1}` | high | mitigate | Read `ZENVORA_API_TOKEN` from environment, never echo or serialize API tokens or DSN passwords into stdout or `ai-workspace/scale-reports/` files. |
| T-19a-19 | Denial of Service | `scripts/run-scale-benchmark.{sh,ps1}` | medium | mitigate | Default to low-rate `smoke` profile; require explicit `--profile 1h-500k|24h-soak|churn-1m` on Linux hardware; Windows `.ps1` refuses heavy profiles. |
| T-19a-20 | Repudiation | `docs/sizing.md` | medium | mitigate | Label every unmeasured target-hardware cell `ESTIMATED` or `PENDING_RUN` so operators never mistake architectural estimates for verified benchmarks. |
</threat_model>

<artifacts_produced>
## Artifacts this plan produces
- Modified files: `tests/load/main.go`, `tests/load/load_test.go`.
- New files: `scripts/run-scale-benchmark.sh`, `scripts/run-scale-benchmark.ps1`, `docs/sizing.md`.
- New CLI flags on `tests/load`: `--series-target`, `--churn-interval`, `--profile-stages`, `--gateway-metrics-url`, `--writer-metrics-url`, `--report-path`, `--query-concurrency`, `--api-url`, `--api-token`, `--promql-p95-max`, `--tenant-id`.
- New helpers: `BuildChurnMetricBatchEnvelope`, `CheckIngestToQueryLag`, `CheckQuerySLO`.
</artifacts_produced>

<verification>
- `Push-Location tests; go test -short -v ./load/...; Pop-Location` passes.
- `bash -n scripts/run-scale-benchmark.sh` and PowerShell parser check on `scripts/run-scale-benchmark.ps1` pass.
- `500k metrics/sec` `1h` and `24h` soak remain honestly marked `PENDING_RUN` until executed on dedicated Linux benchmark hardware.
</verification>

<success_criteria>
- Repeatable Linux scale/soak harness, Windows smoke wrapper, and 3-tier `docs/sizing.md` are complete with zero new dependencies and honest `PENDING_RUN`/`ESTIMATED` reporting.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-05-SUMMARY.md` when done.
</output>
