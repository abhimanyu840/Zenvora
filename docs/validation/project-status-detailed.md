# Zenvora — Detailed Project Status: Done, Left, and Unclosed

**Generated:** 2026-12-22  
**Branch / HEAD:** `main` @ `8e18c2c` (`8e18c2c97f077fbd9e2dc863d2d236a313df25ae` — *fix(ci): fix main.rs clippy, alpine musl ldd check, get_ai_engine, and OTLP logs latency threshold*, 2026-12-21)  
**Working Tree:** Dirty — `174` `git status --short` entries (`24` tracked modified, `150` untracked: `145` `README.md` directory contracts + `5` non-README paths)  
**Companion Branch:** `wip/stabilize-v2.3` @ `2064812` (`0` commits ahead of `main`, `321` commits behind `main` — already merged/superseded)  
**Evidence Policy:** Counts, file paths, line numbers, and git state were measured directly on disk on 2026-12-22. Test execution results are **attributed** to prior recorded verification docs (not re-run during this read-only documentation pass). **No `[HUMAN REVIEW]` gate is marked approved here.**

---

## 1. Executive Summary

Zenvora (formerly Hummingbird) has implemented a large, multi-language enterprise observability platform spanning a Rust host agent, Go gateway/mapper/collectors/storage writer, Python FastAPI control plane/connectors/AI layer, React 19 MFE console, ClickHouse/Postgres+pgvector/Valkey/SeaweedFS/Kafka storage stack, and Helm/Compose/air-gap deployment assets.

| Dimension | Measured Count / Status | Source / Notes |
|---|---|---|
| Planning phase directories (`.planning/phases/`) | `50` | Phases `07`–`18`, `19a`, `21`–`57` (`19b`, `19c`, `20` have **no** dirs yet) |
| Plan files (`*-PLAN.md`) | `242` | `205` have matching `*-SUMMARY.md`; `37` do **not** |
| Verification reports (`*VERIFICATION.md` in `.planning/phases/`) | `39` | `passed=32`, `approved=4` (`49,50,52,53`), `human_needed=2` (`19a,54`), `deferred=1` (`51`) |
| UAT reports (`*UAT.md`) | `1` | `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-UAT.md` |
| Phases with `0` `VERIFICATION.md` | `11` | `12, 13, 14, 15, 42, 43, 44, 48*, 55, 56, 57` (*Phase 48 uses `docs/architecture/phase-48/verification-report.md`) |
| ADRs (`docs/adr/ADR-*.md`) | `16` | `ADR-001`..`ADR-016` (`5` open `[HUMAN REVIEW]`, `1` extension needed: `ADR-004`) |
| Contract schemas (`contracts/v1/`) | `17` | Draft 2020-12 JSON Schemas |
| Contract fixtures (`tests/contracts/fixtures/v1/**`) | `54` `.json` files | Subdirs: `positive`, `negative`, `vendors` |
| Postgres migrations (`storage/postgres/migrations/`) | `27` | `00001_init_core.sql` .. `00027_entity_relationships_provenance.sql` |
| ClickHouse migrations (`storage/clickhouse/migrations/`) | `4` | `00001_init_telemetry.sql` .. `00004_otel_traces.sql` |
| CI workflows (`.github/workflows/`) | `2` | `ci.yml`, `api-e2e.yml` |
| Scripts (`scripts/`) | `30` files | Includes `verify-vertical-slice.ps1`, `run-scale-benchmark.{sh,ps1}` |
| Real-server deferred register items | `9` entries | All `DEFERRED_TO_REAL_SERVER_VALIDATION` (`docs/validation/real-server-validation-register.md`) |
| `HUMAN REVIEW` text occurrences (excl. `node_modules`/`target`/`.venv`/`ai-workspace`) | `1,234` | `.planning` `943`, `api` `80`, `docs` `75`, `storage` `61`, `ui` `35`, `collectors` `21`, `connectors` `11`, `tests` `8` |

### Codebase Footprint (Measured on Disk, Excl. `node_modules`/`target`/`.venv`/`dist`/`README.md`)

| Subsystem | Source Files | Lines | Key Components |
|---|---|---|---|
| `agent/crates` (Rust) | `14` | `6,751` | `5` crates: `agent-buffer`, `agent-core`, `agent-logs`, `agent-metrics`, `agent-transport` (`30` `#[test]` markers) |
| `gateway` (Go) | `37` | `14,239` | `9` internal pkgs: `auth`, `budget`, `config`, `ingest`, `jsoningest`, `live`, `otlp`, `promwrite`, `sink` (`16` `*_test.go`) |
| `mapper` (Go) | `5` | `1,084` | Shared `gjson` + sandboxed `cel-go` mapper (`2` `*_test.go`) |
| `collectors` (Go) | `66` | `16,462` | `19` internal pkgs: `autodiscovery`, `cloud`, `k8s`, `netflow`, `ratelimit`, `restapi`, `shard`, `sitebuf`, `snmp`, `snmptrap`, `ssh`, `storageengine`, `storagepacks`, `storageprofile`, `storagerules`, `syslog`, `universalpack`, `vault`, `winrm` (`26` `*_test.go`) |
| `storage` (Go + SQL) | `46` | `7,664` | ClickHouse + Postgres migrators, `writer`, `flows_writer`, `traces_writer`, `flows_cold_archiver` (`7` `*_test.go`) |
| `api/app` (Python) | `51` | `34,148` | `29` routers (`admin`, `alerts`, `authority`, `autodiscovery`, `connections`, `connectors_manifests`, `correlation_policies`, `dashboards`, `enterprise`, `flows`, `hosts`, `incidents`, `logs`, `metrics`, `overview`, `profile_packs`, `promql`, `rca`, `reconciliation`, `resolution`, `saas_completeness`, `service_health`, `sources_freshness`, `storage_inventory`, `storage_sources`, `telemetry_profiles`, `topology`, `traces`, `webhooks_alerts`); `32` `api/tests/test_*.py` |
| `connectors` (Python) | `39` | `9,315` | `canonical`, `dynatrace`, `inventory`, `manageengine`, `manifests`, `resolution`, `servicenow` (`6` `connectors/tests/test_*.py`) |
| `ai` (Python) | `18` | `7,105` | Correlation, deterministic RCA, PII-masked LLM/RAG (`4` `ai/tests/test_*.py`) |
| `ui/packages` (TS/TSX) | `255` | `97,044` | `15` workspace pkgs: `design-system`, `shell`, `mfe-admin`, `mfe-alerts`, `mfe-connections`, `mfe-dashboards`, `mfe-hosts`, `mfe-incidents`, `mfe-logs`, `mfe-metrics`, `mfe-overview`, `mfe-service-health`, `mfe-storage`, `mfe-topology`, `mfe-traces` (`40` `*.test.ts(x)`) |
| **Total (9 app dirs)** | **`531`** | **`203,812`** | Plus `27` Playwright specs (`e2e/*.spec.ts`), `8` API E2E tests (`tests/api/pytest/*.py`), `2` load files (`tests/load/*.go`), `7` `go.mod` files (6 active + 1 inside `dist/`) |

*Deployment dirs (`deploy/`):* `agent`, `airgap`, `certs`, `compose`, `helm`, `monitoring`, `storage-collector`.

---

## 2. What We Have Done Till Now

### 2.1 Shipped Milestones (Historical / Committed)

| Milestone | Phases | Status on Disk | Key Deliverables |
|---|---|---|---|
| **v1.0 MVP** | Phases `1–6` (27 plans) | Shipped `2026-12-06` (`.planning/milestones/v1.0-ROADMAP.md`, `.planning/STATE.md:94-99`) | Proto contracts + dev stack; Rust Win32/`/proc` agent (`<= 7 MiB` binary / `<= 10 MiB` RSS gate) + mTLS SPIFFE SAN; SNMP/WinRM/SSH/K8s/Cloud collectors + Vault KVv2 + alerting; ServiceNow CMDB + OTLP/Prom remote-write + 2-hop BFS correlation + Cytoscape topology; Dynatrace/ManageEngine + weighted entity resolution + deterministic RCA + PII-masked LLM/RAG + OIDC/SAML/RBAC/immutable audit; multi-output agent + pure-Python PromQL + Helm chart (`standard`/`lite`/`openshift`) + air-gap bundle/SBOM. |
| **v2.1 Agent Power & Optimization** | Phases `1–4` | Shipped `2026-12-06` (`.planning/milestones/v2.1-agent-power-ROADMAP.md`, `.planning/STATE.md:100`) | 10s/60s cadence split, O(N) top-N process scan, `MAX_MEM_MB`/`MAX_CPU_PCT` self-guards, disk/network host metrics, gateway `live.Hub` + `TapSink` SSE relay, UI Live Push toggle. *(Direct DB sinks later removed per `AGT-21` in Phase 17 — check `ROADMAP.md:32,172`.)* |
| **v2.2 Universal Telemetry Ingestion** | Phases `12–15` (8 plans) | Implemented & committed (`7d963e1` per `ROADMAP.md:10`), **missing** `SUMMARY.md`/`VERIFICATION.md` & pending `HK-01` human review | Postgres `00006_universal_telemetry.sql` + `/api/v1/telemetry/*` + 5 presets (`UTEL-01`); Go `mapper/` (`gjson` + `cel-go`) + `/api/v1/ingest/json` (`UTEL-02`); universal `restapi`/Redfish collector (`UTEL-03`); Rust `local-json` loopback puller (`UTEL-04`). |

### 2.2 v2.0 Enterprise SaaS UI (Phases 7–11)

| Phase | Plans / Summaries | Verification Status | Notes |
|---|---|---|---|
| **07** Charcoal SaaS Design System, Shell & Auth | `3 / 3` | `passed` (`11/11`) | Design system, customer-first rail, `SignInModal`. |
| **08** Backend Connections & Overview API (`00007`) | `4 / 4` | `passed` (`14/14`) | `00007_saas_connections.sql`, `/api/v1/connections/*`, `/api/v1/overview`. |
| **09** Babylon.js 3D Twins + Command Center + NOC | `5 / 5` | `passed` (`19/19`) | 3D Fleet/Topology twins & wallboard (2D retained). |
| **10** Connections & Data Sources Hub | `5 / 4` | `passed` (`19/19`) | **`10-01-SUMMARY.md` missing on disk.** Superseded in part by v2.5 Phase 32 (`U11`). |
| **11** PromQL Studio & MFE Polish | `5 / 4` | `passed` (`15/15`) | **`11-01-SUMMARY.md` missing on disk.** Superseded in part by v2.5 Phases 26–27 (`U5`/`U6`). |

### 2.3 v2.5 UI/UX Overhaul (Phases 21–41 — All 21 Phases Verified `passed`)

| Phase | UI Track | Plans / Summaries | Verification Score | Key Highlights |
|---|---|---|---|---|
| **21** | U0 Truth & Trust | `6 / 6` | `passed` (`13/13`) | Fixed `/overview` & `/connections` 404s, removed hardcoded KPIs/claims, added `ErrorPanel`/stale guard, Playwright truth test. |
| **22** | U1 Product Story & Nav | `5 / 5` | `passed` (`8/8`) | Role-based nav, `en.json` i18n, glossary, Scope page, header simplification. |
| **23** | U2 First-Run & Onboarding | `6 / 6` | `passed` (`9/9`) | Setup checklist, Add-server & agentless wizards, guided tour, sandbox sample data. |
| **24** | U3 Login & Access | `6 / 6` | `passed` (`10/10`) | Login redesign, SSO discovery, invite flow, LDAP off login page (`[HUMAN REVIEW]` sign-off noted pending in `ROADMAP.md:64`). |
| **25** | U4 Home | `5 / 5` | `passed` (`10/10`) | Health strip, Needs attention, Recent changes, Data freshness, Wallboard mode (3D canvas removed from Home). |
| **26** | U5 Servers & Devices | `5 / 5` | `passed` (`10/10`) | Host inventory/tags/maintenance, `HostDetailView` (`#/servers/:hostId`) (`[HUMAN REVIEW]` agent update noted in `ROADMAP.md:72`). |
| **27** | U6 Metrics | `6 / 6` | `passed` (`10/10`) | Friendly metric/target pickers, compare, thresholds, zoom/brush, PromQL Studio, Table view. |
| **28** | U7 Logs | `5 / 5` | `passed` (`9/9`) | SSE live tail, severity histogram, saved searches, export, server-side PII masking & audited reveal. |
| **29** | U8 Alert Rules | `6 / 6` | `passed` (`9/9`) | `00011_alert_rules_u8.sql`, 6 templates, 7d backtest, firing/silences/channels (`U8-08` Escalation **explicitly deferred**). |
| **30** | U9 Problems | `7 / 7` | `passed` (`10/10`) | DataTable problems, deterministic-first RCA detail, `AI-16` feedback, comments/history, ticketing, post-incident export. |
| **31** | U10 Service Map | `7 / 7` | `passed` (`10/10`) | 2D Cytoscape layouts, blast radius, problem overlay, duplicate badge, Inventory Check export, 1,000+ grouping. |
| **32** | U11 Add Data / Integrations | `7 / 7` | `passed` (`10/10`) | 8-tab hub, 5-step setup wizard, `Sample Field Picker`, `SecretRefField`, fleet rollout, error remediation. |
| **33** | U12 Admin | `7 / 7` | `passed` (`13/13`) | Users/teams/CSV, RBAC matrix, SSO/SAML/LDAP, tokens, quotas, privacy/export/delete, immutable audit, license, diagnostics bundle, dedup UI. |
| **34** | U13 Dashboards & Reports | `8 / 8` | `passed` (`7/7`) | `mfe-dashboards`, 6 widgets, 12-col drag/resize, Saved/Pinned views, offline PDF-1.4/CSV reports, scoped `X-Kiosk-Token`. |
| **35** | U14 Service Health, SLOs & Capacity | `5 / 5` | `passed` (`6/6`) | `00016` RLS schema, SLI/error-budget/burn-rate/OLS capacity/change-correlation, `mfe-service-health` at `/slos`. |
| **36** | U15 Help, Guidance & Support | `4 / 4` | `passed` (`8/8`) | `health_probe.py`, `/api/v1/workspace-status`, offline Help Center, Changelog, Status UI, CommandPalette, `?` shortcuts. |
| **37** | U16 Design System & Polish | `5 / 5` | `passed` (`11/11`) | WCAG AA tokens, `StatusPill`, 8 primitives, color-blind `chartTheme.ts`, density & brand config, Login light parity. |
| **38** | U17 A11y, i18n & Responsive | `4 / 4` | `passed` (`6/6`) | WCAG 2.2 AA focus/roving/trap, `es.json` parity (`705` keys), RTL logical CSS, mobile Problems, high-contrast themes. |
| **39** | U18 Quality, Testing & Measurement | `3 / 3` | `passed` (`10/10`) | Wired `e2e/truth.spec.ts`, added journeys/visual/error-paths/perf/airgap specs, `lint-i18n-content.mjs`, `#/stories` gallery. |
| **40** | U19 Pitch Kit & Demo Mode | `3 / 3` | `passed` (`8/8`) | Opt-in Demo Mode (`'live'` default), 6-stage scenario playback, `PresenterOverlay`, `/how-it-works`, `RoiValuePanel`, `docs/pitch.md`. |
| **41** | U20 SaaS-Grade Completeness | `5 / 5` | `passed` (`10/10`) | `00017` RLS (`user_notifications`, `user_preferences`, team views, `tags`/`owner_team`), Notification Center, `ActivityFeedPanel`, `TagEditorBar`, workspace switcher, `/status`, bulk export/import, quotas. Re-verified `2026-12-21T09:03:10Z` after `HostDetailView.tsx` duplicate removal (`00017` `[HUMAN REVIEW]` deferred to Register `#4`). |

### 2.4 Storage Module (Phases 43–47) & Gate Closure (Phase 42)

| Phase | Plans / Summaries | Verification Status | Notes |
|---|---|---|---|
| **42** Gate-Closure Prerequisites (`G0-1..G0-7`) | `4 / 0` | **No `VERIFICATION.md`** (has `GATE-SIGN-OFF.md`) | Code for `42-01` (listener split), `42-02` (rate/concurrency budgets), `42-03` (`validate_secret_ref`, `00018_token_scopes_resolve.sql`, CI RBAC gate, `ADR-001`) exists on disk; **all 7 human sign-off checkboxes in `GATE-SIGN-OFF.md` remain unchecked** (note `GATE-SIGN-OFF.md:65` still lists 39 old ruff errors since resolved in `ZV-FIX-02`). |
| **43** Storage S0 (Design/Contracts/Schema) | `4 / 0` | **No `VERIFICATION.md`** | ADRs/docs (`ADR-002`, `docs/storage-*.md`) & `00019_storage_module_s0.sql` exist on disk; pending `[HUMAN REVIEW]` before live DB apply. |
| **44** Storage S1 (Auth Runner, Pipeline, Signed Loader) | `4 / 0` | **No `VERIFICATION.md`** | `collectors/internal/{storageengine,storageprofile,sitebuf}` exist on disk; pending `[HUMAN REVIEW]` & Linux `-race`. |
| **45** Storage S2 (Hitachi CM Pack, Rules, OneView Import) | `4 / 4` | `PASSED` *(offline/simulator scope)* | No live Hitachi VSP / Configuration Manager array reachable; `hitachi-configuration-manager` kept `experimental`. |
| **46** Storage S3 (Onboarding & Credential Lifecycle) | `4 / 4` | `PASSED` *(in-memory/mocked scope)* | Pending `[HUMAN REVIEW]` on `api/app/rbac.py` & `api/app/routers/storage_sources.py` (Register `#5`). |
| **47** Storage S4 (Storage UI & Inventory/Capacity API) | `4 / 4` | `PASSED` | `@zenvora/mfe-storage`, inventory/capacity/paths API & topology projection. |

### 2.5 v2.3 Validation/Hardening (Phases 16–19a)

| Phase | Plans / Summaries | Verification Status | Notes |
|---|---|---|---|
| **16** Stabilize, Decide & Lock | `2 / 2` | `passed` (`12/12`) | Branch/CI/ADRs/SAML gated off/trademark check (`docs/trademark-check.md`). |
| **17** Agent on Linux & Packaging | `4 / 4` | `passed` (`11/11`) | Packaging/systemd/MSI scripts, `docs/security/agent-unsafe-audit.md`, `00026_agent_rollout_rings.sql`, direct DB sink removal. *(Note: `ROADMAP.md:174-177` sub-plan checkboxes remain unchecked despite Phase 17 being `[x]`.)* |
| **18** Real Systems Early & Self-Monitoring | `4 / 4` | `passed` (`16/16`) | Hardened connector deltas (`docs/connectors/real-systems-deltas.md`, `SIMULATED` mocks only — live sandboxes pending), `docs/deployment/ha-and-airgap-validation.md`, `docs/runbooks/platform-self-monitoring.md`. |
| **19a** Scale & Gateway Design | `7 / 7` | **`human_needed`** (`23/23`) | 6 gateway profiles + Valkey relay (`GW-01`), budgets + `16 MiB` caps (`GW-02`), `live.Hub` backpressure/`550`-client test (`GW-03`), OTLP traces `00004_otel_traces.sql` + `/api/v1/traces` + `mfe-traces` (`GW-04`), `tests/load/` + `docs/sizing.md` (`SCALE-10..17`). Gap `19a-07` closed. **Open:** 4 `[HUMAN REVIEW]` security gates + Linux CI/`PENDING_RUN` hardware gates (`19a-VERIFICATION.md:92-108`). |

### 2.6 v3.0 Canonical Architecture & Implementation (Phases 48–54)

| Phase | Plans / Summaries | Verification Status | Notes |
|---|---|---|---|
| **48** Canonical Architecture & Data Contracts | `9 / 9` | `docs/architecture/phase-48/verification-report.md` (`APPROVED` `2026-12-16`) | `24` architecture docs, `16` ADRs, `17` JSON schemas, `54` fixtures. **No `.planning/phases/48-.../48-VERIFICATION.md`.** |
| **49** Canonical Envelope & Lite Storage Migration | `6 / 6` | `approved` *(pre-stabilization doc)* | `00021_canonical_source_instances_provenance.sql`, `LiteSink` base selection (`sink.go:74-88`). |
| **50** Profile Packs, SNMP/Syslog, Consistent-Hash HA, Discovery | `6 / 6` | `approved` *(pre-stabilization doc)* | `00022`, `universalpack`, `autodiscovery`, `snmp`/`snmptrap`/`syslog`, `shard/consistent.go`. |
| **51** NetFlow/IPFIX/sFlow, Edge Pre-Agg & Cold Archiver | `5 / 5` | **`DEFERRED_TO_REAL_SERVER_VALIDATION`** | Header corrected during `ZV-FIX-06` to match pending `[HUMAN REVIEW]` gate; `00023`, `00003_flows.sql`, `flows_cold_archiver.go`. |
| **52** Deterministic Open-Box Event Correlation & Webhooks | `6 / 6` | `approved` *(pre-stabilization doc)* | `00024`, `correlation_policies.py` (`llm_enabled=False`), `webhooks_alerts.py`. |
| **53** Capability-Aware Connectors, Authority & CMDB Reconcil. | `4 / 4` | `APPROVED` *(pre-stabilization doc)* | `00025`, `authority.py`, `connectors_manifests.py`, `reconciliation.py`, `sources_freshness.py`. |
| **54** Handoff, Proto Envelope, Lite Spool & Vertical Slice | `5 / 5` | **`human_needed`** (`20/20`) + `54-UAT.md` (`8/14` auto pass, `6` pending) | `docs/implementation/phase-49/*.md` (6 docs), `ingest.pb.go` getters `5..9,16..17`, `envelope_adapter.go`, bounded DLQ (`dlq.go`), `LiteSink` WAL/spool (`spool.go`), dual-mode `FlowsHandler`, `deployment_profile` capabilities, `00027_entity_relationships_provenance.sql`, `verify-vertical-slice.ps1`. |

### 2.7 Engineering Fix & Stabilization Pass (`ZV-FIX-01..07`, Working Tree on `8e18c2c`)

Recorded in `docs/validation/engineering-stabilization-report.md` (status: `READY_WITH_DOCUMENTED_LIMITATIONS`):
- **`ZV-FIX-01` (Phase 54 UAT):** Replaced unsafe zero-value `ReplayOptions.DryRun` with opt-in `Execute bool` in `gateway/internal/ingest/dlq.go:434`; fixed `scripts/verify-vertical-slice.ps1`; created `54-VERIFICATION.md`.
- **`ZV-FIX-02` (Ruff & API tests):** Fixed Ruff (`api`, `connectors`, `ai` → `All checks passed!`); fixed 3 `psycopg.connect` test hangs (`test_alerts.py:392`, `test_dashboards_u13.py:1579`, `test_incidents_u9.py:562`); fixed 3 bugs in `api/app/routers/flows.py` (`require_role("admin")`, `settings.pg_app_dsn`, `await audit.log(...)`).
- **`ZV-FIX-03` (Go, Proto, UI):** Removed 2 duplicate `<TagEditorBar>`/`<ActivityFeedPanel>` blocks from `ui/packages/mfe-hosts/src/HostDetailView.tsx`.
- **`ZV-FIX-04` (Data Integrity & Topology):** Propagated `Idempotency-Key` in `gateway/internal/jsoningest/handler.go`; added bounded FIFO `seenIdemp` (`100,000`) + `inFlightIdemp` coordination in `storage/writer/writer.go` (`writer_idemp_test.go`, `parity_test.go` now expects `2` samples on replay, verified `1 row/run` in live ClickHouse); added `storage/postgres/migrations/00027_entity_relationships_provenance.sql` and `LEFT JOIN freshness_states` returning `"unknown"` (never `"fresh"`) in `api/app/routers/topology.py`; benchmarked `seenSeries` (`11.14–11.18 MB` flat at 100k–1M).
- **`ZV-FIX-05` (Local Compose):** Verified `PG v27`, `CH v4`, double-seed idempotency, `standard` (`STANDARD_EXIT=0`, `737` CH samples) and `lite` (`LITE_EXIT=0`, `255` CH samples) vertical slices, Rust footprint gate (`2.82 MB` binary, `7.96–7.98 MB` idle `WorkingSet64`).
- **`ZV-FIX-06` (Docs):** Updated `AGENTS.md`, `STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md`, `51-VERIFICATION.md`.
- **`ZV-FIX-07` (Register):** Created `docs/validation/real-server-validation-register.md` (`9` deferred items).

*Attributed test numbers from `engineering-stabilization-report.md` / `54-VERIFICATION.md` (NOT re-run in this turn):*
- `ruff check api connectors ai` → `All checks passed! (exit 0)`
- `tests/contracts/test_phase48_conformance.py` + `test_vendor_contracts.py` → `61 passed`
- `connectors/tests` + `ai/tests` → `61 passed`
- `api/tests/` → `299 passed, 1 failed` before `flows.py` `admin:write` fix (`engineering-stabilization-report.md:34`); `test_flows.py` then passed `9 passed in 13.06s`; targeted 7-file suite in `54-VERIFICATION.md:178` passed `71 passed in 13.35s` *(full `api/tests/` re-run after the `flows.py` fix is not recorded in `engineering-stabilization-report.md`)*
- Go (`gateway`, `collectors`, `mapper`, `storage`) → all 4 modules `exit 0` on Windows (no `-race`)
- UI → `npm run lint` `exit 0`, `npm run build` `exit 0`, `vitest`: `35/40` parallel + `5/5` (`61/61` tests) with `--no-file-parallelism` = `281/281` passing (`engineering-stabilization-report.md:35,56`)

---

## 3. What Is Left (Not Built / Unexecuted)

### 3.1 Planned Phases on Disk With Zero Execution (`15` plans, `18` work packages)

| Phase | Plans | Work Packages (`implementation-backlog.md`) | Scope Remaining |
|---|---|---|---|
| **Phase 55** — Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA | `5` (`55-01`..`55-05`, `0` summaries) | `49-13`..`49-18` (`P55-01`..`P55-06`) | Shared `collectors/internal/runtime/` budgets/circuit breaker/non-logging `secret_ref`; `collectors/cmd/collectors/main.go` single-binary Site Collector packaging (`/healthz`/`/readyz`, OS/arch matrix, service scripts, SBOM); `sitebuf` per-tenant quotas + stdlib `compress/gzip` + gRPC gzip + loss audit; `flowagg` raw-preservation/reconciliation; `snmptrap` dedup/occurrence aggregation preserving clear/recovery; **`shard/lease.go` lease/epoch fencing HA + `ADR-004` extension (`[HUMAN REVIEW]`)**. |
| **Phase 56** — ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Ops | `5` (`56-01`..`56-05`, `0` summaries) | `49-22`..`49-27` (`P56-01`..`P56-06`) | `tests/load/ch_benchmark.go` (`ZSTD(1)` vs `LZ4`, `Gorilla`/`Delta`, merge pressure); SeaweedFS Apache-2.0 audit + `ObjectReader`/`RestoreFlows` in `flows_cold_archiver.go`; `test_local_first_reads.py` + slow-query diagnostics + bounded pagination/freshness; consolidated `test_trust_boundaries.py` + `security-review.md` (`[HUMAN REVIEW]`); standardized `/healthz` vs `/readyz` + diagnostics bundle + 9 simulation-tested runbooks; startup `goose_db_version`/contract compat checks (`schema_compat.py`) + upgrade/rollback guide. |
| **Phase 57** — Reproducible TCO Benchmark Harness, WAN Proof, Competitive Analysis & Release Gate | `5` (`57-01`..`57-05`, `0` summaries) | `49-28`..`49-34` (`P57-01`..`P57-07`) | `tests/load/main.go` `-json-out`/`wire_bytes_sent` + `scripts/tco_calculator.py` (`TCO = licensing + hardware + storage + WAN + ops`); 4-phase resource budget capture + `capacity-guidance.md`; `collectors/cmd/wan-bench` raw vs edge-agg/dedup/gzip proof; 5-competitor TCO comparison (SL1, LogicMonitor, SevOne, BigPanda, Moogsoft); 17-scenario E2E failure matrix (`SIMULATED` vs `REAL_SYSTEM_TESTED`); independent non-author review (`49-33`, `[HUMAN REVIEW]`); `phase-49-completion-report.md` + PO sign-off (`49-34`, `[HUMAN REVIEW]`). |

### 3.2 Roadmap Phases With No Phase Directory / Plans Yet

| Phase / Track | Status | Remaining Scope (`ROADMAP.md` / `REQUIREMENTS.md` / `GATE-SIGN-OFF.md`) |
|---|---|---|
| **Phase 19b** (Step 5b: HA, DR, Version Matrix & PromQL) | No dir in `.planning/phases/` | `HA-02..08`, `HA-10`, `PLAT-11` — ClickHouse 2+ replicas, 3-broker Kafka KRaft HA, Postgres CNPG/Patroni HA, rolling upgrades, chaos tests, backup/restore DR drill, N→N+1 upgrade drill, N-1/N-2 DB version matrix, PromQL official conformance suite + `docs/promql-support.md`. |
| **Phase 19c** (Step 6: Assurance, Pen Test & Enterprise Completeness) | No dir in `.planning/phases/` | `AI-10..15`, `CONN-16`, `SEC-18..23`, `PLAT-12..19`, `LIC-01`, `SUP-01`, `DOC-01..02`, `ADM-01`, `TEST-01..03`, `VER-01` — RCA/correlation/LLM eval harnesses, entity-resolution precision/recall, external pen test, `docs/threat-model.md`, Grafana datasource compat, alerting maturity (`U8-08` escalation, PagerDuty/Jira/Slack/Teams/syslog), API/UI load tests, single tagged release pipeline, independent human verification. |
| **Phase 20** (v2.4 Enterprise Differentiators) | No dir in `.planning/phases/` | `DIFF-01..07`, `CONN-18` — Remaining items not already delivered in U14/U9 (e.g., approval-gated ITSM write-back, approval-gated auto-remediation, CMDB accuracy reports, FinOps). Strictly gated behind v2.3 validation per `ROADMAP.md:12`. |
| **LDAP Login (`LDAP-01..13`) & InfluxDB Compat (`INF-01..15`)** | Blocked by Phase 42 | Explicitly gated on `GATE-SIGN-OFF.md` (`G0-1..G0-7`) human sign-off (`GATE-SIGN-OFF.md:3,79`). Note `bearer.go` `ingest:influx` scope enforcement is deferred to `INF-08`. |

### 3.3 Platform, CI, Hardware & External-Access Runs Left (`NOT RUN` / `PENDING_RUN`)

From `docs/validation/real-server-validation-register.md`, `docs/sizing.md`, `docs/connectors/real-systems-deltas.md`, and `docs/deployment/ha-and-airgap-validation.md`:
- **Linux CI & packaging (`Register #7`):** `go test -race -count=1 ./...` (blocked locally by 32-bit `C:\MinGW\bin\gcc.exe`), `buf lint` + `buf breaking` + `buf generate` diff check (not installed on Windows), `helm lint` / `helm template` for `standard`/`lite`/`openshift` (not installed locally), Linux `musl`/`glibc` `x86_64`+`aarch64` `.deb`/`.rpm`/`.tar.gz` builds, Windows WiX v4 MSI + Authenticode signing.
- **Scale & endurance benchmarks (`docs/sizing.md:12-15`, `Register #9`):** `smoke` on local stack (`SKIPPED` in 19a when stack stopped), `1h-500k` (10k hosts, 500k metrics/sec, 16 PromQL workers), `24h-soak`, `churn-1m` (1M active rotating series). All Medium/Target Enterprise sizing rows are currently `ESTIMATED`.
- **Multi-node cluster & air-gap timing (`HA-01`, `HA-09`, `Register #9`):** Live `k3s`/`k8s`/`RKE2`/OpenShift Helm install, disconnected air-gap install `< 30 min` (`1800s`) timed log, zero-egress packet capture proof, chaos/failover/DR drills.
- **Live third-party sandboxes & hardware (`Register #8`):** Real ServiceNow PDI (`CONN-10`), Dynatrace SaaS/Managed (`CONN-11`), ManageEngine OpManager & ServiceDesk Plus v3 (`CONN-12`), Hitachi VSP / Configuration Manager array (Phase 45), DMTF Redfish / NetApp ONTAP / Cisco / Arista appliances (`CONN-13`, `CONN-14`), live Vault/OpenBao KVv2 rotation (`Register #5`).
- **Deferred UI feature:** `U8-08` Alert Escalation policies explicitly deferred in `ROADMAP.md:81,87`.

---

## 4. What Is Unclosed (Open Gates, Gaps, Drift & Hygiene Issues)

### 4.1 Real-Server Validation Register — All 9 Items Open (`DEFERRED_TO_REAL_SERVER_VALIDATION`)

Per `docs/validation/real-server-validation-register.md:18-38`, **zero** items below are approved or signed off:

| # | Item | Classification | Open Action |
|---|---|---|---|
| `1` | Phase 42 gates `G0-1..G0-7` | `REAL_SERVER_REQUIRED` | Re-verify on deployed staging + human sign-off (`GATE-SIGN-OFF.md`). |
| `2` | Phase 19a gateway, Valkey relay, bearer auth, `live.Hub`, OTLP traces | `REAL_SERVER_REQUIRED` | Split-surface deploy, multi-pod Valkey failover, 500+ SSE clients, auth security review. |
| `3a` | `ADR-001` (trust boundary / SAML disposition) | `REAL_SERVER_REQUIRED` | Verify network segmentation & zero direct DB access from agent hosts (`SEC-11`). |
| `3b` | `ADR-002` (mTLS / Ed25519 / storage arch) | `REAL_SERVER_REQUIRED` | Real CA issuance, rotation, revocation, Ed25519 check/update signing. |
| `3c` | `ADR-008` (canonical envelope & dual-accept) | `LOCAL_AUTOMATION_REQUIRED` | Mixed N-1/N-2 agent versions against live gateway (`ENVELOPE_STRICT_MODE=false` → `true`). |
| `3d` | `ADR-012` (storage/retention/CMDB SQL allowlist) | `REAL_SERVER_REQUIRED` | Real TTL compaction, hot/warm/cold transitions, backup/restore RTO/RPO, read-only SQL review. |
| `3e` | `ADR-015` (profile packs & SSRF) | `REAL_SERVER_REQUIRED` | Human architecture/security review, Ed25519 air-gap key rotation, SSRF guards. |
| `4` | Phase 41 migration `00017` grants & RLS | `REAL_SERVER_REQUIRED` | Apply `00001..00027` on real Postgres 19; verify `\du`, `\dp`, cross-tenant isolation as `zenvora_app`. |
| `5` | Phase 46 storage RBAC, SSRF, `secret_ref`, TLS override, lockout/rotation | `REAL_SERVER_REQUIRED` | Live Vault/OpenBao KVv2, RFC1918 targets, TLS override audit, 3-failure lockout & rotation. |
| `6` | Phase 54 topology RLS (`00027`) & DLQ redaction/replay safety | `REAL_SERVER_REQUIRED` | Multi-tenant `LEFT JOIN freshness_states` RLS, Linux `0o750`/`0o600` `stat`, redacted DLQ sample, `Execute: true` audit. |
| `7` | Linux `-race`, `buf`, `helm`, `.deb`/`.rpm`/`musl`/ARM64, Windows MSI | `HARDWARE_OR_CLUSTER_REQUIRED` | Green GitHub Actions / Linux CI run URLs + artifact SHA-256 checksums. |
| `8` | Live vendor appliances/sandboxes | `EXTERNAL_ACCESS_REQUIRED` | Real sync/pagination/rate-limit/outage drills for ServiceNow, Dynatrace, ManageEngine, Hitachi, Redfish/ONTAP. |
| `9` | Multi-node K8s/OpenShift, `< 30 min` air-gap, DR, 500k MPS / 24h soak / 1M churn | `HARDWARE_OR_CLUSTER_REQUIRED` | Dashboards, egress pcap proof, chaos recovery timings, sustained load results. |

### 4.2 Phase-Level Unclosed `[HUMAN REVIEW]` & Gate Checklists

- **Phase 42 (`GATE-SIGN-OFF.md:10-33,78-79`):** `9` unchecked security checkboxes (`FINDING-01`, `FINDING-02`, `FINDING-05`, `FINDING-06`, `FINDING-07`, `SEC-10`, `GW-01`, `GW-02`, `00018_token_scopes_resolve.sql`), `0/7` gates signed off.
- **Phase 19a (`19a-VERIFICATION.md:237-245`):** `8` unchecked checklist items across `4` reviews: `valkey.go` (`19a-01`), `bearer.go` + `live/hub.go` (`19a-03`), `traces_writer.go` + `otlp/traces.go` (`19a-04`), `api/app/routers/traces.py` + `rbac.py` + `storage.py` (`19a-06`).
- **Phase 54 (`54-UAT.md:55-93`, `54-VERIFICATION.md:67-86`):** `6` pending UAT items: Envelope `tenant_id` derivation (`#9`), DLQ redaction/perms/replay (`#10`), topology RLS & `00027` (`#11`), `flows_ingest` flag decision (`#12`), Linux CI/`buf`/`helm`/packaging (`#13`), real-server/vendor vertical slice (`#14`).
- **ADRs (`docs/implementation/phase-49/phase-48-handoff.md:71-75`):** `5` open `[HUMAN REVIEW]` ADRs (`ADR-001`, `ADR-002`, `ADR-008`, `ADR-012`, `ADR-015`) + **`1` required ADR extension (`ADR-004` HA fencing / split-brain prevention before Phase 55 `49-18`)**.
- **Earlier phases with noted pending human review:** `HK-01` (Phase 12 commit/review), Phase 24 (`24-01`/`U3-02` LDAP review), Phase 26 (`26-01` agent update), Phase 41 (`00017` RLS), Phase 43 (`00019` S0 migration), Phase 44 (`44-01`/`44-02` auth/signing), Phase 46 (`rbac.py`/`storage_sources.py`), Phase 51 (`DEFERRED_TO_REAL_SERVER_VALIDATION`). *Note:* `49`, `50`, `52`, `53` still display `approved` headers in their older `VERIFICATION.md` files from `2026-12-16..18`.

### 4.3 Code, Runtime & Environment Discrepancies

1. **`lite` `flows_ingest` capability mismatch (Decision Required):** `api/app/config.py:40` advertises `"flows_ingest": False` for `lite`, while `gateway/cmd/gateway/main.go:156` unconditionally mounts `ingest.NewLiteFlowsHandler(writer.NewFlowsWriter(writer.NewClickHouseFlowInserter(chConn)))` in `lite`/`none` mode (zero Kafka required). Align one side so `/api/v1/workspace-status` matches runtime.
2. **Full `api/tests/` re-run post `flows.py` fix not recorded:** `engineering-stabilization-report.md:34` records `299 passed, 1 failed` before fixing `require_permission("admin:write")` → `require_role("admin")` in `api/app/routers/flows.py`, followed by targeted `test_flows.py` (`9 passed`). Line `72` still pastes an older `296 passed` run. Re-run the full `api/tests/` suite once to capture a clean post-fix green total.
3. **Dev DB topology seed is empty:** `verify-vertical-slice.ps1` step 10c reports `topology nodes=0, freshness items=0` against bare dev DB (`engineering-stabilization-report.md:120`, `54-UAT.md:92`).
4. **Known tuning boundary (`storage/writer/writer.go:17`):** `maxSeenSeriesEntries = 100_000` calls `clear(w.seenSeries)` above 100k series (`docs/sizing.md:56-63`). Flat memory (`11.14–11.18 MB`) benchmarked locally, so left as-is until `churn-1m` measures actual write amplification/merge pressure.
5. **Windows UI test contention & stale junctions:** Default parallel `vitest` times out on 5 heavy jsdom files on Windows (`--no-file-parallelism` passes `5/5`, `61/61` tests). Broken junctions remain under `ui/node_modules/@hummingbird/*` (confirmed during `Get-ChildItem -Recurse` throwing `DirIOError` on 9 `@hummingbird/*` junctions) — clear on next clean `npm ci`.
6. **Legacy naming / root artifacts:**
   - `dist/` contains `hummingbird-0.2.0-windows-amd64` (+ `.zip`, `.sha256`, `.docx`).
   - `docs/Hummingbird_v0.2.0_Product_Documentation_and_User_Manual.docx` remains alongside Zenvora docs.
   - Root holds 6 gitignored SQLite files (`agent-buffer.db*`, `agent-buffer-new.db*`).
   - `docs/implementation/phase-49/phase-48-handoff.md:106` flags legacy `Hummingbird` naming in `07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` and `ADR-002`.
   - `ui/packages` has `4` matches for `XXX`/`xxx` (`ConnectionsHub.test.tsx:1147`, `integrationCatalog.ts:278,304`, `NotificationsTab.tsx:74`) — all are benign Slack/Teams webhook URL placeholders, **not** debt markers.

### 4.4 Documentation & Tracking Drift (Internal Contradictions)

| Location | Contradiction / Drift |
|---|---|
| `.planning/STATE.md` | **Three conflicting positions in one file:** frontmatter (`:5-18`) says `current_phase: 54`, `status: stabilization_in_progress`, `total_phases: 4, completed_phases: 2, percent: 50`; body (`:28-35`) says `Phase: 19a — AWAITING HUMAN REVIEW`, `status: human_needed`; Session Continuity (`:112-118`) says `Stopped at: Phase 19a planned and verified (6 plans, 5 waves)` and `Execute Phase 54`. |
| `.planning/ROADMAP.md` | Phase `19a` top checkbox is `[ ]` (`:34`) despite `19a-01..07` all `[x]` (`:205-211`); Phase `17` sub-plans `17-01..04` are `[ ]` (`:174-177`) despite Phase `17` `[x]` (`:32`); Phase `25` sub-plans `25-01..05` are `[ ]` (`:67-71`) despite Phase `25` `[x]` (`:65`); Phase `54` sub-plans `54-01..05` are `[ ]` (`:233-237`) despite `5/5` summaries & `54-VERIFICATION.md` (`20/20`). |
| `.planning/REQUIREMENTS.md` | `GW-01..04` are missing (exist only in `ROADMAP.md`); `UTEL-02..04` (`:24-26`) remain `[ ]` despite `ROADMAP.md:38-43` marking Phases `12–15` shipped; `SAAS-04a`/`05a..b` (`:34-35`) remain `[ ]` while Phases `10`/`11` have `PASSED` verifications (and are superseded by v2.5); `P54-01..06` (`:52-57`) remain `[ ]` despite Phase `54` implementation. |
| `docs/validation/engineering-stabilization-report.md` | Line `6` says `22 tracked files modified` (disk currently has **`24`** tracked modified: `881 insertions(+), 184 deletions(-)`); line `72` retains earlier `296 passed` vs line `34`'s `299 passed, 1 failed` before `flows.py` fix. |
| `docs/implementation/phase-49/*.md` | `lite-profile-validation.md:47`, `vertical-slice-report.md:33-34,40`, and `repository-baseline.md` predate `HEAD 8e18c2c` + `ZV-FIX-01..07` (`54` `.json` fixtures on disk vs `47` cited at `54-01` snapshot). |
| Missing `SUMMARY.md` / `VERIFICATION.md` files | `10-01` and `11-01` lack `SUMMARY.md`; Phases `12–15` and `42–44` lack both `SUMMARY.md` and `VERIFICATION.md`; Phase `48` lacks `.planning/.../48-VERIFICATION.md` (lives in `docs/architecture/phase-48/verification-report.md`). |
| `GATE-SIGN-OFF.md:65` | Still cites `39 pre-existing ruff check api errors` (later fixed in `ZV-FIX-02`). |

### 4.5 Uncommitted Working Tree (`174` Entries on `main`)

- **`24` tracked modified files** (`git diff --stat`: `881 insertions(+), 184 deletions(-)`):
  - Planning/docs: `.planning/REQUIREMENTS.md`, `.planning/ROADMAP.md`, `.planning/STATE.md`, `41-VERIFICATION.md`, `51-VERIFICATION.md`, `54-UAT.md`, `AGENTS.md`, `README.md`
  - Code/tests: `api/app/routers/flows.py`, `api/app/routers/topology.py`, `api/tests/{test_alerts,test_dashboards_u13,test_flows,test_incidents_u9,test_topology}.py`, `gateway/internal/ingest/{dlq,dlq_test}.go`, `gateway/internal/jsoningest/{handler,handler_test}.go`, `gateway/internal/sink/parity_test.go`, `scripts/verify-vertical-slice.ps1`, `storage/writer/writer.go`, `ui/packages/mfe-hosts/src/HostDetailView.tsx`, `ui/packages/shell/src/AppShell.test.tsx`
- **`5` untracked non-README paths:**
  - `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-VERIFICATION.md`
  - `docs/validation/` (`engineering-stabilization-report.md`, `real-server-validation-register.md`, and this file)
  - `storage/postgres/migrations/00027_entity_relationships_provenance.sql`
  - `storage/writer/writer_idemp_test.go`
  - `test-results/` (Playwright artifact)
- **`145` untracked `README.md` files:** Directory-level contracts across `agent/`, `ai/`, `api/`, `collectors/`, `connectors/`, `deploy/`, `gateway/`, `mapper/`, `proto/`, `scripts/`, `storage/`, `ui/`.

---

## 5. Recommended Next Execution Sequence

1. **Clean up & commit the stabilization tree:** Re-run full `api/tests/` once after the `flows.py` fix, decide whether to commit or exclude the `145` untracked `README.md` contracts and `test-results/`, reconcile `STATE.md`/`ROADMAP.md`/`REQUIREMENTS.md` contradictions, and decide `api/app/config.py:40` (`flows_ingest: False`) vs `gateway/cmd/gateway/main.go:156`.
2. **Run Linux CI gates (`Register #7`):** Execute `go test -race -count=1 ./...`, `buf lint`/`breaking`/`generate`, `helm lint`/`template` (`standard`/`lite`/`openshift`), Linux `musl`/ARM64 `.deb`/`.rpm` packaging, and Windows WiX MSI signing.
3. **Approve `ADR-004` HA fencing extension (`BLK-01`):** Required before starting Phase 55 `55-04`/`49-18` (`shard/lease.go`).
4. **Execute Phases 55 → 56 → 57** (`15` plans, `18` remaining work packages `49-13..49-18`, `49-22..49-34`).
5. **Execute Real-Server Validation Register (`#1..#9`) & Phase 42 `GATE-SIGN-OFF.md`:** Perform all human security reviews, live Postgres 19 RLS checks, Vault KVv2 rotation, vendor sandboxes, multi-node cluster + `< 30 min` air-gap install, and `1h-500k`/`24h-soak`/`churn-1m` benchmarks on Linux hardware.
6. **Plan & execute Phases 19b → 19c → 20 (plus LDAP/Influx once `GATE-SIGN-OFF.md` is signed).**

---

## 6. Verification Transparency

- **Verified directly in this session (read-only):** `git status --short`, `git log`, `git branch -vv`, `git diff --stat`, directory/file/LOC counts across all 9 subsystems, migration counts (`27` PG / `4` CH), `contracts/v1/` (`17`) & recursive fixture counts (`54`), all `50` `.planning/phases/` dir inventories, `39` `VERIFICATION.md` header statuses, `HUMAN REVIEW` occurrence counts (`1,234`), `ui/packages` `TODO`/`FIXME`/`XXX` scan (`4` URL placeholders), and direct reads of `STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md`, `GATE-SIGN-OFF.md`, `19a-VERIFICATION.md`, `41-VERIFICATION.md`, `54-VERIFICATION.md`, `54-UAT.md`, `engineering-stabilization-report.md`, `real-server-validation-register.md`, `phase-48-handoff.md`, `implementation-backlog.md`, `docs/sizing.md`, `docs/connectors/real-systems-deltas.md`, `docs/deployment/ha-and-airgap-validation.md`, `api/app/config.py:1-60`, and `gateway/cmd/gateway/main.go:135-190`.
- **Attributed to prior reports (NOT re-run here):** `pytest`, `ruff`, `go test`, `vitest`, `npm run lint/build`, `verify-vertical-slice.ps1`, Rust footprint measurements, and live ClickHouse dedup query results.
- **Not run / unavailable locally:** `go test -race`, `buf`, `protoc`, `helm`, Linux packaging, Windows MSI, live vendor sandboxes, multi-node K8s/OpenShift, air-gap `< 30 min` install, `1h-500k`/`24h-soak`/`churn-1m` benchmarks.
