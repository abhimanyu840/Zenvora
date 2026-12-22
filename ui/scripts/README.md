# UI Scripts

## Overview
Build-time validation script directory for the Zenvora frontend workspace (`ui/`), currently containing the English i18n dictionary content linter.

## Interface
- `[lint-i18n-content.mjs:walkStrings]` — Recursively traverses all string, array, and object leaves of `ui/packages/shell/src/i18n/en.json` and appends violations for empty/whitespace-only strings or banned patterns.
- `[lint-i18n-content.mjs:BANNED_PATTERNS]` — Regex deny-list enforcing absence of `TODO`, `FIXME`, `lorem ipsum`, `stack trace`, `undefined`, `NaN`, and `console.log` in user-facing English strings (case-insensitive except `NaN`).
- CLI entry point: `node ui/scripts/lint-i18n-content.mjs` (resolves `../packages/shell/src/i18n/en.json` relative to script directory).

## Invariants
- `[lint-i18n-content.mjs:walkStrings]` — Every string leaf in `en.json` must be non-empty after `trim()` and must not match any regex in `BANNED_PATTERNS`.
- `[lint-i18n-content.mjs:enPath]` — Only lints `en.json`; `es.json` is not checked by this script.

## Side Effects
- `[lint-i18n-content.mjs:raw]` — Reads `ui/packages/shell/src/i18n/en.json` synchronously via `node:fs` `readFileSync`.
- `[lint-i18n-content.mjs:violations]` — Logs violations to `stderr` and exits with code `1` on failure; logs pass message to `stdout` on success.

## Verification
```bash
npm --prefix ui test
```
