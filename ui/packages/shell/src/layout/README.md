# Shell Layout & Pages

## Overview
Primary application chrome, authentication flows, help center, NOC wallboard HUD, presenter mode overlay, user preferences modal, and legacy report/dashboard placeholder views for `@zenvora/shell`.

## Interface
- `[AppShell.tsx:AppShell]` — Root workspace shell providing `QueryClientProvider`, StyleX theme switching (`darkTheme`, `lightTheme`, `highContrastDarkTheme`, `highContrastLightTheme`), collapsible navigation rail with RBAC filtering and pinned saved views, mobile drawer, header workspace switcher, notification bell popover, command palette (`Ctrl/Cmd+K`), `g`-chord shortcuts, `?` shortcut modal, idle session warning/timeout (`14m`/`15m`), demo scenario banner, NOC wallboard rotation HUD, kiosk/standalone auth modes, and `<AppRouter />`.
- `[AppShell.stylex.ts:shellStyles]` — StyleX stylesheet consumed by `AppShell`.
- `[LoginPage.tsx:LoginPage]` — Full-page enterprise login portal (`data-testid="login-page"`) with SSO email discovery (`discoverSsoByEmail`), evaluation workspace entry, collapsible Advanced section (API Bearer Token and Base64 SAML 2.0 assertion exchange via `/api/v1/enterprise/sso/saml/exchange`), and remember-device email persistence.
- `[LoginPage.stylex.ts:styles]` — StyleX stylesheet consumed by `LoginPage`.
- `[SignInModal.tsx:SignInModal]` — Modal workspace authentication dialog supporting `API Token`, `OIDC SSO` (catalog from `/api/v1/enterprise/sso/providers` with `FALLBACK_OIDC_PROVIDERS`), `SAML 2.0` exchange, and `LDAP` (validation only — intentionally rejects client-side token bypass per human-review gate).
- `[InvitePage.tsx:InvitePage]` — Invitation acceptance view parsing `?token=`, `?role=`, `?workspace=` query params, calling `acceptInvite`, establishing Redux session/tenant state, and routing to `/home`.
- `[IdleTimeoutModal.tsx:IdleTimeoutModal]` (`IdleTimeoutModalProps`) — Small `Modal` supporting `'idle'` warning countdown (`Stay signed in` / `Sign out`) and `'reauth'` token confirmation prompt.
- `[HelpPage.tsx:HelpPage]` (`HelpPageProps`, `HelpSection`: `'glossary' | 'scope' | 'guides' | 'changelog' | 'support' | 'status'`) — Offline Help Center with searchable glossary, scope/non-goals, searchable guides & FAQ with onboarding quick actions, changelog, local-first feedback capture/JSON export (`zenvora.feedback.<tenantId>`), admin-only redacted support bundle download (`POST /api/v1/admin/diagnostics/bundle`), and interactive "How it works" pipeline status bound to `GET /api/v1/workspace-status`.
- `[PresenterOverlay.tsx:PresenterOverlay]` — Floating bottom-right demo presenter guide (`data-testid="presenter-overlay"`) visible only when `dataMode === 'demo' && presenterMode`, with 6 scenario steps across 4 audiences (`noc`, `sre`, `executive`, `security`).
- `[UserPreferencesModal.tsx:UserPreferencesModal]` — Three-tab modal (`general`, `appearance`, `notifications`) hydrating/saving preferences via `/api/v1/users/me/preferences` (`GET`/`PUT`) and dispatching `uiShellSlice` updates.
- `[ReportViews.tsx:DashboardsView]`, `[ReportViews.tsx:ReportsView]` — Legacy empty-state views with tab bar (superseded in routing by `@zenvora/mfe-dashboards`).

## Invariants
- `[AppShell.tsx:AppShell]` — Unauthenticated users in live mode outside standalone auth routes (`/login`, `/invite`) and kiosk mode are redirected to `/login`.
- `[AppShell.tsx:AppShell]` — Resolves `directionOverride === 'auto'` to `'ltr'` regardless of locale (does not call `getLocaleDirection`).
- `[AppShell.tsx:isAllowedCommandId]` — Command palette IDs and `localStorage`-restored recent commands must start with `nav:/` (excluding `nav://`), `host:`, `problem:`, `rule:`, or `action:`.
- `[SignInModal.tsx:SignInModal]` — LDAP tab never issues a client-side token bypass; it displays a message requiring a verified backend LDAP endpoint.
- `[HelpPage.tsx:handleDownloadSupportBundle]` — Support bundle download is gated to `role === 'admin' && Boolean(token)`.
- `[HelpPage.tsx:MAX_FEEDBACK_ENTRIES]` — Local feedback entries stored per tenant are capped at `50`.
- `[PresenterOverlay.tsx:PresenterOverlay]` — Returns `null` unless `dataMode === 'demo'` and `presenterMode` is `true`.
- `[UserPreferencesModal.tsx:UserPreferencesModal]` — Offers `'no-preference'` for `reducedMotion` and `'deuteranopia'`/`'protanopia'`/`'tritanopia'` for `colorBlindMode`, whereas `uiShellSlice` reducers coerce values outside `'reduce'` / `'high-differentiation'` back to `'system'` / `'standard'`.

## Side Effects
- `[AppShell.tsx:AppShell]` — Mutates `document.title`, favicon `<link>`, `document.documentElement` (`lang`, `dir`, `style.colorScheme`, `dataset.*`); binds `window` listeners (`keydown`, `pointerdown`, `prefers-color-scheme` `change`); runs intervals for demo scenario autoplay (`5s`), idle timeout check (`1s`), and wallboard rotation; reads/writes `zenvora.recentCommands.<tenantId>`; calls `setApiTenantId`, `apiFetch('/api/v1/workspaces')`, and parallel `/api/v1/hosts`, `/api/v1/incidents`, `/api/v1/alerts/rules` fetches when the command palette opens.
- `[LoginPage.tsx:LoginPage]` — Calls `discoverSsoByEmail`, `fetch('/api/v1/enterprise/sso/saml/exchange')`, dispatches auth/tenant/remember-device actions, and navigates on sign-in.
- `[SignInModal.tsx:SignInModal]` — Fetches `/api/v1/enterprise/sso/providers` on open and posts to `/api/v1/enterprise/sso/saml/exchange` on SAML submit; dispatches auth/tenant actions and navigates to `/login` on sign-out.
- `[InvitePage.tsx:InvitePage]` — Calls `acceptInvite`, dispatches `setAuthSession`/`setActiveTenantId`, and navigates to `/home`.
- `[IdleTimeoutModal.tsx:IdleTimeoutModal]` — Dispatches `touchSessionActivity`, `expireSession`, `setReauthRequired`, and navigates to `/login` on sign-out.
- `[HelpPage.tsx:HelpPage]` — Fetches `/api/v1/workspace-status` and `POST /api/v1/admin/diagnostics/bundle`; reads/writes `localStorage` (`zenvora.feedback.<tenantId>`); triggers JSON file downloads via `URL.createObjectURL` and synthetic anchor click.
- `[UserPreferencesModal.tsx:UserPreferencesModal]` — Calls `GET`/`PUT /api/v1/users/me/preferences` and dispatches preference actions on save.

## Verification
```bash
npm --prefix ui test
```
