> **Superseded (2026-12-24):** This historical research snapshot predates Phases 54–56 and uses stale baseline `ad2a0f7`, legacy evidence labels, and dropped scripts. Use [phase-57-tco-benchmarks-release-gate.md](../../../docs/designs/phase-57-tco-benchmarks-release-gate.md), [57-CONTEXT.md](57-CONTEXT.md), and `57-01-PLAN.md`..`57-05-PLAN.md` as the authoritative Phase 57 sources.

# Phase 57: Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness - Research

**Researched:** 2026-12-18
**Domain:** TCO benchmarking, resource/WAN efficiency measurement, 17-scenario E2E conformance, independent review, and release readiness
**Confidence:** HIGH (codebase & spec grounded; external competitor list-pricing marked `[ASSUMED]` / unknown where unverified)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-57-01 (Strict Evidence Honesty & Zero Unmeasured 5x–10x Claims):** Never claim 5x–10x TCO savings unless equivalent-workload measured results support it. Always separate `UNIT_TESTED`, `CONTRACT_TESTED`, `INTEGRATION_TESTED`, `SIMULATED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, and `PRODUCTION_VALIDATED`.
- **D-57-02 (Reuse `tests/load/` Harness):** Extend `tests/load/main.go` (`BuildHostIdentities`, `BuildMetricBatchEnvelope`, `CheckScaleSLO`, `ComputeLatencyPercentiles`) and existing `scripts/verify-*.ps1` rather than writing an unrelated load framework.
- **D-57-03 (Independent Non-Author Review Gate):** `49-33` MUST use independent review (`gsd-code-reviewer` / `gsd-security-auditor` + human reviewer) — never self-attestation.
- **D-57-04 (Derived Next-Phase Backlog):** Phase 58 (next-phase) backlog in `phase-49-completion-report.md` must be derived strictly from measured gaps in Phases 54–57.

### Agent Discretion
- Exact parameterization and JSON/CSV output format of the TCO benchmark calculator script.

### Deferred Ideas (OUT OF SCOPE)
- Phase 58+ runtime work derived from `phase-49-completion-report.md` measured gaps, and deferred AI/LLM scope.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| P57-01 (`49-28`) | Reproducible TCO benchmark harness & cost calculator (`tests/load/` + `scripts/`) implementing `TCO = licensing + hardware + storage + WAN + operations` across `lite` and `distributed` profiles (`docs/implementation/phase-49/tco-benchmark-methodology.md`) | Reuse `tests/load/main.go` (`BuildHostIdentities`, `BuildMetricBatchEnvelope`, `ComputeMetricsRate`, `CheckScaleSLO`, `ComputeLatencyPercentiles`, `CheckSoakSLO`) + Helm resource budgets (`deploy/helm/zenvora/values.yaml`, `values-lite.yaml`) + Compose limits (`deploy/compose/compose.yml`) |
| P57-02 (`49-29`) | Measure sustained, burst, overload-backpressure, and post-outage backlog-drain resource budgets across Rust agent, Go Site Collector, gateway, Kafka, Postgres, ClickHouse, and SeaweedFS | Extend `tests/load/main.go` (`runPhase`, `runSoak`) + `scripts/verify-phase3-scale.ps1` + `scripts/check-agent-footprint.ps1` to sample RSS/CPU/disk/ClickHouse/Postgres/SeaweedFS & drain rate |
| P57-03 (`49-30`) | Benchmark raw forwarding vs. NetFlow/IPFIX edge pre-aggregation + SNMP trap dedup + compression under identical datasets and simulated WAN latency/loss/outage | Exercise `collectors/internal/netflow/flowagg.go`, `collectors/internal/snmptrap/listener.go`, and `collectors/internal/sitebuf/buffer.go` (plus Phase 55 gzip/dedup extensions) under identical synthetic datasets |
| P57-04 (`49-31`) | Evidence-based 5-competitor TCO comparison (ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft) separating dated public facts from explicit assumptions and sensitivity ranges (`docs/implementation/phase-49/tco-results.md`) | Grounded in `ai-workspace/competitor-replacement-research.md` + `49-28`/`49-29`/`49-30` measured outputs; explicit `unknown`/assumption labeling where public rate cards do not exist |
| P57-05 (`49-32`) | Execute 17-scenario E2E conformance & failure test matrix (`docs/implementation/phase-49/end-to-end-test-report.md`) | Combine `scripts/verify-vertical-slice.ps1`, `scripts/verify-api-e2e.ps1`, `scripts/verify-phase3-scale.ps1`, `tests/isolation/isolation_test.go`, `tests/contracts/test_phase48_conformance.py`, and new failure/HA/restore scenarios |
| P57-06 (`49-33`) | Dispatch independent non-author architecture, code, and security review, record severity-classified findings, and re-test remediations | Dispatch `gsd-code-reviewer` + `gsd-security-auditor` + human reviewer against `07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` §49-33 checklist |
| P57-07 (`49-34`) | `[HUMAN REVIEW]` Compile `docs/implementation/phase-49/phase-49-completion-report.md` and gate on human/PO release-readiness sign-off | Aggregate commit hash, changed files, exact commands/outputs, separated evidence labels, profile matrix, upgrade/rollback guide, and measured Phase 58 backlog |
</phase_requirements>

## Summary

Phase 57 is the measurement, proof, independent review, and release-readiness gate for the `v3.0` Phase 49 implementation program (`49-28`..`49-34` in `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:711-880`). Its core deliverable is not a new runtime subsystem—it is a reproducible benchmark harness built on `tests/load/main.go`, a transparent TCO cost model (`TCO = licensing + hardware + storage + WAN + operations`), a WAN/edge-reduction proof, an honest 5-competitor comparison with sensitivity ranges, a 17-scenario E2E conformance & failure matrix, an independent non-author review, and the final `phase-49-completion-report.md` gated on human/PO sign-off.

**Critical prerequisite finding on disk:** Phases 54, 55, and 56 have **not** been executed yet on `HEAD` (`ad2a0f7`, verified via empty `.planning/phases/54-*`, `55-*`, `56-*` directories). Specifically:
- `gateway/internal/sink/sink.go:66-75` implements `LiteSink` directly against ClickHouse, without the durable local WAL/spool (`P54-03`) or Lite `FlowsWriter` path (`gateway/internal/ingest/flows_handler.go:49-114` only has `FlowProducer` for Kafka).
- `collectors/internal/sitebuf/buffer.go:15-70` is a 64 MiB FIFO `.rec` disk buffer without stdlib `compress/gzip` or `queue_depth`/`oldest_record_age` telemetry (`P55-03`).
- `collectors/internal/netflow/flowagg.go:29-34` and `collectors/internal/snmptrap/listener.go:61-67` exist with bounded tables/queues, but lack `P55-04`/`P55-05` bytes-saved counters and trap occurrence-aggregation windows.
- `collectors/internal/shard/consistent.go:28-60` has `ConsistentHashRing` (`150` vnodes) without `shard/lease.go` fencing (`P55-06`).
- `storage/writer/flows_cold_archiver.go:24-60` has `HTTPObjectUploader` (`PutObject` only) without `ObjectReader` / `RestoreFlows` (`P56-02`).

Therefore, Phase 57 plans **must** either execute after Phases 54–56 complete, or explicitly mark scenarios/benchmarks that depend on Phases 54–56 features as `BLOCKED_ON_PHASE_54_56` rather than faking results.

**Primary recommendation:** Extend `tests/load/main.go` with `--profile` (`lite`/`distributed`), `--workload` (`sustained`/`burst`/`overload`/`drain`), and JSON telemetry output, pair it with a deterministic Python/PowerShell TCO calculator (`scripts/tco_calculator.py` + `scripts/run-tco-benchmark.ps1`), and wire the 17-scenario E2E matrix on top of `scripts/verify-*.ps1` and `tests/isolation/isolation_test.go`.

## Project Constraints (from AGENTS.md)

Extracted from `AGENTS.md` (mandatory for all plans and reports):
- **Baseline commit:** `ad2a0f7` (with uncommitted Phases 42–47/Phase 12 state where present; never overwrite/reset/stash unrelated work).
- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres).
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/`.
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped.
- **Rust footprint gate:** Release binary `<= 7 MB`, idle RSS `<= 10 MB` (`scripts/check-agent-footprint.ps1:3-4`).
- **AI discipline:** No new AI/LLM features in Phase 49/57 (`07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:29,84`).
- **Honest reporting:** Never claim scale, accuracy, HA, or test results that were not run end to end; always report failures and skipped checks. Never claim 5x–10x savings without equivalent-workload measured evidence.
- **Windows shell rule:** Windows PowerShell 5.1 only; chain commands with `;`, never `&&` or `||`.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Load generation & SLO evaluation | Test Harness (`tests/load/main.go`) | Orchestration (`scripts/*.ps1`) | `tests/load/main.go` already owns mTLS SPIFFE SAN cert issuance, gRPC `IngestStream`, latency reservoir, and ClickHouse zero-drop verification |
| Resource & WAN telemetry collection | Go Collectors / Gateway / Storage | Host OS / Podman (`podman stats`, `Get-Process`) | Components emit internal counters (`sitebuf`, `flowagg`, `snmptrap`, `LiteSink`); OS/container probes measure external RSS/CPU/disk |
| TCO cost calculation & sensitivity | Offline Analysis (`scripts/`) | Docs (`docs/implementation/phase-49/`) | Pure deterministic calculation from measured benchmark JSON + dated pricing/infra assumptions; zero runtime coupling |
| 17-Scenario E2E & Failure Matrix | Integration Runner (`scripts/` + `tests/`) | Podman Compose (`deploy/compose/compose.yml`) | Exercises real binaries (`agent-core.exe`, `gateway.exe`, `writer.exe`, `uvicorn`) against real Postgres/ClickHouse/Kafka/Valkey/SeaweedFS |
| Independent Review & Release Gate | Non-Author Agents + Human PO | `docs/implementation/phase-49/` | Enforces `D-57-03` no-self-attestation rule and `49-34` human/PO sign-off |

## Key Findings by Requirement (`P57-01`..`P57-07`)

### P57-01 (`49-28`): Reproducible TCO Benchmark Harness & Cost Calculator
- **Existing harness to reuse (`D-57-02`):** `tests/load/main.go` already provides:
  - `BuildHostIdentities(numHosts, tenants)` (`tests/load/main.go:41-53`)
  - `BuildMetricBatchEnvelope(tenantID, hostID, sampleCount, ts)` (`tests/load/main.go:56-79`)
  - `ComputeMetricsRate` (`tests/load/main.go:82-87`) & `CheckScaleSLO` (`tests/load/main.go:90-98`)
  - `ComputeLatencyPercentiles` (`tests/load/main.go:101-121`) over a 10,000-sample `latencyReservoir` (`tests/load/main.go:142-176,405`)
  - `ComputeDropRate` (`tests/load/main.go:124-129`) & `CheckSoakSLO` (`tests/load/main.go:132-140`)
  - `runPhase` (burst + optional `--tail-batches-per-host` / `--midpoint-marker`: `tests/load/main.go:330-369,520-522`) and `runSoak` (`--duration`, `--target-rps`, `--max-drop-rate`: `tests/load/main.go:371-514,531-533`)
- **Gap in `tests/load/main.go`:** Currently only exercises `Envelope_Metrics` (`MetricBatch`) over mTLS `:9443`. To cover `49-28` workload profiles (entity count, metric rate, log/event rate, flow rate, cardinality, retention, query mix), extend `tests/load/main.go` with:
  1. Machine-readable `-json-out <path>` flag emitting raw metrics (`attempted`, `accepted`, `dropped`, `sustained_rps`, `p50_ms`, `p95_ms`, `p99_ms`, `ch_delta`, `wire_bytes_sent`, `elapsed_s`).
  2. Support for mixed signal ratios (metrics + logs + events + `FlowBatch` when testing collector/gateway flow ingest) and configurable label cardinality (`--cardinality` beyond the hardcoded `core: cpu0..cpu7` at `tests/load/main.go:66`).
- **TCO Calculator (`TCO = licensing + hardware + storage + WAN + operations`):**
  - Implement as a standalone, zero-new-dependency Python script (e.g., `scripts/tco_calculator.py`) taking a measured benchmark JSON + profile spec (`lite` vs `distributed`) + dated price-book JSON, outputting per-component and total monthly/annual TCO in JSON + Markdown/CSV.
  - Anchor hardware/storage baselines directly to `deploy/helm/zenvora/values.yaml:37-241` (`distributed`/`standard`: Kafka 3x + ClickHouse + Postgres + Valkey + SeaweedFS + 2x gateway/writer/api/ui) and `deploy/helm/zenvora/values-lite.yaml:1-95` (`lite`: no Kafka, no SeaweedFS, no `storageWriter`, 1x replicas).
  - Deliverable: `docs/implementation/phase-49/tco-benchmark-methodology.md`.

### P57-02 (`49-29`): Component Resource Budgets & Capacity Guidance
- **Existing probes:**
  - Rust agent: `scripts/check-agent-footprint.ps1:3-82` measures release binary bytes (`<= 7 MB`) and idle `WorkingSet64` / `PrivateMemorySize64` (`<= 10 MB`).
  - Compose container limits: `deploy/compose/compose.yml:8,37,56,74,88` (`kafka: 512m`, `clickhouse: 1024m`, `postgres: 384m`, `valkey: 128m`, `seaweedfs: 256m`).
  - Scale gate: `scripts/verify-phase3-scale.ps1:159-212` runs `1,000` hosts (`100` samples/batch, `50,000` min-rate) with mid-stream `gateway` and `storage/writer` restart.
- **What Phase 57 must add:**
  - A PowerShell resource sampler (using `Get-Process` for native Windows binaries `agent-core.exe`, `gateway.exe`, `writer.exe`, `collectors.exe`, `uvicorn` + `podman stats --no-stream --format json` for Compose containers + ClickHouse `system.parts` disk/compression query via HTTP `:8123`) running during 4 workload phases:
    1. **Sustained** (steady target RPS),
    2. **Burst** (2x–3x spike),
    3. **Overload/Backpressure** (exceeding gateway/ClickHouse capacity to verify bounded queues & drop counters),
    4. **Post-Outage Backlog Drain** (stop ClickHouse or gateway for N seconds, measure `sitebuf`/agent SQLite spool growth and drain rate upon recovery).
  - Note: Local Windows host hardware will bound absolute max RPS; capacity guidance must explicitly state the tested host specs (CPU cores, RAM, NVMe/SSD) and separate local single-node measurements from cluster extrapolations (`D-57-01`).

### P57-03 (`49-30`): Edge Reduction & WAN Efficiency Proof
- **Existing edge components on disk:**
  - `collectors/internal/netflow/flowagg.go:9-34,45-190`: Bounded `Aggregator` (`DefaultMaxActiveFlows = 100000`, `DefaultFlushInterval = 10s`, `EphemeralPortThreshold = 32768`, `OverflowBucketLabel`).
  - `collectors/internal/snmptrap/listener.go:22-67`: Bounded `Listener` (`MaxPacketBytes = 65535`, `PerSourceRPS = 50.0`, `QueueDepth = 1024`).
  - `collectors/internal/sitebuf/buffer.go:15-50`: 64 MiB disk FIFO (`DefaultMaxBytes = 64 MiB`, `DefaultMaxItemBytes = 4 MiB`).
- **Benchmark design:**
  - Write a reproducible Go benchmark/harness command (in `collectors/` or `tests/load/`) that feeds an **identical synthetic dataset** (e.g., 100k NetFlow/IPFIX flow records with realistic 5-tuple repetition + ephemeral ports, and 10k SNMP traps with flapping/repeated OIDs + clear transitions) through 3 modes:
    1. **Raw uncompressed forwarding** (baseline bytes),
    2. **Edge pre-aggregation + trap dedup (uncompressed)**,
    3. **Edge pre-aggregation + trap dedup + gzip compression** (requires `P55-03`/`P55-04`/`P55-05` or measures stdlib `compress/gzip` on serialized `Envelope` batches).
  - Report: raw bytes vs. post-aggregation bytes vs. compressed bytes, reduction ratio, CPU/memory delta, aggregation delay (`FlushInterval`), and explicit information-loss accounting (e.g., individual flow timestamps collapsed into window `FirstSeen`/`LastSeen`, ephemeral port collapse above 80% occupancy, overflow bucket count, and preserved raw/clear-transition events).
  - Simulate WAN latency/loss/outage using a local Go TCP proxy / fault-injecting `Flush` transport in test (no kernel `tc`/`netem` dependency required on Windows).

### P57-04 (`49-31`): Evidence-Based 5-Competitor TCO Comparison
- **Competitors locked in `CONTEXT.md` & `ai-workspace/competitor-replacement-research.md:53-60`:**
  1. **ScienceLogic SL1 (Skylar One)** — per-device/node monthly subscriptions + separate automation/AI tiers; heavy MariaDB + OVA collector appliances.
  2. **LogicMonitor (LM Envision)** — Hybrid Unit (HU) consumption (`~$16–$53+/HU/mo` cited in `competitor-replacement-research.md:56` as dated 2026-12-16 web research, PaaS ~7 HUs) + JVM collector VMs.
  3. **IBM SevOne NPM** — custom enterprise capex/opex per object/interface & flow GB/hr; P2P appliance clusters (`competitor-replacement-research.md:57,99`: no public rate card).
  4. **BigPanda** — annual SaaS subscription tiered by event/alert ingestion volume & modules (`competitor-replacement-research.md:58,99`: no public rate card).
  5. **Moogsoft (Dell APEX AIOps)** — event-volume / Dell APEX enterprise packaging (`competitor-replacement-research.md:59,99`: no public rate card).
- **Strict honesty rules (`49-31` & `D-57-01`):**
  - Never invent list prices for IBM SevOne, BigPanda, or Moogsoft; mark unverified/private rate cards as `UNKNOWN / ASSUMPTION` with explicit sensitivity bands (low/mid/high).
  - Include customer-operated Zenvora infrastructure + operational effort (DBA/upgrade/on-call hours) in Zenvora's TCO—never compare Zenvora `$0` licensing against competitor full-stack SaaS without adding Zenvora's hardware, storage, WAN, and ops cost.
  - Include a **sensitivity table** in `docs/implementation/phase-49/tco-results.md` showing:
    - Where Zenvora achieves `>= 5x` savings (e.g., mid/large 1,000–10,000 host estates with high flow/trap volume where edge aggregation + zero per-HU/per-event licensing dominates), and
    - Where it does **not** (e.g., very small 10–50 host footprints where fixed Zenvora ops/infra overhead dominates, or high-touch vendor-managed SaaS scenarios).

### P57-05 (`49-32`): 17-Scenario E2E Conformance & Failure Test Matrix
`07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:810-828` specifies 17 minimum test scenarios for `docs/implementation/phase-49/end-to-end-test-report.md`:

| # | Scenario (`49-32`) | Existing Coverage on Disk | Gap / Phase 57 Action |
|---|---|---|---|
| 1 | Native agent collection | `scripts/verify-vertical-slice.ps1:149-178` (`agent-core.exe` -> ClickHouse) | Reuse & capture exact output |
| 2 | Agentless collection | `collectors/` unit tests (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`) | Add live simulator/target E2E run in matrix |
| 3 | Site Collector collection & forwarding | `collectors/cmd/collectors/main.go` | Wire Site Collector -> Gateway mTLS in E2E script |
| 4 | External connector initial & incremental sync | `connectors/servicenow/` + Phase 53 `54 passed` | Run live/mock ServiceNow sync against Postgres |
| 5 | Entity resolution & source provenance | `api/tests/test_authority.py`, `test_reconciliation.py` | Verify canonical entity + provenance in E2E |
| 6 | Attribute conflict handling | `api/tests/test_authority.py` | Verify field-level conflict & tie-break in E2E |
| 7 | Metric/log/event normalization | `tests/contracts/test_phase48_conformance.py` (`55 passed`) | Verify live ingestion across all 3 signals |
| 8 | Local persistence & local-first reads | `scripts/verify-vertical-slice.ps1:199-208` | Verify zero synchronous vendor calls (`P56-03`) |
| 9 | Tenant isolation | `tests/isolation/isolation_test.go` (`ZENVORA_INTEGRATION=1`) | Run live via `scripts/verify-phase3-scale.ps1:214-226` |
| 10 | Duplicate delivery, retry, replay & tombstones | `tests/load/main.go` + `scripts/verify-phase3-scale.ps1` | Add explicit duplicate `BatchId` / idempotency & tombstone check |
| 11 | Stale source, auth expiry, source outage & recovery | `api/tests/test_sources_freshness.py` | Simulate connector outage/401 & verify `stale`/`unavailable` without data loss |
| 12 | Site Collector disk full / restart / WAN outage | `collectors/internal/sitebuf/buffer_test.go` | Run live Site Collector outage + disk cap + restart drain |
| 13 | Lite with Kafka absent | `deploy/helm/zenvora/values-lite.yaml` + `QUEUE_BACKEND=lite` | Run `verify-vertical-slice` with `kafka` stopped & `QUEUE_BACKEND=lite` (needs `P54-03` WAL) |
| 14 | Distributed ingestion with Kafka | `scripts/verify-vertical-slice.ps1:97` (`QUEUE_BACKEND=kafka`) | Reuse & capture exact output |
| 15 | Schema evolution & mixed-version compatibility | `tests/contracts/test_phase48_conformance.py` | Add startup version-check test (`P56-06`) |
| 16 | Retention / rollup / archive restore | `storage/clickhouse/migrations/00001_init_telemetry.sql` | Test `1m`/`5m`/`1h` rollups + SeaweedFS restore (`P56-02`) |
| 17 | HA rebalance / failover | `collectors/internal/shard/consistent_test.go` | Test lease-backed failover (`P55-06`) |

### P57-06 (`49-33`): Independent Code, Architecture & Security Review
- **Non-author rule (`D-57-03`):** Must be executed by independent reviewers (`gsd-code-reviewer` + `gsd-security-auditor` subagents, plus human reviewer for `[HUMAN REVIEW]` items) who did not author the implementation.
- **11-point review checklist (`07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:839-849`):** ADR/contract conformance, duplication/abandoned paths, API/schema compatibility, migration/rollback correctness, identity/tenant boundaries, secret handling & outbound network controls, queue/spool limits, HA ownership & replay correctness, data retention/deletion, observability/runbooks, and benchmark/TCO assumption validity.
- **Exit rule:** Critical and high-severity findings must be remediated and re-tested before `49-34` sign-off.

### P57-07 (`49-34`): Release-Readiness & Completion Report
- **Deliverable:** `docs/implementation/phase-49/phase-49-completion-report.md`
- **Mandatory contents:** Commit hash, changed files, exact commands & pasted outputs, separated evidence labels (`UNIT_TESTED`, `CONTRACT_TESTED`, `INTEGRATION_TESTED`, `SIMULATED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `PRODUCTION_VALIDATED`), deployment profile support matrix (`lite` vs `standard` vs `distributed` vs `openshift`), upgrade/migration/rollback guide, and **Phase 58 backlog derived strictly from measured gaps** (`D-57-04`).

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---|---|---|---|
| Load generator & mTLS SPIFFE client | New Python/Locust/k6 gRPC load tool | `tests/load/main.go` (`D-57-02`) | Already issues per-host SPIFFE SAN certs, streams `IngestStream`, computes reservoir p50/p95/p99, and verifies ClickHouse zero-drop |
| Agent footprint measurement | Custom WMI/psutil script | `scripts/check-agent-footprint.ps1` | Already enforces the 7 MB binary / 10 MB `WorkingSet64` gate |
| Cross-tenant isolation proof | Ad-hoc SQL scripts | `tests/isolation/isolation_test.go` (`ZENVORA_INTEGRATION=1`) | Already tests gateway mTLS, Postgres RLS, ClickHouse, and API isolation end to end |
| Contract conformance | Custom JSON parsers | `tests/contracts/test_phase48_conformance.py` | Already validates all `contracts/v1` schemas against positive/negative fixtures |
| WAN fault injection | Kernel `tc`/`netem` (Linux-only) | In-process Go fault-injecting `net.Listener`/HTTP `RoundTripper` | Works identically on Windows 11 and Linux CI without admin/root privileges |

## Common Pitfalls

1. **Claiming 5x–10x TCO savings without equivalent-workload proof:** Violates `D-57-01` and `49-31`. Always pair any savings multiple with the exact workload profile, dated assumptions, and the sensitivity cases where Zenvora is *not* 5x cheaper.
2. **Executing Phase 57 benchmarks before Phases 54–56 land:** On `ad2a0f7`, `LiteSink` lacks durable WAL (`P54-03`), `sitebuf` lacks gzip (`P55-03`), `shard` lacks `lease.go` (`P55-06`), and `flows_cold_archiver` lacks `RestoreFlows` (`P56-02`). Sequence Phase 57 after Phases 54–56 or explicitly gate those matrix rows.
3. **Extrapolating single-node Windows laptop numbers to 10,000-host cluster capacity:** Local Podman Compose has `clickhouse: 1024m`, `kafka: 512m`, `postgres: 384m` (`deploy/compose/compose.yml:8,37,56`). Report local measurements as `SIMULATED` / `LOAD_TESTED (single-node dev)` and state hardware specs explicitly.
4. **Silent data loss during edge aggregation benchmarks:** `49-30` forbids silently discarding data to inflate reduction ratios. Always report `Overflowed`, `CollapsedPorts`, `DroppedRateLimit`, and `DroppedQueue` alongside byte reduction.
5. **Self-attestation on `49-33`:** The implementing agent cannot sign off its own review; dispatch independent reviewer agents and require human PO sign-off for `49-34`.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|---|---|---|---|---|
| Go toolchain | `tests/load/`, `tests/isolation/`, `gateway/`, `collectors/`, `storage/` | ✓ | `go1.26.1 windows/amd64` | — |
| Rust / Cargo | `agent/` (`check-agent-footprint.ps1`) | ✓ | `cargo 1.94.0` | — |
| Python + `api\.venv` | `pytest`, `uvicorn`, TCO calculator | ✓ | `Python 3.11.9`, `pytest 9.2.0` | — |
| Podman | `deploy/compose/compose.yml` stack | ✓ | `podman 6.2.0` | — |
| Helm CLI | `deploy/helm/zenvora/` template validation | ✗ | — | `podman run --rm docker.io/alpine/helm:latest` (per `STATE.md:106`) |
| 64-bit MinGW `gcc` | `go test -race` on Windows | ✗ | — | Linux CI `.github/workflows/ci.yml` (per `STATE.md:106`) |

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Frameworks | Go `testing` (`go 1.26.1`), `pytest 9.2.0` (`api\.venv\Scripts\python.exe`), Rust `cargo test` (`1.94.0`), Vitest (`ui/`) |
| Config files | `tests/go.mod`, `scripts/test-all.ps1` (no root `pytest.ini`) |
| Quick run command | `Push-Location tests; go test -v ./load; Pop-Location; & api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py -q` |
| Full suite command | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|---|---|---|---|---|
| P57-01 | Load harness math, percentiles, soak SLO, TCO calculator | unit | `Push-Location tests; go test -v ./load; Pop-Location; & api\.venv\Scripts\python.exe -m pytest scripts/tests/test_tco_calculator.py -q` | ✅ `tests/load/load_test.go`; ❌ Wave 0 `test_tco_calculator.py` |
| P57-02 | Sustained/burst/overload/drain resource budgets + agent footprint | load / integration | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1; powershell -ExecutionPolicy Bypass -File scripts\verify-phase3-scale.ps1` | ✅ existing; ❌ Wave 0 extended budget sampler |
| P57-03 | NetFlow/IPFIX agg + SNMP trap dedup + gzip WAN reduction | unit / benchmark | `Push-Location collectors; go test -v ./internal/netflow/... ./internal/snmptrap/... ./internal/sitebuf/...; Pop-Location` | ✅ partial; ❌ Wave 0 WAN comparison bench |
| P57-04 | 5-competitor TCO sensitivity & formula consistency | unit | `& api\.venv\Scripts\python.exe -m pytest scripts/tests/test_tco_calculator.py -q` | ❌ Wave 0 |
| P57-05 | 17-scenario E2E conformance & failure matrix | integration / e2e | `powershell -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1; powershell -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1 -Quick` | ✅ partial; ❌ Wave 0 17-scenario runner |
| P57-06 | Independent code/arch/security review + remediation re-test | review + regression | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` | ✅ `test-all.ps1`; ❌ Wave 0 review report |
| P57-07 | Completion report & human/PO sign-off | manual-only (`[HUMAN REVIEW]`) | `Test-Path docs\implementation\phase-49\phase-49-completion-report.md` | ❌ Wave 0 |

### Sampling Rate
- **Per task commit:** `Push-Location tests; go test -v ./load; Pop-Location`
- **Per wave merge:** `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1`
- **Phase gate:** Full suite green + 17-scenario E2E matrix + independent review findings closed + human/PO sign-off.

### Wave 0 Gaps
- [ ] `scripts/tco_calculator.py` & `scripts/tests/test_tco_calculator.py` — implements `TCO = licensing + hardware + storage + WAN + operations` and sensitivity ranges (`P57-01`, `P57-04`).
- [ ] `tests/load/main.go` extensions (`-json-out`, mixed-signal/cardinality flags) + `tests/load/load_test.go` unit tests (`P57-01`, `P57-02`).
- [ ] WAN reduction benchmark test/command comparing raw vs. `flowagg`+`snmptrap`+`gzip` under identical datasets (`P57-03`).
- [ ] `scripts/verify-phase57-matrix.ps1` orchestrating the 17-scenario E2E & failure matrix (`P57-05`).

## Security Domain

`security_enforcement` is enabled (absent from `.planning/config.json`).

| ASVS Category | Applies | Standard Control |
|---|---|---|
| V2 Authentication | yes | mTLS SPIFFE SAN (`tests/load/main.go:228`) & SHA-256 Bearer (`verify-vertical-slice.ps1:180-198`) |
| V4 Access Control | yes | Cross-tenant isolation (`tests/isolation/isolation_test.go`) & Postgres `FORCE ROW LEVEL SECURITY` |
| V5 Input Validation | yes | Bounded `MaxFlowRecordsPerBatch = 10000` (`flows_handler.go:17`), `MaxPacketBytes = 65535` (`snmptrap/listener.go:26`) |
| V7 Error Handling / Logging | yes | `secret_ref` non-logging & redacted diagnostics verified in `P57-06` (`49-33`) |

## Open Questions (RESOLVED)

1. **Sequencing vs. Phases 54–56:** Since `.planning/phases/54-*`..`56-*` have no execution artifacts on disk yet, should Phase 57 plans include a pre-flight gate requiring Phases 54–56 completion (specifically `P54-03` Lite WAL, `P55-03`..`P55-06` Site Collector/WAN/HA, and `P56-02`..`P56-06` Archive Restore/Ops) before running the full 17-scenario matrix?
   - **RESOLVED:** Yes — `57-05-PLAN.md` Task 1 adds an explicit Wave 4 pre-flight check in `scripts/verify-phase57-matrix.ps1` so any unimplemented Phase 54–56 dependency is flagged immediately as `BLOCKED_ON_PHASE_54_56` rather than failing silently or faking results.

## Sources

### Primary (verified on disk)
- `tests/load/main.go:41-630` and `tests/load/load_test.go:1-115`
- `scripts/verify-vertical-slice.ps1:1-272`, `scripts/verify-api-e2e.ps1:1-87`, `scripts/verify-phase3-scale.ps1:1-236`, `scripts/check-agent-footprint.ps1:1-82`, `scripts/test-all.ps1:1-47`
- `deploy/compose/compose.yml:1-104`, `deploy/helm/zenvora/values.yaml:1-241`, `deploy/helm/zenvora/values-lite.yaml:1-95`, `deploy/helm/zenvora/values-openshift.yaml:1-41`
- `collectors/internal/netflow/flowagg.go:1-190`, `collectors/internal/snmptrap/listener.go:1-160`, `collectors/internal/sitebuf/buffer.go:1-80`, `collectors/internal/shard/consistent.go:1-60`
- `gateway/internal/sink/sink.go:1-80`, `gateway/internal/ingest/flows_handler.go:1-114`, `storage/writer/flows_cold_archiver.go:1-60`
- `tests/isolation/isolation_test.go:1-60`, `tests/contracts/test_phase48_conformance.py:1-60`
- `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:1-1023`
- `ai-workspace/competitor-replacement-research.md:1-121`

## Metadata

**Confidence breakdown:**
- Standard stack & harness: HIGH — read directly from `tests/load/main.go`, `scripts/`, `deploy/`
- Architecture & Phase 54–56 dependency gap: HIGH — verified directly on disk at `ad2a0f7`
- External competitor pricing: LOW (`[ASSUMED]` / `UNKNOWN` for IBM SevOne, BigPanda, Moogsoft) — requires explicit assumption bands in `tco-results.md`

**Research date:** 2026-12-18
**Valid until:** 2027-01-17 (30 days for stable harness/spec)
