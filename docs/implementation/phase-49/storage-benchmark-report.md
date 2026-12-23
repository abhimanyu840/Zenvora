# Phase 56 Storage Benchmark & Cold-Archive Report

> **Evidence label:** Unit / offline verification executed on Windows 11 (`SIMULATED` / `UNIT`). Live ClickHouse (`LIVE_COMPOSE`) and production-scale measurements are **deferred** until the Compose stack is running and `ZENVORA_CH_DSN` is set. No existing ClickHouse or Postgres migration SQL files were modified (D-56-04).

## 1. ClickHouse Schema Codec & Retention Inventory

All four migrations on disk (`storage/clickhouse/migrations/00001..00004`) were audited directly:

| Migration | Table / View | Engine | Key Codecs (verified on disk) | Partitioning / TTL |
| --- | --- | --- | --- | --- |
| `00001_init_telemetry.sql:3-15` | `metrics_series` | `ReplacingMergeTree(updated_at)` | Default (metadata dictionary) | None / no TTL |
| `00001_init_telemetry.sql:17-28` | `metrics_samples` | `MergeTree()` | `timestamp`: `Delta(8), ZSTD(1)`; `value`: `Gorilla, ZSTD(1)`; `counter_value`: `Delta(8), ZSTD(1)` | `toYYYYMMDD(timestamp)` / `30 DAY` |
| `00001_init_telemetry.sql:30-55` | `metrics_1m` + `mv_metrics_samples_to_1m` | `AggregatingMergeTree()` | `window_start`: `Delta(4), ZSTD(1)` | `toYYYYMM(window_start)` / `90 DAY` |
| `00001_init_telemetry.sql:57-82` | `metrics_5m` + `mv_metrics_1m_to_5m` | `AggregatingMergeTree()` | `window_start`: `Delta(4), ZSTD(1)` | `toYYYYMM(window_start)` / `180 DAY` |
| `00001_init_telemetry.sql:84-109` | `metrics_1h` + `mv_metrics_5m_to_1h` | `AggregatingMergeTree()` | `window_start`: `Delta(4), ZSTD(1)` | `toYYYYMM(window_start)` / `365 DAY` |
| `00002_logs_events.sql:3-16` | `logs` | `MergeTree()` | `timestamp`: `Delta(8), ZSTD(1)`; `body`: `ZSTD(1)` | `toYYYYMM(timestamp)` / `30 DAY` |
| `00002_logs_events.sql:18-32` | `events` | `MergeTree()` | `timestamp`: `Delta(8), ZSTD(1)`; `summary`: `ZSTD(1)` | `toYYYYMM(timestamp)` / `30 DAY` |
| `00003_flows.sql:3-29` | `flows_raw` | `MergeTree()` | `timestamp`: `Delta(8), ZSTD(1)`; `bytes`/`packets`: `T64, ZSTD(1)` (not Gorilla); `flows_count`: `ZSTD(1)` | `toYYYYMMDD(timestamp)` / `7 DAY` |
| `00003_flows.sql:31-65` | `flows_1m` + `mv_flows_raw_to_1m` | `SummingMergeTree()` | `window_start`: `Delta(4), ZSTD(1)`; `bytes`/`packets`: `T64, ZSTD(1)`; `flows_count`: `ZSTD(1)` | `toYYYYMM(window_start)` / `90 DAY` |
| `00003_flows.sql:67-101` | `flows_5m` + `mv_flows_raw_to_5m` | `SummingMergeTree()` | `window_start`: `Delta(4), ZSTD(1)`; `bytes`/`packets`: `T64, ZSTD(1)`; `flows_count`: `ZSTD(1)` | `toYYYYMM(window_start)` / `90 DAY` |
| `00004_otel_traces.sql:3-25` | `otel_traces` | `MergeTree()` | `start_time`/`end_time`: `Delta(8), ZSTD(1)`; `duration_ns`: `T64, ZSTD(1)`; `status_message`/`resource_attrs`/`span_attrs`/`events_json`: `ZSTD(1)`; `idx_trace_id` bloom filter (0.01) | `toYYYYMMDD(start_time)` / `7 DAY` |

### Codec, Insert-Mode, and Merge-Pressure Trade-Offs

- **`ZSTD(1)` vs `LZ4`:** `ZSTD(1)` provides stronger disk compression on repetitive telemetry timestamps, float gauges (`Gorilla`), unsigned counters (`T64`/`Delta(8)`), and JSON/text log/trace payloads at modestly higher CPU cost during ingest and background merges. `LZ4` minimizes write CPU latency on hot burst paths at the expense of larger disk footprints.
- **Async vs batched inserts:** `RunClickHouseBenchmark` (`tests/load/ch_benchmark.go`) supports both explicit batched `PrepareBatch` inserts and ClickHouse server-side `async_insert=1` + `wait_for_async_insert=1`. Async inserts reduce small-part creation and merge pressure (`system.parts`) when many writers emit tiny batches.
- **Rollup materialization:**
  - Metrics rollups chain `metrics_samples -> metrics_1m -> metrics_5m -> metrics_1h` via `AggregatingMergeTree` states (`minState`, `maxState`, `avgState`, `countState`).
  - Flow rollups (`mv_flows_raw_to_1m` and `mv_flows_raw_to_5m`) both fire directly on insert into `flows_raw` (`00003_flows.sql:50-65,86-101`).
- **Rollup reconciliation rules:** `ReconcileRollupTotals` (`tests/load/ch_benchmark.go`) computes `abs(rolled - raw) / abs(raw) * 100` (returning `0%` when both are `0`, `100%` when raw is `0` and rolled is non-zero) across `metrics_samples -> 1m/5m/1h` and `flows_raw -> 1m/5m` (`bytes` and `packets`).

## 2. Reproducible Benchmark Commands

### Offline Unit Verification (`SIMULATED` / `UNIT` — Executed)

```powershell
Push-Location tests; go test -short -count=1 ./load/... -v; Pop-Location
Push-Location storage; go test -count=1 ./writer/... -v; Pop-Location
```

- `TestRollupReconciliationMath` verifies exact-match, drift tolerance boundaries, zero-raw/non-zero-rollup handling, negative tolerance rejection, and synthetic `ZSTD(1)` vs `LZ4` proxy compression (`compress/flate`: `DefaultCompression` vs `BestSpeed`).
- `TestClickHouseBenchmark` cleanly calls `t.Skip` under `-short` or when `ZENVORA_CH_DSN` is unset.

### Live Compose Verification (`LIVE_COMPOSE` — Deferred)

Not executed in this session (no live ClickHouse DSN supplied). To execute against the Compose stack defined in `deploy/compose/compose.yml`:

```powershell
podman compose -f deploy/compose/compose.yml up -d clickhouse seaweedfs
$env:ZENVORA_CH_DSN = "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora"
Push-Location tests; go test -count=1 -run TestClickHouseBenchmark ./load/... -v; Pop-Location
```

`RunClickHouseBenchmark` creates and drops a temporary table `zenvora_bench_codec_<unixnano>` (leaving all migrations untouched), queries `system.parts` (`data_compressed_bytes`, `data_uncompressed_bytes`, `count()`), measures 10-run aggregation `QueryP95Ms`, and runs best-effort rollup reconciliation against `metrics_*` and `flows_*`.

## 3. SeaweedFS Apache-2.0 Compliance & `RestoreFlows`

- **Compose image & API mode:** `deploy/compose/compose.yml:83-91` runs `docker.io/chrislusf/seaweedfs:4.56` with `command: ["server", "-s3", "-s3.config=/etc/seaweedfs/s3.json", "-dir=/data"]` — using only the open-source Apache-2.0 S3 HTTP gateway, with zero Enterprise-only tiering APIs (D-56-02).
- **Cold-archive read & restore (`storage/writer/flows_cold_archiver.go`):**
  - Preserves existing `ObjectUploader`, `(*HTTPObjectUploader).PutObject`, `ArchiveFlows`, `Flush`, and `NewFlowsColdArchiver` signatures.
  - Adds `ObjectReader` interface (`ListObjects`, `GetObject`).
  - `(*HTTPObjectUploader).ListObjects` calls `GET {Endpoint}/{bucket}/?list-type=2&prefix={prefix}` with XML parsing via stdlib `encoding/xml`, pagination bounded to `1000` pages, path-traversal validation, and `64 MiB` response cap (`DefaultMaxColdObjectBytes`).
  - `(*HTTPObjectUploader).GetObject` calls `GET {Endpoint}/{bucket}/{key}` with per-segment URL escaping, path-traversal validation, `30s` default HTTP client timeout, and `64 MiB` read cap (failing closed if exceeded, threat T-56-02).
  - `(*FlowsColdArchiver).RestoreFlows(ctx, reader, tenantID, startDate, endDate, target)` validates `tenantID` (non-empty, no `/`, `\`, or `..`), lists `<tenantID>/dt=YYYY-MM-DD/` keys inclusively, decompresses `.jsonl.zst` via `klauspost/compress/zstd` (capped at `256 MiB` decompressed), filters strictly by `r.TenantID == tenantID` (defense-in-depth tenant isolation, threat T-56-01), and inserts into `FlowBatchInserter` when `target != nil`.
- **Zero new Go module dependencies:** Reuses stdlib `encoding/xml`, `net/url`, `compress/flate`, existing `github.com/ClickHouse/clickhouse-go/v2`, and existing `github.com/klauspost/compress/zstd`.
