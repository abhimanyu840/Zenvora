# Shell Router

## Overview
Lazy-loaded React Router route table for `@zenvora/shell`, connecting all micro-frontend packages (`@zenvora/mfe-*`), shell pages (`LoginPage`, `InvitePage`, `HelpPage`, `StoriesGalleryPage`), skeleton Suspense fallbacks, role guards, and legacy hash route redirects.

## Interface
- `[AppRouter.tsx:AppRouter]` — Exported component returning `<Routes>` covering:
  - Primary routes: `/home`, `/servers`, `/servers/:hostId`, `/service-map`, `/metrics`, `/logs`, `/traces`, `/storage` (+ `/arrays`, `/arrays/:arrayId`, `/capacity`, `/paths`, `/initiators`), `/problems`, `/problems/:id`, `/alert-rules`, `/dashboards`, `/dashboards/:dashboardId`, `/kiosk/dashboards/:dashboardId`, `/reports`, `/slos`, `/status`.
  - Role-guarded routes: `/integrations` (`operator`, `admin`), `/admin/users` (`admin`), `/admin/privacy` (`admin`), `/admin/audit` (`admin`, `auditor`), `/admin/settings` (`admin`).
  - Help & utility routes: `/help`, `/help/glossary`, `/help/scope`, `/help/guides`, `/help/changelog`, `/help/support`, `/help/status`, `/how-it-works`, `/stories`, `/login`, `/invite`.
  - Legacy redirects: `/overview` -> `/home`, `/hosts` -> `/servers`, `/hosts/:hostId` -> `/servers/:hostId` (URI-encoded via `LegacyHostDetailRedirect`), `/topology` -> `/service-map`, `/incidents` -> `/problems`, `/alerts` -> `/alert-rules`, `/connections` -> `/integrations`, `/admin` -> `/admin/users`.
- `[AppRouter.tsx:RoleGuard]` — Internal route guard checking `s.auth.role` against `allowedRoles` and redirecting unauthorized users to `/home`.
- `[AppRouter.tsx:ALLOWED_LANDING_PAGES]` — Allowlist set `{'/home', '/servers', '/problems', '/metrics', '/dashboards', '/slos'}`.

## Invariants
- `[AppRouter.tsx:AppRouter]` — Root (`/`) and wildcard (`*`) routes redirect to `uiShell.defaultLandingPage` only if it is in `ALLOWED_LANDING_PAGES`; otherwise they fall back to `'/home'`.
- `[AppRouter.tsx:RoleGuard]` — Missing/empty `auth.role` defaults to `'viewer'`.
- `[AppRouter.tsx:LegacyHostDetailRedirect]` — Encodes dynamic `:hostId` with `encodeURIComponent`.

## Side Effects
None

## Verification
```bash
npm --prefix ui test
```
