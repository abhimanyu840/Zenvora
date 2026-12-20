"""Tenant-scoped optional CMDB inventory adapter and dry-run reconciliation router (Phase 53).

[HUMAN REVIEW] Enforces:
- PostgreSQL FORCE ROW LEVEL SECURITY via app.tenant_id.
- SSRF validation (validate_webhook_url) & Vault pointer validation (validate_secret_ref).
- Static allowlisted read-only templates (arbitrary SQL forbidden).
- Dry-run-first plan -> approve -> apply with max_tombstone_ratio circuit breaker.
- Admin RBAC (cmdb:writeback) and immutable audit_logs on approve and apply.
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
from connectors.inventory.adapters import (
    VALID_ADAPTER_KINDS,
    VALID_ADAPTER_MODES,
    validate_inventory_adapter_config,
)
from connectors.inventory.reconciler import (
    MAX_APPLY_BATCH_SIZE,
    ReconciliationPlan,
    apply_reconciliation_plan,
    build_reconciliation_plan,
)
from connectors.manifests.errors import ClassifiedConnectorError
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field

from app.audit import append_audit_log
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.secrets import validate_secret_ref
from app.ssrf import SSRFValidationError, validate_webhook_url

router = APIRouter(prefix="/api/v1", tags=["reconciliation"])

ReconciliationDirection = Literal[
    "inbound_enrich",
    "outbound_cmdb_sync",
    "bidirectional_diff",
]


class InventoryAdapterUpsertRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    adapter_id: str = Field(min_length=1, max_length=128)
    adapter_kind: str = Field(min_length=1, max_length=64)
    mode: str = Field(default="standalone_no_cmdb", min_length=1, max_length=64)
    source_instance_id: UUID | None = None
    read_only: bool = True
    arbitrary_sql_forbidden: bool = True
    secret_ref: str | None = Field(default=None, max_length=256)
    base_url: str | None = Field(default=None, max_length=512)
    allowlisted_queries: list[dict[str, Any]] = Field(default_factory=list, max_length=32)
    field_mappings: list[dict[str, Any]] = Field(default_factory=list, max_length=128)
    reconciliation_policy: dict[str, Any] = Field(default_factory=dict)
    cmdb_writeback_enabled: bool = False
    cadence_seconds: int | None = Field(default=3600, ge=60, le=604800)
    max_batch_size: int = Field(default=500, ge=1, le=10000)
    enabled: bool = True


class ReconciliationPlanCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    adapter_id: str = Field(min_length=1, max_length=128)
    source_instance_id: UUID | None = None
    direction: ReconciliationDirection = "inbound_enrich"
    zenvora_entities: list[dict[str, Any]] = Field(default_factory=list, max_length=5000)
    external_records: list[dict[str, Any]] = Field(default_factory=list, max_length=5000)
    max_tombstone_ratio: float = Field(default=0.20, ge=0.0, le=1.0)
    max_diff_items: int = Field(default=1000, ge=1, le=10000)


class ReconciliationPlanApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm_writeback: bool = False
    cmdb_writeback_enabled: bool = False
    max_batch_size: int = Field(default=MAX_APPLY_BATCH_SIZE, ge=1, le=MAX_APPLY_BATCH_SIZE)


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


def _list_adapters_sync(dsn: str, tenant_id: UUID) -> list[dict[str, Any]]:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            cur.execute(
                """
                SELECT id, tenant_id, source_instance_id, adapter_id, adapter_kind,
                       mode, read_only, arbitrary_sql_forbidden, secret_ref,
                       config_json, enabled, created_at, updated_at
                FROM inventory_adapters
                WHERE tenant_id = %s
                ORDER BY adapter_id
                """,
                (str(tenant_id),),
            )
            rows = cur.fetchall()
    return [
        {
            "id": str(r[0]),
            "tenant_id": str(r[1]),
            "source_instance_id": str(r[2]) if r[2] is not None else None,
            "adapter_id": str(r[3]),
            "adapter_kind": str(r[4]),
            "mode": str(r[5]),
            "read_only": bool(r[6]),
            "arbitrary_sql_forbidden": bool(r[7]),
            "secret_ref": r[8],
            "config": _parse_json(r[9], {}),
            "enabled": bool(r[10]),
            "created_at": _iso(r[11]),
            "updated_at": _iso(r[12]),
        }
        for r in rows
    ]


def _upsert_adapter_sync(
    dsn: str,
    tenant_id: UUID,
    validated: dict[str, Any],
) -> dict[str, Any]:
    config_json = {
        k: validated[k]
        for k in (
            "base_url",
            "allowlisted_queries",
            "field_mappings",
            "reconciliation_policy",
            "cmdb_writeback_enabled",
            "cadence_seconds",
            "max_batch_size",
        )
        if k in validated and validated[k] is not None
    }
    source_instance_id = (
        str(validated["source_instance_id"])
        if validated.get("source_instance_id") is not None
        else None
    )
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    INSERT INTO inventory_adapters (
                        tenant_id, source_instance_id, adapter_id, adapter_kind,
                        mode, read_only, arbitrary_sql_forbidden, secret_ref,
                        config_json, enabled
                    )
                    VALUES (%s, %s, %s, %s, %s, true, true, %s, %s::jsonb, %s)
                    ON CONFLICT (tenant_id, adapter_id) DO UPDATE
                    SET source_instance_id = EXCLUDED.source_instance_id,
                        adapter_kind = EXCLUDED.adapter_kind,
                        mode = EXCLUDED.mode,
                        secret_ref = EXCLUDED.secret_ref,
                        config_json = EXCLUDED.config_json,
                        enabled = EXCLUDED.enabled,
                        updated_at = now()
                    RETURNING id, tenant_id, source_instance_id, adapter_id, adapter_kind,
                              mode, read_only, arbitrary_sql_forbidden, secret_ref,
                              config_json, enabled, created_at, updated_at
                    """,
                    (
                        str(tenant_id),
                        source_instance_id,
                        validated["adapter_id"],
                        validated["adapter_kind"],
                        validated["mode"],
                        validated.get("secret_ref") or None,
                        json.dumps(config_json),
                        bool(validated.get("enabled", True)),
                    ),
                )
                r = cur.fetchone()
    assert r is not None
    return {
        "id": str(r[0]),
        "tenant_id": str(r[1]),
        "source_instance_id": str(r[2]) if r[2] is not None else None,
        "adapter_id": str(r[3]),
        "adapter_kind": str(r[4]),
        "mode": str(r[5]),
        "read_only": bool(r[6]),
        "arbitrary_sql_forbidden": bool(r[7]),
        "secret_ref": r[8],
        "config": _parse_json(r[9], {}),
        "enabled": bool(r[10]),
        "created_at": _iso(r[11]),
        "updated_at": _iso(r[12]),
    }


def _row_to_plan_dict(r: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(r[0]),
        "tenant_id": str(r[1]),
        "adapter_id": str(r[2]),
        "source_instance_id": str(r[3]) if r[3] is not None else None,
        "direction": str(r[4]),
        "status": str(r[5]),
        "dry_run": bool(r[6]),
        "summary_stats": _parse_json(r[7], {}),
        "diff_items": _parse_json(r[8], []),
        "created_by": str(r[9]),
        "approved_by": r[10],
        "approved_at": _iso(r[11]),
        "applied_at": _iso(r[12]),
        "audit_log_id": str(r[13]) if r[13] is not None else None,
        "created_at": _iso(r[14]),
    }


def _insert_plan_sync(
    dsn: str,
    tenant_id: UUID,
    adapter_id: str,
    source_instance_id: UUID | None,
    plan: ReconciliationPlan,
    created_by: str,
) -> dict[str, Any]:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    INSERT INTO reconciliation_plans (
                        tenant_id, adapter_id, source_instance_id, direction,
                        status, dry_run, summary_stats, diff_items, created_by
                    )
                    VALUES (%s, %s, %s, %s, %s, true, %s::jsonb, %s::jsonb, %s)
                    RETURNING id, tenant_id, adapter_id, source_instance_id, direction,
                              status, dry_run, summary_stats, diff_items, created_by,
                              approved_by, approved_at, applied_at, audit_log_id, created_at
                    """,
                    (
                        str(tenant_id),
                        adapter_id,
                        str(source_instance_id) if source_instance_id is not None else None,
                        plan.direction,
                        plan.status,
                        json.dumps(plan.summary_stats),
                        json.dumps(plan.diff_items),
                        created_by,
                    ),
                )
                r = cur.fetchone()
    assert r is not None
    return _row_to_plan_dict(r)


def _list_plans_sync(
    dsn: str,
    tenant_id: UUID,
    status_filter: str | None,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            if status_filter:
                cur.execute(
                    """
                    SELECT id, tenant_id, adapter_id, source_instance_id, direction,
                           status, dry_run, summary_stats, diff_items, created_by,
                           approved_by, approved_at, applied_at, audit_log_id, created_at
                    FROM reconciliation_plans
                    WHERE tenant_id = %s AND status = %s
                    ORDER BY created_at DESC
                    LIMIT %s OFFSET %s
                    """,
                    (str(tenant_id), status_filter, limit, offset),
                )
            else:
                cur.execute(
                    """
                    SELECT id, tenant_id, adapter_id, source_instance_id, direction,
                           status, dry_run, summary_stats, diff_items, created_by,
                           approved_by, approved_at, applied_at, audit_log_id, created_at
                    FROM reconciliation_plans
                    WHERE tenant_id = %s
                    ORDER BY created_at DESC
                    LIMIT %s OFFSET %s
                    """,
                    (str(tenant_id), limit, offset),
                )
            rows = cur.fetchall()
    return [_row_to_plan_dict(r) for r in rows]


def _get_plan_sync(dsn: str, tenant_id: UUID, plan_id: UUID) -> dict[str, Any] | None:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            cur.execute(
                """
                SELECT id, tenant_id, adapter_id, source_instance_id, direction,
                       status, dry_run, summary_stats, diff_items, created_by,
                       approved_by, approved_at, applied_at, audit_log_id, created_at
                FROM reconciliation_plans
                WHERE tenant_id = %s AND id = %s
                LIMIT 1
                """,
                (str(tenant_id), str(plan_id)),
            )
            r = cur.fetchone()
    return _row_to_plan_dict(r) if r is not None else None


def _get_adapter_sync(dsn: str, tenant_id: UUID, adapter_id: str) -> dict[str, Any] | None:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            cur.execute(
                """
                SELECT adapter_id, adapter_kind, mode, config_json
                FROM inventory_adapters
                WHERE tenant_id = %s AND adapter_id = %s
                LIMIT 1
                """,
                (str(tenant_id), adapter_id),
            )
            r = cur.fetchone()
    if r is None:
        return None
    cfg = _parse_json(r[3], {})
    return {
        "adapter_id": str(r[0]),
        "adapter_kind": str(r[1]),
        "mode": str(r[2]),
        **cfg,
    }


def _approve_plan_sync(
    dsn: str,
    tenant_id: UUID,
    plan_id: UUID,
    approved_by: str,
    audit_log_id: str,
) -> dict[str, Any] | None:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    UPDATE reconciliation_plans
                    SET status = 'approved',
                        approved_by = %s,
                        approved_at = now(),
                        audit_log_id = %s::uuid
                    WHERE tenant_id = %s AND id = %s AND status = 'draft'
                    RETURNING id, tenant_id, adapter_id, source_instance_id, direction,
                              status, dry_run, summary_stats, diff_items, created_by,
                              approved_by, approved_at, applied_at, audit_log_id, created_at
                    """,
                    (
                        approved_by,
                        audit_log_id or None,
                        str(tenant_id),
                        str(plan_id),
                    ),
                )
                r = cur.fetchone()
    return _row_to_plan_dict(r) if r is not None else None


def _apply_plan_sync(
    dsn: str,
    tenant_id: UUID,
    plan_id: UUID,
    audit_log_id: str,
) -> dict[str, Any] | None:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    UPDATE reconciliation_plans
                    SET status = 'applied',
                        dry_run = false,
                        applied_at = now(),
                        audit_log_id = %s::uuid
                    WHERE tenant_id = %s AND id = %s AND status = 'approved'
                    RETURNING id, tenant_id, adapter_id, source_instance_id, direction,
                              status, dry_run, summary_stats, diff_items, created_by,
                              approved_by, approved_at, applied_at, audit_log_id, created_at
                    """,
                    (
                        audit_log_id or None,
                        str(tenant_id),
                        str(plan_id),
                    ),
                )
                r = cur.fetchone()
    return _row_to_plan_dict(r) if r is not None else None


@router.get("/inventory/adapters")
async def list_inventory_adapters(
    auth: Annotated[AuthContext, Depends(require_permission("topology:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """List tenant-scoped inventory adapters under RLS."""
    items = await asyncio.to_thread(_list_adapters_sync, settings.pg_app_dsn, auth.tenant_id)
    return {"tenant_id": str(auth.tenant_id), "count": len(items), "adapters": items}


@router.post("/inventory/adapters", status_code=status.HTTP_201_CREATED)
async def upsert_inventory_adapter(
    body: InventoryAdapterUpsertRequest,
    auth: Annotated[AuthContext, Depends(require_permission("connectors:sync"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Validate and persist a read-only, SQL-allowlisted inventory adapter."""
    if body.adapter_kind not in VALID_ADAPTER_KINDS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unsupported adapter_kind: {body.adapter_kind}",
        )
    if body.mode not in VALID_ADAPTER_MODES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unsupported mode: {body.mode}",
        )
    if body.secret_ref is not None and body.secret_ref != "":
        try:
            validate_secret_ref(body.secret_ref)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

    if body.base_url is not None and body.base_url != "":
        try:
            validate_webhook_url(body.base_url)
        except (SSRFValidationError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

    payload = body.model_dump()
    if payload.get("source_instance_id") is not None:
        payload["source_instance_id"] = str(payload["source_instance_id"])
    try:
        validated = validate_inventory_adapter_config(payload)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    saved = await asyncio.to_thread(
        _upsert_adapter_sync, settings.pg_app_dsn, auth.tenant_id, validated
    )
    return saved


@router.post("/reconciliation/plans", status_code=status.HTTP_201_CREATED)
async def create_reconciliation_plan(
    body: ReconciliationPlanCreateRequest,
    auth: Annotated[AuthContext, Depends(require_permission("connectors:sync"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Create a dry-run-first reconciliation plan (never mutates external CMDB)."""
    try:
        plan = build_reconciliation_plan(
            body.zenvora_entities,
            body.external_records,
            direction=body.direction,
            max_tombstone_ratio=body.max_tombstone_ratio,
            max_diff_items=body.max_diff_items,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    return await asyncio.to_thread(
        _insert_plan_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        body.adapter_id,
        body.source_instance_id,
        plan,
        str(auth.actor_id) if auth.actor_id is not None else auth.auth_method,
    )


@router.get("/reconciliation/plans")
async def list_reconciliation_plans(
    auth: Annotated[AuthContext, Depends(require_permission("topology:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
    plan_status: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    """List tenant-scoped reconciliation plans."""
    items = await asyncio.to_thread(
        _list_plans_sync, settings.pg_app_dsn, auth.tenant_id, plan_status, limit, offset
    )
    return {"tenant_id": str(auth.tenant_id), "count": len(items), "plans": items}


@router.get("/reconciliation/plans/{plan_id}")
async def get_reconciliation_plan(
    plan_id: UUID,
    auth: Annotated[AuthContext, Depends(require_permission("topology:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Fetch a single tenant-scoped reconciliation plan."""
    plan = await asyncio.to_thread(_get_plan_sync, settings.pg_app_dsn, auth.tenant_id, plan_id)
    if plan is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Reconciliation plan {plan_id} not found",
        )
    return plan


@router.post("/reconciliation/plans/{plan_id}/approve")
async def approve_reconciliation_plan(
    plan_id: UUID,
    auth: Annotated[AuthContext, Depends(require_permission("cmdb:writeback"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Approve a 'draft' reconciliation plan (admin cmdb:writeback + immutable audit_logs)."""
    existing = await asyncio.to_thread(_get_plan_sync, settings.pg_app_dsn, auth.tenant_id, plan_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Reconciliation plan {plan_id} not found",
        )
    if existing["status"] == "blocked_mass_delete":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Plan is blocked by max_tombstone_ratio circuit breaker (blocked_mass_delete)",
        )
    if existing["status"] != "draft":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Only 'draft' plans can be approved (current status: {existing['status']})",
        )

    audit_id = await append_audit_log(
        settings.pg_app_dsn,
        auth.tenant_id,
        auth.actor_id,
        action="reconciliation.plan.approved",
        resource_type="reconciliation_plan",
        resource_id=str(plan_id),
        metadata={
            "adapter_id": existing["adapter_id"],
            "direction": existing["direction"],
        },
    )
    updated = await asyncio.to_thread(
        _approve_plan_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        plan_id,
        str(auth.actor_id) if auth.actor_id is not None else auth.auth_method,
        audit_id,
    )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Plan state changed concurrently; approval aborted",
        )
    return updated


@router.post("/reconciliation/plans/{plan_id}/apply")
async def apply_reconciliation_plan_endpoint(
    plan_id: UUID,
    body: ReconciliationPlanApplyRequest,
    auth: Annotated[AuthContext, Depends(require_permission("cmdb:writeback"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Apply an 'approved' reconciliation plan with opt-in-only CMDB writeback."""
    if not body.confirm_writeback:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Explicit confirm_writeback=true is required to apply a reconciliation plan",
        )

    existing = await asyncio.to_thread(_get_plan_sync, settings.pg_app_dsn, auth.tenant_id, plan_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Reconciliation plan {plan_id} not found",
        )
    if existing["status"] == "blocked_mass_delete":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Plan is blocked by max_tombstone_ratio circuit breaker",
        )
    if existing["status"] != "approved":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Plan must be 'approved' before apply (current status: {existing['status']})",
        )

    adapter_cfg = await asyncio.to_thread(
        _get_adapter_sync, settings.pg_app_dsn, auth.tenant_id, existing["adapter_id"]
    )
    if adapter_cfg and adapter_cfg.get("base_url"):
        try:
            validate_webhook_url(str(adapter_cfg["base_url"]))
        except (SSRFValidationError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Adapter base_url failed SSRF validation: {exc}",
            ) from exc

    connector_id = "servicenow"
    if adapter_cfg and adapter_cfg.get("adapter_kind") == "cmdb_servicenow":
        connector_id = "servicenow"

    plan_obj = ReconciliationPlan(
        direction=existing["direction"],
        status=existing["status"],
        dry_run=existing["dry_run"],
        summary_stats=existing["summary_stats"],
        diff_items=existing["diff_items"],
        approved_by=existing["approved_by"],
        approved_at=existing["approved_at"],
    )
    try:
        applied = apply_reconciliation_plan(
            plan_obj,
            connector_id=connector_id,
            adapter_config=adapter_cfg,
            cmdb_writeback_enabled=body.cmdb_writeback_enabled,
            max_batch_size=body.max_batch_size,
        )
    except ClassifiedConnectorError as exc:
        if exc.error_class == "unsupported_op":
            raise HTTPException(
                status_code=status.HTTP_501_NOT_IMPLEMENTED,
                detail={
                    "error_class": exc.error_class,
                    "message": exc.message,
                },
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=exc.message,
        ) from exc

    audit_id = await append_audit_log(
        settings.pg_app_dsn,
        auth.tenant_id,
        auth.actor_id,
        action="reconciliation.plan.applied",
        resource_type="reconciliation_plan",
        resource_id=str(plan_id),
        metadata={
            "adapter_id": existing["adapter_id"],
            "direction": existing["direction"],
            "applied_batch_count": applied.applied_batch_count,
            "cmdb_writeback_enabled": body.cmdb_writeback_enabled,
        },
    )
    updated = await asyncio.to_thread(
        _apply_plan_sync,
        settings.pg_app_dsn,
        auth.tenant_id,
        plan_id,
        audit_id,
    )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Plan state changed concurrently; apply aborted",
        )
    return updated
