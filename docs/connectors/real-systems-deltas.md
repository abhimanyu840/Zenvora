# Real-Systems Vendor Connector Deltas (`CONN-10`, `CONN-11`, `CONN-12`)

This document tracks API behavior deltas between simplified local mocks and real vendor systems for ServiceNow, Dynatrace, and ManageEngine (OpManager + ServiceDesk Plus v3), along with current verification status.

## Evidence Status

| Connector | Requirement | Local Mock Replay (`--mode mock`) | Live Sandbox (`--mode live`) |
|---|---|---|---|
| ServiceNow CMDB (`connectors/servicenow/`) | `CONN-10` | `SIMULATED` (verified via `MockServiceNowServer` + `httpx.MockTransport`) | `REAL_SYSTEM_TESTED`: Pending operator PDI credentials (`SERVICENOW_URL`, `SERVICENOW_USER`/`SERVICENOW_PASSWORD` or `SERVICENOW_TOKEN`) |
| Dynatrace Environment v2 (`connectors/dynatrace/`) | `CONN-11` | `SIMULATED` (verified via `MockDynatraceServer` + `httpx.MockTransport`) | `REAL_SYSTEM_TESTED`: Pending operator SaaS/Managed credentials (`DYNATRACE_URL`, `DYNATRACE_API_TOKEN`) |
| ManageEngine OpManager (`connectors/manageengine/client.py`) | `CONN-12` | `SIMULATED` (verified via `MockOpManagerServer` + `httpx.MockTransport`) | `REAL_SYSTEM_TESTED`: Pending operator OpManager credentials (`OPMANAGER_URL`, `OPMANAGER_API_KEY`) |
| ManageEngine ServiceDesk Plus v3 (`connectors/manageengine/sdp_client.py`) | `CONN-12` | `SIMULATED` (verified via `MockServiceDeskPlusServer` + `httpx.MockTransport`) | `REAL_SYSTEM_TESTED`: Pending operator SDP credentials (`SDP_URL`, `SDP_AUTH_TOKEN`) |

---

## `CONN-10`: ServiceNow PDI Deltas

1. **PDI Hibernation HTML Responses (`200` / `503`)**
   - **Real system:** Personal Developer Instances (PDIs) hibernate after inactivity and return an HTML wake-up/hibernation splash page with HTTP `503` or `200` instead of JSON.
   - **Hardening (`connectors/servicenow/client.py`):** `response.json()` is guarded against `ValueError` and raises `ServiceNowClientError(..., error_class="transient", status_code=response.status_code)`. HTTP `503` HTML responses are retried via the existing retry loop.
2. **Deterministic Tie-Breaking & Reference Link Bloat**
   - **Real system:** `sys_updated_on` has 1-second granularity; offset pagination with `^ORDERBYsys_updated_on` alone can skip or duplicate rows modified in the same second. Default Table API responses also embed `{"link": ..., "value": ...}` reference objects.
   - **Hardening (`connectors/servicenow/client.py`):** `fetch_table_incremental` appends `^ORDERBYsys_id` to `sysparm_query` and sends `sysparm_exclude_reference_link=true`.
   - **Hardening (`connectors/servicenow/mapper.py`):** `_extract_ref_value` handles both plain string `sys_id`s and `{"link", "value", "display_value"}` / numeric dicts.
3. **OAuth2 Token Acquisition**
   - **Real system:** Production/PDI integrations often use OAuth2 (`oauth_token.do`) rather than static Basic Auth.
   - **Hardening (`connectors/servicenow/client.py`):** Added optional `client_id`, `client_secret` (`repr=False`), and `oauth_grant_type` posting to `oauth_token.do`, with automatic single-retry token refresh on HTTP `401`.

---

## `CONN-11`: Dynatrace Trial & Managed Deltas

1. **Default `from` Window (`now-2h` vs `now-72h`)**
   - **Real system:** `/api/v2/entities` defaults `from` to `now-2h` when omitted, dropping idle hosts that have not reported entity updates in the last 2 hours.
   - **Hardening (`connectors/dynatrace/client.py`):** `fetch_entities` defaults `from` to `"now-72h"` when `from_time` is omitted.
2. **Managed `/e/<env-id>` Base Path Preservation**
   - **Real system:** Dynatrace Managed URLs include an environment path prefix (`https://dt.example.com/e/<env-id>`). Passing a leading `/` path to `httpx.AsyncClient.get("/api/v2/...")` strips `/e/<env-id>`.
   - **Hardening (`connectors/dynatrace/client.py`):** `httpx.AsyncClient` is initialized with `base_url=f"{self._base_url}/"` and endpoints use relative paths (`"api/v2/entities"`, `"api/v2/metrics/query"`, `"api/v2/problems"`).
3. **`X-RateLimit-Reset` Header & `pageSize` Cap**
   - **Real system:** Dynatrace 429 responses may return `X-RateLimit-Reset` (epoch microseconds or epoch seconds) without `Retry-After`, and `/api/v2/entities` supports `pageSize` up to `4000`.
   - **Hardening (`connectors/dynatrace/client.py`):** `DynatraceConfig.page_size` upper bound raised to `4000`; `_compute_retry_delay` parses `X-RateLimit-Reset` (auto-detecting microseconds `> 1e12` vs seconds) when `Retry-After` is absent.

---

## `CONN-12`: ManageEngine OpManager & ServiceDesk Plus v3 Deltas

1. **OpManager v3 `deviceList` / `totalCount` Keys**
   - **Real system:** Newer OpManager v3 endpoints return `deviceList` and `totalCount` instead of `rows` and `total`.
   - **Hardening (`connectors/manageengine/client.py`):** `OpManagerClient._paginate` accepts `rows`, `deviceList`, `alarms`, and `interfaces`, and reads `total` or `totalCount`.
2. **ServiceDesk Plus v3 (`manageengine_sdp`)**
   - **Real system:** ServiceDesk Plus v3 uses `/api/v3/assets`, `/api/v3/cmdb/ci`, and `/api/v3/requests` with `input_data={"list_info": {"row_count": N, "start_index": M, "get_total_count": true}}`, `response_status[0].status_code == 2000`, `list_info.has_more_rows`, and either `authtoken` header (on-prem) or `Authorization: Zoho-oautoken <token>` (cloud).
   - **Implementation:** Added `connectors/manageengine/sdp_client.py`, `sdp_mapper.py`, `sdp_sync.py`, and `sdp_mock.py` (Windows-safe `ThreadingHTTPServer` overriding `address_string()`).

---

## Running Replay & Live Capture

```powershell
# Offline mock replay (all 4 connectors, SIMULATED evidence)
api\.venv\Scripts\python.exe scripts\replay_vendor_connectors.py --mode mock

# Live sandbox capture (skips unconfigured vendors cleanly without leaking secrets)
api\.venv\Scripts\python.exe scripts\replay_vendor_connectors.py --mode live --capture-dir ai-workspace\captures
```
