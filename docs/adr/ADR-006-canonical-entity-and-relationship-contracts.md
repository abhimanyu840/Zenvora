# ADR-006: Canonical Entity & Relationship Contracts (`48-07`, `48-08`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phases 49 and 53)
- **Date:** 2026-12-16
- **Requirements:** `48-07`, `48-08`
- **Baseline:** `ad2a0f7`
- **Contracts:** [entity.v1.schema.json](../../contracts/v1/entity.v1.schema.json), [relationship.v1.schema.json](../../contracts/v1/relationship.v1.schema.json)
- **Design Docs:** [entity-model.md](../architecture/phase-48/entity-model.md), [relationship-model.md](../architecture/phase-48/relationship-model.md)
- **Related:** [ADR-002](ADR-002-storage-module-architecture.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md), [ADR-010](ADR-010-freshness-checkpoints-and-tombstones.md), [ADR-012](ADR-012-optional-cmdb-and-generic-inventory.md)

## Context

Zenvora unifies inventory and topology from first-party Rust host agents, Go agentless/universal collectors (SNMP, SSH, WinRM, K8s, Cloud, REST/Redfish), storage modules, and third-party platforms (ServiceNow, Dynatrace, ManageEngine, ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft).

Three structural gaps exist in the current entity and relationship definitions:

1. **Identity collision risk in `entities` and `entity_source_records`:** `storage/postgres/migrations/00001_init_core.sql:71-81` keys `entities` by `UNIQUE (tenant_id, entity_type, external_id)` (line `80`), and `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` keys `entity_source_records` by `UNIQUE (tenant_id, source_system, external_id)` (line `27`). Neither model namespaces `external_id` by immutable `source_instance_id`, nor defines a formal `discovered_staged` / `active` / `absent` / `tombstoned` lifecycle.
2. **Flat, untyped entity attributes:** `connectors/canonical/models.py:104-119` (`CanonicalEntity`) uses an untyped `attributes: dict[str, Any]` with normalization for only 5 OTel keys (`host.name`, `host.id`, `net.host.ip`, `service.name`, `cloud.provider` at lines `62-99`). It lacks typed families for network (`chassis`, `interface`, `vrf`, `vlan`, `bgp_peer`, `ospf_neighbor`) and storage (`array`, `controller`, `pool`, `volume`, `lun`, `port`, `host_group`, `replication_pair`, `nas_share`, `san_zone`, `san_fabric`) hierarchies.
3. **Unstructured relationships without provenance kind:** `storage/postgres/migrations/00001_init_core.sql:83-93` (`entity_relationships`) stores only `source TEXT NOT NULL DEFAULT 'discovered'` (line `90`) and `confidence DOUBLE PRECISION` (line `89`). `connectors/canonical/models.py:121-130` (`CanonicalRelationship`) accepts any unconstrained string `relationship_type` and carries no `provenance_kind` (`observed`, `imported`, `inferred`, `manual`), no four-timestamp envelope, and no L2/L3/SAN typed edge vocabulary.

Note on live repository baseline: live Protobuf paths use `proto/zenvora/ingest/v1/`, live Postgres roles use `zenvora_app`, and live Postgres migrations span `00001..00020`. Legacy planning docs referenced "Hummingbird"; canonical contracts standardize on **Zenvora** (`zenvora.io`).

## Decision

1. **Tenant-scoped immutable `entity_id` with 8 canonical entity families:**
   - Every canonical entity (`contracts/v1/entity.v1.schema.json`) carries an immutable Zenvora-assigned UUID `entity_id` scoped to `tenant_id` (UUID).
   - Entities belong to exactly one of **8 families**: `compute`, `container_k8s`, `cloud`, `network`, `storage`, `application`, `business_service`, `observability_source`.
   - Each family supports an optional strongly-typed `extension` sub-object (`additionalProperties: false`) covering network (`network_role`: `chassis`, `interface`, `vrf`, `vlan`, `bgp_peer`, `ospf_neighbor`, `fc_switch`, `fc_port`) and storage (`storage_level`: `site`, `array`, `controller`, `pool`, `volume`, `lun`, `port`, `host_group`, `replication_pair`, `nas_share`, `san_fabric`, `san_zone`) hierarchies.

2. **Formal four-state entity & relationship lifecycle:**
   - Every entity and relationship carries `lifecycle_state` in `{"discovered_staged", "active", "absent", "tombstoned"}`.
   - Auto-discovery defaults new entities to `discovered_staged` (unless tenant policy explicitly enables auto-enrollment to `active`).
   - Missed full-sync observations transition `active` → `absent` (aligned with ADR-010 `missing_grace`, recording `missing_since` and `missed_sync_count`) → `tombstoned` (after threshold or explicit delete, subject to the `max_tombstone_ratio = 0.20` safety valve).

3. **Namespaced external keys and bounded attributes:**
   - External IDs are stored as an array of `(source_instance_id, source_type, external_id)` tuples (never bare `source_system`).
   - `labels` are strictly bounded to `<= 16` keys and `<= 128` bytes per value (matching `AGENTS.md`).
   - `raw_attrs` is bounded to `<= 64` properties in JSON Schema and `<= 4096` bytes JSONB in Postgres (matching `storage/postgres/migrations/00019_storage_module_s0.sql:136`).
   - `cmdb_ref` is strictly optional (`nullable`), ensuring Zenvora-native inventory operates with zero CMDB dependency ([ADR-012](ADR-012-optional-cmdb-and-generic-inventory.md)).

4. **Directed typed topology edges with provenance kind & confidence:**
   - Every canonical relationship (`contracts/v1/relationship.v1.schema.json`) carries an immutable `relationship_id`, `source_entity_id`, `target_entity_id`, `source_instance_id`, `direction` (`directed` | `bidirectional`), `relationship_type`, `provenance_kind` (`observed` | `imported` | `inferred` | `manual`), `confidence` (`[0.0, 1.0]`), `lifecycle_state`, optional bounded `evidence`, and four-timestamp provenance (`source_event_time`, `observed_time`, `collected_time`, `ingested_time`).
   - Standardizes L2/L3/SAN edge types including `LLDP_NEIGHBOR`, `CDP_NEIGHBOR`, `BGP_PEER_OF`, `OSPF_NEIGHBOR`, `L3_NEXT_HOP`, `LOGGED_INTO_PORT`, and `MASKED_TO`, alongside compute, Kubernetes, cloud, application, and business-service edges.

## Existing Reuse Boundaries (Verified)

- **`connectors/canonical/models.py:15-101`:** Reuses `normalize_fqdn`, `normalize_short_hostname`, `is_routable_ip`, `normalize_ip`, and `_normalize_otel_attributes` for canonical normalization rules.
- **`storage/postgres/migrations/00001_init_core.sql:71-93`:** Extends existing `entities` and `entity_relationships` tables additively in Phase 49 (keeping `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants).
- **`storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-65`:** Reuses `entity_source_records`, `entity_merge_links`, and `entity_resolution_candidates` lineage, replacing `(tenant_id, source_system, external_id)` uniqueness with `(tenant_id, source_instance_id, external_id)`.
- **`storage/postgres/migrations/00019_storage_module_s0.sql:116-200`:** Reuses storage hierarchy fields (`vendor`, `model`, `serial`, `firmware`, `raw_bytes`, `usable_bytes`, `used_bytes`, `free_bytes`, `wwpn`, `iqn`, `fabric`) and the `octet_length(raw_attrs::text) <= 4096` guard.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Keep `UNIQUE (tenant_id, entity_type, external_id)` as the canonical entity key** | Collides across multiple instances of the same vendor or when an entity changes subtype; breaks immutable cross-source resolution. |
| **Allow arbitrary unconstrained `attributes` / `labels` dictionaries** | Causes unbounded Postgres JSONB bloat and violates `AGENTS.md` label budgets (`<= 16` keys, `<= 128` bytes/value). |
| **Store only a single `source` string on `entity_relationships` (`00001_init_core.sql:90`)** | Cannot distinguish observed LLDP/BGP/SAN edges from imported CMDB claims, heuristic inferences, or audited manual links during RCA and correlation. |
| **Require ServiceNow CI classes as the canonical entity taxonomy** | Couples Zenvora's core topology model to a single optional vendor; breaks standalone no-CMDB deployments. |

## Consequences

- **Positive:** One consistent 8-family entity and typed relationship contract powers compute, K8s, cloud, network L2/L3, storage/SAN, applications, and business services.
- **Positive:** `discovered_staged` prevents unapproved auto-discovery scans from polluting production dashboards and alert correlation.
- **Positive:** `provenance_kind` + `confidence` lets deterministic correlation and RCA weight observed L2/L3/SAN edges above heuristic inferences.
- **Trade-off:** Phase 49 must additively migrate `entities`, `entity_relationships`, and `entity_source_records` to carry `entity_family`, `lifecycle_state`, `source_instance_id`, `provenance_kind`, and four timestamps before enforcing new constraints.
