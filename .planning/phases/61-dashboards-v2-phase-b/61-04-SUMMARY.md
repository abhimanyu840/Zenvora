---
phase: 61
plan: 04
subsystem: ui/mfe-dashboards
tags: [dashboards, widgets, echarts, stylex, i18n, xss-safety]
requires: [61-02]
provides:
  - canonical-13-widget-types-ts
  - dual-axis-compare-band-annotations
  - gauge-bar-gauge-heatmap-status-grid-widgets
  - operational-panels-alerts-logs-slos
affects:
  - ui/packages/mfe-dashboards
  - ui/packages/shell/src/i18n/en.json
tech-stack:
  added: []
  patterns:
    - pure-echarts-option-builder
    - bounded-1000-host-aggregation-and-paging
    - abortable-operational-panel-fetching
    - html-escaped-annotation-tooltips-with-url-allowlist
key-files:
  created:
    - ui/packages/mfe-dashboards/src/widgets/GaugeWidget.tsx
    - ui/packages/mfe-dashboards/src/widgets/HeatmapWidget.tsx
    - ui/packages/mfe-dashboards/src/widgets/StatusGridWidget.tsx
    - ui/packages/mfe-dashboards/src/widgets/OperationalPanels.tsx
    - ui/packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx
  modified:
    - ui/packages/mfe-dashboards/src/dashboardsApi.ts
    - ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx
    - ui/packages/mfe-dashboards/src/dashboards.stylex.ts
    - ui/packages/shell/src/i18n/en.json
key-decisions:
  - "Exposed pure buildTimeSeriesChartOption and formatAnnotationTooltipHtml helpers for direct unit testing of dual y-axes, compare overlays, min/max bands, and XSS escaping."
  - "Bounded HeatmapWidget to MAX_HEATMAP_HOST_ROWS=40 and MAX_HEATMAP_TIME_BUCKETS=24 with explicit truncation notice; paged StatusGridWidget at DEFAULT_STATUS_GRID_PAGE_SIZE=100 while computing fleet summary over all hosts."
  - "Bound OperationalPanels directly to verified FastAPI endpoints (/api/v1/alerts/firing, /api/v1/logs/query, /api/v1/slos?include_evaluation=true) with AbortController cancellation and zero cross-MFE imports."
requirements-completed: [DB2-01, DB2-03, DB2-04, DB2-05, DB2-06, DB2-07]
status: complete
security_review: "[HUMAN REVIEW] HR-D7 — NOT REVIEWED"
completed: 2026-12-30
---

# Phase 61 Plan 04: Rich Chart Features & 6 New Widget Types Summary

Implemented the canonical 13-type `WidgetType` union and `VALID_WIDGET_TYPES` set in `@zenvora/mfe-dashboards`, added dual y-axis / compare-overlay / min-max band / escaped annotation support to `DashboardWidgetCard.tsx`, and built 4 modular widget components covering Gauge/Bar Gauge, Fleet Heatmap, 1,000-host Status Grid, and live Alerts/Logs/SLO operational panels.

## Files Created & Modified

**Modified:**
- `ui/packages/mfe-dashboards/src/dashboardsApi.ts` — Expanded `WidgetType` and `VALID_WIDGET_TYPES` to all 13 canonical types (`chart`, `table`, `number`, `health_list`, `problem_list`, `text`, `gauge`, `bar_gauge`, `alerts_list`, `logs_panel`, `slo_panel`, `heatmap`, `status_grid`); added `SeriesOverrideConfig`, `WidgetCompareConfig`, `CompareOffset`, `AnnotationSource`, `WidgetAnnotationEvent`, `normalizeSeriesOverride`, `normalizeCompareOffset`, `normalizeAnnotations`, `toApiSeriesOverride`, and `toApiWidgetQueryOptions`.
- `ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx` — Added exported `buildTimeSeriesChartOption`, `formatAnnotationTooltipHtml` (HTML-escaped + `isAllowedLinkHref` validated), and `resolveAnnotationsForWidget`; added dual y-axes, dashed compare overlays (`1h`/`1d`/`7d`), shaded min/max bands, vertical annotation `markLine`s, and clean dispatch for all 7 new widget types.
- `ui/packages/mfe-dashboards/src/dashboards.stylex.ts` — Added StyleX definitions using `@zenvora/styles/tokens.stylex` for gauge, bar gauge, heatmap truncation notice, status grid tiles/summary/pager, and operational panel banners/rows.
- `ui/packages/shell/src/i18n/en.json` — Added new `widgetTypes`, `states`, `chart`, `gauge`, `heatmap`, `statusGrid`, `alertsPanel`, `logsPanel`, and `sloPanel` keys (did not modify `es.json`).

**Created:**
- `ui/packages/mfe-dashboards/src/widgets/GaugeWidget.tsx` — Radial SVG gauge and horizontal bar gauge with semantic threshold colors, text labels, and `role="meter"` accessibility attributes.
- `ui/packages/mfe-dashboards/src/widgets/HeatmapWidget.tsx` — Color-blind-safe ECharts fleet heatmap (`COLORBLIND_DARK_PALETTE` / `COLORBLIND_LIGHT_PALETTE` from `chartTheme.ts`), aggregated for 1,000 hosts (`MAX_HEATMAP_HOST_ROWS = 40`, `MAX_HEATMAP_TIME_BUCKETS = 24`) with explicit truncation notice and HTML-escaped tooltip.
- `ui/packages/mfe-dashboards/src/widgets/StatusGridWidget.tsx` — Keyboard-focusable tile grid paged at 100 hosts per page with full-fleet summary counts (total, healthy, degraded, offline).
- `ui/packages/mfe-dashboards/src/widgets/OperationalPanels.tsx` — `AlertsListWidget` (`GET /api/v1/alerts/firing`), `LogsPanelWidget` (`GET /api/v1/logs/query`), and `SloPanelWidget` (`GET /api/v1/slos?include_evaluation=true`) with `AbortController` cancellation, all 5 states (`loading`, `empty`, `error`, `stale`, `populated`), `isAllowedLinkHref` link validation, and `useI18n()` strings.
- `ui/packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx` — 12 unit/render tests covering all 13 canonical widget types, `snake_case` API mapping, dual y-axes/compare overlays/bands/annotations, XSS escaping in annotation tooltips, radial & bar gauges, 1,000-host heatmap aggregation, 1,000-host status grid paging & focus, operational panel states/endpoints, and `DashboardWidgetCard` dispatch.

## Endpoint Verification (read-only)

- Alerts: `GET /api/v1/alerts/firing` (`api/app/routers/alerts.py:1350`, returns `{ firing: FiringAlert[] }`)
- Logs: `GET /api/v1/logs/query` (`api/app/routers/logs.py:75`, params `window`, `limit`, `host_id`, `severity`, `search`, returns `LogsQueryResponse`)
- SLOs: `GET /api/v1/slos` (`api/app/routers/service_health.py:1895`, param `include_evaluation=true`, optional `service_id`, returns `{ slos: EvaluatedSlo[] }`)
- Hosts: `GET /api/v1/hosts` (`api/app/routers/hosts.py:664`)

## Verification Results

- `node ui/scripts/check-mfe-boundaries.mjs` → **PASS** (`MFE boundary check passed: 0 cross-MFE imports across 13 mfe-* packages (173 files scanned).`)
- `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/Phase61Widgets.test.tsx` → **PASS** (`Test Files 1 passed (1), Tests 12 passed (12)`)
- `cd ui && bun run --cwd apps/console lint` → **PASS** (`tsc --noEmit` exit 0; `i18n content lint passed (/home/abhimanyu-kumar/code_playground/Zenvora/ui/packages/shell/src/i18n/en.json).`)

## Deviations & Fixes

1. **[Rule 1 - Bug] Declaration order in `DashboardWidgetCard.tsx`** — `gaugeLatestValue` initially referenced `resolvedChartData.entries` before `resolvedChartData` was declared, causing TS2448/TS2454 and a runtime `ReferenceError`. Reordered `resolvedChartData` above `gaugeLatestValue`.
2. **[Rule 1 - Test isolation] Duplicate mounted `LogsPanelWidget`** — Test rendered multiple `LogsPanelWidget` instances in one test without unmounting, causing `getByTestId('logs-panel-stale')` to match two elements. Added explicit `unmount()` between state checks.

## Constraints Honored

- No files under `api/` or `storage/` were modified.
- `ui/packages/shell/src/i18n/es.json` was not touched.
- No packages installed; no `git commit` executed.
- Security gate `HR-D7` (text & tooltip sanitization) remains **NOT REVIEWED**.

## Self-Check: PASSED

All 9 scoped files exist on disk and all 3 verification commands exited 0.
