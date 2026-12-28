# @zenvora/styles

## Overview
StyleX-only design token and theme package (`@zenvora/styles`, `v0.1.0`, ESM, private) extracted from `@zenvora/design-system`. Contains the canonical token definitions and four accessible theme variants consumed by `@zenvora/design-system`, `@zenvora/shell`, and all `mfe-*` console micro-frontends.

The marketing/promotion site (`apps/web`) does **not** import this package; it owns independent Tailwind v4 + shadcn/ui CSS variables in `apps/web/src/app/globals.css`.

## Interface
- `[src/tokens.stylex.ts:tokens]` — `stylex.defineVars(...)` defining surfaces, borders, text, accents, statuses, chart colors, font stacks (`Plus Jakarta Sans`, `JetBrains Mono`), border radii, and spacing tokens.
- `[src/themes.stylex.ts]` — `darkTheme`, `lightTheme`, `highContrastDarkTheme`, and `highContrastLightTheme` created via `stylex.createTheme(tokens, ...)`.
- Export subpaths in `[package.json]`: `@zenvora/styles/tokens.stylex`, `@zenvora/styles/themes.stylex`.

## Invariants
- All four themes override the exact same color token subset defined in `tokens.stylex.ts`; typography, radii, and spacing remain theme-invariant.
- Contains no React components or runtime side effects.

## Side Effects
None

## Verification
```bash
bun --cwd ui run test
```
