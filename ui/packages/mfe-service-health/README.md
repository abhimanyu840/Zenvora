# mfe-service-health

## Overview

Workspace package `@zenvora/mfe-service-health` (`package.json`, v0.1.0, private ESM). Provides the Service Health, SLOs & Capacity micro-frontend along with the public `StatusPageView`. Direct dependencies include `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `echarts`, `react`, `react-redux`, and `react-router`. Both `main` and `types` point to `./src/index.ts`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — `ServiceHealthSlosView`, `StatusPageView`, `serviceHealthApi`, and demo data.
  - [`./src/charts/README.md`](./src/charts/README.md) — `ForecastChart` and `SloBurnChart`.
  - [`./src/tabs/README.md`](./src/tabs/README.md) — `ServicesTab`, `SlosTab`, `CapacityTab`, `ChangesTab`, and `ExecutiveTab`.
