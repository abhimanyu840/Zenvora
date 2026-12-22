# ServiceNow CMDB Connector

## Overview

Read-only incremental ServiceNow Table API connector (`cmdb_ci` and `cmdb_rel_ci`) plus an opt-in `[HUMAN REVIEW]` CMDB CI creation write-back method, pure entity/relationship/webhook mappers, an in-process mock Table API server, and Postgres RLS sync/webhook persistence that merges CIs directly with agent-discovered hosts.

## Interface

`__init__.py` contains only a package docstring (no re-exports). Import directly from submodules:

- [`client.py:DEFAULT_CI_FIELDS`], [`client.py:DEFAULT_REL_FIELDS`] — Default Table API field projections.
- [`client.py:ServiceNowSSRFError`] — `ValueError` subclass raised when `instance_url` fails SSRF validation.
- [`client.py:ServiceNowClientError`] — `ClassifiedConnectorError` subclass (`source_type="servicenow"`).
- [`client.py:ServiceNowConfig`] — Pydantic config (`instance_url`, `bearer_token`, `username`, `password`, `client_id`, `client_secret`, `oauth_grant_type="client_credentials"`, `allow_private=False`, `timeout_seconds=15.0`, `max_retries=3`, `max_retry_sleep_seconds=10.0`, `page_limit=500`, `max_pages=100`).
- [`client.py:ServiceNowClient`] — Async context manager supporting bearer token, OAuth2 (`POST oauth_token.do` with one 401 refresh retry), or HTTP Basic auth:
  - `fetch_table_incremental(table, watermark=..., fields=..., limit=..., max_pages=...)`
  - `fetch_cis(watermark=..., limit=..., max_pages=...)` (`cmdb_ci`)
  - `fetch_relationships(watermark=..., limit=..., max_pages=...)` (`cmdb_rel_ci`)
  - `create_ci(payload, table="cmdb_ci_linux_server")` (`[HUMAN REVIEW]` write-back via `POST /api/now/table/{table}`)
- [`mapper.py:parse_servicenow_timestamp`] — Parses ISO-8601 or `%Y-%m-%d %H:%M:%S` strings to UTC `datetime`.
- [`mapper.py:map_cmdb_ci`] — Maps a `cmdb_ci` record into `CanonicalEntity` (`external_id="servicenow:{sys_id}"`, `entity_type="cmdb_ci"`).
- [`mapper.py:map_cmdb_rel_ci`] — Maps a `cmdb_rel_ci` record into `CanonicalRelationship` (normalizing `::`-delimited aliases such as `Runs on::Runs` -> `runs_on`).
- [`mapper.py:parse_servicenow_webhook`] — Normalizes single, `record`, or `records` webhook payloads plus `relationships`.
- [`mock_server.py:MockServiceNowServer`] — In-process `ThreadingHTTPServer` serving `/api/now/table/cmdb_ci` and `/api/now/table/cmdb_rel_ci` (`127.0.0.1:0`, overrides `address_string()`).
- [`sync.py:ServiceNowSyncResult`] — Frozen dataclass (`cis_fetched`, `hosts_matched`, `cis_created_or_updated`, `relationships_upserted`, `new_watermark`).
- [`sync.py:sync_servicenow_cmdb`] — Async incremental watermark sync to Postgres under RLS.
- [`sync.py:ingest_servicenow_webhook`] — Sync webhook payload persistence to Postgres under RLS.

## Invariants

- [`client.py:_validate_instance_url`] — Validates `instance_url` via `app.ssrf.validate_webhook_url` (or `api.app.ssrf.validate_webhook_url`) with DNS-resolving `_fallback_validate_url` blocking loopback, link-local, private, unspecified, multicast, and reserved IPs (including IPv4-mapped IPv6) unless `allow_private=True`.
- [`client.py:ServiceNowConfig`] — Secret fields (`bearer_token`, `password`, `client_secret`) set `repr=False`.
- [`client.py:ServiceNowClient.create_ci`] — Marked `[HUMAN REVIEW]`; validates `table` against `^[a-z0-9_]{1,64}$` before issuing `POST /api/now/table/{table}`.
- [`client.py:ServiceNowClient._request_with_retry`] — Retries strictly on `RETRYABLE_ERROR_CLASSES` (`rate_limited`, `transient`), honoring `Retry-After` on 429 capped at `max_retry_sleep_seconds`, and performs at most one OAuth2 token refresh on HTTP 401. Note: missing `access_token` in `_fetch_oauth_token` raises `ServiceNowClientError` with `error_class="auth"` (outside the 5-class `ConnectorErrorClass` literal in `connectors/manifests/errors.py`).
- [`client.py:ServiceNowClient.fetch_table_incremental`] — Caps `page_size` to `<= 1000` and pages to `max_pages` (`1..1000`); orders deterministically by `sys_updated_on^ORDERBYsys_id`.
- [`sync.py:_build_host_lookup`] / [`sync.py:_match_host_id`] — Matches incoming CIs directly against existing `entity_type='host'` rows in priority order: FQDN, short hostname, then IP (bypasses `EntityResolutionService`).
- [`sync.py:sync_servicenow_cmdb`] / [`sync.py:ingest_servicenow_webhook`] — Sets `SELECT set_config('app.tenant_id', %s, true)` before reads/writes; skips self-referencing edges and unresolved relationship endpoints.

## Side Effects

- [`client.py:ServiceNowClient`] — Outbound HTTP `GET` requests (and `POST` for `oauth_token.do` or opt-in `create_ci`), plus DNS lookups in SSRF fallback when `allow_private=False`.
- [`sync.py:sync_servicenow_cmdb`] — Reads/upserts Postgres tables `connector_watermarks` (`connector_kind='servicenow'`), `entities`, and `entity_relationships` (`source='servicenow'`), then commits.
- [`sync.py:ingest_servicenow_webhook`] — Upserts `entities` and `entity_relationships` (`source='servicenow'`), then commits (does not touch `connector_watermarks`).
- [`mock_server.py:MockServiceNowServer`] — Binds a local TCP port and runs a daemon HTTP thread.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests/test_servicenow.py -q
```

Full connectors test suite:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```
