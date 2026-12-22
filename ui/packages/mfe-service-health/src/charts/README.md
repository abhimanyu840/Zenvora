# mfe-service-health/src/charts

## Overview

ECharts visualization components for `@zenvora/mfe-service-health`, rendering deterministic OLS capacity saturation forecasts with 95% confidence bands and horizontal SLO error-budget burn bars.

## Interface

- `[ForecastChart.tsx:ForecastChart]`, `[ForecastChart.tsx:ForecastChartProps]`, `[ForecastChart.tsx:HistoricalPoint]`: Line chart plotting observed utilization, dashed OLS projection, shaded 95% confidence band, and a 100% saturation `markLine`.
- `[SloBurnChart.tsx:SloBurnChart]`, `[SloBurnChart.tsx:SloBurnChartProps]`: Horizontal progress-style ECharts bar displaying remaining error budget percentage and burn-rate classification (`>=6x` fast burn, `>2x` warning, otherwise sustainable).

## Invariants

- **Percent clamping**: `[ForecastChart.tsx:clampPct]` clamps all non-finite or out-of-range values to `[0, 100]`; `[SloBurnChart.tsx:SloBurnChart]` clamps `errorBudgetRemainingPct` to `[0, 100]`.
- **Confidence band ordering**: `[ForecastChart.tsx:ForecastChart]` guarantees `low <= proj <= high` and computes non-negative stacked band delta (`Math.max(0, high - low)`).
- **Empty/insufficient data fallback**: `[ForecastChart.tsx:ForecastChart]` renders a status box instead of initializing ECharts when `forecast.status === 'insufficient_data'` or `projection` is empty; `[SloBurnChart.tsx:SloBurnChart]` renders a status box when `observedPct === null` or `errorBudgetRemainingPct === null`.
- **XSS-safe tooltips**: Both charts set `tooltip.renderMode: 'richText'` so formatter output is rendered as plain text rather than HTML.

## Side Effects

- **DOM & chart lifecycle**: Initializes and disposes `echarts` instances and registers `ResizeObserver` callbacks on mount/unmount in `[ForecastChart.tsx:ForecastChart]` and `[SloBurnChart.tsx:SloBurnChart]`.
- **Redux reads**: Reads `uiShell.themeMode` and `uiShell.systemTheme` via `useAppSelector` to apply theme-matched chart palettes.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
