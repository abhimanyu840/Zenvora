"""Tenant-scoped connector manifest and capability probe endpoints (Phase 53).

[HUMAN REVIEW] Enforces RBAC permissions and PostgreSQL RLS tenant isolation
via app.tenant_id on connector_manifests.
"""

from __future__ import annotations

import asyncio
import json
from typing import Annotated, Any

import psycopg
from connectors.manifests import (
    ClassifiedConnectorError,
    assert_capability_supported,
    get_manifest,
    list_manifests,
    validate_manifest_dict,
)
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission

router = APIRouter(prefix="/api/v1/connectors", tags=["connectors"])


class CapabilityProbeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    capability: str = Field(min_length=1, max_length=128)
    cmdb_writeback_opted_in: bool = False
    manifest: dict[str, Any] | None = None


def _parse_manifest_json(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        return json.loads(raw)
    if isinstance(raw, dict):
        return raw
    return {}


def _load_tenant_overrides_sync(dsn: str, tenant_id: str) -> dict[str, dict[str, Any]]:
    overrides: dict[str, dict[str, Any]] = {}
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                """
                SELECT connector_id, manifest_json
                FROM connector_manifests
                WHERE tenant_id = %s
                ORDER BY connector_id
                """,
                (tenant_id,),
            )
            for connector_id, manifest_json in cur.fetchall():
                overrides[str(connector_id)] = _parse_manifest_json(manifest_json)
    return overrides


def _load_single_override_sync(
    dsn: str,
    tenant_id: str,
    connector_id: str,
) -> dict[str, Any] | None:
    with psycopg.connect(dsn, connect_timeout=2) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                """
                SELECT manifest_json
                FROM connector_manifests
                WHERE tenant_id = %s AND connector_id = %s
                LIMIT 1
                """,
                (tenant_id, connector_id),
            )
            row = cur.fetchone()
    if row is None:
        return None
    return _parse_manifest_json(row[0])


async def _get_tenant_overrides(settings: Settings, tenant_id: str) -> dict[str, dict[str, Any]]:
    try:
        return await asyncio.to_thread(_load_tenant_overrides_sync, settings.pg_app_dsn, tenant_id)
    except psycopg.Error:
        return {}


async def _get_single_override(
    settings: Settings,
    tenant_id: str,
    connector_id: str,
) -> dict[str, Any] | None:
    try:
        return await asyncio.to_thread(
            _load_single_override_sync, settings.pg_app_dsn, tenant_id, connector_id
        )
    except psycopg.Error:
        return None


@router.get("/manifests")
async def get_connector_manifests(
    auth: Annotated[AuthContext, Depends(require_permission("topology:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """List built-in connector manifests merged with tenant-scoped RLS overrides."""
    tenant_id = str(auth.tenant_id)
    merged = {m["connector_id"]: m for m in list_manifests()}
    overrides = await _get_tenant_overrides(settings, tenant_id)
    merged.update(overrides)
    items = [merged[k] for k in sorted(merged)]
    return {"tenant_id": tenant_id, "count": len(items), "manifests": items}


@router.get("/manifests/{connector_id}")
async def get_connector_manifest(
    connector_id: str,
    auth: Annotated[AuthContext, Depends(require_permission("topology:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Fetch a single connector-manifest.v1 document by connector_id."""
    override = await _get_single_override(settings, str(auth.tenant_id), connector_id)
    if override is not None:
        return override
    try:
        return get_manifest(connector_id)
    except KeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Unknown connector manifest: {connector_id}",
        ) from exc


@router.post("/manifests/validate")
async def validate_connector_manifest(
    payload: dict[str, Any],
    auth: Annotated[AuthContext, Depends(require_permission("connectors:sync"))],
) -> dict[str, Any]:
    """Validate a submitted connector-manifest.v1 JSON payload."""
    errors = validate_manifest_dict(payload)
    if errors:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"errors": errors},
        )
    return {
        "valid": True,
        "tenant_id": str(auth.tenant_id),
        "connector_id": payload.get("connector_id"),
        "source_type": payload.get("source_type"),
    }


@router.post("/{connector_id}/probe")
async def probe_connector_capability(
    connector_id: str,
    req: CapabilityProbeRequest,
    auth: Annotated[AuthContext, Depends(require_permission("connectors:sync"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Any:
    """Probe whether a connector supports a capability; never simulates unsupported ops."""
    manifest = req.manifest
    if manifest is None:
        manifest = await _get_single_override(settings, str(auth.tenant_id), connector_id)
    if manifest is None:
        try:
            manifest = get_manifest(connector_id)
        except KeyError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown connector manifest: {connector_id}",
            ) from exc

    try:
        declaration = assert_capability_supported(
            connector_id,
            req.capability,
            manifest=manifest,
            cmdb_writeback_opted_in=req.cmdb_writeback_opted_in,
        )
    except ClassifiedConnectorError as exc:
        return JSONResponse(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            content={
                "detail": exc.message,
                "error_class": exc.error_class,
                "retryable": exc.retryable,
                "connector_id": connector_id,
                "capability": req.capability,
            },
        )

    return {
        "supported": True,
        "connector_id": connector_id,
        "capability": req.capability,
        "declaration": declaration,
    }
