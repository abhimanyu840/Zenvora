# ADR-010: Cadence-Derived Freshness, Idempotent Checkpoints & Tombstones (`48-13`, `48-14`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phases 49 and 53)
- **Date:** 2026-12-16
- **Requirements:** `48-13`, `48-14`
- **Baseline:** `ad2a0f7`
- **Contracts:** [freshness-state.v1.schema.json](../../contracts/v1/freshness-state.v1.schema.json), [sync-checkpoint.v1.schema.json](../../contracts/v1/sync-checkpoint.v1.schema.json)
- **Design Doc:** [freshness-and-sync.md](../architecture/phase-48/freshness-and-sync.md)
- **Related:** [ADR-002](ADR-002-storage-module-architecture.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md)

## Context

Enterprise observability platforms frequently confuse **source health** (can Zenvora connect and authenticate?) with **data freshness** (is telemetry/inventory actually arriving within the expected cadence?). A connector can return HTTP `200 OK` while emitting empty or stale pages (`healthy` transport, `stale` data), or a site collector can temporarily lose WAN connectivity while buffered telemetry stays `delayed` rather than `unavailable`.

Additionally, the current watermark schema in `storage/postgres/migrations/00004_topology_correlation.sql:20-30` (`connector_watermarks`) stores only `last_watermark TIMESTAMPTZ`, `last_synced_at TIMESTAMPTZ`, and `records_synced INTEGER` keyed by `(tenant_id, connector_kind, connector_name)`. It lacks:
- Immutable `source_instance_id` scoping (required by [ADR-009](ADR-009-provenance-and-attribute-authority.md)).
- Per-signal/stream separation (e.g., `entities` vs. `relationships` vs. `metrics` vs. `events` vs. `alerts` vs. `flows`).
- Explicit **overlap window** (`overlap_seconds`) and **in-flight/pending watermark** tracking to prevent silent cursor advance on partial page failures.
- Formal **soft-deletion / tombstone** lifecycle distinguishing temporarily missing items from confirmed decommissions.

## Decision

1. **Strictly separate operational source health from per-signal data freshness:**
   - Operational `health_status` lives on `SourceInstance` (`healthy` | `degraded` | `credential_error` | `unreachable` | `unknown`).
   - Data freshness lives per `(tenant_id, source_instance_id, signal_type)` in a dedicated `FreshnessState` record (`contracts/v1/freshness-state.v1.schema.json`) with **six exact states**:
     - `fresh`: Latest `observed_time` is within `cadence_seconds * delayed_multiplier` (default `1.5x`, minimum grace floor `30s`).
     - `delayed`: Latest `observed_time` exceeds `delayed_after_seconds` but is within `stale_after_seconds` (default `cadence_seconds * 3.0`, minimum `120s`).
     - `stale`: Latest `observed_time` exceeds `stale_after_seconds`, indicating missed polls or stuck upstream data.
     - `paused`: Operator explicitly paused the source or signal (`paused = true`); suppresses delayed/stale alerts while preserving `last_observed_time`.
     - `never_seen`: Source instance is registered/enabled, but zero valid records have ever been ingested for this signal.
     - `unavailable`: Source cannot emit data due to transport/auth failure (`credential_error` or `unreachable` or expired token) past the grace window, **or** `source_instance.enabled = false`.
   - **Rule:** A source returning HTTP `200 OK` with zero recent observations transitions to `stale` (NOT `healthy` fresh).

2. **Enforce transactional, non-advancing checkpoint semantics (`SyncCheckpoint`):**
   - Every sync stream `(tenant_id, source_instance_id, signal_type, stream_name)` maintains a `SyncCheckpoint` (`contracts/v1/sync-checkpoint.v1.schema.json`) supporting `full_sync`, `incremental_watermark`, and `event_stream` modes.
   - **Never advance past failed pages:** `committed_watermark` / `committed_cursor` advances **only** after all records in the page/batch are durably persisted (idempotent upsert by `(tenant_id, source_instance_id, external_id)` or `idempotency_key`). On partial failure, `pending_cursor` / `failed_page_token` is recorded for retry while `committed_watermark` stays unchanged.
   - **Overlap window:** Incremental watermark queries always rewind by `overlap_seconds` (e.g., `60s`–`300s` depending on vendor eventual consistency) and rely on idempotent upserts to deduplicate overlapping rows without losing late-arriving vendor updates.

3. **Standardize soft-deletion and tombstone lifecycle:**
   - Incremental syncs **never** hard-delete absent entities.
   - Missing entities from a **completed, non-errored full sync** transition through a bounded tombstone lifecycle:
     1. `active` → `missing_grace` (first missed full sync; records `missing_since` and `missed_sync_count`).
     2. `missing_grace` → `tombstoned` (after configurable threshold, e.g. `missed_sync_count >= 2` or `grace_period_seconds` elapsed, **or** explicit upstream delete event).
     3. `tombstoned` → `deactivated` / purged from active topology queries after retention window (`tombstone_retention_days`, default `30`), while preserving `audit_logs` and historical incident references.
   - **Safety valve (mass-delete guard):** If a full sync proposes tombstoning more than `max_tombstone_ratio` (default `0.20`, i.e. 20%) of previously active entities for that `source_instance_id`, the checkpoint enters `blocked_mass_delete` and refuses automatic tombstoning until operator confirmation.

4. **Multi-tenant RLS:**
   - `freshness_states` and `sync_checkpoints` enforce `FORCE ROW LEVEL SECURITY` via `nullif(current_setting('app.tenant_id', true), '')::uuid` and grant DML to `zenvora_app` (matching `00004_topology_correlation.sql:47-64`).

## Existing Reuse Boundaries (Verified)

- **`storage/postgres/migrations/00004_topology_correlation.sql:20-30`:** Reuses `connector_watermarks` as the predecessor table; Phase 49 adds `source_instance_id`, `signal_type`, `stream_name`, `overlap_seconds`, `sync_mode`, `sync_status`, `pending_cursor`, and tombstone counters additively.
- **`collectors/internal/sitebuf/buffer.go:15-23`:** Reuses the `64 MiB` total / `4 MiB` item cap atomic `.rec` disk FIFO buffer for site collectors during WAN outages (keeps data recoverable while freshness transitions `fresh` → `delayed` → `stale`).
- **`storage/postgres/migrations/00005_rca_resolution_enterprise.sql:100-103`:** Reuses immutable `audit_logs` for mass-delete overrides and explicit manual tombstones.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Advance cursor immediately on HTTP `200 OK` receipt before DB upsert** | Causes permanent silent data loss on worker crash, validation failure, or Postgres/ClickHouse timeout. |
| **Hard-delete entities missing from any single poll** | Turns transient API pagination bugs, vendor maintenance windows, or partial timeouts into destructive topology wipeouts. |
| **Derive freshness solely from `health_status`** | Masks silent upstream stalls (HTTP `200` returning empty/cached payloads) and triggers false alerts on intentionally paused integrations. |
| **Single global watermark per `connector_kind` (`00004_topology_correlation.sql:29`)** | Collides across multiple instances of the same vendor and couples fast signals (alerts) to slow signals (CMDB inventory). |

## Consequences

- **Positive:** Zero silent cursor advancement on partial failures; safe replay across overlap windows.
- **Positive:** Operators see exact distinction between "connector auth failed" (`unavailable`) vs. "connector healthy but upstream stopped sending" (`stale`) vs. "intentionally muted" (`paused`).
- **Positive:** Mass-delete circuit breaker protects topology graphs and alert correlation from buggy upstream API responses.
- **Trade-off:** Rewinding incremental queries by `overlap_seconds` adds a small percentage of redundant read/upsert traffic, bounded by idempotency keys and `content_hash` / `observed_time` no-op checks.
