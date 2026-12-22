# Design System Charts

## Overview
Shared ECharts theme factory and colorblind-safe palettes for dark, light, high-contrast, and reduced-motion chart rendering across `@zenvora/design-system` consumers.

## Interface
- `[chartTheme.ts:COLORBLIND_DARK_PALETTE]` — `readonly string[]` of 8 hex colors calibrated for dark backgrounds.
- `[chartTheme.ts:COLORBLIND_LIGHT_PALETTE]` — `readonly string[]` of 8 hex colors calibrated for light backgrounds.
- `[chartTheme.ts:ChartThemeOptions]` — Interface `{ reducedMotion?: boolean; highContrast?: boolean; colorBlindMode?: 'standard' | 'high-differentiation' }`.
- `[chartTheme.ts:ChartTheme]` — Interface defining ECharts options (`color`, `animation`, `animationDuration`, `textStyle`, `grid`, `tooltip`, `legend`, `xAxis`, `yAxis`).
- `[chartTheme.ts:prefersReducedMotion]` — Returns `true` when `window.matchMedia('(prefers-reduced-motion: reduce)').matches` is supported and active.
- `[chartTheme.ts:getBaseChartTheme]` — `(theme: 'dark' | 'light', options?: ChartThemeOptions) => ChartTheme`; builds complete ECharts theme configuration respecting contrast, color-blind mode, and motion preferences.

## Invariants
- `[chartTheme.ts:getBaseChartTheme]` — When `reduced` motion is true, `animation` is `false` and `animationDuration` is `0`; otherwise `animation` is `true` and `animationDuration` is `250`.
- `[chartTheme.ts:getBaseChartTheme]` — High-contrast mode sets tooltip `borderWidth` to `2` (otherwise `1`) and switches axis/text/split colors to high-contrast pairs.
- `[chartTheme.ts:getBaseChartTheme]` — `colorBlindMode === 'high-differentiation'` reorders the 8-color base palette to `[1, 2, 4, 7, 5, 0, 3, 6]`.
- `[chartTheme.ts:prefersReducedMotion]` — Safely returns `false` when `window` or `window.matchMedia` is unavailable (SSR/test environments).

## Side Effects
- `[chartTheme.ts:prefersReducedMotion]` — Reads `window.matchMedia('(prefers-reduced-motion: reduce)')` when called without an explicit `options.reducedMotion` override.

## Verification
```bash
npm --prefix ui test
```
