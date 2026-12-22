# mfe-incidents/src

## Overview

Core implementation of the `@zenvora/mfe-incidents` micro-frontend providing incident/problem listing, noise-reduction summaries, tenant-scoped saved views, problem detail triage (acknowledge, assign, mute, resolve, ITSM ticketing, comments with `@mention` highlighting), post-incident summary export, and deterministic/AI root-cause analysis (RCA) evidence inspection.

## Interface

- `[index.ts:IncidentListView]` — Incident/problem queue view for `/problems` and `/incidents` with hash-hydrated filters, saved views, bulk acknowledge, simulation button (sandbox/demo only), and responsive mobile on-call cards.
- `[index.ts:ProblemDetailView]` — Full problem investigation view with lifecycle actions (acknowledge, assign, mute, resolve), ITSM ticket creation/approval modals, comments with `@mention` highlighting, expandable live evidence detail, RCA feedback submission, plain-English summary toggle, post-incident export (`markdown`/`json`/`text`), copy link, and mobile sticky action bar.
- `[index.ts:AiEvidenceDrawer]` & `[index.ts:AiEvidenceDrawerProps]` — Slide-over drawer fetching and triggering incident RCA with interactive cited-evidence pill highlighting and demo fallback (`buildDemoRca`).
- `[index.ts:incidentsSlice]`, `[index.ts:setIncidents]`, `[index.ts:patchIncident]`, `[index.ts:setStatusFilter]` — Redux Toolkit slice lazy-injected into `@zenvora/shell` `rootReducer` (`[incidentsSlice.ts:injectedIncidentsReducer]`) and exported action creators.
- `[index.ts:fetchIncidents]`, `[index.ts:updateIncidentStatus]`, `[index.ts:Incident]`, `[index.ts:IncidentStatus]` — Re-exported incident API helpers and types (additional REST helpers for detail, bulk acknowledge, mute, assign, comments, tickets, ticket approval, and simulate reside in `incidentsApi.ts`).
- `[index.ts:fetchIncidentRca]`, `[index.ts:runIncidentRca]`, `[index.ts:RcaCandidate]`, `[index.ts:RcaEvidenceItem]`, `[index.ts:RcaResultDto]` — Re-exported RCA API helpers and DTO types (plus `[rcaApi.ts:submitRcaFeedback]` used internally).

## Invariants

- `[incidentsSlice.ts:incidentsSlice]` — Changing any active filter resets `activeViewId` to `null`.
- `[incidentsSlice.ts:incidentsSlice]` — Persists saved views strictly under tenant-scoped `localStorage` keys `hb.problems.savedViews.<tenantId>` (falling back to `'default'`).
- `[rcaApi.ts:fetchIncidentRca]` — Returns `null` when the API responds with `ApiError` status `404` instead of throwing.
- `[AiEvidenceDrawer.tsx:AiEvidenceDrawer]` & `[IncidentListView.tsx:IncidentListView]` & `[ProblemDetailView.tsx:ProblemDetailView]` — Guard async fetches with `epochRef` and `AbortController` to prevent stale responses from overwriting newer state.
- `[IncidentListView.tsx:IncidentListView]` — Hydrates filters (`status`, `severity`, `owner`, `q`/`search`) from `window.location.hash` (`U13-04`, `T-34-15`), reloads tenant saved views on `activeTenantId` change (`T-34-14`), computes MTTR/noise-reduction locally via `computeFallbackSummary` when absent or in demo mode, and enables simulation (`canSimulate`) only when `effectiveSummary.sandbox_mode || dataMode === 'demo'`.
- `[IncidentListView.tsx:IncidentListView]` — Note: the mobile on-call card Acknowledge button (`<=768px`) dispatches local `patchIncident` without calling the `updateIncidentStatus` API.
- `[ProblemDetailView.tsx:ProblemDetailView]` — Clamps mute duration to `1..10080` minutes (default `60`), defaults `requires_approval` to `true` on ticket creation (`servicenow`/`jira`/`servicedesk_plus`), displays the Plain-English summary toggle only when both `evidence_items` and `cited_evidence_ids` are non-empty (`T-30-11`), and enables post-incident summary export only when `status === 'resolved'`.
- `[ProblemDetailView.tsx:ProblemDetailView]` — Imports `react-router`, which is not declared in `mfe-incidents/package.json` dependencies.

## Side Effects

- `[incidentsSlice.ts:injectedIncidentsReducer]` — Mutates the `@zenvora/shell` Redux store root reducer on module load via `incidentsSlice.injectInto(rootReducer)`.
- `[incidentsSlice.ts:incidentsSlice]` — Reads/writes tenant-scoped saved views in `localStorage` (`hb.problems.savedViews.<tenantId>`).
- `[incidentsApi.ts:fetchIncidents]` & `[incidentsApi.ts:updateIncidentStatus]` — Issue authenticated HTTP requests to `/api/v1/incidents` and subresources (`/{id}`, `/bulk-acknowledge`, `/{id}/mute`, `/{id}/assign`, `/{id}/comments`, `/{id}/tickets`, `/{id}/tickets/{ticketId}/approve`, `/simulate`).
- `[rcaApi.ts:fetchIncidentRca]`, `[rcaApi.ts:runIncidentRca]`, `[rcaApi.ts:submitRcaFeedback]` — Issue authenticated HTTP requests to `/api/v1/incidents/{id}/rca` and `/rca/feedback`.
- `[ProblemDetailView.tsx:ProblemDetailView]` — Queries `/api/v1/metrics/query` or `/api/v1/logs/query` when expanding evidence items, triggers Blob downloads for post-incident summaries (`markdown`, `json`, `text`), and copies problem links via `navigator.clipboard.writeText`.
- `[IncidentListView.tsx:IncidentListView]` — Reads `window.location.hash` to hydrate list filters.

## Verification

- `npm --prefix ui test`
