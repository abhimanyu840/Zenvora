"""Control-plane CRUD for signed Universal Profile Packs (Phase 50)."""

from __future__ import annotations

import asyncio
import json
from typing import Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.routers.connections import validate_secret_ref

router = APIRouter(prefix="/api/v1/profile-packs", tags=["profile-packs"])


class PackSignature(BaseModel):
    algorithm: Literal["ed25519"]
    key_id: str = Field(min_length=1, max_length=128)
    content_sha256: str = Field(pattern=r"^[a-fA-F0-9]{64}$")
    signature_b64: str = Field(default="", max_length=512)


class PackLocalJsonConfig(BaseModel):
    enabled: bool = False
    max_body_bytes: int = Field(default=1048576, ge=1, le=1048576)


class PackAuthConfig(BaseModel):
    secret_ref: str = Field(default="", max_length=512)

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        if not value:
            return ""
        return validate_secret_ref(value)


class UniversalProfilePackCreate(BaseModel):
    apiVersion: Literal["zenvora/universal-profile-pack/v1"]
    pack_id: str = Field(min_length=1, max_length=128, pattern=r"^[a-z0-9][a-z0-9._-]*$")
    version: str = Field(min_length=1, max_length=64)
    vendor: str = Field(min_length=1, max_length=128)
    product: str = Field(min_length=1, max_length=128)
    domain: str = Field(min_length=1, max_length=64)
    status: Literal["draft", "active", "deprecated"] = "active"
    protocols: list[str] = Field(min_length=1, max_length=16)
    source_instance_id: UUID | None = None
    legacy_source_api_version: str | None = Field(default=None, max_length=64)
    cel_cost_limit: int = Field(default=10000, ge=1, le=10000)
    max_labels: int = Field(default=16, ge=1, le=16)
    max_label_value_bytes: int = Field(default=128, ge=1, le=128)
    local_json: PackLocalJsonConfig = Field(default_factory=PackLocalJsonConfig)
    auth: PackAuthConfig = Field(default_factory=PackAuthConfig)
    signature: PackSignature
    spec: dict[str, Any] = Field(default_factory=dict)


class PostgresProfilePackStore:
    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _connect_tenant(self, tenant_id: UUID) -> psycopg.Connection[Any]:
        conn = psycopg.connect(self._dsn)
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        return conn

    def _list_sync(
        self,
        tenant_id: UUID,
        domain: str | None,
        status_filter: str | None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if domain:
            clauses.append("domain = %s")
            params.append(domain)
        if status_filter:
            clauses.append("status = %s")
            params.append(status_filter)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT id, pack_id, version, vendor, product, domain, status, protocols,
                   pack_json, signature_key_id, content_sha256, source_instance_id,
                   legacy_source_api_version, created_at, updated_at
            FROM universal_profile_packs
            {where}
            ORDER BY pack_id ASC, created_at DESC
        """
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(sql, params)
            return [
                {
                    "id": str(r[0]),
                    "pack_id": r[1],
                    "version": r[2],
                    "vendor": r[3],
                    "product": r[4],
                    "domain": r[5],
                    "status": r[6],
                    "protocols": r[7],
                    "pack_json": r[8],
                    "signature_key_id": r[9],
                    "content_sha256": r[10],
                    "source_instance_id": str(r[11]) if r[11] else None,
                    "legacy_source_api_version": r[12],
                    "created_at": r[13].isoformat() if r[13] else None,
                    "updated_at": r[14].isoformat() if r[14] else None,
                }
                for r in cur.fetchall()
            ]

    def _get_sync(
        self, tenant_id: UUID, pack_id: str, version: str | None
    ) -> dict[str, Any] | None:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            if version:
                cur.execute(
                    """
                    SELECT id, pack_id, version, vendor, product, domain, status, protocols,
                           pack_json, signature_key_id, content_sha256, source_instance_id,
                           legacy_source_api_version, created_at, updated_at
                    FROM universal_profile_packs
                    WHERE pack_id = %s AND version = %s
                    """,
                    (pack_id, version),
                )
            else:
                cur.execute(
                    """
                    SELECT id, pack_id, version, vendor, product, domain, status, protocols,
                           pack_json, signature_key_id, content_sha256, source_instance_id,
                           legacy_source_api_version, created_at, updated_at
                    FROM universal_profile_packs
                    WHERE pack_id = %s
                    ORDER BY created_at DESC
                    LIMIT 1
                    """,
                    (pack_id,),
                )
            r = cur.fetchone()
            if not r:
                return None
            return {
                "id": str(r[0]),
                "pack_id": r[1],
                "version": r[2],
                "vendor": r[3],
                "product": r[4],
                "domain": r[5],
                "status": r[6],
                "protocols": r[7],
                "pack_json": r[8],
                "signature_key_id": r[9],
                "content_sha256": r[10],
                "source_instance_id": str(r[11]) if r[11] else None,
                "legacy_source_api_version": r[12],
                "created_at": r[13].isoformat() if r[13] else None,
                "updated_at": r[14].isoformat() if r[14] else None,
            }

    def _upsert_sync(self, tenant_id: UUID, body: UniversalProfilePackCreate) -> dict[str, Any]:
        payload_json = json.dumps(body.model_dump(mode="json"))
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO universal_profile_packs (
                    tenant_id, source_instance_id, pack_id, version, vendor, product,
                    domain, status, protocols, pack_json, signature_key_id,
                    content_sha256, legacy_source_api_version
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s)
                ON CONFLICT (tenant_id, pack_id, version) DO UPDATE SET
                    source_instance_id = EXCLUDED.source_instance_id,
                    vendor = EXCLUDED.vendor,
                    product = EXCLUDED.product,
                    domain = EXCLUDED.domain,
                    status = EXCLUDED.status,
                    protocols = EXCLUDED.protocols,
                    pack_json = EXCLUDED.pack_json,
                    signature_key_id = EXCLUDED.signature_key_id,
                    content_sha256 = EXCLUDED.content_sha256,
                    legacy_source_api_version = EXCLUDED.legacy_source_api_version,
                    updated_at = now()
                RETURNING id, created_at, updated_at
                """,
                (
                    str(tenant_id),
                    str(body.source_instance_id) if body.source_instance_id else None,
                    body.pack_id,
                    body.version,
                    body.vendor,
                    body.product,
                    body.domain,
                    body.status,
                    body.protocols,
                    payload_json,
                    body.signature.key_id,
                    body.signature.content_sha256,
                    body.legacy_source_api_version,
                ),
            )
            row = cur.fetchone()
            conn.commit()
            return {
                "id": str(row[0]),
                "pack_id": body.pack_id,
                "version": body.version,
                "status": body.status,
                "created_at": row[1].isoformat() if row[1] else None,
                "updated_at": row[2].isoformat() if row[2] else None,
            }

    def _delete_sync(self, tenant_id: UUID, pack_id: str, version: str) -> bool:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                "DELETE FROM universal_profile_packs WHERE pack_id = %s AND version = %s",
                (pack_id, version),
            )
            deleted = cur.rowcount > 0
            conn.commit()
            return deleted


def _get_store(settings: Settings = Depends(get_settings)) -> PostgresProfilePackStore:  # noqa: B008
    return PostgresProfilePackStore(settings.pg_app_dsn)


@router.get("")
async def list_profile_packs(
    domain: str | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    auth: AuthContext = Depends(require_permission("telemetry:read")),  # noqa: B008
    store: PostgresProfilePackStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    items = await asyncio.to_thread(store._list_sync, auth.tenant_id, domain, status_filter)
    return {"items": items}


@router.get("/{pack_id}")
async def get_profile_pack(
    pack_id: str,
    version: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("telemetry:read")),  # noqa: B008
    store: PostgresProfilePackStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    item = await asyncio.to_thread(store._get_sync, auth.tenant_id, pack_id, version)
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile pack not found")
    return item


@router.post("", status_code=status.HTTP_201_CREATED)
async def upsert_profile_pack(
    body: UniversalProfilePackCreate,
    auth: AuthContext = Depends(require_permission("telemetry:write")),  # noqa: B008
    store: PostgresProfilePackStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    result = await asyncio.to_thread(store._upsert_sync, auth.tenant_id, body)
    audit.emit(
        tenant_id=auth.tenant_id,
        actor=str(auth.actor_id or auth.role),
        action="profile_pack.upsert",
        target=f"{body.pack_id}@{body.version}",
        outcome="success",
    )
    return result


@router.delete("/{pack_id}/{version}")
async def delete_profile_pack(
    pack_id: str,
    version: str,
    auth: AuthContext = Depends(require_permission("telemetry:write")),  # noqa: B008
    store: PostgresProfilePackStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    deleted = await asyncio.to_thread(store._delete_sync, auth.tenant_id, pack_id, version)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile pack not found")
    audit.emit(
        tenant_id=auth.tenant_id,
        actor=str(auth.actor_id or auth.role),
        action="profile_pack.delete",
        target=f"{pack_id}@{version}",
        outcome="success",
    )
    return {"deleted": True, "pack_id": pack_id, "version": version}
