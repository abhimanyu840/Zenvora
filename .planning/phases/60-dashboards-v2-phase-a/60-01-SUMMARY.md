---
phase: 60
plan: 01
status: complete
subsystem: dashboards
tags: [bugfix, templates, share-modal, kiosk-token, metric-catalog, security]
requires: []
provides:
  - CamelCase DASHBOARD_TEMPLATES aligned to real catalog metric IDs
  - Explicit "Configuration error" state on invalid metric widgets (no silent CPU fallback)
  - ShareDashboardModal PUT payload with required dashboard name
  - Aligned kiosk token_meta response with tokenless kiosk_url [HUMAN REVIEW]
  - CI drift test comparing metricCatalog.ts IDs against agent-metrics/src/lib.rs
affects: [dashboards, metrics, kiosk-auth]
tech-stack:
  added: []
  patterns: [explicit-config-error-state, header-only-kiosk-token, agent-catalog-drift-test]
key-files:
  created:
    - api/tests/test_dashboards_phase60_fixes.py
  modified:
    - api/app/routers/dashboards.py
    - api/tests/test_dashboards_u13.py
    - ui/packages/mfe-dashboards/src/dashboardsApi.ts
    - ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx
    - ui/packages/mfe-dashboards/src/DashboardsView.tsx
    - ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx
decisions:
  - Retained 5 non-agent metricCatalog.ts entries in DOCUMENTED_NON_AGENT_CATALOG_METRICS (including system.filesystem.utilization, which is actively used in api/app/storage.py:170,179, api/app/routers/service_health.py:74, mfe-alerts, and mfe-service-health) so drift fails CI without breaking existing callers.
  - Also stripped &token= from demo-mode kiosk_url in DashboardsView.tsx:723 so neither live nor demo mode emits raw kiosk tokens in URLs.
metrics:
  completed: "2026-12-28"
actuals:
  tasks: 4
  commits: 4
  plan_head_before: 03ce3b3
  plan_head_after: 9e94c4c
---

# Phase 60 Plan 01: Pre-Feature Bug Fixes Summary

Aligned built-in dashboard templates to camelCase widget schema with real catalog IDs, removed silent CPU metric fallback, fixed Share modal 422 payload, aligned kiosk `token_meta` response while stripping raw tokens from `kiosk_url` (`[HUMAN REVIEW]`), and added an agent-vs-catalog metric drift test.

## Commits

| Task | Commit | Message |
|---|---|---|
| 1 | `9586457` | `fix(dashboards): align built-in templates to camelCase schema and remove silent CPU fallback` |
| 2 | `685d688` | `fix(dashboards): include required name in ShareDashboardModal PUT payload` |
| 3 | `4bcdecc` | `fix(dashboards): align kiosk token_meta response and strip token from kiosk_url [HUMAN REVIEW]` |
| 4 | `9e94c4c` | `test(metrics): verify metricCatalog IDs against agent-emitted names` |

## Changes Made

1. **Template alignment & no silent CPU fallback (`9586457`)**
   - `api/app/routers/dashboards.py`: Updated all 4 `DASHBOARD_TEMPLATES` (`server_overview`, `network_overview`, `executive_health`, `noc_wall`) to use camelCase `config` keys (`metricName`, `chartStyle`, `dataSource`, `markdown`, `kpiKey`, `unit`, `aggregation`, `hostTypeFilter`, `limit`) and real catalog metric IDs (`system.cpu.utilization`, `system.memory.utilization`, `system.network.rx_bytes_per_sec`, `system.network.tx_bytes_per_sec`).
   - `ui/packages/mfe-dashboards/src/dashboardsApi.ts`: Trimmed `metricName` in `normalizeWidget` and added `configError` when a metric widget (`chart`, `number` with `kpiKey: 'metric_latest'`, or `table` with `dataSource: 'metrics'`) lacks `metricName` (with an explicit message if legacy `metric` key is present).
   - `ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx`: Removed `?? 'system.cpu.utilization'` fallback and rendered `<EmptyState title="Configuration error" description={metricConfigError} />` inside `role="alert"` (`data-testid="dashboard-widget-error-{id}"`).
   - Added backend schema/catalog validation test in `api/tests/test_dashboards_phase60_fixes.py` and frontend error-state test in `ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx`.

2. **Share modal 422 fix (`685d688`)**
   - `ui/packages/mfe-dashboards/src/DashboardsView.tsx`: Added `name: activeDashboard.name` to `updateDashboard(...)` in the Share save handler.
   - Updated `U13-03` assertion in `ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx` to require `name: SAMPLE_DASHBOARD.name` and added `test_share_update_payload_requires_name` in `api/tests/test_dashboards_phase60_fixes.py`.

3. **Kiosk token mismatch & URL stripping (`4bcdecc`) `[HUMAN REVIEW]`**
   - `api/app/routers/dashboards.py`: Changed `kiosk_url` from `f"#/dashboards/{dashboard_id}?kiosk=1&token={raw_token}"` to `f"#/dashboards/{dashboard_id}?kiosk=1"`.
   - `ui/packages/mfe-dashboards/src/dashboardsApi.ts`: Changed `obj.token_info ?? obj` to `obj.token_meta ?? obj` in `createKioskToken`.
   - `ui/packages/mfe-dashboards/src/DashboardsView.tsx`: Stripped `&token=${encodeURIComponent(demoToken)}` from demo-mode `kiosk_url` as well.
   - Updated `api/tests/test_dashboards_u13.py` assertion at line 1255 to assert tokenless `kiosk_url`, and added backend + frontend tests for `token_meta` parsing and no `token=` query parameter.

4. **Metric catalog vs agent audit (`9e94c4c`)**
   - Verified `agent/crates/agent-metrics/src/lib.rs` emits 11 metrics: `system.cpu.utilization`, `system.memory.utilization`, `system.network.rx_bytes_per_sec`, `system.network.tx_bytes_per_sec`, `system.disk.utilization`, `system.disk.free_bytes`, `system.disk.total_bytes`, `system.load.1m`, `host.processes.count`, `host.process.memory_bytes`, `host.service.up`.
   - Confirmed `system.load.1m` matches (and `system.load.average.1m` does not appear in either file).
   - Documented 5 catalog entries not directly emitted by `agent-metrics/src/lib.rs`: `system.filesystem.utilization` (alias actively used in `api/app/storage.py:170,179`, `api/app/routers/service_health.py:74`, `mfe-alerts`, `mfe-service-health`), `process.cpu.utilization`, `process.memory.rss_bytes` (agent emits `host.process.memory_bytes`), `agent.heartbeat`, and `service.up` (agent emits `host.service.up`).
   - Added `test_metric_catalog_matches_agent_emitted_names` in `api/tests/test_dashboards_phase60_fixes.py` to fail CI on any future drift.

## Verification Outputs

- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_phase60_fixes.py -q`
  - Result: `4 passed, 1 warning in 0.30s`
- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_phase60_fixes.py api/tests/test_dashboards_u13.py -q` (run during Task 3)
  - Result: `12 passed, 2 warnings in 3.06s`
- `cd ui && ./node_modules/.bin/vitest run --config apps/console/vite.config.ts packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx` (run during Task 3)
  - Result: `Test Files 1 passed (1)`, `Tests 10 passed (10)`, `Duration 2.20s`

## Security / Human Review Notes

- `[HUMAN REVIEW]` Commit `4bcdecc` touches kiosk token minting/URL generation (`api/app/routers/dashboards.py`, `ui/packages/mfe-dashboards/src/dashboardsApi.ts`, `DashboardsView.tsx`). Human security review remains deferred per repository policy.

## Deviations & Caveats

- Direct `./node_modules/.bin/vitest run packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx` from `ui/` fails because StyleX compilation lives in `ui/apps/console/vite.config.ts`; running with `--config apps/console/vite.config.ts` succeeds cleanly.
- Existing `api/tests/test_dashboards_u13.py:1255` asserted the old `&token={raw_token}` query param in `kiosk_url`; updated it to match the security fix (Rule 1).
- Unrelated untracked files (`a.out`, `ai-workspace/`, `concepts_brief.md`, `docs/designs/60-dahboard-modifications.md`, `.planning/phases/60-dashboards-v2-phase-a/`) were left untouched and uncommitted.

## Self-Check: PASSED
