# mfe-alerts src

## Overview

Source implementation for `@zenvora/mfe-alerts`: alert rule builder and management view (`AlertRuleBuilderView.tsx`), guided natural-language rule builder (`GuidedRuleBuilder.tsx`), 7-day ECharts backtest chart (`RuleBacktestChart.tsx`), notification channel panel (`NotificationChannelsPanel.tsx`), firing alerts panel (`FiringAlertsPanel.tsx`), alert silences panel (`SilencesPanel.tsx`), rule templates/formatters (`ruleTemplates.ts`), REST API client (`alertsApi.ts`), Redux Toolkit lazy-loaded slice (`alertsSlice.ts`), and StyleX styles (`alerts.stylex.ts`).

## Interface

- `[index.ts:AlertRuleBuilderView]` — Re-exported root tabbed alerts workspace view (`rules`, `firing`, `channels`, `silences`).
- `[index.ts:alertsSlice]` — Re-exported slice and actions (`setRulesLoading`, `setRules`, `addRule`, `updateRule`, `removeRule`, `setRulesError`, `setChannels`, `addChannel`, `updateChannel`, `removeChannel`, `setChannelsError`, `setFiringAlerts`, `updateFiringAlert`, `setFiringError`, `setSilences`, `addSilence`, `removeSilence`, `setSilencesError`, type `AlertsState`).
- `[index.ts:alertsApi]` — Re-exports `isSafeRunbookUrl`, `normalizeAlertRule`, `fetchAlertRules`, `createAlertRule`, `updateAlertRule`, `toggleAlertRule`, `deleteAlertRule`, `previewAlertRule`, `fetchChannels`, `createChannel`, `deleteChannel`, `testChannel`, `fetchFiringAlerts`, `acknowledgeFiringIncident`, `fetchSilences`, `createSilence`, `cancelSilence`, and associated TypeScript types.
- `[FiringAlertsPanel.tsx:FiringAlertsPanel]` — Renders active firing alerts with severity/status pills, duration, impacted host count, Acknowledge, Mute, and `/problems` link.
- `[GuidedRuleBuilder.tsx:GuidedRuleBuilder]` — Template-driven and sentence-style alert rule creation/edit/duplicate form with inline preview trigger and critical-without-channel safeguard.
- `[NotificationChannelsPanel.tsx:NotificationChannelsPanel]` — Channel CRUD/test UI supporting `webhook`, `email`, `slack`, `teams`, `pagerduty`, `servicenow`, and `jira` types.
- `[RuleBacktestChart.tsx:RuleBacktestChart]` — ECharts time-series line chart with dashed threshold `markLine` and firing-count banner; `[RuleBacktestChart.tsx:buildDemoPreview]` generates 84 synthetic 2-hour points for 7-day demo previews.
- `[SilencesPanel.tsx:SilencesPanel]` — Scheduled alert silence creation/list/cancellation UI with preset durations (`15m`, `1h`, `4h`, `24h`, `custom`) and live countdown timer.
- `[ruleTemplates.ts:ALERT_TEMPLATES]` — Six built-in alert rule templates (`high-cpu`, `low-disk`, `host-not-reporting`, `service-down`, `high-memory`, `network-errors`) plus `formatDurationLabel`, `formatRuleCondition`, `formatScopeLabel`, and `isSafeRunbookUrl`.
- `[alerts.stylex.ts:alertsStyles]` — Shared StyleX layout, tab bar, rule card, error callout, and drawer styles.

## Invariants

- `[alertsApi.ts:NotificationChannel]` — `[HUMAN REVIEW]` comment mandates storing `secret_ref` (`vault://` or `env://`) only; raw API keys, tokens, or passwords are never modeled or submitted in the UI.
- `[alertsApi.ts:isSafeRunbookUrl]` — Allows only `http:` and `https:` URLs and returns `false` for empty, null, or undefined values. Note contrast: `[ruleTemplates.ts:isSafeRunbookUrl]` allows only `http:` and `https:` URLs but returns `true` for empty, null, or undefined values (used for optional form validation in `GuidedRuleBuilder.tsx`).
- `[alertsApi.ts:normalizeAlertRule]` — Coerces unknown aggregations to `'avg'` (explicitly mapping legacy `'sum'` to `'avg'`).
- `[AlertRuleBuilderView.tsx:AlertRuleBuilderView]` — Gates channel management (`canManageChannels`) to `role === 'admin'`; supports `?metric=` and `?threshold=` URL deep links (ignoring non-finite thresholds).
- `[AlertRuleBuilderView.tsx:loadWorkspace]` — Tracks `epochRef` and aborts prior `AbortController` requests so stale parallel responses do not overwrite newer state.
- `[AlertRuleBuilderView.tsx:resolveRuleState]` — Precedence order is `'error'` (when `last_eval_error` or `state === 'error'`) > `'muted'` (when `!enabled` or `state === 'muted'`) > `'firing'` > `'ok'`.
- `[GuidedRuleBuilder.tsx:handleSubmit]` — Requires non-empty rule name, non-empty metric name, finite threshold, target value when `targetType !== 'all'`, valid `http(s)` runbook URL (if provided), and explicit checkbox confirmation (`confirmNoChannel`) before saving a `critical` rule with zero channels.
- `[NotificationChannelsPanel.tsx:handleSubmit]` — Enforces `canManageChannels`, requires name, requires email recipient for `email` channels, requires URL for non-email channels, and requires Jira `project_key` for `jira` channels.
- `[SilencesPanel.tsx:activeSilences]` — Filters out silences with `cancelled_at` set or `ends_at <= nowMs`.
- `[SilencesPanel.tsx:handleSubmit]` — Requires non-empty reason, target identifier for non-`all` scopes, and strictly future timestamp for `custom` end time.

## Side Effects

- `[alertsSlice.ts:injectedAlertsReducer]` — Injects `alertsSlice` into `@zenvora/shell`'s `rootReducer` at module import time.
- `[alertsApi.ts:*]` — Executes REST calls against `/api/v1/alerts/rules*`, `/api/v1/alerts/channels*`, `/api/v1/alerts/firing`, `/api/v1/incidents/{id}/acknowledge`, and `/api/v1/alerts/silences*` via `@zenvora/shell`'s `apiFetch`.
- `[AlertRuleBuilderView.tsx:loadWorkspace]` — Fires parallel `Promise.allSettled` fetches on mount and tenant/`dataMode` changes; writes results or errors to Redux `alerts` slice and local toast queue.
- `[AlertRuleBuilderView.tsx:clearDeepLinkParams]` — Mutates browser query parameters via `useSearchParams` (`replace: true`) after saving or cancelling a deep-linked rule.
- `[AlertRuleBuilderView.tsx:AlertRuleBuilderView]` — Dispatches `openHelpDrawer('alerts')` and `setDataMode('demo')` to `@zenvora/shell`.
- `[RuleBacktestChart.tsx:RuleBacktestChart]` — Initializes/disposes an ECharts canvas instance and attaches/disconnects a `ResizeObserver`.
- `[SilencesPanel.tsx:SilencesPanel]` — Registers a `15_000` ms `window.setInterval` to refresh silence countdowns and filter expired silences.

## Verification

- `npm --prefix ui test`
