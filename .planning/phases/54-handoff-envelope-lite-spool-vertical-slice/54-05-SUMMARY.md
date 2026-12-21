---
phase: 54-handoff-envelope-lite-spool-vertical-slice
plan: 05
subsystem: api-topology-writer-verification
tags: [phase-54, topology, envelope-provenance, servicenow, vertical-slice, verification]
dependency_graph:
  requires:
    - 54-02
    - 54-03
    - 54-04
  provides:
    - TopologyEdge.is_inferred, evidence_type, freshness_state and GET /api/v1/topology edge filters
    - storage/writer enrichEnvelopeAttributes with 16-label and 128-byte UTF-8 caps
    - Extended scripts/verify-vertical-slice.ps1 (-Profile standard|lite, -IncludeConnectorSlice)
    - docs/implementation/phase-49/vertical-slice-report.md
  affects:
    - api/app/routers/topology.py
    - storage/writer/writer.go
    - scripts/verify-vertical-slice.ps1
tech_stack:
  added: []
  patterns:
    - Source-system based observed vs inferred edge classification preserving ManageEngine confidence=0.95
    - Post-RLS deterministic edge filtering preserving TopologyStore Protocol compatibility
    - Cardinality-safe Envelope provenance propagation limited to LogRow and EventRow attributes
key_files:
  created:
    - docs/implementation/phase-49/vertical-slice-report.md
  modified:
    - api/app/routers/topology.py
    - api/tests/test_topology.py
    - storage/writer/writer.go
    - storage/writer/writer_test.go
    - scripts/verify-vertical-slice.ps1
decisions:
  - D-54-04 respected (no git commit/reset/stash/checkout; STATE.md and ROADMAP.md untouched)
  - D-54-05 respected (only the 9 canonical evidence labels and 6 status labels used)
  - Kept SeriesRow.Labels free of Envelope provenance keys to avoid time-series cardinality explosion
  - Classified edges by source_system tokens rather than confidence < 1.0 because connectors/manageengine/mapper.py:135 assigns confidence=0.95 to observed relationships
status: complete
actuals:
  tasks: 2
  commits: 0
---

# Phase 54 Plan 05: Observed-vs-Inferred Topology, Envelope Provenance, and Vertical-Slice Verification Summary

Implemented observed-vs-inferred `TopologyEdge` fields and RLS-scoped query filters, wired additive canonical `Envelope` provenance propagation into `storage/writer` with label/byte caps, extended `scripts/verify-vertical-slice.ps1` with `-Profile` and `-IncludeConnectorSlice`, and published `docs/implementation/phase-49/vertical-slice-report.md` with honest evidence labels.

## Task Results

| Task | Description | Status | Key Verification |
|---|---|---|---|
| 1 | `TopologyEdge` observed-vs-inferred fields + filters (`api/app/routers/topology.py`, `api/tests/test_topology.py`) and `enrichEnvelopeAttributes` (`storage/writer/writer.go`, `storage/writer/writer_test.go`) | Complete (uncommitted per `D-54-04`) | `pytest` `22 passed`, `ruff` `All checks passed!`, `storage/writer` `ok` (`0.215s`), `gateway/internal/sink` `ok` (`0.241s`) |
| 2 | Extended `scripts/verify-vertical-slice.ps1` (`-Profile`, `-IncludeConnectorSlice`, `workspace-status`, `mock_server`, `idempotency`, `stale`) and published `docs/implementation/phase-49/vertical-slice-report.md` | Complete (uncommitted per `D-54-04`) | `PSParser::Tokenize` `1696` tokens / `0` errors, `MATCH_COUNT=15`, `test_servicenow.py` `8 passed`, `test_phase48_conformance.py` `55 passed`, standalone `MockServiceNowServer` sync+outage drill passed |

## Key Findings & Honest Gaps Recorded

1. **Podman / live stack unavailable (`UNVERIFIED`):** Zero local listeners on ports `5432, 8000, 8123, 9092, 9443, 4317, 4318, 6379`; `podman ps` exited `125` (`dial tcp 127.0.0.1:52521: connectex`). Full live-container vertical slice (`agent-core` -> `gateway` -> ClickHouse/Postgres -> `api`) was honestly recorded as skipped in `docs/implementation/phase-49/vertical-slice-report.md`.
2. **`entity_relationships` schema gap (`PARTIAL`):** `storage/postgres/migrations/00001_init_core.sql:83-93` has no `is_inferred`, `evidence_type`, or `source_instance_id` columns, so `PostgresTopologyStore.get_topology` classifies observed vs inferred via `source_system` tokens and defaults `freshness_state="fresh"`.
3. **`jsoningest` `Idempotency-Key` gap (`PARTIAL`):** `gateway/internal/jsoningest/handler.go:185-193` does not propagate an HTTP `Idempotency-Key` header into `ingestv1.Envelope.IdempotencyKey`, and `BatchWriter` does not drop duplicate `metrics_samples` by `idempotency_key` (consistent with `docs/implementation/phase-49/lite-profile-validation.md:47`).

## Deviations from Plan

- **No git commits (`D-54-04`):** Per explicit dispatch constraint, zero `git commit`, `git reset`, `git stash`, or `git checkout` commands were run, and `STATE.md`/`ROADMAP.md` were not modified.
- **No live container run:** Podman socket was unreachable (`PODMAN_EXIT=125`); standalone `MockServiceNowServer` + `sync_servicenow_cmdb` + outage drill was run instead and all live-stack steps were explicitly marked `UNVERIFIED` / skipped.

## Self-Check

- [x] `api/app/routers/topology.py` modified and tested
- [x] `api/tests/test_topology.py` modified and passing (`22 passed` with `test_authority.py` and `test_sources_freshness.py`)
- [x] `storage/writer/writer.go` and `storage/writer/writer_test.go` modified and passing (`0.215s`), plus `gateway/internal/sink` passing (`0.241s`)
- [x] `scripts/verify-vertical-slice.ps1` validated (`PSParser::Tokenize` `0` errors, `15` pattern matches)
- [x] `docs/implementation/phase-49/vertical-slice-report.md` created with exact commands, outputs, and `D-54-05` canonical labels
- [x] `tests/contracts/test_phase48_conformance.py` passing (`55 passed in 1.14s`)
