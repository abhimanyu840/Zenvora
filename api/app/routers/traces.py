"""Tenant-scoped read-only OTLP traces query and waterfall endpoints."""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any, Literal

from ai.llm.pii import mask_pii
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.auth import AuthContext
from app.rbac import require_permission
from app.storage import (
    TelemetryStorage,
    TraceSpan,
    TraceSummary,
    get_telemetry_storage,
)

# [HUMAN REVIEW] GW-04: Read-only traces API enforces traces:read RBAC,
# parameterized tenant_id scoping via Depends(get_telemetry_storage),
# strict hex trace_id validation, identical 404 on cross-tenant/missing,
# and mask_pii across status_message, attrs, and events_json.
router = APIRouter(prefix="/api/v1/traces", tags=["traces"])

_WINDOW_MINUTES: dict[Literal["15m", "1h", "6h", "24h"], int] = {
    "15m": 15,
    "1h": 60,
    "6h": 360,
    "24h": 1440,
}

_TRACE_ID_RE = re.compile(r"^[0-9a-fA-F]{16,32}$")
_VALID_STATUS_CODES: frozenset[str] = frozenset({"OK", "ERROR", "UNSET"})


def _merge_counts(target: dict[str, int], delta: dict[str, int]) -> None:
    for kind, n in delta.items():
        target[kind] = target.get(kind, 0) + n


def _mask_string_map(raw: dict[str, str], counts: dict[str, int]) -> tuple[dict[str, str], bool]:
    masked: dict[str, str] = {}
    redacted = False
    for key, val in raw.items():
        res = mask_pii(str(val))
        masked[key] = res.masked_text
        if res.total_redactions > 0:
            redacted = True
            _merge_counts(counts, res.redaction_counts)
    return masked, redacted


def _mask_json_value(value: Any, counts: dict[str, int]) -> tuple[Any, bool]:
    if isinstance(value, str):
        res = mask_pii(value)
        if res.total_redactions > 0:
            _merge_counts(counts, res.redaction_counts)
            return res.masked_text, True
        return res.masked_text, False
    if isinstance(value, list):
        redacted_any = False
        out: list[Any] = []
        for item in value:
            masked_item, changed = _mask_json_value(item, counts)
            redacted_any = redacted_any or changed
            out.append(masked_item)
        return out, redacted_any
    if isinstance(value, dict):
        redacted_any = False
        out_dict: dict[str, Any] = {}
        for k, v in value.items():
            masked_val, changed = _mask_json_value(v, counts)
            redacted_any = redacted_any or changed
            out_dict[str(k)] = masked_val
        return out_dict, redacted_any
    return value, False


def _mask_span(span: TraceSpan) -> TraceSpan:
    """Apply server-side PII masking to status_message, attrs, and events_json."""
    counts: dict[str, int] = {}
    msg_res = mask_pii(span.status_message)
    pii_redacted = msg_res.total_redactions > 0
    _merge_counts(counts, msg_res.redaction_counts)

    masked_span_attrs, span_attrs_redacted = _mask_string_map(span.span_attrs, counts)
    masked_res_attrs, res_attrs_redacted = _mask_string_map(span.resource_attrs, counts)
    pii_redacted = pii_redacted or span_attrs_redacted or res_attrs_redacted

    raw_events = span.events_json or "[]"
    try:
        parsed_events = json.loads(raw_events)
    except (json.JSONDecodeError, TypeError):
        ev_res = mask_pii(raw_events)
        masked_events_json = ev_res.masked_text
        if ev_res.total_redactions > 0:
            pii_redacted = True
            _merge_counts(counts, ev_res.redaction_counts)
    else:
        masked_events, ev_redacted = _mask_json_value(parsed_events, counts)
        pii_redacted = pii_redacted or ev_redacted
        masked_events_json = json.dumps(masked_events, separators=(",", ":"))

    return span.model_copy(
        update={
            "status_message": msg_res.masked_text,
            "span_attrs": masked_span_attrs,
            "resource_attrs": masked_res_attrs,
            "events_json": masked_events_json,
            "pii_redacted": pii_redacted,
            "redaction_counts": counts,
        }
    )


class TracesListResponse(BaseModel):
    tenant_id: str
    window: Literal["15m", "1h", "6h", "24h"]
    limit: int
    offset: int
    total: int
    count: int
    items: list[TraceSummary] = Field(default_factory=list)


class TraceDetailResponse(BaseModel):
    tenant_id: str
    trace_id: str
    span_count: int
    start_time: datetime
    end_time: datetime
    duration_ms: float
    spans: list[TraceSpan] = Field(default_factory=list)


@router.get("", response_model=TracesListResponse)
async def list_traces(
    service_name: str | None = None,
    status_code: str | None = None,
    min_duration_ms: float | None = Query(default=None, ge=0),
    window: Literal["15m", "1h", "6h", "24h"] = "1h",
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permission("traces:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
) -> TracesListResponse:
    normalized_status: str | None = None
    if status_code is not None and status_code.strip():
        candidate = status_code.strip().upper()
        if candidate not in _VALID_STATUS_CODES:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Invalid status_code; expected one of OK, ERROR, UNSET",
            )
        normalized_status = candidate

    result = await storage.list_traces(
        tenant_id=auth.tenant_id,
        service_name=service_name,
        status_code=normalized_status,
        min_duration_ms=min_duration_ms,
        window_minutes=_WINDOW_MINUTES[window],
        limit=limit,
        offset=offset,
    )
    items = [
        item.model_copy(update={"root_span_name": mask_pii(item.root_span_name).masked_text})
        for item in result.items
    ]
    return TracesListResponse(
        tenant_id=str(auth.tenant_id),
        window=window,
        limit=limit,
        offset=offset,
        total=result.total,
        count=len(items),
        items=items,
    )


@router.get("/{trace_id}", response_model=TraceDetailResponse)
async def get_trace(
    trace_id: str,
    auth: AuthContext = Depends(require_permission("traces:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
) -> TraceDetailResponse:
    if not _TRACE_ID_RE.fullmatch(trace_id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid trace_id format; expected 16-32 hexadecimal characters",
        )
    normalized_trace_id = trace_id.lower()
    spans = await storage.get_trace_spans(
        tenant_id=auth.tenant_id,
        trace_id=normalized_trace_id,
    )
    if not spans:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Trace not found",
        )

    ordered = sorted(spans, key=lambda s: (s.start_time, s.span_id))
    masked_spans = [_mask_span(span) for span in ordered]
    min_start = min(s.start_time for s in masked_spans)
    max_end = max(s.end_time for s in masked_spans)
    duration_ms = round(max(0.0, (max_end - min_start).total_seconds() * 1000.0), 3)

    return TraceDetailResponse(
        tenant_id=str(auth.tenant_id),
        trace_id=normalized_trace_id,
        span_count=len(masked_spans),
        start_time=min_start,
        end_time=max_end,
        duration_ms=duration_ms,
        spans=masked_spans,
    )
