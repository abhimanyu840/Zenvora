# @zenvora/mfe-admin

## Overview

Private workspace micro-frontend package (`package.json`, version `0.1.0`, ESM) providing the Zenvora administration console: users/teams/invites/CSV import, RBAC matrix, OIDC/SAML SSO and UI-only LDAP configuration, copy-once API tokens, multi-tenant quota management, entity resolution review, data retention/privacy/egress controls, immutable audit logs, white-label settings, offline license management, system health/diagnostics, and config bundle promotion. Depends on `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `react`, and `react-redux`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Source entry point (`./src/index.ts`), `adminApi.ts`, `adminSlice.ts`, `AdminView.tsx`, `admin.stylex.ts`, and child domain section components under [`./src/sections/README.md`](./src/sections/README.md).
- Tests (`AdminView.test.tsx`, `AdminCompletenessU20.test.tsx`) are colocated under `src/` and excluded from package runtime exports.
