# mfe-overview/src/components

## Overview

Presentational and light-data card components composed by `OverviewView` to render the Home dashboard: welcome banner, admin setup checklist, health KPI strip, prioritized needs-attention queue, recent audit changes, data freshness breakdown, compact fleet map, and pinned saved views.

## Interface

- `[CompactFleetMap.tsx:CompactFleetMap]`, `[CompactFleetMap.tsx:CompactFleetMapProps]`, `[CompactFleetMap.tsx:CompactFleetHostItem]`: Stacked proportional status bar, online/stale/offline tiles, agent vs. remote counts, and optional per-source chips.
- `[DataFreshnessCard.tsx:DataFreshnessCard]`, `[DataFreshnessCard.tsx:DataFreshnessCardProps]`: Live ingest status pill with expandable breakdown of last ingest, ingest rate, data sources, and connectors.
- `[HealthSummaryStrip.tsx:HealthSummaryStrip]`, `[HealthSummaryStrip.tsx:HealthSummaryStripProps]`: Four linked KPI spark cards (`Servers & devices`, `Open problems`, `Alerts firing`, `Data flowing`) plus overall workspace `StatusPill`.
- `[NeedsAttentionCard.tsx:NeedsAttentionCard]`, `[NeedsAttentionCard.tsx:NeedsAttentionCardProps]`, `[NeedsAttentionCard.tsx:AttentionRowItem]`: Prioritized action list with view links and optional inline incident acknowledge button.
- `[PinnedViewsCard.tsx:PinnedViewsCard]`, `[PinnedViewsCard.tsx:PinnedViewsCardProps]`: List of home-pinned saved views with scope badges, deep links via `buildSavedViewUrl`, and unpin button.
- `[RecentChangesCard.tsx:RecentChangesCard]`, `[RecentChangesCard.tsx:RecentChangesCardProps]`, `[RecentChangesCard.tsx:RecentChangeRow]`: Audit activity list supporting `loading`, `ok`, `forbidden`, `empty`, and `error` states.
- `[SetupChecklistCard.tsx:SetupChecklistCard]`, `[SetupChecklistCard.tsx:SetupChecklistCardProps]`: Six-step admin onboarding checklist with progress bar and collapsible chip mode.
- `[WelcomeCard.tsx:WelcomeCard]`: Dismissible onboarding hero card with product promises, tour trigger, sample-data switch, and dismiss controls.

## Invariants

- **Non-empty guards**: `[CompactFleetMap.tsx:CompactFleetMap]` returns `null` when `activeHosts <= 0`; `[PinnedViewsCard.tsx:PinnedViewsCard]` returns `null` when `views.length === 0`.
- **Proportional bar floor**: `[CompactFleetMap.tsx:CompactFleetMap]` uses `Math.max(activeHosts, onlineHosts + staleHosts + offlineHosts, 1)` as the denominator to avoid division by zero or overflow above 100%.
- **Display cap**: `[NeedsAttentionCard.tsx:NeedsAttentionCard]` slices visible rows to at most `10` items (`items.slice(0, 10)`).
- **Acknowledge eligibility**: `[NeedsAttentionCard.tsx:NeedsAttentionCard]` shows the Acknowledge button only when `item.kind === 'incident'`, `item.incidentId` is set, `item.status !== 'acknowledged'`, `!readOnly`, and `onAcknowledge` is provided.
- **Auto-collapse threshold**: `[SetupChecklistCard.tsx:SetupChecklistCard]` collapses to a compact chip by default when `completedCount >= 4` (unless `defaultCollapsed` or user toggle overrides it).
- **Flow status precedence**: Both `[HealthSummaryStrip.tsx:HealthSummaryStrip]` and `[DataFreshnessCard.tsx:DataFreshnessCard]` resolve ingest status as `metricsPerSec > 0` → flowing, else `onlineHosts > 0 || staleHosts > 0` → delayed, else `activeHosts > 0` → stopped, else no data.
- **Severity sorting**: `[HealthSummaryStrip.tsx:formatSeverityBreakdown]` orders severities as `critical`, `high`, `warning`, `medium`, `low`, `info`.
- **Demo/live isolation**: `[SetupChecklistCard.tsx:SetupChecklistCard]` skips secondary API requests when `dataMode === 'demo'` or `!token`, using `DEMO_COUNTS` in demo mode.

## Side Effects

- **Network HTTP calls**: `[SetupChecklistCard.tsx:SetupChecklistCard]` issues parallel `GET /api/v1/alerts/rules`, `GET /api/v1/alerts/webhooks`, and `GET /api/v1/auth/tokens` via `apiFetch` when `dataMode !== 'demo'` and `token` is truthy, aborting on unmount.
- **Redux dispatches**: `[WelcomeCard.tsx:WelcomeCard]` dispatches `startTour()`, `setDataMode('demo')`, and `dismissWelcome()` from `@zenvora/shell`.
- **Callback & hash-link navigation**: Components invoke caller callbacks (`onAcknowledge`, `onUnpin`, `onDismiss`, `onToggleExpand`, `onDataFlowingClick`) and render hash links to `#/servers`, `#/problems`, `#/alert-rules`, `#/integrations`, and saved-view URLs.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
