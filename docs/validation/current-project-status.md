# Zenvora — Current Project Status

**Generated:** 2026-12-27  
**Branch / `HEAD`:** `main` @ `5697e75` (`feat(phase-58): add hosted lite packaging, PKI/migrate/agent fixes, bootstrap, runbooks, and UAT [HUMAN REVIEW]`)  
**Overall State:** Core platform, UI overhaul, storage module, canonical architecture, TCO/benchmark tooling, and Hosted Lite pilot packaging are **implemented and committed through Phase 58**. Production/pilot sign-off remains **`DEFERRED_TO_REAL_SERVER_VALIDATION`** (no live Linux VM, TLS cert source, physical switch, or human security reviewer has executed Stage 1/2 or `[HUMAN REVIEW]` gates yet).

> **Note on stale tracking files:** `AGENTS.md:8-10` still states Phases 55–57 are unexecuted and lists `00001..00027` Postgres migrations. `.planning/STATE.md:8,12` still records `state_head: 06ef7ba` with Phase 58 uncommitted. On disk, `HEAD` is `5697e75` (Phases 54–58 committed) and there are **`28`** Postgres migrations (`00001..00028`).

---

## 1. Repository Footprint (Measured on Disk)

| Subsystem | Measured Count | Location |
|---|---|---|
| Rust host agent crates | `5` crates (`agent-buffer`, `agent-core`, `agent-logs`, `agent-metrics`, `agent-transport`) | `agent/crates/` |
| Go modules | `5` modules (`collectors`, `gateway`, `mapper`, `storage`, `tests`) | `*/go.mod` |
| FastAPI routers | `30` router files | `api/app/routers/*.py` |
| UI workspace packages | `15` packages (`design-system`, `shell`, `mfe-admin`, `mfe-alerts`, `mfe-connections`, `mfe-dashboards`, `mfe-hosts`, `mfe-incidents`, `mfe-logs`, `mfe-metrics`, `mfe-overview`, `mfe-service-health`, `mfe-storage`, `mfe-topology`, `mfe-traces`) | `ui/packages/` |
| PostgreSQL migrations | `28` (`00001`..`00028`, latest `00028_grant_goose_db_version_select.sql`) | `storage/postgres/migrations/` |
| ClickHouse migrations | `4` (`00001`..`00004`) | `storage/clickhouse/migrations/` |
| GSD phase directories | `51` directories under `.planning/phases/` (`07`–`58`, excluding `19b`/`19c`/`20`) | `.planning/phases/` |
| Uncommitted local changes | `24` modified files (`22` chmod `100644 => 100755` on `.sh` scripts; `6` with small content diffs in `.gitignore`, `scripts/README.md`, `scripts/test-all.sh`, `scripts/verify-api-e2e.sh`, `scripts/verify-linux-packages.sh`, `tests/bench/agent-footprint-bench.sh`) + `5` untracked items (`ai-workspace/`, `scripts/collect-bench-env.sh`, `scripts/export-release.sh`, `scripts/index-spannercg.sh`, `scripts/start-all.sh`) | `git status -s` |

---

## 2. What We Have Done

### Shipped Milestones & Completed Phases

| Track / Milestone | Phases | Status | Key Deliverables |
|---|---|---|---|
| **v1.0 MVP** | Phases `1`–`6` (`27` plans) | Shipped `2026-12-06` (`.planning/MILESTONES.md:27`) | Contracts & dev stack, Rust host agent + mTLS vertical slice, agentless collectors & alerting, unified topology + ServiceNow CMDB + correlation, self-hosted AI RCA + Dynatrace/ManageEngine + OIDC/SAML/RBAC, multi-output agent + PromQL + Helm + air-gap bundle. |
| **v2.1 Agent Power & Optimization** | Phases `1`–`4` | Shipped `2026-12-06` (`.planning/MILESTONES.md:14`) | Fast/slow cadence split, O(N) process selection, `HUMMINGBIRD_MAX_MEM_MB`/`CPU_PCT` guardrails, expanded Windows/Linux metrics, live SSE push streaming (`agent` → `gateway` → `api` → `ui`). |
| **v2.2 Universal Telemetry & Custom JSON** | Phases `12`–`15` | Implemented `2026-12-06` (`.planning/MILESTONES.md:3`) | Postgres `00006` + `/api/v1/telemetry/*` + 5 vendor presets (incl. Brocade FOS), Go `mapper/` (`gjson` + sandboxed `cel-go`), `gateway/internal/jsoningest`, SSRF-guarded `restapi`/Redfish collector, Rust `local-json` loopback puller. |
| **v2.0 SaaS UI (partial)** | Phases `7`, `8`, `9` | Completed `2026-12-06` (`.planning/ROADMAP.md:54-58`) | Charcoal design system/shell, backend connections & overview API (`00007`), Babylon.js 3D fleet/topology twins. Phases `10`–`11` were later superseded by v2.5. |
| **v2.5 UI/UX Overhaul (`U0`–`U20`)** | Phases `21`–`41` | Completed `2026-12-06`..`2026-12-21` (`.planning/ROADMAP.md:67-120`) | Truth & trust cleanup, task-oriented navigation + `en.json`/`es.json` i18n, onboarding wizards, login/access redesign, Home, Servers & Devices, Metrics, Logs, Alert Rules, Problems & RCA, Service Map, Add Data/Integrations, Admin, Dashboards & Reports, Service Health/SLOs/Capacity, Help & Support, Design System polish, WCAG 2.2 AA & responsive/RTL, E2E/visual/air-gap test specs, Demo Mode & Pitch Kit, SaaS-grade completeness (`00017`). |
| **v2.3 Validation & Hardening (partial)** | Phases `16`, `17`, `18` | Completed `2026-12-18`..`2026-12-20` (`.planning/ROADMAP.md:37-39`) | Stabilization/ADRs/key hierarchy/naming (`zenvora`), Linux packaging (`.deb`/`.rpm`/`.tar.gz`/WiX MSI, `#![forbid(unsafe_code)]`, direct DB sinks removed from `agent/`), real-system connector contracts & platform self-monitoring. |
| **v2.3 Scale & Gateway Design** | Phase `19a` (`7/7` plans) | Executed; `status: human_needed` (`.planning/STATE.md:10,27`) | 6-profile gateway split (`all`/`agent`/`otlp`/`promwrite`/`json`/`live`), Valkey Pub/Sub live relay, per-tenant CPU/rate/body budgets, `live.Hub` backpressure + `550`-client test, OTLP trace slice (`otel_traces`, `/api/v1/traces`, `mfe-traces`), load harness (`tests/load/`) & `docs/sizing.md`. |
| **Storage Module (`S0`–`S4`)** | Phases `43`–`47` | Completed `2026-12-13` (`.planning/ROADMAP.md:130-161`) | Storage ADRs & `00019` migration, Ed25519 signed profile pack loader, Hitachi CM pack + OneView import, onboarding/CSV/credential lifecycle UI, `@hummingbird/mfe-storage` inventory/capacity/paths/access UI. |
| **v3.0 Canonical Architecture (`48`–`53`)** | Phases `48`–`53` | Approved `2026-12-16`..`2026-12-18` (`.planning/ROADMAP.md:166-184`) | Canonical data contracts & conformance fixtures, envelope/`lite` storage migration, SNMP `GetBulk`/traps/syslog & auto-discovery, NetFlow/IPFIX/sFlow + edge pre-agg, deterministic event correlation & storm suppression, capability-aware connector framework & attribute authority. |
| **v3.0 Phase 54 & Stabilization** | Phase `54` (`7/7` plans) | Committed (`6178eef`, `f24793a`, `4cbd153`, `25d03bd`) | `ingest.pb.go` envelope fields `5..9` & `16..17`, DLQ safe dry-run replay, `LiteSink` WAL/spool, Q1/`D-54-02` disabled unspooled Lite `POST /v1/flows` (`gateway/cmd/gateway/main.go:156`), idempotency propagation & ClickHouse dedup, `00027` topology provenance/freshness, `143` validated directory contract `README.md`s. |
| **v3.0 Phase 55** | Phase `55` (`5/5` plans) | Committed (`576ba11`); `55-VERIFICATION.md:4` `human_needed` | Shared `collectors/internal/runtime/`, `sitebuf` WAN buffering with per-tenant quotas + gzip, NetFlow raw preservation & SNMP trap dedup, single-binary Go Site Collector, local lease/fencing HA (`shard/lease.go`). |
| **v3.0 Phase 56** | Phase `56` (`5/5` plans) | Committed (`e4cd2d8`); `56-VERIFICATION.md:4` `human_needed` | Storage recovery, bounded reads, schema compatibility, ops diagnostics (`17/17` must-haves verified on disk). |
| **v3.0 Phase 57** | Phase `57` (`5/5` plans) | Committed (`06ef7ba`); `57-UAT.md:2` `verified_with_deferred_reviews` | TCO CLI, benchmarks, WAN proof, 17-scenario E2E matrix, EGM drift fixes (`6/6` UAT passed locally). |
| **v3.0 Phase 58 (Hosted Lite Pilot Prep)** | Phase `58` (`5/5` plans) | Committed (`5697e75`); `58-UAT.md:2` `verified_local_with_deferred_live_validation` | `B-1`–`B-5` blocker fixes (Valkey RESP2 `AUTH` in `/readyz`, SSE wiring, `compose.hosted-lite.yml`, multi-stage Containerfiles, `zenvora_migrator` + ClickHouse `backups.xml` backup/restore), PKI CLI (`gateway/cmd/pki`), fail-closed `migrate seed` + `bootstrap-hosted`, `scripts/bootstrap-hosted-lite.sh`, deployment guide, EGM drift & Goldfish review reconciled. |

### Latest Recorded Local Verification (Not Re-Run in This Session)

Quoted from `.planning/phases/58-hosted-deployment-pilot-readiness/58-UAT.md:28-76` and `docs/validation/phase-58-pilot-report.md:40-78` (on baseline `06ef7ba` / Phase 58 execution):

- **Phase 58 UAT:** `7` passed, `2` exceptions (`S6`, `S8`), `4` deferred (`OQ-1..OQ-4`, Stage 1, Stage 2a/2b/2c, `[HUMAN REVIEW]`).
  - `go -C gateway test -count=1 ./cmd/pki/... ./internal/live/...` → exit `0`
  - `go -C storage test -count=1 ./cmd/migrate/...` → exit `0`
  - `cargo test --manifest-path agent\Cargo.toml -p agent-core` → `13 passed; 0 failed`
  - `pytest` (`test_health_probe_valkey.py`, `test_gateway_sse_relay.py`, `test_workspace_status_u15.py`) → `37 passed, 2 warnings`
  - `S1` (`scripts/verify-vertical-slice.ps1`) → exit `0` (PG `28`, CH `4`, `metrics_samples=966`, agent binary `2.82 MB <= 7.00 MB`, idle RSS `7.97–7.98 MB <= 10.00 MB`, UI build `1440` modules)
  - Multi-stage Containerfile builds (`migrate`, `gateway`, `api`, `ui`) + Caddyfile validation → exit `0`
  - Postgres `zenvora_migrator` dump/restore (`89/89` tables, `7` tenants) + `zenvora_app` RLS dump block (`exit 1`) + ClickHouse `BACKUP`/`RESTORE` scratch drill → passed locally

---

## 3. What Is Remaining

### A. Immediate Local / Quick Exceptions

1. **`S6` — Phase 48 contract conformance (`test_phase48_conformance.py`):** `EXCEPTION_PENDING_PACKAGE_APPROVAL` — `jsonschema>=4.23.0` (pinned in `api/requirements-dev.txt:4`) is not installed in `api/.venv` (`docs/validation/phase-58-pilot-report.md:41`). Needs explicit approval to `pip install`, then re-run.
2. **`S8` — Newman API E2E latency flake (`scripts/verify-api-e2e.ps1`):** `95/95` pytest and `67/67` HTTP requests passed, but `1/264` assertion failed (`661ms` vs `<500ms` on `"03 Hosts / Agents / Fleet / List Hosts (Tenant A)"`; avg `83ms`, `docs/validation/phase-58-pilot-report.md:42`). Re-run on target Linux VM.
3. **Uncommitted local workspace changes:** Review/commit or discard the `24` modified files (mostly `.sh` executable bits from Linux checkout) and `5` untracked scripts under `scripts/`.
4. **Stale documentation cleanup:**
   - Update `AGENTS.md:8-10` (still says Phases 55–57 unexecuted, `00001..00027` migrations) and `.planning/STATE.md` / `.planning/ROADMAP.md` checkboxes for Phases 54–58.
   - `gateway/cmd/pki/README.md` still lists pre-`58-02` flags (`docs/validation/phase-58-pilot-report.md:102`).
   - `scripts/export-release.ps1:240` reference checked in `58-UAT.md:54` (already fixed to include `--allow-dev-seed`); verify `scripts/export-release.sh` parity if used.
   - `deploy/airgap/build-bundle.sh` still assumes per-subdir Dockerfiles rather than `deploy/containers/Containerfile.*` repo-root contexts (`docs/validation/phase-58-pilot-report.md:103`).
   - `npm ci` in `Containerfile.ui` reported `2 high severity vulnerabilities` in the existing lockfile (`docs/validation/phase-58-pilot-report.md:105`).
5. **Deferred code follow-ups:**
   - `FlowsColdArchiver` unsigned S3 `PUT` defect — must be fixed before certifying **Standard** profile (Kafka + SeaweedFS) (`docs/validation/phase-58-pilot-report.md:97`).
   - `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false` default) tracked as follow-up (`.planning/STATE.md:89`).
   - `U8-08` Alert Escalation explicitly deferred in Phase 29 (`.planning/ROADMAP.md:89`).
   - `hitachi-configuration-manager` pack remains `experimental` pending live Hitachi array validation (`.planning/ROADMAP.md:145`).

### B. Phase 58 Live Pilot Prerequisites (`OQ-1`–`OQ-4`, Stage 1 & Stage 2)

All currently `DEFERRED_TO_REAL_SERVER_VALIDATION` (`docs/validation/phase-58-pilot-report.md:88-96`, `docs/validation/real-server-validation-register.md:62-68`):

- **`OQ-1`:** Provision target Linux VM (`>= 4 GiB` RAM, distro, runtime, FQDN/IP).
- **`OQ-2`:** Choose browser TLS certificate source for `:443` (public ACME vs private CA).
- **`OQ-3`:** Provide Stage 2b switch access & SNMP capabilities (model, Fabric OS, SNMPv2c/v3).
- **`OQ-4`:** Assign named human security reviewer for `HOSTED_LITE_BLOCKER` sign-offs.
- **Stage 1 (`HOSTED_READY`):** Run `scripts/bootstrap-hosted-lite.sh` on the live Linux VM, verify `ss -tlnp` firewall boundary (`:443`/`:9443` only), internal `/readyz` `200` + external block, non-superuser `zenvora_app` RLS isolation (`0` cross-tenant rows), `compose down && up -d` persistence, and live `backup-hosted-lite.sh` → `restore-hosted-lite.sh` drill with mTLS reconnect.
- **Stage 2a/2b/2c (`PILOT_VALIDATED`):** Real Linux host `zenvora-agent` mTLS + outage buffer/replay (`2a`); real SNMP/Brocade switch `zenvora-site-collector` Tier 0/1/2 + `sitebuf` WAN replay (`2b`); operator HTTPS UI login, SSE `<= 2s`, and alert fire/clear cycle (`2c`).

### C. `[HUMAN REVIEW]` Security Gates & Real-Server Validation Register

None of the `[HUMAN REVIEW]` gates are approved (`docs/validation/real-server-validation-register.md:21-40`). **Hosted Lite blockers** (`HOSTED_LITE_BLOCKER`):
- Row `#1`: Phase 42 gates `G0-1..G0-7` (`42-04-PLAN.md` awaiting human sign-off)
- Row `#2a`: Single-node `live.Hub` + bearer auth
- Row `#3a`: `ADR-001` trust boundary / `SEC-11` agent isolation
- Row `#3b`: `ADR-002` mTLS / Ed25519 signing / `gateway/cmd/pki/main.go`
- Row `#4`: Phase 41 migration `00017` grants & `FORCE ROW LEVEL SECURITY`
- Row `#6`: Phase 54 topology RLS (`00027`) & DLQ redaction/replay permissions
- Row `10a`: Phase 55 security/architecture sign-off (`T-55-01, 02, 03, 06, 08, 09, 10`)
- Row `10c`: `deploy/storage-collector/zenvora-site-collector.service` systemd validation
- Row `10f`: Live WAN outage soak test (`sitebuf`)
- Plus `storage/cmd/migrate/main.go` (`58-03` fail-closed seed/bootstrap CLI)

**Deferred non-blockers for Hosted Lite** (required for full Enterprise/GA release):
- Row `#2b`: Multi-pod Valkey relay / 500+ SSE clients / OTLP traces
- Row `#3c` (`ADR-008` N-1/N-2 envelope dual-accept), `#3d` (`ADR-012` TTL/cold tiering/DR), `#3e` (`ADR-015` deployment topology review)
- Row `#5`: Phase 46 storage RBAC, Vault/OpenBao KVv2 rotation, SSRF, 3-failure lockout
- Row `#7`: Linux 64-bit CI (`go test -race ./...`, `buf lint`/`breaking`/`generate`, `helm lint`/`template`, Linux `musl`/ARM64 `.deb`/`.rpm`, WiX v4 MSI + Authenticode) + POSIX `0600`/`0644` assertions for `pki` & `migrate` tests
- Row `#8`: Live vendor sandboxes/appliances (ServiceNow, Dynatrace, ManageEngine, Hitachi VSP/Ops Center, Redfish/ONTAP)
- Row `#9`: Multi-node Kubernetes/OpenShift, `< 30 min` disconnected air-gap install, chaos failover/DR, `500k` MPS `1h` + `24h` soak + `1M` series churn
- Row `10b` (`collectors` Linux `-race`), `10d` (`linux/arm64` runtime), `10e` (multi-node distributed `LeaseStore` split-brain HA failover)

### D. Future / Unstarted Roadmap Phases

From `.planning/ROADMAP.md:41-42,61-63,121-126`:
- **Phase 42 (`42-04-PLAN.md`):** Close `VER-01` human sign-off package for `G0-1..G0-7` (gates `LDAP-01` & `INF-01`).
- **Phase 19b (`v2.3` Step 5b):** ClickHouse/Kafka/Postgres HA, chaos, backup/restore & upgrade drills, N-1/N-2 Postgres/ClickHouse matrix, PromQL conformance.
- **Phase 19c (`v2.3` Step 6):** RCA/correlation/LLM evals, external pen test, licensing, support bundle, admin lifecycle, coverage/API/UI load tests, independent human verification.
- **Phase 20 (`v2.4` Differentiators):** Change correlation, approval-gated ITSM write-back, SLOs & capacity extensions (strictly queued after `v2.3` Steps 1–4 & validation).
