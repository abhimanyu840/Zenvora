# mfe-dashboards/src

## Overview

Core implementation of the `@zenvora/mfe-dashboards` micro-frontend providing custom 12-column observability dashboards (directory, templates, drag/resize editor, version history, visibility sharing), read-only NOC kiosk wallboard views, air-gap-safe offline PDF/CSV scheduled reports, safe Markdown rendering, and local PNG/CSV/JSON widget exports.

## Interface

- `[index.ts:DashboardsView]` — `[HUMAN REVIEW]` Directory and interactive detail/editor view for `/dashboards` and `/dashboards/:dashboardId`; delegates to `KioskDashboardView` when `?kiosk=1` is present.
- `[index.ts:ReportsView]` — Scheduled offline PDF/CSV reports view with CRUD modal, enable/pause toggle, manual run trigger, expandable run history table, and artifact downloads.
- `[index.ts:KioskDashboardView]` — `[HUMAN REVIEW]` Chrome-free read-only NOC wallboard view authenticating via `X-Kiosk-Token` with 30s auto-refresh, pause control, live clock, and high-contrast toggle.
- `[index.ts:dashboardsSlice]`, `[index.ts:injectedDashboardsReducer]`, `[index.ts:DashboardsState]` — Redux Toolkit slice lazy-injected into `@zenvora/shell` `rootReducer` and state type.
- `[index.ts:setDashboardsLoading]`, `[index.ts:setDashboardsError]`, `[index.ts:setDashboardsList]`, `[index.ts:setTemplatesList]`, `[index.ts:setDashboardTeams]`, `[index.ts:setActiveDashboard]`, `[index.ts:upsertDashboard]`, `[index.ts:removeDashboardFromState]`, `[index.ts:setDashboardVersions]`, `[index.ts:setScheduledReports]`, `[index.ts:upsertScheduledReport]`, `[index.ts:removeScheduledReportFromState]`, `[index.ts:setReportRuns]`, `[index.ts:prependReportRun]`, `[index.ts:resetDashboardsState]` — Exported Redux action creators.
- `[index.ts:DashboardGridCanvas]`, `[index.ts:clampWidgetGeometry]`, `[index.ts:DashboardGridCanvasProps]` — 12-column CSS grid canvas with pointer drag/resize and geometry clamping helper.
- `[index.ts:DashboardWidgetCard]`, `[index.ts:DashboardWidgetCardProps]` — Widget card renderer supporting `chart`, `table`, `number`, `health_list`, `problem_list`, and `text` widgets plus per-widget PNG/CSV/JSON exports and layout controls.
- `[index.ts:SafeTextRenderer]`, `[index.ts:isAllowedLinkHref]`, `[index.ts:SafeTextRendererProps]` — Pure React-node Markdown renderer and strict URL allowlist predicate.
- `[index.ts:DEFAULT_EXPORT_ROW_LIMIT]`, `[index.ts:FORMULA_PREFIX_RE]`, `[index.ts:sanitizeCsvCell]`, `[index.ts:buildCsvContent]`, `[index.ts:buildJsonExportPayload]`, `[index.ts:exportRowsToCsv]`, `[index.ts:exportRowsToJson]`, `[index.ts:exportChartToPng]` — Client-side export helpers (plus exported types `ExportResult`, `ExportBuildOptions`, `CsvBuildOutput`, `JsonExportEnvelope`, `JsonBuildOutput`, `ChartPngExportable` and internal `[exportUtils.ts:sanitizeFilename]`, `[exportUtils.ts:triggerBlobDownload]`).
- `[index.ts:CreateDashboardModal]`, `[index.ts:WidgetEditorModal]`, `[index.ts:ShareDashboardModal]`, `[index.ts:VersionHistoryDrawer]`, `[index.ts:KioskTokensModal]` — Dashboard creation, widget editing, sharing (`[HUMAN REVIEW]`), version snapshot preview/restore, and kiosk token management (`[HUMAN REVIEW]`) modals/drawers with corresponding `*Props` types.
- `[index.ts:*]` (re-exporting `[dashboardsApi.ts]`) — API client helpers (`normalizeDashboardRecord`, `listTemplates`, `fetchDashboardTeams`, `listDashboards`, `getDashboard`, `createDashboard`, `updateDashboard`, `deleteDashboard`, `duplicateDashboard`, `listDashboardVersions`, `restoreDashboardVersion`, `listKioskTokens`, `createKioskToken`, `revokeKioskToken`, `fetchKioskDashboard`, `listScheduledReports`, `createScheduledReport`, `updateScheduledReport`, `deleteScheduledReport`, `triggerReportRun`, `listReportRuns`, `downloadReportRun`, `fetchDashboardLiveData`), DTO types, and demo fixtures (`DEMO_TEAMS`, `DEMO_TEMPLATES`, `DEMO_LIVE_DATA`, `DEMO_DASHBOARDS`, `DEMO_REPORTS`).

## Invariants

- `[DashboardsView.tsx:DashboardsView]` — `[HUMAN REVIEW]` Gates create, edit, duplicate, delete, share, and kiosk token management behind `role === 'operator' || role === 'admin'` (and `activeDashboard?.can_edit !== false` for edits/share/kiosk, `T-34-17`), and caps widgets per dashboard at `MAX_WIDGETS_PER_DASHBOARD = 40`.
- `[DashboardsView.tsx:DashboardsView]` — Returns `<KioskDashboardView />` conditionally before declaring React hooks when `dashboardId && searchParams.get('kiosk') === '1'`; toggling `kiosk=1` on the same mounted component instance would change hook call order.
- `[KioskDashboardView.tsx:KioskDashboardView]` & `[dashboardsApi.ts:fetchKioskDashboard]` — `[HUMAN REVIEW]` Sends the kiosk token strictly in the `X-Kiosk-Token` HTTP header (never query string, never user Bearer session), rejects blank tokens with `ApiError(401)`, reads the token only in memory without persisting to `localStorage`/`sessionStorage`, clears `dashboard`/`liveData` on fetch failure (`T-34-16`), and hides all edit/share/export controls.
- `[DashboardModals.tsx:KioskTokensModal]` — `[HUMAN REVIEW]` Holds the newly minted raw token strictly in ephemeral React state (`newlyMinted`), clears it on modal close (`T-34-16`), never persists it or renders token hashes, and enforces TTL in `1..365` days.
- `[DashboardModals.tsx:CreateDashboardModal]` & `[DashboardModals.tsx:ShareDashboardModal]` — Require a non-empty `teamId` when visibility is `'team'`.
- `[DashboardModals.tsx:WidgetEditorModal]` — Clamps widget width to `3..12`, height to `2..6`, list row limit to `1..50`, and `x` to `<= 12 - clampedW`.
- `[DashboardGridCanvas.tsx:clampWidgetGeometry]` — Enforces `GRID_COLUMNS = 12`, `MIN_WIDGET_W = 3`, `MAX_WIDGET_W = 12`, `MIN_WIDGET_H = 2`, `MAX_WIDGET_H = 6`, `y >= 0`, and `x + w <= 12`.
- `[DashboardWidgetCard.tsx:WidgetChartBody]` — Locks Y-axis to `0..100` when `unit === '%'`, observes resize via `ResizeObserver`, and disposes the ECharts instance on unmount.
- `[SafeTextRenderer.tsx:isAllowedLinkHref]` — `[HUMAN REVIEW]` Permits only `#/` and `https://` URLs without whitespace or control characters (`T-34-12`); disallowed links render strictly as inert plain text, and no raw HTML is ever injected.
- `[exportUtils.ts:sanitizeCsvCell]` — `[HUMAN REVIEW]` Prefixes cells matching `FORMULA_PREFIX_RE = /^[=+\-@\t\r]/` with `'` before RFC-4180 quoting (`T-34-13`); caps CSV/JSON exports at `DEFAULT_EXPORT_ROW_LIMIT = 1000` with a truncation warning; `sanitizeFilename` strips unsafe characters and caps filenames at `80` chars; `exportChartToPng` only downloads data URLs starting with `data:image/png`.
- `[dashboardsApi.ts:normalizeDashboardRecord]` — Normalizes untrusted API payloads by clamping numeric geometry/version fields and defaulting invalid widget types, time ranges, and visibility values to safe enum members.
- `[dashboardsApi.ts:fetchDashboardLiveData]` — Strips double quotes from `variables.host` and `variables.group` before building PromQL label selectors, and uses `Promise.allSettled` to surface `partialErrors` rather than failing the whole dashboard.
- `[ReportsView.tsx:parseRecipients]` — Limits scheduled report recipients to `MAX_RECIPIENTS = 50` unique valid addresses matching `EMAIL_RE`; `ReportsView` gates write/run actions to `operator`/`admin` (`T-34-17`).

## Side Effects

- `[dashboardsSlice.ts:injectedDashboardsReducer]` — Mutates the `@zenvora/shell` Redux store root reducer on module load via `dashboardsSlice.injectInto(rootReducer)`.
- `[dashboardsApi.ts:*]` — Issues authenticated HTTP requests to `/api/v1/dashboards/*`, `/api/v1/kiosk/dashboards/{id}` (`X-Kiosk-Token` header), `/api/v1/reports/*`, `/api/v1/overview`, `/api/v1/hosts`, `/api/v1/incidents`, and `/api/v1/query_range`.
- `[DashboardGridCanvas.tsx:DashboardGridCanvas]` — Attaches and removes `pointermove`, `pointerup`, and `pointercancel` listeners on `window` during drag/resize interactions.
- `[KioskDashboardView.tsx:KioskDashboardView]` — Registers `window.setInterval` timers for 30s snapshot auto-refresh (`KIOSK_REFRESH_INTERVAL_MS = 30_000`) and 1s local clock updates; dispatches `toggleHighContrast()`.
- `[exportUtils.ts:triggerBlobDownload]`, `[exportUtils.ts:exportChartToPng]`, & `[ReportsView.tsx:triggerBlobDownload]` — Create Blob object URLs / anchor elements and trigger browser file downloads (including minimal local PDF blobs built by `[ReportsView.tsx:buildDemoPdfBytes]` in demo mode).
- `[DashboardModals.tsx:copyTextToClipboard]` — Writes share and kiosk URLs to `navigator.clipboard.writeText`.
- `[DashboardsView.tsx:DashboardsView]` & `[ReportsView.tsx:ReportsView]` — Navigate via `react-router` and dispatch `openHelpDrawer`.

## Verification

- `npm --prefix ui test`
