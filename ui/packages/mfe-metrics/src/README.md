# mfe-metrics/src

## Overview

Core source implementation for `@zenvora/mfe-metrics`, providing the Metrics Explorer view, ECharts time-series visualization with alert thresholds/change markers/previous-period overlay, PromQL studio drawer, metric catalog/formatting utilities, target/metric picker popovers, summary table, API client, SSE live streaming, and lazy-injected Redux Toolkit slice.

## Interface

- **Public entry (`index.ts`)**: Re-exports components, catalog helpers, slice/actions/demo builders, and API functions/types.
- **View & UI components**:
  - `[MetricsView.tsx:MetricsView]`: Main explorer page coordinating URL hash hydration, starter views, saved views, live auto-SSE vs. PromQL range queries, CSV/PNG export, dashboard pinning, and alert creation navigation.
  - `[MetricChart.tsx:MetricChart]`, `[MetricChart.tsx:MetricChartProps]`, `[MetricChart.tsx:MetricChartApi]`: ECharts time-series chart with brush-to-zoom, threshold `markLine`, change `markPoint`, comparison series overlay, and `getPngDataUrl()` export handle.
  - `[MetricPicker.tsx:MetricPicker]`, `[MetricPicker.tsx:MetricPickerProps]`: Searchable, category-filtered, keyboard-navigable modal popover for selecting metrics from the catalog.
  - `[TargetPicker.tsx:TargetPicker]`, `[TargetPicker.tsx:TargetPickerProps]`: Multi-select popover for filtering targets by host, group, or `key=value` tag, with quick "Compare servers" (up to 4 hosts).
  - `[MetricsTable.tsx:MetricsTable]`, `[MetricsTable.tsx:MetricsTableProps]`, `[MetricsTable.tsx:MetricsTableRow]`, `[MetricsTable.tsx:buildMetricsTableRows]`: Paginated `DataTable` computing `latest`, `min`, `max`, `avg`, and `sampleCount` per series/host.
  - `[PromqlStudio.tsx:PromqlStudio]`, `[PromqlStudio.tsx:PromqlStudioProps]`, `[PromqlStudio.tsx:explainPromqlExpression]`: Right-side drawer for raw PromQL HTTP v1 range/instant queries, token-aware autocomplete, curated examples, discovered labels/series chips, and plain-English query explanation.
- **Catalog (`metricCatalog.ts`)**:
  - `[metricCatalog.ts:KNOWN_METRIC_CATALOG]`, `[metricCatalog.ts:STARTER_VIEWS]`, `[metricCatalog.ts:mergeLiveMetricCatalog]`, `[metricCatalog.ts:findCatalogMetric]`, `[metricCatalog.ts:formatMetricValue]`, `[metricCatalog.ts:MetricCatalogEntry]`, `[metricCatalog.ts:MetricCategory]`, `[metricCatalog.ts:StarterViewPreset]`.
- **State (`metricsSlice.ts`)**:
  - `[metricsSlice.ts:metricsSlice]`, `[metricsSlice.ts:injectedMetricsReducer]`, `[metricsSlice.ts:MAX_CHART_POINTS]`, `[metricsSlice.ts:MetricsState]`, demo fixtures/builders (`DEMO_LABELS`, `DEMO_SERIES`, `DEMO_TARGETS`, `DEMO_THRESHOLDS`, `buildDemoPoints`, `buildDemoMatrix`, `buildDemoComparisonMatrix`, `buildDemoVector`), and action creators (`setMetricName`, `setAggregation`, `setGroupBy`, `setGroupTagKey`, `setTargets`, `setWindowRange`, `setCustomRange`, `setComparePrevious`, `setAutoRefreshSec`, `setStreamSource`, `setResultView`, `setPromqlExpr`, `setStudioOpen`, `setLoading`, `setBackfill`, `setMatrixSeries`, `setComparisonSeries`, `setInstantSamples`, `setAvailableTargets`, `setThresholds`, `setChangeMarkers`, `setDiscoveredMetrics`, `setLabels`, `setSeriesList`, `appendSample`, `setStreamStatus`, `setQueryError`, `resetPromqlData`).
- **API & query builders (`metricsApi.ts`)**:
  - `[metricsApi.ts:buildPromqlExpression]`, `[metricsApi.ts:buildMetricsPromql]`, `[metricsApi.ts:computeTimeBounds]`, `[metricsApi.ts:translatePromqlError]`.
  - `[metricsApi.ts:fetchPromqlQuery]`, `[metricsApi.ts:fetchPromqlQueryRange]`, `[metricsApi.ts:fetchPromqlLabels]`, `[metricsApi.ts:fetchPromqlSeries]`, `[metricsApi.ts:fetchPromqlLabelValues]`, `[metricsApi.ts:fetchMetricsQuery]`, `[metricsApi.ts:streamMetrics]`, `[metricsApi.ts:fetchMetricTargets]`, `[metricsApi.ts:fetchMetricThresholds]`, `[metricsApi.ts:fetchMetricChangeMarkers]`.
  - Types: `TimeWindow`, `StreamStatus`, `StreamSource`, `PromqlAggregation`, `GroupByMode`, `AutoRefreshInterval`, `ResultViewMode`, `TargetFilterState`, `MetricTargetOption`, `MetricThresholdLine`, `MetricChangeMarker`, `MetricPoint`, `PromqlMatrixSeries`, `PromqlVectorSample`.
- **Styles (`metrics.stylex.ts`)**: `[metrics.stylex.ts:metricsStyles]`.

## Invariants

- **Bounded point buffer**: `[metricsSlice.ts:MAX_CHART_POINTS]` caps `state.points` at `2000` samples in both `[metricsSlice.ts:setBackfill]` and `[metricsSlice.ts:appendSample]`.
- **URL hash allowlist validation**: `[MetricsView.tsx:hydrateFromHash]` validates `metric` and `hosts` against `SAFE_METRIC_NAME_RE` (`/^[a-zA-Z0-9_.:-]+$/`), `window` against `ALLOWED_WINDOWS`, `agg` against `ALLOWED_AGGS`, `groupBy` against `ALLOWED_GROUP_BYS`, and custom `start`/`end` with `Date.parse` finiteness.
- **CSV formula injection neutralization & filename sanitization**: `[MetricsView.tsx:sanitizeCsvCell]` prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'`; `[MetricsView.tsx:sanitizeFilename]` restricts downloaded filenames to `[a-zA-Z0-9._-]+`.
- **HTML escaping in tooltips**: `[MetricChart.tsx:escapeHtml]` escapes tooltip strings and validates dot colors against `/^#[0-9A-Fa-f]{3,8}$/`.
- **PromQL escaping & label validation**: `[metricsApi.ts:buildMetricsPromql]` escapes literal/regex values and only accepts tag keys matching `/^[a-zA-Z_][a-zA-Z0-9_]*$/`.
- **Time bounds floor**: `[metricsApi.ts:computeTimeBounds]` enforces `durationSec >= 60` and `stepSec >= 15` for valid custom ranges.
- **Auto-live eligibility**: `[MetricsView.tsx:isAutoLiveMode]` enables SSE streaming only when `windowRange` is `5m` or `15m`, `aggregation === 'none'`, `groupBy === 'none'`, `!comparePrevious`, `resolvedHostIds.length <= 1`, and `targets.tags.length === 0`.
- **Stale response suppression**: `[MetricsView.tsx:runQuery]` guards state updates with `AbortController` and monotonic `epochRef`.
- **Redux slice registration**: `[metricsSlice.ts:injectedMetricsReducer]` injects the `metrics` slice into `rootReducer` from `@zenvora/shell`.
- **Silent degradation on restricted audit logs**: `[metricsApi.ts:fetchMetricChangeMarkers]` returns `[]` on errors (including HTTP 403/404).

## Side Effects

- **Network HTTP calls**:
  - `GET /api/v1/query`, `/api/v1/query_range`, `/api/v1/labels`, `/api/v1/series`, `/api/v1/label/{name}/values`, `/api/v1/metrics/query`, `/api/v1/hosts`, `/api/v1/alerts/rules`, `/api/v1/audit-logs?limit=50` via `[metricsApi.ts]`.
  - `GET /api/v1/dashboards`, `GET/PUT /api/v1/dashboards/{id}`, `POST /api/v1/dashboards` in `[MetricsView.tsx:handleAddToDashboard]`.
- **SSE streaming**: `[metricsApi.ts:streamMetrics]` opens a long-lived `text/event-stream` connection to `GET /api/v1/metrics/stream` using `@microsoft/fetch-event-source`.
- **Browser storage & clipboard**: `[MetricsView.tsx:handleAddToDashboard]` reads/writes `window.localStorage['zenvora.pinnedCharts']`; `[MetricsView.tsx:handleCopyLink]` writes to `window.location.hash` and `navigator.clipboard.writeText`.
- **File downloads & DOM mutation**: `[MetricsView.tsx:triggerDownload]` appends/clicks/removes a temporary `<a>` element for CSV (using `URL.createObjectURL` / `URL.revokeObjectURL`) and PNG downloads.
- **Timers, observers & listeners**: `window.addEventListener('hashchange', ...)` and `window.setInterval` in `[MetricsView.tsx]`; `ResizeObserver` and ECharts `datazoom`/`brushEnd` listeners in `[MetricChart.tsx]`; `document.addEventListener('mousedown', ...)` in `[MetricPicker.tsx]` and `[TargetPicker.tsx]`.
- **Redux mutations**: Dispatches actions into `@zenvora/shell` (`setSelectedHostId`, `openHelpDrawer`, `createSavedView`, `removeSavedView`, `togglePinSavedView`) and `metricsSlice`.
- **Navigation**: Navigates via React Router or `window.location.hash` to `/alert-rules` and `/logs` in `[MetricsView.tsx]`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
