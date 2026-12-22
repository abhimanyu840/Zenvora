# @zenvora/mfe-connections

## Overview

Private workspace micro-frontend package (`package.json`, version `0.1.0`, ESM) serving as Zenvora's unified "Add Data / Integrations" hub: host agent enrollment and rollout, agentless collectors (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`), existing tool connectors (`servicenow`, `dynatrace`, `manageengine`), storage array onboarding and credential health, database/storage source connections, notification channels, air-gapped AI engine settings, data retention policy, and Universal Telemetry JSON mapping studio. Depends on `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `react`, and `react-redux`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Source entry point (`./src/index.ts`), `ConnectionsHubView.tsx`, API clients, Redux slice, validation, error classification, demo fixtures, and StyleX styles.
- [`./src/catalog/README.md`](./src/catalog/README.md) — Static 21-item integration catalog and category filter.
- [`./src/components/README.md`](./src/components/README.md) — Reusable form fields, cards, icons, and onboarding wizards (`AddServerWizard`, `RemoteMonitorWizard`, `StorageOnboardingWizard`).
- [`./src/tabs/README.md`](./src/tabs/README.md) — Domain tab views rendered by `ConnectionsHubView`.
- Tests (`ConnectionsHub.test.tsx`, `StorageSources.test.tsx`, `Wizards.test.tsx`, `validation.test.ts`) are colocated under `src/` and excluded from package runtime exports.
