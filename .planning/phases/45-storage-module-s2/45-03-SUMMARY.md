---
phase: 45-storage-module-s2
plan: "03"
subsystem: storage
tags: [oneview, import-cli, secrets, tls, python, stdlib]
requires:
  - 00019_storage_module_s0.sql
provides:
  - scripts/import-oneview.py
  - api/tests/test_import_oneview.py
affects:
  - storage-onboarding
tech-stack:
  added: []
  patterns:
    - stdlib-only CLI with --dry-run default (BooleanOptionalAction)
    - relative secret_ref placeholder paths (storage/<site>/<slug>)
key-files:
  created:
    - scripts/import-oneview.py
    - api/tests/test_import_oneview.py
  modified: []
decisions:
  - Emit relative secret_ref ("storage/<site>/<slug>") without "tenants/<tenant_id>/" prefix so vault.BuildTenantSecretPath prepends tenant scope cleanly.
  - Enforce tls_mode="verify" on all imported sources; upgrade verify=False/insecure=True with a stderr + JSON warning.
  - Strip plaintext secret keys recursively and embedded URL userinfo credentials without ever echoing secret values.
status: complete
---

# Phase 45 Plan 03: OneView Import CLI (`ST-19`) Summary

Implemented the stdlib-only OneView `devices.json` / site-entries import CLI (`scripts/import-oneview.py`) and its pytest suite (`api/tests/test_import_oneview.py`) with `--dry-run` default, recursive secret stripping, `verify=False` upgrade to `tls_mode: "verify"`, and relative `secret_ref` generation (`storage/<site>/<slug>`).

## Files Created

- `scripts/import-oneview.py` (356 lines):
  - `normalize_site_name` (`scripts/import-oneview.py:55-59`) and `slugify` (`scripts/import-oneview.py:49-52`) normalize OneView site names (`SIFY`, `CDVL`, `BCP`, etc.) and build lowercase slugs.
  - `strip_secrets` (`scripts/import-oneview.py:72-96`) recursively removes plaintext secret keys (`password`, `passwd`, `token`, `secret`, `api_key`, `access_key`, `client_secret`, `credentials`, etc.) and emits warnings without logging secret values.
  - `_validate_and_sanitize_url` (`scripts/import-oneview.py:99-125`) enforces `http`/`https` schemes and strips embedded `user:pass@` URL credentials.
  - `import_oneview` (`scripts/import-oneview.py:194-309`) validates required `site` fields, rejects duplicate `(site, external_id)` pairs, upgrades `verify=False`/`insecure=True` to `tls_mode="verify"`, and emits `pack_id="hitachi-configuration-manager"` and relative `secret_ref="storage/<site>/<slug>"`.
  - `_build_parser` / `main` (`scripts/import-oneview.py:312-352`) defaults `--dry-run` to `True` (`--no-dry-run` required to write `--output`).
- `api/tests/test_import_oneview.py` (186 lines):
  - 5 pytest cases covering site/source normalization and relative `secret_ref`, plaintext secret and URL userinfo stripping, `verify=False`/`insecure=True` upgrade with warning, duplicate `(site, external_id)` / invalid URL scheme / missing `site` rejection, and `--dry-run` default file-write suppression.

## Verification Output (Verbatim)

```text
All checks passed!
============================= test session starts =============================
platform win32 -- Python 3.11.9, pytest-9.2.0, pluggy-1.7.0 -- C:\Users\abhim\code_playground\Hummingbird\api\.venv\Scripts\python.exe
cachedir: .pytest_cache
rootdir: C:\Users\abhim\code_playground\Hummingbird\api
configfile: pyproject.toml
plugins: anyio-4.16.0
collecting ... collected 5 items

api\tests\test_import_oneview.py::test_valid_oneview_import_normalizes_sites_and_sources PASSED [ 20%]
api\tests\test_import_oneview.py::test_plaintext_secrets_never_appear_in_output PASSED [ 40%]
api\tests\test_import_oneview.py::test_verify_false_upgrades_to_tls_verify_with_warning PASSED [ 60%]
api\tests\test_import_oneview.py::test_rejects_duplicate_site_external_id_invalid_scheme_and_missing_site PASSED [ 80%]
api\tests\test_import_oneview.py::test_dry_run_default_does_not_write_output_file PASSED [100%]

============================== 5 passed in 0.80s ==============================
ruff=0 pytest=0
```

## Deviations & Gaps

- None — plan executed as written. No commits created (`git commit` skipped per orchestrator instruction).

## Self-Check: PASSED

- `scripts/import-oneview.py`: FOUND
- `api/tests/test_import_oneview.py`: FOUND
- `ruff check` exit 0, `pytest` 5/5 passed
