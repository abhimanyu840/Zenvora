# Requirements: Hummingbird — Active & Queued Milestones

**Baseline Commit:** `85e4df2` + uncommitted Phase 12  
**Superseding Spec:** [01-improvements.md](file:///c:/Users/abhim/code_playground/Hummingbird/ai-workspace/prompts/specs/01-improvements.md)

---

## Priority 1 — Active: `v2.3 Validation & Hardening` (Phases 16–19)

- **Housekeeping (`HK-01..07`):** Human-review & commit Phase 12 (`HK-01`), rewrite `AGENTS.md` (`HK-02`), single `make test` entry point (`HK-03`), Linux x86_64/aarch64 + Windows CI matrix with `go test -race` (`HK-04`), portable bash/Python E2E scripts (`HK-05`), pinned deps + `cargo audit`/`govulncheck`/`pip-audit`/`npm audit` (`HK-06`), and "Hummingbird" trademark/registry check (`HK-07`).
- **Scale & Performance (`SCALE-10..17`):** Linux load harness (`SCALE-10`), stage-by-stage bottleneck report (`SCALE-11`), tuning for 100k+ ClickHouse batch inserts (`SCALE-12`), 1h sustained `500k metrics/sec` zero-loss run (`SCALE-13`), 24h soak (`SCALE-14`), 1M+ active series churn (`SCALE-15`), `p95 < 1s` query budget (`SCALE-16`), and `docs/sizing.md` (`SCALE-17`).
- **HA, DR & Cluster Validation (`HA-01..10`):** Multi-node `k3s` & `k8s`/`RKE2`/OpenShift Helm install (`HA-01`), ClickHouse 2+ replicas (`HA-02`), 3-broker Kafka KRaft HA (`HA-03`), Postgres CNPG/Patroni HA (`HA-04`), stateless >=2-replica rolling upgrades (`HA-05`), chaos tests (`HA-06`), backup/restore drill (`HA-07`), N -> N+1 upgrade drill (`HA-08`), disconnected air-gap install `< 30 min` (`HA-09`), and N-1/N-2 DB version matrix (`HA-10`).
- **Security Hardening (`SEC-10..23`):** Replace hand-rolled SAML (`SEC-10` **[HUMAN REVIEW]**), remove/isolate agent direct DB sinks (`SEC-11` **[HUMAN REVIEW]**, `SEC-12`), connect-time collector SSRF defense (`SEC-13` **[HUMAN REVIEW]**), `cel-go` sandbox limits (`SEC-14` **[HUMAN REVIEW]**), signed exec/WASM configs (`SEC-15` **[HUMAN REVIEW]**), key rotation/revocation (`SEC-16` **[HUMAN REVIEW]**), short-lived single-use enrollment tokens (`SEC-17`), full cross-tenant isolation proof (`SEC-18`), secrets hygiene + `gitleaks` (`SEC-19`), container/cosign/SBOM hardening (`SEC-20`), gateway/API rate limits (`SEC-21`), external pen test (`SEC-22`), and `docs/threat-model.md` (`SEC-23`).
- **Agent Packaging & Linux Footprint (`AGT-10..20`):** `.deb`/`.rpm`/tarball + systemd (`AGT-10`), Windows MSI + Authenticode signing (`AGT-11`), real Linux distro/musl/ARM64/glibc testing (`AGT-12`), Linux RSS/CPU benchmarks (`AGT-13`), reproducible competitor comparison (`AGT-14`), canary auto-update + rollback (`AGT-15`), CI footprint gate `<= 7 MB` / `<= 10 MB` (`AGT-16`), disk-full/corrupt-SQLite buffer tests (`AGT-17`), agent self-observability (`AGT-18`), fleet management UI/API (`AGT-19`), and `local-json` limits (`AGT-20`).
- **Real-World Connectors (`CONN-10..17`):** Real ServiceNow PDI (`CONN-10`), Dynatrace trial (`CONN-11`), ManageEngine trials (`CONN-12`), Redfish/ONTAP/Cisco/Arista simulators (`CONN-13`), sanitized fixture contract tests (`CONN-14`), connector/mapping versioning (`CONN-15`), labeled entity-resolution precision/recall evaluation (`CONN-16`), and vendor rate-limit/licensing review (`CONN-17`).
- **AI, Correlation & RCA Accuracy (`AI-10..19`):** Fault-injection test bed (`AI-10`), top-1/top-3 RCA evaluation harness in CI (`AI-11`), correlation over/under-merge tuning (`AI-12`), noise-reduction ratio (`AI-13`), LLM faithfulness/citation tracking (`AI-14`), pinned air-gapped model ops (`AI-15`), evidence UX + "mark wrong" feedback (`AI-16`), validated tenant-scoped AI query guardrails (`AI-17`), no unmeasured AI claims (`AI-18`), and AI cost/GPU sizing observability (`PLAT-19`).
- **Platform Completeness (`PLAT-10..18`):** Platform self-monitoring dashboards/alerts (`PLAT-10`), `docs/promql-support.md` + Prometheus test suite (`PLAT-11`), Grafana datasource compatibility (`PLAT-12`), per-tenant retention & S3 cold tiering (`PLAT-13`), cardinality limits (`PLAT-14`), alerting maturity: silencing/maintenance/escalation/flap (`PLAT-15`), PagerDuty/Jira/Slack/Teams/syslog (`PLAT-16`), full docs (`PLAT-17`), and single tagged release pipeline (`PLAT-18`).

---

## Priority 2 — Paused Until `v2.3` Complete: `v2.2 Universal Telemetry` (Phases 12–15)

- [x] **UTEL-01 (Mapping Profiles & Control Plane):** Postgres `00006_universal_telemetry.sql` + FastAPI `/api/v1/telemetry/*` + 5 starter presets (completed 2026-12-06; pending `HK-01` human review & commit).
- [ ] **UTEL-02 (Go Mapping Engine & JSON Push Gateway + `SEC-14`):** `GJSON` + sandboxed `cel-go` (cost/recursion/timeout limits, fuzz tests, engine-enforced `<=16` labels / `<=128` bytes) + `POST /api/v1/ingest/json` on `gateway/` `:4318`.
- [ ] **UTEL-03 (Universal `restapi` / Redfish Collector + `SEC-13` + `CONN-13`):** Connect-time SSRF defense, Auth Flow Runner, Pagination Runner (capped at 100 pages), FNV-1a sharding, dynamic reload, and Redfish/ONTAP/Switch simulator verification.
- [ ] **UTEL-04 (Rust Host Agent `local-json` Puller + `AGT-20`):** Opt-in `local-json` (`127.0.0.1` only, `<= 1 MiB`, bounded JSON pointer depth, `<= 7 MB` / `<= 10 MB` footprint) + full E2E verification.

---

## Priority 3 — Re-Ranked UI: `v2.0 Enterprise SaaS UI` (Order: 7 -> 8 -> 10 -> 11 -> 9)

- [x] **SAAS-01a..d (Phase 7 — High):** Charcoal SaaS Design System, self-hosted fonts, native `<dialog>`/`popover` primitives, customer-first grouped rail (`Command` / `Respond` / `Observe` / `Connect & Govern`) & `SignInModal`.
- [x] **SAAS-02a..b (Phase 8 — High):** Postgres `00007_saas_connections.sql` (`[HUMAN REVIEW]`) & FastAPI `/api/v1/connections/*` (datasources, connectors, credential profiles, agent tokens, AI settings) + `/api/v1/overview`.
- [ ] **SAAS-04a (Phase 10 — High):** `@hummingbird/mfe-connections` (`#/connections`) — Guided Integrations & Discovery Hub (Credential Profiles, 1-line Agent Installer, ServiceNow/Dynatrace/ManageEngine sync, Custom App Telemetry presets, Storage & Private AI health).
- [ ] **SAAS-05a..b (Phase 11 — Medium-High):** Customer-first Performance Explorer (`#/metrics`, visual builder + optional PromQL drawer), Problems & Guided RCA (`#/incidents`), Monitored Estate (`#/hosts`), SLA & Capacity Reports (`#/admin`), virtualized 10k+ host tables, and Python Playwright E2E tests.
- [x] **SAAS-03a..c (Phase 9 — Customer Pitch / Showcase):** Babylon.js 3D Fleet & Service Topology Twins (`#/overview`, `#/topology`) + NOC Wallboard auto-rotate mode (2D Cytoscape toggle retained).

---

## Priority 4 — After Validation: `v2.4 Differentiators` (Phase 20)

- [ ] **DIFF-01..07, CONN-18:** Change correlation (`DIFF-01`), approval-gated ITSM write-back (`DIFF-02`), Business service & SLO views (`DIFF-03`), predictive capacity (`DIFF-04`), approval-gated auto-remediation (`DIFF-05`), CMDB accuracy reports (`DIFF-06`), and FinOps (`DIFF-07`).

---

## Priority 1B — Active: `v3.0 Architecture Adoption & TCO-First Implementation` (Phases 54–57)

**Source Spec:** [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md)  
**Baseline Commit:** `ad2a0f7`

### Phase 54 — Handoff Baseline, Proto Envelope Completion, Durable Lite Spool & Vertical Slice Parity (`49-01`..`49-12`, `49-19`..`49-21`)
- [ ] **P54-01 (`49-01`..`49-03`):** Reconcile Phase 48 `verification-report.md` & `decision-log.md` (`ADR-001`..`ADR-016`) against the 8 TCO-first rules, flag `49-18` HA fencing ADR extension, inventory `ad2a0f7` + dirty tree, and classify all 17 `contracts/v1/` schemas & `49-01`..`49-34` packages in `docs/implementation/phase-49/{phase-48-handoff.md,repository-baseline.md,contract-to-code-matrix.md,implementation-backlog.md}`.
- [ ] **P54-02 (`49-04`, `49-09`):** Sync `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` with additive `Envelope` fields `5..9`, `16..17` from `proto/zenvora/ingest/v1/ingest.proto:16-29`, wire getters in `gateway/internal/ingest/envelope_adapter.go:107-119`, and add bounded DLQ/quarantine & audited dry-run replay (`[HUMAN REVIEW]` on `tenant_id` derivation).
- [ ] **P54-03 (`49-19`):** Upgrade `gateway/internal/sink/sink.go:143-167` (`LiteSink`) with a bounded durable local WAL/spool, batching, jittered retry, and replay across ClickHouse outages, and add a Lite `writer.FlowsWriter` persistence path to `gateway/internal/ingest/flows_handler.go:49-114` so flows work without Kafka.
- [ ] **P54-04 (`49-20`, `49-21`):** Add validated `lite`/`standard`/`distributed` profile config & capability reporting to `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and CI contract-parity tests running identical fixtures through `LiteSink` and `KafkaSink` (`docs/implementation/phase-49/lite-profile-validation.md`).
- [ ] **P54-05 (`49-05`..`49-08`, `49-10`):** Verify and close wiring gaps across canonical entity identity (`00021`), observed-vs-inferred topology edges (`api/app/routers/topology.py`), attribute-level authority (`api/app/routers/authority.py`, `00025`), 4-timestamp freshness (`api/app/routers/sources_freshness.py`), and metric/log/event/alert normalization.
- [ ] **P54-06 (`49-11`, `49-12`):** Execute and verify the narrow end-to-end vertical slice (1 Rust agent + 1 Go agentless target + `connectors/servicenow/` initial/incremental sync, duplicate-delivery idempotency, and simulated source outage preserving local reads with `stale`/`unavailable` markers) in `docs/implementation/phase-49/vertical-slice-report.md`.

### Phase 55 — Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA (`49-13`..`49-18`)
- [ ] **P55-01 (`49-13`):** Extract shared per-target concurrency/timeout budgets, circuit breaking, Vault `secret_ref` non-logging retrieval, and per-job/per-target health classification across `collectors/internal/{snmp,winrm,ssh,k8s,cloud,restapi}` without merging protocol adapters.
- [ ] **P55-02 (`49-14`):** Package `collectors/cmd/collectors/main.go` as the single-binary Go Site Collector with `/healthz` + `/readyz` HTTP probes, OS/arch support matrix, systemd (`deploy/storage-collector/zenvora-site-collector.service`) + Windows service lifecycle scripts, checksums, and CycloneDX SBOM integration (`deploy/airgap/generate-sbom.py`), leaving `agent/` untouched (`docs/implementation/phase-49/site-collector-design-and-operations.md`).
- [ ] **P55-03 (`49-15`):** Extend `collectors/internal/sitebuf/buffer.go` with per-tenant/source disk quotas, stdlib `compress/gzip` (and gRPC gzip) outbound batch compression (zero new `collectors/go.mod` deps), jittered retry/backoff, backpressure, explicit loss/eviction audit metrics, and `queue_depth`/`oldest_record_age`/`bytes_buffered`/`replay_rate`/`dropped_records` telemetry (`docs/implementation/phase-49/wan-buffering-and-recovery.md`).
- [ ] **P55-04 (`49-16`):** Extend `collectors/internal/netflow/flowagg.go` with configurable raw-flow preservation/forwarding policies, sampling/late-record accounting, pre/post reduction ratio & bytes-saved counters, and source-vs-aggregated reconciliation tests.
- [ ] **P55-05 (`49-17`):** Extend `collectors/internal/snmptrap/listener.go` with configurable trap deduplication & occurrence-aggregation windows (`occurrence_count`, `first_seen`, `last_seen`, transport-duplicate vs repeated-occurrence separation) while never suppressing clear/recovery state transitions (`docs/implementation/phase-49/edge-aggregation-validation.md`).
- [ ] **P55-06 (`49-18`):** Add lease-backed ownership, monotonic epoch fencing tokens, graceful rebalance, abrupt lease-expiry takeover, and partition self-fencing on top of `collectors/internal/shard/consistent.go` (`shard/lease.go`) covering stateful `flowagg` and `snmptrap` windows.

### Phase 56 — ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations (`49-22`..`49-27`)
- [ ] **P56-01 (`49-22`):** Build a repeatable ClickHouse storage/codec/query benchmark harness over `00001_init_telemetry.sql`, `00002_logs_events.sql`, and `00003_flows.sql` evaluating `ZSTD(1)` vs `LZ4`, `Gorilla`/`Delta`, async/batched inserts, merge pressure, and aggregation precision.
- [ ] **P56-02 (`49-23`):** Verify rollup reconciliation (`metrics_1m`/`5m`/`1h`, `flows_1m`/`5m`), confirm SeaweedFS Apache-2.0 non-paid S3/Filer tiering compliance, and add cold-archive listing + `zstd` JSONL restore/read workflow (`ObjectReader` / `RestoreFlows`) to `storage/writer/flows_cold_archiver.go` (`docs/implementation/phase-49/storage-benchmark-report.md`).
- [ ] **P56-03 (`49-24`):** Add automated local-first read audit (proving zero synchronous vendor HTTP calls on routine GET routes in `api/app/routers/`), enforce pagination/time-range/cardinality query budgets, surface freshness metadata alongside cached/local responses, and emit slow-query diagnostics.
- [ ] **P56-04 (`49-25`):** `[HUMAN REVIEW]` Implement automated trust-boundary security test suite (cross-tenant access, forged `source_instance_id`, replay/merge RBAC & immutable `audit_logs`, `secret_ref` log/error redaction, SSRF guards, `cel-go` `10,000` cost cap) and close Phase 48 `threat-and-failure-review.md` items (`docs/implementation/phase-49/security-review.md`).
- [ ] **P56-05 (`49-26`):** Standardize `/healthz` vs `/readyz` (healthy/degraded/failed without self-monitoring recursion), wire queue/spool lag & drop counters into `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and bounded redacted `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:1683`), and author + simulation-test all 9 operational failure runbooks.
- [ ] **P56-06 (`49-27`):** Implement startup schema/version compatibility checks across gateway, collectors, API, and migrations; document and test staged rollout, DB backup prerequisites, and Lite <-> Standard <-> Distributed upgrade/rollback constraints.

### Phase 57 — Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness (`49-28`..`49-34`)
- [ ] **P57-01 (`49-28`):** Build a reproducible TCO benchmark harness & cost calculator (`tests/load/` + `scripts/`) implementing `TCO = licensing + hardware + storage + WAN + operations` (reported per component and total) across `lite` (small/edge) and `distributed` workload profiles (`docs/implementation/phase-49/tco-benchmark-methodology.md`).
- [ ] **P57-02 (`49-29`):** Measure sustained, burst, overload-backpressure, and post-outage backlog-drain resource budgets across Rust agent, Go Site Collector, gateway, Kafka, Postgres, ClickHouse, and SeaweedFS, publishing measured profile capacity guidance.
- [ ] **P57-03 (`49-30`):** Benchmark raw forwarding vs. NetFlow/IPFIX edge pre-aggregation + SNMP trap dedup + compression under identical datasets and simulated WAN latency/loss/outage, reporting byte reduction ratios alongside fidelity/delay trade-offs.
- [ ] **P57-04 (`49-31`):** Produce an evidence-based 5-competitor TCO comparison (ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft) separating dated public facts from explicit assumptions and sensitivity ranges — claiming 5x–10x savings only where measured workloads prove it (`docs/implementation/phase-49/tco-results.md`).
- [ ] **P57-05 (`49-32`):** Execute the 17-scenario E2E conformance & failure test matrix across native agent, agentless, Site Collector WAN/disk-full/restart, connector sync/outage/auth-expiry, provenance/authority conflicts, Lite (no Kafka) vs Distributed, schema evolution, archive restore, and fenced HA failover (`docs/implementation/phase-49/end-to-end-test-report.md`).
- [ ] **P57-06 (`49-33`):** Dispatch independent non-author architecture, code, and security review, record severity-classified findings, and re-test remediations (no self-attestation).
- [ ] **P57-07 (`49-34`):** `[HUMAN REVIEW]` Compile `docs/implementation/phase-49/phase-49-completion-report.md` (commit hash, changed files, exact commands/outputs, separate evidence labels, profile support matrix, upgrade/rollback guide, and measured Phase 58 backlog) and gate on human/PO release-readiness sign-off.
