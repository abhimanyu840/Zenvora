# ADR-013: Local-First Storage Tiering, TCO Placement & `lite`-Mode Parity (`48-17`)

- **Status:** Accepted (Phase 48 architecture contract; runtime changes queued in Phases 49–51)
- **Date:** 2026-12-16
- **Requirements:** `48-17`, `D-05`
- **Baseline:** `ad2a0f7`
- **Related:** [ADR-002](./ADR-002-storage-module-architecture.md), [gap-matrix.md](../architecture/phase-48/gap-matrix.md), [storage-and-query-ownership.md](../architecture/phase-48/storage-and-query-ownership.md), [data-lifecycle-and-retention.md](../architecture/phase-48/data-lifecycle-and-retention.md)

## Context

Zenvora operates across three deployment modes — Standalone, Aggregation, and Coexist Day 1 → Decommission Day 2 — competing against ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, and Moogsoft on a 5x–10x lower TCO target (`48-CONTEXT.md:9,29`).

Verified on-disk state across `storage/`, `gateway/`, and `deploy/helm/zenvora/`:
- ClickHouse hot tables already exist for `metrics_series`, `metrics_samples` (30d TTL, `Gorilla`/`Delta(8)`+`ZSTD(1)`), `metrics_1m` (90d), `metrics_5m` (180d), `metrics_1h` (365d) (`storage/clickhouse/migrations/00001_init_telemetry.sql:3-112`), plus `logs` and `events` (30d TTL, `ZSTD(1)`) (`storage/clickhouse/migrations/00002_logs_events.sql:3-33`). No `network_flows` tables or SeaweedFS cold-archive tiering DDL exist yet (`gap-matrix.md:40,43`).
- PostgreSQL migrations span `00001..00020` (`storage/postgres/migrations/`), enforcing `FORCE ROW LEVEL SECURITY` via `nullif(current_setting('app.tenant_id', true), '')::uuid` (`00019_storage_module_s0.sql:447-543`, draft pending `[HUMAN REVIEW]`).
- `gateway/internal/sink/sink.go:22-167` abstracts `KafkaSink` (`TopicMetrics = "zenvora.metrics.v1"`, `TopicLogs = "zenvora.logs.v1"`, `TopicEvents = "zenvora.events.v1"`) and `LiteSink` (direct write to `storage/writer.BatchWriter` without Kafka).
- **Verified config mismatch (Phase 49 fix):** `deploy/helm/zenvora/values-lite.yaml:12,23` and `deploy/helm/zenvora/templates/_helpers.tpl:116-122` emit `QUEUE_BACKEND=lite` (injected via `gateway.yaml:57-58` and `storage-writer.yaml:35-36`), whereas `gateway/internal/sink/sink.go:39-79` accepts only `"kafka"` or `"none"` and rejects any other value with `unsupported QUEUE_BACKEND`.
- `collectors/internal/shard/ring.go:7-18` still uses modulo FNV-1a (`h.Sum64() % uint64(shardCount)` at line `17`), not consistent hashing (`ADR-002:59-60`).

## Decision

1. **Local-first read path (hard rule):** Normal UI and API reads **must never** synchronously query external monitoring APIs (ServiceNow, Dynatrace, ManageEngine, vendor storage managers, or SNMP targets) for already-synced telemetry, inventory, alerts, or topology. External systems are contacted exclusively by asynchronous connectors/collectors on scheduled or webhook paths, or by explicit operator-triggered `test-connection` / live-probe actions executed on the site collector.
2. **Engine-by-workload storage placement:**
   - **ClickHouse (hot + rollups):** `metrics_series`, `metrics_samples`, `metrics_1m`, `metrics_5m`, `metrics_1h`, `logs`, `events`, and Phase 51 `network_flows` + `network_flows_5m` / `network_flows_1h` top-talker rollups (`Gorilla`+`ZSTD(1)` floats, `Delta`+`ZSTD(1)` timestamps/counters, `ZSTD(1)` strings).
   - **PostgreSQL + `pgvector` (`FORCE ROW LEVEL SECURITY`):** Entities, relationships, `entity_source_records`, incidents/`AlertEvent` lifecycle, suppression/correlation rules, `storage_*` inventory & health snapshots (`00019_storage_module_s0.sql:16-428`), sync checkpoints, profile packs, tenant RBAC, and immutable `audit_logs` (`00005_rca_resolution_enterprise.sql:88-100`).
   - **Valkey:** Ephemeral caches, rate-limit/session state, short-TTL query caches, SSE fanout coordination, and leader/lease coordination. Never authoritative for durable inventory, alerts, or telemetry.
   - **SeaweedFS (S3-compatible cold tier, `:8333`):** Cold Apache Parquet + `ZSTD` archives for aged `logs`, `events`, `network_flows`, and optional raw metrics/audit exports beyond hot ClickHouse TTLs (`deploy/helm/zenvora/values.yaml:116-126`). Disabled in `lite` profile by default (`values-lite.yaml:7-8`); optional S3-compatible external cold target permitted.
3. **TCO-first edge & compression policy:**
   - Site collectors keep the bounded `64 MiB` disk FIFO buffer (`collectors/internal/sitebuf/buffer.go:15-23`) and add optional **edge 1-minute flow/trap pre-aggregation** in Phase 51 before gateway transmission.
   - Upgrade `collectors/internal/shard/ring.go:17` from modulo FNV-1a to a consistent-hash ring with virtual nodes in Phase 50 for minimal reshuffle during multi-collector HA failover.
   - Enforce bounded label budgets (`DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128` in `mapper/profile.go:9-15`) and keep high-cardinality inventory (e.g., per-LUN metadata) in Postgres rather than ClickHouse labels (`ADR-002:68`).
4. **100% `lite`-mode contract parity (no Kafka required):**
   - `standard` (Kafka KRaft, `values.yaml:37-52`) and `lite` (direct `LiteSink` → `storage/writer.BatchWriter`, `values-lite.yaml:4-30`, `sink.go:144-160`) **must** accept the exact same `Envelope` wire schema, enforce identical `tenant_id` scoping, deterministic `series_id` UUIDv5 derivation (`storage/writer/writer.go:20`), label caps, validation errors, and query API responses.
   - Phase 49 must reconcile the `QUEUE_BACKEND` enum mismatch (`"lite"` in Helm templates vs. `"none"` in `gateway/internal/sink/sink.go:66`) by accepting `"lite"` as an alias for `"none"` (or standardizing both to `"lite"`).
   - Phase 49 must extend `LiteSink` / `storage/writer.BatchWriter` so every new `Envelope` payload added in Phases 49–51 (`FlowBatch`, `EntityBatch`) has a direct-write path before or alongside its Kafka topic (`zenvora.flows.v1`, `zenvora.entities.v1`).
5. **Single-node `lite` resource budget:** Baseline Helm footprint stays within `values-lite.yaml:13-93` totals (**800m CPU / 1,344 MiB RAM requested**; **5.25 CPU / 5.25 GiB RAM limits**; **17 GiB PVC** across ClickHouse `10Gi`, Postgres `5Gi`, Valkey `2Gi`). Adding SeaweedFS is opt-in and not required for `lite` startup.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Synchronous proxy reads to external tools on UI/API requests** | Couples Zenvora latency, uptime, and API rate limits to upstream tools; breaks Coexist-to-Decommission independence and air-gapped operation. |
| **Mandatory Kafka in `lite` deployments** | Adds 3× broker JVMs (`values.yaml:40-52`, `3 GiB–6 GiB` RAM + `60 GiB` disk in standard HA) and violates `D-05` single-node TCO/parity wedge. |
| **Store raw logs/flows indefinitely in hot ClickHouse NVMe** | Linearly inflates hot storage cost; cold Parquet+`ZSTD` on SeaweedFS preserves audit/forensic retention at object-store cost. |
| **Store authoritative alert/entity state in Valkey or ClickHouse** | Valkey is ephemeral; ClickHouse lacks transactional row-level updates and Postgres `FORCE ROW LEVEL SECURITY` guarantees. |

## Consequences

- **Positive:** Predictable, low-latency, air-gap-safe local reads decoupled from upstream monitoring vendors.
- **Positive:** Clear compression and tiering boundary directly supports 5x–10x TCO reduction versus SL1/LogicMonitor/SevOne/BigPanda/Moogsoft.
- **Positive:** Identical data and query contracts across `lite` and `standard` allow seamless promotion from single-node pilot to clustered production.
- **Trade-off:** External source sync lag is visible rather than hidden behind live passthrough reads; UI/API must expose freshness metadata (`last_success_at`, `observed_at`, `sync_status`).
- **Trade-off:** `lite` mode trades Kafka's multi-hour durable replay buffer for local backpressure + edge `sitebuf` (`64 MiB`) disk buffering and bounded retries.
