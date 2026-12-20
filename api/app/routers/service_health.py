"""Phase 35 (U14: Service Health, SLOs and Capacity) FastAPI router.

[HUMAN REVIEW] Security-sensitive multi-tenant router:
- Enforces RBAC permissions (services:*, slos:*, changes:*, metrics:read) on every route
  (__authz__ = True) and relies on Postgres FORCE ROW LEVEL SECURITY (app.tenant_id).
- Parameterizes all ClickHouse queries with mandatory WHERE tenant_id = %(tenant_id)s
  and allowlisted metric names; degrades safely to no_data/insufficient_data on failure.
- Emits immutable PostgresAuditLogger entries for every service, SLO, and change mutation.
- Reuses api/app/pdf_writer.py for 100% offline PDF-1.4 and formula-safe CSV export.
"""

from __future__ import annotations

import asyncio
import json
import re
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal, Protocol, TypeVar
from uuid import UUID

import clickhouse_connect
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.pdf_writer import (
    MAX_REPORT_BYTES,
    PdfTableSection,
    build_csv_bytes,
    build_offline_pdf,
)
from app.rbac import require_permission
from app.service_health_math import (
    BudgetStatus,
    CapacityForecast,
    ChangeCorrelation,
    ForecastStatus,
    SliComparator,
    SliIndicator,
    compute_capacity_forecast,
    compute_error_budget,
    compute_sli,
    correlate_incidents_with_changes,
)

router = APIRouter(tags=["service-health"])

_T = TypeVar("_T")

MAX_SERVICES_LIMIT = 200
MAX_SLOS_PER_SERVICE = 25
MAX_SLOS_TENANT_LIMIT = 500
MAX_CHANGES_LIMIT = 200
MAX_CAPACITY_SERIES = 100
MAX_HORIZON_DAYS = 90

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_METRIC_NAME_RE = re.compile(r"^[A-Za-z0-9_.:/-]{0,128}$")
_SLUG_STRIP_RE = re.compile(r"[^a-z0-9-]+")

ServiceTier = Literal["critical", "standard", "internal"]
ServiceHealthStatus = Literal["healthy", "degraded", "critical", "no_data"]
ChangeEventType = Literal["deploy", "config", "schema", "rollback", "maintenance", "other"]
CapacityMetricKind = Literal["disk", "cpu", "memory"]
ExportFormat = Literal["pdf", "csv"]

_CAPACITY_METRIC_MAP: dict[CapacityMetricKind, str] = {
    "disk": "system.filesystem.utilization",
    "cpu": "system.cpu.utilization",
    "memory": "system.memory.utilization",
}

_SEVERITY_KEYS: tuple[str, ...] = ("critical", "high", "warning", "medium", "low", "info")


def _now_utc() -> datetime:
    return datetime.now(UTC)


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=UTC)
        return dt.isoformat()
    return str(val)


def _slugify(raw: str) -> str:
    cleaned = _SLUG_STRIP_RE.sub("-", raw.strip().lower()).strip("-")
    if not cleaned:
        cleaned = "service"
    return cleaned[:64].rstrip("-") or "service"


def _dedupe_str_list(values: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in values:
        val = str(item).strip()
        if val and val not in seen:
            seen.add(val)
            out.append(val)
    return out


def _parse_json_list(val: Any) -> list[str]:
    if isinstance(val, list):
        return [str(v) for v in val if v is not None and str(v).strip()]
    if isinstance(val, str) and val.strip():
        try:
            parsed = json.loads(val)
            if isinstance(parsed, list):
                return [str(v) for v in parsed if v is not None and str(v).strip()]
        except json.JSONDecodeError:
            return []
    return []


def _parse_json_dict(val: Any) -> dict[str, Any]:
    if isinstance(val, dict):
        return dict(val)
    if isinstance(val, str) and val.strip():
        try:
            parsed = json.loads(val)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return {}
    return {}


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------


class ServiceCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    slug: str | None = Field(default=None, max_length=64)
    description: str = Field(default="", max_length=500)
    owner: str = Field(default="", max_length=120)
    tier: ServiceTier = "standard"
    entity_ids: list[str] = Field(default_factory=list, max_length=100)
    host_ids: list[str] = Field(default_factory=list, max_length=200)

    @field_validator("slug")
    @classmethod
    def _validate_slug(cls, val: str | None) -> str | None:
        if val is None:
            return None
        cleaned = val.strip().lower()
        if not _SLUG_RE.match(cleaned):
            raise ValueError("slug must match ^[a-z0-9][a-z0-9-]{0,63}$")
        return cleaned

    @field_validator("entity_ids", "host_ids")
    @classmethod
    def _clean_ids(cls, val: list[str]) -> list[str]:
        return _dedupe_str_list(val)


class ServiceUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    owner: str | None = Field(default=None, max_length=120)
    tier: ServiceTier | None = None
    entity_ids: list[str] | None = Field(default=None, max_length=100)
    host_ids: list[str] | None = Field(default=None, max_length=200)

    @field_validator("entity_ids", "host_ids")
    @classmethod
    def _clean_optional_ids(cls, val: list[str] | None) -> list[str] | None:
        if val is None:
            return None
        return _dedupe_str_list(val)


class ServiceDefinitionItem(BaseModel):
    id: str
    tenant_id: str
    name: str
    slug: str
    description: str = ""
    owner: str = ""
    tier: ServiceTier = "standard"
    entity_ids: list[str] = Field(default_factory=list)
    host_ids: list[str] = Field(default_factory=list)
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ServiceSummaryItem(ServiceDefinitionItem):
    health_status: ServiceHealthStatus = "no_data"
    open_problems: int = 0
    critical_problems: int = 0
    slo_count: int = 0
    slos_healthy: int = 0
    slos_warning: int = 0
    slos_breached: int = 0
    slos_no_data: int = 0
    slo_compliance_pct: float | None = None


class SloCreateRequest(BaseModel):
    service_id: UUID
    name: str = Field(min_length=1, max_length=120)
    indicator: SliIndicator
    target_pct: float = Field(gt=0.0, le=100.0)
    window_days: Literal[1, 7, 30] = 30
    metric_name: str = Field(default="", max_length=128)
    threshold_value: float | None = None
    comparator: SliComparator = "<="
    enabled: bool = True

    @field_validator("metric_name")
    @classmethod
    def _validate_metric_name(cls, val: str) -> str:
        cleaned = val.strip()
        if cleaned and not _METRIC_NAME_RE.match(cleaned):
            raise ValueError("metric_name contains unsupported characters")
        return cleaned


class SloUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    indicator: SliIndicator | None = None
    target_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    window_days: Literal[1, 7, 30] | None = None
    metric_name: str | None = Field(default=None, max_length=128)
    threshold_value: float | None = None
    comparator: SliComparator | None = None
    enabled: bool | None = None

    @field_validator("metric_name")
    @classmethod
    def _validate_metric_name(cls, val: str | None) -> str | None:
        if val is None:
            return None
        cleaned = val.strip()
        if cleaned and not _METRIC_NAME_RE.match(cleaned):
            raise ValueError("metric_name contains unsupported characters")
        return cleaned


class ServiceSloItem(BaseModel):
    id: str
    tenant_id: str
    service_id: str
    service_name: str = ""
    name: str
    indicator: SliIndicator
    target_pct: float
    window_days: Literal[1, 7, 30]
    metric_name: str = ""
    threshold_value: float | None = None
    comparator: SliComparator = "<="
    enabled: bool = True
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class SloEvaluationItem(BaseModel):
    slo: ServiceSloItem
    observed_pct: float | None = None
    good_buckets: int = 0
    total_buckets: int = 0
    budget_total_pct: float
    budget_consumed_pct: float | None = None
    error_budget_remaining_pct: float | None = None
    burn_rate: float | None = None
    status: BudgetStatus = "no_data"
    evaluated_at: str


class ChangeEventCreateRequest(BaseModel):
    service_id: UUID | None = None
    host_id: str = Field(default="", max_length=128)
    event_type: ChangeEventType = "deploy"
    title: str = Field(min_length=1, max_length=200)
    version: str = Field(default="", max_length=64)
    source: str = Field(default="manual", max_length=64)
    actor: str = Field(default="", max_length=120)
    environment: str = Field(default="", max_length=64)
    occurred_at: datetime | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ChangeEventItem(BaseModel):
    id: str
    tenant_id: str
    service_id: str | None = None
    service_name: str = ""
    host_id: str = ""
    event_type: ChangeEventType = "deploy"
    title: str
    version: str = ""
    source: str = "manual"
    actor: str = ""
    environment: str = ""
    occurred_at: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_by: str | None = None
    created_at: str | None = None


class IncidentSummaryRow(BaseModel):
    id: str
    title: str
    status: str
    severity: str
    root_cause_entity_id: str | None = None
    host_id: str = ""
    entity_ids: list[str] = Field(default_factory=list)
    host_ids: list[str] = Field(default_factory=list)
    created_at: str
    resolved_at: str | None = None


class CapacityForecastItem(BaseModel):
    host_id: str
    metric: CapacityMetricKind
    metric_name: str
    status: ForecastStatus
    current_pct: float | None = None
    slope_per_day: float | None = None
    r_squared: float | None = None
    days_to_full: float | None = None
    days_to_full_low: float | None = None
    days_to_full_high: float | None = None
    sample_count: int = 0
    span_days: float = 0.0
    summary_text: str
    projection: list[dict[str, Any]] = Field(default_factory=list)


class CorrelatedIncidentItem(BaseModel):
    incident_id: str
    title: str
    status: str
    severity: str
    host_id: str = ""
    created_at: str
    annotations: list[str] = Field(default_factory=list)
    correlations: list[dict[str, Any]] = Field(default_factory=list)


class ExecutiveRiskItem(BaseModel):
    kind: Literal["slo", "capacity"]
    title: str
    severity: Literal["critical", "warning"]
    detail: str


class ExecutiveTrendPoint(BaseModel):
    date: str
    incidents_opened: int
    changes_recorded: int


class ExecutiveSummaryResponse(BaseModel):
    workspace_name: str
    generated_at: str
    services_total: int
    services_healthy: int
    services_degraded: int
    services_critical: int
    services_no_data: int
    slos_total: int
    slos_evaluated: int
    slos_healthy: int
    slos_warning: int
    slos_breached: int
    availability_avg_pct: float | None = None
    target_avg_pct: float | None = None
    open_problems_total: int
    problems_by_severity: dict[str, int]
    top_risks: list[ExecutiveRiskItem] = Field(default_factory=list)
    trend: list[ExecutiveTrendPoint] = Field(default_factory=list)
    services: list[ServiceSummaryItem] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Store Protocol & Postgres/ClickHouse Implementation
# ---------------------------------------------------------------------------


class ServiceHealthStore(Protocol):
    async def list_services(
        self, tenant_id: UUID, *, limit: int = MAX_SERVICES_LIMIT
    ) -> list[ServiceDefinitionItem]: ...

    async def get_service(
        self, tenant_id: UUID, service_id: UUID
    ) -> ServiceDefinitionItem | None: ...

    async def create_service(
        self, tenant_id: UUID, actor_id: UUID | None, payload: ServiceCreateRequest
    ) -> ServiceDefinitionItem: ...

    async def update_service(
        self, tenant_id: UUID, service_id: UUID, payload: ServiceUpdateRequest
    ) -> ServiceDefinitionItem | None: ...

    async def delete_service(self, tenant_id: UUID, service_id: UUID) -> bool: ...

    async def list_slos(
        self,
        tenant_id: UUID,
        *,
        service_id: UUID | None = None,
        limit: int = MAX_SLOS_TENANT_LIMIT,
    ) -> list[ServiceSloItem]: ...

    async def get_slo(self, tenant_id: UUID, slo_id: UUID) -> ServiceSloItem | None: ...

    async def count_service_slos(self, tenant_id: UUID, service_id: UUID) -> int: ...

    async def create_slo(
        self, tenant_id: UUID, actor_id: UUID | None, payload: SloCreateRequest
    ) -> ServiceSloItem: ...

    async def update_slo(
        self, tenant_id: UUID, slo_id: UUID, payload: SloUpdateRequest
    ) -> ServiceSloItem | None: ...

    async def delete_slo(self, tenant_id: UUID, slo_id: UUID) -> bool: ...

    async def list_changes(
        self,
        tenant_id: UUID,
        *,
        service_id: UUID | None = None,
        host_id: str | None = None,
        limit: int = MAX_CHANGES_LIMIT,
    ) -> list[ChangeEventItem]: ...

    async def get_change(self, tenant_id: UUID, change_id: UUID) -> ChangeEventItem | None: ...

    async def create_change(
        self, tenant_id: UUID, actor_id: UUID | None, payload: ChangeEventCreateRequest
    ) -> ChangeEventItem: ...

    async def delete_change(self, tenant_id: UUID, change_id: UUID) -> bool: ...

    async def list_incidents(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[IncidentSummaryRow]: ...

    async def query_slo_buckets(
        self,
        tenant_id: UUID,
        *,
        metric_name: str,
        host_ids: list[str],
        window_days: int,
        indicator: SliIndicator,
    ) -> tuple[list[float], int | None]: ...

    async def query_capacity_series(
        self,
        tenant_id: UUID,
        *,
        metric_name: str,
        window_days: int,
        limit: int = MAX_CAPACITY_SERIES,
    ) -> dict[str, list[tuple[datetime, float]]]: ...

    async def get_workspace_name(self, tenant_id: UUID) -> str: ...


def _row_to_service(row: tuple[Any, ...]) -> ServiceDefinitionItem:
    return ServiceDefinitionItem(
        id=str(row[0]),
        tenant_id=str(row[1]),
        name=str(row[2]),
        slug=str(row[3]),
        description=str(row[4] or ""),
        owner=str(row[5] or ""),
        tier=str(row[6] or "standard"),  # type: ignore[arg-type]
        entity_ids=_parse_json_list(row[7]),
        host_ids=_parse_json_list(row[8]),
        created_by=str(row[9]) if row[9] is not None else None,
        created_at=_iso(row[10]),
        updated_at=_iso(row[11]),
    )


def _row_to_slo(row: tuple[Any, ...]) -> ServiceSloItem:
    return ServiceSloItem(
        id=str(row[0]),
        tenant_id=str(row[1]),
        service_id=str(row[2]),
        service_name=str(row[3] or ""),
        name=str(row[4]),
        indicator=str(row[5]),  # type: ignore[arg-type]
        target_pct=float(row[6]),
        window_days=int(row[7]),  # type: ignore[arg-type]
        metric_name=str(row[8] or ""),
        threshold_value=float(row[9]) if row[9] is not None else None,
        comparator=str(row[10] or "<="),  # type: ignore[arg-type]
        enabled=bool(row[11]),
        created_by=str(row[12]) if row[12] is not None else None,
        created_at=_iso(row[13]),
        updated_at=_iso(row[14]),
    )


def _row_to_change(row: tuple[Any, ...]) -> ChangeEventItem:
    return ChangeEventItem(
        id=str(row[0]),
        tenant_id=str(row[1]),
        service_id=str(row[2]) if row[2] is not None else None,
        service_name=str(row[3] or ""),
        host_id=str(row[4] or ""),
        event_type=str(row[5] or "deploy"),  # type: ignore[arg-type]
        title=str(row[6]),
        version=str(row[7] or ""),
        source=str(row[8] or "manual"),
        actor=str(row[9] or ""),
        environment=str(row[10] or ""),
        occurred_at=_iso(row[11]) or "",
        metadata=_parse_json_dict(row[12]),
        created_by=str(row[13]) if row[13] is not None else None,
        created_at=_iso(row[14]),
    )


class PostgresServiceHealthStore:
    """Postgres + ClickHouse store for U14 Service Health, SLOs, Capacity, and Changes."""

    def __init__(self, settings: Settings) -> None:
        self._dsn = settings.pg_app_dsn
        self._settings = settings
        self._ch_lock = threading.Lock()
        self._ch_client: Any = None

    async def _run_sync(self, fn: Callable[[], _T]) -> _T:
        return await asyncio.to_thread(fn)

    def _get_ch_client(self) -> Any:
        if self._ch_client is None:
            with self._ch_lock:
                if self._ch_client is None:
                    self._ch_client = clickhouse_connect.get_client(
                        host=self._settings.ch_host,
                        port=self._settings.ch_port,
                        username=self._settings.ch_user,
                        password=self._settings.ch_password,
                        database=self._settings.ch_db,
                        autogenerate_session_id=False,
                        settings={
                            "max_memory_usage": 256 * 1024 * 1024,
                            "max_execution_time": 15,
                            "max_threads": 4,
                            "max_result_rows": 250_000,
                            "result_overflow_mode": "throw",
                        },
                    )
        return self._ch_client

    async def list_services(
        self, tenant_id: UUID, *, limit: int = MAX_SERVICES_LIMIT
    ) -> list[ServiceDefinitionItem]:
        capped = max(1, min(limit, MAX_SERVICES_LIMIT))

        def _op() -> list[ServiceDefinitionItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, slug, description, owner, tier,
                                   entity_ids, host_ids, created_by, created_at, updated_at
                            FROM service_definitions
                            ORDER BY updated_at DESC, name ASC
                            LIMIT %s
                            """,
                            (capped,),
                        )
                        return [_row_to_service(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_service(
        self, tenant_id: UUID, service_id: UUID
    ) -> ServiceDefinitionItem | None:
        def _op() -> ServiceDefinitionItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, slug, description, owner, tier,
                                   entity_ids, host_ids, created_by, created_at, updated_at
                            FROM service_definitions
                            WHERE id = %s
                            """,
                            (str(service_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_service(row) if row else None

        return await self._run_sync(_op)

    async def create_service(
        self, tenant_id: UUID, actor_id: UUID | None, payload: ServiceCreateRequest
    ) -> ServiceDefinitionItem:
        slug = payload.slug or _slugify(payload.name)

        def _op() -> ServiceDefinitionItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO service_definitions (
                                tenant_id, name, slug, description, owner, tier,
                                entity_ids, host_ids, created_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s)
                            RETURNING id, tenant_id, name, slug, description, owner, tier,
                                      entity_ids, host_ids, created_by, created_at, updated_at
                            """,
                            (
                                str(tenant_id),
                                payload.name.strip(),
                                slug,
                                payload.description.strip(),
                                payload.owner.strip(),
                                payload.tier,
                                json.dumps(payload.entity_ids),
                                json.dumps(payload.host_ids),
                                str(actor_id) if actor_id else None,
                            ),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        return _row_to_service(row)

        try:
            return await self._run_sync(_op)
        except UniqueViolation as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Service with slug '{slug}' already exists",
            ) from exc

    async def update_service(
        self, tenant_id: UUID, service_id: UUID, payload: ServiceUpdateRequest
    ) -> ServiceDefinitionItem | None:
        def _op() -> ServiceDefinitionItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        sets: list[str] = ["updated_at = now()"]
                        params: list[Any] = []
                        if payload.name is not None:
                            sets.append("name = %s")
                            params.append(payload.name.strip())
                        if payload.description is not None:
                            sets.append("description = %s")
                            params.append(payload.description.strip())
                        if payload.owner is not None:
                            sets.append("owner = %s")
                            params.append(payload.owner.strip())
                        if payload.tier is not None:
                            sets.append("tier = %s")
                            params.append(payload.tier)
                        if payload.entity_ids is not None:
                            sets.append("entity_ids = %s::jsonb")
                            params.append(json.dumps(payload.entity_ids))
                        if payload.host_ids is not None:
                            sets.append("host_ids = %s::jsonb")
                            params.append(json.dumps(payload.host_ids))
                        params.append(str(service_id))
                        sql = (
                            f"UPDATE service_definitions SET {', '.join(sets)} "
                            "WHERE id = %s "
                            "RETURNING id, tenant_id, name, slug, description, owner, tier, "
                            "entity_ids, host_ids, created_by, created_at, updated_at"
                        )
                        cur.execute(sql, params)
                        row = cur.fetchone()
                        return _row_to_service(row) if row else None

        return await self._run_sync(_op)

    async def delete_service(self, tenant_id: UUID, service_id: UUID) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "DELETE FROM service_definitions WHERE id = %s RETURNING id",
                            (str(service_id),),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def list_slos(
        self,
        tenant_id: UUID,
        *,
        service_id: UUID | None = None,
        limit: int = MAX_SLOS_TENANT_LIMIT,
    ) -> list[ServiceSloItem]:
        capped = max(1, min(limit, MAX_SLOS_TENANT_LIMIT))

        def _op() -> list[ServiceSloItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        if service_id is not None:
                            cur.execute(
                                """
                                SELECT s.id, s.tenant_id, s.service_id,
                                       COALESCE(sd.name, ''), s.name, s.indicator,
                                       s.target_pct, s.window_days, s.metric_name,
                                       s.threshold_value, s.comparator, s.enabled,
                                       s.created_by, s.created_at, s.updated_at
                                FROM service_slos s
                                LEFT JOIN service_definitions sd ON sd.id = s.service_id
                                WHERE s.service_id = %s
                                ORDER BY s.updated_at DESC
                                LIMIT %s
                                """,
                                (str(service_id), capped),
                            )
                        else:
                            cur.execute(
                                """
                                SELECT s.id, s.tenant_id, s.service_id,
                                       COALESCE(sd.name, ''), s.name, s.indicator,
                                       s.target_pct, s.window_days, s.metric_name,
                                       s.threshold_value, s.comparator, s.enabled,
                                       s.created_by, s.created_at, s.updated_at
                                FROM service_slos s
                                LEFT JOIN service_definitions sd ON sd.id = s.service_id
                                ORDER BY s.updated_at DESC
                                LIMIT %s
                                """,
                                (capped,),
                            )
                        return [_row_to_slo(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_slo(self, tenant_id: UUID, slo_id: UUID) -> ServiceSloItem | None:
        def _op() -> ServiceSloItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT s.id, s.tenant_id, s.service_id,
                                   COALESCE(sd.name, ''), s.name, s.indicator,
                                   s.target_pct, s.window_days, s.metric_name,
                                   s.threshold_value, s.comparator, s.enabled,
                                   s.created_by, s.created_at, s.updated_at
                            FROM service_slos s
                            LEFT JOIN service_definitions sd ON sd.id = s.service_id
                            WHERE s.id = %s
                            """,
                            (str(slo_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_slo(row) if row else None

        return await self._run_sync(_op)

    async def count_service_slos(self, tenant_id: UUID, service_id: UUID) -> int:
        def _op() -> int:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "SELECT count(*) FROM service_slos WHERE service_id = %s",
                            (str(service_id),),
                        )
                        row = cur.fetchone()
                        return int(row[0]) if row else 0

        return await self._run_sync(_op)

    async def create_slo(
        self, tenant_id: UUID, actor_id: UUID | None, payload: SloCreateRequest
    ) -> ServiceSloItem:
        def _op() -> ServiceSloItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO service_slos (
                                tenant_id, service_id, name, indicator, target_pct,
                                window_days, metric_name, threshold_value, comparator,
                                enabled, created_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            RETURNING id
                            """,
                            (
                                str(tenant_id),
                                str(payload.service_id),
                                payload.name.strip(),
                                payload.indicator,
                                float(payload.target_pct),
                                int(payload.window_days),
                                payload.metric_name.strip(),
                                payload.threshold_value,
                                payload.comparator,
                                payload.enabled,
                                str(actor_id) if actor_id else None,
                            ),
                        )
                        inserted = cur.fetchone()
                        assert inserted is not None
                        cur.execute(
                            """
                            SELECT s.id, s.tenant_id, s.service_id,
                                   COALESCE(sd.name, ''), s.name, s.indicator,
                                   s.target_pct, s.window_days, s.metric_name,
                                   s.threshold_value, s.comparator, s.enabled,
                                   s.created_by, s.created_at, s.updated_at
                            FROM service_slos s
                            LEFT JOIN service_definitions sd ON sd.id = s.service_id
                            WHERE s.id = %s
                            """,
                            (str(inserted[0]),),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        return _row_to_slo(row)

        return await self._run_sync(_op)

    async def update_slo(
        self, tenant_id: UUID, slo_id: UUID, payload: SloUpdateRequest
    ) -> ServiceSloItem | None:
        def _op() -> ServiceSloItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        sets: list[str] = ["updated_at = now()"]
                        params: list[Any] = []
                        if payload.name is not None:
                            sets.append("name = %s")
                            params.append(payload.name.strip())
                        if payload.indicator is not None:
                            sets.append("indicator = %s")
                            params.append(payload.indicator)
                        if payload.target_pct is not None:
                            sets.append("target_pct = %s")
                            params.append(float(payload.target_pct))
                        if payload.window_days is not None:
                            sets.append("window_days = %s")
                            params.append(int(payload.window_days))
                        if payload.metric_name is not None:
                            sets.append("metric_name = %s")
                            params.append(payload.metric_name.strip())
                        if "threshold_value" in payload.model_fields_set:
                            sets.append("threshold_value = %s")
                            params.append(payload.threshold_value)
                        if payload.comparator is not None:
                            sets.append("comparator = %s")
                            params.append(payload.comparator)
                        if payload.enabled is not None:
                            sets.append("enabled = %s")
                            params.append(payload.enabled)
                        params.append(str(slo_id))
                        sql = (
                            f"UPDATE service_slos SET {', '.join(sets)} "
                            "WHERE id = %s RETURNING id"
                        )
                        cur.execute(sql, params)
                        updated = cur.fetchone()
                        if updated is None:
                            return None
                        cur.execute(
                            """
                            SELECT s.id, s.tenant_id, s.service_id,
                                   COALESCE(sd.name, ''), s.name, s.indicator,
                                   s.target_pct, s.window_days, s.metric_name,
                                   s.threshold_value, s.comparator, s.enabled,
                                   s.created_by, s.created_at, s.updated_at
                            FROM service_slos s
                            LEFT JOIN service_definitions sd ON sd.id = s.service_id
                            WHERE s.id = %s
                            """,
                            (str(slo_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_slo(row) if row else None

        return await self._run_sync(_op)

    async def delete_slo(self, tenant_id: UUID, slo_id: UUID) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "DELETE FROM service_slos WHERE id = %s RETURNING id",
                            (str(slo_id),),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def list_changes(
        self,
        tenant_id: UUID,
        *,
        service_id: UUID | None = None,
        host_id: str | None = None,
        limit: int = MAX_CHANGES_LIMIT,
    ) -> list[ChangeEventItem]:
        capped = max(1, min(limit, MAX_CHANGES_LIMIT))

        def _op() -> list[ChangeEventItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        clauses: list[str] = []
                        params: list[Any] = []
                        if service_id is not None:
                            clauses.append("c.service_id = %s")
                            params.append(str(service_id))
                        if host_id:
                            clauses.append("c.host_id = %s")
                            params.append(host_id.strip())
                        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
                        params.append(capped)
                        sql = (
                            "SELECT c.id, c.tenant_id, c.service_id, "
                            "COALESCE(sd.name, ''), c.host_id, c.event_type, "
                            "c.title, c.version, c.source, c.actor, c.environment, "
                            "c.occurred_at, c.metadata, c.created_by, c.created_at "
                            "FROM change_events c "
                            "LEFT JOIN service_definitions sd ON sd.id = c.service_id "
                            f"{where_sql} "
                            "ORDER BY c.occurred_at DESC, c.created_at DESC "
                            "LIMIT %s"
                        )
                        cur.execute(sql, params)
                        return [_row_to_change(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_change(self, tenant_id: UUID, change_id: UUID) -> ChangeEventItem | None:
        def _op() -> ChangeEventItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT c.id, c.tenant_id, c.service_id,
                                   COALESCE(sd.name, ''), c.host_id, c.event_type,
                                   c.title, c.version, c.source, c.actor, c.environment,
                                   c.occurred_at, c.metadata, c.created_by, c.created_at
                            FROM change_events c
                            LEFT JOIN service_definitions sd ON sd.id = c.service_id
                            WHERE c.id = %s
                            """,
                            (str(change_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_change(row) if row else None

        return await self._run_sync(_op)

    async def create_change(
        self, tenant_id: UUID, actor_id: UUID | None, payload: ChangeEventCreateRequest
    ) -> ChangeEventItem:
        occurred_at = payload.occurred_at or _now_utc()
        if occurred_at.tzinfo is None:
            occurred_at = occurred_at.replace(tzinfo=UTC)

        def _op() -> ChangeEventItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO change_events (
                                tenant_id, service_id, host_id, event_type, title,
                                version, source, actor, environment, occurred_at,
                                metadata, created_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s)
                            RETURNING id
                            """,
                            (
                                str(tenant_id),
                                str(payload.service_id) if payload.service_id else None,
                                payload.host_id.strip(),
                                payload.event_type,
                                payload.title.strip(),
                                payload.version.strip(),
                                payload.source.strip() or "manual",
                                payload.actor.strip(),
                                payload.environment.strip(),
                                occurred_at,
                                json.dumps(payload.metadata),
                                str(actor_id) if actor_id else None,
                            ),
                        )
                        inserted = cur.fetchone()
                        assert inserted is not None
                        cur.execute(
                            """
                            SELECT c.id, c.tenant_id, c.service_id,
                                   COALESCE(sd.name, ''), c.host_id, c.event_type,
                                   c.title, c.version, c.source, c.actor, c.environment,
                                   c.occurred_at, c.metadata, c.created_by, c.created_at
                            FROM change_events c
                            LEFT JOIN service_definitions sd ON sd.id = c.service_id
                            WHERE c.id = %s
                            """,
                            (str(inserted[0]),),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        return _row_to_change(row)

        return await self._run_sync(_op)

    async def delete_change(self, tenant_id: UUID, change_id: UUID) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "DELETE FROM change_events WHERE id = %s RETURNING id",
                            (str(change_id),),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def list_incidents(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[IncidentSummaryRow]:
        capped = max(1, min(limit, 200))

        def _op() -> list[IncidentSummaryRow]:
            rows_out: list[IncidentSummaryRow] = []
            try:
                with psycopg.connect(self._dsn) as conn:
                    with conn.transaction():
                        with conn.cursor() as cur:
                            cur.execute(
                                "SELECT set_config('app.tenant_id', %s, true)",
                                (str(tenant_id),),
                            )
                            cur.execute(
                                """
                                SELECT i.id, i.title, i.status, i.severity,
                                       i.root_cause_entity_id, COALESCE(i.host_id, ''),
                                       i.created_at, i.resolved_at
                                FROM incidents i
                                ORDER BY i.created_at DESC
                                LIMIT %s
                                """,
                                (capped,),
                            )
                            inc_rows = cur.fetchall()
                            alert_map: dict[str, tuple[set[str], set[str]]] = {}
                            if inc_rows:
                                inc_ids = [str(r[0]) for r in inc_rows]
                                try:
                                    cur.execute(
                                        """
                                        SELECT incident_id, entity_id, host_id
                                        FROM incident_alerts
                                        WHERE incident_id::text = ANY(%s)
                                        """,
                                        (inc_ids,),
                                    )
                                    for a_inc_id, a_ent_id, a_host_id in cur.fetchall():
                                        key = str(a_inc_id)
                                        ents, hosts = alert_map.setdefault(key, (set(), set()))
                                        if a_ent_id:
                                            ents.add(str(a_ent_id))
                                        if a_host_id:
                                            hosts.add(str(a_host_id))
                                except Exception:
                                    pass
                            for r in inc_rows:
                                inc_id = str(r[0])
                                ents, hosts = alert_map.get(inc_id, (set(), set()))
                                if r[4] is not None:
                                    ents.add(str(r[4]))
                                if r[5]:
                                    hosts.add(str(r[5]))
                                rows_out.append(
                                    IncidentSummaryRow(
                                        id=inc_id,
                                        title=str(r[1] or ""),
                                        status=str(r[2] or "open"),
                                        severity=str(r[3] or "warning"),
                                        root_cause_entity_id=str(r[4]) if r[4] else None,
                                        host_id=str(r[5] or ""),
                                        entity_ids=sorted(ents),
                                        host_ids=sorted(hosts),
                                        created_at=_iso(r[6]) or "",
                                        resolved_at=_iso(r[7]),
                                    )
                                )
            except Exception:
                return []
            return rows_out

        return await self._run_sync(_op)

    async def query_slo_buckets(
        self,
        tenant_id: UUID,
        *,
        metric_name: str,
        host_ids: list[str],
        window_days: int,
        indicator: SliIndicator,
    ) -> tuple[list[float], int | None]:
        def _op() -> tuple[list[float], int | None]:
            try:
                client = self._get_ch_client()
                since = _now_utc() - timedelta(days=window_days)
                table = "metrics_1m" if window_days == 1 else "metrics_5m"
                bucket_seconds = 60 if window_days == 1 else 300
                params: dict[str, Any] = {
                    "tenant_id": str(tenant_id),
                    "since": since,
                    "host_ids": host_ids,
                    "metric_name": metric_name,
                }
                host_filter = "AND m.host_id IN %(host_ids)s" if host_ids else ""

                if indicator == "availability" and not metric_name:
                    sql = f"""
                        SELECT s.window_start, 1.0 AS present
                        FROM {table} AS s
                        INNER JOIN metrics_series AS m FINAL
                            ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
                        WHERE s.tenant_id = %(tenant_id)s
                          AND m.tenant_id = %(tenant_id)s
                          AND s.window_start >= %(since)s
                          {host_filter}
                        GROUP BY s.window_start
                        ORDER BY s.window_start ASC
                        LIMIT 50000
                    """
                    result = client.query(sql, parameters=params)
                    rows = result.result_rows
                    if not rows:
                        return [], None
                    first_ts = rows[0][0]
                    if isinstance(first_ts, datetime):
                        if first_ts.tzinfo is None:
                            first_ts = first_ts.replace(tzinfo=UTC)
                        span_sec = max(bucket_seconds, (_now_utc() - first_ts).total_seconds())
                        expected = max(len(rows), int(span_sec // bucket_seconds))
                    else:
                        expected = len(rows)
                    return [float(r[1]) for r in rows], expected

                if not metric_name:
                    return [], None

                sql = f"""
                    SELECT s.window_start, avgMerge(s.avg_val) AS bucket_val
                    FROM {table} AS s
                    INNER JOIN metrics_series AS m FINAL
                        ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
                    WHERE s.tenant_id = %(tenant_id)s
                      AND m.tenant_id = %(tenant_id)s
                      AND m.metric_name = %(metric_name)s
                      AND s.window_start >= %(since)s
                      {host_filter}
                    GROUP BY s.window_start
                    ORDER BY s.window_start ASC
                    LIMIT 50000
                """
                result = client.query(sql, parameters=params)
                rows = result.result_rows
                if not rows:
                    raw_sql = f"""
                        SELECT toStartOfInterval(s.timestamp, INTERVAL 5 MINUTE) AS b,
                               avg(s.value) AS bucket_val
                        FROM metrics_samples AS s
                        INNER JOIN metrics_series AS m FINAL
                            ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
                        WHERE s.tenant_id = %(tenant_id)s
                          AND m.tenant_id = %(tenant_id)s
                          AND m.metric_name = %(metric_name)s
                          AND s.timestamp >= %(since)s
                          {host_filter}
                        GROUP BY b
                        ORDER BY b ASC
                        LIMIT 50000
                    """
                    rows = client.query(raw_sql, parameters=params).result_rows
                return [float(r[1]) for r in rows if r[1] is not None], None
            except Exception:
                return [], None

        return await self._run_sync(_op)

    async def query_capacity_series(
        self,
        tenant_id: UUID,
        *,
        metric_name: str,
        window_days: int,
        limit: int = MAX_CAPACITY_SERIES,
    ) -> dict[str, list[tuple[datetime, float]]]:
        capped = max(1, min(limit, MAX_CAPACITY_SERIES))

        def _op() -> dict[str, list[tuple[datetime, float]]]:
            try:
                client = self._get_ch_client()
                since = _now_utc() - timedelta(days=window_days)
                params = {
                    "tenant_id": str(tenant_id),
                    "metric_name": metric_name,
                    "since": since,
                }
                for table in ("metrics_1h", "metrics_5m"):
                    sql = f"""
                        SELECT m.host_id, s.window_start, avgMerge(s.avg_val) AS avg_v
                        FROM {table} AS s
                        INNER JOIN metrics_series AS m FINAL
                            ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
                        WHERE s.tenant_id = %(tenant_id)s
                          AND m.tenant_id = %(tenant_id)s
                          AND m.metric_name = %(metric_name)s
                          AND s.window_start >= %(since)s
                        GROUP BY m.host_id, s.window_start
                        ORDER BY m.host_id ASC, s.window_start ASC
                        LIMIT 100000
                    """
                    rows = client.query(sql, parameters=params).result_rows
                    if rows:
                        grouped: dict[str, list[tuple[datetime, float]]] = {}
                        for h_id, ts, val in rows:
                            if val is None or not isinstance(ts, datetime):
                                continue
                            dt = ts if ts.tzinfo is not None else ts.replace(tzinfo=UTC)
                            grouped.setdefault(str(h_id), []).append((dt, float(val)))
                        if any(len(pts) >= 6 for pts in grouped.values()) or table == "metrics_5m":
                            ordered_hosts = sorted(
                                grouped.items(),
                                key=lambda kv: max(v for _, v in kv[1]),
                                reverse=True,
                            )[:capped]
                            return dict(ordered_hosts)
                return {}
            except Exception:
                return {}

        return await self._run_sync(_op)

    async def get_workspace_name(self, tenant_id: UUID) -> str:
        def _op() -> str:
            try:
                with psycopg.connect(self._dsn) as conn:
                    with conn.transaction():
                        with conn.cursor() as cur:
                            cur.execute(
                                "SELECT set_config('app.tenant_id', %s, true)",
                                (str(tenant_id),),
                            )
                            cur.execute("SELECT workspace_name FROM tenant_settings LIMIT 1")
                            row = cur.fetchone()
                            if row and row[0]:
                                return str(row[0])
            except Exception:
                pass
            return "Zenvora"

        return await self._run_sync(_op)


# ---------------------------------------------------------------------------
# FastAPI Dependencies
# ---------------------------------------------------------------------------


def _get_store(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> ServiceHealthStore:
    override = getattr(request.app.state, "service_health_store", None)
    if override is not None:
        return override
    return PostgresServiceHealthStore(settings)


def _get_audit(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> AuditLogger:
    override = getattr(request.app.state, "service_health_audit_logger", None)
    if override is not None:
        return override
    return get_audit_logger(settings)


# ---------------------------------------------------------------------------
# Internal Aggregation Helpers
# ---------------------------------------------------------------------------


async def _evaluate_slo_item(
    store: ServiceHealthStore,
    tenant_id: UUID,
    slo: ServiceSloItem,
    service: ServiceDefinitionItem | None,
) -> SloEvaluationItem:
    host_ids = service.host_ids if service else []
    values, expected_buckets = await store.query_slo_buckets(
        tenant_id,
        metric_name=slo.metric_name,
        host_ids=host_ids,
        window_days=slo.window_days,
        indicator=slo.indicator,
    )
    sli = compute_sli(
        slo.indicator,
        values,
        expected_buckets=expected_buckets,
        threshold_value=slo.threshold_value,
        comparator=slo.comparator,
    )
    budget = compute_error_budget(slo.target_pct, sli.observed_pct)
    return SloEvaluationItem(
        slo=slo,
        observed_pct=sli.observed_pct,
        good_buckets=sli.good_buckets,
        total_buckets=sli.total_buckets,
        budget_total_pct=budget.budget_total_pct,
        budget_consumed_pct=budget.budget_consumed_pct,
        error_budget_remaining_pct=budget.error_budget_remaining_pct,
        burn_rate=budget.burn_rate,
        status=budget.status,
        evaluated_at=_now_utc().isoformat(),
    )


def _incident_matches_service(
    inc: IncidentSummaryRow, service: ServiceDefinitionItem
) -> bool:
    svc_entities = set(service.entity_ids)
    svc_hosts = set(service.host_ids)
    if inc.root_cause_entity_id and inc.root_cause_entity_id in svc_entities:
        return True
    if svc_entities and svc_entities.intersection(inc.entity_ids):
        return True
    if inc.host_id and inc.host_id in svc_hosts:
        return True
    if svc_hosts and svc_hosts.intersection(inc.host_ids):
        return True
    return False


async def _build_service_summaries(
    store: ServiceHealthStore,
    tenant_id: UUID,
) -> tuple[list[ServiceSummaryItem], list[SloEvaluationItem], list[IncidentSummaryRow]]:
    services = await store.list_services(tenant_id, limit=MAX_SERVICES_LIMIT)
    slos = await store.list_slos(tenant_id, limit=MAX_SLOS_TENANT_LIMIT)
    incidents = await store.list_incidents(tenant_id, limit=200)
    open_incidents = [
        inc for inc in incidents if inc.status.lower() not in {"resolved", "closed"}
    ]

    svc_by_id = {s.id: s for s in services}
    evals: list[SloEvaluationItem] = []
    evals_by_svc: dict[str, list[SloEvaluationItem]] = {}
    for slo in slos:
        if not slo.enabled:
            continue
        ev = await _evaluate_slo_item(store, tenant_id, slo, svc_by_id.get(slo.service_id))
        evals.append(ev)
        evals_by_svc.setdefault(slo.service_id, []).append(ev)

    summaries: list[ServiceSummaryItem] = []
    for svc in services:
        matched_open = [inc for inc in open_incidents if _incident_matches_service(inc, svc)]
        crit_count = sum(1 for inc in matched_open if inc.severity.lower() == "critical")
        svc_evals = evals_by_svc.get(svc.id, [])
        healthy = sum(1 for e in svc_evals if e.status == "healthy")
        warning = sum(1 for e in svc_evals if e.status == "warning")
        breached = sum(1 for e in svc_evals if e.status == "breached")
        no_data = sum(1 for e in svc_evals if e.status == "no_data")
        observed_vals = [e.observed_pct for e in svc_evals if e.observed_pct is not None]
        compliance = (
            round(sum(observed_vals) / len(observed_vals), 2) if observed_vals else None
        )

        if breached > 0 or crit_count > 0:
            health: ServiceHealthStatus = "critical"
        elif warning > 0 or len(matched_open) > 0:
            health = "degraded"
        elif healthy > 0:
            health = "healthy"
        else:
            health = "no_data"

        summaries.append(
            ServiceSummaryItem(
                **svc.model_dump(),
                health_status=health,
                open_problems=len(matched_open),
                critical_problems=crit_count,
                slo_count=len(svc_evals),
                slos_healthy=healthy,
                slos_warning=warning,
                slos_breached=breached,
                slos_no_data=no_data,
                slo_compliance_pct=compliance,
            )
        )

    return summaries, evals, incidents


async def _build_capacity_forecasts(
    store: ServiceHealthStore,
    tenant_id: UUID,
    *,
    metric: CapacityMetricKind = "disk",
    window_days: Literal[7, 14, 30] = 14,
    horizon_days: int = 30,
    limit: int = 50,
) -> list[CapacityForecastItem]:
    metric_name = _CAPACITY_METRIC_MAP[metric]
    series_map = await store.query_capacity_series(
        tenant_id,
        metric_name=metric_name,
        window_days=window_days,
        limit=min(limit, MAX_CAPACITY_SERIES),
    )
    items: list[CapacityForecastItem] = []
    label = "Disk" if metric == "disk" else ("CPU" if metric == "cpu" else "Memory")
    for host_id, pts in series_map.items():
        fc: CapacityForecast = compute_capacity_forecast(
            pts,
            horizon_days=horizon_days,
            max_horizon_days=MAX_HORIZON_DAYS,
        )
        if fc.status == "insufficient_data":
            summary_text = f"{label} {host_id}: Not enough data"
        elif fc.status == "stable":
            summary_text = f"{label} {host_id}: Stable"
        elif fc.days_to_full == 0.0:
            summary_text = f"{label} {host_id}: At capacity (0 days)"
        elif fc.days_to_full is not None:
            approx = int(round(fc.days_to_full))
            if (
                fc.days_to_full_low is not None
                and fc.days_to_full_high is not None
                and fc.days_to_full_low != fc.days_to_full_high
            ):
                lo_i = int(round(fc.days_to_full_low))
                hi_i = int(round(fc.days_to_full_high))
                summary_text = (
                    f"{label} {host_id} full in ~{approx} days (range {lo_i}-{hi_i} days)"
                )
            else:
                summary_text = f"{label} {host_id} full in ~{approx} days"
        else:
            summary_text = f"{label} {host_id}: Not enough data"

        items.append(
            CapacityForecastItem(
                host_id=host_id,
                metric=metric,
                metric_name=metric_name,
                status=fc.status,
                current_pct=fc.current_pct,
                slope_per_day=fc.slope_per_day,
                r_squared=fc.r_squared,
                days_to_full=fc.days_to_full,
                days_to_full_low=fc.days_to_full_low,
                days_to_full_high=fc.days_to_full_high,
                sample_count=fc.sample_count,
                span_days=fc.span_days,
                summary_text=summary_text,
                projection=[p.model_dump() for p in fc.projection],
            )
        )
    items.sort(key=lambda it: (it.current_pct is None, -(it.current_pct or 0.0), it.host_id))
    return items[:limit]


async def _build_executive_summary(
    store: ServiceHealthStore,
    tenant_id: UUID,
) -> ExecutiveSummaryResponse:
    workspace_name = await store.get_workspace_name(tenant_id)
    summaries, evals, incidents = await _build_service_summaries(store, tenant_id)
    changes = await store.list_changes(tenant_id, limit=MAX_CHANGES_LIMIT)
    forecasts = await _build_capacity_forecasts(
        store, tenant_id, metric="disk", window_days=14, horizon_days=30, limit=25
    )

    open_incidents = [
        inc for inc in incidents if inc.status.lower() not in {"resolved", "closed"}
    ]
    sev_counts: dict[str, int] = {key: 0 for key in _SEVERITY_KEYS}
    for inc in open_incidents:
        sev = inc.severity.lower()
        sev_counts[sev if sev in sev_counts else "info"] += 1

    avail_evals = [
        e.observed_pct
        for e in evals
        if e.observed_pct is not None and e.slo.indicator == "availability"
    ]
    if not avail_evals:
        avail_evals = [e.observed_pct for e in evals if e.observed_pct is not None]
    avail_avg = round(sum(avail_evals) / len(avail_evals), 2) if avail_evals else None
    target_avg = round(sum(e.slo.target_pct for e in evals) / len(evals), 2) if evals else None

    risks: list[ExecutiveRiskItem] = []
    at_risk_slos = [e for e in evals if e.status in {"breached", "warning"}]
    at_risk_slos.sort(key=lambda e: e.error_budget_remaining_pct or 0.0)
    for ev in at_risk_slos[:5]:
        sev: Literal["critical", "warning"] = (
            "critical" if ev.status == "breached" else "warning"
        )
        svc_prefix = f"{ev.slo.service_name}: " if ev.slo.service_name else ""
        risks.append(
            ExecutiveRiskItem(
                kind="slo",
                title=f"{svc_prefix}{ev.slo.name}",
                severity=sev,
                detail=(
                    f"Observed {ev.observed_pct}% vs {ev.slo.target_pct}% target "
                    f"(burn {ev.burn_rate}x, {ev.error_budget_remaining_pct}% budget left)"
                ),
            )
        )

    at_risk_cap = [fc for fc in forecasts if fc.status in {"critical", "warning"}]
    at_risk_cap.sort(key=lambda fc: fc.days_to_full if fc.days_to_full is not None else 999.0)
    for fc in at_risk_cap[:5]:
        c_sev: Literal["critical", "warning"] = (
            "critical" if fc.status == "critical" else "warning"
        )
        risks.append(
            ExecutiveRiskItem(
                kind="capacity",
                title=fc.summary_text,
                severity=c_sev,
                detail=f"Current utilization {fc.current_pct}% ({fc.metric_name})",
            )
        )

    today = _now_utc().date()
    dates = [today - timedelta(days=offset) for offset in range(6, -1, -1)]
    inc_by_day: dict[str, int] = {d.isoformat(): 0 for d in dates}
    chg_by_day: dict[str, int] = {d.isoformat(): 0 for d in dates}
    for inc in incidents:
        day_key = inc.created_at[:10]
        if day_key in inc_by_day:
            inc_by_day[day_key] += 1
    for chg in changes:
        day_key = chg.occurred_at[:10]
        if day_key in chg_by_day:
            chg_by_day[day_key] += 1

    trend = [
        ExecutiveTrendPoint(
            date=d.isoformat(),
            incidents_opened=inc_by_day[d.isoformat()],
            changes_recorded=chg_by_day[d.isoformat()],
        )
        for d in dates
    ]

    return ExecutiveSummaryResponse(
        workspace_name=workspace_name,
        generated_at=_now_utc().isoformat(),
        services_total=len(summaries),
        services_healthy=sum(1 for s in summaries if s.health_status == "healthy"),
        services_degraded=sum(1 for s in summaries if s.health_status == "degraded"),
        services_critical=sum(1 for s in summaries if s.health_status == "critical"),
        services_no_data=sum(1 for s in summaries if s.health_status == "no_data"),
        slos_total=len(evals),
        slos_evaluated=sum(1 for e in evals if e.status != "no_data"),
        slos_healthy=sum(1 for e in evals if e.status == "healthy"),
        slos_warning=sum(1 for e in evals if e.status == "warning"),
        slos_breached=sum(1 for e in evals if e.status == "breached"),
        availability_avg_pct=avail_avg,
        target_avg_pct=target_avg,
        open_problems_total=len(open_incidents),
        problems_by_severity=sev_counts,
        top_risks=risks[:10],
        trend=trend,
        services=summaries,
    )


# ---------------------------------------------------------------------------
# Static Executive Summary Routes (Registered BEFORE /{service_id}) (U14-06)
# ---------------------------------------------------------------------------


@router.get("/api/v1/services/executive-summary")
async def get_executive_summary(
    auth: AuthContext = Depends(require_permission("services:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    summary = await _build_executive_summary(store, auth.tenant_id)
    return summary.model_dump()


@router.get("/api/v1/services/executive-summary/export")
async def export_executive_summary(
    format: ExportFormat = "pdf",  # noqa: A002
    auth: AuthContext = Depends(require_permission("services:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> Response:
    summary = await _build_executive_summary(store, auth.tenant_id)
    generated_dt = _now_utc()

    avail_label = (
        f"{summary.availability_avg_pct:.2f}%"
        if summary.availability_avg_pct is not None
        else "Not enough data"
    )
    target_label = (
        f"{summary.target_avg_pct:.2f}%"
        if summary.target_avg_pct is not None
        else "No SLOs configured"
    )

    svc_headers = ("Service", "Tier", "Owner", "Health", "Open Problems", "SLO Compliance")
    svc_rows = tuple(
        (
            svc.name,
            svc.tier,
            svc.owner or "Unassigned",
            svc.health_status,
            str(svc.open_problems),
            f"{svc.slo_compliance_pct:.2f}%" if svc.slo_compliance_pct is not None else "n/a",
        )
        for svc in summary.services
    )

    risk_headers = ("Kind", "Severity", "Risk", "Detail")
    risk_rows = tuple((r.kind, r.severity, r.title, r.detail) for r in summary.top_risks)

    if format == "csv":
        csv_headers = (
            "Section",
            "Name",
            "Tier/Kind",
            "Owner/Severity",
            "Health/Detail",
            "Open Problems",
            "SLO Compliance",
        )
        csv_rows: list[tuple[str, ...]] = [
            (
                "service",
                svc.name,
                svc.tier,
                svc.owner or "Unassigned",
                svc.health_status,
                str(svc.open_problems),
                f"{svc.slo_compliance_pct:.2f}%" if svc.slo_compliance_pct is not None else "n/a",
            )
            for svc in summary.services
        ]
        for risk in summary.top_risks:
            csv_rows.append(
                ("risk", risk.title, risk.kind, risk.severity, risk.detail, "", "")
            )
        payload = build_csv_bytes(
            headers=csv_headers,
            rows=csv_rows,
            metadata_comments=(
                f"Executive Service Health Summary - {summary.workspace_name}",
                f"Observed Availability: {avail_label} (Target: {target_label})",
                f"Open Problems: {summary.open_problems_total}",
                f"Generated: {generated_dt.isoformat()}",
            ),
        )
        media_type = "text/csv; charset=utf-8"
        filename = "executive-summary.csv"
    else:
        sections = (
            PdfTableSection(
                heading="Business Services Health",
                headers=svc_headers,
                rows=svc_rows,
                notes=("Derived strictly from real SLO evaluations and open incidents.",),
            ),
            PdfTableSection(
                heading="Top Reliability & Capacity Risks",
                headers=risk_headers,
                rows=risk_rows,
                notes=("SLOs burning budget or capacity trends nearing saturation.",),
            ),
        )
        payload = build_offline_pdf(
            title="Executive Service Health & SLO Summary",
            workspace=summary.workspace_name,
            generated_at=generated_dt,
            summary_pairs=(
                ("Observed Availability", avail_label),
                ("Average SLO Target", target_label),
                ("Business Services", str(summary.services_total)),
                ("Open Problems", str(summary.open_problems_total)),
                ("Critical Problems", str(summary.problems_by_severity.get("critical", 0))),
            ),
            sections=sections,
        )
        media_type = "application/pdf"
        filename = "executive-summary.pdf"

    if len(payload) > MAX_REPORT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Export exceeds {MAX_REPORT_BYTES} bytes",
        )

    return Response(
        content=payload,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


# ---------------------------------------------------------------------------
# Business Services CRUD (U14-01)
# ---------------------------------------------------------------------------


@router.get("/api/v1/services")
async def list_services(
    auth: AuthContext = Depends(require_permission("services:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    summaries, _, _ = await _build_service_summaries(store, auth.tenant_id)
    return {"services": [s.model_dump() for s in summaries]}


@router.post("/api/v1/services", status_code=status.HTTP_201_CREATED)
async def create_service(
    payload: ServiceCreateRequest,
    auth: AuthContext = Depends(require_permission("services:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    created = await store.create_service(auth.tenant_id, auth.actor_id, payload)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "service.create",
        "service_definition",
        created.id,
        {"name": created.name, "slug": created.slug, "tier": created.tier},
    )
    return {"service": created.model_dump()}


@router.put("/api/v1/services/{service_id}")
async def update_service(
    service_id: UUID,
    payload: ServiceUpdateRequest,
    auth: AuthContext = Depends(require_permission("services:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.update_service(auth.tenant_id, service_id, payload)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "service.update",
        "service_definition",
        updated.id,
        {"name": updated.name, "tier": updated.tier},
    )
    return {"service": updated.model_dump()}


@router.delete("/api/v1/services/{service_id}")
async def delete_service(
    service_id: UUID,
    auth: AuthContext = Depends(require_permission("services:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_service(auth.tenant_id, service_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    deleted = await store.delete_service(auth.tenant_id, service_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "service.delete",
        "service_definition",
        str(service_id),
        {"name": existing.name, "slug": existing.slug},
    )
    return {"deleted": True, "id": str(service_id)}


# ---------------------------------------------------------------------------
# SLO Definitions & Evaluations (U14-02, DIFF-03)
# ---------------------------------------------------------------------------


@router.get("/api/v1/slos")
async def list_slos(
    service_id: UUID | None = None,
    include_evaluation: bool = True,
    auth: AuthContext = Depends(require_permission("slos:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    slos = await store.list_slos(
        auth.tenant_id, service_id=service_id, limit=MAX_SLOS_TENANT_LIMIT
    )
    if not include_evaluation:
        return {"slos": [s.model_dump() for s in slos]}
    services = await store.list_services(auth.tenant_id, limit=MAX_SERVICES_LIMIT)
    svc_by_id = {s.id: s for s in services}
    evaluated = [
        (await _evaluate_slo_item(store, auth.tenant_id, slo, svc_by_id.get(slo.service_id)))
        .model_dump()
        for slo in slos
    ]
    return {"slos": evaluated}


@router.post("/api/v1/slos", status_code=status.HTTP_201_CREATED)
async def create_slo(
    payload: SloCreateRequest,
    auth: AuthContext = Depends(require_permission("slos:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    svc = await store.get_service(auth.tenant_id, payload.service_id)
    if svc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    current_count = await store.count_service_slos(auth.tenant_id, payload.service_id)
    if current_count >= MAX_SLOS_PER_SERVICE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Maximum of {MAX_SLOS_PER_SERVICE} SLOs per service reached",
        )
    created = await store.create_slo(auth.tenant_id, auth.actor_id, payload)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "slo.create",
        "service_slo",
        created.id,
        {
            "service_id": created.service_id,
            "name": created.name,
            "indicator": created.indicator,
            "target_pct": created.target_pct,
            "window_days": created.window_days,
        },
    )
    return {"slo": created.model_dump()}


@router.put("/api/v1/slos/{slo_id}")
async def update_slo(
    slo_id: UUID,
    payload: SloUpdateRequest,
    auth: AuthContext = Depends(require_permission("slos:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.update_slo(auth.tenant_id, slo_id, payload)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SLO not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "slo.update",
        "service_slo",
        updated.id,
        {
            "name": updated.name,
            "indicator": updated.indicator,
            "target_pct": updated.target_pct,
            "window_days": updated.window_days,
            "enabled": updated.enabled,
        },
    )
    return {"slo": updated.model_dump()}


@router.delete("/api/v1/slos/{slo_id}")
async def delete_slo(
    slo_id: UUID,
    auth: AuthContext = Depends(require_permission("slos:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_slo(auth.tenant_id, slo_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SLO not found")
    deleted = await store.delete_slo(auth.tenant_id, slo_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SLO not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "slo.delete",
        "service_slo",
        str(slo_id),
        {"name": existing.name, "service_id": existing.service_id},
    )
    return {"deleted": True, "id": str(slo_id)}


@router.get("/api/v1/slos/{slo_id}/evaluation")
async def evaluate_slo(
    slo_id: UUID,
    auth: AuthContext = Depends(require_permission("slos:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    slo = await store.get_slo(auth.tenant_id, slo_id)
    if slo is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SLO not found")
    svc = await store.get_service(auth.tenant_id, UUID(slo.service_id))
    evaluation = await _evaluate_slo_item(store, auth.tenant_id, slo, svc)
    return {"evaluation": evaluation.model_dump()}


# ---------------------------------------------------------------------------
# Capacity Forecasts (U14-04, DIFF-04)
# ---------------------------------------------------------------------------


@router.get("/api/v1/capacity/forecasts")
async def get_capacity_forecasts(
    window_days: int = 14,
    horizon_days: Annotated[int, Query(ge=1, le=MAX_HORIZON_DAYS)] = 30,
    metric: CapacityMetricKind = "disk",
    limit: Annotated[int, Query(ge=1, le=MAX_CAPACITY_SERIES)] = 50,
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    if window_days not in (7, 14, 30):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="window_days must be one of 7, 14, or 30",
        )
    bounded_window: Literal[7, 14, 30] = window_days  # type: ignore[assignment]
    forecasts = await _build_capacity_forecasts(
        store,
        auth.tenant_id,
        metric=metric,
        window_days=bounded_window,
        horizon_days=horizon_days,
        limit=limit,
    )
    return {
        "metric": metric,
        "metric_name": _CAPACITY_METRIC_MAP[metric],
        "window_days": window_days,
        "horizon_days": horizon_days,
        "forecasts": [f.model_dump() for f in forecasts],
    }


# ---------------------------------------------------------------------------
# Audited Change Events & Correlations (U14-05, DIFF-01)
# ---------------------------------------------------------------------------


@router.get("/api/v1/changes/correlations")
async def get_change_correlations(
    before_minutes: Annotated[int, Query(ge=5, le=240)] = 120,
    after_minutes: Annotated[int, Query(ge=0, le=60)] = 15,
    auth: AuthContext = Depends(require_permission("changes:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    services = await store.list_services(auth.tenant_id, limit=MAX_SERVICES_LIMIT)
    incidents = await store.list_incidents(auth.tenant_id, limit=200)
    changes = await store.list_changes(auth.tenant_id, limit=MAX_CHANGES_LIMIT)

    inc_dicts: list[dict[str, Any]] = []
    for inc in incidents:
        matched_svcs = [svc.id for svc in services if _incident_matches_service(inc, svc)]
        inc_dicts.append(
            {
                "id": inc.id,
                "title": inc.title,
                "status": inc.status,
                "severity": inc.severity,
                "host_id": inc.host_id,
                "host_ids": inc.host_ids,
                "service_ids": matched_svcs,
                "created_at": inc.created_at,
            }
        )

    corr_map: dict[str, list[ChangeCorrelation]] = correlate_incidents_with_changes(
        inc_dicts,
        changes,
        before_minutes=before_minutes,
        after_minutes=after_minutes,
    )

    items: list[CorrelatedIncidentItem] = []
    for inc in incidents:
        matches = corr_map.get(inc.id, [])
        items.append(
            CorrelatedIncidentItem(
                incident_id=inc.id,
                title=inc.title,
                status=inc.status,
                severity=inc.severity,
                host_id=inc.host_id,
                created_at=inc.created_at,
                annotations=[m.annotation for m in matches],
                correlations=[m.model_dump() for m in matches],
            )
        )
    return {
        "before_minutes": before_minutes,
        "after_minutes": after_minutes,
        "items": [it.model_dump() for it in items],
    }


@router.get("/api/v1/changes")
async def list_changes(
    service_id: UUID | None = None,
    host_id: str | None = None,
    auth: AuthContext = Depends(require_permission("changes:read")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
) -> dict[str, Any]:
    changes = await store.list_changes(
        auth.tenant_id,
        service_id=service_id,
        host_id=host_id,
        limit=MAX_CHANGES_LIMIT,
    )
    return {"changes": [c.model_dump() for c in changes]}


@router.post("/api/v1/changes", status_code=status.HTTP_201_CREATED)
async def create_change(
    payload: ChangeEventCreateRequest,
    auth: AuthContext = Depends(require_permission("changes:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    if payload.service_id is not None:
        svc = await store.get_service(auth.tenant_id, payload.service_id)
        if svc is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Service not found"
            )
    created = await store.create_change(auth.tenant_id, auth.actor_id, payload)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "change.create",
        "change_event",
        created.id,
        {
            "event_type": created.event_type,
            "title": created.title,
            "version": created.version,
            "service_id": created.service_id,
            "host_id": created.host_id,
        },
    )
    return {"change": created.model_dump()}


@router.delete("/api/v1/changes/{change_id}")
async def delete_change(
    change_id: UUID,
    auth: AuthContext = Depends(require_permission("changes:write")),  # noqa: B008
    store: ServiceHealthStore = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_change(auth.tenant_id, change_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Change event not found"
        )
    deleted = await store.delete_change(auth.tenant_id, change_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Change event not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "change.delete",
        "change_event",
        str(change_id),
        {"title": existing.title, "event_type": existing.event_type},
    )
    return {"deleted": True, "id": str(change_id)}
