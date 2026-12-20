---
phase: 48-architecture-data-contracts
plan: "03"
subsystem: architecture-contracts
tags: [adr, provenance, attribute-authority, freshness, checkpoints, tombstones, json-schema]
requires:
  - phase: 48-01
    provides: gap-matrix.md, repository-baseline.md, current-architecture.md
provides:
  - ADR-009 multi-instance source provenance & attribute-level authority
  - ADR-010 cadence-derived freshness, idempotent checkpoints & tombstones
  - contracts/v1/source-instance.v1.schema.json
  - contracts/v1/provenance.v1.schema.json
  - contracts/v1/freshness-state.v1.schema.json
  - contracts/v1/sync-checkpoint.v1.schema.json
affects: [phase-49, phase-53, tests-contracts]
key-files:
  created:
    - docs/adr/ADR-009-provenance-and-attribute-authority.md
    - docs/adr/ADR-010-freshness-checkpoints-and-tombstones.md
    - docs/architecture/phase-48/provenance-and-ownership.md
    - docs/architecture/phase-48/freshness-and-sync.md
    - contracts/v1/source-instance.v1.schema.json
    - contracts/v1/provenance.v1.schema.json
    - contracts/v1/freshness-state.v1.schema.json
    - contracts/v1/sync-checkpoint.v1.schema.json
    - .planning/phases/48-architecture-data-contracts/48-03-SUMMARY.md
decisions:
  - "Separate source_type from immutable tenant-scoped source_instance_id (UUID); target unique key UNIQUE (tenant_id, source_instance_id, external_id)"
  - "Require four timestamps on provenance envelopes: source_event_time (nullable), observed_time, collected_time, ingested_time"
  - "Replace hardcoded DEFAULT_SOURCE_PRECEDENCE with configurable per-attribute authority matrix, freshness decay, stale_fallback, and audited manual overrides"
  - "Separate operational source health from per-signal freshness states (fresh, delayed, stale, paused, never_seen, unavailable)"
  - "Never advance committed_watermark/committed_cursor past failed pages; use overlap_seconds rewind + idempotent upsert"
  - "Protect full-sync tombstoning with missed_full_sync_threshold=2, grace_period_seconds=86400, and max_tombstone_ratio=0.20 circuit breaker"
status: complete
actuals:
  tasks: 2
  commits: 0
completed: 2026-12-16
---

# Phase 48 Plan 03: Source Provenance, Attribute Authority, Freshness & Checkpoints Summary

Locked multi-instance `source_instance_id` separation, four-timestamp provenance, configurable per-attribute authority policies, cadence-derived freshness states, and non-advancing idempotent sync checkpoint / tombstone contracts in `ADR-009`, `ADR-010`, two architecture design docs, and four Draft 2020-12 JSON Schemas under `contracts/v1/`.

## Tasks Completed

| Task | Name | Deliverables |
|---|---|---|
| 1 | Define source registry, provenance & attribute-level ownership (`48-11`, `48-12`) | `ADR-009`, `provenance-and-ownership.md`, `source-instance.v1.schema.json`, `provenance.v1.schema.json` |
| 2 | Define freshness state machine, checkpoints & tombstones (`48-13`, `48-14`) | `ADR-010`, `freshness-and-sync.md`, `freshness-state.v1.schema.json`, `sync-checkpoint.v1.schema.json` |

## Schema Validation

Validated all 4 JSON Schemas with Python (`json.load` + assertions for Draft 2020-12 `$schema`, `additionalProperties: false`, required `schema_version`, `tenant_id` UUID, `source_instance_id` UUID):

- `OK: contracts/v1/source-instance.v1.schema.json (props=21, required=11)`
- `OK: contracts/v1/provenance.v1.schema.json (props=13, required=6)`
- `OK: contracts/v1/freshness-state.v1.schema.json (props=15, required=9)`
- `OK: contracts/v1/sync-checkpoint.v1.schema.json (props=22, required=9)`

## Repo Baseline Alignment

- Used live `zenvora` naming (`proto/zenvora/ingest/v1/`, `zenvora_app`, `zenvora.io` schema `$id`s) and noted live Postgres migrations span `00001..00020`.
- Cited existing code boundaries directly:
  - `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28,88-146`
  - `storage/postgres/migrations/00004_topology_correlation.sql:20-30,47-64`
  - `connectors/resolution/precedence.py:8-13,24-74`
  - `docs/architecture/phase-48/gap-matrix.md:18-21,61`
  - `docs/adr/ADR-002-storage-module-architecture.md:28`
- No runtime files modified; no `git commit` run (per orchestrator instructions).

## Deviations from Plan

None - plan executed exactly as written.

## Self-Check: PASSED

All 9 planned files created on disk; all 4 JSON Schemas validated cleanly with Python.
