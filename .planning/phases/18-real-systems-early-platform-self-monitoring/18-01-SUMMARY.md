---
phase: 18-real-systems-early-platform-self-monitoring
plan: 01
subsystem: connectors
tags: [servicenow, dynatrace, manageengine, servicedesk-plus, ssrf, oauth2, pagination, replay]
requires:
  - phase: 16
    provides: Baseline vendor connectors and mock servers
provides:
  - Hardened ServiceNow PDI client (HTML 200/503 guard, ^ORDERBYsys_id, sysparm_exclude_reference_link, OAuth2)
  - Hardened Dynatrace client (from=now-72h, X-RateLimit-Reset, Managed /e/<env-id> base path, page_size<=4000)
  - Hardened OpManager client (deviceList/totalCount pagination)
  - Complete ManageEngine ServiceDesk Plus v3 connector (sdp_client, sdp_mapper, sdp_sync, sdp_mock)
  - Dual-mode replay/live-capture CLI (scripts/replay_vendor_connectors.py) and docs/connectors/real-systems-deltas.md
affects: [phase-18-02, phase-19, connectors]
tech-stack:
  added: []
  patterns:
    - Relative httpx paths with trailing-slash base_url to preserve Dynatrace Managed /e/<env-id> prefixes
    - input_data list_info pagination and response_status==2000 checks for ServiceDesk Plus v3
    - Windows-safe ThreadingHTTPServer overriding address_string() in sdp_mock.py
key-files:
  created:
    - connectors/manageengine/sdp_client.py
    - connectors/manageengine/sdp_mapper.py
    - connectors/manageengine/sdp_sync.py
    - connectors/manageengine/sdp_mock.py
    - scripts/replay_vendor_connectors.py
    - docs/connectors/real-systems-deltas.md
  modified:
    - connectors/servicenow/client.py
    - connectors/servicenow/mapper.py
    - connectors/dynatrace/client.py
    - connectors/manageengine/client.py
    - connectors/tests/test_servicenow.py
    - connectors/tests/test_dynatrace.py
    - connectors/tests/test_manageengine.py
decisions:
  - Mapped ServiceDesk Plus "high" request priority to CanonicalAlert severity "critical" to satisfy AlertSeverity literal ("info" | "warning" | "critical").
  - Preserved Dynatrace Managed /e/<env-id> base path prefixes by appending "/" to httpx.AsyncClient base_url and calling relative "api/v2/..." paths.
  - Left git commits untouched per workspace instructions (existing uncommitted changes in working tree).
metrics:
  tasks: 3
  completed: "2026-12-20"
status: complete
---

# Phase 18 Plan 01: Real-Systems Vendor Connector Hardening & ServiceDesk Plus v3 Summary

**Hardened ServiceNow PDI, Dynatrace trial/Managed, and ManageEngine OpManager clients for real-API quirks, implemented the ManageEngine ServiceDesk Plus v3 connector end-to-end, and added a dual-mode mock/live replay CLI.**

## Accomplishments

- **ManageEngine ServiceDesk Plus v3 (`CONN-12`)**: Implemented `ServiceDeskPlusClient` (`connectors/manageengine/sdp_client.py`) with `Field(repr=False)` secret redaction, SSRF validation via `api.app.ssrf.validate_webhook_url` (+ private-IP fallback), `authtoken` / `Zoho-oautoken` auth modes, and `input_data` `list_info` pagination; `sdp_mapper.py` for `/api/v3/assets`, `/api/v3/cmdb/ci`, and `/api/v3/requests`; `sdp_sync.py` with Postgres `app.tenant_id` RLS + `connector_watermarks`; and `sdp_mock.py` (`MockServiceDeskPlusServer`) with Windows reverse-DNS avoidance.
- **ServiceNow PDI Hardening (`CONN-10`)**: Guarded `response.json()` against non-JSON HTML 200/503 responses (`ServiceNowClientError(..., error_class="transient")`), appended `^ORDERBYsys_id` and `sysparm_exclude_reference_link=true` in `fetch_table_incremental`, added optional OAuth2 `/oauth_token.do` token acquisition and 401 refresh, and ensured `_extract_ref_value` handles numeric/dict reference fields cleanly.
- **Dynatrace Trial & Managed Hardening (`CONN-11`)**: Raised `DynatraceConfig.page_size` upper bound to `4000`, parsed `X-RateLimit-Reset` (epoch microseconds and seconds) when `Retry-After` is absent, defaulted `fetch_entities` `from` to `"now-72h"`, and preserved Managed `/e/<env-id>` base paths.
- **OpManager v3 Hardening (`CONN-12`)**: Extended `OpManagerClient._paginate` to accept `deviceList` and `totalCount` keys.
- **Replay Runner & Deltas Doc**: Created `scripts/replay_vendor_connectors.py` (`--mode mock` labeled `SIMULATED`, `--mode live` gracefully returning `SKIPPED_NO_CREDENTIALS` when env vars are absent) and `docs/connectors/real-systems-deltas.md`.

## Verification Results

- `api\.venv\Scripts\python.exe -m pytest connectors/tests -q`: **39 passed in 4.32s** (32 baseline + 7 new tests across `test_servicenow.py`, `test_dynatrace.py`, `test_manageengine.py`).
- `api\.venv\Scripts\python.exe scripts\replay_vendor_connectors.py --mode mock`: **exit 0** (`evidence_status: "SIMULATED"`, `servicenow`: 3 CIs/3 entities/2 rels, `dynatrace`: 3 entities/3 rels/1 alert, `manageengine_opmanager`: 2 devices/1 iface/1 alarm, `manageengine_sdp`: 2 assets/1 CI/1 alert).
- `api\.venv\Scripts\python.exe scripts\replay_vendor_connectors.py --mode live`: **exit 0** (`evidence_status: "SKIPPED_NO_CREDENTIALS"`, all 4 vendors skipped cleanly without credential leakage).
- `api\.venv\Scripts\python.exe -m ruff check connectors scripts\replay_vendor_connectors.py`: **All checks passed!** (exit 0).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] ServiceDesk Plus `high` priority mapped to `critical` instead of invalid `high` literal**
- **Found during:** Task 1 tracer verification (`test_sdp_sync_with_mock_server_and_pagination`)
- **Issue:** `CanonicalAlert.severity` (`AlertSeverity`) only permits `"info" | "warning" | "critical"`, causing Pydantic `ValidationError` on `"high"`.
- **Fix:** Updated `_REQUEST_PRIORITY_MAP["high"]` in `connectors/manageengine/sdp_mapper.py` to `"critical"`.

## Self-Check: PASSED

- All 6 created files and 7 modified files exist on disk and pass `pytest` + `ruff check`.
- Live vendor sandbox testing (`REAL_SYSTEM_TESTED`) remains pending operator credentials; all local verifications are `SIMULATED`.
