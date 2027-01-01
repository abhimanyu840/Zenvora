# [HUMAN REVIEW] Outbound HTTP connector with auth headers and fail-closed SSRF pinning.
# Requires human security review before merge (AGENTS.md security gate).
"""Async Jira Cloud / Data Center outbound client with fail-closed SSRF pinning."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from typing import Any, Literal
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, Field

from connectors.manifests.errors import (
    RETRYABLE_ERROR_CLASSES,
    ClassifiedConnectorError,
    ConnectorErrorClass,
    classify_http_status,
)

logger = logging.getLogger("zenvora.connectors.jira")

_ISSUE_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]*-[0-9]+$")
_NON_RETRYABLE_POST_STATUSES = frozenset({502, 504})
_AUTH_HEADER_RE = re.compile(r"(?i)(authorization\s*[:=]\s*)(?:basic|bearer)\s+[^\s,;]+")
_USERINFO_RE = re.compile(r"(?i)(https?)://[^/@\s]+@")


def _scrub_secrets(text: str, secrets: tuple[str, ...]) -> str:
    """Redact known secrets, Authorization headers, and URL userinfo from error text."""
    cleaned = text or ""
    for secret in secrets:
        if secret:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    cleaned = _AUTH_HEADER_RE.sub(r"\1[REDACTED]", cleaned)
    cleaned = _USERINFO_RE.sub(r"\1://[REDACTED]@", cleaned)
    return cleaned


class JiraClientError(ClassifiedConnectorError):
    """Raised when Jira API requests or SSRF validation fail.

    Error messages are sanitized to never contain tokens or raw Authorization headers.
    """

    def __init__(
        self,
        message: str,
        *,
        error_class: ConnectorErrorClass = "transient",
        status_code: int | None = None,
        capability: str | None = None,
        secrets: tuple[str, ...] = (),
    ) -> None:
        safe_message = _scrub_secrets(message, secrets)
        super().__init__(
            safe_message,
            error_class=error_class,
            status_code=status_code,
            source_type="jira",
            capability=capability,
        )


def _validate_and_pin_base_url(
    url: str,
    *,
    allow_private: bool,
    secrets: tuple[str, ...] = (),
) -> Any:
    """Fail-closed SSRF guard delegating exclusively to app.ssrf.

    Never falls back to an inline IP validator; raises JiraClientError if app.ssrf
    cannot be imported or rejects the target URL.
    """
    try:
        from app.ssrf import (  # type: ignore[import-not-found]
            SSRFValidationError,
            resolve_and_pin_url,
            validate_webhook_url,
        )
    except ImportError as exc:
        raise JiraClientError(
            "Fail-closed SSRF guard unavailable: app.ssrf could not be imported",
            error_class="unsupported_op",
            secrets=secrets,
        ) from exc

    try:
        validated_url = validate_webhook_url(url, allow_private=allow_private)
        return resolve_and_pin_url(validated_url, allow_private=allow_private)
    except SSRFValidationError as exc:
        raise JiraClientError(
            f"Jira target URL failed SSRF validation: {exc}",
            error_class="permission_denied",
            secrets=secrets,
        ) from exc


class JiraConfig(BaseModel):
    """Configuration for outbound Jira Cloud or Data Center issue creation."""

    base_url: str = Field(min_length=1)
    project_key: str = Field(min_length=1)
    issue_type: str = "Task"
    deployment_mode: Literal["cloud", "datacenter"] = "cloud"
    email: str | None = None
    api_token: str | None = Field(default=None, repr=False)
    bearer_token: str | None = Field(default=None, repr=False)
    allow_private: bool = False
    timeout_seconds: float = Field(default=10.0, gt=0.0, le=120.0)
    max_retries: int = Field(default=3, ge=0, le=10)
    total_deadline_seconds: float = Field(default=30.0, gt=0.0, le=300.0)


class JiraClient:
    """Async outbound client for Jira Cloud (/rest/api/3) and Data Center (/rest/api/2).

    Automated inbound status sync and transition_issue are deferred out of Phase 20.
    """

    def __init__(
        self,
        config: JiraConfig,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        monotonic_fn: Callable[[], float] | None = None,
    ) -> None:
        self.config = config
        self._secrets: tuple[str, ...] = tuple(
            s for s in (config.api_token, config.bearer_token) if s
        )
        self._pinned = _validate_and_pin_base_url(
            config.base_url,
            allow_private=config.allow_private,
            secrets=self._secrets,
        )
        self._base_url = self._pinned.url.rstrip("/")
        self._api_prefix = (
            "/rest/api/3" if config.deployment_mode == "cloud" else "/rest/api/2"
        )
        self._transport = transport
        self._sleep = sleep_fn or asyncio.sleep
        self._monotonic = monotonic_fn or time.monotonic
        self._client: httpx.AsyncClient | None = None

    def _build_client_base_url_and_headers(self) -> tuple[str, dict[str, str]]:
        """Build httpx base_url and headers, using pinned IP when using live sockets."""
        headers: dict[str, str] = {
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        if self._transport is not None:
            return f"{self._base_url}/", headers

        parsed = urlparse(self._base_url)
        host = self._pinned.hostname
        if parsed.port is not None:
            headers["Host"] = f"{host}:{parsed.port}"
        else:
            headers["Host"] = host

        pinned_ip = self._pinned.pinned_ip
        host_literal = f"[{pinned_ip}]" if ":" in pinned_ip else pinned_ip
        path = (parsed.path or "").rstrip("/")
        return f"{self._pinned.scheme}://{host_literal}:{self._pinned.port}{path}/", headers

    def _build_auth(self, headers: dict[str, str]) -> tuple[str, str] | None:
        """Configure Cloud Basic auth or Data Center Bearer auth."""
        if self.config.deployment_mode == "cloud":
            if not self.config.email or not self.config.api_token:
                raise JiraClientError(
                    "Jira Cloud mode requires both email and api_token",
                    error_class="auth_failed",
                    secrets=self._secrets,
                )
            return (self.config.email, self.config.api_token)

        if not self.config.bearer_token:
            raise JiraClientError(
                "Jira Data Center mode requires bearer_token",
                error_class="auth_failed",
                secrets=self._secrets,
            )
        headers["Authorization"] = f"Bearer {self.config.bearer_token}"
        return None

    async def __aenter__(self) -> JiraClient:
        base_url, headers = self._build_client_base_url_and_headers()
        auth = self._build_auth(headers)
        self._client = httpx.AsyncClient(
            base_url=base_url,
            headers=headers,
            auth=auth,
            timeout=self.config.timeout_seconds,
            transport=self._transport,
        )
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _request_extensions(self) -> dict[str, Any] | None:
        if self._transport is None and self._pinned.scheme == "https":
            return {"sni_hostname": self._pinned.hostname}
        return None

    def _compute_retry_delay(
        self,
        response: httpx.Response | None,
        attempt: int,
        remaining: float,
    ) -> float | None:
        if remaining <= 0.0:
            return None
        base_delay: float | None = None
        if response is not None:
            raw_retry_after = response.headers.get("Retry-After")
            if raw_retry_after is not None:
                try:
                    parsed = float(raw_retry_after.strip())
                    if parsed >= 0.0:
                        base_delay = parsed
                except ValueError:
                    base_delay = None
        if base_delay is None:
            base_delay = 0.5 * (2**attempt)
        if base_delay >= remaining:
            return None
        return min(base_delay, remaining)

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if self._client is None:
            raise RuntimeError("JiraClient must be used as an async context manager")

        deadline = self._monotonic() + self.config.total_deadline_seconds
        extensions = self._request_extensions()
        is_post = method.upper() == "POST"

        for attempt in range(self.config.max_retries + 1):
            remaining = deadline - self._monotonic()
            if attempt > 0 and remaining <= 0.0:
                raise JiraClientError(
                    f"Jira request {method} {path} exceeded total deadline",
                    error_class="transient",
                    secrets=self._secrets,
                )

            try:
                response = await self._client.request(
                    method,
                    path.lstrip("/"),
                    json=json_body,
                    extensions=extensions,
                )
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                if is_post or attempt >= self.config.max_retries:
                    raise JiraClientError(
                        f"Jira transport error on {method} {path}: {exc}",
                        error_class="transient",
                        secrets=self._secrets,
                    ) from exc
                delay = self._compute_retry_delay(
                    None, attempt, deadline - self._monotonic()
                )
                if delay is None:
                    raise JiraClientError(
                        f"Jira transport error on {method} {path}: deadline exhausted",
                        error_class="transient",
                        secrets=self._secrets,
                    ) from exc
                await self._sleep(delay)
                continue

            if response.status_code >= 400:
                error_class = classify_http_status(response.status_code)
                no_retry_post = is_post and response.status_code in _NON_RETRYABLE_POST_STATUSES
                if (
                    no_retry_post
                    or error_class not in RETRYABLE_ERROR_CLASSES
                    or attempt >= self.config.max_retries
                ):
                    raise JiraClientError(
                        f"Jira HTTP {response.status_code} on {method} {path}",
                        error_class=error_class,
                        status_code=response.status_code,
                        secrets=self._secrets,
                    )
                delay = self._compute_retry_delay(
                    response, attempt, deadline - self._monotonic()
                )
                if delay is None:
                    raise JiraClientError(
                        f"Jira HTTP {response.status_code} on {method} {path}: "
                        "total deadline exhausted",
                        error_class=error_class,
                        status_code=response.status_code,
                        secrets=self._secrets,
                    )
                logger.warning(
                    "Jira HTTP %d on %s %s; retrying in %.2fs (attempt %d/%d)",
                    response.status_code,
                    method,
                    path,
                    delay,
                    attempt + 1,
                    self.config.max_retries,
                )
                await self._sleep(delay)
                continue

            try:
                payload = response.json()
            except ValueError as exc:
                raise JiraClientError(
                    f"Jira non-JSON response (HTTP {response.status_code}) on {method} {path}",
                    error_class="transient",
                    status_code=response.status_code,
                    secrets=self._secrets,
                ) from exc
            if not isinstance(payload, dict):
                raise JiraClientError(
                    f"Unexpected Jira response on {method} {path}: expected JSON object",
                    error_class="transient",
                    status_code=response.status_code,
                    secrets=self._secrets,
                )
            return payload

        raise JiraClientError("Jira request failed", secrets=self._secrets)

    def _format_description(self, description: str) -> str | dict[str, Any]:
        if self.config.deployment_mode == "cloud":
            return {
                "type": "doc",
                "version": 1,
                "content": [
                    {
                        "type": "paragraph",
                        "content": [{"type": "text", "text": description}],
                    }
                ],
            }
        return description

    async def create_issue(
        self,
        summary: str,
        description: str,
        *,
        labels: list[str] | None = None,
        external_ref: str | None = None,
    ) -> dict[str, Any]:
        """Create a Jira issue via Cloud /rest/api/3/issue or DC /rest/api/2/issue."""
        issue_labels = list(labels) if labels else []
        if external_ref:
            ref_label = f"zenvora:{external_ref}"
            if ref_label not in issue_labels:
                issue_labels.append(ref_label)

        fields: dict[str, Any] = {
            "project": {"key": self.config.project_key},
            "issuetype": {"name": self.config.issue_type},
            "summary": summary,
            "description": self._format_description(description),
        }
        if issue_labels:
            fields["labels"] = issue_labels

        payload = await self._request(
            "POST",
            f"{self._api_prefix}/issue",
            json_body={"fields": fields},
        )
        key = str(payload.get("key") or "").strip()
        issue_id = str(payload.get("id") or "").strip()
        if not key:
            raise JiraClientError(
                "Jira create_issue response missing issue key",
                error_class="transient",
                secrets=self._secrets,
            )
        return {
            "key": key,
            "id": issue_id,
            "url": f"{self._base_url}/browse/{key}",
        }

    async def get_issue_status(self, issue_key: str) -> dict[str, Any]:
        """Fetch current status of a Jira issue validated against strict issue-key regex."""
        if not isinstance(issue_key, str) or not _ISSUE_KEY_RE.match(issue_key):
            raise ValueError(f"Invalid Jira issue key: {issue_key!r}")

        payload = await self._request(
            "GET",
            f"{self._api_prefix}/issue/{issue_key}?fields=status",
        )
        fields = payload.get("fields")
        status_obj = fields.get("status") if isinstance(fields, dict) else None
        status_name = ""
        category_name = ""
        if isinstance(status_obj, dict):
            status_name = str(status_obj.get("name") or "")
            cat = status_obj.get("statusCategory")
            if isinstance(cat, dict):
                category_name = str(cat.get("name") or "")
        return {
            "key": str(payload.get("key") or issue_key),
            "status": status_name,
            "status_category": category_name,
        }
