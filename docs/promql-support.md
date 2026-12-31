# Zenvora PromQL Support Matrix

Verified against `/api/v1/query`, `/api/v1/query_range`, `/api/v1/labels`, `/api/v1/label/{name}/values`, and `/api/v1/series` (`api/app/promql/` and `api/app/routers/promql.py`).

Unit conformance coverage lives in `api/tests/test_promql.py` and `api/tests/test_promql_conformance.py`. Offline and live differential checks are driven by `scripts/verify-promql-compliance.sh` and `scripts/promql-live-queries.json`.

## Conformance Matrix

| Category | Construct | Status | Notes / Source |
|---|---|---|---|
| **HTTP API** | `GET/POST /api/v1/query` | Supported | Instant vector query (`resultType: "vector"`); form-urlencoded POST supported (`api/app/routers/promql.py:166-195`). |
| **HTTP API** | `GET/POST /api/v1/query_range` | Supported | Range matrix query (`resultType: "matrix"`); requires `query` and `step`, validates `end >= start` (`api/app/routers/promql.py:198-239`). |
| **HTTP API** | `GET/POST /api/v1/series` | Supported | Queries `metrics_series AS m FINAL` with optional `match[]` selectors (`api/app/routers/promql.py:242-260`). |
| **HTTP API** | `GET/POST /api/v1/labels` | Supported | Always includes `__name__` and `host_id` plus keys from `m.labels` (`api/app/routers/promql.py:263-284`). |
| **HTTP API** | `GET /api/v1/label/{name}/values` | Supported | Distinct values for `__name__`, `host_id`, or `m.labels[name]` (`api/app/routers/promql.py:287-308`). |
| **Selectors** | `=`, `!=`, `=~`, `!~` | Supported | Escapes `\n`, `\t`, `\r`, `\\`, `\"`, `\'`; `__name__` maps to `m.metric_name`, `host_id` to `m.host_id` (`api/app/promql/lexer.py:98-127`, `api/app/promql/compiler.py:94-110`). |
| **Selectors** | Empty `{}` selector | Unsupported | Returns `400 bad_data`; must specify a metric name or at least one matcher (`api/app/promql/parser.py:400-401`). |
| **Durations** | Simple & compound (`s`, `m`, `h`, `d`, `w`, `y`) | Supported | Examples: `30s`, `5m`, `1h30m`, `1d`, `1w`, `1y`; numeric seconds accepted. Zero/negative/invalid rejected (`api/app/promql/parser.py:152-173`). |
| **Functions** | `avg_over_time(metric[d])` | Supported | Uses `avg(r.value)` on `metrics_samples` or `avgMerge(r.avg_val)` on rollups (`api/app/promql/compiler.py:204-207`, `309-312`). |
| **Functions** | `rate(metric[d])` | **Partial** | Always forces `metrics_samples`; see [Semantic Deltas](#semantic-deltas-from-upstream-prometheus) below (`api/app/promql/compiler.py:199-203`, `303-308`). |
| **Aggregations** | `sum`, `avg`, `min`, `max` with `by (...)` | Supported | Supports prefix (`sum by (host_id) (...)`), suffix (`sum(...) by (host_id)`), and empty `by ()` (`api/app/promql/parser.py:259-325`). |
| **Aggregations** | `quantile(q, expr)` with `by (...)` | Supported | Requires finite `0.0 < q < 1.0`; compiled as `quantile(%(q_param)s)` (`api/app/promql/parser.py:288-307`, `api/app/promql/compiler.py:33-41`). |
| **Aggregations** | `without (...)` | Unsupported | Returns `400 bad_data` (`api/app/promql/parser.py`). |
| **Aggregations** | `count`, `stddev`, `stdvar`, `topk`, `bottomk` | Unsupported | Returns `400 bad_data` (`api/app/promql/parser.py:25`). |
| **Operators** | Binary arithmetic (`+`, `-`, `*`, `/`) | Unsupported | Returns `400 bad_data` (`api/app/promql/lexer.py:149`). |
| **Subqueries** | `metric[5m:1m]` | Unsupported | Returns `400 bad_data` (`api/app/promql/parser.py:339-345`). |
| **Functions** | `histogram_quantile`, `increase`, `irate`, `holt_winters`, `predict_linear` | Unsupported | Returns `400 bad_data` (`api/app/promql/parser.py:26`). |
| **Error Envelope** | Malformed/unsupported syntax | Supported | Returns HTTP `400` with `{"status": "error", "errorType": "bad_data", "error": "..."}` (`api/app/routers/promql.py:55-59`). |

## Semantic Deltas from Upstream Prometheus

1. **`rate()` is Partial (`api/app/promql/compiler.py:199-203`, `303-308`):**
   - Compiles to:
     ```sql
     greatest(0.0, if(max(r.counter_value) > 0,
       (max(r.counter_value) - min(r.counter_value)) / %(range_s)s,
       (max(r.value) - min(r.value)) / %(range_s)s)) AS val
     ```
   - **No counter-reset handling:** A counter reset within a bucket collapses to `max - min` rather than summing monotonic increments across reset points.
   - **Fixed `range_s` divisor:** Divides by the requested window `%(range_s)s` rather than the actual elapsed sample span, so sparse scrapes under-report per-second rates.
   - **Tumbling `step_s` buckets:** In `query_range`, samples are grouped with `toStartOfInterval(r.timestamp, INTERVAL %(step_s)s SECOND)` rather than a sliding `[t - range_s, t]` lookback window per step timestamp.

2. **Lowercase Special Float Formatting (`api/app/routers/promql.py:114`, `120`, `139`, `144`):**
   - The router serializes values with Python's `str(float(val))`, emitting lowercase `"nan"`, `"inf"`, and `"-inf"` instead of upstream Prometheus JSON's `"NaN"`, `"+Inf"`, and `"-Inf"`.

3. **Instant Bare-Selector Raw-Table Routing (`api/app/promql/compiler.py:283`):**
   - `compile_query()` passes `force_raw=is_rate or range_s is None` to `select_rollup_table(lookback, ...)`.
   - Even though `_DEFAULT_INSTANT_LOOKBACK_S = 300` (`api/app/promql/compiler.py:22`), instant queries on bare vector selectors (where `range_s is None`) always query `metrics_samples` rather than `metrics_5m`.
   - Instant `avg_over_time(metric[5m])` has `range_s = 300` and `is_rate = False`, so it routes to `metrics_5m`.

4. **Rollup Table Selection Boundaries (`api/app/promql/compiler.py:55-63`):**
   - `force_raw=True` or `step_seconds < 60` → `metrics_samples`
   - `60 <= step_seconds < 300` → `metrics_1m`
   - `300 <= step_seconds < 3600` → `metrics_5m`
   - `step_seconds >= 3600` → `metrics_1h`

5. **Tenant Isolation & Input Guards:**
   - `tenant_id` is forbidden in label matchers (`api/app/promql/parser.py:365-366`, `api/app/promql/compiler.py:87-88`), `by (...)` clauses (`api/app/promql/parser.py:267-268`, `api/app/promql/compiler.py:130-131`), and `/api/v1/label/{name}/values` (`api/app/promql/compiler.py:422-423`). Every compiled query binds `tenant_id = %(tenant_id)s`.
   - Identifiers and regexes are capped at `256` characters (`api/app/promql/parser.py:13-14`).
   - Regex matchers (`=~`, `!~`) reject backreferences (`\1`–`\9`, `(?P=...)`) and nested/stacked quantifiers to mitigate ReDoS (`api/app/promql/parser.py:37-149`).

## Verification

### Offline Unit & Conformance Tests (Default)

```bash
bash scripts/verify-promql-compliance.sh --mode unit
```

Equivalent direct command:

```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_promql.py api/tests/test_promql_conformance.py -q
```

### Live Differential Check vs. Upstream Prometheus

```bash
bash scripts/verify-promql-compliance.sh --mode live \
  --zenvora-url http://localhost:8000 \
  --prom-url http://localhost:9090 \
  --zenvora-token "$ZENVORA_TOKEN" \
  --prom-token "$PROM_TOKEN" \
  --queries scripts/promql-live-queries.json \
  --rel-tol 1e-4 \
  --abs-tol 1e-6
```
