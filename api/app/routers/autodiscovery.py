"""Control-plane CRUD and triage approval for Auto-Discovery (Phase 50)."""

from __future__ import annotations

import asyncio
import json
from typing import Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator, model_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.routers.connections import validate_secret_ref

router = APIRouter(prefix="/api/v1/autodiscovery", tags=["autodiscovery"])


class SSRFGuardConfig(BaseModel):
    dns_pinning: bool = True
    block_loopback: bool = True
    block_link_local: bool = True
    block_multicast: bool = True
    allow_redirects: bool = False

    @model_validator(mode="after")
    def _enforce_fail_closed(self) -> SSRFGuardConfig:
        if not self.dns_pinning:
            raise ValueError("ssrf_guard.dns_pinning must be true")
        if not self.block_loopback:
            raise ValueError("ssrf_guard.block_loopback must be true")
        if not self.block_link_local:
            raise ValueError("ssrf_guard.block_link_local must be true")
        if not self.block_multicast:
            raise ValueError("ssrf_guard.block_multicast must be true")
        if self.allow_redirects is not False:
            raise ValueError("ssrf_guard.allow_redirects must be false")
        return self


class DiscoveryBudgets(BaseModel):
    max_targets_per_run: int = Field(default=1024, ge=1, le=4096)
    max_concurrency: int = Field(default=16, ge=1, le=64)
    max_requests_per_second: int = Field(default=50, ge=1, le=200)


class DiscoveryProbeConfig(BaseModel):
    protocol: Literal["snmp", "http", "https", "tcp", "icmp", "ssh", "winrm"]
    port: int | None = Field(default=None, ge=1, le=65535)
    secret_ref: str = Field(default="", max_length=512)

    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        if not value:
            return ""
        return validate_secret_ref(value)


class AutoDiscoveryPolicyCreate(BaseModel):
    apiVersion: Literal["zenvora/autodiscovery-policy/v1"] = "zenvora/autodiscovery-policy/v1"
    policy_id: UUID
    name: str = Field(min_length=1, max_length=128)
    enabled: bool = False
    site_id: str = Field(min_length=1, max_length=64)
    source_instance_id: UUID
    default_state: Literal["discovered_staged", "active"] = "discovered_staged"
    auto_enroll_enabled: bool = False
    ssrf_guard: SSRFGuardConfig = Field(default_factory=SSRFGuardConfig)
    budgets: DiscoveryBudgets = Field(default_factory=DiscoveryBudgets)
    probes: list[DiscoveryProbeConfig] = Field(default_factory=list, max_length=32)
    cidrs: list[str] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def _enforce_staged_default(self) -> AutoDiscoveryPolicyCreate:
        if self.default_state == "active" and not self.auto_enroll_enabled:
            raise ValueError("default_state='active' requires auto_enroll_enabled=true")
        return self


class PostgresAutoDiscoveryStore:
    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _connect_tenant(self, tenant_id: UUID) -> psycopg.Connection[Any]:
        conn = psycopg.connect(self._dsn)
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        return conn

    def _list_policies_sync(
        self,
        tenant_id: UUID,
        site_id: str | None,
        enabled: bool | None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if site_id is not None:
            clauses.append("site_id = %s")
            params.append(site_id)
        if enabled is not None:
            clauses.append("enabled = %s")
            params.append(enabled)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT id, policy_id, name, enabled, site_id, source_instance_id,
                   policy_json, default_state, auto_enroll_enabled, created_at, updated_at
            FROM autodiscovery_policies
            {where}
            ORDER BY name ASC
        """
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(sql, params)
            return [
                {
                    "id": str(r[0]),
                    "policy_id": str(r[1]),
                    "name": r[2],
                    "enabled": r[3],
                    "site_id": r[4],
                    "source_instance_id": str(r[5]),
                    "policy_json": r[6],
                    "default_state": r[7],
                    "auto_enroll_enabled": r[8],
                    "created_at": r[9].isoformat() if r[9] else None,
                    "updated_at": r[10].isoformat() if r[10] else None,
                }
                for r in cur.fetchall()
            ]

    def _upsert_policy_sync(
        self, tenant_id: UUID, body: AutoDiscoveryPolicyCreate
    ) -> dict[str, Any]:
        payload_json = json.dumps(body.model_dump(mode="json"))
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO autodiscovery_policies (
                    tenant_id, policy_id, name, enabled, site_id, source_instance_id,
                    policy_json, default_state, auto_enroll_enabled
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                ON CONFLICT (tenant_id, policy_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    enabled = EXCLUDED.enabled,
                    site_id = EXCLUDED.site_id,
                    source_instance_id = EXCLUDED.source_instance_id,
                    policy_json = EXCLUDED.policy_json,
                    default_state = EXCLUDED.default_state,
                    auto_enroll_enabled = EXCLUDED.auto_enroll_enabled,
                    updated_at = now()
                RETURNING id, created_at, updated_at
                """,
                (
                    str(tenant_id),
                    str(body.policy_id),
                    body.name,
                    body.enabled,
                    body.site_id,
                    str(body.source_instance_id),
                    payload_json,
                    body.default_state,
                    body.auto_enroll_enabled,
                ),
            )
            row = cur.fetchone()
            conn.commit()
            return {
                "id": str(row[0]),
                "policy_id": str(body.policy_id),
                "name": body.name,
                "enabled": body.enabled,
                "default_state": body.default_state,
                "created_at": row[1].isoformat() if row[1] else None,
                "updated_at": row[2].isoformat() if row[2] else None,
            }

    def _list_runs_sync(self, tenant_id: UUID, limit: int) -> list[dict[str, Any]]:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, policy_id, site_id, status, targets_scanned, entities_staged,
                       entities_auto_enrolled, edges_observed, started_at, finished_at,
                       error_summary
                FROM autodiscovery_runs
                ORDER BY started_at DESC
                LIMIT %s
                """,
                (limit,),
            )
            return [
                {
                    "id": str(r[0]),
                    "policy_id": str(r[1]),
                    "site_id": r[2],
                    "status": r[3],
                    "targets_scanned": r[4],
                    "entities_staged": r[5],
                    "entities_auto_enrolled": r[6],
                    "edges_observed": r[7],
                    "started_at": r[8].isoformat() if r[8] else None,
                    "finished_at": r[9].isoformat() if r[9] else None,
                    "error_summary": r[10],
                }
                for r in cur.fetchall()
            ]

    def _list_staged_sync(
        self, tenant_id: UUID, state: str, limit: int
    ) -> list[dict[str, Any]]:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, run_id, policy_id, site_id, source_instance_id, external_key,
                       display_name, entity_family, matched_pack_id, matched_pack_version,
                       fingerprint_json, state, reviewed_by, reviewed_at, created_at
                FROM discovered_entities_staged
                WHERE state = %s
                ORDER BY created_at DESC
                LIMIT %s
                """,
                (state, limit),
            )
            return [
                {
                    "id": str(r[0]),
                    "run_id": str(r[1]) if r[1] else None,
                    "policy_id": str(r[2]),
                    "site_id": r[3],
                    "source_instance_id": str(r[4]),
                    "external_key": r[5],
                    "display_name": r[6],
                    "entity_family": r[7],
                    "matched_pack_id": r[8],
                    "matched_pack_version": r[9],
                    "fingerprint_json": r[10],
                    "state": r[11],
                    "reviewed_by": r[12],
                    "reviewed_at": r[13].isoformat() if r[13] else None,
                    "created_at": r[14].isoformat() if r[14] else None,
                }
                for r in cur.fetchall()
            ]

    def _transition_staged_sync(
        self,
        tenant_id: UUID,
        entity_id: UUID,
        target_state: Literal["active", "ignored"],
        reviewer: str,
    ) -> dict[str, Any] | None:
        with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
            cur.execute(
                """
                UPDATE discovered_entities_staged
                SET state = %s,
                    reviewed_by = %s,
                    reviewed_at = now()
                WHERE id = %s AND state = 'discovered_staged'
                RETURNING id, external_key, state, reviewed_by, reviewed_at
                """,
                (target_state, reviewer, str(entity_id)),
            )
            row = cur.fetchone()
            conn.commit()
            if not row:
                return None
            return {
                "id": str(row[0]),
                "external_key": row[1],
                "state": row[2],
                "reviewed_by": row[3],
                "reviewed_at": row[4].isoformat() if row[4] else None,
            }


def _get_store(settings: Settings = Depends(get_settings)) -> PostgresAutoDiscoveryStore:  # noqa: B008
    return PostgresAutoDiscoveryStore(settings.pg_app_dsn)


@router.get("/policies")
async def list_policies(
    site_id: str | None = Query(default=None),
    enabled: bool | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("telemetry:read")),  # noqa: B008
    store: PostgresAutoDiscoveryStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    items = await asyncio.to_thread(store._list_policies_sync, auth.tenant_id, site_id, enabled)
    return {"items": items}


@router.post("/policies", status_code=status.HTTP_201_CREATED)
async def upsert_policy(
    body: AutoDiscoveryPolicyCreate,
    auth: AuthContext = Depends(require_permission("telemetry:write")),  # noqa: B008
    store: PostgresAutoDiscoveryStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    result = await asyncio.to_thread(store._upsert_policy_sync, auth.tenant_id, body)
    audit.emit(
        tenant_id=auth.tenant_id,
        actor=str(auth.actor_id or auth.role),
        action="autodiscovery_policy.upsert",
        target=str(body.policy_id),
        outcome="success",
    )
    return result


@router.get("/runs")
async def list_runs(
    limit: int = Query(default=50, ge=1, le=200),
    auth: AuthContext = Depends(require_permission("telemetry:read")),  # noqa: B008
    store: PostgresAutoDiscoveryStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    items = await asyncio.to_thread(store._list_runs_sync, auth.tenant_id, limit)
    return {"items": items}


@router.get("/staged")
async def list_staged_entities(
    state: Literal["discovered_staged", "active", "ignored"] = Query(default="discovered_staged"),
    limit: int = Query(default=100, ge=1, le=500),
    auth: AuthContext = Depends(require_permission("telemetry:read")),  # noqa: B008
    store: PostgresAutoDiscoveryStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    items = await asyncio.to_thread(store._list_staged_sync, auth.tenant_id, state, limit)
    return {"items": items}


@router.post("/staged/{entity_id}/approve")
async def approve_staged_entity(
    entity_id: UUID,
    auth: AuthContext = Depends(require_permission("telemetry:write")),  # noqa: B008
    store: PostgresAutoDiscoveryStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await asyncio.to_thread(
        store._transition_staged_sync,
        auth.tenant_id,
        entity_id,
        "active",
        str(auth.actor_id or auth.role),
    )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Staged entity not found or not in discovered_staged state",
        )
    audit.emit(
        tenant_id=auth.tenant_id,
        actor=str(auth.actor_id or auth.role),
        action="autodiscovery_staged.approve",
        target=str(entity_id),
        outcome="success",
    )
    return updated


@router.post("/staged/{entity_id}/ignore")
async def ignore_staged_entity(
    entity_id: UUID,
    auth: AuthContext = Depends(require_permission("telemetry:write")),  # noqa: B008
    store: PostgresAutoDiscoveryStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await asyncio.to_thread(
        store._transition_staged_sync,
        auth.tenant_id,
        entity_id,
        "ignored",
        str(auth.actor_id or auth.role),
    )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Staged entity not found or not in discovered_staged state",
        )
    audit.emit(
        tenant_id=auth.tenant_id,
        actor=str(auth.actor_id or auth.role),
        action="autodiscovery_staged.ignore",
        target=str(entity_id),
        outcome="success",
    )
    return updated
