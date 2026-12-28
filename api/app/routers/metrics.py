"""Tenant-scoped metric query and SSE live streaming endpoints."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterable
from datetime import UTC, datetime
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, Query, Request
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel

from app.auth import AuthContext
from app.rbac import require_permission
from app.storage import MetricPoint, TelemetryStorage, get_telemetry_storage

router = APIRouter(prefix="/api/v1/metrics", tags=["metrics"])

_WINDOW_MINUTES: dict[Literal["5m", "15m", "1h", "6h"], int] = {
    "5m": 5,
    "15m": 15,
    "1h": 60,
    "6h": 360,
}


class MetricsQueryResponse(BaseModel):
    tenant_id: str
    metric_name: str
    window: Literal["5m", "15m", "1h", "6h"]
    points: list[MetricPoint]
    truncated: bool = False
    freshness: str = "fresh"


@router.get("/query", response_model=MetricsQueryResponse)
async def query_metrics(
    metric_name: str = "system.cpu.utilization",
    host_id: str | None = None,
    window: Literal["5m", "15m", "1h", "6h"] = "15m",
    limit: int = Query(default=1000, ge=1, le=10000),
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
) -> MetricsQueryResponse:
    points = await storage.query_series(
        tenant_id=auth.tenant_id,
        metric_name=metric_name,
        host_id=host_id,
        window_minutes=_WINDOW_MINUTES[window],
    )
    truncated = len(points) > limit
    capped_points = points[:limit]
    freshness = "fresh" if capped_points else "unavailable"
    return MetricsQueryResponse(
        tenant_id=str(auth.tenant_id),
        metric_name=metric_name,
        window=window,
        points=capped_points,
        truncated=truncated,
        freshness=freshness,
    )


async def _relay_gateway_live_stream(
    request: Request,
    tenant_id: str,
    metric_name: str,
    host_id: str | None,
) -> AsyncIterable[ServerSentEvent]:
    settings = getattr(request.app.state, "settings", None)
    base_url = getattr(settings, "gateway_live_url", "http://127.0.0.1:4318")
    internal_key = getattr(settings, "gateway_live_internal_key", "")
    if not base_url:
        return

    params: dict[str, str] = {"tenant_id": tenant_id, "metric_name": metric_name}
    if host_id:
        params["host_id"] = host_id

    headers: dict[str, str] = {"Accept": "text/event-stream"}
    if internal_key:
        headers["X-Internal-Live-Key"] = internal_key
    elif auth_hdr := request.headers.get("Authorization"):
        headers["Authorization"] = auth_hdr

    async with (
        httpx.AsyncClient(timeout=None) as client,
        client.stream("GET", f"{base_url}/v1/live/stream", params=params, headers=headers) as resp,
    ):
        resp.raise_for_status()
        event_name = "message"
        data_lines: list[str] = []
        async for line in resp.aiter_lines():
            if await request.is_disconnected():
                return
            if line == "":
                if data_lines and event_name in ("sample", "gap", "reconnect"):
                    raw = "\n".join(data_lines)
                    try:
                        payload = json.loads(raw)
                        event_id = (
                            str(payload.get("timestamp", ""))
                            if event_name == "sample"
                            else None
                        )
                        yield ServerSentEvent(
                            data=payload,
                            event=event_name,
                            id=event_id,
                        )
                        if event_name == "reconnect":
                            return
                    except json.JSONDecodeError:
                        pass
                event_name = "message"
                data_lines.clear()
            elif line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip())


@router.get("/stream", response_class=EventSourceResponse)
async def stream_metrics(
    request: Request,
    metric_name: str = "system.cpu.utilization",
    host_id: str | None = None,
    since: datetime | None = None,
    source: Literal["clickhouse", "gateway"] = "clickhouse",
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
) -> AsyncIterable[ServerSentEvent]:
    poll_interval = getattr(request.app.state, "sse_poll_interval_seconds", 1.5)
    last_ts = since if since is not None else datetime.now(UTC)
    if last_ts.tzinfo is None:
        last_ts = last_ts.replace(tzinfo=UTC)

    yield ServerSentEvent(comment="connected")

    if source == "gateway":
        try:
            async for evt in _relay_gateway_live_stream(
                request, str(auth.tenant_id), metric_name, host_id
            ):
                yield evt
                if evt.event == "reconnect":
                    return
            if await request.is_disconnected():
                return
        except Exception:
            yield ServerSentEvent(comment="gateway-unavailable-fallback-clickhouse")

    while not await request.is_disconnected():
        samples = await storage.query_samples_since(
            tenant_id=auth.tenant_id,
            metric_name=metric_name,
            host_id=host_id,
            since_ts=last_ts,
        )
        for sample in samples:
            if sample.timestamp > last_ts:
                last_ts = sample.timestamp
            yield ServerSentEvent(
                data=sample.model_dump(mode="json"),
                event="sample",
                id=sample.timestamp.isoformat(),
            )
        await asyncio.sleep(poll_interval)
