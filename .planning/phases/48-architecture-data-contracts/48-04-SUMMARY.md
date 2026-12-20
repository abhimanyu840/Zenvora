---
phase: 48-architecture-data-contracts
plan: "04"
subsystem: storage-tiering-lifecycle-observability
tags: [adr, storage, clickhouse, postgres, valkey, seaweedfs, lite-parity, retention, observability]
requires:
  - 48-01 (gap-matrix.md, current-architecture.md, repository-baseline.md)
provides:
  - ADR-013 local-first storage tiering, TCO placement, and lite-mode parity decision
  - Storage & query ownership contract with data-placement matrix, local-first read diagram, and lite resource budget
  - Signal-by-signal data lifecycle, retention, cold-archive, source-disconnect vs. offboarding, and backup/restore contract
  - 10-stage bounded-cardinality pipeline self-observability health contract
affects:
  - Phases 49–51 (QUEUE_BACKEND enum alignment, LiteSink parity for FlowBatch/EntityBatch, ClickHouse network_flows + SeaweedFS cold tiering, consistent-hash ring)
tech-stack:
  added: []
  patterns:
    - Local-first read path (UI/API never synchronously queries external tools for synced data)
    - Engine-by-workload placement (ClickHouse hot/rollups, Postgres RLS relational, Valkey ephemeral, SeaweedFS Parquet+ZSTD cold)
    - 100% contract parity between Kafka standard and no-Kafka lite deployments
key-files:
  created:
    - docs/adr/ADR-013-local-first-storage-tiering-and-lite-parity.md
    - docs/architecture/phase-48/storage-and-query-ownership.md
    - docs/architecture/phase-48/data-lifecycle-and-retention.md
    - docs/architecture/phase-48/pipeline-health-observability.md
    - .planning/phases/48-architecture-data-contracts/48-04-SUMMARY.md
  modified: []
decisions:
  - Local-first reads strictly forbid synchronous external API fanout on normal UI/API GET paths
  - Single-node lite mode resource budget verified from values-lite.yaml (8 pods, 800m/5.25 CPU, 1,344 MiB/5.25 GiB RAM, 17 GiB PVC)
  - Source disconnect preserves telemetry until TTL and transitions entities active -> absent -> removed (30d tombstone); tenant offboarding hard-deletes across ClickHouse, Postgres, SeaweedFS, and Vault
  - Pipeline self-observability enforces <= 8 bounded labels and <= 64 bytes/value across all 10 pipeline stages with closed reason_code enum
status: complete
commits: 0
plan_head_before: ad2a0f7
plan_head_after: ad2a0f7
completed: 2026-12-16
---

# Phase 48 Plan 04: Local-First Storage Tiering, Lifecycle & Pipeline Observability Summary

Locked local-first storage ownership across ClickHouse/PostgreSQL/Valkey/SeaweedFS, verified the single-node `lite`-mode (no Kafka) resource budget and parity contract (`ADR-013`), defined signal-by-signal retention/offboarding/backup rules, and specified bounded-cardinality health observability across all 10 pipeline stages.

## Completed Tasks

| Task | Name | Files Created | Verification |
|---|---|---|---|
| 1 | Define local-first data placement, TCO tiering & `lite` parity (`48-17`) | `docs/adr/ADR-013-local-first-storage-tiering-and-lite-parity.md`, `docs/architecture/phase-48/storage-and-query-ownership.md` | `Test-Path` returned `True`, `True` |
| 2 | Define retention, offboarding & pipeline health observability (`48-18`, `48-19`) | `docs/architecture/phase-48/data-lifecycle-and-retention.md`, `docs/architecture/phase-48/pipeline-health-observability.md` | `Test-Path` returned `True`, `True` |

*Note: No `git commit` was run and no runtime files were modified per Phase 48 plan instructions.*

## Verified Findings & Drift Surfaced for Phase 49

- **`QUEUE_BACKEND` mismatch (verified bug on disk):** `deploy/helm/zenvora/values-lite.yaml:12,23` and `deploy/helm/zenvora/templates/_helpers.tpl:116-122` emit `QUEUE_BACKEND=lite` (injected in `gateway.yaml:57-58` and `storage-writer.yaml:35-36`), whereas `gateway/internal/sink/sink.go:39-79` accepts only `"kafka"` or `"none"` and rejects any other value with `unsupported QUEUE_BACKEND`. Flagged for Phase 49 reconciliation (no runtime edits made in Phase 48).
- **Live naming & migration baseline honored:** All citations use `zenvora` (`deploy/helm/zenvora/`, `proto/zenvora/ingest/v1/`) and Postgres migrations `00001..00020` (with `00019_storage_module_s0.sql` explicitly marked draft `[HUMAN REVIEW]`).
- **Arithmetic verified from `values-lite.yaml:10-93`:** 8 pods total, `800m` CPU req / `5.25` CPU limit, `1,344 MiB` RAM req / `5.25 GiB` RAM limit, `17 GiB` PVC (`10Gi` ClickHouse + `5Gi` Postgres + `2Gi` Valkey).

## Deviations from Plan

None — plan executed exactly as written (docs-only, zero runtime edits, no commits).

## Self-Check: PASSED

- `docs/adr/ADR-013-local-first-storage-tiering-and-lite-parity.md`: FOUND
- `docs/architecture/phase-48/storage-and-query-ownership.md`: FOUND
- `docs/architecture/phase-48/data-lifecycle-and-retention.md`: FOUND
- `docs/architecture/phase-48/pipeline-health-observability.md`: FOUND
- `.planning/phases/48-architecture-data-contracts/48-04-SUMMARY.md`: FOUND
