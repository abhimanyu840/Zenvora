# @zenvora/shell

## Overview
Host application shell workspace package (`@zenvora/shell`, `v0.1.0`, ESM, private) providing the Redux Toolkit store, React Router micro-frontend orchestration, authentication/SSO/invite flows, i18n, offline help center, NOC wallboard, and enterprise layout chrome. Manifest: `[package.json]` (`main`/`types`: `./src/index.ts`; dependencies: `@zenvora/design-system *`, `@reduxjs/toolkit ^2.16.0`, `@stylexjs/stylex ^0.19.2`, `react ^19.3.1`, `react-dom ^19.3.1`, `react-redux ^9.3.1`, `react-router ^8.5.3`).

## Subdirectories & Boundaries
- [src](./src/README.md) — Barrel exports, bootstrap (`main.tsx`), local analytics, `#/stories` gallery, and Vitest polyfills, containing:
  - [src/api](./src/api/README.md) — Centralized `apiFetch` client, auth/SSO/invite helpers, overview, and saved-views APIs.
  - [src/components](./src/components/README.md) — Guided tour, in-context help drawer, and keyboard shortcuts modal.
  - [src/config](./src/config/README.md) — Brand configuration defaults and white-label resolver.
  - [src/data](./src/data/README.md) — Offline help guides, FAQ, and changelog catalog.
  - [src/i18n](./src/i18n/README.md) — `en`/`es` dictionaries, `t`/`tp` helpers, and `Intl` formatters.
  - [src/layout](./src/layout/README.md) — `AppShell`, auth flows, `HelpPage`, `PresenterOverlay`, and `UserPreferencesModal`.
  - [src/router](./src/router/README.md) — Lazy-loaded MFE route table, `RoleGuard`, and legacy redirects.
  - [src/store](./src/store/README.md) — Redux Toolkit `combineSlices` store and 5 shell slices.
