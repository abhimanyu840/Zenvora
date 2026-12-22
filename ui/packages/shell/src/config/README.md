# Shell Brand Config

## Overview
Default product branding configuration and white-label resolver for `@zenvora/shell`, including an air-gap-safe inline SVG favicon data URI.

## Interface
- `[brand.ts:BrandConfig]` — Readonly interface `{ name: string; tagline: string; faviconDataUri: string }`.
- `[brand.ts:ResolvedBrandConfig]` — Extends `BrandConfig` with `logoDataUri: string` and `accent: string`.
- `[brand.ts:BRAND_CONFIG]` — Default Zenvora branding constant (name `'Zenvora'`, tagline, inline SVG `data:image/svg+xml` favicon).
- `[brand.ts:resolveBrandConfig]` — `(whiteLabel?: { brandName?: string; brandLogoDataUri?: string; brandAccent?: string }) => ResolvedBrandConfig`; trims overrides and falls back to `BRAND_CONFIG.name`, `''`, and `'#14B8A6'`.

## Invariants
- `[brand.ts:resolveBrandConfig]` — Empty or whitespace-only overrides always fall back to defaults (`'Zenvora'`, `''`, `'#14B8A6'`). `tagline` and `faviconDataUri` are always sourced from `BRAND_CONFIG`.

## Side Effects
None

## Verification
```bash
npm --prefix ui test
```
