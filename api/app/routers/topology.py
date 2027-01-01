"""Tenant-scoped unified topology, CMDB accuracy diff, and ServiceNow connector endpoints."""

from __future__ import annotations

import asyncio
import inspect
import json
import os
from collections import deque
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any, Literal, Protocol, TypeVar
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from app.audit import AuditLogger, PostgresAuditLogger, get_audit_logger
from app.auth import AuthContext
from app.cmdb_accuracy import (
    build_cmdb_accuracy_csv_bytes,
    build_cmdb_accuracy_pdf_bytes,
    compute_cmdb_accuracy,
)
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.secrets import resolve_secret_value, validate_secret_ref
from app.ssrf import SSRFValidationError, validate_webhook_url

router = APIRouter(prefix="/api/v1", tags=["topology"])

_T = TypeVar("_T")
_SEVERITY_RANK: dict[str, int] = {"info": 0, "warning": 1, "critical": 2}
_INFERRED_SOURCE_TOKENS: frozenset[str] = frozenset(
    {"inferred", "heuristic", "correlated", "ml", "ai", "flow_inferred", "ebpf_inferred"}
)


def _classify_edge_evidence(source_system: str) -> tuple[bool, str]:
    norm = (source_system or "").strip().lower()
    if norm in _INFERRED_SOURCE_TOKENS or "inferred" in norm or "heuristic" in norm:
        return True, "inferred"
    return False, "observed"


def _filter_edges(
    edges: list[TopologyEdge],
    *,
    source: str | None = None,
    min_confidence: float | None = None,
    freshness: str | None = None,
    relationship_type: str | None = None,
) -> list[TopologyEdge]:
    norm_source = source.strip().lower() if source else None
    norm_freshness = freshness.strip().lower() if freshness else None
    norm_rel_type = relationship_type.strip().lower() if relationship_type else None
    filtered: list[TopologyEdge] = []
    for edge in edges:
        if norm_source is not None and edge.source_system.strip().lower() != norm_source:
            continue
        if min_confidence is not None and edge.confidence < min_confidence:
            continue
        if norm_freshness is not None and edge.freshness_state.strip().lower() != norm_freshness:
            continue
        if (
            norm_rel_type is not None
            and edge.relationship_type.strip().lower() != norm_rel_type
        ):
            continue
        filtered.append(edge)
    return filtered


class TopologyNode(BaseModel):
    id: str
    entity_type: str
    external_id: str
    name: str
    attributes: dict[str, Any] = Field(default_factory=dict)
    last_seen_at: datetime
    active_incident_count: int = 0
    max_severity: str | None = None
    possible_duplicate: bool = False
    duplicate_count: int = 0
    environment: str | None = None
    site: str | None = None
    service: str | None = None
    owner: str | None = None
    tags: dict[str, str] = Field(default_factory=dict)


class BlastRadiusServiceSummary(BaseModel):
    id: str
    name: str
    entity_type: str


class BlastRadiusResponse(BaseModel):
    tenant_id: str
    root_entity_id: str
    upstream_ids: list[str]
    downstream_ids: list[str]
    affected_services: list[BlastRadiusServiceSummary]


class TopologyEdge(BaseModel):
    id: str
    source: str
    target: str
    relationship_type: str
    confidence: float = 1.0
    source_system: str = "discovered"
    is_inferred: bool = False
    evidence_type: str = "observed"
    source_instance_id: str | None = None
    freshness_state: str = "unknown"


class CorrelatedIncidentSummary(BaseModel):
    id: str
    title: str
    status: str
    severity: str
    root_cause_entity_id: str | None = None
    host_id: str | None = None
    summary: str | None = None
    alert_count: int = 0
    created_at: datetime
    updated_at: datetime


class TopologyResponse(BaseModel):
    tenant_id: str
    nodes: list[TopologyNode]
    edges: list[TopologyEdge]
    incidents: list[CorrelatedIncidentSummary]
    freshness: str = "fresh"


class CmdbDiffEntity(BaseModel):
    id: str
    entity_type: str
    external_id: str
    name: str
    attributes: dict[str, Any] = Field(default_factory=dict)
    last_seen_at: datetime


class CmdbDiffResponse(BaseModel):
    tenant_id: str
    matched_count: int
    monitored_missing_from_cmdb: list[CmdbDiffEntity]
    cmdb_unmonitored: list[CmdbDiffEntity]


class ServiceNowSyncRequest(BaseModel):
    instance_url: str = Field(min_length=1, max_length=2048)
    username: str | None = None
    password: str | None = None
    bearer_token: str | None = None
    connector_name: str = Field(default="servicenow-default", min_length=1, max_length=128)
    allow_private: bool = False


class ServiceNowChangeSyncRequest(BaseModel):
    """Request body for POST /connectors/servicenow/sync-changes.

    Rejects extra fields so callers cannot supply allow_private or raw credentials.
    """

    model_config = ConfigDict(extra="forbid")

    connector_name: str = Field(default="servicenow-default", min_length=1, max_length=128)
    secret_ref: str | None = Field(default=None, max_length=256)
    watermark: str | None = Field(default=None, max_length=128)
    limit: int | None = Field(default=None, ge=1, le=5000)


class CreateCmdbRecordRequest(BaseModel):
    entity_id: str = Field(min_length=1, max_length=128)
    ci_class: str = Field(
        default="cmdb_ci_linux_server",
        min_length=1,
        max_length=64,
        pattern=r"^[a-z0-9_]{1,64}$",
    )
    connector_name: str | None = Field(default=None, min_length=1, max_length=128)


class CreateCmdbRecordResponse(BaseModel):
    entity_id: str
    cmdb_sys_id: str
    ci_class: str
    name: str
    audit_id: str


class TopologyStore(Protocol):
    async def get_topology(self, tenant_id: UUID, limit: int = 500) -> TopologyResponse: ...
    async def get_cmdb_diff(self, tenant_id: UUID) -> CmdbDiffResponse: ...
    async def get_blast_radius(
        self, tenant_id: UUID, entity_id: str
    ) -> BlastRadiusResponse: ...
    async def run_in_tx(self, tenant_id: UUID, fn: Callable[[Any], _T]) -> _T: ...
    async def run_async_in_tx(
        self, tenant_id: UUID, fn: Callable[[Any], Awaitable[_T]]
    ) -> _T: ...


def _ensure_utc(dt: datetime | None) -> datetime:
    if dt is None:
        return datetime.now(UTC)
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt


def _parse_attrs(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        try:
            loaded = json.loads(raw)
            return loaded if isinstance(loaded, dict) else {}
        except ValueError:
            return {}
    return {}


def _attr_str(attrs: dict[str, Any], *keys: str) -> str | None:
    for key in keys:
        val = attrs.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def _attr_tags(attrs: dict[str, Any]) -> dict[str, str]:
    raw_tags = attrs.get("tags")
    if not isinstance(raw_tags, dict):
        return {}
    return {
        str(k): str(v)
        for k, v in raw_tags.items()
        if k is not None and v is not None
    }


def _storage_state_severity(state: str | None) -> str | None:
    norm = (state or "").strip().lower()
    if norm in ("critical", "failed", "error", "offline", "down"):
        return "critical"
    if norm in ("warning", "degraded", "impaired"):
        return "warning"
    return None


@contextmanager
def _optional_savepoint(conn: Any) -> Iterator[None]:
    tx = getattr(conn, "transaction", None)
    if callable(tx):
        with tx():
            yield
    else:
        yield


def _bfs_traverse(
    root_id: str,
    adjacency: dict[str, list[str]],
) -> list[str]:
    visited: set[str] = {root_id}
    ordered: list[str] = []
    queue: deque[str] = deque([root_id])
    while queue:
        current = queue.popleft()
        for nxt in adjacency.get(current, ()):
            if nxt not in visited:
                visited.add(nxt)
                ordered.append(nxt)
                queue.append(nxt)
    return ordered


class PostgresTopologyStore:
    """Postgres RLS-enforced store for unified topology and CMDB diff queries."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _run_tx_sync(self, tenant_id: UUID, fn: Callable[[Any], _T]) -> _T:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT set_config('app.tenant_id', %s, true)",
                    (str(tenant_id),),
                )
            return fn(conn)

    async def run_in_tx(self, tenant_id: UUID, fn: Callable[[Any], _T]) -> _T:
        return await asyncio.to_thread(self._run_tx_sync, tenant_id, fn)

    async def run_async_in_tx(
        self, tenant_id: UUID, fn: Callable[[Any], Awaitable[_T]]
    ) -> _T:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT set_config('app.tenant_id', %s, true)",
                    (str(tenant_id),),
                )
            return await fn(conn)

    async def get_topology(
        self, tenant_id: UUID, limit: int = 500, include_storage: bool = True
    ) -> TopologyResponse:
        def _q(conn: Any) -> TopologyResponse:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, entity_type, external_id, name, attributes, last_seen_at
                    FROM entities
                    ORDER BY last_seen_at DESC
                    LIMIT %s
                    """,
                    (limit,),
                )
                entity_rows = cur.fetchall()

                try:
                    with _optional_savepoint(conn), conn.cursor() as rel_cur:
                        rel_cur.execute(
                            """
                            SELECT er.id, er.source_entity_id, er.target_entity_id,
                                   er.relationship_type, er.confidence, er.source,
                                   er.is_inferred, er.evidence_type, er.source_instance_id,
                                   fs.freshness_state
                            FROM entity_relationships AS er
                            LEFT JOIN freshness_states AS fs
                              ON fs.tenant_id = er.tenant_id
                             AND fs.source_instance_id = er.source_instance_id
                             AND fs.signal_type = 'relationships'
                            ORDER BY er.created_at DESC
                            LIMIT %s
                            """,
                            (limit * 4,),
                        )
                        edge_rows = rel_cur.fetchall()
                except (psycopg.errors.UndefinedColumn, psycopg.errors.UndefinedTable):
                    with conn.cursor() as rel_cur:
                        rel_cur.execute(
                            """
                            SELECT id, source_entity_id, target_entity_id,
                                   relationship_type, confidence, source
                            FROM entity_relationships
                            ORDER BY created_at DESC
                            LIMIT %s
                            """,
                            (limit * 4,),
                        )
                        edge_rows = rel_cur.fetchall()

                cur.execute(
                    """
                    SELECT i.id, i.title, i.status, i.severity, i.root_cause_entity_id,
                           i.host_id, i.summary, i.created_at, i.updated_at,
                           COUNT(ia.id) AS alert_count
                    FROM incidents AS i
                    LEFT JOIN incident_alerts AS ia ON ia.incident_id = i.id
                    WHERE i.status = 'open'
                    GROUP BY i.id
                    ORDER BY i.updated_at DESC
                    LIMIT 100
                    """
                )
                incident_rows = cur.fetchall()

                # Query only entity IDs of pending candidates; never expose candidate row UUIDs.
                cur.execute(
                    """
                    SELECT source_entity_id, target_entity_id
                    FROM entity_resolution_candidates
                    WHERE status = 'pending'
                    """
                )
                dup_rows = cur.fetchall()

            dup_counts: dict[str, int] = {}
            for src_id, tgt_id in dup_rows:
                s_id = str(src_id)
                t_id = str(tgt_id)
                dup_counts[s_id] = dup_counts.get(s_id, 0) + 1
                dup_counts[t_id] = dup_counts.get(t_id, 0) + 1

            inc_counts: dict[str, int] = {}
            inc_sev: dict[str, str] = {}
            incidents: list[CorrelatedIncidentSummary] = []
            for r in incident_rows:
                root_eid = str(r[4]) if r[4] is not None else None
                sev = str(r[3])
                if root_eid is not None:
                    inc_counts[root_eid] = inc_counts.get(root_eid, 0) + 1
                    prev = inc_sev.get(root_eid)
                    if prev is None or _SEVERITY_RANK.get(sev, 0) > _SEVERITY_RANK.get(prev, 0):
                        inc_sev[root_eid] = sev
                incidents.append(
                    CorrelatedIncidentSummary(
                        id=str(r[0]),
                        title=str(r[1]),
                        status=str(r[2]),
                        severity=sev,
                        root_cause_entity_id=root_eid,
                        host_id=str(r[5]) if r[5] is not None else None,
                        summary=str(r[6]) if r[6] is not None else None,
                        created_at=_ensure_utc(r[7]),
                        updated_at=_ensure_utc(r[8]),
                        alert_count=int(r[9] or 0),
                    )
                )

            nodes: list[TopologyNode] = []
            for r in entity_rows:
                eid = str(r[0])
                attrs = _parse_attrs(r[4])
                dup_count = dup_counts.get(eid, 0)
                nodes.append(
                    TopologyNode(
                        id=eid,
                        entity_type=str(r[1]),
                        external_id=str(r[2]),
                        name=str(r[3]),
                        attributes=attrs,
                        last_seen_at=_ensure_utc(r[5]),
                        active_incident_count=inc_counts.get(eid, 0),
                        max_severity=inc_sev.get(eid),
                        possible_duplicate=dup_count > 0,
                        duplicate_count=dup_count,
                        environment=_attr_str(
                            attrs, "environment", "env", "deployment.environment"
                        ),
                        site=_attr_str(attrs, "site", "datacenter", "location"),
                        service=_attr_str(attrs, "service", "service.name"),
                        owner=_attr_str(attrs, "owner", "team"),
                        tags=_attr_tags(attrs),
                    )
                )
            node_ids = {n.id for n in nodes}
            edges: list[TopologyEdge] = []
            for r in edge_rows:
                src = str(r[1])
                tgt = str(r[2])
                if src not in node_ids or tgt not in node_ids:
                    continue
                src_system = str(r[5])
                derived_inferred, derived_evidence = _classify_edge_evidence(src_system)
                persisted_inferred = r[6] if len(r) > 6 else None
                persisted_evidence = r[7] if len(r) > 7 else None
                source_instance_id = str(r[8]) if len(r) > 8 and r[8] is not None else None
                raw_freshness = r[9] if len(r) > 9 else None

                is_inferred = (
                    bool(persisted_inferred)
                    if persisted_inferred is not None
                    else derived_inferred
                )
                evidence_type = (
                    str(persisted_evidence)
                    if persisted_evidence is not None
                    else derived_evidence
                )
                freshness_state = (
                    str(raw_freshness)
                    if raw_freshness is not None and str(raw_freshness).strip()
                    else "unknown"
                )
                edges.append(
                    TopologyEdge(
                        id=str(r[0]),
                        source=src,
                        target=tgt,
                        relationship_type=str(r[3]),
                        confidence=float(r[4]),
                        source_system=src_system,
                        is_inferred=is_inferred,
                        evidence_type=evidence_type,
                        source_instance_id=source_instance_id,
                        freshness_state=freshness_state,
                    )
                )

            if include_storage:
                storage_table_queries: list[tuple[str, str]] = [
                    (
                        "storage_array",
                        """
                        SELECT id, external_id, name, state, last_seen,
                               jsonb_build_object(
                                   'site_id', site_id::text,
                                   'source_id', source_id::text,
                                   'vendor', vendor,
                                   'model', model,
                                   'serial', serial,
                                   'firmware', firmware,
                                   'state', state
                               ),
                               owner, tags
                        FROM storage_arrays
                        ORDER BY last_seen DESC
                        LIMIT %s
                        """,
                    ),
                    (
                        "storage_pool",
                        """
                        SELECT id, external_id, name, state, last_seen,
                               jsonb_build_object(
                                   'site_id', site_id::text,
                                   'array_id', array_id::text,
                                   'tier', tier,
                                   'pool_type', pool_type,
                                   'usable_bytes', usable_bytes,
                                   'used_bytes', used_bytes,
                                   'state', state
                               ),
                               NULL::text, '{}'::jsonb
                        FROM storage_pools
                        ORDER BY last_seen DESC
                        LIMIT %s
                        """,
                    ),
                    (
                        "storage_port",
                        """
                        SELECT id, external_id, name, state, last_seen,
                               jsonb_build_object(
                                   'site_id', site_id::text,
                                   'array_id', array_id::text,
                                   'port_type', port_type,
                                   'speed_mbps', speed_mbps,
                                   'wwpn', wwpn,
                                   'iqn', iqn,
                                   'fabric', fabric,
                                   'state', state
                               ),
                               NULL::text, '{}'::jsonb
                        FROM storage_ports
                        ORDER BY last_seen DESC
                        LIMIT %s
                        """,
                    ),
                    (
                        "storage_access_group",
                        """
                        SELECT id, external_id, name, state, last_seen,
                               jsonb_build_object(
                                   'site_id', site_id::text,
                                   'array_id', array_id::text,
                                   'vendor_kind', vendor_kind,
                                   'os_personality', os_personality,
                                   'configured_paths', configured_paths,
                                   'active_paths', active_paths,
                                   'state', state
                               ),
                               NULL::text, '{}'::jsonb
                        FROM storage_access_groups
                        ORDER BY last_seen DESC
                        LIMIT %s
                        """,
                    ),
                    (
                        "storage_volume",
                        """
                        SELECT id, external_id, name, state, last_seen,
                               jsonb_build_object(
                                   'site_id', site_id::text,
                                   'array_id', array_id::text,
                                   'pool_id', pool_id::text,
                                   'size_bytes', size_bytes,
                                   'is_thin', is_thin,
                                   'state', state
                               ),
                               NULL::text, tags
                        FROM storage_volumes
                        ORDER BY last_seen DESC
                        LIMIT %s
                        """,
                    ),
                    (
                        "storage_initiator",
                        """
                        SELECT id, external_id,
                               COALESCE(NULLIF(initiator_addr, ''), external_id),
                               state, last_seen,
                               jsonb_build_object(
                                   'site_id', site_id::text,
                                   'array_id', array_id::text,
                                   'access_group_id', access_group_id::text,
                                   'initiator_addr', initiator_addr,
                                   'protocol', protocol,
                                   'logged_in', logged_in,
                                   'state', state
                               ),
                               NULL::text, '{}'::jsonb
                        FROM storage_initiators
                        ORDER BY last_seen DESC
                        LIMIT %s
                        """,
                    ),
                ]
                for entity_type, sql in storage_table_queries:
                    try:
                        with _optional_savepoint(conn), conn.cursor() as cur:
                            cur.execute(sql, (limit,))
                            s_rows = cur.fetchall()
                    except psycopg.errors.UndefinedTable:
                        continue
                    for r in s_rows:
                        nid = str(r[0])
                        if nid in node_ids:
                            continue
                        attrs = _parse_attrs(r[5])
                        raw_tags = _parse_attrs(r[7])
                        nodes.append(
                            TopologyNode(
                                id=nid,
                                entity_type=entity_type,
                                external_id=str(r[1]),
                                name=str(r[2]),
                                attributes=attrs,
                                last_seen_at=_ensure_utc(r[4]),
                                max_severity=_storage_state_severity(str(r[3] or "")),
                                site=_attr_str(attrs, "site_id"),
                                owner=str(r[6]) if r[6] else None,
                                tags={
                                    str(k): str(v)
                                    for k, v in raw_tags.items()
                                    if k is not None and v is not None
                                },
                            )
                        )
                        node_ids.add(nid)

                try:
                    with _optional_savepoint(conn), conn.cursor() as cur:
                        cur.execute(
                            """
                            SELECT id, from_id, to_id, rel_type
                            FROM storage_relationships
                            ORDER BY last_seen DESC
                            LIMIT %s
                            """,
                            (limit * 4,),
                        )
                        s_edge_rows = cur.fetchall()
                    for r in s_edge_rows:
                        src = str(r[1])
                        tgt = str(r[2])
                        if src in node_ids and tgt in node_ids:
                            edges.append(
                                TopologyEdge(
                                    id=str(r[0]),
                                    source=src,
                                    target=tgt,
                                    relationship_type=str(r[3]),
                                    confidence=1.0,
                                    source_system="storage_collector",
                                    is_inferred=False,
                                    evidence_type="observed",
                                    freshness_state="unknown",
                                )
                            )
                except psycopg.errors.UndefinedTable:
                    pass

            return TopologyResponse(
                tenant_id=str(tenant_id),
                nodes=nodes,
                edges=edges,
                incidents=incidents,
            )

        return await self.run_in_tx(tenant_id, _q)

    async def get_cmdb_diff(self, tenant_id: UUID) -> CmdbDiffResponse:
        def _q(conn: Any) -> CmdbDiffResponse:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, entity_type, external_id, name, attributes, last_seen_at
                    FROM entities
                    WHERE entity_type IN ('host', 'cmdb_ci')
                    ORDER BY last_seen_at DESC
                    LIMIT 2000
                    """
                )
                rows = cur.fetchall()

            matched_count = 0
            missing_from_cmdb: list[CmdbDiffEntity] = []
            cmdb_unmonitored: list[CmdbDiffEntity] = []

            for r in rows:
                etype = str(r[1])
                attrs = _parse_attrs(r[4])
                entity = CmdbDiffEntity(
                    id=str(r[0]),
                    entity_type=etype,
                    external_id=str(r[2]),
                    name=str(r[3]),
                    attributes=attrs,
                    last_seen_at=_ensure_utc(r[5]),
                )
                if etype == "host":
                    if attrs.get("cmdb_sys_id"):
                        matched_count += 1
                    else:
                        missing_from_cmdb.append(entity)
                elif etype == "cmdb_ci":
                    cmdb_unmonitored.append(entity)

            return CmdbDiffResponse(
                tenant_id=str(tenant_id),
                matched_count=matched_count,
                monitored_missing_from_cmdb=missing_from_cmdb,
                cmdb_unmonitored=cmdb_unmonitored,
            )

        return await self.run_in_tx(tenant_id, _q)

    async def get_blast_radius(
        self, tenant_id: UUID, entity_id: str
    ) -> BlastRadiusResponse:
        def _q(conn: Any) -> BlastRadiusResponse:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT id FROM entities WHERE id::text = %s",
                    (entity_id,),
                )
                root_row = cur.fetchone()

            if root_row is None:
                for tbl in (
                    "storage_arrays",
                    "storage_pools",
                    "storage_ports",
                    "storage_access_groups",
                    "storage_volumes",
                    "storage_initiators",
                ):
                    try:
                        with _optional_savepoint(conn), conn.cursor() as cur:
                            cur.execute(
                                f"SELECT id FROM {tbl} WHERE id::text = %s",
                                (entity_id,),
                            )
                            root_row = cur.fetchone()
                        if root_row is not None:
                            break
                    except psycopg.errors.UndefinedTable:
                        continue

            if root_row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Entity not found",
                )

            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT source_entity_id, target_entity_id
                    FROM entity_relationships
                    LIMIT 10000
                    """
                )
                rel_rows = cur.fetchall()

            try:
                with _optional_savepoint(conn), conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT from_id, to_id
                        FROM storage_relationships
                        LIMIT 10000
                        """
                    )
                    rel_rows = [*rel_rows, *cur.fetchall()]
            except psycopg.errors.UndefinedTable:
                pass

            with conn.cursor() as cur:

                outgoing: dict[str, list[str]] = {}
                incoming: dict[str, list[str]] = {}
                for src, tgt in rel_rows:
                    s_id = str(src)
                    t_id = str(tgt)
                    outgoing.setdefault(s_id, []).append(t_id)
                    incoming.setdefault(t_id, []).append(s_id)

                root_id = str(root_row[0])
                upstream_ids = _bfs_traverse(root_id, incoming)
                downstream_ids = _bfs_traverse(root_id, outgoing)

                impacted_ids = list(dict.fromkeys([*upstream_ids, *downstream_ids]))
                affected_services: list[BlastRadiusServiceSummary] = []
                if impacted_ids:
                    cur.execute(
                        """
                        SELECT id, name, entity_type
                        FROM entities
                        WHERE id::text = ANY(%s)
                          AND entity_type IN ('service', 'api', 'application')
                        ORDER BY name ASC
                        """,
                        (impacted_ids,),
                    )
                    for svc_row in cur.fetchall():
                        affected_services.append(
                            BlastRadiusServiceSummary(
                                id=str(svc_row[0]),
                                name=str(svc_row[1]),
                                entity_type=str(svc_row[2]),
                            )
                        )

            return BlastRadiusResponse(
                tenant_id=str(tenant_id),
                root_entity_id=root_id,
                upstream_ids=upstream_ids,
                downstream_ids=downstream_ids,
                affected_services=affected_services,
            )

        return await self.run_in_tx(tenant_id, _q)


def get_topology_store(settings: Settings = Depends(get_settings)) -> TopologyStore:  # noqa: B008
    return PostgresTopologyStore(settings.pg_app_dsn)


@router.get("/topology", response_model=TopologyResponse)
async def get_topology(
    limit: int = Query(default=500, ge=1, le=2000),
    offset: int = Query(default=0, ge=0, le=10000),
    include_storage: bool = Query(default=True),
    source: str | None = Query(default=None, min_length=1, max_length=128),
    min_confidence: float | None = Query(default=None, ge=0.0, le=1.0),
    freshness: str | None = Query(default=None, min_length=1, max_length=32),
    relationship_type: str | None = Query(default=None, min_length=1, max_length=128),
    auth: AuthContext = Depends(require_permission("topology:read")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> TopologyResponse:
    if "include_storage" in inspect.signature(store.get_topology).parameters:
        response = await store.get_topology(  # type: ignore[call-arg]
            auth.tenant_id, limit=limit, include_storage=include_storage
        )
    else:
        response = await store.get_topology(auth.tenant_id, limit=limit)
    nodes = response.nodes
    edges = response.edges
    if offset > 0 or len(nodes) > limit:
        nodes = nodes[offset : offset + limit]
        node_ids = {n.id for n in nodes}
        edges = [e for e in edges if e.source in node_ids and e.target in node_ids]
    if not (
        source is None
        and min_confidence is None
        and freshness is None
        and relationship_type is None
    ):
        edges = _filter_edges(
            edges,
            source=source,
            min_confidence=min_confidence,
            freshness=freshness,
            relationship_type=relationship_type,
        )
    resolved_freshness = "fresh" if nodes else "unavailable"
    return response.model_copy(
        update={
            "nodes": nodes,
            "edges": edges,
            "freshness": resolved_freshness,
        }
    )


@router.get("/topology/cmdb-diff", response_model=CmdbDiffResponse)
async def get_cmdb_diff(
    auth: AuthContext = Depends(require_permission("topology:read")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> CmdbDiffResponse:
    return await store.get_cmdb_diff(auth.tenant_id)


@router.get("/topology/cmdb-accuracy")
async def get_cmdb_accuracy(
    stale_after_days: int = Query(default=7, ge=0, le=365),
    auth: AuthContext = Depends(require_permission("topology:read")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> dict[str, Any]:
    diff = await store.get_cmdb_diff(auth.tenant_id)
    metrics = compute_cmdb_accuracy(
        diff.matched_count,
        diff.monitored_missing_from_cmdb,
        diff.cmdb_unmonitored,
        stale_after_days=stale_after_days,
    )
    return {
        "tenant_id": str(auth.tenant_id),
        **metrics,
    }


@router.get("/topology/cmdb-accuracy/export")
async def export_cmdb_accuracy(
    format: Literal["csv", "pdf", "json"] = Query(default="csv"),
    stale_after_days: int = Query(default=7, ge=0, le=365),
    auth: AuthContext = Depends(require_permission("topology:read")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> Response:
    diff = await store.get_cmdb_diff(auth.tenant_id)
    metrics = compute_cmdb_accuracy(
        diff.matched_count,
        diff.monitored_missing_from_cmdb,
        diff.cmdb_unmonitored,
        stale_after_days=stale_after_days,
    )
    tenant_str = str(auth.tenant_id)
    if format == "csv":
        payload = build_cmdb_accuracy_csv_bytes(
            metrics,
            monitored_missing_from_cmdb=diff.monitored_missing_from_cmdb,
            cmdb_unmonitored=diff.cmdb_unmonitored,
            tenant_id=tenant_str,
        )
        return Response(
            content=payload,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="cmdb-accuracy.csv"'},
        )
    if format == "pdf":
        payload = build_cmdb_accuracy_pdf_bytes(
            metrics,
            monitored_missing_from_cmdb=diff.monitored_missing_from_cmdb,
            cmdb_unmonitored=diff.cmdb_unmonitored,
            tenant_id=tenant_str,
        )
        return Response(
            content=payload,
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="cmdb-accuracy.pdf"'},
        )
    body = {
        "tenant_id": tenant_str,
        **metrics,
        "monitored_missing_from_cmdb": [
            e.model_dump(mode="json") for e in diff.monitored_missing_from_cmdb
        ],
        "cmdb_unmonitored": [e.model_dump(mode="json") for e in diff.cmdb_unmonitored],
    }
    return Response(
        content=json.dumps(body),
        media_type="application/json",
    )


# [HUMAN REVIEW] Tenant-scoped bidirectional blast-radius endpoint guarded by topology:read.
@router.get("/topology/blast-radius", response_model=BlastRadiusResponse)
async def get_topology_blast_radius(
    entity_id: str = Query(min_length=1, max_length=128),
    auth: AuthContext = Depends(require_permission("topology:read")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> BlastRadiusResponse:
    return await store.get_blast_radius(auth.tenant_id, entity_id)


@router.post("/connectors/servicenow/sync")
async def trigger_servicenow_sync(
    body: ServiceNowSyncRequest,
    auth: AuthContext = Depends(require_permission("connectors:sync")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> dict[str, Any]:
    try:
        safe_url = validate_webhook_url(body.instance_url, allow_private=body.allow_private)
    except SSRFValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig
    from connectors.servicenow.sync import sync_servicenow_cmdb

    config = ServiceNowConfig(
        instance_url=safe_url,
        username=body.username,
        password=body.password,
        bearer_token=body.bearer_token,
        allow_private=body.allow_private,
    )
    async with ServiceNowClient(config) as client:
        result = await store.run_async_in_tx(
            auth.tenant_id,
            lambda conn: sync_servicenow_cmdb(
                conn,
                auth.tenant_id,
                client,
                connector_name=body.connector_name,
            ),
        )
    return {
        "tenant_id": str(auth.tenant_id),
        "connector_name": body.connector_name,
        "result": result,
    }


@router.post("/connectors/servicenow/webhook")
async def receive_servicenow_webhook(
    payload: dict[str, Any],
    auth: AuthContext = Depends(require_permission("connectors:sync")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> dict[str, Any]:
    from connectors.servicenow.sync import ingest_servicenow_webhook

    result = await store.run_in_tx(
        auth.tenant_id,
        lambda conn: ingest_servicenow_webhook(conn, auth.tenant_id, payload),
    )
    return {
        "tenant_id": str(auth.tenant_id),
        "result": result,
    }


def _resolve_servicenow_bearer_token(secret_ref: str) -> str | None:
    if secret_ref.startswith("env:ZENVORA_"):
        val = os.environ.get(secret_ref[4:], "").strip()
        return val or None
    return None


def _validate_and_resolve_secret_ref(raw_ref: str) -> str | None:
    """Validate pointer-only secret_ref and resolve env:ZENVORA_* or vault:// fail-closed."""
    try:
        validated = validate_secret_ref(raw_ref)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid secret_ref: {exc}",
        ) from exc
    if not validated:
        return None
    try:
        return resolve_secret_value(validated)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc


# [HUMAN REVIEW] ServiceNow change sync endpoint: connectors:sync RBAC, pointer-only
# secret_ref (env:ZENVORA_* / vault://), admin-owned allow_private, SSRF validation.
@router.post("/connectors/servicenow/sync-changes")
async def trigger_servicenow_change_sync(
    body: ServiceNowChangeSyncRequest,
    auth: AuthContext = Depends(require_permission("connectors:sync")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
) -> dict[str, Any]:
    if body.secret_ref is not None:
        try:
            validate_secret_ref(body.secret_ref)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Invalid secret_ref: {exc}",
            ) from exc

    from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig
    from connectors.servicenow.sync import sync_servicenow_changes

    async def _sync(conn: Any) -> tuple[str, Any]:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, name, base_url, secret_ref, allow_private
                FROM connector_configs
                WHERE kind = 'servicenow' AND enabled = true AND name = %s
                ORDER BY updated_at DESC
                LIMIT 1
                """,
                (body.connector_name,),
            )
            conn_row = cur.fetchone()
            if conn_row is None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="No ServiceNow CMDB connector configured",
                )

        connector_name = str(conn_row[1])
        raw_url = str(conn_row[2])
        db_secret_ref = str(conn_row[3] or "")
        allow_private = bool(conn_row[4])

        try:
            safe_url = validate_webhook_url(raw_url, allow_private=allow_private)
        except SSRFValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

        effective_ref = body.secret_ref if body.secret_ref is not None else db_secret_ref
        bearer_token = await asyncio.to_thread(_validate_and_resolve_secret_ref, effective_ref)

        config = ServiceNowConfig(
            instance_url=safe_url,
            bearer_token=bearer_token,
            allow_private=allow_private,
        )
        async with ServiceNowClient(config) as client:
            result = await sync_servicenow_changes(
                conn,
                auth.tenant_id,
                client,
                connector_name=connector_name,
                watermark=body.watermark,
                limit=body.limit,
            )
        return connector_name, result

    connector_name, result = await store.run_async_in_tx(auth.tenant_id, _sync)
    return {
        "tenant_id": str(auth.tenant_id),
        "connector_name": connector_name,
        "result": result,
    }


# [HUMAN REVIEW] Opt-in audited CMDB CI write-back: enforces connectors:sync RBAC,
# tenant RLS, SSRF validation on connector_configs.base_url, and PostgresAuditLogger.
@router.post("/topology/cmdb-diff/create-record", response_model=CreateCmdbRecordResponse)
async def create_cmdb_record(
    body: CreateCmdbRecordRequest,
    auth: AuthContext = Depends(require_permission("connectors:sync")),  # noqa: B008
    store: TopologyStore = Depends(get_topology_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> CreateCmdbRecordResponse:
    from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig

    async def _create(conn: Any) -> tuple[str, str, str, str]:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, entity_type, external_id, name, attributes
                FROM entities
                WHERE id::text = %s
                """,
                (body.entity_id,),
            )
            entity_row = cur.fetchone()
            if entity_row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Entity not found",
                )

            if body.connector_name:
                cur.execute(
                    """
                    SELECT id, name, base_url, secret_ref, allow_private
                    FROM connector_configs
                    WHERE kind = 'servicenow' AND enabled = true AND name = %s
                    ORDER BY updated_at DESC
                    LIMIT 1
                    """,
                    (body.connector_name,),
                )
            else:
                cur.execute(
                    """
                    SELECT id, name, base_url, secret_ref, allow_private
                    FROM connector_configs
                    WHERE kind = 'servicenow' AND enabled = true
                    ORDER BY updated_at DESC
                    LIMIT 1
                    """
                )
            conn_row = cur.fetchone()
            if conn_row is None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="No ServiceNow CMDB connector configured",
                )

        connector_name = str(conn_row[1])
        raw_url = str(conn_row[2])
        secret_ref = str(conn_row[3] or "")
        allow_private = bool(conn_row[4])

        try:
            safe_url = validate_webhook_url(raw_url, allow_private=allow_private)
        except SSRFValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

        entity_id_str = str(entity_row[0])
        entity_name = str(entity_row[3])
        attrs = _parse_attrs(entity_row[4])
        ci_payload: dict[str, Any] = {
            "name": entity_name,
            "host_name": _attr_str(attrs, "host.name", "host_name") or entity_name,
            "sys_class_name": body.ci_class,
        }
        fqdn = _attr_str(attrs, "fqdn")
        if fqdn:
            ci_payload["fqdn"] = fqdn
        ip_addr = _attr_str(attrs, "ip_address", "host.ip")
        if ip_addr:
            ci_payload["ip_address"] = ip_addr

        config = ServiceNowConfig(
            instance_url=safe_url,
            bearer_token=_resolve_servicenow_bearer_token(secret_ref),
            allow_private=allow_private,
        )
        async with ServiceNowClient(config) as client:
            created = await client.create_ci(ci_payload, table=body.ci_class)

        cmdb_sys_id = str(created.get("sys_id") or "").strip()
        if not cmdb_sys_id:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="ServiceNow did not return sys_id for created CI",
            )

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE entities
                SET attributes = COALESCE(attributes, '{}'::jsonb) || %s::jsonb
                WHERE id::text = %s
                """,
                (
                    json.dumps(
                        {"cmdb_sys_id": cmdb_sys_id, "cmdb_ci_class": body.ci_class}
                    ),
                    entity_id_str,
                ),
            )

        return entity_id_str, cmdb_sys_id, entity_name, connector_name

    entity_id_str, cmdb_sys_id, entity_name, connector_name = await store.run_async_in_tx(
        auth.tenant_id,
        _create,
    )

    audit_id = ""
    if not (
        isinstance(audit, PostgresAuditLogger)
        and not isinstance(store, PostgresTopologyStore)
    ):
        audit_id = await audit.log(
            auth.tenant_id,
            auth.actor_id,
            "cmdb.create_record",
            "entity",
            body.entity_id,
            {
                "cmdb_sys_id": cmdb_sys_id,
                "ci_class": body.ci_class,
                "connector_name": connector_name,
            },
        )

    return CreateCmdbRecordResponse(
        entity_id=entity_id_str,
        cmdb_sys_id=cmdb_sys_id,
        ci_class=body.ci_class,
        name=entity_name,
        audit_id=audit_id,
    )
