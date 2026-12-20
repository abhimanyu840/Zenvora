# Canonical Entity Model (`48-07`)

**Date:** 2026-12-16  
**Plan:** `48-05-PLAN.md` (Wave 3, Requirement `48-07`)  
**ADR:** [ADR-006](../../adr/ADR-006-canonical-entity-and-relationship-contracts.md)  
**Schema:** [entity.v1.schema.json](../../../contracts/v1/entity.v1.schema.json)

---

## 1. Identity & Multi-Tenant Scoping

Every canonical entity is uniquely owned by a single tenant (`tenant_id`, enforced by Postgres `FORCE ROW LEVEL SECURITY`) and assigned an immutable Zenvora UUID `entity_id`.

| Field | Role | Mutability | Constraint |
|---|---|---|---|
| `tenant_id` | Multi-tenant RLS isolation boundary | Immutable | UUID |
| `entity_id` | Canonical Zenvora entity identity | Immutable | UUID |
| `source_instance_id` | Primary asserting `SourceInstance` UUID | Reassignable on authority change | UUID |
| `external_ids[]` | Namespaced `(source_instance_id, source_type, external_id)` keys | Append/update per source | `1..64` items |
| `site_id` | Optional site/datacenter affinity | Mutable | `<= 128` chars |

Live migration note: `storage/postgres/migrations/00001_init_core.sql:71-81` currently enforces `UNIQUE (tenant_id, entity_type, external_id)`, and `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` enforces `UNIQUE (tenant_id, source_system, external_id)`. Phase 49 additively migrates external identity lookups to `UNIQUE (tenant_id, source_instance_id, external_id)` per [ADR-009](../../adr/ADR-009-provenance-and-attribute-authority.md).

---

## 2. Eight Canonical Entity Families

| # | `entity_family` | Representative `entity_type` Values | Typed Extension (`extension.kind`) |
|---|---|---|---|
| 1 | `compute` | `host`, `vm`, `bare_metal`, `hypervisor` | `ext_compute` (`os_name`, `os_version`, `architecture`, `cpu_cores`, `memory_bytes`, `virtualization`, `hypervisor_host`) |
| 2 | `container_k8s` | `cluster`, `namespace`, `node`, `pod`, `container`, `deployment`, `statefulset`, `k8s_service`, `ingress` | `ext_container_k8s` (`cluster_name`, `namespace`, `node_name`, `workload_kind`, `container_image`) |
| 3 | `cloud` | `cloud_account`, `region`, `vpc`, `subnet`, `managed_db`, `load_balancer`, `object_bucket` | `ext_cloud` (`provider`, `account_id`, `region`, `availability_zone`, `vpc_id`, `instance_type`) |
| 4 | `network` | `network_chassis`, `network_interface`, `vrf`, `vlan`, `bgp_peer`, `ospf_neighbor`, `router`, `switch`, `firewall`, `fc_switch`, `fc_port` | `ext_network` (`network_role`, `vendor`, `model`, `sys_object_id`, `if_index`, `if_name`, `speed_mbps`, `admin_status`, `oper_status`, `vrf_name`, `route_distinguisher`, `vlan_id`, `local_asn`, `peer_asn`, `peer_ip`, `bgp_state`) |
| 5 | `storage` | `storage_site`, `storage_array`, `storage_controller`, `storage_pool`, `storage_volume`, `storage_lun`, `storage_port`, `storage_host_group`, `storage_replication_pair`, `nas_share`, `san_fabric`, `san_zone` | `ext_storage` (`storage_level`, `vendor`, `model`, `serial`, `firmware`, `tier`, `port_type`, `wwpn`, `iqn`, `fabric`, `is_thin`, `raw_bytes`, `usable_bytes`, `used_bytes`, `free_bytes`) |
| 6 | `application` | `service`, `microservice`, `process`, `database_instance`, `queue`, `endpoint`, `runtime` | `ext_application` (`service_name`, `runtime`, `version`, `environment`, `listen_port`) |
| 7 | `business_service` | `business_service`, `application_group`, `product`, `cost_center`, `sla_tier` | `ext_business_service` (`owner_team`, `cost_center`, `criticality_tier`, `sla_target_pct`) |
| 8 | `observability_source` | `collector`, `agent`, `site_collector`, `source_instance`, `connector` | `ext_observability_source` (`source_type`, `agent_version`, `operating_mode`) |

Storage hierarchy alignment: `ext_storage` fields reuse the live DDL columns established in `storage/postgres/migrations/00019_storage_module_s0.sql:116-200` (`storage_arrays`, `storage_pools`, `storage_ports`).

---

## 3. Entity Lifecycle State Machine

```text
  auto-discovery (default)
          │
          ▼
  ┌──────────────────┐   operator approve /   ┌──────────┐
  │ discovered_staged│ ──auto-enroll policy──►│  active  │◄── re-observed
  └──────────────────┘                        └────┬─────┘
          │                                        │ missed full sync
          │ operator reject                        ▼
          │                                   ┌──────────┐
          │                                   │  absent  │  (ADR-010 missing_grace)
          │                                   └────┬─────┘
          ▼                                        │ threshold / explicit delete
  ┌────────────────────────────────────────────────▼─────┐
  │                      tombstoned                      │
  │   (retained tombstone_retention_days, default 30d)   │
  └──────────────────────────────────────────────────────┘
```

| State | Included in Active Topology? | Alerts Enabled? | Notes |
|---|---|---|---|
| `discovered_staged` | No (visible in Staging UI) | No | Default target for new auto-discovered devices and unapproved CMDB imports |
| `active` | Yes | Yes | Normal monitored/correlated entity |
| `absent` | Marked degraded/absent | Optional staleness notice | Maps to ADR-010 `missing_grace`; tracks `missing_since` and `missed_sync_count` |
| `tombstoned` | No (audit/history only) | No | Subject to ADR-010 mass-delete guard (`max_tombstone_ratio = 0.20`) |

---

## 4. Bounded Resource Limits & Normalization

| Field | Hard Limit | Enforcement Layer | Reference |
|---|---|---|---|
| `labels` | `<= 16` keys, `<= 128` bytes/value | JSON Schema + gateway + DB | `AGENTS.md` label budget |
| `raw_attrs` | `<= 64` properties, `<= 4096` bytes serialized | JSON Schema (`maxProperties`) + Postgres `CHECK` | `00019_storage_module_s0.sql:136` |
| `external_ids` | `1..64` entries per entity | JSON Schema | `entity.v1.schema.json` |
| `identity_signals.ip_addresses` | `<= 32` routable IPs (no loopback/unspecified/multicast) | JSON Schema + normalizer | `connectors/canonical/models.py:32-55` |
| `identity_signals.mac_addresses` | `<= 32` MACs | JSON Schema | `entity.v1.schema.json` |
| `name` / `fqdn` | Lowercased, trailing dot stripped | Normalizer | `connectors/canonical/models.py:15-29` |

---

## 5. Compatibility With Existing Code

- `connectors/canonical/models.py:104-119` (`CanonicalEntity`) continues to operate in Phase 48; Phase 53 adds `entity_family`, `lifecycle_state`, `external_ids`, `extension`, `timestamps`, and optional `cmdb_ref` while preserving `normalize_fqdn`, `normalize_short_hostname`, and `normalize_ip`.
- `cmdb_ref` is strictly optional (`null` allowed), keeping Zenvora-native inventory self-sufficient ([ADR-012](../../adr/ADR-012-optional-cmdb-and-generic-inventory.md)).
