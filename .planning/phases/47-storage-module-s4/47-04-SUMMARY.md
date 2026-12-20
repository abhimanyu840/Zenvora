---
phase: 47-storage-module-s4
plan: 04
subsystem: ui
tags: [react, react-router, i18n, topology, mfe-storage, shell]
requires:
  - phase: 47-01
    provides: "@hummingbird/mfe-storage API client, slice, and fixtures"
  - phase: 47-02
    provides: "StorageOverviewView, StorageArraysView, StorageArrayDetailView, and tsconfig/vite aliases"
  - phase: 47-03
    provides: "StorageCapacityView, StoragePathsAccessView, StorageInitiatorsView"
provides:
  - "Lazy Shell routes for /storage, /storage/arrays, /storage/arrays/:arrayId, /storage/capacity, /storage/paths, and /storage/initiators"
  - "Monitor sidebar navigation entry for Storage and en/es i18n keys"
  - "mfe-topology storage_* entity icon mapping and TopologyDrawer Open Storage Array action"
affects: [ui-shell, mfe-topology, mfe-storage]
tech-stack:
  added: []
  patterns:
    - "Hash-based navigation in TopologyDrawer for storage_array nodes (#/storage/arrays/:id)"
key-files:
  created: []
  modified:
    - ui/packages/shell/src/router/AppRouter.tsx
    - ui/packages/shell/src/layout/AppShell.tsx
    - ui/packages/shell/src/i18n/en.json
    - ui/packages/shell/src/i18n/es.json
    - ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx
    - ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx
    - ui/packages/mfe-topology/src/topologyIcons.ts
    - ui/packages/mfe-topology/src/TopologyDrawer.tsx
    - ui/packages/mfe-topology/src/TopologyView.test.tsx
key-decisions:
  - "Updated viewer Primary sections nav link count assertions in NavigationAndI18n.test.tsx and SavedViewsAndKiosk.test.tsx from <=9 to <=10 to reflect the new Storage nav entry."
  - "Used window.location.hash = `#/storage/arrays/${encodeURIComponent(normalizedNode.id)}` in TopologyDrawer.tsx to match existing hash navigation without requiring a Router context in unit tests."
patterns-established: []
requirements-completed: [ST-30, ST-34]
status: complete
---

# Phase 47 Plan 04: Shell Routing, Navigation, i18n, and Topology Integration Summary

**Wired `@hummingbird/mfe-storage` into the Shell router, sidebar navigation, and `en`/`es` i18n bundles, and integrated `storage_*` entity categories and `Open Storage Array` drawer navigation into `@hummingbird/mfe-topology`.**

## Performance

- **Tasks:** 2/2 complete
- **Files modified:** 9 (no commits created per execution constraint)

## Accomplishments

- **Shell Router (`ui/packages/shell/src/router/AppRouter.tsx`):** Added lazy imports and `<Suspense>`-wrapped `<Route>` entries for `/storage`, `/storage/arrays`, `/storage/arrays/:arrayId`, `/storage/capacity`, `/storage/paths`, and `/storage/initiators`.
- **Shell Navigation & Page Title (`ui/packages/shell/src/layout/AppShell.tsx`):** Added `storage` (`nav.storage`, `section: 'monitor'`, `roles: ALL_ROLES`) to `NAV_ITEMS` and handled `/storage` and `/storage/*` in `resolvePageTitle`.
- **i18n (`ui/packages/shell/src/i18n/en.json`, `ui/packages/shell/src/i18n/es.json`):** Added `nav.storage` and `pages.storage.{title,description}` keys in both locales.
- **Topology Icons & Drawer (`ui/packages/mfe-topology/src/topologyIcons.ts`, `TopologyDrawer.tsx`, `TopologyView.test.tsx`):** Mapped `storage_port` to `'switch'` and `storage_access_group` / `storage_initiator` to `'server'` before the `'database'` `storage` check; added `Open Storage Array` button in `TopologyDrawer` for `storage_array` nodes; added unit test covering `normalizeEntityCategory` and `Open Storage Array` navigation.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Updated viewer nav link count assertions in Shell tests**
- **Found during:** Verification (`vitest run packages/shell`)
- **Issue:** `NavigationAndI18n.test.tsx` and `SavedViewsAndKiosk.test.tsx` asserted `<= 9` viewer links in `Primary sections`, which failed (`10`) after adding `Storage` (`roles: ALL_ROLES`) to `NAV_ITEMS`.
- **Fix:** Updated the three assertions from `9` to `10` and added `Storage` link assertion in `NavigationAndI18n.test.tsx`.
- **Files modified:** `ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx`, `ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx`

### Out-of-Scope Pre-Existing Failure

- `ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx` (`U20-02: UserPreferencesModal renders landing page, theme, density, timezone, language, and notification rules and saves to /api/v1/users/me/preferences`) failed with `expected '/home' to be '/problems'` both under parallel and `--no-file-parallelism` runs. Unrelated to Phase 47 changes; left untouched.

## Verification Results

- `Push-Location ui; npx tsc --noEmit; Pop-Location` -> exit code `0` (passed).
- `Push-Location ui; node scripts/lint-i18n-content.mjs; Pop-Location` -> exit code `0` (`i18n content lint passed`).
- `Push-Location ui; npx vitest run --no-file-parallelism packages/mfe-storage packages/mfe-topology packages/shell; Pop-Location`:
  - `packages/mfe-storage`: all tests passed (`StorageViews.test.tsx`: 9 passed).
  - `packages/mfe-topology`: all tests passed (`TopologyView.test.tsx` including new `ST-34` test).
  - `packages/shell`: 12/13 test files passed (`NavigationAndI18n.test.tsx` 16/16 passed, `SavedViewsAndKiosk.test.tsx` 5/5 passed, `i18n.test.ts` passed); 1 pre-existing failure in `SaasCompletenessShell.test.tsx` (`U20-02`, total 102 passed / 1 failed across 103 tests in 14 files).

## Self-Check: PASSED

- Verified all 9 modified files exist on disk and pre-existing dirty files (`scripts/start-all.ps1`, `ui/packages/mfe-connections/src/components/AddServerWizard.tsx`, `ui/packages/mfe-dashboards/src/DashboardsView.tsx`, `test-results/`) were not touched by our edits.
