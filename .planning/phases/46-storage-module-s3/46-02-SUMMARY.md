---
phase: 46-storage-module-s3
plan: 02
subsystem: api
tags: [storage, csv-import, validation, security, pydantic]
requires: []
provides:
  - "parse_and_validate_storage_csv helper and Pydantic result models in api/app/storage_csv_import.py"
  - "Unit test suite for bulk CSV storage source import in api/tests/test_storage_csv_import.py"
affects: [storage-onboarding, bulk-import]
tech-stack:
  added: []
  patterns: [pointer-only-secret-ref, zero-plaintext-csv-validation, per-row-error-reporting]
key-files:
  created:
    - api/app/storage_csv_import.py
    - api/tests/test_storage_csv_import.py
  modified: []
decisions:
  - "Enforced 512 KiB max CSV size and 500 max data rows with fail-fast row=0 errors."
  - "Rejected forbidden plaintext secret headers case-insensitively without echoing cell values."
  - "Disallowed tls_mode=insecure_expiring in bulk CSV import to prevent unreviewed insecure fleet imports."
metrics:
  tasks: 2
  completed: 2026-12-13
status: complete
---

# Phase 46 Plan 02: Storage Bulk CSV Import (`ST-24`) Summary

Implemented the `ST-24` bulk CSV parser and validator (`api/app/storage_csv_import.py`, 403 lines) with strict per-row/per-field validation, zero-plaintext-secret enforcement, and unit tests (`api/tests/test_storage_csv_import.py`, 132 lines).

## What Was Built

- **Bulk CSV Parser & Validator (`api/app/storage_csv_import.py`):**
  - Pydantic v2 models `CsvStorageSourceRow` (`:56`), `CsvRowError` (`:74`), and `CsvImportResult` (`:82`).
  - `parse_and_validate_storage_csv(csv_text, *, existing_keys=None)` (`:118`):
    - Enforces `MAX_CSV_BYTES = 524288` (`512 * 1024`) and `MAX_CSV_ROWS = 500` (`:13-14`).
    - Rejects forbidden plaintext secret columns (`password`, `passwd`, `token`, `secret`, `api_key`, `client_secret`, `private_key`) case-insensitively at `row=0` without echoing cell values (`:25-35`, `:176-189`).
    - Validates required headers (`name`, `site`, `pack_id`, `endpoint_url`, `auth_type`, `secret_ref`) (`:16-23`, `:191-203`).
    - Validates `endpoint_url` (`http`/`https` + `app.ssrf.ensure_no_url_userinfo`), `auth_type`, `secret_ref` (`app.secrets.validate_secret_ref`, required when `auth_type != "none"`), `source_level` (`array`/`manager`), `tls_mode` (`verify`/`custom_ca`/`pin`, disallowing `insecure_expiring`), `allow_private`, `inventory_interval_sec` (`30..86400`), `capacity_interval_sec` (`30..86400`), and `perf_enabled`.
    - Detects duplicate `(site.lower(), name.lower())` keys both intra-CSV and against `existing_keys`.
- **Unit Tests (`api/tests/test_storage_csv_import.py`):**
  - 8 pytest cases covering valid multi-row CSV (`hitachi-configuration-manager`, `netapp-ontap`), forbidden secret columns, embedded URL userinfo, invalid `tls_mode`/`auth_type`/missing `secret_ref`, intra-CSV and existing-key duplicates, `auth_type=none`, missing headers, row limit (`>500`), and byte limit (`>512 KiB`).

## Verification

- `python -m ruff check api/app/storage_csv_import.py api/tests/test_storage_csv_import.py`: `All checks passed!` (exit 0)
- `api\.venv\Scripts\python.exe -m pytest api\tests\test_storage_csv_import.py -v`: `8 passed in 0.45s` (exit 0)

## Self-Check: PASSED

- `api/app/storage_csv_import.py` exists (403 lines).
- `api/tests/test_storage_csv_import.py` exists (132 lines).
- No commits made and no packages installed per task instructions.
