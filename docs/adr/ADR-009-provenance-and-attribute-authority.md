# ADR-009: Multi-Instance Source Provenance & Attribute-Level Authority (`48-11`, `48-12`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phases 49 and 53)
- **Date:** 2026-12-16
- **Requirements:** `48-11`, `48-12`
- **Baseline:** `ad2a0f7`
- **Contracts:** [source-instance.v1.schema.json](../../contracts/v1/source-instance.v1.schema.json), [provenance.v1.schema.json](../../contracts/v1/provenance.v1.schema.json)
- **Design Doc:** [provenance-and-ownership.md](../architecture/phase-48/provenance-and-ownership.md)
- **Related:** [ADR-002](ADR-002-storage-module-architecture.md), [ADR-010](ADR-010-freshness-checkpoints-and-tombstones.md)

## Context

Zenvora sits above existing enterprise tools (ServiceNow CMDB, Dynatrace, ManageEngine, ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft) and combines them with first-party Rust host agents and Go site collectors. Large enterprises routinely operate **multiple instances** of the same vendor product inside a single tenant (for example, `servicenow-prod-us`, `servicenow-prod-eu`, or two separate `dynatrace` environments).

Two structural gaps in the current codebase prevent safe multi-instance ingestion and explainable attribute ownership:

1. **No `source_instance_id` separation:** `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` keys `entity_source_records` by `UNIQUE (tenant_id, source_system, external_id)` (line `27`). Two instances of the same `source_system` emitting colliding `external_id` values (e.g., numeric IDs or identical CI sys_ids across sandboxes) silently overwrite each other. Likewise, `storage/postgres/migrations/00004_topology_correlation.sql:20-30` keys `connector_watermarks` by `(tenant_id, connector_kind, connector_name)` with no immutable `source_instance_id` foreign key.
2. **Static global precedence without provenance or decay:** `connectors/resolution/precedence.py:8-13` defines a hardcoded `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")`. Although `merge_attributes` (`connectors/resolution/precedence.py:24-74`) accepts a `field_precedence` mapping (line `28`), it tracks no source timestamps, no mapping profile version, no stale-source fallback, no manual override audit trail, and no `source_instance_id`.
3. **Missing four-timestamp provenance:** Current `proto/zenvora/ingest/v1/ingest.proto` carries only `sent_at` (per `docs/architecture/phase-48/gap-matrix.md:18`), making it impossible to distinguish vendor event time from collector scrape time or gateway ingest time during replays, backfills, or outage recovery.

Note on live repository baseline: live Protobuf paths use `proto/zenvora/ingest/v1/`, live Postgres roles use `zenvora_app`, and live Postgres migrations span `00001..00020`.

## Decision

1. **Separate `source_type` from `source_instance_id`:**
   - `source_type` (connector family/product, e.g. `servicenow`, `dynatrace`, `manageengine`, `agent`, `snmp_collector`, `restapi`) is **never** used as an identity key.
   - Every configured integration, agent fleet, or site collector is registered as a first-class **`SourceInstance`** (`contracts/v1/source-instance.v1.schema.json`) with an immutable `source_instance_id` (UUID) scoped to `tenant_id` (UUID), plus human-readable `instance_key`, `operating_mode` (`standalone` | `aggregation` | `coexist_day1`), `site_id`, `cadence_seconds`, and Vault-only `secret_ref` (reusing `ADR-002:28` / `collectors/internal/vault/provider.go` — `tenants/<tenant_id>/<secret_ref>`).
   - Target Postgres uniqueness key for Phase 49 migration: replace `UNIQUE (tenant_id, source_system, external_id)` (`00005_rca_resolution_enterprise.sql:27`) with `UNIQUE (tenant_id, source_instance_id, external_id)` (preserving `source_type` as a non-unique indexed attribute).

2. **Enforce four-timestamp provenance on every canonical observation and attribute assertion:**
   - Every provenance envelope (`contracts/v1/provenance.v1.schema.json`) carries four distinct RFC 3339 UTC timestamps:
     - `source_event_time` (nullable): When the event or attribute change actually occurred at the originating vendor/host, if reported.
     - `observed_time`: When the collector/agent/webhook observed the state (or `source_event_time` if exact and authoritative).
     - `collected_time`: When the Zenvora collector, agent, or connector fetched/received the payload.
     - `ingested_time`: When the Zenvora ingestion gateway/control plane persisted or accepted the record.
   - Every provenance envelope also records `mapping_profile_id` and `mapping_profile_version` (supporting Universal Profile Packs `universal-profile-pack.v1` and legacy `zenvora/storage-profile/v1`), plus `raw_record_ref` (optional bounded reference, never raw credentials) and `ingestion_mode` (`push` | `pull` | `webhook` | `replay` | `manual_override`).

3. **Replace hardcoded `DEFAULT_SOURCE_PRECEDENCE` with a configurable per-attribute authority matrix:**
   - Resolution operates per `(tenant_id, entity_id, attribute_name)` using tenant-configurable authority policy rules defined in [provenance-and-ownership.md](../architecture/phase-48/provenance-and-ownership.md) §3.
   - Each rule declares an ordered list of candidate authorities (matching `source_instance_id` or `source_type`), an optional `max_age_seconds` freshness ceiling, and a `stale_fallback` policy (`allow_lower_rank_if_fresh` | `keep_last_known` | `mark_unknown`).
   - Deterministic tie-breaking order:
     1. Active, unexpired **manual override** (requires `actor`, `reason`, `audit_log_id`, and optional `expires_at`; stored in immutable append-only `audit_logs` per `00005_rca_resolution_enterprise.sql:88-103`).
     2. Highest-ranked authority whose assertion is **non-null, non-empty, and fresh** (within `max_age_seconds` based on `observed_time`).
     3. If all higher-ranked authorities are stale beyond `max_age_seconds`, apply `stale_fallback` (default: `allow_lower_rank_if_fresh`).
     4. Tie between equal-rank sources: latest `observed_time`, then latest `ingested_time`, then lexicographically smallest `source_instance_id` (fully deterministic, replay-safe).
   - Non-winning assertions are **retained** in `entity_source_records` with provenance so operators can inspect conflicts and explain "why does this attribute have this value?" without re-querying vendors.

4. **Multi-tenant RLS and secret hygiene:**
   - Both `source_instances` and provenance tables enforce `FORCE ROW LEVEL SECURITY` using `nullif(current_setting('app.tenant_id', true), '')::uuid` and grant DML to `zenvora_app` (matching `00005_rca_resolution_enterprise.sql:105-146`).
   - Raw passwords, API tokens, and private keys are **forbidden** in `SourceInstance` records and provenance envelopes; only `secret_ref` strings are permitted.

## Existing Reuse Boundaries (Verified)

- **`storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-65`:** Reuses `entity_source_records`, `entity_merge_links`, and `entity_resolution_candidates` table lineage; Phase 49 adds `source_instance_id` and four-timestamp provenance columns additively before deprecating the old unique constraint.
- **`storage/postgres/migrations/00005_rca_resolution_enterprise.sql:88-103`:** Reuses append-only `audit_logs` (`trg_audit_logs_immutable`) for manual attribute override auditing.
- **`connectors/resolution/precedence.py:24-74`:** Reuses the pure-function merge shape and `field_precedence` concept; Phase 53 extends/replaces the default tuple with tenant-scoped authority policies and staleness-aware ranking.
- **`docs/adr/ADR-002-storage-module-architecture.md:28`:** Reuses Vault KVv2 `secret_ref` isolation (`tenants/<tenant_id>/<secret_ref>`).

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Keep `UNIQUE (tenant_id, source_system, external_id)` and encode instance name in `source_system` (e.g. `servicenow_eu`)** | Breaks connector-type grouping, authority policies keyed by `source_type`, and schema validation; causes string-parsing drift across Go/Python/SQL layers. |
| **Single `timestamp` column (`last_seen_at` / `sent_at`)** | Conflates vendor event occurrence time with collector scrape time and gateway ingest time, breaking backfills, replay idempotency, and freshness SLA reporting. |
| **Global last-write-wins across all sources** | Allows a noisy or stale telemetry feed to overwrite authoritative CMDB ownership tags (`owner_team`, `business_service`, `cost_center`) or allows an offline CMDB export to clobber live agent IP/OS state. |
| **Store only the winning merged value and discard losing assertions** | Eliminates explainability, makes manual override rollback impossible, and prevents auditing source conflicts during "Coexist Day 1 → Decommission Day 2" migrations. |

## Consequences

- **Positive:** Multiple instances of the same vendor coexist cleanly within a single tenant with zero `external_id` collisions.
- **Positive:** Every entity attribute value is explainable back to a specific `source_instance_id`, `mapping_profile_version`, four timestamps, and authority rule (or audited manual override).
- **Positive:** Replay and backfill operations never silently overwrite live authoritative state or corrupt freshness clocks.
- **Trade-off:** Phase 49 must perform an additive Postgres migration (`source_instances` + `source_instance_id` column + backfill) before switching the unique constraint on `entity_source_records`.
- **Trade-off:** Retaining non-winning source assertions slightly increases Postgres row footprint relative to overwrite-only merging, mitigated by per-source-instance latest-state storage rather than unbounded per-poll attribute history.
