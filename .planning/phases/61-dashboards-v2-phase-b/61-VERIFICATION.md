# Phase 61 Verification — Dashboards v2 (Phase B)

**Date:** 2026-12-30
**Baseline commit:** `de4e111` (no `git commit` run during execution)
**Status:** `verified_local_pending_live_stack` (`[HUMAN REVIEW]` gates `HR-D1..HR-D9` remain **NOT REVIEWED**)

## Executed Verification Battery (Exact Output Summary)

| Command | Result |
|---|---|
| `PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate tests/contracts/fixtures/v1/znv/valid_minimal.znv dashboards/builtin/*.znv` | **PASS** — `6/6 OK` (`valid_minimal.znv`, `network-devices.znv`, `platform-health.znv`, `storage-capacity.znv`, `telegraf-host-overview.znv`, `windows-server.znv`, all `signature=unsigned`) |
| `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_znv_format.py api/tests/test_dashboards_migration_00029.py api/tests/test_dashboard_formula.py api/tests/test_dashboard_query_phase61.py api/tests/test_dashboards_znv_api.py api/tests/test_dashboard_batch_query.py api/tests/test_dashboards_contract.py api/tests/test_dashboards_phase60_fixes.py api/tests/test_dashboards_u13.py api/tests/test_schema_compat.py -q` | **PASS** — `121 passed, 6 warnings in 5.44s` |
| `node ui/scripts/check-mfe-boundaries.mjs` | **PASS** — `MFE boundary check passed: 0 cross-MFE imports across 13 mfe-* packages (174 files scanned).` |
| `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/` | **PASS** — `Test Files 3 passed (3), Tests 33 passed (33)` (`Phase61Widgets.test.tsx`: `12`, `ZnvImportExport.test.tsx`: `6`, `DashboardsAndReports.test.tsx`: `15`) |
| `cd ui && bun run --cwd apps/console lint` | **PASS** — `tsc --noEmit` exit `0`; `i18n content lint passed (/home/abhimanyu-kumar/code_playground/Zenvora/ui/packages/shell/src/i18n/en.json).` |

## Test Contract Updates During Wave 4
- `api/tests/test_dashboards_u13.py:760-768` — updated template list expectation from 3 Phase A built-ins to all 7 visible built-ins (3 Phase A + 4 Phase B) and asserted `Telegraf Host Overview` is hidden.
- `ui/packages/mfe-dashboards/src/__tests__/DashboardsAndReports.test.tsx` (`U13-01`) — updated mock and assertion from `POST /api/v1/dashboards` to `POST /api/v1/dashboards/templates/server_overview/instantiate`.

## CI Gate Added
- `.github/workflows/ci.yml:309-310` — added `PYTHONPATH=.:api python3 scripts/znv validate ...` and `PYTHONPATH=.:api pytest ...` covering `test_znv_format.py`, `test_dashboards_migration_00029.py`, `test_dashboard_formula.py`, `test_dashboard_query_phase61.py`, and `test_dashboards_znv_api.py`.

## Not Executed / Deferred
- Live Compose stack + browser/Playwright E2E checks (no running containers or dev servers).
- Postgres migration `00029` live `up`/`down`/`up` execution against a running PostgreSQL instance (only SQL structure tests run).
- ClickHouse live query execution for `time_shift` / `include_band` / formulas (unit-tested with fake executors).
- `1,000`-server live load benchmark.

## `[HUMAN REVIEW]` Gates (ALL **NOT REVIEWED**)
- `HR-D1`: Migration `00029` (RLS, reversibility, `template_key` reuse, `znv_id` partial index)
- `HR-D2`: `.znv` validator and import path (limits, `object_pairs_hook`, `validate_regex`, secret scanner)
- `HR-D3`: Optional Ed25519 signing/verification (`PINNED_PUBLIC_KEYS` empty; deferred decision `B-6` still open)
- `HR-D4`: Export contents (leak stripping, `$host_id` portabilization)
- `HR-D5`: New API endpoints (`dashboards_znv.py`: RBAC, rate limit, audit, error envelope)
- `HR-D6`: Bounded formula engine & query compiler (missing SQL `LIMIT`/`max_execution_time` noted)
- `HR-D7`: Text & annotation tooltip sanitization (`isAllowedLinkHref`, HTML escaping)
- `HR-D8`: Peer review of all 5 built-in `.znv` dashboards
- `HR-D9`: Cache keys (`7-tuple` `CacheKey`) and batch endpoint
