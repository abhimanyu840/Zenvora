"""Shared async component health probe and sanitized workspace status builder."""

from __future__ import annotations

import asyncio
import socket
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

import clickhouse_connect
import psycopg

from app.config import Settings, profile_capabilities

WorkspaceComponentHealth = Literal["healthy", "degraded", "unavailable"]


async def probe_system_health(
    tenant_id: UUID, settings: Settings, store: Any
) -> dict[str, Any]:
    """Run bounded real-time health probes against PostgreSQL, ClickHouse, Valkey, and ingest."""

    def _check_pg() -> dict[str, Any]:
        with psycopg.Connection.connect(settings.pg_app_dsn, connect_timeout=2) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
        return {"status": "healthy"}

    def _check_ch() -> dict[str, Any]:
        client = clickhouse_connect.get_client(
            host=settings.ch_host,
            port=settings.ch_port,
            username=settings.ch_user,
            password=settings.ch_password,
            database=settings.ch_db,
            connect_timeout=2,
        )
        try:
            client.command("SELECT 1")
            return {"status": "healthy"}
        finally:
            client.close()

    def _check_valkey() -> dict[str, Any]:
        addr = (settings.valkey_host, settings.valkey_port)
        with socket.create_connection(addr, timeout=1.5) as sock:
            sock.sendall(b"*1\r\n$4\r\nPING\r\n")
            ok = b"PONG" in sock.recv(64)
        return {"status": "healthy" if ok else "degraded"}

    async def _bounded(fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
        try:
            return await asyncio.wait_for(asyncio.to_thread(fn), timeout=3.0)
        except Exception as exc:  # noqa: BLE001
            return {"status": "unhealthy", "error": type(exc).__name__}

    pg_res, ch_res, vk_res = await asyncio.gather(
        _bounded(_check_pg),
        _bounded(_check_ch),
        _bounded(_check_valkey),
    )

    if store is not None:
        try:
            ingest_stats = await asyncio.wait_for(
                store.get_ingest_stats(tenant_id), timeout=3.0
            )
        except Exception:  # noqa: BLE001
            ingest_stats = {"data_sources_total": 0, "data_sources_enabled": 0}
    else:
        ingest_stats = {"data_sources_total": 0, "data_sources_enabled": 0}

    overall = (
        "healthy"
        if all(x.get("status") == "healthy" for x in (pg_res, ch_res, vk_res))
        else "degraded"
    )
    return {
        "status": overall,
        "checked_at": datetime.now(UTC).isoformat(),
        "profile": settings.deployment_profile,
        "components": {
            "postgres": pg_res,
            "clickhouse": ch_res,
            "valkey": vk_res,
        },
        "ingest": ingest_stats,
    }


def _map_component_status(raw_status: Any) -> WorkspaceComponentHealth:
    val = str(raw_status or "").strip().lower()
    if val == "healthy":
        return "healthy"
    if val == "degraded":
        return "degraded"
    return "unavailable"


def _sanitized_detail(status: WorkspaceComponentHealth) -> str:
    if status == "healthy":
        return "Reachable"
    if status == "degraded":
        return "Degraded response"
    return "Probe timed out or unreachable"


def sanitize_workspace_status(
    raw_health: dict[str, Any],
    *,
    version: str = "0.1.0",
    profile: str | None = None,
) -> dict[str, Any]:
    """Map raw probe output to sanitized workspace-safe component statuses.

    Strips raw exception names/messages, internal hostnames, ports, DSNs, and paths.
    Emits only static profile capability booleans and numeric topology limits.
    """
    raw_components = raw_health.get("components") or {}

    pg_status = _map_component_status((raw_components.get("postgres") or {}).get("status"))
    ch_status = _map_component_status((raw_components.get("clickhouse") or {}).get("status"))
    vk_status = _map_component_status((raw_components.get("valkey") or {}).get("status"))

    ingest = raw_health.get("ingest") or {}
    enabled_sources = int(ingest.get("data_sources_enabled") or 0)
    if pg_status == "unavailable":
        ingest_status: WorkspaceComponentHealth = "unavailable"
        ingest_detail = "Metadata store unreachable"
    elif enabled_sources > 0:
        ingest_status = "healthy"
        noun = "data source" if enabled_sources == 1 else "data sources"
        ingest_detail = f"{enabled_sources} enabled {noun}"
    else:
        ingest_status = "degraded"
        ingest_detail = "0 enabled data sources"

    components: list[dict[str, str]] = [
        {
            "id": "postgres",
            "name": "PostgreSQL",
            "status": pg_status,
            "detail": _sanitized_detail(pg_status),
        },
        {
            "id": "clickhouse",
            "name": "ClickHouse",
            "status": ch_status,
            "detail": _sanitized_detail(ch_status),
        },
        {
            "id": "valkey",
            "name": "Valkey",
            "status": vk_status,
            "detail": _sanitized_detail(vk_status),
        },
        {
            "id": "ingestion",
            "name": "Ingestion Pipeline",
            "status": ingest_status,
            "detail": ingest_detail,
        },
    ]

    core_statuses = (pg_status, ch_status, vk_status)
    if all(s == "healthy" for s in core_statuses):
        overall_status: WorkspaceComponentHealth = "healthy"
    elif all(s == "unavailable" for s in core_statuses):
        overall_status = "unavailable"
    else:
        overall_status = "degraded"

    checked_at = str(raw_health.get("checked_at") or datetime.now(UTC).isoformat())
    resolved_profile = profile if profile is not None else raw_health.get("profile")
    profile_info = profile_capabilities(resolved_profile or "standard")
    return {
        "overall_status": overall_status,
        "checked_at": checked_at,
        "version": version,
        "components": components,
        "profile": profile_info["profile"],
        "capabilities": profile_info["capabilities"],
        "topology_limits": profile_info["topology_limits"],
    }
