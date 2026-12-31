---
phase: 62
plan: 02
subsystem: ui/mfe-dashboards
tags: [dashboards, drift-closure, batch-query, series-overrides, typescript]
requires:
  - Phase 61 widgets and API mapping
provides:
  - Complete TS batch-query request/response fields (`time_shift`, `include_band`, `formula`, `compare_offset`, `band_role`)
  - Live batch-query wiring for `gauge`, `bar_gauge`, and `heatmap` widgets
  - Schema-reconciled `seriesOverrides` / `toApiSeriesOverride` (`query_id`, `color`, `scale`, `dashed`)
affects:
  - ui/packages/mfe-dashboards/src/dashboardsApi.ts
  - ui/packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx
tech-stack:
  added: []
  patterns: [schema-aligned TS DTOs, backward-compatible snake_case/camelCase normalization]
key-files:
  created: []
  modified:
    - ui/packages/mfe-dashboards/src/dashboardsApi.ts
    - ui/packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx
decisions:
  - Introduced `SeriesOverrideStyle` (`ChartStyle | 'dashed'`) and `SeriesOverrideScale` (`'linear' | 'log'`) instead of widening `ChartStyle`, keeping existing chart/modal controls strictly typed.
  - Preserved `compare_offset` and `band_role` during `batchQueryDashboards` series normalization as well as on `DashboardSeriesResult`.
  - Used `w.config.heatmapMetric` as a fallback metric name when a `heatmap` widget lacks `metricName`.
status: complete
security_review: "[HUMAN REVIEW] HR-D7 remains NOT REVIEWED"
---

# Phase 62 Plan 02: Frontend Batch-Query & `seriesOverrides` Drift Closure Summary

**Wired `toApiWidgetQueryOptions()` (`time_shift`, `include_band`, `formula`) into `fetchDashboardLiveData` batch queries, expanded `isMetricWidget` to include `gauge`, `bar_gauge`, and `heatmap`, and reconciled `seriesOverrides` / `toApiSeriesOverride` with `contracts/v1/znv-dashboard.v1.schema.json`.**

## Changes Made

1. **`ui/packages/mfe-dashboards/src/dashboardsApi.ts`**
   - Added `SeriesOverrideStyle = ChartStyle | 'dashed'` and `SeriesOverrideScale = 'linear' | 'log'`.
   - Extended `SeriesOverrideConfig` and `ApiSeriesOverride` with optional `queryId`/`query_id`, `color`, `scale`, and `'dashed'` style literal while preserving `seriesKey`/`stacked`/`top_n` backwards compatibility.
   - Updated `normalizeSeriesOverride` and `toApiSeriesOverride` to preserve `query_id`, `color`, `scale`, and `style: 'dashed'`; removed the now-unused `VALID_CHART_STYLES` constant.
   - Added optional `time_shift?: CompareOffset | null`, `include_band?: boolean`, and `formula?: string | null` to `DashboardStructuredQuery`.
   - Added optional `compare_offset?: CompareOffset | null` and `band_role?: 'min' | 'max' | null` to `DashboardSeriesResult`, and preserved both fields in `batchQueryDashboards` response normalization.
   - Expanded `isMetricWidget` in `fetchDashboardLiveData` to include `gauge`, `bar_gauge`, and `heatmap` (with `w.config.heatmapMetric` fallback when `w.config.metricName` is absent).
   - Wired `toApiWidgetQueryOptions(w.config)` into `batchWidgets` construction, forwarding `time_shift`, `include_band`, and `formula` onto both multi-query and single-metric outbound `POST /api/v1/dashboards/query` widget queries.

2. **`ui/packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx`**
   - Added 3 regression tests under `Phase 62 Drift Closure Regressions`:
     - `fetchDashboardLiveData sends time_shift, include_band, and formula on POST /api/v1/dashboards/query`
     - `fetchDashboardLiveData triggers live batch queries for gauge, bar_gauge, and heatmap widgets`
     - `toApiSeriesOverride preserves query_id, color, scale, and style: dashed`

## Verification

- `node ui/scripts/check-mfe-boundaries.mjs` — **PASSED** (`exit 0`, `0 cross-MFE imports across 13 mfe-* packages (174 files scanned)`)
- `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/` — **PASSED** (`exit 0`, `Test Files 3 passed (3)`, `Tests 36 passed (36)`)
- `cd ui && bun run --cwd apps/console lint` — **PASSED** (`exit 0`, `tsc --noEmit` + `i18n content lint passed`)

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Test import name mismatch (`fetchLiveData` → `fetchDashboardLiveData`)**
- **Found during:** Verification (initial `vitest` and `tsc --noEmit` run)
- **Issue:** Plan 62-02 referenced `fetchLiveData`, but the exported function in `dashboardsApi.ts` is `fetchDashboardLiveData`.
- **Fix:** Updated the new regression tests in `Phase61Widgets.test.tsx` to import and call `fetchDashboardLiveData`.
- **Files modified:** `ui/packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx`

**2. [Rule 3 - Blocking] Removed unused `VALID_CHART_STYLES` constant**
- **Found during:** Verification (`tsc --noEmit` error `TS6133`)
- **Issue:** Replacing `VALID_CHART_STYLES` with `VALID_SERIES_OVERRIDE_STYLES` in `normalizeSeriesOverride` left `VALID_CHART_STYLES` unused.
- **Fix:** Removed `VALID_CHART_STYLES` from `dashboardsApi.ts`.
- **Files modified:** `ui/packages/mfe-dashboards/src/dashboardsApi.ts`

## Constraints & Gates

- No changes made to `api/` or `storage/`.
- No packages installed.
- No `git commit` run (left for orchestrator/user).
- `[HUMAN REVIEW]` **`HR-D7` remains NOT REVIEWED**.

## Self-Check: PASSED
- Both modified files exist and passed MFE boundary check, `vitest` (36/36), and `tsc --noEmit` + i18n lint.
