# Phase 61 Context — Dashboards v2 (Phase B: `.znv` Portability, Formulas, Rich Widgets, Migration `00029` & Full Built-in Set)

**Date:** 2026-12-30
**Baseline commit:** `de4e111` (`docs(planning): register and commit Phase 60 plans and summaries`)
**Source spec:** `docs/designs/60-dahboard-modifications.md` (Sections 2–13)
**Prior phase:** Phase 60 (`60-dashboards-v2-phase-a`, `9586457..de4e111`, automated checks `4/4` pass in `60-UAT.md`; live stack UAT pending)
**Status:** Discussed & locked (`[HUMAN REVIEW]` required for migration `00029`, `.znv` validator/import/export/signing, formula engine, and new API endpoints — none approved)

## Problem Statement

Phase 60 established batched query execution (`POST /api/v1/dashboards/query`), `@zenvora/metric-kit`, multi-series charts, and 3 initial built-ins, but dashboards remain non-portable JSON rows tied to one tenant DB without schema versioning, cross-query formulas, dual y-axes, comparison overlays, operational panels, or the remaining 5 built-in dashboards.

## Objective

Complete the second half of Dashboards v2 on top of Phase 60's bug fixes, batched query endpoint (`POST /api/v1/dashboards/query`), `@zenvora/metric-kit`, multi-series/Top N charts, and 3 initial built-ins:
1. Portable **`.znv` v1** JSON envelope format, Draft 2020-12 schema, export/import preview & conflict handling, and `scripts/znv` CLI.
2. Reversible Postgres migration **`00029`** (`schema_version`, `template_version`, nullable `znv_id`, reusing existing `template_key`, RLS preserved).
3. Bounded **formula engine**, **dual y-axis**, **compare to previous period**, **min/max bands**, and **annotations** (problems, alerts, changes).
4. New widgets: **Gauge / Bar gauge**, **Alerts list**, **Logs panel**, **SLO / service health**, **Fleet Heatmap**, and **Status Grid** (`1,000`-server virtualized/aggregated — data-path decision open under Escalated `M-1`).
5. All **5 remaining built-in dashboards** (`Storage Capacity`, `Platform Health`, `Windows Server`, `Network Devices`, and hidden `Telegraf Host Overview` guarded by `requires.sources: ["influx-telegraf"]`).

## Reusable Assets (verified on disk)

- **Existing Phase 60 dashboard API:** `api/app/routers/dashboards.py` (`GET /api/v1/dashboards/templates`, `POST /api/v1/dashboards/query`, full CRUD, versions, restore, kiosk tokens).
- **Existing batched query engine:** `api/app/dashboard_query.py` (`execute_dashboard_batch_query`, `build_promql_from_structured`, `normalize_promql_ast`, tenant-scoped cache, per-tenant concurrency limiter).
- **Existing contracts directory:** `contracts/v1/` (17 existing `.v1.schema.json` Draft 2020-12 schemas; no `znv` schema yet).
- **Existing migrations:** `storage/postgres/migrations/00001..00028` (`00028_grant_goose_db_version_select.sql` is latest; **`00029`** is next).
- **Existing UI package:** `ui/packages/mfe-dashboards/src/` (12 `.ts`/`.tsx` source files plus `README.md` and `__tests__/`; `DashboardWidgetCard.tsx`, `DashboardModals.tsx`, `DashboardGridCanvas.tsx`, `SafeTextRenderer.tsx`, `exportUtils.ts`, `dashboardsApi.ts`).
- **Existing sanitization & ReDoS helpers:** `api/app/promql/parser.py:37-146` (`validate_regex`), `ui/packages/mfe-dashboards/src/SafeTextRenderer.tsx:86-93` (`isAllowedLinkHref`), `ui/packages/mfe-dashboards/src/exportUtils.ts:60-70` (`sanitizeFilename`).
- **Shared pickers & catalog:** `@zenvora/metric-kit` (`ui/packages/metric-kit/`, zero cross-MFE imports enforced by `ui/scripts/check-mfe-boundaries.mjs`).
- **Chart themes:** `ui/packages/design-system/src/charts/chartTheme.ts`.

## Locked Decisions

### 1. Portability — Full `.znv` v1 Envelope (Optional Signing) `[HUMAN REVIEW: HR-D2..HR-D5]`
- **Format:** UTF-8 JSON with `.znv` extension containing fields `znv: "1"`, `kind: "dashboard"`, `id` (`kebab-case` for built-ins), `title`, `description`, `version`, `min_app_version`, `tags`, `requires: { metrics, sources }`, `variables`, `time`, `widgets`, `integrity: { sha256, signature? }`.
- **Canonical serialization (SHA-256 & signing):** `json.dumps(body_excluding_integrity_digest, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")`. Reject duplicate JSON keys on load using `json.loads(..., object_pairs_hook=reject_duplicate_keys)`.
- **Schema & fixtures:** Draft 2020-12 schema at `contracts/v1/znv-dashboard.v1.schema.json` (matching all 17 existing `*.v1.schema.json` files). Runtime API validation uses **Pydantic v2** (already pinned in `api/requirements.txt:3`) plus stdlib `object_pairs_hook` — **no** runtime `jsonschema` dependency; `jsonschema` stays strictly in CI/contract tests. Hostile & valid conformance fixtures live under `tests/contracts/fixtures/v1/znv/` (peer directory to `positive/`/`negative/`/`vendors/`, including `valid_minimal.znv`, oversized `> 1 MiB`, deep nesting `> 12`, duplicate keys, unknown fields, wrong version, tampered hash, bad signature, XSS strings, catastrophic regex, secret leak, `25` widgets).
- **Limits (single source of truth imported from `api/app/dashboard_query.py:34-39`):** `1 MiB` raw byte size (checked pre-parse on HTTP import), `24` widgets, `4` queries/widget, `20` series/chart, `20` variables, `10,000` char text widget, nesting depth `12`, regex validated by reusing `api/app/promql/parser.py:validate_regex` (`256`-char cap, rejects backreferences/nested quantifiers), Unicode `NFC`-normalized strings without control characters. Raising runtime limits above `24 / 4 / 20` is deferred until ClickHouse `LIMIT`/timeout enforcement and load benchmarks are landed.
- **Signing:** Ed25519 signature optional (`ESCALATE` pending decision on deferring `scripts/znv sign` / `PINNED_PUBLIC_KEYS` until release keys exist) — user exports are unsigned by default. Expose separate `origin` (`"builtin"` | `"imported"`) and `signature_status` (`"verified"` | `"unsigned"` | `"invalid"`) fields; never display `"Signed"` unless cryptographic verification succeeds against a pinned key. Unknown `key_id` yields `signature_status="unsigned"`, tampered signature rejects, and untrusted imports claiming reserved `zenvora.builtin.*` IDs are rejected.
- **CLI & CI:** `scripts/znv` (`validate`, `fmt --update-hash`, `sign`) enforced in CI via `python3 scripts/znv validate dashboards/builtin/*.znv` (matching system Python in `.github/workflows/ci.yml`).
- **Endpoints (isolated in `api/app/routers/dashboards_znv.py` or registered strictly before `/{dashboard_id}` at `dashboards.py:3062`):**
  - `GET /api/v1/dashboards/{id}/export?portable=true|false` (`dashboards:read` + visibility check; audited as `dashboard.export`; strips tenant/user/team IDs, secrets, kiosk tokens, share links, version history; `portable=true` replaces concrete host IDs/hostnames in filters with `$host_id` and returns JSON summary in `X-Znv-Portable-Changes`).
  - `POST /api/v1/dashboards/import/preview` (`dashboards:write` — `operator`/`admin` per `api/app/rbac.py:12`; rate-limited `10 req/min/user` in-process returning `429`; validates without saving; warns on `min_app_version > app_version`; reports missing metrics, `origin`, `signature_status`, and conflict on `znv_id`).
  - `POST /api/v1/dashboards/import` (`dashboards:write`; rate-limited `10 req/min/user`; audited as `dashboard.import`; conflict modes: `copy` default, `replace` requiring `_can_edit_dashboard` + same-tenant `znv_id` lookup and creating version history atomically, `cancel`; saves `visibility='private'` by default).
  - `POST /api/v1/dashboards/templates/{id}/instantiate` (`dashboards:write`; audited as `dashboard.template.instantiate`; creates private copy recording `template_key` and `template_version`).

### 2. Storage Migration `00029` `[HUMAN REVIEW: HR-D1]`
- Add reversible Goose migration `storage/postgres/migrations/00029_dashboards_v2_schema.sql` adding:
  - `dashboards`: `schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version IN (1, 2))`, `template_version TEXT`, and `znv_id TEXT` (with partial index on `(tenant_id, znv_id) WHERE znv_id IS NOT NULL`). **Reuse existing `template_key TEXT`** from `00015_u13_dashboards_reports.sql:12` instead of adding a duplicate `template_id` column.
  - `dashboard_versions`: `schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version IN (1, 2))`.
- Update `api/app/schema_compat.py:27-29` (`CURRENT_PG_SCHEMA_HEAD = 29`).
- Preserve `FORCE ROW LEVEL SECURITY`, existing grants, kiosk tokens, and version history.
- `create_dashboard`, `update_dashboard`, `import`, and `instantiate` write `schema_version = 2`.
- Keep automatic v1 → v2 conversion on read (`upgrade_v1_to_v2()`) for at least two minor releases so existing dashboards render identically before and after migration.

### 3. Formula Engine, Chart Enhancements & New Widgets
- **Bounded formula engine (`[HUMAN REVIEW: HR-D6]`):** Hand-written recursive-descent parser supporting numbers, query refs (`A`..`D` matching `MAX_QUERIES_PER_WIDGET = 4`), `+ - * /`, unary `-`, parentheses, and `abs(x)`, `min(a, b)`, `max(a, b)`, `clamp(x, lo, hi)`. Hard caps: expression length `256` chars, AST depth `12`, node count `64`; zero assignment/loops/strings/I/O. Inner timestamp alignment with exact label-set matching (or single-series scalar broadcast). Division by zero, `NaN`, and `Infinity` coerce to `null` (JSON-safe chart gap). Structured `FormulaError(code, message, position)`. Note: `TenantQueryCache` (`OrderedDict`, 512 entries, 15s TTL) and `TenantConcurrencyLimiter` (`4`/tenant) remain **in-process** for Phase 61 (interim single-replica scope).
- **Chart enhancements:**
  - Dual y-axes (`left` / `right`) with independent units and scales (`series_overrides` in API/JSON; mapped in `dashboardsApi.ts`).
  - Compare to previous period (`1h`, `1d`, `7d` dashed overlay; fixed UTC epoch offset `3600s` / `86400s` / `604800s`).
  - Min/max shaded bands around averages (`include_band` boolean).
  - Event annotations (`problems`, `alerts`, `changes` vertical markers linked to existing APIs verified in `61-04`; links sanitized via `SafeTextRenderer.isAllowedLinkHref`).
- **New widget types (canonical 13-type `WidgetType` union shared by `api/app/routers/dashboards.py:66`, `dashboardsApi.ts`, and `.znv` schema):**
  - Existing 6: `chart`, `table`, `number`, `health_list`, `problem_list`, `text`
  - New 7: `gauge`, `bar_gauge`, `alerts_list`, `logs_panel`, `slo_panel`, `heatmap`, `status_grid` (legacy `timeseries→chart` and `stat→number` aliases handled solely in `upgrade_v1_to_v2()`).
  - Note: `heatmap` and `status_grid` `1,000`-server data-path decision is open (`ESCALATE` item `M-1`).

### 4. Built-in Dashboards (All 5 Remaining — 8 Total with Phase 60's 3) `[HUMAN REVIEW: HR-D8]`
- Store built-ins as diff-friendly `.znv` files under `dashboards/builtin/*.znv` behind a `TemplateSource` interface (instantiate-on-demand, never copied into every tenant) and merge them into `GET /api/v1/dashboards/templates` alongside Phase 60's 3 existing templates (`fleet_overview`, `server_detail`, `problems_alerts`).
- Ship all 5 remaining built-ins:
  1. `storage-capacity.znv` (pool used %, subscription, growth, days-to-full, path health)
  2. `platform-health.znv` (ingest rate, queue/writer lag, ClickHouse/Postgres health, collector status)
  3. `windows-server.znv` (`$host_id`: CPU, memory, disk, network, services)
  4. `network-devices.znv` (`$device`: interface traffic, errors/discards, CPU/memory, status grid)
  5. `telegraf-host-overview.znv` (`requires.sources: ["influx-telegraf"]` — **hidden in UI** until Influx-compatible ingest exists; validated by fixture tests; `ESCALATE` item `Issue 20` open on deferring until ingest exists)

## Alternatives Considered

| Decision | Chosen | Rejected Alternative | Reason |
|---|---|---|---|
| Runtime `.znv` validation | Pydantic v2 + stdlib `object_pairs_hook` (`jsonschema` in CI only) | Importing `jsonschema` at runtime | `jsonschema` is not pinned in `api/requirements.txt:1-10`; avoids adding a new production dependency |
| Template column in `00029` | Reuse `template_key` + add `template_version` & `znv_id` | Add new `template_id` alongside `template_key` | Avoids two competing template columns on `dashboards` (`00015_u13_dashboards_reports.sql:12`) |
| `.znv` & runtime caps | Single source (`24 / 4 / 20`, refs `A..D`) | Higher import caps (`60 / 8 / 50`) | Prevents import-succeeds / render-fails `422` traps before ClickHouse `LIMIT`/timeouts exist |
| Query cache & concurrency | Keep in-process `TenantQueryCache` & limiter | Distributed Valkey cache/limiter in Phase 61 | Deferred until multi-replica load proves a bottleneck |
| Regex safety check | Reuse `api/app/promql/parser.py:validate_regex` | New regex validator in `znv_format.py` | Avoids duplicating ReDoS surface under `HR-D2`/`HR-D6` |

## Risks & Mitigations

- **Phase 60 live-stack UAT still pending:** `60-UAT.md` shows `4/4` automated checks passed and `0/5` live UI/API checks run; validate Phase 60 + 61 together once Compose stack is up.
- **`00029` down-migration with v2 widgets:** Dropping `schema_version` leaves v2 widget JSON rows in DB; read path must soft-fail unknown widget types rather than crashing.
- **ClickHouse unbounded range scan:** `compile_query_range` currently lacks SQL `LIMIT` and `max_execution_time`; keep `24 / 4 / 20` caps and track under `HR-D6`.
- **Python `re` vs ClickHouse RE2 divergence:** `validate_regex()` checks Python `re`; document any incompatible constructs under `HR-D6`.
- **Kiosk token exposure:** New operational panels (`alerts_list`, `logs_panel`, `slo_panel`) must stay excluded/read-safe in `get_kiosk_dashboard_snapshot`.

## Deferred / Human Review Gates (Never Self-Approved)

All gates from `docs/designs/60-dahboard-modifications.md` Section 13 remain **NOT REVIEWED**:
- `HR-D1`: Migration `00029` v1 → v2 (RLS, reversibility, data preservation).
- `HR-D2`: `.znv` validator and import path (limits, no code/HTML/SQL, hostile fixtures, cross-tenant safety).
- `HR-D3`: Signing and verification (pinned keys, unsigned labeling, no private key in repo).
- `HR-D4`: Export contents (zero tenant/user/token/secret leakage, `portable` behavior).
- `HR-D5`: New API endpoints (RBAC, tenancy, rate limits, audit, error envelope).
- `HR-D6`: Query compiler & bounded formula engine (injection-safe, cost-bounded).
- `HR-D7`: Text widget sanitization (XSS suite, safe links, no remote images/iframes).
- `HR-D8`: Built-in dashboards (peer review by non-author).
- `HR-D9`: Cache keys and batch endpoint (inherited from Phase 60 `c9c7ac7`).

## Out of Scope / Later
- Grafana JSON → `.znv` converter.
- Zip-based `.znv` bundles (`dashboard-bundle`).
- Template gallery / marketplace page.
- Public / anonymous cross-tenant dashboard sharing.
- Enabling visibility of `telegraf-host-overview.znv` before Influx ingest is built.

## Spec Traceability (`docs/designs/60-dahboard-modifications.md`)

- **In scope (Phase 61):** Sections 2.3–2.4 (formula/compare/bands/dual-axis), 2.6 (migration `00029`), 3–4 (new widgets), 6 (`.znv` v1 format, export/import, CLI), 7 (remaining 5 built-ins), 10 (RBAC/audit/rate limits), 13 (`HR-D1..HR-D9`).
- **Deferred / tracked separately:** Section 2.5 advanced multi-select variable edge cases, Section 4.1 LTTB downsampling / log scale / zoom-pan / `"View as table"` a11y, Section 5 undo/redo & unsaved-changes guard, Valkey-backed distributed query cache.
- **`x-*` extensions:** Allowed in JSON Schema, bounded within the `1 MiB` total file limit and depth `12`, scanned by secret scanner, preserved on export and ignored by runtime.

## EGM Review Changelog

- **2026-12-30 (`auto accept` on `docs/designs/phase-61-consolidated-review.md`):**
  - Applied **23 `PROPOSE FIX`** items (`B-1..B-5`, `B-7..B-8`, `M-2..M-11`, `N-1..N-5`, `N-7..N-8`).
  - Key changes: unified `.znv` / runtime caps at `24 / 4 / 20` (refs `A..D`); fixed canonical JSON to `sort_keys=True, separators=(",", ":"), ensure_ascii=False` + `object_pairs_hook`; unified 13-type `WidgetType` enum across backend/TS/schema; reused `template_key` + added `znv_id` in `00029`; kept `jsonschema` CI-only (Pydantic v2 at runtime); fixed CI Python command (`python3` + `PYTHONPATH=.:api`); replaced `editor` with `operator`/`admin`; reused `validate_regex`, `isAllowedLinkHref`, `sanitizeFilename`; added `Problem Statement`, `Alternatives Considered`, `Risks & Mitigations`, and traceability table.
  - **Open `ESCALATE` items (left unchanged per auto-accept rules):** `Issue 6` (`B-6` Ed25519 deferral), `Issue 9` (`M-1` 1,000-host widget data-path/deferral), `Issue 20` (Stage 8 slicing `61A/61B/61C` & `telegraf-host-overview.znv` deferral).
  - **Declined (`1`):** `N-6` (`es.json` i18n translations out of scope).
  - **Human Review:** `HR-D1..HR-D9` remain **NOT REVIEWED**.
