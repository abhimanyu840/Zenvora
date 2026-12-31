"""Phase 34 (U13: Dashboards and Reports) FastAPI router.

[HUMAN REVIEW] Security-sensitive multi-tenant router:
- Enforces RBAC permissions (dashboards:*, saved_views:*, reports:*) and
  private/team/workspace visibility checks in addition to Postgres FORCE RLS.
- Mints copy-once SHA-256 hashed NOC kiosk tokens (`hbk_...`) and authenticates
  `/api/v1/kiosk/dashboards/{dashboard_id}` exclusively via `X-Kiosk-Token` header
  (never query-string tokens), resolved via `resolve_kiosk_token(TEXT)` and strictly
  scoped to a single dashboard + tenant.
- Generates 100% offline PDF-1.4 and formula-safe CSV reports capped at 2 MiB.
- Emits immutable `PostgresAuditLogger` entries for sharing/visibility changes,
  version restores, kiosk token lifecycle, and report mutations/runs.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol, TypeVar
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.dashboard_query import (
    MAX_WIDGETS_PER_DASHBOARD,
    DashboardBatchQueryRequest,
    DashboardQueryLimitError,
    TenantConcurrencyLimiter,
    TenantQueryCache,
    default_concurrency_limiter,
    default_query_cache,
    execute_dashboard_batch_query,
)
from app.pdf_writer import (
    MAX_REPORT_BYTES,
    PdfTableSection,
    build_csv_bytes,
    build_offline_pdf,
)
from app.rbac import require_permission
from app.routers.promql import PromQLClient, get_promql_client
from app.service_health_math import compute_capacity_forecast, compute_error_budget

router = APIRouter(tags=["dashboards"])

_T = TypeVar("_T")

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_FILENAME_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")

MAX_VERSION_HISTORY_LIMIT = 50
MAX_REPORT_RECIPIENTS = 50

WidgetType = Literal[
    "chart",
    "table",
    "number",
    "health_list",
    "problem_list",
    "text",
    "gauge",
    "bar_gauge",
    "alerts_list",
    "logs_panel",
    "slo_panel",
    "heatmap",
    "status_grid",
]
KIOSK_EXCLUDED_WIDGET_TYPES: frozenset[str] = frozenset(
    {"alerts_list", "logs_panel", "slo_panel"}
)
_LEGACY_WIDGET_TYPE_ALIASES: dict[str, str] = {
    "timeseries": "chart",
    "stat": "number",
}
DashboardVisibility = Literal["private", "team", "workspace"]
DashboardTimeRange = Literal["15m", "1h", "6h", "24h", "7d"]
SavedViewScope = Literal["servers", "logs", "problems", "metrics"]
SavedViewVisibility = Literal["private", "team", "workspace"]
ReportType = Literal["weekly_health", "sla_slo", "top_problems", "capacity"]
ReportFormat = Literal["pdf", "csv"]
ReportCadence = Literal["daily", "weekly", "monthly"]

_CADENCE_CRON_DEFAULTS: dict[str, str] = {
    "daily": "0 8 * * *",
    "weekly": "0 8 * * 1",
    "monthly": "0 8 1 * *",
}


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def _now_utc() -> datetime:
    return datetime.now(UTC)


def _compute_next_run(cadence: str, from_dt: datetime | None = None) -> datetime:
    base = from_dt or _now_utc()
    if cadence == "daily":
        return base + timedelta(days=1)
    if cadence == "monthly":
        return base + timedelta(days=30)
    return base + timedelta(days=7)


def _safe_filename(name: str, run_id: str, fmt: str) -> str:
    slug = _FILENAME_SAFE_RE.sub("-", name.strip().lower()).strip("-.") or "report"
    slug = slug[:48]
    ext = "pdf" if fmt == "pdf" else "csv"
    return f"{slug}-{run_id[:8]}.{ext}"


# ---------------------------------------------------------------------------
# Built-in Dashboard Templates (U13-02)
# ---------------------------------------------------------------------------


class DashboardWidgetPayload(BaseModel):
    id: str = Field(default_factory=lambda: f"w-{uuid4().hex[:8]}", min_length=1, max_length=64)
    type: WidgetType
    title: str = Field(min_length=1, max_length=120)
    x: int = Field(default=0, ge=0, le=11)
    y: int = Field(default=0, ge=0, le=200)
    w: int = Field(default=6, ge=3, le=12)
    h: int = Field(default=3, ge=2, le=6)
    config: dict[str, Any] = Field(default_factory=dict)


class DashboardTemplateItem(BaseModel):
    key: str
    name: str
    description: str
    time_range: DashboardTimeRange = "1h"
    variables: dict[str, str] = Field(default_factory=lambda: {"host": "", "group": ""})
    widgets: list[DashboardWidgetPayload]


DASHBOARD_TEMPLATES: tuple[DashboardTemplateItem, ...] = (
    DashboardTemplateItem(
        key="fleet_overview",
        name="Fleet Overview",
        description=(
            "Demo-ready fleet overview with CPU/memory grouped by host_id, Top N hottest "
            "servers, disk utilization, host health, and active problems."
        ),
        time_range="1h",
        variables={"host": "", "group": ""},
        widgets=[
            DashboardWidgetPayload(
                id="fleet-hosts-online",
                type="number",
                title="Online servers",
                x=0,
                y=0,
                w=3,
                h=2,
                config={"kpiKey": "online_hosts", "unit": "hosts"},
            ),
            DashboardWidgetPayload(
                id="fleet-open-problems",
                type="number",
                title="Open problems",
                x=3,
                y=0,
                w=3,
                h=2,
                config={"kpiKey": "open_incidents"},
            ),
            DashboardWidgetPayload(
                id="fleet-cpu-avg",
                type="number",
                title="Fleet CPU avg",
                x=6,
                y=0,
                w=3,
                h=2,
                config={
                    "kpiKey": "metric_latest",
                    "metricName": "system.cpu.utilization",
                    "aggregation": "avg",
                    "unit": "%",
                },
            ),
            DashboardWidgetPayload(
                id="fleet-mem-avg",
                type="number",
                title="Fleet memory avg",
                x=9,
                y=0,
                w=3,
                h=2,
                config={
                    "kpiKey": "metric_latest",
                    "metricName": "system.memory.utilization",
                    "aggregation": "avg",
                    "unit": "%",
                },
            ),
            DashboardWidgetPayload(
                id="fleet-cpu-by-host",
                type="chart",
                title="CPU utilization by host",
                x=0,
                y=2,
                w=8,
                h=4,
                config={
                    "metricName": "system.cpu.utilization",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.cpu.utilization",
                            "aggregation": "avg",
                            "splitBy": "host_id",
                        }
                    ],
                    "splitBy": "host_id",
                    "chartStyle": "line",
                    "unit": "%",
                    "topN": {"n": 10, "by": "max"},
                    "thresholds": [
                        {"value": 80, "label": "Warn", "severity": "warn"},
                        {"value": 95, "label": "Crit", "severity": "crit"},
                    ],
                },
            ),
            DashboardWidgetPayload(
                id="fleet-top-cpu-bars",
                type="chart",
                title="Top 10 servers by CPU",
                x=8,
                y=2,
                w=4,
                h=4,
                config={
                    "metricName": "system.cpu.utilization",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.cpu.utilization",
                            "aggregation": "max",
                            "splitBy": "host_id",
                        }
                    ],
                    "splitBy": "host_id",
                    "chartStyle": "top_n",
                    "unit": "%",
                    "topN": {"n": 10, "by": "max"},
                    "thresholds": [{"value": 85, "label": "High", "severity": "warn"}],
                },
            ),
            DashboardWidgetPayload(
                id="fleet-mem-by-host",
                type="chart",
                title="Memory utilization by host",
                x=0,
                y=6,
                w=6,
                h=3,
                config={
                    "metricName": "system.memory.utilization",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.memory.utilization",
                            "aggregation": "avg",
                            "splitBy": "host_id",
                        }
                    ],
                    "splitBy": "host_id",
                    "chartStyle": "area",
                    "unit": "%",
                    "topN": {"n": 10, "by": "max"},
                },
            ),
            DashboardWidgetPayload(
                id="fleet-disk-by-host",
                type="chart",
                title="Disk utilization by host",
                x=6,
                y=6,
                w=6,
                h=3,
                config={
                    "metricName": "system.disk.utilization",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.disk.utilization",
                            "aggregation": "max",
                            "splitBy": "host_id",
                        }
                    ],
                    "splitBy": "host_id",
                    "chartStyle": "line",
                    "unit": "%",
                    "topN": {"n": 10, "by": "max"},
                    "thresholds": [{"value": 85, "label": "Disk warn", "severity": "warn"}],
                },
            ),
            DashboardWidgetPayload(
                id="fleet-health-list",
                type="health_list",
                title="Host health status",
                x=0,
                y=9,
                w=6,
                h=3,
                config={"limit": 10},
            ),
            DashboardWidgetPayload(
                id="fleet-problems",
                type="problem_list",
                title="Active fleet problems",
                x=6,
                y=9,
                w=6,
                h=3,
                config={"limit": 10},
            ),
        ],
    ),
    DashboardTemplateItem(
        key="server_detail",
        name="Server Detail",
        description=(
            "Single-server drill-down scoped by $host_id covering CPU, memory, load 1m, "
            "disk capacity, network throughput, and active host problems."
        ),
        time_range="1h",
        variables={"host_id": "", "host": "", "group": ""},
        widgets=[
            DashboardWidgetPayload(
                id="srv-cpu-kpi",
                type="number",
                title="CPU utilization",
                x=0,
                y=0,
                w=3,
                h=2,
                config={
                    "kpiKey": "metric_latest",
                    "metricName": "system.cpu.utilization",
                    "aggregation": "avg",
                    "unit": "%",
                },
            ),
            DashboardWidgetPayload(
                id="srv-mem-kpi",
                type="number",
                title="Memory utilization",
                x=3,
                y=0,
                w=3,
                h=2,
                config={
                    "kpiKey": "metric_latest",
                    "metricName": "system.memory.utilization",
                    "aggregation": "avg",
                    "unit": "%",
                },
            ),
            DashboardWidgetPayload(
                id="srv-load-kpi",
                type="number",
                title="Load average (1m)",
                x=6,
                y=0,
                w=3,
                h=2,
                config={
                    "kpiKey": "metric_latest",
                    "metricName": "system.load.1m",
                    "aggregation": "avg",
                    "unit": "",
                },
            ),
            DashboardWidgetPayload(
                id="srv-disk-free-kpi",
                type="number",
                title="Disk free bytes",
                x=9,
                y=0,
                w=3,
                h=2,
                config={
                    "kpiKey": "metric_latest",
                    "metricName": "system.disk.free_bytes",
                    "aggregation": "min",
                    "unit": "B",
                },
            ),
            DashboardWidgetPayload(
                id="srv-cpu-mem-chart",
                type="chart",
                title="CPU & memory utilization ($host_id)",
                x=0,
                y=2,
                w=6,
                h=4,
                config={
                    "metricName": "system.cpu.utilization",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.cpu.utilization",
                            "aggregation": "avg",
                            "label": "CPU %",
                        },
                        {
                            "id": "B",
                            "metricName": "system.memory.utilization",
                            "aggregation": "avg",
                            "label": "Memory %",
                        },
                    ],
                    "chartStyle": "area",
                    "unit": "%",
                    "thresholds": [{"value": 85, "label": "High", "severity": "warn"}],
                },
            ),
            DashboardWidgetPayload(
                id="srv-net-chart",
                type="chart",
                title="Network throughput Rx / Tx ($host_id)",
                x=6,
                y=2,
                w=6,
                h=4,
                config={
                    "metricName": "system.network.rx_bytes_per_sec",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.network.rx_bytes_per_sec",
                            "aggregation": "avg",
                            "label": "Rx bytes/s",
                        },
                        {
                            "id": "B",
                            "metricName": "system.network.tx_bytes_per_sec",
                            "aggregation": "avg",
                            "label": "Tx bytes/s",
                        },
                    ],
                    "chartStyle": "line",
                    "unit": "bytes/s",
                },
            ),
            DashboardWidgetPayload(
                id="srv-disk-chart",
                type="chart",
                title="Disk utilization ($host_id)",
                x=0,
                y=6,
                w=6,
                h=3,
                config={
                    "metricName": "system.disk.utilization",
                    "chartStyle": "line",
                    "unit": "%",
                    "thresholds": [{"value": 90, "label": "Crit", "severity": "crit"}],
                },
            ),
            DashboardWidgetPayload(
                id="srv-problems",
                type="problem_list",
                title="Problems on $host_id",
                x=6,
                y=6,
                w=6,
                h=3,
                config={"limit": 8},
            ),
        ],
    ),
    DashboardTemplateItem(
        key="problems_alerts",
        name="Problems & Alerts",
        description=(
            "Operational triage dashboard combining active problems, firing alert rules, "
            "CPU pressure by host, and incident runbook guidance."
        ),
        time_range="1h",
        variables={"host": "", "group": ""},
        widgets=[
            DashboardWidgetPayload(
                id="pa-open-problems",
                type="number",
                title="Open problems",
                x=0,
                y=0,
                w=4,
                h=2,
                config={"kpiKey": "open_incidents"},
            ),
            DashboardWidgetPayload(
                id="pa-firing-rules",
                type="number",
                title="Firing alert rules",
                x=4,
                y=0,
                w=4,
                h=2,
                config={"kpiKey": "firing_rules"},
            ),
            DashboardWidgetPayload(
                id="pa-online-hosts",
                type="number",
                title="Online servers",
                x=8,
                y=0,
                w=4,
                h=2,
                config={"kpiKey": "online_hosts", "unit": "hosts"},
            ),
            DashboardWidgetPayload(
                id="pa-problem-list",
                type="problem_list",
                title="Active problems",
                x=0,
                y=2,
                w=7,
                h=4,
                config={"limit": 12},
            ),
            DashboardWidgetPayload(
                id="pa-runbook",
                type="text",
                title="Triage runbook",
                x=7,
                y=2,
                w=5,
                h=4,
                config={
                    "markdown": (
                        "## Incident triage\n"
                        "- Check **Top 10 servers by CPU** on Fleet Overview.\n"
                        "- Open **Server Detail** with `$host_id` to inspect CPU, memory, "
                        "load, disk, and network.\n"
                        "- Verify root-cause evidence before acknowledging or escalating."
                    )
                },
            ),
            DashboardWidgetPayload(
                id="pa-cpu-pressure",
                type="chart",
                title="Fleet CPU pressure (Top 10 by host)",
                x=0,
                y=6,
                w=7,
                h=3,
                config={
                    "metricName": "system.cpu.utilization",
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.cpu.utilization",
                            "aggregation": "max",
                            "splitBy": "host_id",
                        }
                    ],
                    "splitBy": "host_id",
                    "chartStyle": "line",
                    "unit": "%",
                    "topN": {"n": 10, "by": "max"},
                    "thresholds": [
                        {"value": 80, "label": "Warn", "severity": "warn"},
                        {"value": 95, "label": "Crit", "severity": "crit"},
                    ],
                },
            ),
            DashboardWidgetPayload(
                id="pa-problems-table",
                type="table",
                title="Problem summary table",
                x=7,
                y=6,
                w=5,
                h=3,
                config={"dataSource": "problems", "limit": 15},
            ),
        ],
    ),
)

_TEMPLATE_BY_KEY: dict[str, DashboardTemplateItem] = {t.key: t for t in DASHBOARD_TEMPLATES}


# ---------------------------------------------------------------------------
# Pydantic Request & Response Models
# ---------------------------------------------------------------------------


MAX_VARIABLES_PER_DASHBOARD = 20
_VARIABLE_KEY_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]{0,63}$")


def _normalize_variables(raw: dict[str, str] | None) -> dict[str, str]:
    src = raw or {}
    out: dict[str, str] = {
        "host": str(src.get("host", "") or "").strip()[:128],
        "group": str(src.get("group", "") or "").strip()[:128],
    }
    for raw_key, raw_val in src.items():
        key = str(raw_key)
        if key in out:
            continue
        if not _VARIABLE_KEY_RE.fullmatch(key):
            continue
        if len(out) >= MAX_VARIABLES_PER_DASHBOARD:
            break
        out[key] = str(raw_val or "").strip()[:128]
    return out


class DashboardCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    template_key: str | None = Field(default=None, max_length=128)
    template_version: str | None = Field(default=None, max_length=64)
    znv_id: str | None = Field(default=None, max_length=128)
    visibility: DashboardVisibility = "workspace"
    team_id: UUID | None = None
    time_range: DashboardTimeRange = "1h"
    variables: dict[str, str] = Field(default_factory=lambda: {"host": "", "group": ""})
    widgets: list[DashboardWidgetPayload] = Field(
        default_factory=list, max_length=MAX_WIDGETS_PER_DASHBOARD
    )

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Dashboard name cannot be blank")
        return cleaned


class DashboardUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    template_version: str | None = Field(default=None, max_length=64)
    visibility: DashboardVisibility = "workspace"
    team_id: UUID | None = None
    time_range: DashboardTimeRange = "1h"
    variables: dict[str, str] = Field(default_factory=lambda: {"host": "", "group": ""})
    widgets: list[DashboardWidgetPayload] = Field(
        default_factory=list, max_length=MAX_WIDGETS_PER_DASHBOARD
    )
    change_summary: str = Field(default="", max_length=256)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Dashboard name cannot be blank")
        return cleaned


class DashboardDuplicateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    visibility: DashboardVisibility | None = None
    team_id: UUID | None = None


class DashboardItem(BaseModel):
    id: str
    tenant_id: str
    name: str
    description: str = ""
    template_key: str | None = None
    template_version: str | None = None
    znv_id: str | None = None
    visibility: DashboardVisibility = "workspace"
    team_id: str | None = None
    owner_id: str | None = None
    owner_label: str = ""
    time_range: DashboardTimeRange = "1h"
    variables: dict[str, str] = Field(default_factory=lambda: {"host": "", "group": ""})
    widgets: list[dict[str, Any]] = Field(default_factory=list)
    current_version: int = 1
    schema_version: int = 1
    created_at: str | None = None
    updated_at: str | None = None


def upgrade_widget_v1_to_v2(widget: dict[str, Any]) -> dict[str, Any]:
    """Pure, non-mutating v1 -> v2 widget upgrader (maps legacy type aliases)."""
    upgraded = dict(widget)
    raw_type = upgraded.get("type")
    if isinstance(raw_type, str) and raw_type in _LEGACY_WIDGET_TYPE_ALIASES:
        upgraded["type"] = _LEGACY_WIDGET_TYPE_ALIASES[raw_type]
    if isinstance(upgraded.get("config"), dict):
        upgraded["config"] = dict(upgraded["config"])
    return upgraded


def upgrade_v1_to_v2(dashboard: DashboardItem) -> DashboardItem:
    """Pure, non-mutating v1 -> v2 read-time dashboard upgrader.

    Maps legacy ``timeseries`` -> ``chart`` and ``stat`` -> ``number`` without
    mutating the input model or writing back to PostgreSQL on read.
    """
    upgraded_widgets = [
        upgrade_widget_v1_to_v2(w) if isinstance(w, dict) else w for w in dashboard.widgets
    ]
    return dashboard.model_copy(
        update={
            "schema_version": 2 if dashboard.schema_version <= 1 else dashboard.schema_version,
            "variables": dict(dashboard.variables),
            "widgets": upgraded_widgets,
        }
    )


class DashboardVersionItem(BaseModel):
    id: str
    dashboard_id: str
    version_number: int
    name: str
    description: str = ""
    time_range: DashboardTimeRange = "1h"
    variables: dict[str, str] = Field(default_factory=dict)
    widgets: list[dict[str, Any]] = Field(default_factory=list)
    change_summary: str = ""
    created_by: str | None = None
    created_by_label: str = ""
    created_at: str | None = None


class DashboardTeamItem(BaseModel):
    id: str
    name: str


class KioskTokenCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    ttl_days: int = Field(default=30, ge=1, le=365)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Kiosk token name cannot be blank")
        return cleaned


class KioskTokenMeta(BaseModel):
    id: str
    dashboard_id: str
    name: str
    token_prefix: str
    expires_at: str
    revoked_at: str | None = None
    last_used_at: str | None = None
    created_by: str | None = None
    created_at: str | None = None


@dataclass(frozen=True)
class KioskAuthContext:
    token_id: UUID
    tenant_id: UUID
    dashboard_id: UUID
    expires_at: datetime


class SavedViewCreateRequest(BaseModel):
    scope: SavedViewScope
    name: str = Field(min_length=1, max_length=120)
    filters: dict[str, Any] = Field(default_factory=dict)
    pinned_nav: bool = False
    pinned_home: bool = False
    visibility: SavedViewVisibility = "private"
    shared_team_ids: list[str] = Field(default_factory=list)
    permission_level: Literal["view", "edit"] = "view"

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Saved view name cannot be blank")
        return cleaned


class SavedViewPatchRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    filters: dict[str, Any] | None = None
    pinned_nav: bool | None = None
    pinned_home: bool | None = None
    visibility: SavedViewVisibility | None = None
    shared_team_ids: list[str] | None = None
    permission_level: Literal["view", "edit"] | None = None

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Saved view name cannot be blank")
        return cleaned


class SavedViewItem(BaseModel):
    id: str
    scope: SavedViewScope
    name: str
    filters: dict[str, Any] = Field(default_factory=dict)
    pinned_nav: bool = False
    pinned_home: bool = False
    visibility: SavedViewVisibility = "private"
    shared_team_ids: list[str] = Field(default_factory=list)
    permission_level: Literal["view", "edit"] = "view"
    owner_id: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ReportCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    report_type: ReportType
    format: ReportFormat = "pdf"
    cadence: ReportCadence = "weekly"
    schedule_cron: str | None = Field(default=None, max_length=64)
    recipients: list[str] = Field(default_factory=list, max_length=MAX_REPORT_RECIPIENTS)
    filters: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Report name cannot be blank")
        return cleaned

    @field_validator("recipients")
    @classmethod
    def _validate_recipients(cls, v: list[str]) -> list[str]:
        if len(v) > MAX_REPORT_RECIPIENTS:
            raise ValueError(f"At most {MAX_REPORT_RECIPIENTS} recipients are allowed")
        cleaned: list[str] = []
        for raw in v:
            addr = raw.strip().lower()
            if not _EMAIL_RE.match(addr):
                raise ValueError(f"Invalid recipient email: {raw}")
            if addr not in cleaned:
                cleaned.append(addr)
        return cleaned


class ReportUpdateRequest(ReportCreateRequest):
    pass


class ScheduledReportItem(BaseModel):
    id: str
    tenant_id: str
    name: str
    report_type: ReportType
    format: ReportFormat
    cadence: ReportCadence
    schedule_cron: str
    recipients: list[str] = Field(default_factory=list)
    filters: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True
    last_run_at: str | None = None
    next_run_at: str | None = None
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ReportRunItem(BaseModel):
    id: str
    report_id: str
    report_type: str
    format: ReportFormat
    status: Literal["completed", "failed"] = "completed"
    row_count: int = 0
    byte_size: int = 0
    summary: dict[str, Any] = Field(default_factory=dict)
    error_message: str | None = None
    triggered_by: str | None = None
    created_at: str | None = None


@dataclass(frozen=True)
class ReportArtifactDownload:
    run_id: str
    report_name: str
    format: ReportFormat
    artifact_bytes: bytes


@dataclass(frozen=True)
class TenantTelemetrySnapshot:
    workspace_name: str
    hosts: list[dict[str, Any]]
    incidents: list[dict[str, Any]]
    alert_rules_total: int
    alert_rules_enabled: int
    slo_evaluations: list[dict[str, Any]] = field(default_factory=list)
    capacity_forecasts: list[dict[str, Any]] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Visibility Helpers (U13-03) [HUMAN REVIEW]
# ---------------------------------------------------------------------------


def _can_view_dashboard(
    auth: AuthContext,
    dashboard: DashboardItem,
    user_teams: set[str],
) -> bool:
    """[HUMAN REVIEW] Enforce private/team/workspace dashboard read visibility."""
    role = auth.role.lower()
    if role == "admin":
        return True
    if dashboard.visibility == "workspace":
        return True
    if dashboard.visibility == "private":
        return (
            auth.actor_id is not None
            and dashboard.owner_id is not None
            and str(dashboard.owner_id) == str(auth.actor_id)
        )
    if dashboard.visibility == "team":
        if (
            auth.actor_id is not None
            and dashboard.owner_id is not None
            and str(dashboard.owner_id) == str(auth.actor_id)
        ):
            return True
        if dashboard.team_id and dashboard.team_id in user_teams:
            return True
        return False
    return False


def _can_edit_dashboard(
    auth: AuthContext,
    dashboard: DashboardItem,
    user_teams: set[str],
) -> bool:
    """[HUMAN REVIEW] Enforce private/team/workspace dashboard write visibility."""
    role = auth.role.lower()
    if role not in {"operator", "admin"}:
        return False
    if role == "admin":
        return True
    if dashboard.visibility == "private":
        return (
            auth.actor_id is not None
            and dashboard.owner_id is not None
            and str(dashboard.owner_id) == str(auth.actor_id)
        )
    if dashboard.visibility == "team":
        if (
            auth.actor_id is not None
            and dashboard.owner_id is not None
            and str(dashboard.owner_id) == str(auth.actor_id)
        ):
            return True
        return bool(dashboard.team_id and dashboard.team_id in user_teams)
    return True


def _can_manage_saved_view(auth: AuthContext, view: SavedViewItem) -> bool:
    if auth.role.lower() == "admin":
        return True
    if (
        auth.actor_id is not None
        and view.owner_id is not None
        and str(view.owner_id) == str(auth.actor_id)
    ):
        return True
    if view.visibility == "team" and view.permission_level == "edit":
        user_teams = set(getattr(auth, "team_ids", []) or [])
        return bool(set(view.shared_team_ids) & user_teams)
    return False


# ---------------------------------------------------------------------------
# Offline Report Content Builder (U13-05)
# ---------------------------------------------------------------------------


def _fmt_pct(val: Any) -> str:
    if val is None:
        return "n/a"
    try:
        return f"{float(val):.1f}%"
    except (TypeError, ValueError):
        return "n/a"


def _capacity_status(cpu: Any, mem: Any, disk: Any) -> str:
    vals: list[float] = []
    for v in (cpu, mem, disk):
        if v is not None:
            try:
                vals.append(float(v))
            except (TypeError, ValueError):
                pass
    if not vals:
        return "n/a"
    peak = max(vals)
    if peak >= 90.0:
        return "critical (>=90%)"
    if peak >= 80.0:
        return "warning (>=80%)"
    return "normal"


def _format_slo_row(
    item: Mapping[str, Any],
) -> tuple[tuple[str, str, str, str, str, str, str], str]:
    slo_meta = item.get("slo") if isinstance(item.get("slo"), Mapping) else {}
    service_name = str(slo_meta.get("service_name") or item.get("service_name") or "n/a")
    slo_name = str(slo_meta.get("name") or item.get("slo_name") or item.get("name") or "n/a")

    target_raw = (
        slo_meta.get("target_pct")
        if slo_meta.get("target_pct") is not None
        else item.get("target_pct")
    )
    observed_raw = item.get("observed_pct")

    target_val: float | None = None
    if target_raw is not None:
        try:
            target_val = float(target_raw)
        except (TypeError, ValueError):
            target_val = None

    observed_val: float | None = None
    if observed_raw is not None:
        try:
            observed_val = float(observed_raw)
        except (TypeError, ValueError):
            observed_val = None

    budget_rem_raw = item.get("error_budget_remaining_pct")
    burn_raw = item.get("burn_rate")
    status_raw = item.get("status")

    if target_val is not None and (
        budget_rem_raw is None or burn_raw is None or status_raw is None
    ):
        computed = compute_error_budget(target_val, observed_val)
        if budget_rem_raw is None:
            budget_rem_raw = computed.error_budget_remaining_pct
        if burn_raw is None:
            burn_raw = computed.burn_rate
        if status_raw is None:
            status_raw = computed.status

    target_str = f"{target_val:.2f}%" if target_val is not None else "n/a"
    observed_str = f"{observed_val:.2f}%" if observed_val is not None else "n/a"
    try:
        budget_str = f"{float(budget_rem_raw):.1f}%" if budget_rem_raw is not None else "n/a"
    except (TypeError, ValueError):
        budget_str = "n/a"
    try:
        burn_str = f"{float(burn_raw):.2f}x" if burn_raw is not None else "n/a"
    except (TypeError, ValueError):
        burn_str = "n/a"
    status_str = str(status_raw or "no_data")

    row = (
        service_name,
        slo_name,
        target_str,
        observed_str,
        budget_str,
        burn_str,
        status_str,
    )
    return row, status_str


def _format_capacity_forecast_row(
    item: Mapping[str, Any],
) -> tuple[str, str, str, str, str]:
    raw_points = item.get("points")
    if (
        isinstance(raw_points, (list, tuple))
        and item.get("status") is None
        and item.get("days_to_full") is None
    ):
        fc = compute_capacity_forecast(raw_points)
        data: Mapping[str, Any] = fc.model_dump()
    else:
        data = item

    host_label = str(item.get("hostname") or data.get("host_id") or item.get("host_id") or "n/a")
    current_str = _fmt_pct(data.get("current_pct"))

    days_raw = data.get("days_to_full")
    low_raw = data.get("days_to_full_low")
    high_raw = data.get("days_to_full_high")
    status_str = str(data.get("status") or ("insufficient_data" if days_raw is None else "ok"))

    if days_raw is None:
        days_str = "Not enough data"
        range_str = "n/a"
    else:
        try:
            days_val = float(days_raw)
            days_str = "0.0 days" if days_val == 0.0 else f"~{days_val:.1f} days"
        except (TypeError, ValueError):
            days_str = "Not enough data"
        if low_raw is not None and high_raw is not None:
            try:
                range_str = f"{float(low_raw):.1f}-{float(high_raw):.1f} days"
            except (TypeError, ValueError):
                range_str = "n/a"
        else:
            range_str = "n/a"

    return (host_label, current_str, days_str, range_str, status_str)


def _build_report_artifact(
    report: ScheduledReportItem,
    snapshot: TenantTelemetrySnapshot,
    generated_at: datetime,
) -> tuple[bytes, int, dict[str, Any]]:
    """Render offline PDF-1.4 or formula-safe CSV bytes for all 4 U13-05 report types."""
    hosts = snapshot.hosts
    incidents = snapshot.incidents
    total_hosts = len(hosts)
    online_hosts = sum(
        1 for h in hosts if str(h.get("status", "")).lower() in {"online", "up", "healthy"}
    )
    offline_hosts = sum(
        1 for h in hosts if str(h.get("status", "")).lower() in {"offline", "down", "unreachable"}
    )
    open_incidents = [
        inc for inc in incidents if str(inc.get("status", "")).lower() not in {"resolved", "closed"}
    ]

    summary: dict[str, Any] = {
        "report_type": report.report_type,
        "workspace": snapshot.workspace_name,
        "total_hosts": total_hosts,
        "online_hosts": online_hosts,
        "open_problems": len(open_incidents),
    }
    row_count_total: int | None = None

    if report.report_type == "weekly_health":
        title = f"Weekly Health Report - {report.name}"
        summary_pairs = [
            ("Total Hosts", str(total_hosts)),
            ("Online Hosts", str(online_hosts)),
            ("Offline Hosts", str(offline_hosts)),
            ("Open Problems", str(len(open_incidents))),
            (
                "Alert Rules",
                f"{snapshot.alert_rules_enabled} enabled / {snapshot.alert_rules_total} total",
            ),
        ]
        headers = ("Hostname", "Status", "OS", "CPU %", "Memory %", "Last Seen")
        rows = tuple(
            (
                str(h.get("hostname", "")),
                str(h.get("status", "unknown")),
                str(h.get("os", "n/a")),
                _fmt_pct(h.get("cpu_pct")),
                _fmt_pct(h.get("memory_pct")),
                str(h.get("last_seen", "n/a")),
            )
            for h in hosts
        )
        sections = (
            PdfTableSection(
                heading="Fleet Host Health",
                headers=headers,
                rows=rows,
                notes=("Generated from live workspace host inventory and alert rules.",),
            ),
        )
        csv_comments = (
            f"Report: {title}",
            f"Workspace: {snapshot.workspace_name}",
            f"Generated: {generated_at.astimezone(UTC).isoformat()}",
        )

    elif report.report_type == "sla_slo":
        title = f"SLA / SLO Availability Report - {report.name}"
        if total_hosts > 0:
            avail_pct = round((online_hosts / total_hosts) * 100.0, 2)
            avail_text = f"{avail_pct:.2f}% ({online_hosts}/{total_hosts} hosts online)"
            summary["observed_availability_pct"] = avail_pct
        else:
            avail_text = "n/a — no hosts reporting"
            summary["observed_availability_pct"] = None

        host_headers = ("Hostname", "Status", "Observed Availability", "Last Seen")
        host_rows = tuple(
            (
                str(h.get("hostname", "")),
                str(h.get("status", "unknown")),
                "100.00%"
                if str(h.get("status", "")).lower() in {"online", "up", "healthy"}
                else "0.00%",
                str(h.get("last_seen", "n/a")),
            )
            for h in hosts
        )

        slo_headers = (
            "Service",
            "SLO",
            "Target %",
            "Observed %",
            "Budget Remaining %",
            "Burn Rate",
            "Status",
        )
        slo_formatted = [_format_slo_row(item) for item in snapshot.slo_evaluations]
        slo_rows = tuple(row for row, _ in slo_formatted)
        slo_statuses = [st for _, st in slo_formatted]

        if slo_rows:
            slo_breached = sum(1 for st in slo_statuses if st == "breached")
            slo_healthy = sum(1 for st in slo_statuses if st == "healthy")
            slo_note = f"Evaluated {len(slo_rows)} Service SLO(s) from live telemetry."
            summary["slo_count"] = len(slo_rows)
            summary["slos_healthy"] = slo_healthy
            summary["slos_breached"] = slo_breached
            summary["slo_note"] = slo_note
            summary_pairs = [
                ("Observed Host Availability", avail_text),
                ("Active Hosts", str(total_hosts)),
                ("Online Hosts", str(online_hosts)),
                ("Open Incidents", str(len(open_incidents))),
                ("Service SLOs Evaluated", str(len(slo_rows))),
                ("SLOs Breached", str(slo_breached)),
            ]
            sections = (
                PdfTableSection(
                    heading="Service SLO Compliance",
                    headers=slo_headers,
                    rows=slo_rows,
                    notes=(
                        slo_note,
                        "Missing telemetry buckets or unevaluated SLOs appear as n/a.",
                    ),
                ),
                PdfTableSection(
                    heading="Host Availability Breakdown",
                    headers=host_headers,
                    rows=host_rows,
                    notes=(f"Observed fleet availability: {avail_text}",),
                ),
            )
            headers = slo_headers
            rows = slo_rows
            row_count_total = len(slo_rows) + len(host_rows)
            csv_comments = (
                f"Report: {title}",
                f"Workspace: {snapshot.workspace_name}",
                f"Observed Availability: {avail_text}",
                slo_note,
            )
        else:
            slo_note = (
                "No custom Service SLOs configured yet — "
                "configure targets in Service Health (SLOs)."
            )
            summary["slo_count"] = 0
            summary["slo_note"] = slo_note
            summary_pairs = [
                ("Observed Host Availability", avail_text),
                ("Active Hosts", str(total_hosts)),
                ("Online Hosts", str(online_hosts)),
                ("Open Incidents", str(len(open_incidents))),
            ]
            headers = host_headers
            rows = host_rows
            row_count_total = len(host_rows)
            sections = (
                PdfTableSection(
                    heading="Host Availability Breakdown",
                    headers=host_headers,
                    rows=host_rows,
                    notes=(
                        f"Observed fleet availability: {avail_text}",
                        slo_note,
                    ),
                ),
            )
            csv_comments = (
                f"Report: {title}",
                f"Workspace: {snapshot.workspace_name}",
                f"Observed Availability: {avail_text}",
                slo_note,
            )

    elif report.report_type == "top_problems":
        title = f"Top Problems Report - {report.name}"
        sev_rank = {"critical": 0, "high": 1, "warning": 2, "medium": 3, "low": 4, "info": 5}
        ordered = sorted(
            incidents,
            key=lambda inc: (
                sev_rank.get(str(inc.get("severity", "info")).lower(), 9),
                str(inc.get("created_at", "")),
            ),
        )
        summary_pairs = [
            ("Total Incidents", str(len(incidents))),
            ("Open Problems", str(len(open_incidents))),
            (
                "Critical Problems",
                str(
                    sum(
                        1
                        for inc in open_incidents
                        if str(inc.get("severity", "")).lower() == "critical"
                    )
                ),
            ),
        ]
        headers = ("Title", "Severity", "Status", "Host / Source", "Opened")
        rows = tuple(
            (
                str(inc.get("title", "")),
                str(inc.get("severity", "unknown")),
                str(inc.get("status", "open")),
                str(inc.get("hostname", inc.get("source", "n/a"))),
                str(inc.get("created_at", "n/a")),
            )
            for inc in ordered
        )
        sections = (
            PdfTableSection(
                heading="Prioritized Problems",
                headers=headers,
                rows=rows,
                notes=("Ordered by severity from live workspace incident records.",),
            ),
        )
        csv_comments = (
            f"Report: {title}",
            f"Workspace: {snapshot.workspace_name}",
            f"Open Problems: {len(open_incidents)}",
        )

    else:  # capacity
        title = f"Capacity Utilization Report - {report.name}"
        headers = ("Hostname", "CPU %", "Memory %", "Disk %", "Capacity Flag")
        cap_rows: list[tuple[str, str, str, str, str]] = []
        warning_count = 0
        critical_count = 0
        for h in hosts:
            flag = _capacity_status(h.get("cpu_pct"), h.get("memory_pct"), h.get("disk_pct"))
            if flag.startswith("critical"):
                critical_count += 1
            elif flag.startswith("warning"):
                warning_count += 1
            cap_rows.append(
                (
                    str(h.get("hostname", "")),
                    _fmt_pct(h.get("cpu_pct")),
                    _fmt_pct(h.get("memory_pct")),
                    _fmt_pct(h.get("disk_pct")),
                    flag,
                )
            )
        rows = tuple(cap_rows)
        summary["hosts_warning_80"] = warning_count
        summary["hosts_critical_90"] = critical_count
        summary_pairs = [
            ("Total Hosts Evaluated", str(total_hosts)),
            ("Warning (>=80%)", str(warning_count)),
            ("Critical (>=90%)", str(critical_count)),
        ]
        fc_headers = ("Host", "Current %", "Days to Full", "95% Range", "Status")
        fc_rows = tuple(
            _format_capacity_forecast_row(fc) for fc in snapshot.capacity_forecasts
        )
        section_list: list[PdfTableSection] = [
            PdfTableSection(
                heading="Host Resource Capacity",
                headers=headers,
                rows=rows,
                notes=(
                    "Thresholds: >=80% warning, >=90% critical. "
                    "Metrics not yet reported appear as n/a.",
                ),
            )
        ]
        if fc_rows:
            insufficient_count = sum(1 for r in fc_rows if r[2] == "Not enough data")
            summary["capacity_forecasts_count"] = len(fc_rows)
            summary["capacity_forecasts_insufficient"] = insufficient_count
            summary_pairs.append(("Disk Forecasts Evaluated", str(len(fc_rows))))
            section_list.append(
                PdfTableSection(
                    heading="Disk Capacity Forecast",
                    headers=fc_headers,
                    rows=fc_rows,
                    notes=(
                        "OLS regression with 95% Student-t prediction interval; "
                        "sparse series report 'Not enough data'.",
                    ),
                )
            )
            if not rows:
                headers = fc_headers
                rows = fc_rows
            else:
                csv_forecast_rows = tuple(
                    (
                        host_lbl,
                        "n/a",
                        "n/a",
                        cur_lbl,
                        f"Forecast: {days_lbl} (95% {range_lbl}) [{st_lbl}]",
                    )
                    for host_lbl, cur_lbl, days_lbl, range_lbl, st_lbl in fc_rows
                )
                rows = rows + csv_forecast_rows
            row_count_total = len(cap_rows) + len(fc_rows)
        else:
            summary["capacity_forecasts_count"] = 0
            row_count_total = len(cap_rows)
        sections = tuple(section_list)
        csv_comments = (
            f"Report: {title}",
            f"Workspace: {snapshot.workspace_name}",
            f"Thresholds: warning>=80% ({warning_count}), critical>=90% ({critical_count})",
        )

    if report.format == "csv":
        artifact = build_csv_bytes(headers=headers, rows=rows, metadata_comments=csv_comments)
        reported_rows = len(rows)
    else:
        artifact = build_offline_pdf(
            title=title,
            workspace=snapshot.workspace_name,
            generated_at=generated_at,
            summary_pairs=summary_pairs,
            sections=sections,
        )
        reported_rows = row_count_total if row_count_total is not None else len(rows)

    if len(artifact) > MAX_REPORT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Report artifact exceeds {MAX_REPORT_BYTES} bytes",
        )
    return artifact, reported_rows, summary


# ---------------------------------------------------------------------------
# Store Protocol & Postgres Implementation
# ---------------------------------------------------------------------------


class DashboardsStore(Protocol):
    async def list_teams(self, tenant_id: UUID) -> list[DashboardTeamItem]: ...

    async def get_user_teams(self, tenant_id: UUID, actor_id: UUID | None) -> set[str]: ...

    async def list_dashboards(self, tenant_id: UUID) -> list[DashboardItem]: ...

    async def get_dashboard(
        self, tenant_id: UUID, dashboard_id: UUID
    ) -> DashboardItem | None: ...

    async def create_dashboard(
        self,
        tenant_id: UUID,
        owner_id: UUID | None,
        owner_label: str,
        payload: DashboardCreateRequest,
        resolved_widgets: list[dict[str, Any]],
        resolved_variables: dict[str, str],
        resolved_time_range: DashboardTimeRange,
    ) -> DashboardItem: ...

    async def update_dashboard(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        actor_id: UUID | None,
        actor_label: str,
        payload: DashboardUpdateRequest,
    ) -> DashboardItem | None: ...

    async def delete_dashboard(self, tenant_id: UUID, dashboard_id: UUID) -> bool: ...

    async def duplicate_dashboard(
        self,
        tenant_id: UUID,
        source: DashboardItem,
        owner_id: UUID | None,
        owner_label: str,
        name: str,
        visibility: DashboardVisibility,
        team_id: UUID | None,
    ) -> DashboardItem: ...

    async def list_versions(
        self, tenant_id: UUID, dashboard_id: UUID, limit: int = MAX_VERSION_HISTORY_LIMIT
    ) -> list[DashboardVersionItem]: ...

    async def restore_version(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        version_number: int,
        actor_id: UUID | None,
        actor_label: str,
    ) -> DashboardItem | None: ...

    async def list_kiosk_tokens(
        self, tenant_id: UUID, dashboard_id: UUID
    ) -> list[KioskTokenMeta]: ...

    async def create_kiosk_token(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        name: str,
        token_hash: str,
        token_prefix: str,
        expires_at: datetime,
        created_by: UUID | None,
    ) -> KioskTokenMeta: ...

    async def revoke_kiosk_token(
        self, tenant_id: UUID, dashboard_id: UUID, token_id: UUID
    ) -> bool: ...

    async def resolve_kiosk_token(self, token_hash: str) -> KioskAuthContext | None: ...

    async def touch_kiosk_token(self, tenant_id: UUID, token_id: UUID) -> None: ...

    async def gather_telemetry_snapshot(self, tenant_id: UUID) -> TenantTelemetrySnapshot: ...

    async def list_saved_views(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        *,
        scope: SavedViewScope | None = None,
        pinned_nav: bool | None = None,
        pinned_home: bool | None = None,
    ) -> list[SavedViewItem]: ...

    async def get_saved_view(self, tenant_id: UUID, view_id: UUID) -> SavedViewItem | None: ...

    async def create_saved_view(
        self,
        tenant_id: UUID,
        owner_id: UUID | None,
        payload: SavedViewCreateRequest,
    ) -> SavedViewItem: ...

    async def patch_saved_view(
        self,
        tenant_id: UUID,
        view_id: UUID,
        payload: SavedViewPatchRequest,
    ) -> SavedViewItem | None: ...

    async def delete_saved_view(self, tenant_id: UUID, view_id: UUID) -> bool: ...

    async def list_reports(self, tenant_id: UUID) -> list[ScheduledReportItem]: ...

    async def get_report(
        self, tenant_id: UUID, report_id: UUID
    ) -> ScheduledReportItem | None: ...

    async def create_report(
        self,
        tenant_id: UUID,
        created_by: UUID | None,
        payload: ReportCreateRequest,
    ) -> ScheduledReportItem: ...

    async def update_report(
        self,
        tenant_id: UUID,
        report_id: UUID,
        payload: ReportUpdateRequest,
    ) -> ScheduledReportItem | None: ...

    async def delete_report(self, tenant_id: UUID, report_id: UUID) -> bool: ...

    async def record_report_run(
        self,
        tenant_id: UUID,
        report: ScheduledReportItem,
        *,
        row_count: int,
        summary: dict[str, Any],
        artifact_bytes: bytes,
        triggered_by: UUID | None,
        run_at: datetime,
    ) -> ReportRunItem: ...

    async def list_report_runs(
        self, tenant_id: UUID, report_id: UUID, limit: int = 50
    ) -> list[ReportRunItem]: ...

    async def get_report_run_artifact(
        self, tenant_id: UUID, run_id: UUID
    ) -> ReportArtifactDownload | None: ...


def _row_to_dashboard(row: tuple[Any, ...]) -> DashboardItem:
    schema_version = int(row[15]) if len(row) > 15 and row[15] is not None else 1
    template_version = str(row[16]) if len(row) > 16 and row[16] is not None else None
    znv_id = str(row[17]) if len(row) > 17 and row[17] is not None else None
    return DashboardItem(
        id=str(row[0]),
        tenant_id=str(row[1]),
        name=str(row[2]),
        description=str(row[3] or ""),
        template_key=str(row[4]) if row[4] is not None else None,
        template_version=template_version,
        znv_id=znv_id,
        visibility=str(row[5]),  # type: ignore[arg-type]
        team_id=str(row[6]) if row[6] is not None else None,
        owner_id=str(row[7]) if row[7] is not None else None,
        owner_label=str(row[8] or ""),
        time_range=str(row[9]),  # type: ignore[arg-type]
        variables=dict(row[10]) if isinstance(row[10], dict) else {"host": "", "group": ""},
        widgets=list(row[11]) if isinstance(row[11], list) else [],
        current_version=int(row[12] or 1),
        schema_version=schema_version,
        created_at=_iso(row[13]),
        updated_at=_iso(row[14]),
    )


def _row_to_version(row: tuple[Any, ...]) -> DashboardVersionItem:
    return DashboardVersionItem(
        id=str(row[0]),
        dashboard_id=str(row[1]),
        version_number=int(row[2]),
        name=str(row[3]),
        description=str(row[4] or ""),
        time_range=str(row[5]),  # type: ignore[arg-type]
        variables=dict(row[6]) if isinstance(row[6], dict) else {},
        widgets=list(row[7]) if isinstance(row[7], list) else [],
        change_summary=str(row[8] or ""),
        created_by=str(row[9]) if row[9] is not None else None,
        created_by_label=str(row[10] or ""),
        created_at=_iso(row[11]),
    )


def _row_to_kiosk_meta(row: tuple[Any, ...]) -> KioskTokenMeta:
    return KioskTokenMeta(
        id=str(row[0]),
        dashboard_id=str(row[1]),
        name=str(row[2]),
        token_prefix=str(row[3]),
        expires_at=_iso(row[4]) or "",
        revoked_at=_iso(row[5]),
        last_used_at=_iso(row[6]),
        created_by=str(row[7]) if row[7] is not None else None,
        created_at=_iso(row[8]),
    )


def _row_to_saved_view(row: tuple[Any, ...]) -> SavedViewItem:
    return SavedViewItem(
        id=str(row[0]),
        owner_id=str(row[1]) if row[1] is not None else None,
        scope=str(row[2]),  # type: ignore[arg-type]
        name=str(row[3]),
        filters=dict(row[4]) if isinstance(row[4], dict) else {},
        pinned_nav=bool(row[5]),
        pinned_home=bool(row[6]),
        visibility=str(row[7]),  # type: ignore[arg-type]
        created_at=_iso(row[8]),
        updated_at=_iso(row[9]),
    )


def _row_to_report(row: tuple[Any, ...]) -> ScheduledReportItem:
    return ScheduledReportItem(
        id=str(row[0]),
        tenant_id=str(row[1]),
        name=str(row[2]),
        report_type=str(row[3]),  # type: ignore[arg-type]
        format=str(row[4]),  # type: ignore[arg-type]
        cadence=str(row[5]),  # type: ignore[arg-type]
        schedule_cron=str(row[6] or "0 8 * * 1"),
        recipients=list(row[7]) if isinstance(row[7], list) else [],
        filters=dict(row[8]) if isinstance(row[8], dict) else {},
        enabled=bool(row[9]),
        last_run_at=_iso(row[10]),
        next_run_at=_iso(row[11]),
        created_by=str(row[12]) if row[12] is not None else None,
        created_at=_iso(row[13]),
        updated_at=_iso(row[14]),
    )


def _row_to_report_run(row: tuple[Any, ...]) -> ReportRunItem:
    return ReportRunItem(
        id=str(row[0]),
        report_id=str(row[1]),
        report_type=str(row[2]),
        format=str(row[3]),  # type: ignore[arg-type]
        status=str(row[4]),  # type: ignore[arg-type]
        row_count=int(row[5] or 0),
        byte_size=int(row[6] or 0),
        summary=dict(row[7]) if isinstance(row[7], dict) else {},
        error_message=str(row[8]) if row[8] is not None else None,
        triggered_by=str(row[9]) if row[9] is not None else None,
        created_at=_iso(row[10]),
    )


def _load_user_teams_sync(cur: psycopg.Cursor[Any], actor_id: UUID | None) -> set[str]:
    """Load team IDs and team names belonging to actor_id from users.teams + teams."""
    if actor_id is None:
        return set()
    memberships: set[str] = set()
    try:
        cur.execute("SELECT teams FROM users WHERE id = %s", (str(actor_id),))
        row = cur.fetchone()
        raw_teams = list(row[0]) if row and row[0] else []
    except Exception:
        return memberships

    names_or_ids = {str(item).strip() for item in raw_teams if str(item).strip()}
    if not names_or_ids:
        return memberships
    memberships.update(names_or_ids)
    try:
        cur.execute(
            "SELECT id, name FROM teams WHERE name = ANY(%s) OR id::text = ANY(%s)",
            (list(names_or_ids), list(names_or_ids)),
        )
        for tid, tname in cur.fetchall():
            memberships.add(str(tid))
            if tname:
                memberships.add(str(tname))
    except Exception:
        pass
    return memberships


class PostgresDashboardsStore:
    """Postgres-backed U13 store using synchronous psycopg in asyncio.to_thread."""

    def __init__(self, settings: Settings) -> None:
        self._dsn = settings.pg_app_dsn
        self._settings = settings

    async def _run_sync(self, fn: Callable[[], _T]) -> _T:
        return await asyncio.to_thread(fn)

    async def list_teams(self, tenant_id: UUID) -> list[DashboardTeamItem]:
        def _op() -> list[DashboardTeamItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute("SELECT id, name FROM teams ORDER BY name ASC LIMIT 200")
                        return [
                            DashboardTeamItem(id=str(row[0]), name=str(row[1]))
                            for row in cur.fetchall()
                        ]

        return await self._run_sync(_op)

    async def get_user_teams(self, tenant_id: UUID, actor_id: UUID | None) -> set[str]:
        if actor_id is None:
            return set()

        def _op() -> set[str]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        return _load_user_teams_sync(cur, actor_id)

        return await self._run_sync(_op)

    async def list_dashboards(self, tenant_id: UUID) -> list[DashboardItem]:
        def _op() -> list[DashboardItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, description, template_key, visibility,
                                   team_id, owner_id, owner_label, time_range, variables, widgets,
                                   current_version, created_at, updated_at,
                                   schema_version, template_version, znv_id
                            FROM dashboards
                            ORDER BY updated_at DESC
                            LIMIT 200
                            """
                        )
                        return [_row_to_dashboard(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_dashboard(
        self, tenant_id: UUID, dashboard_id: UUID
    ) -> DashboardItem | None:
        def _op() -> DashboardItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, description, template_key, visibility,
                                   team_id, owner_id, owner_label, time_range, variables, widgets,
                                   current_version, created_at, updated_at,
                                   schema_version, template_version, znv_id
                            FROM dashboards
                            WHERE id = %s
                            """,
                            (str(dashboard_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_dashboard(row) if row else None

        return await self._run_sync(_op)

    async def list_dashboards_by_znv_id(
        self, tenant_id: UUID, znv_id: str, limit: int = 50
    ) -> list[DashboardItem]:
        def _op() -> list[DashboardItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, description, template_key, visibility,
                                   team_id, owner_id, owner_label, time_range, variables, widgets,
                                   current_version, created_at, updated_at,
                                   schema_version, template_version, znv_id
                            FROM dashboards
                            WHERE znv_id = %s
                            ORDER BY updated_at DESC
                            LIMIT %s
                            """,
                            (znv_id, max(1, min(200, int(limit)))),
                        )
                        return [_row_to_dashboard(row) for row in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_dashboard_by_znv_id(
        self, tenant_id: UUID, znv_id: str
    ) -> DashboardItem | None:
        items = await self.list_dashboards_by_znv_id(tenant_id, znv_id, limit=1)
        return items[0] if items else None

    async def create_dashboard(
        self,
        tenant_id: UUID,
        owner_id: UUID | None,
        owner_label: str,
        payload: DashboardCreateRequest,
        resolved_widgets: list[dict[str, Any]],
        resolved_variables: dict[str, str],
        resolved_time_range: DashboardTimeRange,
    ) -> DashboardItem:
        def _op() -> DashboardItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO dashboards (
                                tenant_id, name, description, template_key, visibility, team_id,
                                owner_id, owner_label, time_range, variables, widgets,
                                current_version, schema_version, template_version, znv_id
                            )
                            VALUES (
                                %s, %s, %s, %s, %s, %s,
                                %s, %s, %s, %s::jsonb, %s::jsonb,
                                1, 2, %s, %s
                            )
                            RETURNING id, tenant_id, name, description, template_key, visibility,
                                      team_id, owner_id, owner_label, time_range, variables,
                                      widgets, current_version, created_at, updated_at,
                                      schema_version, template_version, znv_id
                            """,
                            (
                                str(tenant_id),
                                payload.name,
                                payload.description,
                                payload.template_key,
                                payload.visibility,
                                str(payload.team_id) if payload.team_id else None,
                                str(owner_id) if owner_id else None,
                                owner_label,
                                resolved_time_range,
                                json.dumps(resolved_variables),
                                json.dumps(resolved_widgets),
                                payload.template_version,
                                payload.znv_id,
                            ),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        item = _row_to_dashboard(row)
                        cur.execute(
                            """
                            INSERT INTO dashboard_versions (
                                tenant_id, dashboard_id, version_number, name, description,
                                time_range, variables, widgets, change_summary,
                                created_by, created_by_label, schema_version
                            )
                            VALUES (
                                %s, %s, 1, %s, %s,
                                %s, %s::jsonb, %s::jsonb, %s,
                                %s, %s, 2
                            )
                            """,
                            (
                                str(tenant_id),
                                item.id,
                                item.name,
                                item.description,
                                item.time_range,
                                json.dumps(item.variables),
                                json.dumps(item.widgets),
                                "Initial version",
                                str(owner_id) if owner_id else None,
                                owner_label,
                            ),
                        )
                        return item

        return await self._run_sync(_op)

    async def update_dashboard(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        actor_id: UUID | None,
        actor_label: str,
        payload: DashboardUpdateRequest,
    ) -> DashboardItem | None:
        widgets_json = json.dumps([w.model_dump() for w in payload.widgets])
        vars_json = json.dumps(_normalize_variables(payload.variables))

        def _op() -> DashboardItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            UPDATE dashboards
                            SET name = %s,
                                description = %s,
                                template_version = COALESCE(%s, template_version),
                                visibility = %s,
                                team_id = %s,
                                time_range = %s,
                                variables = %s::jsonb,
                                widgets = %s::jsonb,
                                current_version = current_version + 1,
                                schema_version = 2,
                                updated_at = now()
                            WHERE id = %s
                            RETURNING id, tenant_id, name, description, template_key, visibility,
                                      team_id, owner_id, owner_label, time_range, variables,
                                      widgets, current_version, created_at, updated_at,
                                      schema_version, template_version, znv_id
                            """,
                            (
                                payload.name,
                                payload.description,
                                payload.template_version,
                                payload.visibility,
                                str(payload.team_id) if payload.team_id else None,
                                payload.time_range,
                                vars_json,
                                widgets_json,
                                str(dashboard_id),
                            ),
                        )
                        row = cur.fetchone()
                        if row is None:
                            return None
                        item = _row_to_dashboard(row)
                        cur.execute(
                            """
                            INSERT INTO dashboard_versions (
                                tenant_id, dashboard_id, version_number, name, description,
                                time_range, variables, widgets, change_summary,
                                created_by, created_by_label, schema_version
                            )
                            VALUES (
                                %s, %s, %s, %s, %s,
                                %s, %s::jsonb, %s::jsonb, %s,
                                %s, %s, 2
                            )
                            """,
                            (
                                str(tenant_id),
                                item.id,
                                item.current_version,
                                item.name,
                                item.description,
                                item.time_range,
                                vars_json,
                                widgets_json,
                                payload.change_summary or f"Updated to v{item.current_version}",
                                str(actor_id) if actor_id else None,
                                actor_label,
                            ),
                        )
                        return item

        return await self._run_sync(_op)

    async def delete_dashboard(self, tenant_id: UUID, dashboard_id: UUID) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "DELETE FROM dashboards WHERE id = %s RETURNING id",
                            (str(dashboard_id),),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def duplicate_dashboard(
        self,
        tenant_id: UUID,
        source: DashboardItem,
        owner_id: UUID | None,
        owner_label: str,
        name: str,
        visibility: DashboardVisibility,
        team_id: UUID | None,
    ) -> DashboardItem:
        req = DashboardCreateRequest(
            name=name,
            description=source.description,
            template_key=source.template_key,
            visibility=visibility,
            team_id=team_id,
            time_range=source.time_range,
            variables=source.variables,
            widgets=[],
        )
        return await self.create_dashboard(
            tenant_id=tenant_id,
            owner_id=owner_id,
            owner_label=owner_label,
            payload=req,
            resolved_widgets=source.widgets,
            resolved_variables=_normalize_variables(source.variables),
            resolved_time_range=source.time_range,
        )

    async def list_versions(
        self, tenant_id: UUID, dashboard_id: UUID, limit: int = MAX_VERSION_HISTORY_LIMIT
    ) -> list[DashboardVersionItem]:
        capped = max(1, min(limit, MAX_VERSION_HISTORY_LIMIT))

        def _op() -> list[DashboardVersionItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, dashboard_id, version_number, name, description,
                                   time_range, variables, widgets, change_summary,
                                   created_by, created_by_label, created_at
                            FROM dashboard_versions
                            WHERE dashboard_id = %s
                            ORDER BY version_number DESC
                            LIMIT %s
                            """,
                            (str(dashboard_id), capped),
                        )
                        return [_row_to_version(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def restore_version(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        version_number: int,
        actor_id: UUID | None,
        actor_label: str,
    ) -> DashboardItem | None:
        def _op() -> DashboardItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT name, description, time_range, variables, widgets
                            FROM dashboard_versions
                            WHERE dashboard_id = %s AND version_number = %s
                            """,
                            (str(dashboard_id), version_number),
                        )
                        target = cur.fetchone()
                        if target is None:
                            return None
                        t_name, t_desc, t_range, t_vars, t_widgets = target
                        vars_json = json.dumps(t_vars if isinstance(t_vars, dict) else {})
                        widgets_json = json.dumps(t_widgets if isinstance(t_widgets, list) else [])
                        cur.execute(
                            """
                            UPDATE dashboards
                            SET name = %s,
                                description = %s,
                                time_range = %s,
                                variables = %s::jsonb,
                                widgets = %s::jsonb,
                                current_version = current_version + 1,
                                schema_version = 2,
                                updated_at = now()
                            WHERE id = %s
                            RETURNING id, tenant_id, name, description, template_key, visibility,
                                      team_id, owner_id, owner_label, time_range, variables,
                                      widgets, current_version, created_at, updated_at,
                                      schema_version, template_version, znv_id
                            """,
                            (
                                t_name,
                                t_desc,
                                t_range,
                                vars_json,
                                widgets_json,
                                str(dashboard_id),
                            ),
                        )
                        row = cur.fetchone()
                        if row is None:
                            return None
                        item = _row_to_dashboard(row)
                        cur.execute(
                            """
                            INSERT INTO dashboard_versions (
                                tenant_id, dashboard_id, version_number, name, description,
                                time_range, variables, widgets, change_summary,
                                created_by, created_by_label, schema_version
                            )
                            VALUES (
                                %s, %s, %s, %s, %s,
                                %s, %s::jsonb, %s::jsonb, %s,
                                %s, %s, 2
                            )
                            """,
                            (
                                str(tenant_id),
                                item.id,
                                item.current_version,
                                item.name,
                                item.description,
                                item.time_range,
                                vars_json,
                                widgets_json,
                                f"Restored from v{version_number}",
                                str(actor_id) if actor_id else None,
                                actor_label,
                            ),
                        )
                        return item

        return await self._run_sync(_op)

    async def list_kiosk_tokens(
        self, tenant_id: UUID, dashboard_id: UUID
    ) -> list[KioskTokenMeta]:
        def _op() -> list[KioskTokenMeta]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, dashboard_id, name, token_prefix, expires_at,
                                   revoked_at, last_used_at, created_by, created_at
                            FROM dashboard_kiosk_tokens
                            WHERE dashboard_id = %s
                            ORDER BY created_at DESC
                            LIMIT 100
                            """,
                            (str(dashboard_id),),
                        )
                        return [_row_to_kiosk_meta(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def create_kiosk_token(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        name: str,
        token_hash: str,
        token_prefix: str,
        expires_at: datetime,
        created_by: UUID | None,
    ) -> KioskTokenMeta:
        def _op() -> KioskTokenMeta:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO dashboard_kiosk_tokens (
                                tenant_id, dashboard_id, name, token_hash, token_prefix,
                                expires_at, created_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s)
                            RETURNING id, dashboard_id, name, token_prefix, expires_at,
                                      revoked_at, last_used_at, created_by, created_at
                            """,
                            (
                                str(tenant_id),
                                str(dashboard_id),
                                name,
                                token_hash,
                                token_prefix,
                                expires_at,
                                str(created_by) if created_by else None,
                            ),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        return _row_to_kiosk_meta(row)

        return await self._run_sync(_op)

    async def revoke_kiosk_token(
        self, tenant_id: UUID, dashboard_id: UUID, token_id: UUID
    ) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            UPDATE dashboard_kiosk_tokens
                            SET revoked_at = now()
                            WHERE id = %s AND dashboard_id = %s AND revoked_at IS NULL
                            RETURNING id
                            """,
                            (str(token_id), str(dashboard_id)),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def resolve_kiosk_token(self, token_hash: str) -> KioskAuthContext | None:
        def _op() -> KioskAuthContext | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            SELECT token_id, tenant_id, dashboard_id, expires_at
                            FROM resolve_kiosk_token(%s)
                            """,
                            (token_hash,),
                        )
                        row = cur.fetchone()
                        if row is None:
                            return None
                        return KioskAuthContext(
                            token_id=row[0] if isinstance(row[0], UUID) else UUID(str(row[0])),
                            tenant_id=row[1] if isinstance(row[1], UUID) else UUID(str(row[1])),
                            dashboard_id=(
                                row[2] if isinstance(row[2], UUID) else UUID(str(row[2]))
                            ),
                            expires_at=row[3],
                        )

        return await self._run_sync(_op)

    async def touch_kiosk_token(self, tenant_id: UUID, token_id: UUID) -> None:
        def _op() -> None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "UPDATE dashboard_kiosk_tokens SET last_used_at = now() WHERE id = %s",
                            (str(token_id),),
                        )

        await self._run_sync(_op)

    async def gather_telemetry_snapshot(self, tenant_id: UUID) -> TenantTelemetrySnapshot:
        def _op() -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], int, int]:
            workspace_name = "Zenvora"
            hosts: list[dict[str, Any]] = []
            incidents: list[dict[str, Any]] = []
            rules_total = 0
            rules_enabled = 0
            try:
                with psycopg.connect(self._dsn) as conn:
                    with conn.transaction():
                        with conn.cursor() as cur:
                            cur.execute(
                                "SELECT set_config('app.tenant_id', %s, true)",
                                (str(tenant_id),),
                            )
                            try:
                                cur.execute(
                                    "SELECT workspace_name FROM tenant_settings LIMIT 1"
                                )
                                ws_row = cur.fetchone()
                                if ws_row and ws_row[0]:
                                    workspace_name = str(ws_row[0])
                            except Exception:
                                pass
                            try:
                                cur.execute(
                                    """
                                    SELECT id, hostname, status, os, ip_address, last_seen
                                    FROM hosts
                                    ORDER BY hostname ASC
                                    LIMIT 200
                                    """
                                )
                                for h_row in cur.fetchall():
                                    hosts.append(
                                        {
                                            "id": str(h_row[0]),
                                            "hostname": str(h_row[1] or ""),
                                            "status": str(h_row[2] or "unknown"),
                                            "os": str(h_row[3] or "n/a"),
                                            "ip_address": str(h_row[4] or ""),
                                            "last_seen": _iso(h_row[5]) or "n/a",
                                        }
                                    )
                            except Exception:
                                pass
                            try:
                                cur.execute(
                                    """
                                    SELECT id, title, severity, status, created_at
                                    FROM incidents
                                    ORDER BY created_at DESC
                                    LIMIT 100
                                    """
                                )
                                for inc_row in cur.fetchall():
                                    incidents.append(
                                        {
                                            "id": str(inc_row[0]),
                                            "title": str(inc_row[1] or ""),
                                            "severity": str(inc_row[2] or "info"),
                                            "status": str(inc_row[3] or "open"),
                                            "created_at": _iso(inc_row[4]) or "n/a",
                                        }
                                    )
                            except Exception:
                                pass
                            try:
                                cur.execute(
                                    """
                                    SELECT count(*),
                                           count(*) FILTER (WHERE enabled = true)
                                    FROM alert_rules
                                    """
                                )
                                r_row = cur.fetchone()
                                if r_row:
                                    rules_total = int(r_row[0] or 0)
                                    rules_enabled = int(r_row[1] or 0)
                            except Exception:
                                pass
            except Exception:
                pass
            return workspace_name, hosts, incidents, rules_total, rules_enabled

        workspace_name, hosts, incidents, rules_total, rules_enabled = await self._run_sync(_op)

        # [HUMAN REVIEW] Strictly tenant-scoped U14 SLO & capacity population; safely
        # degrades to empty lists if Postgres migration 00016 or ClickHouse is unavailable.
        slo_evaluations: list[dict[str, Any]] = []
        capacity_forecasts: list[dict[str, Any]] = []
        try:
            from app.routers.service_health import (
                MAX_SERVICES_LIMIT,
                MAX_SLOS_TENANT_LIMIT,
                PostgresServiceHealthStore,
                _build_capacity_forecasts,
                _evaluate_slo_item,
            )

            sh_store = PostgresServiceHealthStore(self._settings)
            try:
                services = await sh_store.list_services(tenant_id, limit=MAX_SERVICES_LIMIT)
                slos = await sh_store.list_slos(tenant_id, limit=MAX_SLOS_TENANT_LIMIT)
                svc_by_id = {s.id: s for s in services}
                for slo in slos:
                    if not slo.enabled:
                        continue
                    ev = await _evaluate_slo_item(
                        sh_store, tenant_id, slo, svc_by_id.get(slo.service_id)
                    )
                    slo_evaluations.append(ev.model_dump())
            except Exception:
                slo_evaluations = []

            try:
                forecasts = await _build_capacity_forecasts(
                    sh_store,
                    tenant_id,
                    metric="disk",
                    window_days=14,
                    horizon_days=30,
                    limit=50,
                )
                capacity_forecasts = [fc.model_dump() for fc in forecasts]
            except Exception:
                capacity_forecasts = []
        except Exception:
            slo_evaluations = []
            capacity_forecasts = []

        return TenantTelemetrySnapshot(
            workspace_name=workspace_name,
            hosts=hosts,
            incidents=incidents,
            alert_rules_total=rules_total,
            alert_rules_enabled=rules_enabled,
            slo_evaluations=slo_evaluations,
            capacity_forecasts=capacity_forecasts,
        )

    async def list_saved_views(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        *,
        scope: SavedViewScope | None = None,
        pinned_nav: bool | None = None,
        pinned_home: bool | None = None,
    ) -> list[SavedViewItem]:
        def _op() -> list[SavedViewItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        clauses = ["(visibility = 'workspace' OR owner_id = %s)"]
                        params: list[Any] = [str(actor_id) if actor_id else None]
                        if scope is not None:
                            clauses.append("scope = %s")
                            params.append(scope)
                        if pinned_nav is not None:
                            clauses.append("pinned_nav = %s")
                            params.append(pinned_nav)
                        if pinned_home is not None:
                            clauses.append("pinned_home = %s")
                            params.append(pinned_home)
                        sql = (
                            "SELECT id, owner_id, scope, name, filters, pinned_nav, "
                            "pinned_home, visibility, created_at, updated_at "
                            "FROM saved_views "
                            f"WHERE {' AND '.join(clauses)} "
                            "ORDER BY updated_at DESC LIMIT 200"
                        )
                        cur.execute(sql, params)
                        return [_row_to_saved_view(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_saved_view(self, tenant_id: UUID, view_id: UUID) -> SavedViewItem | None:
        def _op() -> SavedViewItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, owner_id, scope, name, filters, pinned_nav,
                                   pinned_home, visibility, created_at, updated_at
                            FROM saved_views
                            WHERE id = %s
                            """,
                            (str(view_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_saved_view(row) if row else None

        return await self._run_sync(_op)

    async def create_saved_view(
        self,
        tenant_id: UUID,
        owner_id: UUID | None,
        payload: SavedViewCreateRequest,
    ) -> SavedViewItem:
        def _op() -> SavedViewItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO saved_views (
                                tenant_id, owner_id, scope, name, filters,
                                pinned_nav, pinned_home, visibility
                            )
                            VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s)
                            RETURNING id, owner_id, scope, name, filters, pinned_nav,
                                      pinned_home, visibility, created_at, updated_at
                            """,
                            (
                                str(tenant_id),
                                str(owner_id) if owner_id else None,
                                payload.scope,
                                payload.name,
                                json.dumps(payload.filters),
                                payload.pinned_nav,
                                payload.pinned_home,
                                payload.visibility,
                            ),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        return _row_to_saved_view(row)

        return await self._run_sync(_op)

    async def patch_saved_view(
        self,
        tenant_id: UUID,
        view_id: UUID,
        payload: SavedViewPatchRequest,
    ) -> SavedViewItem | None:
        def _op() -> SavedViewItem | None:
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
                            params.append(payload.name)
                        if payload.filters is not None:
                            sets.append("filters = %s::jsonb")
                            params.append(json.dumps(payload.filters))
                        if payload.pinned_nav is not None:
                            sets.append("pinned_nav = %s")
                            params.append(payload.pinned_nav)
                        if payload.pinned_home is not None:
                            sets.append("pinned_home = %s")
                            params.append(payload.pinned_home)
                        if payload.visibility is not None:
                            sets.append("visibility = %s")
                            params.append(payload.visibility)
                        params.append(str(view_id))
                        sql = (
                            f"UPDATE saved_views SET {', '.join(sets)} "
                            "WHERE id = %s "
                            "RETURNING id, owner_id, scope, name, filters, pinned_nav, "
                            "pinned_home, visibility, created_at, updated_at"
                        )
                        cur.execute(sql, params)
                        row = cur.fetchone()
                        return _row_to_saved_view(row) if row else None

        return await self._run_sync(_op)

    async def delete_saved_view(self, tenant_id: UUID, view_id: UUID) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "DELETE FROM saved_views WHERE id = %s RETURNING id",
                            (str(view_id),),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def list_reports(self, tenant_id: UUID) -> list[ScheduledReportItem]:
        def _op() -> list[ScheduledReportItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, report_type, format, cadence,
                                   schedule_cron, recipients, filters, enabled, last_run_at,
                                   next_run_at, created_by, created_at, updated_at
                            FROM scheduled_reports
                            ORDER BY updated_at DESC
                            LIMIT 200
                            """
                        )
                        return [_row_to_report(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_report(
        self, tenant_id: UUID, report_id: UUID
    ) -> ScheduledReportItem | None:
        def _op() -> ScheduledReportItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, tenant_id, name, report_type, format, cadence,
                                   schedule_cron, recipients, filters, enabled, last_run_at,
                                   next_run_at, created_by, created_at, updated_at
                            FROM scheduled_reports
                            WHERE id = %s
                            """,
                            (str(report_id),),
                        )
                        row = cur.fetchone()
                        return _row_to_report(row) if row else None

        return await self._run_sync(_op)

    async def create_report(
        self,
        tenant_id: UUID,
        created_by: UUID | None,
        payload: ReportCreateRequest,
    ) -> ScheduledReportItem:
        cron = payload.schedule_cron or _CADENCE_CRON_DEFAULTS[payload.cadence]
        next_run = _compute_next_run(payload.cadence)

        def _op() -> ScheduledReportItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO scheduled_reports (
                                tenant_id, name, report_type, format, cadence, schedule_cron,
                                recipients, filters, enabled, next_run_at, created_by
                            )
                            VALUES (
                                %s, %s, %s, %s, %s, %s,
                                %s::jsonb, %s::jsonb, %s, %s, %s
                            )
                            RETURNING id, tenant_id, name, report_type, format, cadence,
                                      schedule_cron, recipients, filters, enabled, last_run_at,
                                      next_run_at, created_by, created_at, updated_at
                            """,
                            (
                                str(tenant_id),
                                payload.name,
                                payload.report_type,
                                payload.format,
                                payload.cadence,
                                cron,
                                json.dumps(payload.recipients),
                                json.dumps(payload.filters),
                                payload.enabled,
                                next_run,
                                str(created_by) if created_by else None,
                            ),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        return _row_to_report(row)

        return await self._run_sync(_op)

    async def update_report(
        self,
        tenant_id: UUID,
        report_id: UUID,
        payload: ReportUpdateRequest,
    ) -> ScheduledReportItem | None:
        cron = payload.schedule_cron or _CADENCE_CRON_DEFAULTS[payload.cadence]
        next_run = _compute_next_run(payload.cadence)

        def _op() -> ScheduledReportItem | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            UPDATE scheduled_reports
                            SET name = %s,
                                report_type = %s,
                                format = %s,
                                cadence = %s,
                                schedule_cron = %s,
                                recipients = %s::jsonb,
                                filters = %s::jsonb,
                                enabled = %s,
                                next_run_at = %s,
                                updated_at = now()
                            WHERE id = %s
                            RETURNING id, tenant_id, name, report_type, format, cadence,
                                      schedule_cron, recipients, filters, enabled, last_run_at,
                                      next_run_at, created_by, created_at, updated_at
                            """,
                            (
                                payload.name,
                                payload.report_type,
                                payload.format,
                                payload.cadence,
                                cron,
                                json.dumps(payload.recipients),
                                json.dumps(payload.filters),
                                payload.enabled,
                                next_run,
                                str(report_id),
                            ),
                        )
                        row = cur.fetchone()
                        return _row_to_report(row) if row else None

        return await self._run_sync(_op)

    async def delete_report(self, tenant_id: UUID, report_id: UUID) -> bool:
        def _op() -> bool:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "DELETE FROM scheduled_reports WHERE id = %s RETURNING id",
                            (str(report_id),),
                        )
                        return cur.fetchone() is not None

        return await self._run_sync(_op)

    async def record_report_run(
        self,
        tenant_id: UUID,
        report: ScheduledReportItem,
        *,
        row_count: int,
        summary: dict[str, Any],
        artifact_bytes: bytes,
        triggered_by: UUID | None,
        run_at: datetime,
    ) -> ReportRunItem:
        next_run = _compute_next_run(report.cadence, run_at)

        def _op() -> ReportRunItem:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO report_runs (
                                tenant_id, report_id, report_type, format, status,
                                row_count, byte_size, summary, artifact_bytes, triggered_by
                            )
                            VALUES (
                                %s, %s, %s, %s, 'completed',
                                %s, %s, %s::jsonb, %s, %s
                            )
                            RETURNING id, report_id, report_type, format, status,
                                      row_count, byte_size, summary, error_message,
                                      triggered_by, created_at
                            """,
                            (
                                str(tenant_id),
                                report.id,
                                report.report_type,
                                report.format,
                                row_count,
                                len(artifact_bytes),
                                json.dumps(summary),
                                artifact_bytes,
                                str(triggered_by) if triggered_by else None,
                            ),
                        )
                        row = cur.fetchone()
                        assert row is not None
                        cur.execute(
                            """
                            UPDATE scheduled_reports
                            SET last_run_at = %s, next_run_at = %s, updated_at = now()
                            WHERE id = %s
                            """,
                            (run_at, next_run, report.id),
                        )
                        return _row_to_report_run(row)

        return await self._run_sync(_op)

    async def list_report_runs(
        self, tenant_id: UUID, report_id: UUID, limit: int = 50
    ) -> list[ReportRunItem]:
        capped = max(1, min(limit, 50))

        def _op() -> list[ReportRunItem]:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, report_id, report_type, format, status,
                                   row_count, byte_size, summary, error_message,
                                   triggered_by, created_at
                            FROM report_runs
                            WHERE report_id = %s
                            ORDER BY created_at DESC
                            LIMIT %s
                            """,
                            (str(report_id), capped),
                        )
                        return [_row_to_report_run(r) for r in cur.fetchall()]

        return await self._run_sync(_op)

    async def get_report_run_artifact(
        self, tenant_id: UUID, run_id: UUID
    ) -> ReportArtifactDownload | None:
        def _op() -> ReportArtifactDownload | None:
            with psycopg.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT r.id, COALESCE(sr.name, r.report_type), r.format,
                                   r.artifact_bytes
                            FROM report_runs r
                            LEFT JOIN scheduled_reports sr ON sr.id = r.report_id
                            WHERE r.id = %s
                            """,
                            (str(run_id),),
                        )
                        row = cur.fetchone()
                        if row is None:
                            return None
                        return ReportArtifactDownload(
                            run_id=str(row[0]),
                            report_name=str(row[1]),
                            format=str(row[2]),  # type: ignore[arg-type]
                            artifact_bytes=bytes(row[3]),
                        )

        return await self._run_sync(_op)


# ---------------------------------------------------------------------------
# FastAPI Dependencies
# ---------------------------------------------------------------------------


def get_dashboards_store(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> DashboardsStore:
    override = getattr(request.app.state, "dashboards_store", None)
    if override is not None:
        return override
    return PostgresDashboardsStore(settings)


def get_dashboards_audit_logger(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> AuditLogger:
    override = getattr(request.app.state, "dashboards_audit_logger", None)
    if override is not None:
        return override
    return get_audit_logger(settings)


async def require_kiosk_token(
    dashboard_id: UUID,
    x_kiosk_token: str | None = Header(default=None, alias="X-Kiosk-Token"),
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> KioskAuthContext:
    """[HUMAN REVIEW] Header-only scoped kiosk token authentication dependency.

    Never reads query-string tokens. Resolves SHA-256 hash via `resolve_kiosk_token(TEXT)`
    and enforces strict `resolved.dashboard_id == path_dashboard_id` (403 on mismatch).
    """
    raw = (x_kiosk_token or "").strip()
    if not raw:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-Kiosk-Token header",
        )
    token_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    resolved = await store.resolve_kiosk_token(token_hash)
    if resolved is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid, expired, or revoked kiosk token",
        )
    if str(resolved.dashboard_id) != str(dashboard_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Kiosk token is not scoped to this dashboard",
        )
    return resolved


# [HUMAN REVIEW] Recognised by tests/api/pytest/test_rbac_matrix_api.py
require_kiosk_token.__authz__ = True  # type: ignore[attr-defined]


# ---------------------------------------------------------------------------
# Routes: Templates & Tenant Teams (U13-02, U13-03)
# ---------------------------------------------------------------------------


@router.get("/api/v1/dashboards/templates")
async def list_dashboard_templates(
    request: Request,
    _auth: AuthContext = Depends(require_permission("dashboards:read")),  # noqa: B008
) -> dict[str, Any]:
    from app.services.template_source import get_default_template_source

    templates: list[dict[str, Any]] = [tpl.model_dump() for tpl in DASHBOARD_TEMPLATES]
    source = getattr(request.app.state, "znv_template_source", None) or get_default_template_source()
    for entry in source.list_templates(include_hidden=False):
        templates.append(entry.to_template_dict())
    return {"templates": templates}


@router.get("/api/v1/dashboards/teams")
async def list_dashboard_teams(
    auth: AuthContext = Depends(require_permission("dashboards:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    teams = await store.list_teams(auth.tenant_id)
    return {"teams": [t.model_dump() for t in teams]}


def get_dashboard_query_client(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> PromQLClient:
    override = getattr(request.app.state, "dashboard_query_client", None)
    if override is not None:
        return override
    return get_promql_client(settings)


def get_dashboard_query_cache(request: Request) -> TenantQueryCache:
    override = getattr(request.app.state, "dashboard_query_cache", None)
    if override is not None:
        return override
    return default_query_cache


def get_dashboard_query_limiter(request: Request) -> TenantConcurrencyLimiter:
    override = getattr(request.app.state, "dashboard_query_limiter", None)
    if override is not None:
        return override
    return default_concurrency_limiter


@router.post("/api/v1/dashboards/query")
async def batch_query_dashboards(
    payload: DashboardBatchQueryRequest,
    auth: AuthContext = Depends(require_permission("metrics:read")),  # noqa: B008
    client: PromQLClient = Depends(get_dashboard_query_client),  # noqa: B008
    cache: TenantQueryCache = Depends(get_dashboard_query_cache),  # noqa: B008
    limiter: TenantConcurrencyLimiter = Depends(get_dashboard_query_limiter),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Execute a bounded, deduplicated, tenant-cached batch of dashboard queries."""
    try:
        resp = await execute_dashboard_batch_query(
            payload=payload,
            tenant_id=auth.tenant_id,
            client=client,
            cache=cache,
            limiter=limiter,
        )
        return resp.model_dump()
    except DashboardQueryLimitError as exc:
        headers = {"Retry-After": "1"} if exc.status_code == 503 else None
        detail: dict[str, Any] = {"message": exc.message}
        if exc.hint:
            detail["hint"] = exc.hint
        raise HTTPException(
            status_code=exc.status_code,
            detail=detail,
            headers=headers,
        ) from exc


# ---------------------------------------------------------------------------
# Routes: Custom Dashboards, Visibility & Versioning (U13-01, U13-03)
# ---------------------------------------------------------------------------


@router.get("/api/v1/dashboards")
async def list_dashboards(
    auth: AuthContext = Depends(require_permission("dashboards:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    rows = await store.list_dashboards(auth.tenant_id)
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    visible = [
        upgrade_v1_to_v2(d).model_dump() for d in rows if _can_view_dashboard(auth, d, user_teams)
    ]
    return {"dashboards": visible}


@router.post("/api/v1/dashboards", status_code=status.HTTP_201_CREATED)
async def create_dashboard(
    payload: DashboardCreateRequest,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    resolved_widgets = [w.model_dump() for w in payload.widgets]
    resolved_vars = _normalize_variables(payload.variables)
    resolved_range: DashboardTimeRange = payload.time_range

    if payload.template_key:
        tpl = _TEMPLATE_BY_KEY.get(payload.template_key)
        if tpl is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unknown dashboard template: {payload.template_key}",
            )
        if not resolved_widgets:
            resolved_widgets = [w.model_dump() for w in tpl.widgets]
        if not payload.variables or (
            not payload.variables.get("host") and not payload.variables.get("group")
        ):
            resolved_vars = _normalize_variables(tpl.variables)
        if "time_range" not in payload.model_fields_set:
            resolved_range = tpl.time_range

    owner_label = str(auth.actor_id) if auth.actor_id else auth.role
    created = await store.create_dashboard(
        tenant_id=auth.tenant_id,
        owner_id=auth.actor_id,
        owner_label=owner_label,
        payload=payload,
        resolved_widgets=resolved_widgets,
        resolved_variables=resolved_vars,
        resolved_time_range=resolved_range,
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.create",
        "dashboard",
        created.id,
        {
            "name": created.name,
            "visibility": created.visibility,
            "template_key": created.template_key,
        },
    )
    return {"dashboard": created.model_dump()}


from app.routers import dashboards_znv as _dashboards_znv  # noqa: E402

router.include_router(_dashboards_znv.router)


@router.get("/api/v1/dashboards/{dashboard_id}")
async def get_dashboard(
    dashboard_id: UUID,
    auth: AuthContext = Depends(require_permission("dashboards:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_view_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to view this dashboard",
        )
    return {"dashboard": upgrade_v1_to_v2(dashboard).model_dump()}


@router.put("/api/v1/dashboards/{dashboard_id}")
async def update_dashboard(
    dashboard_id: UUID,
    payload: DashboardUpdateRequest,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_edit_dashboard(auth, existing, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to edit this dashboard",
        )
    actor_label = str(auth.actor_id) if auth.actor_id else auth.role
    updated = await store.update_dashboard(
        auth.tenant_id, dashboard_id, auth.actor_id, actor_label, payload
    )
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.update",
        "dashboard",
        updated.id,
        {"version": updated.current_version, "name": updated.name},
    )
    if existing.visibility != updated.visibility or existing.team_id != updated.team_id:
        await audit.log(
            auth.tenant_id,
            auth.actor_id,
            "dashboard.visibility.change",
            "dashboard",
            updated.id,
            {
                "from_visibility": existing.visibility,
                "to_visibility": updated.visibility,
                "from_team_id": existing.team_id,
                "to_team_id": updated.team_id,
            },
        )
    return {"dashboard": updated.model_dump()}


@router.delete("/api/v1/dashboards/{dashboard_id}")
async def delete_dashboard(
    dashboard_id: UUID,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_edit_dashboard(auth, existing, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to delete this dashboard",
        )
    deleted = await store.delete_dashboard(auth.tenant_id, dashboard_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.delete",
        "dashboard",
        str(dashboard_id),
        {"name": existing.name},
    )
    return {"deleted": True, "id": str(dashboard_id)}


@router.post("/api/v1/dashboards/{dashboard_id}/duplicate", status_code=status.HTTP_201_CREATED)
async def duplicate_dashboard(
    dashboard_id: UUID,
    payload: DashboardDuplicateRequest | None = None,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    source = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_view_dashboard(auth, source, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to duplicate this dashboard",
        )
    req = payload or DashboardDuplicateRequest()
    copy_name = (req.name or f"{source.name} (copy)")[:120]
    copy_visibility: DashboardVisibility = req.visibility or source.visibility
    copy_team_id = req.team_id if req.team_id is not None else (
        UUID(source.team_id) if source.team_id else None
    )
    actor_label = str(auth.actor_id) if auth.actor_id else auth.role
    duplicated = await store.duplicate_dashboard(
        tenant_id=auth.tenant_id,
        source=source,
        owner_id=auth.actor_id,
        owner_label=actor_label,
        name=copy_name,
        visibility=copy_visibility,
        team_id=copy_team_id,
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.duplicate",
        "dashboard",
        duplicated.id,
        {"source_dashboard_id": source.id, "name": duplicated.name},
    )
    return {"dashboard": duplicated.model_dump()}


@router.get("/api/v1/dashboards/{dashboard_id}/versions")
async def list_dashboard_versions(
    dashboard_id: UUID,
    auth: AuthContext = Depends(require_permission("dashboards:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_view_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to view this dashboard",
        )
    versions = await store.list_versions(
        auth.tenant_id, dashboard_id, limit=MAX_VERSION_HISTORY_LIMIT
    )
    return {"versions": [v.model_dump() for v in versions]}


@router.post("/api/v1/dashboards/{dashboard_id}/versions/{version_number}/restore")
async def restore_dashboard_version(
    dashboard_id: UUID,
    version_number: int,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_edit_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to restore versions of this dashboard",
        )
    actor_label = str(auth.actor_id) if auth.actor_id else auth.role
    restored = await store.restore_version(
        auth.tenant_id, dashboard_id, version_number, auth.actor_id, actor_label
    )
    if restored is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard version not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.version.restore",
        "dashboard",
        restored.id,
        {
            "restored_from_version": version_number,
            "new_version": restored.current_version,
        },
    )
    return {"dashboard": restored.model_dump()}


# ---------------------------------------------------------------------------
# Routes: Scoped Copy-Once Kiosk Tokens & Read-Only Snapshot (U13-07)
# [HUMAN REVIEW]
# ---------------------------------------------------------------------------


@router.get("/api/v1/dashboards/{dashboard_id}/kiosk-tokens")
async def list_kiosk_tokens(
    dashboard_id: UUID,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_edit_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to manage kiosk tokens for this dashboard",
        )
    tokens = await store.list_kiosk_tokens(auth.tenant_id, dashboard_id)
    return {"tokens": [t.model_dump() for t in tokens]}


@router.post(
    "/api/v1/dashboards/{dashboard_id}/kiosk-tokens",
    status_code=status.HTTP_201_CREATED,
)
async def create_kiosk_token(
    dashboard_id: UUID,
    payload: KioskTokenCreateRequest,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Mint a copy-once SHA-256 hashed NOC kiosk token."""
    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_edit_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to mint kiosk tokens for this dashboard",
        )
    prefix = f"hbk_{secrets.token_hex(4)}"
    raw_token = f"{prefix}_{secrets.token_urlsafe(32)}"
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    expires_at = _now_utc() + timedelta(days=payload.ttl_days)

    meta = await store.create_kiosk_token(
        tenant_id=auth.tenant_id,
        dashboard_id=dashboard_id,
        name=payload.name,
        token_hash=token_hash,
        token_prefix=prefix,
        expires_at=expires_at,
        created_by=auth.actor_id,
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.kiosk_token.create",
        "dashboard_kiosk_token",
        meta.id,
        {
            "dashboard_id": str(dashboard_id),
            "name": meta.name,
            "token_prefix": meta.token_prefix,
            "expires_at": meta.expires_at,
        },
    )
    kiosk_url = f"#/dashboards/{dashboard_id}?kiosk=1"
    return {
        "token": raw_token,
        "kiosk_url": kiosk_url,
        "token_meta": meta.model_dump(),
    }


@router.delete("/api/v1/dashboards/{dashboard_id}/kiosk-tokens/{token_id}")
async def revoke_kiosk_token(
    dashboard_id: UUID,
    token_id: UUID,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Immediately revoke a scoped NOC kiosk token."""
    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_edit_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to revoke kiosk tokens for this dashboard",
        )
    revoked = await store.revoke_kiosk_token(auth.tenant_id, dashboard_id, token_id)
    if not revoked:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kiosk token not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.kiosk_token.revoke",
        "dashboard_kiosk_token",
        str(token_id),
        {"dashboard_id": str(dashboard_id)},
    )
    return {"revoked": True, "id": str(token_id)}


@router.get("/api/v1/kiosk/dashboards/{dashboard_id}")
async def get_kiosk_dashboard_snapshot(
    dashboard_id: UUID,
    kiosk: KioskAuthContext = Depends(require_kiosk_token),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Read-only single-dashboard NOC kiosk snapshot via X-Kiosk-Token."""
    await store.touch_kiosk_token(kiosk.tenant_id, kiosk.token_id)
    dashboard = await store.get_dashboard(kiosk.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    upgraded = upgrade_v1_to_v2(dashboard)
    kiosk_widgets = [
        w
        for w in upgraded.widgets
        if not (isinstance(w, dict) and str(w.get("type", "")) in KIOSK_EXCLUDED_WIDGET_TYPES)
    ]
    kiosk_dashboard = upgraded.model_copy(update={"widgets": kiosk_widgets})
    snapshot = await store.gather_telemetry_snapshot(kiosk.tenant_id)
    return {
        "dashboard": kiosk_dashboard.model_dump(),
        "snapshot": {
            "workspace_name": snapshot.workspace_name,
            "hosts": snapshot.hosts[:50],
            "incidents": snapshot.incidents[:50],
            "alert_rules_total": snapshot.alert_rules_total,
            "alert_rules_enabled": snapshot.alert_rules_enabled,
            "generated_at": _now_utc().isoformat(),
        },
        "kiosk": {
            "token_id": str(kiosk.token_id),
            "dashboard_id": str(kiosk.dashboard_id),
            "expires_at": _iso(kiosk.expires_at),
        },
    }


# ---------------------------------------------------------------------------
# Routes: Unified Saved Views (U13-04)
# ---------------------------------------------------------------------------


@router.get("/api/v1/saved-views")
async def list_saved_views(
    scope: SavedViewScope | None = None,
    pinned_nav: bool | None = None,
    pinned_home: bool | None = None,
    auth: AuthContext = Depends(require_permission("saved_views:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    views = await store.list_saved_views(
        auth.tenant_id,
        auth.actor_id,
        scope=scope,
        pinned_nav=pinned_nav,
        pinned_home=pinned_home,
    )
    return {"saved_views": [v.model_dump() for v in views]}


@router.post("/api/v1/saved-views", status_code=status.HTTP_201_CREATED)
async def create_saved_view(
    payload: SavedViewCreateRequest,
    auth: AuthContext = Depends(require_permission("saved_views:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    if payload.visibility == "workspace" and auth.role.lower() not in {"operator", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only operators and admins can create workspace-visible saved views",
        )
    created = await store.create_saved_view(auth.tenant_id, auth.actor_id, payload)
    return {"saved_view": created.model_dump()}


@router.patch("/api/v1/saved-views/{view_id}")
async def patch_saved_view(
    view_id: UUID,
    payload: SavedViewPatchRequest,
    auth: AuthContext = Depends(require_permission("saved_views:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_saved_view(auth.tenant_id, view_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved view not found")
    if not _can_manage_saved_view(auth, existing):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to update this saved view",
        )
    if payload.visibility == "workspace" and auth.role.lower() not in {"operator", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only operators and admins can share workspace-visible saved views",
        )
    updated = await store.patch_saved_view(auth.tenant_id, view_id, payload)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved view not found")
    return {"saved_view": updated.model_dump()}


@router.delete("/api/v1/saved-views/{view_id}")
async def delete_saved_view(
    view_id: UUID,
    auth: AuthContext = Depends(require_permission("saved_views:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_saved_view(auth.tenant_id, view_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved view not found")
    if not _can_manage_saved_view(auth, existing):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to delete this saved view",
        )
    deleted = await store.delete_saved_view(auth.tenant_id, view_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved view not found")
    return {"deleted": True, "id": str(view_id)}


# ---------------------------------------------------------------------------
# Routes: Offline Scheduled Reports (U13-05)
# ---------------------------------------------------------------------------


@router.get("/api/v1/reports")
async def list_reports(
    auth: AuthContext = Depends(require_permission("reports:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    reports = await store.list_reports(auth.tenant_id)
    return {"reports": [r.model_dump() for r in reports]}


@router.post("/api/v1/reports", status_code=status.HTTP_201_CREATED)
async def create_report(
    payload: ReportCreateRequest,
    auth: AuthContext = Depends(require_permission("reports:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    created = await store.create_report(auth.tenant_id, auth.actor_id, payload)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "report.schedule.create",
        "scheduled_report",
        created.id,
        {
            "name": created.name,
            "report_type": created.report_type,
            "format": created.format,
            "cadence": created.cadence,
            "recipient_count": len(created.recipients),
        },
    )
    return {"report": created.model_dump()}


@router.get("/api/v1/reports/runs/{run_id}/download")
async def download_report_run(
    run_id: UUID,
    auth: AuthContext = Depends(require_permission("reports:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> Response:
    artifact = await store.get_report_run_artifact(auth.tenant_id, run_id)
    if artifact is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report run not found")
    media_type = "application/pdf" if artifact.format == "pdf" else "text/csv; charset=utf-8"
    filename = _safe_filename(artifact.report_name, artifact.run_id, artifact.format)
    return Response(
        content=bytes(artifact.artifact_bytes),
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.put("/api/v1/reports/{report_id}")
async def update_report(
    report_id: UUID,
    payload: ReportUpdateRequest,
    auth: AuthContext = Depends(require_permission("reports:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.update_report(auth.tenant_id, report_id, payload)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "report.schedule.update",
        "scheduled_report",
        updated.id,
        {
            "name": updated.name,
            "report_type": updated.report_type,
            "format": updated.format,
            "cadence": updated.cadence,
            "enabled": updated.enabled,
        },
    )
    return {"report": updated.model_dump()}


@router.delete("/api/v1/reports/{report_id}")
async def delete_report(
    report_id: UUID,
    auth: AuthContext = Depends(require_permission("reports:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    existing = await store.get_report(auth.tenant_id, report_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    deleted = await store.delete_report(auth.tenant_id, report_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "report.schedule.delete",
        "scheduled_report",
        str(report_id),
        {"name": existing.name},
    )
    return {"deleted": True, "id": str(report_id)}


@router.post("/api/v1/reports/{report_id}/run", status_code=status.HTTP_201_CREATED)
async def run_report_now(
    report_id: UUID,
    auth: AuthContext = Depends(require_permission("reports:write")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
    audit: AuditLogger = Depends(get_dashboards_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    report = await store.get_report(auth.tenant_id, report_id)
    if report is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    run_at = _now_utc()
    snapshot = await store.gather_telemetry_snapshot(auth.tenant_id)
    artifact_bytes, row_count, summary = _build_report_artifact(report, snapshot, run_at)
    run_item = await store.record_report_run(
        auth.tenant_id,
        report,
        row_count=row_count,
        summary=summary,
        artifact_bytes=artifact_bytes,
        triggered_by=auth.actor_id,
        run_at=run_at,
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "report.run.trigger",
        "report_run",
        run_item.id,
        {
            "report_id": report.id,
            "report_type": report.report_type,
            "format": report.format,
            "byte_size": run_item.byte_size,
            "row_count": run_item.row_count,
        },
    )
    return {"run": run_item.model_dump()}


@router.get("/api/v1/reports/{report_id}/runs")
async def list_report_runs(
    report_id: UUID,
    auth: AuthContext = Depends(require_permission("reports:read")),  # noqa: B008
    store: DashboardsStore = Depends(get_dashboards_store),  # noqa: B008
) -> dict[str, Any]:
    report = await store.get_report(auth.tenant_id, report_id)
    if report is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    runs = await store.list_report_runs(auth.tenant_id, report_id, limit=50)
    return {"runs": [r.model_dump() for r in runs]}
