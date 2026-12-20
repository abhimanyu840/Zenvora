---
phase: 52-deterministic-open-box-event-correlation-3rd-party-alert-web
plan: 04
subsystem: ai-correlation-and-evaluator
tags: [open-box-correlation, k-hop-bfs, pipeline, shadow-mode, deterministic-rca]
requires:
  - phase: 52-01
    provides: "Canonical AlertEvent, OpenBoxCorrelationPolicy, CorrelationExplanation Pydantic contracts and Postgres schema"
  - phase: 52-02
    provides: "compute_alert_fingerprint, enrich_alert_event, upsert_alert_event, evaluate_suppression, StormCircuitBreaker"
provides:
  - "find_k_hop_neighborhood (0..4 hops, min_edge_confidence, preferred_provenance_kinds) and correlate_open_box_event in ai/correlation/engine.py"
  - "6-stage deterministic pipeline orchestrator (load_active_policy, process_alert_event, process_webhook_batch, evaluate_policy_dry_run) in ai/correlation/pipeline.py"
  - "ZENVORA_OPEN_BOX_CORRELATION_MODE=off|shadow|active (default 'off') in api/app/config.py and shadow/active dispatch in api/app/evaluator.py"
affects: [phase-52-05-webhook-api, phase-52-06-tests, 1st-party-alert-evaluator]
tech-stack:
  added: []
  patterns:
    - "Parameterized recursive Postgres CTE for 0..4 hop topology traversal with confidence and source/provenance filters"
    - "Shared evaluate_rule_against_candidate helper used by both correlate_open_box_event and evaluate_policy_dry_run"
    - "Safe off|shadow|active feature-flag cutover with try/except isolation in evaluator.py"
key-files:
  created:
    - ai/correlation/pipeline.py
  modified:
    - ai/correlation/engine.py
    - api/app/config.py
    - api/app/evaluator.py
decisions:
  - "Kept find_two_hop_neighborhood and correlate_alert_firing intact for 100% backward compatibility with existing tests and 'off' mode."
  - "Used _optional_uuid_str for incidents.rule_id and incident_alerts.rule_id because Postgres columns are UUID REFERENCES alert_rules(id) while 3rd-party alert_events.rule_id can be arbitrary text."
  - "Filtered entity_relationships by r.source = ANY(%s) when preferred_provenance_kinds is specified, matching the 00001_init_core.sql schema."
metrics:
  tasks: 3
  commits: 0
  completed: 2026-12-17
status: complete
---

# Phase 52 Plan 04: Open-Box Correlation Engine, 6-Stage Pipeline & Shadow/Active Evaluator Cutover Summary

**Parameterized K-hop/tag open-box correlation engine with mandatory `CorrelationExplanation`, 6-stage deterministic pipeline orchestrator (`ai/correlation/pipeline.py`), and `off`/`shadow`/`active` evaluator cutover gated by `ZENVORA_OPEN_BOX_CORRELATION_MODE=off`.**

## Performance

- **Tasks:** 3/3 completed
- **Files modified:** 3 (`ai/correlation/engine.py`, `api/app/config.py`, `api/app/evaluator.py`)
- **Files created:** 1 (`ai/correlation/pipeline.py`)
- **Commits:** 0 (not committed per orchestrator instruction)

## Accomplishments

1. **Task 1 — `ai/correlation/engine.py`:**
   - Added `find_k_hop_neighborhood(cur, entity_id, max_hops=2, min_edge_confidence=0.0, preferred_provenance_kinds=None)` using a parameterized recursive Postgres CTE (`WITH RECURSIVE k_neighbors`), clamping `max_hops` to `0..4` and returning `{entity_id: (hop_distance, entity_path)}`.
   - Added `evaluate_rule_against_candidate(...)` and `correlate_open_box_event(cur, tenant_id, alert_event, policy)` enforcing `policy.audit.llm_enabled == False` and `policy.audit.require_explanation == True`, sorting enabled rules by `(priority, rule_id)`, evaluating `topology_only`, `tags_only`, `tags_and_topology`, and `tags_or_topology`, enforcing `alert_count < rule.max_alerts_per_incident`, updating `incidents.alert_count`, `correlation_tags`, `severity`, and writing `incident_alerts.alert_event_id` + `correlation_explanation` JSONB.
   - Preserved `AlertFiring`, `CorrelationResult`, `find_two_hop_neighborhood`, and `correlate_alert_firing` unchanged.

2. **Task 2 — `ai/correlation/pipeline.py`:**
   - Implemented `load_active_policy(cur, tenant_id)` querying `open_box_correlation_policies` with fallback to `default_open_box_policy(tenant_id)`.
   - Implemented `process_alert_event(...)` executing all 6 stages: StormCircuitBreaker -> Fingerprint + Enrichment -> `upsert_alert_event` (including incident auto-resolution + `incident_status_history` recording when all linked `alert_events` resolve) -> 4-gate `evaluate_suppression` (with `parent_down_grouped` incident attachment) -> `correlate_open_box_event` -> final `alert_events` persistence.
   - Implemented `process_webhook_batch(...)` and `evaluate_policy_dry_run(...)` (zero DB mutations).

3. **Task 3 — `api/app/config.py` & `api/app/evaluator.py`:**
   - Added `open_box_correlation_mode: str = "off"` to `Settings` parsed from `ZENVORA_OPEN_BOX_CORRELATION_MODE` (validated to `"off"`, `"shadow"`, or `"active"`, defaulting safely to `"off"`).
   - Added `_firing_to_normalized_input` and `_dispatch_correlation` in `api/app/evaluator.py`: `off` calls `correlate_alert_firing`; `shadow` runs `correlate_alert_firing` plus isolated `evaluate_policy_dry_run` comparison logging in `try/except`; `active` dispatches `NormalizedAlertInput(source_type="zenvora_evaluator")` through `process_alert_event` and maps back to `CorrelationResult`.

## Verification Results

All automated `<verify>` commands passed after final edits:
- `pytest ai/tests/test_correlation.py -q`: `3 passed in 0.18s`
- `ruff check ai/correlation/engine.py`: `All checks passed!`
- `python -c "from ai.correlation.pipeline import load_active_policy, process_alert_event, process_webhook_batch, evaluate_policy_dry_run; print('Pipeline imports verified')"`: `Pipeline imports verified`
- `ruff check ai/correlation/pipeline.py`: `All checks passed!`
- `python -c "from app.config import Settings; s = Settings.from_env(); assert s.open_box_correlation_mode == 'off', f'Expected off, got {s.open_box_correlation_mode}'; print('Default safe mode verified')"`: `Default safe mode verified`
- `pytest api/tests/test_alerts.py -q`: `28 passed, 4 warnings in 3.24s`
- `ruff check api/app/config.py api/app/evaluator.py`: `All checks passed!`

## Deviations from Plan

None - plan executed as written.

## Self-Check: PASSED

- [x] `ai/correlation/engine.py` exists and passes `ruff check`
- [x] `ai/correlation/pipeline.py` exists and passes import check + `ruff check`
- [x] `api/app/config.py` and `api/app/evaluator.py` exist and pass `Settings.from_env()` + `test_alerts.py` + `ruff check`
