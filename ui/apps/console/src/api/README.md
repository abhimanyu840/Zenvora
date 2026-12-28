# Legacy UI Metrics API

## Overview
HTTP and SSE client utilities for the standalone root `ui/src/` live metrics viewer, targeting `/api/v1/metrics/query` and `/api/v1/metrics/stream`.

## Interface
- `[metrics.ts:TimeWindow]` — Union type `'15m' | '1h' | '6h'`.
- `[metrics.ts:StreamStatus]` — Union type `'connecting' | 'live' | 'error'`.
- `[metrics.ts:MetricPoint]` — Interface `{ timestamp: string; value: number; host_id: string; metric_name: string; unit: string }`.
- `[metrics.ts:MetricsQueryParams]` — Interface `{ metric_name: string; host_id?: string; window: TimeWindow }`.
- `[metrics.ts:MetricsStreamParams]` — Interface `{ metric_name: string; host_id?: string; since?: string }`.
- `[metrics.ts:fetchMetricsQuery]` — `(params: MetricsQueryParams, token: string, signal?: AbortSignal) => Promise<MetricPoint[]>`; executes `GET /api/v1/metrics/query` with Bearer auth and normalizes array or `{ points }` responses.
- `[metrics.ts:streamMetrics]` — `(params: MetricsStreamParams, token: string, onSample: (point: MetricPoint) => void, onStatus: (status: StreamStatus) => void, signal: AbortSignal) => Promise<void>`; opens an SSE stream via `@microsoft/fetch-event-source` against `GET /api/v1/metrics/stream` and delivers `'sample'` events.
- `[metrics.ts:buildSearchParams]` — Internal helper omitting `undefined` and empty-string query parameters.

## Invariants
- `[metrics.ts:buildSearchParams]` — Parameters with `undefined` or `''` values are excluded from query strings.
- `[metrics.ts:streamMetrics]` — Only SSE events with `event.event === 'sample'` and truthy `event.data` are parsed and forwarded to `onSample`; malformed JSON payloads are silently ignored.
- `[metrics.ts:streamMetrics]` — `onerror` and `onclose` suppress status transition to `'error'` when `signal.aborted` is true.
- `[metrics.ts:fetchMetricsQuery]` — Non-OK HTTP responses throw `Error('Metrics query failed: HTTP <status>')`.

## Side Effects
- `[metrics.ts:fetchMetricsQuery]` — Performs `fetch()` network `GET` request to `/api/v1/metrics/query` with `Authorization: Bearer <token>`.
- `[metrics.ts:streamMetrics]` — Opens a persistent SSE HTTP connection to `/api/v1/metrics/stream` via `fetchEventSource`, invokes `onStatus` (`'connecting'`, `'live'`, `'error'`) and `onSample` callbacks.

## Verification
```bash
npm --prefix ui test
```
