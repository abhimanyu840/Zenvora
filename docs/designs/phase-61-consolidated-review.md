# EGM Consolidated Review Report — Phase 61 (Dashboards v2 — Phase B)

- **Date:** 2026-12-30
- **Baseline commit:** `de4e111`
- **Target files reviewed:**
  - `FeatureRange`: `.planning/phases/61-dashboards-v2-phase-b/61-CONTEXT.md` (88 lines)
  - `DetailedRange`: `.planning/phases/61-dashboards-v2-phase-b/61-01-PLAN.md` .. `61-06-PLAN.md` (348 lines)
- **Goldfish context (all stages except Stage 6):** `.planning/PROJECT.md`, `.planning/REQUIREMENTS.md`, `.planning/STATE.md`, `README.md`, `docs/designs/60-dahboard-modifications.md`
- **Mode:** Uninterrupted Full Flow (Stages 5, 6, 7, 8, and 9 via 9 fresh-context Goldfish subagents)
- **Overall verdict:** **NOT READY TO EXECUTE** as written. Resolve the **8 consolidated Blockers** before starting Wave 1.
- **`[HUMAN REVIEW]` gate status:** `HR-D1..HR-D9` remain **NOT REVIEWED** (deferred to human review / real-server validation).

---

## Executive Summary

| Stage | Reviewer(s) | Raw Findings |
|---|---|---|
| Stage 5 — Initial Zoom Out | `egm-zoom-out` + `egm-inventive-catalyst` | 3 Blocker, 10 Major, 3 Nit |
| Stage 6 — Comprehension (no external context) | `egm-comprehension` | 2 Blocker, 9 Major, 2 Nit |
| Stage 7 — Critic Review (`61-CONTEXT.md`) | `egm-design` + `egm-structural` + `egm-style` | 8 Blocker, 19 Major, 12 Nit |
| Stage 8 — Intermediate Zoom Out | `egm-zoom-out` | Split recommendation + minimal blocker-fix plan |
| Stage 9 — Implementation Readiness (`61-01..06-PLAN.md`) | `egm-implementation-readiness` + `egm-codebase-details` | 8 Blocker, 13 Major, 8 Nit |

**Deduplicated totals:** **8 Blocker**, **11 Major**, **8 Nit** (`27` actionable items).

---

## Consolidated Action Items

### 🔴 Blockers (Must Fix Before Wave 1)

#### B-1. Hard limit mismatch between `.znv` v1 (`60 / 8 / 50`) and runtime engine (`24 / 4 / 20`)
- **Sources:** S5-ZO-B1, S5-IC-1, S6-4, S7-DES-B1, S7-STR-B3, S7-STY-3, S9-IR-B1, S9-CD-B3, S8-1
- **Problem:** `61-CONTEXT.md:36` and `61-01-PLAN.md:45` allow `60` widgets, `8` queries/widget, and `50` series/chart, and `61-02-PLAN.md:27` allows formula refs `A..H`. Live runtime code enforces **2–2.5× lower** hard caps:
  - `api/app/dashboard_query.py:34-39`: `MAX_WIDGETS_PER_DASHBOARD = 24`, `MAX_QUERIES_PER_WIDGET = 4`, `MAX_SERIES_PER_CHART = 20` (and `top_n: le=MAX_SERIES_PER_CHART` at `dashboard_query.py:92-93`).
  - `ui/packages/mfe-dashboards/src/dashboardsApi.ts:194-201`: mirrors `24 / 4 / 20`.
  - `api/app/routers/dashboards.py`: `DashboardCreateRequest`/`DashboardUpdateRequest` enforce `max_length=MAX_WIDGETS_PER_DASHBOARD`.
  - `api/app/promql/compiler.py` (`compile_query_range`): issues queries with **no SQL `LIMIT`** and **no ClickHouse `SETTINGS max_execution_time` / `max_memory_usage`**.
- **Required fix:** Establish a single shared limit source imported by `znv_format.py`, `dashboard_query.py`, and mirrored in `dashboardsApi.ts` + `contracts/v1/znv-dashboard.v1.schema.json`. Lowest-risk choice for Phase 61: keep `.znv` v1 aligned with `24 / 4 / 20` (refs `A..D`) until ClickHouse `LIMIT`/timeout enforcement and load benchmarks justify raising them.

#### B-2. Contradictory canonical JSON key-order rule for `integrity.sha256`
- **Sources:** S6-1, S7-STY-B1, S7-DES-B3, S8-5
- **Problem:** `61-CONTEXT.md:32` defines a narrative non-alphabetical key order (`znv`, `kind`, `id`, `title`, ...), while `61-01-PLAN.md:47` specifies `json.dumps(..., sort_keys=True, separators=(",", ":"))` (alphabetical). Those produce different bytes and incompatible SHA-256 digests and signatures. `ensure_ascii=False` is also omitted.
- **Required fix:** Lock one canonical serializer across `61-CONTEXT.md`, `61-01-PLAN.md`, `61-05-PLAN.md`, `znv_format.py`, and `scripts/znv`: `json.dumps(payload_without_integrity_digest, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")`. Explicitly mandate `object_pairs_hook` duplicate-key rejection on load (stdlib `json.loads()` accepts duplicate keys last-wins).

#### B-3. `WidgetType` enum parity contract will break `test_dashboards_contract.py` (3-way mismatch)
- **Sources:** S5-ZO-M2, S7-STR-M4, S7-DES-M7, S9-IR-B3, S9-CD-B2, S8-2
- **Problem:** `api/tests/test_dashboards_contract.py` (`test_enum_literals_match_typescript`) asserts exact equality between Python `WidgetType` (`api/app/routers/dashboards.py:66-67`, 6 literals: `chart`, `table`, `number`, `health_list`, `problem_list`, `text`) and TypeScript `WidgetType` (`ui/packages/mfe-dashboards/src/dashboardsApi.ts:3-9`, 6 literals).
  - `61-01-PLAN.md:41-42` defines **15** types (includes `timeseries` and `stat` alongside `chart` and `number`).
  - `61-04-PLAN.md:31` adds **7** new types (**13** total; omits `timeseries` and `stat`).
  - **No plan updates `WidgetType` in `api/app/routers/dashboards.py:66-67` or `VALID_WIDGET_TYPES` in `dashboardsApi.ts`.**
- **Required fix:** Lock one canonical `WidgetType` set across `dashboards.py`, `dashboardsApi.ts` (`WidgetType` + `VALID_WIDGET_TYPES`), and the `.znv` schema. Keep v1→v2 synonym mapping (`chart → timeseries`, `number → stat`, or vice versa) strictly inside a pure `upgrade_v1_to_v2()` boundary adapter rather than duplicating peer names in the canonical schema.

#### B-4. `template_key` duplication & missing `.znv` string `id` ↔ Postgres `UUID` conflict mapping
- **Sources:** S5-ZO-B2, S9-IR-B2, S9-CD-M5, S6-6, S8-3
- **Problem:**
  - `storage/postgres/migrations/00015_u13_dashboards_reports.sql:10,12-14` already defines `id UUID PRIMARY KEY` and `template_key TEXT` on `dashboards`.
  - `api/app/routers/dashboards.py:124-135` already defines `DashboardTemplateItem` and `DASHBOARD_TEMPLATES` (Phase 60's 3 templates).
  - `61-01-PLAN.md:35` adds `template_id` and `template_version` without retiring or migrating `template_key`, creating two competing template registries.
  - `61-03-PLAN.md:39-40` detects import conflicts by `.znv` string `id`, which cannot be stored in `dashboards.id` (`UUID`).
  - `00029` uses `DEFAULT 1` on `schema_version`, and no plan specifies which write paths override it to `2`.
- **Required fix:** Reuse `template_key` (adding only `schema_version`, `template_version`, and nullable `znv_id TEXT` for import conflict lookup, indexed per `tenant_id`). Explicitly specify `PostgresDashboardsStore` SQL column-list updates, `GET /api/v1/dashboards/templates` merging of `TemplateSource`, and which write endpoints persist `schema_version = 2`.

#### B-5. `jsonschema` is NOT in `api/requirements.txt` (production runtime import hazard)
- **Sources:** S5-ZO-B3, S9-IR-B5, S8-4
- **Problem:** `api/requirements.txt:1-10` pins 10 packages and does **not** include `jsonschema` or `referencing`. `.github/workflows/ci.yml:297-301` installs `jsonschema referencing PyYAML` ad-hoc for CI only. Importing `jsonschema` inside `api/app/services/znv_format.py` will raise `ModuleNotFoundError` in production/container builds.
- **Required fix:** Validate runtime payloads with **Pydantic v2** (already pinned at `api/requirements.txt:3`) plus stdlib `json.loads(..., object_pairs_hook=...)`, and keep `jsonschema` strictly for CI conformance tests against the JSON Schema file. (Alternative: request explicit approval to pin `jsonschema` in `api/requirements.txt`.)

#### B-6. Ed25519 built-in signing downgrade & contradictory `"Built-in, signed"` UI claim
- **Sources:** S5-IC-3, S5-ZO-M1, S6-2, S7-DES-B3, S8-5
- **Problem:** `61-01-PLAN.md:47-48` leaves `PINNED_PUBLIC_KEYS` empty/placeholder-safe, and `61-05-PLAN.md:32-34` computes `sha256` without signing built-ins. Yet `61-03-PLAN.md:39` and `61-05-PLAN.md:41-42` expect a `"Built-in, signed"` (`signed_builtin`) badge. Nothing prevents stripping the signature or altering `key_id` on a tampered `zenvora.builtin.*` file to downgrade it to `"Imported, unsigned"`.
- **Required fix:** Either defer Ed25519 signing/verification (`scripts/znv sign`, `PINNED_PUBLIC_KEYS`) until real release signing keys are provisioned (shipping `sha256` integrity + separate `origin: "builtin" | "imported"` and `signature_status: "verified" | "unsigned" | "invalid"` fields), or fail closed on reserved `zenvora.builtin.*` IDs on user import and define the exact `integrity.signature` envelope and `PINNED_PUBLIC_KEYS` encoding.

#### B-7. CI command in `61-06` invokes non-existent `api/.venv/bin/python` & omits `PYTHONPATH=.:api`
- **Sources:** S5-ZO-M5, S6-13, S7-STY-9, S9-IR-B4, S9-CD-B1, S8-6
- **Problem:** `.github/workflows/ci.yml:299-308` installs Python dependencies into runner system Python (`actions/setup-python@v5`) and runs `PYTHONPATH=.:api pytest api/tests connectors/tests ai/tests`. There is no `api/.venv/` in CI. `61-06-PLAN.md:27-30` instructs adding `api/.venv/bin/python` to CI, which will fail immediately. Local verification commands in `61-01`, `61-02`, `61-03`, and `61-06` also omit `PYTHONPATH=.:api`.
- **Required fix:** Use `python3 scripts/znv ...` and `PYTHONPATH=.:api pytest ...` in `.github/workflows/ci.yml`, and include `PYTHONPATH=.:api` in all plan verification commands.

#### B-8. `61-CONTEXT.md` fails `feature-spec-standard.md` (missing `Alternatives Considered`, `Problem Statement`, `Risks & Mitigations`)
- **Sources:** S7-STR-B1, S7-STR-B2, S7-DES-M5, S8
- **Problem:** `61-CONTEXT.md` presents a single path with zero rejected alternatives, no failure modes/rollback triggers (especially for `-- +goose Down` of `00029` when v2 widget rows remain in DB), and no measurable p95 render/payload exit criteria.
- **Required fix:** Add concise `Alternatives Considered`, `Risks & Mitigations` (including rollback behavior and Phase 60's pending live-stack UAT from `60-UAT.md:17`), and measurable acceptance targets before executing Wave 1.

---

### 🟡 Majors

#### M-1. 1,000-server `StatusGridWidget` & `HeatmapWidget` have no bounded data path
- **Sources:** S5-IC-2, S5-ZO-M3, S6-11, S7-DES-M6, S8
- **Problem:** Routing 1,000 hosts through `POST /api/v1/dashboards/query` (`MAX_SERIES_PER_CHART = 20`) silently truncates 98% of the fleet (`truncated_series=True`).
- **Fix:** Either defer `StatusGridWidget`/`HeatmapWidget` or specify dedicated bounded projections (paginated host-health snapshot endpoint for `StatusGridWidget`; server-side pre-binned `(time_bucket, value_bucket, host_count)` matrix for `HeatmapWidget`) with explicit page size, bucket cap, and payload cap.

#### M-2. `OperationalPanels` and event annotations lack concrete API contracts
- **Sources:** S5-ZO-M4, S6-7, S9-IR-B5, S9-CD-M9
- **Problem:** `61-CONTEXT.md:58` and `61-04-PLAN.md:37,42` say `AlertsListWidget`, `LogsPanelWidget`, `SloPanelWidget`, and event annotations consume "existing API endpoints" without naming URLs, methods, query params, auth/kiosk behavior, or response fields.
- **Fix:** Name every endpoint path, parameter set, response shape, and refresh/cancel rule explicitly in `61-04-PLAN.md`. Define kiosk snapshot behavior for v2 widgets so kiosk tokens cannot leak non-dashboard data.

#### M-3. Formula engine semantics incomplete (`A..D` vs `A..H`, alignment, `NaN`/`Inf`, exponents, cycles)
- **Sources:** S6-3, S7-DES-B4, S7-STR-M6, S7-STY-2, S9-IR-M2
- **Problem:**
  - `61-CONTEXT.md:53-54` says `A..D/H` with unstated numeric limits; `61-02-PLAN.md:30-31` says `A..H`, length `256`, depth `12`, nodes `64`.
  - Timestamp join semantics (inner vs outer, bucket tolerance, missing point fill) and multi-series vs scalar broadcast rules are omitted.
  - Python `NaN`/`Infinity` breaks strict JSON serialization unless coerced to `null`.
  - `61-02-PLAN.md:31` says reject "excessive exponents", but the grammar allows no exponentiation operator.
  - Disallowing forward refs already prevents cycles.
- **Fix:** Lock `A..D` (or `A..H` if caps rise), copy numeric bounds into `61-CONTEXT.md`, define inner/outer alignment + label-set matching + `null` coercion for `NaN`/`Inf`, remove the dead exponent rule, and specify `FormulaError` shape (`code`, `message`, `position`).

#### M-4. Missing `CacheKey` & Pydantic contract extensions for `time_shift` / `include_band` / `compare`
- **Sources:** S7-DES-B4, S9-IR-M1, S9-CD-M7, S6-9, S8-7
- **Problem:** `api/app/dashboard_query.py:121,130` keys `TenantQueryCache` by `(tenant_id, normalized_query, start_bucket, end_bucket, step_seconds)` without `time_shift` or `include_band` — risking cache collisions. Also, backend plans mix `camelCase` (`timeShift`, `includeBand`, `seriesOverrides`) and `snake_case` (`time_shift`, `series_overrides`), while frontend uses `compare: { enabled, offset }`. `"DST-safe using UTC epoch arithmetic"` shifts local wall-clock hour by ±1h across DST transitions.
- **Fix:** Standardize Python Pydantic fields on `snake_case`, encode `time_shift` and `include_band` in `CacheKey`/`normalized_query`, explicitly document UTC fixed-offset vs calendar-day shift, and specify the `dashboardsApi.ts` ↔ API field translation.

#### M-5. In-process `TenantQueryCache` & `TenantConcurrencyLimiter` vs multi-replica deployments
- **Sources:** S7-DES-B2, S8-7
- **Problem:** `TenantQueryCache` is an in-process `OrderedDict` (`max_entries=512`, `ttl=15s`), and `TenantConcurrencyLimiter` (`max_concurrent=4`) is per-process — not Valkey as cited in `60-dahboard-modifications.md` §11.
- **Fix:** Explicitly document single-process bounds as an accepted interim limit in Phase 61 (do not build a speculative Valkey layer until multi-replica load proves a bottleneck).

#### M-6. Non-existent RBAC role `editor` & underspecified operational predicates
- **Sources:** S9-CD-M6, S9-CD-M9, S6-8, S6-10, S6-12, S7-DES-M8, S7-STY-7, S8-7
- **Problem:** `61-03-PLAN.md:48` references role `editor`, which does not exist in `api/app/rbac.py:12` (`VALID_ROLES = {"viewer", "operator", "admin", "auditor"}`; `dashboards:write` belongs to `operator`/`admin`). Also missing: numeric import rate-limit quota/window/backend, audit `action` names, exact `_can_edit_dashboard` / visibility rules for `/export` and `conflict_mode: replace`, `portable=true` scrubbing scope + `X-Znv-Portable-Changes` header format, `min_app_version` behavior (warn vs reject), and exact `secret scanner` regexes.
- **Fix:** Replace `editor` with `operator`/`admin`, specify exact rate limit, audit event names, visibility checks, `portable=true` rules, `min_app_version` behavior, and structured `422`/`409`/`429` error envelopes.

#### M-7. Missed reuse of `api/app/promql/parser.py:37-146` (`validate_regex`) & Python `re` vs ClickHouse RE2 gap
- **Sources:** S5-IC-5, S9-CD-M8, S7-DES-B4, S8-7
- **Problem:** `61-01-PLAN.md:45` instructs implementing "bounded regex validation" in `znv_format.py` instead of reusing `validate_regex()` in `api/app/promql/parser.py:37-146` (256-char cap, rejects backreferences and nested quantifiers). Additionally, `validate_regex()` uses Python `re.compile()` while ClickHouse evaluates RE2 `match()`.
- **Fix:** Reuse `validate_regex()` from `api/app/promql/parser.py` (keeping it pure stdlib so `scripts/znv` stays standalone) and note Python `re`/RE2 divergence in `HR-D2`/`HR-D6`.

#### M-8. Route registration ordering & missing `TemplateSource` empty-directory rule across waves
- **Sources:** S9-IR-M5, S9-IR-M7, S5-ZO-M4
- **Problem:** `api/app/routers/dashboards.py` is `3,651` lines; new routes (`/import/preview`, `/import`, `/templates/{template_id}/instantiate`) must be registered before `/{dashboard_id}` (`dashboards.py:3062`). Also `FilesystemTemplateSource` lands in Wave 2 (`61-03`) before `dashboards/builtin/*.znv` exist in Wave 3 (`61-05`).
- **Fix:** Isolate `.znv` endpoints in a small sub-router (e.g., `api/app/routers/dashboards_znv.py`) or register explicitly ahead of `/{dashboard_id}`; specify that a missing/empty `dashboards/builtin/` directory returns `[]` cleanly.

#### M-9. Missing `ui/packages/shell/src/i18n/en.json` in `61-04` (`files_modified` + `lint` check)
- **Sources:** S9-IR-M6
- **Problem:** `ui/apps/console/package.json:9` runs `node ../../scripts/lint-i18n-content.mjs` in `lint`. `61-04-PLAN.md` adds 4 widget UI files without listing `en.json` or running `lint`.
- **Fix:** Add `ui/packages/shell/src/i18n/en.json` (and note `es.json` parity) and `bun run --cwd apps/console lint` to `61-04-PLAN.md`.

#### M-10. Frontmatter `files_modified:` does not distinguish `Create` vs `Modify`
- **Sources:** S9-CD-M4
- **Problem:** All 6 plan files list new files (`api/app/services/znv_format.py`, `api/app/dashboard_formula.py`, `scripts/znv`, `dashboards/builtin/*.znv`, etc.) and existing files under a flat `files_modified:` key.
- **Fix:** Tag or split `Create` vs `Modify` for clarity during execution and review.

#### M-11. Traceability gaps vs `docs/designs/60-dahboard-modifications.md`
- **Sources:** S7-STR-M7, S7-STR-M9, S6-10
- **Problem:** `61-CONTEXT.md` omits explicit status/mapping for `60-dahboard-modifications.md` Section 2.5 (variables), Section 4.1 (`50,000` point cap, LTTB, log scale, zoom/pan, keyboard/`"View as table"` a11y), Section 5 (undo/redo, unsaved guard), Section 12 task IDs, Section 15 open questions, and `x-*` extension size/depth/export rules.
- **Fix:** Add a compact in-scope vs deferred traceability table in `61-CONTEXT.md`.

---

### 🟢 Nits

- **N-1.** Schema filename convention: `contracts/v1/` has 17 existing `*.v1.schema.json` files — rename `znv-dashboard.schema.json` to `znv-dashboard.v1.schema.json` (`S7-STR-M5`, `S9-CD-N10`).
- **N-2.** Fixture naming/corpus mismatch: `61-CONTEXT.md:33` says `"10k widgets"` vs `61-01-PLAN.md:53` `"61 widgets"`; Verification references `valid_minimal.znv` which is unnamed in Task 4 (`S6-13`, `S7-STY-8`, `S9-IR-M4`, `S9-CD-N12`). Also clarify whether `tests/contracts/fixtures/v1/znv/` is a peer folder alongside `positive/`/`negative/`/`vendors/` (`S7-STR-N11`).
- **N-3.** Reuse existing UI helpers: `SafeTextRenderer.tsx:86-93` (`isAllowedLinkHref`) for annotation/drill-down links and `exportUtils.ts:60-70` (`sanitizeFilename`) for `.znv` export filenames (`S5-ZO-N1`, `S7-DES-N10`).
- **N-4.** Add `scripts/znv fmt --update-hash` helper for pretty-printed built-ins so contributors can recompute canonical `integrity.sha256` in one command (`S5-IC-6`).
- **N-5.** Update stale `CURRENT_PG_SCHEMA_HEAD = 27` in `api/app/schema_compat.py:27-29` (`MAX_PG_SCHEMA_VERSION = 35` allows `00029`, but head is stale since `00028`) (`S9-CD-N11`).
- **N-6.** Note `ui/packages/shell/src/i18n/es.json` sibling alongside `en.json` in `61-05-PLAN.md` (`S9-CD-N13`).
- **N-7.** Minor doc polish: fix `telegraf-host-overview.znv` formula wording (`"100 - A"` instead of `100 - cpu_usage_idle`), standardize built-in `id` casing (`snake_case` vs `kebab-case`), clarify `autonomous: true` vs `[HUMAN REVIEW] Stop Note`, add `NFC` to `61-CONTEXT.md:34`, fix `ui/packages/mfe-dashboards/src/` count (`12` `.ts`/`.tsx` files + `README.md` + `__tests__/`), and clarify `"for at least two releases"` (`S7-STY-10..14`, `S7-STR-N10,N12`, `S9-IR-N3`).
- **N-8.** Clarify `61-06-PLAN.md` CI test parity (include `test_dashboards_migration_00029.py` and `test_dashboard_query_phase61.py`, plus `scripts/znv validate` on the fixture matrix) (`S6-13`, `S9-IR-N4`).

---

## Stage 8 Strategic Recommendation (Slice & Defer)

**Recommended slicing (keep merges independent even if tracked inside Phase 61):**
1. **Slice 61A — Portability & Storage Foundation** (`61-01` + `61-03` + CI gate from `61-06`): Migration `00029` (reusing `template_key`), Pydantic + `object_pairs_hook` `.znv` validator, JSON Schema, `scripts/znv validate`, `TemplateSource`, export/import/instantiate APIs, and CI validation.
2. **Slice 61B — Query & Chart Extensions** (`61-02` + dual y-axis / compare / bands / annotations / formula UI from `61-04`/`61-05`).
3. **Slice 61C — New Widgets & Built-in Dashboards** (remaining `61-04` + `61-05` + `61-06` verification).

**Recommended deferrals (YAGNI):**
- **Ed25519 signing/verification (`scripts/znv sign`, `PINNED_PUBLIC_KEYS`)** — defer until real release signing keys exist; ship `sha256` integrity + honest `"Built-in"` / `"Imported, unsigned"` labeling now.
- **`telegraf-host-overview.znv`** — cut until `influx-telegraf` ingest actually exists (currently hidden dead config).
- **1,000-host `HeatmapWidget` / `StatusGridWidget`** — defer or cap to `20` series / paginated summary until a dedicated bounded projection endpoint exists.
- **Valkey-backed distributed query cache/limiter** — keep existing in-process `TenantQueryCache`/`TenantConcurrencyLimiter` until multi-replica load proves a bottleneck.

---

## Traceability Matrix

| Consolidated ID | Severity | Raw Reviewer Findings Mapped |
|---|---|---|
| B-1 | 🔴 Blocker | S5-ZO-B1, S5-IC-1, S6-4, S7-DES-B1, S7-STR-B3, S7-STY-3, S9-IR-B1, S9-CD-B3, S8-1 |
| B-2 | 🔴 Blocker | S6-1, S7-STY-B1, S7-DES-B3, S8-5 |
| B-3 | 🔴 Blocker | S5-ZO-M2, S7-STR-M4, S7-DES-M7, S9-IR-B3, S9-CD-B2, S8-2 |
| B-4 | 🔴 Blocker | S5-ZO-B2, S9-IR-B2, S9-CD-M5, S6-6, S8-3 |
| B-5 | 🔴 Blocker | S5-ZO-B3, S9-IR-B5, S8-4 |
| B-6 | 🔴 Blocker | S5-IC-3, S5-ZO-M1, S6-2, S7-DES-B3, S8-5 |
| B-7 | 🔴 Blocker | S5-ZO-M5, S6-13, S7-STY-9, S9-IR-B4, S9-CD-B1, S8-6 |
| B-8 | 🔴 Blocker | S7-STR-B1, S7-STR-B2, S7-DES-M5, S8 |
| M-1 | 🟡 Major | S5-IC-2, S5-ZO-M3, S6-11, S7-DES-M6, S8 |
| M-2 | 🟡 Major | S5-ZO-M4, S6-7, S9-IR-B5, S9-CD-M9 |
| M-3 | 🟡 Major | S6-3, S7-DES-B4, S7-STR-M6, S7-STY-2, S9-IR-M2 |
| M-4 | 🟡 Major | S7-DES-B4, S9-IR-M1, S9-CD-M7, S6-9, S8-7 |
| M-5 | 🟡 Major | S7-DES-B2, S8-7 |
| M-6 | 🟡 Major | S9-CD-M6, S9-CD-M9, S6-8, S6-10, S6-12, S7-DES-M8, S7-STY-7, S8-7 |
| M-7 | 🟡 Major | S5-IC-5, S9-CD-M8, S7-DES-B4, S8-7 |
| M-8 | 🟡 Major | S9-IR-M5, S9-IR-M7, S5-ZO-M4 |
| M-9 | 🟡 Major | S9-IR-M6 |
| M-10 | 🟡 Major | S9-CD-M4 |
| M-11 | 🟡 Major | S7-STR-M7, S7-STR-M9, S6-10 |
| N-1..N-8 | 🟢 Nit | S5-IC-6, S5-ZO-N1, S5-ZO-N2, S6-13, S7-DES-N9..N11, S7-STR-M5, S7-STR-N10..N13, S7-STY-8, S7-STY-10..14, S9-IR-M4, S9-IR-N1..N4, S9-CD-N10..N13 |
