---
gsd_state_version: "1.0"
milestone: "v2.3 / v3.0 (parallel)"
milestone_name: "Validation, Hardening & Gap Closure (v2.3) + Canonical Architecture & TCO (v3.0)"
current_phase: "19a (v2.3) / 62 (v3.0)"
current_phase_name: "Phase 19a (Scale & Gateway Design — human_needed) | Phase 62 (Dashboards v2 Drift Closure & Review Fixes — committed & pushed at aae43f4, 7/7 wiring drifts + 31/31 review findings closed)"
status: phase_62_pushed_pending_live_stack_uat
stopped_at: "Phases 61 & 62 + 31/31 code-review fixes committed & pushed (159786f, 5c9e1a2, aae43f4); verified 6/6 znv OK, 136/136 pytest, 46/46 Vitest, 0 MFE violations, tsc+i18n exit 0; live stack UAT pending; HR-D1..HR-D9 NOT REVIEWED"
last_updated: "2026-12-31T09:20:00Z"
last_activity: 2026-12-31
last_activity_desc: "Fixed 31/31 Critical+Warning code-review findings (61-REVIEW.md), committed & pushed Phases 61-62 (159786f..aae43f4), synced STATE.md & ROADMAP.md"
state_head: aae43f4
progress:
  v2_3_phase_19a: "7/7 plans executed, status: human_needed"
  v2_3_phase_19b: "5/5 plans executed, status: human_needed (uncommitted; CI matrix & live cluster drills deferred)"
  v2_3_phase_19c: "5/5 plans executed, status: human_needed (uncommitted; EGM-reviewed & resolved; CI/human/external gates & PLAT-14 wiring / PLAT-15..16 deferred)"
  v2_4_phase_20: "6/6 plans executed, status: human_needed (uncommitted; EGM-reviewed & resolved; 92/92 pytest, ruff & docs-link checks pass; [HUMAN REVIEW] & live DB/connector gates deferred)"
  v3_0_phase_54: "7/7 plans executed (54-01..54-07), committed (6178eef, f24793a, 4cbd153, 25d03bd)"
  v3_0_phase_55: "committed (576ba11); human/real-server reviews deferred (merged into register rows 10a..10f)"
  v3_0_phase_56: "committed (e4cd2d8); human/real-server reviews deferred"
  v3_0_phase_57: "committed (06ef7ba); UAT 6/6 pass (verified_with_deferred_reviews); Stage 1 S1/S6/S8 re-run under Phase 58 Gate 0"
  v3_0_phase_58: "committed (5697e75); 5/5 plans + 58-UAT.md (7/7 local pass; Stage 1/2 VM & pilot DEFERRED_TO_REAL_SERVER_VALIDATION)"
  v3_0_phase_59: "committed (7d5971b); 4 plans on disk (59-01..59-04, no SUMMARY.md); [HUMAN REVIEW] deferred"
  v3_0_phase_60: "5/5 plans executed & committed (9586457..de4e111); 60-UAT.md automated 4/4 pass, live stack UAT pending; [HUMAN REVIEW] deferred on 4bcdecc & c9c7ac7"
  v3_0_phase_61: "6/6 plans + 61-REVIEW.md fixes committed & pushed (159786f, 5c9e1a2, aae43f4); 61-VERIFICATION.md & 61-UAT.md automated pass, live stack UAT pending; HR-D1..HR-D9 NOT REVIEWED"
  v3_0_phase_62: "3/3 plans + 31/31 review fixes committed & pushed (159786f, 5c9e1a2, aae43f4); 7/7 wiring drifts closed; 136/136 pytest, 46/46 Vitest, 6/6 znv OK"
---

# Project State

## Project Reference

See: `.planning/PROJECT.md` (updated 2026-12-05)

**Core value:** Deliver accurate, deterministic-first topology correlation and root-cause analysis across hybrid agent, agentless, and CMDB/monitoring sources inside the customer's own network — starting from a sub-10 MB Rust host agent and high-throughput Go/ClickHouse ingestion pipeline.
**Current focus (parallel tracked states per `D-54-06`):**
- **`v2.3` — Phase 19a (Scale & Gateway Design):** `7/7` plans executed (`19a-01..07`), `status: human_needed` (pending `[HUMAN REVIEW]` security gates, Linux CI/target-hardware runs, and commit).
- **`v3.0` — Phase 54 (Stabilization Closeout `ZV-FIX-01..07`):** `7/7` plans executed (`54-01..54-07`), `status: stabilization_closeout_complete` — awaiting human review & approval of the 4-commit split in [docs/validation/stabilization-closeout-report.md](../docs/validation/stabilization-closeout-report.md) before starting Phase `55`. Working-tree file counts are maintained solely in `docs/validation/stabilization-closeout-report.md`.

## Current Position

- **Baseline `HEAD`:** `aae43f4` (`docs(planning): record Phases 61-62 plans, EGM review, drift closure, and code review`) on `main` (in sync with `origin/main`).
- **`v2.3` Track — Phase 19a (Scale & Gateway Design):** `7 of 7` plans executed (`19a-01..07`; `23/23` must-haves verified); `Status: human_needed` (see `19a-VERIFICATION.md`).
- **`v2.4` Track — Phase 20 (Enterprise Differentiators):** `6 of 6` plans executed (`20-01..20-06`); `92/92` pytest, `ruff`, and `docs/README.md` (`41` links) pass; `Status: human_needed` (see `20-VERIFICATION.md`; `[HUMAN REVIEW]` & live DB/connector gates deferred; uncommitted).
- **`v3.0` Track — Phase 54 (Stabilization Closeout):** Committed (`6178eef`, `f24793a`, `4cbd153`, `25d03bd`).
- **`v3_0` Track — Phase 55 (Site Collector & WAN Edge):** Committed (`576ba11`); 6 `[HUMAN REVIEW]` items (`T-55-01..10`) merged into `docs/validation/real-server-validation-register.md` rows `10a..10f` (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
- **`v3.0` Track — Phase 56 (Storage Reliability):** Committed (`e4cd2d8`); human/real-server reviews deferred.
- **`v3.0` Track — Phase 57 (TCO Benchmarks, E2E & Release Gate):** Committed (`06ef7ba`); `57-UAT.md` `6/6` passed (`verified_with_deferred_reviews`).
- **`v3.0` Track — Phase 58 (Hosted Deployment & Pilot Readiness):** Committed (`5697e75`); `5 of 5` plans executed (`58-01..58-05`); `58-UAT.md` completed (`verified_local_with_deferred_live_validation`: `7` local checks `pass`, `2` exceptions [`S6`, `S8`], `4` deferred -> `DEFERRED_TO_REAL_SERVER_VALIDATION`).
- **`v3.0` Track — Phase 59 (Agent Enrollment Bootstrap & Installer):** Committed (`7d5971b`); `4` plans on disk (`59-01..59-04`, no `SUMMARY.md` files); `[HUMAN REVIEW]` required for enrollment tokens & sub-CA CSR signing (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
- **UI Workspace Migration:** Committed (`99c81bd`) — migrated frontend to Turborepo + Bun workspaces with `@zenvora/styles` and Next.js web app.
- **`v3.0` Track — Phase 60 (Dashboards v2 — Phase A):** `5 of 5` plans executed & committed (`9586457..de4e111`, `60-01..60-05-SUMMARY.md`); `[HUMAN REVIEW]` deferred on `4bcdecc` (kiosk `token_meta`/URL stripping) and `c9c7ac7` (batched query tenant cache keys). Live stack UAT tracked in `60-UAT.md`.
- **`v3.0` Track — Phase 61 (Dashboards v2 — Phase B):** `6 of 6` plans + `61-REVIEW.md` fixes committed & pushed (`159786f`, `5c9e1a2`, `aae43f4`); `6/6` `.znv` OK, `136/136` pytest, `46/46` Vitest, `0` MFE violations, `tsc` + `i18n` exit `0`. Live stack UAT pending (`61-UAT.md`); `HR-D1..HR-D9` `[HUMAN REVIEW]` **NOT REVIEWED**.
- **`v3.0` Track — Phase 62 (Dashboards v2 — Drift Closure & Review Fixes):** `3 of 3` plans + `31/31` Critical+Warning findings (`61-REVIEW.md`) committed & pushed (`159786f`, `5c9e1a2`, `aae43f4`); `7/7` live wiring drifts closed (`12` `Info` items deferred).
- **Last activity:** 2026-12-31 — Fixed `31/31` Critical+Warning findings from `61-REVIEW.md`, committed & pushed Phases 61–62 (`159786f`, `5c9e1a2`, `aae43f4`), and synced `.planning/STATE.md` & `.planning/ROADMAP.md`.

## Performance Metrics

**Velocity:**
- Total plans completed: 35
- Average duration: ~10m
- Total execution time: 4.4 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|---|---|---|---|
| 1 | 3 | 3 | ~14m |
| 2 | 5 | 5 | ~17m |
| 3 | 5 | 5 | ~9m |
| 4 | 5 | 5 | ~9m |
| 5 | 5 | 5 | ~6m |
| 6 | 4 | 4 | ~8m |
| 17 | 4 | - | - |
| 18 | 4 | - | - |

**Per-Plan Metrics:**

| Plan | Duration | Tasks | Files |
|---|---|---|---|
| Phase 02 P01 | 14m | 3 tasks | 13 files |
| Phase 02 P02 | 10m | 3 tasks | 16 files |
| Phase 02 P03 | 5m | 3 tasks | 11 files |
| Phase 02 P04 | 38m | 3 tasks | 10 files |
| Phase 02 P05 | 17m | 2 tasks | 4 files |
| Phase 03 P01 | ~9m | 3 tasks | 13 files |
| Phase 03 P02 | 5m | 3 tasks | 19 files |
| Phase 03 P03 | 7m | 3 tasks | 19 files |
| Phase 03 P04 | ~10m | 3 tasks | 20+ files |
| Phase 03 P05 | ~15m | 3 tasks | 8 files |
| Phase 04 P01 | ~5m | 3 tasks | 11 files |
| Phase 04 P02 | ~5m | 3 tasks | 9 files |
| Phase 04 P03 | ~5m | 3 tasks | 10 files |
| Phase 04 P04 | ~5m | 3 tasks | 17 files |
| Phase 04 P05 | ~27m | 3 tasks | 5 files |
| Phase 05 P01 | ~6m | 3 tasks | 18 files |
| Phase 05 P02 | ~6m | 3 tasks | 10 files |
| Phase 05 P03 | ~5m | 4 tasks | 10 files |
| Phase 05 P04 | ~5m | 3 tasks | 19 files |
| Phase 05 P05 | ~10m | 3 tasks | 5 files |
| Phase 06 P01 | ~15m | 3 tasks | 11 files |
| Phase 06 P02 | ~5m | 3 tasks | 7 files |
| Phase 06 P03 | ~6m | 3 tasks | 15 files |
| Phase 06 P04 | ~6m | 3 tasks | 11 files |

## Accumulated Context

### Active Closeout Decisions (Phase 54 — 2026-12-22)

- **`D-54-02` (Q1 / Option 2):** Disabled unspooled Lite `POST /v1/flows` in `gateway/cmd/gateway/main.go:156` (superseding the Lite `FlowsWriter` clause of `P54-03`) so runtime behavior matches `api/app/config.py:40` (`flows_ingest: False`). Replaced the blind `specs[0]` fallback with `mountFlowsHandler` gated on `lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr`. Retained `ingest.NewLiteFlowsHandler` unmounted (comment-only).
- **`D-54-04` (No-commit safety):** Zero `git commit`, `git push`, `git clean`, `git reset`, `.gitignore` edits, or destructive file deletions executed during closeout.
- **`D-54-06` (Closeout policies):** Parallel `v2.3` (`19a`: `7/7`, `human_needed`) + `v3.0` (`54`: stabilization closeout) state; single count source in `docs/validation/stabilization-closeout-report.md`; `145` untracked directory `README.md` contracts audited (outliers triaged out of `Commit 4`); `test-results/.last-run.json` preserved as `Excluded` (root `/test-results/` `.gitignore` entry deferred as follow-up); `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false`) deferred as follow-up.

### Historical Shipped Decisions (v1.0–v2.1 — preserved verbatim)

- Contracts first (Phase 1) + vertical slice (Phase 2) before horizontal expansion (`init.md:360`).
- ClickHouse `Gorilla`+`ZSTD` for float gauges, `Delta`+`ZSTD` for timestamps/counters; no `LowCardinality` on `series_id`/`host_id`.
- Podman (`podman compose`) for local dev; `npm` for `ui/`.
- Vertical MVP (`**Mode:** mvp`) phase structure selected during project initialization (mapped Phase 0–5 from `hummingbird-e2e-plan.md` to GSD Phases 1–6).
- Phase 1: Excluded `RPC_REQUEST_RESPONSE_UNIQUE`, `RPC_REQUEST_STANDARD_NAME`, `RPC_RESPONSE_STANDARD_NAME` in `proto/buf.yaml`; separated `hummingbird_migrator` (`BYPASSRLS`) and `hummingbird_app` (`NOBYPASSRLS`) in Postgres; mounted `pgdata` at `/var/lib/postgresql:Z` for PG 19.
- Phase 2: Swapped `agent-metrics` `MetricsSource` to Win32 `GetSystemTimes` + `GlobalMemoryStatusEx` / Linux `/proc/stat` + `/proc/meminfo` (2.51 MB release binary, 7.05 MB idle `WorkingSet64`); bound mTLS SPIFFE SAN URI `spiffe://hummingbird/tenant/<uuid>/host/<host_id>`; added `resolve_api_token(TEXT)` `SECURITY DEFINER` + `set_config('app.tenant_id', ..., true)` in Postgres; standardized `ui/` on React 19 + Vite 8 + ECharts 6 + `@microsoft/fetch-event-source`.
- Phase 3: Reused `ring 0.17.14` for Ed25519 self-update verification and gated `wasmi 2.0.5` behind `wasm-checks` (`2.55 MB` default release binary); added `collectors/` (SNMP, WinRM, SSH, K8s, Cloud) with Vault KVv2 + FNV-1a sharding; added ClickHouse `logs`/`events`, Postgres `webhook_targets` RLS + `list_active_tenant_ids()`, SSRF-safe webhook evaluator; expanded `ui/` into npm-workspaces StyleX + Redux Toolkit `combineSlices` MFE console (`mfe-metrics`, `mfe-hosts`, `mfe-logs`, `mfe-alerts`, `mfe-incidents`); verified `91,737.41 metrics/sec` across 1,000 hosts with zero-drop restart (`200k==200k`) and `6/6` cross-tenant isolation.
- Phase 4: Added OTel-aligned `connectors/canonical/` and read-only `connectors/servicenow/` (`sys_updated_on` watermark + webhook + `MockServiceNowServer` + FQDN/hostname/IP host merge under RLS); added `gateway/` `DualAuthenticator` (mTLS SPIFFE SAN or SHA-256 Bearer via `resolve_api_token`), OTLP gRPC (`:4317`)/HTTP (`:4318`), and Snappy + `protowire` Prometheus `/api/v1/write`; added Postgres `00004_topology_correlation.sql` (`incident_alerts`, `connector_watermarks` with `FORCE ROW LEVEL SECURITY`), 5m + 2-hop BFS `ai/correlation/`, `api/app/routers/topology.py`, and `@hummingbird/mfe-topology` (`cytoscape@3.35.0`) at `#/topology`; verified `35/35` pytest, `gateway/` `go test ./...`, `ui/` build (`668` modules), and live Compose E2E (`100` alerts -> `2` incidents, `100` `incident_alerts` evidence rows).
- Phase 5: Added Postgres `00005_rca_resolution_enterprise.sql` (`rca_results`, `entity_source_records`, `entity_merge_links`, `entity_resolution_candidates`, `sso_providers` with `FORCE ROW LEVEL SECURITY` + `trg_audit_logs_immutable`); added read-only `connectors/dynatrace/`, `connectors/manageengine/`, and weighted `connectors/resolution/` (`1.0/0.90/0.85/0.65`, `servicenow > dynatrace > manageengine > agent`); added deterministic upstream BFS + ClickHouse z-score/EWMA `ai/rca/` and PII-masked, citation-verified `ai/llm/` (`VLLMProvider`, `OllamaProvider`, `DeterministicTemplateProvider`, `pgvector` HNSW); added OIDC RS256/ES256 JWT/JWKS + SAML 2.0 XML-DSig (`defusedxml` + `cryptography`), 4-role RBAC, `append_audit_log`, and `rca`/`resolution`/`enterprise` routers; added `AiEvidenceDrawer` (`mfe-incidents`) and `@hummingbird/mfe-admin` (`#/admin`); verified `55/55` pytest, `9/9` vitest, `675`-module Vite build, `rls_test.go` (6/6 live), and offline Compose E2E (`verify-phase5-ai-enterprise.ps1`).
- Phase 6: Added `dest_id`-partitioned SQLite WAL queues in `agent-buffer` and async `OutputSink` trait in `agent-transport` (default `native-grpc`/`file`/`syslog`/`http` via `hyper` + `tokio-rustls`; opt-in `otlp`, `prom-remote-write` via `snap`, `kafka` via pure-Rust `rskafka`), preserving `2.7 MB` release binary / `7.65 MB` idle `WorkingSet64`; added pure-Python PromQL lexer/parser/compiler (`api/app/promql/`, `api/app/routers/promql.py`) routing to `metrics_samples`/`metrics_1m`/`metrics_5m`/`metrics_1h` with `tenant_id` binding (`27 passed`); added single Helm chart (`deploy/helm/hummingbird/`) for `standard` (Strimzi KRaft), `lite` (no Kafka), and `openshift` (`restricted-v2`) validated via `alpine/helm`; added `deploy/airgap/` bundle builder + CycloneDX 1.5 SBOM + `install-airgap.sh`, `--duration`/`--target-rps` soak mode in `tests/load/` (`6/6` Go tests), and `.github/workflows/ci.yml` Helm/air-gap/all-features gates.
- v2.1 Agent Power & Optimization (2026-12-06): Split fast (10s) vs. slow (60s process/service) cadences and switched top-N process scan to O(N) `select_nth_unstable_by` without pre-truncate `String` allocations; enforced `HUMMINGBIRD_MAX_MEM_MB` (default `10`) & `HUMMINGBIRD_MAX_CPU_PCT` (default `2.0`) via `self_rss_bytes()`; added Windows (`GetDiskFreeSpaceExW`, `GetIfTable2`) and Linux (`/proc/loadavg`, `/proc/net/dev`) host metrics (`2.73 MiB` default binary); added optional feature-flagged `clickhouse-http` (`RowBinary` + UUIDv5) and `postgres` (`pgwire` v3 + MD5) sinks (`2.76 MiB` binary, zero new crates); added `gateway/` `live.Hub` + `live.TapSink` (`/v1/live/stream`), `api/` `/api/v1/metrics/stream?source=gateway` relay with ClickHouse fallback, and `ui/` `Live Push` toggle + new metric selectors.

### Pending Todos

- Review and approve the mutually exclusive 4-commit split (keeping `Commit 1 + Commit 2` as a single compile/revert unit) in `docs/validation/stabilization-closeout-report.md` before starting Phase `55`.
- Resolve deferred follow-ups listed in `docs/validation/stabilization-closeout-report.md` (adding `/test-results/` to `.gitignore`, evaluating `storage/cmd/writer/main.go:39-43` `ZENVORA_FLOWS_ENABLED=false` default, `README.md:44`'s `6` cross-subsystem bugs, and the `2` flagged `README.md` outliers).
- Execute all `9` numbered items (`13` rows including `3a–3e`) in `docs/validation/real-server-validation-register.md` during real-server validation (`DEFERRED_TO_REAL_SERVER_VALIDATION` — zero approvals forged).
- Historical v1.0 note (preserved): target-cluster soak (`24h` at `500k metrics/sec`) and disconnected `k3s`/`k8s` install timing (`< 30 min`) remain ready for target cluster hardware.

### Blockers/Concerns

- Local Windows host lacks `helm`, `buf`/`protoc`, `pnpm`, and 64-bit MinGW `gcc` (for Go `-race`); `ui/` standardizes on `npm`, `-race` runs in Linux CI (`.github/workflows/ci.yml`), and Helm validation runs via `docker.io/alpine/helm:latest` or Linux CI.
- All `[HUMAN REVIEW]` and real-server gates remain `DEFERRED_TO_REAL_SERVER_VALIDATION` (`docs/validation/real-server-validation-register.md`).

## Session Continuity

Last session: 2026-12-22T00:32:00Z
Stopped at: Stabilization closeout complete (Plans 54-06 & 54-07; HEAD 8e18c2c + uncommitted working tree)
Resume file: docs/validation/stabilization-closeout-report.md

## Operator Next Steps

1. Review `docs/validation/stabilization-closeout-report.md` (exact counts, Plan `54-06` test results, `145` `README.md` audit, `7`-report verification freshness matrix, and `5`-bucket commit split).
2. Explicitly approve (or adjust) the 4-commit split (`Commit 1 + Commit 2` as one compile/revert unit, `Commit 3`, `Commit 4`; leave `Excluded` uncommitted).
3. After commit approval, decide whether to execute Phase `55` (and track remaining `v2.3` Phase `19a` `human_needed` + `real-server-validation-register.md` gates separately).
