---
phase: 20-enterprise-differentiators
plan: "01"
subsystem: database-rbac
tags: [postgres, rls, goose, rbac, remediation, finops, phase-20]
requires: []
provides:
  - "PostgreSQL migration 00030_phase20_remediation_finops.sql (remediation_runbooks, remediation_requests, finops_rate_cards, finops_cost_records, uq_change_events_servicenow_sys_id)"
  - "CURRENT_PG_SCHEMA_HEAD bumped from 29 to 30"
  - "Least-privilege RBAC permissions: remediation:read, remediation:write, remediation:approve, finops:read, finops:write"
  - "Static DDL and 4-role RBAC permission matrix unit tests"
affects:
  - "api/tests/test_schema_compat.py"
  - "api/tests/test_dashboards_migration_00029.py"
tech-stack:
  added: []
  patterns:
    - "Goose Up/Down with -- +goose StatementBegin/-- +goose StatementEnd for PL/pgSQL trigger"
    - "Composite tenant-pinned FK (tenant_id, runbook_id) ON DELETE RESTRICT"
    - "BEFORE UPDATE OR DELETE immutability trigger on decided remediation_requests"
    - "FORCE ROW LEVEL SECURITY + tenant_isolation policy + zenvora_app DML grants"
key-files:
  created:
    - storage/postgres/migrations/00030_phase20_remediation_finops.sql
    - api/tests/test_phase20_schema_rbac.py
  modified:
    - api/app/schema_compat.py
    - api/app/rbac.py
decisions:
  - "Pinned Goose PL/pgSQL trigger creation inside -- +goose StatementBegin/-- +goose StatementEnd blocks matching 00005_rca_resolution_enterprise.sql."
  - "Left api/tests/test_schema_compat.py and api/tests/test_dashboards_migration_00029.py unmodified (outside plan files_modified) and noted their hardcoded CURRENT_PG_SCHEMA_HEAD == 29 assertions below."
requirements:
  - DIFF-05
  - DIFF-07
status: pending-human-review
---

# Phase 20 Plan 01: Remediation & FinOps Schema + RBAC Summary

Created PostgreSQL migration `00030_phase20_remediation_finops.sql` with multi-tenant RLS, composite FK tenant pinning, immutability trigger, ServiceNow `change_events` dedup index, and FOCUS/on-prem cost dedup, bumped `CURRENT_PG_SCHEMA_HEAD` to `30`, and added least-privilege Phase 20 RBAC permissions.

> **[HUMAN REVIEW] GATE:** `autonomous: false` — this plan modifies RLS policies, `zenvora_app` DML grants, an immutability trigger, and RBAC permission boundaries. No `[HUMAN REVIEW]` sign-off checkboxes were checked off or approved; human security review remains pending before applying to a live database.

## Files Created / Modified

- Created `storage/postgres/migrations/00030_phase20_remediation_finops.sql`:
  - Partial unique index `uq_change_events_servicenow_sys_id` on `change_events (tenant_id, source, (metadata->>'sys_id')) WHERE source = 'servicenow' AND metadata ? 'sys_id'`.
  - `remediation_runbooks`: `action_type` constrained to `'dry_run_only'`, `UNIQUE (tenant_id, slug)`, `UNIQUE (tenant_id, id)`.
  - `remediation_requests`: composite FK `(tenant_id, runbook_id) REFERENCES remediation_runbooks (tenant_id, id) ON DELETE RESTRICT`, `status IN ('pending_approval', 'approved_dry_run', 'rejected')`, `BEFORE UPDATE OR DELETE` trigger `trg_remediation_requests_immutable()` forbidding DELETE, mutations of decided rows, invalid status transitions, and changes to `requires_two_person` on decision.
  - `finops_rate_cards`: `currency CHAR(3) NOT NULL DEFAULT 'USD'`, non-negative cost rates, `effective_from`/`effective_to`, `UNIQUE (tenant_id, name)`.
  - `finops_cost_records`: `source IN ('focus_csv', 'onprem_estimate')`, `UNIQUE (tenant_id, row_sha256)`, non-negative billed/effective cost.
  - Tenant-scoped indexes, `GRANT SELECT, INSERT, UPDATE, DELETE ... TO zenvora_app`, `ENABLE`/`FORCE ROW LEVEL SECURITY`, `tenant_isolation` policies on all 4 tables, and `-- +goose Down` dropping trigger, function, policies, tables in reverse FK order, and `uq_change_events_servicenow_sys_id`.
- Modified `api/app/schema_compat.py` (lines 7, 27): updated docstring and bumped `CURRENT_PG_SCHEMA_HEAD = 30`.
- Modified `api/app/rbac.py`: added `"remediation:read"` and `"finops:read"` to `_VIEWER_PERMISSIONS` (inherited by `_AUDITOR_PERMISSIONS`), `"remediation:write"` and `"finops:write"` to `_OPERATOR_PERMISSIONS`, and `"remediation:approve"` exclusively to `_ADMIN_PERMISSIONS`.
- Created `api/tests/test_phase20_schema_rbac.py`: 7 tests covering `CURRENT_PG_SCHEMA_HEAD == 30`, static SQL DDL assertions (Up/Down, grants, RLS, partial unique index, composite FK, trigger, `row_sha256` dedup), and the 4-role Phase 20 RBAC permission matrix.

## Verification

Command executed:

```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_schema_rbac.py -q && api/.venv/bin/ruff check api/app/rbac.py api/app/schema_compat.py api/tests/test_phase20_schema_rbac.py
```

Exact output:

```text
.......                                                                  [100%]
=============================== warnings summary ===============================
api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10
  /home/abhimanyu-kumar/code_playground/Zenvora/api/.venv/lib/python3.14/site-packages/fastapi/telemetry/_api.py:10: DeprecationWarning: The opentelemetry._logs module is deprecated since version 1.46.0 and will be removed in a future release. Use opentelemetry.logs instead.
    from opentelemetry._logs import Logger, LoggerProvider, SeverityNumber

-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
7 passed, 1 warning in 0.30s
All checks passed!
```

## Constraints & Hygiene Checks

- Existing migrations `storage/postgres/migrations/00001..00029*.sql`: **unmodified** (verified via `git status --short`).
- `git commit` / `git push`: **not run**.
- Package installs: **none**.
- `[HUMAN REVIEW]` gates: **left pending / unsigned**.
- Live PostgreSQL execution of migration `00030` and RLS/trigger enforcement: **not run** (requires a live Postgres instance; only static DDL checks were executed per plan).

## Known / Out-of-Scope Issues Discovered

Two pre-existing tests outside `20-01-PLAN.md` `files_modified` hardcode `CURRENT_PG_SCHEMA_HEAD == 29` and will fail in a full `pytest api/tests` run until updated:
- `api/tests/test_schema_compat.py:25` (`assert CURRENT_PG_SCHEMA_HEAD == 29`)
- `api/tests/test_dashboards_migration_00029.py:28` (`assert CURRENT_PG_SCHEMA_HEAD == 29`)

## Self-Check: PASSED

- `storage/postgres/migrations/00030_phase20_remediation_finops.sql` — created
- `api/app/schema_compat.py` — updated (`CURRENT_PG_SCHEMA_HEAD = 30`)
- `api/app/rbac.py` — updated (5 Phase 20 permissions)
- `api/tests/test_phase20_schema_rbac.py` — created and passing (`7 passed, 1 warning in 0.30s`)
- `ruff check` — `All checks passed!`
