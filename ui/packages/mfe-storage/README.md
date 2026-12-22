# mfe-storage

## Overview

Workspace package `@zenvora/mfe-storage` (`package.json`, v0.1.0, private ESM). Provides the enterprise storage observability micro-frontend covering multi-site overview, SAN/NAS/NVMe-oF array inventory and details, thin-provisioning capacity forecasts, multipathing triage, and initiator logins. Direct dependencies include `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `react`, `react-redux`, and `react-router`. Both `main` and `types` point to `./src/index.ts`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — `storageApi`, `storageSlice`, `unitFormat`, `demoFixtures`, `storageStyles`, and barrel exports.
  - [`./src/components/README.md`](./src/components/README.md) — `StorageSubNav` and `stateToStatusKind`.
  - [`./src/views/README.md`](./src/views/README.md) — Six storage page views.
