# Shell Source

## Overview
Source root for `@zenvora/shell`, containing the public package barrel, SPA entry point (`HashRouter` + Redux `Provider` + `AppShell`), privacy-safe local-only analytics store, offline component stories gallery (`#/stories`), Vite env declarations, and Vitest DOM/StyleX polyfill setup.

Child contracts:
- [api](./api/README.md) — HTTP client, auth/SSO/invite APIs, overview, and saved-views APIs.
- [components](./components/README.md) — `GuidedTourOverlay`, `InContextHelpDrawer`, and `KeyboardShortcutsModal`.
- [config](./config/README.md) — Default `BRAND_CONFIG` and white-label resolver.
- [data](./data/README.md) — Offline help guides, FAQ, and changelog catalog.
- [i18n](./i18n/README.md) — `en`/`es` dictionaries, translation helpers, and `Intl` formatters.
- [layout](./layout/README.md) — `AppShell`, auth pages/modals, `HelpPage`, `PresenterOverlay`, `UserPreferencesModal`.
- [router](./router/README.md) — Lazy-loaded React Router table with role guards and legacy redirects.
- [store](./store/README.md) — Redux Toolkit `combineSlices` store and 5 core shell slices.

## Interface
- `[index.ts]` — Public barrel re-exporting API clients/types, Redux slices/actions/selectors/hooks/store, `AppShell`, `IdleTimeoutModal`, `InvitePage`, `HelpPage`, `InContextHelpDrawer`, `GuidedTourOverlay`, `BRAND_CONFIG`, i18n/formatters, and local analytics helpers.
- `[main.tsx]` — Application bootstrap loading bundled `@fontsource/plus-jakarta-sans` & `@fontsource/jetbrains-mono` weights, `./base.css`, optional dev-only `virtual:stylex:runtime`, and mounting `<StrictMode><Provider store={store}><HashRouter><AppShell /></HashRouter></Provider></StrictMode>` into `#root`.
- `[analytics.ts:LocalAnalyticsState]` — Interface `{ enabled: boolean; counts: Record<string, number>; updatedAt: string | null }`.
- `[analytics.ts:isAnalyticsEnabled]`, `[analytics.ts:setAnalyticsEnabled]`, `[analytics.ts:recordFeatureUse]`, `[analytics.ts:getAnalyticsSnapshot]`, `[analytics.ts:resetAnalytics]` — Local-only usage counter store backed by `localStorage` (`hb_local_analytics`).
- `[StoriesGalleryPage.tsx:StoriesGalleryPage]` — Offline component gallery (`#/stories`) previewing all 26 `@zenvora/design-system` primitives across `default`, `loading`, `empty`, `error`, and `disabled` states with dark/light toggle.
- `[vite-env.d.ts]` — Vite client types and `virtual:stylex:runtime` module declaration.
- `[vitest.setup.ts]` — Vitest setup mocking `@stylexjs/stylex` and polyfilling `HTMLDialogElement` (`returnValue`, `showModal`, `show`, `close`) and Popover API (`showPopover`, `hidePopover`, `togglePopover`, click delegation for `[popovertarget]`).

## Invariants
- `[analytics.ts]` — Strictly zero network egress: never calls `fetch`, `XMLHttpRequest`, or `navigator.sendBeacon`. `recordFeatureUse` trims keys, skips empty strings, and is a no-op when `enabled` is `false`.
- `[main.tsx:rootEl]` — Throws `Error('Root element #root not found')` if `#root` is absent.
- `[vitest.setup.ts:POPOVER_DELEGATION_KEY]` — Registers global `[popovertarget]` click delegation at most once per `globalThis`.

## Side Effects
- `[main.tsx]` — Loads bundled font CSS, dynamically imports `virtual:stylex:runtime` when `import.meta.env.DEV` is true, and mounts React root to `#root`.
- `[analytics.ts]` — Reads/writes `window.localStorage` key `hb_local_analytics` (swallowing storage quota/privacy-mode errors).
- `[vitest.setup.ts]` — Calls `vi.mock('@stylexjs/stylex', ...)`, mutates `HTMLDialogElement.prototype` and `HTMLElement.prototype` if methods are missing, and attaches a global `document` click listener.

## Verification
```bash
npm --prefix ui test
```
