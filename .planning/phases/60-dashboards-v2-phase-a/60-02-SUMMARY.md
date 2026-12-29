---
phase: 60
plan: 02
subsystem: dashboards
tags: [dashboards, contract-tests, ux, view-edit-mode, overflow-menu]
status: complete
requires:
  - 60-01
provides:
  - OpenAPI/Pydantic vs TypeScript parity tests in api/tests/test_dashboards_contract.py
  - Two-line wrapped widget titles with full-title tooltip (DB-F2)
  - Honest FreshnessBadge updatedAt backed only by liveData.fetchedAt (DB-F8)
  - Clean view vs. edit mode separation with per-mode "⋯" widget menu and "More ⋯" top-bar menu (DB-F3, DB-F7)
affects:
  - ui/packages/mfe-dashboards
  - api/tests
key-files:
  created:
    - api/tests/test_dashboards_contract.py
  modified:
    - ui/packages/mfe-dashboards/src/dashboards.stylex.ts
    - ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx
    - ui/packages/mfe-dashboards/src/DashboardGridCanvas.tsx
    - ui/packages/mfe-dashboards/src/DashboardsView.tsx
    - ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx
commits: 1
plan_head_before: 9e94c4cd98d07fd1dec005d79cf91f875d472ce6
plan_head_after: 9d935b7d23ee275fc301fa5004fc636c9b8eeaf7
completed: 2026-12-28
---

# Phase 60 Plan 02: OpenAPI/Contract Guardrails & Dashboard UX Cleanup Summary

Added Pydantic/OpenAPI vs. TypeScript contract parity tests for dashboard schemas and cleaned up dashboard view/edit UX by fixing title truncation, removing the false freshness fallback, collapsing inline widget buttons/layout bars into a per-mode `"⋯"` menu, and collapsing secondary top-bar actions under `"More ⋯"`.

## Commit

- `9d935b7` — `feat(dashboards): add API contract tests and clean up view/edit UX` (6 files changed, 730 insertions(+), 211 deletions(-))

## Tasks Completed

1. **Task 1 — Dashboard API contract tests (`api/tests/test_dashboards_contract.py`):**
   - Verified enum literal parity between Python and `ui/packages/mfe-dashboards/src/dashboardsApi.ts` for `WidgetType`, `DashboardTimeRange`, and `DashboardVisibility`.
   - Verified field parity for `DashboardWidgetPayload` vs. `DashboardWidget` (excluding client-side `configError`), `DashboardTemplateItem` vs. `DashboardTemplate`, `DashboardUpdateRequest` vs. `UpdateDashboardPayload` (including required `name`), and `KioskTokenMeta` vs. `KioskTokenSummary`/`KioskTokenCreated`.
   - Verified FastAPI OpenAPI exports for `/api/v1/dashboards/templates`, `PUT /api/v1/dashboards/{dashboard_id}`, and `POST /api/v1/dashboards/{dashboard_id}/kiosk-tokens`.
   - Exercised `create_kiosk_token` directly with fake store/audit doubles confirming `{token, kiosk_url, token_meta}` response shape and tokenless `kiosk_url` (`#/dashboards/{dashboard_id}?kiosk=1`).
2. **Task 2 — Widget title truncation (`DB-F2`) & false freshness badge (`DB-F8`):**
   - Updated `widgetTitle` in `ui/packages/mfe-dashboards/src/dashboards.stylex.ts` from `whiteSpace: 'nowrap'` to a 2-line `-webkit-line-clamp` wrap with `overflowWrap: 'anywhere'`, and added `title={widget.title}` tooltip in `DashboardWidgetCard.tsx`.
   - Changed `FreshnessBadge` in `DashboardsView.tsx` to pass `updatedAt={liveData.fetchedAt}` only (no fallback to `activeDashboard?.updated_at`).
3. **Task 3 — View vs. edit mode separation & toolbar clutter (`DB-F3`, `DB-F7`):**
   - Added shared overflow menu styles (`menuAnchor`, `menuPanel`, `menuItem`, `menuItemDanger`) to `dashboards.stylex.ts`.
   - Replaced inline `Export PNG/CSV/JSON`, `Edit widget`, `Remove widget`, and `layoutControlsBar` (`Move left/right/up/down`, `Wider/Narrower/Taller/Shorter`) in `DashboardWidgetCard.tsx` with a single `"⋯"` menu:
     - View mode: `View as table` (toggles to `View as chart` on chart widgets), `Export CSV`, `Export PNG` (chart only), `Export JSON`.
     - Edit mode: `Edit`, `Duplicate`, `Remove`.
   - Wired `onDuplicateWidget` through `DashboardGridCanvas.tsx` to `DashboardsView.tsx` (`handleDuplicateWidget`).
   - Cleaned up the detail top bar: view mode shows time range, variables, `Refresh`, `"Edit"` (for editors), and secondary actions (`Duplicate`, `Share`, `Version history`, `Kiosk / NOC link`, `Open fullscreen preview`) under `"More ⋯"`. Save/Cancel/`+ Add widget` remain exclusively in edit mode, and viewer RBAC hides mutation items inside `"More ⋯"`.
   - Derived `isDirty` strictly from `draftWidgets` vs. `activeDashboard.widgets` inside edit mode so changing time range or `$host_id`/`$group` never marks the dashboard dirty.
   - Included `name: activeDashboard.name` in `handleSaveLayout`'s `updateDashboard` payload to match `DashboardUpdateRequest`'s required `name` field.

## Verification

- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_contract.py api/tests/test_dashboards_phase60_fixes.py -q`
  - Result: `10 passed, 1 warning in 0.39s`
- `cd ui && ./node_modules/.bin/vitest run --config apps/console/vite.config.ts packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx`
  - Result: `Test Files 1 passed (1)`, `Tests 12 passed (12)` in `2.33s`

## Deviations from Plan

- **[Rule 1 - Bug] Fixed missing `name` in `handleSaveLayout` PUT payload:** `DashboardUpdateRequest` requires `name` (also asserted by `test_dashboard_update_request_schema_parity`). Added `name: activeDashboard.name` to `handleSaveLayout` in `DashboardsView.tsx` so saving layout changes against the live API will not return `422`.
- **[Rule 1 - Bug] Fixed `AuthContext` keyword args in new test:** First pytest run failed on `actor_type` in `api/tests/test_dashboards_contract.py`; matched `AuthContext` in `api/app/auth.py:42-49` and re-ran green.

## Self-Check: PASSED

- Commit `9d935b7` created on `main` with all 6 task files and zero unrelated untracked files staged.
- Both Python and UI verification commands passed.
