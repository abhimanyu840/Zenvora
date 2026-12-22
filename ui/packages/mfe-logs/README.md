# mfe-logs

## Overview

Workspace package `@zenvora/mfe-logs` (v`0.1.0`, private ESM) implementing the Zenvora log explorer, live SSE tailing, stacked severity histogram, log context drawer, role-gated PII reveal, saved searches, and CSV/JSONL export UI.

Manifest: `[package.json]` (`main` and `types` point to `./src/index.ts`). Key dependencies: `@zenvora/design-system`, `@zenvora/shell`, `@microsoft/fetch-event-source`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `echarts`, `react`, `react-redux`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Public log explorer view, lazy-injected Redux slice, log API/SSE client, drawer, histogram, and sanitization utilities.
- Excludes unit test files (`*.test.*`) from contract indexing.
