# Phase 48 Research — Canonical Architecture, Versioned Data Contracts & Conformance Foundation

**Date:** 2026-12-16  
**Feeds:** Plans `48-01` through `48-09` (Waves 1–4)  
**Primary Inputs:** [05-HUMMINGBIRD-EXISTING-PROBLEMS.md](../../../ai-workspace/prompts/specs/05-HUMMINGBIRD-EXISTING-PROBLEMS.md), [06-HUMMINGBIRD-PHASE-48-ARCHITECTURE-DATA-CONTRACTS.md](../../../ai-workspace/prompts/specs/06-HUMMINGBIRD-PHASE-48-ARCHITECTURE-DATA-CONTRACTS.md), [competitor-replacement-research.md](../../../ai-workspace/competitor-replacement-research.md), [48-CONTEXT.md](./48-CONTEXT.md)

---

## Executive Technical Synthesis

Phase 48 is a **documentation, ADR, versioned contract (`contracts/v1/*.schema.json`), and executable conformance test (`tests/contracts/`)** phase. Executors must inspect the dirty working tree (`ad2a0f7` + 89 uncommitted/untracked entries across Phases 42–47) without modifying, stashing, or committing any existing runtime code.

### Verified Codebase Conventions & Constraints for Phase 48 Executors

1. **ADR Format (`docs/adr/`):**
   - Existing ADRs: `ADR-001-saml-disposition.md` and `ADR-002-storage-module-architecture.md`.
   - Next free ADR number is **`ADR-003`**. Plans `48-02`..`48-07` author `ADR-003` through `ADR-016` using the exact ADR structure (`Context`, `Decision`, `Rejected Alternatives`, `Consequences`, `Migration Impact`, `Status`).
2. **Protobuf & Telemetry Contracts (`proto/hummingbird/ingest/v1/`):**
   - Existing files: `ingest.proto`, `metrics.proto`, `logs.proto`, `events.proto`.
   - `Envelope` (`ingest.proto:10-21`) currently carries only `tenant_id`, `host_id`, `schema_version`, `sent_at`, and `oneof payload { metrics, logs, events, heartbeat }`.
   - Phase 48 (`48-06`) defines the v2/additive extension contract (`source_id`, `source_instance_id`, `collection_method`, `observed_at`, `idempotency_key`, `correlation_id`, `FlowBatch`, `EntityBatch`) in `contracts/v1/ingestion-envelope.v1.schema.json` and draft proto/DDL specs without breaking existing `schema_version = 1` producers.
3. **ClickHouse Compression & Rollups (`storage/clickhouse/migrations/`):**
   - `00001_init_telemetry.sql` uses `Gorilla`+`ZSTD(1)` for float gauges, `Delta(8)`+`ZSTD(1)` for timestamps/counters, `AggregatingMergeTree` for `metrics_1m` (90d), `metrics_5m` (180d), and `metrics_1h` (365d).
   - `48-04` and `48-06` extend this exact pattern for `network_flows` + `5m`/`1h` top-talker rollups + SeaweedFS cold parquet/ZSTD archive tiering.
4. **PostgreSQL Multi-Tenancy & Secret Hygiene (`storage/postgres/migrations/`):**
   - `00001..00020` enforce `FORCE ROW LEVEL SECURITY` with `nullif(current_setting('app.tenant_id', true), '')::uuid` on every tenant-scoped table and `secret_ref`-only credential references (Vault KVv2 `tenants/<tenant_id>/<secret_ref>`).
   - `00005_rca_resolution_enterprise.sql:27` keys `entity_source_records` by `(tenant_id, source_system, external_id)` without `source_instance_id` — `48-03` and `48-09` document the additive migration path (Phase 49).
5. **Storage Profile Pack Compatibility (`storage/profiles/` & `scripts/validate-storage-profile.py`):**
   - Existing schema: `storage/profiles/schema/storage-profile.v1.schema.json` (`apiVersion: "hummingbird/storage-profile/v1"`, `BUDGET_LIMITS`: `max_calls <= 5000`, `max_seconds <= 300`, `max_fanout <= 128`, `max_pages <= 100`, `max_bytes <= 16_777_216`).
   - `48-07` ensures `contracts/v1/universal-profile-pack.v1.schema.json` accepts/adapts all `hummingbird/storage-profile/v1` packs cleanly.
6. **Zero New Dependencies for Conformance Suite (`48-08`):**
   - `api/pyproject.toml` configures `pytest` (`pythonpath = [".", ".."]`) with `pydantic` v2 already installed (used in `connectors/canonical/models.py`), and `scripts/validate-storage-profile.py` uses Python stdlib (+ optional PyYAML).
   - Therefore, `tests/contracts/test_phase48_conformance.py` MUST use **Python stdlib + `pydantic` v2** (already installed in `.venv` / Python) and **must not** require `pip install` of any new package.

### Wave Execution Topology
- **Wave 1 (`48-01`):** Repository baseline, overlap matrix, current architecture inventory, and gap matrix.
- **Wave 2 (`48-02`, `48-03`, `48-04` in parallel):** Operating modes/collection strategies/target architecture (`48-02`), provenance/authority/freshness/checkpoints (`48-03`), and local-first tiering/`lite` parity/pipeline health (`48-04`).
- **Wave 3 (`48-05`, `48-06` in parallel):** Entity/relationship/CMDB contracts (`48-05`), telemetry/`FlowRecord`/envelope/versioning contracts (`48-06`).
- **Wave 4 (`48-07`):** Universal Profile Packs/Auto-Discovery/Connector Manifest/Open-Box Correlation contracts (`48-07`).
- **Wave 5 (`48-08`):** Executable fixture corpus + conformance suite (`48-08`).
- **Wave 6 (`48-09`):** Migration matrix + `[HUMAN REVIEW]` threat review + sign-off checkpoint (`48-09`).
