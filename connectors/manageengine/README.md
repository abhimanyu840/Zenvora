# ManageEngine OpManager & ServiceDesk Plus Connectors

## Overview

Contains two read-only ManageEngine REST connectors:
1. **OpManager** (`client.py`, `mapper.py`, `mock_server.py`, `sync.py`) — polls devices, interfaces, and alarms using `apikey` header auth.
2. **ServiceDesk Plus v3** (`sdp_client.py`, `sdp_mapper.py`, `sdp_mock.py`, `sdp_sync.py`) — polls assets, CMDB CIs, and requests using `input_data` pagination and `authtoken` or `Zoho-oautoken` auth.

## Interface

Re-exported from `__init__.py` (`__all__`, OpManager only):

- [`client.py:OpManagerSSRFError`], [`client.py:OpManagerClientError`], [`client.py:OpManagerConfig`], [`client.py:OpManagerClient`] — `OpManagerClient` exposes `fetch_devices()` (`/api/json/device/listDevices`), `fetch_interfaces()` (`/api/json/device/listInterfaces`), and `fetch_alarms()` (`/api/json/alarm/listAlarms`).
- [`mapper.py:map_opmanager_device`], [`mapper.py:map_opmanager_interface`], [`mapper.py:map_opmanager_alarm`] — Pure mappers to `CanonicalEntity`, `CanonicalRelationship`, and `CanonicalAlert` (`source_system="manageengine"`).
- [`mock_server.py:MockOpManagerServer`] — In-process `ThreadingHTTPServer` serving OpManager REST endpoints (`127.0.0.1:0`, overrides `address_string()`).
- [`sync.py:OpManagerSyncResult`], [`sync.py:sync_manageengine`] — Async Postgres RLS sync runner.

Direct imports for ServiceDesk Plus v3 (not re-exported in `__init__.py`):

- [`sdp_client.py:ServiceDeskPlusSSRFError`], [`sdp_client.py:ServiceDeskPlusClientError`], [`sdp_client.py:ServiceDeskPlusConfig`] (`auth_mode: "onprem_authtoken" | "cloud_oauth"`, `page_size=100`, `max_pages=100`), [`sdp_client.py:ServiceDeskPlusClient`] — Exposes `fetch_assets()` (`/api/v3/assets`), `fetch_cis()` (`/api/v3/cmdb/ci`), and `fetch_requests()` (`/api/v3/requests`).
- [`sdp_mapper.py:map_sdp_asset_to_entity`], [`sdp_mapper.py:map_sdp_ci_to_entity`], [`sdp_mapper.py:map_sdp_request_to_alert`] — Pure mappers (`source_system="manageengine_sdp"`).
- [`sdp_mock.py:MockServiceDeskPlusServer`] — In-process `ThreadingHTTPServer` serving SDP v3 endpoints with `response_status`/`list_info` envelopes (`127.0.0.1:0`, overrides `address_string()`).
- [`sdp_sync.py:SdpSyncResult`], [`sdp_sync.py:sync_sdp_once`] — Async Postgres RLS sync runner.

## Invariants

- [`client.py:_validate_base_url`] / [`sdp_client.py:_validate_base_url`] — Validates `base_url` via `app.ssrf.validate_webhook_url` (or `api.app.ssrf.validate_webhook_url`) with DNS-resolving `_fallback_validate_url` blocking loopback, link-local, private, unspecified, multicast, and reserved IPs (including IPv4-mapped IPv6) unless `allow_private=True`.
- [`client.py:OpManagerConfig`] / [`sdp_client.py:ServiceDeskPlusConfig`] — Secret fields (`api_key`, `auth_token`) set `repr=False`.
- [`client.py:OpManagerClient._get_with_retry`] / [`sdp_client.py:ServiceDeskPlusClient._get_with_retry`] — Classifies HTTP errors via `connectors.manifests.errors.classify_http_status` and retries only `RETRYABLE_ERROR_CLASSES` (`rate_limited`, `transient`), honoring `Retry-After` on HTTP 429 capped at `max_retry_sleep_seconds`.
- [`sdp_client.py:ServiceDeskPlusClient._paginate`] — Checks SDP envelope `response_status.status_code == 2000`; any other code raises `ServiceDeskPlusClientError` with `error_class="permanent"` (note: `"permanent"` is outside the 5-class `ConnectorErrorClass` literal in `connectors/manifests/errors.py`).
- [`client.py:OpManagerClient._paginate`] / [`sdp_client.py:ServiceDeskPlusClient._paginate`] — Caps pagination at `config.max_pages` (`1..1000`).
- [`mapper.py:map_opmanager_interface`] — Emits a `connects_to` edge (`confidence=0.95`) when `connectedDeviceName` differs from `deviceName`, otherwise a `belongs_to` edge (`confidence=1.0`) to the owning device.
- [`sync.py:sync_manageengine`] / [`sdp_sync.py:sync_sdp_once`] — Enforces tenant RLS via `SELECT set_config('app.tenant_id', %s, true)` before writes; `sync_manageengine` skips self-loops and unresolved relationship endpoints.

## Side Effects

- [`client.py:OpManagerClient`] / [`sdp_client.py:ServiceDeskPlusClient`] — Outbound read-only HTTP `GET` requests and DNS lookups (in SSRF fallback when `allow_private=False`).
- [`sync.py:sync_manageengine`] — Writes Postgres RLS tables via `EntityResolutionService`, upserts `entity_relationships` (`source='manageengine'`) and `connector_watermarks` (`connector_kind='manageengine'`), and commits. Mapped alarms are counted in `alerts_mapped` and **not** inserted into Postgres.
- [`sdp_sync.py:sync_sdp_once`] — Writes Postgres RLS tables via `EntityResolutionService`, upserts `connector_watermarks` (`connector_kind='manageengine_sdp'`), and commits. Mapped requests are counted in `alerts_mapped` and **not** inserted into Postgres.
- [`mock_server.py:MockOpManagerServer`] / [`sdp_mock.py:MockServiceDeskPlusServer`] — Bind local TCP ports and run daemon HTTP threads.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests/test_manageengine.py -q
```

Full connectors test suite:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```
