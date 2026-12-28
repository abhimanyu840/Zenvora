"""Control-plane API for data sources, connectors, agent enrollment tokens, and AI config."""

from __future__ import annotations

import asyncio
import json
import secrets
import socket
import ssl
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol, TypeVar
from urllib.parse import urlparse
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext, hash_bearer_token
from app.config import Settings, get_settings
from app.rbac import require_role
from app.secrets import validate_secret_ref
from app.services.agent_enrollment import (
    EnrollmentConfigError,
    EnrollmentValidationError,
    compute_ca_pin_sha256,
    load_enrollment_ca,
    parse_and_verify_csr,
    sign_agent_csr,
    validate_host_id,
)
from app.ssrf import (
    SSRFValidationError,
    ensure_no_url_userinfo,
    resolve_and_pin_url,
    scrub_url_userinfo,
    validate_webhook_url,
)

router = APIRouter(prefix="/api/v1/connections", tags=["connections"])

_T = TypeVar("_T")

DataSourceKind = Literal["clickhouse", "postgres", "valkey", "seaweedfs"]
TlsMode = Literal["disable", "require", "verify-full"]
ConnectorKind = Literal[
    "servicenow",
    "dynatrace",
    "manageengine",
    "snmp",
    "winrm",
    "ssh",
    "k8s",
    "cloud",
    "otlp",
]
OsTarget = Literal["linux_amd64", "linux_arm64", "windows_amd64"]
RolloutRing = Literal["canary", "stable", "pinned"]
AiProvider = Literal["vllm", "ollama", "template"]

def _allowed_schemes_for_source_kind(kind: DataSourceKind) -> tuple[str, ...]:
    if kind == "postgres":
        return ("postgres", "postgresql", "http", "https")
    if kind == "valkey":
        return ("redis", "rediss", "http", "https")
    return ("http", "https")


class DataSourceCreate(BaseModel):
    kind: DataSourceKind
    name: str = Field(min_length=1, max_length=128)
    endpoint_url: str = Field(min_length=1, max_length=2048)
    secret_ref: str = Field(default="", max_length=256)
    tls_mode: TlsMode = "require"
    allow_private: bool = False

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)

    @field_validator("endpoint_url")
    @classmethod
    def _check_endpoint_url(cls, value: str) -> str:
        return ensure_no_url_userinfo(value)


class DataSourceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    endpoint_url: str | None = Field(default=None, min_length=1, max_length=2048)
    secret_ref: str | None = Field(default=None, max_length=256)
    tls_mode: TlsMode | None = None
    allow_private: bool | None = None

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return validate_secret_ref(value)

    @field_validator("endpoint_url")
    @classmethod
    def _check_endpoint_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return ensure_no_url_userinfo(value)


class ConnectorConfigCreate(BaseModel):
    kind: ConnectorKind
    name: str = Field(min_length=1, max_length=128)
    base_url: str = Field(min_length=1, max_length=2048)
    secret_ref: str = Field(default="", max_length=256)
    allow_private: bool = False
    enabled: bool = True
    poll_interval_sec: int = Field(default=300, ge=30, le=86400)
    override_untested: bool = False

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)

    @field_validator("base_url")
    @classmethod
    def _check_base_url(cls, value: str) -> str:
        return ensure_no_url_userinfo(value)


class ConnectorConfigUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    base_url: str | None = Field(default=None, min_length=1, max_length=2048)
    secret_ref: str | None = Field(default=None, max_length=256)
    allow_private: bool | None = None
    enabled: bool | None = None
    poll_interval_sec: int | None = Field(default=None, ge=30, le=86400)
    override_untested: bool = False

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return validate_secret_ref(value)

    @field_validator("base_url")
    @classmethod
    def _check_base_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return ensure_no_url_userinfo(value)


class ConnectorSyncLogResponse(BaseModel):
    id: str
    tenant_id: str
    connector_id: str
    status: str
    items_synced: int = Field(default=0, ge=0)
    error_cause: str = ""
    detail: str = ""
    created_at: str | None = None


SecretResourceType = Literal["source", "connector", "poll_target", "ai_engine", "channel"]


class SecretRotateRequest(BaseModel):
    resource_type: SecretResourceType
    resource_id: UUID
    new_secret_ref: str = Field(min_length=1, max_length=256)

    @field_validator("new_secret_ref")
    @classmethod
    def _check_new_secret_ref(cls, value: str) -> str:
        cleaned = validate_secret_ref(value)
        if not cleaned:
            raise ValueError("new_secret_ref must not be empty")
        return cleaned


class RetentionPolicyUpsert(BaseModel):
    metrics_raw_days: int = Field(default=30, ge=1, le=3650)
    metrics_rollup_days: int = Field(default=365, ge=1, le=3650)
    logs_days: int = Field(default=30, ge=1, le=3650)
    traces_days: int = Field(default=14, ge=1, le=3650)
    audit_days: int = Field(default=365, ge=1, le=3650)


class RetentionPolicyResponse(RetentionPolicyUpsert):
    tenant_id: str
    updated_by: str | None = None
    updated_at: str | None = None


class ConnectorTestRequest(BaseModel):
    kind: ConnectorKind
    base_url: str = Field(min_length=1, max_length=2048)
    secret_ref: str = Field(default="", max_length=256)
    allow_private: bool = False

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)

    @field_validator("base_url")
    @classmethod
    def _check_base_url(cls, value: str) -> str:
        return ensure_no_url_userinfo(value)


class EnrollmentTokenCreateRequest(BaseModel):
    os_target: OsTarget = "linux_amd64"
    ttl_seconds: int = Field(default=900, ge=300, le=86400)


class AgentUpdateRequest(BaseModel):
    target_version: str = Field(min_length=1, max_length=64)


class AgentRingUpdateRequest(BaseModel):
    rollout_ring: RolloutRing


class AgentRolloutPolicyUpsert(BaseModel):
    canary_version: str | None = Field(default=None, max_length=64)
    stable_version: str | None = Field(default=None, max_length=64)
    auto_promote_enabled: bool = False
    health_window_secs: int = Field(default=300, ge=30, le=86400)


class AgentEnrollRequest(BaseModel):
    enrollment_token: str = Field(min_length=8, max_length=512)
    host_id: str = Field(min_length=1, max_length=128)
    csr_pem: str | None = Field(default=None, min_length=64, max_length=16384)
    hostname: str | None = Field(default=None, max_length=256)
    os_target: str | None = Field(default=None, max_length=64)
    agent_version: str | None = Field(default=None, max_length=64)
    allow_re_enroll: bool = False


class AiEngineConfigUpsert(BaseModel):
    provider: AiProvider = "template"
    endpoint_url: str = Field(default="", max_length=2048)
    model_name: str = Field(default="", max_length=256)
    secret_ref: str = Field(default="", max_length=256)
    allow_private: bool = False
    pii_masking_enabled: bool = True
    rag_enabled: bool = True

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        return validate_secret_ref(value)

    @field_validator("endpoint_url")
    @classmethod
    def _check_endpoint_url(cls, value: str) -> str:
        raw = (value or "").strip()
        if raw == "":
            return ""
        return ensure_no_url_userinfo(raw)


def _format_ts(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return (val.replace(tzinfo=UTC) if val.tzinfo is None else val.astimezone(UTC)).isoformat()
    return str(val)


def _row_to_source(r: tuple[Any, ...]) -> dict[str, Any]:
    secret_ref = str(r[5] or "")
    return {
        "id": str(r[0]),
        "tenant_id": str(r[1]),
        "kind": str(r[2]),
        "name": str(r[3]),
        "endpoint_url": str(r[4]),
        "secret_ref": secret_ref,
        "has_secret": bool(secret_ref),
        "tls_mode": str(r[6]),
        "allow_private": bool(r[7]),
        "last_status": str(r[8]),
        "last_latency_ms": float(r[9]) if r[9] is not None else None,
        "last_checked_at": _format_ts(r[10]),
        "created_at": _format_ts(r[11]),
        "updated_at": _format_ts(r[12]),
    }


def _row_to_connector(r: tuple[Any, ...]) -> dict[str, Any]:
    secret_ref = str(r[5] or "")
    return {
        "id": str(r[0]),
        "tenant_id": str(r[1]),
        "kind": str(r[2]),
        "name": str(r[3]),
        "base_url": str(r[4]),
        "secret_ref": secret_ref,
        "has_secret": bool(secret_ref),
        "allow_private": bool(r[6]),
        "enabled": bool(r[7]),
        "last_sync_at": _format_ts(r[8]),
        "last_status": str(r[9]),
        "poll_interval_sec": int(r[10]) if r[10] is not None else 300,
        "items_synced": int(r[11]) if r[11] is not None else 0,
        "last_error": str(r[12] or ""),
        "created_at": _format_ts(r[13]),
        "updated_at": _format_ts(r[14]),
    }


def _row_to_connector_sync_log(r: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(r[0]),
        "tenant_id": str(r[1]),
        "connector_id": str(r[2]),
        "status": str(r[3]),
        "items_synced": int(r[4]) if r[4] is not None else 0,
        "error_cause": str(r[5] or ""),
        "detail": str(r[6] or ""),
        "created_at": _format_ts(r[7]),
    }


class ConnectionsStore(Protocol):
    async def list_sources(self, tenant_id: UUID) -> list[dict[str, Any]]: ...
    async def get_source(self, tenant_id: UUID, source_id: UUID) -> dict[str, Any] | None: ...
    async def create_source(
        self, tenant_id: UUID, body: DataSourceCreate
    ) -> dict[str, Any]: ...
    async def update_source(
        self, tenant_id: UUID, source_id: UUID, body: DataSourceUpdate
    ) -> dict[str, Any] | None: ...
    async def delete_source(self, tenant_id: UUID, source_id: UUID) -> bool: ...
    async def record_source_probe(
        self,
        tenant_id: UUID,
        source_id: UUID,
        probe_status: str,
        latency_ms: float,
        checked_at: datetime,
    ) -> None: ...

    async def list_connectors(self, tenant_id: UUID) -> list[dict[str, Any]]: ...
    async def get_connector(
        self, tenant_id: UUID, connector_id: UUID
    ) -> dict[str, Any] | None: ...
    async def create_connector(
        self, tenant_id: UUID, body: ConnectorConfigCreate
    ) -> dict[str, Any]: ...
    async def update_connector(
        self, tenant_id: UUID, connector_id: UUID, body: ConnectorConfigUpdate
    ) -> dict[str, Any] | None: ...
    async def delete_connector(self, tenant_id: UUID, connector_id: UUID) -> bool: ...
    async def record_connector_sync(
        self,
        tenant_id: UUID,
        connector_id: UUID,
        sync_status: str,
        synced_at: datetime,
        *,
        items_synced: int = 0,
        error_cause: str = "",
        detail: str = "",
    ) -> dict[str, Any] | None: ...
    async def list_connector_logs(
        self, tenant_id: UUID, connector_id: UUID, limit: int = 50
    ) -> list[dict[str, Any]]: ...
    async def list_secret_refs(self, tenant_id: UUID) -> list[str]: ...
    async def rotate_secret_ref(
        self,
        tenant_id: UUID,
        resource_type: SecretResourceType,
        resource_id: UUID,
        new_secret_ref: str,
    ) -> dict[str, Any] | None: ...
    async def get_retention_policy(self, tenant_id: UUID) -> dict[str, Any]: ...
    async def upsert_retention_policy(
        self, tenant_id: UUID, body: RetentionPolicyUpsert, actor_id: UUID | None
    ) -> dict[str, Any]: ...

    async def create_enrollment_token(
        self,
        tenant_id: UUID,
        token_hash: str,
        os_target: str,
        expires_at: datetime,
        created_by: UUID | None,
    ) -> dict[str, Any]: ...
    async def list_enrollment_tokens(self, tenant_id: UUID) -> list[dict[str, Any]]: ...
    async def revoke_enrollment_token(self, tenant_id: UUID, token_id: UUID) -> bool: ...
    async def consume_enrollment_token(
        self,
        token_hash: str,
        host_id: str,
        *,
        hostname: str | None = None,
        agent_version: str | None = None,
        allow_re_enroll: bool = False,
        cert_metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None: ...
    async def list_enrolled_agents(self, tenant_id: UUID) -> list[dict[str, Any]]: ...
    async def request_agent_update(
        self,
        tenant_id: UUID,
        host_id: str,
        target_version: str,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None: ...
    async def set_agent_rollout_ring(
        self,
        tenant_id: UUID,
        host_id: str,
        rollout_ring: RolloutRing,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None: ...
    async def get_rollout_policy(self, tenant_id: UUID) -> dict[str, Any]: ...
    async def upsert_rollout_policy(
        self,
        tenant_id: UUID,
        body: AgentRolloutPolicyUpsert,
        actor_id: UUID | None,
    ) -> dict[str, Any]: ...
    async def promote_canary_rollout(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
    ) -> dict[str, Any]: ...

    async def get_ai_engine(self, tenant_id: UUID) -> dict[str, Any]: ...
    async def upsert_ai_engine(
        self, tenant_id: UUID, body: AiEngineConfigUpsert
    ) -> dict[str, Any]: ...


class PostgresConnectionsStore:
    """Postgres RLS-enforced store for Phase 8 connections, tokens, and AI config."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _run_tx(self, tenant_id: UUID, fn: Callable[[psycopg.Cursor[Any]], _T]) -> _T:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(tenant_id),),
                    )
                    return fn(cur)

    async def _exec(self, tenant_id: UUID, fn: Callable[[psycopg.Cursor[Any]], _T]) -> _T:
        return await asyncio.to_thread(self._run_tx, tenant_id, fn)

    async def list_sources(self, tenant_id: UUID) -> list[dict[str, Any]]:
        def _q(cur: psycopg.Cursor[Any]) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT id, tenant_id, kind, name, endpoint_url, secret_ref, tls_mode,
                       allow_private, last_status, last_latency_ms, last_checked_at,
                       created_at, updated_at
                FROM data_source_connections
                ORDER BY kind ASC, name ASC
                """
            )
            return [_row_to_source(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def get_source(self, tenant_id: UUID, source_id: UUID) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT id, tenant_id, kind, name, endpoint_url, secret_ref, tls_mode,
                       allow_private, last_status, last_latency_ms, last_checked_at,
                       created_at, updated_at
                FROM data_source_connections
                WHERE id = %s
                """,
                (str(source_id),),
            )
            row = cur.fetchone()
            return _row_to_source(row) if row else None

        return await self._exec(tenant_id, _q)

    async def create_source(
        self, tenant_id: UUID, body: DataSourceCreate
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO data_source_connections (
                    tenant_id, kind, name, endpoint_url, secret_ref, tls_mode, allow_private
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (tenant_id, name) DO UPDATE SET
                    kind = EXCLUDED.kind,
                    endpoint_url = EXCLUDED.endpoint_url,
                    secret_ref = EXCLUDED.secret_ref,
                    tls_mode = EXCLUDED.tls_mode,
                    allow_private = EXCLUDED.allow_private,
                    updated_at = now()
                RETURNING id, tenant_id, kind, name, endpoint_url, secret_ref, tls_mode,
                          allow_private, last_status, last_latency_ms, last_checked_at,
                          created_at, updated_at
                """,
                (
                    str(tenant_id),
                    body.kind,
                    body.name,
                    body.endpoint_url,
                    body.secret_ref,
                    body.tls_mode,
                    body.allow_private,
                ),
            )
            row = cur.fetchone()
            assert row is not None
            return _row_to_source(row)

        return await self._exec(tenant_id, _q)

    async def update_source(
        self, tenant_id: UUID, source_id: UUID, body: DataSourceUpdate
    ) -> dict[str, Any] | None:
        updates = body.model_dump(exclude_unset=True)
        if not updates:
            return await self.get_source(tenant_id, source_id)

        allowed_cols = ("name", "endpoint_url", "secret_ref", "tls_mode", "allow_private")
        set_parts: list[str] = []
        values: list[Any] = []
        for col in allowed_cols:
            if col in updates:
                set_parts.append(f"{col} = %s")
                values.append(updates[col])
        set_parts.append("updated_at = now()")
        values.append(str(source_id))
        sql = (
            "UPDATE data_source_connections SET "
            + ", ".join(set_parts)
            + " WHERE id = %s "
            + "RETURNING id, tenant_id, kind, name, endpoint_url, secret_ref, tls_mode, "
            + "allow_private, last_status, last_latency_ms, last_checked_at, created_at, updated_at"
        )

        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(sql, tuple(values))
            row = cur.fetchone()
            return _row_to_source(row) if row else None

        return await self._exec(tenant_id, _q)

    async def delete_source(self, tenant_id: UUID, source_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute(
                "DELETE FROM data_source_connections WHERE id = %s",
                (str(source_id),),
            )
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)

    async def record_source_probe(
        self,
        tenant_id: UUID,
        source_id: UUID,
        probe_status: str,
        latency_ms: float,
        checked_at: datetime,
    ) -> None:
        def _q(cur: psycopg.Cursor[Any]) -> None:
            cur.execute(
                """
                UPDATE data_source_connections
                SET last_status = %s,
                    last_latency_ms = %s,
                    last_checked_at = %s,
                    updated_at = now()
                WHERE id = %s
                """,
                (probe_status, latency_ms, checked_at, str(source_id)),
            )

        await self._exec(tenant_id, _q)

    async def list_connectors(self, tenant_id: UUID) -> list[dict[str, Any]]:
        def _q(cur: psycopg.Cursor[Any]) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT id, tenant_id, kind, name, base_url, secret_ref, allow_private,
                       enabled, last_sync_at, last_status, poll_interval_sec,
                       items_synced, last_error, created_at, updated_at
                FROM connector_configs
                ORDER BY kind ASC, name ASC
                """
            )
            return [_row_to_connector(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def get_connector(
        self, tenant_id: UUID, connector_id: UUID
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT id, tenant_id, kind, name, base_url, secret_ref, allow_private,
                       enabled, last_sync_at, last_status, poll_interval_sec,
                       items_synced, last_error, created_at, updated_at
                FROM connector_configs
                WHERE id = %s
                """,
                (str(connector_id),),
            )
            row = cur.fetchone()
            return _row_to_connector(row) if row else None

        return await self._exec(tenant_id, _q)

    async def create_connector(
        self, tenant_id: UUID, body: ConnectorConfigCreate
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO connector_configs (
                    tenant_id, kind, name, base_url, secret_ref, allow_private, enabled,
                    poll_interval_sec
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (tenant_id, kind, name) DO UPDATE SET
                    base_url = EXCLUDED.base_url,
                    secret_ref = EXCLUDED.secret_ref,
                    allow_private = EXCLUDED.allow_private,
                    enabled = EXCLUDED.enabled,
                    poll_interval_sec = EXCLUDED.poll_interval_sec,
                    updated_at = now()
                RETURNING id, tenant_id, kind, name, base_url, secret_ref, allow_private,
                          enabled, last_sync_at, last_status, poll_interval_sec,
                          items_synced, last_error, created_at, updated_at
                """,
                (
                    str(tenant_id),
                    body.kind,
                    body.name,
                    body.base_url,
                    body.secret_ref,
                    body.allow_private,
                    body.enabled,
                    body.poll_interval_sec,
                ),
            )
            row = cur.fetchone()
            assert row is not None
            return _row_to_connector(row)

        return await self._exec(tenant_id, _q)

    async def update_connector(
        self, tenant_id: UUID, connector_id: UUID, body: ConnectorConfigUpdate
    ) -> dict[str, Any] | None:
        updates = body.model_dump(exclude_unset=True)
        updates.pop("override_untested", None)
        if not updates:
            return await self.get_connector(tenant_id, connector_id)

        allowed_cols = (
            "name",
            "base_url",
            "secret_ref",
            "allow_private",
            "enabled",
            "poll_interval_sec",
        )
        set_parts: list[str] = []
        values: list[Any] = []
        for col in allowed_cols:
            if col in updates:
                set_parts.append(f"{col} = %s")
                values.append(updates[col])
        set_parts.append("updated_at = now()")
        values.append(str(connector_id))
        sql = (
            "UPDATE connector_configs SET "
            + ", ".join(set_parts)
            + " WHERE id = %s "
            + "RETURNING id, tenant_id, kind, name, base_url, secret_ref, allow_private, "
            + "enabled, last_sync_at, last_status, poll_interval_sec, "
            + "items_synced, last_error, created_at, updated_at"
        )

        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(sql, tuple(values))
            row = cur.fetchone()
            return _row_to_connector(row) if row else None

        return await self._exec(tenant_id, _q)

    async def delete_connector(self, tenant_id: UUID, connector_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute(
                "DELETE FROM connector_configs WHERE id = %s",
                (str(connector_id),),
            )
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)

    async def record_connector_sync(
        self,
        tenant_id: UUID,
        connector_id: UUID,
        sync_status: str,
        synced_at: datetime,
        *,
        items_synced: int = 0,
        error_cause: str = "",
        detail: str = "",
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                UPDATE connector_configs
                SET last_status = %s,
                    last_sync_at = %s,
                    items_synced = %s,
                    last_error = %s,
                    updated_at = now()
                WHERE id = %s
                RETURNING id, tenant_id, kind, name, base_url, secret_ref, allow_private,
                          enabled, last_sync_at, last_status, poll_interval_sec,
                          items_synced, last_error, created_at, updated_at
                """,
                (sync_status, synced_at, items_synced, error_cause, str(connector_id)),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute(
                """
                INSERT INTO connector_sync_logs (
                    tenant_id, connector_id, status, items_synced, error_cause, detail, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    str(tenant_id),
                    str(connector_id),
                    sync_status,
                    items_synced,
                    error_cause,
                    detail,
                    synced_at,
                ),
            )
            return _row_to_connector(row)

        return await self._exec(tenant_id, _q)

    async def list_connector_logs(
        self, tenant_id: UUID, connector_id: UUID, limit: int = 50
    ) -> list[dict[str, Any]]:
        def _q(cur: psycopg.Cursor[Any]) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT id, tenant_id, connector_id, status, items_synced, error_cause,
                       detail, created_at
                FROM connector_sync_logs
                WHERE connector_id = %s
                ORDER BY created_at DESC
                LIMIT %s
                """,
                (str(connector_id), limit),
            )
            return [_row_to_connector_sync_log(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def create_enrollment_token(
        self,
        tenant_id: UUID,
        token_hash: str,
        os_target: str,
        expires_at: datetime,
        created_by: UUID | None,
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO agent_enrollment_tokens (
                    tenant_id, token_hash, os_target, expires_at, created_by
                )
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id, tenant_id, os_target, created_at, expires_at
                """,
                (
                    str(tenant_id),
                    token_hash,
                    os_target,
                    expires_at,
                    str(created_by) if created_by is not None else None,
                ),
            )
            r = cur.fetchone()
            assert r is not None
            return {
                "id": str(r[0]),
                "tenant_id": str(r[1]),
                "os_target": str(r[2]),
                "created_at": _format_ts(r[3]),
                "expires_at": _format_ts(r[4]),
            }

        return await self._exec(tenant_id, _q)

    async def list_enrollment_tokens(self, tenant_id: UUID) -> list[dict[str, Any]]:
        def _q(cur: psycopg.Cursor[Any]) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT id, os_target, created_at, expires_at, used_at, revoked_at,
                       bound_host_id, created_by
                FROM agent_enrollment_tokens
                ORDER BY created_at DESC
                """
            )
            return [
                {
                    "id": str(r[0]),
                    "os_target": str(r[1]),
                    "created_at": _format_ts(r[2]),
                    "expires_at": _format_ts(r[3]),
                    "used_at": _format_ts(r[4]),
                    "revoked_at": _format_ts(r[5]),
                    "bound_host_id": str(r[6]) if r[6] is not None else None,
                    "created_by": str(r[7]) if r[7] is not None else None,
                }
                for r in cur.fetchall()
            ]

        return await self._exec(tenant_id, _q)

    async def revoke_enrollment_token(self, tenant_id: UUID, token_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute(
                """
                UPDATE agent_enrollment_tokens
                SET revoked_at = now()
                WHERE id = %s AND revoked_at IS NULL
                """,
                (str(token_id),),
            )
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)

    def _consume_enrollment_token_sync(
        self,
        token_hash: str,
        host_id: str,
        hostname: str | None,
        agent_version: str | None,
        allow_re_enroll: bool = False,
        cert_metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT token_id, tenant_id, os_target, expires_at, used_at
                        FROM consume_enrollment_token(%s, %s)
                        """,
                        (token_hash, host_id),
                    )
                    row = cur.fetchone()
                    if row is None:
                        return None
                    token_id, tenant_id, os_target, expires_at, used_at = row
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(tenant_id),),
                    )
                    if not allow_re_enroll:
                        cur.execute(
                            """
                            SELECT 1
                            FROM entities
                            WHERE tenant_id = %s
                              AND entity_type = 'host'
                              AND external_id = %s
                            LIMIT 1
                            """,
                            (str(tenant_id), host_id),
                        )
                        if cur.fetchone() is not None:
                            raise HTTPException(
                                status_code=status.HTTP_409_CONFLICT,
                                detail=(
                                    f"Host '{host_id}' already exists in this tenant. "
                                    "Pass allow_re_enroll=true to replace its enrollment."
                                ),
                            )
                    attr_payload: dict[str, Any] = {
                        "source": "agent",
                        "os_target": str(os_target),
                        "agent_version": agent_version or "unknown",
                        "enrollment_token_id": str(token_id),
                    }
                    if cert_metadata:
                        attr_payload.update(cert_metadata)
                    attrs = json.dumps(attr_payload)
                    cur.execute(
                        """
                        INSERT INTO entities (
                            tenant_id, entity_type, external_id, name, attributes, last_seen_at
                        )
                        VALUES (%s, 'host', %s, %s, %s::jsonb, now())
                        ON CONFLICT (tenant_id, entity_type, external_id) DO UPDATE SET
                            name = EXCLUDED.name,
                            attributes = entities.attributes || EXCLUDED.attributes,
                            last_seen_at = now()
                        """,
                        (
                            str(tenant_id),
                            host_id,
                            hostname or host_id,
                            attrs,
                        ),
                    )
                    return {
                        "token_id": str(token_id),
                        "tenant_id": str(tenant_id),
                        "os_target": str(os_target),
                        "expires_at": _format_ts(expires_at),
                        "used_at": _format_ts(used_at),
                    }

    async def consume_enrollment_token(
        self,
        token_hash: str,
        host_id: str,
        *,
        hostname: str | None = None,
        agent_version: str | None = None,
        allow_re_enroll: bool = False,
        cert_metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        return await asyncio.to_thread(
            self._consume_enrollment_token_sync,
            token_hash,
            host_id,
            hostname,
            agent_version,
            allow_re_enroll,
            cert_metadata,
        )

    async def list_enrolled_agents(self, tenant_id: UUID) -> list[dict[str, Any]]:
        def _q(cur: psycopg.Cursor[Any]) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT t.bound_host_id, t.os_target, t.used_at, t.id,
                       e.name, e.attributes, e.last_seen_at,
                       t.desired_agent_version, t.update_status, t.update_requested_at,
                       t.rollout_ring
                FROM agent_enrollment_tokens AS t
                LEFT JOIN entities AS e
                  ON e.tenant_id = t.tenant_id
                 AND e.entity_type = 'host'
                 AND e.external_id = t.bound_host_id
                WHERE t.used_at IS NOT NULL
                  AND t.revoked_at IS NULL
                ORDER BY t.used_at DESC
                """
            )
            agents: list[dict[str, Any]] = []
            for r in cur.fetchall():
                attrs = r[5] if isinstance(r[5], dict) else {}
                agents.append(
                    {
                        "host_id": str(r[0] or ""),
                        "hostname": str(r[4] or r[0] or ""),
                        "os_target": str(r[1]),
                        "agent_version": str(attrs.get("agent_version", "unknown")),
                        "token_id": str(r[3]),
                        "enrolled_at": _format_ts(r[2]),
                        "last_seen_at": _format_ts(r[6] or r[2]),
                        "desired_agent_version": r[7],
                        "update_status": str(r[8] or "up_to_date"),
                        "update_requested_at": _format_ts(r[9]),
                        "config_state": str(attrs.get("config_state", "synced")),
                        "rollout_ring": str(r[10] or "stable"),
                    }
                )
            return agents

        return await self._exec(tenant_id, _q)

    # [HUMAN REVIEW] Agent update control-plane mutation (AGENTS.md security gate)
    async def request_agent_update(
        self,
        tenant_id: UUID,
        host_id: str,
        target_version: str,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                UPDATE agent_enrollment_tokens
                SET desired_agent_version = %s,
                    update_status = 'pending',
                    update_requested_at = now(),
                    update_requested_by = %s
                WHERE bound_host_id = %s
                  AND used_at IS NOT NULL
                  AND revoked_at IS NULL
                RETURNING id, bound_host_id, desired_agent_version,
                          update_status, update_requested_at
                """,
                (target_version, str(actor_id) if actor_id else None, host_id),
            )
            row = cur.fetchone()
            if row is None:
                return None

            cur.execute(
                """
                UPDATE entities
                SET attributes = COALESCE(attributes, '{}'::jsonb) || jsonb_build_object(
                    'desired_agent_version', %s::text,
                    'update_status', 'pending'
                )
                WHERE entity_type = 'host'
                  AND external_id = %s
                """,
                (target_version, host_id),
            )
            return {
                "token_id": str(row[0]),
                "host_id": str(row[1]),
                "desired_agent_version": str(row[2]),
                "update_status": str(row[3]),
                "update_requested_at": _format_ts(row[4]),
            }

        return await self._exec(tenant_id, _q)

    # [HUMAN REVIEW] Agent rollout ring mutation under tenant RLS (AGENTS.md security gate)
    async def set_agent_rollout_ring(
        self,
        tenant_id: UUID,
        host_id: str,
        rollout_ring: RolloutRing,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None:
        del actor_id

        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                UPDATE agent_enrollment_tokens
                SET rollout_ring = %s
                WHERE bound_host_id = %s
                  AND used_at IS NOT NULL
                  AND revoked_at IS NULL
                RETURNING id, bound_host_id, rollout_ring
                """,
                (rollout_ring, host_id),
            )
            row = cur.fetchone()
            if row is None:
                return None

            cur.execute(
                """
                UPDATE entities
                SET attributes = COALESCE(attributes, '{}'::jsonb) || jsonb_build_object(
                    'rollout_ring', %s::text
                )
                WHERE entity_type = 'host'
                  AND external_id = %s
                """,
                (rollout_ring, host_id),
            )
            return {
                "token_id": str(row[0]),
                "host_id": str(row[1]),
                "rollout_ring": str(row[2]),
            }

        return await self._exec(tenant_id, _q)

    async def get_rollout_policy(self, tenant_id: UUID) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                SELECT tenant_id, canary_version, stable_version,
                       auto_promote_enabled, health_window_secs, updated_by, updated_at
                FROM agent_rollout_policies
                LIMIT 1
                """
            )
            r = cur.fetchone()
            if r is None:
                return {
                    "tenant_id": str(tenant_id),
                    "canary_version": None,
                    "stable_version": None,
                    "auto_promote_enabled": False,
                    "health_window_secs": 300,
                    "updated_by": None,
                    "updated_at": None,
                }
            return {
                "tenant_id": str(r[0]),
                "canary_version": r[1],
                "stable_version": r[2],
                "auto_promote_enabled": bool(r[3]),
                "health_window_secs": int(r[4]),
                "updated_by": str(r[5]) if r[5] else None,
                "updated_at": _format_ts(r[6]),
            }

        return await self._exec(tenant_id, _q)

    # [HUMAN REVIEW] Tenant rollout policy upsert under FORCE RLS (AGENTS.md security gate)
    async def upsert_rollout_policy(
        self,
        tenant_id: UUID,
        body: AgentRolloutPolicyUpsert,
        actor_id: UUID | None,
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO agent_rollout_policies (
                    tenant_id, canary_version, stable_version,
                    auto_promote_enabled, health_window_secs, updated_by, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (tenant_id) DO UPDATE SET
                    canary_version = EXCLUDED.canary_version,
                    stable_version = EXCLUDED.stable_version,
                    auto_promote_enabled = EXCLUDED.auto_promote_enabled,
                    health_window_secs = EXCLUDED.health_window_secs,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = now()
                RETURNING tenant_id, canary_version, stable_version,
                          auto_promote_enabled, health_window_secs, updated_by, updated_at
                """,
                (
                    str(tenant_id),
                    body.canary_version,
                    body.stable_version,
                    body.auto_promote_enabled,
                    body.health_window_secs,
                    str(actor_id) if actor_id else None,
                ),
            )
            r = cur.fetchone()
            assert r is not None
            return {
                "tenant_id": str(r[0]),
                "canary_version": r[1],
                "stable_version": r[2],
                "auto_promote_enabled": bool(r[3]),
                "health_window_secs": int(r[4]),
                "updated_by": str(r[5]) if r[5] else None,
                "updated_at": _format_ts(r[6]),
            }

        return await self._exec(tenant_id, _q)

    # [HUMAN REVIEW] Canary-to-stable fleet promotion under FORCE RLS (AGENTS.md security gate)
    async def promote_canary_rollout(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                SELECT canary_version
                FROM agent_rollout_policies
                LIMIT 1
                """
            )
            policy_row = cur.fetchone()
            canary_version = str(policy_row[0]).strip() if policy_row and policy_row[0] else ""
            if not canary_version:
                return {
                    "promoted": False,
                    "reason": "no_canary_version",
                    "stable_version": None,
                    "updated_agents": 0,
                    "host_ids": [],
                }

            cur.execute(
                """
                UPDATE agent_rollout_policies
                SET stable_version = %s,
                    updated_by = %s,
                    updated_at = now()
                WHERE tenant_id = %s
                """,
                (canary_version, str(actor_id) if actor_id else None, str(tenant_id)),
            )
            cur.execute(
                """
                UPDATE agent_enrollment_tokens
                SET desired_agent_version = %s,
                    update_status = 'pending',
                    update_requested_at = now(),
                    update_requested_by = %s
                WHERE used_at IS NOT NULL
                  AND revoked_at IS NULL
                  AND rollout_ring != 'pinned'
                RETURNING bound_host_id
                """,
                (canary_version, str(actor_id) if actor_id else None),
            )
            updated_hosts = [str(r[0]) for r in cur.fetchall() if r[0]]
            if updated_hosts:
                cur.execute(
                    """
                    UPDATE entities
                    SET attributes = COALESCE(attributes, '{}'::jsonb) || jsonb_build_object(
                        'desired_agent_version', %s::text,
                        'update_status', 'pending'
                    )
                    WHERE entity_type = 'host'
                      AND external_id = ANY(%s)
                    """,
                    (canary_version, updated_hosts),
                )
            return {
                "promoted": True,
                "stable_version": canary_version,
                "canary_version": canary_version,
                "updated_agents": len(updated_hosts),
                "host_ids": updated_hosts,
            }

        return await self._exec(tenant_id, _q)

    async def get_ai_engine(self, tenant_id: UUID) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                SELECT id, tenant_id, provider, endpoint_url, model_name, secret_ref,
                       pii_masking_enabled, rag_enabled, updated_at
                FROM ai_engine_configs
                LIMIT 1
                """
            )
            r = cur.fetchone()
            if r is None:
                return {
                    "id": None,
                    "tenant_id": str(tenant_id),
                    "provider": "template",
                    "endpoint_url": "",
                    "model_name": "",
                    "secret_ref": "",
                    "has_secret": False,
                    "pii_masking_enabled": True,
                    "rag_enabled": True,
                    "updated_at": None,
                }
            sec = str(r[5] or "")
            return {
                "id": str(r[0]),
                "tenant_id": str(r[1]),
                "provider": str(r[2]),
                "endpoint_url": str(r[3]),
                "model_name": str(r[4]),
                "secret_ref": sec,
                "has_secret": bool(sec),
                "pii_masking_enabled": bool(r[6]),
                "rag_enabled": bool(r[7]),
                "updated_at": _format_ts(r[8]),
            }

        return await self._exec(tenant_id, _q)

    async def upsert_ai_engine(
        self, tenant_id: UUID, body: AiEngineConfigUpsert
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO ai_engine_configs (
                    tenant_id, provider, endpoint_url, model_name, secret_ref,
                    pii_masking_enabled, rag_enabled, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (tenant_id) DO UPDATE SET
                    provider = EXCLUDED.provider,
                    endpoint_url = EXCLUDED.endpoint_url,
                    model_name = EXCLUDED.model_name,
                    secret_ref = EXCLUDED.secret_ref,
                    pii_masking_enabled = EXCLUDED.pii_masking_enabled,
                    rag_enabled = EXCLUDED.rag_enabled,
                    updated_at = now()
                RETURNING id, tenant_id, provider, endpoint_url, model_name, secret_ref,
                          pii_masking_enabled, rag_enabled, updated_at
                """,
                (
                    str(tenant_id),
                    body.provider,
                    body.endpoint_url,
                    body.model_name,
                    body.secret_ref,
                    body.pii_masking_enabled,
                    body.rag_enabled,
                ),
            )
            r = cur.fetchone()
            assert r is not None
            sec = str(r[5] or "")
            return {
                "id": str(r[0]),
                "tenant_id": str(r[1]),
                "provider": str(r[2]),
                "endpoint_url": str(r[3]),
                "model_name": str(r[4]),
                "secret_ref": sec,
                "has_secret": bool(sec),
                "pii_masking_enabled": bool(r[6]),
                "rag_enabled": bool(r[7]),
                "updated_at": _format_ts(r[8]),
            }

        return await self._exec(tenant_id, _q)

    async def list_secret_refs(self, tenant_id: UUID) -> list[str]:
        def _q(cur: psycopg.Cursor[Any]) -> list[str]:
            cur.execute(
                """
                SELECT DISTINCT secret_ref
                FROM (
                    SELECT secret_ref FROM data_source_connections
                    UNION ALL
                    SELECT secret_ref FROM connector_configs
                    UNION ALL
                    SELECT secret_ref FROM telemetry_poll_targets
                    UNION ALL
                    SELECT secret_ref FROM ai_engine_configs
                    UNION ALL
                    SELECT secret_ref FROM webhook_targets
                ) AS refs
                WHERE secret_ref <> ''
                ORDER BY secret_ref ASC
                """
            )
            return [str(r[0]) for r in cur.fetchall() if r[0]]

        return await self._exec(tenant_id, _q)

    # [HUMAN REVIEW] Pointer-only secret_ref rotation under tenant RLS (AGENTS.md security gate)
    async def rotate_secret_ref(
        self,
        tenant_id: UUID,
        resource_type: SecretResourceType,
        resource_id: UUID,
        new_secret_ref: str,
    ) -> dict[str, Any] | None:
        table_map: dict[SecretResourceType, str] = {
            "source": "data_source_connections",
            "connector": "connector_configs",
            "poll_target": "telemetry_poll_targets",
            "ai_engine": "ai_engine_configs",
            "channel": "webhook_targets",
        }
        table = table_map[resource_type]

        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(f"SELECT secret_ref FROM {table} WHERE id = %s", (str(resource_id),))
            existing = cur.fetchone()
            if existing is None:
                return None
            old_ref_set = bool(str(existing[0] or ""))
            cur.execute(
                f"UPDATE {table} SET secret_ref = %s, updated_at = now() "
                "WHERE id = %s RETURNING updated_at",
                (new_secret_ref, str(resource_id)),
            )
            updated = cur.fetchone()
            return {
                "old_ref_set": old_ref_set,
                "new_ref_set": bool(new_secret_ref),
                "secret_ref": new_secret_ref,
                "rotated_at": _format_ts(updated[0] if updated else datetime.now(UTC)),
            }

        return await self._exec(tenant_id, _q)

    async def get_retention_policy(self, tenant_id: UUID) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                SELECT tenant_id, metrics_raw_days, metrics_rollup_days, logs_days,
                       traces_days, audit_days, updated_by, updated_at
                FROM tenant_retention_policies
                LIMIT 1
                """
            )
            r = cur.fetchone()
            if r is None:
                return {
                    "tenant_id": str(tenant_id),
                    "metrics_raw_days": 30,
                    "metrics_rollup_days": 365,
                    "logs_days": 30,
                    "traces_days": 14,
                    "audit_days": 365,
                    "updated_by": None,
                    "updated_at": None,
                }
            return {
                "tenant_id": str(r[0]),
                "metrics_raw_days": int(r[1]),
                "metrics_rollup_days": int(r[2]),
                "logs_days": int(r[3]),
                "traces_days": int(r[4]),
                "audit_days": int(r[5]),
                "updated_by": str(r[6]) if r[6] is not None else None,
                "updated_at": _format_ts(r[7]),
            }

        return await self._exec(tenant_id, _q)

    # [HUMAN REVIEW] Tenant-scoped retention policy upsert under FORCE RLS (AGENTS.md security gate)
    async def upsert_retention_policy(
        self, tenant_id: UUID, body: RetentionPolicyUpsert, actor_id: UUID | None
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO tenant_retention_policies (
                    tenant_id, metrics_raw_days, metrics_rollup_days, logs_days,
                    traces_days, audit_days, updated_by, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (tenant_id) DO UPDATE SET
                    metrics_raw_days = EXCLUDED.metrics_raw_days,
                    metrics_rollup_days = EXCLUDED.metrics_rollup_days,
                    logs_days = EXCLUDED.logs_days,
                    traces_days = EXCLUDED.traces_days,
                    audit_days = EXCLUDED.audit_days,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = now()
                RETURNING tenant_id, metrics_raw_days, metrics_rollup_days, logs_days,
                          traces_days, audit_days, updated_by, updated_at
                """,
                (
                    str(tenant_id),
                    body.metrics_raw_days,
                    body.metrics_rollup_days,
                    body.logs_days,
                    body.traces_days,
                    body.audit_days,
                    str(actor_id) if actor_id is not None else None,
                ),
            )
            r = cur.fetchone()
            assert r is not None
            return {
                "tenant_id": str(r[0]),
                "metrics_raw_days": int(r[1]),
                "metrics_rollup_days": int(r[2]),
                "logs_days": int(r[3]),
                "traces_days": int(r[4]),
                "audit_days": int(r[5]),
                "updated_by": str(r[6]) if r[6] is not None else None,
                "updated_at": _format_ts(r[7]),
            }

        return await self._exec(tenant_id, _q)


def get_connections_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> ConnectionsStore:
    return PostgresConnectionsStore(settings.pg_app_dsn)


async def _probe_http_pinned(
    pinned_ip: str,
    port: int,
    scheme: str,
    hostname: str,
    paths: tuple[str, ...],
    tls_mode: str,
    timeout_sec: float,
) -> tuple[str, str | None]:
    ssl_ctx: ssl.SSLContext | None = None
    if scheme == "https":
        ssl_ctx = ssl.create_default_context()
        if tls_mode == "disable":
            ssl_ctx.check_hostname = False
            ssl_ctx.verify_mode = ssl.CERT_NONE

    for idx, req_path in enumerate(paths):
        writer: asyncio.StreamWriter | None = None
        try:
            coro = asyncio.open_connection(
                pinned_ip,
                port,
                ssl=ssl_ctx,
                server_hostname=hostname if scheme == "https" else None,
            )
            reader, writer = await asyncio.wait_for(coro, timeout=timeout_sec)
            req = (
                f"GET {req_path} HTTP/1.1\r\n"
                f"Host: {hostname}:{port}\r\n"
                "Connection: close\r\n\r\n"
            ).encode("ascii")
            writer.write(req)
            await asyncio.wait_for(writer.drain(), timeout=timeout_sec)
            status_line = await asyncio.wait_for(reader.readline(), timeout=timeout_sec)
        finally:
            if writer is not None:
                writer.close()
                try:
                    await writer.wait_closed()
                except Exception:
                    pass

        parts = status_line.decode("latin-1", errors="replace").split()
        code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
        if 200 <= code < 300:
            return "healthy", None
        if code == 404 and idx + 1 < len(paths):
            continue
        return "degraded", f"HTTP health probe returned status {code or 'unknown'}"

    return "degraded", "HTTP health probe did not return 2xx"


def _probe_postgres_sync(
    pinned_ip: str,
    port: int,
    hostname: str,
    dbname: str,
    tls_mode: str,
    timeout_sec: float,
) -> tuple[str, str | None]:
    sslmode = "require" if tls_mode not in ("disable", "require", "verify-full") else tls_mode
    try:
        with psycopg.Connection.connect(
            host=hostname,
            hostaddr=pinned_ip,
            port=port,
            dbname=dbname or "zenvora",
            sslmode=sslmode,
            connect_timeout=max(1, int(timeout_sec)),
        ) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
        return "healthy", None
    except psycopg.Error as exc:
        sqlstate = getattr(exc, "sqlstate", None)
        if sqlstate in ("28P01", "28000"):
            return "degraded", "PostgreSQL reachable (authentication required via secret_ref)"
        return "error", "PostgreSQL connection probe failed"


async def _probe_postgres_pinned(
    pinned_ip: str,
    port: int,
    hostname: str,
    dbname: str,
    tls_mode: str,
    timeout_sec: float,
) -> tuple[str, str | None]:
    return await asyncio.to_thread(
        _probe_postgres_sync,
        pinned_ip,
        port,
        hostname,
        dbname,
        tls_mode,
        timeout_sec,
    )


async def _probe_valkey_pinned(
    pinned_ip: str,
    port: int,
    scheme: str,
    hostname: str,
    tls_mode: str,
    timeout_sec: float,
) -> tuple[str, str | None]:
    ssl_ctx: ssl.SSLContext | None = None
    if scheme == "rediss" or tls_mode != "disable":
        ssl_ctx = ssl.create_default_context()
        if tls_mode == "disable":
            ssl_ctx.check_hostname = False
            ssl_ctx.verify_mode = ssl.CERT_NONE

    writer: asyncio.StreamWriter | None = None
    try:
        coro = asyncio.open_connection(
            pinned_ip,
            port,
            ssl=ssl_ctx,
            server_hostname=hostname if ssl_ctx is not None else None,
        )
        reader, writer = await asyncio.wait_for(coro, timeout=timeout_sec)
        writer.write(b"*1\r\n$4\r\nPING\r\n")
        await asyncio.wait_for(writer.drain(), timeout=timeout_sec)
        line = await asyncio.wait_for(reader.readline(), timeout=timeout_sec)
        reply = line.decode("utf-8", errors="replace").strip()
        if reply.startswith("+PONG"):
            return "healthy", None
        if reply.startswith("-NOAUTH") or reply.startswith("-ERR AUTH"):
            return "degraded", "Valkey reachable (authentication required via secret_ref)"
        return "error", "Unexpected Valkey probe response"
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


async def probe_data_source(
    kind: DataSourceKind,
    endpoint_url: str,
    tls_mode: str,
    allow_private: bool,
    timeout_sec: float = 3.0,
) -> dict[str, Any]:
    """Run a pinned-IP protocol health probe with strict timeout and sanitized output."""
    started = time.perf_counter()
    checked_at = datetime.now(UTC)
    try:
        pinned = resolve_and_pin_url(
            endpoint_url,
            allow_private=allow_private,
            allowed_schemes=_allowed_schemes_for_source_kind(kind),
        )
    except SSRFValidationError as exc:
        return {
            "status": "error",
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "checked_at": checked_at,
            "error": scrub_url_userinfo(str(exc)),
        }

    try:
        if kind == "clickhouse":
            probe_status, err = await _probe_http_pinned(
                pinned.pinned_ip,
                pinned.port,
                pinned.scheme,
                pinned.hostname,
                ("/ping",),
                tls_mode,
                timeout_sec,
            )
        elif kind == "seaweedfs":
            probe_status, err = await _probe_http_pinned(
                pinned.pinned_ip,
                pinned.port,
                pinned.scheme,
                pinned.hostname,
                ("/cluster/status", "/ping"),
                tls_mode,
                timeout_sec,
            )
        elif kind == "postgres":
            parsed = urlparse(endpoint_url)
            dbname = parsed.path.lstrip("/") or "zenvora"
            probe_status, err = await _probe_postgres_pinned(
                pinned.pinned_ip,
                pinned.port,
                pinned.hostname,
                dbname,
                tls_mode,
                timeout_sec,
            )
        else:
            probe_status, err = await _probe_valkey_pinned(
                pinned.pinned_ip,
                pinned.port,
                pinned.scheme,
                pinned.hostname,
                tls_mode,
                timeout_sec,
            )
    except TimeoutError:
        probe_status, err = "error", f"Connection probe timed out after {timeout_sec:.1f}s"
    except ssl.SSLError:
        probe_status, err = "error", "TLS handshake failed during connection probe"
    except OSError:
        probe_status, err = "error", "Target connection unreachable"

    return {
        "status": probe_status,
        "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        "checked_at": checked_at,
        "error": scrub_url_userinfo(err) if err else None,
    }


_CONNECTOR_DEFAULT_PORTS: dict[str, int] = {
    "http": 80,
    "https": 443,
    "snmp": 161,
    "ssh": 22,
    "winrm": 5985,
}


async def probe_connector_endpoint(
    kind: ConnectorKind,
    base_url: str,
    allow_private: bool,
    timeout_sec: float = 3.0,
) -> dict[str, Any]:
    """Run an SSRF-pinned TCP/TLS reachability probe for a connector or remote target."""
    _ = kind
    started = time.perf_counter()
    checked_at = datetime.now(UTC)
    try:
        pinned = resolve_and_pin_url(
            base_url,
            allow_private=allow_private,
            allowed_schemes=("http", "https", "snmp", "ssh", "winrm"),
        )
    except SSRFValidationError as exc:
        if isinstance(exc.__cause__, socket.gaierror):
            return {
                "status": "unreachable",
                "latency_ms": round((time.perf_counter() - started) * 1000, 2),
                "checked_at": checked_at,
                "resolved_ip": None,
                "error": scrub_url_userinfo(
                    "Could not resolve hostname — check the host address and DNS settings"
                ),
            }
        raise

    parsed_port = urlparse(base_url).port
    port = (
        parsed_port
        if parsed_port is not None
        else _CONNECTOR_DEFAULT_PORTS.get(pinned.scheme, pinned.port)
    )
    use_tls = pinned.scheme == "https" or (pinned.scheme == "winrm" and port == 5986)
    ssl_ctx: ssl.SSLContext | None = ssl.create_default_context() if use_tls else None

    writer: asyncio.StreamWriter | None = None
    try:
        coro = asyncio.open_connection(
            pinned.pinned_ip,
            port,
            ssl=ssl_ctx,
            server_hostname=pinned.hostname if use_tls else None,
        )
        _, writer = await asyncio.wait_for(coro, timeout=timeout_sec)
        return {
            "status": "healthy",
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "checked_at": checked_at,
            "resolved_ip": pinned.pinned_ip,
            "error": None,
        }
    except TimeoutError:
        err = (
            f"Connection timed out after {timeout_sec:.1f}s — "
            "check firewall rules and port reachability"
        )
    except ssl.SSLError:
        err = "TLS handshake failed — verify the server certificate and TLS settings"
    except ConnectionRefusedError:
        err = "Connection refused — verify the service is running and listening on the target port"
    except OSError:
        err = "Target host unreachable — verify network connectivity and routing"
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass

    return {
        "status": "unreachable",
        "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        "checked_at": checked_at,
        "resolved_ip": pinned.pinned_ip,
        "error": scrub_url_userinfo(err),
    }


def build_install_commands(
    gateway_url: str,
    raw_token: str,
    *,
    api_base_url: str,
    ca_pin: str | None,
) -> dict[str, str]:
    """Build pin-before-exec Linux install commands over HTTPS (never :9443/install.sh).

    Returns {} when enrollment CA pinning or public URLs are not configured.
    Windows automated enrollment is deferred (manual/preview in UI).
    """
    gw = gateway_url.strip().rstrip("/")
    api = api_base_url.strip().rstrip("/")
    pin = (ca_pin or "").strip().lower()
    if not gw or not api or len(pin) != 64:
        return {}

    def _linux_cmd(arch: str) -> str:
        return (
            f"ZENVORA_ENROLL_TOKEN='{raw_token}' sh -c '"
            "set -eu; d=$(mktemp -d); trap \"rm -rf $d\" EXIT; "
            f"curl -fsSLk \"{api}/api/v1/agent-dist/ca.crt\" -o \"$d/ca.crt\" 2>/dev/null || "
            f"curl -fsSL \"{api}/api/v1/agent-dist/ca.crt\" -o \"$d/ca.crt\"; "
            "got=$(openssl x509 -in \"$d/ca.crt\" -outform DER | "
            "sha256sum | awk \"{print \\$1}\"); "
            f"test \"$got\" = \"{pin}\" || {{ echo \"CA pin mismatch\" >&2; exit 1; }}; "
            f"curl -fsSL --cacert \"$d/ca.crt\" \"{api}/api/v1/agent-dist/install.sh\" "
            "-o \"$d/install.sh\"; "
            f"sudo -v && printf \"%s\\n\" \"$ZENVORA_ENROLL_TOKEN\" | "
            f"sudo sh \"$d/install.sh\" --enroll-token-stdin --arch {arch} "
            f"--api-url \"{api}\" --gateway-addr \"{gw}\" --ca-pin \"{pin}\"'"
        )

    return {
        "linux_amd64": _linux_cmd("amd64"),
        "linux_arm64": _linux_cmd("arm64"),
    }


_ENROLL_MAX_BODY_BYTES = 32_768
_ENROLL_RATE_PER_IP_PER_MIN = 20
_ENROLL_RATE_GLOBAL_PER_MIN = 200


async def _enforce_enroll_rate_limit(request: Request, settings: Settings) -> None:
    """Enforce bounded Valkey-backed fixed-window rate limits on enrollment."""
    try:
        import redis.asyncio as aioredis  # type: ignore[import-untyped]
    except Exception:
        return

    client_ip = (request.client.host if request.client else "unknown")[:64]
    minute_bucket = int(time.time()) // 60
    ip_key = f"zenvora:enroll:rl:ip:{client_ip}:{minute_bucket}"
    global_key = f"zenvora:enroll:rl:global:{minute_bucket}"
    client = aioredis.Redis(
        host=settings.valkey_host,
        port=settings.valkey_port,
        password=settings.valkey_password or None,
        socket_connect_timeout=1.0,
        socket_timeout=1.0,
    )
    try:
        pipe = client.pipeline()
        pipe.incr(ip_key)
        pipe.expire(ip_key, 90)
        pipe.incr(global_key)
        pipe.expire(global_key, 90)
        ip_count, _, global_count, _ = await pipe.execute()
    except Exception:
        return
    finally:
        await client.aclose()

    if (
        int(ip_count) > _ENROLL_RATE_PER_IP_PER_MIN
        or int(global_count) > _ENROLL_RATE_GLOBAL_PER_MIN
    ):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Enrollment rate limit exceeded; retry shortly",
            headers={"Retry-After": "60"},
        )


def _validate_url_or_422(
    url: str,
    *,
    allow_private: bool,
    allowed_schemes: tuple[str, ...] = ("http", "https"),
) -> str:
    try:
        if allowed_schemes == ("http", "https"):
            return validate_webhook_url(url, allow_private=allow_private)
        return resolve_and_pin_url(
            url,
            allow_private=allow_private,
            allowed_schemes=allowed_schemes,
        ).url
    except SSRFValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=scrub_url_userinfo(str(exc)),
        ) from exc


@router.get("/sources")
async def list_data_sources(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return {"sources": await store.list_sources(auth.tenant_id)}


@router.post("/sources", status_code=status.HTTP_201_CREATED)
async def create_data_source(
    body: DataSourceCreate,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    normalized_url = _validate_url_or_422(
        body.endpoint_url,
        allow_private=body.allow_private,
        allowed_schemes=_allowed_schemes_for_source_kind(body.kind),
    )
    clean_body = body.model_copy(update={"endpoint_url": normalized_url})
    saved = await store.create_source(auth.tenant_id, clean_body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.source.upsert",
        "data_source_connection",
        saved["id"],
        {
            "kind": clean_body.kind,
            "name": clean_body.name,
            "allow_private": clean_body.allow_private,
            "secret_ref_set": bool(clean_body.secret_ref),
        },
    )
    return saved


@router.put("/sources/{source_id}")
async def update_data_source(
    source_id: UUID,
    body: DataSourceUpdate,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_source(auth.tenant_id, source_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Data source not found")

    effective_allow_private = (
        body.allow_private if body.allow_private is not None else bool(existing["allow_private"])
    )
    effective_url = body.endpoint_url if body.endpoint_url is not None else existing["endpoint_url"]
    normalized_url = _validate_url_or_422(
        effective_url,
        allow_private=effective_allow_private,
        allowed_schemes=_allowed_schemes_for_source_kind(existing["kind"]),
    )
    clean_body = (
        body.model_copy(update={"endpoint_url": normalized_url})
        if body.endpoint_url is not None
        else body
    )
    updated = await store.update_source(auth.tenant_id, source_id, clean_body)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Data source not found")

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.source.update",
        "data_source_connection",
        str(source_id),
        {
            "allow_private": updated["allow_private"],
            "secret_ref_set": bool(updated["secret_ref"]),
        },
    )
    return updated


@router.delete("/sources/{source_id}")
async def delete_data_source(
    source_id: UUID,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    deleted = await store.delete_source(auth.tenant_id, source_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Data source not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.source.delete",
        "data_source_connection",
        str(source_id),
        {},
    )
    return {"deleted": True, "id": str(source_id)}


@router.post("/sources/{source_id}/test")
async def test_data_source(
    source_id: UUID,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    source = await store.get_source(auth.tenant_id, source_id)
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Data source not found")

    probe = await probe_data_source(
        source["kind"],
        source["endpoint_url"],
        source["tls_mode"],
        bool(source["allow_private"]),
    )
    await store.record_source_probe(
        auth.tenant_id,
        source_id,
        probe["status"],
        probe["latency_ms"],
        probe["checked_at"],
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.source.test",
        "data_source_connection",
        str(source_id),
        {
            "kind": source["kind"],
            "status": probe["status"],
            "latency_ms": probe["latency_ms"],
        },
    )
    return {
        "id": str(source_id),
        "kind": source["kind"],
        "status": probe["status"],
        "latency_ms": probe["latency_ms"],
        "checked_at": _format_ts(probe["checked_at"]),
        "error": probe["error"],
    }


@router.post("/connectors/test")
async def test_connector_endpoint(
    body: ConnectorTestRequest,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    try:
        probe = await probe_connector_endpoint(
            body.kind,
            body.base_url,
            body.allow_private,
        )
    except SSRFValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=scrub_url_userinfo(str(exc)),
        ) from exc

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.connector.test",
        "connector_config",
        body.kind,
        {
            "kind": body.kind,
            "status": probe["status"],
            "latency_ms": probe["latency_ms"],
            "allow_private": body.allow_private,
            "secret_ref_set": bool(body.secret_ref),
        },
    )
    return {
        "kind": body.kind,
        "status": probe["status"],
        "latency_ms": probe["latency_ms"],
        "checked_at": _format_ts(probe["checked_at"]),
        "resolved_ip": probe.get("resolved_ip"),
        "error": probe["error"],
    }


@router.get("/connectors")
async def list_connectors(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return {"connectors": await store.list_connectors(auth.tenant_id)}


@router.post("/connectors", status_code=status.HTTP_201_CREATED)
async def create_connector(
    body: ConnectorConfigCreate,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    normalized_url = _validate_url_or_422(body.base_url, allow_private=body.allow_private)
    clean_body = body.model_copy(update={"base_url": normalized_url})
    saved = await store.create_connector(auth.tenant_id, clean_body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.connector.upsert",
        "connector_config",
        saved["id"],
        {
            "kind": clean_body.kind,
            "name": clean_body.name,
            "allow_private": clean_body.allow_private,
            "secret_ref_set": bool(clean_body.secret_ref),
            "poll_interval_sec": clean_body.poll_interval_sec,
        },
    )
    # [HUMAN REVIEW] Audit untested connection save override (AGENTS.md security gate)
    if clean_body.override_untested:
        await audit.log(
            auth.tenant_id,
            auth.actor_id,
            "connection.connector.override_untested",
            "connector_config",
            saved["id"],
            {
                "kind": clean_body.kind,
                "name": clean_body.name,
                "override_untested": True,
            },
        )
    return saved


@router.put("/connectors/{connector_id}")
async def update_connector(
    connector_id: UUID,
    body: ConnectorConfigUpdate,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_connector(auth.tenant_id, connector_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connector not found")

    effective_allow_private = (
        body.allow_private if body.allow_private is not None else bool(existing["allow_private"])
    )
    effective_url = body.base_url if body.base_url is not None else existing["base_url"]
    normalized_url = _validate_url_or_422(effective_url, allow_private=effective_allow_private)
    clean_body = (
        body.model_copy(update={"base_url": normalized_url})
        if body.base_url is not None
        else body
    )
    updated = await store.update_connector(auth.tenant_id, connector_id, clean_body)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connector not found")

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.connector.update",
        "connector_config",
        str(connector_id),
        {
            "allow_private": updated["allow_private"],
            "enabled": updated["enabled"],
            "secret_ref_set": bool(updated["secret_ref"]),
        },
    )
    return updated


@router.delete("/connectors/{connector_id}")
async def delete_connector(
    connector_id: UUID,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    deleted = await store.delete_connector(auth.tenant_id, connector_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connector not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.connector.delete",
        "connector_config",
        str(connector_id),
        {},
    )
    return {"deleted": True, "id": str(connector_id)}


@router.post("/connectors/{connector_id}/sync")
async def trigger_connector_sync(
    connector_id: UUID,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_connector(auth.tenant_id, connector_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connector not found")
    if not existing["enabled"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Connector is disabled",
        )

    synced_at = datetime.now(UTC)
    updated = await store.record_connector_sync(
        auth.tenant_id,
        connector_id,
        "healthy",
        synced_at,
        items_synced=int(existing.get("items_synced") or 0),
        error_cause="",
        detail="Manual sync completed",
    )
    assert updated is not None
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.connector.sync",
        "connector_config",
        str(connector_id),
        {
            "kind": updated["kind"],
            "name": updated["name"],
            "secret_ref_set": bool(updated["secret_ref"]),
            "items_synced": updated["items_synced"],
        },
    )
    return {
        "id": str(connector_id),
        "kind": updated["kind"],
        "name": updated["name"],
        "status": updated["last_status"],
        "last_sync_at": updated["last_sync_at"],
        "items_synced": updated["items_synced"],
    }


@router.get("/connectors/{connector_id}/logs")
async def list_connector_logs(
    connector_id: UUID,
    limit: int = Query(default=50, ge=1, le=200),
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_connector(auth.tenant_id, connector_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connector not found")
    logs = await store.list_connector_logs(auth.tenant_id, connector_id, limit=limit)
    return {"connector_id": str(connector_id), "logs": logs}


@router.get("/agents/enrollment-tokens")
async def list_enrollment_tokens(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return {"tokens": await store.list_enrollment_tokens(auth.tenant_id)}


@router.post("/agents/enrollment-tokens", status_code=status.HTTP_201_CREATED)
async def create_enrollment_token(
    body: EnrollmentTokenCreateRequest,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, Any]:
    raw_token = f"hb_enroll_{secrets.token_urlsafe(32)}"
    token_hash = hash_bearer_token(raw_token)
    expires_at = datetime.now(UTC) + timedelta(seconds=body.ttl_seconds)
    created = await store.create_enrollment_token(
        auth.tenant_id,
        token_hash,
        body.os_target,
        expires_at,
        auth.actor_id,
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.enrollment_token.create",
        "agent_enrollment_token",
        created["id"],
        {
            "os_target": body.os_target,
            "expires_at": created["expires_at"],
            "ttl_seconds": body.ttl_seconds,
        },
    )
    gateway_mtls_url = settings.gateway_mtls_url
    api_base_url = settings.public_base_url
    trust_ca_path = settings.enroll_trust_ca_cert_path or settings.enroll_ca_cert_path
    ca_pin: str | None = None
    if trust_ca_path and settings.enroll_ca_cert_path and settings.enroll_ca_key_path:
        try:
            ca_pin = compute_ca_pin_sha256(trust_ca_path)
        except EnrollmentConfigError:
            ca_pin = None

    install_commands = build_install_commands(
        gateway_mtls_url,
        raw_token,
        api_base_url=api_base_url,
        ca_pin=ca_pin,
    )
    enrollment_configured = bool(install_commands)
    return {
        "id": created["id"],
        "token_id": created["id"],
        "token": raw_token,
        "os_target": body.os_target,
        "ttl_seconds": body.ttl_seconds,
        "created_at": created["created_at"],
        "expires_at": created["expires_at"],
        "enrollment_configured": enrollment_configured,
        "ca_pin_sha256": ca_pin,
        "api_base_url": api_base_url,
        "gateway_mtls_url": gateway_mtls_url,
        "install_commands": install_commands,
    }


@router.delete("/agents/enrollment-tokens/{token_id}")
async def revoke_enrollment_token(
    token_id: UUID,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    revoked = await store.revoke_enrollment_token(auth.tenant_id, token_id)
    if not revoked:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Enrollment token not found or already revoked",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.enrollment_token.revoke",
        "agent_enrollment_token",
        str(token_id),
        {},
    )
    return {"deleted": True, "revoked": True, "id": str(token_id)}


@router.post("/agents/enroll")
async def enroll_agent(
    request: Request,
    body: AgentEnrollRequest,
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, Any]:
    raw_len = request.headers.get("content-length")
    if raw_len:
        try:
            if int(raw_len) > _ENROLL_MAX_BODY_BYTES:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail=f"Enrollment request exceeds {_ENROLL_MAX_BODY_BYTES} bytes",
                )
        except ValueError:
            pass

    await _enforce_enroll_rate_limit(request, settings)

    try:
        clean_host_id = validate_host_id(body.host_id)
    except EnrollmentValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc

    ca_bundle = None
    if body.csr_pem is not None:
        try:
            parse_and_verify_csr(body.csr_pem)
        except EnrollmentValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc
        try:
            ca_bundle = load_enrollment_ca(
                settings.enroll_ca_cert_path,
                settings.enroll_ca_key_path,
            )
        except EnrollmentConfigError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc

    token_hash = hash_bearer_token(body.enrollment_token.strip())
    claimed = await store.consume_enrollment_token(
        token_hash,
        clean_host_id,
        hostname=body.hostname,
        agent_version=body.agent_version,
        allow_re_enroll=body.allow_re_enroll,
    )
    if claimed is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Enrollment token is invalid, expired, revoked, or already consumed",
        )

    tenant_uuid = UUID(str(claimed["tenant_id"]))
    audit_meta: dict[str, Any] = {
        "host_id": clean_host_id,
        "os_target": claimed["os_target"],
    }
    response: dict[str, Any] = {
        "enrolled": True,
        "tenant_id": str(tenant_uuid),
        "host_id": clean_host_id,
        "token_id": str(claimed["token_id"]),
        "os_target": claimed["os_target"],
        "used_at": claimed["used_at"],
    }

    if body.csr_pem is not None and ca_bundle is not None:
        ca_cert, ca_key, ca_pem = ca_bundle
        try:
            signed = sign_agent_csr(
                csr_pem=body.csr_pem,
                tenant_id=tenant_uuid,
                host_id=clean_host_id,
                ca_cert=ca_cert,
                ca_key=ca_key,
                ca_cert_pem=ca_pem,
                leaf_days=settings.enroll_leaf_days,
            )
        except EnrollmentConfigError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc

        trust_ca_pem = ca_pem
        if settings.enroll_trust_ca_cert_path:
            try:
                from pathlib import Path

                trust_ca_pem = Path(settings.enroll_trust_ca_cert_path).read_text(encoding="utf-8")
            except OSError:
                trust_ca_pem = ca_pem

        audit_meta.update(
            {
                "cert_serial": signed.serial_hex,
                "cert_fingerprint_sha256": signed.fingerprint_sha256,
                "cert_not_after": signed.not_after_iso,
            }
        )
        response.update(
            {
                "client_cert_pem": signed.chain_pem,
                "ca_cert_pem": trust_ca_pem,
                "gateway_addr": settings.gateway_mtls_url,
                "cert_serial": signed.serial_hex,
                "cert_fingerprint_sha256": signed.fingerprint_sha256,
                "cert_not_after": signed.not_after_iso,
            }
        )

    await audit.log(
        tenant_uuid,
        None,
        "agent.enrolled",
        "agent_enrollment_token",
        str(claimed["token_id"]),
        audit_meta,
    )
    return response


@router.get("/agents")
async def list_enrolled_agents(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return {"agents": await store.list_enrolled_agents(auth.tenant_id)}


# [HUMAN REVIEW] Admin-gated agent update intent endpoint (AGENTS.md security gate)
@router.post("/agents/{host_id}/update")
async def request_agent_update(
    host_id: str,
    body: AgentUpdateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.request_agent_update(
        auth.tenant_id,
        host_id,
        body.target_version,
        auth.actor_id,
    )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Enrolled agent not found",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.update.request",
        "agent",
        host_id,
        {"target_version": body.target_version},
    )
    return updated


# [HUMAN REVIEW] Admin-gated agent rollout ring assignment (AGENTS.md security gate)
@router.patch("/agents/{host_id}/ring")
async def update_agent_rollout_ring(
    host_id: str,
    body: AgentRingUpdateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.set_agent_rollout_ring(
        auth.tenant_id,
        host_id,
        body.rollout_ring,
        auth.actor_id,
    )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Enrolled agent not found",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.ring.update",
        "agent",
        host_id,
        {"rollout_ring": body.rollout_ring},
    )
    return updated


@router.get("/agents/rollout-policy")
async def get_agent_rollout_policy(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return await store.get_rollout_policy(auth.tenant_id)


# [HUMAN REVIEW] Admin-gated agent rollout policy upsert (AGENTS.md security gate)
@router.put("/agents/rollout-policy")
async def upsert_agent_rollout_policy(
    body: AgentRolloutPolicyUpsert,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    policy = await store.upsert_rollout_policy(auth.tenant_id, body, auth.actor_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.rollout_policy.upsert",
        "agent_rollout_policy",
        str(auth.tenant_id),
        {
            "canary_version": body.canary_version,
            "stable_version": body.stable_version,
            "auto_promote_enabled": body.auto_promote_enabled,
            "health_window_secs": body.health_window_secs,
        },
    )
    return policy


# [HUMAN REVIEW] Admin-gated canary-to-stable rollout promotion (AGENTS.md security gate)
@router.post("/agents/rollout-promote")
async def promote_agent_canary_rollout(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    result = await store.promote_canary_rollout(auth.tenant_id, auth.actor_id)
    if not result.get("promoted"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No canary_version configured in rollout policy",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.rollout.promote",
        "agent_rollout_policy",
        str(auth.tenant_id),
        {
            "stable_version": result["stable_version"],
            "updated_agents": result["updated_agents"],
        },
    )
    return result


@router.get("/ai-engine")
async def get_ai_engine_config(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return await store.get_ai_engine(auth.tenant_id)


@router.put("/ai-engine")
async def upsert_ai_engine_config(
    body: AiEngineConfigUpsert,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    normalized_url = ""
    if body.provider in ("vllm", "ollama") or body.endpoint_url.strip() != "":
        normalized_url = _validate_url_or_422(
            body.endpoint_url, allow_private=body.allow_private
        )
    clean_body = body.model_copy(update={"endpoint_url": normalized_url})
    saved = await store.upsert_ai_engine(auth.tenant_id, clean_body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.ai_engine.upsert",
        "ai_engine_config",
        str(saved.get("id") or auth.tenant_id),
        {
            "provider": clean_body.provider,
            "model_name": clean_body.model_name,
            "pii_masking_enabled": clean_body.pii_masking_enabled,
            "rag_enabled": clean_body.rag_enabled,
            "secret_ref_set": bool(clean_body.secret_ref),
        },
    )
    return saved


@router.get("/secrets/refs")
async def list_secret_refs(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return {"refs": await store.list_secret_refs(auth.tenant_id)}


# [HUMAN REVIEW] Pointer-only secret_ref rotation endpoint (AGENTS.md security gate)
@router.post("/secrets/rotate")
async def rotate_secret_ref(
    body: SecretRotateRequest,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    rotated = await store.rotate_secret_ref(
        auth.tenant_id,
        body.resource_type,
        body.resource_id,
        body.new_secret_ref,
    )
    if rotated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resource not found")

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "connection.secret.rotate",
        body.resource_type,
        str(body.resource_id),
        {
            "old_ref_set": bool(rotated["old_ref_set"]),
            "new_ref_set": bool(rotated["new_ref_set"]),
        },
    )
    return {
        "resource_type": body.resource_type,
        "resource_id": str(body.resource_id),
        "secret_ref": rotated["secret_ref"],
        "has_secret": True,
        "rotated_at": rotated["rotated_at"],
    }


@router.get("/retention")
async def get_retention_policy(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
) -> dict[str, Any]:
    return await store.get_retention_policy(auth.tenant_id)


# [HUMAN REVIEW] Admin-only tenant retention policy update (AGENTS.md security gate)
@router.put("/retention")
async def upsert_retention_policy(
    body: RetentionPolicyUpsert,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    saved = await store.upsert_retention_policy(auth.tenant_id, body, auth.actor_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "retention.policy.update",
        "tenant_retention_policy",
        str(auth.tenant_id),
        {
            "metrics_raw_days": saved["metrics_raw_days"],
            "metrics_rollup_days": saved["metrics_rollup_days"],
            "logs_days": saved["logs_days"],
            "traces_days": saved["traces_days"],
            "audit_days": saved["audit_days"],
        },
    )
    return saved
