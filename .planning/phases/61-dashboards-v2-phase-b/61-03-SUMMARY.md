---
phase: 61
plan: 03
status: complete
requirements: [DB4-02, DB4-03, DB4-05, DB5-01]
security_review: "[HUMAN REVIEW] HR-D2, HR-D4, HR-D5, HR-D9 — NOT REVIEWED"
baseline_commit: de4e111
completed: 2026-12-29
commits: 0
---

# Phase 61 Plan 03: `.znv` Export / Import Preview / Import API & `TemplateSource` Loader Summary

Implemented the pluggable `TemplateSource` loader, canonical 13-type `WidgetType`, `PostgresDashboardsStore` SQL updates for `schema_version`/`template_version`/`znv_id`, pure non-mutating `upgrade_v1_to_v2()`, kiosk operational-panel exclusion, and the isolated `dashboards_znv` sub-router for `.znv` export, import preview, import commit, and template instantiation. Updated `api/tests/test_schema_compat.py:25` (`CURRENT_PG_SCHEMA_HEAD == 29`). No `ui/` files modified, no packages installed, no `git commit` run, and no `[HUMAN REVIEW]` gate marked approved.

## Files Created / Modified

**Created:**
- `api/app/services/template_source.py` — `TemplateSource` protocol (`list_templates`, `get_template`), `ZnvTemplateEntry` (with `to_template_dict()`), and `FilesystemTemplateSource` reading `dashboards/builtin/*.znv` (returns `[]` cleanly when missing/empty, validates via `znv_format.validate_znv_document`, logs error and skips invalid files, hides `requires.sources: ["influx-telegraf"]` unless `include_hidden=True`).
- `api/app/routers/dashboards_znv.py` — isolated sub-router mounted strictly before `/{dashboard_id}` in `dashboards.py`:
  - `GET /api/v1/dashboards/{dashboard_id}/export?portable=true|false` (`dashboards:read` + `_can_view_dashboard`; audited `dashboard.export`; strips `tenant_id`, `owner_id`, `owner_label`, `team_id`, `visibility`, kiosk tokens, share links, version history, and secrets; `portable=true` replaces concrete host IDs/hostnames with `$host_id` and sets `X-Znv-Portable-Changes` JSON header; sets `Content-Disposition: attachment; filename="<slug>-<date>.znv"`).
  - `POST /api/v1/dashboards/import/preview` (`dashboards:write` — `operator`/`admin`; raw body `<= 1 MiB` pre-parse returning structured `422`; in-process `10 req/min/user` rate limit returning `429` with `Retry-After`; rejects untrusted `zenvora.builtin.*`; warns on `min_app_version > app_version`; reports `origin`, `signature_status`, `missing_metrics`, and same-tenant `znv_id` conflict; saves nothing).
  - `POST /api/v1/dashboards/import?conflict_mode=copy|replace|cancel` (`dashboards:write`; `10 req/min/user` rate limit; audited `dashboard.import`; `copy` default, `replace` requiring same-tenant `znv_id` + `_can_edit_dashboard` + version history row via `update_dashboard`, `cancel` returning `409` on conflict; saves `visibility='private'`, `schema_version=2`; ignores foreign tenant/owner/team/visibility fields).
  - `POST /api/v1/dashboards/templates/{template_id}/instantiate` (`dashboards:write`; audited `dashboard.template.instantiate`; creates private v2 copy recording `template_key` and `template_version` without modifying source template).
- `api/tests/test_dashboards_znv_api.py` — 10 test functions (13 collected cases with parametrization) covering route ordering before `/{dashboard_id}`, RBAC matrix across live roles (`viewer`/`auditor`/`operator`/`admin`), cross-tenant `404` on export/replace, export leak stripping & `$host_id` portabilization, hostile payloads (`> 1 MiB`, `zenvora.builtin.*`, duplicate JSON keys, tampered SHA-256), preview/conflict modes/rate limiting (`429`), `FilesystemTemplateSource` empty/invalid/hidden merging, template instantiation, `upgrade_v1_to_v2` non-mutation, and kiosk operational-panel exclusion.

**Modified:**
- `api/app/routers/dashboards.py` —
  - Updated `WidgetType` to the canonical 13-type union (`chart`, `table`, `number`, `health_list`, `problem_list`, `text`, `gauge`, `bar_gauge`, `alerts_list`, `logs_panel`, `slo_panel`, `heatmap`, `status_grid`).
  - Added `template_version` and `znv_id` (optional) to `DashboardCreateRequest` and `schema_version`, `template_version`, `znv_id` to `DashboardItem` (reusing existing `template_key`).
  - Added pure `upgrade_widget_v1_to_v2()` and `upgrade_v1_to_v2()` (`timeseries→chart`, `stat→number`, non-mutating on read).
  - Updated `_row_to_dashboard` (backwards-compatible with 15-element legacy tuples) and `PostgresDashboardsStore` SQL statements (`list_dashboards`, `get_dashboard`, `create_dashboard`, `update_dashboard`, `restore_version`, plus new `get_dashboard_by_znv_id`). Writes explicitly persist `schema_version = 2` on `dashboards` and `dashboard_versions`.
  - Merged `TemplateSource` entries into `GET /api/v1/dashboards/templates` alongside Phase 60's 3 `DASHBOARD_TEMPLATES`.
  - Applied `upgrade_v1_to_v2()` on `list_dashboards`, `get_dashboard`, and `get_kiosk_dashboard_snapshot` (which also strips `alerts_list`, `logs_panel`, `slo_panel`).
  - Mounted `dashboards_znv.router` strictly before `GET /api/v1/dashboards/{dashboard_id}`.
- `api/tests/test_schema_compat.py:25` — updated assertion `CURRENT_PG_SCHEMA_HEAD == 27` → `29`.

## Verification Results

1. `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_znv_api.py api/tests/test_dashboards_u13.py api/tests/test_schema_compat.py -q`
   ```
   37 passed, 6 warnings in 4.23s
   ```
2. `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_dashboards_contract.py -q`
   ```
   6 passed, 1 warning in 0.52s
   ```

## Deviations from Plan

- **Included `api/tests/test_schema_compat.py:25` update** (`27` → `29`) as explicitly requested in dispatch prompt.
- **Route ordering test** inspected `r.original_router.routes` for FastAPI's `_IncludedRouter` wrapper.

## `[HUMAN REVIEW]` Gates (All Remain NOT REVIEWED)

- `HR-D2` (`.znv` validator and import path, limits, hostile fixtures, no code/HTML/SQL): **NOT REVIEWED**
- `HR-D4` (Export contents, zero tenant/user/token/secret leakage, `portable` behavior): **NOT REVIEWED**
- `HR-D5` (New API endpoints: RBAC, tenancy, rate limits, audit, error envelope): **NOT REVIEWED**
- `HR-D9` (Cache keys and batch endpoint, inherited from Phase 60): **NOT REVIEWED**

## Self-Check: PASSED

- Created files exist on disk: `api/app/services/template_source.py`, `api/app/routers/dashboards_znv.py`, `api/tests/test_dashboards_znv_api.py`, `.planning/phases/61-dashboards-v2-phase-b/61-03-SUMMARY.md`.
- Modified files: `api/app/routers/dashboards.py`, `api/tests/test_schema_compat.py`.
- Both pytest verification commands exited 0 with output captured above.
- No `ui/` files touched by Plan 61-03; no packages installed; no `git commit` run; no `[HUMAN REVIEW]` gate marked approved.
