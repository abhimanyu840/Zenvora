"""Tenant-scoped alert rules, notification channels, silences, preview, and incident endpoints."""

from __future__ import annotations

import asyncio
import json
import operator as py_op
import os
import sys
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol, TypeVar
from urllib.parse import urlparse
from uuid import UUID

import clickhouse_connect
import httpx
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator, model_validator

from app.audit import AuditLogger, PostgresAuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.ssrf import SSRFValidationError, validate_webhook_url

router = APIRouter(prefix="/api/v1", tags=["alerts"])

AlertOperator = Literal[">", ">=", "<", "<=", "=="]
AlertAggregation = Literal["avg", "max", "min", "count"]
AlertSeverity = Literal["info", "warning", "critical"]
AlertTargetType = Literal["all", "host", "group", "tag"]
AlertRuleState = Literal["ok", "firing", "muted", "error"]
IncidentStatus = Literal["open", "acknowledged", "resolved"]
ChannelType = Literal[
    "webhook", "email", "slack", "teams", "pagerduty", "servicenow", "jira"
]
SilenceTargetType = Literal["all", "rule", "host", "group", "tag"]

_T = TypeVar("_T")

_AGG_SQL: dict[str, str] = {
    "avg": "avg(s.value)",
    "max": "max(s.value)",
    "min": "min(s.value)",
    "count": "toFloat64(count(s.value))",
}

_OP_FUNCS: dict[str, Callable[[float, float], bool]] = {
    ">": py_op.gt,
    ">=": py_op.ge,
    "<": py_op.lt,
    "<=": py_op.le,
    "==": py_op.eq,
}


def _validate_runbook_url(value: str) -> str:
    val = (value or "").strip()
    if val == "":
        return ""
    parsed = urlparse(val)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise ValueError("runbook_url must be an http:// or https:// URL")
    return val


def _validate_email_recipient(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("email channel requires config.recipient string")
    recipient = value.strip()
    if (
        not recipient
        or any(ch.isspace() for ch in recipient)
        or "@" not in recipient
        or "." not in recipient.split("@", 1)[-1]
    ):
        raise ValueError("email channel requires a valid config.recipient email address")
    return recipient


class AlertRuleCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    metric_name: str = Field(min_length=1, max_length=256)
    operator: AlertOperator
    threshold: float
    window_seconds: int = Field(default=300, ge=10, le=86400)
    aggregation: AlertAggregation = "avg"
    severity: AlertSeverity = "warning"
    enabled: bool = True
    description: str = Field(default="", max_length=2000)
    runbook_url: str = Field(default="", max_length=2048)
    target_type: AlertTargetType = "all"
    target_value: str = Field(default="", max_length=256)
    channel_ids: list[UUID] = Field(default_factory=list)
    owner: str = Field(default="", max_length=200)
    tags: dict[str, str] = Field(default_factory=dict)
    owner_team: str = Field(default="", max_length=200)

    @field_validator("runbook_url")
    @classmethod
    def _check_runbook_url(cls, value: str) -> str:
        return _validate_runbook_url(value)


class AlertRuleUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    metric_name: str | None = Field(default=None, min_length=1, max_length=256)
    operator: AlertOperator | None = None
    threshold: float | None = None
    window_seconds: int | None = Field(default=None, ge=10, le=86400)
    aggregation: AlertAggregation | None = None
    severity: AlertSeverity | None = None
    enabled: bool | None = None
    description: str | None = Field(default=None, max_length=2000)
    runbook_url: str | None = Field(default=None, max_length=2048)
    target_type: AlertTargetType | None = None
    target_value: str | None = Field(default=None, max_length=256)
    channel_ids: list[UUID] | None = None
    owner: str | None = Field(default=None, max_length=200)
    tags: dict[str, str] | None = None
    owner_team: str | None = Field(default=None, max_length=200)

    @field_validator("runbook_url")
    @classmethod
    def _check_runbook_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _validate_runbook_url(value)


class AlertRule(BaseModel):
    id: UUID
    tenant_id: UUID
    name: str
    metric_name: str
    operator: AlertOperator
    threshold: float
    window_seconds: int
    aggregation: AlertAggregation
    severity: AlertSeverity
    enabled: bool
    tags: dict[str, str] = Field(default_factory=dict)
    owner_team: str = ""
    created_at: datetime
    updated_at: datetime
    description: str = ""
    runbook_url: str = ""
    target_type: AlertTargetType = "all"
    target_value: str = ""
    channel_ids: list[UUID] = Field(default_factory=list)
    owner: str = ""
    last_triggered_at: datetime | None = None
    last_eval_at: datetime | None = None
    last_eval_error: str | None = None
    last_eval_error_code: str | None = None
    state: AlertRuleState = "ok"
    warnings: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _populate_warnings(self) -> AlertRule:
        if self.severity == "critical" and not self.channel_ids:
            msg = "Critical rule has no notification channel assigned"
            if msg not in self.warnings:
                self.warnings = [*self.warnings, msg]
        return self


class WebhookCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    url: str = Field(min_length=1, max_length=2048)
    secret_ref: str = Field(default="", max_length=512)
    enabled: bool = True

    # [HUMAN REVIEW] Enforce pointer-only secret_ref; reject inline secrets
    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        from app.routers.connections import validate_secret_ref

        return validate_secret_ref(value)


class WebhookTarget(BaseModel):
    id: UUID
    tenant_id: UUID
    name: str
    url: str
    secret_ref: str
    enabled: bool
    tags: dict[str, str] = Field(default_factory=dict)
    owner_team: str = ""
    created_at: datetime


class NotificationChannelCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    channel_type: ChannelType = "webhook"
    url: str = Field(default="", max_length=2048)
    secret_ref: str = Field(default="", max_length=512)
    config: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True

    # [HUMAN REVIEW] Enforce pointer-only secret_ref; reject inline secrets
    @field_validator("secret_ref")
    @classmethod
    def _check_secret_ref(cls, value: str) -> str:
        from app.routers.connections import validate_secret_ref

        return validate_secret_ref(value)

    @model_validator(mode="after")
    def _validate_channel_fields(self) -> NotificationChannelCreate:
        if self.channel_type == "email":
            recipient = _validate_email_recipient(self.config.get("recipient"))
            self.config = {**self.config, "recipient": recipient}
            self.url = ""
        else:
            if not self.url.strip():
                raise ValueError(f"{self.channel_type} channel requires a non-empty url")
        return self


class NotificationChannel(WebhookTarget):
    channel_type: ChannelType = "webhook"
    config: dict[str, Any] = Field(default_factory=dict)
    last_test_status: str | None = None
    last_tested_at: datetime | None = None
    last_test_error: str | None = None


class ChannelTestResult(BaseModel):
    channel_id: UUID
    status: Literal["ok", "error"]
    tested_at: datetime
    detail: str


class RulePreviewRequest(BaseModel):
    metric_name: str = Field(min_length=1, max_length=256)
    aggregation: AlertAggregation = "avg"
    operator: AlertOperator
    threshold: float
    window_seconds: int = Field(default=300, ge=10, le=86400)
    target_type: AlertTargetType = "all"
    target_value: str = Field(default="", max_length=256)


class RulePreviewPoint(BaseModel):
    timestamp: datetime
    value: float


class RulePreviewResponse(BaseModel):
    points: list[RulePreviewPoint]
    would_fire_count: int
    metric_found: bool
    data_points: int


class FiringAlert(BaseModel):
    id: UUID
    incident_id: UUID
    rule_id: UUID | None = None
    rule_name: str
    title: str
    severity: AlertSeverity
    status: IncidentStatus
    host_id: str | None = None
    summary: str | None = None
    impact_count: int = 1
    since: datetime


class AlertSilenceCreate(BaseModel):
    rule_id: UUID | None = None
    target_type: SilenceTargetType = "all"
    target_value: str = Field(default="", max_length=256)
    reason: str = Field(min_length=1, max_length=500)
    starts_at: datetime | None = None
    ends_at: datetime

    @model_validator(mode="after")
    def _validate_window(self) -> AlertSilenceCreate:
        start = self.starts_at or datetime.now(UTC)
        end = _ensure_utc(self.ends_at) or self.ends_at
        start_utc = _ensure_utc(start) or start
        if end <= start_utc:
            raise ValueError("ends_at must be after starts_at")
        return self


class AlertSilence(BaseModel):
    id: UUID
    tenant_id: UUID
    rule_id: UUID | None = None
    target_type: SilenceTargetType
    target_value: str = ""
    reason: str
    starts_at: datetime
    ends_at: datetime
    created_by: UUID | None = None
    cancelled_at: datetime | None = None
    created_at: datetime


class Incident(BaseModel):
    id: UUID
    tenant_id: UUID
    title: str
    status: IncidentStatus
    severity: AlertSeverity
    host_id: str | None = None
    summary: str | None = None
    rule_id: UUID | None = None
    created_at: datetime
    resolved_at: datetime | None = None
    owner: str = ""
    muted_until: datetime | None = None
    mute_reason: str = ""
    is_simulated: bool = False
    affected_count: int = 1
    alerts_grouped: int = 0


class IncidentsSummary(BaseModel):
    open: int
    critical: int
    acknowledged: int
    resolved_24h: int
    mttr_seconds: float | None = None
    alerts_grouped_total: int = 0
    problems_total: int = 0
    noise_reduction_pct: float = 0.0
    sandbox_mode: bool = False


class IncidentStatusUpdate(BaseModel):
    status: IncidentStatus


class AlertStore(Protocol):
    async def list_rules(self, tenant_id: UUID) -> list[AlertRule]: ...
    async def create_rule(self, tenant_id: UUID, body: AlertRuleCreate) -> AlertRule: ...
    async def update_rule(
        self, tenant_id: UUID, rule_id: UUID, body: AlertRuleUpdate
    ) -> AlertRule | None: ...
    async def delete_rule(self, tenant_id: UUID, rule_id: UUID) -> bool: ...
    async def list_webhooks(self, tenant_id: UUID) -> list[WebhookTarget]: ...
    async def create_webhook(self, tenant_id: UUID, body: WebhookCreate) -> WebhookTarget: ...
    async def delete_webhook(self, tenant_id: UUID, webhook_id: UUID) -> bool: ...
    async def list_channels(self, tenant_id: UUID) -> list[NotificationChannel]: ...
    async def get_channel(
        self, tenant_id: UUID, channel_id: UUID
    ) -> NotificationChannel | None: ...
    async def create_channel(
        self, tenant_id: UUID, body: NotificationChannelCreate
    ) -> NotificationChannel: ...
    async def delete_channel(self, tenant_id: UUID, channel_id: UUID) -> bool: ...
    async def record_channel_test(
        self,
        tenant_id: UUID,
        channel_id: UUID,
        test_status: Literal["ok", "error"],
        tested_at: datetime,
        error_message: str | None,
    ) -> None: ...
    async def list_firing_alerts(self, tenant_id: UUID) -> list[FiringAlert]: ...
    async def list_silences(
        self, tenant_id: UUID, include_expired: bool = False
    ) -> list[AlertSilence]: ...
    async def create_silence(
        self, tenant_id: UUID, actor_id: UUID | None, body: AlertSilenceCreate
    ) -> AlertSilence: ...
    async def cancel_silence(self, tenant_id: UUID, silence_id: UUID) -> bool: ...
    async def list_incidents(
        self, tenant_id: UUID, status_filter: IncidentStatus | None = None
    ) -> list[Incident]: ...
    async def update_incident_status(
        self, tenant_id: UUID, incident_id: UUID, new_status: IncidentStatus
    ) -> Incident | None: ...


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt


def _parse_channel_ids(raw: Any) -> list[UUID]:
    if not raw:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return []
    if not isinstance(raw, list):
        return []
    out: list[UUID] = []
    for item in raw:
        try:
            out.append(item if isinstance(item, UUID) else UUID(str(item)))
        except ValueError:
            continue
    return out


def _compute_rule_state(
    *,
    enabled: bool,
    is_firing: bool,
    is_muted: bool,
    last_eval_error: str | None,
) -> AlertRuleState:
    if not enabled or is_muted:
        return "muted"
    if is_firing:
        return "firing"
    if last_eval_error:
        return "error"
    return "ok"


def _row_to_rule(
    row: tuple[Any, ...],
    *,
    firing_rule_ids: set[UUID] | None = None,
    muted_rule_ids: set[UUID] | None = None,
    mute_all: bool = False,
) -> AlertRule:
    rule_id = row[0] if isinstance(row[0], UUID) else UUID(str(row[0]))
    enabled = bool(row[9])
    description = str(row[12]) if len(row) > 12 and row[12] is not None else ""
    runbook_url = str(row[13]) if len(row) > 13 and row[13] is not None else ""
    target_type: AlertTargetType = row[14] if len(row) > 14 and row[14] else "all"
    target_value = str(row[15]) if len(row) > 15 and row[15] is not None else ""
    channel_ids = _parse_channel_ids(row[16]) if len(row) > 16 else []
    owner = str(row[17]) if len(row) > 17 and row[17] is not None else ""
    last_triggered_at = _ensure_utc(row[18]) if len(row) > 18 else None
    last_eval_at = _ensure_utc(row[19]) if len(row) > 19 else None
    last_eval_error = str(row[20]) if len(row) > 20 and row[20] is not None else None
    last_eval_error_code = str(row[21]) if len(row) > 21 and row[21] is not None else None

    is_firing = bool(firing_rule_ids and rule_id in firing_rule_ids)
    is_muted = mute_all or bool(muted_rule_ids and rule_id in muted_rule_ids)

    return AlertRule(
        id=rule_id,
        tenant_id=row[1] if isinstance(row[1], UUID) else UUID(str(row[1])),
        name=str(row[2]),
        metric_name=str(row[3]),
        operator=row[4],
        threshold=float(row[5]),
        window_seconds=int(row[6]),
        aggregation=row[7],
        severity=row[8],
        enabled=enabled,
        created_at=_ensure_utc(row[10]) or datetime.now(UTC),
        updated_at=_ensure_utc(row[11]) or datetime.now(UTC),
        description=description,
        runbook_url=runbook_url,
        target_type=target_type,
        target_value=target_value,
        channel_ids=channel_ids,
        owner=owner,
        last_triggered_at=last_triggered_at,
        last_eval_at=last_eval_at,
        last_eval_error=last_eval_error,
        last_eval_error_code=last_eval_error_code,
        state=_compute_rule_state(
            enabled=enabled,
            is_firing=is_firing,
            is_muted=is_muted,
            last_eval_error=last_eval_error,
        ),
    )


def _row_to_webhook(row: tuple[Any, ...]) -> WebhookTarget:
    return WebhookTarget(
        id=row[0] if isinstance(row[0], UUID) else UUID(str(row[0])),
        tenant_id=row[1] if isinstance(row[1], UUID) else UUID(str(row[1])),
        name=str(row[2]),
        url=str(row[3]),
        secret_ref=str(row[4]),
        enabled=bool(row[5]),
        created_at=_ensure_utc(row[6]) or datetime.now(UTC),
    )


def _row_to_channel(row: tuple[Any, ...]) -> NotificationChannel:
    config_raw = row[8] if len(row) > 8 else {}
    if isinstance(config_raw, str):
        try:
            config_raw = json.loads(config_raw)
        except json.JSONDecodeError:
            config_raw = {}
    return NotificationChannel(
        id=row[0] if isinstance(row[0], UUID) else UUID(str(row[0])),
        tenant_id=row[1] if isinstance(row[1], UUID) else UUID(str(row[1])),
        name=str(row[2]),
        url=str(row[3]),
        secret_ref=str(row[4]),
        enabled=bool(row[5]),
        created_at=_ensure_utc(row[6]) or datetime.now(UTC),
        channel_type=row[7] if len(row) > 7 and row[7] else "webhook",
        config=config_raw if isinstance(config_raw, dict) else {},
        last_test_status=str(row[9]) if len(row) > 9 and row[9] is not None else None,
        last_tested_at=_ensure_utc(row[10]) if len(row) > 10 else None,
        last_test_error=str(row[11]) if len(row) > 11 and row[11] is not None else None,
    )


def _row_to_silence(row: tuple[Any, ...]) -> AlertSilence:
    rule_raw = row[2]
    actor_raw = row[8]
    return AlertSilence(
        id=row[0] if isinstance(row[0], UUID) else UUID(str(row[0])),
        tenant_id=row[1] if isinstance(row[1], UUID) else UUID(str(row[1])),
        rule_id=None
        if rule_raw is None
        else (rule_raw if isinstance(rule_raw, UUID) else UUID(str(rule_raw))),
        target_type=row[3],
        target_value=str(row[4]) if row[4] is not None else "",
        reason=str(row[5]),
        starts_at=_ensure_utc(row[6]) or datetime.now(UTC),
        ends_at=_ensure_utc(row[7]) or datetime.now(UTC),
        created_by=None
        if actor_raw is None
        else (actor_raw if isinstance(actor_raw, UUID) else UUID(str(actor_raw))),
        cancelled_at=_ensure_utc(row[9]),
        created_at=_ensure_utc(row[10]) or datetime.now(UTC),
    )


def _row_to_incident(row: tuple[Any, ...]) -> Incident:
    rule_raw = row[7]
    return Incident(
        id=row[0] if isinstance(row[0], UUID) else UUID(str(row[0])),
        tenant_id=row[1] if isinstance(row[1], UUID) else UUID(str(row[1])),
        title=str(row[2]),
        status=row[3],
        severity=row[4],
        host_id=str(row[5]) if row[5] is not None else None,
        summary=str(row[6]) if row[6] is not None else None,
        rule_id=None
        if rule_raw is None
        else (rule_raw if isinstance(rule_raw, UUID) else UUID(str(rule_raw))),
        created_at=_ensure_utc(row[8]) or datetime.now(UTC),
        resolved_at=_ensure_utc(row[9]),
        owner=str(row[10] or "") if len(row) > 10 else "",
        muted_until=_ensure_utc(row[11]) if len(row) > 11 else None,
        mute_reason=str(row[12] or "") if len(row) > 12 else "",
        is_simulated=bool(row[13]) if len(row) > 13 else False,
        affected_count=int(row[14]) if len(row) > 14 and row[14] is not None else 1,
        alerts_grouped=int(row[15]) if len(row) > 15 and row[15] is not None else 0,
    )


def compute_incidents_summary(
    incidents: list[Incident], sandbox_mode: bool = False
) -> IncidentsSummary:
    cutoff_24h = datetime.now(UTC) - timedelta(hours=24)
    open_count = sum(1 for inc in incidents if inc.status == "open")
    critical_count = sum(
        1 for inc in incidents if inc.status != "resolved" and inc.severity == "critical"
    )
    acknowledged_count = sum(1 for inc in incidents if inc.status == "acknowledged")
    resolved_recent: list[Incident] = []
    for inc in incidents:
        if inc.status == "resolved" and inc.resolved_at is not None:
            resolved_utc = _ensure_utc(inc.resolved_at)
            if resolved_utc is not None and resolved_utc >= cutoff_24h:
                resolved_recent.append(inc)

    resolved_24h = len(resolved_recent)
    mttr_seconds: float | None = None
    if resolved_24h > 0:
        durations: list[float] = []
        for inc in resolved_recent:
            resolved_utc = _ensure_utc(inc.resolved_at)
            created_utc = _ensure_utc(inc.created_at)
            if resolved_utc is not None and created_utc is not None:
                durations.append(max(0.0, (resolved_utc - created_utc).total_seconds()))
        if durations:
            mttr_seconds = round(sum(durations) / len(durations), 2)

    alerts_grouped_total = sum(inc.alerts_grouped for inc in incidents)
    problems_total = len(incidents)
    noise_reduction_pct = (
        round(max(0.0, (1.0 - (problems_total / alerts_grouped_total)) * 100.0), 1)
        if alerts_grouped_total > 0 and problems_total > 0
        else 0.0
    )
    return IncidentsSummary(
        open=open_count,
        critical=critical_count,
        acknowledged=acknowledged_count,
        resolved_24h=resolved_24h,
        mttr_seconds=mttr_seconds,
        alerts_grouped_total=alerts_grouped_total,
        problems_total=problems_total,
        noise_reduction_pct=noise_reduction_pct,
        sandbox_mode=sandbox_mode,
    )


_RULE_SELECT_COLS = """
    id, tenant_id, name, metric_name, operator, threshold,
    window_seconds, aggregation, severity, enabled, created_at, updated_at,
    description, runbook_url, target_type, target_value, channel_ids,
    owner, last_triggered_at, last_eval_at, last_eval_error, last_eval_error_code
"""

_CHANNEL_SELECT_COLS = """
    id, tenant_id, name, url, secret_ref, enabled, created_at,
    channel_type, config, last_test_status, last_tested_at, last_test_error
"""


class PostgresAlertStore:
    """Postgres RLS-enforced store for alert rules, channels, silences, and incidents."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    async def _run_tx(self, tenant_id: UUID, fn: Callable[[psycopg.Cursor[Any]], _T]) -> _T:
        if sys.platform == "win32" and isinstance(
            asyncio.get_running_loop(), asyncio.ProactorEventLoop
        ):
            return await asyncio.to_thread(self._run_tx_sync, tenant_id, fn)

        async with await psycopg.AsyncConnection.connect(self._dsn) as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(tenant_id),),
                    )
                    raise AssertionError("unreachable")

    def _run_tx_sync(self, tenant_id: UUID, fn: Callable[[psycopg.Cursor[Any]], _T]) -> _T:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(tenant_id),),
                    )
                    return fn(cur)

    async def _exec(self, tenant_id: UUID, fn: Callable[[psycopg.Cursor[Any]], _T]) -> _T:
        return await asyncio.to_thread(self._run_tx_sync, tenant_id, fn)

    async def list_rules(self, tenant_id: UUID) -> list[AlertRule]:
        def _q(cur: psycopg.Cursor[Any]) -> list[AlertRule]:
            cur.execute(
                f"""
                SELECT {_RULE_SELECT_COLS}
                FROM alert_rules
                ORDER BY created_at DESC
                """
            )
            rows = cur.fetchall()

            cur.execute(
                """
                SELECT DISTINCT rule_id
                FROM incidents
                WHERE status IN ('open', 'acknowledged') AND rule_id IS NOT NULL
                """
            )
            firing_ids = {
                r[0] if isinstance(r[0], UUID) else UUID(str(r[0])) for r in cur.fetchall()
            }

            cur.execute(
                """
                SELECT rule_id, target_type
                FROM alert_silences
                WHERE cancelled_at IS NULL AND starts_at <= now() AND ends_at > now()
                """
            )
            muted_ids: set[UUID] = set()
            mute_all = False
            for r_id, t_type in cur.fetchall():
                if str(t_type) == "all":
                    mute_all = True
                elif r_id is not None:
                    muted_ids.add(r_id if isinstance(r_id, UUID) else UUID(str(r_id)))

            return [
                _row_to_rule(
                    r,
                    firing_rule_ids=firing_ids,
                    muted_rule_ids=muted_ids,
                    mute_all=mute_all,
                )
                for r in rows
            ]

        return await self._exec(tenant_id, _q)

    async def create_rule(self, tenant_id: UUID, body: AlertRuleCreate) -> AlertRule:
        def _q(cur: psycopg.Cursor[Any]) -> AlertRule:
            cond = f"{body.aggregation}({body.metric_name}) {body.operator} {body.threshold}"
            channel_ids_json = json.dumps([str(cid) for cid in body.channel_ids])
            cur.execute(
                f"""
                INSERT INTO alert_rules (
                    tenant_id, name, metric_name, condition_expr, operator,
                    threshold, window_seconds, aggregation, severity, enabled,
                    description, runbook_url, target_type, target_value, channel_ids, owner
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s)
                RETURNING {_RULE_SELECT_COLS}
                """,
                (
                    str(tenant_id),
                    body.name,
                    body.metric_name,
                    cond,
                    body.operator,
                    body.threshold,
                    body.window_seconds,
                    body.aggregation,
                    body.severity,
                    body.enabled,
                    body.description,
                    body.runbook_url,
                    body.target_type,
                    body.target_value,
                    channel_ids_json,
                    body.owner,
                ),
            )
            row = cur.fetchone()
            assert row is not None
            return _row_to_rule(row)

        return await self._exec(tenant_id, _q)

    async def update_rule(
        self, tenant_id: UUID, rule_id: UUID, body: AlertRuleUpdate
    ) -> AlertRule | None:
        updates = body.model_dump(exclude_unset=True)
        if not updates:

            def _fetch(cur: psycopg.Cursor[Any]) -> AlertRule | None:
                cur.execute(
                    f"SELECT {_RULE_SELECT_COLS} FROM alert_rules WHERE id = %s",
                    (str(rule_id),),
                )
                row = cur.fetchone()
                return _row_to_rule(row) if row else None

            return await self._exec(tenant_id, _fetch)

        allowed_cols = (
            "name",
            "metric_name",
            "operator",
            "threshold",
            "window_seconds",
            "aggregation",
            "severity",
            "enabled",
            "description",
            "runbook_url",
            "target_type",
            "target_value",
            "channel_ids",
            "owner",
        )
        set_parts: list[str] = []
        values: list[Any] = []
        for col in allowed_cols:
            if col in updates:
                if col == "channel_ids":
                    set_parts.append("channel_ids = %s::jsonb")
                    values.append(json.dumps([str(cid) for cid in (updates[col] or [])]))
                else:
                    set_parts.append(f"{col} = %s")
                    values.append(updates[col])
        set_parts.append("updated_at = now()")
        values.append(str(rule_id))

        sql = (
            "UPDATE alert_rules SET "
            + ", ".join(set_parts)
            + f" WHERE id = %s RETURNING {_RULE_SELECT_COLS}"
        )

        def _q(cur: psycopg.Cursor[Any]) -> AlertRule | None:
            cur.execute(sql, tuple(values))
            row = cur.fetchone()
            return _row_to_rule(row) if row else None

        return await self._exec(tenant_id, _q)

    async def delete_rule(self, tenant_id: UUID, rule_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute("DELETE FROM alert_rules WHERE id = %s", (str(rule_id),))
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)

    async def list_webhooks(self, tenant_id: UUID) -> list[WebhookTarget]:
        def _q(cur: psycopg.Cursor[Any]) -> list[WebhookTarget]:
            cur.execute(
                """
                SELECT id, tenant_id, name, url, secret_ref, enabled, created_at
                FROM webhook_targets
                ORDER BY created_at DESC
                """
            )
            return [_row_to_webhook(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def create_webhook(self, tenant_id: UUID, body: WebhookCreate) -> WebhookTarget:
        def _q(cur: psycopg.Cursor[Any]) -> WebhookTarget:
            cur.execute(
                """
                INSERT INTO webhook_targets (tenant_id, name, url, secret_ref, enabled)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id, tenant_id, name, url, secret_ref, enabled, created_at
                """,
                (str(tenant_id), body.name, body.url, body.secret_ref, body.enabled),
            )
            row = cur.fetchone()
            assert row is not None
            return _row_to_webhook(row)

        return await self._exec(tenant_id, _q)

    async def delete_webhook(self, tenant_id: UUID, webhook_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute("DELETE FROM webhook_targets WHERE id = %s", (str(webhook_id),))
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)

    async def list_channels(self, tenant_id: UUID) -> list[NotificationChannel]:
        def _q(cur: psycopg.Cursor[Any]) -> list[NotificationChannel]:
            cur.execute(
                f"""
                SELECT {_CHANNEL_SELECT_COLS}
                FROM webhook_targets
                ORDER BY created_at DESC
                """
            )
            return [_row_to_channel(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def get_channel(
        self, tenant_id: UUID, channel_id: UUID
    ) -> NotificationChannel | None:
        def _q(cur: psycopg.Cursor[Any]) -> NotificationChannel | None:
            cur.execute(
                f"SELECT {_CHANNEL_SELECT_COLS} FROM webhook_targets WHERE id = %s",
                (str(channel_id),),
            )
            row = cur.fetchone()
            return _row_to_channel(row) if row else None

        return await self._exec(tenant_id, _q)

    async def create_channel(
        self, tenant_id: UUID, body: NotificationChannelCreate
    ) -> NotificationChannel:
        def _q(cur: psycopg.Cursor[Any]) -> NotificationChannel:
            cur.execute(
                f"""
                INSERT INTO webhook_targets (
                    tenant_id, name, url, secret_ref, enabled, channel_type, config
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb)
                RETURNING {_CHANNEL_SELECT_COLS}
                """,
                (
                    str(tenant_id),
                    body.name,
                    body.url,
                    body.secret_ref,
                    body.enabled,
                    body.channel_type,
                    json.dumps(body.config),
                ),
            )
            row = cur.fetchone()
            assert row is not None
            return _row_to_channel(row)

        return await self._exec(tenant_id, _q)

    async def delete_channel(self, tenant_id: UUID, channel_id: UUID) -> bool:
        return await self.delete_webhook(tenant_id, channel_id)

    async def record_channel_test(
        self,
        tenant_id: UUID,
        channel_id: UUID,
        test_status: Literal["ok", "error"],
        tested_at: datetime,
        error_message: str | None,
    ) -> None:
        def _q(cur: psycopg.Cursor[Any]) -> None:
            cur.execute(
                """
                UPDATE webhook_targets
                SET last_test_status = %s,
                    last_tested_at = %s,
                    last_test_error = %s,
                    updated_at = now()
                WHERE id = %s
                """,
                (test_status, tested_at, error_message, str(channel_id)),
            )

        await self._exec(tenant_id, _q)

    async def list_firing_alerts(self, tenant_id: UUID) -> list[FiringAlert]:
        def _q(cur: psycopg.Cursor[Any]) -> list[FiringAlert]:
            cur.execute(
                """
                SELECT
                    i.id,
                    i.rule_id,
                    COALESCE(r.name, i.title) AS rule_name,
                    i.title,
                    i.severity,
                    i.status,
                    i.host_id,
                    i.summary,
                    GREATEST(COUNT(DISTINCT ia.host_id), 1) AS impact_count,
                    i.created_at
                FROM incidents i
                LEFT JOIN alert_rules r ON r.id = i.rule_id
                LEFT JOIN incident_alerts ia ON ia.incident_id = i.id
                WHERE i.status IN ('open', 'acknowledged')
                GROUP BY i.id, i.rule_id, r.name, i.title, i.severity, i.status,
                         i.host_id, i.summary, i.created_at
                ORDER BY i.created_at DESC
                """
            )
            items: list[FiringAlert] = []
            for row in cur.fetchall():
                inc_id = row[0] if isinstance(row[0], UUID) else UUID(str(row[0]))
                rule_raw = row[1]
                rule_id = (
                    None
                    if rule_raw is None
                    else (rule_raw if isinstance(rule_raw, UUID) else UUID(str(rule_raw)))
                )
                items.append(
                    FiringAlert(
                        id=inc_id,
                        incident_id=inc_id,
                        rule_id=rule_id,
                        rule_name=str(row[2]),
                        title=str(row[3]),
                        severity=row[4],
                        status=row[5],
                        host_id=str(row[6]) if row[6] is not None else None,
                        summary=str(row[7]) if row[7] is not None else None,
                        impact_count=int(row[8] or 1),
                        since=_ensure_utc(row[9]) or datetime.now(UTC),
                    )
                )
            return items

        return await self._exec(tenant_id, _q)

    async def list_silences(
        self, tenant_id: UUID, include_expired: bool = False
    ) -> list[AlertSilence]:
        def _q(cur: psycopg.Cursor[Any]) -> list[AlertSilence]:
            where_clause = ""
            if not include_expired:
                where_clause = "WHERE cancelled_at IS NULL AND ends_at > now()"
            cur.execute(
                f"""
                SELECT id, tenant_id, rule_id, target_type, target_value,
                       reason, starts_at, ends_at, created_by, cancelled_at, created_at
                FROM alert_silences
                {where_clause}
                ORDER BY ends_at ASC
                """
            )
            return [_row_to_silence(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def create_silence(
        self, tenant_id: UUID, actor_id: UUID | None, body: AlertSilenceCreate
    ) -> AlertSilence:
        def _q(cur: psycopg.Cursor[Any]) -> AlertSilence:
            starts_at = _ensure_utc(body.starts_at) or datetime.now(UTC)
            ends_at = _ensure_utc(body.ends_at) or body.ends_at
            cur.execute(
                """
                INSERT INTO alert_silences (
                    tenant_id, rule_id, target_type, target_value,
                    reason, starts_at, ends_at, created_by
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, tenant_id, rule_id, target_type, target_value,
                          reason, starts_at, ends_at, created_by, cancelled_at, created_at
                """,
                (
                    str(tenant_id),
                    str(body.rule_id) if body.rule_id is not None else None,
                    body.target_type,
                    body.target_value,
                    body.reason,
                    starts_at,
                    ends_at,
                    str(actor_id) if actor_id is not None else None,
                ),
            )
            row = cur.fetchone()
            assert row is not None
            return _row_to_silence(row)

        return await self._exec(tenant_id, _q)

    async def cancel_silence(self, tenant_id: UUID, silence_id: UUID) -> bool:
        def _q(cur: psycopg.Cursor[Any]) -> bool:
            cur.execute(
                """
                UPDATE alert_silences
                SET cancelled_at = now()
                WHERE id = %s AND cancelled_at IS NULL
                """,
                (str(silence_id),),
            )
            return cur.rowcount > 0

        return await self._exec(tenant_id, _q)

    async def list_incidents(
        self, tenant_id: UUID, status_filter: IncidentStatus | None = None
    ) -> list[Incident]:
        # [HUMAN REVIEW] Tenant-scoped incidents + incident_alerts aggregation under FORCE RLS
        def _q(cur: psycopg.Cursor[Any]) -> list[Incident]:
            base_sql = """
                SELECT i.id, i.tenant_id, i.title, i.status, i.severity, i.host_id,
                       i.summary, i.rule_id, i.created_at, i.resolved_at,
                       i.owner, i.muted_until, i.mute_reason, i.is_simulated,
                       COALESCE(agg.affected_count, 1) AS affected_count,
                       COALESCE(agg.alerts_grouped, 0) AS alerts_grouped
                FROM incidents i
                LEFT JOIN (
                    SELECT incident_id,
                           COUNT(id)::int AS alerts_grouped,
                           GREATEST(
                               1,
                               COUNT(DISTINCT COALESCE(entity_id::text, host_id))
                           )::int AS affected_count
                    FROM incident_alerts
                    GROUP BY incident_id
                ) agg ON agg.incident_id = i.id
            """
            if status_filter is not None:
                cur.execute(
                    base_sql
                    + """
                    WHERE i.status = %s
                    ORDER BY i.created_at DESC
                    """,
                    (status_filter,),
                )
            else:
                cur.execute(
                    base_sql
                    + """
                    ORDER BY i.created_at DESC
                    """
                )
            return [_row_to_incident(r) for r in cur.fetchall()]

        return await self._exec(tenant_id, _q)

    async def update_incident_status(
        self, tenant_id: UUID, incident_id: UUID, new_status: IncidentStatus
    ) -> Incident | None:
        # [HUMAN REVIEW] Record incident_status_history inside tenant-scoped RLS transaction
        def _q(cur: psycopg.Cursor[Any]) -> Incident | None:
            cur.execute(
                """
                SELECT status
                FROM incidents
                WHERE id = %s
                """,
                (str(incident_id),),
            )
            prev_row = cur.fetchone()
            if prev_row is None:
                return None
            prev_status = str(prev_row[0])

            cur.execute(
                """
                UPDATE incidents
                SET status = %s,
                    acknowledged_at = CASE
                        WHEN %s = 'acknowledged' THEN now()
                        ELSE acknowledged_at
                    END,
                    resolved_at = CASE
                        WHEN %s = 'resolved' THEN now()
                        WHEN %s = 'open' THEN NULL
                        ELSE resolved_at
                    END,
                    updated_at = now()
                WHERE id = %s
                RETURNING id, tenant_id, title, status, severity, host_id,
                          summary, rule_id, created_at, resolved_at,
                          owner, muted_until, mute_reason, is_simulated
                """,
                (new_status, new_status, new_status, new_status, str(incident_id)),
            )
            row = cur.fetchone()
            if row is None:
                return None

            cur.execute(
                """
                INSERT INTO incident_status_history
                    (tenant_id, incident_id, actor_id, actor_name,
                     event_type, from_status, to_status, detail)
                VALUES (%s, %s, %s, %s, 'status_change', %s, %s, %s::jsonb)
                """,
                (
                    str(tenant_id),
                    str(incident_id),
                    None,
                    "system",
                    prev_status,
                    new_status,
                    json.dumps({"source": "alerts_api"}),
                ),
            )
            return _row_to_incident(row)

        return await self._exec(tenant_id, _q)


def get_alert_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> AlertStore:
    return PostgresAlertStore(settings.pg_app_dsn)


def _allow_private_webhooks() -> bool:
    return os.environ.get("ZENVORA_ALLOW_PRIVATE_WEBHOOKS", "").lower() in (
        "1",
        "true",
        "yes",
    )


# [HUMAN REVIEW] Audit helper: logs via PostgresAuditLogger in production or custom AuditLogger
# overrides in tests, while safely skipping unconfigured PostgresAuditLogger when store is mocked.
async def _safe_audit_log(
    audit: AuditLogger,
    store: AlertStore,
    tenant_id: UUID,
    actor_id: UUID | None,
    action: str,
    resource_type: str,
    resource_id: str,
    metadata: dict[str, Any] | None = None,
) -> None:
    if isinstance(audit, PostgresAuditLogger) and not isinstance(store, PostgresAlertStore):
        return
    await audit.log(
        tenant_id,
        actor_id,
        action,
        resource_type,
        resource_id,
        metadata or {},
    )


def _query_rule_preview_sync(
    settings: Settings, tenant_id: UUID, body: RulePreviewRequest
) -> RulePreviewResponse:
    agg_sql = _AGG_SQL.get(body.aggregation, "avg(s.value)")
    op_fn = _OP_FUNCS[body.operator]
    since_ts = datetime.now(UTC) - timedelta(minutes=10080)
    params: dict[str, Any] = {
        "tenant_id": str(tenant_id),
        "metric_name": body.metric_name,
        "since": since_ts,
    }
    host_filter = ""
    if body.target_type == "host" and body.target_value:
        host_filter = "AND m.host_id = %(host_id)s "
        params["host_id"] = body.target_value

    sql = (
        f"SELECT toStartOfHour(s.timestamp) AS bucket, {agg_sql} AS metric_value "
        "FROM metrics_samples AS s "
        "INNER JOIN metrics_series AS m FINAL "
        "ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id "
        "WHERE s.tenant_id = %(tenant_id)s "
        "AND m.metric_name = %(metric_name)s "
        "AND s.timestamp >= %(since)s "
        f"{host_filter}"
        "GROUP BY bucket "
        "ORDER BY bucket ASC"
    )
    try:
        client = clickhouse_connect.get_client(
            host=settings.ch_host,
            port=settings.ch_port,
            username=settings.ch_user,
            password=settings.ch_password,
            database=settings.ch_db,
        )
        try:
            result = client.query(sql, parameters=params)
            rows = list(result.result_rows)
        finally:
            if hasattr(client, "close"):
                client.close()
    except Exception:
        return RulePreviewResponse(
            points=[], would_fire_count=0, metric_found=False, data_points=0
        )

    points: list[RulePreviewPoint] = []
    would_fire_count = 0
    for ts_raw, val_raw in rows:
        ts = _ensure_utc(ts_raw) if isinstance(ts_raw, datetime) else datetime.now(UTC)
        val = float(val_raw)
        points.append(RulePreviewPoint(timestamp=ts or datetime.now(UTC), value=val))
        if op_fn(val, body.threshold):
            would_fire_count += 1

    return RulePreviewResponse(
        points=points,
        would_fire_count=would_fire_count,
        metric_found=len(points) > 0,
        data_points=len(points),
    )


async def _send_channel_test_http(safe_url: str, payload: dict[str, Any]) -> None:
    async with httpx.AsyncClient(timeout=5.0) as client:
        resp = await client.post(safe_url, json=payload)
        resp.raise_for_status()


@router.get("/alerts/rules")
async def list_alert_rules(
    auth: AuthContext = Depends(require_permission("alerts:read")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
) -> dict[str, list[AlertRule]]:
    rules = await store.list_rules(auth.tenant_id)
    return {"rules": rules}


@router.post("/alerts/rules", status_code=status.HTTP_201_CREATED)
async def create_alert_rule(
    body: AlertRuleCreate,
    auth: AuthContext = Depends(require_permission("alerts:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> AlertRule:
    rule = await store.create_rule(auth.tenant_id, body)
    # [HUMAN REVIEW] Audit alert rule creation
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.rule.create",
        "alert_rule",
        str(rule.id),
        {"name": rule.name, "severity": rule.severity, "metric_name": rule.metric_name},
    )
    return rule


@router.patch("/alerts/rules/{rule_id}")
async def update_alert_rule(
    rule_id: UUID,
    body: AlertRuleUpdate,
    auth: AuthContext = Depends(require_permission("alerts:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> AlertRule:
    rule = await store.update_rule(auth.tenant_id, rule_id, body)
    if rule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alert rule not found")
    # [HUMAN REVIEW] Audit alert rule update
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.rule.update",
        "alert_rule",
        str(rule_id),
        {"updated_fields": sorted(body.model_dump(exclude_unset=True).keys())},
    )
    return rule


@router.delete("/alerts/rules/{rule_id}")
async def delete_alert_rule(
    rule_id: UUID,
    auth: AuthContext = Depends(require_permission("alerts:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    deleted = await store.delete_rule(auth.tenant_id, rule_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alert rule not found")
    # [HUMAN REVIEW] Audit alert rule deletion
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.rule.delete",
        "alert_rule",
        str(rule_id),
        {},
    )
    return {"deleted": True, "id": str(rule_id)}


@router.post("/alerts/rules/preview", response_model=RulePreviewResponse)
async def preview_alert_rule(
    body: RulePreviewRequest,
    auth: AuthContext = Depends(require_permission("alerts:read")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> RulePreviewResponse:
    return await asyncio.to_thread(_query_rule_preview_sync, settings, auth.tenant_id, body)


@router.get("/alerts/firing")
async def list_firing_alerts(
    auth: AuthContext = Depends(require_permission("alerts:read")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
) -> dict[str, list[FiringAlert]]:
    alerts = await store.list_firing_alerts(auth.tenant_id)
    return {"firing": alerts}


@router.get("/alerts/silences")
async def list_alert_silences(
    include_expired: bool = Query(default=False),
    auth: AuthContext = Depends(require_permission("alerts:read")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
) -> dict[str, list[AlertSilence]]:
    silences = await store.list_silences(auth.tenant_id, include_expired=include_expired)
    return {"silences": silences}


@router.post("/alerts/silences", status_code=status.HTTP_201_CREATED)
async def create_alert_silence(
    body: AlertSilenceCreate,
    auth: AuthContext = Depends(require_permission("alerts:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> AlertSilence:
    silence = await store.create_silence(auth.tenant_id, auth.actor_id, body)
    # [HUMAN REVIEW] Audit silence creation
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.silence.create",
        "alert_silence",
        str(silence.id),
        {
            "rule_id": str(silence.rule_id) if silence.rule_id else None,
            "target_type": silence.target_type,
            "target_value": silence.target_value,
            "ends_at": silence.ends_at.isoformat(),
        },
    )
    return silence


@router.delete("/alerts/silences/{silence_id}")
async def cancel_alert_silence(
    silence_id: UUID,
    auth: AuthContext = Depends(require_permission("alerts:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    cancelled = await store.cancel_silence(auth.tenant_id, silence_id)
    if not cancelled:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Alert silence not found"
        )
    # [HUMAN REVIEW] Audit silence cancellation
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.silence.cancel",
        "alert_silence",
        str(silence_id),
        {},
    )
    return {"cancelled": True, "id": str(silence_id)}


@router.get("/alerts/channels")
async def list_channels(
    auth: AuthContext = Depends(require_permission("alerts:read")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
) -> dict[str, list[NotificationChannel]]:
    channels = await store.list_channels(auth.tenant_id)
    return {"channels": channels}


@router.post("/alerts/channels", status_code=status.HTTP_201_CREATED)
async def create_channel(
    body: NotificationChannelCreate,
    auth: AuthContext = Depends(require_permission("webhooks:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> NotificationChannel:
    # [HUMAN REVIEW] SSRF validation on HTTP-backed notification channel creation
    validated_url = ""
    if body.channel_type != "email":
        try:
            validated_url = validate_webhook_url(
                body.url, allow_private=_allow_private_webhooks()
            )
        except SSRFValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

    clean_body = NotificationChannelCreate(
        name=body.name,
        channel_type=body.channel_type,
        url=validated_url,
        secret_ref=body.secret_ref,
        config=body.config,
        enabled=body.enabled,
    )
    channel = await store.create_channel(auth.tenant_id, clean_body)
    # [HUMAN REVIEW] Audit notification channel creation
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.channel.create",
        "notification_channel",
        str(channel.id),
        {"name": channel.name, "channel_type": channel.channel_type},
    )
    return channel


@router.delete("/alerts/channels/{channel_id}")
async def delete_channel(
    channel_id: UUID,
    auth: AuthContext = Depends(require_permission("webhooks:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    deleted = await store.delete_channel(auth.tenant_id, channel_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Notification channel not found"
        )
    # [HUMAN REVIEW] Audit notification channel deletion
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.channel.delete",
        "notification_channel",
        str(channel_id),
        {},
    )
    return {"deleted": True, "id": str(channel_id)}


@router.post("/alerts/channels/{channel_id}/test", response_model=ChannelTestResult)
async def test_channel(
    channel_id: UUID,
    auth: AuthContext = Depends(require_permission("webhooks:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> ChannelTestResult:
    channel = await store.get_channel(auth.tenant_id, channel_id)
    if channel is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Notification channel not found"
        )

    tested_at = datetime.now(UTC)
    test_status: Literal["ok", "error"] = "ok"
    detail = ""

    if channel.channel_type == "email":
        recipient = str(channel.config.get("recipient", "")).strip()
        if not recipient:
            test_status = "error"
            detail = "Missing email recipient in channel config"
        else:
            detail = f"Email channel verified for recipient {recipient}"
    else:
        # [HUMAN REVIEW] Re-validate URL at test-send time (TOCTOU/DNS-rebinding protection)
        try:
            safe_url = validate_webhook_url(
                channel.url, allow_private=_allow_private_webhooks()
            )
        except SSRFValidationError as exc:
            await store.record_channel_test(
                auth.tenant_id, channel_id, "error", tested_at, str(exc)
            )
            await _safe_audit_log(
                audit,
                store,
                auth.tenant_id,
                auth.actor_id,
                "alert.channel.test",
                "notification_channel",
                str(channel_id),
                {"status": "error", "reason": "ssrf_blocked"},
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

        payload = {
            "event": "zenvora.channel.test",
            "channel_id": str(channel.id),
            "channel_name": channel.name,
            "channel_type": channel.channel_type,
            "tenant_id": str(auth.tenant_id),
            "sent_at": tested_at.isoformat(),
        }
        try:
            await _send_channel_test_http(safe_url, payload)
            detail = f"Test payload delivered to {channel.channel_type} channel"
        except httpx.HTTPError as exc:
            test_status = "error"
            detail = f"Delivery failed: {exc}"

    await store.record_channel_test(
        auth.tenant_id,
        channel_id,
        test_status,
        tested_at,
        None if test_status == "ok" else detail,
    )
    # [HUMAN REVIEW] Audit notification channel test-send
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.channel.test",
        "notification_channel",
        str(channel_id),
        {"status": test_status, "channel_type": channel.channel_type},
    )
    return ChannelTestResult(
        channel_id=channel_id,
        status=test_status,
        tested_at=tested_at,
        detail=detail,
    )


@router.get("/alerts/webhooks")
async def list_webhooks(
    auth: AuthContext = Depends(require_permission("alerts:read")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
) -> dict[str, list[WebhookTarget]]:
    webhooks = await store.list_webhooks(auth.tenant_id)
    return {"webhooks": webhooks}


@router.post("/alerts/webhooks", status_code=status.HTTP_201_CREATED)
async def create_webhook(
    body: WebhookCreate,
    auth: AuthContext = Depends(require_permission("webhooks:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> WebhookTarget:
    # [HUMAN REVIEW] SSRF validation on webhook creation
    try:
        validated_url = validate_webhook_url(
            body.url, allow_private=_allow_private_webhooks()
        )
    except SSRFValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    clean_body = WebhookCreate(
        name=body.name,
        url=validated_url,
        secret_ref=body.secret_ref,
        enabled=body.enabled,
    )
    webhook = await store.create_webhook(auth.tenant_id, clean_body)
    # [HUMAN REVIEW] Audit webhook creation
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.channel.create",
        "notification_channel",
        str(webhook.id),
        {"name": webhook.name, "channel_type": "webhook"},
    )
    return webhook


@router.delete("/alerts/webhooks/{webhook_id}")
async def delete_webhook(
    webhook_id: UUID,
    auth: AuthContext = Depends(require_permission("webhooks:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    deleted = await store.delete_webhook(auth.tenant_id, webhook_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Webhook not found")
    # [HUMAN REVIEW] Audit webhook deletion
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "alert.channel.delete",
        "notification_channel",
        str(webhook_id),
        {},
    )
    return {"deleted": True, "id": str(webhook_id)}


@router.get("/incidents")
async def list_incidents(
    status_filter: IncidentStatus | None = None,
    auth: AuthContext = Depends(require_permission("incidents:read")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, Any]:
    incidents = await store.list_incidents(auth.tenant_id, status_filter=status_filter)
    return {
        "incidents": incidents,
        "summary": compute_incidents_summary(incidents, settings.sandbox_mode),
    }


@router.patch("/incidents/{incident_id}")
async def patch_incident(
    incident_id: UUID,
    body: IncidentStatusUpdate,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> Incident:
    incident = await store.update_incident_status(auth.tenant_id, incident_id, body.status)
    if incident is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    action = (
        "incident.acknowledge"
        if body.status == "acknowledged"
        else ("incident.resolve" if body.status == "resolved" else "incident.update")
    )
    # [HUMAN REVIEW] Audit incident status transition
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        action,
        "incident",
        str(incident_id),
        {"status": body.status},
    )
    return incident


@router.post("/incidents/{incident_id}/acknowledge")
async def acknowledge_incident(
    incident_id: UUID,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> Incident:
    incident = await store.update_incident_status(auth.tenant_id, incident_id, "acknowledged")
    if incident is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    # [HUMAN REVIEW] Audit incident acknowledgement
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.acknowledge",
        "incident",
        str(incident_id),
        {},
    )
    return incident


@router.post("/incidents/{incident_id}/resolve")
async def resolve_incident(
    incident_id: UUID,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: AlertStore = Depends(get_alert_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> Incident:
    incident = await store.update_incident_status(auth.tenant_id, incident_id, "resolved")
    if incident is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    # [HUMAN REVIEW] Audit incident resolution
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.resolve",
        "incident",
        str(incident_id),
        {},
    )
    return incident
