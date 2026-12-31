# Phase 62 Verification — Dashboards v2 Drift Closure

**Date:** 2026-12-30
**Baseline:** `de4e111` + uncommitted Phase 61/62 changes
**Status:** `verified_local_pending_live_stack` (`HR-D1..HR-D9` remain **NOT REVIEWED**)

## Executed Verification Battery (Exact Output Summary)

| Command | Result |
|---|---|
| `PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate tests/contracts/fixtures/v1/znv/valid_minimal.znv dashboards/builtin/*.znv` | **PASS** — `6/6 OK` |
| `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_znv_format.py api/tests/test_dashboards_migration_00029.py api/tests/test_dashboard_formula.py api/tests/test_dashboard_query_phase61.py api/tests/test_dashboards_znv_api.py api/tests/test_dashboard_batch_query.py api/tests/test_dashboards_contract.py api/tests/test_dashboards_phase60_fixes.py api/tests/test_dashboards_u13.py api/tests/test_schema_compat.py -q` | **PASS** — `125 passed, 6 warnings in 5.44s` (+4 backend drift regression tests) |
| `node ui/scripts/check-mfe-boundaries.mjs` | **PASS** — `MFE boundary check passed: 0 cross-MFE imports across 13 mfe-* packages (174 files scanned).` |
| `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/` | **PASS** — `Test Files 3 passed (3), Tests 36 passed (36)` (+3 frontend drift regression tests) |
| `cd ui && bun run --cwd apps/console lint` | **PASS** — `tsc --noEmit` exit `0`; `i18n content lint passed (/home/abhimanyu-kumar/code_playground/Zenvora/ui/packages/shell/src/i18n/en.json).` |

## Closed Drifts (`7/7`)
1. `_normalize_variables` (`api/app/routers/dashboards.py:612-632`) — preserves safe variable keys (capped at `20` total, `128`-char values) alongside `host`/`group`.
2. `DashboardCreateRequest.template_key` (`api/app/routers/dashboards.py:638`) — raised `max_length` from `64` → `128`.
3. `conflict_mode="replace"` (`api/app/routers/dashboards_znv.py:648-657`) — preserves `existing.visibility` and `existing.team_id`.
4. Widget-level `formula` promotion (`dashboards_znv.py:378-398`, `template_source.py:60-81`) — promotes `formula` into `queries[]` (`A..D`) when absent.
5. `api/app/schema_compat.py:7` — docstring updated to `00001..00029 (CURRENT_PG_SCHEMA_HEAD = 29)`.
6. `ui/packages/mfe-dashboards/src/dashboardsApi.ts` — added `time_shift`/`include_band`/`formula`/`compare_offset`/`band_role`, wired `toApiWidgetQueryOptions()` into `batchWidgets` (`fetchDashboardLiveData`), expanded `isMetricWidget` to include `gauge`, `bar_gauge`, and `heatmap`.
7. `seriesOverrides` reconciliation (`dashboardsApi.ts`) — added `queryId`/`query_id`, `color`, `scale` (`'linear' | 'log'`), and `'dashed'` style literal.

## Intentionally Deferred / Still Open
- `B-6`: Ed25519 signing keys (`PINNED_PUBLIC_KEYS` empty).
- `M-1`: Dedicated server-side `1,000`-server `StatusGridWidget`/`HeatmapWidget` projection endpoint.
- Stage 8: `telegraf-host-overview.znv` remains hidden until `influx-telegraf` ingest exists.
- Valkey-backed distributed query cache/limiter & ClickHouse SQL `LIMIT`/`max_execution_time`.
- Live stack / browser UAT (`0/5` run — no running containers or dev servers).
- `[HUMAN REVIEW]` gates `HR-D1..HR-D9`: **NOT REVIEWED**.
