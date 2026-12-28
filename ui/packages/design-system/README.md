# @zenvora/design-system

## Overview
Workspace package (`@zenvora/design-system`, `v0.1.0`, ESM, private) providing 26 UI primitives, ECharts theme helpers, and reusable composite components for all Zenvora micro-frontends. StyleX tokens and themes live in `@zenvora/styles`. Manifest: `[package.json]` (`main`/`types`: `./src/index.ts`, dependencies: `@stylexjs/stylex ^0.19.2`, `@zenvora/styles workspace:*`, peerDependency: `react ^19.0.0`).

## Subdirectories & Boundaries
- [src](./src/README.md) — Barrel exports (`index.ts`), StyleX tokens (`tokens.stylex.ts`), and theme definitions (`themes.stylex.ts`), containing:
  - [src/charts](./src/charts/README.md) — Colorblind-safe ECharts theme factory (`getBaseChartTheme`).
  - [src/components](./src/components/README.md) — Composite domain panels (`ActivityFeedPanel`, `TagEditorBar`).
  - [src/primitives](./src/primitives/README.md) — 26 foundational StyleX UI primitives and data tables.
