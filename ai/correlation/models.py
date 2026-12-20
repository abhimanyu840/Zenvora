"""Canonical Pydantic v2 contracts for Stateful AlertEvent and Open-Box Correlation Policy."""

from __future__ import annotations

import json
from collections.abc import Mapping
from datetime import datetime
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, field_validator

_SECRET_KEY_SUBSTRINGS: tuple[str, ...] = (
    "token",
    "secret",
    "password",
    "api_key",
    "apikey",
    "authorization",
)

AlertStatus = Literal["firing", "acknowledged", "suppressed", "resolved", "auto_closed"]
AlertSeverity = Literal["info", "warning", "minor", "major", "critical", "cleared"]
FlappingState = Literal["stable", "flapping", "recovered"]
SuppressionReason = Literal[
    "maintenance_window",
    "flapping_dampened",
    "parent_down",
    "deduplicated",
    "manual_silence",
]
CorrelationReason = Literal[
    "root_alert",
    "same_host_window",
    "tag_equality_window",
    "time_window_k_hop",
    "tag_and_topology_window",
    "parent_down_grouped",
]
MatchMode = Literal[
    "topology_only",
    "tags_only",
    "tags_and_topology",
    "tags_or_topology",
]
FingerprintField = Literal[
    "source_instance_id",
    "external_alert_id",
    "entity_id",
    "host_id",
    "rule_id",
    "metric_name",
]
ProvenanceKind = Literal["observed", "imported", "inferred", "manual"]


def _truncate_utf8(value: str, max_bytes: int) -> str:
    if max_bytes <= 0:
        return ""
    encoded = value.encode("utf-8")
    if len(encoded) <= max_bytes:
        return value
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def _is_secret_key(key: str) -> bool:
    lowered = key.lower()
    return any(sub in lowered for sub in _SECRET_KEY_SUBSTRINGS)


def _redact_value(value: Any) -> Any:
    if isinstance(value, Mapping):
        redacted: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if _is_secret_key(key_str):
                redacted[key_str] = "[REDACTED]"
            else:
                redacted[key_str] = _redact_value(v)
        return redacted
    if isinstance(value, list):
        return [_redact_value(item) for item in value]
    if isinstance(value, tuple):
        return [_redact_value(item) for item in value]
    return value


def redact_and_bound_payload(raw_payload: Any, max_bytes: int = 16384) -> str:
    """Recursively redact sensitive keys and cap serialized JSON at <= max_bytes UTF-8 bytes."""
    if max_bytes <= 0:
        return ""

    sanitized = _redact_value(raw_payload)
    serialized = json.dumps(
        sanitized,
        separators=(",", ":"),
        ensure_ascii=False,
        sort_keys=True,
        default=str,
    )
    encoded = serialized.encode("utf-8")
    if len(encoded) <= max_bytes:
        return serialized

    envelope_overhead = len(
        json.dumps(
            {"_truncated": True, "original_bytes": len(encoded), "preview": ""},
            separators=(",", ":"),
        ).encode("utf-8")
    )
    if max_bytes <= envelope_overhead + 8:
        return _truncate_utf8(serialized, max_bytes)

    budget = max_bytes - envelope_overhead - 16
    preview = _truncate_utf8(serialized, max(budget, 0))
    wrapped = json.dumps(
        {
            "_truncated": True,
            "original_bytes": len(encoded),
            "preview": preview,
        },
        separators=(",", ":"),
        ensure_ascii=False,
    )
    while len(wrapped.encode("utf-8")) > max_bytes and len(preview) > 0:
        preview = preview[: max(len(preview) - 64, 0)]
        wrapped = json.dumps(
            {
                "_truncated": True,
                "original_bytes": len(encoded),
                "preview": preview,
            },
            separators=(",", ":"),
            ensure_ascii=False,
        )
    if len(wrapped.encode("utf-8")) > max_bytes:
        return _truncate_utf8(wrapped, max_bytes)
    return wrapped


def bound_labels(
    raw_labels: Mapping[str, Any] | None,
    max_keys: int = 16,
    max_val_bytes: int = 128,
) -> dict[str, str]:
    """Cap labels at <= max_keys entries and <= max_val_bytes UTF-8 bytes per value."""
    if not raw_labels or max_keys <= 0:
        return {}
    bounded: dict[str, str] = {}
    for raw_key, raw_val in raw_labels.items():
        if len(bounded) >= max_keys:
            break
        key = _truncate_utf8(str(raw_key).strip(), 128)
        if not key:
            continue
        if raw_val is None:
            continue
        val_str = raw_val if isinstance(raw_val, str) else str(raw_val)
        bounded[key] = _truncate_utf8(val_str.strip(), max_val_bytes)
    return bounded


class SuppressionState(BaseModel):
    """Suppression state attached to a stateful AlertEvent."""

    model_config = ConfigDict(extra="forbid")

    suppressed: bool = False
    reason: SuppressionReason | None = None
    suppressed_by_entity_id: UUID | None = None
    maintenance_window_id: UUID | None = None
    suppressed_until: datetime | None = None


class AlertEnrichment(BaseModel):
    """Bounded entity/CMDB enrichment metadata on an AlertEvent."""

    model_config = ConfigDict(extra="forbid")

    labels: dict[str, str] = Field(default_factory=dict, max_length=16)
    owner_team: str | None = Field(default=None, max_length=128)
    business_service: str | None = Field(default=None, max_length=160)
    site_id: str | None = Field(default=None, max_length=128)
    environment: str | None = Field(default=None, max_length=64)
    enrichment_source_ids: list[UUID] = Field(default_factory=list, max_length=16)

    @field_validator("labels")
    @classmethod
    def _validate_labels(cls, value: dict[str, str]) -> dict[str, str]:
        if len(value) > 16:
            raise ValueError("enrichment.labels cannot exceed 16 keys")
        for k, v in value.items():
            if len(v.encode("utf-8")) > 128:
                raise ValueError(f"enrichment.labels[{k!r}] exceeds 128 UTF-8 bytes")
        return value


class CorrelationExplanation(BaseModel):
    """Mandatory deterministic open-box audit explanation for incident correlation."""

    model_config = ConfigDict(extra="forbid")

    rule_id: str = Field(min_length=1, max_length=128)
    rule_version: str = Field(min_length=1, max_length=32)
    matched_tags: list[str] = Field(default_factory=list, max_length=16)
    hop_distance: int = Field(ge=0, le=6)
    window_seconds: int = Field(ge=1, le=86400)
    reason: CorrelationReason
    matched_entity_path: list[UUID] = Field(default_factory=list, max_length=8)

    @field_validator("matched_tags")
    @classmethod
    def _validate_matched_tags(cls, value: list[str]) -> list[str]:
        for tag in value:
            if len(tag) > 128:
                raise ValueError("matched_tags entry exceeds 128 characters")
        return value


class AlertTimestamps(BaseModel):
    """Canonical four-timestamp audit envelope."""

    model_config = ConfigDict(extra="forbid")

    source_event_time: datetime | None = None
    observed_time: datetime
    collected_time: datetime
    ingested_time: datetime


class AlertEvent(BaseModel):
    """Canonical Zenvora Stateful AlertEvent v1."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0.0"] = "1.0.0"
    tenant_id: UUID
    source_instance_id: UUID
    alert_event_id: UUID
    fingerprint: str = Field(min_length=1, max_length=256)
    external_alert_id: str = Field(min_length=1, max_length=256)
    source_type: str | None = Field(default=None, min_length=1, max_length=64)
    entity_id: UUID | None = None
    host_id: str | None = Field(default=None, max_length=256)
    rule_id: str | None = Field(default=None, max_length=128)
    metric_name: str | None = Field(default=None, max_length=256)
    metric_value: float | None = None
    threshold: float | None = None
    status: AlertStatus
    severity: AlertSeverity
    original_severity: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=512)
    summary: str | None = Field(default=None, max_length=4096)
    dedup_count: int = Field(default=1, ge=1)
    flapping_state: FlappingState = "stable"
    suppression_state: SuppressionState
    enrichment: AlertEnrichment = Field(default_factory=AlertEnrichment)
    incident_id: UUID | None = None
    correlation_explanation: CorrelationExplanation | None = None
    timestamps: AlertTimestamps
    original_payload_json: str = Field(max_length=16384)

    @field_validator("original_payload_json")
    @classmethod
    def _validate_payload_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 16384:
            raise ValueError("original_payload_json exceeds 16384 UTF-8 bytes")
        return value


class DeduplicationPolicy(BaseModel):
    """Fingerprint deduplication configuration."""

    model_config = ConfigDict(extra="forbid")

    fingerprint_fields: list[FingerprintField] = Field(min_length=1, max_length=8)
    reopen_window_seconds: int = Field(ge=0, le=86400)

    @field_validator("fingerprint_fields")
    @classmethod
    def _unique_fields(cls, value: list[FingerprintField]) -> list[FingerprintField]:
        if len(set(value)) != len(value):
            raise ValueError("fingerprint_fields must contain unique items")
        return value


class EnrichmentPolicy(BaseModel):
    """Entity and CMDB tag enrichment configuration."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    attach_entity_labels: bool = True
    attach_optional_cmdb_tags: bool = False
    max_labels: int = Field(default=16, ge=0, le=16)
    copied_tag_keys: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("copied_tag_keys")
    @classmethod
    def _validate_copied_tag_keys(cls, value: list[str]) -> list[str]:
        for item in value:
            if not (1 <= len(item) <= 64):
                raise ValueError("copied_tag_keys items must be 1..64 characters")
        return value


class FlappingPolicy(BaseModel):
    """Flapping transition dampening thresholds."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    window_seconds: int = Field(default=300, ge=60, le=3600)
    enter_transition_count: int = Field(default=6, ge=2, le=50)
    exit_stable_seconds: int = Field(default=600, ge=60, le=7200)


class MaintenanceWindowCheckPolicy(BaseModel):
    """Maintenance window suppression thresholds."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    suppress_severity_max: Literal["info", "warning", "minor", "major", "critical"] = "major"


class ParentDownPolicy(BaseModel):
    """Parent-down topology suppression configuration."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    max_parent_hops: int = Field(default=2, ge=1, le=4)
    min_edge_confidence: float = Field(default=0.5, ge=0.0, le=1.0)
    relationship_types: list[str] = Field(min_length=1, max_length=32)

    @field_validator("relationship_types")
    @classmethod
    def _validate_relationship_types(cls, value: list[str]) -> list[str]:
        for item in value:
            if not (1 <= len(item) <= 64):
                raise ValueError("relationship_types items must be 1..64 characters")
        return value


class SuppressionPolicy(BaseModel):
    """Storm suppression rules (flapping, maintenance, parent-down)."""

    model_config = ConfigDict(extra="forbid")

    flapping: FlappingPolicy
    maintenance_window_check: MaintenanceWindowCheckPolicy
    parent_down: ParentDownPolicy


class CorrelationRule(BaseModel):
    """Single deterministic open-box correlation rule."""

    model_config = ConfigDict(extra="forbid")

    rule_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,127}$")
    description: str | None = Field(default=None, max_length=512)
    priority: int = Field(ge=1, le=1000)
    enabled: bool = True
    window_seconds: int = Field(ge=30, le=86400)
    max_hops: int = Field(ge=0, le=4)
    equality_tags: list[str] = Field(default_factory=list, max_length=8)
    match_mode: MatchMode
    min_edge_confidence: float = Field(ge=0.0, le=1.0)
    preferred_provenance_kinds: list[ProvenanceKind] | None = Field(default=None, max_length=4)
    max_alerts_per_incident: int = Field(ge=2, le=10000)

    @field_validator("equality_tags")
    @classmethod
    def _validate_equality_tags(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("equality_tags must contain unique items")
        for item in value:
            if not (1 <= len(item) <= 64):
                raise ValueError("equality_tags items must be 1..64 characters")
        return value

    @field_validator("preferred_provenance_kinds")
    @classmethod
    def _validate_provenance_kinds(
        cls, value: list[ProvenanceKind] | None
    ) -> list[ProvenanceKind] | None:
        if value is not None and len(set(value)) != len(value):
            raise ValueError("preferred_provenance_kinds must contain unique items")
        return value


class AuditPolicy(BaseModel):
    """Mandatory deterministic audit guarantees (zero LLM dependency)."""

    model_config = ConfigDict(extra="forbid")

    require_explanation: Literal[True] = True
    llm_enabled: Literal[False] = False
    updated_by: str | None = Field(default=None, max_length=160)
    updated_at: datetime | None = None


class OpenBoxCorrelationPolicy(BaseModel):
    """Canonical Zenvora Deterministic Open-Box Correlation Policy v1."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0.0"] = "1.0.0"
    tenant_id: UUID
    policy_id: UUID
    version: str = Field(pattern=r"^[0-9]+\.[0-9]+\.[0-9]+$")
    name: str = Field(min_length=1, max_length=160)
    enabled: bool = True
    deduplication: DeduplicationPolicy
    enrichment: EnrichmentPolicy
    suppression: SuppressionPolicy
    correlation_rules: list[CorrelationRule] = Field(min_length=1, max_length=64)
    audit: AuditPolicy = Field(default_factory=AuditPolicy)


class WebhookContext(BaseModel):
    """Trusted server-side context for an incoming 3rd-party alert webhook."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: UUID
    source_instance_id: UUID
    endpoint_id: UUID
    source_type: str = Field(min_length=1, max_length=64)
    collected_time: datetime | None = None
    ingested_time: datetime | None = None


class NormalizedAlertInput(BaseModel):
    """Normalized vendor alert ready for stateful deduplication, suppression, and correlation."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: UUID
    source_instance_id: UUID
    endpoint_id: UUID | None = None
    source_type: str = Field(min_length=1, max_length=64)
    external_alert_id: str = Field(min_length=1, max_length=256)
    fingerprint: str | None = Field(default=None, min_length=1, max_length=256)
    status: AlertStatus = "firing"
    severity: AlertSeverity = "warning"
    original_severity: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=512)
    summary: str | None = Field(default=None, max_length=4096)
    host_id: str | None = Field(default=None, max_length=256)
    entity_hint: str | None = Field(default=None, max_length=256)
    ip_hint: str | None = Field(default=None, max_length=64)
    rule_id: str | None = Field(default=None, max_length=128)
    metric_name: str | None = Field(default=None, max_length=256)
    metric_value: float | None = None
    threshold: float | None = None
    labels: dict[str, str] = Field(default_factory=dict)
    timestamps: AlertTimestamps
    original_payload_json: str = Field(max_length=16384)

    @field_validator("labels")
    @classmethod
    def _validate_labels(cls, value: dict[str, str]) -> dict[str, str]:
        if len(value) > 16:
            raise ValueError("labels cannot exceed 16 keys")
        for k, v in value.items():
            if len(v.encode("utf-8")) > 128:
                raise ValueError(f"labels[{k!r}] exceeds 128 UTF-8 bytes")
        return value

    @field_validator("original_payload_json")
    @classmethod
    def _validate_payload_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 16384:
            raise ValueError("original_payload_json exceeds 16384 UTF-8 bytes")
        return value


def default_open_box_policy(tenant_id: UUID | str) -> OpenBoxCorrelationPolicy:
    """Return conservative default Open-Box policy matching existing engine.py behavior."""
    tenant_uuid = tenant_id if isinstance(tenant_id, UUID) else UUID(str(tenant_id))
    policy_uuid = uuid5(NAMESPACE_URL, f"zenvora:open-box-policy:{tenant_uuid}")
    return OpenBoxCorrelationPolicy(
        schema_version="1.0.0",
        tenant_id=tenant_uuid,
        policy_id=policy_uuid,
        version="1.0.0",
        name="Default Deterministic Open-Box Policy",
        enabled=True,
        deduplication=DeduplicationPolicy(
            fingerprint_fields=["source_instance_id", "external_alert_id"],
            reopen_window_seconds=300,
        ),
        enrichment=EnrichmentPolicy(
            enabled=True,
            attach_entity_labels=True,
            attach_optional_cmdb_tags=False,
            max_labels=16,
            copied_tag_keys=[],
        ),
        suppression=SuppressionPolicy(
            flapping=FlappingPolicy(
                enabled=True,
                window_seconds=300,
                enter_transition_count=6,
                exit_stable_seconds=600,
            ),
            maintenance_window_check=MaintenanceWindowCheckPolicy(
                enabled=True,
                suppress_severity_max="major",
            ),
            parent_down=ParentDownPolicy(
                enabled=True,
                max_parent_hops=2,
                min_edge_confidence=0.5,
                relationship_types=["runs_on", "depends_on", "hosted_on", "contains"],
            ),
        ),
        correlation_rules=[
            CorrelationRule(
                rule_id="default-topology-5m-2hop",
                description="Conservative 5-minute 2-hop topology correlation matching engine.py",
                priority=100,
                enabled=True,
                window_seconds=300,
                max_hops=2,
                equality_tags=[],
                match_mode="topology_only",
                min_edge_confidence=0.0,
                max_alerts_per_incident=500,
            )
        ],
        audit=AuditPolicy(require_explanation=True, llm_enabled=False),
    )
