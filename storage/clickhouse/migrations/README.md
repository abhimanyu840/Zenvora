# ClickHouse Migrations

## Overview

Goose SQL migrations defining Zenvora's ClickHouse telemetry schema: metric series metadata and samples with tiered rollups, logs, events, network flows with tiered rollups, and OpenTelemetry trace spans. Contains 4 migration files (`00001`–`00004`) totaling 11 tables and 5 materialized views, embedded via `storage.ClickHouseMigrations` (`storage/embed.go:8`).

## Interface

| File | Tables | Materialized Views | Key Codecs / Partitioning / TTL |
|---|---|---|---|
| `00001_init_telemetry.sql` | `metrics_series` (`ReplacingMergeTree(updated_at)`), `metrics_samples` (`MergeTree`), `metrics_1m`, `metrics_5m`, `metrics_1h` (`AggregatingMergeTree`) | `mv_metrics_samples_to_1m`, `mv_metrics_1m_to_5m`, `mv_metrics_5m_to_1h` | `metrics_samples`: `Delta(8)+ZSTD(1)` timestamp/counter, `Gorilla+ZSTD(1)` value, `toYYYYMMDD`, 30-day TTL. Rollups: `Delta(4)+ZSTD(1)` `window_start`, `toYYYYMM`, TTLs 90d (`metrics_1m`), 180d (`metrics_5m`), 365d (`metrics_1h`). |
| `00002_logs_events.sql` | `logs`, `events` (`MergeTree`) | — | `Delta(8)+ZSTD(1)` timestamp, `ZSTD(1)` body/summary, `toYYYYMM`, 30-day TTL. |
| `00003_flows.sql` | `flows_raw` (`MergeTree`), `flows_1m`, `flows_5m` (`SummingMergeTree`) | `mv_flows_raw_to_1m`, `mv_flows_raw_to_5m` | `IPv6` exporter/src/dst IPs, `Delta(8)+ZSTD(1)` raw timestamp, `T64+ZSTD(1)` bytes/packets, `ZSTD(1)` `flows_count`. Raw: `toYYYYMMDD`, 7-day TTL. Rollups: `toYYYYMM`, 90-day TTL. |
| `00004_otel_traces.sql` | `otel_traces` (`MergeTree`) | — | `DateTime64(9, 'UTC')` `Delta(8)+ZSTD(1)` start/end times, `T64+ZSTD(1)` `duration_ns`, `ZSTD(1)` message/attrs/events, bloom filter `idx_trace_id` (`0.01`, granularity `1`), `toYYYYMMDD`, 7-day TTL. |

## Invariants

- Every migration declares `-- +goose NO TRANSACTION` (`00001_init_telemetry.sql:1`, `00002_logs_events.sql:1`, `00003_flows.sql:1`, `00004_otel_traces.sql:1`).
- Every table uses `tenant_id UUID` as the leading column in its `ORDER BY` key for tenant-scoped query locality and isolation.
- All 4 migrations use `CREATE TABLE IF NOT EXISTS` / `CREATE MATERIALIZED VIEW IF NOT EXISTS` and include reversible `-- +goose Down` blocks dropping views before dependent tables.
- Rollup chaining for metrics is strictly hierarchical (`metrics_samples` → `metrics_1m` → `metrics_5m` → `metrics_1h` via `minMergeState`/`maxMergeState`/`avgMergeState`/`countMergeState`); flow rollups both read directly from `flows_raw` (`mv_flows_raw_to_1m` and `mv_flows_raw_to_5m`).
- `metrics_series` uses `ReplacingMergeTree(updated_at)` ordered by `(tenant_id, metric_name, series_id)` to deduplicate series metadata updates.

## Side Effects

- Creates and drops tables, materialized views, and secondary data-skipping indexes (`idx_trace_id` in `00004_otel_traces.sql:20`) in the target ClickHouse database when executed via Goose.
- Background TTL rules delete expired parts after 7 days (`flows_raw`, `otel_traces`), 30 days (`metrics_samples`, `logs`, `events`), 90 days (`metrics_1m`, `flows_1m`, `flows_5m`), 180 days (`metrics_5m`), and 365 days (`metrics_1h`).

## Verification

```powershell
cd storage; go test -short ./...
```

(Note: full schema execution against live ClickHouse is covered by non-short tests in `storage/clickhouse` and was not executed by this documentation worker.)
