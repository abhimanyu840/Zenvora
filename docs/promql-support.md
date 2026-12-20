# Zenvora PromQL Support Matrix

Verified against `/api/v1/query`, `/api/v1/query_range`, `/api/v1/labels`, `/api/v1/label/{name}/values`, and `/api/v1/series` (`api/app/promql/`).

## Supported

- **Instant & Range Queries:** `GET/POST /api/v1/query`, `GET/POST /api/v1/query_range` (with `start`, `end`, `step`)
- **Label & Series Metadata:** `GET/POST /api/v1/labels`, `GET /api/v1/label/{name}/values`, `GET/POST /api/v1/series`
- **Label Matchers:** `=`, `!=`, `=~`, `!~`
- **Functions & Aggregations:** `rate(...)`, `avg_over_time(...)`, `sum(...)`, `avg(...)`, `min(...)`, `max(...)`, and `quantile(q, ...)` (e.g., `quantile(0.95, system.cpu.utilization)` with `0 < q < 1`), with `by (...)` grouping
- **Grafana Prometheus Datasource:** `POST /api/v1/query_range` form-urlencoded requests

## Unsupported (Returns Clean Prometheus 400 Error Envelope)

- Subqueries (e.g., `metric[5m:1m]`)
- Unsupported functions/aggregations: `count(...)`, `histogram_quantile(...)`, `increase(...)`, `irate(...)`, `holt_winters(...)`, `predict_linear(...)`
- Binary arithmetic operators (`+`, `-`, `*`, `/`) and `without (...)` grouping
- Malformed syntax (returns `{"status": "error", "errorType": "bad_data", "error": "..."}`)
