# Storage Inventory Snapshot & Change-Event Design (`ST-04`)

- **Status:** Draft (Phase 43 / S0 contract)
- **Date:** 2026-12-13
- **Requirements:** `ST-04`, `D3`, `D4`
- **Target Migration:** `storage/postgres/migrations/00019_storage_module_s0.sql` (`[HUMAN REVIEW]`)

## 1. Design Goals

Storage inventories can contain **hundreds of arrays** and **hundreds of thousands of volumes and LUN mappings per tenant**. Storing them as ClickHouse time-series labels would cause unbounded cardinality explosion. Instead, Postgres stores the **current inventory snapshot** plus an **append-only change log**, while ClickHouse stores bounded metrics (`storage.pool.*`, `storage.port.*`, `storage.accessgroup.*`, `storage.volume.count`, `storage.collection.*`).

Core invariants:
- **Multi-tenancy:** Every table carries `tenant_id` and enforces `FORCE ROW LEVEL SECURITY` (matching `storage/postgres/migrations/00006_universal_telemetry.sql:2-83`).
- **No secrets, no raw API dumps:** Only `secret_ref` in source configuration tables; `raw_attrs` JSONB is strictly bounded and redacted.
- **Idempotent snapshots:** Repeated polls converge to the same row state via deterministic upsert keys.

## 2. Inventory Snapshot Tables

| Table | Neutral Entity | Primary Upsert Key | Core Indexed Columns |
|---|---|---|---|
| `storage_arrays` | `Array` | `(tenant_id, source_id, external_id)` | `(tenant_id, site_id, state)`, `(tenant_id, vendor)` |
| `storage_pools` | `Pool` | `(tenant_id, source_id, external_id)` | `(tenant_id, array_id, state)` |
| `storage_ports` | `Port` | `(tenant_id, source_id, external_id)` | `(tenant_id, array_id, state)`, `(tenant_id, wwpn)` |
| `storage_access_groups` | `AccessGroup` | `(tenant_id, source_id, external_id)` | `(tenant_id, array_id, health_state)` |
| `storage_initiators` | `Initiator` | `(tenant_id, source_id, external_id)` | `(tenant_id, access_group_id)`, `(tenant_id, wwpn_iqn)` |
| `storage_volumes` | `Volume` | `(tenant_id, source_id, external_id)` | `(tenant_id, array_id, pool_id, state)` |
| `storage_mappings` | `Mapping` | `(tenant_id, source_id, external_id)` | `(tenant_id, array_id, access_group_id)`, `(tenant_id, volume_id)` |
| `storage_relationships` | `Relationship` | `(tenant_id, source_id, external_id)` | `(tenant_id, from_kind, from_id)`, `(tenant_id, to_kind, to_id)` |

Every snapshot table includes these common lifecycle columns:

| Column | Type | Semantics |
|---|---|---|
| `tenant_id` | `uuid NOT NULL` | Tenant boundary enforced by `FORCE ROW LEVEL SECURITY`. |
| `source_id` | `uuid NOT NULL` | FK to `storage_sources(id)`. |
| `external_id` | `text NOT NULL` | Stable vendor identifier (e.g., LDEV ID, ONTAP UUID, PowerStore `id`). |
| `first_seen` | `timestamptz NOT NULL` | Timestamp of first successful ingest for this `(tenant_id, source_id, external_id)`. |
| `last_seen` | `timestamptz NOT NULL` | Timestamp of most recent poll in which the object appeared. |
| `missed_polls` | `integer NOT NULL DEFAULT 0` | Consecutive complete polls where this object was absent (reset to `0` when seen). |
| `state` | `text NOT NULL` | Lifecycle state: `active` (or vendor-mapped operational state) vs. `absent`. |
| `raw_attrs` | `jsonb NOT NULL DEFAULT '{}'::jsonb` | Bounded vendor-specific extras (`<= 4096` bytes). |

## 3. Upsert & Soft-Absence Lifecycle (`N = 3`)

### 3.1 On each complete poll
1. **Batch upsert seen objects** keyed by `(tenant_id, source_id, external_id)`:
   - New row: insert with `first_seen = now()`, `last_seen = now()`, `missed_polls = 0`, emit `storage_change_events` row with `event_type = 'created'`.
   - Existing row with changed normalized attributes or health state: update row, set `last_seen = now()`, `missed_polls = 0`, emit `updated` or `state_changed` event (recording only changed keys in `diff`, not full rows).
   - Existing `absent` row that reappears: set `state = 'active'`, `last_seen = now()`, `missed_polls = 0`, emit `restored`.
   - Unchanged row: update `last_seen = now()` and reset `missed_polls = 0` only (no change event emitted).
2. **Increment `missed_polls` on unseen objects** for that `(tenant_id, source_id, entity_kind)` **only if the poll completed cleanly without budget truncation, HTTP error, or partial pagination**:
   - Partial or failed polls **never** increment `missed_polls` (prevents false mass-absence during network blips or array timeouts).
3. **Soft-absence after `N = 3` missed polls:**
   - When `missed_polls >= 3`, transition `state = 'absent'` and emit a single `storage_change_events` row with `event_type = 'absent'`.
   - Rows remain queryable for audit, incident correlation, and UI "Recently removed" views; hard deletion occurs only via retention cleanup (default: 30 days after becoming `absent`, configurable per tenant) or when the parent `storage_source` is deleted.

### 3.2 `N` Configuration
- Default absence threshold: **`N = 3` consecutive complete polls**.
- At default inventory interval (15 minutes), an object is marked `absent` after ~45 minutes of confirmed absence.
- Configurable per source/profile for arrays with infrequent inventory refreshes.

## 4. Append-Only Change Events (`storage_change_events`)

`storage_change_events` records lifecycle transitions for troubleshooting, correlation (e.g., "pool filled after volume provisioning event", `ST-62`), and audit.

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` / `bigserial` | Primary key (composite with `occurred_at` if range-partitioned). |
| `tenant_id` | `uuid NOT NULL` | RLS-enforced tenant key. |
| `source_id` | `uuid NOT NULL` | Source that produced the event. |
| `array_id` | `uuid` | Nullable for source/site-level events. |
| `entity_kind` | `text NOT NULL` | `array`, `pool`, `port`, `access_group`, `initiator`, `volume`, `mapping`, `relationship`. |
| `external_id` | `text NOT NULL` | Vendor identifier of the affected entity. |
| `event_type` | `text NOT NULL` | `created`, `updated`, `state_changed`, `absent`, `restored`. |
| `occurred_at` | `timestamptz NOT NULL` | Event timestamp (poll completion time). |
| `summary` | `text NOT NULL` | Plain-language description (bounded length, e.g. `<= 256` chars). |
| `diff_json` | `jsonb NOT NULL DEFAULT '{}'::jsonb` | Changed fields only (`<= 4096` bytes); redacted before write. |

### Retention & Pruning
- **Default retention:** **90 days** for `storage_change_events` (configurable per tenant via control-plane setting, e.g., 30–365 days).
- **Pruning:** Periodic maintenance job deletes rows older than `now() - retention_interval` in bounded batches (or drops monthly range partitions once partitioning is enabled in Phase S6 scale hardening).
- **No event storms:** Attribute-only polling jitter (e.g., `last_seen` advances) never writes to `storage_change_events`.

## 5. Size Caps & Data Minimization

| Control | Limit | Enforcement Point |
|---|---|---|
| `raw_attrs` JSONB per row | **`<= 4 KiB` (4,096 bytes)** | Collector mapper drops/truncates excess keys before send; Postgres `CHECK (octet_length(raw_attrs::text) <= 4096)` defends the table boundary. |
| `diff_json` JSONB per change event | **`<= 4 KiB` (4,096 bytes)** | Writer computes field-level delta and omits oversized values with a `_truncated: true` marker. |
| Raw HTTP response storage | **Disabled by default** | Never persisted to Postgres or ClickHouse (only opt-in, redacted, short-lived debug capture outside inventory tables). |
| Secret/token fields | **Zero tolerance** | Redacted at collector; `secret_ref` only in `storage_sources`. |
| Collector response body cap | **`<= 16 MiB`** | Reuses `collectors/internal/restapi/ssrf.go` cap. |

## 6. Scale Strategy (Hundreds of Thousands of Volumes / Mappings)

For large LUN fleets (target scale test `ST-50`: 200 arrays × 5,000 volumes = 1,000,000 volumes):

1. **Compact row storage:** Store only normalized filter/display fields plus bounded `raw_attrs` (`<= 4 KiB` max; typical row `< 512 bytes`).
2. **Summary-count fallback mode (`summary_only`):** When a single array or tenant exceeds a configurable threshold (e.g., `> 50,000` volumes per array or profile `budgets.max_calls`/`max_pages` would be exceeded), the source can operate in `summary_only` mode:
   - Still collects full snapshots for `arrays`, `pools`, `ports`, `access_groups`, and `initiators`.
   - Emits aggregate volume counts (`storage.volume.count`, total allocated/provisioned bytes, mapped/unmapped counts) to ClickHouse and `storage_arrays.raw_attrs` without materializing every individual `storage_volumes` / `storage_mappings` row.
   - Surfaces a clear UI badge explaining summary-only collection for that array.
3. **Incremental refresh (when vendor supports it):** Profiles may pass change tokens or `modified_since` timestamps where supported to reduce API call count per poll.
4. **No per-LUN time series:** ClickHouse records `storage.volume.count` per array and capacity/health metrics per pool/port/access group — never per-LUN labels by default.
5. **Partitioning path (S6):** Keep `tenant_id` as the leading index column now so `storage_volumes`, `storage_mappings`, and `storage_change_events` can adopt hash/range partitioning cleanly during `ST-50` without changing application queries.
