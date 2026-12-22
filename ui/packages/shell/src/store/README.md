# Shell Redux Store

## Overview
Redux Toolkit store configuration and all 5 core shell slices (`auth`, `uiShell`, `summary`, `savedViews`, `notifications`) using `combineSlices(...).withLazyLoadedSlices()` for dynamic micro-frontend slice injection.

## Interface
- `[store.ts:LazyLoadedSlices]` — Module-augmentable interface for MFE lazy slices.
- `[store.ts:rootReducer]`, `[store.ts:RootState]`, `[store.ts:createAppStore]`, `[store.ts:store]`, `[store.ts:AppStore]`, `[store.ts:AppDispatch]`, `[store.ts:useAppDispatch]`, `[store.ts:useAppSelector]`.
- `[authSlice.ts:authSlice]` (`DEFAULT_DEV_TOKEN`, `AuthMethod`, `AuthState`) — In-memory auth session state (`token`, `authMethod`, `userLabel`, `role`, `email`, `signInModalOpen`, `sessionExpiredReason`, `lastActivityAt`, `reauthRequired`). Actions: `setToken`, `setAuthSession`, `setSignInModalOpen`, `touchSessionActivity`, `expireSession`, `setReauthRequired`, `signOut`.
- `[notificationsSlice.ts:notificationsSlice]` (`NotificationCategory`, `NotificationItem`, `NotificationsState`, `DEMO_NOTIFICATIONS`) — Async thunks: `fetchNotifications` (`/api/v1/notifications` or `DEMO_NOTIFICATIONS`), `markNotificationRead`, `markAllNotificationsRead`. Actions: `setNotificationCategoryFilter`, `resetNotifications`. Selectors: `selectNotificationsState`, `selectUnreadNotificationCount`, `selectFilteredNotifications`.
- `[savedViewsSlice.ts:savedViewsSlice]` (`SavedViewsState`, `TogglePinSavedViewInput`) — Async thunks: `fetchSavedViews`, `createSavedView`, `togglePinSavedView`, `removeSavedView` (all fall back to `localStorage` in demo mode, when unauthenticated, or on HTTP `404`/`501`). Actions: `clearSavedViewsError`. Selectors: `selectSavedViewsByScope`, `selectPinnedNavViews`, `selectPinnedHomeViews`. Resets items on `setActiveTenantId` (when tenant changes) and `setDataMode`.
- `[summarySlice.ts:summarySlice]` (`FleetSummary`, `ProblemSummary`, `AlertSummary`, `SummaryState`) — Async thunk `fetchSummary` (`GET /api/v1/overview` or `DEMO_FLEET` in demo mode). Action: `resetSummary`. Hooks: `useFleetSummary`, `useProblemSummary`, `useAlertSummary`. Resets to zeros when switching to `'live'` mode.
- `[uiShellSlice.ts:uiShellSlice]` (`UiShellState`, `MfeRoute`, `WallboardIntervalSec`, `WallboardRoute`, `HomeSectionId`, `HomeSectionsConfig`, `ThemeMode`, `ResolvedTheme`, `ReducedMotionPreference`, `ColorBlindMode`, `DirectionOverride`, `DataMode`, `ScenarioStep`, `PresenterAudience`, `HelpTopicId`, `TenantOption`, `LdapServerConfig`, `HostsDensity`, `UiDensity`, `HostsSavedView`, `WhiteLabelSettingsPayload`, `DEFAULT_TENANTS`, `DEFAULT_HOME_SECTIONS`, `WALLBOARD_ROUTE_OPTIONS`) — Shell UI, tenant, theme, accessibility, demo scenario, wallboard, LDAP, home sections, hosts saved views, white-label branding, and user preferences state. Key helpers: `sanitizeBrandLogoDataUri`, `detectSystemTheme`, `loadStoredThemeMode`, `resolveTheme`, `routeFromHash`. Selector: `selectBrandConfig`.

## Invariants
- `[authSlice.ts:authSlice]` — Auth tokens are kept strictly in in-memory Redux state (never written to `localStorage`). `expireSession` and `signOut` reset `token: ''`, `role: 'viewer'`, `userLabel: 'Signed out'`, and `email: ''`.
- `[savedViewsSlice.ts:shouldFallbackToLocal]` — Only HTTP `404` and `501` trigger localStorage fallback in live authenticated mode; other API errors reject with `SerializedApiError`.
- `[savedViewsSlice.ts:savedViewsSlice]` — Clears cached saved views whenever `activeTenantId` changes or `dataMode` toggles to prevent cross-tenant leakage.
- `[uiShellSlice.ts:sanitizeBrandLogoDataUri]` — Rejects `http://`, `https://`, `//`, `javascript:`, and `data:image/svg+xml` URIs; caps length at `131072` characters; allows only base64 raster data URIs (`png|webp|jpeg|jpg|gif`) or single-slash relative paths (`/`).
- `[uiShellSlice.ts:toggleWallboardRoute]` — Refuses to remove the last remaining wallboard route (`length <= 1`).
- `[uiShellSlice.ts:stepScenario]` / `[uiShellSlice.ts:setTourStep]` — Both clamp step indices to `[0, 5]`; `stepScenario` stops `scenarioPlaying` at step `5`.
- `[uiShellSlice.ts:setLanguage]` / `[uiShellSlice.ts:setTimezone]` — Ignore unsupported language bases (only `'en'`, `'es'`) and invalid IANA timezones.
- `[uiShellSlice.ts:setReducedMotion]` / `[uiShellSlice.ts:setColorBlindMode]` — Coerce values outside `'reduce'` / `'high-differentiation'` to `'system'` / `'standard'` (note `hydrateUserPreferences` additionally allows `'no-preference'` for `reducedMotion`).
- `[notificationsSlice.ts:fetchNotifications]` — Only accepts internal notification `route` values starting with `'/'`.

## Side Effects
- `[authSlice.ts:DEFAULT_DEV_TOKEN]` — Reads `import.meta.env.VITE_DEV_TOKEN` with a local-only development fallback token.
- `[notificationsSlice.ts]` — Performs HTTP calls via `apiFetch` to `/api/v1/notifications`, `/api/v1/notifications/:id/read`, and `/api/v1/notifications/read-all`; swallows failures on mark-read mutations for optimistic UX.
- `[savedViewsSlice.ts]` — Calls `savedViewsApi` HTTP endpoints and reads/writes `localStorage` via `loadLocalSavedViews`/`saveLocalSavedViews`; uses `crypto.randomUUID()` when generating local view IDs.
- `[summarySlice.ts:fetchSummary]` — Calls `apiFetch('/api/v1/overview')`.
- `[uiShellSlice.ts]` — Reads/writes 21 `localStorage` keys (`zenvora.*` and `hb.*` prefixes) across theme, rail, tenant, data mode, LDAP, i18n, accessibility, remember-device/email, welcome/checklist flags, home sections, wallboard routes, densities, hosts saved views, and white-label settings; calls `window.matchMedia('(prefers-color-scheme: light)')` in `detectSystemTheme`.

## Verification
```bash
npm --prefix ui test
```
