# Zenvora Local Capacity Guidance & Measured Resource Budgets (`LOCAL_WINDOWS_PODMAN`)

> **Baseline commit:** `e4cd2d8d530a033e4e6669fdec74803b56b761e0`  
> **Environment:** `LOCAL_WINDOWS_PODMAN` (captured `2026-12-23T21:59:50Z`)  
> **Non-extrapolation boundary:** **All measurements in this document were captured on a single Windows 11 developer workstation using Podman Compose (`LOCAL_WINDOWS_PODMAN`). They DO NOT certify production capacity, multi-node HA, 10,000-host sustained scale, or Linux/Kubernetes SLO compliance.**

---

## 1. Host, WSL2 & Compose Memory Limits

From [`ai-workspace/scratch/bench-env.json`](../../../ai-workspace/scratch/bench-env.json):

| Field | Value | Source / Note |
| --- | --- | --- |
| `environment` | `LOCAL_WINDOWS_PODMAN` | Single Windows 11 workstation |
| `cpu_logical_cores` | `12` | Host logical processors |
| `host_ram_total_mb` | `32,094 MiB` | `Win32_OperatingSystem.TotalVisibleMemorySize` |
| `host_ram_free_mb` | `10,735.02 MiB` | Free physical memory at pre-flight |
| `wslconfig_present` | `true` | `%USERPROFILE%\.wslconfig` exists (no explicit `[wsl2] memory=` override matched) |
| `wsl2_mem_limit_mb` | `16,047 MiB` | `default_50pct_host_ram` |
| `compose_files` (configured check) | `deploy/compose/compose.yml`, `deploy/compose/compose.bench.yml` | Merged `standard` profile config |
| `total_mem_limit_mb` (merged `compose.bench.yml`) | `7,424 MiB` | `wsl2_ram_headroom_ok: true` (`<= 85%` of `16,047 MiB`) |
| **Stock `compose.yml` cap (actually running)** | **`2,304.27 MiB`** | **Containers were running under stock `compose.yml` caps during this run** |

### Running Container Snapshot (`podman stats --no-stream --format json`)

| Container | Status | Configured Cap (`compose.yml`) | `compose.bench.yml` Cap | Measured Usage | CPU % (at snapshot) |
| --- | --- | ---: | ---: | ---: | ---: |
| `compose-valkey-1` | running | `127.98 MiB` | `256 MiB` | `7.51 MiB` | `0.30%` |
| `compose-postgres-1` | running | `384.04 MiB` | `1,024 MiB` | `62.83 MiB` | `0.90%` |
| `compose-clickhouse-1` | running | `1,024.25 MiB` | `4,096 MiB` | `641.06 MiB` | `82.64%` |
| `compose-seaweedfs-1` | running | `255.97 MiB` | `512 MiB` | `190.83 MiB` | `0.68%` |
| `compose-kafka-1` | running | `512.03 MiB` | `1,536 MiB` | `390.82 MiB` | `26.51%` |
| **Total (`standard`)** | — | **`2,304.27 MiB`** | **`7,424 MiB`** | **`1,293.05 MiB`** | — |

---

## 2. Rust Host Agent Footprint (`agent-core.exe`)

Command executed (outside load measurement loops):
```powershell
powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1 -SkipBuild -JsonOut ai-workspace\scratch\footprint.json
```

From [`ai-workspace/scratch/footprint.json`](../../../ai-workspace/scratch/footprint.json) (`LOCAL_INTEGRATION_TESTED` / `PASS`):

| Metric | Measured | Limit | Result |
| --- | ---: | ---: | --- |
| Release binary size (`agent/target/release/agent-core.exe`) | `2,953,728 bytes` (`2.82 MiB`) | `7,340,032 bytes` (`7.00 MiB`) | `PASS` |
| Idle `WorkingSet64` (RSS) | `8,839,168 bytes` (`8.43 MiB`) | `10,485,760 bytes` (`10.00 MiB`) | `PASS` |
| Idle `PrivateMemorySize64` | `1,986,560 bytes` (`1.89 MiB`) | — | Informational |
| Binary SHA-256 | `6b50898464037c8b55ef4fe2f819aad9fbb65a21c8b7c5b074490295f90adf35` | — | Reproducibility |

---

## 3. Bounded Step-Load Ramp Results (Gateway mTLS `:9443`)

> **Important scope caveat:** During these runs, the gateway (`:9443` mTLS gRPC, `:8081` Prometheus `/metrics`) and ClickHouse (`:9000`) were live, while **`storage-writer` (`:8083`) was NOT running**. These runs therefore measure **gateway mTLS ingest acceptance throughput** in burst mode (`LOAD_TESTED`, `LOCAL_WINDOWS_PODMAN`), **not** end-to-end writer-to-ClickHouse persistence, sustained 120s hold, or 60s post-drain RSS/queue leak checks.

Commands executed:
```powershell
go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction 0.10 -hosts 20  -samples-per-batch 100 -batches-per-host 1  -workers 10 -min-rate 100  -gateway-addr 127.0.0.1:9443 -ca-cert ..\deploy\certs\ca.crt -ca-key ..\deploy\certs\ca.key -profile-stages -gateway-metrics-url http://127.0.0.1:8081/metrics -report-path ..\ai-workspace\scratch\scale-10.json
go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction 0.25 -hosts 50  -samples-per-batch 100 -batches-per-host 20 -workers 20 -min-rate 1000 -gateway-addr 127.0.0.1:9443 -ca-cert ..\deploy\certs\ca.crt -ca-key ..\deploy\certs\ca.key -profile-stages -gateway-metrics-url http://127.0.0.1:8081/metrics -writer-metrics-url= -report-path ..\ai-workspace\scratch\scale-25.json
go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction 0.50 -hosts 100 -samples-per-batch 100 -batches-per-host 20 -workers 40 -min-rate 1000 -gateway-addr 127.0.0.1:9443 -ca-cert ..\deploy\certs\ca.crt -ca-key ..\deploy\certs\ca.key -profile-stages -gateway-metrics-url http://127.0.0.1:8081/metrics -writer-metrics-url= -report-path ..\ai-workspace\scratch\scale-50.json
go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction 1.00 -hosts 200 -samples-per-batch 100 -batches-per-host 20 -workers 80 -min-rate 1000 -gateway-addr 127.0.0.1:9443 -ca-cert ..\deploy\certs\ca.crt -ca-key ..\deploy\certs\ca.key -profile-stages -gateway-metrics-url http://127.0.0.1:8081/metrics -writer-metrics-url= -report-path ..\ai-workspace\scratch\scale-100.json
```

| Step | JSON Artifact | Hosts | Workers | Accepted Samples | Elapsed | Burst Rate (metrics/sec) | Evidence Label | Outcome |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `10%` (`0.10`) | `ai-workspace/scratch/scale-10.json` | 20 | 10 | `2,000` | `730 ms` | `2,738.53` | `LOAD_TESTED` | `PASS` |
| `25%` (`0.25`) | `ai-workspace/scratch/scale-25.json` | 50 | 20 | `100,000` | `431 ms` | `231,759.16` | `LOAD_TESTED` | `PASS` |
| `50%` (`0.50`) | `ai-workspace/scratch/scale-50.json` | 100 | 40 | `200,000` | `578 ms` | `346,004.00` | `LOAD_TESTED` | `PASS` |
| `100%` (`1.00`) | `ai-workspace/scratch/scale-100.json` | 200 | 80 | `400,000` | `1.109 s` | `360,655.42` | `LOAD_TESTED` | `PASS` |

Notes:
- The `10%` (`0.10`) probe ran with 1 batch/host (`2,000` samples), so initial connection setup dominates elapsed time.
- Zero `FAIL_ZENVORA` outcomes occurred across all four steps; zero `gw_err`, `gw_rl`, `gw_budget`, or `gw_sink_err` were observed in Prometheus stage snapshots (`:8081/metrics`).
- Because `storage-writer` (`:8083`) was not running, ClickHouse end-to-end zero-drop count reconciliation (`-verify-clickhouse`) and 120s hold / 60s post-drain leak detection remain **`DEFERRED_TO_REAL_SERVER_VALIDATION`**.

---

## 4. Live ClickHouse Codec Benchmark (`LIVE_COMPOSE` / `LOCAL_INTEGRATION_TESTED`)

Commands executed against live `compose-clickhouse-1` (`clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora`):
```powershell
go -C tests run ./load -ch-bench -ch-bench-mode live -ch-bench-codec "ZSTD(1)" -ch-bench-rows 10000 -ch-bench-batch-size 1000 -ch-bench-json ..\ai-workspace\scratch\ch-bench.json
go -C tests run ./load -ch-bench -ch-bench-mode live -ch-bench-codec "LZ4"     -ch-bench-rows 10000 -ch-bench-batch-size 1000 -ch-bench-json ..\ai-workspace\scratch\ch-bench-lz4.json
```

From [`ai-workspace/scratch/ch-bench.json`](../../../ai-workspace/scratch/ch-bench.json) and [`ai-workspace/scratch/ch-bench-lz4.json`](../../../ai-workspace/scratch/ch-bench-lz4.json):

| Codec | Mode | Evidence Label | Rows | Uncompressed Bytes | Compressed Bytes on Disk | Compression Ratio | Compressed Bytes / Sample | Insert Rows/sec | Query p95 (ms) | Active Parts | Rollup Delta % |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ZSTD(1)` | `LIVE_COMPOSE` | `LOCAL_INTEGRATION_TESTED` | `10,000` | `560,000` | `69,674` | `8.04x` | **`6.97 B/sample`** | `14,483.88` | `213.27` | `10` | `1.82%` |
| `LZ4` | `LIVE_COMPOSE` | `LOCAL_INTEGRATION_TESTED` | `10,000` | `560,000` | `66,300` | `8.45x` | **`6.63 B/sample`** | `16,123.70` | `54.70` | `10` | `1.82%` |

Observations:
- Both codecs used `Delta(8)` on `timestamp`/`counter_value` and `Gorilla` on `value` (`Float64`), matching `storage/clickhouse/migrations/00001_init_telemetry.sql:17-28`.
- On this 10,000-row smooth-sine synthetic series, `LZ4` achieved slightly higher throughput (`16,123.70` vs `14,483.88 rows/s`), lower query p95 (`54.70 ms` vs `213.27 ms` — first-run ClickHouse page cache/CPU contention likely contributed to the `ZSTD(1)` p95 spike while `compose-clickhouse-1` was at `82.64%` CPU during pre-flight), and comparable compression (`6.63` vs `6.97 B/sample`). Production telemetry with higher entropy and mixed label cardinality will differ; re-run on staging Linux hardware before changing migration codecs.
- Existing table rollup reconciliation (`metrics_samples -> 1m/5m/1h`, `flows_raw -> 1m/5m`) showed `rollup_delta_pct = 1.82%` across pre-existing dev data in `compose-clickhouse-1` (above the `0.5%` strict check if run against active un-flushed dev partitions — worth verifying after quiescing writes on staging).

---

## 5. Normalized Unit Ratios Summary

| Unit Ratio | Measured Value | Evidence Label | Status / Caveat |
| --- | --- | --- | --- |
| `compressed bytes/sample` (`ZSTD(1)`) | **`6.97 B/sample`** (`69,674 B / 10,000 rows`) | `LOCAL_INTEGRATION_TESTED` | Measured live on `compose-clickhouse-1` (synthetic 10k rows, `Delta(8)` + `Gorilla`). |
| `compressed bytes/sample` (`LZ4`) | **`6.63 B/sample`** (`66,300 B / 10,000 rows`) | `LOCAL_INTEGRATION_TESTED` | Measured live on `compose-clickhouse-1` (synthetic 10k rows, `Delta(8)` + `Gorilla`). |
| `agent binary / idle RSS` | **`2.82 MiB` / `8.43 MiB`** | `LOCAL_INTEGRATION_TESTED` | Measured on Windows 11 release binary (`agent-core.exe`). |
| `CPU-ms/1k samples` | Not measured in this run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Requires Linux/staging cgroup CPU accounting across a sustained `120s` hold with `storage-writer` running. |
| `RSS MB/10k active series` | Not measured in this run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Requires high-cardinality `-series-target` churn run with `storage-writer` running and `post_drain` snapshot. |

---

## 6. Non-Extrapolation & Deferred Items

1. **No production capacity certification:** `LOCAL_WINDOWS_PODMAN` numbers reflect a single-machine burst test against stock `compose.yml` (`2,304.27 MiB`) limits without `storage-writer` or multi-node replication.
2. **Deferred to Linux / staging (`STAGING_LINUX_K8S`):**
   - Full-stack `storage-writer` + Kafka + ClickHouse zero-drop durability (`-verify-clickhouse`) across `10% -> 25% -> 50% -> 100%` with `30s` warmup, `120s` hold, and `60s` post-drain-to-baseline checks.
   - Multi-hour soak test (`-duration 24h`) and `CPU-ms/1k samples` / `RSS MB/10k active series` unit ratios.
   - Real multi-node HA, network physics, and customer-like high-entropy telemetry codec sizing.
3. **Linked Phase 56 references:** [`storage-benchmark-report.md`](./storage-benchmark-report.md), [`upgrade-and-rollback-guide.md`](./upgrade-and-rollback-guide.md), and [`tco-benchmark-methodology.md`](./tco-benchmark-methodology.md).
