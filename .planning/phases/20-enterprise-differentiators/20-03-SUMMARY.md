---
phase: 20-enterprise-differentiators
plan: "03"
status: pending_human_review
requirements:
  - DIFF-01
  - DIFF-02
  - DIFF-06
files_modified:
  - api/app/cmdb_accuracy.py
  - api/app/routers/topology.py
  - api/app/routers/incidents.py
  - api/tests/test_cmdb_accuracy.py
  - api/tests/test_incidents_u9.py
---

# Phase 20 Plan 03: CMDB Accuracy, ServiceNow Change Sync, Correlated Changes & Ticket Approval Hardening Summary

> **[HUMAN REVIEW] GATE:** Plan remains `pending_human_review` (per `AGENTS.md`). Outbound Jira/ServiceNow dispatch, `secret_ref` resolution, SSRF validation, and approval-gated ticket state transitions were implemented and verified with unit/TestClient tests; human security review is deferred.

## Files Created / Modified

- **Created [`api/app/cmdb_accuracy.py`](file:///home/abhimanyu-kumar/code_playground/Zenvora/api/app/cmdb_accuracy.py):**
  - `compute_cmdb_accuracy(matched_count, monitored_missing_from_cmdb, cmdb_unmonitored, *, stale_after_days=7, now=None)` computes `matched_count`, `missing_from_cmdb_count`, `unmonitored_in_cmdb_count`, `stale_count` (UTC-aware comparison against `last_seen_at`), `attribute_mismatch_count: None`, `attribute_mismatch_evaluated: False`, `total_evaluated`, and `accuracy_pct` (`None` when `total_evaluated == 0`). Accepts both `CmdbDiffEntity` models and dicts.
  - `build_cmdb_accuracy_csv_bytes(...)` and `build_cmdb_accuracy_pdf_bytes(...)` reuse `app.pdf_writer.build_csv_bytes` and `app.pdf_writer.build_offline_pdf` (`PdfTableSection`) with no duplicated CSV formula-escaping logic.
- **Modified [`api/app/routers/topology.py`](file:///home/abhimanyu-kumar/code_playground/Zenvora/api/app/routers/topology.py):**
  - Added `GET /topology/cmdb-accuracy` (`topology:read`).
  - Added `GET /topology/cmdb-accuracy/export` (`topology:read`, `format: Literal["csv", "pdf", "json"] = "csv"`).
  - Added `ServiceNowChangeSyncRequest` with `ConfigDict(extra="forbid")` rejecting caller-supplied `allow_private`, `password`, or `bearer_token`.
  - Added `POST /connectors/servicenow/sync-changes` (`connectors:sync`), reading `allow_private` exclusively from admin-configured `connector_configs` (`kind = 'servicenow' AND enabled = true`), validating `secret_ref` via `app.secrets.validate_secret_ref()` (`422` invalid / `503` unset or Vault unavailable), validating URL via `app.ssrf.validate_webhook_url`, and calling `connectors.servicenow.sync.sync_servicenow_changes(...)`.
- **Modified [`api/app/routers/incidents.py`](file:///home/abhimanyu-kumar/code_playground/Zenvora/api/app/routers/incidents.py):**
  - Added `get_jira_connector_config`, `list_changes`, and `claim_ticket_for_dispatch` to `ProblemDetailStore` and `PostgresProblemDetailStore`.
  - Enriched `get_problem_detail` (`GET /incidents/{incident_id}`) with `correlated_changes` using `store.list_changes(auth.tenant_id)` and `correlate_incidents_with_changes([incident_obj], changes)`, serialized via `corr.model_dump()`.
  - Changed `TicketCreateRequest.requires_approval` default from `False` to `True`.
  - Hardened `approve_incident_ticket` to return `409` if ticket status is not `pending_approval` and to atomically call `claim_ticket_for_dispatch` (`UPDATE incident_tickets SET status = 'dispatching', idempotency_key = %s ... WHERE tenant_id = %s AND id = %s AND incident_id = %s AND status = 'pending_approval'`) **before** invoking `_dispatch_ticket_to_channel`.
  - Wired `_dispatch_ticket_to_channel` for `provider == "jira"` to look up `connector_configs WHERE kind = 'jira' AND enabled = true`, validate URL via `validate_webhook_url`, validate/resolve `secret_ref` via `validate_secret_ref`, and invoke `connectors.jira.JiraClient.create_issue()`.
  - Removed synthetic fallback key fabrication (`JIRA-XXXXXXXX` / `SN-XXXXXXXX`); unconfigured providers now raise HTTP `422` with `detail="no_itsm_connector_configured"`.
- **Created [`api/tests/test_cmdb_accuracy.py`](file:///home/abhimanyu-kumar/code_playground/Zenvora/api/tests/test_cmdb_accuracy.py):**
  - Covers empty/mixed/stale CMDB accuracy scoring, `attribute_mismatch_count is None`, CSV formula-injection neutralization and `%PDF-1.4` export via `pdf_writer.py`, topology endpoint responses, `sync-changes` rejection of bad `secret_ref` / caller `allow_private` / raw credentials, `correlated_changes` on `GET /incidents/{incident_id}`, default `requires_approval=True`, `422` when unconfigured, mocked `JiraClient.create_issue()`, and `409` replay rejection.
- **Modified [`api/tests/test_incidents_u9.py`](file:///home/abhimanyu-kumar/code_playground/Zenvora/api/tests/test_incidents_u9.py):**
  - Implemented `get_jira_connector_config`, `list_changes`, and `claim_ticket_for_dispatch` on `InMemoryProblemDetailStore`.
  - Updated `test_ticket_approval_gate_diff_02` to assert `422 no_itsm_connector_configured` when unconfigured, `200` on mocked channel dispatch, `409` on replay approval, and `422` on SSRF private URL.

## Verification Output

Command:
```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_cmdb_accuracy.py api/tests/test_topology.py api/tests/test_incidents_u9.py -q && api/.venv/bin/ruff check api/app/cmdb_accuracy.py api/app/routers/topology.py api/app/routers/incidents.py api/tests/test_cmdb_accuracy.py api/tests/test_incidents_u9.py
```

Result:
```text
............................                                             [100%]
28 passed, 10 warnings in 3.25s
All checks passed!
```

## Notes / Known Gaps

1. **Migration needed for live Postgres `claim_ticket_for_dispatch`:** `storage/postgres/migrations/00012_problems_u9.sql` currently defines `incident_tickets.status CHECK (status IN ('pending_approval', 'created', 'rejected', 'failed'))` and does not include an `idempotency_key` column or `'dispatching'` status value. Existing migrations `00001..00029*.sql` were not modified per constraints. A new forward migration adding `idempotency_key TEXT` and extending the `status` check constraint to include `'dispatching'` is required before executing `claim_ticket_for_dispatch` against a live PostgreSQL database.
2. **Vault `secret_ref` resolution:** Both `topology.py:_validate_and_resolve_secret_ref` and `incidents.py:_resolve_jira_secret` validate `vault://` and `env:ZENVORA_*` via `app.secrets.validate_secret_ref()`, resolve `env:ZENVORA_*` from `os.environ`, and fail closed with HTTP `503` for `vault://` refs when no Vault client is wired in this runtime.
3. **Human security review:** Deferred (`[HUMAN REVIEW]` gates preserved in source and summary).
