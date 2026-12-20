---
phase: 19a-scale-gateway-design
plan: "07"
status: complete
gap_closure: true
subsystem: ui-shell-nav-contract-tests
tags: [ui, shell, navigation, vitest, gap-closure, gw-04, traces]
requires:
  - "19a-06"
provides:
  - "Updated viewer primary-navigation link budget contract (<= 11) in NavigationAndI18n.test.tsx and SavedViewsAndKiosk.test.tsx, keeping Traces visible to viewer in Primary sections"
  - "Explicit Traces link assertion in NavigationAndI18n.test.tsx locking all 11 ALL_ROLES sidebar entries in AppShell.tsx order"
affects:
  - ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx
  - ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx
files_modified:
  - ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx
  - ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx
commits: []
plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
verification:
  task1_navigation_and_i18n: "PASS (npm --prefix ui test -- --run NavigationAndI18n -> 1 file passed, 16 tests passed in 5.57s, exit 0)"
  task2_combined_vitest: "PASS (npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView -> 3 files passed, 24 tests passed in 5.01s, exit 0)"
  task2_ui_lint: "PASS (npm --prefix ui run lint -> tsc --noEmit && node scripts/lint-i18n-content.mjs -> exit 0, i18n content lint passed)"
  diff_scope_check: "PASS (plan edits strictly limited to NavigationAndI18n.test.tsx [+3/-2 lines] and SavedViewsAndKiosk.test.tsx [+4/-4 lines]; both files also carry pre-existing uncommitted baseline diffs vs ad2a0f7)"
  unrelated_preexisting_ui_failures: "UNTOUCHED (ActivityFeedPanel.tsx, AppShell.test.tsx, SaasCompletenessShell.test.tsx not modified or re-run)"
deviations:
  - "Commits held (commits: []): baseline HEAD is ad2a0f71b74470ecef59950d228b67ee1bd5d10f on main; pre-existing uncommitted v2.2/rebrand edits and Wave 1-5 Phase 19a edits were left intact per execution contract."
  - "Did not modify STATE.md, ROADMAP.md, REQUIREMENTS.md, .gitignore, AppShell.tsx, ui/package.json, or i18n/{en,es}.json per execution contract."
metrics:
  tasks_completed: 2
  tasks_total: 2
  completed_date: "2026-12-20"
---

# Phase 19a Plan 07: Close GW-04 Viewer Nav-Budget Test Contract Gap Summary

**Closed the sole verification gap from `19a-VERIFICATION.md` (`GW-04`, score `22/23` -> gap resolved): kept `Traces` visible to `viewer` in `Primary sections` (`AppShell.tsx:151-159` untouched, matching `traces:read` in `api/app/rbac.py:18`), raised the viewer primary-nav link budget assertions from `<= 10` to `<= 11` in `NavigationAndI18n.test.tsx` and `SavedViewsAndKiosk.test.tsx`, and locked the `Traces` link explicitly in `NavigationAndI18n.test.tsx`.**

## Tasks Completed

1. **Task 1 — Raise viewer nav-budget contract to `<= 11` and lock `Traces` link in `NavigationAndI18n.test.tsx`**
   - File: `ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx` (`+3/-2` lines in this session).
   - Line 130: updated test title `enforces role-based nav for viewer (<=10 items, no Connect/Admin)` -> `enforces role-based nav for viewer (<=11 items, no Connect/Admin)`.
   - Line 135: updated `expect(links.length).toBeLessThanOrEqual(10);` -> `expect(links.length).toBeLessThanOrEqual(11);`.
   - Line 141: inserted `expect(within(nav).getByRole('link', { name: 'Traces' })).toBeInTheDocument();` between `Logs` (line 140) and `Storage` (line 142), matching `AppShell.tsx:143-168` ordering and locking all 11 `ALL_ROLES` links explicitly.
   - Left Connect/Admin negative assertions (shifted to lines 148-150), `Home` heading assertion (shifted to line 152), and all other tests untouched.
   - Verified: `npm --prefix ui test -- --run NavigationAndI18n` -> **PASS** (`1 passed (1)`, `16 passed (16)`, `5.57s`, exit `0`).

2. **Task 2 — Raise viewer `Primary sections` nav-budget contract to `<= 11` in `SavedViewsAndKiosk.test.tsx` and verify combined suite + lint**
   - File: `ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx` (`+4/-4` lines in this session).
   - Line 98: updated test title `... <= 10 links` -> `... <= 11 links`.
   - Line 110: updated `expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(10);` -> `toBeLessThanOrEqual(11);`.
   - Line 115: updated test title `... <= 10 links` -> `... <= 11 links`.
   - Line 134: updated `expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(10);` -> `toBeLessThanOrEqual(11);`.
   - Left all pinned-views, collapse/expand rail, and kiosk assertions untouched.
   - Verified: `npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm --prefix ui run lint` -> **PASS** (`3 passed (3)` test files, `24 passed (24)` tests, `5.01s`; `tsc --noEmit` exit `0`; `i18n content lint passed`).

## Verification Output Summary

- **Task 1 (`npm --prefix ui test -- --run NavigationAndI18n`):**
  - `Test Files  1 passed (1)`
  - `Tests  16 passed (16)`
  - `Duration  5.57s`
  - Exit code `0`
- **Task 2 (`npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView`):**
  - `packages/mfe-traces/src/TraceExplorerView.test.tsx` (3 tests) 216ms
  - `packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx` (5 tests) 494ms
  - `packages/shell/src/__tests__/NavigationAndI18n.test.tsx` (16 tests) 3794ms
  - `Test Files  3 passed (3)`
  - `Tests  24 passed (24)`
  - `Duration  5.01s`
  - Exit code `0`
- **Task 2 (`npm --prefix ui run lint`):**
  - `tsc --noEmit && node scripts/lint-i18n-content.mjs`
  - `i18n content lint passed (C:\Users\abhim\code_playground\Zenvora\ui\packages\shell\src\i18n\en.json).`
  - Exit code `0`
- **Diff check (`git diff -- ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx`):**
  - Against baseline HEAD `ad2a0f7`, both files already contained pre-existing uncommitted rebrand/nav diffs (`@hummingbird -> @zenvora`, `Hummingbird -> Zenvora`, `<=9` -> `<=10` with `Storage`, and redirect/command-palette tests). Our edits in this session account strictly for:
    - `NavigationAndI18n.test.tsx`: `+3/-2` lines (`<=10` -> `<=11` on line 130, `toBeLessThanOrEqual(11)` on line 135, `Traces` link assertion inserted on line 141).
    - `SavedViewsAndKiosk.test.tsx`: `+4/-4` lines (`<= 10` -> `<= 11` on lines 98 and 115, `toBeLessThanOrEqual(11)` on lines 110 and 134).
- **Not run (out of scope):** Full `npm --prefix ui test -- --run` was not re-run; the 3 unrelated pre-existing failures documented in `19a-VERIFICATION.md:179-182` (`ActivityFeedPanel.tsx`, `AppShell.test.tsx`, `SaasCompletenessShell.test.tsx`) were left untouched per plan constraints.

## Context Citations Verified This Session

- `ui/packages/shell/src/layout/AppShell.tsx:103-204`: 11 `ALL_ROLES` entries (`overview`, `hosts`, `topology`, `metrics`, `logs`, `traces` at lines 151-159, `storage`, `incidents`, `alerts`, `dashboards`, `slos`).
- `ui/packages/shell/src/i18n/en.json:18`: `"traces": "Traces"`.
- `api/app/rbac.py:18`: `"traces:read"` granted inside `_VIEWER_PERMISSIONS`.
- `api/app/routers/traces.py:148,188`: `Depends(require_permission("traces:read"))` on `list_traces` and `get_trace`.

## Deviations from Plan

1. **Commits held (`commits: []`):** Baseline HEAD is `ad2a0f71b74470ecef59950d228b67ee1bd5d10f` on `main`; all pre-existing uncommitted edits and held Wave 1–5 Phase 19a edits were left intact.
2. **Metadata files untouched:** `STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md`, and `.gitignore` were not edited per execution contract.

## Known Stubs

None. Zero production files modified; zero new dependencies added.

## Self-Check: PASSED

- Both modified test files exist and match the exact planned edits.
- `AppShell.tsx`, `ui/package.json`, `ui/packages/shell/src/i18n/{en,es}.json`, `.planning/REQUIREMENTS.md`, `.gitignore`, `.planning/ROADMAP.md`, `.planning/STATE.md`, and the 3 unrelated pre-existing failure files were not edited by this plan.
- `NavigationAndI18n`, `SavedViewsAndKiosk`, `TraceExplorerView` (24/24 tests) and `npm --prefix ui run lint` all exited `0`.
- `19a-07-SUMMARY.md` written with `commits: []` and matching `plan_head_before`/`plan_head_after`.
