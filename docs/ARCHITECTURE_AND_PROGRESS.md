# Zenvora — Architecture & Progress Summary

> **Snapshot date:** 2026-12-13  
> **Baseline commit:** `22b918f` (`docs(41): add 41-VERIFICATION.md (gaps_found, 9/10 U20 verified)`)  
> **Working tree:** Active local edits on top of `22b918f` (`api/app/routers/saas_completeness.py`, `ui/packages/design-system/src/primitives/TechnicalDetails.tsx`, `ui/packages/mfe-service-health/src/tabs/*`, `ui/packages/mfe-topology/src/TopologyGraph.tsx`, `ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx`, plus untracked `docs/onboarding.md`, `scripts/start-all.ps1`, `scripts/export-release.ps1`, `ui/packages/mfe-service-health/src/demoData.ts`).

---

## 1. Executive Summary

Zenvora is a lightweight, hybrid, self-hosted enterprise observability and correlation platform designed to sit on top of existing tools (Dynatrace, ManageEngine, ServiceNow CMDB) with AI that stays inside the customer network (`AGENTS.md:3`).

- **Rust host agent (`agent/`):** 5 crates (`agent-core`, `agent-metrics`, `agent-buffer`, `agent-logs`, `agent-transport`), `#![forbid(unsafe_code)]`, release profile `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true` (`agent/Cargo.toml:11-16`). Documented footprint: `2.75 MiB` release binary / `7.36 MiB` idle RSS (`AGENTS.md:13`).
- **Go ingestion gateway, universal mapper & agentless collectors (`gateway/`, `mapper/`, `collectors/`):** mTLS SPIFFE SAN gRPC (`:9443`), OTLP gRPC (`:4317`), combined OTLP HTTP + Prometheus remote-write + Universal JSON push + Live SSE (`:4318`) (`gateway/cmd/gateway/main.go:38-157`), plus 6 agentless collector modules (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`) with Vault secret lookup and FNV-1a sharding.
- **Storage & streaming (`storage/`, `deploy/compose/compose.yml`):** Apache Kafka `4.3.2` KRaft (`standard` profile), ClickHouse `26.8.55-alpine`, PostgreSQL `19` + `pgvector 0.8.7` (`00001`–`00017` migrations with `FORCE ROW LEVEL SECURITY`), Valkey `9.2.1`, and SeaweedFS `4.56` S3-compatible object store.
- **Control plane, connectors & AI (`api/`, `connectors/`, `ai/`):** FastAPI control plane with **17 routers** (`api/app/main.py:53-69`), canonical/CMDB/monitoring connectors (`canonical`, `servicenow`, `dynatrace`, `manageengine`, `resolution`), deterministic-first correlation/RCA (`ai/correlation`, `ai/rca`), and PII-masked LLM explainer (`ai/llm`).
- **Frontend (`ui/`):** React `19.3.1` + TypeScript + Vite `8.4.1` + StyleX + Redux Toolkit + ECharts `6.1.0` + Cytoscape `3.35.0` + Babylon.js `9.38.1` (`ui/package.json:15-31`) organized into **13 npm workspaces** (`design-system`, `shell`, and 11 MFEs).

> **Note on `AGENTS.md` drift:** `AGENTS.md:6-9` still reflects an earlier snapshot (`main` at `85e4df2`, Phase 16 in progress, migrations `00001..00006`, 9 UI workspaces). The repository on disk is at `22b918f` with migrations `00001..00017`, 13 UI workspaces, and Phases 21–40 completed + Phase 41 verified at 9/10 (`gaps_found`).

---

## 2. Detailed System Architecture

### 2.1 End-to-End Platform Diagram

```mermaid
flowchart TB
    %% ========== DATA SOURCES ==========
    subgraph SOURCES["Data Sources & Endpoints"]
        HOST["Linux / Windows Hosts<br/>Rust Agent (5 crates)<br/>2.75 MiB release / 7.36 MiB RSS<br/>opt-in local-json loopback"]
        OTEL["OTel / Prometheus Sources<br/>OTLP gRPC / HTTP<br/>Prom Remote Write (Snappy)"]
        JSON["Custom JSON / Webhook Push<br/>POST /api/v1/ingest/json"]
        INFRA["Agentless Targets<br/>SNMP · WinRM · SSH · K8s<br/>Cloud · REST / Redfish"]
        ITSM["Enterprise Tools (Read-Only)<br/>ServiceNow CMDB<br/>Dynatrace · ManageEngine"]
    end

    %% ========== INGESTION LAYER ==========
    subgraph INGEST["Ingestion, Mapping & Collection (Go 1.26)"]
        GW9443["Gateway mTLS gRPC :9443<br/>IngestService · ConfigService<br/>SPIFFE SAN Client Auth"]
        GW4317["Gateway OTLP gRPC :4317<br/>MetricsService · LogsService<br/>DualAuthenticator (mTLS/Bearer)"]
        GW4318["Gateway HTTP :4318<br/>OTLP HTTP · /api/v1/write<br/>/api/v1/ingest/json<br/>/v1/live/stream (SSE) · /healthz"]
        MAPPER["Shared mapper/<br/>tidwall/gjson + sandboxed cel-go<br/>CostLimit(10k) · 16 labels/128B"]
        TAP["live.TapSink + live.Hub<br/>Real-time SSE Fan-out"]
        COLL["collectors/<br/>snmp · winrm · ssh · k8s<br/>cloud · restapi<br/>FNV-1a shard · ratelimit · vault"]
    end

    %% ========== STREAMING & STORAGE ==========
    subgraph STORAGE["Streaming & Multi-Tenant Storage"]
        KAFKA["Apache Kafka 4.3.2 (KRaft)<br/>:9092 (standard profile)<br/>metrics.v1 · logs.v1 · events.v1"]
        WRITER["storage/cmd/writer<br/>franz-go Consumer Group<br/>BatchWriter (max 50 / 1s)"]
        CH["ClickHouse 26.8.55<br/>:8123 HTTP / :9000 Native<br/>Gorilla+ZSTD · Delta+ZSTD<br/>metrics · logs · events · rollups"]
        PG["PostgreSQL 19 + pgvector 0.8.7<br/>:5432 · Migrations 00001..00017<br/>FORCE ROW LEVEL SECURITY"]
        VALKEY["Valkey 9.2.1<br/>:6379 · Cache / State"]
        SEAWEED["SeaweedFS 4.56 (S3)<br/>:8333 · Object Storage"]
    end

    %% ========== CONTROL PLANE & AI ==========
    subgraph CONTROL["Control Plane, Connectors & AI (Python 3.11)"]
        CONN["connectors/<br/>canonical · servicenow<br/>dynatrace · manageengine<br/>resolution (weighted entity merge)"]
        API["FastAPI Control Plane (api/)<br/>17 Routers · PromQL Compiler<br/>OIDC / SAML / LDAP · RBAC · Audit<br/>/healthz · /readyz · /metrics"]
        AI["ai/ Intelligence Layer<br/>correlation (5m + 2-hop BFS)<br/>rca (upstream BFS + z-score/EWMA)<br/>llm (PII-masked RAG + Template)"]
        LLM["Air-Gapped LLM Backends<br/>vLLM · Ollama · Deterministic Fallback"]
    end

    %% ========== FRONTEND ==========
    subgraph UI["Enterprise Console (React 19 + Vite 8 + StyleX, 13 Workspaces)"]
        SHELL["shell/ + design-system/<br/>AppRouter · Auth · i18n (en/es)<br/>CommandPalette · Demo Mode<br/>Notifications · Workspace Switcher"]
        MFE1["Core Observability MFEs<br/>mfe-overview · mfe-hosts<br/>mfe-metrics · mfe-logs"]
        MFE2["Ops & Correlation MFEs<br/>mfe-alerts · mfe-incidents<br/>mfe-topology (Cytoscape/Babylon)"]
        MFE3["Platform & Governance MFEs<br/>mfe-connections · mfe-dashboards<br/>mfe-service-health · mfe-admin"]
    end

    %% ========== FLOWS ==========
    HOST -->|"mTLS + Protobuf (proto/zenvora/ingest/v1)"| GW9443
    OTEL -->|"OTLP gRPC"| GW4317
    OTEL -->|"OTLP HTTP / Prom Snappy"| GW4318
    JSON -->|"JSON Push + Bearer/mTLS"| GW4318
    INFRA --> COLL
    COLL -->|"Mapped Telemetry"| GW4318
    COLL -.->|"Secret Lookup"| PG

    GW4318 --> MAPPER
    GW9443 --> TAP
    GW4317 --> TAP
    GW4318 --> TAP

    TAP -->|"Produce (franz-go)"| KAFKA
    TAP -.->|"Lite / Direct Sink"| CH
    TAP -.->|"SSE Relay"| API
    GW4317 -.->|"resolve_api_token()"| PG
    GW4318 -.->|"Profile Resolver"| PG

    KAFKA --> WRITER
    WRITER -->|"Batch Insert"| CH

    ITSM --> CONN
    CONN -->|"Upsert CIs / Watermarks (RLS)"| PG

    API -->|"Query / PromQL / SSE Backfill"| CH
    API -->|"RLS-Scoped CRUD / Auth / Prefs"| PG
    API -->|"Cache"| VALKEY
    API -->|"Exports / Bundles"| SEAWEED
    API --> AI
    AI -->|"Metrics z-score / Events"| CH
    AI -->|"Topology / Incidents / pgvector"| PG
    AI --> LLM

    SHELL --> MFE1
    SHELL --> MFE2
    SHELL --> MFE3
    SHELL -->|"REST + SSE + X-Tenant-ID"| API
    SHELL -->|"SSE Kiosk / Live Stream"| API
```

### 2.2 Multi-Tenant Security & Isolation Flow

```mermaid
flowchart LR
    A["Agent (mTLS cert)"] -->|"SPIFFE SAN:<br/>spiffe://zenvora/tenant/<uuid>/host/<id>"| D["Gateway DualAuthenticator"]
    B["External Client / UI"] -->|"SHA-256 Bearer Token"| D
    D -->|"SECURITY DEFINER<br/>resolve_api_token()"| PG[("Postgres 19<br/>zenvora_app (NOBYPASSRLS)")]
    API["FastAPI Request"] -->|"X-Tenant-ID / JWT / X-Kiosk-Token"| RLS["set_config('app.tenant_id', ..., true)"]
    RLS --> PG
    API -->|"Mandatory tenant_id binding"| CH[("ClickHouse<br/>metrics / logs / events")]
```

---

## 3. Codebase Inventory (Measured on Disk)

Measurements exclude `node_modules`, `target`, `.venv`, `.pytest_cache`, `.ruff_cache`, `__pycache__`, `.vite`, `.vitest-cache`, `dist/`, and `test-results/`.

| Subsystem | Files | Source LOC | Primary Tech & Key Modules |
|---|---:|---:|---|
| `agent/` | 24 | 6,574 | Rust (`agent-core`, `agent-metrics`, `agent-buffer`, `agent-logs`, `agent-transport`) |
| `gateway/` | 23 | 3,723 | Go (`auth`, `config`, `ingest`, `jsoningest`, `live`, `otlp`, `promwrite`, `sink`; bins: `gateway`, `pki`) |
| `mapper/` | 6 | 923 | Go (`engine.go`, `flatten.go`, `profile.go`, `engine_test.go`) |
| `collectors/` | 25 | 3,196 | Go (`cloud`, `k8s`, `ratelimit`, `restapi`, `shard`, `snmp`, `ssh`, `vault`, `winrm`; bin: `collectors`) |
| `storage/` | 30 | 3,707 | Go + SQL (`postgres/migrations/00001..00017`, `clickhouse/`, `writer/`; bins: `migrate`, `writer`) |
| `api/` *(excl. `.venv`)* | 55 | 31,811 | Python FastAPI (17 routers, PromQL compiler, auth/RBAC, reports, health probes, tests) |
| `connectors/` | 28 | 4,258 | Python (`canonical`, `servicenow`, `dynatrace`, `manageengine`, `resolution`, `tests`) |
| `ai/` | 14 | 2,099 | Python (`correlation`, `rca`, `llm`, `tests`) |
| `ui/` | 264 | 86,272 | React 19 + TS + Vite 8 + StyleX (13 npm workspace packages, Vitest + Playwright E2E) |
| `deploy/` | 32 | 2,089 | Podman Compose (`compose.yml`), Helm v2 (`standard`/`lite`/`openshift`), air-gap bundle + SBOM |
| `proto/` | 14 | 1,677 | Protobuf (`events.proto`, `ingest.proto`, `logs.proto`, `metrics.proto` + generated code) |
| `scripts/` | 20 | 3,280 | PowerShell & Bash verification/startup/footprint/release scripts |
| `tests/` | 29 | 3,036 | Cross-component `api/`, `isolation/`, and `load/` tests |
| `docs/` | 7 | 304 | Markdown docs (`api-testing.md`, `onboarding.md`, `pitch.md`, `promql-support.md`, `trademark-check.md`, `usability-test-script.md`) + `.docx` manual |
| **Total** | **571** | **152,949** | *(Recomputed cleanly with `api/.venv` excluded)* |

---

## 4. Subsystem Details

### 4.1 Protobuf Contracts (`proto/`)
- `proto/zenvora/ingest/v1/ingest.proto`
- `proto/zenvora/ingest/v1/metrics.proto`
- `proto/zenvora/ingest/v1/logs.proto`
- `proto/zenvora/ingest/v1/events.proto`

### 4.2 FastAPI Control Plane Routers (`api/app/main.py:53-69`)
1. `metrics.py` — ClickHouse metrics query & live SSE streaming
2. `promql.py` — Pure-Python PromQL lexer/parser/compiler targeting `metrics_samples`/`1m`/`5m`/`1h`
3. `logs.py` — Log search, SSE live tail, severity histogram, export, PII masking/audited reveal
4. `hosts.py` — Host inventory, metadata/tags, maintenance windows, agent update
5. `alerts.py` — Alert rules, templates, 7-day backtest, channels, firing alerts, silences
6. `incidents.py` — Problems list/detail, comments, status history, ticketing/simulation
7. `topology.py` — Service map graph, blast radius, CMDB accuracy diff
8. `rca.py` — Deterministic BFS + z-score/EWMA RCA & AI explainer endpoints
9. `resolution.py` — Weighted entity resolution merge/split/undo
10. `enterprise.py` — OIDC/SAML/LDAP SSO, RBAC, audit logs
11. `telemetry_profiles.py` — `/api/v1/telemetry/*` CRUD, dry-run sandbox, 5 starter presets
12. `connections.py` — Guided integrations, credentials (`secret_ref`), sync/health
13. `overview.py` — Truthful Home overview KPIs & freshness
14. `admin.py` — Users/teams, workspaces/quotas, privacy, license, diagnostics bundle
15. `dashboards.py` — Dashboards, saved views, scheduled PDF-1.4/CSV reports, kiosk tokens
16. `service_health.py` — Services, SLOs, error budgets, capacity forecasts, change events
17. `saas_completeness.py` — Notifications, user preferences, activity feed, tags, team views, workspaces, `/status-page`, bulk config import/export, usage meters

Built-in operational endpoints (`api/app/main.py:102-158`): `/healthz`, `/readyz`, `/metrics` (Prometheus text format), plus `X-Request-ID` middleware and secret-scrubbing validation error handler.

### 4.3 PostgreSQL Migrations (`storage/postgres/migrations/`)
17 sequential SQL migrations with tenant isolation (`FORCE ROW LEVEL SECURITY`):
- `00001_init_core.sql` — Core tables & roles
- `00002_auth_token_lookup.sql` — `resolve_api_token(TEXT)` `SECURITY DEFINER`
- `00003_alerting_extensions.sql` — Alerting & webhook targets
- `00004_topology_correlation.sql` — `incident_alerts`, `connector_watermarks`
- `00005_rca_resolution_enterprise.sql` — `rca_results`, entity resolution, `sso_providers`, immutable audit trigger
- `00006_universal_telemetry.sql` — Universal telemetry mapping profiles
- `00007_saas_connections.sql` — Connections & discovery
- `00008_api_token_lifecycle.sql` — API token lifecycle
- `00009_user_invites.sql` — User invites
- `00010_host_maintenance_and_metadata.sql` — Maintenance windows & host metadata
- `00011_alert_rules_u8.sql` — U8 alert rules/channels/silences
- `00012_problems_u9.sql` — U9 problems/comments/history
- `00013_u11_integrations_ux.sql` — U11 integrations UX
- `00014_u12_admin_governance.sql` — U12 admin governance
- `00015_u13_dashboards_reports.sql` — U13 dashboards, saved views, reports, kiosk tokens
- `00016_u14_service_health_slos.sql` — U14 `service_definitions`, `service_slos`, `change_events`
- `00017_u20_saas_completeness.sql` — U20 `user_notifications`, user preferences, team-shared views, tags/owner_team

### 4.4 Frontend Workspaces (`ui/packages/`)
13 npm workspace packages:
- **Core:** `design-system`, `shell`
- **Observability:** `mfe-overview`, `mfe-hosts`, `mfe-metrics`, `mfe-logs`
- **Correlation & Ops:** `mfe-alerts`, `mfe-incidents`, `mfe-topology`
- **Platform & Governance:** `mfe-connections`, `mfe-dashboards`, `mfe-service-health`, `mfe-admin`

Key UI libraries (`ui/package.json:15-31`): React `19.3.1`, Redux Toolkit `2.16.0`, TanStack Query `5.108.5`, TanStack Table `8.21.3`, TanStack Virtual `3.14.32`, StyleX `0.19.2`, ECharts `6.1.0`, Cytoscape `3.35.0`, Babylon.js `9.38.1`, `@microsoft/fetch-event-source 2.0.1`.

### 4.5 Deployment & Air-Gap (`deploy/`)
- **Local dev (`deploy/compose/compose.yml`):** Kafka `4.3.2` (`standard` profile, `:9092`), ClickHouse `26.8.55-alpine` (`:8123`, `:9000`), Postgres `19` + `pgvector 0.8.7` (`:5432`), Valkey `9.2.1` (`:6379`), SeaweedFS `4.56` (`:8333`).
- **Kubernetes / OpenShift (`deploy/helm/zenvora/Chart.yaml`):** Helm v2 chart (`0.1.0`) with `values.yaml` (standard/Strimzi KRaft), `values-lite.yaml` (no Kafka), `values-openshift.yaml` (`restricted-v2`).
- **Air-Gap (`deploy/airgap/`):** `build-bundle.ps1` / `build-bundle.sh`, `generate-sbom.py`, `install-airgap.sh`, `manifest.yaml`, `gguf-models.yaml`, `backup-restore.md`.

---

## 5. What We Have Done Till Now (Milestones & Phases)

Source of truth: `.planning/ROADMAP.md`, `.planning/MILESTONES.md`, and `.planning/phases/41-saas-grade-completeness/41-VERIFICATION.md`.

### ✅ Completed Milestones
| Milestone | Phases | Summary |
|---|---|---|
| **v1.0 MVP** *(shipped 2026-12-06)* | Phases 1–6 (27 plans) | Contracts & Compose stack, vertical slice & Rust footprint gate, host/agentless collectors & alerting, unified topology + ServiceNow CMDB + alert correlation, self-hosted AI RCA/LLM + Dynatrace/ManageEngine + OIDC/SAML/RBAC, multi-output agent + PromQL + Helm + air-gap bundle. |
| **v2.1 Agent Power & Optimization** *(shipped 2026-12-06)* | Phases 1–4 | Competitor PE audit, 10s/60s cadence split, O(N) top-N process scan, RSS/CPU guardrails, expanded Win/Linux metrics, feature-flagged `clickhouse-http`/`postgres` sinks, end-to-end `live.Hub` SSE push (`agent` → `gateway` → `api` → `ui`). |
| **v2.2 Universal Telemetry Ingestion & Custom JSON** *(shipped 2026-12-06)* | Phases 12–15 | Postgres `00006` + `/api/v1/telemetry/*` + 5 vendor presets, shared Go `mapper/` (`gjson` + sandboxed `cel-go`) + `/api/v1/ingest/json`, `restapi`/Redfish collector with SSRF DNS pinning & Vault auth runner, Rust opt-in `local-json` loopback puller. |
| **v2.0 Enterprise SaaS UI (partial)** | Phases 7, 8, 9 | Charcoal SaaS design system & auth (Phase 7), backend connections/overview API `00007` (Phase 8), Babylon.js 3D fleet/topology twins & Command Center (Phase 9). Phases 10–11 superseded/paused in favor of v2.5. |

### ✅ v2.5 UI/UX Overhaul — Phases 21–40 Completed
| Phase | Code | Focus |
|---|---|---|
| 21 | `U0` | Truth & Trust (fix 404s, remove hardcoded KPIs, unify counts, `ErrorPanel`, Playwright truth test) |
| 22 | `U1` | Product Story, Navigation & Language (task-oriented IA, `en.json` i18n, role-based nav, Scope page) |
| 23 | `U2` | First-Run Experience & Onboarding (setup checklist, add-server wizard, guided tour, empty states) |
| 24 | `U3` | Login & Access (login redesign, SSO discovery, invite flow, profile menu; LDAP `[HUMAN REVIEW]` pending) |
| 25 | `U4` | Home (truthful health strip, needs attention, recent changes, freshness, TV wallboard) |
| 26 | `U5` | Servers & Devices (inventory, detail view, tags, maintenance windows; agent update `[HUMAN REVIEW]` pending) |
| 27 | `U6` | Metrics (friendly picker, multi-target, compare, ECharts thresholds/zoom, PromQL Studio, Table view) |
| 28 | `U7` | Logs (SSE live tail, filters/saved searches, severity histogram, PII masking/audited reveal) |
| 29 | `U8` | Alert Rules (6 templates, 7-day backtest, guided builder, channels, firing alerts, silences) |
| 30 | `U9` | Problems (DataTable list, MTTR/noise-reduction proof, `/problems/:id`, RCA + explainer, feedback, simulation) |
| 31 | `U10` | Service Map (readable 2D Cytoscape graph, blast radius, problem overlay, CMDB diff, lazy 3D fallback) |
| 32 | `U11` | Add Data / Integrations (8-tab hub, 5-step wizard, `secret_ref`, custom JSON Sample Field Picker, fleet rollout) |
| 33 | `U12` | Admin (users/teams, role matrix, SSO/SAML/LDAP, tokens, workspaces/quotas, privacy, audit, license, diagnostics) |
| 34 | `U13` | Dashboards & Reports (`mfe-dashboards`, 6 widgets, saved views, offline PDF-1.4/CSV reports, kiosk tokens) |
| 35 | `U14` | Service Health, SLOs & Capacity (`00016`, deterministic SLI/burn-rate/OLS capacity math, 5-tab MFE at `/slos`) |
| 36 | `U15` | Help, Guidance & Support (10-topic offline Help Center, changelog, support bundle, `/status`, `CommandPalette`, `?` shortcuts) |
| 37 | `U16` | Design System & Visual Polish (WCAG AA tokens, 8 missing primitives, color-blind-safe `chartTheme.ts`, density toggle) |
| 38 | `U17` | Accessibility, i18n & Responsive (`es.json` 100% parity / 705 keys, RTL, mobile on-call, high-contrast themes, axe CI gate) |
| 39 | `U18` | Quality, Testing & Measurement (33/33 Vitest / 244 tests at closeout, journeys/visual/error/perf/airgap E2E, `#/stories` gallery) |
| 40 | `U19` | Pitch Kit & Demo Mode (opt-in Demo Mode, 6-stage `"Checkout is slow"` scenario, `PresenterOverlay`, `/how-it-works`, `RoiValuePanel`, `docs/pitch.md`) |

### 🚧 Current / In-Progress Work
- **Phase 41 (`U20` SaaS-Grade Completeness):** Implemented across backend (`00017`, `saas_completeness.py`), shell UX (Notification Center, User Preferences Modal, Workspace Switcher), cross-MFE governance (`ActivityFeedPanel`, `TagEditorBar`, team-shared saved views), and admin tooling (usage meters, bulk config export/import, invite polish, `/status` page).
  - Latest recorded verification (`41-VERIFICATION.md`, commit `22b918f`): **`9/10` requirements verified (`gaps_found`)**.
  - Backend U20 pytest: `6 passed, 2 warnings in 3.04s`.
  - UI lint (`tsc --noEmit` + `lint-i18n-content.mjs`): passed.
  - UI build (`tsc -b && vite build`): built `1418` modules in `11.70s`.
  - UI Vitest (`npm --prefix ui test -- --run --maxWorkers=4`): `2 failed | 35 passed (37)` files, `2 failed | 256 passed (258)` tests:
    1. `packages/shell/src/layout/SaasCompletenessShell.test.tsx` (`U20-02`) — `defaultLandingPage` remained `"/home"` instead of `"/problems"` at line 104.
    2. `packages/mfe-incidents/src/ProblemDetailView.test.tsx` — jsdom `Not implemented: navigation (except hash changes)` and `act(...)` warnings from `ActivityFeedPanel`.

### ⏸️ Planned / Not Yet Completed
- **v2.3 Validation, Hardening & Gap Closure (Phases 16–19a/b/c):** Linux CI parity, human security reviews (`HK-01`, LDAP, agent update), Linux distro/ARM64/musl agent packaging (`.deb`/`.rpm`/MSI), real external sandboxes (ServiceNow/Dynatrace/ManageEngine/Redfish), multi-node Kubernetes/OpenShift Helm & `< 30 min` air-gap install timing, `500k metrics/sec` 1h + 24h soak, HA/DR chaos drills, external pen test.
- **v2.4 Enterprise Differentiators (Phase 20):** Change correlation expansion, approval-gated ITSM write-back, additional differentiators (gated on v2.3).
