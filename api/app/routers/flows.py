"""Tenant-scoped network flow telemetry query and policy endpoints (Phase 51)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission, require_role

router = APIRouter(prefix="/api/v1/flows", tags=["flows"])


class FlowPolicyUpdate(BaseModel):
    exporter_allowlist: list[str] = Field(default_factory=list, max_length=256)
    aggregation_window_sec: int = Field(default=60, ge=10, le=3600)
    ephemeral_port_policy: Literal["collapse", "preserve", "drop"] = "collapse"
    max_flows_per_sec: int = Field(default=100000, ge=100, le=5000000)
    enabled: bool = False
    hot_ttl_days: int = Field(default=7, ge=1, le=90)
    warm_ttl_days: int = Field(default=30, ge=1, le=365)
    cold_ttl_days: int = Field(default=365, ge=1, le=3650)


def _ch_query_rows(ch_client: Any, query: str, parameters: dict[str, Any]) -> list[dict[str, Any]]:
    result = ch_client.query(query, parameters=parameters)
    cols = list(getattr(result, "column_names", []) or [])
    rows = getattr(result, "result_rows", []) or []
    return [dict(zip(cols, row, strict=False)) for row in rows]


@router.get("/top-talkers")
async def get_top_talkers(
    request: Request,
    window_minutes: int = Query(default=15, ge=1, le=1440),
    limit: int = Query(default=20, ge=1, le=100),
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
) -> dict[str, Any]:
    ch_client = getattr(request.app.state, "clickhouse", None)
    if ch_client is None:
        return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": []}

    since = datetime.now(UTC) - timedelta(minutes=window_minutes)
    query = """
        SELECT
            src_ip,
            sum(bytes) AS total_bytes,
            sum(packets) AS total_packets,
            sum(flow_count) AS total_flows
        FROM zenvora.flows_1m
        WHERE tenant_id = %(tenant_id)s AND bucket >= %(since)s
        GROUP BY src_ip
        ORDER BY total_bytes DESC
        LIMIT %(limit)s
    """
    items = await asyncio.to_thread(
        _ch_query_rows,
        ch_client,
        query,
        {"tenant_id": auth.tenant_id, "since": since, "limit": limit},
    )
    return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": items}


@router.get("/conversations")
async def get_conversations(
    request: Request,
    window_minutes: int = Query(default=15, ge=1, le=1440),
    limit: int = Query(default=50, ge=1, le=200),
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
) -> dict[str, Any]:
    ch_client = getattr(request.app.state, "clickhouse", None)
    if ch_client is None:
        return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": []}

    since = datetime.now(UTC) - timedelta(minutes=window_minutes)
    query = """
        SELECT
            src_ip,
            dst_ip,
            dst_port,
            protocol,
            sum(bytes) AS total_bytes,
            sum(packets) AS total_packets,
            sum(flow_count) AS total_flows
        FROM zenvora.flows_1m
        WHERE tenant_id = %(tenant_id)s AND bucket >= %(since)s
        GROUP BY src_ip, dst_ip, dst_port, protocol
        ORDER BY total_bytes DESC
        LIMIT %(limit)s
    """
    items = await asyncio.to_thread(
        _ch_query_rows,
        ch_client,
        query,
        {"tenant_id": auth.tenant_id, "since": since, "limit": limit},
    )
    return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": items}


@router.get("/exporters")
async def get_exporters(
    request: Request,
    window_minutes: int = Query(default=60, ge=1, le=1440),
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
) -> dict[str, Any]:
    ch_client = getattr(request.app.state, "clickhouse", None)
    if ch_client is None:
        return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": []}

    since = datetime.now(UTC) - timedelta(minutes=window_minutes)
    query = """
        SELECT
            exporter_ip,
            max(bucket) AS last_seen,
            sum(flow_count) AS total_flows,
            sum(bytes) AS total_bytes
        FROM zenvora.flows_1m
        WHERE tenant_id = %(tenant_id)s AND bucket >= %(since)s
        GROUP BY exporter_ip
        ORDER BY total_flows DESC
    """
    items = await asyncio.to_thread(
        _ch_query_rows,
        ch_client,
        query,
        {"tenant_id": auth.tenant_id, "since": since},
    )
    return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": items}


def _upsert_flow_policy_sync(dsn: str, tenant_id: str, body: FlowPolicyUpdate) -> None:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                """
                INSERT INTO flow_collector_configs (
                    tenant_id, exporter_allowlist, aggregation_window_sec,
                    ephemeral_port_policy, max_flows_per_sec, enabled
                ) VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (tenant_id) DO UPDATE SET
                    exporter_allowlist = EXCLUDED.exporter_allowlist,
                    aggregation_window_sec = EXCLUDED.aggregation_window_sec,
                    ephemeral_port_policy = EXCLUDED.ephemeral_port_policy,
                    max_flows_per_sec = EXCLUDED.max_flows_per_sec,
                    enabled = EXCLUDED.enabled,
                    updated_at = now()
                """,
                (
                    tenant_id,
                    body.exporter_allowlist,
                    body.aggregation_window_sec,
                    body.ephemeral_port_policy,
                    body.max_flows_per_sec,
                    body.enabled,
                ),
            )
            cur.execute(
                """
                INSERT INTO flow_tier_policies (
                    tenant_id, hot_ttl_days, warm_ttl_days, cold_ttl_days
                ) VALUES (%s, %s, %s, %s)
                ON CONFLICT (tenant_id) DO UPDATE SET
                    hot_ttl_days = EXCLUDED.hot_ttl_days,
                    warm_ttl_days = EXCLUDED.warm_ttl_days,
                    cold_ttl_days = EXCLUDED.cold_ttl_days,
                    updated_at = now()
                """,
                (
                    tenant_id,
                    body.hot_ttl_days,
                    body.warm_ttl_days,
                    body.cold_ttl_days,
                ),
            )
        conn.commit()


@router.put("/policies")
async def update_flow_policies(
    body: FlowPolicyUpdate,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    if not settings.pg_app_dsn:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="pg_app_dsn not configured",
        )
    tenant_str = str(auth.tenant_id)
    await asyncio.to_thread(_upsert_flow_policy_sync, settings.pg_app_dsn, tenant_str, body)
    await audit.log(
        tenant_id=auth.tenant_id if isinstance(auth.tenant_id, UUID) else UUID(tenant_str),
        actor_id=auth.actor_id,
        action="flows.policy.update",
        resource_type="flow_policies",
        resource_id=tenant_str,
        metadata={"enabled": body.enabled, "aggregation_window_sec": body.aggregation_window_sec},
    )
    return {"tenant_id": tenant_str, "status": "updated", "policy": body.model_dump()}
