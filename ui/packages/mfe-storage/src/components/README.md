# mfe-storage/src/components

## Overview

Shared navigation and status-mapping component for `@zenvora/mfe-storage`.

## Interface

- `[StorageSubNav.tsx:StorageSubNav]`, `[StorageSubNav.tsx:StorageSubNavProps]`: Sub-navigation pill bar linking `/storage`, `/storage/arrays`, `/storage/capacity`, `/storage/paths`, `/storage/initiators`, and `/integrations`, with optional `Demo Data` badge and binary (`GiB / TiB`) vs. decimal (`GB / TB`) capacity unit toggle (`showUnitToggle`).
- `[StorageSubNav.tsx:stateToStatusKind]`: Maps storage entity states (`ok`/`healthy`, `warning`/`degraded`, `critical`, `not_reporting`, default) to `@zenvora/design-system` `StatusKind`.

## Invariants

- **Active route matching**: `[StorageSubNav.tsx:StorageSubNav]` matches `/storage` with exact equality (`exact: true`) and all other links by exact or prefix match (`${item.to}/`).
- **Default unit fallback**: Reads `state.storage?.capacityUnit ?? 'binary'`.

## Side Effects

- **Redux dispatches**: Dispatches `setCapacityUnit('binary' | 'decimal')` to `storageSlice` when the unit toggle buttons are clicked.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
