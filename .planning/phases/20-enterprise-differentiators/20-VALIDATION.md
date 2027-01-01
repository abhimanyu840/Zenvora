---
phase: "20"
slug: "enterprise-differentiators"
status: verified_offline_human_needed
nyquist_compliant: true
wave_0_complete: true
created: "2027-01-01"
updated: "2027-01-01"
---

# Phase 20 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.
> Companion docs: [20-CONTEXT.md](20-CONTEXT.md) · [20-RESEARCH.md](20-RESEARCH.md)

---

## Test Infrastructure

> **Local prerequisite:** Python commands use `api/.venv/bin/python` (the API virtualenv, separate from any root `.venv`) with `pytest`, `ruff`, and `httpx` installed (`PYTHONPATH=.:api`).

| Property | Value |
|----------|-------|
| **Framework** | `pytest` (`api/.venv/bin/python`), `ruff`, `python3` |
| **Schema & RBAC** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_schema_rbac.py -q` |
| **Connectors (`CONN-18`)** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest connectors/tests/test_phase20_connectors.py -q` |
| **CMDB Accuracy & Incidents** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_cmdb_accuracy.py -q` |
| **Remediation (`DIFF-05`)** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_remediation.py -q` |
| **FinOps (`DIFF-07`)** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_finops.py -q` |
| **OpenAPI Integration** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_openapi.py -q` |
| **Lint** | `api/.venv/bin/ruff check api/app/rbac.py api/app/schema_compat.py api/app/cmdb_accuracy.py api/app/finops_math.py api/app/routers/topology.py api/app/routers/incidents.py api/app/routers/remediation.py api/app/routers/finops.py connectors/servicenow connectors/jira` |

---

## Sampling Rate

- **After every task:** Run the task's scoped `pytest` and `ruff check` command.
- **After every plan wave:** Confirm zero regressions on existing `api/tests/` and `connectors/tests/` touched modules.
- **Before `/gsd-verify-work`:** All offline automated tests pass; live ServiceNow/Jira tenant tests, PostgreSQL RLS live-migration tests, human security reviews, and future live remediation executor explicitly labeled `DEFERRED_TO_REAL_SERVER_VALIDATION`.

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Check / Secure Behavior | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|
| 20-01-01 | 01 | 1 | DIFF-05, DIFF-07 | `[HUMAN REVIEW]` Migration `00030` (4 RLS tables, `change_events` unique index, triggers, composite FK, `row_sha256` dedup) + `schema_compat.py` bump | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_schema_rbac.py -q` | ✅ `00030`, `schema_compat.py` | ✅ pass |
| 20-01-02 | 01 | 1 | DIFF-05, DIFF-07 | `[HUMAN REVIEW]` 4-role RBAC matrix (`remediation:approve` admin-only; `auditor` scoped to `remediation:*`/`finops:*`) | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_schema_rbac.py -q` | ✅ `rbac.py`, `test_phase20_schema_rbac.py` | ✅ pass |
| 20-02-01 | 02 | 1 | DIFF-01, CONN-18 | ServiceNow `fetch_changes()`, strict timestamp helper, `servicenow_changes` watermark, `ServiceNowChangeSyncResult` | `PYTHONPATH=.:api api/.venv/bin/python -m pytest connectors/tests/test_phase20_connectors.py -q` | ✅ `servicenow/*`, `test_phase20_connectors.py` | ✅ pass |
| 20-02-02 | 02 | 1 | DIFF-02, CONN-18 | `[HUMAN REVIEW]` Jira Cloud/DC `create_issue`/`get_issue_status`, fail-closed `resolve_and_pin_url()`, no blind `POST` retry | `PYTHONPATH=.:api api/.venv/bin/python -m pytest connectors/tests/test_phase20_connectors.py -q` | ✅ `connectors/jira/*` | ✅ pass |
| 20-03-01 | 03 | 2 | DIFF-06 | `compute_cmdb_accuracy()` (`None` on empty & unevaluated mismatch) + `pdf_writer.py` CSV/PDF/JSON export + `sync-changes` | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_cmdb_accuracy.py -q` | ✅ `cmdb_accuracy.py`, `topology.py` | ✅ pass |
| 20-03-02 | 03 | 2 | DIFF-01, DIFF-02, DIFF-06 | `[HUMAN REVIEW]` `get_problem_detail` `correlated_changes`, `connector_configs` Jira hook, atomic approval (`409`), `422` unconfigured | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_cmdb_accuracy.py api/tests/test_topology.py api/tests/test_incidents_u9.py -q` | ✅ `incidents.py`, `test_cmdb_accuracy.py` | ✅ pass |
| 20-04-01 | 04 | 2 | DIFF-05 | `[HUMAN REVIEW]` Runbook catalog + normalized four-eyes `403` + `409` replay + unconditional `audit.log` + AST import check | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_remediation.py -q` | ✅ `remediation.py`, `test_remediation.py` | ✅ pass |
| 20-05-01 | 05 | 2 | DIFF-07 | `text/csv` streaming `2 MiB` (`413`) / `10k` rows (`422`), `row_sha256` dedup, `totals_by_currency`, ClickHouse `metrics_1h` `24h` rightsizing | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_finops.py -q` | ✅ `finops_math.py`, `finops.py`, `test_finops.py` | ✅ pass |
| 20-06-01 | 06 | 3 | DIFF-01, DIFF-02, DIFF-05..07, CONN-18 | Routers mounted in `api/app/main.py` (`create_app()`), OpenAPI routes present incl. `/api/v1/incidents/{incident_id}` | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_openapi.py -q` | ✅ `main.py`, `test_phase20_openapi.py` | ✅ pass |
| 20-06-02 | 06 | 3 | DIFF-01..07, CONN-18 | Gate doc, validation register rows `13a`/`13b`, and `docs/README.md` link check | `python3 -c "import re, pathlib; text=pathlib.Path('docs/README.md').read_text(); links=[m for m in re.findall(r'\]\(([^)#]+)\)', text) if not m.startswith('http')]; missing=[l for l in links if not (pathlib.Path('docs')/l).exists()]; assert not missing, missing"` | ✅ gate doc, register, `docs/README.md` | ✅ pass |

---

## Deferred / Real-Server Validation (`DEFERRED_TO_REAL_SERVER_VALIDATION`)

- Live PostgreSQL `goose up` / `goose down` + cross-tenant RLS isolation proof for `00030_phase20_remediation_finops.sql`.
- Live ServiceNow `change_request` tenant pull and live Jira Cloud/Data Center outbound ticket create/status-read tests.
- Mandatory `[HUMAN REVIEW]` sign-off on:
  1. `00030_phase20_remediation_finops.sql` and `api/app/rbac.py` (`remediation:approve`).
  2. `connectors/jira/client.py` SSRF pinning, auth headers, and `secret_ref` handling.
  3. `api/app/routers/incidents.py` ticket approval hardening and `connector_configs` lookup.
  4. `api/app/routers/remediation.py` dry-run boundary, immutability trigger, and four-eyes enforcement.
- Live auto-remediation execution runner (agent/webhook dispatch) — out of scope for Phase 20.
