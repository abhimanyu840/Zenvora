# mfe-incidents

## Overview

Workspace package `@zenvora/mfe-incidents` (v`0.1.0`, private ESM) implementing the Zenvora incident/problem list, problem detail triage workflow, ITSM ticketing modals, post-incident exports, and AI/deterministic RCA evidence drawer.

Manifest: `[package.json]` (`main` and `types` point to `./src/index.ts`). Key dependencies: `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `react`, `react-redux`. Note: `[src/ProblemDetailView.tsx]` imports `react-router` without a direct entry in `package.json`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Public views, RCA evidence drawer, lazy-injected Redux slice, incident API client, and RCA API client.
- Excludes unit test files (`*.test.*`) from contract indexing.
