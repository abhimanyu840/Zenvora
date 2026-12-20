# Phase 48: Canonical Architecture, Versioned Data Contracts & Conformance Foundation - Context

**Gathered:** 2026-12-16
**Status:** Ready for planning

<domain>
## Phase Boundary

Deliver the repository-backed architecture audit, 16 ADRs (`ADR-003`..`ADR-016` alongside existing `ADR-001`..`ADR-002`), versioned JSON Schema / Protobuf / ClickHouse DDL data contracts (`contracts/v1/`), executable conformance fixture corpus + automated test suite (`tests/contracts/`), and staged migration/threat review package (`docs/architecture/phase-48/`) so Hummingbird can operate in Standalone, Aggregation, and **"Coexist Day 1 → Decommission Day 2"** replacement modes across **ScienceLogic SL1**, **LogicMonitor**, **IBM SevOne**, **BigPanda**, and **Moogsoft** at 5x–10x lower TCO.

Phase 48 produces **audit docs, ADRs, versioned contracts, and conformance tests only** — zero runtime rewrites or destructive database migrations (runtime implementation is queued in Phases 49–53).

</domain>

<decisions>
## Implementation Decisions

### Replacement Strategy & Universal Profile Packs
- **D-01 (Universal Profile Packs):** Generalize Phase 43–47's storage-only Ed25519-signed profile packs (`storage_profile_packs` in `storage/postgres/migrations/00019_storage_module_s0.sql`, `collectors/internal/storagepacks/`) into a **Universal Signed Profile Pack Contract (`universal-profile-pack.v1`)** covering SNMP `GetBulk` MIB tables, REST/Redfish, SSH, WinRM, `local-json`, and CEL health rules, while preserving 100% backwards compatibility with `storage-profile.v1.schema.json` via adapter. — **Reversibility:** `costly` — changing pack manifest structure later impacts `storage_profile_packs` and all future vendor packs.

### Network Telemetry, Flows & Auto-Discovery
- **D-02 (First-Class Network Flows, Traps/Syslog & Sub-Minute SNMP):** Add a first-class **`FlowRecord`** contract (NetFlow v9, IPFIX, sFlow), **SNMP Trap (`:162`) & Syslog (`:514`/`6514` TLS)** Site-Collector listeners, and **sub-minute SNMP `GetBulk` table polling** (`ifXTable`, BGP/OSPF, Entity-MIB) with counter-wrap/delta semantics to Phase 48 contracts. — **Reversibility:** `one-way` — `FlowRecord` and ClickHouse flow schema conventions become published ingestion contracts once agents/collectors emit them.
- **D-04 (Site-Collector Auto-Discovery & Topology Discovery):** Add a bounded, SSRF-guarded **Auto-Discovery & Topology Discovery Contract** covering allowlisted CIDR/seed scans, `sysObjectID`/API fingerprinting to auto-match Universal Profile Packs, L2/L3/SAN edge discovery (`LLDP`, `CDP`, `ARP`/`BGP`, `WWPN`/`IQN`), and `discovered_staged` vs. `auto-enroll` onboarding policy.

### Deterministic Open-Box Event Correlation (Non-AI)
- **D-03 (Deterministic Open-Box Correlation):** Add **Deterministic Open-Box Event Correlation & Enrichment Contracts** (`AlertEvent` lifecycle + fingerprint dedup, ingest-time CMDB/topology tag enrichment, flapping/maintenance/parent-down storm suppression, and transparent operator-editable tag + `K`-hop topology + `W`-minute window rules) to replace BigPanda and Moogsoft while keeping LLMs/RAG and black-box ML deferred out of Phase 48.

### TCO-First Infrastructure & Packaging
- **D-05 (Edge Pre-Aggregation, Cold Tiering & `lite` Parity):** Lock TCO-first rules into Phase 48: single-binary Go Site Collector with optional **edge 1-minute flow/trap pre-aggregation**, consistent-hash HA failover ring (upgrading `collectors/internal/shard/ring.go:17`), ClickHouse `Gorilla`/`Delta`+`ZSTD` hot tables + `1m/5m/1h` rollups + **SeaweedFS cold parquet/ZSTD tiering**, and **100% Phase 48 contract parity on single-node `lite` mode (no Kafka required)**. — **Reversibility:** `costly` — requiring Kafka-only semantics would break `lite` mode parity.
- **D-06 (Consolidated Wave Packaging):** Edit `05` and `06` in-place, write `ai-workspace/competitor-replacement-research.md`, consolidate Phase 48 into 9 wave-parallelized GSD plans (`48-01`..`48-09`), and queue runtime rollout Phases 49–53 in `.planning/ROADMAP.md`.

### Agent Discretion
- Exact JSON Schema / directory naming under `contracts/v1/` and `docs/architecture/phase-48/` (must stay compatible with `storage/profiles/schema/storage-profile.v1.schema.json` and `docs/adr/ADR-001..002`).
- Grouping of Workstreams A–G into 9 wave-parallelized plans (`48-01`..`48-09`) with strict dependency ordering.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Primary Specs & Research
- `ai-workspace/prompts/specs/05-HUMMINGBIRD-EXISTING-PROBLEMS.md` — Baseline problem statement & 5-competitor replacement intent
- `ai-workspace/prompts/specs/06-HUMMINGBIRD-PHASE-48-ARCHITECTURE-DATA-CONTRACTS.md` — Full Phase 48 architecture & data contracts program
- `ai-workspace/competitor-replacement-research.md` — Inside-repo audit, 5-competitor replacement/TCO analysis, contradictions & verified negatives

### Existing ADRs & Architecture
- `AGENTS.md` — Hard repo rules (multi-tenancy, `SEC-11`, `SEC-15`, bounded resources, no `unwrap()`)
- `docs/adr/ADR-001-saml-disposition.md` — ADR format convention
- `docs/adr/ADR-002-storage-module-architecture.md` — Storage D1–D9 decisions, reuse boundaries & `shard/ring.go:17` gap

### Existing Contracts & Schemas
- `proto/hummingbird/ingest/v1/ingest.proto` — Current `Envelope`, `IngestService`, `ConfigService`
- `proto/hummingbird/ingest/v1/metrics.proto` — Current `MetricSample`, `MetricKind`
- `proto/hummingbird/ingest/v1/events.proto` — Current `EventRecord`, `Heartbeat`
- `proto/hummingbird/ingest/v1/logs.proto` — Current `LogRecord`, `LogBatch`
- `storage/clickhouse/migrations/00001_init_telemetry.sql` — Current ClickHouse metrics + `1m/5m/1h` rollups
- `storage/clickhouse/migrations/00002_logs_events.sql` — Current ClickHouse `logs` & `events`
- `storage/postgres/migrations/00001_init_core.sql` — Core `entities`, `entity_relationships`, `incidents` with `FORCE ROW LEVEL SECURITY`
- `storage/postgres/migrations/00005_rca_resolution_enterprise.sql` — `entity_source_records`, `entity_merge_links`
- `storage/postgres/migrations/00019_storage_module_s0.sql` — 14 storage module tables + `storage_profile_packs`
- `storage/profiles/schema/storage-profile.v1.schema.json` — Existing declarative profile JSON Schema

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `collectors/internal/sitebuf/buffer.go`: 64 MiB atomic `.rec` disk FIFO buffer for Site Collectors.
- `collectors/internal/restapi/{auth.go,collector.go,ssrf.go,sync.go}` & `collectors/internal/vault/provider.go`: SSRF DNS-pinning, Vault KVv2 `secret_ref`, and auth lifecycle.
- `collectors/internal/storagepacks/` & `mapper/{profile.go,engine.go}`: Ed25519 pack verification and `cel-go` (`cost <= 10,000`) + GJSON mapper.
- `connectors/canonical/models.py` & `ai/correlation/engine.py`: OTel-aligned Pydantic models and 5m + 2-hop BFS correlation engine.

### Established Patterns
- Every Postgres table enforces `FORCE ROW LEVEL SECURITY` via `nullif(current_setting('app.tenant_id', true), '')::uuid`.
- Secrets are stored exclusively in Vault and referenced by `secret_ref`.
- `scripts/validate-storage-profile.py` validates declarative packs using Python stdlib (+ optional PyYAML) with zero new dependencies.

### Integration Points
- `proto/hummingbird/ingest/v1/ingest.proto` (`Envelope` extension for `source_instance_id`, `FlowBatch`, `EntityBatch`).
- `connectors/resolution/precedence.py` (replace hardcoded `DEFAULT_SOURCE_PRECEDENCE` with attribute-level authority policy).
- `collectors/internal/shard/ring.go:17` (upgrade modulo FNV-1a to consistent-hash ring).

</code_context>

<specifics>
## Specific Ideas

- "Coexist Day 1 → Decommission Day 2" migration wedge: ingest from ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, or Moogsoft first, then retire them domain-by-domain once local parity is verified.
- Keep `lite` (no Kafka) and `standard` (Kafka KRaft) 100% contract-identical.

</specifics>

<deferred>
## Deferred Ideas

- Runtime Go/Rust/Python implementation of Universal Profile Packs, SNMP `GetBulk`/Trap/Syslog, consistent-hash ring, and Auto-Discovery → **Phase 50**.
- Runtime NetFlow/IPFIX/sFlow collector, edge 1m pre-aggregation, and ClickHouse/SeaweedFS flow tiering → **Phase 51**.
- Runtime Deterministic Open-Box Correlation engine & 3rd-party alert webhook catalog → **Phase 52**.
- Canonical Envelope/Provenance/`lite` storage migrations → **Phase 49**; Capability-aware connector runtime & attribute-authority reconciliation → **Phase 53**.
- LLM/RAG/ML predictive analytics → remains out of scope per `05` §2.2.

</deferred>

---

*Phase: 48-architecture-data-contracts*
*Context gathered: 2026-12-16*
