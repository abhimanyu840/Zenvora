"""connector-manifest.v1 registry, Draft 2020-12 validator, and capability guard (Phase 53)."""

from __future__ import annotations

import copy
import json
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Any

from connectors.manifests.errors import (
    ALL_ERROR_CLASSES,
    NON_RETRYABLE_ERROR_CLASSES,
    RETRYABLE_ERROR_CLASSES,
    ClassifiedConnectorError,
)

try:
    from jsonschema import Draft202012Validator, FormatChecker
except ImportError:  # pragma: no cover - fallback when jsonschema is absent
    Draft202012Validator = None  # type: ignore[assignment,misc]
    FormatChecker = None  # type: ignore[assignment,misc]

PLATFORM_CATALOG_TENANT_ID = "00000000-0000-0000-0000-000000000000"

SCHEMA_ALLOWED_CAPABILITIES: frozenset[str] = frozenset(
    {
        "inventory_sync",
        "relationship_sync",
        "metric_poll",
        "metric_stream",
        "log_pull",
        "event_pull",
        "alert_webhook_ingest",
        "alert_ack_writeback",
        "alert_resolve_writeback",
        "incremental_checkpoint",
        "full_sync_snapshot",
        "delete_tombstone_feed",
        "backfill_range",
        "topology_l2_l3",
        "topology_san",
        "flow_ingest",
        "autodiscovery_probe",
        "profile_pack_execution",
    }
)

_DEFAULT_ERROR_CLASSIFICATION: dict[str, Any] = {
    "taxonomy": list(ALL_ERROR_CLASSES),
    "retry_policy": {
        "retry_on": ["rate_limited", "transient"],
        "never_retry_on": ["auth_failed", "permission_denied", "unsupported_op"],
        "max_retries": 3,
        "backoff_base_ms": 500,
        "backoff_max_ms": 15000,
    },
}

_BUILTIN_MANIFESTS: dict[str, dict[str, Any]] = {
    "servicenow": {
        "schema_version": "1.0.0",
        "tenant_id": PLATFORM_CATALOG_TENANT_ID,
        "connector_id": "servicenow",
        "source_type": "servicenow",
        "runtime": "python_connector",
        "version": "1.0.0",
        "display_name": "ServiceNow CMDB & ITSM",
        "vendor": "ServiceNow",
        "operating_modes": ["standalone", "aggregation", "coexist_day1"],
        "auth_requirements": {
            "supported_auth_types": ["basic", "oauth2_client_credentials"],
            "secret_ref_required": True,
            "required_permissions": ["cmdb_read", "itil"],
            "validation_probe": {
                "supported": True,
                "checks_permissions": True,
                "probe_description": "GET /api/now/table/cmdb_ci?sysparm_limit=1",
            },
        },
        "capabilities": [
            {"capability": "inventory_sync", "support_level": "supported"},
            {"capability": "relationship_sync", "support_level": "supported"},
            {"capability": "incremental_checkpoint", "support_level": "supported"},
            {"capability": "full_sync_snapshot", "support_level": "supported"},
            {
                "capability": "delete_tombstone_feed",
                "support_level": "conditional",
                "condition": "Requires sys_audit_delete read access on ServiceNow instance",
            },
            {"capability": "alert_ack_writeback", "support_level": "supported"},
            {"capability": "alert_resolve_writeback", "support_level": "supported"},
            {"capability": "metric_poll", "support_level": "unsupported"},
            {"capability": "log_pull", "support_level": "unsupported"},
        ],
        "error_classification": copy.deepcopy(_DEFAULT_ERROR_CLASSIFICATION),
        "limits": {
            "max_concurrent_requests": 8,
            "max_payload_bytes": 8388608,
            "min_poll_interval_seconds": 60,
            "supports_backfill": False,
            "supports_tombstone_delete_feed": True,
        },
    },
    "dynatrace": {
        "schema_version": "1.0.0",
        "tenant_id": PLATFORM_CATALOG_TENANT_ID,
        "connector_id": "dynatrace",
        "source_type": "dynatrace",
        "runtime": "python_connector",
        "version": "1.0.0",
        "display_name": "Dynatrace Entities, Metrics & Problems",
        "vendor": "Dynatrace",
        "operating_modes": ["aggregation", "coexist_day1"],
        "auth_requirements": {
            "supported_auth_types": ["api_token"],
            "secret_ref_required": True,
            "required_permissions": ["entities.read", "metrics.read", "problems.read"],
            "validation_probe": {
                "supported": True,
                "checks_permissions": True,
                "probe_description": "GET /api/v2/entities?pageSize=1",
            },
        },
        "capabilities": [
            {"capability": "inventory_sync", "support_level": "supported"},
            {"capability": "relationship_sync", "support_level": "supported"},
            {"capability": "metric_poll", "support_level": "supported"},
            {"capability": "event_pull", "support_level": "supported"},
            {"capability": "alert_webhook_ingest", "support_level": "supported"},
            {"capability": "incremental_checkpoint", "support_level": "supported"},
            {"capability": "backfill_range", "support_level": "supported"},
            {"capability": "alert_ack_writeback", "support_level": "unsupported"},
        ],
        "error_classification": copy.deepcopy(_DEFAULT_ERROR_CLASSIFICATION),
        "limits": {
            "max_concurrent_requests": 10,
            "max_payload_bytes": 8388608,
            "min_poll_interval_seconds": 60,
            "supports_backfill": True,
            "supports_tombstone_delete_feed": False,
        },
    },
    "manageengine": {
        "schema_version": "1.0.0",
        "tenant_id": PLATFORM_CATALOG_TENANT_ID,
        "connector_id": "manageengine",
        "source_type": "manageengine",
        "runtime": "python_connector",
        "version": "1.0.0",
        "display_name": "ManageEngine OpManager / Applications Manager",
        "vendor": "ManageEngine",
        "operating_modes": ["aggregation", "coexist_day1"],
        "auth_requirements": {
            "supported_auth_types": ["api_token"],
            "secret_ref_required": True,
            "required_permissions": ["device.read", "alarms.read"],
            "validation_probe": {
                "supported": True,
                "checks_permissions": True,
                "probe_description": "GET /api/json/device/listDevices?page=1&rows=1",
            },
        },
        "capabilities": [
            {"capability": "inventory_sync", "support_level": "supported"},
            {"capability": "metric_poll", "support_level": "supported"},
            {"capability": "event_pull", "support_level": "supported"},
            {"capability": "alert_webhook_ingest", "support_level": "supported"},
            {"capability": "full_sync_snapshot", "support_level": "supported"},
            {"capability": "topology_l2_l3", "support_level": "unsupported"},
            {"capability": "delete_tombstone_feed", "support_level": "unsupported"},
        ],
        "error_classification": copy.deepcopy(_DEFAULT_ERROR_CLASSIFICATION),
        "limits": {
            "max_concurrent_requests": 4,
            "max_payload_bytes": 4194304,
            "min_poll_interval_seconds": 60,
            "supports_backfill": False,
            "supports_tombstone_delete_feed": False,
        },
    },
    "readonly_db_allowlisted": {
        "schema_version": "1.0.0",
        "tenant_id": PLATFORM_CATALOG_TENANT_ID,
        "connector_id": "readonly_db_allowlisted",
        "source_type": "readonly_db_allowlisted",
        "runtime": "python_connector",
        "version": "1.0.0",
        "display_name": "Allowlisted Read-Only DB Inventory Adapter",
        "vendor": "Zenvora",
        "operating_modes": ["standalone", "aggregation"],
        "auth_requirements": {
            "supported_auth_types": ["basic", "client_cert"],
            "secret_ref_required": True,
            "required_permissions": ["SELECT ON allowlisted_views"],
            "validation_probe": {
                "supported": True,
                "checks_permissions": True,
                "probe_description": (
                    "Parameterized SELECT against allowlisted view only (arbitrary SQL forbidden)"
                ),
            },
        },
        "capabilities": [
            {"capability": "inventory_sync", "support_level": "supported"},
            {
                "capability": "relationship_sync",
                "support_level": "conditional",
                "condition": "Requires allowlisted relationship view configured in adapter config",
            },
            {"capability": "full_sync_snapshot", "support_level": "supported"},
            {"capability": "alert_ack_writeback", "support_level": "unsupported"},
            {"capability": "alert_resolve_writeback", "support_level": "unsupported"},
        ],
        "error_classification": copy.deepcopy(_DEFAULT_ERROR_CLASSIFICATION),
        "limits": {
            "max_concurrent_requests": 2,
            "max_payload_bytes": 4194304,
            "min_poll_interval_seconds": 300,
            "supports_backfill": False,
            "supports_tombstone_delete_feed": False,
        },
    },
    "csv_file_drop": {
        "schema_version": "1.0.0",
        "tenant_id": PLATFORM_CATALOG_TENANT_ID,
        "connector_id": "csv_file_drop",
        "source_type": "csv_file_drop",
        "runtime": "python_connector",
        "version": "1.0.0",
        "display_name": "Air-Gapped CSV / JSON Inventory Drop",
        "vendor": "Zenvora",
        "operating_modes": ["standalone", "coexist_day1"],
        "auth_requirements": {
            "supported_auth_types": ["none"],
            "secret_ref_required": False,
            "required_permissions": [],
            "validation_probe": {
                "supported": True,
                "checks_permissions": False,
                "probe_description": "Validates CSV header mapping and bounded row count",
            },
        },
        "capabilities": [
            {"capability": "inventory_sync", "support_level": "supported"},
            {"capability": "full_sync_snapshot", "support_level": "supported"},
            {"capability": "relationship_sync", "support_level": "unsupported"},
            {"capability": "metric_poll", "support_level": "unsupported"},
        ],
        "error_classification": copy.deepcopy(_DEFAULT_ERROR_CLASSIFICATION),
        "limits": {
            "max_concurrent_requests": 1,
            "max_payload_bytes": 8388608,
            "min_poll_interval_seconds": 60,
            "supports_backfill": False,
            "supports_tombstone_delete_feed": False,
        },
    },
    "cmdb_generic_api": {
        "schema_version": "1.0.0",
        "tenant_id": PLATFORM_CATALOG_TENANT_ID,
        "connector_id": "cmdb_generic_api",
        "source_type": "cmdb_generic_api",
        "runtime": "python_connector",
        "version": "1.0.0",
        "display_name": "Generic REST CMDB Inventory Adapter",
        "vendor": "Generic",
        "operating_modes": ["aggregation", "coexist_day1"],
        "auth_requirements": {
            "supported_auth_types": ["api_token", "basic", "oauth2_client_credentials"],
            "secret_ref_required": True,
            "required_permissions": ["cmdb.read"],
            "validation_probe": {
                "supported": True,
                "checks_permissions": True,
                "probe_description": "HTTP GET against configured read endpoint with SSRF check",
            },
        },
        "capabilities": [
            {"capability": "inventory_sync", "support_level": "supported"},
            {
                "capability": "relationship_sync",
                "support_level": "conditional",
                "condition": "Requires relationships endpoint configured in adapter config",
            },
            {"capability": "full_sync_snapshot", "support_level": "supported"},
            {"capability": "metric_poll", "support_level": "unsupported"},
        ],
        "error_classification": copy.deepcopy(_DEFAULT_ERROR_CLASSIFICATION),
        "limits": {
            "max_concurrent_requests": 4,
            "max_payload_bytes": 4194304,
            "min_poll_interval_seconds": 120,
            "supports_backfill": False,
            "supports_tombstone_delete_feed": False,
        },
    },
}


def _schema_path() -> Path:
    return (
        Path(__file__).resolve().parents[2]
        / "contracts"
        / "v1"
        / "connector-manifest.v1.schema.json"
    )


@lru_cache(maxsize=1)
def _load_schema() -> dict[str, Any]:
    return json.loads(_schema_path().read_text(encoding="utf-8"))


def _build_format_checker() -> Any:
    if FormatChecker is None:
        return None
    checker = FormatChecker()

    @checker.checks("uuid", ValueError)
    def _check_uuid(value: object) -> bool:
        if not isinstance(value, str):
            return True
        parsed = uuid.UUID(value)
        return str(parsed) == value.lower()

    return checker


def _structural_validate(payload: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    required = (
        "schema_version",
        "tenant_id",
        "connector_id",
        "source_type",
        "runtime",
        "version",
        "display_name",
        "auth_requirements",
        "capabilities",
        "error_classification",
        "limits",
    )
    for key in required:
        if key not in payload:
            errors.append(f"<root>: '{key}' is a required property")
    if payload.get("schema_version") != "1.0.0":
        errors.append("schema_version: must equal '1.0.0'")
    caps = payload.get("capabilities")
    if not isinstance(caps, list) or not caps:
        errors.append("capabilities: must be a non-empty array")
    else:
        for idx, item in enumerate(caps):
            if not isinstance(item, dict):
                errors.append(f"capabilities.{idx}: must be an object")
                continue
            cap_name = item.get("capability")
            if cap_name not in SCHEMA_ALLOWED_CAPABILITIES:
                errors.append(
                    f"capabilities.{idx}.capability: '{cap_name}' is not in schema-allowed enum"
                )
            level = item.get("support_level")
            if level not in ("supported", "unsupported", "conditional"):
                errors.append(f"capabilities.{idx}.support_level: invalid value '{level}'")
            if level == "conditional" and not item.get("condition"):
                errors.append(
                    f"capabilities.{idx}.condition: required when support_level is conditional"
                )
    err_cls = payload.get("error_classification")
    if isinstance(err_cls, dict):
        taxonomy = err_cls.get("taxonomy")
        if not isinstance(taxonomy, list) or set(taxonomy) != set(ALL_ERROR_CLASSES):
            errors.append(
                "error_classification.taxonomy: must contain all 5 canonical error classes"
            )
        retry_policy = err_cls.get("retry_policy")
        if isinstance(retry_policy, dict):
            retry_on = set(retry_policy.get("retry_on", []))
            never_retry_on = set(retry_policy.get("never_retry_on", []))
            if not retry_on.issubset(RETRYABLE_ERROR_CLASSES):
                errors.append(
                    "error_classification.retry_policy.retry_on: "
                    "only rate_limited/transient allowed"
                )
            if not never_retry_on.issubset(NON_RETRYABLE_ERROR_CLASSES):
                errors.append(
                    "error_classification.retry_policy.never_retry_on: invalid error class"
                )
    return errors


def validate_manifest_dict(payload: dict[str, Any]) -> list[str]:
    """Validate a connector-manifest.v1 payload against the Draft 2020-12 JSON Schema."""
    if not isinstance(payload, dict):
        return ["<root>: manifest payload must be a JSON object"]
    if Draft202012Validator is not None:
        schema = _load_schema()
        validator = Draft202012Validator(schema, format_checker=_build_format_checker())
        schema_errors = [
            f"{'.'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
            for err in sorted(validator.iter_errors(payload), key=lambda e: list(e.absolute_path))
        ]
        if schema_errors:
            return schema_errors
    return _structural_validate(payload)


class ConnectorManifestRegistry:
    """In-memory registry for built-in connector-manifest.v1 documents."""

    def __init__(self) -> None:
        self._manifests: dict[str, dict[str, Any]] = {}
        for connector_id, manifest in _BUILTIN_MANIFESTS.items():
            errs = validate_manifest_dict(manifest)
            if errs:
                raise ValueError(
                    f"Built-in connector manifest '{connector_id}' failed schema validation: {errs}"
                )
            self._manifests[connector_id] = copy.deepcopy(manifest)

    def list_manifests(self) -> list[dict[str, Any]]:
        return [copy.deepcopy(self._manifests[k]) for k in sorted(self._manifests)]

    def get_manifest(self, connector_id: str) -> dict[str, Any]:
        if connector_id not in self._manifests:
            raise KeyError(f"Unknown connector manifest: {connector_id}")
        return copy.deepcopy(self._manifests[connector_id])

    def assert_capability_supported(
        self,
        connector_id: str,
        capability: str,
        *,
        manifest: dict[str, Any] | None = None,
        cmdb_writeback_opted_in: bool = False,
    ) -> dict[str, Any]:
        resolved = (
            copy.deepcopy(manifest)
            if manifest is not None
            else self.get_manifest(connector_id)
        )
        source_type = str(resolved.get("source_type") or connector_id)

        # cmdb_writeback is intentionally NOT part of connector-manifest.v1 capabilities[];
        # it is gated via explicit adapter.mode='authoritative_sync' opt-in + admin RBAC.
        if capability == "cmdb_writeback":
            if not cmdb_writeback_opted_in:
                raise ClassifiedConnectorError(
                    f"Connector '{connector_id}' does not permit cmdb_writeback "
                    "without explicit authoritative_sync opt-in",
                    error_class="unsupported_op",
                    status_code=501,
                    source_type=source_type,
                    capability=capability,
                )
            return {"capability": "cmdb_writeback", "support_level": "conditional"}

        for entry in resolved.get("capabilities", []):
            if entry.get("capability") == capability:
                level = entry.get("support_level")
                if level == "unsupported":
                    raise ClassifiedConnectorError(
                        f"Connector '{connector_id}' does not support capability '{capability}'",
                        error_class="unsupported_op",
                        status_code=501,
                        source_type=source_type,
                        capability=capability,
                    )
                return copy.deepcopy(entry)

        raise ClassifiedConnectorError(
            f"Connector '{connector_id}' does not declare capability '{capability}'",
            error_class="unsupported_op",
            status_code=501,
            source_type=source_type,
            capability=capability,
        )


_DEFAULT_REGISTRY = ConnectorManifestRegistry()


def list_manifests() -> list[dict[str, Any]]:
    return _DEFAULT_REGISTRY.list_manifests()


def get_manifest(connector_id: str) -> dict[str, Any]:
    return _DEFAULT_REGISTRY.get_manifest(connector_id)


def assert_capability_supported(
    connector_id: str,
    capability: str,
    *,
    manifest: dict[str, Any] | None = None,
    cmdb_writeback_opted_in: bool = False,
) -> dict[str, Any]:
    return _DEFAULT_REGISTRY.assert_capability_supported(
        connector_id,
        capability,
        manifest=manifest,
        cmdb_writeback_opted_in=cmdb_writeback_opted_in,
    )
