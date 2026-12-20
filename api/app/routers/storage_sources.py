"""Control-plane API for storage sites, sources, test connection, and credential lifecycle."""

from __future__ import annotations

import asyncio
import json
import socket
import ssl
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator, model_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.secrets import validate_secret_ref
from app.ssrf import (
    SSRFValidationError,
    ensure_no_url_userinfo,
    resolve_and_pin_url,
    scrub_url_userinfo,
    validate_webhook_url,
)
from app.storage_csv_import import (
    CsvRowError,
    CsvStorageSourceRow,
    parse_and_validate_storage_csv,
)

router = APIRouter(prefix="/api/v1/storage", tags=["storage"])

SourceLevel = Literal["array", "manager"]
AuthType = Literal[
    "basic",
    "session_login",
    "oauth2_client_credentials",
    "bearer_static",
    "client_cert",
    "none",
]
StorageTlsMode = Literal["verify", "custom_ca", "pin", "insecure_expiring"]
PollState = Literal[
    "pending",
    "healthy",
    "degraded",
    "credential_error",
    "unreachable",
    "disabled",
]
TestErrorClass = Literal[
    "ok",
    "dns_error",
    "timeout",
    "tls_trust",
    "bad_credentials",
    "insufficient_permission",
    "unsupported_version",
    "rate_limited",
]


def _validate_insecure_expiring_tls(
    tls_mode: StorageTlsMode,
    tls_insecure_reason: str,
    tls_insecure_expires_at: datetime | None,
) -> None:
    if tls_mode != "insecure_expiring":
        return
    if not (tls_insecure_reason or "").strip():
        raise ValueError(
            "tls_insecure_reason is required when tls_mode is 'insecure_expiring'"
        )
    if tls_insecure_expires_at is None:
        raise ValueError(
            "tls_insecure_expires_at is required when tls_mode is 'insecure_expiring'"
        )
    expires = (
        tls_insecure_expires_at.replace(tzinfo=UTC)
        if tls_insecure_expires_at.tzinfo is None
        else tls_insecure_expires_at.astimezone(UTC)
    )
    if expires <= datetime.now(UTC):
        raise ValueError(
            "tls_insecure_expires_at must be in the future when tls_mode is 'insecure_expiring'"
        )


class StorageSiteCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    region: str = Field(default="", max_length=128)
    description: str = Field(default="", max_length=1024)
    tags: dict[str, Any] = Field(default_factory=dict)


class StorageSourceCreate(BaseModel):
    site_id: UUID
    pack_id: str = Field(min_length=1, max_length=128)
    source_level: SourceLevel = "array"
    name: str = Field(min_length=1, max_length=128)
    endpoint_url: str = Field(min_length=1, max_length=2048)
    auth_type: AuthType = "basic"
    secret_ref: str = Field(default="", max_length=256)
    tls_mode: StorageTlsMode = "verify"
    tls_ca_cert_ref: str = Field(default="", max_length=256)
    tls_pin_sha256: str = Field(default="", max_length=128)
    tls_insecure_expires_at: datetime | None = None
    tls_insecure_reason: str = Field(default="", max_length=512)
    allow_private: bool = True
    inventory_interval_sec: int = Field(default=900, ge=30, le=86400)
    capacity_interval_sec: int = Field(default=300, ge=30, le=86400)
    perf_interval_sec: int = Field(default=60, ge=15, le=86400)
    perf_enabled: bool = False
    enabled: bool = True
    tags: dict[str, Any] = Field(default_factory=dict)

    @field_validator("endpoint_url")
    @classmethod
    def _check_endpoint_url(cls, value: str) -> str:
        return ensure_no_url_userinfo(value)

    @field_validator("secret_ref", "tls_ca_cert_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)

    @model_validator(mode="after")
    def _check_tls_bounds(self) -> StorageSourceCreate:
        _validate_insecure_expiring_tls(
            self.tls_mode,
            self.tls_insecure_reason,
            self.tls_insecure_expires_at,
        )
        return self


class StorageSourceUpdate(BaseModel):
    site_id: UUID | None = None
    pack_id: str | None = Field(default=None, min_length=1, max_length=128)
    source_level: SourceLevel | None = None
    name: str | None = Field(default=None, min_length=1, max_length=128)
    endpoint_url: str | None = Field(default=None, min_length=1, max_length=2048)
    auth_type: AuthType | None = None
    secret_ref: str | None = Field(default=None, max_length=256)
    tls_mode: StorageTlsMode | None = None
    tls_ca_cert_ref: str | None = Field(default=None, max_length=256)
    tls_pin_sha256: str | None = Field(default=None, max_length=128)
    tls_insecure_expires_at: datetime | None = None
    tls_insecure_reason: str | None = Field(default=None, max_length=512)
    allow_private: bool | None = None
    inventory_interval_sec: int | None = Field(default=None, ge=30, le=86400)
    capacity_interval_sec: int | None = Field(default=None, ge=30, le=86400)
    perf_interval_sec: int | None = Field(default=None, ge=15, le=86400)
    perf_enabled: bool | None = None
    enabled: bool | None = None
    tags: dict[str, Any] | None = None

    @field_validator("endpoint_url")
    @classmethod
    def _check_endpoint_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return ensure_no_url_userinfo(value)

    @field_validator("secret_ref", "tls_ca_cert_ref")
    @classmethod
    def _check_secret_ref(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return validate_secret_ref(value)

    @model_validator(mode="after")
    def _check_tls_bounds(self) -> StorageSourceUpdate:
        if self.tls_mode == "insecure_expiring":
            _validate_insecure_expiring_tls(
                self.tls_mode,
                self.tls_insecure_reason or "",
                self.tls_insecure_expires_at,
            )
        return self


class DiscoveryPreview(BaseModel):
    arrays: int = 0
    pools: int = 0
    ports: int = 0
    items: list[dict[str, Any]] = Field(default_factory=list)


class StorageTestRequest(BaseModel):
    site_id: UUID | None = None
    pack_id: str = Field(min_length=1, max_length=128)
    source_level: SourceLevel = "array"
    endpoint_url: str = Field(min_length=1, max_length=2048)
    auth_type: AuthType = "basic"
    secret_ref: str = Field(default="", max_length=256)
    tls_mode: StorageTlsMode = "verify"
    tls_ca_cert_ref: str = Field(default="", max_length=256)
    tls_pin_sha256: str = Field(default="", max_length=128)
    tls_insecure_expires_at: datetime | None = None
    tls_insecure_reason: str = Field(default="", max_length=512)
    allow_private: bool = True

    @field_validator("endpoint_url")
    @classmethod
    def _check_endpoint_url(cls, value: str) -> str:
        return ensure_no_url_userinfo(value)

    @field_validator("secret_ref", "tls_ca_cert_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)

    @model_validator(mode="after")
    def _check_tls_bounds(self) -> StorageTestRequest:
        _validate_insecure_expiring_tls(
            self.tls_mode,
            self.tls_insecure_reason,
            self.tls_insecure_expires_at,
        )
        return self


class StorageTestResponse(BaseModel):
    error_class: TestErrorClass
    message: str = ""
    over_privileged_warning: bool = False
    discovery_preview: DiscoveryPreview = Field(default_factory=DiscoveryPreview)


class CredentialRotateRequest(BaseModel):
    secret_ref: str = Field(min_length=1, max_length=256)
    note: str = Field(default="", max_length=512)

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)


class CsvImportRequest(BaseModel):
    csv_text: str | None = None
    csv: str | None = None
    dry_run: bool = True

    @model_validator(mode="after")
    def _require_csv_payload(self) -> CsvImportRequest:
        if self.csv_text is None and self.csv is None:
            raise ValueError("csv_text (or csv) is required")
        return self

    @property
    def raw_csv(self) -> str:
        return self.csv_text if self.csv_text is not None else (self.csv or "")


class SiteCollectorTester(Protocol):
    async def test_connection(
        self, tenant_id: UUID, req: StorageTestRequest
    ) -> StorageTestResponse: ...


class DefaultSiteCollectorTester:
    """Default DNS/TCP/TLS probe for storage source connection tests."""

    def _probe_sync(self, req: StorageTestRequest) -> StorageTestResponse:
        try:
            pinned = resolve_and_pin_url(
                req.endpoint_url, allow_private=req.allow_private
            )
        except SSRFValidationError as exc:
            return StorageTestResponse(
                error_class="dns_error",
                message=scrub_url_userinfo(str(exc)),
            )

        try:
            with socket.create_connection(
                (pinned.pinned_ip, pinned.port), timeout=2.0
            ) as raw_sock:
                if pinned.scheme == "https" and req.tls_mode != "insecure_expiring":
                    ctx = ssl.create_default_context()
                    with ctx.wrap_socket(
                        raw_sock, server_hostname=pinned.hostname
                    ):
                        pass
        except ssl.SSLError as exc:
            return StorageTestResponse(
                error_class="tls_trust",
                message=f"TLS verification failed: {exc}",
            )
        except TimeoutError:
            return StorageTestResponse(
                error_class="timeout",
                message="Timed out connecting to storage endpoint",
            )
        except OSError as exc:
            return StorageTestResponse(
                error_class="timeout",
                message=f"Connection failed: {exc}",
            )

        return StorageTestResponse(
            error_class="ok",
            message="Connection reachable",
            over_privileged_warning=False,
            discovery_preview=DiscoveryPreview(),
        )

    async def test_connection(
        self, tenant_id: UUID, req: StorageTestRequest
    ) -> StorageTestResponse:
        _ = tenant_id
        return await asyncio.to_thread(self._probe_sync, req)


def get_site_collector_tester() -> SiteCollectorTester:
    return DefaultSiteCollectorTester()


class StorageSourcesStore(Protocol):
    async def list_sites(self, tenant_id: UUID) -> list[dict[str, Any]]: ...

    async def create_site(
        self, tenant_id: UUID, body: StorageSiteCreate
    ) -> dict[str, Any]: ...

    async def get_site(
        self, tenant_id: UUID, site_id: UUID
    ) -> dict[str, Any] | None: ...

    async def list_sources(
        self, tenant_id: UUID, site_id: UUID | None = None
    ) -> list[dict[str, Any]]: ...

    async def get_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None: ...

    async def create_source(
        self, tenant_id: UUID, body: StorageSourceCreate
    ) -> dict[str, Any]: ...

    async def update_source(
        self, tenant_id: UUID, source_id: UUID, body: StorageSourceUpdate
    ) -> dict[str, Any] | None: ...

    async def delete_source(self, tenant_id: UUID, source_id: UUID) -> bool: ...

    async def poll_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None: ...

    async def rotate_credentials(
        self, tenant_id: UUID, source_id: UUID, body: CredentialRotateRequest
    ) -> dict[str, Any] | None: ...

    async def retry_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None: ...


def _row_to_site(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(row[0]),
        "tenant_id": str(row[1]),
        "name": row[2],
        "region": row[3],
        "description": row[4],
        "tags": row[5] if isinstance(row[5], dict) else {},
        "created_at": row[6].isoformat() if row[6] else None,
        "updated_at": row[7].isoformat() if row[7] else None,
    }


def _row_to_source(row: tuple[Any, ...]) -> dict[str, Any]:
    raw_tags = row[19] if isinstance(row[19], dict) else {}
    tags = dict(raw_tags)
    allow_private = bool(tags.get("allow_private", True))
    credential_rotated_at = tags.get("credential_rotated_at")
    return {
        "id": str(row[0]),
        "tenant_id": str(row[1]),
        "site_id": str(row[2]),
        "pack_id": row[3],
        "source_level": row[4],
        "name": row[5],
        "endpoint_url": row[6],
        "auth_type": row[7],
        "secret_ref": row[8],
        "tls_mode": row[9],
        "tls_ca_cert_ref": row[10],
        "tls_pin_sha256": row[11],
        "tls_insecure_expires_at": row[12].isoformat() if row[12] else None,
        "tls_insecure_reason": row[13],
        "poll_state": row[14],
        "consecutive_auth_failures": row[15],
        "inventory_interval_sec": row[16],
        "capacity_interval_sec": row[17],
        "perf_interval_sec": row[18],
        "perf_enabled": row[20],
        "enabled": row[21],
        "last_poll_at": row[22].isoformat() if row[22] else None,
        "last_success_at": row[23].isoformat() if row[23] else None,
        "tags": tags,
        "allow_private": allow_private,
        "credential_rotated_at": credential_rotated_at,
        "created_at": row[24].isoformat() if row[24] else None,
        "updated_at": row[25].isoformat() if row[25] else None,
    }


_SOURCE_SELECT_COLS = """
    id, tenant_id, site_id, pack_id, source_level, name, endpoint_url,
    auth_type, secret_ref, tls_mode, tls_ca_cert_ref, tls_pin_sha256,
    tls_insecure_expires_at, tls_insecure_reason, poll_state,
    consecutive_auth_failures, inventory_interval_sec, capacity_interval_sec,
    perf_interval_sec, tags, perf_enabled, enabled, last_poll_at,
    last_success_at, created_at, updated_at
"""


class PostgresStorageSourcesStore:
    """Postgres-backed StorageSourcesStore enforcing app.tenant_id RLS."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _connect_tenant(self, tenant_id: UUID) -> psycopg.Connection[Any]:
        conn = psycopg.connect(self._dsn)
        with conn.cursor() as cur:
            cur.execute(
                "SELECT set_config('app.tenant_id', %s, true)",
                (str(tenant_id),),
            )
        return conn

    def _list_sites_sync(self, tenant_id: UUID) -> list[dict[str, Any]]:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, tenant_id, name, region, description, tags, created_at, updated_at
                FROM storage_sites
                ORDER BY name ASC
                """
            )
            return [_row_to_site(r) for r in cur.fetchall()]

    def _create_site_sync(
        self, tenant_id: UUID, body: StorageSiteCreate
    ) -> dict[str, Any]:
        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO storage_sites (tenant_id, name, region, description, tags)
                    VALUES (%s, %s, %s, %s, %s::jsonb)
                    RETURNING id, tenant_id, name, region, description, tags, created_at, updated_at
                    """,
                    (
                        str(tenant_id),
                        body.name,
                        body.region,
                        body.description,
                        json.dumps(body.tags),
                    ),
                )
                row = cur.fetchone()
            conn.commit()
        assert row is not None
        return _row_to_site(row)

    def _get_site_sync(
        self, tenant_id: UUID, site_id: UUID
    ) -> dict[str, Any] | None:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, tenant_id, name, region, description, tags, created_at, updated_at
                FROM storage_sites
                WHERE id = %s
                """,
                (str(site_id),),
            )
            row = cur.fetchone()
        return _row_to_site(row) if row else None

    def _list_sources_sync(
        self, tenant_id: UUID, site_id: UUID | None = None
    ) -> list[dict[str, Any]]:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            if site_id is not None:
                cur.execute(
                    f"""
                    SELECT {_SOURCE_SELECT_COLS}
                    FROM storage_sources
                    WHERE site_id = %s
                    ORDER BY name ASC
                    """,
                    (str(site_id),),
                )
            else:
                cur.execute(
                    f"""
                    SELECT {_SOURCE_SELECT_COLS}
                    FROM storage_sources
                    ORDER BY name ASC
                    """
                )
            return [_row_to_source(r) for r in cur.fetchall()]

    def _get_source_sync(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {_SOURCE_SELECT_COLS}
                FROM storage_sources
                WHERE id = %s
                """,
                (str(source_id),),
            )
            row = cur.fetchone()
        return _row_to_source(row) if row else None

    def _create_source_sync(
        self, tenant_id: UUID, body: StorageSourceCreate
    ) -> dict[str, Any]:
        tags_to_store = {**body.tags, "allow_private": body.allow_private}
        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    INSERT INTO storage_sources (
                        tenant_id, site_id, pack_id, source_level, name, endpoint_url,
                        auth_type, secret_ref, tls_mode, tls_ca_cert_ref, tls_pin_sha256,
                        tls_insecure_expires_at, tls_insecure_reason,
                        inventory_interval_sec, capacity_interval_sec, perf_interval_sec,
                        perf_enabled, enabled, tags
                    )
                    VALUES (
                        %s, %s, %s, %s, %s, %s,
                        %s, %s, %s, %s, %s,
                        %s, %s,
                        %s, %s, %s,
                        %s, %s, %s::jsonb
                    )
                    RETURNING {_SOURCE_SELECT_COLS}
                    """,
                    (
                        str(tenant_id),
                        str(body.site_id),
                        body.pack_id,
                        body.source_level,
                        body.name,
                        body.endpoint_url,
                        body.auth_type,
                        body.secret_ref,
                        body.tls_mode,
                        body.tls_ca_cert_ref,
                        body.tls_pin_sha256,
                        body.tls_insecure_expires_at,
                        body.tls_insecure_reason,
                        body.inventory_interval_sec,
                        body.capacity_interval_sec,
                        body.perf_interval_sec,
                        body.perf_enabled,
                        body.enabled,
                        json.dumps(tags_to_store),
                    ),
                )
                row = cur.fetchone()
            conn.commit()
        assert row is not None
        return _row_to_source(row)

    def _update_source_sync(
        self, tenant_id: UUID, source_id: UUID, body: StorageSourceUpdate
    ) -> dict[str, Any] | None:
        existing = self._get_source_sync(tenant_id, source_id)
        if existing is None:
            return None

        updates = body.model_dump(exclude_unset=True)
        merged_tags = dict(existing["tags"])
        if "tags" in updates and updates["tags"] is not None:
            merged_tags.update(updates["tags"])
        if "allow_private" in updates and updates["allow_private"] is not None:
            merged_tags["allow_private"] = bool(updates["allow_private"])

        site_id_val = str(updates["site_id"]) if "site_id" in updates else existing["site_id"]
        pack_id_val = updates.get("pack_id", existing["pack_id"])
        source_level_val = updates.get("source_level", existing["source_level"])
        name_val = updates.get("name", existing["name"])
        endpoint_url_val = updates.get("endpoint_url", existing["endpoint_url"])
        auth_type_val = updates.get("auth_type", existing["auth_type"])
        secret_ref_val = updates.get("secret_ref", existing["secret_ref"])
        tls_mode_val = updates.get("tls_mode", existing["tls_mode"])
        tls_ca_cert_ref_val = updates.get("tls_ca_cert_ref", existing["tls_ca_cert_ref"])
        tls_pin_sha256_val = updates.get("tls_pin_sha256", existing["tls_pin_sha256"])
        tls_insecure_expires_at_val = updates.get(
            "tls_insecure_expires_at", existing["tls_insecure_expires_at"]
        )
        tls_insecure_reason_val = updates.get(
            "tls_insecure_reason", existing["tls_insecure_reason"]
        )
        inv_val = updates.get("inventory_interval_sec", existing["inventory_interval_sec"])
        cap_val = updates.get("capacity_interval_sec", existing["capacity_interval_sec"])
        perf_val = updates.get("perf_interval_sec", existing["perf_interval_sec"])
        perf_enabled_val = updates.get("perf_enabled", existing["perf_enabled"])
        enabled_val = updates.get("enabled", existing["enabled"])

        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    UPDATE storage_sources
                    SET site_id = %s,
                        pack_id = %s,
                        source_level = %s,
                        name = %s,
                        endpoint_url = %s,
                        auth_type = %s,
                        secret_ref = %s,
                        tls_mode = %s,
                        tls_ca_cert_ref = %s,
                        tls_pin_sha256 = %s,
                        tls_insecure_expires_at = %s,
                        tls_insecure_reason = %s,
                        inventory_interval_sec = %s,
                        capacity_interval_sec = %s,
                        perf_interval_sec = %s,
                        perf_enabled = %s,
                        enabled = %s,
                        tags = %s::jsonb,
                        updated_at = now()
                    WHERE id = %s
                    RETURNING {_SOURCE_SELECT_COLS}
                    """,
                    (
                        site_id_val,
                        pack_id_val,
                        source_level_val,
                        name_val,
                        endpoint_url_val,
                        auth_type_val,
                        secret_ref_val,
                        tls_mode_val,
                        tls_ca_cert_ref_val,
                        tls_pin_sha256_val,
                        tls_insecure_expires_at_val,
                        tls_insecure_reason_val,
                        inv_val,
                        cap_val,
                        perf_val,
                        perf_enabled_val,
                        enabled_val,
                        json.dumps(merged_tags),
                        str(source_id),
                    ),
                )
                row = cur.fetchone()
            conn.commit()
        return _row_to_source(row) if row else None

    def _delete_source_sync(self, tenant_id: UUID, source_id: UUID) -> bool:
        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM storage_sources WHERE id = %s",
                    (str(source_id),),
                )
                deleted = cur.rowcount > 0
            conn.commit()
        return deleted

    def _poll_source_sync(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    UPDATE storage_sources
                    SET poll_state = 'healthy',
                        last_poll_at = now(),
                        last_success_at = now(),
                        updated_at = now()
                    WHERE id = %s
                    RETURNING {_SOURCE_SELECT_COLS}
                    """,
                    (str(source_id),),
                )
                row = cur.fetchone()
            conn.commit()
        return _row_to_source(row) if row else None

    def _rotate_credentials_sync(
        self, tenant_id: UUID, source_id: UUID, body: CredentialRotateRequest
    ) -> dict[str, Any] | None:
        existing = self._get_source_sync(tenant_id, source_id)
        if existing is None:
            return None
        rotated_at = datetime.now(UTC).isoformat()
        merged_tags = {**existing["tags"], "credential_rotated_at": rotated_at}
        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    UPDATE storage_sources
                    SET secret_ref = %s,
                        consecutive_auth_failures = 0,
                        poll_state = 'pending',
                        tags = %s::jsonb,
                        updated_at = now()
                    WHERE id = %s
                    RETURNING {_SOURCE_SELECT_COLS}
                    """,
                    (body.secret_ref, json.dumps(merged_tags), str(source_id)),
                )
                row = cur.fetchone()
            conn.commit()
        return _row_to_source(row) if row else None

    def _retry_source_sync(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        with self._connect_tenant(tenant_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    UPDATE storage_sources
                    SET consecutive_auth_failures = 0,
                        poll_state = 'pending',
                        updated_at = now()
                    WHERE id = %s
                    RETURNING {_SOURCE_SELECT_COLS}
                    """,
                    (str(source_id),),
                )
                row = cur.fetchone()
            conn.commit()
        return _row_to_source(row) if row else None

    async def list_sites(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_sites_sync, tenant_id)

    async def create_site(
        self, tenant_id: UUID, body: StorageSiteCreate
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._create_site_sync, tenant_id, body)

    async def get_site(
        self, tenant_id: UUID, site_id: UUID
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_site_sync, tenant_id, site_id)

    async def list_sources(
        self, tenant_id: UUID, site_id: UUID | None = None
    ) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_sources_sync, tenant_id, site_id)

    async def get_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_source_sync, tenant_id, source_id)

    async def create_source(
        self, tenant_id: UUID, body: StorageSourceCreate
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._create_source_sync, tenant_id, body)

    async def update_source(
        self, tenant_id: UUID, source_id: UUID, body: StorageSourceUpdate
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(
            self._update_source_sync, tenant_id, source_id, body
        )

    async def delete_source(self, tenant_id: UUID, source_id: UUID) -> bool:
        return await asyncio.to_thread(self._delete_source_sync, tenant_id, source_id)

    async def poll_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._poll_source_sync, tenant_id, source_id)

    async def rotate_credentials(
        self, tenant_id: UUID, source_id: UUID, body: CredentialRotateRequest
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(
            self._rotate_credentials_sync, tenant_id, source_id, body
        )

    async def retry_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._retry_source_sync, tenant_id, source_id)


class InMemoryStorageSourcesStore:
    """In-memory tenant-isolated StorageSourcesStore for tests and dev harnesses."""

    def __init__(self) -> None:
        self._sites: dict[UUID, dict[str, dict[str, Any]]] = {}
        self._sources: dict[UUID, dict[str, dict[str, Any]]] = {}

    async def list_sites(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return sorted(
            self._sites.get(tenant_id, {}).values(),
            key=lambda item: item["name"],
        )

    async def create_site(
        self, tenant_id: UUID, body: StorageSiteCreate
    ) -> dict[str, Any]:
        tenant_sites = self._sites.setdefault(tenant_id, {})
        now = datetime.now(UTC).isoformat()
        site_id = str(uuid4())
        row: dict[str, Any] = {
            "id": site_id,
            "tenant_id": str(tenant_id),
            "name": body.name,
            "region": body.region,
            "description": body.description,
            "tags": dict(body.tags),
            "created_at": now,
            "updated_at": now,
        }
        tenant_sites[site_id] = row
        return dict(row)

    async def get_site(
        self, tenant_id: UUID, site_id: UUID
    ) -> dict[str, Any] | None:
        row = self._sites.get(tenant_id, {}).get(str(site_id))
        return dict(row) if row is not None else None

    async def list_sources(
        self, tenant_id: UUID, site_id: UUID | None = None
    ) -> list[dict[str, Any]]:
        items = list(self._sources.get(tenant_id, {}).values())
        if site_id is not None:
            sid = str(site_id)
            items = [item for item in items if item["site_id"] == sid]
        return sorted(items, key=lambda item: item["name"])

    async def get_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        row = self._sources.get(tenant_id, {}).get(str(source_id))
        return dict(row) if row is not None else None

    async def create_source(
        self, tenant_id: UUID, body: StorageSourceCreate
    ) -> dict[str, Any]:
        tenant_sources = self._sources.setdefault(tenant_id, {})
        now = datetime.now(UTC).isoformat()
        source_id = str(uuid4())
        row: dict[str, Any] = {
            "id": source_id,
            "tenant_id": str(tenant_id),
            "site_id": str(body.site_id),
            "pack_id": body.pack_id,
            "source_level": body.source_level,
            "name": body.name,
            "endpoint_url": body.endpoint_url,
            "auth_type": body.auth_type,
            "secret_ref": body.secret_ref,
            "tls_mode": body.tls_mode,
            "tls_ca_cert_ref": body.tls_ca_cert_ref,
            "tls_pin_sha256": body.tls_pin_sha256,
            "tls_insecure_expires_at": (
                body.tls_insecure_expires_at.isoformat()
                if body.tls_insecure_expires_at
                else None
            ),
            "tls_insecure_reason": body.tls_insecure_reason,
            "allow_private": body.allow_private,
            "poll_state": "pending",
            "consecutive_auth_failures": 0,
            "inventory_interval_sec": body.inventory_interval_sec,
            "capacity_interval_sec": body.capacity_interval_sec,
            "perf_interval_sec": body.perf_interval_sec,
            "perf_enabled": body.perf_enabled,
            "enabled": body.enabled,
            "last_poll_at": None,
            "last_success_at": None,
            "credential_rotated_at": None,
            "tags": {**body.tags, "allow_private": body.allow_private},
            "created_at": now,
            "updated_at": now,
        }
        tenant_sources[source_id] = row
        return dict(row)

    async def update_source(
        self, tenant_id: UUID, source_id: UUID, body: StorageSourceUpdate
    ) -> dict[str, Any] | None:
        tenant_sources = self._sources.get(tenant_id, {})
        row = tenant_sources.get(str(source_id))
        if row is None:
            return None
        updates = body.model_dump(exclude_unset=True)
        for key, value in updates.items():
            if key == "site_id" and value is not None:
                row["site_id"] = str(value)
            elif key == "tls_insecure_expires_at":
                row["tls_insecure_expires_at"] = (
                    value.isoformat() if value is not None else None
                )
            elif key == "tags" and value is not None:
                merged_tags = dict(row["tags"])
                merged_tags.update(value)
                row["tags"] = merged_tags
            elif key == "allow_private" and value is not None:
                row["allow_private"] = bool(value)
                row["tags"]["allow_private"] = bool(value)
            else:
                row[key] = value
        row["updated_at"] = datetime.now(UTC).isoformat()
        return dict(row)

    async def delete_source(self, tenant_id: UUID, source_id: UUID) -> bool:
        return self._sources.get(tenant_id, {}).pop(str(source_id), None) is not None

    async def poll_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        row = self._sources.get(tenant_id, {}).get(str(source_id))
        if row is None:
            return None
        now = datetime.now(UTC).isoformat()
        row["poll_state"] = "healthy"
        row["last_poll_at"] = now
        row["last_success_at"] = now
        row["updated_at"] = now
        return dict(row)

    async def rotate_credentials(
        self, tenant_id: UUID, source_id: UUID, body: CredentialRotateRequest
    ) -> dict[str, Any] | None:
        row = self._sources.get(tenant_id, {}).get(str(source_id))
        if row is None:
            return None
        now = datetime.now(UTC).isoformat()
        row["secret_ref"] = body.secret_ref
        row["consecutive_auth_failures"] = 0
        row["poll_state"] = "pending"
        row["credential_rotated_at"] = now
        row["updated_at"] = now
        return dict(row)

    async def retry_source(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        row = self._sources.get(tenant_id, {}).get(str(source_id))
        if row is None:
            return None
        now = datetime.now(UTC).isoformat()
        row["consecutive_auth_failures"] = 0
        row["poll_state"] = "pending"
        row["updated_at"] = now
        return dict(row)

    def record_auth_failure(
        self, tenant_id: UUID, source_id: UUID
    ) -> dict[str, Any] | None:
        """Increment consecutive_auth_failures and trigger lockout at 3."""
        row = self._sources.get(tenant_id, {}).get(str(source_id))
        if row is None:
            return None
        now = datetime.now(UTC).isoformat()
        row["consecutive_auth_failures"] = int(row.get("consecutive_auth_failures", 0)) + 1
        row["last_poll_at"] = now
        row["updated_at"] = now
        if row["consecutive_auth_failures"] >= 3:
            row["poll_state"] = "credential_error"
        return dict(row)


def get_storage_sources_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> StorageSourcesStore:
    return PostgresStorageSourcesStore(settings.pg_app_dsn)


@router.get("/sites")
async def list_sites(
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
) -> dict[str, Any]:
    return {"sites": await store.list_sites(auth.tenant_id)}


@router.post("/sites", status_code=status.HTTP_201_CREATED)
async def create_site(
    body: StorageSiteCreate,
    auth: AuthContext = Depends(require_permission("storage:write")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    created = await store.create_site(auth.tenant_id, body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.site.create",
        "storage_site",
        created["id"],
        {"name": body.name, "region": body.region},
    )
    return created


@router.get("/sources")
async def list_sources(
    site_id: UUID | None = Query(default=None),  # noqa: B008
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
) -> dict[str, Any]:
    return {"sources": await store.list_sources(auth.tenant_id, site_id=site_id)}


@router.post("/sources", status_code=status.HTTP_201_CREATED)
async def create_source(
    body: StorageSourceCreate,
    auth: AuthContext = Depends(require_permission("storage:credentials")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    site = await store.get_site(auth.tenant_id, body.site_id)
    if site is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage site not found"
        )
    try:
        normalized_url = validate_webhook_url(
            body.endpoint_url, allow_private=body.allow_private
        )
    except SSRFValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    normalized_body = body.model_copy(update={"endpoint_url": normalized_url})
    created = await store.create_source(auth.tenant_id, normalized_body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.create",
        "storage_source",
        created["id"],
        {
            "site_id": str(body.site_id),
            "pack_id": body.pack_id,
            "source_level": body.source_level,
            "auth_type": body.auth_type,
            "tls_mode": body.tls_mode,
        },
    )
    return created


@router.post("/sources/test", response_model=StorageTestResponse)
async def test_source_connection(
    body: StorageTestRequest,
    auth: AuthContext = Depends(require_permission("storage:credentials")),  # noqa: B008
    tester: SiteCollectorTester = Depends(get_site_collector_tester),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> StorageTestResponse:
    try:
        normalized_url = validate_webhook_url(
            body.endpoint_url, allow_private=body.allow_private
        )
    except SSRFValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    normalized_req = body.model_copy(update={"endpoint_url": normalized_url})
    result = await tester.test_connection(auth.tenant_id, normalized_req)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.test",
        "storage_source",
        str(body.site_id) if body.site_id else "ad_hoc",
        {
            "pack_id": body.pack_id,
            "source_level": body.source_level,
            "error_class": result.error_class,
            "over_privileged_warning": result.over_privileged_warning,
        },
    )
    return result


@router.post("/sources/import-csv")
async def import_storage_sources_csv(
    body: CsvImportRequest,
    auth: AuthContext = Depends(require_permission("storage:credentials")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing_sites = await store.list_sites(auth.tenant_id)
    existing_sources = await store.list_sources(auth.tenant_id)

    site_name_by_id = {s["id"]: s["name"] for s in existing_sites}
    site_by_lower = {s["name"].strip().lower(): s for s in existing_sites}
    existing_keys = {
        (site_name_by_id[src["site_id"]], src["name"])
        for src in existing_sources
        if src.get("site_id") in site_name_by_id
    }

    parsed = parse_and_validate_storage_csv(body.raw_csv, existing_keys=existing_keys)
    errors: list[CsvRowError] = list(parsed.errors)
    valid_rows: list[CsvStorageSourceRow] = []
    normalized_urls: dict[int, str] = {}

    for row in parsed.valid_rows:
        try:
            normalized_url = validate_webhook_url(
                row.endpoint_url, allow_private=row.allow_private
            )
        except SSRFValidationError as exc:
            errors.append(
                CsvRowError(
                    row=row.row,
                    field="endpoint_url",
                    error=scrub_url_userinfo(str(exc)),
                )
            )
            continue
        normalized_urls[row.row] = normalized_url
        valid_rows.append(row)

    if body.dry_run or len(errors) > 0:
        if body.dry_run:
            await audit.log(
                auth.tenant_id,
                auth.actor_id,
                "storage.source.bulk_import_dry_run",
                "storage_source",
                "bulk_csv",
                {
                    "total_rows": parsed.total_rows,
                    "valid_count": len(valid_rows),
                    "error_count": len(errors),
                },
            )
        return {
            "dry_run": body.dry_run,
            "total_rows": parsed.total_rows,
            "valid_rows": [r.model_dump() for r in valid_rows],
            "errors": [e.model_dump() for e in errors],
            "imported_count": 0,
        }

    created_sources: list[dict[str, Any]] = []
    sites_created = 0
    for row in valid_rows:
        site_key = row.site.strip().lower()
        site_obj = site_by_lower.get(site_key)
        if site_obj is None:
            site_obj = await store.create_site(
                auth.tenant_id,
                StorageSiteCreate(name=row.site),
            )
            site_by_lower[site_key] = site_obj
            sites_created += 1

        create_body = StorageSourceCreate(
            site_id=UUID(site_obj["id"]),
            pack_id=row.pack_id,
            source_level=row.source_level,  # type: ignore[arg-type]
            name=row.name,
            endpoint_url=normalized_urls[row.row],
            auth_type=row.auth_type,  # type: ignore[arg-type]
            secret_ref=row.secret_ref,
            tls_mode=row.tls_mode,  # type: ignore[arg-type]
            allow_private=row.allow_private,
            inventory_interval_sec=row.inventory_interval_sec,
            capacity_interval_sec=row.capacity_interval_sec,
            perf_enabled=row.perf_enabled,
        )
        created = await store.create_source(auth.tenant_id, create_body)
        created_sources.append(created)

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.bulk_import",
        "storage_source",
        "bulk_csv",
        {
            "total_rows": parsed.total_rows,
            "imported_count": len(created_sources),
            "sites_created": sites_created,
        },
    )
    return {
        "dry_run": False,
        "total_rows": parsed.total_rows,
        "valid_rows": [r.model_dump() for r in valid_rows],
        "errors": [],
        "imported_count": len(created_sources),
        "sources": created_sources,
    }


@router.get("/sources/{source_id}")
async def get_source(
    source_id: UUID,
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
) -> dict[str, Any]:
    source = await store.get_source(auth.tenant_id, source_id)
    if source is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    return source


@router.patch("/sources/{source_id}")
async def update_source(
    source_id: UUID,
    body: StorageSourceUpdate,
    auth: AuthContext = Depends(require_permission("storage:write")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_source(auth.tenant_id, source_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )

    if body.site_id is not None:
        site = await store.get_site(auth.tenant_id, body.site_id)
        if site is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Storage site not found"
            )

    effective_allow_private = (
        body.allow_private
        if body.allow_private is not None
        else bool(existing.get("allow_private", True))
    )
    effective_url = body.endpoint_url or existing["endpoint_url"]
    if body.endpoint_url is not None or body.allow_private is not None:
        try:
            normalized_url = validate_webhook_url(
                effective_url, allow_private=effective_allow_private
            )
        except SSRFValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
            ) from exc
        if body.endpoint_url is not None:
            body = body.model_copy(update={"endpoint_url": normalized_url})

    effective_tls_mode = body.tls_mode or existing["tls_mode"]
    effective_reason = (
        body.tls_insecure_reason
        if body.tls_insecure_reason is not None
        else existing.get("tls_insecure_reason", "")
    )
    effective_expires: datetime | None
    if body.tls_insecure_expires_at is not None:
        effective_expires = body.tls_insecure_expires_at
    elif existing.get("tls_insecure_expires_at"):
        effective_expires = datetime.fromisoformat(existing["tls_insecure_expires_at"])
    else:
        effective_expires = None

    try:
        _validate_insecure_expiring_tls(
            effective_tls_mode,
            effective_reason,
            effective_expires,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    updated = await store.update_source(auth.tenant_id, source_id, body)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.update",
        "storage_source",
        str(source_id),
        {"updated_fields": sorted(body.model_dump(exclude_unset=True).keys())},
    )
    return updated


@router.delete("/sources/{source_id}")
async def delete_source(
    source_id: UUID,
    auth: AuthContext = Depends(require_permission("storage:write")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, bool]:
    deleted = await store.delete_source(auth.tenant_id, source_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.delete",
        "storage_source",
        str(source_id),
        {},
    )
    return {"deleted": True}


@router.post("/sources/{source_id}/poll")
async def poll_source(
    source_id: UUID,
    auth: AuthContext = Depends(require_permission("storage:write")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_source(auth.tenant_id, source_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    if (
        existing.get("poll_state") == "credential_error"
        and int(existing.get("consecutive_auth_failures", 0)) >= 3
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Source is locked out after consecutive authentication failures; "
                "rotate credentials or retry before polling"
            ),
        )
    polled = await store.poll_source(auth.tenant_id, source_id)
    if polled is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.poll",
        "storage_source",
        str(source_id),
        {"poll_state": polled["poll_state"]},
    )
    return polled


@router.post("/sources/{source_id}/credentials/rotate")
async def rotate_source_credentials(
    source_id: UUID,
    body: CredentialRotateRequest,
    auth: AuthContext = Depends(require_permission("storage:credentials")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.rotate_credentials(auth.tenant_id, source_id, body)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.credentials_rotate",
        "storage_source",
        str(source_id),
        {"note": body.note},
    )
    return updated


@router.post("/sources/{source_id}/retry")
async def retry_source(
    source_id: UUID,
    auth: AuthContext = Depends(require_permission("storage:credentials")),  # noqa: B008
    store: StorageSourcesStore = Depends(get_storage_sources_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.retry_source(auth.tenant_id, source_id)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage source not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "storage.source.retry",
        "storage_source",
        str(source_id),
        {"poll_state": updated["poll_state"]},
    )
    return updated
