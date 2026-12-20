# Freshness State Machine, Sync Checkpoints & Tombstone Lifecycle (`48-13`, `48-14`)

**Date:** 2026-12-16  
**Plan:** `48-03-PLAN.md` (Wave 2, Requirements `48-13`, `48-14`)  
**ADR:** [ADR-010](../../adr/ADR-010-freshness-checkpoints-and-tombstones.md)  
**Schemas:** [freshness-state.v1.schema.json](../../../contracts/v1/freshness-state.v1.schema.json), [sync-checkpoint.v1.schema.json](../../../contracts/v1/sync-checkpoint.v1.schema.json)

---

## 1. Per-Signal Freshness State Machine

Freshness is evaluated **separately** from `SourceInstance.health_status` for each `(tenant_id, source_instance_id, signal_type)` where `signal_type ∈ {metrics, logs, events, alerts, flows, entities, relationships, inventory}`.

### 1.1 States and Thresholds

Default derived thresholds from configured `cadence_seconds` (event-driven signals may supply explicit `delayed_after_seconds` and `stale_after_seconds`):

- `delayed_after_seconds = max(30, ceil(cadence_seconds * 1.5))`
- `stale_after_seconds = max(120, ceil(cadence_seconds * 3.0))`

| State | Entry Condition | Suppresses Alerting? |
|---|---|---|
| `paused` | Operator set `paused = true` on source instance or signal | Yes |
| `unavailable` | `enabled = false` **or** `health_status ∈ {credential_error, unreachable}` past grace window | Yes (health alert fires separately) |
| `never_seen` | `enabled = true`, `paused = false`, and `last_observed_time IS NULL` | Configurable grace on onboarding |
| `fresh` | `age_seconds <= delayed_after_seconds` | No (normal) |
| `delayed` | `delayed_after_seconds < age_seconds <= stale_after_seconds` | Warning / lag indicator |
| `stale` | `age_seconds > stale_after_seconds` | Yes (triggers stale-data signal) |

### 1.2 Evaluation Precedence Order

```text
1. if paused == true                                       -> "paused"
2. if enabled == false or health_status in
      ("credential_error", "unreachable")                  -> "unavailable"
3. if last_observed_time is null                           -> "never_seen"
4. age_seconds = now - last_observed_time
5. if age_seconds <= delayed_after_seconds                 -> "fresh"
6. if age_seconds <= stale_after_seconds                   -> "delayed"
7. else                                                    -> "stale"
```

### 1.3 Health vs. Freshness Separation Matrix

| `health_status` | `freshness_state` | Operational Meaning |
|---|---|---|
| `healthy` | `fresh` | Normal operation |
| `healthy` | `stale` | **Silent stall:** API responds `200 OK`, but no new data/observations are arriving |
| `degraded` | `delayed` | Slow/throttled polling or site-collector backlog draining via `sitebuf` |
| `credential_error` | `unavailable` | Auth failure/lockout (`ADR-002` D6); operator must rotate/fix Vault `secret_ref` |
| `unreachable` | `unavailable` | Network/WAN outage; site collector buffers locally up to `64 MiB` (`sitebuf/buffer.go:15-23`) |
| `healthy` | `paused` | Intentionally muted by operator during maintenance or decommissioning |

---

## 2. Sync Checkpoint & Cursor Advancement Contract

Replacing the single-column `connector_watermarks` (`storage/postgres/migrations/00004_topology_correlation.sql:20-30`), each sync stream tracks explicit durable vs. in-flight state (`contracts/v1/sync-checkpoint.v1.schema.json`):

### 2.1 Sync Modes

1. **`full_sync`:** Enumerates the complete upstream dataset (page by page). Required for initial onboarding and periodic reconciliation (e.g., daily CMDB drift check). Only a **completed, zero-error** `full_sync` may trigger missing-entity tombstoning.
2. **`incremental_watermark`:** Queries upstream records modified since `committed_watermark - overlap_seconds`. Default `overlap_seconds`: `60` (fast telemetry APIs) to `300` (eventually consistent CMDB/ITSM APIs).
3. **`event_stream`:** Consumes push/webhook/trap/syslog/change-feed cursors with deterministic `idempotency_key` deduplication.

### 2.2 Safe Cursor Advancement Rule

```text
Begin sync run (run_id = UUID, status = "running")
  For each page (page_token):
    1. Fetch page from source (bounded by max_bytes & timeout)
    2. Map & validate batch against contracts/v1/* and provenance schema
    3. Persist batch idempotently:
         - Entities/relationships: UPSERT on (tenant_id, source_instance_id, external_id)
         - Telemetry/events/flows: dedup on idempotency_key
    4. ONLY IF step 3 commits cleanly:
         - Advance committed_cursor / committed_watermark for this page boundary
         - Increment records_upserted / records_skipped_unchanged
    5. IF step 1, 2, or 3 fails:
         - DO NOT advance committed_watermark or committed_cursor
         - Record pending_cursor = page_token, last_error_code, last_error_message
         - Set status = "partial_failure" (or "failed") and stop/backoff
  On clean end-of-stream:
    - Clear pending_cursor
    - Record last_successful_sync_at = now, status = "idle"
```

---

## 3. Tombstone & Deactivation Lifecycle

Incremental syncs **never** delete records. Deletions occur only via:
1. An **explicit upstream delete event** (`tombstone_reason = "explicit_delete"`), or
2. Absence from **N consecutive completed full syncs** (`tombstone_reason = "missing_from_full_sync"`, default `N = 2` and minimum grace window `grace_period_seconds = 86400` / 24h), or
3. **Audited manual deactivation** (`tombstone_reason = "manual_decommission"`).

### 3.1 Lifecycle States

| Entity Lifecycle State | Visible in Active Topology? | Alert Correlation? | Retention Behavior |
|---|---|---|---|
| `active` | Yes | Yes | Normal |
| `missing_grace` | Yes (flagged `missing_since`) | Yes | Waiting for confirmation sync |
| `tombstoned` | No (hidden unless "show deleted" toggled) | Suppressed | Retained `30` days (`tombstone_retention_days`) for audit/reconciliation |
| `deactivated` | No | No | Archived; historical `incidents` / `audit_logs` remain intact |

### 3.2 Mass-Delete Circuit Breaker

Before applying tombstones at the end of a completed `full_sync`:

```text
proposed_ratio = proposed_tombstone_count / max(1, active_entity_count)
if proposed_ratio > max_tombstone_ratio (default 0.20):
    checkpoint.status = "blocked_mass_delete"
    emit high-severity platform alert
    DO NOT tombstone any entity until operator confirms via audited action
```

### 3.3 Resurrection Semantics

If a previously `tombstoned` entity reappears from the same `(tenant_id, source_instance_id, external_id)` during a subsequent sync:
- Restore `lifecycle_state = "active"`, clear `missing_since` and `tombstoned_at`, increment `missed_sync_count = 0`, and preserve historical provenance lineage.
