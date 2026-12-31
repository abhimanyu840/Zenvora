"""Isolated sub-router for .znv v1 export, import preview, import commit, and template instantiation.

[HUMAN REVIEW] HR-D2, HR-D4, HR-D5, HR-D9:
- Mounted strictly before ``GET /api/v1/dashboards/{dashboard_id}`` in ``dashboards.py``.
- Raw request bodies are capped at 1 MiB pre-parse on import endpoints.
- In-process rate limiter enforces 10 req/min/user (HTTP 429) on import endpoints.
- Export strips tenant/owner/team/visibility/kiosk/share/secret data; ``portable=true``
  replaces concrete host identifiers with ``$host_id`` and emits ``X-Znv-Portable-Changes``.
- Import forces ``visibility='private'``, ``schema_version=2``, and caller's ``tenant_id``/``actor_id``.
- ``origin`` (``"builtin" | "imported"``) is strictly separated from ``signature_status``
  (``"verified" | "unsigned" | "invalid"``).
"""

from __future__ import annotations

import json
import re
import threading
import time
from collections import OrderedDict, deque
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import ValidationError

from app.audit import AuditLogger
from app.auth import AuthContext
from app.rbac import require_permission
from app.services.template_source import TemplateSource, get_default_template_source
from app.services.znv_format import (
    MAX_ZNV_BYTES,
    ZNV_FORMAT_VERSION,
    ZNV_KIND,
    ZnvDashboard,
    ZnvValidationError,
    compute_sha256,
    format_znv_json,
    scan_tree_for_safety,
    validate_znv_document,
)

router = APIRouter(tags=["dashboards-znv"])

APP_VERSION = "0.1.0"
IMPORT_RATE_LIMIT_MAX = 10
IMPORT_RATE_LIMIT_WINDOW_SECONDS = 60.0

ConflictMode = Literal["copy", "replace", "cancel"]

_SLUG_RE = re.compile(r"[^a-z0-9-]+")
_HOST_FILTER_LABELS = frozenset({"host", "host_id", "hostname", "node", "instance"})
_STRIPPED_EXPORT_KEYS = frozenset(
    {
        "tenant_id",
        "owner_id",
        "owner_label",
        "team_id",
        "visibility",
        "kiosk_token",
        "kiosk_tokens",
        "share_url",
        "share_link",
        "share_links",
        "versions",
        "version_history",
        "api_key",
        "token",
        "secret",
        "password",
        "authorization",
    }
)
_ZNV_ID_SAFE_RE = re.compile(r"[^a-z0-9._-]+")
_VERSION_PART_RE = re.compile(r"\d+")
_ZNV_QUERY_KEYS = frozenset(
    {"id", "metric", "promql", "agg", "group_by", "matchers", "regex", "legend", "unit", "disabled"}
)
_RATE_LIMIT_MAX_BUCKETS = 10_000


class ImportRateLimiter:
    """In-process sliding-window rate limiter keyed by (tenant_id, actor)."""

    def __init__(
        self,
        max_requests: int = IMPORT_RATE_LIMIT_MAX,
        window_seconds: float = IMPORT_RATE_LIMIT_WINDOW_SECONDS,
        max_buckets: int = _RATE_LIMIT_MAX_BUCKETS,
    ) -> None:
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._max_buckets = max(1, max_buckets)
        self._buckets: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = threading.Lock()

    def check(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self._window_seconds
        with self._lock:
            dq = self._buckets.get(key)
            if dq is not None:
                while dq and dq[0] <= cutoff:
                    dq.popleft()
                if not dq:
                    self._buckets.pop(key, None)
                    dq = None

            if dq is not None and len(dq) >= self._max_requests:
                self._buckets.move_to_end(key)
                retry_after = max(1, int(self._window_seconds - (now - dq[0])) + 1)
                return False, retry_after

            if dq is None:
                while len(self._buckets) >= self._max_buckets:
                    self._buckets.popitem(last=False)
                dq = deque()
                self._buckets[key] = dq
            else:
                self._buckets.move_to_end(key)
            dq.append(now)
            return True, 0


default_import_rate_limiter = ImportRateLimiter()


def get_znv_import_rate_limiter(request: Request) -> ImportRateLimiter:
    override = getattr(request.app.state, "znv_import_rate_limiter", None)
    if override is not None:
        return override
    return default_import_rate_limiter


def get_znv_template_source(request: Request) -> TemplateSource:
    override = getattr(request.app.state, "znv_template_source", None)
    if override is not None:
        return override
    return get_default_template_source()


def _rate_limit_or_429(limiter: ImportRateLimiter, auth: AuthContext) -> None:
    actor_key = str(auth.actor_id) if auth.actor_id else auth.role
    allowed, retry_after = limiter.check(f"{auth.tenant_id}:{actor_key}")
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={
                "code": "rate_limit_exceeded",
                "message": (
                    f"Import rate limit exceeded ({IMPORT_RATE_LIMIT_MAX} requests per "
                    f"{int(IMPORT_RATE_LIMIT_WINDOW_SECONDS)} seconds)"
                ),
            },
            headers={"Retry-After": str(retry_after)},
        )


async def _read_bounded_body(request: Request, max_bytes: int = MAX_ZNV_BYTES) -> bytes:
    """Read raw body enforcing the 1 MiB cap before JSON parsing."""
    cl_header = request.headers.get("content-length")
    if cl_header is not None:
        try:
            declared = int(cl_header)
        except ValueError:
            declared = 0
        if declared > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "payload_too_large",
                    "message": f".znv payload exceeds maximum size of {max_bytes} bytes",
                },
            )

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "payload_too_large",
                    "message": (
                        f".znv payload size exceeds maximum of {max_bytes} bytes"
                    ),
                },
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _parse_version_tuple(raw: str) -> tuple[int, ...]:
    nums = [int(n) for n in _VERSION_PART_RE.findall(raw)]
    return tuple(nums[:4]) if nums else (0,)


def _is_version_newer(required: str, current: str) -> bool:
    req = _parse_version_tuple(required)
    cur = _parse_version_tuple(current)
    width = max(len(req), len(cur))
    req_padded = req + (0,) * (width - len(req))
    cur_padded = cur + (0,) * (width - len(cur))
    return req_padded > cur_padded


def _slugify(name: str) -> str:
    slug = _SLUG_RE.sub("-", name.strip().lower()).strip("-")
    return (slug or "dashboard")[:48]


def _sanitize_znv_id(raw: str) -> str:
    cleaned = _ZNV_ID_SAFE_RE.sub("-", raw.strip().lower()).strip("-._")
    if not cleaned:
        return "exported-dashboard"
    return cleaned[:128]


def _strip_sensitive_keys(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {
            k: _strip_sensitive_keys(v)
            for k, v in obj.items()
            if str(k).lower() not in _STRIPPED_EXPORT_KEYS
        }
    if isinstance(obj, list):
        return [_strip_sensitive_keys(item) for item in obj]
    return obj


def _portableize_promql(
    promql: str,
    widget_id: str,
    changes: list[dict[str, str]],
) -> str:
    def _replace(match: re.Match[str]) -> str:
        label, op, val = match.group(1), match.group(2), match.group(3)
        if label in _HOST_FILTER_LABELS and val and not val.startswith("$"):
            changes.append(
                {
                    "widget_id": widget_id,
                    "field": f"queries.promql.{label}",
                    "from": val,
                    "to": "$host_id",
                }
            )
            return f'{label}{op}"$host_id"'
        return match.group(0)

    return re.sub(r'([a-zA-Z_][a-zA-Z0-9_]*)(=~|!=|=)"([^"]+)"', _replace, promql)


def _export_dashboard_to_znv(
    dashboard: Any,
    *,
    portable: bool = True,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Convert a DashboardItem into a sanitized canonical .znv v1 dict."""
    changes: list[dict[str, str]] = []
    exported_id = _sanitize_znv_id(
        dashboard.znv_id or dashboard.template_key or _slugify(dashboard.name)
    )
    if exported_id.startswith("zenvora.builtin."):
        exported_id = exported_id.removeprefix("zenvora.builtin.") or "exported-dashboard"

    variables: list[dict[str, Any]] = []
    has_host_var = False
    for var_name, var_val in (dashboard.variables or {}).items():
        if not var_name or str(var_name).lower() in _STRIPPED_EXPORT_KEYS:
            continue
        default_val: str | None = str(var_val) if var_val else None
        if portable and var_name in _HOST_FILTER_LABELS and default_val and not default_val.startswith("$"):
            changes.append(
                {
                    "widget_id": "*",
                    "field": f"variables.{var_name}",
                    "from": default_val,
                    "to": "$host_id",
                }
            )
            default_val = "$host_id"
        var_type = "host" if var_name in _HOST_FILTER_LABELS else "custom"
        if var_name == "host_id" or var_type == "host":
            has_host_var = True
        entry: dict[str, Any] = {"name": str(var_name), "type": var_type}
        if default_val is not None:
            entry["default"] = default_val
        variables.append(entry)

    required_metrics: set[str] = set()
    znv_widgets: list[dict[str, Any]] = []
    for raw_widget in dashboard.widgets or []:
        if not isinstance(raw_widget, dict):
            continue
        w_id = str(raw_widget.get("id") or "w-1")
        w_type = str(raw_widget.get("type") or "chart")
        w_title = str(raw_widget.get("title") or "Untitled Widget")
        layout = {
            "x": max(0, min(12, int(raw_widget.get("x", 0) or 0))),
            "y": max(0, min(1000, int(raw_widget.get("y", 0) or 0))),
            "w": max(1, min(12, int(raw_widget.get("w", 6) or 6))),
            "h": max(1, min(100, int(raw_widget.get("h", 3) or 3))),
        }
        raw_cfg = _strip_sensitive_keys(dict(raw_widget.get("config") or {}))
        znv_widget: dict[str, Any] = {
            "id": w_id,
            "type": w_type,
            "title": w_title,
            "layout": layout,
        }

        queries_out: list[dict[str, Any]] = []
        raw_queries = raw_cfg.pop("queries", None)
        if isinstance(raw_queries, list):
            for q_idx, raw_q in enumerate(raw_queries[:4]):
                if not isinstance(raw_q, dict):
                    continue
                q_raw = _strip_sensitive_keys(dict(raw_q))
                q_copy: dict[str, Any] = {}
                for k, v in q_raw.items():
                    if k in ("metricName", "metric_name") and "metric" not in q_raw:
                        q_copy["metric"] = v
                    elif k == "aggregation" and "agg" not in q_raw:
                        q_copy["agg"] = v
                    elif k in ("splitBy", "by_labels") and "group_by" not in q_raw:
                        if isinstance(v, str):
                            q_copy["group_by"] = [v] if v.strip() else []
                        elif isinstance(v, list):
                            q_copy["group_by"] = [str(item) for item in v if str(item).strip()]
                    elif k in ("rawQuery", "raw_query") and "promql" not in q_raw:
                        q_copy["promql"] = v
                    elif k in _ZNV_QUERY_KEYS or str(k).startswith("x-"):
                        q_copy[k] = v

                q_copy.setdefault("id", chr(ord("A") + q_idx))
                if isinstance(q_copy.get("metric"), str) and q_copy["metric"]:
                    required_metrics.add(q_copy["metric"])
                if portable and isinstance(q_copy.get("matchers"), list):
                    for matcher in q_copy["matchers"]:
                        if (
                            isinstance(matcher, dict)
                            and matcher.get("label") in _HOST_FILTER_LABELS
                            and isinstance(matcher.get("value"), str)
                            and matcher["value"]
                            and not matcher["value"].startswith("$")
                        ):
                            changes.append(
                                {
                                    "widget_id": w_id,
                                    "field": f"queries.{q_copy['id']}.matchers.{matcher['label']}",
                                    "from": matcher["value"],
                                    "to": "$host_id",
                                }
                            )
                            matcher["value"] = "$host_id"
                if portable and isinstance(q_copy.get("promql"), str):
                    q_copy["promql"] = _portableize_promql(q_copy["promql"], w_id, changes)
                queries_out.append(q_copy)
        if queries_out:
            znv_widget["queries"] = queries_out

        for key in ("description", "formula", "series_overrides", "display", "annotations", "text"):
            if key in raw_cfg and raw_cfg[key] is not None:
                znv_widget[key] = raw_cfg.pop(key)

        if raw_cfg:
            znv_widget["options"] = raw_cfg

        znv_widgets.append(znv_widget)

    if portable and changes and not has_host_var:
        variables.append({"name": "host_id", "type": "host", "label": "Host"})

    doc: dict[str, Any] = {
        "znv": ZNV_FORMAT_VERSION,
        "kind": ZNV_KIND,
        "id": exported_id,
        "title": str(dashboard.name),
        "description": str(dashboard.description or ""),
        "version": str(dashboard.template_version or f"{dashboard.current_version}.0.0"),
        "min_app_version": APP_VERSION,
        "tags": [],
        "requires": {
            "metrics": sorted(required_metrics),
            "sources": [],
        },
        "variables": variables,
        "time": {
            "range": str(dashboard.time_range or "1h"),
        },
        "widgets": znv_widgets,
        "integrity": {
            "sha256": "0" * 64,
        },
    }
    doc["integrity"]["sha256"] = compute_sha256(doc)
    scan_tree_for_safety(doc)
    try:
        ZnvDashboard.model_validate(doc)
    except ValidationError as exc:
        first = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(p) for p in first.get("loc", ()))
        msg = first.get("msg", str(exc))
        raise ZnvValidationError("schema_validation_failed", msg, path=loc or None) from exc
    return doc, changes


def _znv_dashboard_to_payloads(
    znv: ZnvDashboard,
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Convert validated ZnvDashboard widgets/variables into DashboardItem storage format."""
    variables: dict[str, str] = {"host": "", "group": ""}
    for var in znv.variables:
        variables[var.name] = var.default or ""

    widgets: list[dict[str, Any]] = []
    for idx, widget in enumerate(znv.widgets):
        layout = widget.layout
        config: dict[str, Any] = {}
        if widget.description is not None:
            config["description"] = widget.description
        if widget.queries:
            config["queries"] = [q.model_dump(exclude_none=True) for q in widget.queries]
        if widget.formula is not None:
            config["formula"] = widget.formula
            formula_expr = widget.formula.strip()
            if formula_expr:
                queries_list = list(config.get("queries") or [])
                has_formula_entry = any(
                    isinstance(q, dict) and str(q.get("formula") or "").strip()
                    for q in queries_list
                )
                if not has_formula_entry:
                    used_ids = {
                        str(q.get("id") or "") for q in queries_list if isinstance(q, dict)
                    }
                    next_id = next((c for c in ("A", "B", "C", "D") if c not in used_ids), None)
                    if next_id is None:
                        raise ZnvValidationError(
                            "formula_query_slot_exhausted",
                            f"Widget {widget.id!r} has no free query slot in A..D for formula",
                            path=f"widgets.{widget.id}.formula",
                        )
                    queries_list.append(
                        {
                            "id": next_id,
                            "metric_name": "",
                            "formula": formula_expr,
                        }
                    )
                    config["queries"] = queries_list
        if widget.series_overrides:
            config["series_overrides"] = [
                o.model_dump(exclude_none=True) for o in widget.series_overrides
            ]
        if widget.display is not None:
            config["display"] = widget.display.model_dump(exclude_none=True)
        if widget.annotations is not None:
            config["annotations"] = widget.annotations.model_dump(exclude_none=True)
        if widget.text is not None:
            config["text"] = widget.text
        if widget.options:
            config.update(widget.options)

        widgets.append(
            {
                "id": widget.id,
                "type": widget.type,
                "title": widget.title[:120],
                "x": min(11, layout.x) if layout is not None else 0,
                "y": min(200, layout.y) if layout is not None else idx * 3,
                "w": max(3, min(12, layout.w)) if layout is not None else 6,
                "h": max(2, min(6, layout.h)) if layout is not None else 3,
                "config": config,
            }
        )
    return widgets, variables


async def _find_by_znv_id(
    store: Any,
    tenant_id: UUID,
    znv_id: str,
    *,
    auth: AuthContext | None = None,
    user_teams: set[str] | None = None,
    can_edit_fn: Any | None = None,
    target_dashboard_id: UUID | None = None,
) -> Any | None:
    if target_dashboard_id is not None:
        return await store.get_dashboard(tenant_id, target_dashboard_id)

    lister = getattr(store, "list_dashboards_by_znv_id", None)
    if callable(lister):
        candidates = await lister(tenant_id, znv_id, limit=50)
    else:
        finder = getattr(store, "get_dashboard_by_znv_id", None)
        if callable(finder):
            found = await finder(tenant_id, znv_id)
            candidates = [found] if found is not None else []
        else:
            candidates = [
                item
                for item in await store.list_dashboards(tenant_id)
                if getattr(item, "znv_id", None) == znv_id
            ]

    if not candidates:
        return None
    if auth is not None and can_edit_fn is not None:
        teams = user_teams if user_teams is not None else set()
        for item in candidates:
            if can_edit_fn(auth, item, teams):
                return item
    return candidates[0]


def _dashboards_deps() -> tuple[Any, Any, Any, Any]:
    from app.routers import dashboards as _db

    return (
        _db.get_dashboards_store,
        _db.get_dashboards_audit_logger,
        _db._can_view_dashboard,
        _db._can_edit_dashboard,
    )


async def _get_store(request: Request) -> Any:
    override = getattr(request.app.state, "dashboards_store", None)
    if override is not None:
        return override
    from app.config import get_settings
    from app.routers.dashboards import PostgresDashboardsStore

    return PostgresDashboardsStore(get_settings())


async def _get_audit(request: Request) -> AuditLogger:
    override = getattr(request.app.state, "dashboards_audit_logger", None)
    if override is not None:
        return override
    from app.audit import get_audit_logger
    from app.config import get_settings

    return get_audit_logger(get_settings())


@router.get("/api/v1/dashboards/{dashboard_id}/export")
async def export_dashboard_znv(
    dashboard_id: UUID,
    portable: bool = Query(default=True),
    auth: AuthContext = Depends(require_permission("dashboards:read")),  # noqa: B008
    store: Any = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
) -> Response:
    """[HUMAN REVIEW] Export a visible dashboard as a sanitized canonical .znv v1 file."""
    from app.routers.dashboards import _can_view_dashboard, upgrade_v1_to_v2

    dashboard = await store.get_dashboard(auth.tenant_id, dashboard_id)
    if dashboard is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    if not _can_view_dashboard(auth, dashboard, user_teams):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to view this dashboard",
        )

    upgraded = upgrade_v1_to_v2(dashboard)
    try:
        doc, changes = _export_dashboard_to_znv(upgraded, portable=portable)
    except ZnvValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": exc.code, "message": exc.message, "path": exc.path},
        ) from exc

    body = format_znv_json(doc, update_hash=False)
    date_str = datetime.now(UTC).strftime("%Y-%m-%d")
    filename = f"{_slugify(upgraded.name)}-{date_str}.znv"

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.export",
        "dashboard",
        str(dashboard_id),
        {"portable": portable, "change_count": len(changes)},
    )
    return Response(
        content=body,
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Znv-Portable-Changes": json.dumps(changes, separators=(",", ":")),
        },
    )


@router.post("/api/v1/dashboards/import/preview")
async def preview_import_znv(
    request: Request,
    target_dashboard_id: UUID | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: Any = Depends(_get_store),  # noqa: B008
    limiter: ImportRateLimiter = Depends(get_znv_import_rate_limiter),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Validate and preview a .znv v1 import without saving anything."""
    from app.routers.dashboards import _can_edit_dashboard

    _rate_limit_or_429(limiter, auth)
    raw_bytes = await _read_bounded_body(request, MAX_ZNV_BYTES)

    try:
        result = validate_znv_document(
            raw_bytes,
            allow_builtin_id=False,
            verify_hash=True,
            origin="imported",
        )
    except ZnvValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": exc.code, "message": exc.message, "path": exc.path},
        ) from exc

    znv = result.dashboard
    warnings: list[str] = []
    if _is_version_newer(znv.min_app_version, APP_VERSION):
        warnings.append(
            f"Dashboard requires app version {znv.min_app_version} (current: {APP_VERSION})"
        )

    known_metrics = getattr(request.app.state, "known_metrics", None)
    missing_metrics: list[str] = []
    if known_metrics is not None:
        known_set = set(known_metrics)
        missing_metrics = [m for m in znv.requires.metrics if m not in known_set]

    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    existing = await _find_by_znv_id(
        store,
        auth.tenant_id,
        znv.id,
        auth=auth,
        user_teams=user_teams,
        can_edit_fn=_can_edit_dashboard,
        target_dashboard_id=target_dashboard_id,
    )
    can_replace = False
    if existing is not None:
        can_replace = _can_edit_dashboard(auth, existing, user_teams)

    return {
        "valid": True,
        "id": znv.id,
        "title": znv.title,
        "version": znv.version,
        "min_app_version": znv.min_app_version,
        "origin": result.origin,
        "signature_status": result.signature_status,
        "warnings": warnings,
        "missing_metrics": missing_metrics,
        "widget_count": len(znv.widgets),
        "conflict": {
            "exists": existing is not None,
            "dashboard_id": existing.id if existing is not None else None,
            "name": existing.name if existing is not None else None,
            "can_replace": can_replace,
        },
    }


@router.post("/api/v1/dashboards/import", status_code=status.HTTP_201_CREATED)
async def import_dashboard_znv(
    request: Request,
    conflict_mode: ConflictMode = Query(default="copy"),
    target_dashboard_id: UUID | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: Any = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
    limiter: ImportRateLimiter = Depends(get_znv_import_rate_limiter),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Import a validated .znv v1 dashboard into the caller's tenant."""
    from app.routers.dashboards import (
        DashboardCreateRequest,
        DashboardUpdateRequest,
        DashboardWidgetPayload,
        _can_edit_dashboard,
        upgrade_v1_to_v2,
    )

    _rate_limit_or_429(limiter, auth)
    raw_bytes = await _read_bounded_body(request, MAX_ZNV_BYTES)

    try:
        result = validate_znv_document(
            raw_bytes,
            allow_builtin_id=False,
            verify_hash=True,
            origin="imported",
        )
    except ZnvValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": exc.code, "message": exc.message, "path": exc.path},
        ) from exc

    znv = result.dashboard
    widgets, variables = _znv_dashboard_to_payloads(znv)
    user_teams = await store.get_user_teams(auth.tenant_id, auth.actor_id)
    existing = await _find_by_znv_id(
        store,
        auth.tenant_id,
        znv.id,
        auth=auth,
        user_teams=user_teams,
        can_edit_fn=_can_edit_dashboard,
        target_dashboard_id=target_dashboard_id,
    )
    owner_label = str(auth.actor_id) if auth.actor_id else auth.role

    if conflict_mode == "cancel" and existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "znv_id_conflict",
                "message": f"Dashboard with znv_id {znv.id!r} already exists",
                "existing_dashboard_id": existing.id,
            },
        )

    if conflict_mode == "replace":
        if existing is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No existing dashboard found for znv_id replace",
            )
        if not _can_edit_dashboard(auth, existing, user_teams):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to replace this dashboard",
            )
        update_req = DashboardUpdateRequest(
            name=znv.title[:120],
            description=znv.description[:1000],
            template_version=znv.version,
            visibility=existing.visibility,
            team_id=UUID(str(existing.team_id)) if existing.team_id else None,
            time_range=znv.time.range,
            variables=variables,
            widgets=[DashboardWidgetPayload.model_validate(w) for w in widgets],
            change_summary=f"Replaced via .znv import ({znv.id} v{znv.version})",
        )
        saved = await store.update_dashboard(
            auth.tenant_id,
            UUID(existing.id),
            auth.actor_id,
            owner_label,
            update_req,
        )
        if saved is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dashboard not found")
    else:
        import_name = znv.title[:120]
        if existing is not None:
            suffix = " (Imported)"
            import_name = f"{import_name[: 120 - len(suffix)]}{suffix}"
        create_req = DashboardCreateRequest(
            name=import_name,
            description=znv.description[:1000],
            template_key=None,
            template_version=znv.version,
            znv_id=znv.id,
            visibility="private",
            team_id=None,
            time_range=znv.time.range,
            variables=variables,
            widgets=[DashboardWidgetPayload.model_validate(w) for w in widgets],
        )
        saved = await store.create_dashboard(
            tenant_id=auth.tenant_id,
            owner_id=auth.actor_id,
            owner_label=owner_label,
            payload=create_req,
            resolved_widgets=widgets,
            resolved_variables=variables,
            resolved_time_range=znv.time.range,
        )

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.import",
        "dashboard",
        saved.id,
        {
            "znv_id": znv.id,
            "version": znv.version,
            "conflict_mode": conflict_mode,
            "origin": result.origin,
            "signature_status": result.signature_status,
        },
    )
    return {
        "dashboard": upgrade_v1_to_v2(saved).model_dump(),
        "origin": result.origin,
        "signature_status": result.signature_status,
        "conflict_mode": conflict_mode,
    }


@router.post(
    "/api/v1/dashboards/templates/{template_id}/instantiate",
    status_code=status.HTTP_201_CREATED,
)
async def instantiate_dashboard_template(
    template_id: str,
    auth: AuthContext = Depends(require_permission("dashboards:write")),  # noqa: B008
    store: Any = Depends(_get_store),  # noqa: B008
    audit: AuditLogger = Depends(_get_audit),  # noqa: B008
    template_source: TemplateSource = Depends(get_znv_template_source),  # noqa: B008
) -> dict[str, Any]:
    """[HUMAN REVIEW] Instantiate a built-in template as a private v2 dashboard copy."""
    from app.routers.dashboards import (
        DashboardCreateRequest,
        DashboardWidgetPayload,
        _TEMPLATE_BY_KEY,
        upgrade_v1_to_v2,
    )

    owner_label = str(auth.actor_id) if auth.actor_id else auth.role
    legacy_tpl = _TEMPLATE_BY_KEY.get(template_id)

    if legacy_tpl is not None:
        resolved_widgets = [w.model_dump() for w in legacy_tpl.widgets]
        resolved_vars = dict(legacy_tpl.variables)
        template_version = "1.0.0"
        znv_id: str | None = None
        create_req = DashboardCreateRequest(
            name=legacy_tpl.name,
            description=legacy_tpl.description,
            template_key=legacy_tpl.key,
            template_version=template_version,
            znv_id=znv_id,
            visibility="private",
            team_id=None,
            time_range=legacy_tpl.time_range,
            variables=resolved_vars,
            widgets=[DashboardWidgetPayload.model_validate(w) for w in resolved_widgets],
        )
        sig_status = "unsigned"
    else:
        entry = template_source.get_template(template_id, include_hidden=False)
        if entry is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown dashboard template: {template_id}",
            )
        resolved_widgets, resolved_vars = _znv_dashboard_to_payloads(entry.dashboard)
        template_version = entry.dashboard.version
        znv_id = entry.id
        create_req = DashboardCreateRequest(
            name=entry.dashboard.title[:120],
            description=entry.dashboard.description[:1000],
            template_key=entry.id,
            template_version=template_version,
            znv_id=znv_id,
            visibility="private",
            team_id=None,
            time_range=entry.dashboard.time.range,
            variables=resolved_vars,
            widgets=[DashboardWidgetPayload.model_validate(w) for w in resolved_widgets],
        )
        sig_status = entry.signature_status

    created = await store.create_dashboard(
        tenant_id=auth.tenant_id,
        owner_id=auth.actor_id,
        owner_label=owner_label,
        payload=create_req,
        resolved_widgets=resolved_widgets,
        resolved_variables=resolved_vars,
        resolved_time_range=create_req.time_range,
    )

    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "dashboard.template.instantiate",
        "dashboard",
        created.id,
        {
            "template_key": create_req.template_key,
            "template_version": template_version,
            "origin": "builtin",
            "signature_status": sig_status,
        },
    )
    return {
        "dashboard": upgrade_v1_to_v2(created).model_dump(),
        "origin": "builtin",
        "signature_status": sig_status,
    }
