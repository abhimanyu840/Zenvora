# Roadmap: Zenvora

> Formerly Hummingbird; historical plan filenames under `ai-workspace/plans/` retain original names for traceability.

## Milestones

- ✅ **v1.0 MVP** — Phases 1–6 (shipped 2026-12-06)
- ✅ **v2.1 Agent Power & Optimization** — Phases 1–4 ([archive](milestones/v2.1-agent-power-ROADMAP.md), shipped 2026-12-06)
- 🚧 **v2.3 Validation, Hardening & Gap Closure** — Phases 16–19a/b/c (**Active Milestone** per [02-improvement.md](../ai-workspace/prompts/specs/02-improvement.md), [plan](../ai-workspace/plans/hummingbird-v2.3-improvement-plan-v2.md))
- ✅ **v2.2 Universal Telemetry Ingestion & Custom JSON** — Phases 12–15 (committed at `7d963e1`, pending `HK-01` human security review; [plan](../ai-workspace/plans/hummingbird-v2.2-universal-telemetry-plan.md))
- ⏸️ **v2.0 Enterprise SaaS UI & Connections Hub** — Phases 7, 8, 9 shipped; Phases 10, 11 queued ([plan](../ai-workspace/plans/hummingbird-v2-saas-ui-plan.md))
- ⏸️ **v2.4 Enterprise Differentiators** — Phase 20 (`DIFF-01..07`, strictly blocked until Steps 1–4 complete; [plan](../ai-workspace/plans/hummingbird-v2.4-differentiators-plan.md))
- 🚧 **v2.5 UI/UX Overhaul (User-First, SaaS-Grade, Pitch-Ready)** — Phases 21–41 (`U0`–`U20` per [03-improvement-ui.md](../ai-workspace/prompts/specs/03-improvement-ui.md); supersedes v2.0 Phases 10–11 where conflicting)

## Phases

<details>
<summary>✅ v1.0 MVP (Phases 1–6) — SHIPPED 2026-12-06</summary>

- [x] Phase 1: Foundations, Contracts & Dev Stack (3/3 plans) — completed 2026-12-05
- [x] Phase 2: Vertical Slice & Agent Footprint Gate (5/5 plans) — completed 2026-12-05
- [x] Phase 3: MVP Host Collection, Agentless Collectors & Alerting (5/5 plans) — completed 2026-12-05
- [x] Phase 4: Unified Topology, Alert Correlation & ServiceNow CMDB (5/5 plans) — completed 2026-12-05
- [x] Phase 5: Self-Hosted AI, Dynatrace/ManageEngine Connectors & Enterprise Hardening (5/5 plans) — completed 2026-12-05
- [x] Phase 6: Multi-Output Agent, PromQL Endpoint & Air-Gapped Helm Delivery (4/4 plans) — completed 2026-12-06

</details>

### 🚧 v2.3 Validation, Hardening & Gap Closure (Active — Priority 1, Pilot-Ready Gate First)

- [x] **Phase 16 (Steps 1–2): Stabilize, Decide & Lock** (`STAB-01..09`, `SEC-10a..d`, `SEC-16a..g`, `NAME-01..04`, `CLAIM-01..04`) — Branch/split PRs, human security review, green Linux CI, ADRs, disable hand-rolled SAML, key hierarchy, naming/trust domain, claims & air-gap egress proof (completed 2026-12-18)
- [x] **Phase 17 (Step 4): Agent on Linux & Packaging** (`AGT-10..22`) — Linux distro matrix + musl + ARM64, Linux RSS/CPU benchmarks, `.deb`/`.rpm`/MSI packaging, canary rollback, CI footprint gate, `unsafe` audit, delete direct DB sinks (completed 2026-12-20)
- [x] **Phase 18 (Step 3): Real Systems Early & Platform Self-Monitoring** (`CONN-10..14`, `HA-01`, `HA-09`, `PLAT-10`) — Real ServiceNow/Dynatrace/ManageEngine/Redfish sandboxes, multi-node `k3s`/`k8s`/OpenShift Helm install, `< 30 min` air-gap install, self-monitoring (completed 2026-12-20)
- [ ] **Phase 19a (Step 5a): Scale & Gateway Design** (`SCALE-10..17`, `GW-01..04`) — `7/7` executed (`19a-01..07`), `status: human_needed` (pending `[HUMAN REVIEW]` security gates, Linux CI/target-hardware runs, and commit) — Split gateway surface, per-tenant CPU/rate budgets, SSE backpressure (500+ clients), OTLP trace decision, 500k metrics/sec 1h + 24h soak
- [ ] **Phase 19b (Step 5b): HA, DR, Version Matrix & PromQL** (`HA-02..08`, `HA-10`, `PLAT-11`) — ClickHouse/Kafka/Postgres HA, chaos, backup/restore & upgrade drills, N-1/N-2 Postgres/ClickHouse matrix, PromQL conformance
- [ ] **Phase 19c (Step 6): Assurance, Pen Test & Enterprise Completeness** (`AI-10..15`, `CONN-16`, `SEC-18..23`, `PLAT-12..19`, `LIC-01`, `SUP-01`, `DOC-01..02`, `ADM-01`, `TEST-01..03`, `VER-01`) — RCA/correlation/LLM evals, external pen test, licensing, support bundle, admin lifecycle, coverage/API/UI load tests, independent human verification

### ✅ v2.2 Universal Telemetry Ingestion & Custom JSON (Shipped: 2026-12-06)

- [x] **Phase 12: Mapping Profile Schema, Postgres Migration (`00006`) & Control Plane API** (`UTEL-01`) — completed 2026-12-06 (pending `HK-01` human review & commit)
- [x] **Phase 13: Go Declarative Mapping Engine (`GJSON` + `cel-go`) & Universal JSON Push Gateway** (`UTEL-02`, `SEC-14`) — completed 2026-12-06
- [x] **Phase 14: Universal Go `restapi` / Redfish Collector with Auth & Pagination Flow Runner** (`UTEL-03`, `SEC-13`, `CONN-13`) — completed 2026-12-06
- [x] **Phase 15: Rust Host Agent `local-json` Puller & End-to-End Verification** (`UTEL-04`, `AGT-20`) — completed 2026-12-06

### ⏸️ v2.0 Enterprise SaaS UI & Connections Hub (Priority 3 — Re-Ranked Order: 7 -> 8 -> 10 -> 11 -> 9)

- [x] **Phase 7: Charcoal SaaS Design System, Customer-First Rail & Auth Experience** (`SAAS-01a..d`) — **completed 2026-12-06** (3/3 plans, verified `passed`)
- [x] **Phase 8: Backend Connections, Discovery & Overview API (`00007`)** (`SAAS-02a..b`) — **completed 2026-12-06** (4/4 plans, verified `passed`, `[HUMAN REVIEW]` approved)
- [ ] **Phase 10: Guided Integrations, Discovery & Credential Hub (`#/connections`)** (`SAAS-04a`) — **High**
- [ ] **Phase 11: Problems & RCA Hub, Performance Explorer, Estate & SLA Reports** (`SAAS-05a..b`) — **Medium-High**
- [x] **Phase 9: Babylon.js 3D Fleet & Topology Twins + Command Center & NOC Wallboard** (`SAAS-03a..c`) — **completed 2026-12-06** (5/5 plans, verified `passed`)

### ⏸️ v2.4 Enterprise Differentiators (Priority 4 — After Validation)

- [ ] **Phase 20: Change Correlation, Approval-Gated ITSM Write-Back, SLOs, Capacity, Remediation & FinOps** (`DIFF-01..07`, `CONN-18`)
  - **Plans:** 6 plans (3 waves) — `20-CONTEXT.md`, `20-RESEARCH.md`, `20-VALIDATION.md` ready
    - [x] `20-01-PLAN.md` — `[HUMAN REVIEW]` Migration `00030` (remediation + FinOps RLS schema) & least-privilege RBAC (Wave 1)
    - [x] `20-02-PLAN.md` — `[HUMAN REVIEW]` ServiceNow `change_request` sync + Jira Cloud/DC client (`CONN-18`) (Wave 1)
    - [x] `20-03-PLAN.md` — `[HUMAN REVIEW]` CMDB accuracy (`pdf_writer.py` CSV/PDF/JSON), `sync-changes`, `get_problem_detail` `correlated_changes`, Jira hook & ticket approval hardening (Wave 2, depends on `20-02`)
    - [x] `20-04-PLAN.md` — `[HUMAN REVIEW]` Dry-run remediation runbook catalog & four-eyes approval router (`DIFF-05`) (Wave 2)
    - [x] `20-05-PLAN.md` — Hybrid FinOps rate cards, bounded FOCUS CSV import & rightsizing (`DIFF-07`) (Wave 2)
    - [x] `20-06-PLAN.md` — Mount routers in `main.py`, OpenAPI tests, gate doc, register rows `13a`/`13b`, `docs/README.md` (Wave 3)

### 🚧 v2.5 UI/UX Overhaul — User-First, SaaS-Grade, Pitch-Ready ([03-improvement-ui.md](../ai-workspace/prompts/specs/03-improvement-ui.md))

> Goal: a person who has never seen the product can open it, understand what it does within 10 seconds, and complete a real task without help. Supersedes v2.0 Phases 10–11 where conflicting.

- [x] **Phase 21 (U0): Truth and Trust** (`U0-01..U0-13`) — completed 2026-12-06 (6/6 plans, verified `passed`) — Fix `/overview` & `/connections` 404s, remove hardcoded KPIs/badges/sparklines, unify fleet/problem/alert counts, derive host status from heartbeats, separate demo fixtures from live, hide/tag test hosts, remove unmeasured claims & misleading identity chips, add `ErrorPanel` & stale-data guard, Playwright truth test
- [x] **Phase 22 (U1): Product Story, Navigation and Language** (`U1-01..U1-08`) — completed 2026-12-06 (5/5 plans, verified `passed`) — Task-oriented IA, role-based nav, centralized `en.json` i18n + glossary, standard page header, hide technical jargon behind "Technical details", header simplification, Scope page, dynamic browser title/favicon
- [x] **Phase 23 (U2): First-Run Experience and Onboarding** (`U2-01..U2-09`) — completed 2026-12-06 (6/6 plans, verified `passed`) — Setup checklist on Home, Add-a-server wizard, Monitor-without-installing wizard, welcome screen, guided tour, sandbox sample data, contextual empty states, in-context help, role-specific landing
- [x] **Phase 24 (U3): Login and Access** (`U3-01..U3-10`) — completed 2026-12-06 (6/6 plans, verified `passed`, pending `[HUMAN REVIEW]` sign-off on `24-01`/`U3-02`) — Move LDAP config off login page, LDAP security review gate `[HUMAN REVIEW]`, login redesign, real hero screenshot, SSO discovery, error states, session handling, invite flow, profile menu, login a11y
- [x] **Phase 25 (U4): Home (replaces Command Center)** (`U4-01..U4-10`) — completed 2026-12-06 (5/5 plans, verified `passed`) — Truthful health strip, "Needs attention" list, recent changes, setup checklist card, service health snapshot, remove empty 3D canvas, data freshness, Wallboard mode, personalization, empty-workspace Home
  - **Plans:** 5 plans (3 waves)
    - [ ] `25-01-PLAN.md` — Shell i18n, Home personalization & wallboard config, `homeApi.ts`, and 3D `BabylonFleetTwin` removal (Wave 1)
    - [ ] `25-02-PLAN.md` — Standalone Home section components (`HealthSummaryStrip`, `NeedsAttentionCard`, `RecentChangesCard`, `DataFreshnessCard`, `CompactFleetMap`) (Wave 1)
    - [ ] `25-03-PLAN.md` — `SetupChecklistCard` collapse chip + `OverviewView.tsx` Home refactor (`U4-01..U4-10`) (Wave 2)
    - [ ] `25-04-PLAN.md` — TV-scale Wallboard mode upgrade in `AppShell.tsx` & `AppShell.stylex.ts` (`U4-08`) (Wave 2)
    - [ ] `25-05-PLAN.md` — Unit, integration, Playwright E2E/visual tests & full verification (Wave 3)
- [x] **Phase 26 (U5): Servers & Devices (replaces Monitored Estate)** (`U5-01..U5-10`) — completed 2026-12-06 (5/5 plans, verified `passed`, pending `[HUMAN REVIEW]` sign-off on `26-01` agent update)
  - **Plans:** 5 plans (4 waves)
    - [x] `26-01-PLAN.md` — Backend Host Inventory, Metadata/Tags, Maintenance Windows & `[HUMAN REVIEW]` Agent Update (Wave 1)
    - [x] `26-02-PLAN.md` — Design System (`StatusPill`, `DataTable`) & Shell (`en.json`, `uiShellSlice`) Foundation (Wave 1)
    - [x] `26-03-PLAN.md` — `mfe-hosts` API/Slice, `HostDetailView` (`#/servers/:hostId`), and Inventory Modals (Wave 2)
    - [x] `26-04-PLAN.md` — `HostInventoryView` (`U5-01..U5-10`) Refactor & `AppRouter` `/servers/:hostId` Route (Wave 3)
    - [x] `26-05-PLAN.md` — Unit Tests, Playwright E2E/Truth/Visual Specs & Full Verification (Wave 4)
- [x] **Phase 27 (U6): Metrics (replaces Performance)** (`U6-01..U6-10`) — completed 2026-12-07 (6/6 plans, verified `passed`) — Friendly metric picker, multi-target picker, time presets/compare/auto-refresh, plain aggregations & p95, ECharts thresholds/zoom/brush/markers/PNG, auto live-vs-history, chart actions, Advanced query PromQL Studio, sortable Table view, starter views
- [x] **Phase 28 (U7): Logs** (`U7-01..U7-09`) — completed 2026-12-07 (5/5 plans, verified `passed`) — SSE live tail with backpressure/smart auto-scroll, filters/saved searches/URL hydration/match highlighting, debounced auto-run, detail drawer with surrounding context & metrics/server links, ECharts severity histogram, setup-help empty state, real ClickHouse KPIs, CSV/JSONL export & share link, server-side PII masking + `[HUMAN REVIEW]` RBAC/fail-closed audited reveal
- [x] **Phase 29 (U8): Alert Rules (replaces Alert Policies)** (`U8-01..U8-10`) — completed 2026-12-07 (6/6 plans, verified `passed`; `U8-08` Escalation explicitly deferred)
  - **Plans:** 6 plans (4 waves)
    - [x] `29-01-PLAN.md` — Postgres migration `00011_alert_rules_u8.sql`, U8 alerts/channels/preview/firing/silences API, evaluator updates & `[HUMAN REVIEW]` SSRF/audit (Wave 1)
    - [x] `29-02-PLAN.md` — `mfe-alerts` dependencies, `metricCatalog` aliases, `en.json` i18n, `alertsApi.ts`, and `alertsSlice.ts` contracts (Wave 1)
    - [x] `29-03-PLAN.md` — 6 templates (`ruleTemplates.ts`), 7-day ECharts backtest (`RuleBacktestChart.tsx`), and F-18 `GuidedRuleBuilder.tsx` (Wave 2)
    - [x] `29-04-PLAN.md` — `NotificationChannelsPanel.tsx` (`[HUMAN REVIEW]`), `FiringAlertsPanel.tsx`, and `SilencesPanel.tsx` (Wave 2)
    - [x] `29-05-PLAN.md` — `alerts.stylex.ts` & `AlertRuleBuilderView.tsx` assembly (3 real KPIs, rule list, error guidance, `U8-08` deferred note) (Wave 3)
    - [x] `29-06-PLAN.md` — `AlertRuleBuilderView.test.tsx`, `e2e/alerts-u8.spec.ts`, and full backend/frontend/E2E verification (Wave 4)
- [x] **Phase 30 (U9): Problems (replaces Problems & RCA)** (`U9-01..U9-10`) — completed 2026-12-07 (7/7 plans, verified `passed`) — DataTable Problems list, honest KPIs/MTTR & noise-reduction proof, `/problems/:id` detail page with deterministic-first RCA + evidence-gated explainer, `AI-16` feedback, comments/mentions/status history, `DIFF-02` ticketing/approval, sandbox-only simulation, and post-incident report export
- [x] **Phase 31 (U10): Service Map (replaces Service Topology)** (`U10-01..U10-10`) — completed 2026-12-07 (7/7 plans, verified `passed`) — `F-30` readable 2D graph with offline SVG type icons, plain layout names (`Spread`, `Tree`, `Layers`), `Drawer` + `Sparkline` + `#/servers/:id`, bidirectional blast radius, problem overlay + cause-to-impact path, `Possible duplicate` badge (`F-11`), Inventory Check export + audited opt-in CMDB write-back, 1,000+ grouping, lazy 3D fallback, and `"No relationships discovered yet"` empty state
- [x] **Phase 32 (U11): Add Data / Integrations (replaces Integrations Hub)** (`U11-01..U11-10`) — completed 2026-12-07 (7/7 plans, verified `passed`) — F-29 8-tab Add Data / Integrations hub, offline catalog cards, 5-step `ConnectionSetupWizard` (`secret_ref` + test/audited override), connection health + `Sync Now` + `View logs` drawer, Custom data sources (`Sample Field Picker` + collapsed `Advanced (CEL)`), `SecretRefField` rotation & Vault/env guidance, Agent fleet rollout, `DataFlowSummary`, read-only security panel, and classified connector error remediation
- [x] **Phase 33 (U12): Admin (Users, Access, Data & Privacy, Audit, Settings, License)** (`U12-01..U12-13`) — completed 2026-12-12 (7/7 plans, verified `passed`) — Users/teams + CSV import, Role matrix, SSO/SAML/LDAP + copy-once API tokens, `ADM-01` workspaces/quotas, Data & Privacy + AI egress check + export/delete, Audit log filters/export/immutable/object links, White-label settings, `LIC-01` offline license, System health, `SUP-01` redacted diagnostics bundle, Entity duplicates Confirm/Reject/Undo, and Backup/upgrade info
- [x] **Phase 34 (U13): Dashboards and Reports** (`U13-01..U13-07`) — completed 2026-12-13 (8/8 plans, verified `passed`) — Zero-dependency `@hummingbird/mfe-dashboards` (6 widgets, 12-col drag/resize, 4 templates, `SafeTextRenderer`), sharing/visibility/duplicate/version history, unified Saved Views across Servers/Logs/Problems/Metrics + separate `Pinned views` sidebar & Home `PinnedViewsCard`, offline PDF-1.4 & formula-safe CSV scheduled reports, PNG/CSV/JSON exports with 1,000-row limit warnings, and scoped copy-once SHA-256 `X-Kiosk-Token` NOC wallboard mode
- [x] **Phase 35 (U14): Service Health, SLOs and Capacity** (`U14-01..U14-06`) — completed 2026-12-13 (5/5 plans, verified `passed`) — Postgres `00016` RLS schema (`service_definitions`, `service_slos`, `change_events`), RBAC `services:*`/`slos:*`/`changes:*`, pure-Python deterministic SLI/error-budget/burn-rate/OLS-Student-t capacity/change-correlation math, FastAPI `/api/v1/services*` + `/api/v1/slos*` + `/api/v1/capacity/forecasts` + `/api/v1/changes*` + PDF-1.4/CSV executive export, U13 report wiring with honest `n/a` fallback, `@hummingbird/mfe-service-health` 5-tab MFE mounted at `/slos`, and Playwright E2E coverage
- [x] **Phase 36 (U15): Help, Guidance and Support** (`U15-01..U15-08`) — completed 2026-12-13 (4/4 plans, verified `passed`) — Shared `health_probe.py` + sanitized RBAC-gated `GET /api/v1/workspace-status`, offline 10-topic searchable Help Center (`helpDocs.ts`), versioned Changelog (`/help/changelog`), Feedback & Support (`/help/support` + role-aware `SUP-01` bundle), Workspace Status UI (`/help/status`, `/status`), contextual help deep-links across all 12 views, upgraded `CommandPalette` (entities, quick actions, recents, hints), `?` `KeyboardShortcutsModal` + `g-*` chords, icon-only tooltip/ARIA audit, and Playwright E2E (`e2e/help-support-u15.spec.ts`)
- [x] **Phase 37 (U16): Design System and Visual Polish** (`U16-01..U16-11`) — completed 2026-12-13 (5/5 plans, verified `passed`) — WCAG AA contrast tokens (`themes.stylex.ts`), `>=12px` & `fontSans` chip typography, `prefers-reduced-motion` guards, unified `StatusPill` (6 `StatusKind`s with icon+color+text), missing primitives (`IconButton`, `FilterBar`, `Tooltip`, `Tabs`, `Stepper`, `Banner`, `EmptyIllustration`, `BrandLogo`), color-blind-safe `chartTheme.ts` across all 8 `echarts.init` call sites, global `uiDensity` toggle & `selectBrandConfig` (`NAME-03`), `LoginPage` light-theme parity & `F-31` non-overlap fix, and expanded Playwright `visual`/`a11y`/`theme` E2E coverage
- [x] **Phase 38 (U17): Accessibility, Internationalization, Responsive** (`U17-01..U17-06`) — completed 2026-12-13 (4/4 plans, verified `passed`) — WCAG 2.2 AA focus rings & keyboard roving/trap/restore (`Dialog`, `Popover`, `CommandPalette`, `MetricPicker`, `TargetPicker`), skip-to-content + `#main-content`, `es.json` 100% key parity (`705` keys) + `Intl.PluralRules` `tp()` + `dir="rtl"` logical CSS + `Intl` formatters across all 51 MFE date/time calls, mobile on-call Problems view (`<=768px`, 44px+ Ack/Resolve), distance-readable NOC Kiosk + `highContrastDark`/`highContrastLight` themes, `reducedMotion` & `colorBlindMode` toggles, and Playwright `a11y`/`responsive`/`theme` E2E + CI axe gate
- [x] **Phase 39 (U18): Quality, Testing and Measurement** (`U18-01..U18-10`) — completed 2026-12-13 (3/3 plans, verified `passed`) — Fixed `SignInModal.test.tsx` & `ServiceHealthSlos.test.tsx` (`33/33` Vitest files, `244/244` tests passing), wired `e2e/truth.spec.ts` into `.github/workflows/ci.yml`, added `e2e/journeys.spec.ts` (6 core journeys), expanded `e2e/visual.spec.ts` (`loading`/`error`/`populated`), added `e2e/error-paths.spec.ts` (401/403/404/500/timeouts + Retry), `e2e/performance.spec.ts` (10k+ row `DataTable`, 500+ node topology, lazy `vendor-babylon`), `e2e/airgap.spec.ts` (zero external requests), `docs/usability-test-script.md`, `ui/scripts/lint-i18n-content.mjs` in `npm run lint`, local-only `analytics.ts` + Admin viewer/toggle, and offline `#/stories` Component Gallery covering all 26 `design-system` primitives
- [x] **Phase 40 (U19): Pitch Kit and Demo Mode** (`U19-01..U19-08`) — completed 2026-12-13 (3/3 plans, verified `passed`) — Opt-in Demo Mode (`loadStoredDataMode()` `'live'` default, permanent `"DEMO DATA, not your production environment"` banner with `Exit Demo`, Admin toggle & 1-click Reset), deterministic 6-stage `"Checkout is slow"` scenario playback (`0..5`, `0..600s`), `"Try with sample data"` evaluation workspace CTA (`LoginPage.tsx`), `PresenterOverlay` (NOC/SRE/Executive/Security talking points & next-step hints), interactive `"How it works"` diagram bound to `/api/v1/workspace-status` (`/how-it-works`), truthful `RoiValuePanel` (hidden in empty live mode; `"Demo sample"` in demo mode), Playwright `1440x900@2x` pitch-deck screenshot generator (`e2e/pitch-screenshots.spec.ts`), and `docs/pitch.md`
- [x] **Phase 41 (U20): SaaS-Grade Completeness** (`U20-01..U20-10`) — completed 2026-12-21 (5/5 plans, re-verified `passed`, `10/10` must-haves; `00017_u20_saas_completeness.sql` `[HUMAN REVIEW]` deferred to real-server validation) — Multi-tenant RLS schema (`user_notifications`, `user_preferences`, team-shared saved views, uniform `tags`/`owner_team`), Notification Center & `UserPreferencesModal` (`defaultLandingPage`), per-object `ActivityFeedPanel`, `TagEditorBar` (`<=16` tags/`<=128` chars), workspace switcher (`X-Tenant-ID`), read-only `/status` page, bulk config export/import (dry-run, `2 MiB` cap, SSRF validation, secret redaction), air-gapped invite URL polish, and Usage & Quota meters (`41-05` closed `U20-02`/`U20-03` vitest gaps; re-verified after `HostDetailView.tsx` duplicate cleanup)
- [ ] **Phase 42: Gate-Closure Prerequisites for LDAP & InfluxDB** (`G0-1..G0-7`, `GW-01..02`, `SEC-10`, `SYS-01`, `VER-01`) — Split gateway listeners, add per-tenant rate/concurrency budgets (`429` + `Retry-After`), extract shared `validate_secret_ref`, add backwards-compatible token-scope resolution, wire static default-deny RBAC test into `ci.yml`, record SAML disposition ADR, and assemble `VER-01` human security review sign-off package before starting `LDAP-01` or `INF-01`.
  - **Plans:** 4 plans (3 waves)
    - [x] `42-01-PLAN.md` — Gateway listener split & role profiles (`GW-01`, `G0-6`) (Wave 1)
    - [x] `42-03-PLAN.md` — Shared `secret_ref`, token scope lookup, CI static RBAC gate & SAML ADR (`G0-2`, `G0-4`, `G0-5`, `G0-7`, `SYS-01`) (Wave 1)
    - [x] `42-02-PLAN.md` — Per-tenant rate & concurrency budgets on gateway (`GW-02`, `G0-6`) (Wave 2)
    - [ ] `42-04-PLAN.md` — Verification run & `VER-01` human review sign-off package (`G0-1..G0-7`) (Wave 3 — awaiting human sign-off)
- [x] **Phase 43: Storage Module — Phase S0 (Design, Contracts & Profile Schema)** (`ST-01..ST-07`, per [04-storage-module.md](../ai-workspace/prompts/specs/04-storage-module.md)) — **completed 2026-12-13** (4/4 plans, `30/30` pytest passing; pending `[HUMAN REVIEW]` on `00019_storage_module_s0.sql` before live DB apply).
  - **Plans:** 4 plans (2 waves)
    - [x] `43-01-PLAN.md` — ADRs (D1–D9), `AccessGroup` map & inventory snapshot/change design (`ST-01`, `ST-04`, `ST-05`) (Wave 1)
    - [x] `43-02-PLAN.md` — Neutral storage Postgres migration draft (`00019`) & ClickHouse metrics contract (`ST-02`) `[HUMAN REVIEW]` (Wave 1)
    - [x] `43-03-PLAN.md` — Storage profile pack spec, JSON Schema, 2 sample packs & validator CLI (`ST-03`) (Wave 1)
    - [x] `43-04-PLAN.md` — Capacity unit/"unlimited" tests & OneView-parity health rule fixtures (`ST-06`, `ST-07`) (Wave 2)
- [x] **Phase 44: Storage Module — Phase S1 (Auth Runner, Pipeline Engine & Signed Pack Loader)** (`ST-10..ST-15`, per [04-storage-module.md](../ai-workspace/prompts/specs/04-storage-module.md) & [ADR-002](../docs/adr/ADR-002-storage-module-architecture.md)) — **completed 2026-12-13** (4/4 plans, all 13 `collectors/` test packages green; pending `[HUMAN REVIEW]` on `44-01`/`44-02` & Linux `go test -race`).
  - **Plans:** 4 plans (2 waves)
    - [x] `44-01-PLAN.md` — Auth runner extensions & lifecycle hardening (`ST-10`, `ST-11`) `[HUMAN REVIEW]` (Wave 1)
    - [x] `44-02-PLAN.md` — Ed25519 signed profile pack loader & allowlist matcher (`ST-15`) `[HUMAN REVIEW]` (Wave 1)
    - [x] `44-03-PLAN.md` — Site-collector bounded disk buffer & systemd/Windows packaging (`ST-14`) (Wave 1)
    - [x] `44-04-PLAN.md` — Declarative 8-step pipeline engine & `async_job` (`ST-12`, `ST-13`) (Wave 2)
- [x] **Phase 45: Storage Module — Phase S2 (Hitachi CM Pack, Rules Engine & OneView Import)** (`ST-16..ST-19`, per [04-storage-module.md](../ai-workspace/prompts/specs/04-storage-module.md)) — **completed 2026-12-13** (4/4 plans; all 15 `collectors/` test packages green uncached, `ruff` + 5/5 `pytest` green; `hitachi-configuration-manager` kept `experimental` pending live Hitachi array check; `go test -race` skipped on Windows).
  - **Plans:** 4 plans (2 waves)
    - [x] `45-01-PLAN.md` — Hitachi CM pack, fixtures & Go simulator (`ST-16`) (Wave 1)
    - [x] `45-02-PLAN.md` — Declarative path/capacity health rule evaluator with evidence (`ST-17`) (Wave 1)
    - [x] `45-03-PLAN.md` — OneView `devices.json`/sites import CLI (dry-run, no secrets) (`ST-19`) (Wave 1)
    - [x] `45-04-PLAN.md` — End-to-end OneView parity test & real-array validation runbook (`ST-16`, `ST-17`, `ST-18`) (Wave 2)
- [x] **Phase 46: Storage Module — Phase S3 (Onboarding & Credential Lifecycle)** (`ST-20..ST-25`, per [04-storage-module.md](../ai-workspace/prompts/specs/04-storage-module.md)) — **completed 2026-12-13** (4/4 plans; `ruff` clean, `19/19` API storage tests green, `tsc --noEmit` clean, `28/28` `mfe-connections` Vitest tests green; pending `[HUMAN REVIEW]` on `api/app/rbac.py` & `storage_sources.py`).
  - **Plans:** 4 plans (2 waves)
    - [x] `46-01-PLAN.md` — `storage:*` RBAC & Storage Sources/Sites/Credentials API (`ST-20`, `ST-22`, `ST-23`, `ST-25`) `[HUMAN REVIEW]` (Wave 1)
    - [x] `46-02-PLAN.md` — Bulk CSV parser & per-row validator (`ST-24`) (Wave 1)
    - [x] `46-03-PLAN.md` — Storage Onboarding Wizard, Discovery Preview & Credential Health UI (`ST-21..ST-24`) (Wave 1)
    - [x] `46-04-PLAN.md` — Wire CSV import route, `ConnectionsHubView` tab & E2E lifecycle tests (`ST-20..ST-25`) (Wave 2)
- [x] **Phase 47: Storage Module — Phase S4 (Storage UI & Inventory/Capacity API)** (`ST-30..ST-36`, per [04-storage-module.md](../ai-workspace/prompts/specs/04-storage-module.md)) — **completed 2026-12-13** (4/4 plans; `ruff` clean, `19/19` API storage+topology tests green, `tsc --noEmit` & `lint-i18n-content.mjs` clean, `49/49` targeted UI Vitest tests green; 1 pre-existing out-of-scope failure in `SaasCompletenessShell.test.tsx` `U20-02`).
  - **Plans:** 4 plans (3 waves)
    - [x] `47-01-PLAN.md` — Storage Inventory, Capacity & Paths API + Topology projection (`ST-30..ST-34`) (Wave 1)
    - [x] `47-02-PLAN.md` — `@hummingbird/mfe-storage` foundation, Demo Pack & Overview/Arrays/Detail/Capacity views (`ST-30..ST-32`, `ST-35`, `ST-36`) (Wave 1)
    - [x] `47-03-PLAN.md` — OneView-parity Paths & Access triage, Initiators & Vitest suite (`ST-33`, `ST-35`, `ST-36`) (Wave 2)
    - [x] `47-04-PLAN.md` — Shell routes, navigation, i18n & Topology UI integration (`ST-30`, `ST-34`) (Wave 3)

### 🚧 v3.0 Canonical Architecture, Data Contracts & Legacy Monitoring Replacement (Active — Phases 48–57)

> Goal: establish the repository-backed canonical data contracts, ADRs, and conformance suite in Phase 48, execute initial runtime rollouts in Phases 49–53, and complete full Phase 49 architecture adoption, durable Lite/Site-Collector resilience, storage/security/ops hardening, and TCO proof in Phases 54–57 (`07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md`).

- [x] **Phase 48: Canonical Architecture, Versioned Data Contracts & Conformance Foundation** (`48-01..23`, `48-09b`, `48-10b`, per [05-HUMMINGBIRD-EXISTING-PROBLEMS.md](../ai-workspace/prompts/specs/05-HUMMINGBIRD-EXISTING-PROBLEMS.md), [06-HUMMINGBIRD-PHASE-48-ARCHITECTURE-DATA-CONTRACTS.md](../ai-workspace/prompts/specs/06-HUMMINGBIRD-PHASE-48-ARCHITECTURE-DATA-CONTRACTS.md), & [competitor-replacement-research.md](../ai-workspace/competitor-replacement-research.md)) — **Approved 2026-12-16** ([verification-report.md](../docs/architecture/phase-48/verification-report.md))
  - **Plans:** 9 plans (6 waves)
    - [x] `48-01-PLAN.md` — Workstream A: Authoritative repository baseline, Phase 42–47 overlap matrix, current architecture inventory & competitor-replacement gap matrix (Wave 1)
    - [x] `48-02-PLAN.md` — Workstream B: Dual + "Coexist Day 1 → Decommission Day 2" operating modes, 3 collection strategies (Universal Agent, Agentless/Packs/Discovery, Site Collector) & `lite`-parity target architecture (Wave 2)
    - [x] `48-03-PLAN.md` — Workstream D: Multi-instance source registry (`source_instance_id`), provenance lineage, attribute-level authority, cadence-derived freshness & idempotent checkpoints/tombstones (Wave 2)
    - [x] `48-04-PLAN.md` — Workstream F: Local-first data placement, edge 1m pre-aggregation, ClickHouse `ZSTD` + SeaweedFS cold tiering, `lite` budget & pipeline self-observability health (Wave 2)
    - [x] `48-05-PLAN.md` — Workstream C1/E2: Canonical entity (`discovered_staged`, network/storage/cloud/app), L2/L3/SAN/app relationship & optional CMDB/read-only generic inventory contracts (Wave 3)
    - [x] `48-06-PLAN.md` — Workstream C2/G0: Canonical telemetry (`Metric`, `Log`, `Event`, `FlowRecord` for NetFlow/IPFIX/sFlow, SNMP `GetBulk`/Trap/Syslog), versioned ingestion envelope & N-2 compatibility policy (Wave 3)
    - [x] `48-07-PLAN.md` — Workstream C3/E1: Universal Ed25519-signed Profile Packs (`storage-profile.v1` compatible), allowlisted Auto-Discovery, capability-based connector manifest & Deterministic Open-Box Event Correlation contracts (Wave 4)
    - [x] `48-08-PLAN.md` — Workstream G1: Executable fixture corpus (`tests/contracts/fixtures/v1/`) & automated Python conformance test suite (`tests/contracts/test_phase48_conformance.py`) (Wave 5)
    - [x] `48-09-PLAN.md` — Workstream G2: Subsystem migration/rollback matrix (Phases 49–53), `[HUMAN REVIEW]` threat/trust-boundary review, decision log & architecture sign-off checkpoint (Wave 6)
- [x] **Phase 49: Canonical Envelope, Source Instance Registry, Provenance & Local-First/`lite` Storage Migration** *(Approved 2026-12-16 — `49-VERIFICATION.md`)*
- [x] **Phase 50: Universal Profile Pack Runtime, SNMP `GetBulk`/Traps/Syslog, Consistent-Hash Site Collector HA & Auto-Discovery Engine** *(Approved 2026-12-16 — `50-VERIFICATION.md`)*
- [x] **Phase 51: High-Frequency Network Telemetry, NetFlow/IPFIX/sFlow Collector, Edge Pre-Aggregation & ClickHouse/SeaweedFS Flow Tiering** *(Approved 2026-12-18 — `51-VERIFICATION.md`)*
- [x] **Phase 52: Deterministic Open-Box Event Correlation, 3rd-Party Alert Webhook Catalog, Enrichment & Storm Suppression Engine** *(Approved 2026-12-18 — `52-VERIFICATION.md`)*
- [x] **Phase 53: Capability-Aware Connector Framework, Attribute-Level Authority & Optional CMDB/Inventory Reconciliation Runtime** *(Approved 2026-12-18 — `53-VERIFICATION.md`)*
- [ ] **Phase 54: Phase 48 Handoff Baseline, Proto Envelope Completion, Durable Lite Spool & Vertical Slice Parity** (`P54-01..P54-06` / `49-01`..`49-12`, `49-19`..`49-21`) — `7/7` plans executed (`54-01..54-07`), stabilization closeout complete (`D-54-02` Q1 supersedes Lite `FlowsWriter` clause of `P54-03`; `status: human_needed` until commit approval & deferred human/real-server gates close)
- [ ] **Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA** (`P55-01..P55-06` / `49-13`..`49-18`)
- [ ] **Phase 56: ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations** (`P56-01..P56-06` / `49-22`..`49-27`)
- [ ] **Phase 57: Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness** (`P57-01..P57-07` / `49-28`..`49-34`)
- [ ] **Phase 58: Hosted Deployment & Real-Server Pilot Readiness** (`P58-G0`, `P58-S1`, `P58-S2`, per [phase-58-hosted-deployment-pilot-readiness.md](../docs/designs/phase-58-hosted-deployment-pilot-readiness.md))

### Phase 17: Agent on Linux & Packaging
**Goal:** Deliver multi-architecture Linux (`x86_64` + `aarch64`) static `musl` and `glibc` verification, `.deb`/`.rpm`/`.tar.gz` + hardened `systemd` and Windows WiX MSI packaging, reproducible containerized Linux RSS/CPU competitor benchmarks, hard CI footprint gates (`<= 7 MiB` binary, `<= 10 MiB` idle RSS), Ed25519-signed canary auto-update with startup health-check rollback, SQLite `ENOSPC`/corruption recovery tests, mTLS agent self-observability, fleet rollout ring API/UI integration in `api/` and `mfe-hosts`, `#![forbid(unsafe_code)]` + transitive `unsafe` audit, and complete deletion of direct DB sinks from `agent/`.
**Depends on:** Phase 16
**Requirements:** AGT-10, AGT-11, AGT-12, AGT-13, AGT-14, AGT-15, AGT-16, AGT-17, AGT-18, AGT-19, AGT-20, AGT-21, AGT-22
**Success Criteria** (what must be TRUE):
  1. Universal Linux `.deb`, `.rpm`, and `.tar.gz` packages from static `musl` (`x86_64` + `aarch64`) with hardened unprivileged `zenvora-agent` `systemd` unit and Windows WiX MSI (optional CI Authenticode cert gate) build and pass distro `glibc`/`musl` CI verification (`AGT-10`, `AGT-11`, `AGT-12`).
  2. Reproducible containerized Linux benchmark harness compares Zenvora agent RSS/CPU against OTel Collector Contrib, Vector, Telegraf, and `node_exporter`, and CI hard-fails on Linux (`x86_64` + `aarch64`) and Windows if release binary `> 7 MiB` or idle RSS `> 10 MiB`, while preserving `local-json` loopback/`<= 1 MiB` caps (`AGT-13`, `AGT-14`, `AGT-16`, `AGT-20`).
  3. Ed25519-signed canary update manifests stage atomic binary swaps with `.bak` auto-rollback on unhealthy startup, and `agent-buffer` passes deterministic `ENOSPC`, corrupt-WAL, and truncated-DB fault-injection tests (`AGT-15`, `AGT-17`).
  4. Agent emits self-observability metrics (RSS, CPU, buffer depth/drops, transport errors) over existing `:9443` mTLS stream with zero extra listening ports, and `api/` + `ui/packages/mfe-hosts` expose fleet rollout rings (`canary` / `stable` / `pinned`) (`AGT-18`, `AGT-19`).
  5. `#![forbid(unsafe_code)]` is enforced across every crate in `agent/crates/*` with a documented transitive dependency `unsafe` audit, and `postgres.rs`, `clickhouse.rs`, `dev-lab`, and `--unsafe-dev-lab-db-sink` are completely deleted from `agent/` (`AGT-21`, `AGT-22`).
**Plans:** 4 plans (3 waves)
- [ ] `17-01-PLAN.md` — Delete direct DB sinks (`postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink`) & enforce `#![forbid(unsafe_code)]` + transitive `unsafe` audit (`AGT-21`, `AGT-22`) (Wave 1)
- [ ] `17-02-PLAN.md` — SQLite `ENOSPC`/corruption recovery, `[HUMAN REVIEW]` Ed25519 canary auto-update rollback, `agent.self.*` mTLS telemetry, and `local-json` verification (`AGT-15`, `AGT-17`, `AGT-18`, `AGT-20`) (Wave 2)
- [ ] `17-03-PLAN.md` — Hardened `systemd` unit, `.deb`/`.rpm`/`.tar.gz` (`musl` `x86_64`+`aarch64`) & WiX v4 MSI packaging, containerized Linux competitor benchmark harness, and hard CI footprint gates (`AGT-10`, `AGT-11`, `AGT-12`, `AGT-13`, `AGT-14`, `AGT-16`, `AGT-20`) (Wave 3)
- [ ] `17-04-PLAN.md` — `[HUMAN REVIEW]` Postgres RLS `00026_agent_rollout_rings.sql`, admin RBAC fleet rollout ring API, and `mfe-hosts` UI integration (`AGT-19`) (Wave 1)

### Phase 18: Real Systems Early & Platform Self-Monitoring
**Goal:** Validate real vendor integrations (ServiceNow PDI, Dynatrace trial, ManageEngine OpManager/ServiceDesk Plus, DMTF Redfish/NetApp ONTAP/Cisco/Arista simulators) with sanitized CI contract fixtures, verify multi-node `k3s`/`k8s`/`RKE2`/OpenShift Helm install and `< 30 min` disconnected air-gap install, and deliver platform self-monitoring dashboards, alerts, and runbooks for gateway, Kafka lag, writer, ClickHouse, Postgres, Valkey, and collectors.
**Depends on:** Phase 17
**Requirements:** CONN-10, CONN-11, CONN-12, CONN-13, CONN-14, HA-01, HA-09, PLAT-10
**Success Criteria** (what must be TRUE):
  1. ServiceNow PDI, Dynatrace trial, and ManageEngine (OpManager, ServiceDesk Plus) integrations are exercised or validated with documented pagination/field/auth/rate-limit deltas and updated connector mappings (`CONN-10`, `CONN-11`, `CONN-12`).
  2. `restapi` collector is verified against DMTF Redfish, NetApp ONTAP, and Cisco/Arista sandboxes/simulators with sanitized real responses recorded as CI contract fixtures that fail CI on drift (`CONN-13`, `CONN-14`).
  3. Helm chart installs cleanly on multi-node `k3s` / `k8s` / `RKE2` / OpenShift with smoke test passing (`HA-01`), and disconnected air-gap install completes in `< 30 min` with timed install log, pod readiness, and smoke output (`HA-09`).
  4. Platform self-monitoring dashboards, alerts, and runbooks cover gateway, Kafka lag, writer, ClickHouse parts/merges, Postgres, Valkey, and collectors, and are deployed and verified against the live stack (`PLAT-10`).
**Plans:** 4 plans (2 waves)
- [x] `18-01-PLAN.md` — Real Vendor Connectors & Trials (`CONN-10`, `CONN-11`, `CONN-12`) (Wave 1)
- [x] `18-02-PLAN.md` — Universal `restapi` POST/JSON-RPC & Sanitized CI Drift Contract Gate (`CONN-13`, `CONN-14`) `[HUMAN REVIEW]` (Wave 1)
- [x] `18-03-PLAN.md` — Multi-Node Helm Install (`HA-01`) & `< 30 min` Air-Gap Bundle/Install (`HA-09`) (Wave 2)
- [x] `18-04-PLAN.md` — Platform Self-Monitoring Dashboards, Alerts & Runbooks (`PLAT-10`) (Wave 2)

### Phase 19a: Scale & Gateway Design
**Goal:** Split the gateway listener/deployment surface across `all`, `agent`, `otlp`, `promwrite`, `json`, and `live` (with deprecated `ingest` alias, Valkey Pub/Sub live relay, and Helm `splitProfiles`), complete per-tenant rate/concurrency/CPU/body-size budgets (`GW-02`), harden live SSE with bounded backpressure, connection caps, periodic auth re-check (`[HUMAN REVIEW]`), and a `550`-client Go test (`GW-03`), deliver the minimal end-to-end OTLP trace slice (ClickHouse `otel_traces`, `/api/v1/traces`, basic read-only UI viewer, `GW-04`), and build the runnable Linux scale/soak harness (`tests/load/`) plus tiered `docs/sizing.md` (`SCALE-10..17`).
**Depends on:** Phase 18
**Requirements:** GW-01, GW-02, GW-03, GW-04, SCALE-10, SCALE-11, SCALE-12, SCALE-13, SCALE-14, SCALE-15, SCALE-16, SCALE-17
**Success Criteria** (what must be TRUE):
  1. Gateway supports `ZENVORA_GATEWAY_PROFILE` values `all`, `agent`, `otlp`, `promwrite`, `json`, and `live` (plus deprecated `ingest` alias), with minimal per-profile init, `:8081` `/readyz`+`/healthz` probes, Valkey Pub/Sub cross-pod live relay (in-process `TapSink` fallback), and Helm `gateway.splitProfiles=true` (`standard`/`openshift`) vs single `all` (`values-lite.yaml`) (`GW-01`).
  2. Per-tenant rate, in-flight, CPU-time (`jsoningest` CEL transforms), and uniform env-configurable `16 MiB` HTTP body-size budgets are enforced across HTTP ingest, OTLP gRPC, and native agent mTLS gRPC (`429`/`ResourceExhausted`/`413`) with bounded aggregate `(profile, reason)` rejection counters and zero `tenant_id` metric labels (`GW-02`).
  3. `live.Hub` enforces bounded subscriber buffers (`64`), `event: gap` overflow notices, sustained-overflow disconnect (`100` consecutive drops), per-tenant (`100`) and global (`2,000`) connection caps, `tenantID`-indexed fan-out, `5 min` cache-bypassing auth re-check + `30 min` max stream lifetime (`[HUMAN REVIEW]`), and passes an automated `550`-client Go memory/goroutine-leak test (`GW-03`).
  4. Minimal OTLP trace slice accepts gRPC `TraceService` and HTTP `POST /v1/traces`, stores tenant-scoped spans in ClickHouse `otel_traces` (`7-day` TTL, `1 MiB` payload/attr cap), exposes FastAPI `/api/v1/traces` (list + waterfall), and renders a basic read-only UI trace viewer (`GW-04`).
  5. Runnable Linux scale/soak harness (`tests/load/`) covers stage-by-stage bottleneck profiling, `1M+` active series churn, concurrent PromQL `p95 < 1s` queries, and `1h` `500k metrics/sec` + `24h` soak scripts; local scaled-down smoke passes and `docs/sizing.md` documents 3 tiers (`Small/Lite`, `Medium`, `Target Enterprise`) with unmeasured target-hardware runs honestly marked `PENDING_RUN`/`ESTIMATED` (`SCALE-10..17`).
**Plans:** 7 plans (6 waves) — all 7 executed on disk (`23/23` must-haves verified; `status: human_needed` pending `[HUMAN REVIEW]` security gates, Linux CI/target-hardware runs & commit)
- [x] `19a-01-PLAN.md` — 6-profile gateway split, Valkey RESP2 live relay `[HUMAN REVIEW]`, Helm `splitProfiles` & `:8081` probes (`GW-01`) (Wave 1)
- [x] `19a-02-PLAN.md` — Agent gRPC `budget.Limiter`, `jsoningest` CPU-ms bucket, uniform `16 MiB` body caps & `(profile, reason)` `/metrics` (`GW-02`) (Wave 2)
- [x] `19a-03-PLAN.md` — `[HUMAN REVIEW]` `AuthenticateHTTPNoCache`, `live.Hub` `byTenant`/caps/backpressure/`5m` re-check/`550`-client test & API SSE relay (`GW-03`) (Wave 3)
- [x] `19a-05-PLAN.md` — `tests/load/` series churn/stage profiler/PromQL runner, `run-scale-benchmark.{sh,ps1}` & 3-tier `docs/sizing.md` (`SCALE-10..17`) (Wave 3)
- [x] `19a-04-PLAN.md` — `[HUMAN REVIEW]` ClickHouse `00004_otel_traces.sql`, fail-closed `TracesWriter`, `zenvora.traces.v1` routing & OTLP `TraceService`/`/v1/traces` (`GW-04`) (Wave 4)
- [x] `19a-06-PLAN.md` — `[HUMAN REVIEW]` FastAPI `/api/v1/traces` (`traces:read`, `mask_pii`, cross-tenant `404`) & read-only `@zenvora/mfe-traces` viewer (`GW-04`) (Wave 5)
- [x] `19a-07-PLAN.md` — Gap closure: keep `Traces` visible to `viewer`, raise 3 primary-nav contract assertions `<= 10` → `<= 11` & lock `Traces` link (`GW-04`) (Wave 6)

### Phase 19b: HA, DR, Version Matrix & PromQL
**Goal:** Add opt-in high-availability Helm overlays (`values-ha.yaml`) for ClickHouse Keeper + replicated ClickHouse (`HA-02`), 3-broker Kafka KRaft dynamic `KafkaTopic` CRs/strict anti-affinity/PDB (`HA-03`), CloudNativePG 3-instance Postgres (`HA-04`, `[HUMAN REVIEW]`), and stateless `RollingUpdate`/PDB/HPA configuration (`HA-05`), plus runnable chaos/DR/upgrade drill scripts (`HA-06..08`), a parameterized N/N-1/N-2 Postgres & ClickHouse CI version matrix (`HA-10`), and a Prometheus-aligned PromQL conformance suite (`PLAT-11`).
**Depends on:** Phase 19a
**Requirements:** HA-02, HA-03, HA-04, HA-05, HA-06, HA-07, HA-08, HA-10, PLAT-11
**Success Criteria** (what must be TRUE):
  1. `values-ha.yaml` enables 3-node ClickHouse Keeper (reusing `clickhouse/clickhouse-server:26.8.55-alpine`) + 2-replica ClickHouse, and `--ch-replicated` rewrites `00001..00004` DDL with `ON CLUSTER` (tables and MVs) at migrate time without modifying applied SQL files (`HA-02`, `[HUMAN REVIEW]`).
  2. `kafka-kraft.yaml` generates Strimzi `KafkaTopic` CRs from `.Values.kafka.topics` with strict anti-affinity/PDB (`HA-03`), and `postgres.ha.mode: "cnpg"` renders a 3-instance CloudNativePG `Cluster` with native `enablePDB: true` and documented `<fullname>-postgres-rw` `dsn` Secret contract (`HA-04`, `[HUMAN REVIEW]`) while keeping `values-lite.yaml` CRD-free.
  3. `api.yaml` injects Valkey env vars and probes `/readyz` (Valkey failure returns degraded `200`), `api`/`ui`/`storage-writer` reuse `_helpers.tpl` PDB/HPA/spread helpers while `collectors` stays at `replicas: 1` (`HA-05`), and `chaos-drill.sh` / `dr-backup-restore-drill.sh` / `upgrade-drill.sh` exit `0` under `bash -n` and `--mode dry-run` (`HA-06..08`).
  4. Parameterized `storage-integration` CI matrix tests pinned `pg19`/`pg18`/`pg17` + ClickHouse `26.8`/`25.8`/`24.8` tags (`HA-10`, `PENDING_CI_RUN`), `api/tests/test_promql_conformance.py` + `docs/promql-support.md` document Prometheus-aligned compliance and semantic deltas (`PLAT-11`), and live multi-node cluster drills are tracked in `docs/validation/real-server-validation-register.md`.
**Plans:** 5 plans (4 waves) — all 5 executed (`19b-01..05`), `status: human_needed` (`19b-VERIFICATION.md`: `[HUMAN REVIEW]` + CI matrix + live cluster drills deferred)
- [x] `19b-01-PLAN.md` — ClickHouse Keeper HA, replicated Helm profile, `_helpers.tpl` HA blocks & opt-in `--ch-replicated` `ON CLUSTER` rewriter (`HA-02`, `[HUMAN REVIEW]`) (Wave 1)
- [x] `19b-03-PLAN.md` — Prometheus-aligned PromQL conformance suite, differential runner & expanded `docs/promql-support.md` (`PLAT-11`) (Wave 1)
- [x] `19b-02-PLAN.md` — Kafka KRaft dynamic `KafkaTopic` CRs/PDB (`HA-03`) & opt-in CloudNativePG HA (`HA-04`, `[HUMAN REVIEW]`) (Wave 2, depends on `19b-01`)
- [x] `19b-04-PLAN.md` — API `/readyz` Valkey degraded mode, stateless `RollingUpdate`/PDB/HPA (`HA-05`, `collectors` `replicas: 1`) & chaos/DR/upgrade drill scripts (`HA-06..08`) (Wave 3, depends on `19b-01`, `19b-02`)
- [x] `19b-05-PLAN.md` — Parameterized N/N-1/N-2 `storage-integration` CI matrix (`HA-10`), HA Helm CI gate & validation register updates (Wave 4, depends on `19b-01..04`)

### Phase 19c: Assurance, Pen Test & Enterprise Completeness
**Goal:** Deliver deterministic offline AI & entity-resolution eval harnesses (`AI-10..15`, `PLAT-19`, `CONN-16`), bounded per-tenant active-series cardinality protection (`PLAT-14`, `[HUMAN REVIEW]`), Grafana datasource compatibility (`PLAT-12`), alert flap/escalation metadata + `syslog` channel formatters (`PLAT-15`, `PLAT-16`, `[HUMAN REVIEW]`), `.gitleaks.toml` + STRIDE threat model + pen-test scope + canonical `docs/README.md` (`SEC-18..23`, `PLAT-17`, `DOC-01..02`), CI `gitleaks`/evals/coverage + tagged `release.yml` (`PLAT-18`, `SEC-20`, `[HUMAN REVIEW]`) + API/UI load script (`TEST-01..03`), and release-gate audit of already-shipped `LIC-01`/`SUP-01`/`ADM-01`/`PLAT-13` (`VER-01`).
**Depends on:** Phase 19b
**Requirements:** AI-10, AI-11, AI-12, AI-13, AI-14, AI-15, CONN-16, SEC-18, SEC-19, SEC-20, SEC-21, SEC-22, SEC-23, PLAT-12, PLAT-13, PLAT-14, PLAT-15, PLAT-16, PLAT-17, PLAT-18, PLAT-19, LIC-01, SUP-01, DOC-01, DOC-02, ADM-01, TEST-01, TEST-02, TEST-03, VER-01
**Success Criteria** (what must be TRUE):
  1. Offline `ai/evals/` (`>= 12` scenarios) and `connectors/evals/` (`>= 30` pairs) pass pytest floors, and `docs/ai-model-ops.md` documents pinned air-gapped models, GPU/RAM sizing, and zero-unmeasured-claims policy (`AI-10..15`, `PLAT-19`, `CONN-16`).
  2. `gateway/internal/budget/cardinality.go` enforces bounded per-tenant series caps with zero `tenant_id` labels (`PLAT-14`, `[HUMAN REVIEW]`), Grafana compatibility tests pass (`PLAT-12`), and `alerts.py` supports flap/escalation metadata + `syslog` SSRF validation + 5 payload formatters (`PLAT-15`, `PLAT-16`, `[HUMAN REVIEW]`).
  3. `.gitleaks.toml`, `docs/security/threat-model.md`, `docs/security/pen-test-scope.md`, and `docs/README.md` pass TOML/grep/link checks (`SEC-18..23`, `PLAT-17`, `DOC-01..02`).
  4. `ci.yml` (`gitleaks`, evals, coverage), tagged `release.yml` (SBOM, `SHA256SUMS`, optional `cosign`, `[HUMAN REVIEW]`), and `scripts/verify-api-ui-load.sh` (`--mode dry-run`) validate cleanly (`PLAT-18`, `SEC-20`, `TEST-01..03`).
  5. `docs/validation/phase-19c-release-gate.md` audits shipped `LIC-01`/`SUP-01`/`ADM-01`/`PLAT-13` routes, and `real-server-validation-register.md` tracks `12a..12c` as `DEFERRED_TO_REAL_SERVER_VALIDATION` (`VER-01`).
**Plans:** 5 plans (3 waves) — all 5 executed (`19c-01..05`), `status: human_needed` (`19c-VERIFICATION.md`: `[HUMAN REVIEW]`, `PENDING_CI_RUN`, `DEFERRED_TO_REAL_SERVER_VALIDATION` rows `12a..12c`, and deferred `PLAT-14` wiring / `PLAT-15..16` follow-ups open)
- [x] `19c-01-PLAN.md` — Offline AI fault-injection/RCA/correlation/LLM evals, `zv_`/`hvs.` PII redaction, `docs/ai-model-ops.md` & entity-resolution eval (`AI-10..15`, `PLAT-19`, `CONN-16`) (Wave 1)
- [x] `19c-02-PLAN.md` — Bounded single-node cardinality guard primitive & Grafana form-urlencoded compat tests in `test_promql.py` (`PLAT-12`, `PLAT-14`, `[HUMAN REVIEW]`; `PLAT-15..16` deferred follow-up) (Wave 1)
- [x] `19c-03-PLAN.md` — `.gitleaks.toml`, STRIDE threat model, pen-test scope & canonical `docs/README.md` (`SEC-18..23`, `PLAT-17`, `DOC-01..02`) (Wave 1)
- [x] `19c-04-PLAN.md` — CI `gitleaks`/evals/Go coverage, tagged `release.yml` reusing `export-release.sh` (`[HUMAN REVIEW]`) & API/UI load script (`SEC-19..20`, `PLAT-18`, `TEST-01..03`) (Wave 2, depends on `19c-01..03`)
- [x] `19c-05-PLAN.md` — Release-gate audit of shipped/partial `LIC-01`/`SUP-01`/`ADM-01`/`PLAT-13` & register rows `12a..12c` (`VER-01`, `SEC-22`) (Wave 3, depends on `19c-01..04`)

### Phase 41: SaaS-Grade Completeness
**Goal:** Deliver SaaS-grade completeness across backend RLS/API (`41-01`), shell UX (`41-02`), cross-MFE governance (`41-03`), admin/stakeholder tooling (`41-04`), and gap closure (`41-05`) for requirements `U20-01` through `U20-10`.
**Depends on:** Phase 40
**Requirements:** U20-01, U20-02, U20-03, U20-04, U20-05, U20-06, U20-07, U20-08, U20-09, U20-10
**Plans:** 5 plans (completed; verified `passed`, `10/10` in `41-VERIFICATION.md`; `[HUMAN REVIEW]` on `00017_u20_saas_completeness.sql:40,46` deferred to real-server validation)
  - [x] `41-01-PLAN.md` — Postgres `00017_u20_saas_completeness.sql` RLS schema & `/api/v1/*` completeness endpoints (`U20-01..U20-10`)
  - [x] `41-02-PLAN.md` — Shell Notification Center, `UserPreferencesModal`, workspace switcher & `X-Tenant-ID` propagation (`U20-01`, `U20-02`, `U20-06`)
  - [x] `41-03-PLAN.md` — Cross-MFE `ActivityFeedPanel`, `TagEditorBar` & team-shared saved views (`U20-03`, `U20-04`, `U20-05`)
  - [x] `41-04-PLAN.md` — Admin Usage & Quotas, bulk config export/import, invite delivery polish & `/status` page (`U20-07..U20-10`)
  - [x] `41-05-PLAN.md` — Gap closure for `U20-02` (`SaasCompletenessShell.test.tsx`) & `U20-03`/`U9-10` (`ProblemDetailView.tsx`/`.test.tsx`)

### Phase 54: Phase 48 Handoff Baseline, Proto Envelope Completion, Durable Lite Spool & Vertical Slice Parity
**Goal:** Reconcile Phase 48 handoff and repository baseline (`docs/implementation/phase-49/`), sync `ingest.pb.go` with additive `Envelope` fields `5..9` and `16..17`, equip `LiteSink` with a durable local WAL/spool for Kafka-free persistence (while keeping unspooled Lite `POST /v1/flows` disabled per Q1 / `D-54-02`, superseding the Lite `FlowsWriter` clause of `P54-03`), add profile capability reporting to `/api/v1/workspace-status`, prove the representative native + external-connector vertical slice, and close out engineering stabilization (`ZV-FIX-01..07`) with `54-06` and `54-07`.
**Depends on:** Phase 53
**Requirements:** P54-01, P54-02, P54-03, P54-04, P54-05, P54-06
**Success Criteria** (what must be TRUE):
  1. `docs/implementation/phase-49/{phase-48-handoff.md,repository-baseline.md,contract-to-code-matrix.md,implementation-backlog.md}` reconcile `ADR-001..016`, `ad2a0f7` (historical Phase 54 start baseline; current closeout baseline `8e18c2c`), and all 34 work packages (`49-01..49-34`).
  2. `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` exposes fields `5..9` and `16..17`, `envelope_adapter.go` reads them without `// TODO(buf-gen)` stubs, and DLQ/dry-run replay is tested.
  3. `LiteSink` persists and replays telemetry across ClickHouse outages with Kafka absent, identical contract fixtures pass `LiteSink` and `KafkaSink` (`lite-profile-validation.md`), and unspooled Lite `POST /v1/flows` is disabled (`gateway/cmd/gateway/main.go:156`, `flows_ingest: false`) per Q1 / `D-54-02` superseding the Lite `FlowsWriter` clause of `P54-03`.
**Plans:** 7 plans (6 waves) — `54-01..54-07` executed on disk; `[ ]` retained pending commit approval & deferred `[HUMAN REVIEW]` / real-server gates (`54-VERIFICATION.md`: `status: human_needed`)
  - [ ] `54-01-PLAN.md` — Phase 48 handoff (`ADR-001`..`016`, `49-18` HA fencing gap), `ad2a0f7` baseline inventory, contract-to-code matrix & `49-01`..`49-34` backlog (Wave 1)
  - [ ] `54-02-PLAN.md` — Containerized `buf generate` for `ingest.pb.go` (`5..9`, `16..17`), `envelope_adapter.go` N-2 getters, bounded DLQ/quarantine & dry-run replay `[HUMAN REVIEW]` (Wave 1)
  - [ ] `54-03-PLAN.md` — `LiteSink` bounded WAL/spool (`spool.go`) + outage replay (Lite `FlowsWriter` mount later removed in `54-06` per Q1 / `D-54-02`; `NewLiteFlowsHandler` retained unmounted) (Wave 2)
  - [ ] `54-04-PLAN.md` — Validated `deployment_profile` (`lite`/`standard`/`distributed`), `/api/v1/workspace-status` capability reporting & `LiteSink` vs `KafkaSink` parity tests (Wave 3)
  - [ ] `54-05-PLAN.md` — `TopologyEdge` observed-vs-inferred + filters, `storage/writer` provenance wiring, extended `verify-vertical-slice.ps1` & `vertical-slice-report.md` (Wave 4)
  - [ ] `54-06-PLAN.md` — Stabilization closeout W2 & W1: frozen pre-closeout snapshot, `145`-file `README.md` audit, Q1 removal of unspooled Lite `POST /v1/flows` (`main.go:156`) + `mountFlowsHandler`, full post-fix verification battery (Wave 5)
  - [ ] `54-07-PLAN.md` — Stabilization closeout W3, W4 & W5: doc reconciliation, `7`-report verification freshness & `covered_digest` recomputation, `docs/validation/stabilization-closeout-report.md` & `5`-bucket commit split (Wave 6)

### Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA
**Goal:** Consolidate shared agentless runtime budgets and secret retrieval across `collectors/internal/*`, package the single-binary Go Site Collector with health/lifecycle/SBOM artifacts, extend `sitebuf` with per-tenant quotas and stdlib gzip WAN compression, add NetFlow raw-preservation/reconciliation and SNMP trap deduplication, and layer lease/fencing HA on top of `consistent.go`.
**Depends on:** Phase 54
**Requirements:** P55-01, P55-02, P55-03, P55-04, P55-05, P55-06
**Success Criteria** (what must be TRUE):
  1. Shared per-target concurrency, circuit breaking, and non-logging `secret_ref` retrieval govern all 6 agentless collectors without merging protocol adapters.
  2. Single-binary Go Site Collector exposes `/healthz` + `/readyz` and ships OS/arch matrix, service lifecycle scripts, checksums, and SBOM (`site-collector-design-and-operations.md`).
  3. `sitebuf` enforces per-tenant quotas, stdlib `compress/gzip` batching (zero new `collectors/go.mod` deps), backpressure, and explicit loss-audit metrics (`wan-buffering-and-recovery.md`).
  4. `flowagg` enforces raw-preservation/reconciliation and `snmptrap` deduplicates repeated deliveries while preserving clear/recovery transitions (`edge-aggregation-validation.md`).
**Plans:** 5 plans (3 waves)
  - [ ] `55-01-PLAN.md` — Shared `collectors/internal/runtime/` bounded runner, timeouts, circuit breaker, `TargetHealth`, `ratelimit.BackoffWithJitter`, and `vault.RedactSecretError` `[HUMAN REVIEW]` (Wave 1)
  - [ ] `55-02-PLAN.md` — `sitebuf` per-tenant/source quotas, stdlib `compress/gzip` + `gateway` gRPC gzip registration, backpressure, loss audit & `wan-buffering-and-recovery.md` (Wave 1)
  - [ ] `55-03-PLAN.md` — `netflow/flowagg.go` raw-flow policies & reconciliation, `snmptrap` dedup/occurrence aggregation with clear/recovery bypass & `edge-aggregation-validation.md` `[HUMAN REVIEW]` (Wave 2)
  - [ ] `55-04-PLAN.md` — `collectors/internal/shard/lease.go` (`LeaseStore`, monotonic epoch fencing, graceful rebalance, abrupt takeover, self-fencing) + `ADR-004` extension `[HUMAN REVIEW]` (Wave 2)
  - [ ] `55-05-PLAN.md` — `collectors/cmd/collectors/main.go` wiring (`--config`, `/healthz`, `/readyz`, gRPC gzip, `flowagg` Envelope fix), build/checksum & Windows service scripts, SBOM & `site-collector-design-and-operations.md` `[HUMAN REVIEW]` (Wave 3)

### Phase 56: ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations
**Goal:** Benchmark ClickHouse codecs/TTLs/rollups, implement SeaweedFS cold-archive restore/read workflows, enforce local-first query budgets and slow-query diagnostics, close Phase 48 trust-boundary security tests (`[HUMAN REVIEW]`), standardize `/healthz`/`/readyz` and diagnostics runbooks, and add startup version/schema compatibility + upgrade/rollback workflows.
**Depends on:** Phase 55
**Requirements:** P56-01, P56-02, P56-03, P56-04, P56-05, P56-06
**Success Criteria** (what must be TRUE):
  1. Repeatable ClickHouse codec/TTL benchmarks and SeaweedFS `zstd` JSONL archive restore (`RestoreFlows`) are verified (`storage-benchmark-report.md`).
  2. Routine API GET routes are proven local-first with zero synchronous vendor HTTP calls, bounded pagination/cardinality, and freshness metadata.
  3. `[HUMAN REVIEW]` Trust-boundary security tests pass for cross-tenant isolation, forged `source_instance_id`, replay/merge RBAC, `secret_ref` redaction, SSRF, and `cel-go` `10,000` cost cap (`security-review.md`).
**Plans:** 5 plans (3 waves)
  - [ ] `56-01-PLAN.md` — ClickHouse codec/insert/rollup benchmark harness (`tests/load/ch_benchmark.go`), SeaweedFS Apache-2.0 `ObjectReader` / `RestoreFlows` & `storage-benchmark-report.md` (Wave 1)
  - [ ] `56-02-PLAN.md` — Automated local-first read audit (`api/tests/test_local_first_reads.py`), slow-query diagnostics (`api/app/storage.py`) & bounded pagination/freshness on `hosts.py`, `metrics.py`, `topology.py` (Wave 1)
  - [ ] `56-03-PLAN.md` — Consolidated trust-boundary negative test suite (`api/tests/test_trust_boundaries.py`), Go SSRF & `cel-go` `10,000` cost-cap verification & `security-review.md` `[HUMAN REVIEW]` (Wave 2)
  - [ ] `56-04-PLAN.md` — Standardized `/healthz` vs `/readyz` on Gateway (`listeners.go`), queue/spool lag & drops in `GET /api/v1/workspace-status`, bounded redacted `POST /api/v1/admin/diagnostics/bundle` & 9 simulation-tested runbooks (Wave 2)
  - [ ] `56-05-PLAN.md` — Startup `goose_db_version`/contract compatibility checks across API (`schema_compat.py`, `main.py`), Gateway & Collectors + `upgrade-and-rollback-guide.md` (Wave 3)

### Phase 57: Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness
**Goal:** Build and execute the reproducible TCO benchmark harness (`TCO = licensing + hardware + storage + WAN + operations`), measure component resource budgets and WAN edge-reduction savings, publish an evidence-based 5-competitor TCO comparison, run the 17-scenario E2E failure matrix, complete independent non-author review, and compile the Phase 49 completion & release-readiness package.
**Depends on:** Phase 56
**Requirements:** P57-01, P57-02, P57-03, P57-04, P57-05, P57-06, P57-07
**Success Criteria** (what must be TRUE):
  1. Reproducible TCO harness and component resource budgets are measured across `lite` and `distributed` profiles (`tco-benchmark-methodology.md`).
  2. Edge reduction vs raw forwarding WAN savings are measured under identical datasets and constrained/lossy links, and 5-competitor TCO comparison separates facts from assumptions (`tco-results.md`).
  3. All 17 E2E conformance and failure scenarios are executed and separately labeled `SIMULATED` vs `REAL_SYSTEM_TESTED` (`end-to-end-test-report.md`).
**Plans:** 5 plans (4 waves)
  - [ ] `57-01-PLAN.md` — Extended `tests/load/main.go` (`-json-out`, `--profile`, `--cardinality`, `wire_bytes_sent`), `scripts/tco_calculator.py` + tests & `tco-benchmark-methodology.md` (Wave 1)
  - [ ] `57-02-PLAN.md` — `scripts/sample-resource-budgets.ps1`, `scripts/run-tco-benchmark.ps1`, 4-phase resource budget capture & `capacity-guidance.md` (Wave 2)
  - [ ] `57-03-PLAN.md` — `collectors/internal/netflow/wan_bench_test.go`, `collectors/cmd/wan-bench/main.go` & `wan-efficiency-proof.md` (Wave 2)
  - [ ] `57-04-PLAN.md` — 5-competitor sensitivity model in `scripts/tco_calculator.py` + tests & `tco-results.md` (Wave 3)
  - [ ] `57-05-PLAN.md` — `scripts/verify-phase57-matrix.ps1` (17-scenario E2E matrix), independent non-author review (`49-33`) & `[HUMAN REVIEW]` `phase-49-completion-report.md` + Phase 58 backlog (Wave 4)

### Phase 58: Hosted Deployment & Real-Server Pilot Readiness
**Goal:** Close Pre-Entry Gate 0 (`S1`, `S6`, `S8`, `.planning/STATE.md` sync, and unified `[HUMAN REVIEW]` register classification), finish the remaining Stage 1 surgical fixes (`gateway/cmd/pki`, `storage/cmd/migrate`, `deploy/agent/zenvora-agent.service`, `agent/crates/agent-core`), `scripts/bootstrap-hosted-lite.sh`, and Hosted Lite operational runbook on top of the remediated `B-1..B-5` foundation, then execute evidence-gated Stage 1 (`HOSTED_READY`) and outbound-first Stage 2 (`PILOT_VALIDATED`) validation on real Linux and pilot infrastructure without fabricating missing hardware or human sign-offs.
**Depends on:** Phase 57
**Requirements:** P58-G0, P58-S1, P58-S2
**Success Criteria** (what must be TRUE):
  1. Pre-Entry Gate 0 closes or records approved exceptions for Phase 57 Stage 1 (`S1`, `S6`, `S8`), reconciles `.planning/STATE.md`, and merges/classifies Phase 55's 6 `[HUMAN REVIEW]` items (`T-55-01..10`) plus `#2a`/`#2b` in `docs/validation/real-server-validation-register.md`.
  2. Remaining Stage 1 code fixes (`gateway/cmd/pki`, `storage/cmd/migrate`, `deploy/agent/zenvora-agent.service`, `agent/crates/agent-core/src/lib.rs`), `scripts/bootstrap-hosted-lite.sh`, and `docs/operations/hosted-lite-deployment-guide.md` pass all local unit/static/footprint checks.
  3. Live Linux VM validation (`HOSTED_READY`) and outbound-first pilot validation (`PILOT_VALIDATED` — real Linux host + real SNMP/Brocade target) are strictly separated, human-gated, and recorded in `docs/validation/phase-58-pilot-report.md` (or honestly reported `BLOCKED` / `DEFERRED_TO_REAL_SERVER_VALIDATION` when external infra/review is unavailable).
**Plans:** 5 plans (4 waves)
  - [ ] `58-01-PLAN.md` — Pre-Entry Gate 0 closeout: Phase 55 `[HUMAN REVIEW]` merge (`T-55-01..10`), `#2a`/`#2b` split, `STATE.md` sync, blocking `S6` `jsonschema` approval + `OQ-1..OQ-4`, and `S1`/`S6`/`S8` execution (Wave 1)
  - [ ] `58-02-PLAN.md` — `gateway/cmd/pki/main.go` hosted modes (`--mode`, `--ca-dir`, `--days`, SANs, `0600` keys) + `main_test.go`, `zenvora-agent.service`, `agent.env.example`, and `agent-core/src/lib.rs:92` default `:9443` (Wave 2)
  - [ ] `58-03-PLAN.md` — Fail-closed `migrate seed` + idempotent `bootstrap-hosted` (`token_prefix` `zv_<8-hex>`, `0600` `--token-out`, safe SQL quoting) + `bootstrap_test.go` + all 12 `migrate seed` callers (Wave 2)
  - [ ] `58-04-PLAN.md` — `scripts/bootstrap-hosted-lite.sh` (`--entrypoint /usr/local/bin/pki`, dynamic `GATEWAY_UID`/`GATEWAY_GID` `10001:101`, `0750` `${PKI_DIR}`, `--user 0:0` `bootstrap-hosted`, internal `/readyz`), `docs/operations/hosted-lite-deployment-guide.md`, and local Compose/Valkey/SSE checks (Wave 3)
  - [ ] `58-05-PLAN.md` — Human-gated Stage 1 live Linux VM (`HOSTED_READY`), Stage 2 outbound pilot (`2a` Linux host, `2b` SNMP/Brocade two-tier, `2c` UI/SSE/alert), and honest `docs/validation/phase-58-pilot-report.md` (Wave 4)

### Phase 59: Self-Service Agent Enrollment & Bootstrap
**Goal:** Make the UI "Add a server" one-line Linux install command work end-to-end over standard HTTPS while keeping the native agent gRPC listener (`:9443`) strictly mTLS (`ClientAuth: tls.RequireAndVerifyClientCert`). Adds fail-closed sub-CA CSR signing in `api/`, `GET /api/v1/agent-dist/*` artifact serving, `deploy/agent/install.sh` (`systemd` default + `--no-systemd`), and aligned UI onboarding wizards (`AddServerWizard.tsx`, `AgentOnboardingTab.tsx`).
**Depends on:** Phase 58 (`5697e75`)
**Requirements:** P59-CFG, P59-SIGN, P59-ENROLL, P59-CMD, P59-SEC, P59-SUBCA, P59-DIST, P59-INSTALL, P59-UI, P59-E2E
**Success Criteria** (what must be TRUE):
  1. `POST /api/v1/agents/enroll` validates CSR signature/key strength, rejects client-supplied SAN/CA extensions, atomically consumes single-use tokens via `consume_enrollment_token()`, and fails closed (`503`) if enrollment CA cert/key are unconfigured (`[HUMAN REVIEW]`).
  2. `GET /api/v1/agent-dist/*` serves only allowlisted artifacts (`install.sh`, `ca.crt`, `checksums.sha256`, `agent-core-linux-{amd64,arm64}`) with no path traversal, and `build_install_commands()` emits real SHA-256 CA pins (no placeholders).
  3. `deploy/agent/install.sh` generates ECDSA P-256 key/CSR locally via `openssl`, verifies CA pin & checksums, installs `systemd` unit (`0600` `/etc/zenvora/agent.env`), and both UI wizards consume the aligned API.
**Plans:** 4 plans (3 waves) — **Committed (`7d5971b`, `[HUMAN REVIEW]` deferred; no `SUMMARY.md` files on disk)**
  - [x] `59-01-PLAN.md` — Enrollment config & sub-CA CSR signing service (`api/app/services/agent_enrollment.py`) `[HUMAN REVIEW]` (Wave 1)
  - [x] `59-02-PLAN.md` — Extend enrollment endpoint, artifact serving & hardening (`api/app/routers/connections.py`) `[HUMAN REVIEW]` (Wave 2)
  - [x] `59-03-PLAN.md` — Enrollment sub-CA, Caddy dist serving, `stage-agent-dist.sh` & Linux `install.sh` `[HUMAN REVIEW]` (Wave 2)
  - [x] `59-04-PLAN.md` — Align `AddServerWizard.tsx` and `AgentOnboardingTab.tsx` UI flows & local E2E check (Wave 3)

### Phase 60: Dashboards v2 — Phase A (Bug Fixes, Batched Query, `@zenvora/metric-kit` & Demo Built-ins)
**Goal:** Make Zenvora dashboards usable, accurate, and visually rich for a live demo by fixing existing root-cause bugs first, adding a bounded batched query endpoint (`POST /api/v1/dashboards/query`), extracting shared pickers/catalog into `@zenvora/metric-kit` with a cross-MFE boundary check, adding multi-series `by (host_id)` charts, Top N horizontal bars, a 4-query editor, and 3 built-in templates (`fleet_overview`, `server_detail`, `problems_alerts`) — with no Postgres migration (`00029_*`) and no `.znv` format infrastructure. (Note: Phase 59 exists separately on disk under `.planning/phases/59-agent-enrollment-bootstrap/`.)
**Depends on:** Baseline `03ce3b3` (`[HUMAN REVIEW]` deferred on `4bcdecc` kiosk token fix and `c9c7ac7` batched query tenant cache keys)
**Requirements:** P60-FIX-TPL, P60-FIX-SHARE, P60-FIX-KIOSK, P60-FIX-CAT, P60-CONTRACT, P60-UX-CLEAN, P60-METRIC-KIT, P60-LINT-BOUNDARY, P60-BATCH-QUERY, P60-RATE-CAP, P60-LIMITS, P60-MULTISERIES, P60-TOPN, P60-EDITOR, P60-BUILTINS, P60-BENCH
**Success Criteria** (what must be TRUE):
  1. Built-in templates emit camelCase schema keys and verified catalog metric IDs, silent CPU fallback is replaced with `"Configuration error"`, Share modal sends required `name`, kiosk tokens align on `token_meta` without URL token embedding (`[HUMAN REVIEW]`), and contract/catalog drift tests fail CI on mismatch.
  2. `POST /api/v1/dashboards/query` enforces `24` widgets / `4` queries / `20` series / `6h` `rate()` (`422`) limits, deduplicates identical queries, caches per tenant (`[HUMAN REVIEW]`), caps per-tenant concurrency (`503`), and pairs with visible-only loading and `AbortController`.
  3. `@zenvora/metric-kit` holds the shared catalog and pickers with zero cross-MFE imports (`ui/scripts/check-mfe-boundaries.mjs`), and `mfe-dashboards` renders multi-series charts, Top N horizontal bars, outside-canvas HTML table legend, time-series crosshair sync, 4-query editor, and 3 built-ins.
**Plans:** 5 plans (4 waves) — **Executed (`03ce3b3..e65f286`)**
  - [x] `60-01-PLAN.md` — 4 standalone pre-feature bug-fix commits (`9586457`, `685d688`, `4bcdecc` `[HUMAN REVIEW]`, `9e94c4c`) (Wave 1)
  - [x] `60-02-PLAN.md` — OpenAPI/contract guardrail tests, `DB-F2`/`DB-F8` fixes, view/edit separation & `"⋯"` menu (`9d935b7`) (Wave 2)
  - [x] `60-04-PLAN.md` — `api/app/dashboard_query.py`, `POST /api/v1/dashboards/query` `[HUMAN REVIEW]`, visible-only loading & `AbortController` (`c9c7ac7`) (Wave 2)
  - [x] `60-03-PLAN.md` — Extract `@zenvora/metric-kit` and add dependency-free `ui/scripts/check-mfe-boundaries.mjs` (`32cc554`) (Wave 3)
  - [x] `60-05-PLAN.md` — Additive widget JSON, multi-series ECharts, Top N bars, 4-query editor, 3 built-ins & synthetic p95 benchmark (`0cedc7b`, U13 alignment `e65f286`) (Wave 4)

### Phase 61: Dashboards v2 — Phase B (`.znv` Portability, Migration `00029`, Formulas, Rich Widgets & Full Built-ins)
**Goal:** Complete Dashboards v2 per [60-dahboard-modifications.md](../docs/designs/60-dahboard-modifications.md) and [61-CONTEXT.md](phases/61-dashboards-v2-phase-b/61-CONTEXT.md): full `.znv` v1 JSON envelope + Draft 2020-12 schema + export/import preview + `scripts/znv` CLI, reversible Postgres migration `00029` (`schema_version`, `template_id`, `template_version`), bounded formula engine, dual y-axis, compare-to-previous-period, min/max bands, annotations, 6 new widget types (Gauge/Bar gauge, Alerts list, Logs panel, SLO/service health, Fleet Heatmap, Status Grid), and all 5 remaining built-in dashboards (with Telegraf hidden until Influx ingest exists).
**Depends on:** Phase 60 (`de4e111`)
**Requirements:** DB1-01, DB1-03, DB1-05, DB2-01, DB2-03, DB2-04, DB2-05, DB2-06, DB2-07, DB4-01..DB4-06, DB5-01..DB5-05
**Status:** Committed & pushed (`159786f`, `5c9e1a2`, `aae43f4`; `6/6` plans in `4` waves + `61-REVIEW.md` `31/31` Critical+Warning fixes, `12` Info deferred; `6/6` `.znv` OK, `136/136` pytest, `46/46` Vitest, `0` MFE violations, `tsc` + `i18n` exit `0`; live stack UAT pending; `HR-D1..HR-D9` `[HUMAN REVIEW]` **NOT REVIEWED**)
**Plans:** 6 plans (4 waves) — **Committed & pushed (`159786f`, `5c9e1a2`, `aae43f4`)**
  - [x] `61-01-PLAN.md` — Migration `00029`, `.znv` v1 Draft 2020-12 schema, strict validator, hostile fixtures & `scripts/znv` CLI `[HUMAN REVIEW]` (Wave 1)
  - [x] `61-02-PLAN.md` — Bounded formula engine & `dashboard_query.py` extensions (compare `1h`/`1d`/`7d`, min/max bands) `[HUMAN REVIEW]` (Wave 1)
  - [x] `61-03-PLAN.md` — `TemplateSource` loader, v1→v2 read upgrader & `.znv` export/import/instantiate API `[HUMAN REVIEW]` (Wave 2)
  - [x] `61-04-PLAN.md` — Dual y-axis, compare overlay, bands, annotations & 6 new widgets (Gauge/Bar gauge, Alerts, Logs, SLO, Heatmap, Status Grid) `[HUMAN REVIEW]` (Wave 2)
  - [x] `61-05-PLAN.md` — `.znv` Export/Import UI, formula editor & 5 remaining built-in `.znv` dashboards (hidden Telegraf) `[HUMAN REVIEW]` (Wave 3)
  - [x] `61-06-PLAN.md` — CI `.znv` gate, full verification battery & `61-VERIFICATION.md` / `61-UAT.md` (Wave 4)

### Phase 62: Dashboards v2 — Drift Closure & Live Wiring Fixes
**Goal:** Close the 7 concrete live wiring drifts found by `/egm-drift-report` ([2026-12-30_DRIFT_REPORT.md](../docs/designs/2026-12-30_DRIFT_REPORT.md)): preserve non-`host`/`group` `.znv` variables, align `template_key` max length (`64→128`), preserve `visibility`/`team_id` on `conflict_mode="replace"`, promote widget-level `formula` into `queries[]`, fix `schema_compat.py` docstring, wire `toApiWidgetQueryOptions()` + `gauge`/`bar_gauge`/`heatmap` into `batchWidgets`, and reconcile `seriesOverrides` fields.
**Depends on:** Phase 61 (`159786f`, `5c9e1a2`)
**Requirements:** DRIFT-BE-01..DRIFT-BE-05, DRIFT-FE-01..DRIFT-FE-04, DRIFT-VERIFY-01
**Status:** Committed & pushed (`159786f`, `5c9e1a2`, `aae43f4`; `3/3` plans in `2` waves; `7/7` wiring drifts + `31/31` `61-REVIEW.md` Critical+Warning findings closed; `HR-D1..HR-D9` `[HUMAN REVIEW]` remain **NOT REVIEWED**)
**Plans:** 3 plans (2 waves) — **Committed & pushed (`159786f`, `5c9e1a2`, `aae43f4`)**
  - [x] `62-01-PLAN.md` — Backend drift closure (`_normalize_variables`, `template_key`, `replace`, widget `formula` promotion, docstring) (Wave 1)
  - [x] `62-02-PLAN.md` — Frontend batch-query & `seriesOverrides` drift closure (Wave 1)
  - [x] `62-03-PLAN.md` — Verification battery & drift report closure (Wave 2)
