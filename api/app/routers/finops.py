"""Hybrid FinOps control-plane router (DIFF-07).

[HUMAN REVIEW] Enforces RBAC permissions (finops:read / finops:write), PostgreSQL
FORCE ROW LEVEL SECURITY via app.tenant_id, streaming CSV byte caps (2 MiB + 1 -> 413),
FOCUS 1.0 schema/row/col/cell validation (422), and deterministic row_sha256 dedup.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol
from uuid import UUID

import clickhouse_connect
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth import AuthContext
from app.config import Settings, get_settings
from app.finops_math import (
    LOOKBACK_DAYS,
    MAX_FOCUS_CSV_BYTES,
    MIN_UTILIZATION_SAMPLES,
    MIN_WINDOW_HOURS,
    compute_rightsizing_recommendations,
    parse_focus_csv,
)
from app.pdf_writer import sanitize_csv_cell
from app.rbac import require_permission

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/finops", tags=["finops"])


class RateCardCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=128)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    cpu_core_hour: float = Field(ge=0.0)
    ram_gb_hour: float = Field(ge=0.0)
    storage_tb_month: float = Field(ge=0.0)
    is_default: bool = False
    effective_from: datetime | None = None

    @field_validator("currency")
    @classmethod
    def _validate_currency(cls, value: str) -> str:
        code = value.strip().upper()
        if len(code) != 3 or not code.isalpha():
            raise ValueError("currency must be a 3-letter ISO code")
        return code


class FinOpsStore(Protocol):
    async def list_rate_cards(self, tenant_id: UUID) -> list[dict[str, Any]]: ...

    async def create_rate_card(
        self,
        tenant_id: UUID,
        actor_id: str | None,
        payload: dict[str, Any],
    ) -> dict[str, Any]: ...

    async def delete_rate_card(self, tenant_id: UUID, rate_card_id: UUID) -> bool: ...

    async def get_active_rate_card(self, tenant_id: UUID) -> dict[str, Any] | None: ...

    async def import_cost_records(
        self,
        tenant_id: UUID,
        records: list[dict[str, Any]],
    ) -> dict[str, int]: ...

    async def get_summary(self, tenant_id: UUID) -> dict[str, Any]: ...

    async def list_host_telemetry(
        self,
        tenant_id: UUID,
        lookback_days: int = LOOKBACK_DAYS,
    ) -> list[dict[str, Any]]: ...


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)


def _format_rate_card_row(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(row[0]),
        "name": str(row[1]),
        "currency": str(row[2]).strip().upper(),
        "cpu_core_hour": float(row[3]),
        "ram_gb_hour": float(row[4]),
        "storage_tb_month": float(row[5]),
        "is_default": bool(row[6]),
        "effective_from": _iso(row[7]),
        "effective_to": _iso(row[8]),
        "created_by": str(row[9]) if row[9] is not None else None,
        "created_at": _iso(row[10]),
        "updated_at": _iso(row[11]),
    }


def _sanitize_export_row(values: list[Any]) -> list[str]:
    """Sanitize CSV export cells against formula injection."""
    return [sanitize_csv_cell(v) for v in values]


class PostgresFinOpsStore:
    """Tenant-scoped PostgreSQL + ClickHouse store for hybrid FinOps."""

    def __init__(self, settings: Settings) -> None:
        self._pg_dsn = settings.pg_app_dsn
        self._settings = settings

    async def list_rate_cards(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_rate_cards_sync, tenant_id)

    def _list_rate_cards_sync(self, tenant_id: UUID) -> list[dict[str, Any]]:
        with psycopg.connect(self._pg_dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    SELECT id, name, currency, cpu_core_hour, ram_gb_hour,
                           storage_tb_month, is_default, effective_from, effective_to,
                           created_by, created_at, updated_at
                    FROM finops_rate_cards
                    WHERE tenant_id = %s
                    ORDER BY is_default DESC, effective_from DESC, name ASC
                    """,
                    (str(tenant_id),),
                )
                return [_format_rate_card_row(r) for r in cur.fetchall()]

    async def create_rate_card(
        self,
        tenant_id: UUID,
        actor_id: str | None,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._create_rate_card_sync, tenant_id, actor_id, payload)

    def _create_rate_card_sync(
        self,
        tenant_id: UUID,
        actor_id: str | None,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        effective_from = payload.get("effective_from") or datetime.now(UTC)
        with psycopg.connect(self._pg_dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                if payload.get("is_default"):
                    cur.execute(
                        "UPDATE finops_rate_cards SET is_default = false, updated_at = now() "
                        "WHERE tenant_id = %s AND is_default = true",
                        (str(tenant_id),),
                    )
                cur.execute(
                    """
                    INSERT INTO finops_rate_cards (
                        tenant_id, name, currency, cpu_core_hour, ram_gb_hour,
                        storage_tb_month, is_default, effective_from, created_by
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING id, name, currency, cpu_core_hour, ram_gb_hour,
                              storage_tb_month, is_default, effective_from, effective_to,
                              created_by, created_at, updated_at
                    """,
                    (
                        str(tenant_id),
                        payload["name"],
                        payload["currency"],
                        payload["cpu_core_hour"],
                        payload["ram_gb_hour"],
                        payload["storage_tb_month"],
                        bool(payload.get("is_default", False)),
                        effective_from,
                        actor_id,
                    ),
                )
                row = cur.fetchone()
            conn.commit()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to create rate card",
            )
        return _format_rate_card_row(row)

    async def delete_rate_card(self, tenant_id: UUID, rate_card_id: UUID) -> bool:
        return await asyncio.to_thread(self._delete_rate_card_sync, tenant_id, rate_card_id)

    def _delete_rate_card_sync(self, tenant_id: UUID, rate_card_id: UUID) -> bool:
        with psycopg.connect(self._pg_dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    "DELETE FROM finops_rate_cards WHERE tenant_id = %s AND id = %s",
                    (str(tenant_id), str(rate_card_id)),
                )
                deleted = cur.rowcount > 0
            conn.commit()
        return deleted

    async def get_active_rate_card(self, tenant_id: UUID) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_active_rate_card_sync, tenant_id)

    def _get_active_rate_card_sync(self, tenant_id: UUID) -> dict[str, Any] | None:
        with psycopg.connect(self._pg_dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    SELECT id, name, currency, cpu_core_hour, ram_gb_hour,
                           storage_tb_month, is_default, effective_from, effective_to,
                           created_by, created_at, updated_at
                    FROM finops_rate_cards
                    WHERE tenant_id = %s
                      AND (effective_to IS NULL OR effective_to > now())
                    ORDER BY is_default DESC, effective_from DESC
                    LIMIT 1
                    """,
                    (str(tenant_id),),
                )
                row = cur.fetchone()
        return _format_rate_card_row(row) if row is not None else None

    async def import_cost_records(
        self,
        tenant_id: UUID,
        records: list[dict[str, Any]],
    ) -> dict[str, int]:
        return await asyncio.to_thread(self._import_cost_records_sync, tenant_id, records)

    def _import_cost_records_sync(
        self,
        tenant_id: UUID,
        records: list[dict[str, Any]],
    ) -> dict[str, int]:
        imported = 0
        with psycopg.connect(self._pg_dsn, connect_timeout=5) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                for rec in records:
                    cur.execute(
                        """
                        INSERT INTO finops_cost_records (
                            tenant_id, source, row_sha256, billing_period_start,
                            billing_period_end, service_name, resource_id, currency,
                            billed_cost, effective_cost, usage_quantity, usage_unit,
                            metadata
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                        ON CONFLICT (tenant_id, row_sha256) DO NOTHING
                        """,
                        (
                            str(tenant_id),
                            rec["source"],
                            rec["row_sha256"],
                            rec["billing_period_start"],
                            rec["billing_period_end"],
                            rec["service_name"],
                            rec["resource_id"],
                            rec["currency"],
                            rec["billed_cost"],
                            rec["effective_cost"],
                            rec["usage_quantity"],
                            rec["usage_unit"],
                            json.dumps(rec.get("metadata") or {}),
                        ),
                    )
                    if cur.rowcount == 1:
                        imported += 1
            conn.commit()
        total_rows = len(records)
        return {
            "imported": imported,
            "skipped_duplicates": total_rows - imported,
            "total_rows": total_rows,
        }

    async def get_summary(self, tenant_id: UUID) -> dict[str, Any]:
        return await asyncio.to_thread(self._get_summary_sync, tenant_id)

    def _get_summary_sync(self, tenant_id: UUID) -> dict[str, Any]:
        with psycopg.connect(self._pg_dsn, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                cur.execute(
                    """
                    SELECT currency,
                           SUM(billed_cost) AS billed_cost,
                           SUM(effective_cost) AS effective_cost,
                           COUNT(*) AS record_count
                    FROM finops_cost_records
                    WHERE tenant_id = %s
                    GROUP BY currency
                    ORDER BY currency ASC
                    """,
                    (str(tenant_id),),
                )
                currency_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT service_name,
                           currency,
                           SUM(billed_cost) AS billed_cost,
                           SUM(effective_cost) AS effective_cost,
                           COUNT(*) AS record_count
                    FROM finops_cost_records
                    WHERE tenant_id = %s
                    GROUP BY service_name, currency
                    ORDER BY effective_cost DESC
                    LIMIT 100
                    """,
                    (str(tenant_id),),
                )
                service_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT source,
                           currency,
                           SUM(billed_cost) AS billed_cost,
                           SUM(effective_cost) AS effective_cost,
                           COUNT(*) AS record_count
                    FROM finops_cost_records
                    WHERE tenant_id = %s
                    GROUP BY source, currency
                    ORDER BY source ASC, currency ASC
                    """,
                    (str(tenant_id),),
                )
                source_rows = cur.fetchall()

                cur.execute(
                    "SELECT 1 FROM finops_rate_cards WHERE tenant_id = %s LIMIT 1",
                    (str(tenant_id),),
                )
                has_rate_card = cur.fetchone() is not None

        totals_by_currency: dict[str, dict[str, Any]] = {}
        total_record_count = 0
        for row in currency_rows:
            code = str(row[0]).strip().upper()
            count = int(row[3])
            total_record_count += count
            totals_by_currency[code] = {
                "billed_cost": round(float(row[1]), 4),
                "effective_cost": round(float(row[2]), 4),
                "record_count": count,
            }

        if len(totals_by_currency) == 1:
            only = next(iter(totals_by_currency.values()))
            total_billed_cost: float | None = only["billed_cost"]
            total_effective_cost: float | None = only["effective_cost"]
        elif len(totals_by_currency) == 0:
            total_billed_cost = 0.0
            total_effective_cost = 0.0
        else:
            total_billed_cost = None
            total_effective_cost = None

        by_service = [
            {
                "service_name": str(r[0]),
                "currency": str(r[1]).strip().upper(),
                "billed_cost": round(float(r[2]), 4),
                "effective_cost": round(float(r[3]), 4),
                "record_count": int(r[4]),
            }
            for r in service_rows
        ]
        by_source = [
            {
                "source": str(r[0]),
                "currency": str(r[1]).strip().upper(),
                "billed_cost": round(float(r[2]), 4),
                "effective_cost": round(float(r[3]), 4),
                "record_count": int(r[4]),
            }
            for r in source_rows
        ]

        return {
            "totals_by_currency": totals_by_currency,
            "total_billed_cost": total_billed_cost,
            "total_effective_cost": total_effective_cost,
            "by_service": by_service,
            "by_source": by_source,
            "record_count": total_record_count,
            "has_rate_card": has_rate_card,
        }

    async def list_host_telemetry(
        self,
        tenant_id: UUID,
        lookback_days: int = LOOKBACK_DAYS,
    ) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_host_telemetry_sync, tenant_id, lookback_days)

    def _list_host_telemetry_sync(
        self,
        tenant_id: UUID,
        lookback_days: int,
    ) -> list[dict[str, Any]]:
        since = datetime.now(UTC) - timedelta(days=lookback_days)
        query = """
            SELECT
                s.host_id AS host_id,
                s.metric_name AS metric_name,
                m.window_start AS window_start,
                avgMerge(m.avg_val) AS avg_val
            FROM metrics_1h AS m
            INNER JOIN metrics_series AS s
                ON m.tenant_id = s.tenant_id AND m.series_id = s.series_id
            WHERE m.tenant_id = %(tenant_id)s
              AND m.window_start >= %(since)s
              AND s.metric_name IN ('cpu_usage_pct', 'memory_usage_pct')
            GROUP BY s.host_id, s.metric_name, m.window_start
            ORDER BY s.host_id ASC, m.window_start ASC
            LIMIT 100000
        """
        try:
            client = clickhouse_connect.get_client(
                host=self._settings.ch_host,
                port=self._settings.ch_port,
                username=self._settings.ch_user,
                password=self._settings.ch_password,
                database=self._settings.ch_db,
                connect_timeout=3,
                send_receive_timeout=10,
            )
            try:
                result = client.query(
                    query,
                    parameters={"tenant_id": str(tenant_id), "since": since},
                )
            finally:
                client.close()
        except Exception as exc:
            logger.warning("ClickHouse metrics_1h unavailable for rightsizing: %s", exc)
            return []

        hosts: dict[str, dict[str, Any]] = {}
        for row in getattr(result, "result_rows", []) or []:
            host_id = str(row[0])
            metric_name = str(row[1])
            window_start = row[2]
            avg_val = row[3]

            entry = hosts.setdefault(
                host_id,
                {
                    "host_id": host_id,
                    "vcpus": 0.0,
                    "ram_gb": 0.0,
                    "cpu_samples": [],
                    "mem_samples": [],
                    "window_start": None,
                    "window_end": None,
                },
            )
            if metric_name == "cpu_usage_pct":
                entry["cpu_samples"].append(float(avg_val))
            elif metric_name == "memory_usage_pct":
                entry["mem_samples"].append(float(avg_val))

            if isinstance(window_start, datetime):
                ts = (
                    window_start.replace(tzinfo=UTC)
                    if window_start.tzinfo is None
                    else window_start.astimezone(UTC)
                )
                if entry["window_start"] is None or ts < entry["window_start"]:
                    entry["window_start"] = ts
                if entry["window_end"] is None or ts > entry["window_end"]:
                    entry["window_end"] = ts

        return list(hosts.values())


def get_finops_store(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> FinOpsStore:
    override = getattr(request.app.state, "finops_store", None)
    if override is not None:
        return override
    return PostgresFinOpsStore(settings)


@router.get("/rate-cards")
async def list_rate_cards(
    auth: AuthContext = Depends(require_permission("finops:read")),  # noqa: B008
    store: FinOpsStore = Depends(get_finops_store),  # noqa: B008
) -> dict[str, Any]:
    items = await store.list_rate_cards(auth.tenant_id)
    return {"items": items}


@router.post("/rate-cards", status_code=status.HTTP_201_CREATED)
async def create_rate_card(
    payload: RateCardCreateRequest,
    auth: AuthContext = Depends(require_permission("finops:write")),  # noqa: B008
    store: FinOpsStore = Depends(get_finops_store),  # noqa: B008
) -> dict[str, Any]:
    return await store.create_rate_card(
        auth.tenant_id,
        str(auth.user_id) if getattr(auth, "user_id", None) else None,
        payload.model_dump(),
    )


@router.delete("/rate-cards/{rate_card_id}")
async def delete_rate_card(
    rate_card_id: UUID,
    auth: AuthContext = Depends(require_permission("finops:write")),  # noqa: B008
    store: FinOpsStore = Depends(get_finops_store),  # noqa: B008
) -> dict[str, Any]:
    deleted = await store.delete_rate_card(auth.tenant_id, rate_card_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Rate card not found",
        )
    return {"deleted": True, "id": str(rate_card_id)}


@router.post("/focus-import", status_code=status.HTTP_201_CREATED)
async def import_focus_csv(
    request: Request,
    auth: AuthContext = Depends(require_permission("finops:write")),  # noqa: B008
    store: FinOpsStore = Depends(get_finops_store),  # noqa: B008
) -> dict[str, int]:
    content_type = request.headers.get("content-type", "")
    media_type = content_type.split(";", 1)[0].strip().lower()
    if media_type != "text/csv":
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Content-Type must be text/csv",
        )

    cap = MAX_FOCUS_CSV_BYTES + 1
    chunks: list[bytes] = []
    total_bytes = 0
    async for chunk in request.stream():
        total_bytes += len(chunk)
        if total_bytes >= cap:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"FOCUS CSV exceeds {MAX_FOCUS_CSV_BYTES} byte limit",
            )
        chunks.append(chunk)

    raw_bytes = b"".join(chunks)
    try:
        raw_csv = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="FOCUS CSV must be valid UTF-8",
        ) from exc

    try:
        records = parse_focus_csv(raw_csv)
    except ValueError as exc:
        sentinel = str(exc)
        if sentinel == "focus_csv_too_large":
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=sentinel,
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=sentinel,
        ) from exc

    return await store.import_cost_records(auth.tenant_id, records)


@router.get("/summary")
async def get_finops_summary(
    auth: AuthContext = Depends(require_permission("finops:read")),  # noqa: B008
    store: FinOpsStore = Depends(get_finops_store),  # noqa: B008
) -> dict[str, Any]:
    return await store.get_summary(auth.tenant_id)


@router.get("/rightsizing")
async def get_finops_rightsizing(
    auth: AuthContext = Depends(require_permission("finops:read")),  # noqa: B008
    store: FinOpsStore = Depends(get_finops_store),  # noqa: B008
) -> dict[str, Any]:
    telemetry = await store.list_host_telemetry(auth.tenant_id, lookback_days=LOOKBACK_DAYS)
    rate_card = await store.get_active_rate_card(auth.tenant_id)
    recommendations = compute_rightsizing_recommendations(telemetry, rate_card=rate_card)
    return {
        "lookback_days": LOOKBACK_DAYS,
        "min_utilization_samples": MIN_UTILIZATION_SAMPLES,
        "min_window_hours": MIN_WINDOW_HOURS,
        "has_rate_card": rate_card is not None,
        "status": "ok" if telemetry else "insufficient_data",
        "recommendations": recommendations,
    }
