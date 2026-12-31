---
phase: 62
plan: 01
subsystem: api-dashboards-znv
tags: [dashboards, znv, drift-closure, backend]
status: complete
requirements: [DRIFT-BE-01, DRIFT-BE-02, DRIFT-BE-03, DRIFT-BE-04, DRIFT-BE-05]
key-files:
  modified:
    - api/app/routers/dashboards.py
    - api/app/routers/dashboards_znv.py
    - api/app/services/template_source.py
    - api/app/schema_compat.py
    - api/tests/test_dashboards_znv_api.py
security_review: "[HUMAN REVIEW] HR-D4, HR-D5, HR-D6 remain NOT REVIEWED"
commits: 0
---

# Phase 62 Plan 01: Backend Drift Closure Summary

Closed all 5 backend live wiring drifts (`DRIFT-BE-01..DRIFT-BE-05`) identified in `docs/designs/2026-12-30_DRIFT_REPORT.md` without modifying `ui/`, installing packages, committing, or approving `HR-D1..HR-D9`.

## Changes Made

1. **`api/app/routers/dashboards.py` (`DRIFT-BE-01`, `DRIFT-BE-02`)**
   - Updated `_normalize_variables` (lines 612–632) with `MAX_VARIABLES_PER_DASHBOARD = 20` and `_VARIABLE_KEY_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_]{0,63}$")`. Always preserves `"host"` and `"group"` defaults; keeps additional safe keys up to `20` total variables, values stripped and truncated to `128` chars.
   - Raised `DashboardCreateRequest.template_key` from `max_length=64` to `max_length=128` (line 638) to match `ZnvDashboard.id`.

2. **`api/app/routers/dashboards_znv.py` (`DRIFT-BE-03`, `DRIFT-BE-04`)**
   - In `_znv_dashboard_to_payloads` (lines 378–398), promoted widget-level `formula` into a `queries[]` entry when no formula entry exists in `queries[]` (`id` = next unused letter from `("A", "B", "C", "D")`, `metric_name=""`, `formula=formula_expr`), preserving `config["formula"]` for `.znv` round-trip fidelity.
   - On `conflict_mode="replace"` (lines 648–657), preserved `existing.visibility` and `UUID(str(existing.team_id)) if existing.team_id else None` instead of resetting to `"private"` and `None`.

3. **`api/app/services/template_source.py` (`DRIFT-BE-04`)**
   - In `ZnvTemplateEntry.to_template_dict` (lines 60–81), applied the same widget-level `formula` promotion into `queries[]`.

4. **`api/app/schema_compat.py` (`DRIFT-BE-05`)**
   - Updated stale docstring line 7 from `00001..00027 (CURRENT_PG_SCHEMA_HEAD = 27)` to `00001..00029 (CURRENT_PG_SCHEMA_HEAD = 29)`.

5. **`api/tests/test_dashboards_znv_api.py`**
   - Added 4 regression tests:
     - `test_normalize_variables_preserves_znv_keys_and_bounds`
     - `test_long_template_key_instantiation_succeeds`
     - `test_import_replace_preserves_team_visibility_and_team_id`
     - `test_telegraf_widget_level_formula_promoted_into_queries`

## Verification

Command:
```bash
PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_znv_api.py api/tests/test_dashboard_formula.py api/tests/test_dashboard_query_phase61.py api/tests/test_dashboards_u13.py api/tests/test_dashboards_contract.py api/tests/test_schema_compat.py -q
```

Result: `87 passed, 6 warnings in 5.17s` (warnings are pre-existing upstream FastAPI/Starlette/OTel deprecations).

## Deviations from Plan

None — plan executed as scoped. Per caller instruction, `git commit` was not run (`commits: 0`).

## Security / Human Review Status

- All `[HUMAN REVIEW]` gates (`HR-D1..HR-D9`, including `HR-D4`, `HR-D5`, `HR-D6`) remain **NOT REVIEWED**.

## Self-Check: PASSED

- All 5 target files updated on disk.
- Full targeted pytest suite passed (`87 passed`).
- No `ui/` files touched, no packages installed, no `git commit` executed.
