"""Local-first read-only API for per-signal source data freshness.

Reads strictly from PostgreSQL (`source_instances`, `freshness_states`,
`sync_checkpoints`) under tenant RLS (`app.tenant_id`). Never issues outbound
calls to external monitoring vendors (ADR-010, ADR-013).
"""

from __future__ import annotations

import asyncio
import math
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field

from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission

router = APIRouter(prefix="/api/v1/sources", tags=["sources-freshness"])

SignalType = Literal[
    "metrics",
    "logs",
    "events",
    "alerts",
    "flows",
    "entities",
    "relationships",
    "inventory",
]
FreshnessState = Literal[
    "fresh",
    "delayed",
    "stale",
    "paused",
    "never_seen",
    "unavailable",
]
SourceHealthStatus = Literal[
    "healthy",
    "degraded",
    "credential_error",
    "unreachable",
    "unknown",
]

DEFAULT_CADENCE_SECONDS = 60
MIN_DELAYED_SECONDS = 30
MIN_STALE_SECONDS = 120
SCHEMA_VERSION = "1.0.0"

_UNAVAILABLE_HEALTH_STATES: frozenset[str] = frozenset({"credential_error", "unreachable"})
_VALID_SIGNAL_TYPES: frozenset[str] = frozenset(
    {"metrics", "logs", "events", "alerts", "flows", "entities", "relationships", "inventory"}
)
_VALID_HEALTH_STATES: frozenset[str] = frozenset(
    {"healthy", "degraded", "credential_error", "unreachable", "unknown"}
)


def _now_utc() -> datetime:
    return datetime.now(UTC)


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _iso(dt: datetime | None) -> str | None:
    normalized = _ensure_utc(dt)
    return normalized.isoformat() if normalized is not None else None


def compute_thresholds(cadence_seconds: int | None) -> tuple[int, int]:
    """Compute `(delayed_after_seconds, stale_after_seconds)` from cadence.

    Defaults `cadence_seconds` to 60 when omitted and enforces floors of 30s
    (delayed) and 120s (stale) per ADR-010.
    """
    cadence = DEFAULT_CADENCE_SECONDS if cadence_seconds is None else max(1, int(cadence_seconds))
    delayed_after = max(MIN_DELAYED_SECONDS, math.ceil(cadence * 1.5))
    stale_after = max(MIN_STALE_SECONDS, math.ceil(cadence * 3.0))
    return delayed_after, stale_after


def compute_freshness_state(
    *,
    enabled: bool,
    paused: bool,
    health_status: str,
    cadence_seconds: int | None,
    last_observed_time: datetime | None,
    evaluated_at: datetime | None = None,
) -> tuple[FreshnessState, float | None, int, int]:
    """Evaluate data freshness separately from operational transport health.

    Precedence (ADR-010):
      1. `paused` when `paused=True` (preserves `last_observed_time` / age).
      2. `unavailable` when `enabled=False` or `health_status` is
         `credential_error` / `unreachable`.
      3. `never_seen` when `last_observed_time` is `None`.
      4. `fresh` when `age_seconds <= delayed_after_seconds`.
      5. `delayed` when `delayed_after_seconds < age_seconds <= stale_after_seconds`.
      6. `stale` when `age_seconds > stale_after_seconds` (even if healthy).
    """
    now = _ensure_utc(evaluated_at) or _now_utc()
    observed = _ensure_utc(last_observed_time)
    delayed_after, stale_after = compute_thresholds(cadence_seconds)

    age_seconds: float | None = None
    if observed is not None:
        age_seconds = max(0.0, (now - observed).total_seconds())

    normalized_health = (health_status or "unknown").strip().lower()

    if paused:
        return "paused", age_seconds, delayed_after, stale_after
    if not enabled or normalized_health in _UNAVAILABLE_HEALTH_STATES:
        return "unavailable", age_seconds, delayed_after, stale_after
    if observed is None or age_seconds is None:
        return "never_seen", None, delayed_after, stale_after
    if age_seconds <= delayed_after:
        return "fresh", age_seconds, delayed_after, stale_after
    if age_seconds <= stale_after:
        return "delayed", age_seconds, delayed_after, stale_after
    return "stale", age_seconds, delayed_after, stale_after


class SourceFreshnessItem(BaseModel):
    """Per-signal freshness record matching `contracts/v1/freshness-state.v1.schema.json`."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    tenant_id: str
    source_instance_id: str
    signal_type: SignalType
    freshness_state: FreshnessState
    source_health_status: SourceHealthStatus
    cadence_seconds: int | None = Field(default=None, ge=1, le=604800)
    delayed_after_seconds: int = Field(ge=30)
    stale_after_seconds: int = Field(ge=60)
    last_observed_time: str | None = None
    last_collected_time: str | None = None
    last_ingested_time: str | None = None
    age_seconds: float | None = Field(default=None, ge=0)
    pause_reason: str | None = Field(default=None, max_length=500)
    evaluated_at: str


class SourcesFreshnessResponse(BaseModel):
    items: list[SourceFreshnessItem] = Field(default_factory=list)
    total: int = Field(ge=0)
    evaluated_at: str


class SourcesFreshnessStore(Protocol):
    async def list_freshness_rows(
        self,
        tenant_id: UUID,
        *,
        source_type: str | None = None,
        signal_type: SignalType | None = None,
    ) -> list[dict[str, Any]]: ...


class PostgresSourcesFreshnessStore:
    """Tenant-scoped read-only Postgres store for source freshness metadata."""

    def __init__(self, settings: Settings) -> None:
        self._dsn = settings.pg_app_dsn

    async def list_freshness_rows(
        self,
        tenant_id: UUID,
        *,
        source_type: str | None = None,
        signal_type: SignalType | None = None,
    ) -> list[dict[str, Any]]:
        def _op() -> list[dict[str, Any]]:
            where_clauses = ["si.tenant_id = %s"]
            params: list[Any] = [str(tenant_id)]

            if source_type is not None:
                where_clauses.append("si.source_type = %s")
                params.append(source_type.strip().lower())
            if signal_type is not None:
                where_clauses.append("COALESCE(fs.signal_type, 'metrics') = %s")
                params.append(signal_type)

            sql = f"""
                SELECT
                    si.tenant_id,
                    si.id AS source_instance_id,
                    si.source_type,
                    si.enabled,
                    si.paused,
                    si.pause_reason AS si_pause_reason,
                    si.cadence_seconds AS si_cadence_seconds,
                    si.health_status,
                    COALESCE(fs.signal_type, 'metrics') AS signal_type,
                    fs.cadence_seconds AS fs_cadence_seconds,
                    fs.last_observed_time,
                    fs.last_collected_time,
                    fs.last_ingested_time,
                    fs.pause_reason AS fs_pause_reason,
                    sc.last_successful_sync_at
                FROM source_instances si
                LEFT JOIN freshness_states fs
                    ON fs.tenant_id = si.tenant_id
                   AND fs.source_instance_id = si.id
                LEFT JOIN (
                    SELECT
                        tenant_id,
                        source_instance_id,
                        signal_type,
                        MAX(last_successful_sync_at) AS last_successful_sync_at
                    FROM sync_checkpoints
                    GROUP BY tenant_id, source_instance_id, signal_type
                ) sc
                    ON sc.tenant_id = si.tenant_id
                   AND sc.source_instance_id = si.id
                   AND sc.signal_type = COALESCE(fs.signal_type, 'metrics')
                WHERE {' AND '.join(where_clauses)}
                ORDER BY si.source_type ASC, si.id ASC, signal_type ASC
            """

            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(sql, params)
                        cols = [desc.name for desc in cur.description or ()]
                        return [dict(zip(cols, row, strict=True)) for row in cur.fetchall()]

        return await asyncio.to_thread(_op)


def get_sources_freshness_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> SourcesFreshnessStore:
    return PostgresSourcesFreshnessStore(settings)


def _row_to_item(row: dict[str, Any], evaluated_at: datetime) -> SourceFreshnessItem:
    raw_signal = str(row.get("signal_type") or "metrics").strip().lower()
    signal_type: SignalType = (
        raw_signal if raw_signal in _VALID_SIGNAL_TYPES else "metrics"  # type: ignore[assignment]
    )

    raw_health = str(row.get("health_status") or "unknown").strip().lower()
    health_status: SourceHealthStatus = (
        raw_health if raw_health in _VALID_HEALTH_STATES else "unknown"  # type: ignore[assignment]
    )

    raw_cadence = row.get("fs_cadence_seconds")
    if raw_cadence is None:
        raw_cadence = row.get("si_cadence_seconds")
    cadence_seconds: int | None = int(raw_cadence) if raw_cadence is not None else None

    last_observed = _ensure_utc(row.get("last_observed_time"))
    last_collected = _ensure_utc(row.get("last_collected_time"))
    last_ingested = _ensure_utc(row.get("last_ingested_time"))

    enabled = bool(row.get("enabled", True))
    paused = bool(row.get("paused", False))
    pause_reason_raw = row.get("fs_pause_reason") or row.get("si_pause_reason")
    pause_reason = str(pause_reason_raw)[:500] if pause_reason_raw is not None else None

    freshness_state, age_seconds, delayed_after, stale_after = compute_freshness_state(
        enabled=enabled,
        paused=paused,
        health_status=health_status,
        cadence_seconds=cadence_seconds,
        last_observed_time=last_observed,
        evaluated_at=evaluated_at,
    )

    return SourceFreshnessItem(
        tenant_id=str(row["tenant_id"]),
        source_instance_id=str(row["source_instance_id"]),
        signal_type=signal_type,
        freshness_state=freshness_state,
        source_health_status=health_status,
        cadence_seconds=cadence_seconds,
        delayed_after_seconds=delayed_after,
        stale_after_seconds=stale_after,
        last_observed_time=_iso(last_observed),
        last_collected_time=_iso(last_collected),
        last_ingested_time=_iso(last_ingested),
        age_seconds=round(age_seconds, 3) if age_seconds is not None else None,
        pause_reason=pause_reason,
        evaluated_at=evaluated_at.isoformat(),
    )


@router.get("/freshness", response_model=SourcesFreshnessResponse)
async def list_sources_freshness(
    source_type: str | None = Query(default=None, max_length=128),
    signal_type: SignalType | None = Query(default=None),  # noqa: B008
    auth: AuthContext = Depends(require_permission("telemetry:read")),  # noqa: B008
    store: SourcesFreshnessStore = Depends(get_sources_freshness_store),  # noqa: B008
) -> SourcesFreshnessResponse:
    """Return local-first per-signal freshness states for tenant source instances."""
    evaluated_at = _now_utc()
    rows = await store.list_freshness_rows(
        UUID(str(auth.tenant_id)),
        source_type=source_type,
        signal_type=signal_type,
    )
    items = [_row_to_item(row, evaluated_at) for row in rows]
    return SourcesFreshnessResponse(
        items=items,
        total=len(items),
        evaluated_at=evaluated_at.isoformat(),
    )
