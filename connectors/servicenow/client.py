"""Async ServiceNow Table API client with watermark pagination, 429 backoff, and SSRF guard."""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import random
import re
import socket
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, Field

from connectors.manifests.errors import (
    RETRYABLE_ERROR_CLASSES,
    ClassifiedConnectorError,
    ConnectorErrorClass,
    classify_http_status,
)

logger = logging.getLogger("zenvora.connectors.servicenow")

_TABLE_NAME_RE = re.compile(r"^[a-z0-9_]{1,64}$")

DEFAULT_CI_FIELDS: tuple[str, ...] = (
    "sys_id",
    "name",
    "fqdn",
    "host_name",
    "ip_address",
    "sys_class_name",
    "operational_status",
    "sys_updated_on",
)

DEFAULT_REL_FIELDS: tuple[str, ...] = (
    "sys_id",
    "parent",
    "child",
    "type",
    "sys_updated_on",
)

DEFAULT_CHANGE_FIELDS: tuple[str, ...] = (
    "sys_id",
    "number",
    "short_description",
    "type",
    "category",
    "state",
    "start_date",
    "end_date",
    "sys_updated_on",
    "assigned_to",
    "cmdb_ci",
    "environment",
)


class ServiceNowSSRFError(ValueError):
    """Raised when a ServiceNow instance URL fails SSRF validation."""


class ServiceNowClientError(ClassifiedConnectorError):
    """Raised when ServiceNow Table API requests fail."""

    def __init__(
        self,
        message: str,
        *,
        error_class: ConnectorErrorClass = "transient",
        status_code: int | None = None,
        capability: str | None = None,
    ) -> None:
        super().__init__(
            message,
            error_class=error_class,
            status_code=status_code,
            source_type="servicenow",
            capability=capability,
        )


def _validate_instance_url(url: str, *, allow_private: bool) -> str:
    """Validate ServiceNow instance_url using api/app/ssrf.py or an equivalent fallback."""
    try:
        from app.ssrf import (  # type: ignore[import-not-found]
            SSRFValidationError,
            validate_webhook_url,
        )
    except ImportError:
        try:
            from api.app.ssrf import (  # type: ignore[import-not-found]
                SSRFValidationError,
                validate_webhook_url,
            )
        except ImportError:
            return _fallback_validate_url(url, allow_private=allow_private)

    try:
        return validate_webhook_url(url, allow_private=allow_private)
    except SSRFValidationError as exc:
        raise ServiceNowSSRFError(str(exc)) from exc


def _fallback_validate_url(url: str, *, allow_private: bool) -> str:
    raw = (url or "").strip()
    if not raw:
        raise ServiceNowSSRFError("ServiceNow instance URL is required")
    parsed = urlparse(raw)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ServiceNowSSRFError(f"Unsupported ServiceNow URL scheme {scheme!r}")
    hostname = parsed.hostname
    if not hostname:
        raise ServiceNowSSRFError("ServiceNow URL must include a hostname")
    if parsed.username is not None or parsed.password is not None:
        raise ServiceNowSSRFError("ServiceNow URL must not contain embedded credentials")
    port = parsed.port or (443 if scheme == "https" else 80)
    try:
        addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ServiceNowSSRFError(
            f"Unable to resolve ServiceNow hostname {hostname!r}: {exc}"
        ) from exc
    if not addr_infos:
        raise ServiceNowSSRFError(f"No DNS records returned for {hostname!r}")
    for info in addr_infos:
        ip_str = info[4][0].split("%", 1)[0]
        ip_obj = ipaddress.ip_address(ip_str)
        if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
            ip_obj = ip_obj.ipv4_mapped
        # Always block metadata/link-local, unspecified (0.0.0.0/8), and multicast/reserved
        if ip_obj.is_link_local or ip_obj.is_unspecified or ip_obj.is_multicast:
            raise ServiceNowSSRFError(
                f"ServiceNow target {hostname!r} resolves to disallowed IP {ip_obj}"
            )
        if not allow_private and (ip_obj.is_loopback or ip_obj.is_private or ip_obj.is_reserved):
            raise ServiceNowSSRFError(
                f"ServiceNow target {hostname!r} resolves to disallowed IP {ip_obj}"
            )
    return raw


class ServiceNowConfig(BaseModel):
    """Configuration for read-only ServiceNow CMDB polling."""

    instance_url: str = Field(min_length=1)
    bearer_token: str | None = Field(default=None, repr=False)
    username: str | None = None
    password: str | None = Field(default=None, repr=False)
    client_id: str | None = None
    client_secret: str | None = Field(default=None, repr=False)
    oauth_grant_type: str = "client_credentials"
    allow_private: bool = False
    timeout_seconds: float = Field(default=15.0, gt=0.0, le=120.0)
    max_retries: int = Field(default=3, ge=0, le=10)
    max_retry_sleep_seconds: float = Field(default=10.0, gt=0.0, le=60.0)
    page_limit: int = Field(default=500, ge=1, le=1000)
    max_pages: int = Field(default=100, ge=1, le=1000)


class ServiceNowClient:
    """Async read-only client for ServiceNow Table API."""

    def __init__(
        self,
        config: ServiceNowConfig,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        self.config = config
        self._base_url = _validate_instance_url(
            config.instance_url,
            allow_private=config.allow_private,
        ).rstrip("/")
        self._transport = transport
        self._sleep = sleep_fn or asyncio.sleep
        self._client: httpx.AsyncClient | None = None

    async def __aenter__(self) -> ServiceNowClient:
        headers: dict[str, str] = {"Accept": "application/json"}
        if self.config.bearer_token:
            headers["Authorization"] = f"Bearer {self.config.bearer_token}"

        auth: tuple[str, str] | None = None
        if (
            not self.config.bearer_token
            and not (self.config.client_id and self.config.client_secret)
            and self.config.username
            and self.config.password
        ):
            auth = (self.config.username, self.config.password)

        self._client = httpx.AsyncClient(
            base_url=f"{self._base_url}/",
            headers=headers,
            auth=auth,
            timeout=self.config.timeout_seconds,
            transport=self._transport,
        )
        if not self.config.bearer_token and self.config.client_id and self.config.client_secret:
            token = await self._fetch_oauth_token()
            self._client.headers["Authorization"] = f"Bearer {token}"
        return self

    async def _fetch_oauth_token(self) -> str:
        if self._client is None:
            raise RuntimeError("ServiceNowClient must be used as an async context manager")
        form: dict[str, str] = {
            "grant_type": self.config.oauth_grant_type,
            "client_id": self.config.client_id or "",
            "client_secret": self.config.client_secret or "",
        }
        if (
            self.config.oauth_grant_type == "password"
            and self.config.username
            and self.config.password
        ):
            form["username"] = self.config.username
            form["password"] = self.config.password
        try:
            response = await self._client.post("oauth_token.do", data=form)
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise ServiceNowClientError(
                f"ServiceNow OAuth2 token request failed: {exc}",
                error_class="transient",
            ) from exc
        if response.status_code >= 400:
            raise ServiceNowClientError(
                f"ServiceNow OAuth2 token HTTP {response.status_code}",
                error_class=classify_http_status(response.status_code),
                status_code=response.status_code,
            )
        try:
            payload = response.json()
        except ValueError as exc:
            raise ServiceNowClientError(
                "ServiceNow OAuth2 token endpoint returned non-JSON response",
                error_class="transient",
                status_code=response.status_code,
            ) from exc
        token = payload.get("access_token") if isinstance(payload, dict) else None
        if not isinstance(token, str) or not token.strip():
            raise ServiceNowClientError(
                "ServiceNow OAuth2 response missing access_token",
                error_class="auth",
                status_code=response.status_code,
            )
        return token.strip()

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _compute_retry_delay(self, response: httpx.Response, attempt: int) -> float:
        retry_after_raw = response.headers.get("Retry-After")
        base_delay: float | None = None
        if retry_after_raw is not None:
            try:
                parsed = float(retry_after_raw.strip())
                if parsed >= 0.0:
                    base_delay = parsed
            except ValueError:
                base_delay = None

        if base_delay is None:
            base_delay = 0.5 * (2**attempt)

        jitter = random.uniform(0.0, 0.25)
        return min(base_delay + jitter, self.config.max_retry_sleep_seconds)

    async def _request_with_retry(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str | int] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> Any:
        if self._client is None:
            raise RuntimeError("ServiceNowClient must be used as an async context manager")

        oauth_refreshed = False
        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.request(
                    method,
                    path,
                    params=params,
                    json=json_body,
                )
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                if attempt >= self.config.max_retries:
                    raise ServiceNowClientError(
                        f"ServiceNow transport error on {method} {path}: {exc}",
                        error_class="transient",
                    ) from exc
                delay = min(0.5 * (2**attempt), self.config.max_retry_sleep_seconds)
                logger.warning(
                    "ServiceNow transport error on %s %s; retrying in %.2fs",
                    method,
                    path,
                    delay,
                )
                await self._sleep(delay)
                continue

            if (
                response.status_code == 401
                and not oauth_refreshed
                and self.config.client_id
                and self.config.client_secret
            ):
                oauth_refreshed = True
                token = await self._fetch_oauth_token()
                self._client.headers["Authorization"] = f"Bearer {token}"
                continue

            if response.status_code >= 400:
                error_class = classify_http_status(response.status_code)
                if error_class not in RETRYABLE_ERROR_CLASSES:
                    raise ServiceNowClientError(
                        f"ServiceNow HTTP {response.status_code} on {method} {path}",
                        error_class=error_class,
                        status_code=response.status_code,
                    )
                if attempt >= self.config.max_retries:
                    raise ServiceNowClientError(
                        f"ServiceNow HTTP {response.status_code} on {method} {path} "
                        f"after {self.config.max_retries} retries",
                        error_class=error_class,
                        status_code=response.status_code,
                    )
                delay = (
                    self._compute_retry_delay(response, attempt)
                    if response.status_code == 429
                    else min(0.5 * (2**attempt), self.config.max_retry_sleep_seconds)
                )
                logger.warning(
                    "ServiceNow HTTP %d on %s %s; retrying in %.2fs (attempt %d/%d)",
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
                raise ServiceNowClientError(
                    f"ServiceNow non-JSON response (HTTP {response.status_code}) "
                    f"on {method} {path}",
                    error_class="transient",
                    status_code=response.status_code,
                ) from exc
            return payload.get("result")

        raise ServiceNowClientError("ServiceNow request failed")

    async def _get_with_retry(
        self,
        path: str,
        params: dict[str, str | int],
    ) -> list[dict[str, Any]]:
        result = await self._request_with_retry("GET", path, params=params)
        if result is None:
            result = []
        if not isinstance(result, list):
            raise ServiceNowClientError(
                "Unexpected ServiceNow response: 'result' is not a list"
            )
        return [row for row in result if isinstance(row, dict)]

    # [HUMAN REVIEW] Write-back method for opt-in CMDB CI creation; validates table name
    # against strict identifier regex and reuses SSRF-guarded client + 429/5xx retry.
    async def create_ci(
        self,
        payload: dict[str, Any],
        table: str = "cmdb_ci_linux_server",
    ) -> dict[str, Any]:
        """Create a CMDB CI record via POST /api/now/table/{table}."""
        if not _TABLE_NAME_RE.match(table):
            raise ValueError(f"Invalid ServiceNow table name: {table!r}")
        result = await self._request_with_retry(
            "POST",
            f"/api/now/table/{table}",
            json_body=payload,
        )
        if not isinstance(result, dict):
            raise ServiceNowClientError(
                "Unexpected ServiceNow response: 'result' is not an object"
            )
        return result

    async def fetch_table_incremental(
        self,
        table: str,
        watermark: str | None = None,
        *,
        fields: tuple[str, ...] | list[str] | None = None,
        limit: int | None = None,
        max_pages: int | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch rows incrementally from /api/now/table/{table} using sys_updated_on watermark."""
        page_size = min(limit or self.config.page_limit, 1000)
        page_cap = max_pages or self.config.max_pages

        query = (
            f"sys_updated_on>={watermark}^ORDERBYsys_updated_on^ORDERBYsys_id"
            if watermark
            else "ORDERBYsys_updated_on^ORDERBYsys_id"
        )

        rows: list[dict[str, Any]] = []
        offset = 0
        for _ in range(page_cap):
            params: dict[str, str | int] = {
                "sysparm_limit": page_size,
                "sysparm_offset": offset,
                "sysparm_query": query,
                "sysparm_exclude_reference_link": "true",
            }
            if fields:
                params["sysparm_fields"] = ",".join(fields)

            page = await self._get_with_retry(f"/api/now/table/{table}", params)
            rows.extend(page)
            if len(page) < page_size:
                break
            offset += page_size

        return rows

    async def fetch_cis(
        self,
        watermark: str | None = None,
        *,
        limit: int | None = None,
        max_pages: int | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch incremental cmdb_ci records."""
        return await self.fetch_table_incremental(
            "cmdb_ci",
            watermark=watermark,
            fields=DEFAULT_CI_FIELDS,
            limit=limit,
            max_pages=max_pages,
        )

    async def fetch_relationships(
        self,
        watermark: str | None = None,
        *,
        limit: int | None = None,
        max_pages: int | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch incremental cmdb_rel_ci records."""
        return await self.fetch_table_incremental(
            "cmdb_rel_ci",
            watermark=watermark,
            fields=DEFAULT_REL_FIELDS,
            limit=limit,
            max_pages=max_pages,
        )

    async def fetch_changes(
        self,
        watermark: str | None = None,
        *,
        limit: int | None = None,
        max_pages: int | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch incremental change_request records."""
        return await self.fetch_table_incremental(
            "change_request",
            watermark=watermark,
            fields=DEFAULT_CHANGE_FIELDS,
            limit=limit,
            max_pages=max_pages,
        )
