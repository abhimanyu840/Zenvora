---
phase: 20-enterprise-differentiators
plan: "06"
subsystem: control-plane-api, validation-docs
tags: [phase-20, openapi, remediation, finops, release-gate, human-review]
status: complete
key-files:
  created:
    - api/tests/test_phase20_openapi.py
    - docs/validation/phase-20-differentiators-gate.md
    - .planning/phases/20-enterprise-differentiators/20-06-SUMMARY.md
  modified:
    - api/app/main.py
    - docs/validation/real-server-validation-register.md
    - docs/README.md
requirements:
  - DIFF-01
  - DIFF-02
  - DIFF-05
  - DIFF-06
  - DIFF-07
  - CONN-18
completed: 2026-12-31
---

# Phase 20 Plan 06: Router Wiring, OpenAPI Smoke Test & Release Gate Summary

Wired `remediation_router.router` and `finops_router.router` into `api/app/main.py`, added the 14-route OpenAPI smoke test, authored `docs/validation/phase-20-differentiators-gate.md` (with unchecked `[HUMAN REVIEW]` sign-off boxes and both real follow-up findings documented), updated `docs/validation/real-server-validation-register.md` (header count `29 -> 30` PG migrations and rows `13a`/`13b`), and indexed the gate doc in `docs/README.md`.

## Files Modified / Created

- `api/app/main.py` — imported and registered `remediation as remediation_router` and `finops as finops_router` inside `create_app()`.
- `api/tests/test_phase20_openapi.py` — created OpenAPI smoke test asserting all 14 Phase 20 routes exist in `create_app().openapi()["paths"]`.
- `docs/validation/phase-20-differentiators-gate.md` — created release-gate doc mapping `DIFF-01..07` (noting `DIFF-03`/`DIFF-04` preserved from Phase 35/U14 with no Phase 20 code changes) and `CONN-18`, explicit `DIFF-05` `dry_run_only` safety statement, unchecked `[ ]` `[HUMAN REVIEW]` sign-off boxes, `DEFERRED_TO_REAL_SERVER_VALIDATION` items, and the two real follow-up findings.
- `docs/validation/real-server-validation-register.md` — updated line 8 header migration count from `29` PG (`00001..00029`) to `30` PG (`00001..00030`, including `00030_phase20_remediation_finops.sql`) and appended rows `13a` and `13b` (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
- `docs/README.md` — linked `validation/phase-20-differentiators-gate.md` in the `Validation & Status` row.

## Verification Results

### 1. Phase 20 Offline Pytest Suite
```text
$ PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_phase20_openapi.py api/tests/test_phase20_schema_rbac.py api/tests/test_cmdb_accuracy.py api/tests/test_remediation.py api/tests/test_finops.py connectors/tests/test_phase20_connectors.py -q
63 passed, 8 warnings in 2.78s
```
(Exit code: `0`; warnings are pre-existing FastAPI/Starlette/OpenTelemetry deprecation warnings.)

### 2. Docs Relative Link Check
```text
$ python3 -c "import re, pathlib; text=pathlib.Path('docs/README.md').read_text(); links=[m for m in re.findall(r'\]\(([^)#]+)\)', text) if not m.startswith('http')]; missing=[l for l in links if not (pathlib.Path('docs')/l).exists()]; assert not missing, missing; print(f'DOCS_LINKS_STRICT_OK ({len(links)} checked)')"
DOCS_LINKS_STRICT_OK (41 checked)
```
(Exit code: `0`.)

### 3. Ruff Lint Check
```text
$ api/.venv/bin/ruff check api/app/main.py api/tests/test_phase20_openapi.py
All checks passed!
```
(Exit code: `0`.)

## Follow-Up Findings Documented (Not Modified in Plan 20-06)

1. `storage/postgres/migrations/00012_problems_u9.sql:61-76` `incident_tickets` CHECK constraint does not yet include `'dispatching'` or an `idempotency_key` column (needed before running `claim_ticket_for_dispatch` at `api/app/routers/incidents.py:1118-1150` on live PostgreSQL). Existing migrations `00001..00029` were left untouched.
2. Two pre-existing tests still assert `CURRENT_PG_SCHEMA_HEAD == 29` (while `api/app/schema_compat.py:27` is `30`):
   - `api/tests/test_schema_compat.py:25`
   - `api/tests/test_dashboards_migration_00029.py:28`

## Constraints Honored

- No `git commit`, `git push`, or package installations performed.
- No edits made to `storage/postgres/migrations/00001..00029*.sql`.
- All `[HUMAN REVIEW]` checkboxes remain unchecked.
- Read `api/app/README.md` and `docs/README.md` before editing files in those directories.

## Self-Check: PASSED

- Created/modified files verified on disk (`api/app/main.py`, `api/tests/test_phase20_openapi.py`, `docs/validation/phase-20-differentiators-gate.md`, `docs/validation/real-server-validation-register.md`, `docs/README.md`, `.planning/phases/20-enterprise-differentiators/20-06-SUMMARY.md`).
- Verification commands exited `0` (`63 passed`, `DOCS_LINKS_STRICT_OK (41 checked)`, `ruff: All checks passed!`).
