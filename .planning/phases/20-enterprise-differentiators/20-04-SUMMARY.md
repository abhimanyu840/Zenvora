---
phase: 20-enterprise-differentiators
plan: "04"
subsystem: api
tags: [remediation, dry-run, four-eyes, rbac, rls, audit, diff-05]
status: awaiting_human_review
requires:
  - 20-01
provides:
  - api/app/routers/remediation.py
  - api/tests/test_remediation.py
key-files:
  created:
    - api/app/routers/remediation.py
    - api/tests/test_remediation.py
  modified: []
decisions:
  - All remediation runbooks and approval requests operate strictly in dry_run_only mode with live_execution_enabled: False.
  - Approval requires remediation:approve (admin-only), fails closed (403) when auth.actor_id is None, enforces str(auth.actor_id) == str(existing["requested_by"]) when requires_two_person is True, transitions atomically with WHERE status = 'pending_approval' (409 on replay), and calls await audit.log(...) unconditionally.
  - Did not modify api/app/main.py or any migration files because 20-04-PLAN.md scopes files_modified to api/app/routers/remediation.py and api/tests/test_remediation.py.
---

# Phase 20 Plan 04: Dry-Run Remediation Catalog & Four-Eyes Workflow Summary

Implemented `DIFF-05` as a tenant-scoped `dry_run_only` remediation runbook catalog and four-eyes approval workflow in `api/app/routers/remediation.py` with unit, RBAC, four-eyes, replay, and AST banned-import tests in `api/tests/test_remediation.py`.

## Files Created / Modified

- `api/app/routers/remediation.py` (created, `[HUMAN REVIEW]` header)
  - Prefix `/api/v1/remediation`, tag `remediation`.
  - `RemediationStore` protocol, `PostgresRemediationStore` (uses `SELECT set_config('app.tenant_id', %s, true)` per transaction matching migration `00030_phase20_remediation_finops.sql`), and `get_remediation_store` dependency.
  - Pydantic v2 models (`extra="forbid"`): `RunbookCreateRequest` (`action_type: Literal["dry_run_only"]`, `parameters_schema <= 16 KiB`), `RemediationRequestCreate` (`parameters <= 32` keys and `<= 16 KiB` serialized), `RemediationDecisionRequest`.
  - Deterministic `build_dry_run_preview(runbook, target_entity, parameters)` returning `execution_mode: "dry_run_only"`, `live_execution_enabled: False`, and deterministic `planned_steps`.
  - Routes:
    - `GET /runbooks` (`remediation:read`)
    - `POST /runbooks` (`remediation:write`, `201`, `403` when non-approver sets `requires_two_person=False`, `409` on duplicate slug)
    - `DELETE /runbooks/{runbook_id}` (`remediation:write`, `200` on delete, `404` if missing, `409` if referenced by requests per `ON DELETE RESTRICT`)
    - `GET /requests` (`remediation:read`, optional `status` filter)
    - `POST /requests` (`remediation:write`, `201`, copies `requires_two_person` immutably from runbook, `live_execution_enabled: False`)
    - `POST /requests/{request_id}/approve` (`remediation:approve`, fail-closed `403` if `auth.actor_id is None`, `403` on self-approval when `requires_two_person=True` with `str(...)` normalization, `409` on replay via atomic `WHERE status = 'pending_approval'`, `status="approved_dry_run"`, `live_execution_enabled: False`)
    - `POST /requests/{request_id}/reject` (`remediation:approve`, `409` on replay via atomic `WHERE status = 'pending_approval'`, `status="rejected"`, `live_execution_enabled: False`)
  - Unconditional `await audit.log(...)` on every mutation (`remediation.runbook.create`, `remediation.runbook.delete`, `remediation.request.create`, `remediation.request.approve`, `remediation.request.reject`).
  - Does not import `subprocess`, `pty`, or `httpx`, and does not call `os.system`.
- `api/tests/test_remediation.py` (created)
  - `FakeRemediationStore` + `FakeAuditLogger` dependency overrides.
  - 6 test functions covering runbook CRUD/validation/RBAC, referenced runbook `409`, request payload bounds & deterministic preview, four-eyes `actor_id=None` / `UUID`-vs-`str` self-approval / approve / reject / replay / status filter, `set_config` static check, and AST banned-import/call check.

## Verification

Command executed:

```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_remediation.py -q && api/.venv/bin/ruff check api/app/routers/remediation.py api/tests/test_remediation.py
```

Exact output:

```text
......                                                                   [100%]
=============================== warnings summary ===============================
api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10: DeprecationWarning: The opentelemetry._logs module is deprecated since version 1.46.0 and will be removed in a future release. Use opentelemetry.logs instead.
    from opentelemetry._logs import Logger, LoggerProvider, SeverityNumber

api/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1: StarletteDeprecationWarning: Using `httpx` with `starlette.testclient` is deprecated; install `httpx2` instead.
    from starlette.testclient import TestClient as TestClient  # noqa

-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
6 passed, 2 warnings in 0.54s
All checks passed!
```

Note: The initial `ruff check` run reported `I001` (unsorted import `RemediationRequestCreate` in `api/tests/test_remediation.py`); fixed and re-verified clean above.

## Notes & Deferred Items

- **`[HUMAN REVIEW]` gate remains open:** Per `20-04-PLAN.md` (`autonomous: false`) and `AGENTS.md`, approval workflows, four-eyes checks, RLS tenancy, and audit logging require human security review before merge. No `[HUMAN REVIEW]` checkboxes were checked off.
- **Router mounting not modified:** `api/app/main.py` was not in `files_modified` for `20-04-PLAN.md` and does not yet mount `remediation.router`. Mount it during the Phase 20 integration plan.
- **Live PostgreSQL integration test not run:** `PostgresRemediationStore` was verified statically (`set_config('app.tenant_id', %s, true)`, no `SET LOCAL`) and unit tests used `FakeRemediationStore`. No live Postgres instance was hit.
- **Git commit skipped:** Per orchestrator instructions, no `git commit`, `git push`, or package installs were performed.

## Self-Check: PASSED

- `api/app/routers/remediation.py` exists and passes `ruff check`.
- `api/tests/test_remediation.py` exists and passes `pytest` (6 passed) and `ruff check`.
- `.planning/phases/20-enterprise-differentiators/20-04-SUMMARY.md` exists.
- No existing migrations `00001..00029*.sql` were modified.
