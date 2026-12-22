# Shell Help Documentation Data

## Overview
Static offline documentation catalog for the Help Center (`HelpPage`) and `InContextHelpDrawer`, containing 10 guide sections, 5 FAQ entries, 4 changelog releases, and topic-to-section mappings with zero external URLs.

## Interface
- `[helpDocs.ts:APP_VERSION]` — Constant `'0.2.0'`.
- `[helpDocs.ts:HelpGuideSectionId]` — Union of 10 slugs (`'getting-started' | 'add-servers' | 'alerts' | 'problems' | 'integrations' | 'admin' | 'security-and-data' | 'glossary' | 'faq' | 'scope'`).
- `[helpDocs.ts:HelpGuideSection]`, `[helpDocs.ts:HelpFaqItem]`, `[helpDocs.ts:ChangelogRelease]` — Readonly content interfaces.
- `[helpDocs.ts:getHelpGuideSections]` — `(brandName?: string) => readonly HelpGuideSection[]`; returns 10 offline guide sections interpolating `brandName` (default `'Zenvora'`).
- `[helpDocs.ts:HELP_GUIDE_SECTIONS]` — Precomputed default result of `getHelpGuideSections()`.
- `[helpDocs.ts:HELP_TOPIC_TO_SECTION]` — Readonly map from 12 `HelpTopicId` keys to `HelpGuideSectionId`.
- `[helpDocs.ts:getHelpFaqItems]` — `(brandName?: string) => readonly HelpFaqItem[]`; returns 5 FAQ entries interpolating `brandName`.
- `[helpDocs.ts:HELP_FAQ_ITEMS]` — Precomputed default result of `getHelpFaqItems()`.
- `[helpDocs.ts:CHANGELOG_RELEASES]` — Readonly array of 4 releases (`0.2.0`, `v2.2`, `v2.1`, `v1.0`).

## Invariants
- `[helpDocs.ts:getHelpGuideSections]` — Every `relatedRoute` uses an internal hash route (`#/...`); zero external URLs are embedded for air-gap compliance.

## Side Effects
None

## Verification
```bash
npm --prefix ui test
```
