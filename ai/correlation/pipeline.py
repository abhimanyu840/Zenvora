"""6-stage deterministic open-box alert correlation pipeline orchestrator."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid5

from ai.correlation.engine import (
    _max_severity,
    _optional_uuid_str,
    correlate_open_box_event,
    evaluate_rule_against_candidate,
    find_k_hop_neighborhood,
)
from ai.correlation.models import (
    AlertEvent,
    CorrelationExplanation,
    NormalizedAlertInput,
    OpenBoxCorrelationPolicy,
    bound_labels,
    default_open_box_policy,
)
from ai.correlation.suppression import (
    StormCircuitBreaker,
    check_storm_circuit_breaker,
    compute_alert_fingerprint,
    enrich_alert_event,
    evaluate_suppression,
    upsert_alert_event,
)

_DRY_RUN_NAMESPACE = UUID("6ba7b810-9dad-11d1-80b4-00c04fd430c8")


def _utc_now(now: datetime | None = None) -> datetime:
    if now is None:
        return datetime.now(UTC)
    if now.tzinfo is None:
        return now.replace(tzinfo=UTC)
    return now


def load_active_policy(cur: Any, tenant_id: UUID | str) -> OpenBoxCorrelationPolicy:
    """Load the active OpenBoxCorrelationPolicy for tenant_id or fall back to default."""
    if cur is None:
        return default_open_box_policy(tenant_id)

    cur.execute(
        """
        SELECT policy_json
        FROM open_box_correlation_policies
        WHERE tenant_id = %s
          AND enabled = true
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1
        """,
        (str(tenant_id),),
    )
    row = cur.fetchone()
    if row is None or row[0] is None:
        return default_open_box_policy(tenant_id)

    raw_policy = row[0]
    if isinstance(raw_policy, str):
        raw_policy = json.loads(raw_policy)
    if isinstance(raw_policy, Mapping):
        return OpenBoxCorrelationPolicy.model_validate(raw_policy)
    return default_open_box_policy(tenant_id)


def _auto_resolve_incident_if_empty(
    cur: Any,
    tenant_str: str,
    incident_id: UUID,
    resolved_event_id: UUID,
    now_ts: datetime,
) -> None:
    if cur is None:
        return
    inc_str = str(incident_id)
    cur.execute(
        """
        SELECT COUNT(*)
        FROM alert_events
        WHERE tenant_id = %s
          AND incident_id = %s
          AND status IN ('firing', 'acknowledged', 'suppressed')
        """,
        (tenant_str, inc_str),
    )
    count_row = cur.fetchone()
    remaining = int(count_row[0]) if count_row and count_row[0] is not None else 0
    if remaining > 0:
        return

    cur.execute(
        """
        UPDATE incidents
        SET status = 'resolved',
            updated_at = GREATEST(updated_at, %s)
        WHERE tenant_id = %s
          AND id = %s
          AND status = 'open'
        RETURNING id
        """,
        (now_ts, tenant_str, inc_str),
    )
    updated_row = cur.fetchone()
    if updated_row is not None and updated_row[0] is not None:
        detail = json.dumps({"resolved_by_alert_event_id": str(resolved_event_id)})
        cur.execute(
            """
            INSERT INTO incident_status_history (
                tenant_id, incident_id, actor_name, event_type,
                from_status, to_status, detail
            )
            VALUES (%s, %s, 'system', 'auto_resolved', 'open', 'resolved', %s::jsonb)
            """,
            (tenant_str, inc_str, detail),
        )


def _group_under_parent_incident(
    cur: Any,
    tenant_str: str,
    event: AlertEvent,
    parent_entity_id: UUID,
    policy: OpenBoxCorrelationPolicy,
    now_ts: datetime,
) -> AlertEvent:
    if cur is None:
        return event
    cur.execute(
        """
        SELECT id
        FROM incidents
        WHERE tenant_id = %s
          AND status = 'open'
          AND root_cause_entity_id = %s
        ORDER BY updated_at DESC
        LIMIT 1
        """,
        (tenant_str, str(parent_entity_id)),
    )
    parent_row = cur.fetchone()
    if parent_row is None or parent_row[0] is None:
        return event

    parent_inc_id = str(parent_row[0])
    path = [p for p in (event.entity_id, parent_entity_id) if p is not None]
    explanation = CorrelationExplanation(
        rule_id="parent-down-suppression",
        rule_version=policy.version,
        matched_tags=[],
        hop_distance=1,
        window_seconds=policy.suppression.flapping.window_seconds,
        reason="parent_down_grouped",
        matched_entity_path=path[:8],
    )
    cur.execute(
        """
        UPDATE incidents
        SET updated_at = GREATEST(updated_at, %s),
            alert_count = COALESCE(alert_count, 1) + 1
        WHERE tenant_id = %s
          AND id = %s
        """,
        (now_ts, tenant_str, parent_inc_id),
    )
    cur.execute(
        """
        INSERT INTO incident_alerts (
            tenant_id, incident_id, rule_id, entity_id, host_id,
            metric_name, value, threshold, severity, hop_distance,
            correlation_reason, fired_at, alert_event_id, correlation_explanation
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
        ON CONFLICT (incident_id, rule_id, host_id, fired_at)
        DO NOTHING
        """,
        (
            tenant_str,
            parent_inc_id,
            _optional_uuid_str(event.rule_id),
            str(event.entity_id) if event.entity_id else None,
            event.host_id or "",
            event.metric_name or "",
            float(event.metric_value or 0.0),
            float(event.threshold or 0.0),
            event.severity,
            explanation.hop_distance,
            explanation.reason,
            event.timestamps.observed_time,
            str(event.alert_event_id),
            explanation.model_dump_json(),
        ),
    )
    return event.model_copy(
        update={
            "incident_id": UUID(parent_inc_id),
            "correlation_explanation": explanation,
        }
    )


def _persist_alert_event_state(
    cur: Any,
    tenant_str: str,
    event: AlertEvent,
    now_ts: datetime,
) -> None:
    if cur is None:
        return
    explanation_json = (
        event.correlation_explanation.model_dump_json()
        if event.correlation_explanation is not None
        else None
    )
    cur.execute(
        """
        UPDATE alert_events
        SET status = %s,
            flapping_state = %s,
            suppression_state = %s::jsonb,
            incident_id = %s,
            correlation_explanation = %s::jsonb,
            updated_at = %s
        WHERE tenant_id = %s
          AND id = %s
        """,
        (
            event.status,
            event.flapping_state,
            event.suppression_state.model_dump_json(),
            str(event.incident_id) if event.incident_id is not None else None,
            explanation_json,
            now_ts,
            tenant_str,
            str(event.alert_event_id),
        ),
    )


def process_alert_event(
    cur: Any,
    tenant_id: UUID | str,
    item: NormalizedAlertInput,
    policy: OpenBoxCorrelationPolicy | None = None,
    breaker: StormCircuitBreaker | None = None,
    auto_resolve_incident: bool = True,
    now: datetime | None = None,
) -> AlertEvent:
    """Execute the 6-stage deterministic open-box alert correlation pipeline."""
    now_ts = _utc_now(now)
    tenant_str = str(tenant_id)
    active_policy = policy or load_active_policy(cur, tenant_id)

    # Stage 1: Storm circuit breaker check
    storm_decision = check_storm_circuit_breaker(
        cur,
        tenant_id,
        item.source_instance_id,
        breaker=breaker,
        now=now_ts,
    )

    # Stage 2: Fingerprint + Entity/CMDB enrichment
    fingerprint = item.fingerprint or compute_alert_fingerprint(
        tenant_id,
        item,
        active_policy.deduplication.fingerprint_fields,
    )
    entity_id, enrichment = enrich_alert_event(cur, tenant_id, item, active_policy.enrichment)

    # Stage 3: Stateful alert_events deduplication upsert
    upsert_result = upsert_alert_event(
        cur,
        tenant_id,
        item,
        fingerprint,
        entity_id,
        enrichment,
        active_policy.deduplication,
        now=now_ts,
    )
    event = upsert_result.alert_event

    if upsert_result.transition == "resolved":
        if auto_resolve_incident and event.incident_id is not None:
            _auto_resolve_incident_if_empty(
                cur,
                tenant_str,
                event.incident_id,
                event.alert_event_id,
                now_ts,
            )
        return event

    if upsert_result.transition == "deduplicated" and (
        event.incident_id is not None or event.status != "firing"
    ):
        return event

    # Stage 4: 4-gate deterministic suppression
    supp_state, flapping_state = evaluate_suppression(
        cur,
        tenant_id,
        event,
        active_policy.suppression,
        now=now_ts,
    )
    if supp_state.suppressed:
        event = event.model_copy(
            update={
                "status": "suppressed",
                "suppression_state": supp_state,
                "flapping_state": flapping_state,
            }
        )
        if supp_state.reason == "parent_down" and supp_state.suppressed_by_entity_id is not None:
            event = _group_under_parent_incident(
                cur,
                tenant_str,
                event,
                supp_state.suppressed_by_entity_id,
                active_policy,
                now_ts,
            )
        _persist_alert_event_state(cur, tenant_str, event, now_ts)
        return event

    event = event.model_copy(
        update={
            "suppression_state": supp_state,
            "flapping_state": flapping_state,
        }
    )

    # Stage 5: Open-box correlation (skipped if storm breaker tripped incident cap)
    if event.status == "firing" and storm_decision.allow_new_incident:
        event, explanation = correlate_open_box_event(cur, tenant_id, event, active_policy)
        if breaker is not None and explanation.reason == "root_alert":
            breaker.record_incident(tenant_id, item.source_instance_id, now=now_ts)

    # Stage 6: Persist final alert_events state
    _persist_alert_event_state(cur, tenant_str, event, now_ts)
    return event


def process_webhook_batch(
    cur: Any,
    tenant_id: UUID | str,
    items: Sequence[NormalizedAlertInput],
    policy: OpenBoxCorrelationPolicy | None = None,
    breaker: StormCircuitBreaker | None = None,
    auto_resolve_incident: bool = True,
    now: datetime | None = None,
) -> list[AlertEvent]:
    """Process a batch of 1..N NormalizedAlertInput items within a single transaction."""
    if not items:
        return []
    active_policy = policy or load_active_policy(cur, tenant_id)
    results: list[AlertEvent] = []
    for item in items:
        results.append(
            process_alert_event(
                cur,
                tenant_id,
                item,
                policy=active_policy,
                breaker=breaker,
                auto_resolve_incident=auto_resolve_incident,
                now=now,
            )
        )
    return results


def evaluate_policy_dry_run(
    cur: Any,
    tenant_id: UUID | str,
    policy: OpenBoxCorrelationPolicy,
    events: list[AlertEvent],
) -> list[dict[str, Any]]:
    """Simulate deterministic open-box rule matching on AlertEvents without DB mutations."""
    if policy.audit.llm_enabled is not False:
        raise ValueError("Dry-run requires policy.audit.llm_enabled == False")
    if policy.audit.require_explanation is not True:
        raise ValueError("Dry-run requires policy.audit.require_explanation == True")

    enabled_rules = sorted(
        (r for r in policy.correlation_rules if r.enabled),
        key=lambda r: (r.priority, r.rule_id),
    )

    simulated_incidents: list[dict[str, Any]] = []
    neighborhood_cache: dict[
        tuple[str, int, float, tuple[str, ...]],
        dict[str, tuple[int, list[str]]],
    ] = {}
    outcomes: list[dict[str, Any]] = []

    for event in events:
        event_time = event.timestamps.observed_time
        matched_inc: dict[str, Any] | None = None
        matched_explanation: CorrelationExplanation | None = None

        for rule in enabled_rules:
            window_start = event_time - timedelta(seconds=rule.window_seconds)
            if (
                cur is not None
                and rule.match_mode in ("topology_only", "tags_and_topology", "tags_or_topology")
                and event.entity_id is not None
            ):
                prov_key = tuple(rule.preferred_provenance_kinds or ())
                cache_key = (
                    str(event.entity_id),
                    rule.max_hops,
                    float(rule.min_edge_confidence),
                    prov_key,
                )
                if cache_key not in neighborhood_cache:
                    neighborhood_cache[cache_key] = find_k_hop_neighborhood(
                        cur,
                        str(event.entity_id),
                        max_hops=rule.max_hops,
                        min_edge_confidence=rule.min_edge_confidence,
                        preferred_provenance_kinds=list(prov_key) if prov_key else None,
                    )
                neighborhood = neighborhood_cache[cache_key]
            elif event.entity_id is not None:
                eid_str = str(event.entity_id)
                neighborhood = {eid_str: (0, [eid_str])}
            else:
                neighborhood = {}

            for inc in reversed(simulated_incidents):
                if inc["updated_at"] < window_start:
                    continue
                if inc["alert_count"] >= rule.max_alerts_per_incident:
                    continue

                matched, hop_dist, raw_path, matched_tags, reason = evaluate_rule_against_candidate(
                    rule=rule,
                    alert_event=event,
                    neighborhood=neighborhood,
                    candidate_root_entity_id=inc["root_cause_entity_id"],
                    candidate_host_id=inc["host_id"],
                    candidate_linked_entity_ids=inc["linked_entity_ids"],
                    candidate_tags=inc["correlation_tags"],
                )
                if not matched:
                    continue

                inc["updated_at"] = max(inc["updated_at"], event_time)
                inc["severity"] = _max_severity(inc["severity"], event.severity)
                inc["alert_count"] += 1
                if event.entity_id is not None:
                    eid_str = str(event.entity_id)
                    if eid_str not in inc["linked_entity_ids"]:
                        inc["linked_entity_ids"].append(eid_str)
                inc["correlation_tags"] = bound_labels(
                    {**inc["correlation_tags"], **event.enrichment.labels},
                    max_keys=16,
                    max_val_bytes=128,
                )
                matched_inc = inc
                matched_explanation = CorrelationExplanation(
                    rule_id=rule.rule_id,
                    rule_version=policy.version,
                    matched_tags=matched_tags[:16],
                    hop_distance=min(max(hop_dist, 0), 6),
                    window_seconds=rule.window_seconds,
                    reason=reason,
                    matched_entity_path=[UUID(p) for p in raw_path[:8]],
                )
                break

            if matched_inc is not None:
                break

        if matched_inc is not None and matched_explanation is not None:
            outcomes.append(
                {
                    "alert_event_id": str(event.alert_event_id),
                    "simulated_incident_id": matched_inc["id"],
                    "created": False,
                    "rule_id": matched_explanation.rule_id,
                    "reason": matched_explanation.reason,
                    "hop_distance": matched_explanation.hop_distance,
                    "matched_tags": matched_explanation.matched_tags,
                    "explanation": matched_explanation.model_dump(mode="json"),
                }
            )
            continue

        root_rule = enabled_rules[0] if enabled_rules else None
        sim_inc_id = str(
            uuid5(
                _DRY_RUN_NAMESPACE,
                f"dryrun:{tenant_id}:{event.alert_event_id}",
            )
        )
        root_explanation = CorrelationExplanation(
            rule_id=root_rule.rule_id if root_rule else "default-root-alert",
            rule_version=policy.version,
            matched_tags=[],
            hop_distance=0,
            window_seconds=root_rule.window_seconds if root_rule else 300,
            reason="root_alert",
            matched_entity_path=[event.entity_id] if event.entity_id else [],
        )
        simulated_incidents.append(
            {
                "id": sim_inc_id,
                "updated_at": event_time,
                "severity": event.severity,
                "alert_count": 1,
                "root_cause_entity_id": str(event.entity_id) if event.entity_id else None,
                "host_id": event.host_id,
                "linked_entity_ids": [str(event.entity_id)] if event.entity_id else [],
                "correlation_tags": bound_labels(
                    event.enrichment.labels,
                    max_keys=16,
                    max_val_bytes=128,
                ),
            }
        )
        outcomes.append(
            {
                "alert_event_id": str(event.alert_event_id),
                "simulated_incident_id": sim_inc_id,
                "created": True,
                "rule_id": root_explanation.rule_id,
                "reason": root_explanation.reason,
                "hop_distance": 0,
                "matched_tags": [],
                "explanation": root_explanation.model_dump(mode="json"),
            }
        )

    return outcomes
