# Connector Manifests & Error Taxonomy

## Overview

Provides the `connector-manifest.v1` in-memory registry (6 built-in manifests), Draft 2020-12 JSON Schema validator with structural fallback, capability enforcement gate (including explicit opt-in gating for `cmdb_writeback`), and the canonical 5-class connector error taxonomy used across Python connectors.

## Interface

Re-exported from `__init__.py` (`__all__`):

- [`errors.py:ConnectorErrorClass`] — `Literal["auth_failed", "permission_denied", "rate_limited", "unsupported_op", "transient"]`.
- [`errors.py:ALL_ERROR_CLASSES`] — Tuple of all 5 canonical error classes.
- [`errors.py:RETRYABLE_ERROR_CLASSES`] — `frozenset({"rate_limited", "transient"})`.
- [`errors.py:NON_RETRYABLE_ERROR_CLASSES`] — `frozenset({"auth_failed", "permission_denied", "unsupported_op"})`.
- [`errors.py:ClassifiedConnectorError`] — `RuntimeError` subclass carrying `error_class`, `status_code`, `source_type`, `capability`, and `.retryable` property.
- [`errors.py:is_retryable_error_class`] — Returns `True` strictly for `rate_limited` and `transient`.
- [`errors.py:classify_http_status`] — Maps HTTP status codes to the 5 error classes (`401 -> auth_failed`, `403 -> permission_denied`, `404/405/501 -> unsupported_op`, `429 -> rate_limited`, `5xx -> transient`, fallback `unsupported_op`).
- [`errors.py:health_status_for_error`] — Maps error class to `source_instances.health_status` (`credential_error`, `degraded`, or `healthy`).
- [`registry.py:PLATFORM_CATALOG_TENANT_ID`] — `"00000000-0000-0000-0000-000000000000"`.
- [`registry.py:SCHEMA_ALLOWED_CAPABILITIES`] — `frozenset` of 18 schema-allowed capability identifiers.
- [`registry.py:validate_manifest_dict`] — Validates a manifest dict against `contracts/v1/connector-manifest.v1.schema.json` (when `jsonschema` is installed) and `_structural_validate`.
- [`registry.py:ConnectorManifestRegistry`] — Validates and stores deep copies of built-in manifests (`servicenow`, `dynatrace`, `manageengine`, `readonly_db_allowlisted`, `csv_file_drop`, `cmdb_generic_api`).
- [`registry.py:list_manifests`], [`registry.py:get_manifest`], [`registry.py:assert_capability_supported`] — Module-level helpers delegating to `_DEFAULT_REGISTRY`.

## Invariants

- [`errors.py:RETRYABLE_ERROR_CLASSES`] / [`errors.py:NON_RETRYABLE_ERROR_CLASSES`] — Partition `ALL_ERROR_CLASSES` disjointly; non-transient errors (`auth_failed`, `permission_denied`, `unsupported_op`) must fail fast without retrying.
- [`registry.py:ConnectorManifestRegistry.__init__`] — All 6 built-in manifests must pass `validate_manifest_dict` at import time (raises `ValueError` otherwise).
- [`registry.py:ConnectorManifestRegistry.list_manifests`] / [`registry.py:ConnectorManifestRegistry.get_manifest`] — Return deep copies so callers cannot mutate the registry.
- [`registry.py:ConnectorManifestRegistry.assert_capability_supported`] — `cmdb_writeback` is intentionally excluded from `SCHEMA_ALLOWED_CAPABILITIES` and requires explicit `cmdb_writeback_opted_in=True` (otherwise raises `ClassifiedConnectorError` with `error_class="unsupported_op"`, `status_code=501`). Undeclared or `"unsupported"` capabilities likewise raise HTTP 501 `unsupported_op`.
- [`registry.py:_structural_validate`] — Requires `schema_version == "1.0.0"`, non-empty `capabilities` drawn from `SCHEMA_ALLOWED_CAPABILITIES`, `condition` on `"conditional"` entries, full 5-class `taxonomy`, `retry_on ⊆ RETRYABLE_ERROR_CLASSES`, and `never_retry_on ⊆ NON_RETRYABLE_ERROR_CLASSES`.

## Side Effects

- [`registry.py:_load_schema`] — Reads `contracts/v1/connector-manifest.v1.schema.json` once from disk (`@lru_cache(maxsize=1)`).
- [`registry.py:_DEFAULT_REGISTRY`] — Instantiated and validates all 6 built-in manifests at module import time. No network or database I/O.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests/test_manifests.py -q
```

Full connectors test suite:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```
