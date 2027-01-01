---
phase: 20-enterprise-differentiators
plan: "05"
subsystem: api
tags:
  - finops
  - focus-1.0
  - clickhouse
  - rightsizing
  - rbac
  - rls
requires:
  - 20-01
provides:
  - api/app/finops_math.py
  - api/app/routers/finops.py
  - api/tests/test_finops.py
affects:
  - api
tech-stack:
  added: []
  patterns:
    - Bounded streaming text/csv upload capped at MAX_FOCUS_CSV_BYTES + 1 (HTTP 413)
    - Deterministic row_sha256 deduplication via ON CONFLICT (tenant_id, row_sha256) DO NOTHING
    - ClickHouse metrics_1h AggregatingMergeTree query with 24-sample and 24h window guard
    - Mixed-currency summary returning scalar totals as None with per-currency breakdown
key-files:
  created:
    - api/app/finops_math.py
    - api/app/routers/finops.py
    - api/tests/test_finops.py
  modified: []
decisions:
  - "Did not edit api/app/main.py to mount finops_router because main.py is outside 20-05-PLAN.md files_modified."
  - "Did not touch existing migrations storage/postgres/migrations/00001..00030*.sql."
  - "Used existing RBAC permissions finops:read and finops:write already defined in api/app/rbac.py."
status: complete
---

# Phase 20 Plan 05: Hybrid FinOps Control Plane Summary

Implemented `DIFF-07` hybrid FinOps math module, FastAPI router, and test suite enforcing bounded FOCUS 1.0 CSV ingestion, deterministic `row_sha256` deduplication, per-currency cost summaries, and ClickHouse `metrics_1h` rightsizing with explicit `insufficient_data` fallback.

## Files Created

- `api/app/finops_math.py`:
  - Constants: `MAX_FOCUS_CSV_BYTES` (2 MiB), `MAX_FOCUS_CSV_ROWS` (10,000), `MAX_FOCUS_CSV_COLS` (64), `MAX_FOCUS_CELL_BYTES` (1,024), `MIN_UTILIZATION_SAMPLES` (24), `MIN_WINDOW_HOURS` (24.0), `LOOKBACK_DAYS` (7), `HOURS_PER_MONTH` (730.0).
  - `parse_focus_csv(raw_csv)` validating UTF-8 byte cap, column count, cell UTF-8 byte cap, row count, required FOCUS 1.0 columns, ISO-8601 timestamps, 3-letter currency codes, finite non-negative costs/quantities, and computing deterministic `row_sha256`.
  - `compute_onprem_estimate(rate_card, vcpus, ram_gb, storage_tb)` computing monthly compute and storage estimates.
  - `nearest_rank_p95(values)` helper.
  - `compute_rightsizing_recommendations(hosts_telemetry, rate_card=None)` enforcing both `sample_count >= 24` and `window_hours >= 24.0`, surfacing `sample_count`, `window_start`, `window_end`, `window_hours`, `coverage_pct`, classifying `idle` (100% compute savings), `rightsize_down` (50%), `healthy` (0.0), or `insufficient_data` (`None` savings).
- `api/app/routers/finops.py`:
  - Prefix `/api/v1/finops`, tag `finops`, `FinOpsStore` protocol, `PostgresFinOpsStore` (sets `SELECT set_config('app.tenant_id', %s, true)` per transaction; ClickHouse `metrics_1h` + `metrics_series` query with graceful `[]` fallback), and `get_finops_store` dependency.
  - Endpoints: `GET /rate-cards`, `POST /rate-cards` (`201`), `DELETE /rate-cards/{rate_card_id}` (`200`/`404`), `POST /focus-import` (`201`, streaming `text/csv` capped at `MAX_FOCUS_CSV_BYTES + 1` -> `413`, non-CSV -> `415`, schema/row/col/cell/value errors -> `422`, `ON CONFLICT (tenant_id, row_sha256) DO NOTHING`), `GET /summary` (`totals_by_currency`; scalar totals `None` when mixed currencies), `GET /rightsizing` (7-day `metrics_1h` lookback).
  - Reuses `app.pdf_writer.sanitize_csv_cell` via `_sanitize_export_row`.
- `api/tests/test_finops.py`:
  - 7 tests covering FOCUS CSV parsing & SHA-256 determinism, byte/row/col/cell/schema/cost/timestamp bounds, on-prem estimate & nearest-rank p95, streaming import dedup & mixed-currency summary, rightsizing thresholds/savings with and without rate cards, rate card CRUD & rightsizing endpoint, RBAC (`viewer` 403 on mutations), and CSV formula sanitization.

## Verification Outputs

Command:
```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_finops.py -q && api/.venv/bin/ruff check api/app/finops_math.py api/app/routers/finops.py api/tests/test_finops.py
```

Exact output:
```text
.......                                                                  [100%]
=============================== warnings summary ===============================
api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10: DeprecationWarning: The opentelemetry._logs module is deprecated since version 1.46.0 and will be removed in a future release. Use opentelemetry.logs instead.
    from opentelemetry._logs import Logger, LoggerProvider, SeverityNumber

api/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1: StarletteDeprecationWarning: Using `httpx` with `starlette.testclient` is deprecated; install `httpx2` instead.
    from starlette.testclient import TestClient as TestClient  # noqa

tests/test_finops.py::test_focus_import_dedup_mixed_currency_and_caps
tests/test_finops.py::test_focus_import_dedup_mixed_currency_and_caps
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/routing.py:382: StarletteDeprecationWarning: 'HTTP_422_UNPROCESSABLE_ENTITY' is deprecated. Use 'HTTP_422_UNPROCESSABLE_CONTENT' instead.
    return await dependant.call(**values)

tests/test_finops.py::test_focus_import_dedup_mixed_currency_and_caps
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/routing.py:382: StarletteDeprecationWarning: 'HTTP_413_REQUEST_ENTITY_TOO_LARGE' is deprecated. Use 'HTTP_413_CONTENT_TOO_LARGE' instead.
    return await dependant.call(**values)

-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
7 passed, 5 warnings in 0.58s
All checks passed!
```

## Notes / Follow-ups

- `api/app/main.py` was not modified in this plan; a wiring plan should register `app.include_router(finops_router.router)` when integrating all Phase 20 routers.
- Live PostgreSQL RLS (`00030_phase20_remediation_finops.sql`) and ClickHouse `metrics_1h` queries were not executed against running databases in this unit-test environment.
- `[HUMAN REVIEW]` markers remain intact and unapproved per `AGENTS.md`.
- No `git commit`, `git push`, or package installations were performed.

## Self-Check: PASSED

- `api/app/finops_math.py`: created and verified via pytest + ruff.
- `api/app/routers/finops.py`: created and verified via pytest + ruff.
- `api/tests/test_finops.py`: created and verified via pytest + ruff (`7 passed`).
