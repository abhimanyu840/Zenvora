---
phase: 48-architecture-data-contracts
plan: "05"
subsystem: data-contracts
tags: [adr, json-schema, entity-model, relationship-model, topology, cmdb, inventory]
requires:
  - 48-02
  - 48-03
provides:
  - Canonical 8-family Entity contract (entity.v1.schema.json)
  - Canonical directed Relationship/Topology edge contract (relationship.v1.schema.json)
  - Optional CMDB & read-only allowlisted Generic Inventory Adapter contract (inventory-adapter.v1.schema.json)
affects:
  - Phase 49 (Postgres additive migrations for entities, entity_relationships, entity_source_records)
  - Phase 53 (Canonical models, authority resolver, inventory adapters)
key-files:
  created:
    - docs/adr/ADR-006-canonical-entity-and-relationship-contracts.md
    - docs/adr/ADR-012-optional-cmdb-and-generic-inventory.md
    - docs/architecture/phase-48/entity-model.md
    - docs/architecture/phase-48/relationship-model.md
    - docs/architecture/phase-48/cmdb-inventory.md
    - contracts/v1/entity.v1.schema.json
    - contracts/v1/relationship.v1.schema.json
    - contracts/v1/inventory-adapter.v1.schema.json
    - .planning/phases/48-architecture-data-contracts/48-05-SUMMARY.md
decisions:
  - "Standardized on immutable tenant-scoped Zenvora entity_id UUID and namespaced (source_instance_id, source_type, external_id) keys"
  - "Locked 8 entity families with typed extensions covering network chassis/interface/VRF/VLAN/BGP/OSPF/FC and full storage/SAN hierarchy"
  - "Locked 4-state entity/relationship lifecycle (discovered_staged, active, absent, tombstoned) aligned with ADR-010 missing_grace and max_tombstone_ratio=0.20"
  - "Locked relationship provenance_kind (observed, imported, inferred, manual), confidence [0..1], and L2/L3/SAN edge types (LLDP_NEIGHBOR, CDP_NEIGHBOR, BGP_PEER_OF, L3_NEXT_HOP, LOGGED_INTO_PORT, MASKED_TO)"
  - "Kept CMDB strictly optional (cmdb_ref nullable, standalone_no_cmdb first-class); forbidden arbitrary SQL in generic DB inventory adapters"
status: complete
completed: 2026-12-16
---

# Phase 48 Plan 05: Canonical Entity, Relationship & Optional CMDB/Inventory Contracts Summary

**Locked ADR-006, ADR-012, 3 architecture design docs, and 3 Draft 2020-12 JSON Schemas covering the 8-family canonical entity model, L2/L3/SAN relationship/topology edges, and standalone no-CMDB / allowlisted read-only generic inventory adapters.**

## Tasks Completed

1. **Task 1: Canonical Entity & Relationship Contracts (`48-07`, `48-08`)**
   - Created `docs/adr/ADR-006-canonical-entity-and-relationship-contracts.md`
   - Created `docs/architecture/phase-48/entity-model.md`
   - Created `docs/architecture/phase-48/relationship-model.md`
   - Created `contracts/v1/entity.v1.schema.json` (386 lines)
   - Created `contracts/v1/relationship.v1.schema.json` (199 lines)
2. **Task 2: Optional CMDB & Read-Only Generic Inventory Contract (`48-16`)**
   - Created `docs/adr/ADR-012-optional-cmdb-and-generic-inventory.md`
   - Created `docs/architecture/phase-48/cmdb-inventory.md`
   - Created `contracts/v1/inventory-adapter.v1.schema.json` (265 lines)

## Verification Results

All 3 JSON Schemas validated cleanly against JSON Schema Draft 2020-12 using Python `jsonschema.Draft202012Validator.check_schema`:

```text
jsonschema_installed: True
OK: contracts/v1/entity.v1.schema.json (386 lines, id=https://zenvora.io/contracts/v1/entity.v1.schema.json)
OK: contracts/v1/relationship.v1.schema.json (199 lines, id=https://zenvora.io/contracts/v1/relationship.v1.schema.json)
OK: contracts/v1/inventory-adapter.v1.schema.json (265 lines, id=https://zenvora.io/contracts/v1/inventory-adapter.v1.schema.json)
```

No runtime files were modified and no `git commit` was run (per Wave 3 executor instructions).

## Deviations from Plan

- Legacy planning prose in `48-05-PLAN.md` referenced "Hummingbird"; contracts standardize on live repo naming **Zenvora** (`zenvora.io`, `zenvora_app`, `proto/zenvora/ingest/v1/`).

## Self-Check: PASSED

All 9 target files were created and verified on disk.
