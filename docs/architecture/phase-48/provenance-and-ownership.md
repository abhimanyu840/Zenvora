# Provenance, Source Instance Registry & Attribute-Level Ownership (`48-11`, `48-12`)

**Date:** 2026-12-16  
**Plan:** `48-03-PLAN.md` (Wave 2, Requirements `48-11`, `48-12`)  
**ADR:** [ADR-009](../../adr/ADR-009-provenance-and-attribute-authority.md)  
**Schemas:** [source-instance.v1.schema.json](../../../contracts/v1/source-instance.v1.schema.json), [provenance.v1.schema.json](../../../contracts/v1/provenance.v1.schema.json)

---

## 1. Source Identity Model: `source_type` vs. `source_instance_id`

Live schema `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` currently enforces:

```sql
UNIQUE (tenant_id, source_system, external_id)
```

This fails when a tenant integrates two or more instances of the same vendor (for example, `servicenow-us` and `servicenow-eu`, or two Dynatrace tenants). Phase 48 mandates a strict separation:

| Field | Role | Mutable? | Example |
|---|---|---|---|
| `tenant_id` | Multi-tenant RLS isolation boundary (`FORCE ROW LEVEL SECURITY`) | No | `550e8400-e29b-41d4-a716-446655440000` |
| `source_instance_id` | Immutable UUID identifying one configured integration, site collector, or agent fleet | No | `9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d` |
| `instance_key` | Tenant-unique slug for operators, dashboards, and rules | Yes (rare) | `servicenow-prod-eu` |
| `source_type` | Connector family / vendor product | No | `servicenow`, `dynatrace`, `manageengine`, `agent`, `snmp`, `restapi` |
| `external_id` | Vendor-native object identifier within that `source_instance_id` | No | `sys_id:abc123`, `HOST-0123456789ABCDEF` |

**Target uniqueness key (Phase 49 migration):**

```sql
UNIQUE (tenant_id, source_instance_id, external_id)
```

Every `SourceInstance` also declares:
- `operating_mode`: `standalone` | `aggregation` | `coexist_day1`
- `site_id`: Site/datacenter affinity (nullable for global SaaS/API connectors)
- `enabled` and `paused`: Explicit operator pause flag (consumed by [ADR-010](../../adr/ADR-010-freshness-checkpoints-and-tombstones.md) freshness state machine)
- `cadence_seconds`: Expected polling/emission interval (nullable for event-driven webhooks/traps)
- `secret_ref`: Vault KVv2 reference only (`tenants/<tenant_id>/<secret_ref>`, per `ADR-002:28`); raw secrets are never persisted in Postgres or provenance payloads.

---

## 2. Four-Timestamp Provenance Contract

Every canonical observation, entity assertion, relationship assertion, and sync record carries a `Provenance` block (`contracts/v1/provenance.v1.schema.json`):

| Timestamp | Required | Meaning | Used By |
|---|---|---|---|
| `source_event_time` | Nullable | When the change/event occurred at the vendor or origin host | Chronology, audit, replay ordering |
| `observed_time` | Yes | When the state was measured/observed (defaults to `source_event_time` if exact) | Authority staleness checks, correlation windows |
| `collected_time` | Yes | When Zenvora's collector/agent/connector fetched or received the payload | Collector lag & site-buffer diagnostics |
| `ingested_time` | Yes | When Zenvora's gateway/control plane accepted/persisted the record | End-to-end ingestion latency & SLA |

Additional mandatory provenance fields:
- `schema_version` (`"1.0.0"`)
- `tenant_id` (UUID)
- `source_instance_id` (UUID)
- `source_type` (enum/slug)
- `ingestion_mode` (`push` | `pull` | `webhook` | `replay` | `manual_override`)
- `mapping_profile_id` and `mapping_profile_version` (nullable only for native Rust agent payloads; required for mapped vendor/profile payloads)
- `idempotency_key` (optional deterministic dedup key for retries/overlap windows)
- `raw_record_ref` (optional bounded reference pointer to raw payload storage; never raw secrets)

---

## 3. Attribute-Level Authority Matrix

Replacing the hardcoded `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")` in `connectors/resolution/precedence.py:8-13`, authority is defined **per attribute class**. Tenants may customize the ordering in Postgres without code changes.

### 3.1 Default Authority Matrix

| Attribute Category | Example Attributes | Default Authority Order (Highest → Lowest) | Default `max_age_seconds` | Stale Fallback Policy |
|---|---|---|---|---|
| **Runtime Host / OS** | `os_name`, `os_version`, `kernel`, `cpu_cores`, `memory_bytes`, `uptime_seconds` | `agent` → `snmp` / `ssh` / `winrm` → `dynatrace` → `manageengine` → `servicenow` | `900` (15m) | `allow_lower_rank_if_fresh` |
| **Network Addressing** | `ip_addresses`, `mac_addresses`, `fqdn`, `hostname`, `interfaces` | `agent` → `snmp` → `dynatrace` → `manageengine` → `servicenow` | `1800` (30m) | `allow_lower_rank_if_fresh` |
| **Business & Ownership** | `owner_team`, `business_service`, `cost_center`, `environment`, `support_group`, `cmdb_ci_id` | `servicenow` → `manual_override` (if active, always #1) → `dynatrace` → `manageengine` → `agent` | `604800` (7d) | `keep_last_known` |
| **Lifecycle & Compliance** | `lifecycle_status`, `decommission_date`, `patch_group`, `criticality_tier` | `servicenow` → `manageengine` → `dynatrace` → `agent` | `604800` (7d) | `keep_last_known` |
| **Storage Topology** | `array_id`, `pool_id`, `wwpn`, `iqn`, `lun_mapping`, `controller_health` | `storage_profile` → `restapi` → `snmp` → `servicenow` | `1800` (30m) | `keep_last_known` |
| **Synthetic / Custom Tags** | `labels.*`, `tags.*` | Union merge with per-key precedence: `manual_override` → `servicenow` → `dynatrace` → `agent` | `86400` (24h) | `allow_lower_rank_if_fresh` |

### 3.2 Deterministic Conflict Resolution Algorithm

For a given `(tenant_id, entity_id, attribute_name)`:

```text
1. Collect all non-tombstoned assertions from entity_source_records
   where attributes[attribute_name] is not null and not empty string ("").
2. If an active manual override exists (not expired and not revoked):
   -> SELECT manual override. Record resolution_reason = "manual_override".
3. Evaluate configured authority rules in rank order (source_instance_id rules
   match more specifically than source_type rules at the same category).
4. First ranked candidate with (now - observed_time) <= max_age_seconds wins.
   -> Record resolution_reason = "authority_fresh".
5. If NO ranked candidate is fresh, apply stale_fallback:
   - allow_lower_rank_if_fresh: already exhausted; pick freshest available assertion
   - keep_last_known: pick highest-ranked assertion regardless of age
   - mark_unknown: emit null / unknown and flag attribute freshness = "stale"
6. Tie-breaker for equal rank:
   a. newest observed_time
   b. newest ingested_time
   c. lexicographically smallest source_instance_id
```

### 3.3 Manual Override Audit Contract

Manual overrides are never silent mutations of `entity_source_records`. Every override creates:
1. An immutable append-only row in `audit_logs` (protected by `trg_audit_logs_immutable` in `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:100-103`) containing `tenant_id`, `actor`, `entity_id`, `attribute_name`, `previous_value`, `override_value`, `reason`, and `expires_at` (optional).
2. A provenance record with `ingestion_mode = "manual_override"` referencing `audit_log_id`.
3. Automatic revert to normal authority resolution once `expires_at` passes or an operator revokes the override.

---

## 4. Compatibility With Existing Code

- **Current merge function:** `connectors/resolution/precedence.py:24-74` already supports `field_precedence: Mapping[str, Sequence[str]] | None`. Phase 53 will keep `merge_attributes` backwards compatible for callers/tests while adding a provenance-aware `resolve_attribute_with_authority(...)` function that reads tenant policies and enforces freshness decay.
- **No runtime changes in Phase 48:** This document and the accompanying JSON Schemas are design contracts only; Postgres DDL changes belong to Phase 49 and Python resolver changes belong to Phase 53.
