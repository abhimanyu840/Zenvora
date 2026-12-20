---
phase: 49-canonical-envelope-lite-migration
plan: 02
subsystem: database-and-connectors
tags: [postgres, migration, rls, provenance, canonical-models, authority-policy]
status: complete
requires:
  - contracts/v1/source-instance.v1.schema.json
  - contracts/v1/provenance.v1.schema.json
  - contracts/v1/freshness-state.v1.schema.json
  - contracts/v1/sync-checkpoint.v1.schema.json
provides:
  - storage/postgres/migrations/00021_canonical_source_instances_provenance.sql
  - Additive optional provenance fields on connectors/canonical/models.py
  - AUTHORITY_POLICY_ENABLED dual-read hook on connectors/resolution/precedence.py
affects:
  - entity_source_records
  - connectors/canonical/models.py
  - connectors/resolution/precedence.py
tech-stack:
  added: []
  patterns:
    - Additive expand migration with FORCE ROW LEVEL SECURITY and zenvora_app grants
    - Deterministic legacy (tenant_id, source_system) backfill to source_instances
    - Feature-flagged dual-read attribute authority policy defaulting to DEFAULT_SOURCE_PRECEDENCE
key-files:
  created:
    - storage/postgres/migrations/00021_canonical_source_instances_provenance.sql
  modified:
    - connectors/canonical/models.py
    - connectors/tests/test_canonical.py
    - connectors/resolution/precedence.py
    - connectors/tests/test_resolution.py
decisions:
  - Keep legacy UNIQUE (tenant_id, source_system, external_id) constraint intact during Phase 49 expand window (ADR-014:28-31)
  - Store Vault KVv2 relative path only in source_instances.secret_ref (no plaintext secret columns)
  - Treat missing observed_time as stale when a rule enforces max_age_seconds
  - Leave additive git commits to orchestrator/user per dispatch constraint
completed: 2026-12-15
---

# Phase 49 Plan 02: Additive Postgres Migration 00021 & Canonical Provenance Summary

Strictly additive Postgres migration `00021` for multi-instance source registry, per-signal freshness state, idempotent sync checkpoints, and four-timestamp provenance, paired with backward-compatible Python canonical model fields and a feature-flagged dual-read authority policy hook.

## Human Review Required

- **`[HUMAN REVIEW]` `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql`:** New multi-tenant RLS policies (`ENABLE` + `FORCE ROW LEVEL SECURITY` using `nullif(current_setting('app.tenant_id', true), '')::uuid`) and `GRANT SELECT, INSERT, UPDATE, DELETE ... TO zenvora_app` on `source_instances`, `freshness_states`, and `sync_checkpoints` require human security review before merge per `AGENTS.md`.

## Tasks Completed

1. **Task 1 — Additive Postgres migration `00021_canonical_source_instances_provenance.sql`**
   - Created `source_instances`, `freshness_states`, and `sync_checkpoints` matching `contracts/v1/*.v1.schema.json`.
   - Added nullable provenance columns to `entity_source_records` (`source_instance_id`, `source_type`, `source_event_time`, `observed_time`, `collected_time`, `ingested_time`, `mapping_profile_id`, `mapping_profile_version`, `ingestion_mode`, `raw_record_ref`, `idempotency_key`) plus partial unique index `uidx_entity_source_records_instance_ext`.
   - Preserved legacy `UNIQUE (tenant_id, source_system, external_id)` constraint.
   - Added deterministic backfill from distinct `(tenant_id, lower(source_system))` rows into `source_instances` with `instance_key = 'legacy-' || regexp_replace(lower(source_system), '[^a-z0-9._-]', '-', 'g')`, linking `entity_source_records.source_instance_id`, `source_type`, and fallback timestamps from `last_seen_at`.
   - Applied `zenvora_app` grants and `ENABLE` + `FORCE ROW LEVEL SECURITY` + `tenant_isolation` policies on all 3 new tables.
   - Included `-- +goose Down` rolling back the index, added nullable columns, policies, and new tables in reverse dependency order.

2. **Task 2 — Optional provenance fields on `connectors/canonical/models.py`**
   - Added `source_instance_id: UUID | None = None`, `source_type: str | None = Field(default=None, min_length=1, max_length=64)`, `source_event_time`, `observed_time`, `collected_time`, and `ingested_time` (all `datetime | None = None`) to `CanonicalEntity`, `CanonicalRelationship`, `CanonicalAlert`, and `CanonicalTicket`.
   - Appended `test_canonical_models_additive_provenance_fields` to `connectors/tests/test_canonical.py` without removing existing uncommitted tests.

3. **Task 3 — `AUTHORITY_POLICY_ENABLED` dual-read hook in `connectors/resolution/precedence.py`**
   - Added `authority_policy_enabled() -> bool` reading `AUTHORITY_POLICY_ENABLED` (default `"false"`).
   - Extended `merge_attributes` with keyword-only `authority_policy` and `now` parameters, keeping exact default behavior when disabled or when `authority_policy` is `None`.
   - When enabled and a key has a rule, ranks candidates by freshness (`max_age_seconds` from `observed_time`), `authorities` order (`source_instance_id` first, then `source_type`/`source_system`), latest `observed_time`, latest `ingested_time`, then smallest `source_instance_id`.
   - Added unit tests for default-off rollback parity, policy-on fresh winner & stale fallback, `authority_policy=None` fallback, and deterministic tie-breaking in `connectors/tests/test_resolution.py`.

## Verification Results

- Migration `00021` structural check:
  - Command: `python -c "from pathlib import Path; sql = Path('storage/postgres/migrations/00021_canonical_source_instances_provenance.sql').read_text(); assert '-- +goose Up' in sql and '-- +goose Down' in sql; assert sql.count('FORCE ROW LEVEL SECURITY') == 3, sql.count('FORCE ROW LEVEL SECURITY'); assert 'zenvora_app' in sql and '[HUMAN REVIEW]' in sql; assert 'DROP CONSTRAINT' not in sql.upper(); assert 'source_instances' in sql and 'freshness_states' in sql and 'sync_checkpoints' in sql; print('OK: 00021 structural checks passed')"`
  - Output: `OK: 00021 structural checks passed` (exit 0)
- `python -m pytest connectors/tests/test_canonical.py -q` -> `5 passed in 0.35s` (exit 0)
- `python -m pytest connectors/tests/test_resolution.py -q` -> `6 passed in 0.22s` (exit 0)
- `python -m pytest connectors/tests -q` -> `23 passed in 4.08s` (exit 0)

## Deviations & Skips

- **Comment wording adjustment in `00021`:** Initial draft repeated `FORCE ROW LEVEL SECURITY` in SQL comments, causing the plan's exact substring count assertion (`sql.count('FORCE ROW LEVEL SECURITY') == 3`) to return `7`. Adjusted comment wording so the exact count equals the 3 DDL statements.
- **Git commits skipped:** Per dispatch instructions, no `git commit`, `git checkout`, or `git reset` commands were executed.
- **Live Postgres Goose up/down + RLS test skipped:** Not run in this Windows local task; scheduled for Wave 3 / Linux CI when Postgres is available (per plan `<verification>`).

## Self-Check: PASSED

- All 5 target files exist and pass verification.
- Zero new packages installed.
- Existing `00001..00020` migrations untouched.
