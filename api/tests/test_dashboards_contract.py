"""Contract parity tests between FastAPI dashboard schemas and dashboardsApi.ts."""

from __future__ import annotations

import asyncio
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, get_args
from uuid import uuid4

from fastapi import FastAPI
from pydantic import BaseModel

from app.auth import AuthContext
from app.routers import dashboards as dashboards_router
from app.routers.dashboards import (
    DASHBOARD_TEMPLATES,
    DashboardTemplateItem,
    DashboardTimeRange,
    DashboardUpdateRequest,
    DashboardVisibility,
    DashboardWidgetPayload,
    KioskTokenCreateRequest,
    KioskTokenMeta,
    WidgetType,
    create_kiosk_token,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DASHBOARDS_API_TS = (
    REPO_ROOT / "ui" / "packages" / "mfe-dashboards" / "src" / "dashboardsApi.ts"
)


def _read_api_ts() -> str:
    return DASHBOARDS_API_TS.read_text(encoding="utf-8")


def _parse_ts_union_literals(ts_src: str, type_name: str) -> set[str]:
    pattern = rf"export type {re.escape(type_name)}\s*=\s*([^;]+);"
    match = re.search(pattern, ts_src)
    assert match, f"Could not find union type {type_name!r} in dashboardsApi.ts"
    return set(re.findall(r"'([^']+)'", match.group(1)))


def _parse_ts_interface_keys(ts_src: str, interface_name: str) -> tuple[set[str], set[str]]:
    """Return (all_keys, required_keys) for a top-level TS interface."""
    pattern = rf"export interface {re.escape(interface_name)}(?:\s+extends\s+\w+)?\s*\{{([^}}]*)\}}"
    match = re.search(pattern, ts_src)
    assert match, f"Could not find interface {interface_name!r} in dashboardsApi.ts"
    body = match.group(1)
    all_keys: set[str] = set()
    required_keys: set[str] = set()
    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("//") or line.startswith("["):
            continue
        prop = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)(\?)?\s*:", line)
        if not prop:
            continue
        name, opt = prop.group(1), prop.group(2)
        all_keys.add(name)
        if not opt:
            required_keys.add(name)
    return all_keys, required_keys


def _schema_keys(model: type[BaseModel]) -> tuple[set[str], set[str]]:
    schema = model.model_json_schema()
    props = set(schema.get("properties", {}).keys())
    required = set(schema.get("required", []))
    return props, required


def test_enum_literals_match_typescript() -> None:
    ts_src = _read_api_ts()
    assert set(get_args(WidgetType)) == _parse_ts_union_literals(ts_src, "WidgetType")
    assert set(get_args(DashboardTimeRange)) == _parse_ts_union_literals(
        ts_src, "DashboardTimeRange"
    )
    assert set(get_args(DashboardVisibility)) == _parse_ts_union_literals(
        ts_src, "DashboardVisibility"
    )


def test_dashboard_widget_schema_parity() -> None:
    ts_src = _read_api_ts()
    py_keys, _py_required = _schema_keys(DashboardWidgetPayload)
    ts_keys, _ts_required = _parse_ts_interface_keys(ts_src, "DashboardWidget")
    # `configError` is a client-side validation annotation added by normalizeWidget().
    assert py_keys == ts_keys - {"configError"}


def test_dashboard_template_schema_parity() -> None:
    ts_src = _read_api_ts()
    py_keys, py_required = _schema_keys(DashboardTemplateItem)
    ts_keys, _ts_required = _parse_ts_interface_keys(ts_src, "DashboardTemplate")
    assert py_keys <= ts_keys
    assert py_required <= ts_keys
    # Every built-in template conforms strictly to DashboardTemplateItem.
    for tpl in DASHBOARD_TEMPLATES:
        dumped = tpl.model_dump()
        DashboardTemplateItem.model_validate(dumped)


def test_dashboard_update_request_schema_parity() -> None:
    ts_src = _read_api_ts()
    py_keys, py_required = _schema_keys(DashboardUpdateRequest)
    ts_keys, _ts_required = _parse_ts_interface_keys(ts_src, "UpdateDashboardPayload")
    assert py_keys == ts_keys
    assert "name" in py_required


def test_kiosk_token_meta_and_openapi_contract() -> None:
    ts_src = _read_api_ts()
    py_keys, _ = _schema_keys(KioskTokenMeta)
    ts_summary_keys, _ = _parse_ts_interface_keys(ts_src, "KioskTokenSummary")
    ts_created_keys, _ = _parse_ts_interface_keys(ts_src, "KioskTokenCreated")

    assert ts_summary_keys <= py_keys
    assert ts_created_keys == {"token", "kiosk_url"}

    # Verify the FastAPI router exports OpenAPI entries for key dashboard endpoints.
    app = FastAPI()
    app.include_router(dashboards_router.router)
    openapi = app.openapi()
    paths = openapi["paths"]
    assert "/api/v1/dashboards/templates" in paths
    assert "put" in paths["/api/v1/dashboards/{dashboard_id}"]
    assert "post" in paths["/api/v1/dashboards/{dashboard_id}/kiosk-tokens"]


def test_create_kiosk_token_response_shape_and_tokenless_url() -> None:
    tenant_id = uuid4()
    dashboard_id = uuid4()

    class _FakeStore:
        async def get_dashboard(self, _tenant_id: Any, _dashboard_id: Any) -> Any:
            return dashboards_router.DashboardItem(
                id=str(dashboard_id),
                tenant_id=str(tenant_id),
                name="NOC Wall",
                owner_id="user-1",
                visibility="workspace",
            )

        async def get_user_teams(self, _tenant_id: Any, _actor_id: Any) -> set[str]:
            return set()

        async def create_kiosk_token(
            self,
            *,
            tenant_id: Any,
            dashboard_id: Any,
            name: str,
            token_hash: str,
            token_prefix: str,
            expires_at: datetime,
            created_by: Any,
        ) -> KioskTokenMeta:
            assert token_hash and len(token_hash) == 64
            return KioskTokenMeta(
                id=str(uuid4()),
                dashboard_id=str(dashboard_id),
                name=name,
                token_prefix=token_prefix,
                expires_at=expires_at.isoformat(),
                created_by=str(created_by),
                created_at=datetime.now(UTC).isoformat(),
            )

    class _FakeAudit:
        async def log(self, *_args: Any, **_kwargs: Any) -> None:
            return None

    auth = AuthContext(
        tenant_id=tenant_id,
        role="admin",
        actor_id=uuid4(),
        auth_method="api_token",
    )

    resp = asyncio.run(
        create_kiosk_token(
            dashboard_id=dashboard_id,
            payload=KioskTokenCreateRequest(name="Lobby TV", ttl_days=7),
            auth=auth,
            store=_FakeStore(),  # type: ignore[arg-type]
            audit=_FakeAudit(),  # type: ignore[arg-type]
        )
    )

    assert set(resp.keys()) == {"token", "kiosk_url", "token_meta"}
    assert resp["token"].startswith("hbk_")
    assert "token=" not in resp["kiosk_url"]
    assert resp["token"] not in resp["kiosk_url"]
    assert resp["kiosk_url"] == f"#/dashboards/{dashboard_id}?kiosk=1"
    validated_meta = KioskTokenMeta.model_validate(resp["token_meta"])
    assert validated_meta.name == "Lobby TV"
    assert validated_meta.dashboard_id == str(dashboard_id)
