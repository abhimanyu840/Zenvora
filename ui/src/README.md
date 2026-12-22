# Legacy Root UI App

## Overview
Standalone single-screen live metrics viewer (`ui/src/`) providing metric selection, host filtering, time window toggles (`15m`/`1h`/`6h`), Bearer token input, backfill query, and real-time SSE streaming.

Child contracts:
- [api](./api/README.md) — `/api/v1/metrics/query` and `/api/v1/metrics/stream` clients.
- [components](./components/README.md) — ECharts `MetricChart` wrapper.

## Interface
- `[App.tsx:MAX_CHART_POINTS]` — Exported constant (`2000`) capping buffered chart points.
- `[App.tsx:default]` (`App`) — Root React component orchestrating backfill via `fetchMetricsQuery`, live updates via `streamMetrics`, error alert banner, and `MetricChart`.
- `[App.tsx:appendBoundedPoint]` — Internal helper appending a sample and slicing to the most recent `MAX_CHART_POINTS`.
- `[main.tsx]` — Entry point mounting `<StrictMode><App /></StrictMode>` into `#root`.

## Invariants
- `[App.tsx:MAX_CHART_POINTS]` — Both initial backfill results and incremental SSE appends are bounded to at most `2000` points (oldest points evicted first).
- `[App.tsx:loadAndStream]` — Stale async callbacks are ignored once `active` is `false` or `controller.signal.aborted` is `true`.
- `[main.tsx:rootEl]` — Throws `Error('Root element #root not found')` if `#root` is missing from the DOM.

## Side Effects
- `[App.tsx:useEffect]` — Creates an `AbortController`, invokes `fetchMetricsQuery` and `streamMetrics` on changes to `metricName`, `hostId`, `windowRange`, or `token`, and aborts on cleanup.
- `[App.tsx:DEFAULT_DEV_TOKEN]` — Reads `import.meta.env.VITE_DEV_TOKEN` with a local-only development fallback token.
- `[main.tsx]` — Calls `createRoot(rootEl).render(...)` against the DOM.

## Verification
```bash
npm --prefix ui test
```
