# Canonical Telemetry & Network Flow Contracts (`48-09`)

- **ADR:** [ADR-007](../../adr/ADR-007-telemetry-and-network-flow-contracts.md)
- **Schemas:**
  - [metric.v1.schema.json](../../../contracts/v1/metric.v1.schema.json)
  - [log.v1.schema.json](../../../contracts/v1/log.v1.schema.json)
  - [event.v1.schema.json](../../../contracts/v1/event.v1.schema.json)
  - [flow-record.v1.schema.json](../../../contracts/v1/flow-record.v1.schema.json)
- **Live Proto Baseline:** `proto/zenvora/ingest/v1/{ingest,metrics,logs,events}.proto`
- **Live ClickHouse Baseline:** `storage/clickhouse/migrations/00001_init_telemetry.sql`, `00002_logs_events.sql`

## 1. Metric Contract & Sub-Minute SNMP `GetBulk` Rules

Canonical metrics map directly to `metrics_series` and `metrics_samples` (`storage/clickhouse/migrations/00001_init_telemetry.sql:3-28`):

| Field | Proto (`metrics.proto`) | ClickHouse (`00001`) | Notes |
|---|---|---|---|
| `metric_name` | `metric_name = 1` | `LowCardinality(String)` | Max 128 chars |
| `unit` | `unit = 2` | `LowCardinality(String)` | Canonical unit (`bytes`, `bps`, `percent`, `seconds`) |
| `kind` | `kind = 3` (`MetricKind`) | `LowCardinality(String)` | `gauge`, `counter`, `cumulative_counter`, `delta_counter` |
| `labels` | `labels = 4` | `Map(LowCardinality(String), String)` | Hard cap: `<= 16` keys, `<= 128` bytes/value |
| `timestamp` | `timestamp = 5` | `DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1))` | RFC 3339 UTC |
| `value` | `value = 6` | `Float64 CODEC(Gorilla, ZSTD(1))` | Required for gauges and derived rates |
| `counter_value` | `counter_value = 7` | `UInt64 CODEC(Delta(8), ZSTD(1))` | Raw monotonic reading |

### SNMP `GetBulk` Counter32/Counter64 Wrap & Reset Rules

Sub-minute polling (`sample_interval_ms` between `1000` and `60000`, e.g., `10000` ms or `15000` ms) requires deterministic wrap/reset handling at the Site Collector before emitting `MetricSample`:

1. Maintain per-`(tenant_id, source_instance_id, exporter_entity_id, oid, index)` state: `(prev_raw, prev_ts, prev_sys_uptime, prev_discontinuity_time)`.
2. **Discontinuity / Reset Check (always runs first):**
   - If `sysUpTime < prev_sys_uptime` OR `ifCounterDiscontinuityTime != prev_discontinuity_time`:
     - Emit `counter_reset_detected = true`, `quality = "reset"`, `delta_value = null`, and update baseline state. Never emit a negative delta.
3. **Normal Increment:**
   - If `curr_raw >= prev_raw`: `delta_value = curr_raw - prev_raw`, `counter_wrap_detected = false`.
4. **Counter Wrap Correction:**
   - If `curr_raw < prev_raw` and no reset occurred:
     - For `counter_width_bits = 32`: `delta_value = (2^32 - prev_raw) + curr_raw`.
     - For `counter_width_bits = 64`: `delta_value = (2^64 - prev_raw) + curr_raw`.
     - Emit `counter_wrap_detected = true`, `quality = "wrap_corrected"`.
     - Sanity guard: if implied rate exceeds interface `ifHighSpeed` by >10x, mark `quality = "suspect"` and drop derived spike.
5. **Derived Rate:** `rate_per_sec = delta_value / ((curr_ts - prev_ts) / 1000.0)`.

## 2. Log Contract & Syslog RFC 5424 / RFC 3164 Mapping

Canonical logs map to `logs` (`storage/clickhouse/migrations/00002_logs_events.sql:3-16`).

| Syslog Severity Code | Name | Canonical `severity` | Proto `LogSeverity` |
|---|---|---|---|
| `0` | Emergency | `fatal` | `LOG_SEVERITY_FATAL (6)` |
| `1` | Alert | `fatal` | `LOG_SEVERITY_FATAL (6)` |
| `2` | Critical | `error` | `LOG_SEVERITY_ERROR (5)` |
| `3` | Error | `error` | `LOG_SEVERITY_ERROR (5)` |
| `4` | Warning | `warn` | `LOG_SEVERITY_WARN (4)` |
| `5` | Notice | `info` | `LOG_SEVERITY_INFO (3)` |
| `6` | Informational | `info` | `LOG_SEVERITY_INFO (3)` |
| `7` | Debug | `debug` | `LOG_SEVERITY_DEBUG (2)` |

Supported Site-Collector transports: `udp_514`, `tcp_514`, and `tls_6514` (preferred in enterprise/zero-trust segments). Parsed RFC 5424 fields populate `syslog.{rfc, facility, syslog_severity, hostname, app_name, proc_id, msg_id, transport, structured_data}`.

## 3. Event Contract & SNMP Trap OID-to-Event Mapping

Canonical events map to `events` (`storage/clickhouse/migrations/00002_logs_events.sql:18-33`).

| SNMP Trap OID / Generic Trap | Canonical `event_type` | Default `severity` | Required Varbinds / Attributes |
|---|---|---|---|
| `1.3.6.1.6.3.1.1.5.1` (`coldStart`) | `device.reboot.cold` | `warning` | `agent_ip`, `uptime_ticks` |
| `1.3.6.1.6.3.1.1.5.2` (`warmStart`) | `device.reboot.warm` | `warning` | `agent_ip`, `uptime_ticks` |
| `1.3.6.1.6.3.1.1.5.3` (`linkDown`) | `network.link.down` | `major` | `ifIndex`, `ifAdminStatus`, `ifOperStatus` |
| `1.3.6.1.6.3.1.1.5.4` (`linkUp`) | `network.link.up` | `cleared` | `ifIndex`, `ifAdminStatus`, `ifOperStatus` |
| `1.3.6.1.6.3.1.1.5.5` (`authenticationFailure`) | `security.snmp.auth_failure` | `warning` | `agent_ip` |
| Vendor enterprise traps | Profile-pack mapped (`universal-profile-pack.v1`) | Pack-defined | Preserved in `snmp_trap.varbinds[]` (max 64) |

Repetitive trap storms at the Site Collector may be folded using `aggregation = { aggregation_mode: "edge_1m_dedup", window_start, window_end, repeat_count }` keyed by deterministic `fingerprint`.

## 4. `FlowRecord` Contract & Draft ClickHouse `network_flows` DDL (Phase 51)

`flow-record.v1.schema.json` standardizes NetFlow v9, IPFIX, and sFlow v5 telemetry with edge 1-minute pre-aggregation fields:
- `window_start`, `window_end`, `aggregation_mode` (`raw` | `edge_1m`), `flow_count`
- `exporter_entity_id`, `exporter_ip`, `if_index_in`, `if_index_out`, `direction`
- 5-tuple: `src_ip`, `dst_ip`, `src_port`, `dst_port`, `ip_protocol`
- Counters & metadata: `bytes`, `packets`, `tcp_flags`, `tos_dscp`, `src_asn`, `dst_asn`, `vrf_id`, `vlan_id`, `sample_rate`, `sampling_applied`, `app_id`, bounded `labels` (`<= 16`).

### Draft ClickHouse DDL (Phase 51 Migration — Do Not Apply in Phase 48)

```sql
CREATE TABLE IF NOT EXISTS network_flows
(
    tenant_id          UUID,
    source_instance_id UUID,
    exporter_entity_id UUID,
    exporter_ip        IPv6,
    flow_protocol      LowCardinality(String),
    timestamp          DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
    window_start       DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
    window_end         DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
    aggregation_mode   LowCardinality(String),
    if_index_in        UInt32 CODEC(ZSTD(1)),
    if_index_out       UInt32 CODEC(ZSTD(1)),
    direction          LowCardinality(String),
    src_ip             IPv6,
    dst_ip             IPv6,
    src_port           UInt16,
    dst_port           UInt16,
    ip_protocol        UInt8,
    bytes              UInt64 CODEC(Delta(8), ZSTD(1)),
    packets            UInt64 CODEC(Delta(8), ZSTD(1)),
    flow_count         UInt32 CODEC(ZSTD(1)),
    tcp_flags          UInt8,
    tos_dscp           UInt8,
    src_asn            UInt32,
    dst_asn            UInt32,
    vrf_id             LowCardinality(String),
    vlan_id            UInt16,
    sample_rate        UInt32,
    sampling_applied   UInt8,
    app_id             LowCardinality(String),
    labels             Map(LowCardinality(String), String)
)
ENGINE = MergeTree()
PARTITION BY toYYYYMMDD(timestamp)
ORDER BY (tenant_id, exporter_entity_id, timestamp, dst_ip, dst_port)
TTL toDateTime(timestamp) + INTERVAL 30 DAY DELETE;

CREATE TABLE IF NOT EXISTS network_flows_5m
(
    tenant_id          UUID,
    exporter_entity_id UUID,
    window_start       DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
    if_index_in        UInt32,
    if_index_out       UInt32,
    src_ip             IPv6,
    dst_ip             IPv6,
    dst_port           UInt16,
    ip_protocol        UInt8,
    src_asn            UInt32,
    dst_asn            UInt32,
    bytes_sum          AggregateFunction(sum, UInt64),
    packets_sum        AggregateFunction(sum, UInt64),
    flows_sum          AggregateFunction(sum, UInt32)
)
ENGINE = AggregatingMergeTree()
PARTITION BY toYYYYMM(window_start)
ORDER BY (tenant_id, exporter_entity_id, window_start, dst_ip, dst_port)
TTL window_start + INTERVAL 90 DAY DELETE;

-- network_flows_1h mirrors network_flows_5m with 365 DAY TTL.
-- Cold archives beyond hot TTL export as Parquet + ZSTD to SeaweedFS (ADR-013).
```

## 5. Explicit Distributed Tracing (OTLP Traces) Deferral

Distributed tracing (OTLP spans/traces, span trees, tail-based sampling, flamegraphs) is **explicitly deferred** out of Phases 48–51.
- The gateway exposes `:4317` (OTLP gRPC) and `:4318` (OTLP HTTP) for **metrics and logs only** in this milestone.
- `log.v1.schema.json` reserves optional nullable `trace_id` (32 hex chars) and `span_id` (16 hex chars) purely as correlation metadata placeholders so logs emitted by instrumented apps retain trace context without requiring a trace backend.
