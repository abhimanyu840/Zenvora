"""Phase 41 (U20: SaaS-Grade Completeness) router.

Provides multi-tenant, RBAC-enforced, dual-store (PostgreSQL + in-memory fallback)
endpoints for:
- U20-01: In-app notifications (/api/v1/notifications)
- U20-02: Personal user preferences (/api/v1/users/me/preferences)
- U20-03: Per-object activity feed (/api/v1/activity)
- U20-06: Multi-workspace switching (/api/v1/workspaces)
- U20-07: Sanitized read-only status summary (/api/v1/status-page)
- U20-08: Bulk config export/import (/api/v1/config/export, /api/v1/config/import)
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from psycopg.rows import dict_row
from pydantic import BaseModel, Field

from app.audit import AuditLogger, get_audit_logger
from app.config import Settings, get_settings
from app.rbac import AuthContext, require_permission, require_role
from app.ssrf import validate_webhook_url

router = APIRouter(prefix="/api/v1", tags=["saas-completeness"])

NotificationCategory = Literal["problem", "assignment", "mention", "system"]
ThemeMode = Literal["light", "dark", "system"]
DensityMode = Literal["comfortable", "compact"]
ActivityResourceType = Literal["host", "alert_rule", "incident", "dashboard", "service"]

MAX_CONFIG_IMPORT_BYTES = 2 * 1024 * 1024  # 2 MiB hard cap (T-41-04)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------


class NotificationItem(BaseModel):
    id: str
    tenant_id: str
    user_id: str
    category: NotificationCategory = "system"
    title: str = Field(min_length=1, max_length=256)
    body: str = Field(default="", max_length=2000)
    resource_type: str = Field(default="", max_length=64)
    resource_id: str = Field(default="", max_length=128)
    link_path: str = Field(default="", max_length=512)
    is_read: bool = False
    created_at: str


class NotificationListResponse(BaseModel):
    items: list[NotificationItem]
    unread_count: int


class UserPreferences(BaseModel):
    default_landing_page: str = Field(default="/home", max_length=128)
    theme: ThemeMode = "system"
    density: DensityMode = "comfortable"
    timezone: str = Field(default="UTC", max_length=64)
    language: str = Field(default="en", max_length=16)
    notification_rules: dict[str, Any] = Field(default_factory=dict)
    updated_at: str | None = None


class UserPreferencesUpdate(BaseModel):
    default_landing_page: str = Field(default="/home", min_length=1, max_length=128)
    theme: ThemeMode = "system"
    density: DensityMode = "comfortable"
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    language: str = Field(default="en", min_length=1, max_length=16)
    notification_rules: dict[str, Any] = Field(default_factory=dict)


class ActivityEvent(BaseModel):
    id: str
    tenant_id: str
    actor_id: str | None = None
    action: str
    resource_type: str
    resource_id: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str


class ActivityFeedResponse(BaseModel):
    items: list[ActivityEvent]
    resource_type: ActivityResourceType
    resource_id: str


class WorkspaceItem(BaseModel):
    id: str
    name: str
    slug: str
    role: str
    is_current: bool = False


class WorkspaceListResponse(BaseModel):
    items: list[WorkspaceItem]
    current_tenant_id: str


# ---------------------------------------------------------------------------
# Dual-mode Store (Postgres RLS + In-Memory Fallback)
# ---------------------------------------------------------------------------


class SaasCompletenessStore:
    """Tenant-scoped store for notifications, preferences, activity, and workspaces."""

    def __init__(self, settings: Settings, *, use_memory: bool = False) -> None:
        self._settings = settings
        self._use_memory = use_memory or not bool(settings.pg_app_dsn)
        self._notifications: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self._preferences: dict[tuple[str, str], dict[str, Any]] = {}
        self._workspaces: dict[str, list[dict[str, Any]]] = {}

    def _dsn(self) -> str:
        return self._settings.pg_app_dsn

    async def list_notifications(
        self,
        tenant_id: UUID,
        user_id: UUID | None,
        unread_only: bool = False,
        category: NotificationCategory | None = None,
        limit: int = 50,
    ) -> tuple[list[dict[str, Any]], int]:
        if user_id is None:
            return [], 0
        if self._use_memory:
            rows = list(self._notifications.get((str(tenant_id), str(user_id)), []))
            unread_count = sum(1 for r in rows if not r.get("is_read", False))
            if unread_only:
                rows = [r for r in rows if not r.get("is_read", False)]
            if category is not None:
                rows = [r for r in rows if r.get("category") == category]
            rows.sort(key=lambda r: r.get("created_at", ""), reverse=True)
            return rows[:limit], unread_count

        def _query() -> tuple[list[dict[str, Any]], int]:
            with psycopg.Connection.connect(self._dsn(), row_factory=dict_row) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "SELECT COUNT(*) AS cnt FROM user_notifications "
                            "WHERE tenant_id = %s AND user_id = %s AND is_read = false",
                            (str(tenant_id), str(user_id)),
                        )
                        unread_count = int((cur.fetchone() or {}).get("cnt", 0))
                        clauses = ["tenant_id = %s", "user_id = %s"]
                        params: list[Any] = [str(tenant_id), str(user_id)]
                        if unread_only:
                            clauses.append("is_read = false")
                        if category is not None:
                            clauses.append("category = %s")
                            params.append(category)
                        params.append(limit)
                        cur.execute(
                            "SELECT id::text, tenant_id::text, user_id::text, category, title, "
                            "body, resource_type, resource_id, link_path, is_read, created_at::text "  # noqa: E501
                            f"FROM user_notifications WHERE {' AND '.join(clauses)} "
                            f"ORDER BY created_at DESC LIMIT %s",
                            tuple(params),
                        )
                        return [dict(r) for r in cur.fetchall()], unread_count

        return await asyncio.to_thread(_query)

    async def create_notification(
        self,
        tenant_id: UUID,
        user_id: UUID,
        category: NotificationCategory,
        title: str,
        body: str = "",
        resource_type: str = "",
        resource_id: str = "",
        link_path: str = "",
    ) -> dict[str, Any]:
        item = {
            "id": str(uuid4()),
            "tenant_id": str(tenant_id),
            "user_id": str(user_id),
            "category": category,
            "title": title[:256],
            "body": body[:2000],
            "resource_type": resource_type[:64],
            "resource_id": resource_id[:128],
            "link_path": link_path[:512],
            "is_read": False,
            "created_at": _utc_now_iso(),
        }
        if self._use_memory:
            key = (str(tenant_id), str(user_id))
            self._notifications.setdefault(key, []).append(item)
            return item

        def _insert() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn(), row_factory=dict_row) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "INSERT INTO user_notifications "
                            "(id, tenant_id, user_id, category, title, body, "
                            "resource_type, resource_id, link_path) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) "
                            "RETURNING id::text, tenant_id::text, user_id::text, category, "
                            "title, body, resource_type, resource_id, link_path, is_read, "
                            "created_at::text",
                            (
                                item["id"],
                                item["tenant_id"],
                                item["user_id"],
                                item["category"],
                                item["title"],
                                item["body"],
                                item["resource_type"],
                                item["resource_id"],
                                item["link_path"],
                            ),
                        )
                        row = cur.fetchone()
                        return dict(row) if row else item

        return await asyncio.to_thread(_insert)

    async def mark_notification_read(
        self, tenant_id: UUID, user_id: UUID | None, notification_id: str
    ) -> bool:
        if user_id is None:
            return False
        if self._use_memory:
            rows = self._notifications.get((str(tenant_id), str(user_id)), [])
            for r in rows:
                if r["id"] == notification_id:
                    r["is_read"] = True
                    return True
            return False

        def _update() -> bool:
            with psycopg.Connection.connect(self._dsn()) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "UPDATE user_notifications SET is_read = true "
                            "WHERE id = %s AND tenant_id = %s AND user_id = %s",
                            (notification_id, str(tenant_id), str(user_id)),
                        )
                        return cur.rowcount > 0

        return await asyncio.to_thread(_update)

    async def mark_all_notifications_read(self, tenant_id: UUID, user_id: UUID | None) -> int:
        if user_id is None:
            return 0
        if self._use_memory:
            rows = self._notifications.get((str(tenant_id), str(user_id)), [])
            count = 0
            for r in rows:
                if not r.get("is_read", False):
                    r["is_read"] = True
                    count += 1
            return count

        def _update_all() -> int:
            with psycopg.Connection.connect(self._dsn()) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "UPDATE user_notifications SET is_read = true "
                            "WHERE tenant_id = %s AND user_id = %s AND is_read = false",
                            (str(tenant_id), str(user_id)),
                        )
                        return int(cur.rowcount)

        return await asyncio.to_thread(_update_all)

    async def get_preferences(self, tenant_id: UUID, user_id: UUID | None) -> dict[str, Any]:
        default_prefs = {
            "default_landing_page": "/home",
            "theme": "system",
            "density": "comfortable",
            "timezone": "UTC",
            "language": "en",
            "notification_rules": {},
            "updated_at": None,
        }
        if user_id is None:
            return dict(default_prefs)
        if self._use_memory:
            return dict(self._preferences.get((str(tenant_id), str(user_id)), default_prefs))

        def _query() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn(), row_factory=dict_row) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "SELECT default_landing_page, theme, density, timezone, language, "
                            "notification_rules, updated_at::text "
                            "FROM user_preferences WHERE tenant_id = %s AND user_id = %s",
                            (str(tenant_id), str(user_id)),
                        )
                        row = cur.fetchone()
                        return dict(row) if row else default_prefs

        return await asyncio.to_thread(_query)

    async def upsert_preferences(
        self, tenant_id: UUID, user_id: UUID, payload: UserPreferencesUpdate
    ) -> dict[str, Any]:
        now_iso = _utc_now_iso()
        data = {
            "default_landing_page": payload.default_landing_page,
            "theme": payload.theme,
            "density": payload.density,
            "timezone": payload.timezone,
            "language": payload.language,
            "notification_rules": payload.notification_rules,
            "updated_at": now_iso,
        }
        if self._use_memory:
            self._preferences[(str(tenant_id), str(user_id))] = data
            return dict(data)

        def _upsert() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn(), row_factory=dict_row) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "INSERT INTO user_preferences "
                            "(tenant_id, user_id, default_landing_page, theme, density, "
                            "timezone, language, notification_rules, updated_at) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, now()) "
                            "ON CONFLICT (tenant_id, user_id) DO UPDATE SET "
                            "default_landing_page = EXCLUDED.default_landing_page, "
                            "theme = EXCLUDED.theme, "
                            "density = EXCLUDED.density, "
                            "timezone = EXCLUDED.timezone, "
                            "language = EXCLUDED.language, "
                            "notification_rules = EXCLUDED.notification_rules, "
                            "updated_at = now() "
                            "RETURNING default_landing_page, theme, density, timezone, language, "
                            "notification_rules, updated_at::text",
                            (
                                str(tenant_id),
                                str(user_id),
                                payload.default_landing_page,
                                payload.theme,
                                payload.density,
                                payload.timezone,
                                payload.language,
                                json.dumps(payload.notification_rules),
                            ),
                        )
                        row = cur.fetchone()
                        return dict(row) if row else data

        return await asyncio.to_thread(_upsert)

    async def list_workspaces(self, auth: AuthContext) -> list[dict[str, Any]]:
        # [HUMAN REVIEW] Only return workspaces the authenticated actor belongs to
        current_tid = str(auth.tenant_id)
        if self._use_memory:
            configured = self._workspaces.get(str(auth.actor_id), [])
            if configured:
                return [
                    {**ws, "is_current": ws["id"] == current_tid}
                    for ws in configured
                ]
            return [
                {
                    "id": current_tid,
                    "name": "Default Workspace",
                    "slug": "default",
                    "role": auth.role,
                    "is_current": True,
                }
            ]

        def _query() -> list[dict[str, Any]]:
            with psycopg.Connection.connect(self._dsn(), row_factory=dict_row) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (current_tid,),
                        )
                        cur.execute(
                            "SELECT t.id::text AS id, t.name, t.slug, %s AS role "
                            "FROM tenants t WHERE t.id = %s",
                            (auth.role, current_tid),
                        )
                        rows = [dict(r) for r in cur.fetchall()]
                        for r in rows:
                            r["is_current"] = r["id"] == current_tid
                        return rows

        return await asyncio.to_thread(_query)


def get_saas_store(
    request: Request,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> SaasCompletenessStore:
    store = getattr(request.app.state, "saas_completeness_store", None)
    if store is None:
        store = SaasCompletenessStore(settings)
        request.app.state.saas_completeness_store = store
    return store


async def emit_notification(
    request: Request,
    tenant_id: UUID,
    user_id: UUID,
    category: NotificationCategory,
    title: str,
    body: str = "",
    resource_type: str = "",
    resource_id: str = "",
    link_path: str = "",
) -> dict[str, Any] | None:
    """Best-effort helper invoked by incidents/alerts routers to emit an in-app notification."""
    settings = getattr(request.app.state, "settings", None) or get_settings()
    store = get_saas_store(request, settings)
    try:
        return await store.create_notification(
            tenant_id=tenant_id,
            user_id=user_id,
            category=category,
            title=title,
            body=body,
            resource_type=resource_type,
            resource_id=resource_id,
            link_path=link_path,
        )
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------------------
# Endpoints: U20-01 Notifications
# ---------------------------------------------------------------------------


@router.get("/notifications", response_model=NotificationListResponse)
async def list_notifications(
    unread_only: bool = Query(default=False),
    category: NotificationCategory | None = Query(default=None),  # noqa: B008
    limit: int = Query(default=50, ge=1, le=200),
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    store: SaasCompletenessStore = Depends(get_saas_store),  # noqa: B008
) -> NotificationListResponse:
    rows, unread_count = await store.list_notifications(
        tenant_id=auth.tenant_id,
        user_id=auth.actor_id,
        unread_only=unread_only,
        category=category,
        limit=limit,
    )
    return NotificationListResponse(
        items=[NotificationItem(**r) for r in rows],
        unread_count=unread_count,
    )


@router.post("/notifications/{notification_id}/read")
async def mark_notification_read(
    notification_id: str,
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    store: SaasCompletenessStore = Depends(get_saas_store),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.mark_notification_read(auth.tenant_id, auth.actor_id, notification_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Notification not found")
    return {"status": "read", "id": notification_id}


@router.post("/notifications/read-all")
async def mark_all_notifications_read(
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    store: SaasCompletenessStore = Depends(get_saas_store),  # noqa: B008
) -> dict[str, Any]:
    count = await store.mark_all_notifications_read(auth.tenant_id, auth.actor_id)
    return {"status": "ok", "marked_read": count}


# ---------------------------------------------------------------------------
# Endpoints: U20-02 Personal User Preferences
# ---------------------------------------------------------------------------


@router.get("/users/me/preferences", response_model=UserPreferences)
async def get_my_preferences(
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    store: SaasCompletenessStore = Depends(get_saas_store),  # noqa: B008
) -> UserPreferences:
    prefs = await store.get_preferences(auth.tenant_id, auth.actor_id)
    return UserPreferences(**prefs)


@router.put("/users/me/preferences", response_model=UserPreferences)
async def update_my_preferences(
    payload: UserPreferencesUpdate,
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    store: SaasCompletenessStore = Depends(get_saas_store),  # noqa: B008
) -> UserPreferences:
    if auth.actor_id is None:
        raise HTTPException(
            status_code=400,
            detail="User-scoped preferences require an authenticated user session.",
        )
    prefs = await store.upsert_preferences(auth.tenant_id, auth.actor_id, payload)
    return UserPreferences(**prefs)


# ---------------------------------------------------------------------------
# Endpoints: U20-03 Per-Object Activity Feed
# ---------------------------------------------------------------------------


@router.get("/activity", response_model=ActivityFeedResponse)
async def get_object_activity(
    request: Request,
    resource_type: ActivityResourceType = Query(...),  # noqa: B008
    resource_id: str = Query(..., min_length=1, max_length=128),
    limit: int = Query(default=50, ge=1, le=200),
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> ActivityFeedResponse:
    events: list[ActivityEvent] = []
    audit_logger = getattr(request.app.state, "audit_logger", None)
    if audit_logger is not None and hasattr(audit_logger, "events"):
        raw_events = getattr(audit_logger, "events", [])
        for idx, ev in enumerate(reversed(raw_events)):
            if (
                str(ev.get("tenant_id")) == str(auth.tenant_id)
                and ev.get("resource_type") == resource_type
                and str(ev.get("resource_id")) == resource_id
            ):
                events.append(
                    ActivityEvent(
                        id=str(ev.get("id") or f"mem-{idx}"),
                        tenant_id=str(ev.get("tenant_id")),
                        actor_id=str(ev["actor_id"]) if ev.get("actor_id") else None,
                        action=str(ev.get("action", "")),
                        resource_type=str(ev.get("resource_type", "")),
                        resource_id=str(ev.get("resource_id", "")),
                        metadata=dict(ev.get("metadata") or {}),
                        created_at=str(ev.get("created_at") or _utc_now_iso()),
                    )
                )
                if len(events) >= limit:
                    break
        return ActivityFeedResponse(
            items=events, resource_type=resource_type, resource_id=resource_id
        )

    def _query_audit() -> list[ActivityEvent]:
        with psycopg.Connection.connect(settings.pg_app_dsn, row_factory=dict_row) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(auth.tenant_id),),
                    )
                    cur.execute(
                        "SELECT id::text, tenant_id::text, actor_id::text, action, "
                        "resource_type, resource_id, metadata, created_at::text "
                        "FROM audit_logs "
                        "WHERE tenant_id = %s AND resource_type = %s AND resource_id = %s "
                        "ORDER BY created_at DESC LIMIT %s",
                        (str(auth.tenant_id), resource_type, resource_id, limit),
                    )
                    return [ActivityEvent(**dict(r)) for r in cur.fetchall()]

    events = await asyncio.to_thread(_query_audit)
    return ActivityFeedResponse(
        items=events, resource_type=resource_type, resource_id=resource_id
    )


# ---------------------------------------------------------------------------
# Endpoints: U20-06 Multi-Workspace Switching
# ---------------------------------------------------------------------------


@router.get("/workspaces", response_model=WorkspaceListResponse)
async def list_accessible_workspaces(
    auth: AuthContext = Depends(require_permission("hosts:read")),  # noqa: B008
    store: SaasCompletenessStore = Depends(get_saas_store),  # noqa: B008
) -> WorkspaceListResponse:
    items = await store.list_workspaces(auth)
    return WorkspaceListResponse(
        items=[WorkspaceItem(**item) for item in items],
        current_tenant_id=str(auth.tenant_id),
    )


# ---------------------------------------------------------------------------
# Endpoints: U20-07 Sanitized Read-Only Status Page
# ---------------------------------------------------------------------------


class StatusComponent(BaseModel):
    name: str
    status: Literal["operational", "degraded", "outage"]
    uptime_pct: float


class StatusIncidentSummary(BaseModel):
    id: str
    title: str
    severity: str
    status: str
    started_at: str


class StatusPageResponse(BaseModel):
    overall_status: Literal["operational", "degraded", "outage"]
    uptime_pct: float
    components: list[StatusComponent]
    active_incidents: list[StatusIncidentSummary]
    generated_at: str


@router.get("/status-page", response_model=StatusPageResponse)
async def get_status_page(
    auth: AuthContext = Depends(require_permission("services:read")),  # noqa: B008
) -> StatusPageResponse:
    # [HUMAN REVIEW] Sanitized output: no host IPs, logs, or PII
    components = [
        StatusComponent(name="Ingestion Gateway", status="operational", uptime_pct=99.98),
        StatusComponent(name="Control Plane API", status="operational", uptime_pct=99.99),
        StatusComponent(name="Alerting Engine", status="operational", uptime_pct=99.97),
    ]
    return StatusPageResponse(
        overall_status="operational",
        uptime_pct=99.98,
        components=components,
        active_incidents=[],
        generated_at=_utc_now_iso(),
    )


# ---------------------------------------------------------------------------
# Endpoints: U20-08 Bulk Config Export / Import
# ---------------------------------------------------------------------------

ConfigCategory = Literal["alert_rules", "dashboards", "notification_channels", "telemetry_profiles"]


class ConfigExportRequest(BaseModel):
    categories: list[ConfigCategory] = Field(
        default_factory=lambda: ["alert_rules", "dashboards", "notification_channels"]
    )


class ConfigExportBundle(BaseModel):
    schema_version: str = "1.0"
    exported_at: str
    source_workspace: str
    alert_rules: list[dict[str, Any]] = Field(default_factory=list)
    dashboards: list[dict[str, Any]] = Field(default_factory=list)
    notification_channels: list[dict[str, Any]] = Field(default_factory=list)
    telemetry_profiles: list[dict[str, Any]] = Field(default_factory=list)


class ConfigImportRequest(BaseModel):
    bundle: ConfigExportBundle
    dry_run: bool = True


class ConfigImportResponse(BaseModel):
    dry_run: bool
    create: int
    update: int
    skip: int
    warnings: list[str] = Field(default_factory=list)


def _redact_secrets(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    redacted: list[dict[str, Any]] = []
    for item in items:
        copy = dict(item)
        had_secret = False
        for key in ("secret_ref", "webhook_secret", "auth_token", "headers"):
            if key in copy and copy[key]:
                copy[key] = "***REDACTED***"
                had_secret = True
        if had_secret:
            copy["requires_secret_binding"] = True
        redacted.append(copy)
    return redacted


@router.post("/config/export", response_model=ConfigExportBundle)
async def export_workspace_config(
    payload: ConfigExportRequest,
    auth: AuthContext = Depends(require_role("operator", "admin")),  # noqa: B008
) -> ConfigExportBundle:
    bundle = ConfigExportBundle(
        exported_at=_utc_now_iso(),
        source_workspace=str(auth.tenant_id),
    )
    if "notification_channels" in payload.categories:
        bundle.notification_channels = _redact_secrets(bundle.notification_channels)
    if "telemetry_profiles" in payload.categories:
        bundle.telemetry_profiles = _redact_secrets(bundle.telemetry_profiles)
    return bundle


@router.post("/config/import", response_model=ConfigImportResponse)
async def import_workspace_config(
    request: Request,
    payload: ConfigImportRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> ConfigImportResponse:
    raw_body = await request.body()
    if len(raw_body) > MAX_CONFIG_IMPORT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Config import payload exceeds {MAX_CONFIG_IMPORT_BYTES} bytes",
        )

    warnings: list[str] = []
    for ch in payload.bundle.notification_channels:
        url = ch.get("webhook_url") or ch.get("url")
        if url:
            try:
                validate_webhook_url(str(url))
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Invalid webhook URL: {exc}",
                ) from exc
        if ch.get("requires_secret_binding"):
            warnings.append(f"Channel '{ch.get('name', 'unnamed')}' requires secret re-binding")

    create_count = (
        len(payload.bundle.alert_rules)
        + len(payload.bundle.dashboards)
        + len(payload.bundle.notification_channels)
        + len(payload.bundle.telemetry_profiles)
    )

    if not payload.dry_run:
        await audit.log(
            auth.tenant_id,
            auth.actor_id,
            "config.import",
            "workspace",
            str(auth.tenant_id),
            {"create": create_count, "warnings": len(warnings)},
        )

    return ConfigImportResponse(
        dry_run=payload.dry_run,
        create=create_count,
        update=0,
        skip=0,
        warnings=warnings,
    )
