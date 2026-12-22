# ui

## Overview
Root workspace (`zenvora-ui` v0.2.0, manifest `ui/package.json`) for Zenvora's frontend console built with React `19.3.1`, TypeScript `5.8`, Vite `8.4.1`, Vitest `5.1.2`, StyleX `0.19.2`, Redux Toolkit `2.16`, ECharts `6.1`, Cytoscape `3.35`, and Babylon.js `9.38`. Houses 15 workspace packages under `packages/*`, build-time scripts under `scripts/`, and a standalone legacy live-metrics viewer under `src/`.

## Interface
- **Build & Test Config**:
  - [vite.config.ts:aliases]: resolves `@zenvora/*` workspace packages (including `tokens.stylex` and `themes.stylex` subpaths) directly to source entrypoints.
  - [vite.config.ts:default]: configures StyleX (`devMode: 'off'` under `test`, `'full'` otherwise), React plugin, manual Rolldown vendor chunks (`vendor-babylon`, `vendor-echarts`, `vendor-cytoscape`, `vendor-tanstack`, `vendor-react`), `/api` dev proxy to `http://127.0.0.1:8000`, and Vitest (`jsdom`, setup `./packages/shell/src/vitest.setup.ts`, include `packages/**/*.test.{ts,tsx}`).
  - [playwright.config.ts:default]: targets `../e2e` on `http://localhost:5173` (`workers: 2`, `retries: 0`, Chromium channel `chrome` outside CI).
- **npm scripts** ([package.json:scripts]): `dev` (`vite`), `build` (`tsc -b && vite build`), `lint` (`tsc --noEmit && node scripts/lint-i18n-content.mjs`), `test` (`vitest run`).
- **Subdirectories**:
  - [./packages/README.md](./packages/README.md) - 15 workspace packages (`design-system`, `shell`, and 13 `mfe-*` packages).
  - [./scripts/README.md](./scripts/README.md) - Build-time UI validation scripts (`lint-i18n-content.mjs`).
  - [./src/README.md](./src/README.md) - Standalone single-screen live metrics viewer (`App.tsx`, `main.tsx`).

## Invariants
- [vite.config.ts:test.include]: `npm --prefix ui test` runs only `packages/**/*.test.{ts,tsx}`; root `src/` tests (if any) are not matched.
- [vite.config.ts:server.proxy]: local dev proxies `/api` to `http://127.0.0.1:8000` with `changeOrigin: true`.
- [playwright.config.ts:webServer]: starts `npm run dev` on port `5173` with `reuseExistingServer: true` and `60_000` ms timeout; `forbidOnly` is enabled when `CI` is set.

## Side Effects
- Dev server proxies `/api/*` requests to `http://127.0.0.1:8000`.
- `npm --prefix ui run build` invokes `tsc -b` and `vite build` outputting bundle artifacts under `ui/dist/`.
- Playwright E2E runner launches/reuses the Vite dev server and records traces on first retry.

## Verification
- Run: `npm --prefix ui test`
- Lint: `npm --prefix ui run lint`
