# mfe-overview/src

## Overview

Core source for `@zenvora/mfe-overview`, implementing the Home overview page, role-aware focus panels (admin checklist, operator focus, viewer summary), operational value/ROI panel, attention-item ranking logic, API client helpers, and pitch-demo fixtures.

## Subdirectories & Boundaries

- [`./components/README.md`](./components/README.md) — Home dashboard cards (`CompactFleetMap`, `DataFreshnessCard`, `HealthSummaryStrip`, `NeedsAttentionCard`, `PinnedViewsCard`, `RecentChangesCard`, `SetupChecklistCard`, `WelcomeCard`).

## Interface

- **Public entry (`index.ts`)**: Re-exports `OverviewView`.
- **Components**:
  - `[OverviewView.tsx:OverviewView]`: Main Home screen orchestrating primary `/api/v1/overview` fetch, secondary attention/audit fetches, shell summary fallbacks (`useFleetSummary`, `useProblemSummary`, `useAlertSummary`), section customization toggles, wallboard mode, empty-workspace hero, role focus cards, and incident acknowledgement.
  - `[RoiValuePanel.tsx:RoiValuePanel]`, `[RoiValuePanel.tsx:RoiValuePanelProps]`: Renders operational value KPIs (alerts grouped, time to find cause, servers covered).
- **API & ranking (`homeApi.ts`)**:
  - `[homeApi.ts:rankAttentionItems]`: Scores and sorts open incidents, offline/stale hosts, failing data sources/connectors, and expiring API tokens, returning at most `10` items.
  - `[homeApi.ts:fetchAttentionFeed]`: Fetches `/api/v1/incidents?status_filter=open`, `/api/v1/hosts?window=1h`, and `/api/v1/auth/tokens` in parallel and returns ranked items, open-incident severity counts, and latest host `last_seen`.
  - `[homeApi.ts:fetchRecentChanges]`: Fetches `/api/v1/audit-logs?limit=15&offset=0`, returning `{ status: 'ok' | 'forbidden' | 'error', items }`.
  - `[homeApi.ts:acknowledgeIncident]`: Sends `POST /api/v1/incidents/{id}/acknowledge`.
  - Types: `AttentionItemKind`, `AttentionSeverity`, `AttentionItem`, `RecentChangeItem`, `RecentChangesResult`, `RawIncident`, `RawHost`, `RawToken`, `AttentionFeedResult`.
- **Fixtures (`overviewFixtures.ts`)**: `[overviewFixtures.ts:DEMO_OVERVIEW]`, `[overviewFixtures.ts:DEMO_HOSTS_SUMMARY]`, `[overviewFixtures.ts:DEMO_ATTENTION_ITEMS]`, `[overviewFixtures.ts:DEMO_RECENT_CHANGES]`, `[overviewFixtures.ts:DemoHostsSummary]`.
- **Styles (`overview.stylex.ts`)**: `[overview.stylex.ts:overviewStyles]`.

## Invariants

- **Truthfulness rule**: `[RoiValuePanel.tsx:RoiValuePanel]` returns `null` in `live` mode when `activeHosts === 0 && alertsTotal === 0`, avoiding fabricated ROI metrics in empty workspaces.
- **Secondary fetch gating**: `[OverviewView.tsx:OverviewView]` runs `fetchAttentionFeed` and `fetchRecentChanges` only after primary `/api/v1/overview` resolves (`overview !== null && !loading && dataMode === 'live' && token`).
- **Attention ranking bounds & scoring**: `[homeApi.ts:rankAttentionItems]` caps output at `MAX_ATTENTION_ITEMS = 10`, only includes expiring non-revoked tokens within `FOURTEEN_DAYS_MS` (`14 * 86_400_000`), excludes non-`open` incidents and disabled connectors, and breaks ties by descending `sinceMs` then ascending `id`.
- **Noise reduction calculation**: `[RoiValuePanel.tsx:RoiValuePanel]` computes reduction percentage only when `alertsTotal > 0 && problemsTotal >= 0 && problemsTotal <= alertsTotal`.
- **Epoch & abort safety**: `[OverviewView.tsx:reload]` increments `epochRef` and checks `signal?.aborted` so stale responses cannot overwrite newer tenant/mode state.
- **Mode transition reset**: Switching from `demo` to `live` clears demo state (`overview`, `attentionItems`, `recentChanges`, `latestHostSeenAt`, `incidentsBySeverity`) before fetching.

## Side Effects

- **Network HTTP calls**:
  - `fetchOverview` (from `@zenvora/shell`) in `[OverviewView.tsx:reload]`.
  - `GET /api/v1/incidents?status_filter=open`, `GET /api/v1/hosts?window=1h`, `GET /api/v1/auth/tokens`, `GET /api/v1/audit-logs?limit=15&offset=0`, and `POST /api/v1/incidents/{id}/acknowledge` in `[homeApi.ts]`.
- **Redux dispatches**: `[OverviewView.tsx:OverviewView]` dispatches `dismissChecklist`, `openHelpDrawer('home')`, `resetHomeSections`, `setDataMode('demo')`, `setWallboardActive`, `toggleHomeSection`, and `togglePinSavedView`.
- **Hash navigation**: Renders links to `#/integrations?wizard=add-server`, `#/problems`, `#/alert-rules`, `#/servers`, and `#/help/scope`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
