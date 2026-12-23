# Zenvora TCO & Benchmark Methodology (Phase 57 / Work Package `49-28`)

> **Baseline commit:** `e4cd2d8` (`feat(phase-56): implement storage recovery, bounded reads, schema compat, and ops diagnostics [HUMAN REVIEW]`)  
> **Scope:** Reproducible benchmark methodology, 5-component TCO equation, shared 8-label evidence taxonomy, and 3-outcome classification matrix for Zenvora `lite` and `distributed` (`standard`) profiles.

---

## 1. Five-Component TCO Equation

Total Cost of Ownership is modeled consistently across both deployment profiles (`lite` and `distributed`) and host tiers (`50`, `1,000`, and `10,000` hosts):

```text
TCO = licensing + hardware + storage + WAN + operations
```

| Component | Definition | `lite` Profile | `distributed` (`standard`) Profile |
| --- | --- | --- | --- |
| **Licensing** | Annual software license / subscription fees (Zenvora self-hosted vs commercial observability/AIOps platforms). | Self-hosted ($0 software license; support/ops tracked separately). | Self-hosted ($0 software license; support/ops tracked separately). |
| **Hardware** | Compute and RAM required for ingestion, storage, query, control plane, and collectors. | Single-node stack: ClickHouse, PostgreSQL, Valkey (no Kafka, no SeaweedFS). | Full stack: Kafka KRaft, ClickHouse, PostgreSQL+pgvector, Valkey, SeaweedFS. |
| **Storage** | Hot/warm ClickHouse disk (codec-dependent) + cold object storage (SeaweedFS Apache-2.0 S3) + backup/snapshot overhead. | Local disk retention + optional cold archive. | ClickHouse hot/warm + SeaweedFS S3 cold archive for flows/logs. |
| **WAN** | Site-to-hub egress bytes after edge pre-aggregation (`flowagg`), protobuf framing, and gzip compression (`sitebuf`). | Single-site / low-WAN footprint. | Multi-site collectors shipping over constrained WAN links. |
| **Operations** | Engineering/admin hours for upgrades, capacity tuning, backup/restore, incident triage, and security maintenance. | Lower operational overhead (fewer moving parts). | Higher operational overhead (Kafka/SeaweedFS quorum & scaling). |

> Competitor pricing confidence follows a 3-label scheme (`PUBLICLY_VERIFIED`, `ESTIMATED`, `UNKNOWN`). Vendors without verifiable public rate cards are modeled with **breakeven thresholds** instead of guessed point prices (implemented in `scripts/tco_calculator.py`, Plan 57-04).

---

## 2. Shared Evidence Taxonomy (8 Labels)

All Phase 57 scripts, JSON reports, and markdown docs use exactly one consistent 8-label taxonomy:

| Label | Meaning |
| --- | --- |
| `UNIT_TESTED` | Verified by isolated unit tests with mocked or in-memory dependencies. |
| `CONTRACT_TESTED` | Verified against frozen schemas, fixtures, or cross-service wire contracts (including local `MockServiceNowServer`). |
| `LOCAL_INTEGRATION_TESTED` | Verified locally against real running services (Podman Compose ClickHouse, Postgres, SeaweedFS, Kafka, Valkey). |
| `SIMULATED` | Verified with synthetic or in-process fault injection (e.g., 50 ms RTT / 5% loss in Go, or `compress/flate` codec proxy) that does not reproduce real network/storage physics. |
| `LOAD_TESTED` | Verified under sustained, burst, overload, or drain load runs with recorded hardware and limit metadata. Local Windows runs pair this label with `environment: "LOCAL_WINDOWS_PODMAN"` (staging/prod sibling: `"STAGING_LINUX_K8S"`). |
| `SECURITY_REVIEWED` | Reviewed by an independent non-author reviewer (automated/AI in Phase 57; human security sign-off remains deferred). |
| `LIVE_SYSTEM_TESTED` | Verified on a deployed multi-node or staging environment with live integrations. |
| `DEFERRED_TO_REAL_SERVER_VALIDATION` | Not executed locally; tracked in `docs/validation/real-server-validation-register.md` until Linux, staging, hardware, or human access is available. |

---

## 3. Benchmark Outcome Classification (3 Outcomes)

Every load or storage benchmark step is classified by `tests/load/main.go:ClassifyOutcome` into one of three outcomes:

| Outcome | Trigger | Action |
| --- | --- | --- |
| `PASS` | Meets correctness, tenant isolation, bounded-resource, and expected behavior criteria under recorded limits. | Record evidence, raw JSON path, and normalized unit ratios. |
| `FAIL_ZENVORA` | Wrong data, missing events, tenant leakage, broken retry/buffering/backpressure, **monotonic post-drain RSS/queue growth > 5% across `25% -> 50%`**, query failure, corruption, crash, or reproducible failure within documented limits. | Investigate and fix before advancing release gates. |
| `INCONCLUSIVE_HOST_LIMIT` | WSL2 OOM, host I/O or loopback saturation, or host resource contention — confirmed only after clean `25%` / `50%` drain checks and inspecting container/service metrics. | Document and defer to Linux/staging; **never** publish as a Zenvora limit. |

---

## 4. Reproducible 3-Script Execution Protocol

Phase 57 uses a consolidated 3-script toolchain (no separate `sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`, or `resource-budgets.json`):

1. **Pre-flight agent footprint (outside measurement loops):**
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1 -SkipBuild -JsonOut ai-workspace\scratch\footprint.json
   ```
   Captures release binary size (`<= 7 MiB`), idle `WorkingSet64` (`<= 10 MiB`), `PrivateMemorySize64`, SHA-256, and `git_head`. Passing `-SkipBuild` ensures Rust compilation never skews CPU/disk telemetry.

2. **Pre-flight environment snapshot:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\collect-bench-env.ps1 -JsonOut ai-workspace\scratch\bench-env.json -ComposeFiles deploy\compose\compose.yml,deploy\compose\compose.bench.yml -Profile standard
   ```
   Records `environment: "LOCAL_WINDOWS_PODMAN"`, host CPU/RAM, `.wslconfig` / default 50% WSL2 RAM limit, merged Compose `total_mem_limit_mb`, `wsl2_ram_headroom_ok` (`<= 0.85 * wsl2_mem_limit_mb`), and per-container `podman stats --no-stream --format json` snapshots.

3. **Bounded step-load ramp + ClickHouse codec benchmark (`tests/load/main.go`):**
   - **Step-load ramp (`10% -> 25% -> 50% -> 100%`)** via `go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction <f> -report-path ..\ai-workspace\scratch\scale-<pct>.json`.
   - **Target full-stack profile cycle:** bounded knee probe, `30s` warmup, `120s` hold, and post-drain-to-baseline (max `60s`) per step to evaluate `DetectPostDrainLeak` (`> 5%` monotonic growth across `25% -> 50%` triggers `FAIL_ZENVORA`).
   - **ClickHouse codec comparison** via `go -C tests run ./load -ch-bench -ch-bench-mode live -ch-bench-codec "ZSTD(1)"|"LZ4" -ch-bench-json ..\ai-workspace\scratch\ch-bench.json` (creates and drops a temporary table `zenvora_bench_codec_<unixnano>` without touching migrations; falls back to `-ch-bench-mode simulated` labeled `SIMULATED` when ClickHouse is unreachable).

---

## 5. Measured vs Modeled Telemetry Signals

| Signal | Phase 57 Status | How Covered |
| --- | --- | --- |
| **Metrics** | **Measured** (`LOAD_TESTED`, `LOCAL_WINDOWS_PODMAN`) | `tests/load/main.go` mTLS gRPC ingest against live gateway (`:9443`) + Prometheus stage scrape (`:8081`). |
| **ClickHouse Codecs** | **Measured** (`LOCAL_INTEGRATION_TESTED`, `LIVE_COMPOSE`) | `tests/load/ch_benchmark.go` live `ZSTD(1)` and `LZ4` runs against `compose-clickhouse-1` (`:9000`). |
| **Flows (`flowagg` + `sitebuf`)** | Measured in Plan 57-03 | `collectors/internal/wanbench` & `collectors/cmd/wan-bench` (decomposed tuple collapse, protobuf, gzip ratios). |
| **SNMP Traps** | Measured in Plan 57-03 | Clear/recovery pair preservation & dedup ratio proof. |
| **Logs** | **Modeled** | Extrapolated in TCO calculator from documented `00002_logs_events.sql` codecs (`ZSTD(1)`) and retention TTL (`30 DAY`). |
| **Events** | **Modeled** | Extrapolated in TCO calculator from `00002_logs_events.sql` (`ZSTD(1)`, `30 DAY`). |
| **Traces** | **Modeled** | Extrapolated in TCO calculator from `00004_otel_traces.sql` (`Delta(8)/T64/ZSTD(1)`, `7 DAY`). |

---

## 6. Related Phase 56 Documentation (Linked, Not Duplicated)

- **ClickHouse schema codecs, TTL inventory, and SeaweedFS Apache-2.0 cold-archive design:** [`storage-benchmark-report.md`](./storage-benchmark-report.md)
- **Backup, restore, and rollback guide (fixed `metrics_samples`, `logs`, `events`, `flows_raw`, `otel_traces` table names):** [`upgrade-and-rollback-guide.md`](./upgrade-and-rollback-guide.md)
- **Phase 57 measured local resource budgets & unit ratios:** [`capacity-guidance.md`](./capacity-guidance.md)
- **Real-server validation register (deferred Linux/staging/human gates):** [`../../validation/real-server-validation-register.md`](../../validation/real-server-validation-register.md)
