# Phase 20 Enterprise Differentiators Release Gate (`DIFF-01..07`, `CONN-18`)

**Created:** 2026-12-31  
**Status:** `PENDING_HUMAN_REVIEW` (`DEFERRED_TO_REAL_SERVER_VALIDATION`)  
**Migration Head:** PostgreSQL `00030` (`storage/postgres/migrations/00030_phase20_remediation_finops.sql`, 206 lines) | ClickHouse `00004`  
**Register Reference:** [real-server-validation-register.md](real-server-validation-register.md) (rows `13a` and `13b`)

> **Non-approval notice:** Per `AGENTS.md` and `docs/validation/real-server-validation-register.md`, all `[HUMAN REVIEW]` sign-offs and live-infrastructure validations are deferred to real-server testing. **No checkbox below is signed off or approved.**

---

## Requirement-to-Evidence Mapping

| Requirement | Status (Offline) | Verified `path:line` Evidence | Notes |
|---|---|---|---|
| **`DIFF-01`** | Implemented & unit-tested | `api/app/routers/topology.py:898` (`GET /topology/cmdb-accuracy`), `api/app/routers/topology.py:917-918` (`GET /topology/cmdb-accuracy/export`); `api/tests/test_cmdb_accuracy.py` | OpenAPI registration verified by `api/tests/test_phase20_openapi.py`. |
| **`DIFF-02`** | Implemented & unit-tested | `api/app/routers/topology.py:1073` (`POST /connectors/servicenow/sync-changes`), `connectors/servicenow/client.py:169` (`ServiceNowClient`); `connectors/tests/test_phase20_connectors.py` | Live ServiceNow `change_request` sync deferred (`DEFERRED_TO_REAL_SERVER_VALIDATION`). |
| **`DIFF-03`** | Preserved (no Phase 20 changes) | Preserved from Phase 35/U14 | No Phase 20 code changes made. |
| **`DIFF-04`** | Preserved (no Phase 20 changes) | Preserved from Phase 35/U14 | No Phase 20 code changes made. |
| **`DIFF-05`** | Implemented & unit-tested (`dry_run_only`) | `api/app/routers/remediation.py:1-11,103-118,553-754`, `api/app/main.py` (`remediation_router.router`), `api/app/rbac.py:39-40,65-66,92-93`, `storage/postgres/migrations/00030_phase20_remediation_finops.sql:14,36,157,166`; `api/tests/test_remediation.py` | Strictly `dry_run_only` (`live_execution_enabled: false`). See safety statement below. |
| **`DIFF-06`** | Implemented & unit-tested | `api/app/routers/incidents.py:1118-1150,1486,1638,1708`, `connectors/jira/client.py:120` (`JiraClient`); `api/tests/test_cmdb_accuracy.py`, `connectors/tests/test_phase20_connectors.py` | See Follow-Up Finding #1 regarding `incident_tickets` schema before live Postgres execution. |
| **`DIFF-07`** | Implemented & unit-tested | `api/app/routers/finops.py:37,507-604`, `api/app/main.py` (`finops_router.router`), `api/app/rbac.py:41,67`, `storage/postgres/migrations/00030_phase20_remediation_finops.sql:100,121,175,184`; `api/tests/test_finops.py` | Streaming CSV cap (`2 MiB`), FOCUS 1.0 validation, and formula-safe export (`sanitize_csv_cell`). |
| **`CONN-18`** | Implemented & unit-tested | `connectors/jira/client.py:44,120`, `connectors/servicenow/client.py:68,169`, `api/app/routers/incidents.py:1638,1708`; `connectors/tests/test_phase20_connectors.py` | Live Jira Cloud/DC and ServiceNow outbound dispatch deferred to real-server validation. |

---

## `DIFF-05` Safety Statement

All remediation actions in `api/app/routers/remediation.py` operate strictly in **`dry_run_only`** mode with **`live_execution_enabled: false`** (`api/app/routers/remediation.py:7-9,69,109-110`). No shell, subprocess, PTY, or outbound HTTP dispatch is permitted in `api/app/routers/remediation.py`. Any future live execution runner is explicitly **deferred post-real-server `[HUMAN REVIEW]`**.

---

## Offline Verification Summary

- **OpenAPI route registration (`api/tests/test_phase20_openapi.py`):** All 14 Phase 20 paths verified via `app.main.create_app()` and `app.openapi()["paths"]`:
  - `/api/v1/incidents/{incident_id}`
  - `/api/v1/topology/cmdb-accuracy`
  - `/api/v1/topology/cmdb-accuracy/export`
  - `/api/v1/connectors/servicenow/sync-changes`
  - `/api/v1/remediation/runbooks`
  - `/api/v1/remediation/runbooks/{runbook_id}`
  - `/api/v1/remediation/requests`
  - `/api/v1/remediation/requests/{request_id}/approve`
  - `/api/v1/remediation/requests/{request_id}/reject`
  - `/api/v1/finops/rate-cards`
  - `/api/v1/finops/rate-cards/{rate_card_id}`
  - `/api/v1/finops/focus-import`
  - `/api/v1/finops/summary`
  - `/api/v1/finops/rightsizing`
- **Phase 20 offline pytest suite:** `63 passed, 8 warnings in 2.78s` (executed with `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_openapi.py api/tests/test_phase20_schema_rbac.py api/tests/test_cmdb_accuracy.py api/tests/test_remediation.py api/tests/test_finops.py connectors/tests/test_phase20_connectors.py -q`).

---

## Follow-Up Findings (Updated 2027-01-01)

1. **RESOLVED (offline DDL):** `incident_tickets` atomic dispatch claim support (`idempotency_key TEXT` and `'dispatching'` in `incident_tickets_status_check`) added to uncommitted `storage/postgres/migrations/00030_phase20_remediation_finops.sql` (`-- +goose Up` and `-- +goose Down`). Existing migrations `00001..00029` remain untouched. Live PostgreSQL application remains deferred.
2. **RESOLVED:** Updated `api/tests/test_schema_compat.py:25` (`== 30`) and `api/tests/test_dashboards_migration_00029.py:28` (`>= 29`) to match `api/app/schema_compat.py:27` (`CURRENT_PG_SCHEMA_HEAD = 30`).
3. **RESOLVED (runtime wiring):** Promoted `resolve_secret_value()` to `api/app/secrets.py` (KV v1/v2, `#field`, `env:ZENVORA_*`, redacted errors) and wired it into `api/app/routers/topology.py` and `api/app/routers/incidents.py` (re-exported in `api/app/routers/webhooks_alerts.py`). When `VAULT_ADDR`/`VAULT_TOKEN` are unset, endpoints fail closed with HTTP `503`. Live Vault server integration remains under `DEFERRED_TO_REAL_SERVER_VALIDATION`.

---

## `DEFERRED_TO_REAL_SERVER_VALIDATION`

- Live PostgreSQL `00030_phase20_remediation_finops.sql` migration `up`/`down`, `FORCE ROW LEVEL SECURITY` cross-tenant isolation under non-superuser `zenvora_app`, and composite FK / trigger enforcement.
- Live ServiceNow `change_request` sync (`POST /api/v1/connectors/servicenow/sync-changes`) against a real sandbox/instance.
- Live Jira Cloud / Data Center outbound ticket creation and approval dispatch (`connectors/jira/client.py`, `api/app/routers/incidents.py`).
- Follow-up migration adding `'dispatching'` status and `idempotency_key` column to `incident_tickets` (see Follow-Up Finding #1) verified against live PostgreSQL.
- Human security reviews listed below.

---

## `[HUMAN REVIEW]` Sign-Off Checklist (All Unchecked)

- [ ] `[HUMAN REVIEW]` `storage/postgres/migrations/00030_phase20_remediation_finops.sql` RLS policies, `zenvora_app` grants, composite FK tenant pinning, and triggers reviewed on real PostgreSQL 19.
- [ ] `[HUMAN REVIEW]` `api/app/rbac.py:39-41,65-67,92-93` Phase 20 permissions (`remediation:read`, `remediation:write`, `remediation:approve`, `finops:read`, `finops:write`) reviewed for least privilege and four-eyes separation of duties.
- [ ] `[HUMAN REVIEW]` `connectors/jira/client.py` SSRF DNS/IP pinning and credential pointer (`secret_ref`) handling reviewed.
- [ ] `[HUMAN REVIEW]` `api/app/routers/incidents.py` ticket approval and atomic `claim_ticket_for_dispatch` hardening reviewed (after Follow-Up Finding #1 migration is added).
- [ ] `[HUMAN REVIEW]` `api/app/routers/remediation.py` `dry_run_only` boundary (`live_execution_enabled: false`) verified with no shell/subprocess/outbound HTTP paths.
- [ ] `[HUMAN REVIEW]` `api/app/routers/finops.py` CSV streaming byte cap (`2 MiB`), FOCUS 1.0 schema validation, and formula-injection sanitization reviewed.
