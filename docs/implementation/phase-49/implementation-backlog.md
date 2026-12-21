# Phase 49 Implementation Backlog (`49-01`..`49-34` -> Phases 54–57) (`49-03` / `P54-01`)

**Date:** 2026-12-21  
**Plan:** `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-01-PLAN.md` (Wave 1, Requirement `P54-01`)  
**Source Spec:** `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:120-880`  
**Requirement Authority:** `.planning/REQUIREMENTS.md:46-82` (`P54-01`..`P57-07`)  
**AI/LLM Scope (`D-54-05`):** Zero new AI/LLM features, predictive analytics, AI-based RCA, or autonomous remediation.

---

## 1. Complete Work-Package Mapping (`49-01`..`49-34`)

### Phase 54 — Handoff Baseline, Proto Envelope Completion, Durable Lite Spool & Vertical Slice Parity
**Gate Targets:** `G0`, `G1`, `G2`, `G3`, `G5` (partial)

| WP | Spec Title | Req ID | Depends On | Status | Evidence Labels | `[HUMAN REVIEW]` Gate | Primary Acceptance Gate / Deliverable |
|---|---|---|---|---|---|---|---|
| `49-01` | Verify Phase 48 completion and decision authority | `P54-01` | — | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Inherits 5 open ADR gates | `docs/implementation/phase-49/phase-48-handoff.md` (this wave) + `49-18` ADR-004 extension flag |
| `49-02` | Establish the Phase 49 repository baseline | `P54-01` | `49-01` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | `docs/implementation/phase-49/repository-baseline.md` (records `ad2a0f7` & `b2fa4e1`) |
| `49-03` | Build contract-to-code traceability and prioritize backlog | `P54-01` | `49-01`, `49-02` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | `contract-to-code-matrix.md` + `implementation-backlog.md`; `test_phase48_conformance.py` `55/55` |
| `49-04` | Implement the versioned contract package | `P54-02` | `49-03` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | Regenerate `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` fields `5..9`, `16..17` (`D-54-01`); drift CI check |
| `49-05` | Implement canonical tenant, source, and entity identity | `P54-05` | `49-04` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | `[HUMAN REVIEW]` tenant boundary | `00021` `source_instance_id` backfill & deterministic merge/split + cross-tenant fail-closed tests |
| `49-06` | Implement canonical relationships and topology evidence | `P54-05` | `49-05` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | Observed vs. inferred edge separation in `api/app/routers/topology.py` + tombstone expiry tests |
| `49-07` | Implement source provenance and attribute-level authority | `P54-05` | `49-05` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | Field-level authority & conflict audit in `api/app/routers/authority.py` + `00025` |
| `49-08` | Implement freshness, quality, and synchronization state | `P54-05` | `49-05` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | 4-timestamp freshness transitions in `api/app/routers/sources_freshness.py` (failed poll never overwrites last-success) |
| `49-09` | Implement canonical ingestion envelope & delivery guarantees | `P54-02` | `49-04` | `CONFLICTING` | `CODE_PRESENT`, `CONTRACT_TESTED` | **`[HUMAN REVIEW]` (`ADR-008`)** `tenant_id` derivation | Wire getters in `envelope_adapter.go:107-119`; bounded DLQ/quarantine & audited dry-run replay |
| `49-10` | Implement metric, log, event, and alert normalization | `P54-05` | `49-09` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | — | Native & imported signal normalization with raw-payload retention & unit/timestamp tests |
| `49-11` | Implement first end-to-end native collection path | `P54-06` | `49-09`, `49-10` | `PARTIAL` | `CODE_PRESENT` | — | 1 Rust agent + 1 Go agentless target -> gateway -> store -> local API/UI (`vertical-slice-report.md`) |
| `49-12` | Implement first external-platform aggregation path | `P54-06` | `49-08`, `49-10` | `PARTIAL` | `CODE_PRESENT` | — | `connectors/servicenow/` initial/incremental sync, duplicate idempotency, outage retains local `stale` data |
| `49-19` | Deliver Lite ingestion without Kafka | `P54-03` | `49-09` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | — | Durable bounded WAL/spool + jittered replay in `LiteSink` (`sink.go:188-228`); Lite `FlowsWriter` path in `flows_handler.go:49-114` |
| `49-20` | Implement deployment profile config & capability reporting | `P54-04` | `49-19` | `PARTIAL` | `CODE_PRESENT` | — | `lite`/`standard`/`distributed` capability report via `GET /api/v1/workspace-status` (`overview.py:419-426`, `D-54-03`) |
| `49-21` | Enforce Lite/distributed contract parity | `P54-04` | `49-19`, `49-20` | `MISSING` | — | — | CI parity tests running identical fixtures through `LiteSink` and `KafkaSink` (`lite-profile-validation.md`) |

### Phase 55 — Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA
**Gate Targets:** `G4`

| WP | Spec Title | Req ID | Depends On | Status | Evidence Labels | `[HUMAN REVIEW]` Gate | Primary Acceptance Gate / Deliverable |
|---|---|---|---|---|---|---|---|
| `49-13` | Consolidate shared agentless collection runtime | `P55-01` | `49-11` | `PARTIAL` | `CODE_PRESENT` | `[HUMAN REVIEW]` Vault `secret_ref` (`ADR-015`) | Shared concurrency/timeout budgets, circuit breaking, non-logging `secret_ref`, per-target health across `collectors/internal/{snmp,winrm,ssh,k8s,cloud,restapi}` |
| `49-14` | Package Go Site Collector as single deployable binary | `P55-02` | `49-13` | `PARTIAL` | `CODE_PRESENT` | — | `/healthz`+`/readyz`, OS/arch matrix, systemd + Windows lifecycle, checksums, CycloneDX SBOM (`site-collector-design-and-operations.md`); `agent/` untouched |
| `49-15` | Implement durable Site Collector buffering & WAN recovery | `P55-03` | `49-14` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | — | Extend `sitebuf/buffer.go`: per-tenant quotas, stdlib `compress/gzip`, jittered retry, eviction audit, queue/age/drop telemetry (`wan-buffering-and-recovery.md`) |
| `49-16` | Implement safe NetFlow/IPFIX edge pre-aggregation | `P55-04` | `49-15` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | — | Extend `netflow/flowagg.go`: raw-preservation policy, sampling/late-record accounting, bytes-saved counters, reconciliation tests |
| `49-17` | Implement SNMP trap deduplication & safe aggregation | `P55-05` | `49-15` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | — | Extend `snmptrap/listener.go`: dedup/occurrence windows preserving clear/recovery transitions (`edge-aggregation-validation.md`) |
| `49-18` | Implement Site Collector HA & ownership/failover semantics | `P55-06` | `49-15`, **ADR-004 ext.** | `CONFLICTING` | `CODE_PRESENT`, `UNIT_TESTED` | **`[HUMAN REVIEW]`** split-brain/fencing ADR ext. | Lease-backed ownership, monotonic epoch fencing (`shard/lease.go`), takeover & partition self-fencing over `flowagg`/`snmptrap` windows |

### Phase 56 — ClickHouse Storage Efficiency, Cold-Archive Restore, Local-First Query Budgets, Security & Operations
**Gate Targets:** `G5`, `G6` (partial)

| WP | Spec Title | Req ID | Depends On | Status | Evidence Labels | `[HUMAN REVIEW]` Gate | Primary Acceptance Gate / Deliverable |
|---|---|---|---|---|---|---|---|
| `49-22` | Implement ClickHouse storage & query efficiency baseline | `P56-01` | `49-19` | `PARTIAL` | `CODE_PRESENT` | — | Benchmark harness over `00001..00003`: `ZSTD(1)` vs `LZ4`, `Gorilla`/`Delta`, batching, merge pressure |
| `49-23` | Implement tiered retention and rollups | `P56-02` | `49-22` | `PARTIAL` | `CODE_PRESENT` | — | Rollup reconciliation, SeaweedFS Apache-2.0 non-paid compliance, `ObjectReader`/`RestoreFlows` in `flows_cold_archiver.go` (`storage-benchmark-report.md`) |
| `49-24` | Establish query performance & local-first read guarantees | `P56-03` | `49-12`, `49-22` | `PARTIAL` | `CODE_PRESENT` | — | Automated audit proving zero synchronous vendor HTTP on routine GET routes; query budgets, freshness headers, slow-query diagnostics |
| `49-25` | Implement tenant, identity, credential & ingestion security controls | `P56-04` | `49-09`, `49-18` | `PARTIAL` | `CODE_PRESENT` | **`[HUMAN REVIEW]` (`ADR-001`, `002`, `008`, `012`, `015`)** | Automated trust-boundary test suite (cross-tenant, forged `source_instance_id`, RBAC/audit, `secret_ref` redaction, SSRF, `cel-go` `10,000` cap) (`security-review.md`) |
| `49-26` | Implement operational health and diagnostics | `P56-05` | `49-15`, `49-20` | `PARTIAL` | `CODE_PRESENT` | — | `/healthz` vs `/readyz` (no recursion), spool/drop counters in `/api/v1/workspace-status`, redacted diagnostics bundle, 9 tested failure runbooks |
| `49-27` | Build release, upgrade, migration, and rollback workflows | `P56-06` | `49-20`, `49-23` | `PARTIAL` | `CODE_PRESENT` | — | Startup schema/version compat checks, backup prerequisites, Lite<->Standard<->Distributed upgrade/rollback docs & tests |

### Phase 57 — Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness
**Gate Targets:** `G6`, `G7`

| WP | Spec Title | Req ID | Depends On | Status | Evidence Labels | `[HUMAN REVIEW]` Gate | Primary Acceptance Gate / Deliverable |
|---|---|---|---|---|---|---|---|
| `49-28` | Define a reproducible TCO benchmark harness | `P57-01` | `49-22`, `49-24` | `MISSING` | — | — | `TCO = licensing + hardware + storage + WAN + operations` calculator across `lite` & `distributed` (`tco-benchmark-methodology.md`) |
| `49-29` | Benchmark resource efficiency & establish budgets | `P57-02` | `49-28` | `MISSING` | — | — | Sustained/burst/overload/backlog-drain measurements across agent, Site Collector, gateway, Kafka, PG, CH, SeaweedFS |
| `49-30` | Prove edge reduction and WAN efficiency | `P57-03` | `49-16`, `49-17`, `49-28` | `MISSING` | — | — | Raw vs. edge-aggregated + trap-dedup + compressed WAN byte reduction ratios with explicit fidelity/delay trade-offs |
| `49-31` | Produce evidence-based competitive TCO comparison | `P57-04` | `49-29`, `49-30` | `MISSING` | — | — | 5-competitor comparison (SL1, LogicMonitor, SevOne, BigPanda, Moogsoft); dated public facts vs. assumptions (`tco-results.md`) |
| `49-32` | Execute end-to-end conformance & failure testing | `P57-05` | `49-18`, `49-21`, `49-23`, `49-25` | `MISSING` | — | — | 17-scenario E2E matrix with exact commands, versions, fixtures, and simulated vs. real labels (`end-to-end-test-report.md`) |
| `49-33` | Independent code, architecture, and security review | `P57-06` | `49-25`, `49-32` | `MISSING` | — | **`[HUMAN REVIEW]`** non-author review | Severity-classified findings & remediation re-test report (no self-attestation) |
| `49-34` | Phase 49 release-readiness & next-phase handoff | `P57-07` | `49-31`, `49-33` | `MISSING` | — | **`[HUMAN REVIEW]`** PO release sign-off | `docs/implementation/phase-49/phase-49-completion-report.md` + measured Phase 58 backlog |

---

## 2. Dependency Flow & Sequencing Rationale

```text
Phase 54 (G0-G3, G5-lite):
  49-01 -> 49-02 -> 49-03 -> 49-04 -> 49-09 [HR: ADR-008]
                                   \-> 49-05 -> {49-06, 49-07, 49-08}
                                        49-09 -> 49-10 -> {49-11, 49-12}
                                        49-09 -> 49-19 -> 49-20 -> 49-21

Phase 55 (G4):
  49-11 -> 49-13 -> 49-14 -> 49-15 -> {49-16, 49-17, 49-18 [ADR-004 ext.]}

Phase 56 (G5-G6):
  49-19 -> 49-22 -> 49-23 -> 49-27
  {49-12, 49-22} -> 49-24
  {49-09, 49-18} -> 49-25 [HR: ADR-001/002/008/012/015]
  {49-15, 49-20} -> 49-26

Phase 57 (G6-G7):
  {49-22, 49-24} -> 49-28 -> {49-29, 49-30} -> 49-31
  {49-18, 49-21, 49-23, 49-25} -> 49-32 -> 49-33 [HR] -> 49-34 [HR]
```

**Sequencing Note:** `49-04` (proto sync) and `49-19` (Lite WAL/spool + Lite `FlowsHandler`) must complete before `49-21` (Lite/Distributed parity CI) and `49-11`/`49-12` (vertical slice report) can establish non-Kafka end-to-end evidence. `49-18` is explicitly gated on the **ADR-004 HA fencing extension** (Rule 7).

---

## 3. Summary Counts
- **Total Work Packages:** `34` (`49-01`..`49-34`)
  - Phase 54: `15` (`49-01`..`49-12`, `49-19`..`49-21`)
  - Phase 55: `6` (`49-13`..`49-18`)
  - Phase 56: `6` (`49-22`..`49-27`)
  - Phase 57: `7` (`49-28`..`49-34`)
- **Work Packages Carrying Explicit `[HUMAN REVIEW]` Security/Governance Gates:** `7` (`49-05`, `49-09`, `49-13`, `49-18`, `49-25`, `49-33`, `49-34`)
- **Work Packages Adding New AI/LLM Scope:** `0` (`D-54-05`)
