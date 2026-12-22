# mfe-service-health/src/tabs

## Overview

Tab panel components mounted by `ServiceHealthSlosView` covering business service CRUD, SLO definition and error-budget evaluation, deterministic capacity forecasting, change event correlation, and executive summary reporting with CSV/PDF export.

## Interface

- `[ServicesTab.tsx:ServicesTab]`: Searchable business services table with create/edit drawer and delete confirmation modal; gates mutations to `admin` and `operator` roles.
- `[SlosTab.tsx:SlosTab]`: Service-filtered card grid of SLO evaluations embedding `SloBurnChart`, with create/edit drawer and delete confirmation modal.
- `[CapacityTab.tsx:CapacityTab]`: Toolbar for metric (`disk`/`cpu`/`memory`), lookback window (`7`/`14`/`30` days), and horizon (`14`/`30`/`60`/`90` days), displaying per-host OLS regression cards with collapsible `ForecastChart`.
- `[ChangesTab.tsx:ChangesTab]`: Split view of correlated incidents and recorded change events, with drawer to record new deploy/config/schema/rollback/maintenance events and delete actions.
- `[ExecutiveTab.tsx:ExecutiveTab]`: Executive KPI posture cards, problem severity breakdown, top risks list, internal `ExecutiveTrendChart` (ECharts), and CSV/PDF export actions.

## Invariants

- **RBAC write gating**: `[ServicesTab.tsx:ServicesTab]`, `[SlosTab.tsx:SlosTab]`, and `[ChangesTab.tsx:ChangesTab]` compute `canWrite = role === 'admin' || role === 'operator'` and hide/guard create, edit, and delete controls for read-only roles.
- **SLO target & threshold validation**: `[SlosTab.tsx:handleSave]` requires non-empty `name`, `0 < target_pct <= 100`, a selected `service_id` on create, and a finite number when `threshold_value` is non-empty.
- **Service & change validation**: `[ServicesTab.tsx:handleSave]` requires non-empty `name` and disables `slug` editing on existing services; `[ChangesTab.tsx:handleSubmit]` requires non-empty `title`.
- **CSV/PDF export locking**: `[ExecutiveTab.tsx:ExecutiveTab]` disables both export buttons while `exporting !== null`.
- **Demo/live isolation**: All five tabs return fixture data from `../demoData` when `uiShell.dataMode === 'demo'`.
- **Tooltip safety**: `[ExecutiveTab.tsx:ExecutiveTrendChart]` uses `tooltip.renderMode: 'richText'`.

## Side Effects

- **Network HTTP calls**: Invokes `../serviceHealthApi` helpers (`listServices`, `createService`, `updateService`, `deleteService`, `listSlos`, `createSlo`, `updateSlo`, `deleteSlo`, `listCapacityForecasts`, `listChanges`, `createChange`, `deleteChange`, `listChangeCorrelations`, `getExecutiveSummary`, `downloadExecutiveExport`).
- **Browser download**: `[ExecutiveTab.tsx:handleExport]` delegates to `downloadExecutiveExport` which triggers an object-URL file download.
- **DOM & chart lifecycle**: `[ExecutiveTab.tsx:ExecutiveTrendChart]` initializes/disposes an ECharts instance and attaches a `ResizeObserver`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
