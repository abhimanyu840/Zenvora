# Storage Module Metrics & Cardinality Contract

**Task:** `ST-02` (Phase 43 — Storage Module S0)  
**Spec:** [`ai-workspace/prompts/specs/04-storage-module.md`](../ai-workspace/prompts/specs/04-storage-module.md) §7.2  
**ClickHouse Schema:** [`storage/clickhouse/migrations/00001_init_telemetry.sql`](../storage/clickhouse/migrations/00001_init_telemetry.sql)  
**Mapper Label Caps:** [`mapper/profile.go`](../mapper/profile.go#L9-L18)

---

## 1. ClickHouse Storage Mapping

All neutral `storage.*` metrics reuse the existing ClickHouse series/sample schema without introducing vendor-specific tables:

- **`metrics_series`**: `tenant_id`, `series_id`, `host_id`, `metric_name` (`LowCardinality(String)`), `unit` (`LowCardinality(String)`), `kind` (`gauge` | `counter`), `labels` (`Map(LowCardinality(String), String)`).
- **`metrics_samples`**: `tenant_id`, `series_id`, `timestamp` (`Delta(8), ZSTD(1)`), `value` (`Float64`, `Gorilla, ZSTD(1)`), `counter_value` (`UInt64`, `Delta(8), ZSTD(1)`).
- **Rollups**: Automatically aggregated via materialized views into `metrics_1m` (90d TTL), `metrics_5m` (180d TTL), and `metrics_1h` (365d TTL).

---

## 2. Hard Cardinality & Budget Rules

Enforced in the shared mapper (`mapper/profile.go:10-12`):

1. **Maximum labels per series:** `<= 16` (`DefaultMaxLabels = 16`).
2. **Maximum bytes per label value:** `<= 128` (`DefaultMaxValueBytes = 128`).
3. **No per-LUN time-series labels by default.** Large inventories (volumes/LUNs/mappings — potentially hundreds of thousands per tenant) belong in Postgres snapshot tables (`storage_volumes`, `storage_mappings`), not as ClickHouse series dimensions.
4. **Opt-in performance metrics:** IOPS, throughput, and latency metrics are disabled by default per source (`storage_sources.perf_enabled = false`) and must be explicitly enabled.
5. **Vendor metric preservation:** Vendor-native metric names are always mapped to neutral `storage.*` names. Preserve the original vendor name in a `vendor_metric` label **only when needed** for diagnostics, within the 16-label / 128-byte caps.
6. **Binary capacity units:** All `*_bytes` metrics emit binary bytes (base-2). Unit conversion (GiB/TiB/GB/TB) is strictly a UI presentation concern.

---

## 3. Neutral Metric Catalog (§7.2)

### 3.1 Pool Capacity Metrics

| Metric | Kind | Unit | Allowed Labels | Notes |
|---|---|---|---|---|
| `storage.pool.used_ratio` | `gauge` | `ratio` (`0.0–1.0`) | `site`, `array`, `pool` | Physical used / usable ratio |
| `storage.pool.used_bytes` | `gauge` | `bytes` | `site`, `array`, `pool` | Physical used capacity |
| `storage.pool.free_bytes` | `gauge` | `bytes` | `site`, `array`, `pool` | Physical free capacity |
| `storage.pool.total_bytes` | `gauge` | `bytes` | `site`, `array`, `pool` | Total usable pool capacity |
| `storage.pool.subscribed_ratio` | `gauge` | `ratio` | `site`, `array`, `pool` | Virtual allocated / physical; omit or flag when vendor reports unlimited (`-1`) |
| `storage.pool.growth_bytes_per_day` | `gauge` | `bytes_per_day` | `site`, `array`, `pool` | Derived growth rate used for time-to-full forecasting |

### 3.2 Array, Port, Access Group & Inventory Health Metrics

| Metric | Kind | Unit | Allowed Labels | Notes |
|---|---|---|---|---|
| `storage.array.state` | `gauge` | `enum` | `site`, `array` | Neutral health state numeric enum (Section 4) |
| `storage.port.state` | `gauge` | `enum` | `site`, `array`, `port` | Neutral port health state numeric enum (Section 4) |
| `storage.port.logged_in_initiators` | `gauge` | `count` | `site`, `array`, `port` | Count of initiators currently logged in on port |
| `storage.accessgroup.configured_paths` | `gauge` | `count` | `site`, `array`, `group` | Distinct ports configured for the access group |
| `storage.accessgroup.active_paths` | `gauge` | `count` | `site`, `array`, `group` | Ports with at least one logged-in initiator |
| `storage.accessgroup.state` | `gauge` | `enum` | `site`, `array`, `group` | Path redundancy state enum (`ok`, `reduced`, `single`, `down`, `masked`) |
| `storage.volume.count` | `gauge` | `count` | `site`, `array` | Summary count of volumes/LUNs on array (replaces per-LUN time series) |
| `storage.initiator.logged_out_count` | `gauge` | `count` | `site`, `array` | Registered initiators not logged in on any port |

### 3.3 Collector Self-Monitoring Metrics

| Metric | Kind | Unit | Allowed Labels | Notes |
|---|---|---|---|---|
| `storage.collection.duration_seconds` | `gauge` | `seconds` | `site`, `source` | Wall-clock duration of the poll cycle |
| `storage.collection.calls` | `counter` | `count` | `site`, `source` | Monotonic count of HTTP/API calls issued for the source |
| `storage.collection.errors` | `counter` | `count` | `site`, `source` | Monotonic count of failed calls/poll errors for the source |

### 3.4 Opt-In Performance Metrics (Disabled by Default)

Emitted only when `storage_sources.perf_enabled = true`. Collected at vendor-native intervals; **per-volume/LUN labels are forbidden by default** unless explicitly allowlisted under a bounded cardinality cap.

| Metric | Kind | Unit | Allowed Labels | Notes |
|---|---|---|---|---|
| `storage.perf.iops` | `gauge` | `iops` | `site`, `array`, `object_kind`, `object` | Read/write IOPS (optional `op` label: `read`/`write`/`total`) |
| `storage.perf.throughput_bytes_per_sec` | `gauge` | `bytes_per_sec` | `site`, `array`, `object_kind`, `object` | Data throughput in bytes/sec (optional `op` label) |
| `storage.perf.latency_ms` | `gauge` | `milliseconds` | `site`, `array`, `object_kind`, `object` | Average I/O latency in ms (optional `op` label) |

---

## 4. Numeric Enum Encodings

### 4.1 Neutral Health State (`storage.array.state`, `storage.port.state`)

| Value | State |
|---|---|
| `0` | `ok` |
| `1` | `warning` |
| `2` | `critical` |
| `3` | `unknown` |
| `4` | `not_reporting` |
| `5` | `masked` |

### 4.2 Access Group State (`storage.accessgroup.state`)

| Value | State |
|---|---|
| `0` | `ok` |
| `1` | `reduced` |
| `2` | `single` |
| `3` | `down` |
| `4` | `masked` |

---

## 5. Multi-Tenancy & Secret Hygiene

- Every series MUST carry `tenant_id` (enforced in ClickHouse `ORDER BY (tenant_id, metric_name, series_id)`).
- Tokens, passwords, session IDs, cookies, `secret_ref` values, and raw API payloads MUST NEVER appear in metric labels.
