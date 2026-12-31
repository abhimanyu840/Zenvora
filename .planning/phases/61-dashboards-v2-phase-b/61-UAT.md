# Phase 61 UAT — Dashboards v2 (Phase B)

**Date:** 2026-12-30
**Status:** `verified_local_pending_live_stack`

## Automated Local Checks (`5/5` PASS)
1. `.znv` CLI validation (`scripts/znv validate`): **PASS** (`6/6 OK`)
2. Backend pytest battery (10 files): **PASS** (`121 passed, 6 warnings in 5.44s`)
3. MFE boundary check (`check-mfe-boundaries.mjs`): **PASS** (`0` violations across `174` files)
4. Frontend Vitest (`mfe-dashboards` all 3 suites): **PASS** (`33/33 passed`)
5. Frontend typecheck & i18n lint (`tsc --noEmit` + `lint-i18n-content.mjs`): **PASS** (exit `0`)

## Live Stack / Browser UAT Checks (`0/5` run — `pending_live_stack`)
1. Run Goose migration `00029` `up` → `down` → `up` against live PostgreSQL and verify `FORCE ROW LEVEL SECURITY` and existing Phase 60 dashboards.
2. Export a dashboard as `.znv` (`portable=true`), verify `X-Znv-Portable-Changes` and absence of tenant/user/token fields, then import via preview (`"Imported, unsigned"` badge) using `copy` and `replace`.
3. Instantiate each of the 4 visible Phase B built-ins (`Storage Capacity`, `Platform Health`, `Windows Server`, `Network Devices`) and confirm `Telegraf Host Overview` is hidden.
4. Exercise formula (`100 - A`), dual y-axis, compare overlay (`1h`/`1d`/`7d`), min/max bands, and annotations in the live editor and chart view.
5. Exercise `GaugeWidget`, `HeatmapWidget`, `StatusGridWidget`, `AlertsListWidget`, `LogsPanelWidget`, and `SloPanelWidget` against live API data (and confirm operational panels stay excluded in kiosk mode).

## Open Escalated Decisions (from EGM Review)
- `B-6`: Defer Ed25519 signing/verification (`scripts/znv sign`, `PINNED_PUBLIC_KEYS`) until release keys exist, vs keep optional signing wired with empty keys.
- `M-1`: Confirm final `1,000`-server `StatusGridWidget` / `HeatmapWidget` data path vs deferring until dedicated fleet projection endpoint exists.
- Stage 8: Confirm keeping `telegraf-host-overview.znv` (currently hidden & fixture-validated) vs deferring until `influx-telegraf` ingest exists.

## `[HUMAN REVIEW]` Status
All gates `HR-D1..HR-D9` remain **NOT REVIEWED**.
