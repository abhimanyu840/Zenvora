---
phase: 19a-scale-gateway-design
plan: "06"
status: complete
subsystem: otlp-traces-api-and-ui
tags: [otlp, traces, fastapi, rbac, pii-masking, tenant-isolation, react, stylex, i18n, human-review]
requires:
  - "19a-04"
provides:
  - "[HUMAN REVIEW] FastAPI read-only /api/v1/traces list and /{trace_id} waterfall endpoints using Depends(get_telemetry_storage), traces:read RBAC, strict hex trace_id validation (422), identical 404 on cross-tenant/missing, and mask_pii across status_message, span_attrs, resource_attrs, and events_json (with malformed JSON fallback)"
  - "traces:read RBAC permission added to _VIEWER_PERMISSIONS (inherited by operator, auditor, admin)"
  - "ClickHouseTelemetryStorage.list_traces and get_trace_spans querying otel_traces with parameterized %(tenant_id)s queries, pooled _get_client() (max_execution_time=20), _run_bounded semaphore, and LIMIT 2000 span cap"
  - "Minimal read-only @zenvora/mfe-traces workspace (TraceExplorerView + zero-dep CSS percentage-bar TraceWaterfall + tracesApi + StyleX styles + Vitest tests)"
  - "Alias wiring in ui/vite.config.ts and ui/tsconfig.base.json, lazy /traces route in AppRouter.tsx, nav.traces sidebar item in AppShell.tsx, and parity nav.traces/pages.traces/traces.* keys in en.json and es.json"
affects:
  - api/app/rbac.py
  - api/app/storage.py
  - api/app/routers/traces.py
  - api/app/main.py
  - api/tests/test_traces_api.py
  - ui/vite.config.ts
  - ui/tsconfig.base.json
  - ui/packages/mfe-traces
  - ui/packages/shell
files_modified:
  - api/app/rbac.py
  - api/app/storage.py
  - api/app/routers/traces.py
  - api/app/main.py
  - api/tests/test_traces_api.py
  - ui/vite.config.ts
  - ui/tsconfig.base.json
  - ui/packages/mfe-traces/package.json
  - ui/packages/mfe-traces/src/index.ts
  - ui/packages/mfe-traces/src/tracesApi.ts
  - ui/packages/mfe-traces/src/traces.stylex.ts
  - ui/packages/mfe-traces/src/TraceWaterfall.tsx
  - ui/packages/mfe-traces/src/TraceExplorerView.tsx
  - ui/packages/mfe-traces/src/TraceExplorerView.test.tsx
  - ui/packages/shell/src/router/AppRouter.tsx
  - ui/packages/shell/src/layout/AppShell.tsx
  - ui/packages/shell/src/i18n/en.json
  - ui/packages/shell/src/i18n/es.json
commits: []
plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
verification:
  traces_api_pytest: "PASS (api\\.venv\\Scripts\\python.exe -m pytest api/tests/test_traces_api.py -q -> 10 passed, 2 warnings in 1.79s)"
  logs_api_regression_pytest: "PASS (api\\.venv\\Scripts\\python.exe -m pytest api/tests/test_logs_u7.py -q -> 9 passed, 2 warnings in 1.81s)"
  api_ruff_check: "PASS (api\\.venv\\Scripts\\ruff.exe check api/app/rbac.py api/app/storage.py api/app/routers/traces.py api/app/main.py api/tests/test_traces_api.py -> All checks passed!)"
  ui_vitest_traces: "PASS (npm --prefix ui test -- TraceExplorerView -> 1 passed, 3 tests passed in 2.69s)"
  ui_lint_tsc_and_i18n: "PASS (npm --prefix ui run lint -> tsc --noEmit exited 0; i18n content lint passed)"
  ui_build: "PASS (npm --prefix ui run build -> tsc -b && vite build -> 1440 modules transformed, built in 8.91s, exit 0)"
  clickhouse_state_ref_check: "PASS (Select-String 'app\\.state\\.clickhouse' in api/app/routers/traces.py -> 0 matches)"
  i18n_parity_check: "PASS (en.json and es.json have matching 34 traces.* keys plus nav.traces and pages.traces.{title,description})"
  dependency_manifests: "UNCHANGED_BY_PLAN (pre-existing baseline diff only: api/pyproject.toml 4+/-, ui/package.json 2+/-, ui/package-lock.json 86+/-; 0 new Python or npm dependencies added)"
  live_clickhouse_query_check: "SKIPPED (no live ClickHouse server exercised in unit tests; parameterized SQL verified structurally against storage/clickhouse/migrations/00004_otel_traces.sql)"
deviations:
  - "Commits held (commits: []): baseline HEAD is ad2a0f7 on main; pre-existing and Wave 1-4 uncommitted edits were left cleanly intact in the working tree."
  - "Switched status.HTTP_422_UNPROCESSABLE_ENTITY to status.HTTP_422_UNPROCESSABLE_CONTENT in api/app/routers/traces.py to eliminate 4 StarletteDeprecationWarning messages during pytest."
  - "Extended mask_pii in api/app/routers/traces.py to also mask resource_attrs string values and root_span_name in list responses (in addition to status_message, span_attrs, and events_json with malformed JSON fallback)."
  - "Added case '/traces': return t('pages.traces.title') in ui/packages/shell/src/layout/AppShell.tsx alongside the NAV_ITEMS entry so document/header title matches the /traces route."
  - "Did not edit STATE.md or ROADMAP.md per execution contract (both were already modified prior to this session)."
human_review_items:
  - "Task 1 / T-19a-16 [HUMAN REVIEW] `api/app/routers/traces.py`: Confirm Depends(get_telemetry_storage) injection (zero app.state.clickhouse usage), require_permission('traces:read') enforcement on both routes, strict ^[0-9a-fA-F]{16,32}$ trace_id validation (422), identical 404 response for missing and cross-tenant trace_id, and recursive mask_pii redaction across status_message, span_attrs, resource_attrs, root_span_name, and events_json (including malformed JSON raw-string fallback)."
  - "Task 1 [HUMAN REVIEW] `api/app/rbac.py`: Confirm granting 'traces:read' in _VIEWER_PERMISSIONS (inherited by operator, auditor, admin)."
  - "Task 1 [HUMAN REVIEW] `api/app/storage.py`: Confirm ClickHouseTelemetryStorage.list_traces and get_trace_spans enforce parameterized tenant_id = %(tenant_id)s scoping, _run_bounded semaphore, max_execution_time=20 via pooled _get_client(), and LIMIT 2000 span cap."
metrics:
  tasks_completed: 2
  tasks_total: 2
  completed_date: "2026-12-20"
---

# Phase 19a Plan 06: OTLP Traces Query API & Read-Only UI Summary

**Implemented the query API and minimal read-only UI half of the OTLP traces slice (`GW-04`, decision `D-17`): FastAPI `/api/v1/traces` (`Depends(get_telemetry_storage)`, `traces:read` RBAC, `mask_pii`, cross-tenant `404`, `test_traces_api.py`) and zero-new-dependency `@zenvora/mfe-traces` (`TraceWaterfall` + `TraceExplorerView`) wired through `ui/vite.config.ts`, `ui/tsconfig.base.json`, `AppRouter.tsx`, `AppShell.tsx`, and `en.json`/`es.json`.**

## Tasks Completed

1. **Task 1 (TDD) — `[HUMAN REVIEW]` FastAPI `/api/v1/traces` router, `traces:read` RBAC, PII masking, and tests**
   - Verified TDD RED (`ImportError: cannot import name 'TraceListResult' from 'app.storage'`).
   - Added `"traces:read"` to `_VIEWER_PERMISSIONS` in `api/app/rbac.py` (line 18; inherited by `operator`, `auditor`, `admin`).
   - Added `TraceSummary`, `TraceSpan`, `TraceListResult`, `TelemetryStorage` protocol methods (`list_traces`, `get_trace_spans`), and `ClickHouseTelemetryStorage` implementations in `api/app/storage.py` using pooled `_get_client()` (`max_execution_time=20`), `_run_bounded`, parameterized `%(tenant_id)s` queries against `otel_traces`, `LIMIT 2000` span cap, and bounded `limit`/`offset`.
   - Created `api/app/routers/traces.py` using `Depends(require_permission("traces:read"))` and `Depends(get_telemetry_storage)` (zero `app.state.clickhouse` references):
     - `GET /api/v1/traces`: filters by `auth.tenant_id`, optional `service_name`, `status_code` (`OK|ERROR|UNSET`, `422` otherwise), `min_duration_ms` (`>= 0`), `window` (`15m|1h|6h|24h`), `limit` (`1..200`, default `50`), `offset` (`>= 0`); returns `tenant_id`, `window`, `limit`, `offset`, `total`, `count`, `items` (with `root_span_name` PII-masked).
     - `GET /api/v1/traces/{trace_id}`: strict `^[0-9a-fA-F]{16,32}$` regex check (`422` on invalid), lowercases hex to match gateway encoding, returns identical `404` for missing or cross-tenant traces, sorts spans chronologically `(start_time, span_id)`, and applies `mask_pii` across `status_message`, `span_attrs`, `resource_attrs`, and `events_json` recursively (falling back to raw-string `mask_pii` on malformed JSON).
   - Registered `traces_router.router` in `api/app/main.py`.
   - Created `api/tests/test_traces_api.py` covering filtering/pagination/tenant binding, invalid status/limit `422`, chronological waterfall ordering + `mask_pii` across `status_message`/`span_attrs`/`resource_attrs`/`events_json`, malformed `events_json` fallback, invalid `trace_id` `422` (3 cases), cross-tenant & missing `404` parity, RBAC `403`, and unauthenticated `401`.

2. **Task 2 — Minimal read-only `@zenvora/mfe-traces` UI viewer, Vite/TSConfig aliases, `/traces` route, and `en`/`es` i18n parity**
   - Registered `@zenvora/mfe-traces` in `ui/vite.config.ts` (`aliases` shared by `stylex.vite` and `resolve.alias`) and `ui/tsconfig.base.json` (`compilerOptions.paths`).
   - Created `ui/packages/mfe-traces/`: `package.json` (zero new npm deps; no `echarts`, no `@microsoft/fetch-event-source`), `src/index.ts`, `src/tracesApi.ts` (reusing `apiFetch` from `@zenvora/shell`), `src/traces.stylex.ts` (using `@zenvora/design-system/tokens.stylex`), `src/TraceWaterfall.tsx` (zero-dep CSS percentage-bar waterfall with cycle-safe parent-child indentation capped at depth `16`, `ERROR`/`OK`/normal color coding, plain-text React-escaped telemetry rendering, zero `dangerouslySetInnerHTML`), `src/TraceExplorerView.tsx` (service/status/window filters, paginated table, row-click waterfall fetch, loading/empty/error states), and `src/TraceExplorerView.test.tsx`.
   - Wired lazy `TraceExplorerView` at `/traces` in `ui/packages/shell/src/router/AppRouter.tsx`, added `traces` entry to `NAV_ITEMS` (reusing existing `'topology'` icon) and `case '/traces':` title mapping in `ui/packages/shell/src/layout/AppShell.tsx`, and added parity `nav.traces`, `pages.traces.{title,description}`, and `traces.*` (34 keys) in both `ui/packages/shell/src/i18n/en.json` and `ui/packages/shell/src/i18n/es.json`.

## Verification Output Summary

- `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_traces_api.py -q` → **PASS** (`10 passed, 2 warnings in 1.79s`).
- `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_logs_u7.py -q` → **PASS** (`9 passed, 2 warnings in 1.81s`).
- `api\.venv\Scripts\ruff.exe check api/app/rbac.py api/app/storage.py api/app/routers/traces.py api/app/main.py api/tests/test_traces_api.py` → **PASS** (`All checks passed!`).
- `npm --prefix ui test -- TraceExplorerView` → **PASS** (`Test Files 1 passed (1)`, `Tests 3 passed (3)`, `2.69s`).
- `npm --prefix ui run lint` (`tsc --noEmit && node scripts/lint-i18n-content.mjs`) → **PASS** (`exit 0`, `i18n content lint passed (C:\Users\abhim\code_playground\Zenvora\ui\packages\shell\src\i18n\en.json).`).
- `npm --prefix ui run build` (`tsc -b && vite build`) → **PASS** (`1440 modules transformed`, `built in 8.91s`, `exit 0`).
- `Select-String -Path "api/app/routers/traces.py" -Pattern "app\.state\.clickhouse"` → **0 matches**.
- Node i18n parity check on `en.json` vs `es.json` → **PASS** (34 matching `traces.*` keys + `nav.traces` + `pages.traces.{title,description}`).
- `git diff --stat api/pyproject.toml ui/package.json ui/package-lock.json` → symmetric pre-existing baseline diff only (`4+/-`, `2+/-`, `86+/-`); zero new dependencies added.
- Live ClickHouse query execution → **SKIPPED** (no live ClickHouse server targeted by unit tests; SQL columns match `storage/clickhouse/migrations/00004_otel_traces.sql`).

## Deviations from Plan

1. **Commits held (`commits: []`):** Baseline HEAD is `ad2a0f7` on `main`; all pre-existing and Wave 1–4 uncommitted edits were left cleanly intact in the working tree.
2. **`HTTP_422_UNPROCESSABLE_CONTENT`:** Replaced deprecated `status.HTTP_422_UNPROCESSABLE_ENTITY` in `api/app/routers/traces.py` to remove 4 Starlette deprecation warnings.
3. **Broader PII masking:** In addition to `status_message`, `span_attrs`, and `events_json` (with malformed JSON raw-string fallback), `api/app/routers/traces.py` also masks `resource_attrs` string values and `root_span_name` on list responses.
4. **Page title switch entry:** Added `case '/traces': return t('pages.traces.title');` in `ui/packages/shell/src/layout/AppShell.tsx` alongside the `NAV_ITEMS` entry.
5. **No `STATE.md` / `ROADMAP.md` edits:** Left untouched per execution contract.

## Human Review Items

- **`api/app/routers/traces.py` (`T-19a-16` `[HUMAN REVIEW]`):** Verify `Depends(get_telemetry_storage)` (zero `app.state.clickhouse`), `require_permission("traces:read")`, strict `^[0-9a-fA-F]{16,32}$` `trace_id` validation (`422`), identical `404` on cross-tenant/missing `trace_id`, and recursive `mask_pii` redaction across `status_message`, `span_attrs`, `resource_attrs`, `root_span_name`, and `events_json` (plus malformed JSON fallback).
- **`api/app/rbac.py` (`[HUMAN REVIEW]`):** Verify `"traces:read"` granted in `_VIEWER_PERMISSIONS` (inherited by `operator`, `auditor`, `admin`).
- **`api/app/storage.py` (`[HUMAN REVIEW]`):** Verify parameterized `tenant_id = %(tenant_id)s` scoping, `_run_bounded` semaphore, `max_execution_time=20` via pooled `_get_client()`, and `LIMIT 2000` span cap on `list_traces` / `get_trace_spans`.
- *(Prior open human review items from Waves 1–4 remain pending: `gateway/internal/live/valkey.go`, `gateway/internal/auth/bearer.go`, `gateway/internal/live/hub.go`, `storage/writer/traces_writer.go`, `gateway/internal/otlp/traces.go`.)*

## Known Stubs

None. Stub scan across `api/app/routers/traces.py`, `api/tests/test_traces_api.py`, and `ui/packages/mfe-traces/src/*.{ts,tsx}` returned zero `TODO`/`FIXME`/`coming soon`/`not available`/`dangerouslySetInnerHTML`/`app.state.clickhouse` hits (only the HTML input `placeholder={t('traces.filters.servicePlaceholder')}`).

## Self-Check: PASSED

- All 18 planned files exist on disk and are accounted for in `git status --short`.
- Zero new Python or npm dependencies added.
- `STATE.md` and `ROADMAP.md` were not edited by this plan.
