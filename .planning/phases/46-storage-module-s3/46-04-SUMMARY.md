---
phase: 46-storage-module-s3
plan: 04
subsystem: storage-api-and-ui
tags: [storage, csv-import, mfe-connections, e2e-tests, rbac, ssrf]
requires: [46-01, 46-02, 46-03]
provides:
  - "POST /api/v1/storage/sources/import-csv endpoint with dry-run, SSRF validation, site auto-creation, and audit logging"
  - "Storage Sources tab wired into ConnectionsHubView and exported from @hummingbird/mfe-connections"
  - "End-to-end onboarding, credential lockout/rotate/retry, and bulk CSV import test suite"
affects:
  - api/app/routers/storage_sources.py
  - api/tests/test_storage_sources_e2e.py
  - ui/packages/mfe-connections/src/ConnectionsHubView.tsx
  - ui/packages/mfe-connections/src/connectionsSlice.ts
  - ui/packages/mfe-connections/src/index.ts
  - ui/packages/mfe-connections/src/ConnectionsHub.test.tsx
status: complete
completed: 2026-12-13
---

# Phase 46 Plan 04: Bulk CSV Import, UI Hub Wiring & E2E Verification Summary

Wired `POST /api/v1/storage/sources/import-csv` into the storage sources router, registered the `Storage Sources` tab in `ConnectionsHubView`, exported `StorageSourcesTab` and `StorageOnboardingWizard` from `@hummingbird/mfe-connections`, and verified the full onboarding, lockout/rotate/retry, and bulk CSV import lifecycle end-to-end.

## Changes Implemented

1. **Task 1 — Bulk CSV Import Endpoint (`api/app/routers/storage_sources.py`)**
   - Added `CsvImportRequest` (`api/app/routers/storage_sources.py:245-258`) accepting either `csv_text` or `csv` (matching the existing UI client in `ui/packages/mfe-connections/src/storageSourcesApi.ts:399`) with `dry_run: bool = True`.
   - Added `POST /api/v1/storage/sources/import-csv` (`api/app/routers/storage_sources.py:1103-1220`) gated by `require_permission("storage:credentials")`.
   - Calls `parse_and_validate_storage_csv` with tenant `existing_keys`, runs `validate_webhook_url(..., allow_private=row.allow_private)` on every parsed row, skips store mutations and emits `storage.source.bulk_import_dry_run` when `dry_run=True` (or returns errors without mutating when `len(errors) > 0`), and auto-creates missing sites + inserts sources (`allow_private` persisted in `tags` via `StorageSourcesStore.create_source`) + emits `storage.source.bulk_import` when `dry_run=False` and `errors == []`.

2. **Task 2 — UI Hub Wiring & Exports (`ui/packages/mfe-connections/`)**
   - Added `'storage_sources'` to `ConnectionsTab` in `ui/packages/mfe-connections/src/connectionsSlice.ts:17-26`.
   - Imported `StorageSourcesTab`, added `{ id: 'storage_sources', label: 'Storage Sources' }` to `TABS`, and rendered `<StorageSourcesTab onNotify={notify} />` in `ui/packages/mfe-connections/src/ConnectionsHubView.tsx:55-68,400-401`.
   - Exported `StorageOnboardingWizard`, `StorageOnboardingWizardProps`, `StorageSourcesTab`, and `StorageSourcesTabProps` from `ui/packages/mfe-connections/src/index.ts:8-15`.
   - Updated the tab-order assertion in `ui/packages/mfe-connections/src/ConnectionsHub.test.tsx:904-925` to expect the 9 tabs including `'Storage Sources'`.

3. **Task 3 — End-to-End Lifecycle Test (`api/tests/test_storage_sources_e2e.py`)**
   - Added `test_storage_sources_onboarding_and_lifecycle_e2e` exercising site creation, `sources/test` error classification (`bad_credentials`, `tls_trust`, `ok` with `over_privileged_warning` and `discovery_preview`), source creation, poll, 3 consecutive auth failures -> `credential_error` lockout (`409` on poll), credential rotate + retry -> recovered poll, RBAC `403` for `operator` on `import-csv`, CSV dry-run with error row, fixed CSV apply, and audit log completeness with zero secret leakage.

## Verification Results

- **Ruff:** `python -m ruff check api/app/rbac.py api/app/routers/storage_sources.py api/app/storage_csv_import.py api/tests/test_storage_sources_rbac.py api/tests/test_storage_csv_import.py api/tests/test_storage_sources_e2e.py` -> `All checks passed!` (exit 0).
- **Pytest:** `api\.venv\Scripts\python.exe -m pytest api\tests\test_storage_sources_rbac.py api\tests\test_storage_csv_import.py api\tests\test_storage_sources_e2e.py -v` -> `19 passed, 5 warnings in 7.57s` (exit 0).
- **TypeScript + Vitest:** `Push-Location ui; npx tsc --noEmit; ... npx vitest run packages/mfe-connections` -> `Test Files 4 passed (4)`, `Tests 28 passed (28)` (exit 0).

## Self-Check: PASSED

- `api/app/routers/storage_sources.py` — FOUND
- `api/tests/test_storage_sources_e2e.py` — FOUND
- `ui/packages/mfe-connections/src/ConnectionsHubView.tsx` — FOUND
- `ui/packages/mfe-connections/src/connectionsSlice.ts` — FOUND
- `ui/packages/mfe-connections/src/index.ts` — FOUND
- `ui/packages/mfe-connections/src/ConnectionsHub.test.tsx` — FOUND
- Note: No `git commit` was created per execution instructions.
