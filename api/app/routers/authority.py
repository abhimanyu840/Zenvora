"""Tenant-scoped attribute authority policies, conflicts, and audited manual overrides.

[HUMAN REVIEW] Enforces RBAC permissions, PostgreSQL FORCE ROW LEVEL SECURITY via
app.tenant_id, and immutable audit_logs entries for manual override mutations.
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.audit import append_audit_log
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission

router = APIRouter(prefix="/api/v1/authority", tags=["authority"])

StaleFallbackMode = Literal["allow_lower_rank_if_fresh", "keep_last_known", "mark_unknown"]


class AuthorityPolicyUpsertRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    authorities: list[str] = Field(default_factory=list, max_length=32)
    max_age_seconds: int | None = Field(default=None, ge=0)
    stale_fallback: StaleFallbackMode = "allow_lower_rank_if_fresh"
    enabled: bool = True


class ManualOverrideCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entity_id: UUID
    attribute_name: str = Field(min_length=1, max_length=128)
    override_value: Any
    reason: str = Field(min_length=1, max_length=512)
    expires_at: datetime | None = None

    @model_validator(mode="after")
    def _validate_non_empty_value(self) -> ManualOverrideCreateRequest:
        if self.override_value is None or self.override_value == "":
            raise ValueError("override_value must be non-empty")
        return self


def _parse_json(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    if isinstance(raw, str):
        return json.loads(raw)
    return raw


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def _list_policies_sync(
    dsn: str,
    tenant_id: UUID,
    entity_type: str | None,
) -> list[dict[str, Any]]:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            if entity_type:
                cur.execute(
                    """
                    SELECT id, entity_type, attribute_name, authorities, max_age_seconds,
                           stale_fallback, enabled, updated_by, updated_at
                    FROM attribute_authority_policies
                    WHERE tenant_id = %s AND entity_type = %s
                    ORDER BY entity_type, attribute_name
                    """,
                    (str(tenant_id), entity_type),
                )
            else:
                cur.execute(
                    """
                    SELECT id, entity_type, attribute_name, authorities, max_age_seconds,
                           stale_fallback, enabled, updated_by, updated_at
                    FROM attribute_authority_policies
                    WHERE tenant_id = %s
                    ORDER BY entity_type, attribute_name
                    """,
                    (str(tenant_id),),
                )
            rows = cur.fetchall()
    return [
        {
            "id": str(r[0]),
            "entity_type": str(r[1]),
            "attribute_name": str(r[2]),
            "authorities": _parse_json(r[3], []),
            "max_age_seconds": r[4],
            "stale_fallback": str(r[5]),
            "enabled": bool(r[6]),
            "updated_by": r[7],
            "updated_at": _iso(r[8]),
        }
        for r in rows
    ]


def _upsert_policy_sync(
    dsn: str,
    tenant_id: UUID,
    entity_type: str,
    attribute_name: str,
    body: AuthorityPolicyUpsertRequest,
    updated_by: str,
) -> dict[str, Any]:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    INSERT INTO attribute_authority_policies (
                        tenant_id, entity_type, attribute_name, authorities,
                        max_age_seconds, stale_fallback, enabled, updated_by
                    )
                    VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s, %s)
                    ON CONFLICT (tenant_id, entity_type, attribute_name) DO UPDATE
                    SET authorities = EXCLUDED.authorities,
                        max_age_seconds = EXCLUDED.max_age_seconds,
                        stale_fallback = EXCLUDED.stale_fallback,
                        enabled = EXCLUDED.enabled,
                        updated_by = EXCLUDED.updated_by,
                        updated_at = now()
                    RETURNING id, entity_type, attribute_name, authorities, max_age_seconds,
                              stale_fallback, enabled, updated_by, updated_at
                    """,
                    (
                        str(tenant_id),
                        entity_type,
                        attribute_name,
                        json.dumps(body.authorities),
                        body.max_age_seconds,
                        body.stale_fallback,
                        body.enabled,
                        updated_by,
                    ),
                )
                r = cur.fetchone()
    if r is None:
        raise RuntimeError("Failed to upsert attribute_authority_policies")
    return {
        "id": str(r[0]),
        "entity_type": str(r[1]),
        "attribute_name": str(r[2]),
        "authorities": _parse_json(r[3], []),
        "max_age_seconds": r[4],
        "stale_fallback": str(r[5]),
        "enabled": bool(r[6]),
        "updated_by": r[7],
        "updated_at": _iso(r[8]),
    }


def _list_conflicts_sync(
    dsn: str,
    tenant_id: UUID,
    status_filter: str | None,
    entity_id: UUID | None,
    limit: int,
) -> list[dict[str, Any]]:
    clauses = ["tenant_id = %s"]
    params: list[Any] = [str(tenant_id)]
    if status_filter is not None:
        clauses.append("status = %s")
        params.append(status_filter)
    if entity_id is not None:
        clauses.append("entity_id = %s")
        params.append(str(entity_id))
    params.append(limit)
    where_sql = " AND ".join(clauses)

    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            cur.execute(
                f"""
                SELECT id, entity_id, attribute_name, winning_value,
                       winning_source_instance_id, resolution_reason,
                       competing_assertions, status, detected_at, updated_at
                FROM attribute_conflicts
                WHERE {where_sql}
                ORDER BY updated_at DESC
                LIMIT %s
                """,
                tuple(params),
            )
            rows = cur.fetchall()
    return [
        {
            "id": str(r[0]),
            "entity_id": str(r[1]),
            "attribute_name": str(r[2]),
            "winning_value": _parse_json(r[3], None),
            "winning_source_instance_id": str(r[4]) if r[4] is not None else None,
            "resolution_reason": str(r[5]),
            "competing_assertions": _parse_json(r[6], []),
            "status": str(r[7]),
            "detected_at": _iso(r[8]),
            "updated_at": _iso(r[9]),
        }
        for r in rows
    ]


def _create_override_sync(
    dsn: str,
    tenant_id: UUID,
    body: ManualOverrideCreateRequest,
    actor: str,
) -> dict[str, Any]:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    INSERT INTO attribute_manual_overrides (
                        tenant_id, entity_id, attribute_name, override_value,
                        actor, reason, expires_at
                    )
                    VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s)
                    RETURNING id, entity_id, attribute_name, override_value,
                              actor, reason, expires_at, revoked_at, created_at
                    """,
                    (
                        str(tenant_id),
                        str(body.entity_id),
                        body.attribute_name,
                        json.dumps(body.override_value),
                        actor,
                        body.reason,
                        body.expires_at,
                    ),
                )
                r = cur.fetchone()
    if r is None:
        raise RuntimeError("Failed to create attribute_manual_overrides")
    return {
        "id": str(r[0]),
        "entity_id": str(r[1]),
        "attribute_name": str(r[2]),
        "override_value": _parse_json(r[3], None),
        "actor": str(r[4]),
        "reason": str(r[5]),
        "expires_at": _iso(r[6]),
        "revoked_at": _iso(r[7]),
        "created_at": _iso(r[8]),
    }


def _revoke_override_sync(
    dsn: str,
    tenant_id: UUID,
    override_id: UUID,
) -> dict[str, Any] | None:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    UPDATE attribute_manual_overrides
                    SET revoked_at = now()
                    WHERE tenant_id = %s AND id = %s AND revoked_at IS NULL
                    RETURNING id, entity_id, attribute_name, revoked_at
                    """,
                    (str(tenant_id), str(override_id)),
                )
                r = cur.fetchone()
    if r is None:
        return None
    return {
        "id": str(r[0]),
        "entity_id": str(r[1]),
        "attribute_name": str(r[2]),
        "revoked_at": _iso(r[3]),
    }


@router.get("/policies")
async def list_authority_policies(
    auth: Annotated[AuthContext, Depends(require_permission("resolution:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
    entity_type: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
) -> dict[str, Any]:
    """List tenant-scoped attribute authority policies."""
    policies = await asyncio.to_thread(
        _list_policies_sync, settings.pg_app_dsn, auth.tenant_id, entity_type
    )
    return {"tenant_id": str(auth.tenant_id), "policies": policies}


@router.put("/policies/{entity_type}/{attribute_name}")
async def upsert_authority_policy(
    entity_type: str,
    attribute_name: str,
    body: AuthorityPolicyUpsertRequest,
    auth: Annotated[AuthContext, Depends(require_permission("authority:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Create or update an attribute authority policy for an entity type and attribute."""
    updated_by = str(auth.actor_id) if auth.actor_id is not None else auth.auth_method
    policy = await asyncio.to_thread(
        _upsert_policy_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        entity_type,
        attribute_name,
        body,
        updated_by,
    )
    return {"tenant_id": str(auth.tenant_id), "policy": policy}


@router.get("/conflicts")
async def list_attribute_conflicts(
    auth: Annotated[AuthContext, Depends(require_permission("resolution:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
    status_filter: Annotated[
        Literal["open", "overridden", "resolved"] | None, Query(alias="status")
    ] = None,
    entity_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, Any]:
    """List detected attribute conflicts with competing source assertions."""
    conflicts = await asyncio.to_thread(
        _list_conflicts_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        status_filter,
        entity_id,
        limit,
    )
    return {"tenant_id": str(auth.tenant_id), "conflicts": conflicts}


@router.post("/overrides", status_code=status.HTTP_201_CREATED)
async def create_manual_override(
    body: ManualOverrideCreateRequest,
    auth: Annotated[AuthContext, Depends(require_permission("authority:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Create an audited manual attribute override."""
    actor = str(auth.actor_id) if auth.actor_id is not None else auth.auth_method
    override = await asyncio.to_thread(
        _create_override_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        body,
        actor,
    )
    audit_log_id = await append_audit_log(
        settings.pg_app_dsn,
        auth.tenant_id,
        auth.actor_id,
        "authority.override.create",
        "attribute_manual_override",
        override["id"],
        {
            "entity_id": str(body.entity_id),
            "attribute_name": body.attribute_name,
            "reason": body.reason,
            "expires_at": override["expires_at"],
        },
    )
    override["audit_log_id"] = audit_log_id
    return {"tenant_id": str(auth.tenant_id), "override": override}


@router.delete("/overrides/{override_id}")
async def revoke_manual_override(
    override_id: UUID,
    auth: Annotated[AuthContext, Depends(require_permission("authority:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Revoke a manual attribute override and record an immutable audit log entry."""
    revoked = await asyncio.to_thread(
        _revoke_override_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        override_id,
    )
    if revoked is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Active manual override not found",
        )
    audit_log_id = await append_audit_log(
        settings.pg_app_dsn,
        auth.tenant_id,
        auth.actor_id,
        "authority.override.revoke",
        "attribute_manual_override",
        revoked["id"],
        {
            "entity_id": revoked["entity_id"],
            "attribute_name": revoked["attribute_name"],
            "revoked_at": revoked["revoked_at"],
        },
    )
    revoked["audit_log_id"] = audit_log_id
    return {"tenant_id": str(auth.tenant_id), "override": revoked}
