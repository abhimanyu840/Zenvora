# Optional CMDB & Inventory Adapters

## Overview

Implements the `inventory-adapter.v1` validator, runtime adapters (including first-class CMDB-free `standalone_no_cmdb` and bounded CSV drops), an immutable static allowlisted read-only query template registry, and the dry-run-first `ReconciliationEngine` with a `max_tombstone_ratio` mass-delete circuit breaker. All three modules carry `[HUMAN REVIEW]` gates (`T-53-07`, `T-53-08`, `T-53-09`, `T-53-10`).

## Interface

Re-exported from `__init__.py` (`__all__`):

- [`templates.py:MAX_TEMPLATE_ROWS`] (`50000`), [`templates.py:MAX_TEMPLATE_TIMEOUT_SECONDS`] (`60`).
- [`templates.py:QueryTemplate`] — Frozen definition of an allowlisted query (`template_ref`, `engine`, `signal_type`, `sql`, `params`, `max_rows`, `timeout_seconds`, `description`).
- [`templates.py:ResolvedQuery`] — Validated, bound read-only query (`template_ref`, `engine`, `signal_type`, `sql`, `bound_params`, `max_rows`, `timeout_seconds`).
- [`templates.py:ALLOWLISTED_QUERY_TEMPLATES`] — Immutable `MappingProxyType` containing `generic_hosts_v1`, `generic_services_v1`, `generic_relationships_v1`, and `servicenow_cmdb_ci_v1`.
- [`templates.py:resolve_allowlisted_template`] / [`templates.py:render_allowlisted_query`] — Resolves a named template with typed parameter validation (`string`, `integer`, `timestamp`, `uuid`) and bounded row/timeout caps.
- [`adapters.py:validate_inventory_adapter_config`] — Validates an `inventory-adapter.v1` config dict (security invariants, `secret_ref`, SSRF URLs, allowlisted queries, optional full JSON Schema validation against `contracts/v1/inventory-adapter.v1.schema.json`).
- [`adapters.py:parse_csv_inventory_rows`] — Parses bounded CSV text with optional field mapping and transforms (`none`, `trim`, `lowercase`, `fqdn_normalize`, `ip_normalize`).
- [`adapters.py:BaseInventoryAdapter`] — Frozen base dataclass validating config in `__post_init__`.
- [`adapters.py:StandaloneNoCmdbAdapter`] — First-class `native_zenvora` adapter requiring zero CMDB config.
- [`adapters.py:ReadonlyDbAllowlistedAdapter`] — Resolves strictly allowlisted query templates via `resolve_query()`.
- [`adapters.py:CsvFileDropAdapter`] — Bounded CSV inventory drop adapter.
- [`adapters.py:CmdbGenericApiAdapter`] — Generic REST CMDB adapter requiring SSRF-validated `base_url` or `endpoint_url`.
- [`adapters.py:CmdbServiceNowAdapter`] — Optional ServiceNow CMDB adapter.
- [`adapters.py:build_inventory_adapter`] — Factory returning the concrete adapter class for `adapter_kind`.
- [`reconciler.py:MAX_APPLY_BATCH_SIZE`] (`500`).
- [`reconciler.py:ReconciliationPlan`] — Immutable snapshot of a reconciliation plan (`direction`, `status`, `dry_run`, `summary_stats`, `diff_items`, `max_tombstone_ratio`, `max_diff_items`, approval/apply timestamps, `applied_batch_count`, `truncated`, `metadata`).
- [`reconciler.py:build_reconciliation_plan`] — Generates a dry-run diff plan (`inbound_enrich`, `outbound_cmdb_sync`, `bidirectional_diff`).
- [`reconciler.py:approve_plan_transition`] — Strictly transitions a plan from `draft` to `approved`.
- [`reconciler.py:apply_reconciliation_plan`] — Applies an `approved` plan with bounded batch size and opt-in-only CMDB writeback check.
- [`reconciler.py:ReconciliationEngine`] — Facade exposing `plan()`, `approve()`, and `apply()`.

## Invariants

- [`adapters.py:validate_inventory_adapter_config`] — Enforces `read_only=True`, `arbitrary_sql_forbidden=True`, and rejects raw SQL keys (`sql`, `raw_sql`, `query`, `sql_query`, `custom_sql`, `statement`) at root and inside `allowlisted_queries`.
- [`adapters.py:_validate_secret_ref`] — Credentials must be pointer-only (`vault://...` or `env:ZENVORA_[A-Z0-9_]+`), never inline secrets, passwords, or traversal segments (`..`). Delegates to `app.secrets.validate_secret_ref` when importable.
- [`adapters.py:_validate_url_ssrf`] — Validates `base_url`, `endpoint_url`, and `url` via `app.ssrf.validate_webhook_url` (or fallback blocking embedded userinfo, non-HTTP(S) schemes, link-local/metadata/unspecified/multicast, and private/loopback IPs unless `allow_private_urls=True`).
- [`adapters.py:validate_inventory_adapter_config`] — `source_instance_id` must be a valid UUID when provided, and is required unless `mode == "standalone_no_cmdb"` or `adapter_kind == "csv_file_drop"`. `allowlisted_queries` is capped at 32 entries.
- [`templates.py:resolve_allowlisted_template`] — Rejects arbitrary SQL, whitespace, injection markers (`;`, `--`, `/*`, `*/`, `\x00`), unknown `template_ref`, unknown parameters, `limit > max_rows`, `max_rows > 50000`, and `timeout_seconds > 60`.
- [`reconciler.py:build_reconciliation_plan`] — Always produces `dry_run=True`; trips circuit breaker to `status="blocked_mass_delete"` when `tombstone_ratio > max_tombstone_ratio` (default `0.20`). Treats an empty external snapshot during `outbound_cmdb_sync` as tombstone candidates (`empty_external_snapshot_mass_delete_guard`). `max_diff_items` is capped to `1..10000`.
- [`reconciler.py:approve_plan_transition`] — Requires non-empty `approved_by`; rejects `blocked_mass_delete` and any status other than `draft`.
- [`reconciler.py:apply_reconciliation_plan`] — Requires `status == "approved"` and `1 <= max_batch_size <= 500`. For `outbound_cmdb_sync` and `bidirectional_diff`, requires `cmdb_writeback_enabled=True` (and `adapter_config.mode == "authoritative_sync"` or `adapter_config.cmdb_writeback_enabled is True` when `adapter_config` is supplied) and delegates to `connectors.manifests.registry.assert_capability_supported(..., "cmdb_writeback")`.

## Side Effects

- [`adapters.py:_load_inventory_adapter_schema`] — Reads `contracts/v1/inventory-adapter.v1.schema.json` once from disk (cached via `@lru_cache(maxsize=1)`).
- No network I/O or database writes are performed by these modules; adapters return prefetched/local/parsed rows, and `ReconciliationEngine` transitions immutable plan snapshots in memory.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```
