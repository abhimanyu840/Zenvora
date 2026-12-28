# ui

## Overview
Turborepo + Bun `1.5.0` monorepo (`zenvora-ui` v0.2.0, manifest `ui/package.json`, task graph `ui/turbo.json`) housing both Zenvora frontend applications and 16 shared workspace packages.

## Workspace Layout
- `apps/console` (`@zenvora/console`) — Vite `8.4.1` + React `19.3.1` + StyleX + Redux Toolkit observability console SPA (`:5173`).
- `apps/web` (`@zenvora/web`) — Standalone Next.js App Router promotion & product details microservice styled with Tailwind CSS v4 and `shadcn/ui`, optimized for SEO and GEO/AI search (`:3000`). See [./apps/web/README.md](./apps/web/README.md).
- `packages/styles` (`@zenvora/styles`) — StyleX-only design tokens (`tokens.stylex.ts`) and 4 themes (`themes.stylex.ts`) for the console. See [./packages/styles/README.md](./packages/styles/README.md).
- `packages/design-system`, `packages/shell`, and 13 `packages/mfe-*` micro-frontends. See [./packages/README.md](./packages/README.md).
- `scripts/` — Build-time UI validation scripts (`lint-i18n-content.mjs`).

## Scripts (via Turborepo + Bun)
- `bun run dev` — starts `@zenvora/console` (`:5173`)
- `bun run dev:web` — starts `@zenvora/web` (`:3000`)
- `bun run dev:all` — starts both apps
- `bun run build` / `build:console` / `build:web`
- `bun run lint`
- `bun run test`

## Verification
- `bun --cwd ui install --frozen-lockfile`
- `bun --cwd ui run lint`
- `bun --cwd ui run test`
- `bun --cwd ui run build`
