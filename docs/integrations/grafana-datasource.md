# Grafana Prometheus Datasource Integration

Zenvora exposes a Grafana-compatible Prometheus HTTP API v1 surface under `/api/v1/*` (`api/app/routers/promql.py`). All requests are strictly tenant-scoped via the authenticated Bearer API token (`metrics:read` permission).

For the full supported PromQL syntax matrix, rollup routing rules, and known differences from upstream Prometheus, see [Zenvora PromQL Support Matrix](../promql-support.md).

## Datasource Configuration

1. In Grafana, go to **Connections → Data sources → Add data source → Prometheus**.
2. **Connection URL:** Set to the Zenvora Control Plane API base URL (without `/api/v1`), for example:
   - Local / compose: `http://localhost:8000`
   - Production / TLS: `https://zenvora.internal.example`
3. **Authentication:** Configure a Zenvora Bearer API token scoped to the target tenant with `metrics:read`:
   - Under **Custom HTTP Headers**, add:
     - **Header:** `Authorization`
     - **Value:** `Bearer <ZENVORA_API_TOKEN>`
   - Missing or invalid tokens return HTTP `401` (or `403` when lacking `metrics:read`).
   - Do **not** pass `tenant_id` in PromQL matchers or query parameters; the control plane binds `tenant_id` from the verified token and rejects `tenant_id` selectors with HTTP `400 bad_data`.
4. **HTTP Method:** Both `GET` and `POST` (`application/x-www-form-urlencoded`) are supported. Grafana's default `POST` mode works out of the box for `/api/v1/query`, `/api/v1/query_range`, `/api/v1/series`, and `/api/v1/labels`.

## Tested Endpoints & Query Modes

| Endpoint | HTTP Methods | Result Type | Notes |
|---|---|---|---|
| `/api/v1/query` | `GET`, `POST` (form-urlencoded) | `vector` | Instant vector queries (`query`, optional `time`). |
| `/api/v1/query_range` | `GET`, `POST` (form-urlencoded) | `matrix` | Range matrix queries (`query`, `step`, optional `start`/`end`, `end >= start`). |
| `/api/v1/series` | `GET`, `POST` (form-urlencoded) | series list | Optional repeated `match[]` label selectors. |
| `/api/v1/labels` | `GET`, `POST` (form-urlencoded) | string list | Always includes `__name__` and `host_id` plus keys in `m.labels`. |
| `/api/v1/label/{name}/values` | `GET` | string list | Distinct values for a label name (`tenant_id` rejected with `400 bad_data`). |

Malformed, unsupported, or missing parameters return HTTP `400` with the Prometheus error envelope:

```json
{"status": "error", "errorType": "bad_data", "error": "..."}
```

## Known Limitations & Semantic Deltas

Before building production Grafana dashboards or alert rules, review the [Semantic Deltas from Upstream Prometheus](../promql-support.md#semantic-deltas-from-upstream-prometheus):

- **`rate()` is partial:** Forces `metrics_samples`, uses `greatest(0.0, (max - min) / range_s)` without counter-reset handling, divides by requested `range_s` instead of actual elapsed sample span, and groups by tumbling `step_s` buckets rather than a sliding `[t - range_s, t]` window.
- **Lowercase special float formatting:** Special float values serialize via Python `str(float(val))` as `"nan"`, `"inf"`, and `"-inf"` instead of upstream Prometheus `"NaN"`, `"+Inf"`, and `"-Inf"`.
- **Unsupported constructs:** Binary arithmetic (`+`, `-`, `*`, `/`), subqueries, `without (...)`, empty `{}` selectors, and functions such as `histogram_quantile`, `increase`, `irate`, `holt_winters`, and `predict_linear` return `400 bad_data`.
- **Rollup table boundaries:** `query_range` routes `< 60s` to `metrics_samples`, `60s–299s` to `metrics_1m`, `300s–3599s` to `metrics_5m`, and `>= 3600s` to `metrics_1h`.

## Verification

Offline unit & form-urlencoded compatibility tests:

```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_promql.py -q
```
