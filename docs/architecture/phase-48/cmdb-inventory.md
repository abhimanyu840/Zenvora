# Optional CMDB & Read-Only Generic Inventory Adapters (`48-16`)

**Date:** 2026-12-16  
**Plan:** `48-05-PLAN.md` (Wave 3, Requirement `48-16`)  
**ADR:** [ADR-012](../../adr/ADR-012-optional-cmdb-and-generic-inventory.md)  
**Schema:** [inventory-adapter.v1.schema.json](../../../contracts/v1/inventory-adapter.v1.schema.json)

---

## 1. Standalone No-CMDB Workflow (First-Class Default)

Zenvora does **not** require ServiceNow or any external CMDB to run in production.

In `mode = "standalone_no_cmdb"`:
1. **Discovery:** Rust host agents, Go site collectors (SNMP/SSH/WinRM/REST/Redfish), Kubernetes, and cloud connectors populate canonical entities (`contracts/v1/entity.v1.schema.json`) directly.
2. **Onboarding:** Newly discovered entities enter `discovered_staged` (or `active` if tenant auto-enroll is enabled).
3. **Ownership & Tagging:** Operators assign `owner_team`, `business_service`, `cost_center`, and `labels` (`<= 16` keys, `<= 128` bytes/value) directly in Zenvora (`cmdb_ref = null`).
4. **Correlation & RCA:** Topology traversal, parent-down suppression, alert enrichment, and deterministic RCA execute identically with zero CMDB dependency.

---

## 2. Adapter Kinds (ServiceNow Is One Connector, Not the Model)

| `adapter_kind` | Purpose | Read-Only? | Arbitrary SQL? |
|---|---|---|---|
| `native_zenvora` | First-party discovery & operator-managed inventory | N/A (native) | Forbidden |
| `cmdb_servicenow` | Optional ServiceNow Table API connector (enrich/import CIs & ownership) | Yes | Forbidden |
| `cmdb_generic_api` | Optional REST/JSON CMDB adapter mapped via declarative profile | Yes | Forbidden |
| `readonly_db_allowlisted` | Optional read-only external DB adapter executing **allowlisted named templates only** | Yes (`const: true`) | Forbidden (`const: true`) |
| `csv_file_drop` | Optional air-gapped batch CSV/JSON inventory import | Yes | Forbidden |

---

## 3. Read-Only Allowlisted Query Contract (No Arbitrary SQL)

For `readonly_db_allowlisted`, raw SQL strings are **forbidden** at both schema and runtime layers:
- `inventory-adapter.v1.schema.json` sets `"additionalProperties": false`, `"read_only": { "const": true }`, and `"arbitrary_sql_forbidden": { "const": true }`.
- Every entry in `allowlisted_queries` references an immutable, code-reviewed `template_ref` (never inline SQL text).
- Supported engines: `postgres`, `mysql`, `mssql`, `oracle`, `sqlite`, `rest_endpoint`.
- Required bounds per query:
  - `allowed_parameters`: strictly typed (`string`, `integer`, `timestamp`, `uuid`) with optional `max_length <= 256`
  - `max_rows`: `1..50,000`
  - `timeout_seconds`: `1..60`
  - `signal_type`: `"entities"` or `"relationships"`
- Credentials live strictly in Vault (`secret_ref`, matching [ADR-002](../../adr/ADR-002-storage-module-architecture.md) `tenants/<tenant_id>/<secret_ref>`).

---

## 4. Reconciliation & Conflict-Queue Rules

| Scenario | Behavior |
|---|---|
| **External row matches existing canonical entity** (by `external_id`, `serial_number`, `fqdn`, `ip`, `wwpn`, `cloud_resource_id`) | Upsert assertion into `entity_source_records` keyed by `(tenant_id, source_instance_id, external_id)`. Resolve each attribute via [ADR-009](../../adr/ADR-009-provenance-and-attribute-authority.md) authority matrix. |
| **External row matches multiple candidates (ambiguous)** | Stage in review queue (reusing `entity_resolution_candidates` pattern from `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:53-68`) with `status = 'pending'`. Never auto-merge. |
| **External row matches zero entities** | If `auto_create_entities = false` (default in `cmdb_enrichment`), emit to conflict/unmatched queue (`conflict_ttl_days`, default `30`). If `true`, create entity in `default_onboarding_state` (`discovered_staged`). |
| **External row disappears on full sync** | Never hard-delete. Only transition to `absent`/`tombstoned` if `allow_tombstone = true`, and trip `blocked_mass_delete` if proposed tombstones exceed `max_tombstone_ratio` (`0.20`, per [ADR-010](../../adr/ADR-010-freshness-checkpoints-and-tombstones.md)). |
| **Attribute conflict between live telemetry and CMDB** | Non-winning assertions are retained in `entity_source_records`; operators inspect conflict explanations and may apply an audited manual override (`audit_logs`). |
