# ADR-012: Optional CMDB & Read-Only Generic Inventory Adapters (`48-16`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phases 49 and 53)
- **Date:** 2026-12-16
- **Requirements:** `48-16`
- **Baseline:** `ad2a0f7`
- **Contract:** [inventory-adapter.v1.schema.json](../../contracts/v1/inventory-adapter.v1.schema.json)
- **Design Doc:** [cmdb-inventory.md](../architecture/phase-48/cmdb-inventory.md)
- **Related:** [ADR-006](ADR-006-canonical-entity-and-relationship-contracts.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md), [ADR-010](ADR-010-freshness-checkpoints-and-tombstones.md)

## Context

Many observability platforms assume ServiceNow CMDB is the center of the universe and degrade badly for customers that:
- Operate **without any CMDB** (mid-market teams, isolated OT/air-gap enclaves, greenfield deployments).
- Maintain inventory in a custom internal database, asset spreadsheet, or legacy tool rather than ServiceNow.
- Need to safely read inventory tables from a customer database without granting arbitrary SQL execution rights.

In Zenvora today, `connectors/resolution/precedence.py:8-13` places `"servicenow"` first in `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")`, which implicitly favors ServiceNow globally even when no CMDB is configured or when a CMDB row is months stale.

## Decision

1. **Zenvora-native inventory is first-class; CMDB is strictly optional:**
   - Every canonical entity (`contracts/v1/entity.v1.schema.json`) keeps `cmdb_ref` strictly `nullable`.
   - `mode = "standalone_no_cmdb"` is a fully supported production operating mode. Host agents, site collectors, Kubernetes/cloud discovery, and manual UI tags populate complete ownership (`owner_team`, `business_service`, `cost_center`, `environment`) directly in Zenvora with zero external CMDB.

2. **ServiceNow is one optional connector, never the canonical model:**
   - `adapter_kind` enumerates `native_zenvora`, `cmdb_servicenow`, `cmdb_generic_api`, `readonly_db_allowlisted`, and `csv_file_drop`.
   - No canonical entity field, table name, or relationship type requires ServiceNow naming (`sys_id`, `cmdb_ci_*`). External IDs are namespaced by `(tenant_id, source_instance_id, external_id)` per [ADR-009](ADR-009-provenance-and-attribute-authority.md).

3. **Strict read-only, allowlisted generic inventory query adapter (arbitrary SQL forbidden):**
   - `contracts/v1/inventory-adapter.v1.schema.json` enforces `"read_only": { "const": true }` and `"arbitrary_sql_forbidden": { "const": true }`.
   - Generic database adapters (`adapter_kind = "readonly_db_allowlisted"`) **only** execute named, pre-reviewed, parameterized query templates referenced by `template_ref` inside `allowlisted_queries`.
   - Inline raw SQL strings are rejected by schema (`additionalProperties: false`) and runtime validation.
   - Every query enforces bounded `max_rows` (`<= 50,000`), `timeout_seconds` (`<= 60`), strictly typed `allowed_parameters`, and Vault-only `secret_ref` credentials (zero embedded passwords/tokens).

4. **Safe reconciliation and conflict-queue rules:**
   - Unmatched external rows follow `reconciliation_policy.auto_create_entities` (default `false` in `cmdb_enrichment` mode to prevent ghost entities; `true` only when onboarding into `default_onboarding_state = "discovered_staged"`).
   - Attribute conflicts are resolved by [ADR-009](ADR-009-provenance-and-attribute-authority.md) attribute-level authority rules (or queued in a bounded conflict queue with `conflict_ttl_days`, default `30`).
   - Mass-delete protection enforces `max_tombstone_ratio` (default `0.20`) per [ADR-010](ADR-010-freshness-checkpoints-and-tombstones.md).

## Existing Reuse Boundaries (Verified)

- **`storage/postgres/migrations/00005_rca_resolution_enterprise.sql:53-68`:** Reuses `entity_resolution_candidates` (`status IN ('pending', 'merged', 'rejected')`) as the review-queue pattern for ambiguous cross-source entity matches and staged conflicts.
- **`collectors/internal/vault/provider.go` & `docs/adr/ADR-002-storage-module-architecture.md:28`:** Reuses Vault KVv2 `secret_ref` isolation for any external CMDB/DB credential.
- **`connectors/resolution/precedence.py:24-74`:** Phase 53 replaces the ServiceNow-first global tuple with per-attribute authority rules.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Allow administrators to paste arbitrary SQL into the UI for generic DB inventory** | Introduces SQL injection, destructive DML/DDL risk, unbounded table scans, and credential exfiltration surface; violates human-review security gates. |
| **Model Zenvora's canonical entity table directly on ServiceNow `cmdb_ci_*` classes** | Locks standalone and non-ServiceNow customers into an irrelevant third-party schema and complicates network/storage hierarchies. |
| **Automatically hard-merge or hard-delete entities on any CMDB sync mismatch** | Creates ghost entities from stale CMDB exports and silently wipes active monitored hosts during partial CMDB refreshes. |
| **Require a CMDB integration before enabling correlation or RCA** | Blocks pilot deployments in air-gapped and SMB/mid-market environments; Zenvora-native topology and labels are sufficient for full correlation. |

## Consequences

- **Positive:** Greenfield and air-gapped customers run full Zenvora discovery, topology, alerting, and correlation with zero CMDB dependency.
- **Positive:** Customers with custom SQL asset databases get safe, auditable, parameterized inventory sync without arbitrary SQL execution risk.
- **Positive:** Human-review conflict staging prevents stale CMDB exports from corrupting live discovered inventory.
- **Trade-off:** Adding a new customer-specific SQL query shape requires registering a reviewed `template_ref` rather than typing ad-hoc SQL in the UI.
