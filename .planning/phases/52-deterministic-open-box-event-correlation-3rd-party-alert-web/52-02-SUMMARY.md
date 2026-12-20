---
phase: 52-deterministic-open-box-event-correlation-3rd-party-alert-web
plan: 02
subsystem: ai-correlation
tags: [pydantic-v2, contracts, webhook-normalizers, redaction, open-box-correlation]
requires:
  - contracts/v1/alert-event.v1.schema.json
  - contracts/v1/open-box-correlation-policy.v1.schema.json
  - connectors/canonical/models.py
provides:
  - ai/correlation/models.py
  - ai/correlation/normalizers.py
affects:
  - ai/correlation
tech-stack:
  added: []
  patterns:
    - "Pydantic v2 ConfigDict(extra='forbid') strict contract validation"
    - "Recursive secret redaction + deterministic 16,384-byte UTF-8 JSON capping"
    - "16-key / 128-byte UTF-8 label budget enforcement"
    - "Pure deterministic 8-source webhook normalizer catalog"
key-files:
  created:
    - ai/correlation/models.py
    - ai/correlation/normalizers.py
  modified: []
decisions:
  - "Used Literal[True] for AuditPolicy.require_explanation and Literal[False] for AuditPolicy.llm_enabled to enforce zero-LLM deterministic open-box correlation at the type/validation layer."
  - "Wrapped oversized redacted payloads in a deterministic JSON truncation envelope ({\"_truncated\":true,\"original_bytes\":N,\"preview\":...}) capped at <= 16,384 UTF-8 bytes so original_payload_json remains valid JSON."
metrics:
  duration: "~2m"
  completed_date: "2026-12-18"
status: complete
actuals:
  tasks: 2
  commits: 0
---

# Phase 52 Plan 02: AlertEvent Contracts & 8-Source Webhook Normalizers Summary

Implemented strict Pydantic v2 contracts (`AlertEvent`, `OpenBoxCorrelationPolicy`, `NormalizedAlertInput`) and deterministic 8-source 3rd-party alert webhook normalizers with secret redaction and bounded payload/label caps.

## Tasks Completed

1. **Task 1 (`tracer`): Create canonical `AlertEvent` and `OpenBoxCorrelationPolicy` Pydantic v2 models with bounded payload/label helpers**
   - Created `ai/correlation/models.py` with `ConfigDict(extra="forbid")` across all models matching `contracts/v1/alert-event.v1.schema.json` and `contracts/v1/open-box-correlation-policy.v1.schema.json`.
   - Implemented `redact_and_bound_payload` (recursively redacts keys containing `token`, `secret`, `password`, `api_key`, `apikey`, or `authorization` to `"[REDACTED]"` and caps serialized JSON at `<= 16,384` UTF-8 bytes).
   - Implemented `bound_labels` (caps at `<= 16` keys and `<= 128` UTF-8 bytes per value).
   - Implemented `default_open_box_policy(tenant_id)` matching `ai/correlation/engine.py` (`window_seconds=300`, `max_hops=2`, `match_mode="topology_only"`, `min_edge_confidence=0.0`, `max_alerts_per_incident=500`, `audit.require_explanation=True`, `audit.llm_enabled=False`).

2. **Task 2 (`auto`): Implement 8-source 3rd-party alert webhook normalizer catalog**
   - Created `ai/correlation/normalizers.py` with `SUPPORTED_SOURCE_TYPES` (`datadog`, `pagerduty`, `prometheus_alertmanager`, `dynatrace`, `solarwinds`, `zabbix`, `nagios`, `generic_json`), `CATALOG_TEMPLATES`, and `normalize_webhook_payload`.
   - Reused `normalize_fqdn` and `normalize_ip` from `connectors/canonical/models.py` for host and IP normalization (including `:port` stripping on Alertmanager `labels.instance`).
   - Preserved `original_severity` verbatim, redacted/bounded `original_payload_json` via `redact_and_bound_payload`, bounded extracted `labels` via `bound_labels`, and raised `ValueError` on unknown `source_type` or missing required alert identifiers.

## Deviations from Plan

None - plan executed as written. (Note: `git commit` was intentionally skipped per orchestrator instructions.)

## Verification

- Task 1 `<automated>` verify:
  - `Models verified` (passed)
  - `api\.venv\Scripts\python.exe -m ruff check ai/correlation/models.py` -> `All checks passed!`
- Task 2 `<automated>` verify:
  - `All 8 normalizers verified` (passed)
  - `api\.venv\Scripts\python.exe -m ruff check ai/correlation/models.py ai/correlation/normalizers.py` -> `All checks passed!`
- Comprehensive `AlertEvent` / `OpenBoxCorrelationPolicy` / 8-source normalization check -> `Comprehensive check passed`

## Self-Check: PASSED

- `ai/correlation/models.py`: FOUND
- `ai/correlation/normalizers.py`: FOUND
- `.planning/phases/52-deterministic-open-box-event-correlation-3rd-party-alert-web/52-02-SUMMARY.md`: FOUND
