---
phase: 46-storage-module-s3
plan: 01
subsystem: api
tags: [rbac, storage, ssrf, secret_ref, fastapi, audit]
requires:
  - phase: 43-storage-module-s0
    provides: storage_sites and storage_sources schema in 00019_storage_module_s0.sql
provides:
  - storage:* RBAC permissions in api/app/rbac.py
  - /api/v1/storage sites, sources, test, poll, rotate, retry endpoints
  - PostgresStorageSourcesStore and InMemoryStorageSourcesStore
  - RBAC, cross-tenant, SSRF, secret_ref, TLS, and lockout tests
affects: [46-02, 46-03, api-rbac, storage-onboarding]
tech-stack:
  added: []
  patterns:
    - Request-time SSRF validation with allow_private persisted in tags JSONB
    - Injectable SiteCollectorTester protocol for storage connection probes
key-files:
  created:
    - api/app/routers/storage_sources.py
    - api/tests/test_storage_sources_rbac.py
  modified:
    - api/app/rbac.py
    - api/app/main.py
decisions:
  - Store allow_private in storage_sources.tags JSONB in PostgresStorageSourcesStore since 00019_storage_module_s0.sql has no allow_private column
  - Block POST /api/v1/storage/sources/{id}/poll with 409 Conflict when poll_state == "credential_error" and consecutive_auth_failures >= 3
metrics:
  completed: 2026-12-13
status: complete
---

# Phase 46 Plan 01: Storage RBAC & Sources API Summary

**Storage `storage:*` RBAC permissions, tenant-isolated Sites/Sources/Test/Poll/Rotate/Retry API, and full RBAC/SSRF/lockout test suite.**

## What Was Built

1. **RBAC Permissions (`api/app/rbac.py` — `[HUMAN REVIEW]`):**
   - Added `storage:read` to `_VIEWER_PERMISSIONS` (`api/app/rbac.py:34-35`), inherited by `viewer`, `operator`, `auditor`, and `admin`.
   - Added `storage:write` to `_OPERATOR_PERMISSIONS` (`api/app/rbac.py:55-56`), inherited by `operator` and `admin`.
   - Added `storage:credentials` and `storage:admin` to `_ADMIN_PERMISSIONS` (`api/app/rbac.py:76-78`), granted only to `admin`.

2. **Storage Sources Router (`api/app/routers/storage_sources.py` & `api/app/main.py`):**
   - Mounted `storage_sources_router.router` in `api/app/main.py:36,71`.
   - Implemented Pydantic v2 models (`StorageSiteCreate`, `StorageSourceCreate`, `StorageSourceUpdate`, `StorageTestRequest`, `StorageTestResponse`, `CredentialRotateRequest`) enforcing `ensure_no_url_userinfo`, `validate_secret_ref`, and `insecure_expiring` TLS bounds (requiring non-empty `tls_insecure_reason` and future `tls_insecure_expires_at`).
   - Implemented `PostgresStorageSourcesStore` (using `SELECT set_config('app.tenant_id', %s, true)` and persisting `allow_private` in `tags` JSONB without referencing any non-existent SQL column) and `InMemoryStorageSourcesStore` (including `record_auth_failure` helper for 3-strike `credential_error` lockout).
   - Implemented all `/api/v1/storage/*` endpoints (`GET/POST /sites`, `GET/POST /sources`, `POST /sources/test`, `GET/PATCH/DELETE /sources/{id}`, `POST /sources/{id}/poll`, `POST /sources/{id}/credentials/rotate`, `POST /sources/{id}/retry`) with `require_permission`, SSRF checks via `validate_webhook_url`, 409 lockout enforcement on `poll`, and `AuditLogger.log(...)` without logging secrets.

3. **Tests (`api/tests/test_storage_sources_rbac.py`):**
   - Covered role permission matrix, endpoint RBAC across all 4 roles, cross-tenant isolation, `secret_ref` & URL userinfo rejection, SSRF loopback/metadata blocking, `insecure_expiring` TLS validation, `SiteCollectorTester` discovery preview, 3-strike lockout + rotate/retry recovery, and secret-free audit logging.

## Verification

- `python -m ruff check api\app\rbac.py api\app\routers\storage_sources.py api\tests\test_storage_sources_rbac.py` → `All checks passed!`
  - Note: `api\app\main.py:51` has a pre-existing E501 line-length warning on `allow_headers` (untouched).
- `api\.venv\Scripts\python.exe -m pytest api\tests\test_storage_sources_rbac.py -v` → `10 passed, 5 warnings in 9.94s`.

## Deviations from Plan

None - plan executed as written (no git commits, no package installs, no live DB migrations).

## Self-Check: PASSED
