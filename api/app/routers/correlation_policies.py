"""Tenant-scoped open-box correlation policy and AlertEvent inspection endpoints (Phase 52)."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

import psycopg
from ai.correlation.models import (
    AlertEnrichment,
    AlertEvent,
    AlertTimestamps,
    CorrelationExplanation,
    OpenBoxCorrelationPolicy,
    SuppressionState,
)
from ai.correlation.pipeline import evaluate_policy_dry_run, load_active_policy
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission

router = APIRouter(prefix="/api/v1/correlation", tags=["correlation"])


class CorrelationDryRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    policy: dict[str, Any] | None = None
    limit: int = Field(default=100, ge=1, le=500)


def _enforce_open_box_guardrails(raw_policy: dict[str, Any]) -> None:
    audit_block = raw_policy.get("audit")
    if isinstance(audit_block, dict):
        if audit_block.get("llm_enabled", False) is not False:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="audit.llm_enabled must be False for deterministic open-box correlation",
            )
        if audit_block.get("require_explanation", True) is not True:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=(
                    "audit.require_explanation must be True for deterministic open-box correlation"
                ),
            )


def _validate_policy_payload(
    raw_policy: dict[str, Any],
    tenant_id: str,
    subject: str | None = None,
) -> OpenBoxCorrelationPolicy:
    _enforce_open_box_guardrails(raw_policy)
    normalized = dict(raw_policy)
    normalized["tenant_id"] = tenant_id
    audit_block = dict(normalized.get("audit") or {})
    if subject is not None:
        audit_block["updated_by"] = subject
        audit_block["updated_at"] = datetime.now(UTC).isoformat()
    normalized["audit"] = audit_block
    try:
        policy = OpenBoxCorrelationPolicy.model_validate(normalized)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=exc.errors(),
        ) from exc
    if policy.audit.llm_enabled is not False or policy.audit.require_explanation is not True:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Policy must enforce llm_enabled=False and require_explanation=True",
        )
    return policy


def _parse_json_field(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    if isinstance(raw, str):
        return json.loads(raw)
    return raw


def _row_to_alert_event(row: tuple[Any, ...]) -> AlertEvent:
    supp_raw = _parse_json_field(row[20], {"suppressed": False})
    enrich_raw = _parse_json_field(row[21], {})
    expl_raw = _parse_json_field(row[23], None)
    return AlertEvent(
        schema_version=str(row[3] or "1.0.0"),
        tenant_id=UUID(str(row[1])),
        source_instance_id=UUID(str(row[2])),
        alert_event_id=UUID(str(row[0])),
        fingerprint=str(row[4]),
        external_alert_id=str(row[5]),
        source_type=str(row[6]) if row[6] else None,
        entity_id=UUID(str(row[7])) if row[7] is not None else None,
        host_id=str(row[8]) if row[8] is not None else None,
        rule_id=str(row[9]) if row[9] is not None else None,
        metric_name=str(row[10]) if row[10] is not None else None,
        metric_value=float(row[11]) if row[11] is not None else None,
        threshold=float(row[12]) if row[12] is not None else None,
        status=row[13],
        severity=row[14],
        original_severity=str(row[15]),
        title=str(row[16]),
        summary=str(row[17]) if row[17] is not None else None,
        dedup_count=int(row[18]),
        flapping_state=row[19],
        suppression_state=SuppressionState.model_validate(supp_raw),
        enrichment=AlertEnrichment.model_validate(enrich_raw),
        incident_id=UUID(str(row[22])) if row[22] is not None else None,
        correlation_explanation=(
            CorrelationExplanation.model_validate(expl_raw) if expl_raw is not None else None
        ),
        timestamps=AlertTimestamps(
            source_event_time=row[24],
            observed_time=row[25],
            collected_time=row[26],
            ingested_time=row[27],
        ),
        original_payload_json=str(row[28] or "{}"),
    )


_ALERT_EVENT_SELECT_COLS = """
    id, tenant_id, source_instance_id, schema_version, fingerprint,
    external_alert_id, source_type, entity_id, host_id, rule_id,
    metric_name, metric_value, threshold, status, severity,
    original_severity, title, summary, dedup_count, flapping_state,
    suppression_state, enrichment, incident_id, correlation_explanation,
    source_event_time, observed_time, collected_time, ingested_time,
    original_payload_json
"""


def _get_policy_sync(dsn: str, tenant_id: str) -> dict[str, Any]:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            policy = load_active_policy(cur, tenant_id)
    return policy.model_dump(mode="json")


def _upsert_policy_sync(
    dsn: str,
    tenant_id: str,
    subject: str,
    policy: OpenBoxCorrelationPolicy,
) -> dict[str, Any]:
    policy_json = policy.model_dump_json()
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                """
                INSERT INTO open_box_correlation_policies (
                    id, tenant_id, version, name, enabled, policy_json, updated_by
                )
                VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s)
                ON CONFLICT (id) DO UPDATE SET
                    version = EXCLUDED.version,
                    name = EXCLUDED.name,
                    enabled = EXCLUDED.enabled,
                    policy_json = EXCLUDED.policy_json,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = now()
                WHERE open_box_correlation_policies.tenant_id = EXCLUDED.tenant_id
                """,
                (
                    str(policy.policy_id),
                    tenant_id,
                    policy.version,
                    policy.name,
                    policy.enabled,
                    policy_json,
                    subject,
                ),
            )
        conn.commit()
    return policy.model_dump(mode="json")


def _dry_run_sync(
    dsn: str,
    tenant_id: str,
    policy_override: OpenBoxCorrelationPolicy | None,
    limit: int,
) -> dict[str, Any]:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            active_policy = policy_override or load_active_policy(cur, tenant_id)
            cur.execute(
                f"""
                SELECT {_ALERT_EVENT_SELECT_COLS}
                FROM alert_events
                WHERE tenant_id = %s
                ORDER BY observed_time DESC
                LIMIT %s
                """,
                (tenant_id, limit),
            )
            rows = cur.fetchall()
            events = [_row_to_alert_event(row) for row in rows]
            events.reverse()
            outcomes = evaluate_policy_dry_run(cur, tenant_id, active_policy, events)
    return {
        "tenant_id": tenant_id,
        "policy_id": str(active_policy.policy_id),
        "policy_version": active_policy.version,
        "evaluated_count": len(events),
        "outcomes": outcomes,
    }


def _list_events_sync(
    dsn: str,
    tenant_id: str,
    event_status: str | None,
    incident_id: UUID | None,
    limit: int,
    offset: int,
) -> dict[str, Any]:
    filters = ["tenant_id = %s"]
    params: list[Any] = [tenant_id]
    if event_status is not None:
        filters.append("status = %s")
        params.append(event_status)
    if incident_id is not None:
        filters.append("incident_id = %s")
        params.append(str(incident_id))
    where_sql = " AND ".join(filters)

    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(f"SELECT COUNT(*) FROM alert_events WHERE {where_sql}", params)
            total_row = cur.fetchone()
            total = int(total_row[0]) if total_row and total_row[0] is not None else 0
            cur.execute(
                f"""
                SELECT {_ALERT_EVENT_SELECT_COLS}
                FROM alert_events
                WHERE {where_sql}
                ORDER BY ingested_time DESC
                LIMIT %s OFFSET %s
                """,
                [*params, limit, offset],
            )
            items = [_row_to_alert_event(row).model_dump(mode="json") for row in cur.fetchall()]
    return {
        "tenant_id": tenant_id,
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": items,
    }


def _get_event_sync(dsn: str, tenant_id: str, alert_event_id: UUID) -> dict[str, Any] | None:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                f"""
                SELECT {_ALERT_EVENT_SELECT_COLS}
                FROM alert_events
                WHERE tenant_id = %s AND id = %s
                """,
                (tenant_id, str(alert_event_id)),
            )
            row = cur.fetchone()
            if row is None:
                return None
            return _row_to_alert_event(row).model_dump(mode="json")


@router.get("/policy")
async def get_correlation_policy(
    auth: Annotated[AuthContext, Depends(require_permission("alerts:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Return the active tenant-scoped deterministic open-box correlation policy."""
    return await asyncio.to_thread(_get_policy_sync, settings.pg_app_dsn, str(auth.tenant_id))


@router.put("/policy")
async def upsert_correlation_policy(
    body: dict[str, Any],
    auth: Annotated[AuthContext, Depends(require_permission("alerts:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Validate and upsert the tenant-scoped deterministic open-box correlation policy."""
    actor_label = str(auth.actor_id) if auth.actor_id is not None else auth.role
    tenant_str = str(auth.tenant_id)
    policy = _validate_policy_payload(body, tenant_str, subject=actor_label)
    saved = await asyncio.to_thread(
        _upsert_policy_sync, settings.pg_app_dsn, tenant_str, actor_label, policy
    )
    await audit.log(
        tenant_id=auth.tenant_id,
        actor_id=auth.actor_id,
        action="correlation_policy.upsert",
        resource_type="open_box_correlation_policy",
        resource_id=str(policy.policy_id),
        metadata={"version": policy.version, "rule_count": len(policy.correlation_rules)},
    )
    return saved


@router.post("/policy/dry-run")
async def dry_run_correlation_policy(
    body: CorrelationDryRunRequest,
    auth: Annotated[AuthContext, Depends(require_permission("alerts:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Simulate open-box correlation rules against recent tenant alert_events (read-only)."""
    tenant_str = str(auth.tenant_id)
    policy_override: OpenBoxCorrelationPolicy | None = None
    if body.policy is not None:
        policy_override = _validate_policy_payload(body.policy, tenant_str)
    return await asyncio.to_thread(
        _dry_run_sync,
        settings.pg_app_dsn,
        tenant_str,
        policy_override,
        body.limit,
    )


@router.get("/events")
async def list_correlation_events(
    auth: Annotated[AuthContext, Depends(require_permission("alerts:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
    event_status: Annotated[str | None, Query(alias="status")] = None,
    incident_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    """List paginated tenant-scoped AlertEvent records with suppression and correlation details."""
    return await asyncio.to_thread(
        _list_events_sync,
        settings.pg_app_dsn,
        str(auth.tenant_id),
        event_status,
        incident_id,
        limit,
        offset,
    )


@router.get("/events/{alert_event_id}")
async def get_correlation_event(
    alert_event_id: UUID,
    auth: Annotated[AuthContext, Depends(require_permission("alerts:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Fetch a single tenant-scoped AlertEvent record by ID."""
    item = await asyncio.to_thread(
        _get_event_sync, settings.pg_app_dsn, str(auth.tenant_id), alert_event_id
    )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Alert event not found",
        )
    return item
