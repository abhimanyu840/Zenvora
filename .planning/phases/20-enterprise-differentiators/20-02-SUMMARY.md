---
phase: 20-enterprise-differentiators
plan: "02"
subsystem: connectors
tags: [servicenow, change-events, jira, ssrf, conn-18, diff-01, diff-02]
status: pending-human-review
requires: []
provides:
  - ServiceNow change_request incremental fetcher (DEFAULT_CHANGE_FIELDS, fetch_changes)
  - Strict change_request -> change_events mapper (map_change_request_to_change_event)
  - Idempotent ServiceNow change sync with isolated servicenow_changes watermark
  - Fail-closed SSRF-pinned Jira Cloud/DC outbound client (JiraConfig, JiraClient, JiraClientError)
  - Offline mocked-transport unit tests for ServiceNow changes & Jira client
affects:
  - connectors/servicenow/client.py
  - connectors/servicenow/mapper.py
  - connectors/servicenow/sync.py
  - connectors/jira/__init__.py
  - connectors/jira/client.py
  - connectors/tests/test_phase20_connectors.py
key-files:
  created:
    - connectors/jira/__init__.py
    - connectors/jira/client.py
    - connectors/tests/test_phase20_connectors.py
  modified:
    - connectors/servicenow/client.py
    - connectors/servicenow/mapper.py
    - connectors/servicenow/sync.py
decisions:
  - "No inline SSRF fallback in JiraClient: fails closed with JiraClientError if app.ssrf cannot be imported."
  - "When Retry-After >= remaining total_deadline_seconds, JiraClient fails fast with JiraClientError instead of sleeping until deadline expiry and failing afterward."
  - "Truncated ServiceNow change fetches (len(rows) >= page_size * page_cap) do not advance connector_watermarks."
---

# Phase 20 Plan 02: ServiceNow Changes & Jira Cloud/DC Connector Summary

Implemented `CONN-18` covering ServiceNow `change_request` incremental ingestion (`DIFF-01`) and a fail-closed SSRF-pinned Jira Cloud/Data Center outbound client (`DIFF-02`), along with offline mocked-transport unit tests.

> **[HUMAN REVIEW] GATE:** `autonomous: false` — outbound HTTP connectors with auth headers and SSRF pinning (`connectors/jira/client.py`) require human security review before merge. No `[HUMAN REVIEW]` sign-off checkboxes were checked or approved.

## Files Created / Modified

### Modified
- `connectors/servicenow/client.py`
  - Added `DEFAULT_CHANGE_FIELDS` (`sys_id`, `number`, `short_description`, `type`, `category`, `state`, `start_date`, `end_date`, `sys_updated_on`, `assigned_to`, `cmdb_ci`, `environment`).
  - Added `ServiceNowClient.fetch_changes()` delegating to `fetch_table_incremental("change_request", ...)`.
- `connectors/servicenow/mapper.py`
  - Added `_parse_strict_servicenow_timestamp()` (does not call `parse_servicenow_timestamp()`).
  - Added `_map_change_event_type()` mapping into `{"deploy", "config", "schema", "rollback", "maintenance", "other"}` (matching `storage/postgres/migrations/00016_u14_service_health_slos.sql:57-58`).
  - Added `map_change_request_to_change_event(row) -> dict[str, Any] | None`, returning `None` when `sys_id` is empty or neither `start_date` nor `sys_updated_on` parses strictly, preserving `sys_id`, `number`, `state`, and `cmdb_ci` in `metadata` with `source="servicenow"`.
- `connectors/servicenow/sync.py`
  - Added frozen dataclass `ServiceNowChangeSyncResult(fetched, inserted, updated, skipped, new_watermark, truncated)`.
  - Added `sync_servicenow_changes()` executing `SELECT set_config('app.tenant_id', %s, true)`, isolating watermarks under `connector_kind = 'servicenow_changes'`, using `ON CONFLICT (tenant_id, source, (metadata->>'sys_id')) WHERE source = 'servicenow' AND metadata ? 'sys_id' DO UPDATE ...`, and preserving the watermark when `truncated=True`.

### Created
- `connectors/jira/client.py` (`# [HUMAN REVIEW]` header)
  - `JiraConfig` (Pydantic `BaseModel`, `api_token` and `bearer_token` marked `repr=False`).
  - `JiraClientError` scrubbing known secrets, `Authorization` headers, and URL userinfo.
  - Fail-closed SSRF guard delegating exclusively to `app.ssrf.validate_webhook_url` and `app.ssrf.resolve_and_pin_url`; raises `JiraClientError` if `app.ssrf` is unavailable.
  - Cloud (`/rest/api/3/issue`, Basic auth, ADF description) and Data Center (`/rest/api/2/issue`, Bearer auth, plain text description).
  - `Retry-After` capped by `total_deadline_seconds`; fails fast when `Retry-After >= remaining`.
  - Never blindly retries `POST` (`create_issue`) on `httpx.TimeoutException`, `httpx.TransportError`, `502`, or `504`.
  - `create_issue(summary, description, *, labels=None, external_ref=None) -> dict[str, Any]` and `get_issue_status(issue_key) -> dict[str, Any]` (validating `issue_key` against `^[A-Z][A-Z0-9_]*-[0-9]+$`). Automated inbound status sync and `transition_issue` are deferred out of Phase 20.
- `connectors/jira/__init__.py`
  - Exports `JiraClient`, `JiraClientError`, `JiraConfig`.
- `connectors/tests/test_phase20_connectors.py`
  - Offline unit tests using `httpx.MockTransport` and monkeypatched `app.ssrf.socket.getaddrinfo`.

## Verification Output

Command:
```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest connectors/tests/test_phase20_connectors.py connectors/tests/test_servicenow.py -q && api/.venv/bin/ruff check connectors/servicenow connectors/jira connectors/tests/test_phase20_connectors.py
```

Output:
```text
...........................................                              [100%]
43 passed in 1.27s
All checks passed!
```

## Notes & Deferred Items

- **No existing migrations modified:** `storage/postgres/migrations/00001..00029*.sql` were untouched per instructions.
- **Database index follow-up (unverified against live Postgres):** `00016_u14_service_health_slos.sql` defines `change_events` and `idx_change_events_tenant_occurred` but does **not** yet declare a partial unique index on `(tenant_id, source, (metadata->>'sys_id')) WHERE source = 'servicenow' AND metadata ? 'sys_id'`. Running `sync_servicenow_changes()` against a live Postgres database will require a new migration (e.g., `00030+`) adding that unique index.
- **No git commit/push performed** per caller instructions.
- **Human security review pending** for `connectors/jira/client.py` (auth headers, fail-closed SSRF pinning, and secret scrubbing).
