"""5-class connector error taxonomy and non-transient fail-fast classifier (Phase 53)."""

from __future__ import annotations

from typing import Literal

ConnectorErrorClass = Literal[
    "auth_failed",
    "permission_denied",
    "rate_limited",
    "unsupported_op",
    "transient",
]

ALL_ERROR_CLASSES: tuple[ConnectorErrorClass, ...] = (
    "auth_failed",
    "permission_denied",
    "rate_limited",
    "unsupported_op",
    "transient",
)

RETRYABLE_ERROR_CLASSES: frozenset[ConnectorErrorClass] = frozenset(
    {"rate_limited", "transient"}
)

NON_RETRYABLE_ERROR_CLASSES: frozenset[ConnectorErrorClass] = frozenset(
    {"auth_failed", "permission_denied", "unsupported_op"}
)


class ClassifiedConnectorError(RuntimeError):
    """Connector error tagged with one of the 5 canonical error classes."""

    def __init__(
        self,
        message: str,
        *,
        error_class: ConnectorErrorClass,
        status_code: int | None = None,
        source_type: str = "",
        capability: str | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.error_class: ConnectorErrorClass = error_class
        self.status_code = status_code
        self.source_type = source_type
        self.capability = capability

    @property
    def retryable(self) -> bool:
        return is_retryable_error_class(self.error_class)


def is_retryable_error_class(error_class: str) -> bool:
    """Return True strictly for rate_limited and transient error classes."""
    return error_class in RETRYABLE_ERROR_CLASSES


def classify_http_status(
    status_code: int,
    *,
    operation_unsupported: bool = False,
) -> ConnectorErrorClass:
    """Map an HTTP status code to one of the 5 canonical connector error classes."""
    if operation_unsupported:
        return "unsupported_op"
    if status_code == 401:
        return "auth_failed"
    if status_code == 403:
        return "permission_denied"
    if status_code in (404, 405, 501):
        return "unsupported_op"
    if status_code == 429:
        return "rate_limited"
    if status_code in (500, 502, 503, 504) or 500 <= status_code < 600:
        return "transient"
    return "unsupported_op"


def health_status_for_error(error_class: ConnectorErrorClass) -> str:
    """Map a classified connector error to source_instances.health_status."""
    if error_class in ("auth_failed", "permission_denied"):
        return "credential_error"
    if error_class in ("rate_limited", "transient"):
        return "degraded"
    return "healthy"
