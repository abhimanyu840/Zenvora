# Canonical Relationship & Topology Model (`48-08`)

**Date:** 2026-12-16  
**Plan:** `48-05-PLAN.md` (Wave 3, Requirement `48-08`)  
**ADR:** [ADR-006](../../adr/ADR-006-canonical-entity-and-relationship-contracts.md)  
**Schema:** [relationship.v1.schema.json](../../../contracts/v1/relationship.v1.schema.json)

---

## 1. Purpose & Relationship Record Structure

Live table `storage/postgres/migrations/00001_init_core.sql:83-93` (`entity_relationships`) currently tracks only `source_entity_id`, `target_entity_id`, `relationship_type`, `confidence`, and a bare `source TEXT DEFAULT 'discovered'` string.

The v1 canonical relationship contract adds:
- Immutable `relationship_id` (UUID) scoped to `tenant_id`
- Immutable `source_instance_id` (UUID) linking every edge to the `SourceInstance` registry ([ADR-009](../../adr/ADR-009-provenance-and-attribute-authority.md))
- `direction`: `"directed"` (default) or `"bidirectional"`
- `provenance_kind`: `"observed" | "imported" | "inferred" | "manual"`
- `lifecycle_state`: `"discovered_staged" | "active" | "absent" | "tombstoned"`
- Bounded `evidence` object (`protocol`, `discovery_method`, `local_port`, `remote_port`, `vrf_name`, `vlan_id`, `fabric`, `last_verified_at`)
- Four-timestamp provenance envelope (`source_event_time`, `observed_time`, `collected_time`, `ingested_time`)
- Optional `manual_override` audit reference (`actor`, `reason`, `audit_log_id`, `expires_at`)

---

## 2. Canonical Relationship Taxonomy

### 2.1 Layer 2 / Layer 3 Network Relationships

| `relationship_type` | Source → Target Example | Typical `provenance_kind` | Default Direction |
|---|---|---|---|
| `LLDP_NEIGHBOR` | `network_interface` → `network_interface` (or `chassis`) | `observed` | `bidirectional` |
| `CDP_NEIGHBOR` | `network_interface` → `network_interface` (or `chassis`) | `observed` | `bidirectional` |
| `BGP_PEER_OF` | `bgp_peer` / `router` → `bgp_peer` / `router` | `observed` | `bidirectional` |
| `OSPF_NEIGHBOR` | `router` / `network_interface` → `router` / `network_interface` | `observed` | `bidirectional` |
| `L3_NEXT_HOP` | `router` / `vrf` → `router` / `network_interface` | `observed` | `directed` |
| `HAS_INTERFACE` | `network_chassis` → `network_interface` | `observed` | `directed` |
| `MEMBER_OF_VLAN` | `network_interface` → `vlan` | `observed` | `directed` |
| `BOUND_TO_VRF` | `network_interface` → `vrf` | `observed` | `directed` |
| `AGGREGATES_LINK` | `network_interface` (LAG) → `network_interface` | `observed` | `directed` |
| `CONNECTED_TO` | `host` / `switch` → `switch` / `network_interface` | `observed` / `imported` | `bidirectional` |

### 2.2 Storage & SAN Relationships

| `relationship_type` | Source → Target Example | Typical `provenance_kind` |
|---|---|---|
| `LOGGED_INTO_PORT` | `host` / initiator (`wwpn`/`iqn`) → `storage_port` / `fc_port` | `observed` |
| `MASKED_TO` | `storage_volume` / `storage_lun` → `storage_host_group` / `host` | `observed` |
| `ZONED_WITH` | `host` (`wwpn`) → `storage_port` (`wwpn`) | `observed` |
| `EXPOSED_BY` | `storage_volume` / `storage_lun` → `storage_port` | `observed` |
| `CARVED_FROM` | `storage_volume` → `storage_pool` | `observed` |
| `CONTAINS_POOL` | `storage_array` → `storage_pool` | `observed` |
| `CONTAINS_VOLUME` | `storage_array` / `storage_pool` → `storage_volume` | `observed` |
| `REPLICATES_TO` | `storage_volume` / `storage_array` → `storage_volume` / `storage_array` | `observed` |
| `MOUNTED_ON` / `ATTACHED_TO` / `HOSTS_LUN` | `storage_volume` ↔ `host` / `vm` / `datastore` | `observed` / `inferred` |

### 2.3 Compute, Kubernetes, Cloud & Application Relationships

- **Infrastructure:** `RUNS_ON`, `HOSTED_BY`, `MEMBER_OF`, `SCHEDULED_ON`, `DEPENDS_ON`, `ROUTES_TO`, `CONTAINS`, `DEPLOYED_IN`, `MANAGED_BY`
- **Application & Business Service:** `CALLS`, `READS_FROM`, `WRITES_TO`, `PRODUCES_TO`, `CONSUMES_FROM`, `SUPPORTS_SERVICE`, `OWNED_BY`, `AFFECTS`

---

## 3. Provenance Kind & Confidence Semantics

| `provenance_kind` | Meaning | Default Confidence | Authority Rank in Conflicts |
|---|---|---|---|
| `manual` | Operator-asserted edge with immutable `audit_log_id` | `1.0` | #1 (while unexpired/unrevoked) |
| `observed` | Directly observed via protocol (LLDP, CDP, BGP, OSPF, FC login, K8s API, agent socket/mount) | `0.95` – `1.0` | #2 |
| `imported` | Imported from CMDB or external inventory adapter | `0.75` – `0.90` | #3 |
| `inferred` | Heuristic inference (e.g., subnet/ARP correlation, flow pattern, naming match) | `0.40` – `0.85` | #4 |

**RCA & Correlation Rule:** Deterministic BFS root-cause traversal and parent-down storm suppression weight edge traversal by `confidence` and allow operators to set minimum `confidence` thresholds (e.g., `>= 0.80` for automatic parent-down suppression) so low-confidence `inferred` edges never silently suppress critical alerts.
