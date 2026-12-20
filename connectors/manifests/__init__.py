"""Connector capability manifests and 5-class error taxonomy (Phase 53)."""

from connectors.manifests.errors import (
    ALL_ERROR_CLASSES,
    NON_RETRYABLE_ERROR_CLASSES,
    RETRYABLE_ERROR_CLASSES,
    ClassifiedConnectorError,
    ConnectorErrorClass,
    classify_http_status,
    health_status_for_error,
    is_retryable_error_class,
)
from connectors.manifests.registry import (
    PLATFORM_CATALOG_TENANT_ID,
    SCHEMA_ALLOWED_CAPABILITIES,
    ConnectorManifestRegistry,
    assert_capability_supported,
    get_manifest,
    list_manifests,
    validate_manifest_dict,
)

__all__ = [
    "ALL_ERROR_CLASSES",
    "ClassifiedConnectorError",
    "ConnectorErrorClass",
    "ConnectorManifestRegistry",
    "NON_RETRYABLE_ERROR_CLASSES",
    "PLATFORM_CATALOG_TENANT_ID",
    "RETRYABLE_ERROR_CLASSES",
    "SCHEMA_ALLOWED_CAPABILITIES",
    "assert_capability_supported",
    "classify_http_status",
    "get_manifest",
    "health_status_for_error",
    "is_retryable_error_class",
    "list_manifests",
    "validate_manifest_dict",
]
