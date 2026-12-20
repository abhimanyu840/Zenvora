---
phase: 19a-scale-gateway-design
plan: "06"
type: execute
wave: 5
depends_on:
  - "19a-04"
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
autonomous: false
requirements:
  - GW-04

estimate:
  tokens: 56000
  raw_tokens: 40000
  tasks: 2
  confidence: med

must_haves:
  truths:
    - "[HUMAN REVIEW] FastAPI /api/v1/traces uses Depends(get_telemetry_storage) (NOT request.app.state.clickhouse), enforces traces:read RBAC, masks PII in status_message, span_attrs, AND events_json string values via mask_pii, validates hex trace_id strictly, and returns 404 on cross-tenant lookup"
    - "Minimal read-only @zenvora/mfe-traces resolves cleanly via ui/vite.config.ts aliases (StyleX + Vite + Vitest) and ui/tsconfig.base.json paths, renders paginated trace list and CSS percentage-bar TraceWaterfall at /traces with parity i18n keys in both en.json and es.json, and introduces zero new npm dependencies"
  artifacts:
    - path: "api/app/routers/traces.py"
      provides: "Read-only /api/v1/traces list and waterfall endpoints with traces:read RBAC, PII masking, and tenant isolation"
      contains: "get_telemetry_storage"
    - path: "api/tests/test_traces_api.py"
      provides: "Unit tests covering list filtering, waterfall ordering, RBAC 403, invalid trace_id 422, cross-tenant 404, and mask_pii"
      contains: "test_"
    - path: "ui/packages/mfe-traces/src/TraceWaterfall.tsx"
      provides: "Zero-dep CSS percentage-bar span waterfall component"
      contains: "TraceWaterfall"
    - path: "ui/vite.config.ts"
      provides: "Alias entry for @zenvora/mfe-traces used by stylex.vite and resolve.alias"
      contains: "@zenvora/mfe-traces"
    - path: "ui/tsconfig.base.json"
      provides: "TypeScript path mapping for @zenvora/mfe-traces"
      contains: "@zenvora/mfe-traces"
  key_links:
    - from: "api/app/routers/traces.py"
      to: "api/app/storage.py"
      via: "Depends(get_telemetry_storage) calling list_traces and get_trace_spans"
    - from: "ui/packages/shell/src/router/AppRouter.tsx"
      to: "ui/packages/mfe-traces/src/index.ts"
      via: "lazy import('@zenvora/mfe-traces') resolved via ui/vite.config.ts and ui/tsconfig.base.json"
---

<objective>
Deliver the query API and minimal read-only UI half of the OTLP traces slice (`GW-04`): FastAPI `/api/v1/traces` (`Depends(get_telemetry_storage)`, `traces:read` RBAC, `mask_pii`, cross-tenant `404`, `test_traces_api.py`) and `@zenvora/mfe-traces` workspace (`TraceWaterfall` + `TraceExplorerView`) wired through `ui/vite.config.ts`, `ui/tsconfig.base.json`, `AppRouter.tsx`, `AppShell.tsx`, and `en.json`/`es.json`.

Purpose: Keep executor context comfortably sized (split from `19a-04-PLAN.md`) while delivering tenant-isolated trace queries and visualization with zero new Python or npm dependencies.
Output: FastAPI traces router + storage methods + RBAC + tests, `@zenvora/mfe-traces` workspace, Vite/TSConfig alias wiring, shell navigation/i18n wiring, and Vitest test.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md
@.planning/phases/19a-scale-gateway-design/19a-RESEARCH.md
@.planning/phases/19a-scale-gateway-design/19a-PATTERNS.md

@api/app/routers/logs.py
@api/app/storage.py
@api/app/rbac.py
@api/app/main.py
@api/tests/test_logs_u7.py
@ui/vite.config.ts
@ui/tsconfig.base.json
@ui/packages/mfe-logs/package.json
@ui/packages/mfe-logs/src/index.ts
@ui/packages/shell/src/router/AppRouter.tsx
@ui/packages/shell/src/layout/AppShell.tsx
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: [HUMAN REVIEW] FastAPI /api/v1/traces router, traces:read RBAC, PII masking, and tests</name>
  <files>api/app/rbac.py, api/app/storage.py, api/app/routers/traces.py, api/app/main.py, api/tests/test_traces_api.py</files>
  <read_first>
    - api/app/rbac.py (lines 1-45)
    - api/app/routers/logs.py (lines 1-130)
    - api/app/storage.py (lines 265-340, ClickHouseTelemetryStorage pattern)
    - api/app/main.py (lines 65-105)
    - api/tests/test_logs_u7.py
    - .planning/phases/19a-scale-gateway-design/19a-RESEARCH.md (Pitfall 2, Open Question 1)
  </read_first>
  <behavior>
    - `GET /api/v1/traces` returns paginated trace summaries scoped strictly to `auth.tenant_id`, supporting `service_name`, `status_code`, `min_duration_ms`, `window` (`15m|1h|6h|24h`), `limit` (`1..200`, default `50`), and `offset` (`>= 0`).
    - `GET /api/v1/traces/{trace_id}` validates `^[0-9a-fA-F]{16,32}$` (`422` on malformed), queries strictly `WHERE tenant_id = %(tenant_id)s AND trace_id = %(trace_id)s`, and returns `404` when missing or belonging to another tenant.
    - Both endpoints enforce `require_permission("traces:read")` and inject storage via `Depends(get_telemetry_storage)` (NEVER `request.app.state.clickhouse`).
    - `mask_pii` is applied to `status_message`, `span_attrs` string values, AND `events_json` string values on read (parsing JSON safely and masking recursively, with raw-string `mask_pii` fallback on malformed JSON), matching `api/app/routers/logs.py`.
  </behavior>
  <action>
Implement the read-only traces control-plane API (`[HUMAN REVIEW]` RBAC, cross-tenant `404`, and `mask_pii`, per D-17):
1. In `api/app/rbac.py`: add `"traces:read"` to `_VIEWER_PERMISSIONS` (inherited by `operator`, `auditor`, `admin`).
2. In `api/app/storage.py`: add `list_traces(...)` and `get_trace_spans(...)` methods on the `TelemetryStorage` protocol and `ClickHouseTelemetryStorage` querying `otel_traces` (from Plan `19a-04`) using parameterized `%(tenant_id)s` queries, `_run_bounded`, and `max_execution_time: 20` matching existing `query_logs` style.
3. Create `api/app/routers/traces.py` mirroring `api/app/routers/logs.py` (do NOT copy `flows.py:46`'s `request.app.state.clickhouse`!):
   - `router = APIRouter(prefix="/api/v1/traces", tags=["traces"])`.
   - `GET ""` (`list_traces`): filters by `auth.tenant_id`, optional `service_name`, `status_code`, `min_duration_ms`, `window`, `limit`, `offset`; returns Pydantic response model (`items`, `total` or `count`, `limit`, `offset`, `window`).
   - `GET "/{trace_id}"` (`get_trace`): strict regex check `^[0-9a-fA-F]{16,32}$` (return `422` on invalid); returns ordered span list (waterfall) with `mask_pii` applied to `status_message`, `span_attrs` string values, and `events_json` (mask string values recursively when valid JSON, or mask raw string as fallback); returns `404` when no spans exist for `(auth.tenant_id, trace_id)`.
4. Register `app.include_router(traces_router.router)` in `api/app/main.py`.
5. Create `api/tests/test_traces_api.py` mirroring `api/tests/test_logs_u7.py` covering list filtering, waterfall ordering, `traces:read` RBAC denial (`403`), invalid `trace_id` (`422`), cross-tenant `404`, and `mask_pii` redaction across all three fields (`status_message`, `span_attrs`, and `events_json`, including malformed `events_json` fallback).
  </action>
  <acceptance_criteria>
    - `api/app/routers/traces.py` uses `Depends(get_telemetry_storage)` and contains zero references to `app.state.clickhouse`.
    - Cross-tenant `trace_id` lookup returns `404`; malformed `trace_id` returns `422`; unauthenticated returns `401`.
    - `status_message`, `span_attrs` values, and `events_json` string values (with malformed JSON fallback) are all masked via `mask_pii` and verified in `api/tests/test_traces_api.py`.
    - `pytest api/tests/test_traces_api.py` and `ruff check` pass.
  </acceptance_criteria>
  <verify>
    <automated>$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_traces_api.py -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; api\.venv\Scripts\ruff.exe check api/app/rbac.py api/app/storage.py api/app/routers/traces.py api/app/main.py api/tests/test_traces_api.py</automated>
    <fails_when>Non-zero exit code from `pytest` (e.g., cross-tenant leak, missing `mask_pii`, RBAC bypass) or `ruff check` error.</fails_when>
  </verify>
  <done>FastAPI `/api/v1/traces` list + waterfall endpoints enforce `traces:read`, strict tenant isolation, and PII masking, passing pytest and ruff.</done>
</task>

<task type="auto">
  <name>Task 2: Minimal read-only @zenvora/mfe-traces UI viewer, Vite/TSConfig aliases, /traces route, and en/es i18n parity</name>
  <files>ui/vite.config.ts, ui/tsconfig.base.json, ui/packages/mfe-traces/package.json, ui/packages/mfe-traces/src/index.ts, ui/packages/mfe-traces/src/tracesApi.ts, ui/packages/mfe-traces/src/traces.stylex.ts, ui/packages/mfe-traces/src/TraceWaterfall.tsx, ui/packages/mfe-traces/src/TraceExplorerView.tsx, ui/packages/mfe-traces/src/TraceExplorerView.test.tsx, ui/packages/shell/src/router/AppRouter.tsx, ui/packages/shell/src/layout/AppShell.tsx, ui/packages/shell/src/i18n/en.json, ui/packages/shell/src/i18n/es.json</files>
  <read_first>
    - ui/vite.config.ts (lines 14-50, `aliases` used by `stylex.vite` at line 39 and `resolve.alias` at line 48)
    - ui/tsconfig.base.json (lines 20-37, `compilerOptions.paths`)
    - ui/packages/mfe-logs/package.json
    - ui/packages/mfe-logs/src/index.ts
    - ui/packages/mfe-logs/src/logsApi.ts (lines 220-255)
    - ui/packages/mfe-logs/src/logs.stylex.ts (lines 1-30)
    - ui/packages/mfe-logs/src/LogExplorerView.test.tsx (lines 1-45)
    - ui/packages/shell/src/router/AppRouter.tsx (lines 35-65 and Route mount block)
    - ui/packages/shell/src/layout/AppShell.tsx (lines 125-160)
    - ui/packages/shell/src/i18n/en.json (lines 1-50)
    - ui/packages/shell/src/i18n/es.json (lines 1-50)
  </read_first>
  <action>
Create the minimal read-only `@zenvora/mfe-traces` workspace mirroring `ui/packages/mfe-logs/` and register its aliases (zero new npm dependencies, per D-17; deferred: sampling, service graphs, exemplars, trace-to-log correlation):
1. Register module aliases so `@zenvora/mfe-traces` resolves in TypeScript, Vite, StyleX, and Vitest:
   - In `ui/vite.config.ts` (`aliases` object, lines 14-31, shared by `stylex.vite` at line 39 and `resolve.alias` at line 48): add `'@zenvora/mfe-traces': fromRoot('./packages/mfe-traces/src/index.ts')`.
   - In `ui/tsconfig.base.json` (`compilerOptions.paths`, lines 20-37): add `"@zenvora/mfe-traces": ["packages/mfe-traces/src/index.ts"]`.
2. Create `ui/packages/mfe-traces/package.json` (`@zenvora/mfe-traces`, `private: true`, `"type": "module"`, `"main": "./src/index.ts"`, `"types": "./src/index.ts"` — no `echarts`, no `@microsoft/fetch-event-source`).
3. Create `src/index.ts` exporting `TraceExplorerView`, `TraceWaterfall`, `fetchTraces`, `fetchTraceById`, and types.
4. Create `src/tracesApi.ts` calling `GET /api/v1/traces` and `GET /api/v1/traces/{traceId}` via existing `apiFetch` helper from `@zenvora/shell`.
5. Create `src/traces.stylex.ts` using `@stylexjs/stylex` and `tokens` from `@zenvora/design-system/tokens.stylex`.
6. Create `src/TraceWaterfall.tsx`: pure CSS percentage-bar waterfall computing span offset and width relative to trace `[minStart, maxEnd]`, indenting spans by `parent_span_id` depth, color-coding `ERROR` status vs normal, and showing span name/service/duration (`ms`). Strictly read-only.
7. Create `src/TraceExplorerView.tsx`: service/status/window filters, paginated trace table, click row to fetch and render `TraceWaterfall`, plus clean loading/empty/error states using `t(...)` i18n keys.
8. Wire into `ui/packages/shell/`:
   - `AppRouter.tsx`: add lazy `TraceExplorerView` import from `@zenvora/mfe-traces` and mount `/traces` route.
   - `AppShell.tsx`: add `traces` entry to `NAV_ITEMS` reusing existing icon `'topology'` (no `Icon.tsx` change needed), `labelKey: 'nav.traces'`, `roles: ALL_ROLES`, `keywords: ['traces', 'otel', 'spans', 'waterfall']`.
   - Add matching clean, non-empty i18n keys (`nav.traces` and `traces.*`) to **both** `en.json` and `es.json` (must pass `ui/scripts/lint-i18n-content.mjs`).
9. Create `src/TraceExplorerView.test.tsx` covering trace list render, row selection loading `TraceWaterfall`, empty state, and error state.
  </action>
  <acceptance_criteria>
    - `ui/vite.config.ts` and `ui/tsconfig.base.json` both map `@zenvora/mfe-traces` to `packages/mfe-traces/src/index.ts`.
    - `ui/package.json` and `ui/package-lock.json` have zero new dependencies.
    - `/traces` lazy route and `nav.traces` sidebar item are registered in `AppRouter.tsx` and `AppShell.tsx`.
    - Both `en.json` and `es.json` have parity `nav.traces` and `traces.*` keys with zero banned/empty strings.
    - `npm --prefix ui test -- TraceExplorerView` and `npm --prefix ui run lint` pass.
  </acceptance_criteria>
  <verify>
    <automated>npm --prefix ui test -- TraceExplorerView; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm --prefix ui run lint</automated>
    <fails_when>Non-zero exit code from `vitest`, unresolved `@zenvora/mfe-traces` alias, TypeScript `tsc --noEmit` error, or `lint-i18n-content.mjs` violation.</fails_when>
  </verify>
  <done>Read-only `@zenvora/mfe-traces` resolves across Vite/StyleX/TS/Vitest, renders trace list + CSS waterfall at `/traces`, and passes Vitest + UI lint.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| API client → `GET /api/v1/traces*` | Tenant-scoped read queries returning potentially sensitive span attributes |
| Browser → `@zenvora/mfe-traces` | Renders untrusted span names, messages, and attributes from telemetry |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-16 | Information Disclosure | `api/app/routers/traces.py` | high | mitigate | `[HUMAN REVIEW]` Enforce `traces:read` RBAC, parameterized `tenant_id` queries via `Depends(get_telemetry_storage)`, return `404` on cross-tenant `trace_id`, validate hex `trace_id` regex (`422`), and apply `mask_pii` on `status_message`, `span_attrs` values, and `events_json` string values (with raw-string fallback on malformed JSON). |
| T-19a-17 | Tampering | `ui/packages/mfe-traces/src/TraceWaterfall.tsx` | low | mitigate | React escapes all rendered span names/messages/attrs as text (zero `dangerouslySetInnerHTML`), strictly read-only UI. |
</threat_model>

<artifacts_produced>
## Artifacts this plan produces
- New files: `api/app/routers/traces.py`, `api/tests/test_traces_api.py`, `ui/packages/mfe-traces/{package.json,src/{index.ts,tracesApi.ts,traces.stylex.ts,TraceWaterfall.tsx,TraceExplorerView.tsx,TraceExplorerView.test.tsx}}`.
- Modified files: `api/app/rbac.py`, `api/app/storage.py`, `api/app/main.py`, `ui/vite.config.ts`, `ui/tsconfig.base.json`, `ui/packages/shell/src/router/AppRouter.tsx`, `ui/packages/shell/src/layout/AppShell.tsx`, `ui/packages/shell/src/i18n/{en,es}.json`.
- New routes/permissions: FastAPI `GET /api/v1/traces` & `GET /api/v1/traces/{trace_id}`, RBAC permission `traces:read`, UI route `/traces`.
</artifacts_produced>

<verification>
- `api/tests/test_traces_api.py` and `ruff check` pass.
- `npm --prefix ui test -- TraceExplorerView` and `npm --prefix ui run lint` pass.
- Human security review gate flagged for `[HUMAN REVIEW]` task (RBAC/`mask_pii`/cross-tenant `404`).
</verification>

<success_criteria>
- Tenant-isolated FastAPI `/api/v1/traces` endpoints and read-only `@zenvora/mfe-traces` UI viewer are wired end-to-end on top of Plan `19a-04` with zero new external dependencies.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-06-SUMMARY.md` when done.
</output>
