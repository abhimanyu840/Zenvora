# Phase 48 Competitor-Replacement Gap & Reuse Matrix (`48-03`)

**Date:** 2026-12-16  
**Plan:** `48-01-PLAN.md` (Wave 1, Requirement `48-03`)  
**Competitors Targeted:** ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft  
**Classification Vocabulary:** `EXISTS_AND_VERIFIED` | `EXISTS_BUT_PARTIAL` | `EXISTS_BUT_UNVERIFIED` | `MISSING` | `CONFLICTING_DESIGNS` | `NOT_IN_SCOPE`

---

## 1. Core Phase 48 Capability Matrix (17 Capabilities)

| # | Capability | Classification | Evidence / Citation | Notes |
|---|---|---|---|---|
| 1 | Multi-tenant RLS isolation (`FORCE ROW LEVEL SECURITY`) | `EXISTS_BUT_UNVERIFIED` | `storage/postgres/migrations/00001_init_core.sql:5-16`, `00019_storage_module_s0.sql:1-5` | Enforced in SQL migrations; `00019` pending `[HUMAN REVIEW]` before live DB apply |
| 2 | Secret hygiene (`secret_ref` + Vault KVv2) | `EXISTS_BUT_PARTIAL` | `docs/adr/ADR-002-storage-module-architecture.md:39`, `00019_storage_module_s0.sql:73`, `api/app/secrets.py` | Vault pattern exists; needs unified contract across non-storage connectors |
| 3 | Gateway listener split (`all`/`agent`/`ingest`/`live`) | `EXISTS_BUT_UNVERIFIED` | `gateway/cmd/gateway/listeners.go:19-47` | Implemented uncommitted in Phase 42; pending `VER-01` sign-off |
| 4 | Per-tenant gateway rate & concurrency budgets (`429`) | `EXISTS_BUT_UNVERIFIED` | `gateway/internal/budget/limiter.go:14-31` | Implemented uncommitted in Phase 42 (`200` RPS, burst `400`, `32` in-flight) |
| 5 | Canonical ingestion envelope (`source_instance_id`, `observed_at`, `idempotency_key`) | `MISSING` | `proto/zenvora/ingest/v1/ingest.proto:10-21` | Only carries `tenant_id`, `host_id`, `schema_version`, `sent_at`, `metrics/logs/events/heartbeat` |
| 6 | Multi-instance source registry (`source_instance_id` uniqueness) | `MISSING` | `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` | `entity_source_records` keyed by `(tenant_id, source_system, external_id)` without `source_instance_id` |
| 7 | Attribute-level authority policy & freshness decay | `EXISTS_BUT_PARTIAL` | `connectors/resolution/precedence.py:8-29` | Has `field_precedence` parameter, but defaults to hardcoded `DEFAULT_SOURCE_PRECEDENCE` with no freshness decay |
| 8 | Canonical entity & relationship model (L2/L3/SAN/app + `discovered_staged`) | `EXISTS_BUT_PARTIAL` | `storage/postgres/migrations/00001_init_core.sql:71-93`, `connectors/canonical/models.py:1-60` | Generic `entities`/`entity_relationships` tables exist; lacks formal L2/L3/SAN/app edge taxonomy & `discovered_staged` state |
| 9 | Bounded declarative mapper (`GJSON` + `cel-go`) | `EXISTS_BUT_UNVERIFIED` | `mapper/profile.go:9-15`, `docs/adr/ADR-002-storage-module-architecture.md:40` | Hard caps (`16` labels, `128` bytes, `128` rules, `10_000` items, CEL cost `10_000`) exist |
| 10 | Site collector bounded disk FIFO buffer | `EXISTS_BUT_UNVERIFIED` | `collectors/internal/sitebuf/buffer.go:15-23` | `64 MiB` total / `4 MiB` item cap atomic `.rec` buffer implemented in Phase 44 |
| 11 | Consistent-hash HA collector sharding | `CONFLICTING_DESIGNS` | `collectors/internal/shard/ring.go:7-18` vs. `48-CONTEXT.md:29` (`D-05`) | Current code uses modulo FNV-1a (`h.Sum64() % uint64(shardCount)`); Phase 48 locks consistent-hash ring upgrade (Phase 50) |
| 12 | Signed profile pack verification (Ed25519) | `EXISTS_BUT_PARTIAL` | `storage/postgres/migrations/00019_storage_module_s0.sql:33-49`, `collectors/internal/storageprofile/` | Implemented for storage packs only; not yet generalized to non-storage packs |
| 13 | Storage module inventory, rules & UI | `EXISTS_BUT_PARTIAL` | `storage/profiles/packs/hitachi-configuration-manager.json`, `ui/packages/mfe-storage/` | Simulator-tested; real Hitachi array validation pending (`ROADMAP.md:117`) |
| 14 | Deterministic BFS alert correlation (5m + 2-hop) | `EXISTS_BUT_PARTIAL` | `ai/correlation/engine.py:1-60` | Works on `entity_relationships`; lacks tag rules, flapping/parent-down suppression, maintenance suppression |
| 15 | ClickHouse hot rollups (`1m`/`5m`/`1h`) | `EXISTS_BUT_UNVERIFIED` | `storage/clickhouse/migrations/00001_init_telemetry.sql:17-112` | `Gorilla`/`Delta`+`ZSTD(1)` + `AggregatingMergeTree` implemented for metrics only |
| 16 | Versioned JSON Schema contract suite (`contracts/v1/` + `tests/contracts/`) | `MISSING` | Verified absent prior to Phase 48 Waves 3–5 | Only `storage/profiles/schema/storage-profile.v1.schema.json` exists today |
| 17 | SAML 2.0 / Auth disposition & platform branding | `CONFLICTING_DESIGNS` | `docs/adr/ADR-001-saml-disposition.md:1-17`, `repository-baseline.md` §4 | SAML disabled via `503` (ADR-001); `hummingbird` vs. `zenvora` rename is half-applied on disk |

---

## 2. Competitor-Replacement Capability Matrix (`D-01`..`D-05`)

| Decision ID | Capability | Target Competitors | Classification | Current Gap | Target Rollout Phase |
|---|---|---|---|---|---|
| **D-01** | `universal_profile_packs` (SNMP `GetBulk`, REST/Redfish, SSH, WinRM, `local-json`, CEL health rules; backwards compatible with `storage-profile.v1`) | ScienceLogic SL1, LogicMonitor | `EXISTS_BUT_PARTIAL` | `storage/profiles/schema/storage-profile.v1.schema.json` is storage-only (`zenvora/storage-profile/v1`); generalize via `universal-profile-pack.v1` | Contract: `48-07` · Runtime: Phase 50 |
| **D-02a** | `snmp_getbulk_and_traps` (sub-minute `GetBulk` table polling, SNMP Trap `:162`, Syslog `:514`/`6514` TLS) | ScienceLogic SL1, LogicMonitor, IBM SevOne | `MISSING` | `0` hits for `GetBulk|snmptrap|TrapListener|ListenSyslog` in `collectors/`, `gateway/`, `proto/` | Contract: `48-06` · Runtime: Phase 50 |
| **D-02b** | `network_flows_ipfix_netflow_sflow` (first-class `FlowRecord`, ClickHouse flow tables + `5m`/`1h` top-talker rollups) | IBM SevOne | `MISSING` | `0` hits for `FlowRecord|NetFlow|IPFIX|sFlow` across `collectors/`, `gateway/`, `proto/`, `agent/`, `storage/` | Contract: `48-06` · Runtime: Phase 51 |
| **D-03** | `open_box_event_correlation` (`AlertEvent` lifecycle, fingerprint dedup, CMDB/topology enrichment, flapping/maintenance/parent-down suppression, transparent tag + `K`-hop + `W`-min rules) | BigPanda, Moogsoft | `EXISTS_BUT_PARTIAL` | `ai/correlation/engine.py:1-60` has 5m + 2-hop BFS only; no open-box rule schema or storm suppression | Contract: `48-07` · Runtime: Phase 52 |
| **D-04** | `site_autodiscovery` (allowlisted CIDR/seed scan, `sysObjectID`/API fingerprinting, L2/L3/SAN edge discovery, `discovered_staged` vs. `auto-enroll`) | ScienceLogic SL1, LogicMonitor | `MISSING` | No CIDR/seed auto-discovery contract or fingerprinting engine exists | Contract: `48-07` · Runtime: Phase 50 |
| **D-05** | `tco_tiering_and_lite_parity` (edge 1m pre-aggregation, consistent-hash ring, ClickHouse `ZSTD` + SeaweedFS cold parquet tiering, 100% `lite` no-Kafka parity) | All 5 (5x–10x TCO wedge) | `EXISTS_BUT_PARTIAL` | Hot `ZSTD` rollups exist (`00001_init_telemetry.sql`); cold SeaweedFS tiering, edge 1m pre-agg, and consistent-hash ring (`shard/ring.go:17`) are missing | Contract: `48-04` · Runtime: Phases 49–51 |

### Out of Scope for Phase 48 (`NOT_IN_SCOPE`)

- LLM/RAG/black-box ML predictive analytics or autonomous remediation (`48-CONTEXT.md:26,103`).
- Runtime Go/Rust/Python code rewrites or destructive DB migrations (`48-CONTEXT.md:11`).

---

## 3. Mandatory Reuse Inventory (Do NOT Duplicate in Phases 48–53)

| Reusable Asset | Path | What It Already Provides |
|---|---|---|
| Disk FIFO buffer | `collectors/internal/sitebuf/buffer.go` | `64 MiB` total / `4 MiB` per-item atomic `.rec` FIFO buffer for Site Collectors |
| Storage profile schema & validator | `storage/profiles/schema/storage-profile.v1.schema.json`, `scripts/validate-storage-profile.py` | Draft 2020-12 schema (`zenvora/storage-profile/v1`) + zero-dependency Python validator |
| Storage engine & rules | `collectors/internal/storageengine/`, `collectors/internal/storagerules/` | Declarative pipeline engine, `async_job` HTTP `202` handling, health rule evaluator |
| Storage profile packs & simulator | `collectors/internal/storagepacks/hitachicm/`, `storage/profiles/packs/` | Ed25519 pack loader, Go simulator, OneView parity fixtures |
| REST API / SSRF / Auth | `collectors/internal/restapi/` | Auth lifecycle, connect-time DNS-pinning SSRF guard, control-plane sync |
| Vault provider | `collectors/internal/vault/` | Tenant-scoped KVv2 `secret_ref` resolution (`tenants/<tenant_id>/<secret_ref>`) |
| Shared Go mapper | `mapper/{profile.go,engine.go,flatten.go}` | Bounded `gjson` + sandboxed `cel-go` (`16` labels, `128` bytes, cost `10_000`) |
| Gateway split & budget limiter | `gateway/cmd/gateway/listeners.go`, `gateway/internal/budget/limiter.go` | Profile-based listener isolation and LRU per-tenant rate/concurrency limiting |
| Storage DB schema draft | `storage/postgres/migrations/00019_storage_module_s0.sql` | 14 RLS-enforced storage tables including `storage_profile_packs` |
| Canonical Python models | `connectors/canonical/models.py` | OTel-aligned Pydantic v2 normalization helpers (`FQDN`, hostname, IP) |
| Correlation BFS engine | `ai/correlation/engine.py` | 5m sliding window + 2-hop undirected recursive CTE BFS |

---

## 4. Prioritized Decision Backlog for Downstream Phase 48 Waves

1. **Wave 2 (`48-02..48-04`):** Lock operating modes (`Standalone`, `Aggregation`, `Coexist Day 1 → Decommission Day 2`), `source_instance_id` + attribute-authority policy, and `lite` no-Kafka parity + SeaweedFS cold tiering rules in `ADR-003..ADR-010`.
2. **Wave 3 (`48-05..48-06`):** Author `contracts/v1/` JSON Schemas for `Entity`, `Relationship`, `Metric`, `Log`, `Event`, `FlowRecord`, and additive `IngestionEnvelope` using live `proto/zenvora/ingest/v1/` paths (not deleted `proto/hummingbird/` paths).
3. **Wave 4 (`48-07`):** Author `universal-profile-pack.v1.schema.json` (with backwards-compatibility adapter for `zenvora/storage-profile/v1`), `auto-discovery.v1.schema.json`, and open-box `alert-correlation.v1.schema.json`.
4. **Wave 5–6 (`48-08..48-09`):** Build zero-new-dependency `tests/contracts/` conformance suite (Python stdlib + Pydantic v2), migration matrix for Phases 49–53, and `[HUMAN REVIEW]` threat model.
5. **Repo Hygiene (outside Phase 48):** Finish reconciling the in-progress `hummingbird` → `zenvora` rename (`464` dirty entries) and update stale references in `AGENTS.md`, `STATE.md`, and `48-RESEARCH.md`.
