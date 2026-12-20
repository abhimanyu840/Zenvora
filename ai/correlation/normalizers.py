"""Deterministic 8-source 3rd-party alert webhook normalizer catalog."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from ai.correlation.models import (
    AlertSeverity,
    AlertStatus,
    AlertTimestamps,
    NormalizedAlertInput,
    WebhookContext,
    bound_labels,
    redact_and_bound_payload,
)
from connectors.canonical.models import normalize_fqdn, normalize_ip

SUPPORTED_SOURCE_TYPES: tuple[str, ...] = (
    "datadog",
    "pagerduty",
    "prometheus_alertmanager",
    "dynatrace",
    "solarwinds",
    "zabbix",
    "nagios",
    "generic_json",
)

_STATUS_MAP: dict[str, AlertStatus] = {
    "firing": "firing",
    "triggered": "firing",
    "trigger": "firing",
    "re-triggered": "firing",
    "open": "firing",
    "active": "firing",
    "problem": "firing",
    "critical": "firing",
    "warning": "firing",
    "warn": "firing",
    "down": "firing",
    "unknown": "firing",
    "no data": "firing",
    "escalated": "firing",
    "incident.triggered": "firing",
    "incident.escalated": "firing",
    "acknowledged": "acknowledged",
    "ack": "acknowledged",
    "acknowledgement": "acknowledged",
    "incident.acknowledged": "acknowledged",
    "suppressed": "suppressed",
    "muted": "suppressed",
    "silenced": "suppressed",
    "downtimestart": "suppressed",
    "resolved": "resolved",
    "recovered": "resolved",
    "recovery": "resolved",
    "closed": "resolved",
    "ok": "resolved",
    "up": "resolved",
    "cleared": "resolved",
    "reset": "resolved",
    "incident.resolved": "resolved",
    "auto_closed": "auto_closed",
}

_SEVERITY_MAP: dict[str, AlertSeverity] = {
    "critical": "critical",
    "crit": "critical",
    "p1": "critical",
    "high": "critical",
    "availability": "critical",
    "error": "critical",
    "resource_contention": "critical",
    "down": "critical",
    "disaster": "critical",
    "5": "critical",
    "major": "major",
    "p2": "major",
    "serious": "major",
    "4": "major",
    "minor": "minor",
    "p3": "minor",
    "average": "minor",
    "unknown": "minor",
    "3": "minor",
    "warning": "warning",
    "warn": "warning",
    "p4": "warning",
    "low": "warning",
    "performance": "warning",
    "custom_alert": "warning",
    "2": "warning",
    "info": "info",
    "informational": "info",
    "information": "info",
    "notice": "info",
    "p5": "info",
    "1": "info",
    "0": "info",
    "cleared": "cleared",
    "ok": "cleared",
    "up": "cleared",
    "none": "cleared",
    "success": "cleared",
}

CATALOG_TEMPLATES: dict[str, dict[str, Any]] = {
    "datadog": {
        "source_type": "datadog",
        "display_name": "Datadog",
        "description": "Datadog Monitor webhook notifications (JSON payload).",
        "auth_header": "X-Webhook-Secret",
        "sample_payload": {
            "id": "dd-alert-88421",
            "title": "High CPU utilization on web-01.prod.local",
            "body": "CPU usage exceeded 92% for 5 minutes.",
            "alert_transition": "Triggered",
            "priority": "P1",
            "alert_type": "error",
            "alert_metric": "system.cpu.user",
            "hostname": "web-01.prod.local",
            "tags": ["env:prod", "service:checkout", "team:sre"],
            "date": 1734451200,
        },
    },
    "pagerduty": {
        "source_type": "pagerduty",
        "display_name": "PagerDuty",
        "description": "PagerDuty V3 generic webhooks and V2 legacy incident webhooks.",
        "auth_header": "X-PagerDuty-Signature",
        "sample_payload": {
            "event": {
                "id": "pd-evt-001",
                "event_type": "incident.triggered",
                "occurred_at": "2026-12-17T18:00:00Z",
                "data": {
                    "id": "P9X4K2L",
                    "title": "Database connection pool exhausted",
                    "urgency": "high",
                    "service": {"id": "PSVC1", "summary": "payments-db"},
                    "custom_details": {"host": "db-01.prod.local", "env": "prod"},
                },
            }
        },
    },
    "prometheus_alertmanager": {
        "source_type": "prometheus_alertmanager",
        "display_name": "Prometheus Alertmanager",
        "description": "Alertmanager webhook receiver payload (v4 alerts array).",
        "auth_header": "Authorization",
        "sample_payload": {
            "version": "4",
            "status": "firing",
            "alerts": [
                {
                    "status": "firing",
                    "fingerprint": "9f8e7d6c5b4a3210",
                    "startsAt": "2026-12-17T18:00:00Z",
                    "labels": {
                        "alertname": "NodeMemoryHigh",
                        "severity": "critical",
                        "instance": "app-02.prod.local:9100",
                        "env": "prod",
                    },
                    "annotations": {
                        "summary": "Node memory usage above 90%",
                        "description": "Memory utilization on app-02.prod.local:9100 is 94%.",
                    },
                }
            ],
        },
    },
    "dynatrace": {
        "source_type": "dynatrace",
        "display_name": "Dynatrace",
        "description": "Dynatrace Problem Notification custom webhook integration.",
        "auth_header": "X-Webhook-Secret",
        "sample_payload": {
            "ProblemID": "P-26121701",
            "PID": "-8492019482",
            "State": "OPEN",
            "ProblemSeverity": "AVAILABILITY",
            "ProblemTitle": "Host unavailable: api-01.prod.local",
            "ProblemDetailsText": "Host api-01.prod.local stopped reporting telemetry.",
            "ImpactedEntity": "api-01.prod.local",
            "Tags": "env:prod,tier:backend",
            "StartTime": 1734451200000,
        },
    },
    "solarwinds": {
        "source_type": "solarwinds",
        "display_name": "SolarWinds Orion",
        "description": "SolarWinds Orion Alert Action HTTP POST JSON payload.",
        "auth_header": "X-Webhook-Secret",
        "sample_payload": {
            "AlertObjectID": "sw-obj-4491",
            "AlertName": "Interface Packet Loss > 5%",
            "AlertMessage": "Core switch uplink packet loss reached 8.2%.",
            "Status": "Active",
            "Severity": "Critical",
            "NodeName": "core-sw-01.net.local",
            "IPAddress": "10.20.1.5",
            "TriggeredDateTime": "2026-12-17T18:00:00Z",
        },
    },
    "zabbix": {
        "source_type": "zabbix",
        "display_name": "Zabbix",
        "description": "Zabbix Media Type webhook JSON payload.",
        "auth_header": "X-Webhook-Secret",
        "sample_payload": {
            "event_id": "992841",
            "trigger_id": "14022",
            "event_status": "PROBLEM",
            "event_severity": "4",
            "event_name": "Disk I/O latency high on storage-01",
            "event_message": "Average disk await > 50ms for 5m.",
            "host_name": "storage-01.prod.local",
            "host_ip": "10.20.4.12",
            "event_tags": {"env": "prod", "component": "storage"},
        },
    },
    "nagios": {
        "source_type": "nagios",
        "display_name": "Nagios",
        "description": "Nagios Core / XI event handler JSON webhook payload.",
        "auth_header": "X-Webhook-Secret",
        "sample_payload": {
            "notification_id": "nag-55102",
            "host_name": "auth-01.prod.local",
            "host_address": "10.20.3.18",
            "service_desc": "HTTPS_Health",
            "state_type": "PROBLEM",
            "state": "CRITICAL",
            "service_output": "HTTP CRITICAL: HTTP/1.1 503 Service Unavailable",
        },
    },
    "generic_json": {
        "source_type": "generic_json",
        "display_name": "Generic JSON",
        "description": "Canonical generic JSON alert webhook for custom tools.",
        "auth_header": "X-Webhook-Secret",
        "sample_payload": {
            "external_alert_id": "gen-alert-1001",
            "title": "Custom service latency spike",
            "summary": "P99 latency exceeded 1200ms",
            "status": "firing",
            "severity": "major",
            "host": "worker-01.prod.local",
            "ip": "10.20.8.22",
            "labels": {"env": "prod", "service": "billing"},
        },
    },
}


def _now_utc() -> datetime:
    return datetime.now(UTC)


def _parse_timestamp(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    if isinstance(value, (int, float)):
        ts = float(value)
        if ts > 1e12:
            ts /= 1000.0
        try:
            return datetime.fromtimestamp(ts, tz=UTC)
        except (OSError, OverflowError, ValueError):
            return None
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        try:
            ts_num = float(raw)
            if ts_num > 1e12:
                ts_num /= 1000.0
            return datetime.fromtimestamp(ts_num, tz=UTC)
        except ValueError:
            pass
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
        except ValueError:
            return None
    return None


def _build_timestamps(
    ctx: WebhookContext,
    source_event_time: datetime | None = None,
) -> AlertTimestamps:
    now = _now_utc()
    collected = ctx.collected_time or now
    ingested = ctx.ingested_time or now
    observed = source_event_time or collected
    return AlertTimestamps(
        source_event_time=source_event_time,
        observed_time=observed,
        collected_time=collected,
        ingested_time=ingested,
    )


def _map_status(raw_status: Any, default: AlertStatus = "firing") -> AlertStatus:
    if raw_status is None:
        return default
    key = str(raw_status).strip().lower()
    return _STATUS_MAP.get(key, default)


def _map_severity(
    raw_severity: Any,
    default: AlertSeverity = "warning",
) -> tuple[AlertSeverity, str]:
    raw_str = str(raw_severity).strip() if raw_severity is not None else ""
    if not raw_str:
        return default, default
    normalized = _SEVERITY_MAP.get(raw_str.lower(), default)
    return normalized, raw_str[:64]


def _strip_port(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    if raw.startswith("[") and "]" in raw:
        return raw[1 : raw.index("]")]
    if raw.count(":") == 1:
        host_part, port_part = raw.rsplit(":", 1)
        if port_part.isdigit():
            return host_part.strip()
    return raw


def _extract_host_and_ip(raw_target: Any) -> tuple[str | None, str | None]:
    if not isinstance(raw_target, str):
        return None, None
    stripped = _strip_port(raw_target)
    if not stripped:
        return None, None
    ip_val = normalize_ip(stripped)
    if ip_val:
        return None, ip_val
    fqdn_val = normalize_fqdn(stripped)
    return fqdn_val, None


def _parse_tags(raw_tags: Any) -> dict[str, Any]:
    if isinstance(raw_tags, Mapping):
        return {str(k): v for k, v in raw_tags.items()}
    parsed: dict[str, Any] = {}
    items: list[str] = []
    if isinstance(raw_tags, str):
        items = [part.strip() for part in raw_tags.split(",") if part.strip()]
    elif isinstance(raw_tags, list):
        items = [str(item).strip() for item in raw_tags if item is not None and str(item).strip()]
    for item in items:
        if ":" in item:
            k, v = item.split(":", 1)
            parsed[k.strip()] = v.strip()
        elif "=" in item:
            k, v = item.split("=", 1)
            parsed[k.strip()] = v.strip()
        else:
            parsed[item] = "true"
    return parsed


def _require_str(value: Any, field_name: str, source_type: str) -> str:
    if value is None:
        raise ValueError(
            f"{source_type} webhook payload missing required identifier '{field_name}'"
        )
    text = str(value).strip()
    if not text:
        raise ValueError(f"{source_type} webhook payload has empty identifier '{field_name}'")
    return text[:256]


def _optional_str(value: Any, max_len: int = 512) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text[:max_len] if text else None


def _normalize_datadog(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    ext_id = _require_str(
        payload.get("id") or payload.get("alert_id"),
        "id/alert_id",
        "datadog",
    )
    status = _map_status(payload.get("alert_transition") or payload.get("status"))
    raw_sev = payload.get("priority") or payload.get("alert_type") or payload.get("severity")
    severity, orig_sev = _map_severity(raw_sev)
    if status == "resolved":
        severity = "cleared"
    host_id, ip_hint = _extract_host_and_ip(
        payload.get("hostname") or payload.get("host") or payload.get("node")
    )
    src_time = _parse_timestamp(
        payload.get("date") or payload.get("last_updated") or payload.get("timestamp")
    )
    labels = bound_labels(_parse_tags(payload.get("tags")))
    title = _optional_str(
        payload.get("title") or payload.get("event_title") or payload.get("alert_title"),
        512,
    ) or ext_id
    summary = _optional_str(payload.get("body") or payload.get("text") or payload.get("msg"), 4096)
    metric_name = _optional_str(payload.get("alert_metric") or payload.get("metric"), 256)

    return [
        NormalizedAlertInput(
            tenant_id=ctx.tenant_id,
            source_instance_id=ctx.source_instance_id,
            endpoint_id=ctx.endpoint_id,
            source_type="datadog",
            external_alert_id=ext_id,
            status=status,
            severity=severity,
            original_severity=orig_sev,
            title=title,
            summary=summary,
            host_id=host_id,
            ip_hint=ip_hint,
            metric_name=metric_name,
            labels=labels,
            timestamps=_build_timestamps(ctx, src_time),
            original_payload_json=redact_and_bound_payload(payload),
        )
    ]


def _normalize_pagerduty(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    # V3 webhook shape: {"event": {"event_type": ..., "data": {...}}}
    event = payload.get("event")
    if isinstance(event, Mapping):
        data = event.get("data")
        data_map: Mapping[str, Any] = data if isinstance(data, Mapping) else {}
        ext_id = _require_str(
            data_map.get("id") or event.get("id"),
            "event.data.id",
            "pagerduty",
        )
        status = _map_status(event.get("event_type") or data_map.get("status"))
        raw_sev = data_map.get("urgency") or data_map.get("severity")
        severity, orig_sev = _map_severity(raw_sev)
        if status == "resolved":
            severity = "cleared"
        custom_details = data_map.get("custom_details")
        details_map: Mapping[str, Any] = (
            custom_details if isinstance(custom_details, Mapping) else {}
        )
        host_raw = details_map.get("host") or details_map.get("hostname") or details_map.get("node")
        host_id, ip_hint = _extract_host_and_ip(host_raw)
        service = data_map.get("service")
        svc_name = (
            service.get("summary") or service.get("name")
            if isinstance(service, Mapping)
            else None
        )
        src_time = _parse_timestamp(event.get("occurred_at") or data_map.get("created_at"))
        labels = bound_labels(
            {
                **{
                    str(k): v
                    for k, v in details_map.items()
                    if isinstance(v, (str, int, float, bool))
                },
                **({"service": str(svc_name)} if svc_name else {}),
            }
        )
        title = _optional_str(data_map.get("title") or data_map.get("summary"), 512) or ext_id
        summary = _optional_str(data_map.get("description") or details_map.get("message"), 4096)
        return [
            NormalizedAlertInput(
                tenant_id=ctx.tenant_id,
                source_instance_id=ctx.source_instance_id,
                endpoint_id=ctx.endpoint_id,
                source_type="pagerduty",
                external_alert_id=ext_id,
                status=status,
                severity=severity,
                original_severity=orig_sev,
                title=title,
                summary=summary,
                host_id=host_id,
                entity_hint=_optional_str(svc_name, 256),
                ip_hint=ip_hint,
                labels=labels,
                timestamps=_build_timestamps(ctx, src_time),
                original_payload_json=redact_and_bound_payload(payload),
            )
        ]

    # V2 legacy webhook shape: {"messages": [{"event": ..., "incident": {...}}]}
    messages = payload.get("messages")
    if isinstance(messages, list) and messages:
        results: list[NormalizedAlertInput] = []
        for msg in messages:
            if not isinstance(msg, Mapping):
                continue
            incident = msg.get("incident")
            inc_map: Mapping[str, Any] = incident if isinstance(incident, Mapping) else {}
            ext_id = _require_str(
                inc_map.get("id") or msg.get("id"),
                "messages[].incident.id",
                "pagerduty",
            )
            status = _map_status(msg.get("event") or inc_map.get("status"))
            raw_sev = inc_map.get("urgency") or inc_map.get("severity")
            severity, orig_sev = _map_severity(raw_sev)
            if status == "resolved":
                severity = "cleared"
            service = inc_map.get("service")
            svc_name = (
                service.get("summary") or service.get("name")
                if isinstance(service, Mapping)
                else None
            )
            trigger = inc_map.get("first_trigger_log_entry")
            trigger_map: Mapping[str, Any] = trigger if isinstance(trigger, Mapping) else {}
            channel = trigger_map.get("channel")
            channel_map: Mapping[str, Any] = channel if isinstance(channel, Mapping) else {}
            details = channel_map.get("details")
            details_map = details if isinstance(details, Mapping) else {}
            host_id, ip_hint = _extract_host_and_ip(
                details_map.get("host") or details_map.get("hostname")
            )
            src_time = _parse_timestamp(msg.get("created_on") or inc_map.get("created_at"))
            title = _optional_str(inc_map.get("title") or inc_map.get("summary"), 512) or ext_id
            results.append(
                NormalizedAlertInput(
                    tenant_id=ctx.tenant_id,
                    source_instance_id=ctx.source_instance_id,
                    endpoint_id=ctx.endpoint_id,
                    source_type="pagerduty",
                    external_alert_id=ext_id,
                    status=status,
                    severity=severity,
                    original_severity=orig_sev,
                    title=title,
                    host_id=host_id,
                    entity_hint=_optional_str(svc_name, 256),
                    ip_hint=ip_hint,
                    labels=bound_labels({"service": svc_name} if svc_name else {}),
                    timestamps=_build_timestamps(ctx, src_time),
                    original_payload_json=redact_and_bound_payload(msg),
                )
            )
        if results:
            return results

    raise ValueError(
        "pagerduty webhook payload missing required identifier "
        "'event.data.id' or 'messages[].incident.id'"
    )


def _normalize_prometheus_alertmanager(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    alerts = payload.get("alerts")
    if not isinstance(alerts, list) or not alerts:
        raise ValueError("prometheus_alertmanager webhook payload missing non-empty 'alerts' array")

    results: list[NormalizedAlertInput] = []
    top_status = payload.get("status")
    for alert in alerts:
        if not isinstance(alert, Mapping):
            continue
        raw_labels = alert.get("labels")
        label_map: Mapping[str, Any] = raw_labels if isinstance(raw_labels, Mapping) else {}
        raw_ann = alert.get("annotations")
        ann_map: Mapping[str, Any] = raw_ann if isinstance(raw_ann, Mapping) else {}

        ext_id = _require_str(
            alert.get("fingerprint") or label_map.get("alertname"),
            "alerts[].fingerprint",
            "prometheus_alertmanager",
        )
        status = _map_status(alert.get("status") or top_status)
        severity, orig_sev = _map_severity(label_map.get("severity"))
        if status == "resolved":
            severity = "cleared"

        target_raw = label_map.get("instance") or label_map.get("host") or label_map.get("node")
        host_id, ip_hint = _extract_host_and_ip(target_raw)
        src_time = _parse_timestamp(alert.get("startsAt"))
        title = (
            _optional_str(ann_map.get("summary") or label_map.get("alertname"), 512)
            or ext_id
        )
        summary = _optional_str(ann_map.get("description") or ann_map.get("message"), 4096)

        results.append(
            NormalizedAlertInput(
                tenant_id=ctx.tenant_id,
                source_instance_id=ctx.source_instance_id,
                endpoint_id=ctx.endpoint_id,
                source_type="prometheus_alertmanager",
                external_alert_id=ext_id,
                fingerprint=ext_id,
                status=status,
                severity=severity,
                original_severity=orig_sev,
                title=title,
                summary=summary,
                host_id=host_id,
                ip_hint=ip_hint,
                rule_id=_optional_str(label_map.get("alertname"), 128),
                labels=bound_labels(label_map),
                timestamps=_build_timestamps(ctx, src_time),
                original_payload_json=redact_and_bound_payload(alert),
            )
        )
    if not results:
        raise ValueError("prometheus_alertmanager webhook payload contained no valid alert objects")
    return results


def _normalize_dynatrace(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    ext_id = _require_str(
        payload.get("ProblemID")
        or payload.get("PID")
        or payload.get("problemId")
        or payload.get("displayId"),
        "ProblemID/PID",
        "dynatrace",
    )
    status = _map_status(payload.get("State") or payload.get("state"))
    raw_sev = (
        payload.get("ProblemSeverity")
        or payload.get("severityLevel")
        or payload.get("Severity")
    )
    severity, orig_sev = _map_severity(raw_sev)
    if status == "resolved":
        severity = "cleared"

    impacted = payload.get("ImpactedEntity")
    if not impacted and isinstance(payload.get("ImpactedEntities"), list):
        entities = payload["ImpactedEntities"]
        if entities and isinstance(entities[0], Mapping):
            impacted = entities[0].get("name") or entities[0].get("entity")
    host_id, ip_hint = _extract_host_and_ip(impacted)
    src_time = _parse_timestamp(payload.get("StartTime") or payload.get("startTime"))
    labels = bound_labels(_parse_tags(payload.get("Tags") or payload.get("tags")))
    title = (
        _optional_str(
            payload.get("ProblemTitle")
            or payload.get("title")
            or payload.get("ProblemDetailsText"),
            512,
        )
        or ext_id
    )
    summary = _optional_str(payload.get("ProblemDetailsText") or payload.get("description"), 4096)

    return [
        NormalizedAlertInput(
            tenant_id=ctx.tenant_id,
            source_instance_id=ctx.source_instance_id,
            endpoint_id=ctx.endpoint_id,
            source_type="dynatrace",
            external_alert_id=ext_id,
            status=status,
            severity=severity,
            original_severity=orig_sev,
            title=title,
            summary=summary,
            host_id=host_id,
            entity_hint=_optional_str(impacted, 256),
            ip_hint=ip_hint,
            labels=labels,
            timestamps=_build_timestamps(ctx, src_time),
            original_payload_json=redact_and_bound_payload(payload),
        )
    ]


def _normalize_solarwinds(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    ext_id = _require_str(
        payload.get("AlertObjectID")
        or payload.get("IncidentId")
        or payload.get("AlertID")
        or payload.get("alert_id"),
        "AlertObjectID/IncidentId",
        "solarwinds",
    )
    status = _map_status(payload.get("Status") or payload.get("State"))
    severity, orig_sev = _map_severity(payload.get("Severity") or payload.get("severity"))
    if status == "resolved":
        severity = "cleared"
    host_id, _ = _extract_host_and_ip(payload.get("NodeName") or payload.get("HostName"))
    ip_hint = normalize_ip(
        str(payload.get("IPAddress") or payload.get("NodeIP") or "").strip() or None
    )
    src_time = _parse_timestamp(payload.get("TriggeredDateTime") or payload.get("Timestamp"))
    title = (
        _optional_str(
            payload.get("AlertName") or payload.get("Title") or payload.get("Message"),
            512,
        )
        or ext_id
    )
    summary = _optional_str(
        payload.get("AlertMessage") or payload.get("Message") or payload.get("Description"),
        4096,
    )
    labels = bound_labels(_parse_tags(payload.get("Tags") or payload.get("CustomProperties")))

    return [
        NormalizedAlertInput(
            tenant_id=ctx.tenant_id,
            source_instance_id=ctx.source_instance_id,
            endpoint_id=ctx.endpoint_id,
            source_type="solarwinds",
            external_alert_id=ext_id,
            status=status,
            severity=severity,
            original_severity=orig_sev,
            title=title,
            summary=summary,
            host_id=host_id,
            ip_hint=ip_hint,
            labels=labels,
            timestamps=_build_timestamps(ctx, src_time),
            original_payload_json=redact_and_bound_payload(payload),
        )
    ]


def _normalize_zabbix(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    ext_id = _require_str(
        payload.get("event_id")
        or payload.get("trigger_id")
        or payload.get("eventid")
        or payload.get("triggerid"),
        "event_id/trigger_id",
        "zabbix",
    )
    status = _map_status(payload.get("event_status") or payload.get("status"))
    severity, orig_sev = _map_severity(payload.get("event_severity") or payload.get("severity"))
    if status == "resolved":
        severity = "cleared"
    host_id, _ = _extract_host_and_ip(payload.get("host_name") or payload.get("host"))
    ip_hint = normalize_ip(
        str(payload.get("host_ip") or payload.get("ip") or "").strip() or None
    )
    src_time = _parse_timestamp(payload.get("event_time") or payload.get("clock"))
    title = (
        _optional_str(
            payload.get("event_name")
            or payload.get("trigger_name")
            or payload.get("subject")
            or payload.get("title"),
            512,
        )
        or ext_id
    )
    summary = _optional_str(
        payload.get("event_message") or payload.get("message") or payload.get("description"),
        4096,
    )
    labels = bound_labels(_parse_tags(payload.get("event_tags") or payload.get("tags")))

    return [
        NormalizedAlertInput(
            tenant_id=ctx.tenant_id,
            source_instance_id=ctx.source_instance_id,
            endpoint_id=ctx.endpoint_id,
            source_type="zabbix",
            external_alert_id=ext_id,
            status=status,
            severity=severity,
            original_severity=orig_sev,
            title=title,
            summary=summary,
            host_id=host_id,
            ip_hint=ip_hint,
            rule_id=_optional_str(payload.get("trigger_id") or payload.get("triggerid"), 128),
            labels=labels,
            timestamps=_build_timestamps(ctx, src_time),
            original_payload_json=redact_and_bound_payload(payload),
        )
    ]


def _normalize_nagios(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    host_raw = _optional_str(payload.get("host_name"), 256)
    service_raw = _optional_str(payload.get("service_desc"), 256)
    composite_id = f"{host_raw}:{service_raw}" if host_raw and service_raw else host_raw
    ext_id = _require_str(
        payload.get("notification_id")
        or payload.get("service_problem_id")
        or payload.get("host_problem_id")
        or composite_id,
        "notification_id/host_name:service_desc",
        "nagios",
    )
    status = _map_status(
        payload.get("notification_type") or payload.get("state_type") or payload.get("state")
    )
    raw_sev = (
        payload.get("state")
        or payload.get("service_state")
        or payload.get("host_state")
    )
    severity, orig_sev = _map_severity(raw_sev)
    if status == "resolved":
        severity = "cleared"
    host_id, _ = _extract_host_and_ip(host_raw)
    ip_hint = normalize_ip(str(payload.get("host_address") or "").strip() or None)
    src_time = _parse_timestamp(payload.get("timestamp") or payload.get("long_datetime"))
    title = (
        _optional_str(
            f"{host_raw} - {service_raw}" if host_raw and service_raw else service_raw or host_raw,
            512,
        )
        or ext_id
    )
    summary = _optional_str(
        payload.get("service_output") or payload.get("host_output") or payload.get("output"),
        4096,
    )
    labels = bound_labels(
        {
            **({"service": service_raw} if service_raw else {}),
            **({"state_type": str(payload["state_type"])} if payload.get("state_type") else {}),
        }
    )

    return [
        NormalizedAlertInput(
            tenant_id=ctx.tenant_id,
            source_instance_id=ctx.source_instance_id,
            endpoint_id=ctx.endpoint_id,
            source_type="nagios",
            external_alert_id=ext_id,
            status=status,
            severity=severity,
            original_severity=orig_sev,
            title=title,
            summary=summary,
            host_id=host_id,
            ip_hint=ip_hint,
            labels=labels,
            timestamps=_build_timestamps(ctx, src_time),
            original_payload_json=redact_and_bound_payload(payload),
        )
    ]


def _normalize_generic_json(
    payload: Mapping[str, Any],
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    ext_id = _require_str(
        payload.get("external_alert_id")
        or payload.get("id")
        or payload.get("alert_id")
        or payload.get("incident_id"),
        "external_alert_id/id/alert_id",
        "generic_json",
    )
    status = _map_status(payload.get("status") or payload.get("state"))
    severity, orig_sev = _map_severity(payload.get("severity") or payload.get("priority"))
    if status == "resolved":
        severity = "cleared"
    host_id, raw_ip_from_host = _extract_host_and_ip(
        payload.get("host_id") or payload.get("host") or payload.get("hostname")
    )
    ip_hint = (
        normalize_ip(str(payload.get("ip") or payload.get("ip_address") or "").strip() or None)
        or raw_ip_from_host
    )
    entity_hint = _optional_str(
        payload.get("entity_id") or payload.get("entity") or payload.get("service"),
        256,
    )
    src_time = _parse_timestamp(
        payload.get("source_event_time") or payload.get("timestamp") or payload.get("fired_at")
    )
    title = (
        _optional_str(payload.get("title") or payload.get("name") or payload.get("summary"), 512)
        or ext_id
    )
    summary = _optional_str(
        payload.get("summary") or payload.get("description") or payload.get("message"),
        4096,
    )
    labels = bound_labels(_parse_tags(payload.get("labels") or payload.get("tags")))

    return [
        NormalizedAlertInput(
            tenant_id=ctx.tenant_id,
            source_instance_id=ctx.source_instance_id,
            endpoint_id=ctx.endpoint_id,
            source_type="generic_json",
            external_alert_id=ext_id,
            fingerprint=_optional_str(payload.get("fingerprint"), 256),
            status=status,
            severity=severity,
            original_severity=orig_sev,
            title=title,
            summary=summary,
            host_id=host_id,
            entity_hint=entity_hint,
            ip_hint=ip_hint,
            rule_id=_optional_str(payload.get("rule_id"), 128),
            metric_name=_optional_str(payload.get("metric_name"), 256),
            labels=labels,
            timestamps=_build_timestamps(ctx, src_time),
            original_payload_json=redact_and_bound_payload(payload),
        )
    ]


_NORMALIZER_DISPATCH = {
    "datadog": _normalize_datadog,
    "pagerduty": _normalize_pagerduty,
    "prometheus_alertmanager": _normalize_prometheus_alertmanager,
    "dynatrace": _normalize_dynatrace,
    "solarwinds": _normalize_solarwinds,
    "zabbix": _normalize_zabbix,
    "nagios": _normalize_nagios,
    "generic_json": _normalize_generic_json,
}


def normalize_webhook_payload(
    source_type: str,
    payload: Mapping[str, Any],
    headers: Mapping[str, str] | None,
    ctx: WebhookContext,
) -> list[NormalizedAlertInput]:
    """Normalize a 3rd-party alert webhook payload into NormalizedAlertInput items."""
    del headers  # Reserved for future signature/metadata inspection without altering purity.
    normalized_type = source_type.strip().lower()
    handler = _NORMALIZER_DISPATCH.get(normalized_type)
    if handler is None:
        raise ValueError(f"Unsupported alert webhook source_type: {source_type!r}")
    if not isinstance(payload, Mapping):
        raise ValueError("Webhook payload must be a JSON object")
    return handler(payload, ctx)
