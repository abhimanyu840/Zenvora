"""Async ManageEngine ServiceDesk Plus v3 REST client with SSRF guard and input_data pagination."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import random
import socket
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

logger = logging.getLogger("zenvora.connectors.manageengine_sdp")


class ServiceDeskPlusSSRFError(ValueError):
    """Raised when a ServiceDesk Plus base URL fails SSRF validation."""


class ServiceDeskPlusClientError(ClassifiedConnectorError):
    """Raised when ServiceDesk Plus REST API requests fail."""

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
            source_type="manageengine_sdp",
            capability=capability,
        )


def _validate_base_url(url: str, *, allow_private: bool) -> str:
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
        raise ServiceDeskPlusSSRFError(str(exc)) from exc


def _fallback_validate_url(url: str, *, allow_private: bool) -> str:
    raw = (url or "").strip()
    if not raw:
        raise ServiceDeskPlusSSRFError("ServiceDesk Plus base URL is required")
    parsed = urlparse(raw)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ServiceDeskPlusSSRFError(f"Unsupported ServiceDesk Plus URL scheme {scheme!r}")
    hostname = parsed.hostname
    if not hostname:
        raise ServiceDeskPlusSSRFError("ServiceDesk Plus URL must include a hostname")
    if allow_private:
        return raw
    port = parsed.port or (443 if scheme == "https" else 80)
    try:
        addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ServiceDeskPlusSSRFError(
            f"Unable to resolve ServiceDesk Plus hostname {hostname!r}: {exc}"
        ) from exc
    if not addr_infos:
        raise ServiceDeskPlusSSRFError(f"No DNS records returned for {hostname!r}")
    for info in addr_infos:
        ip_str = info[4][0].split("%", 1)[0]
        ip_obj = ipaddress.ip_address(ip_str)
        if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
            ip_obj = ip_obj.ipv4_mapped
        if (
            ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_private
            or ip_obj.is_unspecified
            or ip_obj.is_multicast
            or ip_obj.is_reserved
        ):
            raise ServiceDeskPlusSSRFError(
                f"ServiceDesk Plus target {hostname!r} resolves to disallowed IP {ip_obj}"
            )
    return raw


class ServiceDeskPlusConfig(BaseModel):
    """Configuration for read-only ManageEngine ServiceDesk Plus v3 REST polling."""

    base_url: str = Field(min_length=1)
    auth_token: str = Field(min_length=1, repr=False)
    auth_mode: Literal["onprem_authtoken", "cloud_oauth"] = "onprem_authtoken"
    allow_private: bool = False
    timeout_seconds: float = Field(default=15.0, gt=0.0, le=120.0)
    max_retries: int = Field(default=3, ge=0, le=10)
    max_retry_sleep_seconds: float = Field(default=10.0, gt=0.0, le=60.0)
    page_size: int = Field(default=100, ge=1, le=500)
    max_pages: int = Field(default=100, ge=1, le=1000)


class ServiceDeskPlusClient:
    """Async read-only client for ManageEngine ServiceDesk Plus v3 REST API."""

    def __init__(
        self,
        config: ServiceDeskPlusConfig,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        self.config = config
        self._base_url = _validate_base_url(
            config.base_url,
            allow_private=config.allow_private,
        ).rstrip("/")
        self._transport = transport
        self._sleep = sleep_fn or asyncio.sleep
        self._client: httpx.AsyncClient | None = None

    async def __aenter__(self) -> ServiceDeskPlusClient:
        headers: dict[str, str] = {"Accept": "application/json"}
        if self.config.auth_mode == "cloud_oauth":
            headers["Authorization"] = f"Zoho-oautoken {self.config.auth_token}"
        else:
            headers["authtoken"] = self.config.auth_token

        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            headers=headers,
            timeout=self.config.timeout_seconds,
            transport=self._transport,
        )
        return self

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

    async def _get_with_retry(
        self,
        path: str,
        params: dict[str, str | int],
    ) -> Any:
        if self._client is None:
            raise RuntimeError(
                "ServiceDeskPlusClient must be used as an async context manager"
            )

        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.get(path, params=params)
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                if attempt >= self.config.max_retries:
                    raise ServiceDeskPlusClientError(
                        f"ServiceDesk Plus transport error on {path}: {exc}",
                        error_class="transient",
                    ) from exc
                delay = min(0.5 * (2**attempt), self.config.max_retry_sleep_seconds)
                logger.warning(
                    "ServiceDesk Plus transport error on %s; retrying in %.2fs",
                    path,
                    delay,
                )
                await self._sleep(delay)
                continue

            if response.status_code >= 400:
                error_class = classify_http_status(response.status_code)
                if error_class not in RETRYABLE_ERROR_CLASSES:
                    raise ServiceDeskPlusClientError(
                        f"ServiceDesk Plus HTTP {response.status_code} on {path}",
                        error_class=error_class,
                        status_code=response.status_code,
                    )
                if attempt >= self.config.max_retries:
                    raise ServiceDeskPlusClientError(
                        f"ServiceDesk Plus HTTP {response.status_code} on {path} "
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
                    "ServiceDesk Plus HTTP %d on %s; retrying in %.2fs (attempt %d/%d)",
                    response.status_code,
                    path,
                    delay,
                    attempt + 1,
                    self.config.max_retries,
                )
                await self._sleep(delay)
                continue

            try:
                return response.json()
            except ValueError as exc:
                raise ServiceDeskPlusClientError(
                    f"ServiceDesk Plus non-JSON body (HTTP {response.status_code}) on {path}",
                    error_class="transient",
                    status_code=response.status_code,
                ) from exc

        raise ServiceDeskPlusClientError("ServiceDesk Plus request failed")

    async def _paginate(self, path: str, data_key: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for page in range(1, self.config.max_pages + 1):
            start_index = 1 + (page - 1) * self.config.page_size
            input_data = json.dumps(
                {
                    "list_info": {
                        "row_count": self.config.page_size,
                        "start_index": start_index,
                        "get_total_count": True,
                    }
                }
            )
            payload = await self._get_with_retry(path, {"input_data": input_data})
            if not isinstance(payload, dict):
                raise ServiceDeskPlusClientError("Unexpected ServiceDesk Plus response payload")

            resp_status = payload.get("response_status")
            if isinstance(resp_status, list) and resp_status:
                first_status = resp_status[0]
                if isinstance(first_status, dict):
                    code = first_status.get("status_code")
                    if code is not None and int(code) != 2000:
                        raise ServiceDeskPlusClientError(
                            f"ServiceDesk Plus API status_code={code} on {path}",
                            error_class="permanent",
                        )
            elif isinstance(resp_status, dict):
                code = resp_status.get("status_code")
                if code is not None and int(code) != 2000:
                    raise ServiceDeskPlusClientError(
                        f"ServiceDesk Plus API status_code={code} on {path}",
                        error_class="permanent",
                    )

            raw_items = payload.get(data_key)
            if raw_items is None:
                raw_items = []
            if not isinstance(raw_items, list):
                raise ServiceDeskPlusClientError(
                    f"Unexpected ServiceDesk Plus response: {data_key!r} is not a list"
                )

            chunk = [item for item in raw_items if isinstance(item, dict)]
            rows.extend(chunk)

            list_info = payload.get("list_info")
            if isinstance(list_info, dict):
                has_more = list_info.get("has_more_rows")
                if has_more is False:
                    break
                total_count = list_info.get("total_count")
                if isinstance(total_count, int) and len(rows) >= total_count:
                    break
                if has_more is None and len(chunk) < self.config.page_size:
                    break
            elif len(chunk) < self.config.page_size:
                break

            if not chunk:
                break

        return rows

    async def fetch_assets(self) -> list[dict[str, Any]]:
        """Fetch assets from /api/v3/assets."""
        return await self._paginate("/api/v3/assets", "assets")

    async def fetch_cis(self) -> list[dict[str, Any]]:
        """Fetch CMDB CIs from /api/v3/cmdb/ci."""
        return await self._paginate("/api/v3/cmdb/ci", "cis")

    async def fetch_requests(self) -> list[dict[str, Any]]:
        """Fetch incidents/requests from /api/v3/requests."""
        return await self._paginate("/api/v3/requests", "requests")
