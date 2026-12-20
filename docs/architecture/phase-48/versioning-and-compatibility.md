# Contract Versioning & N-2 Compatibility Policy (`48-20`)

- **ADR:** [ADR-014](../../adr/ADR-014-contract-versioning-and-compatibility.md)
- **Live Proto Baseline:** `proto/zenvora/ingest/v1/*.proto`
- **JSON Schema Baseline:** `contracts/v1/*.v1.schema.json`
- **SQL Migration Baseline:** `storage/clickhouse/migrations/00001..00002`, `storage/postgres/migrations/00001..00020`

## 1. N-2 Compatibility Matrix

| Producer Version | Gateway `N` Behavior | Required Action |
|---|---|---|
| `N` (current) | Full support; all new fields processed | None |
| `N-1` (previous minor) | Full support; omitted additive fields receive safe defaults | Schedule rolling upgrade |
| `N-2` (two minors back) | Full support; no dropped telemetry | Upgrade recommended before `N+1` |
| `<= N-3` (unsupported) | Rejected with `UNSUPPORTED_SCHEMA_VERSION` and routed to DLQ / `426`/`400` | Must upgrade producer |

For **major** breaking changes (`v1` → `v2`):
- Both `v1` and `v2` packages/routes run concurrently during the deprecation window.
- Minimum deprecation notice for on-prem/air-gapped deployments: **2 minor releases or 6 months**, whichever is longer.

## 2. Artifact-by-Artifact Evolution Rules

### A. Protobuf (`proto/zenvora/ingest/v1/*.proto`)
- **Allowed (MINOR / additive):**
  - Add new optional fields with unused tags (e.g., future `Envelope` fields `5..9`, or `oneof payload` arms `flows = 14`, `entities = 15`).
  - Add new enum values (consumers MUST treat unknown enum values safely).
  - Mark superseded fields `[deprecated = true]`.
- **Forbidden inside `v1`:**
  - Changing a field's number, wire type, or label (`repeated` vs singular).
  - Deleting a field without `reserved <tag>; reserved "<name>";`.
  - Reusing a previously assigned tag or enum number.
- **Backwards compatibility proof for existing `schema_version = 1` producers:**
  - Existing `Envelope` messages containing only `tenant_id`, `host_id`, `schema_version = 1`, `sent_at`, and `metrics`/`logs`/`events`/`heartbeat` continue to deserialize and ingest cleanly even after `flows = 14`, `entities = 15`, and `source_instance_id` are added in Phase 49/51.

### B. JSON Schema (`contracts/v1/*.v1.schema.json`)
- **Allowed (MINOR / additive):**
  - Add new optional properties (never add a new entry to `required` inside `v1` if older producers omit it — use a new `v2` schema if mandatory).
  - Relax constraints (e.g., increase `maxLength` only when bounded resource rules allow).
  - Add documentation/descriptions.
- **Forbidden inside `v1`:**
  - Renaming or removing properties.
  - Tightening `enum`, `pattern`, `minimum`/`maximum`, or changing types destructively.
  - Note on `additionalProperties: false`: strict validation protects `v1` writers from typos; new fields in a `v1.x` minor update are added to the schema file and rolled out to the gateway **before** producers start emitting them.

### C. SQL DDL (ClickHouse & PostgreSQL — Expand-and-Contract)
1. **Expand (Release `N`):**
   - Add new tables (e.g., `network_flows`), nullable columns, or columns with `DEFAULT` values.
   - Add new materialized views without dropping existing ones.
2. **Dual-Write & Backfill (Release `N` → `N+1`):**
   - Writers populate both legacy columns (e.g., `host_id`, `source_system`) and new canonical columns (e.g., `source_id`, `source_instance_id`).
   - Run idempotent, bounded backfill jobs.
3. **Contract (Release `>= N+3`, post N-2):**
   - Remove deprecated constraints/columns only after zero active `N-2` readers/writers remain and backup/rollback checkpoints exist.

## 3. Planned Phase 49 Additive Proto Extension Example

```protobuf
// Additive-only sketch for Phase 49 (NOT applied in Phase 48):
message Envelope {
  string tenant_id = 1;
  string host_id = 2;              // Retained for N-2 compatibility
  uint32 schema_version = 3;       // 1 = legacy, 2 = extended v1 envelope
  google.protobuf.Timestamp sent_at = 4;
  string source_id = 5;            // NEW additive field
  string source_instance_id = 6;   // NEW additive field (UUID)
  string collection_method = 7;    // NEW additive field
  string idempotency_key = 8;      // NEW additive field
  oneof payload {
    MetricBatch metrics = 10;
    LogBatch logs = 11;
    EventBatch events = 12;
    Heartbeat heartbeat = 13;
    // FlowBatch flows = 14;       // Phase 51
    // EntityBatch entities = 15;  // Phase 49/53
  }
}
```

## 4. Automated CI Verification Plan (Phase 49)

- **Protobuf:** `buf breaking` against `main` baseline tags.
- **JSON Schema:** Validate all `contracts/v1/*.v1.schema.json` files with Python Draft 2020-12 checks and replay `N`, `N-1`, `N-2` golden fixtures (`tests/contracts/`).
- **Migrations:** Test Goose `Up` → `Down` → `Up` against ephemeral Postgres/ClickHouse in CI.
