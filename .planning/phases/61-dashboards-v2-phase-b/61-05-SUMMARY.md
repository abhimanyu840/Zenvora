---
phase: 61
plan: 05
status: complete
subsystem: ui/mfe-dashboards
tags: [dashboards, znv, import-export, builtin-templates, formula-editor, i18n]
requires: [61-03, 61-04]
provides:
  - builtin-znv-dashboards-5
  - znv-export-import-preview-ui
  - template-instantiate-picker
  - widget-editor-advanced-controls
affects:
  - dashboards/builtin
  - ui/packages/mfe-dashboards
  - ui/packages/shell/src/i18n/en.json
key-files:
  created:
    - dashboards/builtin/storage-capacity.znv
    - dashboards/builtin/platform-health.znv
    - dashboards/builtin/windows-server.znv
    - dashboards/builtin/network-devices.znv
    - dashboards/builtin/telegraf-host-overview.znv
    - ui/packages/mfe-dashboards/src/__tests__/ZnvImportExport.test.tsx
  modified:
    - ui/packages/mfe-dashboards/src/dashboardsApi.ts
    - ui/packages/mfe-dashboards/src/DashboardModals.tsx
    - ui/packages/mfe-dashboards/src/DashboardsView.tsx
    - ui/packages/shell/src/i18n/en.json
requirements-completed: [DB3-01, DB3-05, DB4-02, DB4-03, DB5-02, DB5-03]
security_review: "[HUMAN REVIEW] HR-D8 — NOT REVIEWED"
baseline_commit: de4e111
completed: 2026-12-29
commits: 0
---

# Phase 61 Plan 05: `.znv` Export/Import UI, Formula Editor & 5 Remaining Built-in Dashboards Summary

Authored all 5 remaining built-in `.znv` v1 dashboards under `dashboards/builtin/` with canonical SHA-256 digests, wired `.znv` export/import preview/conflict handling and `instantiateTemplate` in `@zenvora/mfe-dashboards`, added the collapsed `"Advanced"` formula/dual-axis/compare/band/annotations section in `WidgetEditorModal`, updated `en.json` i18n keys (leaving `es.json` untouched), and added 6 Vitest tests in `ZnvImportExport.test.tsx`. No `api/` or `storage/` files modified, no packages installed, no `git commit` run, and `HR-D8` remains **NOT REVIEWED**.

## Files Created & Modified

**Created:**
- `dashboards/builtin/storage-capacity.znv` (`id=storage-capacity`, 5 widgets: pool used %, subscription bar gauge, growth chart with 7d compare, days-to-full table, path health status grid)
- `dashboards/builtin/platform-health.znv` (`id=platform-health`, 6 widgets: ingest rate with band, dual-axis queue & writer lag, ClickHouse/Postgres health KPIs, collector health list, active platform alerts list)
- `dashboards/builtin/windows-server.znv` (`id=windows-server`, 5 widgets, `$host_id` variable: CPU/memory/disk/network, Windows services table)
- `dashboards/builtin/network-devices.znv` (`id=network-devices`, 4 widgets, `$device` variable: dual-axis interface traffic, errors/discards, CPU/memory, device status grid)
- `dashboards/builtin/telegraf-host-overview.znv` (`id=telegraf-host-overview`, 3 widgets, `requires.sources: ["influx-telegraf"]` — hidden from UI template picker; query `A = cpu_usage_idle` with `formula: "100 - A"`)
- `ui/packages/mfe-dashboards/src/__tests__/ZnvImportExport.test.tsx` — 6 tests covering portable `.znv` export + filename sanitization, import preview missing-metric warnings & `"Imported, unsigned"` badge, conflict mode (`copy`/`replace`), two-axis badge guard, hiding `telegraf-host-overview`, and collapsed `"Advanced"` editor controls.

**Modified:**
- `ui/packages/mfe-dashboards/src/dashboardsApi.ts` — added `formula?: string` on `DashboardWidgetConfig`, `origin`/`signature_status`/`requires` on `DashboardTemplate`, and typed helpers `exportDashboardZnv`, `previewImportZnv`, `importDashboardZnv`, `instantiateTemplate`.
- `ui/packages/mfe-dashboards/src/DashboardModals.tsx` — added `ExportZnvModal` (`"Make portable"` default on, `sanitizeFilename`), `ImportZnvModal` (file picker/drag-drop, preview, missing metrics, two-axis `origin` + `signature_status` badge via `formatZnvOriginSignatureBadge`, conflict selector `copy`/`replace`/`cancel`, private by default), defensive hiding of `telegraf-host-overview` / `influx-telegraf` in `CreateDashboardModal`, and collapsed `"Advanced"` section in `WidgetEditorModal` (formula, `seriesOverrides`, compare offset `off`/`1h`/`1d`/`7d`, `includeBand`, annotation layers `problems`/`alerts`/`changes`).
- `ui/packages/mfe-dashboards/src/DashboardsView.tsx` — added **Export (.znv)** menu item in detail `"More ⋯"` menu, **Import (.znv)** button + modal in directory header, defensive filtering of `telegraf-host-overview` / `influx-telegraf` in `visibleTemplates`, and `instantiateTemplate` call when creating from a template.
- `ui/packages/shell/src/i18n/en.json` — added `dashboards.export.znv*`, `dashboards.import.*`, and `dashboards.advanced.*` labels (`es.json` untouched).

## Verification Results

1. `PYTHONPATH=.:api api/.venv/bin/python scripts/znv fmt --update-hash dashboards/builtin/*.znv && PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate dashboards/builtin/*.znv`
   ```
   OK dashboards/builtin/network-devices.znv (id=network-devices, widgets=4, signature=unsigned)
   OK dashboards/builtin/platform-health.znv (id=platform-health, widgets=6, signature=unsigned)
   OK dashboards/builtin/storage-capacity.znv (id=storage-capacity, widgets=5, signature=unsigned)
   OK dashboards/builtin/telegraf-host-overview.znv (id=telegraf-host-overview, widgets=3, signature=unsigned)
   OK dashboards/builtin/windows-server.znv (id=windows-server, widgets=5, signature=unsigned)
   ```
2. `cd ui && bun run --cwd apps/console test -- ../../packages/mfe-dashboards/src/__tests__/ZnvImportExport.test.tsx`
   ```
   Test Files  1 passed (1)
        Tests  6 passed (6)
   ```
3. `cd ui && bun run --cwd apps/console lint`
   ```
   $ tsc --noEmit && node ../../scripts/lint-i18n-content.mjs
   i18n content lint passed (/home/abhimanyu-kumar/code_playground/Zenvora/ui/packages/shell/src/i18n/en.json).
   ```

## Deviations & Fixes

1. **[Rule 1 - Test hook] Wrapped `<Badge>` in `<span data-testid="import-znv-origin-badge">`** — `@zenvora/design-system`'s `<Badge>` did not forward `data-testid`; wrapping it preserved the badge component intact while keeping the selector targetable in `ZnvImportExport.test.tsx`.
2. **[Rule 1 - Test interaction] Used `click` + `getByRole('option')` for `<Select>`** — `<Select>` renders a custom `<button role="combobox">` listbox rather than a native `<select>`.

## `[HUMAN REVIEW]` Gate

- `HR-D8` (Peer review of all built-in dashboards by a non-author): **NOT REVIEWED**

## Self-Check: PASSED

- All 6 created files and 4 modified files exist on disk.
- All 3 verification commands exited 0 with output recorded above.
- No `api/`, `storage/`, or `es.json` files modified; no packages installed; no `git commit` run; `HR-D8` not marked approved.
