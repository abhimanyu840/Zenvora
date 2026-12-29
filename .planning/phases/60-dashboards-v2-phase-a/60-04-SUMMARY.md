---
phase: 60
plan: 04
subsystem: dashboards
tags: [dashboards, promql, batch-query, fan-out, tenant-isolation, caching, security-review]
requires:
  - 60-01
provides:
  - POST /api/v1/dashboards/query batched query endpoint
  - Tenant-scoped short-TTL query cache and per-tenant concurrency limiter
  - Starting fan-out caps (24 widgets, 4 queries/widget, 20 series/chart, 6h rate() cap)
  - Visible-only IntersectionObserver loading and AbortController cancellation in mfe-dashboards
affects:
  - api/app/dashboard_query.py
  - api/app/routers/dashboards.py
  - ui/packages/mfe-dashboards
key-files:
  created:
    - api/app/dashboard_query.py
    - api/tests/test_dashboard_batch_query.py
  modified:
    - api/app/routers/dashboards.py
    - ui/packages/mfe-dashboards/src/dashboardsApi.ts
    - ui/packages/mfe-dashboards/src/DashboardGridCanvas.tsx
    - ui/packages/mfe-dashboards/src/DashboardsView.tsx
    - ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx
status: complete
security_review: "[HUMAN REVIEW] deferred to real-server validation"
commits: 1
plan_head_before: 9d935b7
plan_head_after: c9c7ac7
---

# Phase 60 Plan 04: Batched Dashboard Query Endpoint & Fan-Out Controls Summary

Implemented `POST /api/v1/dashboards/query` backed by `api/app/dashboard_query.py` with identical-query deduplication, tenant-isolated short-TTL caching, per-tenant concurrency limiting (`503`), a `6h` `rate()` window cap (`422` with hint), hard limits (`24`/`4`/`20`), and visible-only `IntersectionObserver` + `AbortController` wiring in `mfe-dashboards`.

## What Was Built

1. **Task 1 — `api/app/dashboard_query.py` & `POST /api/v1/dashboards/query` `[HUMAN REVIEW]`:**
   - Configurable starting hard limits: `MAX_WIDGETS_PER_DASHBOARD = 24` (updated in `api/app/routers/dashboards.py` and `ui/packages/mfe-dashboards/src/DashboardsView.tsx`, down from `40`), `MAX_QUERIES_PER_WIDGET = 4`, `MAX_SERIES_PER_CHART = 20`, `MAX_RATE_WINDOW_SECONDS = 6 * 3600`.
   - `escape_promql_matcher_value` escapes backslashes, double quotes, `\n`, and `\r` before passing structured queries to the existing `api/app/promql/` lexer/parser/compiler subset (`rate`, `avg_over_time`, `sum`, `avg`, `min`, `max`, `quantile`, `by (host_id)`).
   - Rejects `tenant_id` in both matchers and `by (...)` grouping labels.
   - Canonical AST normalization deduplicates identical queries within a single batch request (even with different matcher/label ordering).
   - `TenantQueryCache` keys strictly by `(str(tenant_id), normalized_query, start_bucket, end_bucket, step_seconds)` with bounded LRU eviction (`512` entries, `15s` TTL) — **`[HUMAN REVIEW]`**.
   - `TenantConcurrencyLimiter` enforces per-tenant in-flight caps (`4` default) returning HTTP `503` with `Retry-After: 1` when exhausted.
   - `rate()` queries spanning `> 6h` (total window or range vector) return HTTP `422` with a clear message and hint.
   - Per-widget typed result envelope (`ok | empty | partial | error | limit_exceeded | disabled`) isolates failures so one broken query never blanks the dashboard.
   - `api/app/promql/compiler.py` already supported `by (host_id)`, all required functions, and parameterized SQL (`%(param)s`), so no changes were needed there.

2. **Task 2 — `mfe-dashboards` batched endpoint & visible-only loading:**
   - Updated `ui/packages/mfe-dashboards/src/dashboardsApi.ts` with `batchQueryDashboards`, typed request/response models, limit constants (`24`/`4`/`20`/`6h`), and `escapePromqlMatcherValue`.
   - Updated `fetchDashboardLiveData` to issue a single `POST /api/v1/dashboards/query` for visible metric widgets, passing `AbortSignal` and surfacing per-widget errors and `rateHint`.
   - Added `IntersectionObserver` visible-only widget tracking in `DashboardGridCanvas.tsx` (gracefully falling back to all widgets when `IntersectionObserver` is unavailable, e.g. jsdom).
   - Wired `AbortController` stale-request cancellation and a `dashboard-rate-window-hint` banner in `DashboardsView.tsx`.

3. **Task 3 — Unit & security tests:**
   - Created `api/tests/test_dashboard_batch_query.py` covering limit constants, matcher escaping round-trip, `tenant_id` rejection, intra-batch dedup, cross-tenant cache miss / same-tenant hit, concurrency cap (`503` + `Retry-After`), `rate()` window cap (`422` + hint), `24`/`4`/`20` caps, partial widget errors, and disabled queries.
   - Updated `ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx` to mock `/api/v1/dashboards/query` and added a test verifying `escapePromqlMatcherValue`, `POST /api/v1/dashboards/query` with `AbortSignal`, and rendering of `dashboard-rate-window-hint`.

## Deviations from Plan

- **[Rule 1 - Bug] Fixed test auth override in `api/tests/test_dashboard_batch_query.py`:** `require_permission("metrics:read")` creates a new closure per call, so `_make_test_app` overrides `get_current_tenant` instead of the closure object.
- **[No change needed] `api/app/promql/compiler.py`:** Already supports `by (host_id)`, `rate`, `avg_over_time`, `sum`, `avg`, `min`, `max`, `quantile`, and parameterized matchers (`=`, `!=`, `=~`, `!~`).

## Verification

- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboard_batch_query.py api/tests/test_dashboards_contract.py api/tests/test_dashboards_phase60_fixes.py -q`
  - Result: `19 passed, 2 warnings in 0.57s`
- `cd ui && ./node_modules/.bin/vitest run --config apps/console/vite.config.ts packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx`
  - Result: `Test Files 1 passed (1), Tests 13 passed (13), Duration 2.39s`

## Commit

- `c9c7ac7`: `feat(dashboards): add batched dashboard query endpoint and fan-out controls [HUMAN REVIEW]`

## Self-Check: PASSED

- All 7 changed/created files verified and committed in `c9c7ac7`.
- Both pytest (`19 passed`) and vitest (`13 passed`) suites executed and passed.
- Human security review for tenant-isolated cache keys (`TenantQueryCache`) remains deferred to real-server validation per `AGENTS.md`.
