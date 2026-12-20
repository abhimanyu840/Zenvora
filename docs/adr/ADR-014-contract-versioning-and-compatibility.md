# ADR-014: Contract Versioning & N-2 Compatibility Policy (`48-20`)

- **Status:** Accepted (Phase 48 governance contract; CI compatibility checks queued in Phase 49)
- **Date:** 2026-12-16
- **Requirements:** `48-20`
- **Baseline:** `ad2a0f7`
- **Design Doc:** [versioning-and-compatibility.md](../architecture/phase-48/versioning-and-compatibility.md)
- **Related:** [ADR-007](ADR-007-telemetry-and-network-flow-contracts.md), [ADR-008](ADR-008-ingestion-envelope-and-delivery-semantics.md), [ADR-013](ADR-013-local-first-storage-tiering-and-lite-parity.md)

## Context

In enterprise on-prem and air-gapped environments, fleet upgrades are gradual: 10,000 Rust host agents and dozens of Site Collectors cannot be upgraded atomically with the ingestion gateway and storage layer. Existing contracts already carry explicit version markers:
- Protobuf: `uint32 schema_version = 3` in `proto/zenvora/ingest/v1/ingest.proto:13` (plus `package zenvora.ingest.v1`).
- JSON Schemas: `contracts/v1/*.v1.schema.json` with `const: "1.0.0"`.
- ClickHouse migrations: `storage/clickhouse/migrations/00001_init_telemetry.sql`, `00002_logs_events.sql` (Goose).
- PostgreSQL migrations: `storage/postgres/migrations/00001..00020` (Goose).

Without a formal N-2 compatibility policy, Phase 49–53 additive changes (`source_instance_id`, `FlowBatch`, `EntityBatch`, `network_flows`) risk breaking deployed `schema_version=1` agents, Site Collectors, or profile packs during rolling upgrades.

## Decision

1. **Adopt an N-2 producer/gateway compatibility window:**
   - The Zenvora gateway, control plane, and `storage/writer` **MUST** accept telemetry and envelopes from the current major/minor contract version (`N`) and at least the two preceding minor/contract releases (`N-1`, `N-2`) without dropping data or requiring synchronized fleet restarts.
   - Major breaking schema changes (e.g., `v1` → `v2`) require dual-running `/v1` and `/v2` endpoints/packages until at least one full release cycle after deprecation announcement.
2. **Additive-only evolution inside `v1` (Protobuf, JSON Schema, SQL):**
   - **Protobuf (`proto/zenvora/ingest/v1/*.proto`):** Never reuse, renumber, or delete an existing field tag (mark deprecated fields `deprecated = true` and `reserved` if eventually removed). New fields are optional (`proto3` default-valued) or new `oneof payload` arms (`flows = 14`, `entities = 15`). Existing `schema_version = 1` producers omitting new fields must remain valid.
   - **JSON Schema (`contracts/v1/*.v1.schema.json`):** Inside a major version (`v1`), new properties must be **optional** (or have safe defaults) when producers may omit them; existing required fields may not be narrowed, renamed, or deleted. Breaking changes require a new file version (`*.v2.schema.json`) and new `$id`.
   - **SQL DDL (PostgreSQL & ClickHouse):** Use expand-and-contract migrations:
     1. *Expand:* Add nullable columns / default-valued columns / new tables / new materialized views.
     2. *Dual-write & backfill:* Update writers to populate both old and new shapes where needed.
     3. *Contract (later release, post N-2):* Remove deprecated columns/constraints only after all producers and readers are migrated.
3. **SemVer discipline for contract artifacts:**
   - `MAJOR`: Breaking wire/schema/DDL change (new package/path/file, e.g., `v2`).
   - `MINOR`: Backwards-compatible additive field, enum value (consumers must tolerate unknown enums), or optional sub-object.
   - `PATCH`: Documentation clarification, description update, or stricter example fix with zero wire change.
4. **Formal deprecation lifecycle:**
   - Mark deprecated fields/schemas in `contracts/v1/`, ADRs, and API OpenAPI docs with `deprecated_since` and `target_removal_version` (minimum 2 minor releases / 6 months notice for enterprise air-gapped customers).
5. **Automated CI compatibility gates (Phase 49):**
   - Gate PRs modifying `proto/`, `contracts/`, or `storage/*/migrations/` with `buf breaking` (or equivalent proto tag check), JSON Schema fixture replay across `N`, `N-1`, and `N-2` golden payloads, and Goose up/down validation.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Big-bang lockstep upgrades (N only)** | Impossible across 10,000-host air-gapped fleets and branch Site Collectors; causes outages during upgrades. |
| **Mutate `v1` schemas in place with breaking renames/removals** | Silently breaks `schema_version=1` agents, profile packs, and replay of buffered `sitebuf`/Kafka/DLQ records. |
| **Maintain unbounded legacy versions forever** | Bloats gateway parsing, test matrices, and security surface indefinitely. N-2 balances enterprise upgrade lead time with maintainable code. |

## Consequences

- **Positive:** Zero-downtime rolling upgrades across gateway, writers, Site Collectors, and Rust host agents.
- **Positive:** Buffered `sitebuf` (`64 MiB`), Kafka retention, and DLQ records written by older versions remain safely replayable.
- **Trade-off:** Expand-and-contract migrations require temporary dual columns/constraints during transition phases (e.g., `host_id` alongside `source_id`/`source_instance_id` in Phase 49).
- **Trade-off:** Consumers must handle unknown future enum values gracefully without crashing (e.g., treating unknown `payload_type` as DLQ-routable `UNSUPPORTED_SCHEMA_VERSION`).
