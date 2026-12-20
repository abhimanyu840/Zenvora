# Storage & Query Ownership Contract (`48-17`)

**Date:** 2026-12-16  
**Plan:** `48-04-PLAN.md` (Wave 2, Requirement `48-17`)  
**Decision Reference:** [ADR-013](../../adr/ADR-013-local-first-storage-tiering-and-lite-parity.md)  
**Baseline:** `ad2a0f7` (`zenvora` naming; Postgres migrations `00001..00020`, ClickHouse migrations `00001..00002`)

---

## 1. Data Ownership & Storage Placement Matrix

Every Zenvora data class has **one authoritative store**. Cross-store copies (caches, materialized rollups, search indexes, cold exports) are strictly derived.

| Data Class | Authoritative Store | Current Schema / Path | Hot Codec / Indexing | Derived / Cold Tier | Tenant Isolation |
|---|---|---|---|---|---|
| Metric series catalog | ClickHouse | `metrics_series` (`00001_init_telemetry.sql:3-15`) | `ReplacingMergeTree(updated_at)`, `ORDER BY (tenant_id, metric_name, series_id)` | Derived from `Envelope_Metrics` | Leading `tenant_id` key + API filter |
| Raw metric samples | ClickHouse | `metrics_samples` (`00001_init_telemetry.sql:17-28`) | `Delta(8)+ZSTD(1)` ts/counter, `Gorilla+ZSTD(1)` float | `metrics_1m`/`5m`/`1h` (`:30-112`) | Leading `tenant_id` key + API filter |
| Metric rollups (`1m`/`5m`/`1h`) | ClickHouse | `metrics_1m`, `metrics_5m`, `metrics_1h` (`00001_init_telemetry.sql:30-112`) | `AggregatingMergeTree`, `Delta(4)+ZSTD(1)` | Optional SeaweedFS Parquet export | Leading `tenant_id` key + API filter |
| Logs | ClickHouse | `logs` (`00002_logs_events.sql:3-16`) | `Delta(8)+ZSTD(1)` ts, `ZSTD(1)` body | SeaweedFS Parquet+`ZSTD` (Phase 51) | Leading `tenant_id` key + API filter |
| Raw operational events | ClickHouse | `events` (`00002_logs_events.sql:18-33`) | `Delta(8)+ZSTD(1)` ts, `ZSTD(1)` summary | SeaweedFS Parquet+`ZSTD` (Phase 51) | Leading `tenant_id` key + API filter |
| Network flows (IPFIX/NetFlow/sFlow) | ClickHouse (**Phase 51 target**) | Missing today (`gap-matrix.md:40`) — target `network_flows`, `network_flows_5m`, `network_flows_1h` | `Delta+ZSTD` ts/bytes/packets, `LowCardinality` proto/action, top-talker `AggregatingMergeTree` | SeaweedFS Parquet+`ZSTD` (`flows/` prefix) | Leading `tenant_id` key + API filter |
| Entities & relationships | PostgreSQL | `entities`, `entity_relationships` (`00001_init_core.sql:71-93`) | B-tree unique keys; recursive CTE BFS (`ai/correlation/engine.py:1-60`) | Valkey short-TTL topology cache | `FORCE ROW LEVEL SECURITY` |
| Source records & merges | PostgreSQL | `entity_source_records`, `entity_merge_links` (`00005_rca_resolution_enterprise.sql:18-28`) | Unique key (Phase 49 adds `source_instance_id`) | None | `FORCE ROW LEVEL SECURITY` |
| Storage inventory, health & overrides | PostgreSQL | 14 `storage_*` tables (`00019_storage_module_s0.sql:16-428`, `[HUMAN REVIEW]`) | `CHECK` bounds (`raw_attrs <= 4096 B`, `diff_json <= 8192 B`) | Append-only `storage_change_events` (`:357-372`) | `FORCE ROW LEVEL SECURITY` |
| Incidents, `AlertEvent` lifecycle & rules | PostgreSQL | `incidents` (`00001_init_core.sql`), `00011..00012`; Phase 52 adds open-box correlation tables | Relational indexes + fingerprint dedup key | Cold event history in ClickHouse/SeaweedFS | `FORCE ROW LEVEL SECURITY` |
| Sync checkpoints, sources & profile packs | PostgreSQL | `storage_sources`, `storage_profile_packs` (`00019_storage_module_s0.sql:33-107`) | `secret_ref` only; Ed25519 signature metadata | Vault KVv2 (`collectors/internal/vault/provider.go`) | `FORCE ROW LEVEL SECURITY` |
| Audit trail | PostgreSQL | `audit_logs` (`00005_rca_resolution_enterprise.sql:88-100`) | Immutable via `prevent_audit_log_mutation()` trigger | Optional SeaweedFS WORM Parquet export | `FORCE ROW LEVEL SECURITY` |
| Ephemeral state (cache, SSE, rate limits, leases) | Valkey | `:6379` (`deploy/helm/zenvora/values.yaml:97-114`) | In-memory with mandatory TTL; key prefix `t:{tenant_id}:...` | Never authoritative; rebuildable | Key-prefixed by `tenant_id` |
| Cold archives & exports | SeaweedFS (S3) | `:8333` (`values.yaml:116-126`) | Apache Parquet + `ZSTD`, partitioned `tenant_id/signal/dt=YYYY-MM-DD/` | N/A (terminal tier) | Bucket/prefix isolated by `tenant_id` |

> **High-cardinality rule (`ADR-002:68`):** Per-object inventories (LUNs, ports, interfaces, volumes, BGP peers) live in PostgreSQL snapshots. Only bounded metrics (`<= 16` labels, `<= 128 B` value per `mapper/profile.go:9-15`) enter ClickHouse.

---

## 2. Local-First Read Path (No External Fanout)

Normal UI and API reads **must** resolve entirely against local Zenvora stores (Valkey → PostgreSQL / ClickHouse, and async-rehydrated SeaweedFS for cold queries).

```mermaid
flowchart LR
    UI["React 19 MFE<br/>ui/packages/"] --> API["FastAPI Control Plane<br/>api/app/routers/ (19 routers)"]
    API --> VK["Valkey Cache<br/>short TTL / SSE"]
    API --> PG["PostgreSQL + pgvector<br/>FORCE RLS (entities, alerts,<br/>inventory, checkpoints)"]
    API --> CH["ClickHouse<br/>metrics_* / logs / events /<br/>network_flows (5m/1h)"]
    API -. "async cold query job<br/>(explicit window > hot TTL)" .-> SW["SeaweedFS S3 :8333<br/>Parquet + ZSTD"]

    Ext["External Tools & Devices<br/>(ServiceNow, Dynatrace,<br/>ManageEngine, Arrays, SNMP)"] -. "BLOCKED on normal<br/>UI/API read path" .x API
    Ext -->|"async poll / webhook"| Conn["Collectors & Connectors<br/>collectors/ + connectors/"]
    Conn -->|"canonical ingest"| GW["Gateway :9443 / :4317 / :4318"]
    GW --> PG
    GW --> CH
```

### Query Contract Rules

1. **No synchronous upstream calls:** `GET` endpoints serving dashboards, hosts, storage inventory, metrics, logs, events, flows, alerts, or topology **never** call ServiceNow, Dynatrace, ManageEngine, vendor storage APIs, or SNMP agents.
2. **Freshness metadata is mandatory:** API responses returning synced entities or metrics include `observed_at` / `last_success_at` (or `source_health` state: `healthy`, `degraded`, `stale`, `credential_error`, `unreachable`) so operators immediately distinguish stale data from missing data.
3. **Rollup-aware routing:**
   - Metric queries `<= 24h` window: `metrics_samples` or `metrics_1m` (resolution-dependent).
   - Metric queries `> 24h` and `<= 30d`: `metrics_1m` or `metrics_5m`.
   - Metric queries `> 30d` and `<= 365d`: `metrics_5m` or `metrics_1h`.
   - Flow top-talker queries: `network_flows_5m` (`<= 30d`) and `network_flows_1h` (`<= 180d`), falling back to raw `network_flows` only for bounded short forensic windows (`<= 24h`).
4. **Cold-tier read safety:** Queries spanning beyond hot ClickHouse TTL return a bounded `202 Accepted` async export/query job reading SeaweedFS Parquet partitions — never blocking FastAPI workers.
5. **Tenant predicate enforcement:** Every ClickHouse query **must** bind `tenant_id = {tenant_id:UUID}` explicitly (ClickHouse has no Postgres-style `FORCE RLS`). Every Postgres transaction **must** set `app.tenant_id`.
6. **Live probe exception:** Explicit operator actions (`POST .../test-connection`) are rate-limited, RBAC-gated, and routed asynchronously to the site collector — never executed from the browser or central API against private networks (`ADR-002:70`).

---

## 3. Single-Node `lite` Mode Parity & Resource Budget (No Kafka)

Both `standard` and `lite` profiles share the exact same `gateway/internal/sink.Sink` interface (`gateway/internal/sink/sink.go:22-26`):

```mermaid
flowchart TB
    subgraph Standard["standard profile (Kafka KRaft)"]
        GWS["Gateway :9443/:4317/:4318"] --> KS["KafkaSink (sink.go:83)<br/>zenvora.{metrics,logs,events}.v1"]
        KS --> K["Kafka KRaft 4.3.2 (3 replicas)<br/>values.yaml:37-52"]
        K --> SWW["storage-writer<br/>consumerGroup zenvora-writer-v1"]
        SWW --> CH1["ClickHouse + SeaweedFS cold tier"]
    end

    subgraph Lite["lite profile (No Kafka)"]
        GWL["Gateway :9443/:4317/:4318"] --> LS["LiteSink (sink.go:144)<br/>direct WriteEnvelopes()"]
        LS --> BW["storage/writer.BatchWriter<br/>UUIDv5 series_id (writer.go:20)"]
        BW --> CH2["ClickHouse (single node)<br/>optional external S3 cold tier"]
    end
```

### Verified Resource Budget (`deploy/helm/zenvora/values-lite.yaml:1-93`)

| Component | Replicas | CPU Req / Limit | Memory Req / Limit | Persistent Volume | Notes |
|---|---|---|---|---|---|
| `kafka` | 0 (`enabled: false`, `:4-5`) | `0` / `0` | `0` / `0` | `0` | Disabled in `lite` |
| `seaweedfs` | 0 (`enabled: false`, `:7-8`) | `0` / `0` | `0` / `0` | `0` | Optional external S3 compatible |
| `gateway` (`queueBackend: lite`, `:12`) | 1 | `100m` / `500m` | `128Mi` / `512Mi` | `0` | Direct `LiteSink` writer |
| `storageWriter` (`queueBackend: lite`, `:23`) | 1 | `100m` / `500m` | `128Mi` / `512Mi` | `0` | Embedded/sidecar parity |
| `collectors` | 1 | `50m` / `250m` | `64Mi` / `256Mi` | `sitebuf` `64 MiB` cap (`buffer.go:15-23`) | Edge FIFO buffer |
| `clickhouse` | 1 | `250m` / `2` | `512Mi` / `2Gi` | `10Gi` (`:44`) | Hot + `1m`/`5m`/`1h` rollups |
| `postgres` | 1 | `100m` / `1` | `256Mi` / `1Gi` | `5Gi` (`:55`) | `FORCE RLS` + `pgvector` |
| `valkey` | 1 | `50m` / `250m` | `64Mi` / `256Mi` | `2Gi` (`:66`) | Cache/SSE/leases |
| `api` | 1 | `100m` / `500m` | `128Mi` / `512Mi` | `0` | FastAPI control plane |
| `ui` | 1 | `50m` / `250m` | `64Mi` / `256Mi` | `0` | Static React 19 MFEs |
| **Total (`lite`)** | **8 pods** | **`800m` / `5.25`** | **`1,344 MiB` / `5.25 GiB`** | **`17 GiB`** | Compare vs. standard Kafka 3× (`1.5`–`6` CPU, `3`–`6 GiB` RAM, `60 GiB` PVC alone) |

*(Measured directly by summing `values-lite.yaml:10-93` CPU/memory/PVC fields.)*

### Parity Checklist & Verified Drift

| Contract Guarantee | `standard` (Kafka) | `lite` (No Kafka) | Status on Disk |
|---|---|---|---|
| Identical `Envelope` protobuf & HTTP validation | Yes | Yes | Verified via shared `gateway/` front-end |
| Identical `tenant_id` & deterministic UUIDv5 `series_id` | Yes | Yes | Verified (`storage/writer/writer.go:20`) |
| Identical bounded mapper & label caps (`16` labels / `128 B`) | Yes | Yes | Verified (`mapper/profile.go:9-15`) |
| Identical `QUEUE_BACKEND` env value | `"kafka"` | **MISMATCH** | `values-lite.yaml:12,23` & `_helpers.tpl:118` emit `"lite"`, but `gateway/internal/sink/sink.go:66,78` accepts only `"none"` → **Phase 49 fix** |
| Identical `FlowBatch` / `EntityBatch` sink routing | Planned (`zenvora.flows.v1`, `zenvora.entities.v1`) | Planned (`LiteSink` direct write) | Phase 49–51 rollout requirement |
| Backpressure behavior | Kafka topic lag + `429` budget limiter | `LiteSink` write latency + `429` budget limiter + edge `sitebuf` (`64 MiB`) | Documented contract difference (no durable broker replay in `lite`) |
