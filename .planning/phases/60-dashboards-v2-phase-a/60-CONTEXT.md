# Phase 60 Context — Dashboards v2 (Phase A: Bug Fixes, Batched Query, `@zenvora/metric-kit` & Demo Built-ins)

**Date:** 2026-12-29
**Baseline commit:** `03ce3b3` (`fix(tests,a11y): align api test drifts, fix metrics picker labels, ignore tsbuildinfo`)
**Source brief:** `concepts_brief.md` (post-EGM brainstorm synthesis, `2026-12-29`)
**Status:** Planned (`[HUMAN REVIEW]` retained for kiosk token fix and batched query tenant cache keys)

## Objective

Make Zenvora dashboards usable, accurate, and visually rich for a live demo by fixing existing root-cause bugs first, introducing a bounded batched query endpoint (`POST /api/v1/dashboards/query`), extracting shared pickers/catalog into `@zenvora/metric-kit` with a cross-MFE lint rule, grouping series by PromQL `by (host_id)`, adding Top N horizontal bars and a 4-query editor, and shipping 3 built-in dashboards through the existing `template_key` mechanism — with **no Postgres migration (`00029_*`)** and **no `.znv` format infrastructure** in Phase A.

## Reusable Assets (verified on disk)

- **Existing widgets (6 of 7 already exist):** `chart`, `number`, `table`, `health_list`, `problem_list`, `text` (`api/app/routers/dashboards.py:55`, `ui/packages/mfe-dashboards/src/dashboardsApi.ts:3-9`).
- **Existing rich ECharts reference:** `ui/packages/mfe-metrics/src/MetricChart.tsx:200-430` (multi-series `PromqlMatrixSeries[]`, gradient area fills, dashed threshold `markLine`s, `markPoint` markers, `dataZoom`, HTML-escaped tooltips).
- **Color-blind chart themes & reduced motion:** `ui/packages/design-system/src/charts/chartTheme.ts:1-224`.
- **12-column pointer drag/resize grid:** `ui/packages/mfe-dashboards/src/DashboardGridCanvas.tsx:19-260`.
- **Sanitized Markdown renderer:** `ui/packages/mfe-dashboards/src/SafeTextRenderer.tsx:81-279` (strict `#/` and `https://` allowlist, no raw HTML).
- **Formula-safe CSV/JSON/PNG export:** `ui/packages/mfe-dashboards/src/exportUtils.ts:10-293`.
- **Shared pickers & catalog to extract:** `MetricPicker.tsx`, `TargetPicker.tsx`, `metricCatalog.ts:15-179` (currently inside `ui/packages/mfe-metrics/src/`).
- **PromQL subset:** `api/app/promql/compiler.py:23-28,98-99,135-136,435-437` (`rate`, `avg_over_time`, `sum`, `avg`, `min`, `max`, `quantile`, `by (host_id)`, matchers `=`, `!=`, `=~`, `!~`). `m.host_id` is the indexed top-level column.
- **Database schema (unchanged in Phase A):** `storage/postgres/migrations/00015_u13_dashboards_reports.sql:7-46` (`dashboards` with `template_key`, `variables` JSONB, `widgets` JSONB, `current_version`; `dashboard_versions`; `dashboard_kiosk_tokens`).

## Locked Decisions

1. **Bug fixes first (each its own small commit before new features):**
   - Fix template drift at the source (`api/app/routers/dashboards.py:130-285` snake_case + legacy metric IDs → frontend camelCase + real catalog IDs); add template schema/catalog test.
   - Remove silent CPU fallback in `normalizeWidget` (`dashboardsApi.ts:318-353`); invalid widgets render a clear `"configuration error"` state.
   - Fix Share modal `422` (`DashboardsView.tsx:608-612` omits required `name`).
   - Fix Kiosk token mismatch (`dashboards.py:3063-3067` `token_meta` vs `dashboardsApi.ts:731` `token_info`, and remove `&token={raw_token}` from `kiosk_url` at `dashboards.py:3062`) — **`[HUMAN REVIEW]`**.
   - Generate dashboard TS types from OpenAPI or add contract tests so drift fails the build.
   - Verify `metricCatalog.ts` IDs (including `system.load.1m`, not `system.load.average.1m`) against what `agent/` emits and add a test.
2. **Additive schema — NO migration `00029` in Phase A:**
   - Add optional fields (`queries`, `splitBy`, `topN`, `thresholds`) to existing widget JSON.
   - Existing `dashboards` and `dashboard_versions` rows remain valid with zero dual-read window.
   - `00029` is reserved only if a breaking change is ever needed in a future phase (if so, migrate `dashboards` and `dashboard_versions` together with a version-aware reader and restore tests).
3. **Query fan-out & `rate()` controls:**
   - Single batched query endpoint (`POST /api/v1/dashboards/query`) with identical-query deduplication, short-TTL tenant-scoped cache (`tenant_id` in cache key — **`[HUMAN REVIEW]`**), and per-tenant concurrency cap.
   - Starting limits (measure & tune): `24` widgets/dashboard (down from `40`), `4` queries/widget, `20` series/chart.
   - Visible-only widget loading and `AbortController` stale-request cancellation.
   - Limit `rate()` queries to short windows (~`6h`, tune after measuring) with a visible hint; built-ins use gauges or short-range rates.
   - Measure p95 for `Fleet Overview` with `100` and `1,000` simulated servers, before and after.
4. **Package boundary:**
   - Extract `metricCatalog`, `MetricPicker`, and `TargetPicker` into `@zenvora/metric-kit` (`ui/packages/metric-kit/`).
   - Both `mfe-metrics` and `mfe-dashboards` depend on `@zenvora/metric-kit` with no cycles.
   - Add a lint rule banning cross-MFE imports.
5. **Phase A UI & built-ins:**
   - Group series by `host_id` via PromQL `by (host_id)` (not `by (host)`).
   - Add Top N horizontal bars (ECharts bar variant), multi-query editor (max 4 queries/widget), HTML table legend outside canvas (`last`/`min`/`max`/`avg`), shared tooltip + `echarts.connect(dashboardGroupId)` crosshair sync (time-series only).
   - Separate view vs edit modes; collapse inline widget buttons into `"⋯"` menu; fix title truncation (`DB-F2`) and false freshness badge (`DB-F8`).
   - 3 built-ins via existing `template_key`: `Fleet Overview`, `Server Detail` (`$host_id`), and `Problems & Alerts`.

## Deferred to Phase B (Portability & Later Enhancements)

- Cross-install portability (minimal validated plain-JSON download/upload without migration, or full `.znv` JSON envelope + Draft 2020-12 validator + import preview + CI validate script + upload security review).
  - Note: verified that existing `POST /api/v1/config/export` and `/config/import` (`api/app/routers/saas_completeness.py:737-785`) return empty category lists and do not persist imports, so they cannot substitute for Phase B.
- Ed25519 signing, `TemplateSource` abstraction, and `.znv` CLI.
- Rollup-based `rate()` storing per-interval counter deltas.
- Separate formula grammar / cross-query formulas (`A / B`) and PromQL binary operators/`topk`/`offset`.
- Widgets: heatmap, histogram, logs panel, SLO widget, alerts list, gauge, bar gauge.
- Chart features: dual y-axis, compare to previous period, min/max bands, log scale.
- Built-ins: Storage Capacity, Platform Health, Windows (separate), Network Devices (unless SNMP data exists in demo), Telegraf.
