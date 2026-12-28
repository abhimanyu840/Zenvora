"""Strictly live-only Executive Overview KPI and infrastructure health endpoint."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import UUID

import clickhouse_connect
import psycopg
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_role
from app.routers.admin import AdminStore, get_admin_store
from app.services.health_probe import (
    WorkspaceComponentHealth,
    probe_system_health,
    sanitize_workspace_status,
)

router = APIRouter(prefix="/api/v1", tags=["overview"])
logger = logging.getLogger("zenvora.overview")

SubsystemStatus = Literal["healthy", "degraded", "unconfigured"]

_CH_METRICS_PER_SEC_SQL = """
SELECT count() / 60.0
FROM metrics_samples
WHERE tenant_id = %(tenant_id)s
  AND timestamp >= now64(3) - INTERVAL 60 SECOND
"""

_CH_ACTIVE_HOSTS_SQL = """
SELECT
    count() AS active_hosts,
    countIf(last_seen >= now64(3) - INTERVAL 2 MINUTE) AS online_hosts,
    countIf(
        last_seen < now64(3) - INTERVAL 2 MINUTE
        AND last_seen >= now64(3) - INTERVAL 15 MINUTE
    ) AS stale_hosts,
    countIf(last_seen < now64(3) - INTERVAL 15 MINUTE) AS offline_hosts
FROM (
    SELECT
        m.host_id,
        greatest(max(m.updated_at), max(s.last_sample_ts)) AS last_seen
    FROM metrics_series AS m FINAL
    LEFT JOIN (
        SELECT
            series_id,
            max(timestamp) AS last_sample_ts
        FROM metrics_samples
        WHERE tenant_id = %(tenant_id)s
          AND timestamp >= now64(3) - INTERVAL 1 HOUR
        GROUP BY series_id
    ) AS s ON m.series_id = s.series_id
    WHERE m.tenant_id = %(tenant_id)s
      AND m.labels['source'] NOT IN ('load-test', 'simulated')
      AND NOT startsWith(m.host_id, 'load-host-')
    GROUP BY m.host_id
    HAVING last_seen >= now64(3) - INTERVAL 1 HOUR
)
"""


class DataSourceHealthItem(BaseModel):
    id: str
    kind: str
    name: str
    status: SubsystemStatus
    latency_ms: float | None = None
    last_checked_at: str | None = None


class ConnectorHealthItem(BaseModel):
    id: str
    kind: str
    name: str
    enabled: bool
    status: SubsystemStatus
    last_sync_at: str | None = None


class AiEngineHealth(BaseModel):
    provider: str = "template"
    model_name: str = ""
    pii_masking_enabled: bool = True
    rag_enabled: bool = True
    status: SubsystemStatus = "unconfigured"


class AgentFootprintSummary(BaseModel):
    max_binary_mb: float = 7.0
    max_rss_mb: float = 10.0
    enrolled_agents: int = 0


class OverviewResponse(BaseModel):
    tenant_id: str
    active_hosts: int = 0
    online_hosts: int = 0
    stale_hosts: int = 0
    offline_hosts: int = 0
    agent_hosts: int = 0
    agentless_hosts: int = 0
    metrics_per_sec: float = 0.0
    open_incidents: int = 0
    alerts_total: int = 0
    firing_rules: int = 0
    noise_reduction_ratio: float = 0.0
    data_sources: list[DataSourceHealthItem] = Field(default_factory=list)
    connectors: list[ConnectorHealthItem] = Field(default_factory=list)
    ai_engine: AiEngineHealth = Field(default_factory=AiEngineHealth)
    agent_footprint: AgentFootprintSummary = Field(default_factory=AgentFootprintSummary)


class OverviewStore(Protocol):
    async def get_overview(self, tenant_id: UUID) -> OverviewResponse: ...


def _normalize_status(raw: str | None) -> SubsystemStatus:
    val = (raw or "").strip().lower()
    if val == "healthy":
        return "healthy"
    if val in ("degraded", "error", "unhealthy"):
        return "degraded"
    return "unconfigured"


def _format_ts(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return (val.replace(tzinfo=UTC) if val.tzinfo is None else val.astimezone(UTC)).isoformat()
    return str(val)


class PostgresClickHouseOverviewStore:
    """Queries live tenant-scoped Postgres and ClickHouse telemetry state."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def _query_postgres_sync(self, tenant_id: UUID) -> dict[str, Any]:
        with psycopg.Connection.connect(self._settings.pg_app_dsn, connect_timeout=3) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(tenant_id),),
                    )
                    cur.execute(
                        """
                        SELECT
                            count(*) FILTER (
                                WHERE attributes->>'source' = 'agent'
                                   OR external_id IN (
                                       SELECT bound_host_id
                                       FROM agent_enrollment_tokens
                                       WHERE used_at IS NOT NULL
                                         AND revoked_at IS NULL
                                         AND bound_host_id IS NOT NULL
                                   )
                            ) AS agent_hosts,
                            count(*) AS total_hosts
                        FROM entities
                        WHERE entity_type = 'host'
                          AND last_seen_at >= now() - interval '1 hour'
                          AND COALESCE(attributes->>'source', '') NOT IN ('load-test', 'simulated')
                          AND external_id NOT LIKE 'load-host-%'
                        """
                    )
                    host_row = cur.fetchone() or (0, 0)
                    agent_hosts = int(host_row[0] or 0)
                    pg_active_hosts = int(host_row[1] or 0)
                    agentless_hosts = max(0, pg_active_hosts - agent_hosts)

                    cur.execute(
                        "SELECT count(*) FROM incidents WHERE status = 'open'"
                    )
                    open_incidents = int((cur.fetchone() or (0,))[0] or 0)

                    cur.execute("SELECT count(*) FROM incident_alerts")
                    alerts_total = int((cur.fetchone() or (0,))[0] or 0)

                    cur.execute(
                        """
                        SELECT count(DISTINCT ia.rule_id)
                        FROM incident_alerts ia
                        JOIN incidents i ON i.id = ia.incident_id
                        WHERE i.status IN ('open', 'acknowledged')
                          AND ia.rule_id IS NOT NULL
                        """
                    )
                    firing_rules = int((cur.fetchone() or (0,))[0] or 0)

                    cur.execute(
                        """
                        SELECT count(*)
                        FROM agent_enrollment_tokens
                        WHERE used_at IS NOT NULL AND revoked_at IS NULL
                        """
                    )
                    enrolled_agents = int((cur.fetchone() or (0,))[0] or 0)

                    cur.execute(
                        """
                        SELECT id, kind, name, last_status, last_latency_ms, last_checked_at
                        FROM data_source_connections
                        ORDER BY kind ASC, name ASC
                        """
                    )
                    data_sources = [
                        DataSourceHealthItem(
                            id=str(r[0]),
                            kind=str(r[1]),
                            name=str(r[2]),
                            status=_normalize_status(r[3]),
                            latency_ms=float(r[4]) if r[4] is not None else None,
                            last_checked_at=_format_ts(r[5]),
                        )
                        for r in cur.fetchall()
                    ]

                    cur.execute(
                        """
                        SELECT id, kind, name, enabled, last_status, last_sync_at
                        FROM connector_configs
                        ORDER BY kind ASC, name ASC
                        """
                    )
                    connectors = [
                        ConnectorHealthItem(
                            id=str(r[0]),
                            kind=str(r[1]),
                            name=str(r[2]),
                            enabled=bool(r[3]),
                            status=_normalize_status(r[4]),
                            last_sync_at=_format_ts(r[5]),
                        )
                        for r in cur.fetchall()
                    ]

                    cur.execute(
                        """
                        SELECT provider, endpoint_url, model_name,
                               pii_masking_enabled, rag_enabled
                        FROM ai_engine_configs
                        LIMIT 1
                        """
                    )
                    ai_row = cur.fetchone()
                    if ai_row is None:
                        ai_engine = AiEngineHealth(
                            provider="template",
                            model_name="",
                            pii_masking_enabled=True,
                            rag_enabled=True,
                            status="unconfigured",
                        )
                    else:
                        provider = str(ai_row[0])
                        endpoint_url = str(ai_row[1] or "")
                        ai_status: SubsystemStatus = (
                            "healthy"
                            if (provider == "template" or endpoint_url != "")
                            else "unconfigured"
                        )
                        ai_engine = AiEngineHealth(
                            provider=provider,
                            model_name=str(ai_row[2] or ""),
                            pii_masking_enabled=bool(ai_row[3]),
                            rag_enabled=bool(ai_row[4]),
                            status=ai_status,
                        )

        return {
            "pg_active_hosts": pg_active_hosts,
            "agent_hosts": agent_hosts,
            "agentless_hosts": agentless_hosts,
            "open_incidents": open_incidents,
            "alerts_total": alerts_total,
            "firing_rules": firing_rules,
            "enrolled_agents": enrolled_agents,
            "data_sources": data_sources,
            "connectors": connectors,
            "ai_engine": ai_engine,
        }

    def _query_clickhouse_sync(self, tenant_id: UUID) -> tuple[float, int, int, int, int]:
        client = clickhouse_connect.get_client(
            host=self._settings.ch_host,
            port=self._settings.ch_port,
            username=self._settings.ch_user,
            password=self._settings.ch_password,
            database=self._settings.ch_db,
            connect_timeout=2,
            send_receive_timeout=2,
        )
        try:
            params = {"tenant_id": str(tenant_id)}
            mps_rows = client.query(_CH_METRICS_PER_SEC_SQL, parameters=params).result_rows
            hosts_rows = client.query(_CH_ACTIVE_HOSTS_SQL, parameters=params).result_rows
            mps = float(mps_rows[0][0]) if mps_rows and mps_rows[0][0] is not None else 0.0
            if hosts_rows and hosts_rows[0]:
                ch_hosts = int(hosts_rows[0][0] or 0)
                online_hosts = int(hosts_rows[0][1] or 0)
                stale_hosts = int(hosts_rows[0][2] or 0)
                offline_hosts = int(hosts_rows[0][3] or 0)
            else:
                ch_hosts = online_hosts = stale_hosts = offline_hosts = 0
            return round(mps, 2), ch_hosts, online_hosts, stale_hosts, offline_hosts
        finally:
            client.close()

    async def get_overview(self, tenant_id: UUID) -> OverviewResponse:
        pg = await asyncio.to_thread(self._query_postgres_sync, tenant_id)

        ch_degraded = False
        metrics_per_sec = 0.0
        ch_active_hosts = 0
        online_hosts = 0
        stale_hosts = 0
        offline_hosts = 0
        try:
            (
                metrics_per_sec,
                ch_active_hosts,
                online_hosts,
                stale_hosts,
                offline_hosts,
            ) = await asyncio.to_thread(self._query_clickhouse_sync, tenant_id)
        except Exception as exc:
            logger.warning("overview clickhouse query failed tenant_id=%s: %s", tenant_id, exc)
            ch_degraded = True
            metrics_per_sec = 0.0
            ch_active_hosts = 0
            online_hosts = 0
            stale_hosts = 0
            offline_hosts = 0

        data_sources: list[DataSourceHealthItem] = list(pg["data_sources"])
        if ch_degraded:
            has_ch = False
            updated_sources: list[DataSourceHealthItem] = []
            for item in data_sources:
                if item.kind == "clickhouse":
                    has_ch = True
                    updated_sources.append(item.model_copy(update={"status": "degraded"}))
                else:
                    updated_sources.append(item)
            if not has_ch:
                updated_sources.append(
                    DataSourceHealthItem(
                        id="clickhouse-default",
                        kind="clickhouse",
                        name="default",
                        status="degraded",
                    )
                )
            data_sources = updated_sources

        pg_active = int(pg["pg_active_hosts"])
        active_hosts = max(pg_active, ch_active_hosts)
        agent_hosts = int(pg["agent_hosts"])
        agentless_hosts = max(0, active_hosts - agent_hosts)
        open_incidents = int(pg["open_incidents"])
        alerts_total = int(pg["alerts_total"])
        noise_reduction = (
            round(max(0.0, 1.0 - (open_incidents / alerts_total)), 4)
            if alerts_total > 0
            else 0.0
        )

        return OverviewResponse(
            tenant_id=str(tenant_id),
            active_hosts=active_hosts,
            online_hosts=online_hosts,
            stale_hosts=stale_hosts,
            offline_hosts=offline_hosts,
            agent_hosts=agent_hosts,
            agentless_hosts=agentless_hosts,
            metrics_per_sec=metrics_per_sec,
            open_incidents=open_incidents,
            alerts_total=alerts_total,
            firing_rules=int(pg.get("firing_rules", 0)),
            noise_reduction_ratio=noise_reduction,
            data_sources=data_sources,
            connectors=pg["connectors"],
            ai_engine=pg["ai_engine"],
            agent_footprint=AgentFootprintSummary(
                max_binary_mb=7.0,
                max_rss_mb=10.0,
                enrolled_agents=int(pg["enrolled_agents"]),
            ),
        )


def get_overview_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> OverviewStore:
    return PostgresClickHouseOverviewStore(settings)


class WorkspaceComponentStatus(BaseModel):
    id: str
    name: str
    status: WorkspaceComponentHealth
    detail: str


class QueueSpoolStatus(BaseModel):
    queue_lag_seconds: float = 0.0
    spool_bytes: int = 0
    dropped_records: int = 0


class WorkspaceStatusResponse(BaseModel):
    overall_status: WorkspaceComponentHealth
    checked_at: str
    version: str
    components: list[WorkspaceComponentStatus] = Field(default_factory=list)
    queue_spool: QueueSpoolStatus = Field(default_factory=QueueSpoolStatus)
    profile: str = "standard"
    capabilities: dict[str, bool] = Field(default_factory=dict)
    topology_limits: dict[str, int] = Field(default_factory=dict)


@router.get("/overview", response_model=OverviewResponse)
async def get_executive_overview(
    auth: AuthContext = Depends(require_role("viewer", "operator", "admin", "auditor")),  # noqa: B008
    store: OverviewStore = Depends(get_overview_store),  # noqa: B008
) -> OverviewResponse:
    return await store.get_overview(auth.tenant_id)


@router.get("/workspace-status", response_model=WorkspaceStatusResponse)
async def get_workspace_status(
    auth: AuthContext = Depends(require_role("viewer", "operator", "auditor", "admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    admin_store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> WorkspaceStatusResponse:
    raw = await probe_system_health(auth.tenant_id, settings, admin_store)
    return WorkspaceStatusResponse(
        **sanitize_workspace_status(raw, profile=settings.deployment_profile)
    )
