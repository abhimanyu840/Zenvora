"""Canonical OTel-aligned Entity, Relationship, Alert, and Ticket models."""

from __future__ import annotations

import ipaddress
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

AlertSeverity = Literal["info", "warning", "critical"]


def normalize_fqdn(value: str | None) -> str | None:
    """Normalize an FQDN by trimming whitespace, stripping trailing dots, and lowercasing."""
    if value is None:
        return None
    cleaned = value.strip().rstrip(".").lower()
    return cleaned or None


def normalize_short_hostname(value: str | None) -> str | None:
    """Extract and lowercase the short hostname (label before first dot)."""
    fqdn = normalize_fqdn(value)
    if fqdn is None:
        return None
    short = fqdn.split(".", 1)[0].strip()
    return short or None


def is_routable_ip(value: str | None) -> bool:
    """Return True if value parses as an IP address and is not loopback/unspecified."""
    if value is None:
        return False
    cleaned = value.strip()
    if not cleaned:
        return False
    try:
        ip_obj = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        ip_obj = ip_obj.ipv4_mapped
    return not (ip_obj.is_loopback or ip_obj.is_unspecified or ip_obj.is_multicast)


def normalize_ip(value: str | None) -> str | None:
    """Normalize a non-loopback, non-unspecified IP address string."""
    if value is None:
        return None
    cleaned = value.strip()
    if not is_routable_ip(cleaned):
        return None
    return str(ipaddress.ip_address(cleaned))


def _normalize_otel_attributes(attrs: dict[str, Any]) -> dict[str, Any]:
    """Normalize OTel semantic convention attributes on an entity."""
    normalized: dict[str, Any] = dict(attrs)

    if "host.name" in normalized and isinstance(normalized["host.name"], str):
        host_name = normalize_fqdn(normalized["host.name"])
        if host_name is not None:
            normalized["host.name"] = host_name
        else:
            normalized.pop("host.name", None)

    if "host.id" in normalized and isinstance(normalized["host.id"], str):
        host_id = normalized["host.id"].strip()
        if host_id:
            normalized["host.id"] = host_id
        else:
            normalized.pop("host.id", None)

    if "net.host.ip" in normalized:
        raw_ip = normalized["net.host.ip"]
        if isinstance(raw_ip, str):
            ip_norm = normalize_ip(raw_ip)
            if ip_norm is not None:
                normalized["net.host.ip"] = ip_norm
            else:
                normalized.pop("net.host.ip", None)
        elif raw_ip is None:
            normalized.pop("net.host.ip", None)

    if "service.name" in normalized and isinstance(normalized["service.name"], str):
        svc = normalized["service.name"].strip()
        if svc:
            normalized["service.name"] = svc
        else:
            normalized.pop("service.name", None)

    if "cloud.provider" in normalized and isinstance(normalized["cloud.provider"], str):
        provider = normalized["cloud.provider"].strip().lower()
        if provider:
            normalized["cloud.provider"] = provider
        else:
            normalized.pop("cloud.provider", None)

    return normalized


class CanonicalEntity(BaseModel):
    """Canonical OTel-aligned inventory entity."""

    tenant_id: UUID
    source_system: str = Field(min_length=1, max_length=64)
    external_id: str = Field(min_length=1, max_length=256)
    entity_type: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=256)
    attributes: dict[str, Any] = Field(default_factory=dict)
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    source_instance_id: UUID | None = None
    source_type: str | None = Field(default=None, min_length=1, max_length=64)
    source_event_time: datetime | None = None
    observed_time: datetime | None = None
    collected_time: datetime | None = None
    ingested_time: datetime | None = None

    @field_validator("attributes")
    @classmethod
    def _validate_attributes(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _normalize_otel_attributes(value)


class CanonicalRelationship(BaseModel):
    """Canonical directed relationship between two entities."""

    tenant_id: UUID
    source_system: str = Field(min_length=1, max_length=64)
    source_external_id: str = Field(min_length=1, max_length=256)
    target_external_id: str = Field(min_length=1, max_length=256)
    relationship_type: str = Field(min_length=1, max_length=128)
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    attributes: dict[str, Any] = Field(default_factory=dict)
    source_instance_id: UUID | None = None
    source_type: str | None = Field(default=None, min_length=1, max_length=64)
    source_event_time: datetime | None = None
    observed_time: datetime | None = None
    collected_time: datetime | None = None
    ingested_time: datetime | None = None


class CanonicalAlert(BaseModel):
    """Canonical alert firing model."""

    tenant_id: UUID
    source_system: str = Field(min_length=1, max_length=64)
    external_id: str = Field(min_length=1, max_length=256)
    title: str = Field(min_length=1, max_length=512)
    severity: AlertSeverity = "warning"
    status: str = Field(default="firing", min_length=1, max_length=64)
    entity_external_id: str | None = Field(default=None, max_length=256)
    metric_name: str | None = Field(default=None, max_length=256)
    value: float | None = None
    threshold: float | None = None
    fired_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    attributes: dict[str, Any] = Field(default_factory=dict)
    source_instance_id: UUID | None = None
    source_type: str | None = Field(default=None, min_length=1, max_length=64)
    source_event_time: datetime | None = None
    observed_time: datetime | None = None
    collected_time: datetime | None = None
    ingested_time: datetime | None = None


class CanonicalTicket(BaseModel):
    """Canonical ITSM ticket / incident record."""

    tenant_id: UUID
    source_system: str = Field(min_length=1, max_length=64)
    external_id: str = Field(min_length=1, max_length=256)
    title: str = Field(min_length=1, max_length=512)
    status: str = Field(default="open", min_length=1, max_length=64)
    priority: str | None = Field(default=None, max_length=64)
    ci_external_id: str | None = Field(default=None, max_length=256)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    attributes: dict[str, Any] = Field(default_factory=dict)
    source_instance_id: UUID | None = None
    source_type: str | None = Field(default=None, min_length=1, max_length=64)
    source_event_time: datetime | None = None
    observed_time: datetime | None = None
    collected_time: datetime | None = None
    ingested_time: datetime | None = None
