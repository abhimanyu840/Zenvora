# Alert Correlation (`ai/correlation`)

## Overview

Deterministic alert ingestion normalization, stateful deduplication, 4-gate storm suppression, sliding-window topology correlation (legacy 5-minute/2-hop and open-box policy-driven k-hop), and read-only policy dry-run simulation. Zero LLM involvement is permitted in correlation decisions.

## Interface

- [__init__.py:10](./__init__.py#L10): Re-exports `AlertFiring`, `CorrelationResult`, `correlate_alert_firing`, `find_two_hop_neighborhood`.
- **Contracts & helpers** ([models.py](./models.py)):
  - Literals: `AlertStatus` (`firing|acknowledged|suppressed|resolved|auto_closed`), `AlertSeverity` (`info|warning|minor|major|critical|cleared`), `FlappingState`, `SuppressionReason`, `CorrelationReason`, `MatchMode` (`topology_only|tags_only|tags_and_topology|tags_or_topology`), `FingerprintField`, `ProvenanceKind`.
  - Models (`ConfigDict(extra="forbid")`): `SuppressionState`, `AlertEnrichment`, `CorrelationExplanation`, `AlertTimestamps`, `AlertEvent` (`schema_version="1.0.0"`), `DeduplicationPolicy`, `EnrichmentPolicy`, `FlappingPolicy`, `MaintenanceWindowCheckPolicy`, `ParentDownPolicy`, `SuppressionPolicy`, `CorrelationRule`, `AuditPolicy`, `OpenBoxCorrelationPolicy`, `WebhookContext`, `NormalizedAlertInput`.
  - Functions: `redact_and_bound_payload(raw_payload, max_bytes=16384)`, `bound_labels(raw_labels, max_keys=16, max_val_bytes=128)`, `default_open_box_policy(tenant_id)`.
- **Webhook normalizers** ([normalizers.py](./normalizers.py)):
  - `SUPPORTED_SOURCE_TYPES` (8 sources): `datadog`, `pagerduty`, `prometheus_alertmanager`, `dynatrace`, `solarwinds`, `zabbix`, `nagios`, `generic_json`.
  - `CATALOG_TEMPLATES`: Display metadata, auth header name, and sample payload per source type.
  - `normalize_webhook_payload(source_type, payload, headers, ctx) -> list[NormalizedAlertInput]`: Dispatches to source-specific normalizers; uses `connectors.canonical.models` (`normalize_fqdn`, `normalize_ip`). `headers` is currently ignored (`del headers` at [normalizers.py:967](./normalizers.py#L967)).
- **Deduplication, enrichment, suppression & storm breaker** ([suppression.py](./suppression.py)):
  - Types: `UpsertTransition` (`created|deduplicated|resolved|reopened`), `UpsertAlertResult`, `StormBreakerDecision`, `StormCircuitBreaker(max_events_per_minute=5000, max_incidents_per_minute=200, window_seconds=60, max_tracked_sources=10000)`.
  - Functions: `compute_alert_fingerprint(tenant_id, item, fields)` (SHA-256 hex digest), `enrich_alert_event(cur, tenant_id, item, policy)`, `upsert_alert_event(cur, tenant_id, item, fingerprint, entity_id, enrichment, policy, now=None)`, `evaluate_suppression(cur, tenant_id, alert_event, policy, now=None)`, `check_storm_circuit_breaker(cur, tenant_id, source_instance_id, *, max_events_per_minute=5000, max_incidents_per_minute=200, breaker=None, now=None)`.
- **Correlation engines** ([engine.py](./engine.py)):
  - Legacy: `AlertFiring`, `CorrelationResult`, `find_two_hop_neighborhood(cur, entity_id)`, `correlate_alert_firing(cur, tenant_id, firing, window_seconds=300)`.
  - Open-box: `find_k_hop_neighborhood(cur, entity_id, max_hops=2, min_edge_confidence=0.0, preferred_provenance_kinds=None)`, `evaluate_rule_against_candidate(...)`, `correlate_open_box_event(cur, tenant_id, alert_event, policy) -> tuple[AlertEvent, CorrelationExplanation]`.
- **Pipeline orchestrator** ([pipeline.py](./pipeline.py)):
  - `load_active_policy(cur, tenant_id) -> OpenBoxCorrelationPolicy`
  - `process_alert_event(cur, tenant_id, item, policy=None, breaker=None, auto_resolve_incident=True, now=None) -> AlertEvent`: 6-stage pipeline (storm breaker → fingerprint/enrichment → stateful upsert → 4-gate suppression → open-box correlation → persist final state).
  - `process_webhook_batch(cur, tenant_id, items, ...) -> list[AlertEvent]`
  - `evaluate_policy_dry_run(cur, tenant_id, policy, events) -> list[dict[str, Any]]`

## Invariants

- **Zero LLM in correlation**: `AuditPolicy` locks `require_explanation: Literal[True] = True` and `llm_enabled: Literal[False] = False` ([models.py:398-399](./models.py#L398-L399)); both `correlate_open_box_event` ([engine.py:559-562](./engine.py#L559-L562)) and `evaluate_policy_dry_run` ([pipeline.py:389-392](./pipeline.py#L389-L392)) raise `ValueError` otherwise.
- **Strict schemas & bounded payloads**: All Pydantic models use `extra="forbid"`. Labels are capped at `<= 16` keys and `<= 128` UTF-8 bytes per value ([models.py:141-160](./models.py#L141-L160), [models.py:187-195](./models.py#L187-L195)). `original_payload_json` is recursively redacted for keys containing `token`, `secret`, `password`, `api_key`, `apikey`, or `authorization` and capped at `<= 16384` UTF-8 bytes ([models.py:13-20](./models.py#L13-L20), [models.py:88-138](./models.py#L88-L138)).
- **Resolved severity normalization**: Every normalizer forces `severity = "cleared"` when normalized `status == "resolved"` ([normalizers.py:408-409](./normalizers.py#L408-L409)).
- **Fixed suppression gate order**: `evaluate_suppression` runs (1) `maintenance_window`, (2) `manual_silence`, (3) `flapping_dampened`, (4) `parent_down` ([suppression.py:880-900](./suppression.py#L880-L900)). Maintenance windows only suppress alerts with severity rank `<= suppress_severity_max` ([suppression.py:642-645](./suppression.py#L642-L645)).
- **Bounded graph traversal & candidate sets**: `find_k_hop_neighborhood` clamps `max_hops` to `0..4` and `min_edge_confidence` to `0.0..1.0` ([engine.py:357-358](./engine.py#L357-L358)). `correlate_open_box_event` scans at most `50` open incident candidates per rule ([engine.py:617](./engine.py#L617)). `parent_down` clamps `max_parent_hops` to `1..4` and follows `contains` edges upward from target to source ([suppression.py:792](./suppression.py#L792), [suppression.py:806-820](./suppression.py#L806-L820)).
- **Storm breaker bounds & caller ownership**: `StormCircuitBreaker` uses an `OrderedDict` LRU bounded to `max_tracked_sources` (`10000` default) and `deque`s with `maxlen = limit + 1` guarded by a `threading.Lock` ([suppression.py:920-945](./suppression.py#L920-L945)). `check_storm_circuit_breaker` creates a fresh ephemeral breaker if `breaker=None` ([suppression.py:1031-1034](./suppression.py#L1031-L1034)), so callers must pass a shared instance for cross-request rate limiting.
- **RLS reliance in legacy/k-hop queries**: `find_two_hop_neighborhood`, `_resolve_entity_id`, `correlate_alert_firing`, and `find_k_hop_neighborhood` in [engine.py](./engine.py) omit explicit `tenant_id = %s` predicates and rely on Postgres RLS (`app.tenant_id`) being configured by the caller, whereas [suppression.py](./suppression.py) and `correlate_open_box_event` filter `tenant_id` explicitly.

## Side Effects

- **PostgreSQL reads**: `open_box_correlation_policies`, `entities`, `host_metadata`, `entity_relationships`, `maintenance_windows`, `alert_silences`, `alert_flapping_state`, `alert_events`, `incidents`, `incident_alerts`.
- **PostgreSQL writes**:
  - `alert_events` (`INSERT` / `UPDATE` in `upsert_alert_event` and `_persist_alert_event_state`).
  - `alert_flapping_state` (`INSERT ... ON CONFLICT DO UPDATE` in `_update_flapping_state`).
  - `storm_circuit_breakers` (`INSERT ... ON CONFLICT DO UPDATE` in `check_storm_circuit_breaker`).
  - `incidents` and `incident_alerts` (`INSERT` / `UPDATE` in `correlate_alert_firing`, `correlate_open_box_event`, `_group_under_parent_incident`, `_auto_resolve_incident_if_empty`).
  - `incident_status_history` (`INSERT` with `event_type='auto_resolved'` when an incident's last active alert resolves).
- `evaluate_policy_dry_run` performs read-only `entity_relationships` queries only and mutates no database rows ([pipeline.py:382-545](./pipeline.py#L382-L545)).
- **In-memory state**: `StormCircuitBreaker` mutates its LRU `OrderedDict` window state under lock.

## Verification

- `python -m pytest ai/tests -q` (with `PYTHONPATH=.;api`)
