---
phase: 61
plan: 02
subsystem: api-dashboard-query
tags: [dashboards, formula, time-shift, bands, cache-isolation]
requires:
  - 60-dashboards-v2-phase-a
provides:
  - api/app/dashboard_formula.py
  - time_shift/include_band/formula extensions in api/app/dashboard_query.py
affects:
  - api/app/dashboard_query.py
key-files:
  created:
    - api/app/dashboard_formula.py
    - api/tests/test_dashboard_formula.py
    - api/tests/test_dashboard_query_phase61.py
  modified:
    - api/app/dashboard_query.py
decisions:
  - Keep TenantQueryCache and TenantConcurrencyLimiter in-process for Phase 61 single-replica scope
  - Use fixed UTC epoch offsets (3600s/86400s/604800s) for time_shift to avoid invalid local timestamps across DST
  - Strip __name__ before exact label-set matching in formula evaluation while supporting single-series broadcast fallback
  - Extend CacheKey to a 7-tuple including time_shift and include_band with backward-compatible defaults on build_key
status: complete
---

# Phase 61 Plan 02: Bounded Formula Engine & Query Extensions Summary

Implemented the hand-written recursive-descent cross-query formula parser/evaluator (`api/app/dashboard_formula.py`) and extended `api/app/dashboard_query.py` with `time_shift` (`"1h"`, `"1d"`, `"7d"`), `include_band` (`min`/`max` companion series metadata), and post-base `formula` evaluation with strict forward-reference rejection and tenant/option-isolated cache keys.

## Exact Files Created / Modified

- **Created:** `api/app/dashboard_formula.py`
  - Hand-written recursive-descent parser and evaluator with zero dynamic code execution (no `eval`, `exec`, `ast.eval`).
  - Allowed tokens: finite float/int literals (including scientific notation), query refs `A`..`D` (`MAX_FORMULA_QUERY_REFS = 4`), binary `+ - * /`, unary `-`, parentheses, and functions `abs(x)`, `min(a, b)`, `max(a, b)`, `clamp(x, lo, hi)`.
  - Hard bounds: `MAX_FORMULA_LENGTH = 256`, `MAX_FORMULA_DEPTH = 12`, `MAX_FORMULA_NODES = 64`.
  - Structured `FormulaError(code, message, position)` with `.to_dict()`.
  - Inner timestamp alignment with exact label-set matching (dropping `__name__`) and single-series scalar broadcast fallback.
  - Division by zero, `NaN`, and `Infinity` coerce to `None` (JSON-safe `null`).
- **Modified:** `api/app/dashboard_query.py`
  - Added `TIME_SHIFT_OFFSETS_SECONDS = {"1h": 3600, "1d": 86400, "7d": 604800}` and `TimeShiftLiteral = Literal["1h", "1d", "7d"]`.
  - Added `time_shift`, `include_band`, and `formula` (`max_length=MAX_FORMULA_LENGTH`) fields to `DashboardStructuredQuery`.
  - Added `compare_offset: str | None = None` and `band_role: Literal["min", "max"] | None = None` to `DashboardSeriesResult`.
  - Extended `CacheKey` to `tuple[str, str, int, int, int, str | None, bool]` and updated `TenantQueryCache.build_key(..., time_shift=None, include_band=False)` so shifted, banded, and normal queries never collide across or within tenants.
  - Added `_make_band_ast` and `_shift_matrix_timestamps` helpers; `execute_dashboard_batch_query` queries shifted UTC windows and shifts returned timestamps forward by `+offset_s`, dispatches companion `min`/`max` band queries when `include_band=True`, and evaluates `formula` queries in Phase 3 strictly after prior base refs complete (rejecting forward/unknown/self references with `FORWARD_REFERENCE`).
  - Preserved `MAX_WIDGETS_PER_DASHBOARD = 24`, `MAX_QUERIES_PER_WIDGET = 4`, `MAX_SERIES_PER_CHART = 20`, `MAX_RATE_WINDOW_SECONDS = 6 * 3600`, tenant isolation, concurrency caps, and `422`/`503` envelopes.
  - Documented known gap under `[HUMAN REVIEW: HR-D6]`: `api/app/promql/compiler.py:258-266` (`compile_query_range`) does not yet emit a SQL `LIMIT` clause or ClickHouse `max_execution_time` setting.
- **Created:** `api/tests/test_dashboard_formula.py`
  - Tests arithmetic, `abs`/`min`/`max`/`clamp`, `extract_query_refs`, inner timestamp alignment + exact label matching, single-series broadcast, div-by-zero/`NaN`/`Inf` → `None`, pure scalar formulas, length/depth/node hard bounds, and 27 invalid/injection payloads.
- **Created:** `api/tests/test_dashboard_query_phase61.py`
  - Tests `time_shift` allowlist validation and UTC shift correctness, `include_band` `min`/`max` metadata and cache key separation, formula evaluation + forward-ref rejection inside `execute_dashboard_batch_query`, and `TenantQueryCache.build_key` separation across shifts/bands/tenants.

## Verification Output

Command:
```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboard_formula.py api/tests/test_dashboard_query_phase61.py api/tests/test_dashboard_batch_query.py -q
```

Result (exit code `0`):
```text
.................................................                        [100%]
=============================== warnings summary ===============================
api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10: DeprecationWarning: The opentelemetry._logs module is deprecated since version 1.46.0 and will be removed in a future release. Use opentelemetry.logs instead.
    from opentelemetry._logs import Logger, LoggerProvider, SeverityNumber

api/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1: StarletteDeprecationWarning: Using `httpx` with `starlette.testclient` is deprecated; install `httpx2` instead.
    from starlette.testclient import TestClient as TestClient  # noqa

-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
49 passed, 2 warnings in 0.56s
```

## Deviations from Plan

None — plan executed as scoped. No Plan 61-01 files were modified, no packages were installed, and no git commit was run per orchestrator instructions.

## Human Review Gates (NOT REVIEWED)

- `HR-D6`: Query compiler & bounded formula engine — **NOT REVIEWED** (known gap documented: `api/app/promql/compiler.py:258-266` lacks SQL `LIMIT` and ClickHouse `max_execution_time`).
- `HR-D9`: Batch cache keys and endpoint — **NOT REVIEWED**.

## Self-Check: PASSED

- `api/app/dashboard_formula.py` created and verified via pytest.
- `api/app/dashboard_query.py` modified and verified via pytest (including regression tests in `api/tests/test_dashboard_batch_query.py`).
- `api/tests/test_dashboard_formula.py` and `api/tests/test_dashboard_query_phase61.py` created and passing (`49 passed, 2 warnings in 0.56s`).
