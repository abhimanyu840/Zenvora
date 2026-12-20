# Zenvora Sizing & Benchmark Guide

This guide defines the three deployment sizing tiers, explicit SLO pass/fail gates, verified historical measurements, known tuning boundaries, and runnable benchmark commands for Zenvora.

> **Honesty policy:** Unmeasured target-hardware capacities and resource allocations are explicitly labeled **`ESTIMATED`**, and unexecuted benchmark gates are labeled **`PENDING_RUN`**. Do not treat `ESTIMATED` rows as production certifications until converted to `VERIFIED` via `scripts/run-scale-benchmark.sh` on dedicated Linux benchmark hardware.

## Verified Baseline Measurements

| Check | Workload | Measured Result | Source | Status |
|---|---|---|---|---|
| Phase 3 burst + restart | 1,000 hosts, 200k samples, mid-stream gateway/writer restart | `91,737.41 metrics/sec`, zero-drop (`200k == 200k`), `6/6` cross-tenant isolation | `.planning/STATE.md:96` | `VERIFIED` |
| Phase 19a local Windows smoke | `powershell -ExecutionPolicy Bypass -File scripts\run-scale-benchmark.ps1 -Profile smoke` | `SKIPPED`: gateway unreachable at `127.0.0.1:9443` (local Compose stack not running) | Phase 19a Task 3 run | `SKIPPED` |
| `1h-500k` target load | 10,000 hosts, `500k metrics/sec` sustained for `1h` + `16` PromQL workers | — | Dedicated Linux benchmark hardware required | `PENDING_RUN` |
| `24h-soak` endurance | 10,000 hosts, `500k metrics/sec` sustained for `24h` + RSS/lag drift check | — | Dedicated Linux benchmark hardware required | `PENDING_RUN` |
| `churn-1m` cardinality | `1,000,000` active rotating series (`60s` revision rotation) | — | Dedicated Linux benchmark hardware required | `PENDING_RUN` |

## Sizing Tiers

Chart defaults below are cited directly from `deploy/helm/zenvora/values.yaml` and `deploy/helm/zenvora/values-lite.yaml`. Target-scale allocations for **Medium** and **Target Enterprise** are **`ESTIMATED`** starting points pending benchmark validation.

| Component / Setting | Small/Lite (`<= 250` hosts) | Medium (`2,500` hosts, `~125k metrics/sec`) | Target Enterprise (`10,000` hosts, `500k metrics/sec`) |
|---|---|---|---|
| **Helm profile** | `values-lite.yaml` (`global.profile: lite`) | `values.yaml` (`global.profile: standard`) | `values.yaml` (`global.profile: standard`) |
| **Gateway topology** | `splitProfiles: false`, 1 combined `all` pod, `LiteSink` direct ClickHouse (no Kafka) | `splitProfiles: true`, Kafka KRaft (`ESTIMATED`) | `splitProfiles: true`, per-profile scaling, Kafka KRaft (`ESTIMATED`) |
| **Gateway `agent` pods** | Included in single `all` pod (`100m/128Mi` req, `500m/512Mi` lim) | 2 replicas, `1 CPU / 1 GiB` each (`ESTIMATED`) | 4–6 replicas, `2 CPU / 2 GiB` each (`ESTIMATED`) |
| **Gateway `otlp` pods** | Included in single `all` pod | 2 replicas, `1 CPU / 1 GiB` each (`ESTIMATED`) | 4–6 replicas, `2 CPU / 2 GiB` each (`ESTIMATED`) |
| **Gateway `promwrite` pods** | Included in single `all` pod | 2 replicas, `1 CPU / 1 GiB` each (`ESTIMATED`) | 4–6 replicas, `2 CPU / 2 GiB` each (`ESTIMATED`) |
| **Gateway `json` pods** | Included in single `all` pod | 1–2 replicas, `1 CPU / 1 GiB` each (`ESTIMATED`) | 2–4 replicas, `2 CPU / 2 GiB` each (`ESTIMATED`) |
| **Gateway `live` (SSE) pods** | Included in single `all` pod | 1–2 replicas, `500m / 512Mi` each (`ESTIMATED`) | 2–4 replicas, `1 CPU / 1 GiB` each, Valkey Pub/Sub relay (`ESTIMATED`) |
| **Kafka KRaft (`kafka`)** | Disabled (`kafka.enabled: false`) | 3 brokers, 12–24 partitions/topic, `2 CPU / 4 GiB` each (`ESTIMATED`) | 3+ brokers, 48+ partitions/topic, `4 CPU / 8 GiB` each, NVMe (`ESTIMATED`) |
| **Storage Writer (`storageWriter`)** | Disabled (`storageWriter.enabled: false`) | 2–4 replicas, `2 CPU / 2 GiB` each (`ESTIMATED`) | 6–12 replicas, `2–4 CPU / 4 GiB` each (`ESTIMATED`) |
| **ClickHouse** | 1 node, `250m/512Mi` req, `2/2Gi` lim, `10Gi` disk | 1–2 shards, `4–8 CPU / 16–32 GiB`, `500Gi–1Ti` NVMe (`ESTIMATED`) | 2–4 shards (replicated for HA in Phase 19b), `16+ CPU / 64+ GiB`, NVMe RAID/volumes (`ESTIMATED`) |
| **PostgreSQL + pgvector** | 1 node, `100m/256Mi` req, `1/1Gi` lim, `5Gi` disk | 1 primary, `2–4 CPU / 4–8 GiB`, `50Gi` SSD (`ESTIMATED`) | 1 primary (+ HA standby in Phase 19b), `4–8 CPU / 16 GiB`, `200Gi` SSD (`ESTIMATED`) |
| **Valkey** | 1 node, `50m/64Mi` req, `250m/256Mi` lim, `2Gi` disk | 1 node, `500m / 1 GiB`, `5Gi` disk (`ESTIMATED`) | 1 node (+ sentinel/HA in Phase 19b), `1 CPU / 2 GiB`, `10Gi` disk (`ESTIMATED`) |
| **SeaweedFS** | Disabled (`seaweedfs.enabled: false`) | 1 node, `1 CPU / 2 GiB`, `100Gi` disk (`ESTIMATED`) | 3+ nodes, `2 CPU / 4 GiB`, `500Gi+` disk (`ESTIMATED`) |
| **API (`api`)** | 1 replica, `100m/128Mi` req, `500m/512Mi` lim | 2 replicas, `1 CPU / 1 GiB` each (`ESTIMATED`) | 4 replicas, `2 CPU / 2 GiB` each (`ESTIMATED`) |
| **UI (`ui`)** | 1 replica, `50m/64Mi` req, `250m/256Mi` lim | 2 replicas, `250m / 256Mi` each (`ESTIMATED`) | 2–4 replicas, `500m / 512Mi` each (`ESTIMATED`) |
| **Benchmark Status** | Local smoke `SKIPPED` (stack stopped) | `PENDING_RUN` | `PENDING_RUN` |

> **Chart note:** `deploy/helm/zenvora/values.yaml` ships small developer-friendly default requests/limits (`gateway.profiles.*.replicas` = `1–2`, `kafka.replicas: 3`, `clickhouse.replicas: 1`, `storageWriter.replicas: 2`). Override those values with the `ESTIMATED` tier allocations above before running Medium or Target Enterprise benchmarks.

## SLO Pass/Fail Criteria

Every scale gate run by `tests/load` and `scripts/run-scale-benchmark.sh` evaluates against the following criteria:

| Gate | Criterion | Enforcement Helper | Target-Hardware Status |
|---|---|---|---|
| **Zero silent drop** | `sent == stored` (`chDelta == acceptedCount`) | `CheckScaleSLO` / `verifySoakCounts` (`tests/load/main.go`) | `PENDING_RUN` (at 500k/s) |
| **Ingest-to-query lag** | `p99 <= 5s` (`now64(3) - max(timestamp)`) | `CheckIngestToQueryLag` (`tests/load/main.go`) | `PENDING_RUN` |
| **Concurrent PromQL/dashboard queries** | `p95 < 1s` at `query-concurrency=16`, zero HTTP errors | `CheckQuerySLO` (`tests/load/main.go`) | `PENDING_RUN` |
| **Endurance stability (24h soak)** | Zero unbounded RSS growth or Kafka consumer-lag drift over `24h`, drop rate `<= 0.001`, sustained RPS `>= 95%` of target | `CheckSoakSLO` + RSS snapshot loop (`scripts/run-scale-benchmark.sh`) | `PENDING_RUN` |
| **High-cardinality churn (1M+ series)** | Stable ingestion, bounded writer errors, controlled ClickHouse `system.parts` growth under `1,000,000` active rotating series | `BuildChurnMetricBatchEnvelope` + `--profile-stages` | `PENDING_RUN` |

## Known Tuning Boundary: `maxSeenSeriesEntries`

- **`storage/writer/writer.go:17`** sets `const maxSeenSeriesEntries = 100_000`.
- When active series cardinality exceeds `100,000` (for example under `--series-target=1000000` in the `churn-1m` profile), `BatchWriter.markSeriesSeen` (`storage/writer/writer.go:401-410`) calls `clear(w.seenSeries)` once `len(w.seenSeries)+len(rows) > maxSeenSeriesEntries`.
- **Operational impact:** After each clear, previously seen series are re-inserted into ClickHouse `metrics_series`, increasing write amplification and `system.parts` merge pressure.
- **What to monitor in `--profile-stages` reports:**
  - `zenvora_pipeline_writer_batch_rows_total` vs `zenvora_pipeline_writer_insert_errors_total` (`:8083/metrics`)
  - `zenvora_pipeline_gateway_budget_rejections_total` (`:8081/metrics`)
  - `clickhouse_active_parts` (`system.parts WHERE active = 1`) and `clickhouse_ingest_lag_ms`
  - If `churn-1m` reveals excessive `metrics_series` churn or merge lag, raise or replace `seenSeries` with a bounded LRU / approximate set in a follow-up change.

## Runnable Benchmark Commands

All reports are written as timestamped JSON + Markdown files under `ai-workspace/scale-reports/`. API tokens are read from `ZENVORA_API_TOKEN` in the process environment and are never echoed or written to report files.

### Linux (Dedicated Benchmark Hardware)

```bash
# Optional environment overrides (do not commit secrets)
export ZENVORA_GATEWAY_ADDR="127.0.0.1:9443"
export ZENVORA_API_URL="http://127.0.0.1:8000"
export ZENVORA_GATEWAY_METRICS_URL="http://127.0.0.1:8081/metrics"
export ZENVORA_WRITER_METRICS_URL="http://127.0.0.1:8083/metrics"
export ZENVORA_VERIFY_CLICKHOUSE="true"
export ZENVORA_TENANT_ID="<seeded-tenant-uuid>"
export ZENVORA_API_TOKEN="<viewer-or-admin-token>"

# 1. Scaled-down smoke proof (100 hosts, 30s)
bash scripts/run-scale-benchmark.sh --profile smoke

# 2. Target Enterprise throughput proof (10,000 hosts, 500k metrics/sec, 1h, 16 PromQL workers)
bash scripts/run-scale-benchmark.sh --profile 1h-500k

# 3. 24-hour endurance soak (10,000 hosts, 500k metrics/sec, 24h, periodic RSS snapshots)
bash scripts/run-scale-benchmark.sh --profile 24h-soak

# 4. 1M+ active series churn stability proof (60s rev rotation, 10m)
bash scripts/run-scale-benchmark.sh --profile churn-1m
```

### Windows (Smoke Only)

Windows hosts are restricted to the scaled-down `smoke` profile; `1h-500k`, `24h-soak`, and `churn-1m` are refused and marked `PENDING_RUN` with instructions to run `scripts/run-scale-benchmark.sh` on dedicated Linux benchmark hardware.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run-scale-benchmark.ps1 -Profile smoke
```
