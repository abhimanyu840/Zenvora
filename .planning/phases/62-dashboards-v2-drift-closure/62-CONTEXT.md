# Phase 62 Context — Dashboards v2 Drift Closure & Live Wiring Fixes

**Date:** 2026-12-30
**Baseline:** `de4e111` + uncommitted Phase 61 changes
**Source report:** `docs/designs/2026-12-30_DRIFT_REPORT.md`
**Status:** Planned (`3` plans in `2` waves; Wave 1 backend + frontend run in parallel)

## Objective

Close the **7 concrete live wiring drifts** discovered by `/egm-drift-report` after Phase 61 execution without expanding scope or altering approved Phase 61 contracts:
1. Preserve `.znv` template variables (`host_id`, `device`, `array_id`, `pool`, `component`, etc.) through `_normalize_variables` (`api/app/routers/dashboards.py:611-617`).
2. Align `DashboardCreateRequest.template_key` `max_length` (`64` → `128`) with `ZnvDashboard.id` (`api/app/routers/dashboards.py:623`).
3. Preserve existing `visibility` and `team_id` during `conflict_mode="replace"` (`api/app/routers/dashboards_znv.py`).
4. Normalize widget-level `formula` (e.g. `telegraf-host-overview.znv:46-60`) into a `queries[]` entry at import/template load so `dashboard_query.py` evaluates it directly.
5. Fix stale docstring in `api/app/schema_compat.py:6-7` (`00001..00027` → `00001..00029`, `CURRENT_PG_SCHEMA_HEAD = 29`).
6. Wire `toApiWidgetQueryOptions()` into `batchWidgets`, add `time_shift`/`include_band`/`formula`/`compare_offset`/`band_role` to TS types, and include `gauge`/`bar_gauge`/`heatmap` in `isMetricWidget` (`ui/packages/mfe-dashboards/src/dashboardsApi.ts`).
7. Reconcile `seriesOverrides` fields (`query_id`, `color`, `scale`, `dashed`) between `dashboardsApi.ts` and `contracts/v1/znv-dashboard.v1.schema.json`.

## Explicitly Out of Scope (Unchanged / Deferred)
- `B-6`: Ed25519 signing keys (`PINNED_PUBLIC_KEYS` stays empty).
- `M-1`: Dedicated server-side `1,000`-server `StatusGridWidget`/`HeatmapWidget` projection endpoint.
- Stage 8: `telegraf-host-overview.znv` stays hidden until `influx-telegraf` ingest exists.
- Valkey-backed distributed query cache/limiter & ClickHouse SQL `LIMIT`/`max_execution_time`.
- All `[HUMAN REVIEW]` gates (`HR-D1..HR-D9`) remain **NOT REVIEWED**.
