"""Pure mapping from ServiceNow CMDB records and webhooks to canonical models."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from connectors.canonical.models import (
    CanonicalEntity,
    CanonicalRelationship,
    normalize_fqdn,
    normalize_ip,
    normalize_short_hostname,
)

_REL_TYPE_ALIASES: dict[str, str] = {
    "runs on::runs": "runs_on",
    "runs on": "runs_on",
    "depends on::used by": "depends_on",
    "depends on": "depends_on",
    "hosted on::hosts": "hosted_on",
    "hosted on": "hosted_on",
    "connects to::connected by": "connects_to",
    "connects to": "connects_to",
    "contains::contained by": "contains",
    "contains": "contains",
}


def _extract_ref_value(field: Any) -> str | None:
    """Extract a ServiceNow reference sys_id or string value."""
    if field is None:
        return None
    if isinstance(field, Mapping):
        for key in ("value", "sys_id", "display_value"):
            val = field.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                return str(val)
        return None
    if isinstance(field, str):
        cleaned = field.strip()
        return cleaned or None
    return str(field).strip() or None


def _extract_rel_type(field: Any) -> str:
    """Normalize a ServiceNow cmdb_rel_ci type field into snake_case."""
    raw: str | None = None
    if isinstance(field, Mapping):
        for key in ("display_value", "name", "value"):
            val = field.get(key)
            if isinstance(val, str) and val.strip():
                raw = val.strip()
                break
    elif isinstance(field, str) and field.strip():
        raw = field.strip()

    if not raw:
        return "related_to"

    lowered = raw.lower()
    if lowered in _REL_TYPE_ALIASES:
        return _REL_TYPE_ALIASES[lowered]

    primary = lowered.split("::", 1)[0].strip()
    if primary in _REL_TYPE_ALIASES:
        return _REL_TYPE_ALIASES[primary]

    normalized = "_".join(primary.replace("-", " ").split())
    return normalized or "related_to"


def parse_servicenow_timestamp(value: str | None) -> datetime:
    """Parse ServiceNow 'YYYY-MM-DD HH:MM:SS' or ISO-8601 timestamp into UTC datetime."""
    if not value or not isinstance(value, str):
        return datetime.now(UTC)
    cleaned = value.strip()
    if not cleaned:
        return datetime.now(UTC)
    try:
        dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
    except ValueError:
        try:
            dt = datetime.strptime(cleaned, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return datetime.now(UTC)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def map_cmdb_ci(tenant_id: UUID, record: Mapping[str, Any]) -> CanonicalEntity:
    """Map a ServiceNow cmdb_ci record to a CanonicalEntity."""
    sys_id = _extract_ref_value(record.get("sys_id"))
    if not sys_id:
        raise ValueError("ServiceNow cmdb_ci record missing required 'sys_id'")

    raw_name = _extract_ref_value(record.get("name"))
    raw_host_name = _extract_ref_value(record.get("host_name"))
    raw_fqdn = _extract_ref_value(record.get("fqdn"))
    raw_ip = _extract_ref_value(record.get("ip_address"))
    sys_class = _extract_ref_value(record.get("sys_class_name")) or "cmdb_ci"
    op_status = _extract_ref_value(record.get("operational_status"))
    updated_on = _extract_ref_value(record.get("sys_updated_on"))

    fqdn = normalize_fqdn(raw_fqdn) or normalize_fqdn(raw_host_name) or normalize_fqdn(raw_name)
    short_hostname = (
        normalize_short_hostname(raw_host_name)
        or normalize_short_hostname(raw_fqdn)
        or normalize_short_hostname(raw_name)
    )
    ip_norm = normalize_ip(raw_ip)

    display_name = raw_name or raw_host_name or raw_fqdn or sys_id
    attributes: dict[str, Any] = {
        "cmdb_sys_id": sys_id,
        "cmdb_class": sys_class,
        "cmdb_ci_name": display_name,
        "source_cmdb": True,
    }
    if fqdn:
        attributes["host.name"] = fqdn
        attributes["fqdn"] = fqdn
    if short_hostname:
        attributes["short_hostname"] = short_hostname
    if ip_norm:
        attributes["net.host.ip"] = ip_norm
    if op_status is not None:
        attributes["cmdb_operational_status"] = op_status
    if updated_on is not None:
        attributes["cmdb_updated_on"] = updated_on

    return CanonicalEntity(
        tenant_id=tenant_id,
        source_system="servicenow",
        external_id=f"servicenow:{sys_id}",
        entity_type="cmdb_ci",
        name=display_name,
        attributes=attributes,
        last_seen_at=parse_servicenow_timestamp(updated_on),
    )


def map_cmdb_rel_ci(
    tenant_id: UUID,
    record: Mapping[str, Any],
    ci_id_map: Mapping[str, str] | None = None,
) -> CanonicalRelationship | None:
    """Map a ServiceNow cmdb_rel_ci record to a CanonicalRelationship."""
    parent_sys_id = _extract_ref_value(record.get("parent"))
    child_sys_id = _extract_ref_value(record.get("child"))
    if not parent_sys_id or not child_sys_id:
        return None

    rel_type = _extract_rel_type(record.get("type"))
    source_id = (
        ci_id_map[parent_sys_id]
        if ci_id_map is not None and parent_sys_id in ci_id_map
        else f"servicenow:{parent_sys_id}"
    )
    target_id = (
        ci_id_map[child_sys_id]
        if ci_id_map is not None and child_sys_id in ci_id_map
        else f"servicenow:{child_sys_id}"
    )

    attrs: dict[str, Any] = {}
    rel_sys_id = _extract_ref_value(record.get("sys_id"))
    if rel_sys_id:
        attrs["cmdb_rel_sys_id"] = rel_sys_id

    return CanonicalRelationship(
        tenant_id=tenant_id,
        source_system="servicenow",
        source_external_id=source_id,
        target_external_id=target_id,
        relationship_type=rel_type,
        confidence=1.0,
        attributes=attrs,
    )


def parse_servicenow_webhook(
    tenant_id: UUID,
    payload: Mapping[str, Any],
) -> tuple[list[CanonicalEntity], list[CanonicalRelationship]]:
    """Normalize an inbound ServiceNow CMDB webhook payload into canonical models."""
    entities: list[CanonicalEntity] = []
    relationships: list[CanonicalRelationship] = []

    raw_records = payload.get("records")
    if isinstance(raw_records, list):
        for rec in raw_records:
            if isinstance(rec, Mapping) and rec.get("sys_id"):
                entities.append(map_cmdb_ci(tenant_id, rec))
    elif isinstance(payload.get("record"), Mapping) and payload["record"].get("sys_id"):
        entities.append(map_cmdb_ci(tenant_id, payload["record"]))
    elif payload.get("sys_id"):
        entities.append(map_cmdb_ci(tenant_id, payload))

    raw_rels = payload.get("relationships")
    if isinstance(raw_rels, list):
        for rel_rec in raw_rels:
            if isinstance(rel_rec, Mapping):
                mapped = map_cmdb_rel_ci(tenant_id, rel_rec)
                if mapped is not None:
                    relationships.append(mapped)

    return entities, relationships


_CHANGE_EVENT_TYPE_TOKENS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("rollback", ("rollback", "backout", "back-out", "revert")),
    ("schema", ("schema", "database", "migration")),
    ("config", ("config", "configuration")),
    ("deploy", ("deploy", "deployment", "release")),
    ("maintenance", ("maintenance", "patch", "patching", "upgrade", "reboot")),
)


def _parse_strict_servicenow_timestamp(value: Any) -> datetime | None:
    """Strictly parse a ServiceNow timestamp into UTC datetime, returning None on failure."""
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    try:
        dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
    except ValueError:
        try:
            dt = datetime.strptime(cleaned, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _map_change_event_type(change_type: str | None, category: str | None) -> str:
    """Map ServiceNow change_request type/category to change_events.event_type."""
    for candidate in (category, change_type):
        if not candidate:
            continue
        lowered = candidate.strip().lower()
        for event_type, tokens in _CHANGE_EVENT_TYPE_TOKENS:
            if any(token in lowered for token in tokens):
                return event_type
    return "other"


def map_change_request_to_change_event(row: Mapping[str, Any]) -> dict[str, Any] | None:
    """Map a ServiceNow change_request record into a change_events row dict.

    Returns None when sys_id is missing or neither start_date nor sys_updated_on
    contains a parseable timestamp.
    """
    sys_id = _extract_ref_value(row.get("sys_id"))
    if not sys_id:
        return None

    start_date_raw = _extract_ref_value(row.get("start_date"))
    updated_on_raw = _extract_ref_value(row.get("sys_updated_on"))
    occurred_at = _parse_strict_servicenow_timestamp(
        start_date_raw
    ) or _parse_strict_servicenow_timestamp(updated_on_raw)
    if occurred_at is None:
        return None

    number = _extract_ref_value(row.get("number")) or ""
    short_description = _extract_ref_value(row.get("short_description")) or ""
    change_type = _extract_ref_value(row.get("type"))
    category = _extract_ref_value(row.get("category"))
    state = _extract_ref_value(row.get("state"))
    end_date_raw = _extract_ref_value(row.get("end_date"))
    assigned_to = _extract_ref_value(row.get("assigned_to")) or ""
    cmdb_ci = _extract_ref_value(row.get("cmdb_ci"))
    environment = _extract_ref_value(row.get("environment")) or ""

    metadata: dict[str, Any] = {
        "sys_id": sys_id,
        "number": number,
        "state": state,
        "cmdb_ci": cmdb_ci,
    }
    if change_type is not None:
        metadata["type"] = change_type
    if category is not None:
        metadata["category"] = category
    if end_date_raw is not None:
        metadata["end_date"] = end_date_raw
    if updated_on_raw is not None:
        metadata["sys_updated_on"] = updated_on_raw

    return {
        "event_type": _map_change_event_type(change_type, category),
        "title": short_description or number or sys_id,
        "version": number,
        "source": "servicenow",
        "actor": assigned_to,
        "environment": environment,
        "occurred_at": occurred_at,
        "metadata": metadata,
    }
