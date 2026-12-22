# mfe-hosts

## Overview

Workspace package `@zenvora/mfe-hosts` (v`0.1.0`, private ESM) implementing the Zenvora host inventory, host detail, maintenance windows, CSV/CMDB import-export, tag management, and enrolled agent rollout UI.

Manifest: `[package.json]` (`main` and `types` point to `./src/index.ts`). Key dependencies: `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `react`, `react-redux`, `react-router`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Public views, modals, CSV/tag utilities, lazy-injected Redux slice, and REST API client for host inventory and agent management.
- Excludes unit test files (`*.test.*`) from contract indexing.
