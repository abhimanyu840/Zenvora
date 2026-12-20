"""Pure mapping from ManageEngine ServiceDesk Plus v3 payloads to canonical models."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from connectors.canonical.models import (
    AlertSeverity,
    CanonicalAlert,
    CanonicalEntity,
    normalize_fqdn,
    normalize_ip,
    normalize_short_hostname,
)

_NETWORK_TYPES = frozenset({"switch", "router", "firewall", "loadbalancer", "network_device"})
_SERVICE_TYPES = frozenset({"service", "business_service", "application"})

_REQUEST_PRIORITY_MAP: dict[str, AlertSeverity] = {
    "urgent": "critical",
    "critical": "critical",
    "high": "critical",
    "medium": "warning",
    "normal": "warning",
    "low": "info",
}


def _extract_name(field: Any) -> str:
    if isinstance(field, Mapping):
        val = field.get("name") or field.get("display_value") or field.get("value")
        return str(val).strip() if val is not None else ""
    if field is None:
        return ""
    return str(field).strip()


def _parse_sdp_time(value: Any) -> datetime:
    if isinstance(value, Mapping):
        value = value.get("value") or value.get("display_value")
    if isinstance(value, (int, float)):
        ts = float(value)
        if ts > 1e12:
            ts /= 1000.0
        return datetime.fromtimestamp(ts, tz=UTC)
    if isinstance(value, str) and value.strip():
        cleaned = value.strip()
        if cleaned.isdigit():
            ts = float(cleaned)
            if ts > 1e12:
                ts /= 1000.0
            return datetime.fromtimestamp(ts, tz=UTC)
        try:
            dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
            return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
        except ValueError:
            pass
    return datetime.now(UTC)


def map_sdp_asset_to_entity(tenant_id: UUID, record: Mapping[str, Any]) -> CanonicalEntity:
    """Map a ServiceDesk Plus v3 asset record (/api/v3/assets) into a CanonicalEntity."""
    asset_id = str(record.get("id") or "").strip()
    if not asset_id:
        raise ValueError("ServiceDesk Plus asset record missing 'id'")

    raw_name = str(
        record.get("name") or record.get("asset_tag") or f"asset-{asset_id}"
    ).strip()
    raw_type = (
        _extract_name(record.get("product_type"))
        or _extract_name(record.get("asset_type"))
        or "server"
    ).lower()
    entity_type = "network_device" if raw_type in _NETWORK_TYPES else "host"

    attributes: dict[str, Any] = {
        "sdp_asset_id": asset_id,
        "sdp_asset_type": raw_type,
    }
    fqdn = normalize_fqdn(raw_name)
    if fqdn:
        attributes["host.name"] = fqdn
        if "." in fqdn:
            attributes["fqdn"] = fqdn
    short = normalize_short_hostname(raw_name)
    if short:
        attributes["short_hostname"] = short

    raw_ip = record.get("ip_address") or record.get("ip")
    ip_norm = normalize_ip(raw_ip if isinstance(raw_ip, str) else None)
    if ip_norm:
        attributes["net.host.ip"] = ip_norm

    serial = record.get("serial_number")
    if isinstance(serial, str) and serial.strip():
        attributes["serial_number"] = serial.strip()

    state = _extract_name(record.get("state"))
    if state:
        attributes["asset_state"] = state

    return CanonicalEntity(
        tenant_id=tenant_id,
        source_system="manageengine_sdp",
        external_id=f"manageengine_sdp:asset:{asset_id}",
        entity_type=entity_type,
        name=raw_name,
        attributes=attributes,
    )


def map_sdp_ci_to_entity(tenant_id: UUID, record: Mapping[str, Any]) -> CanonicalEntity:
    """Map a ServiceDesk Plus v3 CMDB CI record (/api/v3/cmdb/ci) into a CanonicalEntity."""
    ci_id = str(record.get("id") or "").strip()
    if not ci_id:
        raise ValueError("ServiceDesk Plus CI record missing 'id'")

    raw_name = str(record.get("name") or f"ci-{ci_id}").strip()
    ci_type = _extract_name(record.get("ci_type")).lower() or "server"
    if ci_type in _NETWORK_TYPES:
        entity_type = "network_device"
    elif ci_type in _SERVICE_TYPES:
        entity_type = "service"
    else:
        entity_type = "host"

    ci_attrs = record.get("ci_attributes")
    ci_attrs_map: Mapping[str, Any] = ci_attrs if isinstance(ci_attrs, Mapping) else {}

    attributes: dict[str, Any] = {
        "sdp_ci_id": ci_id,
        "sdp_ci_type": ci_type,
    }
    host_candidate = str(
        ci_attrs_map.get("fqdn")
        or ci_attrs_map.get("host_name")
        or record.get("host_name")
        or raw_name
    ).strip()
    fqdn = normalize_fqdn(host_candidate)
    if fqdn:
        attributes["host.name"] = fqdn
        if "." in fqdn:
            attributes["fqdn"] = fqdn
    short = normalize_short_hostname(host_candidate)
    if short:
        attributes["short_hostname"] = short

    raw_ip = (
        ci_attrs_map.get("ip_address")
        or record.get("ip_address")
        or record.get("ip")
    )
    ip_norm = normalize_ip(raw_ip if isinstance(raw_ip, str) else None)
    if ip_norm:
        attributes["net.host.ip"] = ip_norm

    return CanonicalEntity(
        tenant_id=tenant_id,
        source_system="manageengine_sdp",
        external_id=f"manageengine_sdp:ci:{ci_id}",
        entity_type=entity_type,
        name=raw_name,
        attributes=attributes,
    )


def map_sdp_request_to_alert(tenant_id: UUID, record: Mapping[str, Any]) -> CanonicalAlert:
    """Map a ServiceDesk Plus v3 request record (/api/v3/requests) into a CanonicalAlert."""
    req_id = str(record.get("id") or "").strip()
    if not req_id:
        raise ValueError("ServiceDesk Plus request record missing 'id'")

    subject = str(record.get("subject") or f"SDP Request {req_id}").strip()
    raw_priority = _extract_name(record.get("priority")).lower() or "medium"
    severity = _REQUEST_PRIORITY_MAP.get(raw_priority, "warning")

    raw_status = _extract_name(record.get("status")).lower()
    status = "resolved" if raw_status in {"closed", "resolved", "cancelled"} else "firing"

    entity_external_id: str | None = None
    assets = record.get("assets")
    if isinstance(assets, list) and assets:
        first_asset = assets[0]
        if isinstance(first_asset, Mapping) and first_asset.get("id"):
            entity_external_id = f"manageengine_sdp:asset:{first_asset['id']}"
    if entity_external_id is None:
        ci = record.get("ci")
        if isinstance(ci, Mapping) and ci.get("id"):
            entity_external_id = f"manageengine_sdp:ci:{ci['id']}"

    return CanonicalAlert(
        tenant_id=tenant_id,
        source_system="manageengine_sdp",
        external_id=f"manageengine_sdp:request:{req_id}",
        title=subject,
        severity=severity,
        status=status,
        entity_external_id=entity_external_id,
        fired_at=_parse_sdp_time(record.get("created_time")),
        attributes={
            "sdp_request_id": req_id,
            "sdp_priority": raw_priority,
            "sdp_status": raw_status or "open",
        },
    )
