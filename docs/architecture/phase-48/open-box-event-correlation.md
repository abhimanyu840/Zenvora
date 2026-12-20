# Deterministic Open-Box Event Correlation & Enrichment (`48-10b`)

**Date:** 2026-12-16  
**Plan:** `48-07-PLAN.md` (Wave 4, Requirement `48-10b`)  
**ADR:** [ADR-016](../../adr/ADR-016-deterministic-open-box-event-correlation.md)  
**Schemas:** [alert-event.v1.schema.json](../../../contracts/v1/alert-event.v1.schema.json), [open-box-correlation-policy.v1.schema.json](../../../contracts/v1/open-box-correlation-policy.v1.schema.json)

---

## 1. End-to-End Deterministic Pipeline

```text
  1st-Party Alert / 3rd-Party Webhook / SNMP Trap
            │
            ▼
  1. Normalize → AlertEvent (preserve original_severity & original_payload_json)
            │
            ▼
  2. Deduplicate (deterministic fingerprint scoped by tenant_id + source_instance_id)
            │
            ▼
  3. Enrich (canonical entity labels + optional CMDB tags, capped <= 16 keys / 128 B)
            │
            ▼
  4. Suppress (flapping_dampened | maintenance_window | parent_down | manual_silence)
            │
            ▼
  5. Open-Box Correlate (priority-ordered policy rules: tags + K-hop BFS + W-sec window)
            │  (audit.llm_enabled = false; audit.require_explanation = true)
            ▼
  6. Incident + correlation_explanation audit record
```

---

## 2. Stateful `AlertEvent` Lifecycle

| Status | Description | Allowed Next States |
|---|---|---|
| `firing` | Active alert condition | `acknowledged`, `suppressed`, `resolved`, `auto_closed` |
| `acknowledged` | Operator acknowledged | `resolved`, `auto_closed`, `firing` (re-escalated) |
| `suppressed` | Active but dampened (maintenance, flapping, parent-down, silence) | `firing` (window ended), `resolved`, `auto_closed` |
| `resolved` | Cleared by source or explicit clear trap/event | `firing` (if within `reopen_window_seconds`) |
| `auto_closed` | Closed by staleness/TTL expiry | `firing` (new occurrence) |

---

## 3. Storm Suppression Controls

| Control | Policy Parameters | Resulting `suppression_state.reason` |
|---|---|---|
| **Flapping Detection** | `window_seconds` (`60..3600`), `enter_transition_count` (`2..50`), `exit_stable_seconds` (`60..7200`) | `flapping_dampened` (`flapping_state = "flapping"`) |
| **Maintenance Windows** | `suppress_severity_max` (`info`..`critical`) | `maintenance_window` |
| **Parent-Down Suppression** | `max_parent_hops` (`1..4`), `min_edge_confidence` (`0..1`), `relationship_types[]` | `parent_down` (records `suppressed_by_entity_id`) |
| **Deduplication** | `fingerprint_fields[]`, `reopen_window_seconds` | `deduplicated` (increments `dedup_count`) |

---

## 4. Upgrade Path from `ai/correlation/engine.py` (Phase 52)

| Current Baseline (`ai/correlation/engine.py`) | Open-Box v1 Upgrade (Phase 52) |
|---|---|
| `AlertFiring` dataclass (`lines 16-28`) | Stateful `AlertEvent` with `fingerprint`, `external_alert_id`, `source_instance_id`, `status`, `flapping_state`, `original_severity`, `original_payload_json` |
| Hardcoded `window_seconds: int = 300` (`line 149`) | Per-rule `window_seconds` (`30..86400`, default `300`) |
| Hardcoded `WHERE n.hop < 2` (`line 64`) | Parameterized `max_hops` (`0..4`, default `2`) + `min_edge_confidence` / `preferred_provenance_kinds` edge filters |
| String `correlation_reason` (`same_host_window` / `time_window_2hop`, `line 207`) | Structured `correlation_explanation` JSON (`rule_id`, `rule_version`, `matched_tags`, `hop_distance`, `window_seconds`, `reason`, `matched_entity_path`) |
| Topology-only matching | `topology_only`, `tags_only`, `tags_and_topology`, `tags_or_topology` |
| No alert storm cap | `max_alerts_per_incident` (`2..10000`) |
