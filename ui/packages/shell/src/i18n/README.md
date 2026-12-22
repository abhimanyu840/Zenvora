# Shell Internationalization (i18n)

## Overview
Lightweight zero-dependency i18n and `Intl` formatting subsystem for `@zenvora/shell`, backed by bundled `en.json` and `es.json` dictionaries (1,337 lines each) with pluralization, interpolation, RTL detection, and React hooks.

## Interface
- `[index.ts:EnDictionary]` — Type derived from `en.json`.
- `[index.ts:SUPPORTED_LOCALES]` — `['en', 'es'] as const` (`SupportedLocale`).
- `[index.ts:RTL_LOCALES]` — `Set(['ar', 'he', 'fa', 'ur'])`.
- `[index.ts:enDictionary]`, `[index.ts:esDictionary]` — Bundled JSON dictionaries (1,337 lines each; note `es.json` retains some English strings such as `pages.*.description`).
- `[index.ts:normalizeLocale]` — `(locale?: string | null) => SupportedLocale`; strips region subtag (`-`/`_`) and defaults unsupported values to `'en'`.
- `[index.ts:setActiveLocale]`, `[index.ts:getActiveLocale]` — Module-level active locale mutator/accessor.
- `[index.ts:getLocaleDirection]` — `(locale: string) => 'ltr' | 'rtl'`.
- `[index.ts:t]` — `(key: string, vars?: Record<string, string | number>, localeOverride?: string) => string`; dot-path lookup with English fallback and `{{var}}` interpolation.
- `[index.ts:tp]` — `(key: string, count: number, vars?: Record<string, string | number>, localeOverride?: string) => string`; `Intl.PluralRules` lookup across `<key>_<rule>` and `<key>_other`.
- `[index.ts:useI18n]` — React hook reading `state.uiShell?.language` (falling back to `activeLocale` outside Redux) and returning `{ t, tp, locale, dir, dictionary }`.
- `[format.ts:formatDateTime]`, `[format.ts:formatDate]`, `[format.ts:formatTime]` — `Intl.DateTimeFormat` wrappers with timezone fallback to `'UTC'` and `'—'` for invalid/nullish dates.
- `[format.ts:formatNumber]` — `Intl.NumberFormat` wrapper returning `'—'` for non-finite/non-number values.
- `[format.ts:formatRelativeTime]` — `Intl.RelativeTimeFormat` wrapper scaling across seconds, minutes, hours, and days (`'—'` for invalid dates).
- `[format.ts:useFormatters]` — Memoized React hook binding formatters to Redux `uiShell.language` and `uiShell.timezone` via `ReactReduxContext`.

## Invariants
- `[index.ts:t]` — Falls back to `enDictionary` for missing keys in non-English locales, and returns the raw `key` string if unresolved in both.
- `[index.ts:tp]` — Falls back to `count === 1 ? 'one' : 'other'` if `Intl.PluralRules` throws; returns raw `key` if no matching plural template exists.
- `[index.ts:interpolate]` — Unknown `{{name}}` placeholders resolve to `''`.
- `[format.ts:formatWithIntlDateTime]` — Falls back to `timeZone: 'UTC'` if the supplied timezone string throws in `Intl.DateTimeFormat`.
- `[format.ts:formatDateTime]` — Invalid, null, undefined, or empty inputs return `'—'`.

## Side Effects
- `[index.ts:setActiveLocale]` — Mutates module-level `activeLocale` singleton.

## Verification
```bash
npm --prefix ui test
```
