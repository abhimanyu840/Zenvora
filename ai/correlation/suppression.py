"""Deterministic alert deduplication, enrichment, 4-gate storm suppression, and circuit breaker."""

from __future__ import annotations

import hashlib
import json
from collections import OrderedDict, deque
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from threading import Lock
from typing import Any, Literal
from uuid import UUID, uuid4

from ai.correlation.models import (
    AlertEnrichment,
    AlertEvent,
    AlertSeverity,
    AlertStatus,
    AlertTimestamps,
    DeduplicationPolicy,
    EnrichmentPolicy,
    FlappingState,
    NormalizedAlertInput,
    SuppressionPolicy,
    SuppressionState,
    bound_labels,
)

_SEVERITY_RANK: dict[str, int] = {
    "cleared": 0,
    "info": 1,
    "warning": 2,
    "minor": 3,
    "major": 4,
    "critical": 5,
}

UpsertTransition = Literal["created", "deduplicated", "resolved", "reopened"]


@dataclass(frozen=True)
class UpsertAlertResult:
    """Outcome of stateful alert_events deduplication upsert."""

    alert_event: AlertEvent
    transition: UpsertTransition


@dataclass(frozen=True)
class StormBreakerDecision:
    """Rate-limiter decision for a tenant + source_instance_id stream."""

    tripped: bool
    mode: Literal["normal", "storm_dampening"]
    allow_dedup_updates: bool
    allow_new_incident: bool
    emit_meta_alert: bool
    events_in_window: int
    incidents_in_window: int


def _utc_now(now: datetime | None = None) -> datetime:
    if now is None:
        return datetime.now(UTC)
    if now.tzinfo is None:
        return now.replace(tzinfo=UTC)
    return now


def _truncate_str(value: Any, max_len: int) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    return text[:max_len]


def compute_alert_fingerprint(
    tenant_id: UUID | str,
    item: NormalizedAlertInput,
    fields: list[str],
) -> str:
    """Compute deterministic SHA-256 hex digest scoped by tenant_id and ordered fields."""
    ordered_pairs: list[list[str]] = []
    for field in fields:
        if field == "entity_id":
            raw_val = getattr(item, "entity_id", None) or item.entity_hint
        else:
            raw_val = getattr(item, field, None)
        ordered_pairs.append([field, "" if raw_val is None else str(raw_val)])

    canonical = json.dumps(
        {"tenant_id": str(tenant_id), "fields": ordered_pairs},
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _extract_scalar_tags(
    source: Mapping[str, Any] | None,
    allowed_keys: list[str] | None = None,
) -> dict[str, Any]:
    if not isinstance(source, Mapping):
        return {}
    result: dict[str, Any] = {}
    nested_labels = source.get("labels")
    merged_source: dict[str, Any] = {}
    if isinstance(nested_labels, Mapping):
        merged_source.update(nested_labels)
    for k, v in source.items():
        if k == "labels" and isinstance(v, Mapping):
            continue
        merged_source[k] = v

    key_filter = set(allowed_keys) if allowed_keys else None
    for k, v in merged_source.items():
        key_str = str(k).strip()
        if not key_str or v is None:
            continue
        if key_filter is not None and key_str not in key_filter:
            continue
        if isinstance(v, (str, int, float, bool)):
            result[key_str] = v
    return result


def enrich_alert_event(
    cur: Any,
    tenant_id: UUID | str,
    item: NormalizedAlertInput,
    policy: EnrichmentPolicy,
) -> tuple[str | None, AlertEnrichment]:
    """Resolve entity_id and merge bounded labels from entity attributes and host_metadata."""
    tenant_str = str(tenant_id)
    entity_id: str | None = None
    entity_attrs: Mapping[str, Any] = {}
    source_ids: list[UUID] = []

    candidates = [
        val.strip()
        for val in (item.entity_hint, item.host_id, item.ip_hint)
        if isinstance(val, str) and val.strip()
    ]
    unique_candidates = list(dict.fromkeys(candidates))

    if cur is not None and unique_candidates:
        cur.execute(
            """
            SELECT id, attributes
            FROM entities
            WHERE tenant_id = %s
              AND (
                  external_id = ANY(%s)
                  OR name = ANY(%s)
                  OR attributes->>'host_id' = ANY(%s)
                  OR attributes->>'ip_address' = ANY(%s)
              )
            ORDER BY CASE WHEN entity_type = 'host' THEN 0 ELSE 1 END, last_seen_at DESC
            LIMIT 1
            """,
            (
                tenant_str,
                unique_candidates,
                unique_candidates,
                unique_candidates,
                unique_candidates,
            ),
        )
        row = cur.fetchone()
        if row is not None and row[0] is not None:
            entity_id = str(row[0])
            source_ids.append(UUID(entity_id))
            if isinstance(row[1], Mapping):
                entity_attrs = row[1]

    raw_labels: dict[str, Any] = dict(item.labels)
    owner_team: str | None = None
    business_service: str | None = None
    site_id: str | None = None
    environment: str | None = None

    if policy.enabled:
        if policy.attach_entity_labels and entity_attrs:
            entity_tags = _extract_scalar_tags(
                entity_attrs,
                policy.copied_tag_keys or None,
            )
            for k, v in entity_tags.items():
                raw_labels.setdefault(k, v)
            owner_team = _truncate_str(entity_attrs.get("owner_team"), 128)
            business_service = _truncate_str(entity_attrs.get("business_service"), 160)
            site_id = _truncate_str(entity_attrs.get("site_id"), 128)
            environment = _truncate_str(entity_attrs.get("environment"), 64)

        host_lookup = item.host_id or item.entity_hint
        if policy.attach_optional_cmdb_tags and cur is not None and host_lookup:
            cur.execute(
                """
                SELECT id, tags, group_name, owner
                FROM host_metadata
                WHERE tenant_id = %s
                  AND decommissioned_at IS NULL
                  AND (host_id = %s OR hostname = %s)
                LIMIT 1
                """,
                (tenant_str, host_lookup, host_lookup),
            )
            meta_row = cur.fetchone()
            if meta_row is not None and meta_row[0] is not None:
                if len(source_ids) < 16:
                    source_ids.append(UUID(str(meta_row[0])))
                meta_tags = meta_row[1] if isinstance(meta_row[1], Mapping) else {}
                group_name = _truncate_str(meta_row[2], 128)
                owner = _truncate_str(meta_row[3], 128)

                extracted = _extract_scalar_tags(
                    meta_tags,
                    policy.copied_tag_keys or None,
                )
                for k, v in extracted.items():
                    raw_labels.setdefault(k, v)
                if group_name:
                    raw_labels.setdefault("group_name", group_name)
                if owner:
                    raw_labels.setdefault("owner", owner)
                    if owner_team is None:
                        owner_team = owner

                if business_service is None:
                    business_service = _truncate_str(meta_tags.get("business_service"), 160)
                if site_id is None:
                    site_id = _truncate_str(meta_tags.get("site_id"), 128)
                if environment is None:
                    environment = _truncate_str(meta_tags.get("environment"), 64)

    max_keys = min(max(policy.max_labels, 0), 16)
    bounded = bound_labels(raw_labels, max_keys=max_keys, max_val_bytes=128)
    enrichment = AlertEnrichment(
        labels=bounded,
        owner_team=owner_team,
        business_service=business_service,
        site_id=site_id,
        environment=environment,
        enrichment_source_ids=source_ids[:16],
    )
    return entity_id, enrichment


def _build_alert_event(
    *,
    alert_event_id: UUID,
    tenant_id: UUID,
    item: NormalizedAlertInput,
    fingerprint: str,
    entity_id: str | None,
    enrichment: AlertEnrichment,
    status: AlertStatus,
    severity: AlertSeverity,
    dedup_count: int,
    flapping_state: FlappingState,
    suppression_state: SuppressionState,
    incident_id: UUID | None = None,
    timestamps: AlertTimestamps | None = None,
) -> AlertEvent:
    return AlertEvent(
        schema_version="1.0.0",
        tenant_id=tenant_id,
        source_instance_id=item.source_instance_id,
        alert_event_id=alert_event_id,
        fingerprint=fingerprint,
        external_alert_id=item.external_alert_id,
        source_type=item.source_type,
        entity_id=UUID(entity_id) if entity_id is not None else None,
        host_id=item.host_id,
        rule_id=item.rule_id,
        metric_name=item.metric_name,
        metric_value=item.metric_value,
        threshold=item.threshold,
        status=status,
        severity=severity,
        original_severity=item.original_severity,
        title=item.title,
        summary=item.summary,
        dedup_count=dedup_count,
        flapping_state=flapping_state,
        suppression_state=suppression_state,
        enrichment=enrichment,
        incident_id=incident_id,
        correlation_explanation=None,
        timestamps=timestamps or item.timestamps,
        original_payload_json=item.original_payload_json,
    )


def upsert_alert_event(
    cur: Any,
    tenant_id: UUID | str,
    item: NormalizedAlertInput,
    fingerprint: str,
    entity_id: str | None,
    enrichment: AlertEnrichment,
    policy: DeduplicationPolicy,
    now: datetime | None = None,
) -> UpsertAlertResult:
    """Persist or deduplicate stateful AlertEvent with active/resolved/reopen transitions."""
    now_ts = _utc_now(now)
    tenant_uuid = tenant_id if isinstance(tenant_id, UUID) else UUID(str(tenant_id))
    tenant_str = str(tenant_uuid)
    source_str = str(item.source_instance_id)

    cur.execute(
        """
        SELECT id, dedup_count, flapping_state, suppression_state, incident_id,
               status, observed_time, source_event_time
        FROM alert_events
        WHERE tenant_id = %s
          AND source_instance_id = %s
          AND fingerprint = %s
          AND status IN ('firing', 'acknowledged', 'suppressed')
        ORDER BY created_at DESC
        LIMIT 1
        """,
        (tenant_str, source_str, fingerprint),
    )
    active_row = cur.fetchone()

    if item.status == "resolved":
        if active_row is not None:
            existing_id = UUID(str(active_row[0]))
            existing_dedup = int(active_row[1])
            existing_flapping: FlappingState = active_row[2] or "stable"
            raw_supp = active_row[3] if isinstance(active_row[3], Mapping) else {}
            existing_supp = SuppressionState.model_validate(raw_supp)
            existing_incident = UUID(str(active_row[4])) if active_row[4] is not None else None
            observed_time = active_row[6] or item.timestamps.observed_time
            source_event_time = active_row[7] or item.timestamps.source_event_time

            cur.execute(
                """
                UPDATE alert_events
                SET status = 'resolved',
                    severity = %s,
                    original_severity = %s,
                    collected_time = %s,
                    ingested_time = %s,
                    updated_at = %s
                WHERE tenant_id = %s
                  AND id = %s
                """,
                (
                    item.severity,
                    item.original_severity,
                    item.timestamps.collected_time,
                    item.timestamps.ingested_time,
                    now_ts,
                    tenant_str,
                    str(existing_id),
                ),
            )
            event = _build_alert_event(
                alert_event_id=existing_id,
                tenant_id=tenant_uuid,
                item=item,
                fingerprint=fingerprint,
                entity_id=entity_id,
                enrichment=enrichment,
                status="resolved",
                severity=item.severity,
                dedup_count=existing_dedup,
                flapping_state=existing_flapping,
                suppression_state=existing_supp,
                incident_id=existing_incident,
                timestamps=AlertTimestamps(
                    source_event_time=source_event_time,
                    observed_time=observed_time,
                    collected_time=item.timestamps.collected_time,
                    ingested_time=item.timestamps.ingested_time,
                ),
            )
            return UpsertAlertResult(alert_event=event, transition="resolved")

        new_id = uuid4()
        supp_state = SuppressionState(suppressed=False)
        cur.execute(
            """
            INSERT INTO alert_events (
                id, tenant_id, source_instance_id, schema_version, fingerprint,
                external_alert_id, source_type, entity_id, host_id, rule_id,
                metric_name, metric_value, threshold, status, severity,
                original_severity, title, summary, dedup_count, flapping_state,
                suppression_state, enrichment, source_event_time, observed_time,
                collected_time, ingested_time, original_payload_json,
                created_at, updated_at
            )
            VALUES (
                %s, %s, %s, '1.0.0', %s,
                %s, %s, %s, %s, %s,
                %s, %s, %s, 'resolved', %s,
                %s, %s, %s, 1, 'stable',
                %s::jsonb, %s::jsonb, %s, %s,
                %s, %s, %s,
                %s, %s
            )
            """,
            (
                str(new_id),
                tenant_str,
                source_str,
                fingerprint,
                item.external_alert_id,
                item.source_type,
                entity_id,
                item.host_id,
                item.rule_id,
                item.metric_name,
                item.metric_value,
                item.threshold,
                item.severity,
                item.original_severity,
                item.title,
                item.summary,
                supp_state.model_dump_json(),
                enrichment.model_dump_json(),
                item.timestamps.source_event_time,
                item.timestamps.observed_time,
                item.timestamps.collected_time,
                item.timestamps.ingested_time,
                item.original_payload_json,
                now_ts,
                now_ts,
            ),
        )
        event = _build_alert_event(
            alert_event_id=new_id,
            tenant_id=tenant_uuid,
            item=item,
            fingerprint=fingerprint,
            entity_id=entity_id,
            enrichment=enrichment,
            status="resolved",
            severity=item.severity,
            dedup_count=1,
            flapping_state="stable",
            suppression_state=supp_state,
        )
        return UpsertAlertResult(alert_event=event, transition="resolved")

    if active_row is not None:
        existing_id = UUID(str(active_row[0]))
        new_dedup_count = int(active_row[1]) + 1
        existing_flapping = active_row[2] or "stable"
        raw_supp = active_row[3] if isinstance(active_row[3], Mapping) else {}
        existing_supp = SuppressionState.model_validate(raw_supp)
        existing_incident = UUID(str(active_row[4])) if active_row[4] is not None else None
        existing_status: AlertStatus = active_row[5] or item.status
        observed_time = active_row[6] or item.timestamps.observed_time
        source_event_time = active_row[7] or item.timestamps.source_event_time

        cur.execute(
            """
            UPDATE alert_events
            SET dedup_count = %s,
                severity = %s,
                original_severity = %s,
                title = %s,
                summary = %s,
                metric_value = %s,
                threshold = %s,
                enrichment = %s::jsonb,
                collected_time = %s,
                ingested_time = %s,
                updated_at = %s
            WHERE tenant_id = %s
              AND id = %s
            """,
            (
                new_dedup_count,
                item.severity,
                item.original_severity,
                item.title,
                item.summary,
                item.metric_value,
                item.threshold,
                enrichment.model_dump_json(),
                item.timestamps.collected_time,
                item.timestamps.ingested_time,
                now_ts,
                tenant_str,
                str(existing_id),
            ),
        )
        event = _build_alert_event(
            alert_event_id=existing_id,
            tenant_id=tenant_uuid,
            item=item,
            fingerprint=fingerprint,
            entity_id=entity_id,
            enrichment=enrichment,
            status=existing_status,
            severity=item.severity,
            dedup_count=new_dedup_count,
            flapping_state=existing_flapping,
            suppression_state=existing_supp,
            incident_id=existing_incident,
            timestamps=AlertTimestamps(
                source_event_time=source_event_time,
                observed_time=observed_time,
                collected_time=item.timestamps.collected_time,
                ingested_time=item.timestamps.ingested_time,
            ),
        )
        return UpsertAlertResult(alert_event=event, transition="deduplicated")

    # Check for prior resolved/auto_closed row within reopen_window_seconds
    transition: UpsertTransition = "created"
    if policy.reopen_window_seconds > 0:
        cur.execute(
            """
            SELECT updated_at
            FROM alert_events
            WHERE tenant_id = %s
              AND source_instance_id = %s
              AND fingerprint = %s
              AND status IN ('resolved', 'auto_closed')
            ORDER BY updated_at DESC
            LIMIT 1
            """,
            (tenant_str, source_str, fingerprint),
        )
        prior_row = cur.fetchone()
        if prior_row is not None and prior_row[0] is not None:
            prior_ts = _utc_now(prior_row[0])
            if (now_ts - prior_ts).total_seconds() <= policy.reopen_window_seconds:
                transition = "reopened"

    new_id = uuid4()
    supp_state = SuppressionState(suppressed=False)
    cur.execute(
        """
        INSERT INTO alert_events (
            id, tenant_id, source_instance_id, schema_version, fingerprint,
            external_alert_id, source_type, entity_id, host_id, rule_id,
            metric_name, metric_value, threshold, status, severity,
            original_severity, title, summary, dedup_count, flapping_state,
            suppression_state, enrichment, source_event_time, observed_time,
            collected_time, ingested_time, original_payload_json,
            created_at, updated_at
        )
        VALUES (
            %s, %s, %s, '1.0.0', %s,
            %s, %s, %s, %s, %s,
            %s, %s, %s, %s, %s,
            %s, %s, %s, 1, 'stable',
            %s::jsonb, %s::jsonb, %s, %s,
            %s, %s, %s,
            %s, %s
        )
        """,
        (
            str(new_id),
            tenant_str,
            source_str,
            fingerprint,
            item.external_alert_id,
            item.source_type,
            entity_id,
            item.host_id,
            item.rule_id,
            item.metric_name,
            item.metric_value,
            item.threshold,
            item.status,
            item.severity,
            item.original_severity,
            item.title,
            item.summary,
            supp_state.model_dump_json(),
            enrichment.model_dump_json(),
            item.timestamps.source_event_time,
            item.timestamps.observed_time,
            item.timestamps.collected_time,
            item.timestamps.ingested_time,
            item.original_payload_json,
            now_ts,
            now_ts,
        ),
    )
    event = _build_alert_event(
        alert_event_id=new_id,
        tenant_id=tenant_uuid,
        item=item,
        fingerprint=fingerprint,
        entity_id=entity_id,
        enrichment=enrichment,
        status=item.status,
        severity=item.severity,
        dedup_count=1,
        flapping_state="stable",
        suppression_state=supp_state,
    )
    return UpsertAlertResult(alert_event=event, transition=transition)


def _match_target(
    target_type: str,
    target_value: str,
    alert_event: AlertEvent,
    rule_id: str | None = None,
) -> bool:
    labels = alert_event.enrichment.labels
    if target_type == "all":
        return True
    if target_type == "rule":
        if rule_id is not None and alert_event.rule_id == str(rule_id):
            return True
        return bool(target_value and alert_event.rule_id == target_value)
    if target_type == "host":
        return bool(target_value and alert_event.host_id == target_value)
    if target_type == "group":
        group_val = labels.get("group") or labels.get("group_name")
        return bool(target_value and group_val == target_value)
    if target_type == "tag":
        if "=" in target_value:
            key, expected = target_value.split("=", 1)
            return labels.get(key.strip()) == expected.strip()
        return target_value in labels
    return False


def _check_maintenance_window(
    cur: Any,
    tenant_str: str,
    alert_event: AlertEvent,
    policy: SuppressionPolicy,
    now_ts: datetime,
) -> SuppressionState | None:
    if not policy.maintenance_window_check.enabled:
        return None
    alert_rank = _SEVERITY_RANK.get(alert_event.severity, 2)
    max_rank = _SEVERITY_RANK.get(policy.maintenance_window_check.suppress_severity_max, 4)
    if alert_rank > max_rank:
        return None

    cur.execute(
        """
        SELECT id, target_type, target_value, ends_at
        FROM maintenance_windows
        WHERE tenant_id = %s
          AND cancelled_at IS NULL
          AND %s BETWEEN starts_at AND ends_at
        ORDER BY ends_at DESC
        """,
        (tenant_str, now_ts),
    )
    for row in cur.fetchall() or []:
        win_id, target_type, target_value, ends_at = row[0], str(row[1]), str(row[2]), row[3]
        if _match_target(target_type, target_value, alert_event):
            return SuppressionState(
                suppressed=True,
                reason="maintenance_window",
                maintenance_window_id=UUID(str(win_id)),
                suppressed_until=ends_at,
            )
    return None


def _check_manual_silence(
    cur: Any,
    tenant_str: str,
    alert_event: AlertEvent,
    now_ts: datetime,
) -> SuppressionState | None:
    cur.execute(
        """
        SELECT target_type, target_value, rule_id, ends_at
        FROM alert_silences
        WHERE tenant_id = %s
          AND cancelled_at IS NULL
          AND starts_at <= %s
          AND ends_at > %s
        ORDER BY ends_at DESC
        """,
        (tenant_str, now_ts, now_ts),
    )
    for row in cur.fetchall() or []:
        target_type = str(row[0])
        target_value = str(row[1])
        rule_id = str(row[2]) if row[2] is not None else None
        ends_at = row[3]
        if _match_target(target_type, target_value, alert_event, rule_id=rule_id):
            return SuppressionState(
                suppressed=True,
                reason="manual_silence",
                suppressed_until=ends_at,
            )
    return None


def _update_flapping_state(
    cur: Any,
    tenant_str: str,
    alert_event: AlertEvent,
    policy: SuppressionPolicy,
    now_ts: datetime,
) -> FlappingState:
    if not policy.flapping.enabled:
        return alert_event.flapping_state

    source_str = str(alert_event.source_instance_id)
    cur.execute(
        """
        SELECT transition_timestamps, flapping_state, last_status, last_transition_at
        FROM alert_flapping_state
        WHERE tenant_id = %s
          AND source_instance_id = %s
          AND fingerprint = %s
        """,
        (tenant_str, source_str, alert_event.fingerprint),
    )
    row = cur.fetchone()

    cutoff = now_ts - timedelta(seconds=policy.flapping.window_seconds)
    prev_state: FlappingState = "stable"
    last_status: str | None = None
    last_transition_at = now_ts
    timestamps: list[datetime] = []

    if row is not None:
        raw_ts = row[0] or []
        timestamps = [_utc_now(ts) for ts in raw_ts if _utc_now(ts) >= cutoff]
        prev_state = row[1] or "stable"
        last_status = row[2]
        if row[3] is not None:
            last_transition_at = _utc_now(row[3])

    if last_status is not None and last_status != alert_event.status:
        timestamps.append(now_ts)
        last_transition_at = now_ts

    new_state: FlappingState = prev_state
    if len(timestamps) >= policy.flapping.enter_transition_count:
        new_state = "flapping"
    elif prev_state == "flapping":
        stable_elapsed = (now_ts - last_transition_at).total_seconds()
        if stable_elapsed >= policy.flapping.exit_stable_seconds and len(timestamps) == 0:
            new_state = "recovered"
    elif prev_state not in ("stable", "recovered"):
        new_state = "stable"

    cur.execute(
        """
        INSERT INTO alert_flapping_state (
            tenant_id, source_instance_id, fingerprint,
            transition_timestamps, flapping_state, last_status,
            last_transition_at, updated_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (tenant_id, source_instance_id, fingerprint)
        DO UPDATE SET
            transition_timestamps = EXCLUDED.transition_timestamps,
            flapping_state = EXCLUDED.flapping_state,
            last_status = EXCLUDED.last_status,
            last_transition_at = EXCLUDED.last_transition_at,
            updated_at = EXCLUDED.updated_at
        """,
        (
            tenant_str,
            source_str,
            alert_event.fingerprint,
            timestamps,
            new_state,
            alert_event.status,
            last_transition_at,
            now_ts,
        ),
    )
    return new_state


def _check_parent_down(
    cur: Any,
    tenant_str: str,
    alert_event: AlertEvent,
    policy: SuppressionPolicy,
) -> SuppressionState | None:
    if not policy.parent_down.enabled or alert_event.entity_id is None:
        return None

    max_hops = max(1, min(policy.parent_down.max_parent_hops, 4))
    min_conf = float(policy.parent_down.min_edge_confidence)
    rel_types = list(policy.parent_down.relationship_types)
    if not rel_types:
        return None

    entity_str = str(alert_event.entity_id)
    cur.execute(
        """
        WITH RECURSIVE upstream(entity_id, hop, path) AS (
            SELECT %s::uuid, 0, ARRAY[%s::uuid]
            UNION ALL
            SELECT
                CASE
                    WHEN r.relationship_type = 'contains' AND r.target_entity_id = u.entity_id
                        THEN r.source_entity_id
                    ELSE r.target_entity_id
                END,
                u.hop + 1,
                u.path || CASE
                    WHEN r.relationship_type = 'contains' AND r.target_entity_id = u.entity_id
                        THEN r.source_entity_id
                    ELSE r.target_entity_id
                END
            FROM entity_relationships AS r
            INNER JOIN upstream AS u
                ON (
                    (r.source_entity_id = u.entity_id AND r.relationship_type <> 'contains')
                    OR (r.target_entity_id = u.entity_id AND r.relationship_type = 'contains')
                )
            WHERE u.hop < %s
              AND r.tenant_id = %s
              AND r.confidence >= %s
              AND r.relationship_type = ANY(%s)
              AND NOT (
                  CASE
                      WHEN r.relationship_type = 'contains' AND r.target_entity_id = u.entity_id
                          THEN r.source_entity_id
                      ELSE r.target_entity_id
                  END = ANY(u.path)
              )
        )
        SELECT entity_id, MIN(hop) AS min_hop
        FROM upstream
        WHERE hop >= 1
        GROUP BY entity_id
        ORDER BY min_hop ASC
        """,
        (entity_str, entity_str, max_hops, tenant_str, min_conf, rel_types),
    )
    ancestors = [str(row[0]) for row in (cur.fetchall() or []) if row and row[0] is not None]
    if not ancestors:
        return None

    cur.execute(
        """
        SELECT entity_id
        FROM alert_events
        WHERE tenant_id = %s
          AND entity_id = ANY(%s::uuid[])
          AND status = 'firing'
          AND severity IN ('critical', 'major')
        ORDER BY CASE WHEN severity = 'critical' THEN 0 ELSE 1 END, updated_at DESC
        LIMIT 1
        """,
        (tenant_str, ancestors),
    )
    parent_row = cur.fetchone()
    if parent_row is not None and parent_row[0] is not None:
        return SuppressionState(
            suppressed=True,
            reason="parent_down",
            suppressed_by_entity_id=UUID(str(parent_row[0])),
        )
    return None


def evaluate_suppression(
    cur: Any,
    tenant_id: UUID | str,
    alert_event: AlertEvent,
    policy: SuppressionPolicy,
    now: datetime | None = None,
) -> tuple[SuppressionState, FlappingState]:
    """Evaluate 4 deterministic suppression gates in fixed order."""
    now_ts = _utc_now(now)
    tenant_str = str(tenant_id)

    # Gate 1: maintenance_window
    maint_state = _check_maintenance_window(cur, tenant_str, alert_event, policy, now_ts)
    if maint_state is not None:
        return maint_state, alert_event.flapping_state

    # Gate 2: manual_silence
    silence_state = _check_manual_silence(cur, tenant_str, alert_event, now_ts)
    if silence_state is not None:
        return silence_state, alert_event.flapping_state

    # Gate 3: flapping_dampened
    flapping_state = _update_flapping_state(cur, tenant_str, alert_event, policy, now_ts)
    if flapping_state == "flapping":
        return SuppressionState(suppressed=True, reason="flapping_dampened"), flapping_state

    # Gate 4: parent_down
    parent_state = _check_parent_down(cur, tenant_str, alert_event, policy)
    if parent_state is not None:
        return parent_state, flapping_state

    return SuppressionState(suppressed=False), flapping_state


@dataclass
class _SourceWindowState:
    events: deque[datetime]
    incidents: deque[datetime]
    tripped: bool = False
    meta_alert_emitted: bool = False


class StormCircuitBreaker:
    """Rate-bounded sliding-window circuit breaker per tenant + source_instance_id."""

    def __init__(
        self,
        *,
        max_events_per_minute: int = 5000,
        max_incidents_per_minute: int = 200,
        window_seconds: int = 60,
        max_tracked_sources: int = 10000,
    ) -> None:
        if max_events_per_minute < 1:
            raise ValueError("max_events_per_minute must be >= 1")
        if max_incidents_per_minute < 1:
            raise ValueError("max_incidents_per_minute must be >= 1")
        self.max_events_per_minute = max_events_per_minute
        self.max_incidents_per_minute = max_incidents_per_minute
        self.window_seconds = max(1, window_seconds)
        self.max_tracked_sources = max(1, max_tracked_sources)
        self._lock = Lock()
        self._sources: OrderedDict[tuple[str, str], _SourceWindowState] = OrderedDict()

    def _get_or_create(self, key: tuple[str, str]) -> _SourceWindowState:
        state = self._sources.get(key)
        if state is not None:
            self._sources.move_to_end(key)
            return state
        if len(self._sources) >= self.max_tracked_sources:
            self._sources.popitem(last=False)
        state = _SourceWindowState(
            events=deque(maxlen=self.max_events_per_minute + 1),
            incidents=deque(maxlen=self.max_incidents_per_minute + 1),
        )
        self._sources[key] = state
        return state

    def _prune(self, state: _SourceWindowState, now_ts: datetime) -> None:
        cutoff = now_ts - timedelta(seconds=self.window_seconds)
        while state.events and state.events[0] < cutoff:
            state.events.popleft()
        while state.incidents and state.incidents[0] < cutoff:
            state.incidents.popleft()
        if len(state.events) <= self.max_events_per_minute:
            state.tripped = False
            state.meta_alert_emitted = False

    def record_event(
        self,
        tenant_id: UUID | str,
        source_instance_id: UUID | str,
        now: datetime | None = None,
    ) -> StormBreakerDecision:
        """Record an incoming alert event and return circuit breaker decision."""
        now_ts = _utc_now(now)
        key = (str(tenant_id), str(source_instance_id))
        with self._lock:
            state = self._get_or_create(key)
            self._prune(state, now_ts)
            state.events.append(now_ts)

            exceeded = len(state.events) > self.max_events_per_minute
            emit_meta = False
            if exceeded:
                state.tripped = True
                if not state.meta_alert_emitted:
                    state.meta_alert_emitted = True
                    emit_meta = True

            incidents_count = len(state.incidents)
            allow_incident = (
                not state.tripped and incidents_count < self.max_incidents_per_minute
            )
            return StormBreakerDecision(
                tripped=state.tripped,
                mode="storm_dampening" if state.tripped else "normal",
                allow_dedup_updates=True,
                allow_new_incident=allow_incident,
                emit_meta_alert=emit_meta,
                events_in_window=len(state.events),
                incidents_in_window=incidents_count,
            )

    def record_incident(
        self,
        tenant_id: UUID | str,
        source_instance_id: UUID | str,
        now: datetime | None = None,
    ) -> StormBreakerDecision:
        """Record a newly created incident and enforce max_incidents_per_minute."""
        now_ts = _utc_now(now)
        key = (str(tenant_id), str(source_instance_id))
        with self._lock:
            state = self._get_or_create(key)
            self._prune(state, now_ts)
            state.incidents.append(now_ts)
            tripped = state.tripped or len(state.incidents) > self.max_incidents_per_minute
            allow_incident = not tripped
            return StormBreakerDecision(
                tripped=tripped,
                mode="storm_dampening" if tripped else "normal",
                allow_dedup_updates=True,
                allow_new_incident=allow_incident,
                emit_meta_alert=False,
                events_in_window=len(state.events),
                incidents_in_window=len(state.incidents),
            )


def check_storm_circuit_breaker(
    cur: Any,
    tenant_id: UUID | str,
    source_instance_id: UUID | str,
    *,
    max_events_per_minute: int = 5000,
    max_incidents_per_minute: int = 200,
    breaker: StormCircuitBreaker | None = None,
    now: datetime | None = None,
) -> StormBreakerDecision:
    """Check rate-bounded StormCircuitBreaker and optionally persist state to DB."""
    now_ts = _utc_now(now)
    active_breaker = breaker or StormCircuitBreaker(
        max_events_per_minute=max_events_per_minute,
        max_incidents_per_minute=max_incidents_per_minute,
    )
    decision = active_breaker.record_event(tenant_id, source_instance_id, now=now_ts)

    if cur is not None:
        db_state = "open" if decision.tripped else "closed"
        tripped_at = now_ts if decision.tripped else None
        cooldown_until = now_ts + timedelta(seconds=60) if decision.tripped else None
        cur.execute(
            """
            INSERT INTO storm_circuit_breakers (
                tenant_id, source_instance_id, state, window_start,
                event_count, threshold_per_minute, tripped_at, cooldown_until, updated_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (tenant_id, source_instance_id)
            DO UPDATE SET
                state = EXCLUDED.state,
                window_start = EXCLUDED.window_start,
                event_count = EXCLUDED.event_count,
                threshold_per_minute = EXCLUDED.threshold_per_minute,
                tripped_at = COALESCE(storm_circuit_breakers.tripped_at, EXCLUDED.tripped_at),
                cooldown_until = EXCLUDED.cooldown_until,
                updated_at = EXCLUDED.updated_at
            """,
            (
                str(tenant_id),
                str(source_instance_id),
                db_state,
                now_ts - timedelta(seconds=60),
                decision.events_in_window,
                max_events_per_minute,
                tripped_at,
                cooldown_until,
                now_ts,
            ),
        )

    return decision
