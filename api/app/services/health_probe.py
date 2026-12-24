"""Shared async component health probe and sanitized workspace status builder."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import os
import socket
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

import clickhouse_connect
import psycopg

from app.config import Settings, profile_capabilities

WorkspaceComponentHealth = Literal["healthy", "degraded", "unavailable"]

QUEUE_LAG_DEGRADED_SECONDS = 30.0
QUEUE_LAG_UNAVAILABLE_SECONDS = 300.0
SPOOL_BYTES_DEGRADED = 64 * 1024 * 1024  # 64 MiB
SPOOL_BYTES_UNAVAILABLE = 512 * 1024 * 1024  # 512 MiB

DEFAULT_CACHE_TTL_SECONDS = 5.0
_MAX_HEALTH_CACHE_ENTRIES = 256
_HEALTH_CACHE: dict[
    tuple[str, str, str, str, int, str, int, str], tuple[float, dict[str, Any]]
] = {}


def check_valkey_sync(
    host: str,
    port: int,
    password: str = "",
    timeout: float = 1.5,
) -> bool:
    """Ping Valkey over RESP2, authenticating with AUTH when password is set."""
    with socket.create_connection((host, port), timeout=timeout) as sock:
        if password:
            pw_bytes = password.encode("utf-8")
            pw_len = str(len(pw_bytes)).encode("ascii")
            cmd = b"*2\r\n$4\r\nAUTH\r\n$" + pw_len + b"\r\n" + pw_bytes + b"\r\n"
            sock.sendall(cmd)
            auth_resp = sock.recv(128)
            if not auth_resp.startswith(b"+OK"):
                return False
        sock.sendall(b"*1\r\n$4\r\nPING\r\n")
        ping_resp = sock.recv(64)
        return ping_resp.startswith(b"+PONG") or (
            b"PONG" in ping_resp and not ping_resp.startswith(b"-")
        )


def clear_health_cache() -> None:
    """Clear the in-process health probe TTL cache."""
    _HEALTH_CACHE.clear()


def _non_negative_float(value: Any) -> float:
    try:
        return max(0.0, float(value or 0))
    except (TypeError, ValueError):
        return 0.0


def _non_negative_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


async def probe_system_health(
    tenant_id: UUID,
    settings: Settings,
    store: Any,
    *,
    ttl_seconds: float | None = None,
) -> dict[str, Any]:
    """Run bounded real-time health probes against PostgreSQL, ClickHouse, Valkey, and ingest."""
    if ttl_seconds is None:
        effective_ttl = (
            0.0 if os.environ.get("PYTEST_CURRENT_TEST") else DEFAULT_CACHE_TTL_SECONDS
        )
    else:
        effective_ttl = max(0.0, float(ttl_seconds))

    pw_fp = (
        hashlib.sha256(settings.valkey_password.encode("utf-8")).hexdigest()[:12]
        if settings.valkey_password
        else ""
    )
    cache_key = (
        str(tenant_id),
        settings.deployment_profile,
        settings.pg_app_dsn,
        settings.ch_host,
        settings.ch_port,
        settings.valkey_host,
        settings.valkey_port,
        pw_fp,
    )
    if effective_ttl > 0.0:
        cached = _HEALTH_CACHE.get(cache_key)
        if cached is not None:
            cached_at, cached_payload = cached
            if (time.monotonic() - cached_at) < effective_ttl:
                return copy.deepcopy(cached_payload)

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
        ok = check_valkey_sync(
            settings.valkey_host,
            settings.valkey_port,
            settings.valkey_password,
            timeout=1.5,
        )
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
            raw_ingest_stats = await asyncio.wait_for(
                store.get_ingest_stats(tenant_id), timeout=3.0
            )
        except Exception:  # noqa: BLE001
            raw_ingest_stats = {}
    else:
        raw_ingest_stats = {}

    base_stats = raw_ingest_stats if isinstance(raw_ingest_stats, dict) else {}
    ingest_stats: dict[str, Any] = {
        "data_sources_total": _non_negative_int(base_stats.get("data_sources_total")),
        "data_sources_enabled": _non_negative_int(base_stats.get("data_sources_enabled")),
        "queue_lag_seconds": _non_negative_float(base_stats.get("queue_lag_seconds")),
        "spool_bytes": _non_negative_int(base_stats.get("spool_bytes")),
        "dropped_records": _non_negative_int(base_stats.get("dropped_records")),
    }
    for k, v in base_stats.items():
        if k not in ingest_stats:
            ingest_stats[k] = v

    overall = (
        "healthy"
        if all(x.get("status") == "healthy" for x in (pg_res, ch_res, vk_res))
        else "degraded"
    )
    result = {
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
    if effective_ttl > 0.0:
        now = time.monotonic()
        if len(_HEALTH_CACHE) >= _MAX_HEALTH_CACHE_ENTRIES:
            cutoff = now - effective_ttl
            expired = [k for k, (ts, _) in _HEALTH_CACHE.items() if ts <= cutoff]
            for k in expired:
                _HEALTH_CACHE.pop(k, None)
            if len(_HEALTH_CACHE) >= _MAX_HEALTH_CACHE_ENTRIES:
                _HEALTH_CACHE.clear()
        _HEALTH_CACHE[cache_key] = (now, copy.deepcopy(result))
    return result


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
    enabled_sources = _non_negative_int(ingest.get("data_sources_enabled"))
    queue_lag_seconds = _non_negative_float(ingest.get("queue_lag_seconds"))
    spool_bytes = _non_negative_int(ingest.get("spool_bytes"))
    dropped_records = _non_negative_int(ingest.get("dropped_records"))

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

    core_statuses = (pg_status, ch_status, vk_status)
    queue_summary_text = (
        f"Lag {queue_lag_seconds:.0f}s, spool {spool_bytes}B, dropped {dropped_records}"
    )
    if all(s == "unavailable" for s in core_statuses):
        queue_status: WorkspaceComponentHealth = "unavailable"
        queue_detail = "Core stores unreachable"
    elif (
        queue_lag_seconds >= QUEUE_LAG_UNAVAILABLE_SECONDS
        or spool_bytes >= SPOOL_BYTES_UNAVAILABLE
    ):
        queue_status = "unavailable"
        queue_detail = queue_summary_text
    elif (
        dropped_records > 0
        or queue_lag_seconds >= QUEUE_LAG_DEGRADED_SECONDS
        or spool_bytes >= SPOOL_BYTES_DEGRADED
    ):
        queue_status = "degraded"
        queue_detail = queue_summary_text
    else:
        queue_status = "healthy"
        queue_detail = queue_summary_text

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
        {
            "id": "queue_spool",
            "name": "Queue & Spool",
            "status": queue_status,
            "detail": queue_detail,
        },
    ]

    if all(s == "unavailable" for s in core_statuses):
        overall_status: WorkspaceComponentHealth = "unavailable"
    elif all(s == "healthy" for s in core_statuses) and queue_status == "healthy":
        overall_status = "healthy"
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
        "queue_spool": {
            "queue_lag_seconds": queue_lag_seconds,
            "spool_bytes": spool_bytes,
            "dropped_records": dropped_records,
        },
        "profile": profile_info["profile"],
        "capabilities": profile_info["capabilities"],
        "topology_limits": profile_info["topology_limits"],
    }
