---
phase: 19a-scale-gateway-design
plan: "07"
type: execute
wave: 6
depends_on:
  - "19a-06"
gap_closure: true
files_modified:
  - ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx
  - ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx
autonomous: true
requirements:
  - GW-04

estimate:
  tokens: 18000
  raw_tokens: 12000
  tasks: 2
  confidence: low

must_haves:
  truths:
    - "Traces remains visible to viewer in Primary sections (AppShell.tsx:151-159, roles: ALL_ROLES unchanged), matching viewer's server-side traces:read RBAC grant (api/app/rbac.py:18)"
    - "All 3 viewer primary-nav link budget assertions in NavigationAndI18n.test.tsx:135 and SavedViewsAndKiosk.test.tsx:110,134 pass at <= 11 with zero regressions"
    - "NavigationAndI18n.test.tsx explicitly asserts the Traces link is rendered in Primary sections alongside the existing 10 viewer links (locking all 11 slots rather than leaving unasserted slack)"
    - "AppShell.tsx, ui/package.json, .planning/REQUIREMENTS.md, .gitignore, and the 3 unrelated pre-existing UI failures remain untouched"
  artifacts:
    - path: "ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx"
      provides: "Updated viewer nav-budget contract (<=11) plus explicit Traces link assertion alongside the existing 10 links"
      contains: "name: 'Traces'"
    - path: "ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx"
      provides: "Updated viewer Primary sections nav-budget contract (<= 11) in both pinned-views test cases"
      contains: "toBeLessThanOrEqual(11)"
  key_links:
    - from: "ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx"
      to: "ui/packages/shell/src/layout/AppShell.tsx"
      via: "getByRole('navigation', { name: 'Primary sections' }) asserting all 11 ALL_ROLES links including traces (AppShell.tsx:105-204)"
    - from: "ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx"
      to: "ui/packages/shell/src/layout/AppShell.tsx"
      via: "getByRole('navigation', { name: 'Primary sections' }) asserting viewer link count <= 11 with and without pinned views"
---

<objective>
Close the sole verification gap in `19a-VERIFICATION.md` (`GW-04` UI shell contract regression): intentionally raise the `viewer` primary-navigation link budget assertions from `<= 10` to `<= 11` across `NavigationAndI18n.test.tsx` and `SavedViewsAndKiosk.test.tsx`, and lock the added `Traces` link explicitly in `NavigationAndI18n.test.tsx`.

Purpose: Phase `19a-06` added `traces` with `roles: ALL_ROLES` in `ui/packages/shell/src/layout/AppShell.tsx:151-159` to match `viewer`'s server-side `traces:read` permission (`api/app/rbac.py:18`, enforced at `api/app/routers/traces.py:148,188`). The user decided to keep `Traces` visible to `viewer` and explicitly raise the shell test contract from `<= 10` to `<= 11` rather than gating/relocating `Traces`.
Output: Test-contract updates in 2 existing shell test files only (`NavigationAndI18n.test.tsx` and `SavedViewsAndKiosk.test.tsx`). Zero production code changes, zero new files, zero new dependencies.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/phases/19a-scale-gateway-design/19a-VERIFICATION.md
@.planning/phases/19a-scale-gateway-design/19a-06-PLAN.md
@ui/packages/shell/src/layout/AppShell.tsx
@ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx
@ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx
@ui/packages/shell/src/i18n/en.json
@api/app/rbac.py
@api/app/routers/traces.py
</context>

<tasks>

<task type="auto">
  <name>Task 1: Raise viewer nav-budget contract to at most 11 and lock Traces link in NavigationAndI18n.test.tsx</name>
  <files>ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx</files>
  <read_first>
    - ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx (lines 129-152)
    - ui/packages/shell/src/layout/AppShell.tsx (lines 103-204, confirming 11 ALL_ROLES entries including traces at lines 151-159)
    - ui/packages/shell/src/i18n/en.json (line 18, confirming nav.traces resolves to "Traces")
  </read_first>
  <action>
Update only the viewer primary-nav contract test in `ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx` (lines 130-152) to reflect the approved 11-link `ALL_ROLES` sidebar including `Traces` (per user gap-closure decision on `GW-04` / `19a-VERIFICATION.md:80-93`):
1. On line 130, change the test name string from `enforces role-based nav for viewer (<=10 items, no Connect/Admin)` to `enforces role-based nav for viewer (<=11 items, no Connect/Admin)`.
2. On line 135, change `expect(links.length).toBeLessThanOrEqual(10);` to `expect(links.length).toBeLessThanOrEqual(11);`.
3. Immediately after line 140 (the `Logs` link assertion) and before line 141 (the `Storage` link assertion), matching `AppShell.tsx:143-168` ordering, insert a new assertion verifying `within(nav).getByRole('link', { name: 'Traces' })` is in the document (`.toBeInTheDocument()`). This locks all 11 viewer links explicitly instead of leaving an unasserted slot.
4. Leave all other assertions in this test (the existing 10 positive link assertions, the Connect/Admin negative assertions (pre-edit lines 147-149; shift to 148-150 after inserting Traces), and the `Home` heading assertion on pre-edit line 151) and all other tests in the file untouched.
5. Do NOT modify `ui/packages/shell/src/layout/AppShell.tsx`, `ui/packages/shell/src/i18n/en.json`, `ui/packages/shell/src/i18n/es.json`, or `ui/package.json`.
  </action>
  <acceptance_criteria>
    - `NavigationAndI18n.test.tsx:130` contains `<=11 items` and `NavigationAndI18n.test.tsx:135` asserts `toBeLessThanOrEqual(11)`.
    - `NavigationAndI18n.test.tsx` asserts `within(nav).getByRole('link', { name: 'Traces' })` with `.toBeInTheDocument()` between `Logs` and `Storage`.
    - Connect/Admin negative assertions (pre-edit lines 147-149; shift to 148-150 after inserting Traces) remain intact.
    - `npm --prefix ui test -- --run NavigationAndI18n` passes with exit code 0.
  </acceptance_criteria>
  <verify>
    <automated>npm --prefix ui test -- --run NavigationAndI18n</automated>
    <fails_when>Non-zero exit code from Vitest, `"failed"` in the Vitest summary line, `AssertionError: expected 11 to be less than or equal to 10`, or `TestingLibraryElementError: Unable to find role="link" and name "Traces"`.</fails_when>
    [UNVALIDATABLE: no sanctioned parse-only form for PowerShell 5.1 / npm vitest commands]
  </verify>
  <done>`NavigationAndI18n.test.tsx` enforces the `<=11` viewer primary-nav budget and explicitly locks all 11 links including `Traces`, with Vitest passing.</done>
</task>

<task type="auto">
  <name>Task 2: Raise viewer Primary sections nav-budget contract to at most 11 in SavedViewsAndKiosk.test.tsx and verify combined regression suite</name>
  <files>ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx</files>
  <read_first>
    - ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx (lines 97-142)
    - .planning/phases/19a-scale-gateway-design/19a-VERIFICATION.md (lines 80-93 and 170-185, confirming exact 3 failing lines and 3 unrelated pre-existing failures to leave untouched)
  </read_first>
  <action>
Update only the 2 viewer `Primary sections` nav-budget assertions (and their test names) in `ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx` (lines 98-134) per user gap-closure decision on `GW-04`:
1. On line 98, change the test name string from `omits Pinned views landmark when no views are pinned and keeps viewer Primary sections <= 10 links` to `omits Pinned views landmark when no views are pinned and keeps viewer Primary sections <= 11 links`.
2. On line 110, change `expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(10);` to `expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(11);`.
3. On line 115, change the test name string from `renders pinned servers and logs views in a separate Pinned views nav while keeping viewer Primary sections <= 10 links` to `renders pinned servers and logs views in a separate Pinned views nav while keeping viewer Primary sections <= 11 links`.
4. On line 134, change `expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(10);` to `expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(11);`.
5. Leave all pinned-views assertions, collapse/expand rail assertions (lines 138-141), and kiosk tests (lines 144 onward) untouched.
6. After editing, run the combined targeted Vitest check (`NavigationAndI18n`, `SavedViewsAndKiosk`, and `TraceExplorerView`) plus `npm --prefix ui run lint` to confirm zero regressions and clean TypeScript + i18n checks. Do NOT attempt to fix the 3 unrelated pre-existing failures documented in `19a-VERIFICATION.md:179-182` (`ActivityFeedPanel.tsx`, `AppShell.test.tsx`, `SaasCompletenessShell.test.tsx`), and do NOT touch `.planning/REQUIREMENTS.md`, `.gitignore`, `ui/packages/shell/src/layout/AppShell.tsx`, or `ui/package.json`.
  </action>
  <acceptance_criteria>
    - `SavedViewsAndKiosk.test.tsx:98` and `:115` describe `<= 11 links`; lines `:110` and `:134` assert `toBeLessThanOrEqual(11)`.
    - `npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView` passes with exit code 0 and zero failed tests.
    - `npm --prefix ui run lint` passes with exit code 0.
    - Scope guard: `ui/packages/shell/src/layout/AppShell.tsx`, `ui/package.json`, `.planning/REQUIREMENTS.md`, `.gitignore`, `ActivityFeedPanel.tsx`, `AppShell.test.tsx`, and `SaasCompletenessShell.test.tsx` have zero edits from this plan.
  </acceptance_criteria>
  <verify>
    <automated>npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm --prefix ui run lint</automated>
    <fails_when>Non-zero exit code from Vitest or `npm --prefix ui run lint`, `"failed"` in the Vitest summary line, `AssertionError: expected 11 to be less than or equal to 10`, TypeScript `tsc --noEmit` error, or `lint-i18n-content.mjs` violation.</fails_when>
    [UNVALIDATABLE: no sanctioned parse-only form for PowerShell 5.1 / npm vitest commands]
  </verify>
  <done>Both viewer nav-budget assertions in `SavedViewsAndKiosk.test.tsx` pass at `<= 11`, combined `NavigationAndI18n` + `SavedViewsAndKiosk` + `TraceExplorerView` tests pass, and `ui` lint passes.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Browser → `AppShell.tsx` nav / `GET /api/v1/traces*` | Client-side navigation visibility is UX only; authorization is enforced server-side by `api/app/rbac.py:18` and `api/app/routers/traces.py:148,188`. |

## STRIDE Threat Register

Existing Phase 19a plans claim `T-19a-01` through `T-19a-20` (`T-19a-20` in `19a-05-PLAN.md:228`). Continuing numbering from `T-19a-21` to avoid ID collisions:

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-21 | Elevation of Privilege | `ui/packages/shell/src/__tests__/{NavigationAndI18n,SavedViewsAndKiosk}.test.tsx` | low | accept | Zero trust-boundary widening: this plan modifies only 2 Vitest contract files (`<= 10` → `<= 11` and explicit `Traces` link assertion). `AppShell.tsx` is unchanged, `viewer` already holds `traces:read` in `api/app/rbac.py:18`, and Connect/Admin negative nav assertions (`NavigationAndI18n.test.tsx`, pre-edit lines 147-149; shift to 148-150 after inserting Traces) remain enforced. Server-side `traces:read` RBAC and tenant scoping remain tracked under `T-19a-16` (`[HUMAN REVIEW]`). |
</threat_model>

## Artifacts this phase produces

- No new production files, routes, permissions, dependencies, or exported symbols are created by this gap-closure plan.
- Modified test files only:
  - `ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx` (line 130 test name `<=10` → `<=11`, line 135 `toBeLessThanOrEqual(11)`, new explicit `Traces` link assertion between `Logs` and `Storage`).
  - `ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx` (lines 98 and 115 test names `<= 10` → `<= 11`, lines 110 and 134 `toBeLessThanOrEqual(11)`).
- Explicitly untouched: `ui/packages/shell/src/layout/AppShell.tsx`, `ui/package.json`, `.planning/REQUIREMENTS.md`, `.gitignore`, and the 3 unrelated pre-existing UI test failures (`ActivityFeedPanel.tsx`, `AppShell.test.tsx`, `SaasCompletenessShell.test.tsx`).

<verification>
- `npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView` passes with exit code 0 (all 3 previously failing assertions in `19a-VERIFICATION.md:173-175` now green).
- `npm --prefix ui run lint` passes with exit code 0.
- `git diff -- ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx` shows strictly the nav-budget `10` → `11` updates and explicit `Traces` link assertion.
</verification>

<success_criteria>
- All 3 `GW-04` shell contract test regressions documented in `19a-VERIFICATION.md:80-93` pass with `Traces` kept visible to `viewer` in `Primary sections` (`AppShell.tsx:151-159` untouched).
- `NavigationAndI18n.test.tsx` explicitly locks all 11 viewer links including `Traces` while preserving Connect/Admin exclusion assertions.
- Zero unrelated files or dependencies are modified.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-07-SUMMARY.md` when done.
</output>
