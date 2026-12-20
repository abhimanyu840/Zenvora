---
phase: 47-storage-module-s4
plan: 03
subsystem: ui
tags: [react, typescript, stylex, redux-toolkit, mfe-storage, vitest, storage]

requires:
  - phase: 47-02
    provides: "@hummingbird/mfe-storage foundation, StorageSubNav, storageSlice, demoFixtures, and core views"
provides:
  - "StoragePathsAccessView with OneView-parity triage filters (All, Degraded, Zero Active Paths, Unlinked Initiators), mapped LUNs, linked initiators, and non-destructive remediation guidance"
  - "StorageInitiatorsView with protocol, login status, site, and WWPN/IQN/NQN search filters"
  - "Comprehensive Vitest suite (StorageViews.test.tsx) covering unit formatting, all 6 storage views, Demo Mode isolation, and empty/error/stale states"
affects: [47-04]

tech-stack:
  added: []
  patterns: ["OneView-parity path triage classification with expandable non-destructive remediation panels"]

key-files:
  created:
    - ui/packages/mfe-storage/src/views/StoragePathsAccessView.tsx
    - ui/packages/mfe-storage/src/views/StorageInitiatorsView.tsx
    - ui/packages/mfe-storage/src/StorageViews.test.tsx
  modified:
    - ui/packages/mfe-storage/src/index.ts

key-decisions:
  - "Auto-expanded non-healthy triage rows (degraded, no_active_paths, unlinked) by default in StoragePathsAccessView with per-row collapse/expand toggle so remediation guidance is immediately visible upon triage filtering"

patterns-established:
  - "Storage triage remediation panels render API-provided remediation_steps with deterministic fallback guidance derived from triage_status"

requirements-completed: [ST-33, ST-35, ST-36]

duration: 3min
completed: 2026-12-13
status: complete
---

# Phase 47 Plan 03: Paths & Access Triage, Initiators, and `mfe-storage` Vitest Suite Summary

**Implemented OneView-parity `StoragePathsAccessView` and `StorageInitiatorsView`, exported them from `@hummingbird/mfe-storage`, and added a 9-test Vitest suite (`StorageViews.test.tsx`) passing with zero TypeScript errors.**

## Performance

- **Duration:** 3 min
- **Tasks:** 2
- **Files created:** 3
- **Files modified:** 1

## Accomplishments

- Implemented `ui/packages/mfe-storage/src/views/StoragePathsAccessView.tsx` (`ST-33`) with summary KPI strip (`Healthy`, `Degraded`, `Zero Active Paths`, `Unlinked Initiators`), triage filter pills, site/array/search filters, active/configured path ratio badges, mapped LUNs, linked initiators, expandable non-destructive remediation guidance, and loading/error/empty/stale states.
- Implemented `ui/packages/mfe-storage/src/views/StorageInitiatorsView.tsx` (`ST-33`) with protocol (`FC`, `iSCSI`, `NVMe-oF`), login status (`Logged In`, `Not Logged In`), site, and WWPN/IQN/NQN search filters, plus loading/error/empty/stale states.
- Exported `StoragePathsAccessView` and `StorageInitiatorsView` in `ui/packages/mfe-storage/src/index.ts`.
- Created `ui/packages/mfe-storage/src/StorageViews.test.tsx` (`ST-35`, `ST-36`) covering `formatCapacityBytes` (`GiB/TiB` vs `GB/TB` and null/undefined), `StorageOverviewView` (Demo Mode sites/totals/stale banner, Live Mode empty state + `/integrations` navigation, Live Mode error + Retry), `StorageArraysView` (vendor/state filters), `StorageArrayDetailView` (all 5 tabs), `StorageCapacityView` (unit toggle, `Unlimited`, `Insufficient History`), `StoragePathsAccessView` (`Degraded` and `Zero Active Paths` triage + remediation), and `StorageInitiatorsView` (`Not Logged In` filter).

## Verification

- `Push-Location ui; npx tsc --noEmit; if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }; npx vitest run packages/mfe-storage; $ec = $LASTEXITCODE; Pop-Location; exit $ec` -> exited with code `0`.
  - `npx tsc --noEmit`: 0 errors.
  - `npx vitest run packages/mfe-storage`: `1 passed (1)` test file (`packages/mfe-storage/src/StorageViews.test.tsx`), `9 passed (9)` tests in `809ms` (total duration `2.58s`).
- Per orchestrator constraint, no `git commit` or package installation was performed, and pre-existing dirty files were left untouched.

## Self-Check: PASSED
