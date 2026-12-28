# Phase 60 Dashboard Benchmark — `Fleet Overview` (100 & 1,000 Simulated Servers)

**Date:** 2026-12-29  
**Script:** [scripts/bench_dashboard_query.py](../../scripts/bench_dashboard_query.py)  
**Command:** `PYTHONPATH=.:api api/.venv/bin/python scripts/bench_dashboard_query.py`  
**Mode:** In-process synthetic micro-benchmark (`execute_dashboard_batch_query` against an in-process ClickHouse stub; `20` iterations per scenario; `12` timestamp buckets per host over a `1h` window at `60s` step).

## Hardware & Runtime

| Property | Value |
|---|---|
| OS / Kernel | Linux `7.0.0-56-generic` (`x86_64`) |
| CPUs | `12` |
| RAM | `30.2 GiB` |
| Python | `3.14.4` (`api/.venv/bin/python`) |

## Results

`Fleet Overview` (`template_key: "fleet_overview"`) has `10` total widgets, of which `6` issue metric queries (`2` KPI `metric_latest` widgets + `4` `by (host_id)` chart widgets). Each scenario runs `20` iterations and asserts `resp.status == "ok"`.

| Hosts | Scenario | CH Calls / Render | Deduped | Cache Hits | p50 (ms) | p95 (ms) |
|---:|---|---:|---:|---:|---:|---:|
| 100 | Unbatched per-widget fan-out | 6 | 0 | 0 | 8.12 | 10.06 |
| 100 | Batched (`cold` cache) | 6 | 0 | 0 | 7.90 | 8.45 |
| 100 | Batched (`warm` cache, TTL) | 0 | 0 | 6 | 0.77 | 1.00 |
| 1,000 | Unbatched per-widget fan-out | 6 | 0 | 0 | 82.13 | 83.34 |
| 1,000 | Batched (`cold` cache) | 6 | 0 | 0 | 82.31 | 87.10 |
| 1,000 | Batched (`warm` cache, TTL) | 0 | 0 | 6 | 6.97 | 19.04 |

## Observations

1. **Warm-cache speedup:** With the tenant-scoped short-TTL cache warm, ClickHouse query calls drop from `6` to `0` (`6/6` cache hits). In-process p95 drops from `10.06 ms` to `1.00 ms` at `100` hosts (`~10.1x`) and from `83.34 ms` to `19.04 ms` at `1,000` hosts (`~4.4x`).
2. **Why `deduped == 0` on `Fleet Overview`:** The 6 metric widgets in `fleet_overview` use distinct `(metric_name, aggregation, by_labels)` tuples (`avg` CPU ungrouped, `avg` memory ungrouped, `avg` CPU by `host_id`, `max` CPU by `host_id`, `avg` memory by `host_id`, `max` disk by `host_id`). Identical-query deduplication triggers when multiple widgets share the exact same normalized query tuple.
3. **1,000-host payload shaping:** At `1,000` hosts × `12` points × `4` grouped charts, Python-side Pydantic serialization and matrix grouping dominate even on warm cache (`6.97 ms` p50 / `19.04 ms` p95) because all `1,000` series are returned from the cache before applying the `top_n` / `MAX_SERIES_PER_CHART = 20` truncation.

## Unmeasured / Caveats (Real-Server Validation Pending)

- **Live ClickHouse & PostgreSQL I/O:** Not measured here. Columnar scan latency, ZSTD decompression, `GROUP BY` memory pressure, network RTT, and PostgreSQL RLS overhead remain unmeasured until tested against a live ClickHouse + Postgres deployment.
- **Concurrent multi-tenant load:** Not measured here. `TenantConcurrencyLimiter` contention and HTTP `503` backpressure under concurrent dashboards remain deferred to real-server load testing (`docs/validation/real-server-validation-register.md`).
- **`rate()` windows at scale:** `Fleet Overview` uses gauge queries only; `rate()` query cost over 6h windows on live counter series is not covered by this micro-benchmark.
