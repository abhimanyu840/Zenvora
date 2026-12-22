# mfe-service-health/src

## Overview

Core source for `@zenvora/mfe-service-health`, providing the tabbed Service Health, SLOs & Capacity workspace, public status page view, REST API client with CSV formula-injection neutralization, and demo evaluation datasets.

## Subdirectories & Boundaries

- [`./charts/README.md`](./charts/README.md) — ECharts visualizations (`ForecastChart`, `SloBurnChart`).
- [`./tabs/README.md`](./tabs/README.md) — Tab panels (`ServicesTab`, `SlosTab`, `CapacityTab`, `ChangesTab`, `ExecutiveTab`).

## Interface

- **Public entry (`index.ts`)**: Re-exports `ServiceHealthSlosView`, `StatusPageView`, and all exports from `serviceHealthApi.ts`.
- **Views**:
  - `[ServiceHealthSlosView.tsx:ServiceHealthSlosView]`, `[ServiceHealthSlosView.tsx:ServiceHealthTabId]`: URL query-parameter (`?tab=`) synced tab shell mounting `ServicesTab`, `SlosTab`, `CapacityTab`, `ChangesTab`, and `ExecutiveTab`.
  - `[StatusPageView.tsx:StatusPageView]`, `[StatusPageView.tsx:StatusPagePayload]`, `[StatusPageView.tsx:StatusPageComponent]`, `[StatusPageView.tsx:StatusPageIncident]`: Public status page displaying overall posture, 30d/90d component uptime, and active incidents.
- **API client (`serviceHealthApi.ts`)**:
  - `[serviceHealthApi.ts:sanitizeCsvCell]`: RFC-4180 CSV escaping with spreadsheet formula-prefix neutralization.
  - Services: `listServices`, `createService`, `updateService`, `deleteService`.
  - SLOs: `listSlos`, `createSlo`, `updateSlo`, `deleteSlo`, `getSloEvaluation`.
  - Capacity & Changes: `listCapacityForecasts`, `listChanges`, `createChange`, `deleteChange`, `listChangeCorrelations`.
  - Executive: `getExecutiveSummary`, `downloadExecutiveExport`.
  - Types: `ServiceTier`, `ServiceHealthStatus`, `SliIndicator`, `SliComparator`, `BudgetStatus`, `CapacityMetricKind`, `ForecastStatus`, `ChangeEventType`, `ServiceDefinition`, `ServiceSlo`, `SloEvaluation`, `CapacityForecastItem`, `CapacityForecastResponse`, `ChangeEvent`, `IncidentCorrelation`, `ChangeCorrelationsResponse`, `ExecutiveSummary`, etc.
- **Demo data (`demoData.ts`)**: `DEMO_SERVICES`, `DEMO_SLOS`, `DEMO_CAPACITY`, `DEMO_CHANGES`, `DEMO_CHANGE_CORRELATIONS`, `DEMO_EXECUTIVE_SUMMARY`.

## Invariants

- **Tab allowlist**: `[ServiceHealthSlosView.tsx:normalizeTab]` restricts `?tab=` to `VALID_TABS` (`services`, `slos`, `capacity`, `changes`, `executive`), defaulting to `services`.
- **CSV formula neutralization**: `[serviceHealthApi.ts:sanitizeCsvCell]` prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` characters with `'` and quotes cells containing commas, quotes, or newlines.
- **Demo fallback on status page**: `[StatusPageView.tsx:StatusPageView]` falls back to `DEMO_STATUS_PAGE` when `dataMode === 'demo'`, `!token`, or `/api/v1/status-page` fails.

## Side Effects

- **Network HTTP calls**:
  - `GET/POST/PUT/DELETE` against `/api/v1/services*`, `/api/v1/slos*`, `/api/v1/capacity/forecasts`, `/api/v1/changes*`, and `/api/v1/services/executive-summary*` in `[serviceHealthApi.ts]`.
  - `GET /api/v1/status-page` in `[StatusPageView.tsx:StatusPageView]`.
- **File downloads**: `[serviceHealthApi.ts:downloadExecutiveExport]` fetches a blob with Bearer auth and clicks/removes a temporary `<a>` element using `URL.createObjectURL` / `URL.revokeObjectURL`.
- **Router & Redux mutations**: `[ServiceHealthSlosView.tsx:handleSelectTab]` updates URL search params with `{ replace: true }` and dispatches `openHelpDrawer('slos')`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
