---
phase: 60
plan: 05
subsystem: dashboards
tags: [dashboards, echarts, multi-series, top-n, metric-kit, templates, benchmark]
requires: [60-03, 60-04]
provides:
  - Additive widget config (queries, splitBy, topN, thresholds, stacked, top_n)
  - Multi-series ECharts & Top N horizontal bar rendering with outside-canvas HTML table legend
  - 4-query WidgetEditorModal using @zenvora/metric-kit MetricPicker & TargetPicker
  - 3 demo-ready built-in templates (fleet_overview, server_detail, problems_alerts)
  - In-process Fleet Overview micro-benchmark report (100 and 1,000 simulated servers)
affects:
  - ui/packages/mfe-dashboards
  - api/app/routers/dashboards.py
  - docs/validation/phase-60-dashboard-bench.md
tech-stack:
  added: []
  patterns:
    - Additive widget JSON config without Postgres migration 00029
    - Per-dashboard echarts.connect(dashboardGroupId) crosshair sync (time-series only)
    - Outside-canvas HTML table legend with keyboard-accessible aria-pressed toggles
    - Debounced AbortController live preview in WidgetEditorModal
key-files:
  created:
    - scripts/bench_dashboard_query.py
    - docs/validation/phase-60-dashboard-bench.md
  modified:
    - ui/packages/mfe-dashboards/src/dashboardsApi.ts
    - ui/packages/mfe-dashboards/src/dashboards.stylex.ts
    - ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx
    - ui/packages/mfe-dashboards/src/DashboardGridCanvas.tsx
    - ui/packages/mfe-dashboards/src/DashboardsView.tsx
    - ui/packages/mfe-dashboards/src/DashboardModals.tsx
    - ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx
    - api/app/routers/dashboards.py
    - api/tests/test_dashboards_phase60_fixes.py
decisions:
  - Kept queries, splitBy, topN, and thresholds strictly inside DashboardWidgetConfig so no Postgres migration (00029) is needed and existing dashboards/dashboard_versions rows continue to work.
  - Preserved DashboardWidget schema parity with FastAPI DashboardWidgetPayload (verified by test_dashboards_contract.py).
  - Replaced legacy 4 DASHBOARD_TEMPLATES entries with fleet_overview, server_detail ($host_id), and problems_alerts using only verified catalog metrics and gauge queries.
metrics:
  tasks: 4
  commits: 1
  plan_head_before: 32cc554
  plan_head_after: 0cedc7b
  completed: "2026-12-29"
status: complete
---

# Phase 60 Plan 05: Multi-Series Charts, Top N Bars, 4-Query Editor, 3 Built-ins & p95 Benchmark Summary

**Commit:** `0cedc7b` (`feat(dashboards): add multi-series charts, Top N bars, 4-query editor, and 3 built-ins`)

## What Was Built

1. **Task 1 — Additive widget JSON & rich multi-series ECharts**
   - Extended `ChartStyle` (`'line' | 'area' | 'bar' | 'stacked' | 'top_n'`) and `DashboardWidgetConfig` (`queries` max `4`, `splitBy: 'host_id'`, `topN: { n, by }`, `thresholds`) in `ui/packages/mfe-dashboards/src/dashboardsApi.ts`. Zero Postgres migration (`00029`) required.
   - Updated `normalizeWidget()` to validate `queries` (flagging `Configuration error` if `> 4` queries), `splitBy`, `topN`, and `thresholds` while preserving backwards compatibility for single-`metricName` rows.
   - Updated `fetchDashboardLiveData()` to forward `queries`, `splitBy: 'host_id'`, and `topN.n` into `POST /api/v1/dashboards/query`.
   - Upgraded `ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx` with:
     - Multi-series `by (host_id)` grouped charts (`line`, `area`, `bar`, `stacked`) reusing `MetricChart.tsx` patterns and `chartTheme.ts`.
     - Top N horizontal bar variant (`chartStyle: 'top_n'`).
     - Outside-canvas HTML table legend (`Last` / `Min` / `Max` / `Avg`) with keyboard-accessible `aria-pressed` series toggle buttons.
     - HTML-escaped shared tooltip (`trigger: 'axis'`, `confine: true`) and dashed threshold `markLine`s (`warn`/`crit`/`info`).
     - `"Showing top N of M series (ranked by max)"` (or `avg`/`last`) badge when capped at `20` (or `topN.n`).
     - Per-dashboard `echarts.connect(dashboardGroupId)` crosshair sync for time-series widgets only (never for `top_n`), wired through `DashboardGridCanvas.tsx` and `DashboardsView.tsx`.
     - Explicit `Configuration error`, `limit_exceeded`, `error`, `partial`, and empty states.

2. **Task 2 — 4-query editor using `@zenvora/metric-kit`**
   - Replaced free-text `metricName` input in `ui/packages/mfe-dashboards/src/DashboardModals.tsx` with `MetricPicker` and `TargetPicker` from `@zenvora/metric-kit` (zero cross-MFE imports).
   - Added multi-query editing up to `MAX_QUERIES_PER_WIDGET = 4` (`A`..`D`) with function (`Raw / Gauge`, `avg_over_time()`, `rate()`), aggregation, range window, `splitBy: host_id`, display mode, `Top N` controls, unit, threshold editor, and debounced `300ms` live preview with `AbortController`.

3. **Task 3 — 3 built-in dashboards via existing `template_key`**
   - Replaced legacy entries in `DASHBOARD_TEMPLATES` (`api/app/routers/dashboards.py`) with `fleet_overview`, `server_detail` (`$host_id`), and `problems_alerts`, using only verified catalog metrics and gauge queries.
   - Updated `api/tests/test_dashboards_phase60_fixes.py` to allow `queries`, `splitBy`, `topN`, `thresholds` and validate all 3 built-ins against schema and `metricCatalog.ts`.

4. **Task 4 — `Fleet Overview` p95 micro-benchmark (100 & 1,000 simulated servers)**
   - Added `scripts/bench_dashboard_query.py` and recorded hardware info, query counts, dedup/cache hits, and p50/p95 latencies in `docs/validation/phase-60-dashboard-bench.md`.
   - At `100` hosts: unbatched p95 `10.06 ms` (`6` calls) → batched cold p95 `8.45 ms` (`6` calls) → batched warm p95 `1.00 ms` (`0` calls, `6/6` cache hits).
   - At `1,000` hosts: unbatched p95 `83.34 ms` (`6` calls) → batched cold p95 `87.10 ms` (`6` calls) → batched warm p95 `19.04 ms` (`0` calls, `6/6` cache hits).

## Verification Results

- `node ui/scripts/check-mfe-boundaries.mjs` → `0 cross-MFE imports across 13 mfe-* packages (168 files scanned)`
- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_phase60_fixes.py api/tests/test_dashboards_contract.py api/tests/test_dashboard_batch_query.py -q` → `19 passed, 2 warnings in 0.57s`
- `cd ui && ./node_modules/.bin/vitest run --config apps/console/vite.config.ts packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx packages/mfe-metrics/src/ packages/mfe-alerts/src/` → `5 passed (5), 39 passed (39)`
- `cd ui && ./node_modules/.bin/tsc -p apps/console/tsconfig.json --noEmit` → exit `0` (no output)

## Caveats & Follow-up Items

- **Legacy test references:** `api/tests/test_dashboards_u13.py` (outside this plan's verification list) still references old template keys `server_overview` (line 775) and `noc_wall` (lines 1236, 1241) and should be updated when running the full API suite.
- **Real-server validation pending:** Live ClickHouse + PostgreSQL I/O, concurrent multi-tenant limiter contention, and `rate()` 6h queries at scale remain unmeasured (documented in `docs/validation/phase-60-dashboard-bench.md`).
- **Pre-existing untracked files untouched:** `a.out`, `ai-workspace/`, `concepts_brief.md`, `docs/designs/60-dahboard-modifications.md` were not modified or committed.

## Self-Check: PASSED
