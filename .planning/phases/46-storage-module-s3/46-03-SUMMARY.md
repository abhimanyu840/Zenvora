---
phase: 46-storage-module-s3
plan: 03
subsystem: ui/mfe-connections
tags: [storage, onboarding, wizard, discovery-preview, credential-health, csv-import, stylex]
requirements: [ST-21, ST-22, ST-23, ST-24]
status: complete
dependency-graph:
  requires: []
  provides:
    - StorageSourcesApi client & vendor catalog
    - StorageOnboardingWizard component
    - StorageSourcesTab component
  affects:
    - ui/packages/mfe-connections
tech-stack:
  added: []
  patterns:
    - Pointer-only secret_ref rotation and validation via SecretRefField/validateSecretRef
    - Explicit private-network opt-in via AllowPrivateField
    - TanStack Table DataTable with paginateArray
key-files:
  created:
    - ui/packages/mfe-connections/src/storageSourcesApi.ts
    - ui/packages/mfe-connections/src/components/StorageOnboardingWizard.tsx
    - ui/packages/mfe-connections/src/tabs/StorageSourcesTab.tsx
    - ui/packages/mfe-connections/src/StorageSources.test.tsx
  modified: []
decisions:
  - "Reused SecretRefField, AllowPrivateField, validateEndpointUrl, and validateSecretRef instead of duplicating credential or SSRF validation."
  - "Added inline site creation in StorageOnboardingWizard Step 2 when GET /api/v1/storage/sites returns empty."
  - "Used ui/tsconfig.json for TypeScript verification because packages/mfe-connections has no standalone tsconfig.json."
metrics:
  completed_date: "2026-12-13"
---

# Phase 46 Plan 03: Storage Onboarding Wizard, Discovery Preview, Credential Health & CSV Import Summary

Implemented `ST-21` (Storage Onboarding Wizard UI), `ST-22` (Discovery Preview & scope selection), `ST-23` (Credential Health panel with 3-failure lockout banner, rotate, and retry), and `ST-24` (Bulk CSV dry-run import UI) in `ui/packages/mfe-connections`.

## Implemented Files

- `ui/packages/mfe-connections/src/storageSourcesApi.ts`:
  - Typed interfaces for `StorageSite`, `StorageSource`, `StorageTestResult`, `StorageTestErrorClass`, `DiscoveryPreview`, `CsvImportResponse`, and `CsvRowError`.
  - `STORAGE_VENDOR_CATALOG` covering `hitachi-configuration-manager`, `hitachi-vsp360`, `netapp-ontap`, `dell-powerstore`, and `redfish-swordfish`.
  - `STORAGE_TEST_ERROR_DIAGNOSTICS` mapping all 7 failure modes (`dns_error`, `timeout`, `tls_trust`, `bad_credentials`, `insufficient_permission`, `unsupported_version`, `rate_limited`).
  - API wrappers for `/api/v1/storage/sites`, `/api/v1/storage/sources`, `/api/v1/storage/sources/test`, `/api/v1/storage/sources/{id}/poll`, `/api/v1/storage/sources/{id}/credentials/rotate`, `/api/v1/storage/sources/{id}/retry`, and `/api/v1/storage/sources/import-csv`.
- `ui/packages/mfe-connections/src/components/StorageOnboardingWizard.tsx`:
  - 4-step wizard + Done screen using `@hummingbird/design-system` `Modal` and `Stepper`.
  - Step 1: Vendor selection tiles and prerequisites panel.
  - Step 2: Site selector (`GET /api/v1/storage/sites`) with inline site creation (`POST /api/v1/storage/sites`), endpoint URL validation, `SecretRefField`, `AllowPrivateField`, and TLS mode selection (`verify`, `custom_ca`, `pin`, `insecure_expiring` requiring reason + future expiry).
  - Step 3: Site-collector `Test connection` (`POST /api/v1/storage/sources/test`), 7-class error diagnostics, `over_privileged_warning` banner, Discovery Preview counts, and scope selection checkboxes.
  - Step 4: Poll intervals (`inventory_interval_sec`, `capacity_interval_sec`, `perf_interval_sec`, `perf_enabled`) and Save (`POST /api/v1/storage/sources`).
- `ui/packages/mfe-connections/src/tabs/StorageSourcesTab.tsx`:
  - `DataTable<StorageSource>` with plain-language health states (`Healthy`, `Degraded`, `Credential error`, `Unreachable`, `Disabled`, `Pending`), `TLS Expiring Override` badge, and `EmptyState`.
  - Credential Health panel displaying `consecutive_auth_failures`, 3-failure lockout banner, pointer-only `Rotate credential` form, and `Retry now` action.
  - Bulk CSV Import panel with file upload/textarea, `Validate CSV (Dry-Run)` button, `Commit CSV Import` button, and per-row error table (`row`, `field`, `error`).
- `ui/packages/mfe-connections/src/StorageSources.test.tsx`:
  - 5 Vitest + Testing Library tests covering the full wizard flow, all 7 test-connection error classes + `over_privileged_warning`, `insecure_expiring` TLS validation, 3-failure lockout + rotate + retry, and Bulk CSV dry-run per-row error table.

## Deviations from Plan

- **TypeScript check path:** `ui/packages/mfe-connections/tsconfig.json` does not exist in this workspace; ran `npx tsc --noEmit` inside `ui/` (`ui/tsconfig.json`) instead.
- **No git commit / no package installs:** Left all files uncommitted per caller instruction.

## Self-Check: PASSED

- `ui/packages/mfe-connections/src/storageSourcesApi.ts` exists.
- `ui/packages/mfe-connections/src/components/StorageOnboardingWizard.tsx` exists.
- `ui/packages/mfe-connections/src/tabs/StorageSourcesTab.tsx` exists.
- `ui/packages/mfe-connections/src/StorageSources.test.tsx` exists.
- `npx vitest run packages/mfe-connections/src/StorageSources.test.tsx` passed (5/5 tests).
