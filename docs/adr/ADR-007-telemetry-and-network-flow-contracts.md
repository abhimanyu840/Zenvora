# ADR-007: Canonical Telemetry & Network Flow Contracts (`48-09`)

- **Status:** Accepted (Phase 48 architecture contract; runtime collectors and DDL rollout queued in Phases 49–51)
- **Date:** 2026-12-16
- **Requirements:** `48-09`, `D-02`, `D-05`
- **Baseline:** `ad2a0f7`
- **Contracts:** [metric.v1.schema.json](../../contracts/v1/metric.v1.schema.json), [log.v1.schema.json](../../contracts/v1/log.v1.schema.json), [event.v1.schema.json](../../contracts/v1/event.v1.schema.json), [flow-record.v1.schema.json](../../contracts/v1/flow-record.v1.schema.json)
- **Design Doc:** [telemetry-contracts.md](../architecture/phase-48/telemetry-contracts.md)
- **Related:** [ADR-005](ADR-005-target-local-first-tco-architecture.md), [ADR-008](ADR-008-ingestion-envelope-and-delivery-semantics.md), [ADR-013](ADR-013-local-first-storage-tiering-and-lite-parity.md)

## Context

Zenvora's live Protobuf ingestion contracts live under `proto/zenvora/ingest/v1/` (`ingest.proto`, `metrics.proto`, `logs.proto`, `events.proto`) and back ClickHouse tables in `storage/clickhouse/migrations/00001_init_telemetry.sql` and `00002_logs_events.sql`. Three gaps block replacement of IBM SevOne, LogicMonitor, and ScienceLogic SL1 (`D-02`, `48-CONTEXT.md:22`):

1. **No first-class network flow contract:** Neither `proto/zenvora/ingest/v1/ingest.proto:15-20` nor ClickHouse (`00001_init_telemetry.sql`, `00002_logs_events.sql`) defines NetFlow v9, IPFIX, or sFlow v5 records or edge 1-minute pre-aggregation windows.
2. **Incomplete SNMP / Syslog semantics:** `MetricSample` (`proto/zenvora/ingest/v1/metrics.proto:13-21`) supports `GAUGE` and `COUNTER` only, without explicit `Counter32`/`Counter64` wrap correction, `sysUpTime`/`ifCounterDiscontinuityTime` reset flags, or sub-minute `sample_interval_ms`. `LogRecord` (`logs.proto:17-23`) and `EventRecord` (`events.proto:7-15`) lack structured Syslog RFC 5424/3164 and SNMP Trap v1/v2c/v3 OID varbind mappings.
3. **Ambiguous distributed tracing scope:** OTLP ports (`:4317`/`:4318`) exist on the gateway, so operators and integrators need an explicit statement that trace ingestion is deferred out of Phase 48–51 rather than implicitly expected.

## Decision

1. **Lock four canonical v1 telemetry JSON Schemas under `contracts/v1/`:**
   - `metric.v1.schema.json`: Extends the live `MetricSample` (`metrics.proto:13-21`) semantics with `kind` (`gauge`, `counter`, `cumulative_counter`, `delta_counter`), `counter_width_bits` (`32 | 64`), `delta_value`, `sample_interval_ms` (`1000..86400000`), `counter_wrap_detected`, `counter_reset_detected`, and `snmp_discontinuity_time`. Enforces the hard label cap (`<= 16` labels, `<= 128` bytes/value per `AGENTS.md`).
   - `log.v1.schema.json`: Mirrors `LogRecord` (`logs.proto:17-23`) and ClickHouse `logs` (`00002_logs_events.sql:3-16`), adding optional structured `syslog` metadata for RFC 5424 / RFC 3164 (`udp_514`, `tcp_514`, `tls_6514`) and correlation-only `trace_id`/`span_id` placeholders.
   - `event.v1.schema.json`: Mirrors `EventRecord` (`events.proto:7-15`) and ClickHouse `events` (`00002_logs_events.sql:18-33`), adding `fingerprint`, optional `aggregation` (`raw` | `edge_1m_dedup`), and structured `snmp_trap` v1/v2c/v3 OID varbind mappings.
   - `flow-record.v1.schema.json`: Introduces first-class NetFlow v9, IPFIX, and sFlow v5 telemetry with `exporter_entity_id`, `exporter_ip`, `if_index_in/out`, IP 5-tuple, `bytes`, `packets`, `flow_count`, `tcp_flags`, `tos_dscp`, `src_asn/dst_asn`, `vrf_id`, `vlan_id`, `sample_rate`, `sampling_applied`, and edge 1m pre-aggregation window fields (`window_start`, `window_end`, `aggregation_mode`).
2. **Standardize sub-minute SNMP `GetBulk` counter wrap/delta handling:**
   - Collectors compute wrap-adjusted deltas using `Counter32` modulus `2^32` or `Counter64` modulus `2^64` **only** when `sysUpTime` increased and `ifCounterDiscontinuityTime` is unchanged; otherwise emit `counter_reset_detected = true` and `quality = "reset"` with `delta_value = null` (never emit negative spikes).
3. **Define target ClickHouse `network_flows` DDL specification (Phase 51 migration):**
   - Partitioned by `toYYYYMMDD(timestamp)`, ordered by `(tenant_id, exporter_entity_id, timestamp, dst_ip, dst_port)` with `Delta`+`ZSTD(1)` numeric codecs and 14d–30d hot TTL plus `network_flows_5m` (90d) and `network_flows_1h` (365d) rollups; cold archival goes to SeaweedFS Parquet+ZSTD (`ADR-013`).
4. **Explicitly defer distributed tracing (OTLP Traces):**
   - Zenvora Phase 48–51 does **not** ingest, store, or index OTLP spans/traces. Optional `trace_id`/`span_id` fields on `log.v1` are correlation-only passthrough metadata.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Encode flows as high-cardinality `metrics_samples` labels** | Violates the `<= 16` label budget and destroys ClickHouse compression and query performance (`ADR-002:68`, `ADR-013:31`). |
| **Forward raw unsampled NetFlow packets directly to ClickHouse in all deployments** | Inflates ingestion bandwidth and NVMe cost, defeating the 5×–10× TCO wedge (`D-05`). Optional `edge_1m` pre-aggregation preserves top-talker fidelity at far lower volume. |
| **Clamp negative SNMP counter deltas to zero without discontinuity checks** | Masks real counter wraps (`Counter32` wraps every ~34s on 1 Gbps links) and silently corrupts bandwidth charts. |
| **Add OTLP trace storage (`traces` table) in Phase 48** | Out of scope for the infrastructure/network/event-correlation wedge; splits focus and storage budget prematurely. |

## Consequences

- **Positive:** One canonical telemetry contract set powers host agents, Site Collectors, universal mappers, and third-party push webhooks identically across `lite` and `standard` profiles.
- **Positive:** `FlowRecord` + `edge_1m` pre-aggregation + `Delta`/`ZSTD` rollups provide SevOne/LogicMonitor-class network visibility without enterprise flow-license bloat.
- **Positive:** Sub-minute SNMP `GetBulk` wrap/reset rules eliminate phantom traffic spikes and negative deltas.
- **Trade-off:** Phase 51 must implement stateful per-`(source_instance_id, exporter, oid)` previous-counter tracking in the Site Collector for accurate wrap/reset detection.
- **Trade-off:** Distributed trace correlation remains metadata-only (`trace_id`/`span_id` on logs) until a dedicated tracing phase is approved.
