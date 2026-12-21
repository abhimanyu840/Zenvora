---
phase: 41-saas-grade-completeness
plan: 05
subsystem: ui
tags: [vitest, dropdown, activity-feed, demo-mode, u20-02, u20-03]
requires:
  - phase: 41-saas-grade-completeness
    provides: UserPreferencesModal (U20-02), ProblemDetailView + ActivityFeedPanel integration (U20-03)
provides:
  - Fixed U20-02 Dropdown combobox/option interaction and PUT payload assertion in SaasCompletenessShell.test.tsx
  - Memoized demoEntries prop passed to ActivityFeedPanel in ProblemDetailView demo mode (zero live /api/v1/activity fetches)
  - Stubbed HTMLAnchorElement.prototype.click spy in ProblemDetailView U9-10 export test
affects: [41-VERIFICATION]
tech-stack:
  added: []
  patterns:
    - Drive custom Dropdown via role="combobox" -> role="option" clicks rather than native select fireEvent.change
    - Await hydrateUserPreferences dispatch via store.dispatch spy inside waitFor instead of fixed setTimeout
    - Gate ActivityFeedPanel network fetches in demo mode with useMemo-stabilized demoEntries prop
key-files:
  created: []
  modified:
    - ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx
    - ui/packages/mfe-incidents/src/ProblemDetailView.tsx
    - ui/packages/mfe-incidents/src/ProblemDetailView.test.tsx
decisions:
  - "Left changes uncommitted per workspace discipline (D-54-04); no git commit/add/reset/stash/checkout executed."
  - "Kept HostDetailView.tsx and AlertRuleBuilderView.tsx untouched (out of scope for 41-05; tracked below as follow-up debt)."
  - "Tracked GET /api/v1/users/me/preferences settlement via vi.spyOn(store, 'dispatch') awaiting hydrateUserPreferences.type inside waitFor rather than fixed 20ms sleep."
metrics:
  completed: "2026-12-21"
  tasks_completed: 2
  files_modified: 3
status: complete
actuals:
  tasks: 2
  commits: 0
---

# Phase 41 Plan 05: Gap Closure — UI Vitest Failures (`U20-02`, `U20-03`) Summary

**Fixed both failing Phase 41 UI specs by driving `Dropdown` via combobox/listbox ARIA roles in `SaasCompletenessShell.test.tsx`, passing memoized `demoEntries` to `ActivityFeedPanel` in `ProblemDetailView.tsx`, and stubbing anchor click in `ProblemDetailView.test.tsx`.**

**Baseline commit:** `b2fa4e1 docs: update architecture, sizing, runbooks, and phase planning artifacts` (all edits left uncommitted per `D-54-04`).

## Root Causes Fixed

1. **`U20-02` (`SaasCompletenessShell.test.tsx`)** — The test cast the custom `Dropdown` combobox `<button>` to `HTMLSelectElement` and invoked `fireEvent.change`, which set an expando `.value` property without triggering `Dropdown`'s `commitSelection` -> `onChange`. As a result `draftLanding` in `UserPreferencesModal` stayed `'/home'` when `Save preferences` was clicked. It also relied on a fixed `setTimeout(resolve, 20)` after `expect(fetchMock).toHaveBeenCalled()` instead of awaiting settlement of the `GET /api/v1/users/me/preferences` hydration dispatch.
2. **`U20-03` & `U9-10` (`ProblemDetailView.tsx`, `ProblemDetailView.test.tsx`)** — `ProblemDetailView` never passed `demoEntries` to `<ActivityFeedPanel>` even when `dataMode === 'demo'`, causing `ActivityFeedPanel` to call `fetch('/api/v1/activity?...')` and throw `TypeError: Cannot read properties of undefined (reading 'then')` under the stubbed `fetchSpy` (and emit `act(...)` warnings in `U9-10`). In `U9-10`, `downloadPostIncidentReport`'s `anchor.click()` triggered jsdom's `Error: Not implemented: navigation (except hash changes)`.

## Exact Edits

### Task 1: `ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx` (+12 / -7 lines)
- Line `14`: Imported `hydrateUserPreferences` alongside `setPreferencesModalOpen` from `../store/uiShellSlice`.
- Line `76`: Added `const dispatchSpy = vi.spyOn(store, 'dispatch');` after dispatching `setPreferencesModalOpen(true)`.
- Lines `87-95`: Replaced `expect(fetchMock).toHaveBeenCalled()` + `setTimeout(20)` + `HTMLSelectElement` cast / `fireEvent.change` with `waitFor` asserting `dispatchSpy` received `{ type: hydrateUserPreferences.type }`, followed by clicking `screen.getByRole('combobox', { name: 'Default Landing Page' })`, clicking `screen.getByRole('option', { name: 'Problems' })`, and asserting `landingTrigger.textContent` contains `'Problems'`.
- Lines `115-116`: Parsed `(putCall?.[1] as RequestInit).body` as JSON and asserted `putBody.defaultLandingPage` equals `'/problems'`.

### Task 2: `ui/packages/mfe-incidents/src/ProblemDetailView.tsx` (+18 / -0 lines)
- Line `7`: Imported `type ActivityFeedItem` from `@zenvora/design-system`.
- Lines `600-614`: Added `demoActivityEntries = useMemo<ActivityFeedItem[] | undefined>(..., [dataMode, detail])` directly after `hasEvidenceForPlainEnglish` (before early return guards to preserve hook order). Returns `undefined` outside `dataMode === 'demo'` or when `!detail`; otherwise maps `detail.status_history` to `ActivityFeedItem[]` with nullish check `h.from_status == null` handling optional `from_status`.
- Line `1224`: Passed `demoEntries={demoActivityEntries}` to `<ActivityFeedPanel>`.

### Task 2: `ui/packages/mfe-incidents/src/ProblemDetailView.test.tsx` (+5 / -0 lines)
- Lines `305-310`: Added `const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});` before `fireEvent.click(mdBtn)` and asserted `expect(anchorClickSpy).toHaveBeenCalledTimes(1)` alongside `createObjectUrlSpy` and `revokeObjectUrlSpy`.

## Verification Results (Verbatim)

### 1. Task 1 targeted spec
Command: `Push-Location ui; npx vitest run packages/shell/src/layout/SaasCompletenessShell.test.tsx; $c = $LASTEXITCODE; Pop-Location; exit $c`
Exit code: `0`
```text
 RUN  v5.1.2 C:/Users/abhim/code_playground/Zenvora/ui

 ✓ packages/shell/src/layout/SaasCompletenessShell.test.tsx (3 tests) 226ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
   Start at  10:37:20
   Duration  1.34s (environment 41%, import 27%, tests 19%, transform 11%, setup 1%, worker 1%)
```

### 2. Task 2 targeted spec (with stderr guard)
Command: `Push-Location ui; $out = (npx vitest run packages/mfe-incidents/src/ProblemDetailView.test.tsx 2>&1 | Out-String); $c = $LASTEXITCODE; Pop-Location; Write-Output $out; if ($c -ne 0 -or $out -match 'not wrapped in act' -or $out -match 'Not implemented: navigation') { exit 1 }; exit 0`
Exit code: `0` (zero `not wrapped in act` warnings, zero `Not implemented: navigation` errors)
```text
 RUN  v5.1.2 C:/Users/abhim/code_playground/Zenvora/ui

 ✓ packages/mfe-incidents/src/ProblemDetailView.test.tsx (5 tests) 733ms

 Test Files  1 passed (1)
      Tests  5 passed (5)
   Start at  10:37:24
   Duration  1.93s (tests 42%, environment 25%, import 20%, transform 12%, setup 1%)
```

### 3. Full UI vitest suite
Command: `npm --prefix ui test -- --maxWorkers=4`
Exit code: `0`
```text
 Test Files  40 passed (40)
      Tests  281 passed (281)
   Start at  10:37:32
   Duration  34.06s (tests 59%, environment 23%, import 16%, transform 1%, setup 1%)
```
Note: Count is 40 files / 281 tests (up from 37 / 258 noted in the plan due to additional test files present in the repo). Other test files emitted pre-existing non-failing stderr warnings (out of scope for 41-05):
- `packages/mfe-hosts/src/HostInventoryView.test.tsx`: `SerializableStateInvariantMiddleware` threshold warnings (46ms–116ms > 32ms)
- `packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx`: `not wrapped in act(...)` warnings on `DataTableInner` and `DashboardsView`
- `packages/shell/src/__tests__/OnboardingAndTour.test.tsx`: `not wrapped in act(...)` warning on `HelpPage`
- `packages/shell/src/__tests__/i18n.test.ts`: `Invalid hook call` stderr message
- Unattributed jsdom `Error: Not implemented: navigation (except hash changes)` errors outside `ProblemDetailView.test.tsx` (which itself emitted zero stderr in the isolated run above).

### 4. UI lint & typecheck
Command: `npm --prefix ui run lint`
Exit code: `0`
```text
> zenvora-ui@0.2.0 lint
> tsc --noEmit && node scripts/lint-i18n-content.mjs

i18n content lint passed (C:\Users\abhim\code_playground\Zenvora\ui\packages\shell\src\i18n\en.json).
```

### 5. UI production build
Command: `npm --prefix ui run build`
Exit code: `0`
```text
> zenvora-ui@0.2.0 build
> tsc -b && vite build

vite v8.4.1 building client environment for production...
transforming...
✓ 1440 modules transformed.
...
✓ built in 9.62s
```
Note: Vite emitted its pre-existing chunk size warning (`(!) Some chunks are larger than 500 kB after minification` — `vendor-cytoscape`, `vendor-echarts`, `vendor-babylon`).

### 6. Backend U20 sanity check
Command: `api\.venv\Scripts\python.exe -m pytest api\tests\test_saas_completeness_u20.py -q`
Exit code: `0`
```text
......                                                                   [100%]
6 passed, 2 warnings in 5.52s
```
Warnings: pre-existing `opentelemetry._logs` `DeprecationWarning` and `starlette.testclient` `StarletteDeprecationWarning`.

## Git Scope Check
Command: `git status --short -- ui/`
```text
 M ui/packages/mfe-incidents/src/ProblemDetailView.test.tsx
 M ui/packages/mfe-incidents/src/ProblemDetailView.tsx
 M ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx
```
Zero changes to `UserPreferencesModal.tsx`, `Controls.tsx`, `Dropdown.tsx`, `ActivityFeedPanel.tsx`, `HostDetailView.tsx`, `AlertRuleBuilderView.tsx`, `STATE.md`, `ROADMAP.md`, `41-VERIFICATION.md`, or any Phase 54 files. No git mutations executed.

## Deviations from Plan
- None in code scope or behavior. Changes intentionally left uncommitted (`commits: 0`) per explicit run instructions and workspace discipline (`D-54-04`).

## Known Stubs & Follow-up Debt (Out of Scope for 41-05)
- Sibling callers of `ActivityFeedPanel` that omit `demoEntries` in demo mode (not modified in 41-05 per plan scope):
  - `ui/packages/mfe-hosts/src/HostDetailView.tsx` (lines 595, 629, 690 cited in `41-05-PLAN.md:64`; unverified in this execution session)
  - `ui/packages/mfe-alerts/src/AlertRuleBuilderView.tsx` (line 1195 cited in `41-05-PLAN.md:64`; unverified in this execution session)
- Pre-existing stderr warnings in unrelated UI test files noted in verification section 3 above.

## Self-Check: PASSED
- [x] `ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx` modified and passes 3/3.
- [x] `ui/packages/mfe-incidents/src/ProblemDetailView.tsx` modified with memoized `demoActivityEntries`.
- [x] `ui/packages/mfe-incidents/src/ProblemDetailView.test.tsx` modified and passes 5/5 with zero `act(...)` or jsdom navigation stderr warnings.
- [x] Full UI vitest suite (40/40 files, 281/281 tests), `npm --prefix ui run lint`, `npm --prefix ui run build`, and `pytest api\tests\test_saas_completeness_u20.py -q` (6/6) all exit 0.
- [x] Zero out-of-scope files modified; zero git commits performed.
