# Legacy UI Components

## Overview
Presentation component directory for the standalone root `ui/src/` live metrics viewer, providing an ECharts time-series line/area chart wrapper.

## Interface
- `[MetricChart.tsx:MetricChartProps]` — Interface `{ points: MetricPoint[]; metricName: string; unit: string }`.
- `[MetricChart.tsx:default]` (`MetricChart`) — Default-exported React component rendering a `380px`-tall ECharts container (`data-testid="metric-chart"`) with smooth line, linear gradient area fill, time x-axis, and axis-triggered tooltip.

## Invariants
- `[MetricChart.tsx:MetricChart]` — When `unit === '%'`, y-axis bounds are fixed to `min: 0, max: 100`.
- `[MetricChart.tsx:MetricChart]` — `chart.setOption` is skipped if `chartRef.current` is not initialized.

## Side Effects
- `[MetricChart.tsx:MetricChart]` — Initializes an ECharts instance on the container DOM node and attaches a `ResizeObserver` that calls `chart.resize()`; disconnects the observer and calls `chart.dispose()` on unmount.

## Verification
```bash
npm --prefix ui test
```
