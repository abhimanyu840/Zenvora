---
phase: 52-deterministic-open-box-event-correlation-3rd-party-alert-web
plan: 03
subsystem: ai-correlation
tags: [deduplication, enrichment, suppression, circuit-breaker, alert-events, rls]
requires:
  - phase: 52-01
    provides: Canonical AlertEvent/OpenBoxCorrelationPolicy models and bound_labels
  - phase: 52-02
    provides: Phase 52 PostgreSQL schema (alert_events, alert_flapping_state, storm_circuit_breakers)
provides:
  - compute_alert_fingerprint
  - enrich_alert_event
  - upsert_alert_event
  - evaluate_suppression
  - StormCircuitBreaker
  - check_storm_circuit_breaker
affects: [52-04, 52-05, 52-06]
tech-stack:
  added: []
  patterns:
    - "Deterministic SHA-256 fingerprinting scoped by tenant_id and ordered policy fields"
    - "4-gate fixed-order suppression (maintenance_window -> manual_silence -> flapping_dampened -> parent_down)"
    - "Bounded LRU + deque sliding-window StormCircuitBreaker"
key-files:
  created:
    - ai/correlation/suppression.py
  modified: []
decisions:
  - "Used canonical JSON serialization of ordered [field, value] pairs in compute_alert_fingerprint to prevent field-boundary collisions."
  - "Bounded StormCircuitBreaker with OrderedDict(max_tracked_sources=10000) and fixed-maxlen deques to guarantee O(1)-bounded memory under high-cardinality storms."
  - "Mapped parent_down upstream BFS direction to source->target for dependency edges and target->source for contains edges, hard-capped at 1..4 hops."
metrics:
  duration: 5m
  completed: 2026-12-17
status: complete
---

# Phase 52 Plan 03: Deterministic Deduplication, Enrichment, 4-Gate Suppression & Storm Circuit Breaker Summary

**Implemented deterministic SHA-256 alert fingerprinting, bounded entity/CMDB label enrichment, stateful `alert_events` upsert, 4-gate storm suppression, and `StormCircuitBreaker` in `ai/correlation/suppression.py`.**

## Accomplishments

- **Task 1 (`ai/correlation/suppression.py`)**:
  - `compute_alert_fingerprint(tenant_id, item, fields)` computes a deterministic 64-char SHA-256 hex digest over `tenant_id` and ordered `policy.deduplication.fingerprint_fields`.
  - `enrich_alert_event(cur, tenant_id, item, policy)` resolves `entity_id` from `entities` under tenant isolation and merges bounded labels (`<= 16` keys, `<= 128` UTF-8 bytes/value via `bound_labels`) from incoming labels, `entities.attributes`, and `host_metadata` (`tags`, `group_name`, `owner`), recording `enrichment_source_ids`.
  - `upsert_alert_event(cur, tenant_id, item, fingerprint, entity_id, enrichment, policy, now)` handles active row deduplication (`dedup_count += 1`), resolved transitions, `reopen_window_seconds` reopen detection, and new `alert_events` inserts.
- **Task 2 (`ai/correlation/suppression.py`)**:
  - `evaluate_suppression(cur, tenant_id, alert_event, policy, now)` evaluates the 4 deterministic suppression gates in fixed order: `maintenance_window`, `manual_silence`, `flapping_dampened` (persisted in `alert_flapping_state`), and `parent_down` (upstream BFS on `entity_relationships` hard-capped at `1..4` hops).
  - `StormCircuitBreaker` and `check_storm_circuit_breaker` bound raw events/minute and new incidents/minute per `(tenant_id, source_instance_id)` using bounded sliding-window deques and optional `storm_circuit_breakers` DB persistence.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed Task 1 verification snippet schema mismatch**
- **Found during:** Task 1 verification
- **Issue:** The `<verify>` snippet in `52-03-PLAN.md` passed `observed_time` and `collected_time` directly to `NormalizedAlertInput` and omitted `tenant_id`, `timestamps`, and `original_payload_json`, which `ai/correlation/models.py` (`ConfigDict(extra="forbid")`) requires.
- **Fix:** Verified `compute_alert_fingerprint` with `AlertTimestamps(observed_time=..., collected_time=..., ingested_time=...)`, `tenant_id`, and `original_payload_json='{}'` matching `ai/correlation/models.py`.
- **Files modified:** None (verification command adjustment only).

**2. [Rule 1 - Bug] Converted `timezone.utc` to `datetime.UTC` for Ruff UP017**
- **Found during:** Task 2 verification (`ruff check ai/correlation/suppression.py`)
- **Issue:** Ruff flagged `UP017` for `timezone.utc` instead of `datetime.UTC`.
- **Fix:** Updated `ai/correlation/suppression.py` to import and use `UTC`.
- **Files modified:** `ai/correlation/suppression.py`

## Verification Results

- `compute_alert_fingerprint` (with `AlertTimestamps` matching `models.py`): `Fingerprint verified` (exit 0)
- `StormCircuitBreaker` + `ruff check ai/correlation/suppression.py`: `StormCircuitBreaker verified` and `All checks passed!` (exit 0)
- Mock-cursor smoke test for `enrich_alert_event`, `upsert_alert_event`, and `evaluate_suppression`: `All suppression smoke checks passed` (exit 0)

## Self-Check: PASSED

- `ai/correlation/suppression.py`: FOUND
- `.planning/phases/52-deterministic-open-box-event-correlation-3rd-party-alert-web/52-03-SUMMARY.md`: FOUND
