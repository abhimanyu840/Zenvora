# Phase 51: High-Frequency Network Telemetry, NetFlow/IPFIX/sFlow Collector, Edge Pre-Aggregation & ClickHouse/SeaweedFS Flow Tiering - Research

**Researched:** 2026-12-15
**Domain:** Network Flow Telemetry (NetFlow v5/v9, IPFIX, sFlow v5), Edge Pre-Aggregation, ClickHouse Hot/Warm + SeaweedFS Cold Tiering (IBM SevOne Replacement)
**Confidence:** HIGH (existing codebase primitives & architecture verified; protocol RFCs & Go/ClickHouse patterns grounded)

## Summary

Phase 51 implements high-frequency network flow telemetry ingestion, edge pre-aggregation, and tiered storage to replace IBM SevOne. The existing Zenvora codebase already provides the core collector runtime (`collectors/cmd/collectors/main.go`), bounded passive UDP listener patterns (`collectors/internal/snmptrap/listener.go:22-45`), per-source token-bucket rate limiting (`collectors/internal/ratelimit/limiter.go:13-20`), bounded on-disk FIFO buffering (`collectors/internal/sitebuf/buffer.go:15-23`), consistent-hash collector sharding (`collectors/internal/shard/`), Kafka/ClickHouse batch writing (`storage/cmd/writer/main.go`), and `tenant_id` RLS-enforced Postgres migrations (latest: `00022_phase50_profile_packs_autodiscovery.sql`).

**Primary recommendation:** Build a dedicated `collectors/internal/netflow` package (supporting NetFlow v5, NetFlow v9, IPFIX RFC 7011, and sFlow v5) with bounded per-source template LRU/TTL caches and an edge pre-aggregator (`flowagg`) that rolls up 5-tuple + interface + AS + QoS keys over configurable windows (default 10s/60s) with top-N / cardinality caps before emitting `MetricBatch` / `FlowBatch` envelopes over mTLS (`:9443`) to `gateway/` -> Kafka (`zenvora.flows.v1`) -> ClickHouse (`flows_raw` hot, `flows_1m`/`flows_5m` warm) -> SeaweedFS cold Parquet/JSONL.zst tiering.

---

## 1. Existing Codebase State & Reusable Primitives

| Component | Path & Line | Reusable Primitive / Current State |
|---|---|---|
| Collector entrypoint | `collectors/cmd/collectors/main.go:60-120` | mTLS gRPC dialer (`:9443`), `sitebuf.DiskBuffer` (64 MiB), `ratelimit.TargetLimiter`, `shard.ConsistentHashRing` |
| Bounded UDP listener pattern | `collectors/internal/snmptrap/listener.go:22-45` | `DefaultMaxPacketBytes = 65535`, `ratelimit.TargetLimiter`, bounded `QueueDepth = 1024`, strict `Config.TenantID` derivation (never from untrusted packet payload) |
| Disk buffer | `collectors/internal/sitebuf/buffer.go:15-23` | `DefaultMaxBytes = 64 << 20`, `DefaultMaxItemBytes = 4 << 20`, atomic `.rec` FIFO |
| Rate limiter | `collectors/internal/ratelimit/limiter.go:13-20` | Per-key `rate.Limiter` (`golang.org/x/time/rate`) with exponential backoff |
| Ingest proto | `proto/zenvora/ingest/v1/ingest.proto:10-37` | `Envelope` + `IngestBatchRequest` (metrics, logs, events, heartbeat) |
| ClickHouse migrations | `storage/clickhouse/migrations/` | `00001_init_telemetry.sql`, `00002_logs_events.sql` (next: `00003_flows.sql`) |
| Storage writer | `storage/cmd/writer/main.go:33-60` | `franz-go` consumer on `zenvora.metrics.v1,zenvora.logs.v1,zenvora.events.v1` -> `writer.BatchWriter` |
| Postgres migrations | `storage/postgres/migrations/` | Latest: `00022_phase50_profile_packs_autodiscovery.sql` (next: `00023_phase51_flow_policies.sql`) |
| Control plane routers | `api/app/routers/` | `metrics.py`, `topology.py`, `autodiscovery.py`, `profile_packs.py`, `storage_inventory.py`, `storage_sources.py` |
| Helm chart | `deploy/helm/zenvora/values.yaml:54-175` | `clickhouse`, `seaweedfs`, `collectors` blocks already parameterized |

---

## 2. Protocol & Data-Model Requirements

### Supported Flow Protocols
1. **NetFlow v5 (UDP, default `:2055`):** Fixed 24-byte header + 48-byte flow records (up to 30 records/packet). Big-endian; no templates.
2. **NetFlow v9 (UDP, default `:2055` / `:9995`):** Template-based (RFC 3954). Requires per-`(exporter_ip, source_id, template_id)` template cache. Supports Options Templates (sampling rate, exporter metadata).
3. **IPFIX (UDP/TCP/SCTP, default `:4739`, RFC 7011):** Version `0x000A`. Variable-length fields, enterprise-specific Information Elements (PEN), and per-`(exporter_ip, observation_domain_id, template_id)` template cache.
4. **sFlow v5 (UDP, default `:6343`):** Sampled packet headers (Ethernet/IPv4/IPv6/TCP/UDP) + interface counter samples. Requires L2/L3/L4 header dissection and multiplication by `sampling_rate` for byte/packet estimates.

### Security & Resource Bounds (`[HUMAN REVIEW]` required)
- **Bounded Template Cache:** Per-collector LRU cache capped at `MaxTemplates = 4096` with `TemplateTTL = 30m` to prevent memory exhaustion from spoofed template floods.
- **Packet & Queue Caps:** `MaxPacketBytes = 65535`, `QueueDepth = 4096` (drop-oldest or drop-newest with `DroppedQueue` counter, never OOM).
- **Per-Exporter Rate Limit:** `ratelimit.TargetLimiter` keyed by exporter IP before template parsing.
- **Tenant Isolation:** `tenant_id` and `site_id` derived strictly from collector `Config` / authenticated mTLS identity, never from untrusted packet fields.

---

## 3. Edge Pre-Aggregation & Cardinality Control

To achieve 5x–10x lower TCO than IBM SevOne without blowing up ClickHouse or Kafka:
- **Flow-Key Tuple:** `(tenant_id, site_id, exporter_ip, src_ip, dst_ip, src_port, dst_port, protocol, tos, input_if, output_if, src_as, dst_as)`.
- **Windowed Rollup (`flowagg`):** Bounded in-memory hash table (capped at `MaxActiveFlows = 100,000` per collector) flushed every `FlushInterval = 10s` (or `60s` for low-bandwidth sites).
- **Cardinality Guardrails:**
  - Ephemeral port collapsing: optional/configurable `CollapseEphemeralPorts` (ports `>= 32768` or `>= 49152` bucketed to `0` when `MaxActiveFlows` > 80% capacity).
  - Top-N / Overflow bucket: when `MaxActiveFlows` is reached, new tuples roll into an `__overflow__` summary bucket per `(exporter_ip, protocol)` so bandwidth totals remain accurate.
- **Sitebuf & mTLS:** Flushed `FlowBatch` / `MetricBatch` payloads are sent over mTLS `:9443` to `gateway/` and spooled to `sitebuf.DiskBuffer` on backpressure/disconnect.

---

## 4. ClickHouse Hot/Warm & SeaweedFS Cold Tiering

### ClickHouse Schema (`storage/clickhouse/migrations/00003_flows.sql`)
- **`flows_raw` (Hot, `MergeTree` / `ReplacingMergeTree`):**
  - `ORDER BY (tenant_id, site_id, exporter_ip, timestamp, src_ip, dst_ip)`
  - `PARTITION BY toYYYYMMDD(timestamp)`
  - `TTL timestamp + INTERVAL 7 DAY DELETE` (or `TO VOLUME 'warm'` then `DELETE` after 30d).
  - Codecs: `Delta, ZSTD` on `timestamp`, `Gorilla, ZSTD` / `ZSTD(1)` on `bytes`, `packets`, `flows_count`.
- **`flows_1m` & `flows_5m` (Warm Rollups, `SummingMergeTree` + `MaterializedView`):**
  - Aggregates `sum(bytes)`, `sum(packets)`, `sum(flows_count)` by `(tenant_id, site_id, exporter_ip, src_ip, dst_ip, dst_port, protocol, toStartOfMinute(timestamp))`.
  - `TTL timestamp + INTERVAL 90 DAY DELETE`.

### SeaweedFS Cold Tiering
- Scheduled or streaming cold-tier exporter in `storage/` (or ClickHouse S3 table engine / `INTO OUTFILE` / Go `parquet-go` or `jsonl.zst` archiver) writes partitioned flow archives to SeaweedFS S3 (`s3://zenvora-flows-cold/{tenant_id}/dt=YYYY-MM-DD/part-*.jsonl.zst` or `.parquet`).
- Postgres metadata table `flow_tier_archives` (in `00023_phase51_flow_policies.sql`) with `FORCE ROW LEVEL SECURITY` on `tenant_id` tracks cold archive manifests and retention policies.

---

## 5. Control Plane API, UI, Helm & CI Touchpoints

- **Postgres (`storage/postgres/migrations/00023_phase51_flow_policies.sql`):**
  - `flow_collector_configs` (exporter allowlists, sampling/aggregation window, ephemeral port policy) + `flow_tier_policies` (hot/warm/cold TTLs) with `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on `tenant_id`.
- **FastAPI (`api/app/routers/flows.py`):**
  - `GET /api/v1/flows/top-talkers` (queries `flows_1m` / `flows_raw` scoped by `tenant_id`)
  - `GET /api/v1/flows/conversations` (5-tuple + AS + interface breakdown)
  - `GET /api/v1/flows/exporters` & `PUT /api/v1/flows/policies` (RBAC-protected)
- **Helm (`deploy/helm/zenvora/`):**
  - Expose optional UDP/TCP flow ports (`2055/udp`, `4739/udp`, `6343/udp`) on `collectors` service when `collectors.flows.enabled: true`.

---

## 6. Recommended Plan Decomposition & Verification

### Wave Structure
1. **Wave 1 (Core Collector & Edge Aggregation):**
   - `51-01-PLAN.md`: `collectors/internal/netflow` (NetFlow v5/v9, IPFIX, sFlow v5 decoders + bounded template LRU/TTL cache + `flowagg` bounded pre-aggregator + unit tests).
   - `51-02-PLAN.md`: `proto/zenvora/ingest/v1/flows.proto` + `gateway/` flow ingest handler + `collectors/cmd/collectors/main.go` wiring.
2. **Wave 2 (Storage & Tiering):**
   - `51-03-PLAN.md`: `storage/clickhouse/migrations/00003_flows.sql` (`flows_raw`, `flows_1m`, `flows_5m`), `storage/cmd/writer/` `zenvora.flows.v1` consumer, and SeaweedFS cold archiver.
   - `51-04-PLAN.md`: `storage/postgres/migrations/00023_phase51_flow_policies.sql` (RLS) + `api/app/routers/flows.py` + Helm values/ports.

### Human-Review Gates (`AGENTS.md`)
- Bounded template LRU/TTL, packet size caps, per-exporter rate limiting, and `tenant_id` derivation in `collectors/internal/netflow`.
- `FORCE ROW LEVEL SECURITY` in `00023_phase51_flow_policies.sql` and `tenant_id` scoping in `api/app/routers/flows.py`.

### Verification Commands (Windows PowerShell 5.1)
```powershell
cd collectors; go test ./internal/netflow/...
cd ..\storage; go test ./clickhouse/... ./writer/...
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```
