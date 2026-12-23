# Zenvora Upgrade, Migration, and Rollback Guide

**Baseline commit:** `e4cd2d8` (Phase 56 committed; Phase 57 rollback table names updated on disk)  
**Requirement:** `P56-06` (Startup Schema/Version Compatibility, Staged Rollout, and Profile Transitions)  
**Scope:** PostgreSQL (`00001..00027`), ClickHouse (`00001..00004`), SeaweedFS cold archives, Control Plane API (`api/`), Ingestion Gateway (`gateway/`), Site Collectors (`collectors/`), and `lite` <-> `standard` <-> `distributed` deployment profiles.

---

## 1. Pre-Upgrade Database Backup Prerequisites

Never apply schema migrations or upgrade binaries in production without verified, restorable backups of all stateful stores.

### 1.1 PostgreSQL (`pg_dump`)
Capture a consistent custom-format archive before running `migrate up --target postgres`:

```powershell
# Linux / container shell:
pg_dump "$ZENVORA_PG_MIGRATE_DSN" --format=custom --no-owner --file="zenvora-pg-pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ).dump"

# Verify archive integrity (must exit 0):
pg_restore --list zenvora-pg-pre-upgrade-*.dump | head -n 20
```

Record the current Goose migration version prior to upgrade:

```sql
SELECT COALESCE(MAX(version_id), 0) AS pg_schema_version
FROM goose_db_version
WHERE is_applied = true;
```

### 1.2 ClickHouse Snapshot / Freeze
ClickHouse merges parts asynchronously; use `ALTER TABLE ... FREEZE` (zero-copy hardlinks under `/var/lib/clickhouse/shadow/`) or `BACKUP DATABASE` before running `migrate up --target clickhouse`:

```sql
-- Record current ClickHouse Goose version
SELECT COALESCE(MAX(version_id), 0) AS ch_schema_version
FROM goose_db_version
WHERE is_applied = 1;

-- Freeze critical telemetry tables prior to DDL changes
ALTER TABLE zenvora.metrics_samples FREEZE WITH NAME 'pre_upgrade_snapshot';
ALTER TABLE zenvora.logs FREEZE WITH NAME 'pre_upgrade_snapshot';
ALTER TABLE zenvora.events FREEZE WITH NAME 'pre_upgrade_snapshot';
ALTER TABLE zenvora.flows_raw FREEZE WITH NAME 'pre_upgrade_snapshot';
ALTER TABLE zenvora.otel_traces FREEZE WITH NAME 'pre_upgrade_snapshot';
```

Copy `/var/lib/clickhouse/shadow/pre_upgrade_snapshot` to durable off-host backup storage before proceeding.

### 1.3 SeaweedFS Cold Archive Bucket Backup
When cold flow archiving (`FlowsColdArchiver`) is enabled (`standard` / `distributed` profiles), snapshot or sync the SeaweedFS S3 bucket (`zenvora-flows-cold` or configured bucket) and verify bucket object counts before upgrading storage writers:

```bash
# Example using S3-compatible CLI (rclone / mc / aws s3 sync) against local SeaweedFS S3 gateway:
aws --endpoint-url "$ZENVORA_SEAWEEDFS_S3_URL" s3 sync s3://zenvora-flows-cold ./backups/seaweedfs-pre-upgrade/
```

---

## 2. N-2 Backwards-Compatible Migration Rules & Compatibility Matrix

Zenvora enforces **expand-and-contract** schema evolution so that rolling binary upgrades and emergency binary rollbacks do not require destructive `migrate down` operations.

### 2.1 Migration Rules
1. **Additive first (Expand):** New columns must be nullable or carry a safe `DEFAULT`; new tables must enable `FORCE ROW LEVEL SECURITY` scoped to `app.tenant_id` in PostgreSQL and lead `ORDER BY` with `tenant_id UUID` in ClickHouse.
2. **Never break N-2 readers:** Existing columns, views, and `goose_db_version` entries must not be renamed or dropped in the same release that introduces replacements.
3. **Never edit applied migration SQL files:** All migrations are compiled into `storage/` via `go:embed` (`storage/embed.go`). Fixes must ship as forward migrations (`00028+` for Postgres, `00005+` for ClickHouse).
4. **Fail-closed startup enforcement:** Services refuse to start if the datastore schema version falls outside their supported `[min, max]` window.

### 2.2 Startup Compatibility Matrix (HEAD `e4cd2d8`)

| Component | Check Implementation | Datastore / Contract | Current HEAD | Supported Range | Break-Glass Override |
|---|---|---|---|---|---|
| **API (`api/`)** | `api/app/schema_compat.py` invoked in `api/app/main.py` lifespan | PostgreSQL `goose_db_version` | `27` (`00027_entity_relationships_provenance.sql`) | `25..35` (N-2 floor) | `ZENVORA_SKIP_SCHEMA_CHECK=true` (tests skip under `PYTEST_CURRENT_TEST` unless `ZENVORA_FORCE_SCHEMA_CHECK=true`) |
| **API (`api/`)** | `api/app/schema_compat.py` invoked in `api/app/main.py` lifespan | ClickHouse `goose_db_version` | `4` (`00004_otel_traces.sql`) | `3..15` | `ZENVORA_SKIP_SCHEMA_CHECK=true` |
| **Gateway (`gateway/`)** | `checkPostgresSchemaVersion()` in `gateway/cmd/gateway/main.go` (when `pgPool != nil`) | PostgreSQL `goose_db_version` | `27` | `25..35` | `ZENVORA_SKIP_SCHEMA_CHECK=true` |
| **Collectors (`collectors/`)** | `validateCollectorStartupCompatibility()` in `collectors/cmd/collectors/main.go` | Wire contract (`collectorContractVersion = "v1"`) — **no DB drivers (`SEC-11`)** | `"v1"` | Must match `ZENVORA_EXPECTED_CONTRACT_VERSION` (default `"v1"`) | Align `ZENVORA_EXPECTED_CONTRACT_VERSION` |

---

## 3. Staged Rollout Order

Follow this sequence to maintain zero-downtime ingestion and strict schema compatibility:

1. **Pre-flight & Backups:**
   - Complete Section 1 backups (`pg_dump`, ClickHouse `FREEZE`, SeaweedFS sync).
   - Check current migration status: `migrate status --target all`.
   - Confirm `/readyz` returns HTTP `200` on API (`:8000`), Gateway (`:8081`), and Collectors (`:8082`).
2. **Apply Database Migrations (Expand):**
   - Run `migrate up --target clickhouse` followed by `migrate up --target postgres`.
   - Confirm `goose_db_version` is within `25..35` (Postgres) and `3..15` (ClickHouse).
3. **Roll Out Ingestion Tier (Gateway & Collectors):**
   - Upgrade `storage/cmd/writer` (when `QUEUE_BACKEND=kafka`) and `gateway/` pods/instances.
   - Verify startup log `gateway postgres schema compatibility verified (goose_db_version=...)` and `GET /readyz` -> `200`.
   - Upgrade `collectors/` (Site Collectors); verify startup log `collectors startup compatibility verified (contract_version=v1)` and `GET /readyz` -> `200`.
4. **Roll Out Control Plane API (`api/`):**
   - Deploy new `api/` containers; verify startup log `Startup schema compatibility verified (contract=v1, postgres=..., clickhouse=...)` and `GET /readyz` -> `200`.
5. **Roll Out Frontend Console (`ui/`):**
   - Deploy updated static bundle / shell + MFE assets after API is healthy.

---

## 4. Profile Transitions: `lite` <-> `standard` <-> `distributed`

Profile capabilities are defined in `api/app/config.py` (`profile_capabilities`):

| Profile | Max Hosts | Max Metrics/sec | Queue Backend | Local WAL Spool | Flows Ingest (`/v1/flows`) | Multi-Node HA |
|---|---|---|---|---|---|---|
| `lite` | 100 | 10,000 | `lite` / `none` (direct ClickHouse batch writer) | Enabled (`ZENVORA_SPOOL_DIR`) | Disabled | Disabled |
| `standard` | 2,500 | 100,000 | `kafka` (Kafka KRaft + `storage/cmd/writer`) | Disabled | Enabled | Disabled |
| `distributed` | 10,000 | 500,000 | `kafka` (multi-broker KRaft + `storage/cmd/writer`) | Disabled | Enabled (+ SeaweedFS cold archive) | Enabled |

### 4.1 Upgrading `lite` -> `standard`
1. **Drain durable WAL spool before switching queue backends:**
   - Pause new ingestion or allow `gateway/` local WAL spool (`ZENVORA_SPOOL_DIR`) and Site Collector `sitebuf` (`SITEBUF_DIR`) to drain to `0` pending bytes (verify `queue_spool.spool_bytes == 0` in `GET /api/v1/workspace-status`).
2. **Provision Kafka KRaft & `storage/cmd/writer`:**
   - Start Kafka KRaft (`deploy/compose/compose.yml --profile standard` or Helm `standard` values) and verify topics (`zenvora.metrics.v1`, `zenvora.logs.v1`, `zenvora.events.v1`, `zenvora.traces.v1`, `zenvora.flows.v1`).
   - Start `storage/cmd/writer` and confirm healthy consumer group assignment.
3. **Switch Gateway & API profile:**
   - Set `QUEUE_BACKEND=kafka`, `ZENVORA_KAFKA_BROKERS`, and `ZENVORA_DEPLOYMENT_PROFILE=standard`.
   - Restart Gateway and API; confirm `GET /api/v1/workspace-status` reports `flows_ingest: true` and `kafka_streaming: true`.

### 4.2 Upgrading `standard` -> `distributed`
1. **Provision HA Backing Services:**
   - Scale Kafka KRaft, ClickHouse, PostgreSQL, Valkey (`ZENVORA_VALKEY_ADDR` for cross-pod live SSE relay), and SeaweedFS S3 (for cold flow archiving).
2. **Split Gateway Profiles:**
   - Deploy dedicated Gateway pools using `ZENVORA_GATEWAY_PROFILE` (`agent`, `otlp`, `promwrite`, `json`, `live`) with `ZENVORA_VALKEY_ADDR` configured so `live` pods subscribe to cross-pod sample relays.
3. **Update API & Collectors:**
   - Set `ZENVORA_DEPLOYMENT_PROFILE=distributed` on API.
   - Configure consistent-hash sharding (`SHARD_MODE=consistent_hash`, `SHARD_PEERS`, `SHARD_SELF_ID`) on Site Collectors.

### 4.3 Downgrading `distributed` / `standard` -> `lite`
1. **Disable `/v1/flows` producers** (unspooled `/v1/flows` is disabled in `lite` profile).
2. **Drain Kafka consumer lag to zero:** Wait until `storage/cmd/writer` reports `0` lag across all topics and stop `storage/cmd/writer`.
3. **Switch to `lite`:** Set `QUEUE_BACKEND=lite`, configure `ZENVORA_SPOOL_DIR` on Gateway, and set `ZENVORA_DEPLOYMENT_PROFILE=lite` on API.

---

## 5. Rollback Procedures

### 5.1 Binary Rollback (Preferred — Within N-2 Schema Window)
Because migrations follow expand-and-contract (N-2 compatible):
1. Roll back `ui/` -> `api/` -> `gateway/` & `collectors/` to the previous container image tags.
2. Verify each service passes its startup `goose_db_version` / contract check and returns `200` on `/readyz`.
3. **Do not run `migrate down`** unless a forward migration caused data corruption; leaving additive columns/tables in place avoids lock contention and data loss.

### 5.2 Full Database Rollback (Emergency Only)
If an incompatible schema change (> `MAX_PG_SCHEMA_VERSION` or corrupted DDL) must be reverted:
1. Stop `api/`, `gateway/`, `collectors/`, and `storage/cmd/writer` to halt all writes.
2. Restore PostgreSQL from the pre-upgrade `pg_dump` archive (`pg_restore --clean --if-exists --dbname="$ZENVORA_PG_MIGRATE_DSN" zenvora-pg-pre-upgrade-*.dump`).
3. Restore ClickHouse frozen parts from `/var/lib/clickhouse/shadow/pre_upgrade_snapshot` (detaching affected partitions and attaching from backup).
4. Start the previous binary versions and verify startup compatibility checks pass cleanly without `ZENVORA_SKIP_SCHEMA_CHECK=true`.
