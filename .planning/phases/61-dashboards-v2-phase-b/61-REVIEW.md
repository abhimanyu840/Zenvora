# Code Review — Phases 61 & 62 (Dashboards v2 Phase B + Drift Closure)

- **Date:** 2026-12-31
- **Baseline:** `de4e111` (uncommitted working tree on `main`)
- **Depth:** Standard (parallel Backend + Frontend `gsd-code-reviewer` agents)
- **Scope:**
  - **Backend / Schema / Contract / CLI / CI:** `storage/postgres/migrations/00029_dashboards_v2_schema.sql`, `contracts/v1/znv-dashboard.v1.schema.json`, `api/app/services/znv_format.py`, `api/app/services/template_source.py`, `api/app/dashboard_formula.py`, `api/app/routers/dashboards_znv.py`, `scripts/znv`, `dashboards/builtin/*.znv` (5 files), and diffs of `api/app/dashboard_query.py`, `api/app/routers/dashboards.py`, `api/app/schema_compat.py`, `.github/workflows/ci.yml`.
  - **Frontend UI:** `ui/packages/mfe-dashboards/src/widgets/{GaugeWidget,HeatmapWidget,StatusGridWidget,OperationalPanels}.tsx`, and diffs of `ui/packages/mfe-dashboards/src/{dashboardsApi.ts,DashboardWidgetCard.tsx,DashboardModals.tsx,DashboardsView.tsx,dashboards.stylex.ts}`, `ui/packages/shell/src/i18n/en.json`.
  - **Excluded:** `a.out`, `ai-workspace/`, `ui/bun.lock`, `concepts_brief.md`, planning/docs markdown.
- **Human Review Gates (`HR-D1..HR-D9`):** Deferred and **NOT approved**.

## Summary

| Area | Critical | Warning | Info | Total |
|---|---:|---:|---:|---:|
| Backend / Schema / CLI / CI | 2 | 13 | 8 | 23 |
| Frontend UI | 4 | 12 | 4 | 20 |
| **Total** | **6** | **25** | **12** | **43** |

## Verification Observed During Review

- `PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate tests/contracts/fixtures/v1/znv/valid_minimal.znv dashboards/builtin/*.znv` → EXIT 0 (`6/6 OK`, `signature=unsigned`).
- `PYTHONPATH=.:api api/.venv/bin/pytest api/tests/test_znv_format.py api/tests/test_dashboards_migration_00029.py api/tests/test_dashboard_formula.py api/tests/test_dashboard_query_phase61.py api/tests/test_dashboards_znv_api.py -q` → EXIT 0 (`80 passed, 6 warnings in 2.00s`; 4 `StarletteDeprecationWarning` for `HTTP_422_UNPROCESSABLE_ENTITY`).
- Frontend checks were not re-run inside this read-only review; previous run reported `36/36` Vitest passing and `tsc --noEmit` exit `0`.

## Verified Security Positives

- No `dangerouslySetInnerHTML` in any reviewed frontend file.
- `formatAnnotationTooltipHtml` (`DashboardWidgetCard.tsx:208-219`) escapes annotation fields and gates `href` with `isAllowedLinkHref`.
- `HeatmapWidget.tsx:249-256` escapes tooltip fields.
- `StatusGridWidget.tsx:127` encodes `host.host_id` with `encodeURIComponent`; `OperationalPanels.tsx:206-207` gates URLs with `isAllowedLinkHref`.
- `formatZnvOriginSignatureBadge` (`DashboardModals.tsx:2135-2155`) cleanly separates `origin` from `signatureStatus` and never labels unsigned/invalid files as signed.

---

## Critical Findings (6)

### BE-CRIT-1: Exported `.znv` fails schema validation on round-trip for UI / Phase A dashboards
- **File:** `api/app/routers/dashboards_znv.py:293-336`, `api/app/routers/dashboards.py:575-577`
- **Issue:** `_export_dashboard_to_znv` copies widget query dicts verbatim (`q_copy = _strip_sensitive_keys(dict(raw_q))`) and runs only `scan_tree_for_safety(doc)` (`dashboards_znv.py:368`) without `ZnvDashboard.model_validate(doc)`. Phase A/UI widgets use camelCase keys (`metricName`, `aggregation`, `splitBy`), which `ZnvQuery` (`znv_format.py:114-121, 174-184`) and `znv-dashboard.v1.schema.json:197` reject.
- **Impact:** Exporting any Phase A / UI-authored dashboard produces an invalid `.znv` file that fails re-import and `scripts/znv validate`.
- **Fix:** Normalize legacy query keys (`metricName`→`metric`, `aggregation`→`agg`, `splitBy`→`group_by`) and validate with `ZnvDashboard.model_validate(doc)` before returning.

### BE-CRIT-2: Built-in `.znv` templates omit reserved `zenvora.builtin.` prefix
- **File:** `api/app/services/znv_format.py:42`, `api/app/services/template_source.py:160`, `dashboards/builtin/*.znv:4`, `.github/workflows/ci.yml:310`
- **Issue:** `BUILTIN_ID_PREFIX = "zenvora.builtin."` guards built-in IDs, and `template_source.py:160` passes `allow_builtin_id=True`, but all 5 files under `dashboards/builtin/` omit the prefix (`network-devices`, `platform-health`, `storage-capacity`, `telegraf-host-overview`, `windows-server`). CI (`.github/workflows/ci.yml:310`) also omits `--allow-builtin-id`.
- **Impact:** Untrusted imports can claim any built-in ID, bypassing `reserved_builtin_id` and colliding on `znv_id`.
- **Fix:** Prefix all 5 built-in IDs with `zenvora.builtin.`, recompute `integrity.sha256`, and pass `--allow-builtin-id` for `dashboards/builtin/*.znv` in CI.

### UI-CRIT-1: `formula` spread onto every base query breaks all formula widgets
- **File:** `ui/packages/mfe-dashboards/src/dashboardsApi.ts:1840-1865` (vs `api/app/dashboard_query.py:572-587`)
- **Issue:** `fetchDashboardLiveData` spreads `w.config.formula` onto every query `q` in `widgetQueries` (`A`, `B`, etc.). The backend classifies any query with a non-empty `formula` as `kind == "formula"` instead of `kind == "base"`, leaving `base_series_by_id` empty.
- **Impact:** Every formula-configured widget fails to fetch base series and evaluate its formula.
- **Fix:** Do not spread `w.config.formula` onto base queries; append a dedicated derived query carrying `formula`.

### UI-CRIT-2: Compare-to-previous-period double-shifts and overwrites current-period series
- **File:** `ui/packages/mfe-dashboards/src/dashboardsApi.ts:1840-1865`, `ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx:401-421` (vs `api/app/dashboard_query.py:660-668`)
- **Issue:** `fetchDashboardLiveData` spreads `time_shift` onto every query (shifting current-period data). Meanwhile the backend already shifts returned timestamps forward by `+offset_s` and sets `compare_offset`, yet `buildTimeSeriesChartOption` ignores `s.compare_offset` and shifts every series forward by another `+COMPARE_OFFSET_MS[compareOffset]`.
- **Impact:** Compare overlays render double-shifted future timestamps and current-period data is lost.
- **Fix:** Emit separate current (no `time_shift`) and compare (`time_shift`) queries; carry `compare_offset` on `ResolvedSeriesEntry` and render compare series dashed without re-shifting.

### UI-CRIT-3: `compare: { enabled: false, offset: '7d' }` is silently re-enabled
- **File:** `ui/packages/mfe-dashboards/src/dashboardsApi.ts:614-629, 775-785`, `ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx:1189-1192`
- **Issue:** `normalizeWidget` always populates `compareOffset` even when `rawCompare.enabled === false`. Both `toApiWidgetQueryOptions` and `DashboardWidgetCard` fall back to `config.compareOffset` whenever `config.compare?.enabled` is falsy.
- **Impact:** Turning comparison off while keeping the offset selected silently keeps comparison active.
- **Fix:** Return `undefined` explicitly when `config.compare?.enabled === false`.

### UI-CRIT-4: `useSafeShellAuth` calls `useAppSelector` inside `try/catch` (Rules of Hooks violation)
- **File:** `ui/packages/mfe-dashboards/src/widgets/OperationalPanels.tsx:27-38`
- **Issue:** Two `useAppSelector(...)` calls are wrapped in `try/catch`. If the first throws, the second hook is skipped, violating React's Rules of Hooks.
- **Impact:** React state corruption or crash in `AlertsListWidget`, `LogsPanelWidget`, and `SloPanelWidget` if rendered outside a full Redux provider.
- **Fix:** Remove `try/catch` and require the shell provider or pass auth state via explicit prop/context.

---

## Warning Findings (25)

### Backend (13)
- **BE-WARN-1** (`api/app/routers/dashboards_znv.py:648-671`, `api/app/routers/dashboards.py:2008-2020`): `conflict_mode="replace"` does not update `template_version` in PostgreSQL.
- **BE-WARN-2** (`storage/postgres/migrations/00029_dashboards_v2_schema.sql:16-18`, `api/app/routers/dashboards.py:1872-1899`, `api/app/routers/dashboards_znv.py:415-426, 567-571, 642-647`): Non-unique `znv_id` lookup picks most recently updated row without filtering by editability, which can cause false `403` or overwrite the wrong copy.
- **BE-WARN-3** (`api/app/dashboard_query.py:624-632`): `include_band=True` appends 2 extra ClickHouse queries per base query without enforcing `MAX_QUERIES_PER_WIDGET = 4` (up to 12 queries/widget, 288/batch) or tracking `deduped_queries`.
- **BE-WARN-4** (`api/app/dashboard_query.py:155, 188-196, 616`): `include_band` is part of base query `CacheKey` and `_UniqueQueryKey`, causing duplicate cache misses for identical base queries.
- **BE-WARN-5** (`api/app/dashboard_query.py:768-771`): Flat `widget_series[:series_cap]` truncation can drop `min`/`max` bands, compare overlays, or formula results.
- **BE-WARN-6** (`api/app/dashboard_formula.py:567-579`): Single-series broadcast fallback joins unrelated mismatched labels (e.g. `host_id="web-1"` vs `host_id="web-2"`).
- **BE-WARN-7** (`api/app/routers/dashboards_znv.py:130-163`): `_read_bounded_body` calls `await request.body()` before checking `len(raw) > max_bytes` when `Content-Length` is omitted (chunked requests).
- **BE-WARN-8** (`api/app/services/znv_format.py:495-500`): `_check_json_depth` runs after `json.loads` without catching `RecursionError` (unverified on Python 3.11.9).
- **BE-WARN-9** (`api/app/services/znv_format.py:81-97`): `_SECRET_PATTERNS` misses `AKIA...`, `ghp_`, `xoxb-`, basic-auth URLs; `_XSS_PATTERNS` only checks 7 event handlers and misses HTML-entity-encoded `javascript&#58;`.
- **BE-WARN-10** (`api/app/routers/dashboards_znv.py:66-102`): `ImportRateLimiter._buckets` never evicts empty/inactive keys and is strictly per-worker.
- **BE-WARN-11** (`api/app/services/template_source.py:66-85`, `api/app/routers/dashboards_znv.py:389-407`): Widget `formula` is silently dropped when all 4 query IDs `A..D` are occupied.
- **BE-WARN-12** (`api/app/routers/dashboards.py:613` vs `api/app/services/znv_format.py:76`): `_VARIABLE_KEY_RE` rejects leading underscores accepted by `.znv`'s `_VAR_NAME_RE`.
- **BE-WARN-13** (`scripts/znv:46-72`): `fmt` and `sign` skip `validate_znv_document`/`scan_tree_for_safety` and overwrite files non-atomically.

### Frontend (12)
- **UI-WARN-1** (`ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx:426-475, 669-692`): `band_role` from backend is dropped in `resolveWidgetSeries`; chart falls back to label regex and flat min/max rectangles.
- **UI-WARN-2** (`ui/packages/mfe-dashboards/src/DashboardGridCanvas.tsx:304-321`, `DashboardWidgetCard.tsx:1729`): `timeRange` is never passed from `DashboardGridCanvas` to `DashboardWidgetCard`, pinning `LogsPanelWidget` to `'24h'`.
- **UI-WARN-3** (`ui/packages/mfe-dashboards/src/DashboardWidgetCard.tsx:254-265`, `DashboardModals.tsx:1248`): `findSeriesOverride` uses substring matching (default `'B'` collides with `db-01`, `web-01`, `bytes`) and ignores `queryId`, `color`, `scale`, and `style: 'dashed'`.
- **UI-WARN-4** (`ui/packages/mfe-dashboards/src/DashboardModals.tsx:2189-2214`): `ImportZnvModal` lacks client-side 1 MiB size check, drop extension/MIME guard, and `setRawJson(null)` on preview error.
- **UI-WARN-5** (`ui/packages/mfe-dashboards/src/DashboardModals.tsx:2357-2367`): `ImportZnvModal` allows selecting `"Replace existing"` even when `preview.conflict.can_replace` is `false`.
- **UI-WARN-6** (`ui/packages/mfe-dashboards/src/DashboardModals.tsx:509-510, 831-846`): `WidgetEditorModal` omits all 7 new Phase 61 widget types and only saves Advanced config in the `chart` branch.
- **UI-WARN-7** (`ui/packages/mfe-dashboards/src/dashboardsApi.ts:1132-1185`): `exportDashboardZnv` bypasses `apiFetch` and `parseContentDispositionFilename` misses unquoted / RFC 5987 `filename*=`.
- **UI-WARN-8** (`ui/packages/mfe-dashboards/src/widgets/HeatmapWidget.tsx:184-192`): `visualMap` produces inverted `minVal > maxVal` when all cells equal a constant `> 100`.
- **UI-WARN-9** (`ui/packages/mfe-dashboards/src/widgets/OperationalPanels.tsx:114-156, 273-325, 437-487`): Fetch `useEffect` deps include `t`, `hasDataRef` is not reset on filter changes (showing stale data from previous filters), and host-less alerts leak through host filter.
- **UI-WARN-10** (`ui/packages/mfe-dashboards/src/widgets/GaugeWidget.tsx:122-123, 162-163`): `aria-valuenow` uses unclamped `value` outside `[aria-valuemin, aria-valuemax]`.
- **UI-WARN-11** (`ui/packages/mfe-dashboards/src/widgets/StatusGridWidget.tsx:54`): `page` is not reset to `0` when filtered `hosts` changes.
- **UI-WARN-12** (`ui/packages/mfe-dashboards/src/widgets/HeatmapWidget.tsx:218`): `useEffect` dependency array uses boolean expression `[matrix.cells.length > 0]`.

---

## Info Findings (12)

### Backend (8)
- **BE-INFO-1** (`api/app/routers/dashboards_znv.py:146, 155, 504, 540, 622`): Deprecated `HTTP_422_UNPROCESSABLE_ENTITY` (replace with `HTTP_422_UNPROCESSABLE_CONTENT`).
- **BE-INFO-2** (`api/app/routers/dashboards_znv.py:429-437`): Dead helper `_dashboards_deps()`.
- **BE-INFO-3** (`api/app/services/template_source.py:48-115`, `api/app/routers/dashboards_znv.py:372-426`): Duplicated `.znv` widget conversion and formula-promotion logic.
- **BE-INFO-4** (`api/app/routers/dashboards_znv.py:45`): Hardcoded `APP_VERSION = "0.1.0"`.
- **BE-INFO-5** (`api/app/services/template_source.py:139-143`): No caching in `FilesystemTemplateSource._load_all()`.
- **BE-INFO-6** (`api/app/routers/dashboards_znv.py:440-458`): `_get_store`/`_get_audit` read `request.app.state` directly instead of reusing parent router dependencies.
- **BE-INFO-7** (`api/app/dashboard_query.py:572-591`): Misleading `FORWARD_REFERENCE` error for disabled queries or formula-to-formula references.
- **BE-INFO-8** (`storage/postgres/migrations/00029_dashboards_v2_schema.sql:20-22`): `dashboard_versions` lacks `template_version` and `znv_id`.

### Frontend (4)
- **UI-INFO-1** (`DashboardModals.tsx:1295-1320, 2072-2097, 2201, 2231`, `HeatmapWidget.tsx:125-127`, `StatusGridWidget.tsx:33-42`, `DashboardsView.tsx:1093, 1272`): Hardcoded English strings bypassing `i18n`.
- **UI-INFO-2** (`DashboardsView.tsx:496-500`, `DashboardModals.tsx:349-353`): Duplicated `telegraf-host-overview` filter predicate.
- **UI-INFO-3** (`GaugeWidget.tsx:41-79`, `OperationalPanels.tsx:525`): Hardcoded hex status colors instead of design tokens.
- **UI-INFO-4** (`StatusGridWidget.tsx:99-103`): Summary omits neutral/unknown host count.

---

## Recommended Next Steps

1. Run `/gsd-code-review --fix` (or fix all 6 Critical + high-impact Warning items directly) before committing Phases 61 & 62.
2. Re-run `pytest`, `vitest`, `tsc --noEmit`, and `scripts/znv validate` after fixes.
3. Keep `[HUMAN REVIEW]` gates (`HR-D1..HR-D9`) strictly unapproved until dedicated human security review.

---

## Fix Resolution (`/gsd-code-review --fix`, 2026-12-31)

- **Resolved:** **6/6 Critical** + **25/25 Warning** (`31/31` total). `Info` findings (`12`) left untouched per default `--fix` scope.
- **Uncommitted:** All changes remain uncommitted on `main` @ `de4e111`. No packages installed, `es.json` untouched, and `[HUMAN REVIEW]` gates (`HR-D1..HR-D9`) remain strictly **NOT approved**.

### Backend (15/15 Fixed)
- **BE-CRIT-1** (`api/app/routers/dashboards_znv.py:322-415`): Normalizes legacy camelCase/snake_case query keys, filters to schema-accepted `ZnvQuery` keys + `x-*`, validates `ZnvDashboard.model_validate(doc)` before returning export.
- **BE-CRIT-2** (`dashboards/builtin/*.znv:4`, `.github/workflows/ci.yml:310-311`, `api/tests/test_dashboards_znv_api.py`): Prefixed all 5 built-in `.znv` IDs with `zenvora.builtin.`, recomputed `integrity.sha256`, split CI check so only `dashboards/builtin/*.znv` passes `--allow-builtin-id`.
- **BE-WARN-1** (`api/app/routers/dashboards.py:660, 2008-2040`, `dashboards_znv.py:706`, `dashboardsApi.ts:463`): Added `template_version` to `DashboardUpdateRequest`, `PostgresDashboardsStore.update_dashboard`, and `UpdateDashboardPayload`; passed `znv.version` on replace.
- **BE-WARN-2** (`api/app/routers/dashboards.py:1872-1906`, `dashboards_znv.py:486-520, 588-612, 660-683`): Added `list_dashboards_by_znv_id(..., limit=50)` and optional `target_dashboard_id`; defaults to preferring the most recently updated editable dashboard.
- **BE-WARN-3..5** (`api/app/dashboard_query.py:155-195, 463-496, 560-578, 634-680, 814-836`): Removed `include_band` from `CacheKey`/`_UniqueQueryKey`; tracked `b_key` dedup and enforced `effective_ch_queries <= max_queries_per_widget`; added `_cap_widget_series` prioritizing formula → primary → auxiliary series.
- **BE-WARN-6** (`api/app/dashboard_formula.py:616-646`): Restricted 1-series broadcast to empty `{}` or matching label subsets.
- **BE-WARN-7** (`api/app/routers/dashboards_znv.py:173-189`): Replaced `await request.body()` with streaming chunk read enforcing `max_bytes`.
- **BE-WARN-8..9** (`api/app/services/znv_format.py:79-100, 513-520`): Caught `RecursionError` → `max_depth_exceeded`; expanded `_SECRET_PATTERNS` and `_XSS_PATTERNS`.
- **BE-WARN-10** (`api/app/routers/dashboards_znv.py:86-126`): `ImportRateLimiter` uses `OrderedDict`, evicts empty buckets, caps at `10_000`.
- **BE-WARN-11** (`znv_format.py:265-272`, `template_source.py:71-86`, `dashboards_znv.py:454-468`): Rejects `formula` with `>= 4` base queries; raises `ZnvValidationError` instead of silently dropping.
- **BE-WARN-12** (`api/app/routers/dashboards.py:613`): Aligned `_VARIABLE_KEY_RE` to allow leading underscores.
- **BE-WARN-13** (`scripts/znv:6-135`): Added `--allow-builtin-id` + validation before `fmt`/`sign` + atomic temp-file writes.

### Frontend (16/16 Fixed)
- **UI-CRIT-1..2** (`dashboardsApi.ts`, `DashboardWidgetCard.tsx`): Separated derived `formula` and companion compare (`_cmp`) queries instead of spreading onto base queries; preserved `compareOffset`/`bandRole` in `resolveWidgetSeries`; stopped double-shifting backend compare series.
- **UI-CRIT-3** (`dashboardsApi.ts`, `DashboardWidgetCard.tsx`, `DashboardModals.tsx`): Explicitly honored `compare: { enabled: false }` without falling back to `compareOffset`.
- **UI-CRIT-4** (`OperationalPanels.tsx`): Replaced `try/catch` around `useAppSelector` with unconditional `useContext(ReactReduxContext)` + `useSyncExternalStore`.
- **UI-WARN-1** (`DashboardWidgetCard.tsx`): Rendered min/max shaded bands from backend `bandRole` paired by `queryId`.
- **UI-WARN-2** (`DashboardGridCanvas.tsx`, `DashboardsView.tsx`, `KioskDashboardView.tsx`): Threaded `timeRange` into `DashboardWidgetCard` / `LogsPanelWidget`.
- **UI-WARN-3** (`DashboardWidgetCard.tsx`): Exact matching for `findSeriesOverride` (`queryId`/`seriesKey`) + applied `color`, `'dashed'`, and `scale: 'log'`.
- **UI-WARN-4..6** (`DashboardModals.tsx`): Added 1 MiB client size check, drop extension check, `setRawJson(null)` reset, hid `'replace'` when `!can_replace`, and added all 7 Phase 61 widget types to `WidgetEditorModal`.
- **UI-WARN-7** (`ui/packages/shell/src/index.ts`, `dashboardsApi.ts`): Reused shell `classifyHttpStatus` / `getApiTenantId` in `exportDashboardZnv` and supported RFC 5987 `filename*=` + unquoted `filename=`.
- **UI-WARN-8, 12** (`HeatmapWidget.tsx`): Fixed constant `> 100` `visualMap` scale and extracted `hasCells` for `useEffect` deps.
- **UI-WARN-9** (`OperationalPanels.tsx`): Removed `t` from fetch deps, reset stale state on filter change, and filtered out host-less alerts under active host filter.
- **UI-WARN-10** (`GaugeWidget.tsx`): Clamped `aria-valuenow` to `[safeMin, safeMax]`.
- **UI-WARN-11** (`StatusGridWidget.tsx`): Reset pagination `page` to `0` when `hosts` changes.
- **Compatibility:** Updated hidden-template filter in `DashboardsView.tsx` and `DashboardModals.tsx` to exclude both `'telegraf-host-overview'` and `'zenvora.builtin.telegraf-host-overview'`.

### Final Verification (2026-12-31, EXIT 0 Across All Checks)
- `PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate tests/contracts/fixtures/v1/znv/valid_minimal.znv` → `OK` (`1/1`, `signature=unsigned`).
- `PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate --allow-builtin-id dashboards/builtin/*.znv` → `OK` (`5/5`, `zenvora.builtin.*`, `signature=unsigned`).
- `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_znv_format.py api/tests/test_dashboards_migration_00029.py api/tests/test_dashboard_formula.py api/tests/test_dashboard_query_phase61.py api/tests/test_dashboards_znv_api.py api/tests/test_dashboard_batch_query.py api/tests/test_dashboards_contract.py api/tests/test_dashboards_phase60_fixes.py api/tests/test_dashboards_u13.py api/tests/test_schema_compat.py -q` → **`136 passed, 6 warnings in 5.46s`**.
- `node ui/scripts/check-mfe-boundaries.mjs` → **`0 cross-MFE imports across 13 mfe-* packages (175 files scanned)`**.
- `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/` → **`Test Files 4 passed (4), Tests 46 passed (46)`**.
- `cd ui && bun run --cwd apps/console lint` → **`tsc --noEmit` exit `0`; `i18n content lint passed`**.
