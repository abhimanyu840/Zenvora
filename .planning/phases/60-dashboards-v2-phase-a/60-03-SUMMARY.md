---
phase: 60
plan: 03
subsystem: ui
tags: [metric-kit, mfe-boundaries, monorepo, refactor, vitest, typescript]
requires: [60-02]
provides: ["@zenvora/metric-kit", "ui/scripts/check-mfe-boundaries.mjs"]
affects: [mfe-metrics, mfe-dashboards, mfe-alerts, console]
status: complete
plan_head_before: c9c7ac7
plan_head_after: 32cc554
commits: 1
completed: 2026-12-29
key-files:
  created:
    - ui/packages/metric-kit/package.json
    - ui/packages/metric-kit/src/index.ts
    - ui/packages/metric-kit/src/types.ts
    - ui/packages/metric-kit/src/metricCatalog.ts
    - ui/packages/metric-kit/src/MetricPicker.tsx
    - ui/packages/metric-kit/src/TargetPicker.tsx
    - ui/scripts/check-mfe-boundaries.mjs
  modified:
    - ui/tsconfig.base.json
    - ui/apps/console/vite.config.ts
    - ui/package.json
    - ui/packages/mfe-metrics/package.json
    - ui/packages/mfe-metrics/src/index.ts
    - ui/packages/mfe-metrics/src/metricsApi.ts
    - ui/packages/mfe-metrics/src/MetricChart.tsx
    - ui/packages/mfe-metrics/src/MetricsTable.tsx
    - ui/packages/mfe-metrics/src/MetricsU6.test.tsx
    - ui/packages/mfe-metrics/src/MetricsView.tsx
    - ui/packages/mfe-metrics/src/PromqlStudio.tsx
    - ui/packages/mfe-dashboards/package.json
    - ui/packages/mfe-alerts/package.json
    - ui/packages/mfe-alerts/src/AlertRuleBuilderView.tsx
    - ui/packages/mfe-alerts/src/GuidedRuleBuilder.tsx
    - ui/packages/mfe-alerts/src/RuleBacktestChart.tsx
    - ui/packages/mfe-alerts/src/ruleTemplates.ts
    - api/tests/test_dashboards_phase60_fixes.py
---

# Phase 60 Plan 03: Extract `@zenvora/metric-kit` & Ban Cross-MFE Imports Summary

Extracted `metricCatalog.ts`, `MetricPicker.tsx`, `TargetPicker.tsx`, and the 5 shared types into `@zenvora/metric-kit` (`ui/packages/metric-kit/`), eliminated the only existing cross-MFE import (`mfe-alerts` -> `mfe-metrics`), and added a dependency-free cross-MFE boundary check script wired into `ui/package.json`.

## Commits

- `32cc554`: `refactor(ui): extract @zenvora/metric-kit and enforce MFE import boundaries` (25 files changed, +187/-36)

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Migrated `mfe-alerts` off `@zenvora/mfe-metrics` to `@zenvora/metric-kit`**
- **Found during:** Task 1 / Task 2 grep for `@zenvora/mfe-`
- **Issue:** `ui/packages/mfe-alerts/` imported `KNOWN_METRIC_CATALOG`, `findCatalogMetric`, and `formatMetricValue` from `@zenvora/mfe-metrics` across 4 source files (`AlertRuleBuilderView.tsx:26`, `GuidedRuleBuilder.tsx:14`, `RuleBacktestChart.tsx:7`, `ruleTemplates.ts:1`) and `package.json:12`, which would fail the new cross-MFE boundary check.
- **Fix:** Switched those 4 files and `ui/packages/mfe-alerts/package.json` to depend on `@zenvora/metric-kit`.
- **Commit:** `32cc554`

**2. [Rule 3 - Blocking] Added `@zenvora/metric-kit` alias to `ui/apps/console/vite.config.ts`**
- **Found during:** Task 1 alias inspection
- **Issue:** `ui/apps/console/vite.config.ts` maintains its own `aliases` map mirroring `ui/tsconfig.base.json`. Without it, Vite/Vitest would fail to resolve `@zenvora/metric-kit`.
- **Fix:** Added `'@zenvora/metric-kit': fromRoot('../../packages/metric-kit/src/index.ts')` to `ui/apps/console/vite.config.ts`.
- **Commit:** `32cc554`

**3. [Rule 1 - Bug] Updated `METRIC_CATALOG_PATH` in `api/tests/test_dashboards_phase60_fixes.py`**
- **Found during:** Task 1 repo-wide grep for `metricCatalog`
- **Issue:** `api/tests/test_dashboards_phase60_fixes.py:18` referenced the old path `ui/packages/mfe-metrics/src/metricCatalog.ts`.
- **Fix:** Updated to `ui/packages/metric-kit/src/metricCatalog.ts`.
- **Commit:** `32cc554`

## Notes

- `bun install` was **not** run (per policy: no package manager installs). `ui/node_modules/@zenvora/metric-kit` symlink does not yet exist on disk; resolution works via `ui/tsconfig.base.json` and `ui/apps/console/vite.config.ts` path aliases until the next workspace install.
- Re-exported `MetricPicker`, `TargetPicker`, and `metricCatalog` symbols from `ui/packages/mfe-metrics/src/index.ts` for backwards compatibility with non-MFE consumers (e.g., `shell`).

## Verification

- `node ui/scripts/check-mfe-boundaries.mjs` -> PASS: `0 cross-MFE imports across 13 mfe-* packages (168 files scanned).`
- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_phase60_fixes.py -q` -> PASS: `4 passed, 1 warning in 0.37s`
- `cd ui && ./node_modules/.bin/vitest run --config apps/console/vite.config.ts packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx packages/mfe-metrics/src/ packages/mfe-alerts/src/` -> PASS: `Test Files 5 passed (5), Tests 37 passed (37)`
- `cd ui && ./node_modules/.bin/tsc -p apps/console/tsconfig.json --noEmit` -> PASS: exit code 0, zero errors
- `cd ui && ./node_modules/.bin/tsc -p tsconfig.base.json --noEmit` -> pre-existing `apps/web/` `@/` alias errors (not configured in `tsconfig.base.json`); unrelated to this plan.

## Self-Check: PASSED
