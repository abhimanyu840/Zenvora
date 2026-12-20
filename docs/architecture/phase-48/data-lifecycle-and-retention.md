# Data Lifecycle, Retention & Offboarding Contract (`48-18`)

**Date:** 2026-12-16  
**Plan:** `48-04-PLAN.md` (Wave 2, Requirement `48-18`)  
**Related:** [ADR-013](../../adr/ADR-013-local-first-storage-tiering-and-lite-parity.md), [storage-and-query-ownership.md](./storage-and-query-ownership.md)  
**Baseline:** `ad2a0f7`

---

## 1. Signal-by-Signal Retention, Rollup & Cold-Archive Matrix

Current TTLs verified from `storage/clickhouse/migrations/00001_init_telemetry.sql` and `00002_logs_events.sql`. Cold archive rules define Phase 51 SeaweedFS Parquet+`ZSTD` targets (`standard` profile or `lite` with external S3).

| Signal / Table | Store | Partitioning | Current Hot TTL (Verified) | Rollup / Compaction | Target Cold Archive (SeaweedFS S3) | Cold Retention Default |
|---|---|---|---|---|---|---|
| `metrics_series` | ClickHouse | None (`ReplacingMergeTree(updated_at)`) | No TTL (`00001_init_telemetry.sql:3-15`) | Deduplicated on `updated_at`; orphan pruning after 365d no samples | None (metadata only) | N/A |
| `metrics_samples` | ClickHouse | `toYYYYMMDD(timestamp)` | **30 days** (`00001_init_telemetry.sql:28`) | Feeds `mv_metrics_samples_to_1m` (`:45-56`) | Optional Parquet+`ZSTD` (`metrics_raw/`) | 90 days (if enabled) |
| `metrics_1m` | ClickHouse | `toYYYYMM(window_start)` | **90 days** (`00001_init_telemetry.sql:43`) | Feeds `mv_metrics_1m_to_5m` (`:73-84`) | None (covered by `5m`/`1h`) | N/A |
| `metrics_5m` | ClickHouse | `toYYYYMM(window_start)` | **180 days** (`00001_init_telemetry.sql:71`) | Feeds `mv_metrics_5m_to_1h` (`:101-112`) | None (covered by `1h`) | N/A |
| `metrics_1h` | ClickHouse | `toYYYYMM(window_start)` | **365 days** (`00001_init_telemetry.sql:99`) | Terminal hot rollup | Parquet+`ZSTD` (`metrics_1h/`) | 3 years (configurable) |
| `logs` | ClickHouse | `toYYYYMM(timestamp)` | **30 days** (`00002_logs_events.sql:16`) | `ZSTD(1)` body compression | Parquet+`ZSTD` (`logs/`) | 180–365 days (tenant policy) |
| `events` | ClickHouse | `toYYYYMM(timestamp)` | **30 days** (`00002_logs_events.sql:33`) | `ZSTD(1)` summary compression | Parquet+`ZSTD` (`events/`) | 365 days |
| `network_flows` *(Phase 51)* | ClickHouse | `toYYYYMMDD(timestamp)` | **7 days** (target hot raw) | Feeds `network_flows_5m` / `network_flows_1h` top-talkers | Parquet+`ZSTD` (`flows/`) | 90–365 days |
| `network_flows_5m` *(Phase 51)* | ClickHouse | `toYYYYMM(window_start)` | **30 days** (target) | Top-talker `AggregatingMergeTree` | Optional Parquet+`ZSTD` | 180 days |
| `network_flows_1h` *(Phase 51)* | ClickHouse | `toYYYYMM(window_start)` | **180 days** (target) | Terminal hot flow rollup | Parquet+`ZSTD` (`flows_1h/`) | 365 days |
| `storage_change_events` | PostgreSQL | Time-indexed (`:374-375`) | No automated purge yet (`00019_storage_module_s0.sql:357-372`) | Append-only; target **90 days** hot | Parquet+`ZSTD` (`inventory_changes/`) | 365 days |
| `entities`, `entity_relationships`, `storage_*` inventory | PostgreSQL | Relational (`FORCE RLS`) | Live state while active; tombstone after absence | Soft-state (`absent` → `removed` → tombstone) | Snapshot export on disconnect/offboard | 30 days tombstone (see §2) |
| `incidents` / `AlertEvent` | PostgreSQL | Relational (`FORCE RLS`) | Resolved incidents kept **365 days** (target) | Fingerprinted dedup | Parquet+`ZSTD` export on archive | 3 years (compliance) |
| `audit_logs` | PostgreSQL | Relational (`FORCE RLS`) | **Immutable** (`prevent_audit_log_mutation()`, `00005_rca_resolution_enterprise.sql:88-100`) | Trigger blocks `UPDATE`/`DELETE` | WORM Parquet+`ZSTD` (`audit/`) | 7 years (compliance policy) |
| Valkey keys | Valkey | Per-key TTL | Mandatory TTL (`15s`–`24h` depending on key class) | Evictable (`allkeys-lru`) | Never archived | N/A |

### Cold-Archive Partition Layout & Manifest

- **Object path:** `s3://<bucket>/tenants/<tenant_id>/<signal>/dt=YYYY-MM-DD/hour=HH/part-<uuid>.parquet`
- **Format:** Apache Parquet with `ZSTD` codec (row group target `64–128 MiB`, max object `256 MiB`).
- **Verification before hot drop:** A cold-archive job **must** write a JSON manifest (`sha256`, `row_count`, `min_ts`, `max_ts`, `schema_version`) and verify S3 `HEAD` size before marking a ClickHouse partition eligible for early drop. Standard ClickHouse `TTL ... DELETE` remains the fallback safety net when cold archiving is disabled (`lite` mode default).

---

## 2. Source-Disconnect Preservation vs. Tenant Offboarding Deletion

Zenvora strictly distinguishes **disconnecting an external source** (Coexist → Decommission Day 2) from **offboarding a tenant** (GDPR/contractual deletion).

| Scenario | Trigger | Historical Telemetry (ClickHouse / SeaweedFS) | Inventory & Entities (Postgres) | Credentials & Tokens | Audit Logs |
|---|---|---|---|---|---|
| **External source disabled / paused** | Operator disables `storage_sources.enabled` (`00019_storage_module_s0.sql:96`) or connector | **Preserved** until normal TTL | **Preserved**; `poll_state = 'disabled'` (`:88`) | Retained in Vault (`secret_ref`) until explicit delete | Recorded |
| **External source disconnected / decommissioned** | Operator removes source after Coexist Day 2 parity | **Preserved** until normal TTL; tagged with historical `source_instance_id` | Reconciled by attribute authority (`48-03`). Source-only entities transition `active` → `absent` → `removed` tombstone (no destructive wipe of multi-source entities) | `secret_ref` binding removed; Vault secret scheduled for revocation | Recorded |
| **Tenant offboarding (hard delete)** | Authenticated tenant-offboarding workflow + dual-admin confirmation | **Deleted** asynchronously across ClickHouse (`ALTER TABLE ... DELETE WHERE tenant_id = ...` + partition cleanup) and SeaweedFS (`tenants/<tenant_id>/` prefix purge) | **Cascaded** via `ON DELETE CASCADE` on `tenants(id)` (`00019_storage_module_s0.sql:18,35,57`) | All Vault secrets under `tenants/<tenant_id>/`, API tokens, and agent certs revoked | Exported/redacted per legal hold policy; `audit_logs` deletion requires explicit legal-hold override |

### Tombstone Retention Rules

- **Missing-in-poll grace window:** An entity absent from `N` consecutive successful full inventories transitions `active` → `absent` (default grace: `24h` for infrastructure/storage, `7d` for CMDB-synced assets).
- **Removed tombstone window:** `removed` entities remain queryable for **30 days** (with `state = 'removed'`, `removed_at`, and `last_seen`) to preserve incident/RCA forensics and prevent rapid ID flapping if a source returns.
- **Hard purge:** After the 30-day tombstone window (and no open incident references), Postgres garbage collection purges the row and emits a `deleted` audit event.

---

## 3. Backup, Restore & Disaster Recovery Contract

| Component | Backup Mechanism | Consistency / Scope | Restore Order | Target Cadence |
|---|---|---|---|---|
| **PostgreSQL** (`tenants`, RLS schema, packs, rules, `audit_logs`) | `pg_dump` / WAL archiving to S3/offline encrypted volume | Transactional snapshot; preserves `FORCE RLS` policies and `00001..00020` Goose state | **1st** (control plane authority) | Daily full + continuous/15m WAL |
| **Vault KVv2** (`tenants/<tenant_id>/<secret_ref>`) | Raft/encrypted snapshot (air-gapped offline copy) | Zero plaintext secrets in Postgres backups (`ADR-002:28`) | **2nd** (before collectors resume) | Daily + on secret rotation |
| **ClickHouse** (`metrics_*`, `logs`, `events`, `network_flows`) | `BACKUP TABLE ... TO S3/Disk` (incremental + weekly full) | Per-partition immutable parts | **3rd** (async after Postgres) | Daily incremental / weekly full |
| **SeaweedFS** (cold Parquet archives) | Bucket replication or offline S3 mirror | Content-addressed via manifest `sha256` | **4th** (read-only cold tier) | Continuous/daily mirror |
| **Valkey** | **None required** (ephemeral) | Rebuilt automatically from Postgres/ClickHouse on boot | N/A | N/A |

### Restore Verification Requirements

- Quarterly (or pre-release) restore drill must verify:
  1. Cross-tenant RLS isolation remains intact after `pg_restore` (`app.tenant_id` unset returns `0` rows).
  2. Ed25519 profile pack signatures verify cleanly against pinned trust roots (`00019_storage_module_s0.sql:42`).
  3. ClickHouse `metrics_1m`/`5m`/`1h` materialized views resume merging without duplicate series IDs (`storage/writer/writer.go:20`).
  4. `lite`-mode backup/restore uses the exact same Postgres + ClickHouse commands (skipping Kafka and SeaweedFS).
