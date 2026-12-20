# ADR-016: Deterministic Open-Box Event Correlation & Enrichment (`48-10b`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phase 52)
- **Date:** 2026-12-16
- **Requirements:** `48-10b`, `D-03`
- **Baseline:** `ad2a0f7`
- **Contracts:** [alert-event.v1.schema.json](../../contracts/v1/alert-event.v1.schema.json), [open-box-correlation-policy.v1.schema.json](../../contracts/v1/open-box-correlation-policy.v1.schema.json)
- **Design Doc:** [open-box-event-correlation.md](../architecture/phase-48/open-box-event-correlation.md)
- **Related:** [ADR-006](ADR-006-canonical-entity-and-relationship-contracts.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md)

## Context

Enterprise customers replacing BigPanda or Moogsoft require stateful 3rd-party alert ingestion, storm suppression, and transparent incident grouping without black-box ML models or LLM hallucination risk in the hot correlation path.

Verified baseline on disk:
- `ai/correlation/engine.py:44-86` (`find_two_hop_neighborhood`) executes a recursive PostgreSQL CTE for undirected 0..2 hop topology BFS.
- `ai/correlation/engine.py:145-240` (`correlate_alert_firing`) correlates raw `AlertFiring` records into open incidents using a hardcoded `window_seconds: int = 300` (line `149`), fixed 2-hop topology BFS, and two fixed reason strings (`same_host_window` / `time_window_2hop` at line `207`).
- Limitations of the current baseline:
  1. `AlertFiring` (`ai/correlation/engine.py:16-28`) is stateless and lacks `fingerprint`, `external_alert_id`, `source_instance_id`, `status`, `flapping_state`, `suppression_state`, `original_severity`, and `original_payload_json`.
  2. No ingest-time enrichment from canonical entity labels or optional CMDB tags.
  3. No flapping detection, maintenance-window suppression, or parent-down storm suppression.
  4. No operator-editable tag-equality + configurable `K`-hop + `W`-minute correlation policy or structured `correlation_explanation` audit record.

## Decision

1. **Standardize stateful `AlertEvent` (`contracts/v1/alert-event.v1.schema.json`):**
   - Required identity & audit fields: `schema_version: "1.0.0"`, `tenant_id` (UUID), `source_instance_id` (UUID), `alert_event_id` (UUID), deterministic `fingerprint`, and `external_alert_id`.
   - Full alert lifecycle: `status` in `{"firing", "acknowledged", "suppressed", "resolved", "auto_closed"}`, normalized `severity`, unmodified `original_severity`, and bounded `original_payload_json` (`<= 16,384` bytes, secrets redacted).
   - Explicit noise-reduction state: `dedup_count`, `flapping_state` (`stable` | `flapping` | `recovered`), and structured `suppression_state` (`maintenance_window` | `flapping_dampened` | `parent_down` | `deduplicated` | `manual_silence`).
   - Bounded ingest-time enrichment (`labels <= 16` keys, `<= 128` bytes/value per `AGENTS.md`, plus optional `owner_team`, `business_service`, `site_id`, `environment`, and `enrichment_source_ids`).
   - Mandatory structured `correlation_explanation` record (`rule_id`, `rule_version`, `matched_tags`, `hop_distance`, `window_seconds`, `reason`, optional `matched_entity_path`).

2. **Standardize deterministic Open-Box policy (`contracts/v1/open-box-correlation-policy.v1.schema.json`):**
   - Operator-editable rules with `priority` (`1..1000`), rolling `window_seconds` (`30..86400`, default `300`), undirected topology BFS `max_hops` (`0..4`, default `2`), `equality_tags` (`<= 8` keys), `match_mode` (`topology_only` | `tags_only` | `tags_and_topology` | `tags_or_topology`), `min_edge_confidence`, `preferred_provenance_kinds`, and `max_alerts_per_incident` (`2..10000`).
   - Hard-enforces `audit.require_explanation: true` and `audit.llm_enabled: false` — deterministic rules always execute with zero LLM or black-box ML dependency. Optional PII-masked LLM incident summarization remains strictly downstream and separate per `AGENTS.md`.
   - Declarative storm suppression settings:
     - **Flapping:** `window_seconds`, `enter_transition_count`, `exit_stable_seconds`.
     - **Maintenance windows:** `suppress_severity_max`.
     - **Parent-down:** `max_parent_hops` (`1..4`), `min_edge_confidence`, and explicit `relationship_types`.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Use LLMs or embeddings to group alerts in the hot correlation path** | Non-deterministic, unexplainable, slow under storm bursts, and violates `AGENTS.md` ("Deterministic topology/ML RCA first; LLM only summarizes"). |
| **Replace `ai/correlation/engine.py` with a black-box clustering service** | Operators cannot audit or predict why two alerts merged; undermines trust during P1 outages. |
| **Overwrite vendor severity/payload on ingest** | Destroys auditability and replay capability when diagnosing 3rd-party alert mapping issues. |
| **Allow unbounded alerts per incident or unbounded tag enrichment** | Causes incident mega-clusters during broadcast storms and violates `AGENTS.md` bounded-resource and label-budget rules. |

## Consequences

- **Positive:** Fully explainable, deterministic, replay-safe event correlation replacing core BigPanda/Moogsoft workflows without LLM latency or cost.
- **Positive:** Reuses `ai/correlation/engine.py:44-86` recursive Postgres CTE BFS pattern by parameterizing `K` hops (`max_hops`), `W` window (`window_seconds`), and edge confidence/provenance filters in Phase 52.
- **Positive:** Preserving `original_severity` and `original_payload_json` supports safe coexistence and vendor-by-vendor audit comparisons.
- **Trade-off:** Operators must tune `max_hops`, `equality_tags`, and `parent_down.relationship_types` per environment; Phase 52 ships conservative defaults matching `ai/correlation/engine.py` (`300s`, `2` hops).
