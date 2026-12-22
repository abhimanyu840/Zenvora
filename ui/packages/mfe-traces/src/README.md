# mfe-traces/src

## Overview

Source implementation for `@zenvora/mfe-traces`, providing the distributed Trace Explorer view with service/status/time-window filtering, paginated trace listing, trace detail fetching, and a hierarchical span waterfall visualization.

## Interface

- **Public entry (`index.ts`)**: Re-exports `TraceExplorerView`, `TraceWaterfall`, `TraceWaterfallProps`, `fetchTraces`, `fetchTraceById`, and trace API types.
- **Components**:
  - `[TraceExplorerView.tsx:TraceExplorerView]`: Full page view managing filter controls (`serviceName`, `statusCode`, `windowKey`), offset pagination (`PAGE_SIZE = 20`), trace list selection, and on-demand trace detail panel.
  - `[TraceWaterfall.tsx:TraceWaterfall]`, `[TraceWaterfall.tsx:TraceWaterfallProps]`: Renders ordered parent-child span rows with indentation, status badges, error messages, up to 4 span attributes, proportional timeline bars, and millisecond durations.
- **API client (`tracesApi.ts`)**:
  - `[tracesApi.ts:fetchTraces]`: Queries `GET /api/v1/traces` with optional `service_name`, `status_code`, `min_duration_ms`, `window`, `limit`, and `offset`.
  - `[tracesApi.ts:fetchTraceById]`: Queries `GET /api/v1/traces/{encodeURIComponent(traceId)}`.
  - Types: `TraceWindow`, `TraceStatusCode`, `TraceSummary`, `TraceSpan`, `TracesQueryParams`, `TracesListResponse`, `TraceDetailResponse`.
- **Styles (`traces.stylex.ts`)**: `[traces.stylex.ts:tracesStyles]`.

## Invariants

- **Tree cycle & orphan safety**: `[TraceWaterfall.tsx:buildOrderedWaterfall]` tracks visited span IDs to guard against disconnected cycles in malformed telemetry, treats self-parented or missing-parent spans as roots, and sorts siblings deterministically by `start_time` then `span_id`.
- **Bounded indentation & bar geometry**: `[TraceWaterfall.tsx:MAX_INDENT_DEPTH]` caps visual nesting at `16`; timeline bar `leftPct` is clamped to `[0, 99]` and `widthPct` to `[1, 100 - leftPct]` (or `leftPct: 0, widthPct: 100` when `totalSpanMs <= 0`).
- **Attribute chip cap**: `[TraceWaterfall.tsx:TraceWaterfall]` displays at most `4` entries from `span.span_attrs` per row.
- **Duration sanitization**: `[TraceWaterfall.tsx:formatDurationMs]` falls back to `0.0 ms` for non-finite or negative durations.
- **Filter reset on change**: `[TraceExplorerView.tsx:TraceExplorerView]` resets `offset` to `0` whenever `serviceName`, `statusCode`, or `windowKey` changes.
- **In-flight cancellation**: `[TraceExplorerView.tsx:TraceExplorerView]` aborts pending list and detail fetches on unmount or parameter change via `AbortController`.

## Side Effects

- **Network HTTP calls**: `GET /api/v1/traces` and `GET /api/v1/traces/{traceId}` via `@zenvora/shell` `apiFetch` in `[tracesApi.ts:fetchTraces]` and `[tracesApi.ts:fetchTraceById]`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
