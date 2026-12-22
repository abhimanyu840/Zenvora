# mfe-overview

## Overview

Workspace package `@zenvora/mfe-overview` (`package.json`, v0.1.0, private ESM). Provides the Home overview micro-frontend summarizing fleet health, prioritized attention items, recent audit changes, data freshness, onboarding checklist, and operational value KPIs. Direct dependencies include `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `react`, and `react-redux`. Both `main` and `types` point to `./src/index.ts`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — `OverviewView`, `RoiValuePanel`, `homeApi` ranking/fetches, pitch-demo fixtures, and StyleX styles.
  - [`./src/components/README.md`](./src/components/README.md) — Presentational and checklist Home dashboard card components.
