"""5-minute sliding window + 2-hop undirected topology BFS alert correlation engine."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from ai.correlation.models import (
    AlertEvent,
    CorrelationExplanation,
    CorrelationReason,
    CorrelationRule,
    OpenBoxCorrelationPolicy,
    bound_labels,
)

_SEVERITY_RANK: dict[str, int] = {
    "cleared": -1,
    "info": 0,
    "warning": 1,
    "minor": 2,
    "major": 3,
    "critical": 4,
}


@dataclass(frozen=True)
class AlertFiring:
    rule_id: str
    host_id: str
    metric_name: str
    value: float
    threshold: float
    severity: str
    title: str
    summary: str
    fired_at: datetime
    entity_id: str | None = None


@dataclass(frozen=True)
class CorrelationResult:
    incident_id: str
    created: bool
    hop_distance: int
    correlation_reason: str
    entity_id: str | None
    severity: str


def _max_severity(left: str, right: str) -> str:
    return left if _SEVERITY_RANK.get(left, 1) >= _SEVERITY_RANK.get(right, 1) else right


def find_two_hop_neighborhood(cur: Any, entity_id: str) -> dict[str, int]:
    """Return {entity_id: min_hop_distance} for undirected 0..2 hop neighbors."""
    cur.execute(
        """
        WITH RECURSIVE neighbors(entity_id, hop, path) AS (
            SELECT %s::uuid, 0, ARRAY[%s::uuid]
            UNION ALL
            SELECT
                CASE
                    WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                    ELSE r.source_entity_id
                END,
                n.hop + 1,
                n.path || CASE
                    WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                    ELSE r.source_entity_id
                END
            FROM entity_relationships AS r
            INNER JOIN neighbors AS n
                ON r.source_entity_id = n.entity_id OR r.target_entity_id = n.entity_id
            WHERE n.hop < 2
              AND NOT (
                  CASE
                      WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                      ELSE r.source_entity_id
                  END = ANY(n.path)
              )
        )
        SELECT entity_id, MIN(hop) AS hop_distance
        FROM neighbors
        GROUP BY entity_id
        """,
        (entity_id, entity_id),
    )
    rows = cur.fetchall()
    neighborhood: dict[str, int] = {str(entity_id): 0}
    for row in rows:
        if row and len(row) >= 2 and row[0] is not None:
            eid = str(row[0])
            hop = int(row[1])
            if eid not in neighborhood or hop < neighborhood[eid]:
                neighborhood[eid] = hop
    return neighborhood


def _resolve_entity_id(cur: Any, firing: AlertFiring) -> str | None:
    if firing.entity_id is not None:
        return str(firing.entity_id)
    cur.execute(
        """
        SELECT id
        FROM entities
        WHERE external_id = %s OR name = %s
        ORDER BY CASE WHEN entity_type = 'host' THEN 0 ELSE 1 END, last_seen_at DESC
        LIMIT 1
        """,
        (firing.host_id, firing.host_id),
    )
    row = cur.fetchone()
    if row is None or row[0] is None:
        return None
    return str(row[0])


def _insert_evidence(
    cur: Any,
    tenant_id: str,
    incident_id: str,
    firing: AlertFiring,
    entity_id: str | None,
    hop_distance: int,
    correlation_reason: str,
) -> None:
    cur.execute(
        """
        INSERT INTO incident_alerts (
            tenant_id, incident_id, rule_id, entity_id, host_id,
            metric_name, value, threshold, severity, hop_distance,
            correlation_reason, fired_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (incident_id, rule_id, host_id, fired_at)
        DO NOTHING
        """,
        (
            tenant_id,
            incident_id,
            firing.rule_id,
            entity_id,
            firing.host_id,
            firing.metric_name,
            firing.value,
            firing.threshold,
            firing.severity,
            hop_distance,
            correlation_reason,
            firing.fired_at,
        ),
    )


def correlate_alert_firing(
    cur: Any,
    tenant_id: str,
    firing: AlertFiring,
    window_seconds: int = 300,
) -> CorrelationResult:
    """Correlate a raw alert firing into an open incident within 5m + 2-hop topology."""
    entity_id = _resolve_entity_id(cur, firing)
    neighborhood = find_two_hop_neighborhood(cur, entity_id) if entity_id is not None else {}
    window_start = firing.fired_at - timedelta(seconds=window_seconds)

    if neighborhood:
        neighbor_ids = list(neighborhood.keys())
        cur.execute(
            """
            SELECT i.id, i.severity, i.root_cause_entity_id, i.host_id
            FROM incidents AS i
            WHERE i.status = 'open'
              AND i.updated_at >= %s
              AND (
                  i.root_cause_entity_id = ANY(%s::uuid[])
                  OR i.host_id = %s
                  OR EXISTS (
                      SELECT 1
                      FROM incident_alerts AS ia
                      WHERE ia.incident_id = i.id
                        AND ia.entity_id = ANY(%s::uuid[])
                  )
              )
            ORDER BY i.updated_at DESC
            LIMIT 1
            """,
            (window_start, neighbor_ids, firing.host_id, neighbor_ids),
        )
    else:
        cur.execute(
            """
            SELECT i.id, i.severity, i.root_cause_entity_id, i.host_id
            FROM incidents AS i
            WHERE i.status = 'open'
              AND i.updated_at >= %s
              AND i.host_id = %s
            ORDER BY i.updated_at DESC
            LIMIT 1
            """,
            (window_start, firing.host_id),
        )

    existing = cur.fetchone()
    if existing is not None:
        incident_id = str(existing[0])
        existing_sev = str(existing[1])
        root_cause_id = str(existing[2]) if existing[2] is not None else None
        existing_host = str(existing[3]) if existing[3] is not None else None

        if root_cause_id is not None and root_cause_id in neighborhood:
            hop_distance = neighborhood[root_cause_id]
        elif existing_host == firing.host_id:
            hop_distance = 0
        else:
            hop_distance = 1

        reason = "same_host_window" if hop_distance == 0 else "time_window_2hop"
        new_sev = _max_severity(existing_sev, firing.severity)

        cur.execute(
            """
            UPDATE incidents
            SET updated_at = GREATEST(updated_at, %s),
                severity = %s
            WHERE id = %s
            """,
            (firing.fired_at, new_sev, incident_id),
        )
        _insert_evidence(
            cur,
            tenant_id=tenant_id,
            incident_id=incident_id,
            firing=firing,
            entity_id=entity_id,
            hop_distance=hop_distance,
            correlation_reason=reason,
        )
        return CorrelationResult(
            incident_id=incident_id,
            created=False,
            hop_distance=hop_distance,
            correlation_reason=reason,
            entity_id=entity_id,
            severity=new_sev,
        )

    bucket = int(firing.fired_at.timestamp()) // max(window_seconds, 1)
    root_key = entity_id or firing.host_id
    dedup_key = f"corr:{root_key}:{bucket}"

    cur.execute(
        """
        INSERT INTO incidents (
            tenant_id, title, status, severity, root_cause_entity_id,
            host_id, summary, rule_id, dedup_key, updated_at
        )
        VALUES (%s, %s, 'open', %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (tenant_id, dedup_key) WHERE status = 'open'
        DO NOTHING
        RETURNING id
        """,
        (
            tenant_id,
            firing.title,
            firing.severity,
            entity_id,
            firing.host_id,
            firing.summary,
            firing.rule_id,
            dedup_key,
            firing.fired_at,
        ),
    )
    inserted = cur.fetchone()
    if inserted is None:
        cur.execute(
            """
            SELECT id, severity
            FROM incidents
            WHERE tenant_id = %s AND dedup_key = %s AND status = 'open'
            LIMIT 1
            """,
            (tenant_id, dedup_key),
        )
        conflict_row = cur.fetchone()
        if conflict_row is None:
            return CorrelationResult(
                incident_id="",
                created=False,
                hop_distance=0,
                correlation_reason="dedup_conflict",
                entity_id=entity_id,
                severity=firing.severity,
            )
        incident_id = str(conflict_row[0])
        new_sev = _max_severity(str(conflict_row[1]), firing.severity)
        _insert_evidence(
            cur,
            tenant_id=tenant_id,
            incident_id=incident_id,
            firing=firing,
            entity_id=entity_id,
            hop_distance=0,
            correlation_reason="same_host_window",
        )
        return CorrelationResult(
            incident_id=incident_id,
            created=False,
            hop_distance=0,
            correlation_reason="same_host_window",
            entity_id=entity_id,
            severity=new_sev,
        )

    incident_id = str(inserted[0])
    _insert_evidence(
        cur,
        tenant_id=tenant_id,
        incident_id=incident_id,
        firing=firing,
        entity_id=entity_id,
        hop_distance=0,
        correlation_reason="root_alert",
    )
    return CorrelationResult(
        incident_id=incident_id,
        created=True,
        hop_distance=0,
        correlation_reason="root_alert",
        entity_id=entity_id,
        severity=firing.severity,
    )


def _optional_uuid_str(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return str(UUID(str(value)))
    except ValueError:
        return None


def find_k_hop_neighborhood(
    cur: Any,
    entity_id: str,
    max_hops: int = 2,
    min_edge_confidence: float = 0.0,
    preferred_provenance_kinds: list[str] | None = None,
) -> dict[str, tuple[int, list[str]]]:
    """Return {entity_id: (hop_distance, entity_path)} for undirected 0..4 hop neighbors."""
    clamped_hops = max(0, min(int(max_hops), 4))
    min_conf = max(0.0, min(float(min_edge_confidence), 1.0))
    prov_kinds = [str(p) for p in preferred_provenance_kinds] if preferred_provenance_kinds else []

    if prov_kinds:
        sql = """
        WITH RECURSIVE k_neighbors(entity_id, hop, path) AS (
            SELECT %s::uuid, 0, ARRAY[%s::uuid]
            UNION ALL
            SELECT
                CASE
                    WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                    ELSE r.source_entity_id
                END,
                n.hop + 1,
                n.path || CASE
                    WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                    ELSE r.source_entity_id
                END
            FROM entity_relationships AS r
            INNER JOIN k_neighbors AS n
                ON r.source_entity_id = n.entity_id OR r.target_entity_id = n.entity_id
            WHERE n.hop < %s
              AND r.confidence >= %s
              AND r.source = ANY(%s)
              AND NOT (
                  CASE
                      WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                      ELSE r.source_entity_id
                  END = ANY(n.path)
              )
        )
        SELECT entity_id, hop, path
        FROM k_neighbors
        ORDER BY hop ASC
        """
        params: tuple[Any, ...] = (entity_id, entity_id, clamped_hops, min_conf, prov_kinds)
    else:
        sql = """
        WITH RECURSIVE k_neighbors(entity_id, hop, path) AS (
            SELECT %s::uuid, 0, ARRAY[%s::uuid]
            UNION ALL
            SELECT
                CASE
                    WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                    ELSE r.source_entity_id
                END,
                n.hop + 1,
                n.path || CASE
                    WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                    ELSE r.source_entity_id
                END
            FROM entity_relationships AS r
            INNER JOIN k_neighbors AS n
                ON r.source_entity_id = n.entity_id OR r.target_entity_id = n.entity_id
            WHERE n.hop < %s
              AND r.confidence >= %s
              AND NOT (
                  CASE
                      WHEN r.source_entity_id = n.entity_id THEN r.target_entity_id
                      ELSE r.source_entity_id
                  END = ANY(n.path)
              )
        )
        SELECT entity_id, hop, path
        FROM k_neighbors
        ORDER BY hop ASC
        """
        params = (entity_id, entity_id, clamped_hops, min_conf)

    cur.execute(sql, params)
    rows = cur.fetchall() or []
    start_str = str(entity_id)
    neighborhood: dict[str, tuple[int, list[str]]] = {start_str: (0, [start_str])}
    for row in rows:
        if not row or len(row) < 2 or row[0] is None:
            continue
        eid = str(row[0])
        hop = int(row[1])
        if len(row) >= 3 and row[2] is not None:
            path = [str(p) for p in row[2]]
        else:
            path = [start_str] if eid == start_str else [start_str, eid]
        if eid not in neighborhood or hop < neighborhood[eid][0]:
            neighborhood[eid] = (hop, path)
    return neighborhood


def evaluate_rule_against_candidate(
    rule: CorrelationRule,
    alert_event: AlertEvent,
    neighborhood: dict[str, tuple[int, list[str]]],
    candidate_root_entity_id: str | None,
    candidate_host_id: str | None,
    candidate_linked_entity_ids: list[str],
    candidate_tags: Mapping[str, Any],
) -> tuple[bool, int, list[str], list[str], CorrelationReason]:
    """Deterministically evaluate a single CorrelationRule against an open incident candidate."""
    topo_matched = False
    hop_distance = 0
    matched_path: list[str] = []

    if rule.match_mode in ("topology_only", "tags_and_topology", "tags_or_topology"):
        if candidate_root_entity_id is not None and candidate_root_entity_id in neighborhood:
            topo_matched = True
            hop_distance, matched_path = neighborhood[candidate_root_entity_id]
        else:
            best_linked: tuple[int, list[str]] | None = None
            for linked_id in candidate_linked_entity_ids:
                if linked_id in neighborhood:
                    cand = neighborhood[linked_id]
                    if best_linked is None or cand[0] < best_linked[0]:
                        best_linked = cand
            if best_linked is not None:
                topo_matched = True
                hop_distance, matched_path = best_linked
            elif alert_event.host_id and candidate_host_id == alert_event.host_id:
                topo_matched = True
                hop_distance = 0
                matched_path = [str(alert_event.entity_id)] if alert_event.entity_id else []

    tag_matched = False
    matched_tags: list[str] = []
    if rule.match_mode in ("tags_only", "tags_and_topology", "tags_or_topology"):
        alert_labels = alert_event.enrichment.labels
        if rule.equality_tags and all(
            tag in alert_labels
            and alert_labels[tag] != ""
            and str(candidate_tags.get(tag, "")) == alert_labels[tag]
            for tag in rule.equality_tags
        ):
            tag_matched = True
            matched_tags = [f"{tag}={alert_labels[tag]}"[:128] for tag in rule.equality_tags]

    if rule.match_mode == "topology_only":
        matched = topo_matched
    elif rule.match_mode == "tags_only":
        matched = tag_matched
    elif rule.match_mode == "tags_and_topology":
        matched = topo_matched and tag_matched
    else:  # tags_or_topology
        matched = topo_matched or tag_matched

    if not matched:
        return False, 0, [], [], "root_alert"

    if topo_matched and tag_matched:
        reason: CorrelationReason = "tag_and_topology_window"
    elif tag_matched:
        reason = "tag_equality_window"
    elif hop_distance == 0:
        reason = "same_host_window"
    else:
        reason = "time_window_k_hop"

    return True, hop_distance, matched_path, matched_tags, reason


def _insert_open_box_evidence(
    cur: Any,
    tenant_str: str,
    incident_id: str,
    alert_event: AlertEvent,
    explanation: CorrelationExplanation,
) -> None:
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
            incident_id,
            _optional_uuid_str(alert_event.rule_id),
            str(alert_event.entity_id) if alert_event.entity_id else None,
            alert_event.host_id or "",
            alert_event.metric_name or "",
            float(alert_event.metric_value or 0.0),
            float(alert_event.threshold or 0.0),
            alert_event.severity,
            explanation.hop_distance,
            explanation.reason,
            alert_event.timestamps.observed_time,
            str(alert_event.alert_event_id),
            explanation.model_dump_json(),
        ),
    )


def correlate_open_box_event(
    cur: Any,
    tenant_id: UUID | str,
    alert_event: AlertEvent,
    policy: OpenBoxCorrelationPolicy,
) -> tuple[AlertEvent, CorrelationExplanation]:
    """Deterministically correlate a firing AlertEvent using policy rules and return explanation."""
    if policy.audit.llm_enabled is not False:
        raise ValueError("Open-box correlation requires policy.audit.llm_enabled == False")
    if policy.audit.require_explanation is not True:
        raise ValueError("Open-box correlation requires policy.audit.require_explanation == True")

    tenant_str = str(tenant_id)
    event_time = alert_event.timestamps.observed_time
    enabled_rules = sorted(
        (r for r in policy.correlation_rules if r.enabled),
        key=lambda r: (r.priority, r.rule_id),
    )

    neighborhood_cache: dict[
        tuple[int, float, tuple[str, ...]],
        dict[str, tuple[int, list[str]]],
    ] = {}

    for rule in enabled_rules:
        window_start = event_time - timedelta(seconds=rule.window_seconds)
        if (
            rule.match_mode in ("topology_only", "tags_and_topology", "tags_or_topology")
            and alert_event.entity_id is not None
        ):
            prov_key = tuple(rule.preferred_provenance_kinds or ())
            cache_key = (rule.max_hops, float(rule.min_edge_confidence), prov_key)
            if cache_key not in neighborhood_cache:
                neighborhood_cache[cache_key] = find_k_hop_neighborhood(
                    cur,
                    str(alert_event.entity_id),
                    max_hops=rule.max_hops,
                    min_edge_confidence=rule.min_edge_confidence,
                    preferred_provenance_kinds=list(prov_key) if prov_key else None,
                )
            neighborhood = neighborhood_cache[cache_key]
        else:
            neighborhood = {}

        cur.execute(
            """
            SELECT
                i.id,
                i.severity,
                i.root_cause_entity_id,
                i.host_id,
                COALESCE(i.alert_count, 1),
                COALESCE(i.correlation_tags, '{}'::jsonb),
                ARRAY(
                    SELECT ia.entity_id
                    FROM incident_alerts AS ia
                    WHERE ia.incident_id = i.id
                      AND ia.entity_id IS NOT NULL
                )
            FROM incidents AS i
            WHERE i.tenant_id = %s
              AND i.status = 'open'
              AND i.updated_at >= %s
              AND COALESCE(i.alert_count, 1) < %s
            ORDER BY i.updated_at DESC
            LIMIT 50
            """,
            (tenant_str, window_start, rule.max_alerts_per_incident),
        )
        candidates = cur.fetchall() or []
        for row in candidates:
            inc_id = str(row[0])
            existing_sev = str(row[1])
            root_cause_id = str(row[2]) if row[2] is not None else None
            inc_host_id = str(row[3]) if row[3] is not None else None
            inc_tags = row[5] if isinstance(row[5], Mapping) else {}
            linked_ids = [str(eid) for eid in (row[6] or []) if eid is not None]

            matched, hop_dist, raw_path, matched_tags, reason = evaluate_rule_against_candidate(
                rule=rule,
                alert_event=alert_event,
                neighborhood=neighborhood,
                candidate_root_entity_id=root_cause_id,
                candidate_host_id=inc_host_id,
                candidate_linked_entity_ids=linked_ids,
                candidate_tags=inc_tags,
            )
            if not matched:
                continue

            new_sev = _max_severity(existing_sev, alert_event.severity)
            merged_tags = bound_labels(
                {**dict(inc_tags), **alert_event.enrichment.labels},
                max_keys=16,
                max_val_bytes=128,
            )
            cur.execute(
                """
                UPDATE incidents
                SET updated_at = GREATEST(updated_at, %s),
                    severity = %s,
                    alert_count = COALESCE(alert_count, 1) + 1,
                    correlation_tags = %s::jsonb
                WHERE tenant_id = %s
                  AND id = %s
                """,
                (event_time, new_sev, json.dumps(merged_tags), tenant_str, inc_id),
            )

            path_uuids = [UUID(p) for p in raw_path[:8]]
            explanation = CorrelationExplanation(
                rule_id=rule.rule_id,
                rule_version=policy.version,
                matched_tags=matched_tags[:16],
                hop_distance=min(max(hop_dist, 0), 6),
                window_seconds=rule.window_seconds,
                reason=reason,
                matched_entity_path=path_uuids,
            )
            _insert_open_box_evidence(cur, tenant_str, inc_id, alert_event, explanation)
            updated_event = alert_event.model_copy(
                update={
                    "incident_id": UUID(inc_id),
                    "correlation_explanation": explanation,
                }
            )
            return updated_event, explanation

    # No existing open incident matched: create a new root incident.
    root_rule = enabled_rules[0] if enabled_rules else None
    rule_id_str = root_rule.rule_id if root_rule else "default-root-alert"
    window_sec = root_rule.window_seconds if root_rule else 300
    initial_tags = bound_labels(alert_event.enrichment.labels, max_keys=16, max_val_bytes=128)
    dedup_key = f"obc:{alert_event.alert_event_id}"

    cur.execute(
        """
        INSERT INTO incidents (
            tenant_id, title, status, severity, root_cause_entity_id,
            host_id, summary, rule_id, dedup_key, alert_count,
            correlation_tags, updated_at
        )
        VALUES (%s, %s, 'open', %s, %s, %s, %s, %s, %s, 1, %s::jsonb, %s)
        ON CONFLICT (tenant_id, dedup_key) WHERE status = 'open'
        DO NOTHING
        RETURNING id
        """,
        (
            tenant_str,
            alert_event.title,
            alert_event.severity,
            str(alert_event.entity_id) if alert_event.entity_id else None,
            alert_event.host_id,
            alert_event.summary,
            _optional_uuid_str(alert_event.rule_id),
            dedup_key,
            json.dumps(initial_tags),
            event_time,
        ),
    )
    inserted = cur.fetchone()
    if inserted is not None and inserted[0] is not None:
        inc_id = str(inserted[0])
    else:
        cur.execute(
            """
            SELECT id
            FROM incidents
            WHERE tenant_id = %s AND dedup_key = %s AND status = 'open'
            LIMIT 1
            """,
            (tenant_str, dedup_key),
        )
        conflict_row = cur.fetchone()
        if conflict_row is None or conflict_row[0] is None:
            raise RuntimeError(
                f"Failed to create or locate incident for alert {alert_event.alert_event_id}"
            )
        inc_id = str(conflict_row[0])

    explanation = CorrelationExplanation(
        rule_id=rule_id_str,
        rule_version=policy.version,
        matched_tags=[],
        hop_distance=0,
        window_seconds=window_sec,
        reason="root_alert",
        matched_entity_path=[alert_event.entity_id] if alert_event.entity_id else [],
    )
    _insert_open_box_evidence(cur, tenant_str, inc_id, alert_event, explanation)
    updated_event = alert_event.model_copy(
        update={
            "incident_id": UUID(inc_id),
            "correlation_explanation": explanation,
        }
    )
    return updated_event, explanation
