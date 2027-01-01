---
phase: 20-enterprise-differentiators
verified: "2027-01-01"
status: human_needed
plans_executed: 6/6
score: 6/6 offline plans passing (pending [HUMAN REVIEW] & live DB/connector gates)
---

# Phase 20: Enterprise Differentiators — Verification

**Status:** `human_needed` (all offline unit, schema DDL, RBAC, SSRF/mocked-transport, AST, OpenAPI, ruff, and docs-link checks pass; `[HUMAN REVIEW]` and live-server validation remain deferred)

## 1. Consolidated Offline Verification Output

```text
Command:
PYTHONPATH=.:api api/.venv/bin/python -m pytest \
  api/tests/test_phase20_schema_rbac.py \
  api/tests/test_cmdb_accuracy.py \
  api/tests/test_remediation.py \
  api/tests/test_finops.py \
  api/tests/test_phase20_openapi.py \
  api/tests/test_topology.py \
  api/tests/test_incidents_u9.py \
  connectors/tests/test_phase20_connectors.py \
  connectors/tests/test_servicenow.py -q \
&& api/.venv/bin/ruff check \
  api/app/rbac.py api/app/schema_compat.py api/app/cmdb_accuracy.py \
  api/app/finops_math.py api/app/main.py api/app/routers/topology.py \
  api/app/routers/incidents.py api/app/routers/remediation.py \
  api/app/routers/finops.py api/tests/test_phase20_schema_rbac.py \
  api/tests/test_cmdb_accuracy.py api/tests/test_remediation.py \
  api/tests/test_finops.py api/tests/test_phase20_openapi.py \
  connectors/servicenow connectors/jira \
  connectors/tests/test_phase20_connectors.py \
&& python3 -c "import re, pathlib; text=pathlib.Path('docs/README.md').read_text(); links=[m for m in re.findall(r'\]\(([^)#]+)\)', text) if not m.startswith('http')]; missing=[l for l in links if not (pathlib.Path('docs')/l).exists()]; assert not missing, missing; print(f'DOCS_LINKS_STRICT_OK ({len(links)} checked)')"

Result (exit 0):
92 passed, 13 warnings in 5.81s
All checks passed!
DOCS_LINKS_STRICT_OK (41 checked)
```

*(Warnings are FastAPI/Starlette deprecation notices: `opentelemetry._logs`, `httpx2`, `HTTP_422_UNPROCESSABLE_ENTITY`, and `HTTP_413_REQUEST_ENTITY_TOO_LARGE`.)*

## 2. Per-Plan Execution Summary

| Plan | Wave | Status | Summary |
|---|---|---|---|
| `20-01-PLAN.md` | 1 | `pending-human-review` | `00030_phase20_remediation_finops.sql`, `api/app/rbac.py`, `api/app/schema_compat.py` (`CURRENT_PG_SCHEMA_HEAD = 30`), `7 passed` |
| `20-02-PLAN.md` | 1 | `pending-human-review` | ServiceNow `fetch_changes`/`sync_servicenow_changes` + `connectors/jira/client.py` (`create_issue`/`get_issue_status`), `43 passed` |
| `20-03-PLAN.md` | 2 | `pending-human-review` | `cmdb_accuracy.py` (`pdf_writer.py`), `topology.py` routes, `incidents.py` `get_problem_detail` + hardened atomic approval + Jira `connector_configs`, `28 passed` |
| `20-04-PLAN.md` | 2 | `pending-human-review` | `api/app/routers/remediation.py` (`dry_run_only`, normalized four-eyes, unconditional `audit.log`, AST check), `6 passed` |
| `20-05-PLAN.md` | 2 | `verified-offline` | `api/app/finops_math.py` + `api/app/routers/finops.py` (`text/csv` streaming caps, `row_sha256` dedup, `totals_by_currency`, `metrics_1h` `24h` rightsizing), `7 passed` |
| `20-06-PLAN.md` | 3 | `verified-offline` | Mounted routers in `api/app/main.py`, `test_phase20_openapi.py` (`14` routes), `phase-20-differentiators-gate.md`, register rows `13a`/`13b`, `docs/README.md` (`41` links) |

## 3. Follow-Up Findings (Updated 2027-01-01)

1. **RESOLVED (offline DDL):** `incident_tickets` `idempotency_key` + `'dispatching'` status CHECK added to uncommitted `storage/postgres/migrations/00030_phase20_remediation_finops.sql` (`-- +goose Up` / `-- +goose Down`); live PostgreSQL application remains deferred.
2. **RESOLVED:** Updated `api/tests/test_schema_compat.py:25` (`== 30`) and `api/tests/test_dashboards_migration_00029.py:28` (`>= 29`).
3. **RESOLVED (runtime wiring):** Shared `resolve_secret_value()` promoted to `api/app/secrets.py` and wired into `topology.py`, `incidents.py`, and re-exported in `webhooks_alerts.py`. Fails closed with HTTP `503` when `VAULT_ADDR`/`VAULT_TOKEN` are unset; live Vault server integration remains deferred.

## 4. Open `[HUMAN REVIEW]` & `DEFERRED_TO_REAL_SERVER_VALIDATION` Gates

Tracked in `docs/validation/phase-20-differentiators-gate.md` and `docs/validation/real-server-validation-register.md` rows `13a`/`13b` (all checkboxes left unchecked):
- `00030_phase20_remediation_finops.sql` RLS policies, triggers, composite FK, and `api/app/rbac.py` (`remediation:approve`).
- `connectors/jira/client.py` SSRF pinning (`resolve_and_pin_url`), auth headers, and `secret_ref` handling.
- `api/app/routers/incidents.py` ticket approval hardening and `connector_configs` lookup.
- `api/app/routers/remediation.py` `dry_run_only` boundary and four-eyes enforcement.
- Live PostgreSQL `goose up`/`down`, live ServiceNow `change_request`, and live Jira Cloud/DC integration tests.
