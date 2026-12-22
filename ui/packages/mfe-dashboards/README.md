# mfe-dashboards

## Overview

Workspace package `@zenvora/mfe-dashboards` (v`0.1.0`, private ESM) implementing custom dashboards, built-in templates, read-only NOC kiosk displays, scheduled offline PDF/CSV reports, safe Markdown text widgets, and local PNG/CSV/JSON exports.

Manifest: `[package.json]` (`main` and `types` point to `./src/index.ts`). Key dependencies: `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `echarts`, `react`, `react-redux`, `react-router`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Public views, grid canvas, widget renderer, safe Markdown renderer, export utilities, modals/drawers, lazy-injected Redux slice, and REST API client.
- Excludes `__tests__/` from contract indexing.
