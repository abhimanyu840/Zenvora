"""Tenant-scoped host inventory, detail, metadata, and maintenance window endpoints."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal, Protocol, TypeVar
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission, require_role
from app.storage import HostSummary, LogEntry, TelemetryStorage, get_telemetry_storage

router = APIRouter(prefix="/api/v1/hosts", tags=["hosts"])

_T = TypeVar("_T")

_WINDOW_MINUTES: dict[Literal["15m", "1h", "6h", "24h"], int] = {
    "15m": 15,
    "1h": 60,
    "6h": 360,
    "24h": 1440,
}

HostType = Literal["server", "network_device", "database", "container_host"]


class HostsListResponse(BaseModel):
    tenant_id: str
    window: Literal["15m", "1h", "6h", "24h"]
    hosts: list[HostSummary]
    total: int = 0
    limit: int = 200
    offset: int = 0
    truncated: bool = False
    freshness: str = "fresh"


class MaintenanceWindowCreate(BaseModel):
    target_type: Literal["host", "group", "tag"]
    target_value: str = Field(min_length=1, max_length=256)
    reason: str = Field(min_length=1, max_length=512)
    starts_at: datetime | None = None
    ends_at: datetime

    @model_validator(mode="after")
    def _validate_window_range(self) -> MaintenanceWindowCreate:
        start = self.starts_at or datetime.now(UTC)
        if start.tzinfo is None:
            start = start.replace(tzinfo=UTC)
        end = self.ends_at.replace(tzinfo=UTC) if self.ends_at.tzinfo is None else self.ends_at
        if end <= start:
            raise ValueError("ends_at must be strictly after starts_at")
        self.starts_at = start
        self.ends_at = end
        return self


class MaintenanceWindowItem(BaseModel):
    id: str
    target_type: Literal["host", "group", "tag"]
    target_value: str
    reason: str
    starts_at: datetime
    ends_at: datetime
    created_by: str | None = None
    cancelled_at: datetime | None = None
    created_at: datetime


class MaintenanceListResponse(BaseModel):
    tenant_id: str
    windows: list[MaintenanceWindowItem]


class HostMetadataUpdate(BaseModel):
    hostname: str | None = Field(default=None, max_length=256)
    host_type: HostType | None = None
    os: str | None = Field(default=None, max_length=128)
    ip_address: str | None = Field(default=None, max_length=128)
    tags: dict[str, str] | None = None
    group: str | None = Field(default=None, max_length=128)
    owner: str | None = Field(default=None, max_length=128)


class BulkTagsRequest(BaseModel):
    host_ids: list[str] = Field(min_length=1, max_length=500)
    tags: dict[str, str] = Field(default_factory=dict)
    group: str | None = Field(default=None, max_length=128)
    owner: str | None = Field(default=None, max_length=128)


class HostDetailResponse(BaseModel):
    tenant_id: str
    host: HostSummary
    open_problems: list[dict[str, Any]] = Field(default_factory=list)
    recent_logs: list[LogEntry] = Field(default_factory=list)
    recent_changes: list[dict[str, Any]] = Field(default_factory=list)
    topology_neighbors: list[dict[str, Any]] = Field(default_factory=list)
    active_maintenance: MaintenanceWindowItem | None = None
    agent_info: dict[str, Any] | None = None


class HostsMetadataStore(Protocol):
    async def get_fleet_enrichment(self, tenant_id: UUID) -> dict[str, Any]: ...
    async def get_host_detail_context(self, tenant_id: UUID, host_id: str) -> dict[str, Any]: ...
    async def upsert_host_metadata(
        self, tenant_id: UUID, host_id: str, body: HostMetadataUpdate
    ) -> dict[str, Any]: ...
    async def bulk_update_tags(self, tenant_id: UUID, body: BulkTagsRequest) -> int: ...
    async def decommission_host(self, tenant_id: UUID, host_id: str) -> bool: ...
    async def list_maintenance_windows(self, tenant_id: UUID) -> list[MaintenanceWindowItem]: ...
    async def create_maintenance_window(
        self, tenant_id: UUID, actor_id: UUID | None, body: MaintenanceWindowCreate
    ) -> MaintenanceWindowItem: ...
    async def cancel_maintenance_window(self, tenant_id: UUID, window_id: UUID) -> bool: ...


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt


class PostgresHostsMetadataStore:
    """Postgres RLS-enforced store for host metadata, maintenance windows, and detail context."""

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

    async def get_fleet_enrichment(self, tenant_id: UUID) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            metadata: dict[str, dict[str, Any]] = {}
            decommissioned: set[str] = set()
            cur.execute(
                """
                SELECT host_id, hostname, host_type, os, ip_address, tags,
                       group_name, owner, decommissioned_at
                FROM host_metadata
                """
            )
            for row in cur.fetchall():
                h_id = str(row[0])
                if row[8] is not None:
                    decommissioned.add(h_id)
                metadata[h_id] = {
                    "hostname": row[1],
                    "host_type": row[2] or "server",
                    "os": row[3],
                    "ip_address": row[4],
                    "tags": dict(row[5]) if isinstance(row[5], dict) else {},
                    "group": row[6],
                    "owner": row[7],
                }

            entities: dict[str, dict[str, Any]] = {}
            cur.execute(
                """
                SELECT external_id, name, attributes
                FROM entities
                WHERE entity_type = 'host'
                """
            )
            for ext_id, name, attrs in cur.fetchall():
                attr_dict = dict(attrs) if isinstance(attrs, dict) else {}
                entities[str(ext_id)] = {
                    "name": str(name) if name else None,
                    "attributes": attr_dict,
                }

            open_problems: dict[str, int] = {}
            cur.execute(
                """
                SELECT e.external_id, count(i.id)
                FROM incidents AS i
                INNER JOIN entities AS e
                    ON e.id = i.root_cause_entity_id
                   AND e.tenant_id = i.tenant_id
                WHERE i.status != 'resolved'
                  AND e.entity_type = 'host'
                GROUP BY e.external_id
                """
            )
            for ext_id, cnt in cur.fetchall():
                open_problems[str(ext_id)] = int(cnt or 0)

            maintenance: list[MaintenanceWindowItem] = []
            cur.execute(
                """
                SELECT id, target_type, target_value, reason, starts_at, ends_at,
                       created_by, cancelled_at, created_at
                FROM maintenance_windows
                WHERE cancelled_at IS NULL
                  AND starts_at <= now()
                  AND ends_at > now()
                ORDER BY ends_at DESC
                """
            )
            for r in cur.fetchall():
                maintenance.append(
                    MaintenanceWindowItem(
                        id=str(r[0]),
                        target_type=r[1],
                        target_value=str(r[2]),
                        reason=str(r[3]),
                        starts_at=_ensure_utc(r[4]) or datetime.now(UTC),
                        ends_at=_ensure_utc(r[5]) or datetime.now(UTC),
                        created_by=str(r[6]) if r[6] else None,
                        cancelled_at=_ensure_utc(r[7]),
                        created_at=_ensure_utc(r[8]) or datetime.now(UTC),
                    )
                )

            agents: dict[str, dict[str, Any]] = {}
            cur.execute(
                """
                SELECT bound_host_id, os_target, desired_agent_version, update_status, used_at
                FROM agent_enrollment_tokens
                WHERE used_at IS NOT NULL
                  AND revoked_at IS NULL
                  AND bound_host_id IS NOT NULL
                """
            )
            for b_host, os_target, desired_ver, upd_status, used_at in cur.fetchall():
                agents[str(b_host)] = {
                    "os_target": os_target,
                    "desired_agent_version": desired_ver,
                    "update_status": upd_status or "up_to_date",
                    "enrolled_at": _ensure_utc(used_at).isoformat() if used_at else None,
                }

            return {
                "metadata": metadata,
                "decommissioned": decommissioned,
                "entities": entities,
                "open_problems": open_problems,
                "maintenance": maintenance,
                "agents": agents,
            }

        try:
            return await self._exec(tenant_id, _q)
        except Exception:
            return {
                "metadata": {},
                "decommissioned": set(),
                "entities": {},
                "open_problems": {},
                "maintenance": [],
                "agents": {},
            }

    async def get_host_detail_context(self, tenant_id: UUID, host_id: str) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                SELECT i.id, i.title, i.status, i.severity, i.summary, i.created_at
                FROM incidents AS i
                INNER JOIN entities AS e
                    ON e.id = i.root_cause_entity_id
                   AND e.tenant_id = i.tenant_id
                WHERE i.status != 'resolved'
                  AND e.entity_type = 'host'
                  AND e.external_id = %s
                ORDER BY i.created_at DESC
                LIMIT 25
                """,
                (host_id,),
            )
            open_problems = [
                {
                    "id": str(r[0]),
                    "title": str(r[1]),
                    "status": str(r[2]),
                    "severity": str(r[3]),
                    "summary": r[4],
                    "created_at": (_ensure_utc(r[5]) or datetime.now(UTC)).isoformat(),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT id, actor_id, action, resource_type, resource_id, metadata, created_at
                FROM audit_logs
                WHERE resource_id = %s
                ORDER BY created_at DESC
                LIMIT 20
                """,
                (host_id,),
            )
            recent_changes = [
                {
                    "id": str(r[0]),
                    "actor_id": str(r[1]) if r[1] else None,
                    "action": str(r[2]),
                    "resource_type": str(r[3]),
                    "resource_id": str(r[4]),
                    "metadata": dict(r[5]) if isinstance(r[5], dict) else {},
                    "created_at": (_ensure_utc(r[6]) or datetime.now(UTC)).isoformat(),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT n.external_id, n.name, n.entity_type, er.relationship_type, er.confidence
                FROM entity_relationships AS er
                INNER JOIN entities AS src
                    ON src.id = er.source_entity_id AND src.tenant_id = er.tenant_id
                INNER JOIN entities AS n
                    ON n.id = er.target_entity_id AND n.tenant_id = er.tenant_id
                WHERE src.entity_type = 'host' AND src.external_id = %s
                UNION ALL
                SELECT n.external_id, n.name, n.entity_type, er.relationship_type, er.confidence
                FROM entity_relationships AS er
                INNER JOIN entities AS tgt
                    ON tgt.id = er.target_entity_id AND tgt.tenant_id = er.tenant_id
                INNER JOIN entities AS n
                    ON n.id = er.source_entity_id AND n.tenant_id = er.tenant_id
                WHERE tgt.entity_type = 'host' AND tgt.external_id = %s
                LIMIT 25
                """,
                (host_id, host_id),
            )
            topology_neighbors = [
                {
                    "external_id": str(r[0]),
                    "name": str(r[1]),
                    "entity_type": str(r[2]),
                    "relationship_type": str(r[3]),
                    "confidence": float(r[4] or 1.0),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT t.id, t.os_target, t.used_at, t.desired_agent_version, t.update_status,
                       e.attributes
                FROM agent_enrollment_tokens AS t
                LEFT JOIN entities AS e
                    ON e.tenant_id = t.tenant_id
                   AND e.entity_type = 'host'
                   AND e.external_id = t.bound_host_id
                WHERE t.bound_host_id = %s
                  AND t.used_at IS NOT NULL
                  AND t.revoked_at IS NULL
                ORDER BY t.used_at DESC
                LIMIT 1
                """,
                (host_id,),
            )
            agent_row = cur.fetchone()
            agent_info: dict[str, Any] | None = None
            if agent_row is not None:
                attrs = agent_row[5] if isinstance(agent_row[5], dict) else {}
                agent_info = {
                    "token_id": str(agent_row[0]),
                    "os_target": str(agent_row[1]),
                    "enrolled_at": (_ensure_utc(agent_row[2]) or datetime.now(UTC)).isoformat(),
                    "agent_version": attrs.get("agent_version"),
                    "desired_agent_version": agent_row[3],
                    "update_status": agent_row[4] or "up_to_date",
                    "config_state": attrs.get("config_state", "synced"),
                }

            return {
                "open_problems": open_problems,
                "recent_changes": recent_changes,
                "topology_neighbors": topology_neighbors,
                "agent_info": agent_info,
            }

        try:
            return await self._exec(tenant_id, _q)
        except Exception:
            return {
                "open_problems": [],
                "recent_changes": [],
                "topology_neighbors": [],
                "agent_info": None,
            }

    async def upsert_host_metadata(
        self, tenant_id: UUID, host_id: str, body: HostMetadataUpdate
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            cur.execute(
                """
                INSERT INTO host_metadata (
                    tenant_id, host_id, hostname, host_type, os, ip_address,
                    tags, group_name, owner, updated_at
                )
                VALUES (
                    %s, %s, %s, COALESCE(%s, 'server'), %s, %s,
                    COALESCE(%s::jsonb, '{}'::jsonb), %s, %s, now()
                )
                ON CONFLICT (tenant_id, host_id) DO UPDATE SET
                    hostname = COALESCE(EXCLUDED.hostname, host_metadata.hostname),
                    host_type = COALESCE(%s, host_metadata.host_type),
                    os = COALESCE(EXCLUDED.os, host_metadata.os),
                    ip_address = COALESCE(EXCLUDED.ip_address, host_metadata.ip_address),
                    tags = CASE
                        WHEN %s::jsonb IS NOT NULL THEN %s::jsonb
                        ELSE host_metadata.tags
                    END,
                    group_name = COALESCE(EXCLUDED.group_name, host_metadata.group_name),
                    owner = COALESCE(EXCLUDED.owner, host_metadata.owner),
                    updated_at = now()
                RETURNING host_id, hostname, host_type, os, ip_address, tags, group_name, owner
                """,
                (
                    str(tenant_id),
                    host_id,
                    body.hostname,
                    body.host_type,
                    body.os,
                    body.ip_address,
                    json.dumps(body.tags) if body.tags is not None else None,
                    body.group,
                    body.owner,
                    body.host_type,
                    json.dumps(body.tags) if body.tags is not None else None,
                    json.dumps(body.tags) if body.tags is not None else None,
                ),
            )
            r = cur.fetchone()
            assert r is not None
            return {
                "host_id": str(r[0]),
                "hostname": r[1],
                "host_type": r[2],
                "os": r[3],
                "ip_address": r[4],
                "tags": dict(r[5]) if isinstance(r[5], dict) else {},
                "group": r[6],
                "owner": r[7],
            }

        return await self._exec(tenant_id, _q)

    async def bulk_update_tags(self, tenant_id: UUID, body: BulkTagsRequest) -> int:
        def _q(cur: psycopg.Cursor[Any]) -> int:
            tags_json = json.dumps(body.tags)
            updated = 0
            for host_id in body.host_ids:
                cur.execute(
                    """
                    INSERT INTO host_metadata (
                        tenant_id, host_id, tags, group_name, owner, updated_at
                    )
                    VALUES (%s, %s, %s::jsonb, %s, %s, now())
                    ON CONFLICT (tenant_id, host_id) DO UPDATE SET
                        tags = host_metadata.tags || EXCLUDED.tags,
                        group_name = COALESCE(EXCLUDED.group_name, host_metadata.group_name),
                        owner = COALESCE(EXCLUDED.owner, host_metadata.owner),
                        updated_at = now()
                    """,
                    (str(tenant_id), host_id, tags_json, body.group, body.owner),
                )
                updated += 1
            return updated

        return await self._exec(tenant_id, _q)

    async def decommission_host(self, tenant_id: UUID, host_id: str) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute(
                """
                INSERT INTO host_metadata (tenant_id, host_id, decommissioned_at, updated_at)
                VALUES (%s, %s, now(), now())
                ON CONFLICT (tenant_id, host_id) DO UPDATE SET
                    decommissioned_at = now(),
                    updated_at = now()
                """,
                (str(tenant_id), host_id),
            )
            return True

        return await self._exec(tenant_id, _q)

    async def list_maintenance_windows(self, tenant_id: UUID) -> list[MaintenanceWindowItem]:
        def _q(cur: psycopg.Cursor[Any]) -> list[MaintenanceWindowItem]:
            cur.execute(
                """
                SELECT id, target_type, target_value, reason, starts_at, ends_at,
                       created_by, cancelled_at, created_at
                FROM maintenance_windows
                ORDER BY created_at DESC
                LIMIT 100
                """
            )
            return [
                MaintenanceWindowItem(
                    id=str(r[0]),
                    target_type=r[1],
                    target_value=str(r[2]),
                    reason=str(r[3]),
                    starts_at=_ensure_utc(r[4]) or datetime.now(UTC),
                    ends_at=_ensure_utc(r[5]) or datetime.now(UTC),
                    created_by=str(r[6]) if r[6] else None,
                    cancelled_at=_ensure_utc(r[7]),
                    created_at=_ensure_utc(r[8]) or datetime.now(UTC),
                )
                for r in cur.fetchall()
            ]

        return await self._exec(tenant_id, _q)

    async def create_maintenance_window(
        self, tenant_id: UUID, actor_id: UUID | None, body: MaintenanceWindowCreate
    ) -> MaintenanceWindowItem:
        def _q(cur: psycopg.Cursor[Any]) -> MaintenanceWindowItem:
            cur.execute(
                """
                INSERT INTO maintenance_windows (
                    tenant_id, target_type, target_value, reason, starts_at, ends_at, created_by
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING id, target_type, target_value, reason, starts_at, ends_at,
                          created_by, cancelled_at, created_at
                """,
                (
                    str(tenant_id),
                    body.target_type,
                    body.target_value,
                    body.reason,
                    body.starts_at or datetime.now(UTC),
                    body.ends_at,
                    str(actor_id) if actor_id else None,
                ),
            )
            r = cur.fetchone()
            assert r is not None
            return MaintenanceWindowItem(
                id=str(r[0]),
                target_type=r[1],
                target_value=str(r[2]),
                reason=str(r[3]),
                starts_at=_ensure_utc(r[4]) or datetime.now(UTC),
                ends_at=_ensure_utc(r[5]) or datetime.now(UTC),
                created_by=str(r[6]) if r[6] else None,
                cancelled_at=_ensure_utc(r[7]),
                created_at=_ensure_utc(r[8]) or datetime.now(UTC),
            )

        return await self._exec(tenant_id, _q)

    async def cancel_maintenance_window(self, tenant_id: UUID, window_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute(
                """
                UPDATE maintenance_windows
                SET cancelled_at = now()
                WHERE id = %s AND cancelled_at IS NULL
                """,
                (str(window_id),),
            )
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)


def get_hosts_metadata_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> HostsMetadataStore:
    return PostgresHostsMetadataStore(settings.pg_app_dsn)


def _match_maintenance(
    host: HostSummary, windows: list[MaintenanceWindowItem]
) -> MaintenanceWindowItem | None:
    for w in windows:
        if w.cancelled_at is not None:
            continue
        if w.target_type == "host" and w.target_value == host.host_id:
            return w
        if w.target_type == "group" and host.group and w.target_value == host.group:
            return w
        if w.target_type == "tag":
            if "=" in w.target_value:
                k, v = w.target_value.split("=", 1)
                if host.tags.get(k) == v:
                    return w
            elif w.target_value in host.tags:
                return w
    return None


def _enrich_hosts(
    raw_hosts: list[HostSummary], enrichment: dict[str, Any]
) -> list[HostSummary]:
    metadata_map: dict[str, dict[str, Any]] = enrichment.get("metadata", {})
    decommissioned: set[str] = enrichment.get("decommissioned", set())
    entities_map: dict[str, dict[str, Any]] = enrichment.get("entities", {})
    problems_map: dict[str, int] = enrichment.get("open_problems", {})
    windows: list[MaintenanceWindowItem] = enrichment.get("maintenance", [])

    enriched: list[HostSummary] = []
    for host in raw_hosts:
        if host.host_id in decommissioned:
            continue
        meta = metadata_map.get(host.host_id, {})
        ent = entities_map.get(host.host_id, {})
        ent_attrs = ent.get("attributes", {}) if isinstance(ent, dict) else {}

        tags = dict(meta.get("tags") or {})
        hostname = meta.get("hostname") or ent.get("name") or host.hostname
        host_type = meta.get("host_type") or host.host_type
        os_val = meta.get("os") or ent_attrs.get("os") or host.os
        ip_val = meta.get("ip_address") or ent_attrs.get("ip_address") or host.ip_address
        agent_ver = ent_attrs.get("agent_version") or host.agent_version
        group_val = meta.get("group") or host.group
        owner_val = meta.get("owner") or host.owner
        open_problems = problems_map.get(host.host_id, host.open_problems)

        updated = host.model_copy(
            update={
                "hostname": hostname,
                "host_type": host_type,
                "os": os_val,
                "ip_address": ip_val,
                "agent_version": agent_ver,
                "tags": tags,
                "group": group_val,
                "owner": owner_val,
                "open_problems": open_problems,
            }
        )
        matched_window = _match_maintenance(updated, windows)
        if matched_window is not None:
            updated = updated.model_copy(
                update={
                    "maintenance_until": matched_window.ends_at,
                    "maintenance_reason": matched_window.reason,
                }
            )
        enriched.append(updated)
    return enriched


@router.get("", response_model=HostsListResponse)
async def list_hosts(
    window: Literal["15m", "1h", "6h", "24h"] = "1h",
    include_simulated: bool = False,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0, le=50000),
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
) -> HostsListResponse:
    hosts = await storage.query_hosts(
        tenant_id=auth.tenant_id,
        window_minutes=_WINDOW_MINUTES[window],
        include_simulated=include_simulated,
    )
    enrichment = await meta_store.get_fleet_enrichment(auth.tenant_id)
    enriched = _enrich_hosts(hosts, enrichment)
    total = len(enriched)
    page = enriched[offset : offset + limit]
    truncated = (offset + len(page)) < total
    freshness = "fresh" if total > 0 else "unavailable"
    return HostsListResponse(
        tenant_id=str(auth.tenant_id),
        window=window,
        hosts=page,
        total=total,
        limit=limit,
        offset=offset,
        truncated=truncated,
        freshness=freshness,
    )


@router.get("/maintenance", response_model=MaintenanceListResponse)
async def list_maintenance_windows(
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
) -> MaintenanceListResponse:
    windows = await meta_store.list_maintenance_windows(auth.tenant_id)
    return MaintenanceListResponse(tenant_id=str(auth.tenant_id), windows=windows)


@router.post(
    "/maintenance",
    response_model=MaintenanceWindowItem,
    status_code=status.HTTP_201_CREATED,
)
async def create_maintenance_window(
    body: MaintenanceWindowCreate,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> MaintenanceWindowItem:
    item = await meta_store.create_maintenance_window(auth.tenant_id, auth.actor_id, body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "host.maintenance.create",
        "maintenance_window",
        item.id,
        {
            "target_type": item.target_type,
            "target_value": item.target_value,
            "ends_at": item.ends_at.isoformat(),
        },
    )
    return item


@router.delete("/maintenance/{window_id}")
async def cancel_maintenance_window(
    window_id: UUID,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    cancelled = await meta_store.cancel_maintenance_window(auth.tenant_id, window_id)
    if not cancelled:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Maintenance window not found or already cancelled",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "host.maintenance.cancel",
        "maintenance_window",
        str(window_id),
        {},
    )
    return {"cancelled": True, "window_id": str(window_id)}


@router.post("/bulk-tags")
async def bulk_update_tags(
    body: BulkTagsRequest,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await meta_store.bulk_update_tags(auth.tenant_id, body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "host.bulk_tags",
        "host",
        ",".join(body.host_ids[:10]),
        {"count": updated, "tags": body.tags, "group": body.group, "owner": body.owner},
    )
    return {"updated": updated}


@router.get("/{host_id}", response_model=HostDetailResponse)
async def get_host_detail(
    host_id: str,
    window: Literal["15m", "1h", "6h", "24h"] = "24h",
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
) -> HostDetailResponse:
    raw_hosts = await storage.query_hosts(
        tenant_id=auth.tenant_id,
        window_minutes=_WINDOW_MINUTES[window],
        include_simulated=True,
    )
    enrichment = await meta_store.get_fleet_enrichment(auth.tenant_id)
    enriched = _enrich_hosts(raw_hosts, enrichment)
    matched = next((h for h in enriched if h.host_id == host_id), None)
    if matched is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Host not found")

    recent_logs = await storage.query_logs(
        tenant_id=auth.tenant_id,
        host_id=host_id,
        severity=None,
        search=None,
        window_minutes=_WINDOW_MINUTES[window],
        limit=50,
    )
    detail_ctx = await meta_store.get_host_detail_context(auth.tenant_id, host_id)
    active_window = _match_maintenance(matched, enrichment.get("maintenance", []))
    return HostDetailResponse(
        tenant_id=str(auth.tenant_id),
        host=matched,
        open_problems=detail_ctx.get("open_problems", []),
        recent_logs=recent_logs,
        recent_changes=detail_ctx.get("recent_changes", []),
        topology_neighbors=detail_ctx.get("topology_neighbors", []),
        active_maintenance=active_window,
        agent_info=detail_ctx.get("agent_info"),
    )


@router.patch("/{host_id}/metadata")
async def update_host_metadata(
    host_id: str,
    body: HostMetadataUpdate,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await meta_store.upsert_host_metadata(auth.tenant_id, host_id, body)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "host.metadata.update",
        "host",
        host_id,
        body.model_dump(exclude_none=True),
    )
    return updated


@router.delete("/{host_id}")
async def decommission_host(
    host_id: str,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
    meta_store: HostsMetadataStore = Depends(get_hosts_metadata_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    await meta_store.decommission_host(auth.tenant_id, host_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "host.decommission",
        "host",
        host_id,
        {},
    )
    return {"decommissioned": True, "host_id": host_id}
