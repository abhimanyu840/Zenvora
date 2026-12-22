# @zenvora/mfe-alerts

## Overview

Private workspace micro-frontend package (`package.json`, version `0.1.0`, ESM) for Zenvora alert rule authoring, 7-day backtest previewing, firing alert triage/acknowledgement, notification channel configuration (`secret_ref` only), and scheduled alert silences. Depends on `@zenvora/design-system`, `@zenvora/mfe-metrics`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `echarts`, `react`, and `react-redux`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — Source entry point (`./src/index.ts`), `alertsApi.ts`, `alertsSlice.ts`, `AlertRuleBuilderView.tsx`, guided builder, backtest chart, firing/channels/silences panels, templates, and StyleX styles.
- Tests (`AlertRuleBuilderView.test.tsx`, `GovernanceU20.test.tsx`) are colocated under `src/` and excluded from package runtime exports.
