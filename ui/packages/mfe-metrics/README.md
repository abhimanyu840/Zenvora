# mfe-metrics

## Overview

Workspace package `@zenvora/mfe-metrics` (`package.json`, v0.1.0, private ESM). Provides the Metrics Explorer micro-frontend for querying, streaming, visualizing, and exporting telemetry metrics via PromQL HTTP v1 and SSE. Direct dependencies include `@zenvora/design-system`, `@zenvora/shell`, `@microsoft/fetch-event-source`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `echarts`, `react`, and `react-redux`. Both `main` and `types` point to `./src/index.ts`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Explorer view, ECharts time-series chart, metric/target pickers, summary table, PromQL studio drawer, catalog/formatting helpers, API client, SSE streaming, and lazy-injected `metrics` Redux slice.
