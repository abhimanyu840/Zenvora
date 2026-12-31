---
status: verified_local_pending_live_stack
phase: 60-dashboards-v2-phase-a
source: 60-01-SUMMARY.md, 60-02-SUMMARY.md, 60-03-SUMMARY.md, 60-04-SUMMARY.md, 60-05-SUMMARY.md
baseline_head: de4e111
started: 2026-12-30T01:48:00+05:30
updated: 2026-12-30T01:50:00+05:30
---

## Current Test

[automated checks complete — awaiting live stack for browser/E2E UAT]

## Summary

- **Automated / Local checks:** `4/4` passed
- **Live Stack / Browser UAT checks:** `0/5` run (`pending_live_stack` — no containers running and none of ports `3000`, `5173`, `8000`, `8080`, `8123`, `5432`, `6379`, `4317`, `4318`, `9443` listening at check time)
- **`[HUMAN REVIEW]` gates:** `2/2` deferred (`4bcdecc` kiosk token response/URL stripping, `c9c7ac7` batched query tenant cache keys)

## Automated Checks (Verified 2026-12-30)

| Check | Command | Result | Details |
|---|---|---|---|
| A1 — MFE import boundary check | `node ui/scripts/check-mfe-boundaries.mjs` | **pass** | `0 cross-MFE imports across 13 mfe-* packages (168 files scanned)` |
| A2 — Phase 60 API pytest suite | `api/.venv/bin/python -m pytest api/tests/test_dashboard_batch_query.py api/tests/test_dashboards_contract.py api/tests/test_dashboards_phase60_fixes.py api/tests/test_dashboards_u13.py -q` | **pass** | `28 passed, 2 warnings in 3.40s` |
| A3 — `mfe-dashboards` Vitest suite | `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx` | **pass** | `15 passed (15) in 3.40s` |
| A4 — `@zenvora/console` TypeScript & i18n lint | `cd ui && bun run --cwd apps/console lint` | **pass** | `tsc --noEmit` exit `0`; `i18n content lint passed (en.json)` |

## Live / Interactive Tests (Pending Running Stack)

1. **Create each built-in template (`fleet_overview`, `server_detail`, `problems_alerts`)**
   - Expected: All 3 built-ins create without schema error, render real host/metric data (no silent CPU fallback), and show `Configuration error` on invalid metric widgets.
   - Result: `pending_live_stack`

2. **View vs. Edit mode & `"⋯"` menu (`DB-F2`, `DB-F3`, `DB-F7`, `DB-F8`)**
   - Expected: View mode hides mutation controls, filter changes do not mark dirty, titles wrap to 2 lines with full tooltip, actions live inside `"⋯"` and `"More ⋯"`, and freshness badge reflects `liveData.fetchedAt`.
   - Result: `pending_live_stack`

3. **Multi-series `by (host_id)`, Top N horizontal bar, legend & crosshair sync**
   - Expected: Multi-series charts render outside-canvas HTML table legend (`Last`/`Min`/`Max`/`Avg`) with toggle buttons, Top N displays capped series badge, and hovering syncs crosshair across time-series widgets only (not `top_n`).
   - Result: `pending_live_stack`

4. **4-query `WidgetEditorModal` & `POST /api/v1/dashboards/query` live behavior**
   - Expected: `MetricPicker` and `TargetPicker` from `@zenvora/metric-kit` populate real metrics/hosts, debounced live preview works with `AbortController`, and batched query enforces `24`/`4`/`20`/`6h rate()` limits cleanly.
   - Result: `pending_live_stack`

5. **Share modal & Kiosk token flow (`[HUMAN REVIEW]` on `4bcdecc`)**
   - Expected: Share modal saves with required `name`; Kiosk token creation returns `token_meta` and tokenless `kiosk_url`, sending `X-Kiosk-Token` header only.
   - Result: `pending_live_stack`

## Deferred `[HUMAN REVIEW]` Gates

- `4bcdecc`: kiosk `token_meta` response shape and tokenless `kiosk_url` (`[HUMAN REVIEW]`, deferred to real-server validation)
- `c9c7ac7`: `POST /api/v1/dashboards/query` per-tenant cache keys and concurrency cap (`[HUMAN REVIEW]`, deferred to real-server validation)

## Benchmark Artifact

- Existing synthetic micro-benchmark report on disk: `docs/validation/phase-60-dashboard-bench.md` (`scripts/bench_dashboard_query.py`, 100 & 1,000 simulated servers; not re-run in this check).

## Gaps

- Live browser/API UAT against the running Compose stack (`--profile lite` or `--profile standard`) and `ui/` dev server has not yet been executed in this session.
