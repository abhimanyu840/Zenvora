# Design System Source

## Overview
Source root for `@zenvora/design-system`, defining StyleX design tokens, four accessible theme variants (dark, light, high-contrast dark, high-contrast light), and the barrel export re-exporting all primitives, chart theming, and composite components.

Child contracts:
- [charts](./charts/README.md) — ECharts theme factory and colorblind-safe palettes.
- [components](./components/README.md) — `ActivityFeedPanel` and `TagEditorBar`.
- [primitives](./primitives/README.md) — 26 StyleX UI primitives and data tables.

## Interface
- `[tokens.stylex.ts:tokens]` — `stylex.defineVars(...)` defining surfaces, borders, text, accents, statuses, chart colors, font stacks (`Plus Jakarta Sans`, `JetBrains Mono`), border radii (`radiusSm`..`radiusPill`), and spacing (`spaceXs`..`spaceXl`).
- `[themes.stylex.ts:darkTheme]` — Default dark theme override created via `stylex.createTheme(tokens, ...)`.
- `[themes.stylex.ts:lightTheme]` — Light theme override.
- `[themes.stylex.ts:highContrastDarkTheme]` — High-contrast dark theme override (`#000000`/`#FFFFFF` borders and text).
- `[themes.stylex.ts:highContrastLightTheme]` — High-contrast light theme override (`#FFFFFF`/`#000000` borders and text).
- `[index.ts]` — Public barrel re-exporting all primitives, `chartTheme` helpers/palettes, `ColumnDef` from `@tanstack/react-table`, `ActivityFeedPanel`, and `TagEditorBar` (plus `KpiSparkCard as KpiCard`).

## Invariants
- `[themes.stylex.ts]` — All four themes override the exact same color token subset defined in `[tokens.stylex.ts:tokens]`; typography, radii, and spacing tokens remain theme-invariant.
- `[index.ts]` — Does not re-export `tokens` or `themes`; consumers import them directly from `@zenvora/design-system/tokens.stylex` and `@zenvora/design-system/themes.stylex`.

## Side Effects
None

## Verification
```bash
npm --prefix ui test
```
