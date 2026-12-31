"""API security, RBAC, portability, and TemplateSource tests for Plan 61-03."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant
from app.routers import dashboards as dashboards_router
from app.routers.dashboards import (
    DashboardCreateRequest,
    DashboardItem,
    DashboardUpdateRequest,
    KioskAuthContext,
    require_kiosk_token,
    upgrade_v1_to_v2,
)
from app.routers.dashboards_znv import ImportRateLimiter
from app.services.template_source import FilesystemTemplateSource
from app.services.znv_format import MAX_ZNV_BYTES, compute_sha256, format_znv_json


class _FakeAudit:
    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: Any,
        actor_id: Any,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        self.events.append(
            {
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )


class _FakeTelemetrySnapshot:
    workspace_name = "Acme Ops"
    hosts: list[dict[str, Any]] = []
    incidents: list[dict[str, Any]] = []
    alert_rules_total = 0
    alert_rules_enabled = 0


class _FakeStore:
    def __init__(self) -> None:
        self.dashboards: dict[tuple[str, str], DashboardItem] = {}
        self.versions: dict[str, list[dict[str, Any]]] = {}

    async def list_teams(self, _tenant_id: UUID) -> list[Any]:
        return []

    async def get_user_teams(self, _tenant_id: UUID, _actor_id: UUID | None) -> set[str]:
        return set()

    async def list_dashboards(self, tenant_id: UUID) -> list[DashboardItem]:
        t = str(tenant_id)
        return [d for (dt, _), d in self.dashboards.items() if dt == t]

    async def get_dashboard(self, tenant_id: UUID, dashboard_id: UUID) -> DashboardItem | None:
        return self.dashboards.get((str(tenant_id), str(dashboard_id)))

    async def list_dashboards_by_znv_id(
        self, tenant_id: UUID, znv_id: str, limit: int = 50
    ) -> list[DashboardItem]:
        t = str(tenant_id)
        matches = [
            item
            for (dt, _), item in self.dashboards.items()
            if dt == t and item.znv_id == znv_id
        ]
        matches.sort(key=lambda d: d.updated_at or "", reverse=True)
        return matches[:limit]

    async def get_dashboard_by_znv_id(self, tenant_id: UUID, znv_id: str) -> DashboardItem | None:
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
        resolved_time_range: str,
    ) -> DashboardItem:
        did = str(uuid4())
        item = DashboardItem(
            id=did,
            tenant_id=str(tenant_id),
            name=payload.name,
            description=payload.description,
            template_key=payload.template_key,
            template_version=payload.template_version,
            znv_id=payload.znv_id,
            visibility=payload.visibility,
            team_id=str(payload.team_id) if payload.team_id else None,
            owner_id=str(owner_id) if owner_id else None,
            owner_label=owner_label,
            time_range=resolved_time_range,  # type: ignore[arg-type]
            variables=dict(resolved_variables),
            widgets=list(resolved_widgets),
            current_version=1,
            schema_version=2,
            created_at=datetime.now(UTC).isoformat(),
            updated_at=datetime.now(UTC).isoformat(),
        )
        self.dashboards[(str(tenant_id), did)] = item
        self.versions[did] = [
            {"version_number": 1, "name": item.name, "schema_version": 2}
        ]
        return item

    async def update_dashboard(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        actor_id: UUID | None,
        actor_label: str,
        payload: DashboardUpdateRequest,
    ) -> DashboardItem | None:
        key = (str(tenant_id), str(dashboard_id))
        existing = self.dashboards.get(key)
        if existing is None:
            return None
        updated = existing.model_copy(
            update={
                "name": payload.name,
                "description": payload.description,
                "template_version": (
                    payload.template_version
                    if payload.template_version is not None
                    else existing.template_version
                ),
                "visibility": payload.visibility,
                "team_id": str(payload.team_id) if payload.team_id else None,
                "time_range": payload.time_range,
                "variables": dict(payload.variables),
                "widgets": [w.model_dump() for w in payload.widgets],
                "current_version": existing.current_version + 1,
                "schema_version": 2,
                "updated_at": datetime.now(UTC).isoformat(),
            }
        )
        self.dashboards[key] = updated
        self.versions.setdefault(str(dashboard_id), []).append(
            {
                "version_number": updated.current_version,
                "name": updated.name,
                "change_summary": payload.change_summary,
                "schema_version": 2,
                "created_by": str(actor_id) if actor_id else None,
                "created_by_label": actor_label,
            }
        )
        return updated

    async def touch_kiosk_token(self, _tenant_id: UUID, _token_id: UUID) -> None:
        return None

    async def gather_telemetry_snapshot(self, _tenant_id: UUID) -> _FakeTelemetrySnapshot:
        return _FakeTelemetrySnapshot()


def _make_znv(
    *,
    znv_id: str = "custom-host-overview",
    title: str = "Custom Host Overview",
    version: str = "1.0.0",
    min_app_version: str = "0.1.0",
    requires_metrics: list[str] | None = None,
    requires_sources: list[str] | None = None,
    widgets: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    doc: dict[str, Any] = {
        "znv": "1",
        "kind": "dashboard",
        "id": znv_id,
        "title": title,
        "description": "Portable test dashboard",
        "version": version,
        "min_app_version": min_app_version,
        "tags": ["test"],
        "requires": {
            "metrics": requires_metrics if requires_metrics is not None else ["cpu_usage_pct"],
            "sources": requires_sources if requires_sources is not None else [],
        },
        "variables": [{"name": "host_id", "type": "host"}],
        "time": {"range": "1h"},
        "widgets": widgets
        if widgets is not None
        else [
            {
                "id": "w-cpu",
                "type": "chart",
                "title": "CPU",
                "layout": {"x": 0, "y": 0, "w": 6, "h": 3},
                "queries": [{"id": "A", "metric": "cpu_usage_pct", "agg": "avg"}],
            }
        ],
        "integrity": {"sha256": "0" * 64},
    }
    doc["integrity"]["sha256"] = compute_sha256(doc)
    return doc


def _build_app(
    *,
    store: _FakeStore,
    audit: _FakeAudit,
    auth: AuthContext,
    template_source: FilesystemTemplateSource | None = None,
    rate_limiter: ImportRateLimiter | None = None,
    known_metrics: set[str] | None = None,
) -> TestClient:
    app = FastAPI()
    app.state.dashboards_store = store
    app.state.dashboards_audit_logger = audit
    app.state.znv_import_rate_limiter = rate_limiter or ImportRateLimiter()
    if template_source is not None:
        app.state.znv_template_source = template_source
    if known_metrics is not None:
        app.state.known_metrics = known_metrics

    async def _override_auth() -> AuthContext:
        return auth

    app.dependency_overrides[get_current_tenant] = _override_auth
    app.include_router(dashboards_router.router)
    return TestClient(app)


def test_znv_route_ordering_before_dashboard_id() -> None:
    paths: list[str] = []
    for r in dashboards_router.router.routes:
        if hasattr(r, "path"):
            paths.append(r.path)
        elif hasattr(r, "original_router"):
            paths.extend(sub.path for sub in r.original_router.routes if hasattr(sub, "path"))
        elif hasattr(r, "routes"):
            paths.extend(sub.path for sub in r.routes if hasattr(sub, "path"))
    idx_preview = paths.index("/api/v1/dashboards/import/preview")
    idx_import = paths.index("/api/v1/dashboards/import")
    idx_inst = paths.index("/api/v1/dashboards/templates/{template_id}/instantiate")
    idx_export = paths.index("/api/v1/dashboards/{dashboard_id}/export")
    idx_get = paths.index("/api/v1/dashboards/{dashboard_id}")
    assert idx_preview < idx_get
    assert idx_import < idx_get
    assert idx_inst < idx_get
    assert idx_export < idx_get


@pytest.mark.parametrize(
    ("role", "expect_read", "expect_write"),
    [
        ("viewer", 200, 403),
        ("auditor", 200, 403),
        ("operator", 200, 201),
        ("admin", 200, 201),
    ],
)
def test_rbac_matrix_live_roles(role: str, expect_read: int, expect_write: int) -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    tenant_id = uuid4()
    actor_id = uuid4()
    did = uuid4()
    store.dashboards[(str(tenant_id), str(did))] = DashboardItem(
        id=str(did),
        tenant_id=str(tenant_id),
        name="Workspace Dash",
        owner_id=str(actor_id),
        visibility="workspace",
        schema_version=2,
    )
    auth = AuthContext(tenant_id=tenant_id, role=role, actor_id=actor_id, auth_method="api_token")
    client = _build_app(store=store, audit=audit, auth=auth)

    exp = client.get(f"/api/v1/dashboards/{did}/export")
    assert exp.status_code == expect_read

    znv_bytes = format_znv_json(_make_znv()).encode("utf-8")
    prev = client.post(
        "/api/v1/dashboards/import/preview",
        content=znv_bytes,
        headers={"Content-Type": "application/json"},
    )
    assert prev.status_code == (200 if expect_write == 201 else 403)

    imp = client.post(
        "/api/v1/dashboards/import",
        content=znv_bytes,
        headers={"Content-Type": "application/json"},
    )
    assert imp.status_code == expect_write

    inst = client.post("/api/v1/dashboards/templates/fleet_overview/instantiate")
    assert inst.status_code == expect_write


def test_cross_tenant_export_and_replace_denied() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    tenant_a = uuid4()
    tenant_b = uuid4()
    actor_a = uuid4()
    actor_b = uuid4()
    did_a = uuid4()

    store.dashboards[(str(tenant_a), str(did_a))] = DashboardItem(
        id=str(did_a),
        tenant_id=str(tenant_a),
        name="Tenant A Secret",
        znv_id="shared-znv-id",
        owner_id=str(actor_a),
        visibility="workspace",
        schema_version=2,
    )

    auth_b = AuthContext(
        tenant_id=tenant_b, role="admin", actor_id=actor_b, auth_method="api_token"
    )
    client_b = _build_app(store=store, audit=audit, auth=auth_b)

    exp = client_b.get(f"/api/v1/dashboards/{did_a}/export")
    assert exp.status_code == 404

    payload = format_znv_json(_make_znv(znv_id="shared-znv-id")).encode("utf-8")
    rep = client_b.post(
        "/api/v1/dashboards/import?conflict_mode=replace",
        content=payload,
        headers={"Content-Type": "application/json"},
    )
    assert rep.status_code == 404


def test_export_strips_secrets_and_portableizes_host_ids() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    tenant_id = uuid4()
    actor_id = uuid4()
    did = uuid4()
    secret_token = "hbk_supersecret_token_value"

    store.dashboards[(str(tenant_id), str(did))] = DashboardItem(
        id=str(did),
        tenant_id=str(tenant_id),
        name="Prod Web 01",
        owner_id=str(actor_id),
        owner_label="alice@example.com",
        team_id=str(uuid4()),
        visibility="team",
        variables={"host": "prod-web-01.internal", "group": "web"},
        widgets=[
            {
                "id": "w1",
                "type": "timeseries",
                "title": "CPU",
                "x": 0,
                "y": 0,
                "w": 6,
                "h": 3,
                "config": {
                    "kiosk_token": secret_token,
                    "queries": [
                        {
                            "id": "A",
                            "metric": "cpu_usage_pct",
                            "matchers": [
                                {"label": "host_id", "op": "=", "value": "host-12345"}
                            ],
                        }
                    ],
                },
            }
        ],
        schema_version=1,
    )
    auth = AuthContext(
        tenant_id=tenant_id, role="operator", actor_id=actor_id, auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth)

    resp = client.get(f"/api/v1/dashboards/{did}/export?portable=true")
    assert resp.status_code == 200
    assert resp.headers["content-disposition"].endswith('.znv"')
    text = resp.text
    assert str(tenant_id) not in text
    assert str(actor_id) not in text
    assert "alice@example.com" not in text
    assert secret_token not in text
    assert "kiosk_token" not in text

    parsed = json.loads(text)
    assert parsed["widgets"][0]["type"] == "chart"
    assert parsed["widgets"][0]["queries"][0]["matchers"][0]["value"] == "$host_id"

    changes = json.loads(resp.headers["x-znv-portable-changes"])
    assert len(changes) >= 2
    assert any(a["action"] == "dashboard.export" for a in audit.events)


def test_import_rejects_oversized_builtin_and_hostile_payloads() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    auth = AuthContext(
        tenant_id=uuid4(), role="operator", actor_id=uuid4(), auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth)

    # 1. > 1 MiB raw body rejected pre-parse
    oversized = b" " * (MAX_ZNV_BYTES + 1)
    r1 = client.post(
        "/api/v1/dashboards/import/preview",
        content=oversized,
        headers={"Content-Type": "application/json"},
    )
    assert r1.status_code == 422
    assert r1.json()["detail"]["code"] == "payload_too_large"

    # 2. Reserved zenvora.builtin.* ID rejected for user import
    builtin_doc = format_znv_json(_make_znv(znv_id="zenvora.builtin.fake")).encode("utf-8")
    r2 = client.post(
        "/api/v1/dashboards/import",
        content=builtin_doc,
        headers={"Content-Type": "application/json"},
    )
    assert r2.status_code == 422
    assert r2.json()["detail"]["code"] == "reserved_builtin_id"

    # 3. Duplicate JSON keys rejected
    dup_raw = b'{"znv":"1","znv":"1","kind":"dashboard"}'
    r3 = client.post(
        "/api/v1/dashboards/import/preview",
        content=dup_raw,
        headers={"Content-Type": "application/json"},
    )
    assert r3.status_code == 422
    assert r3.json()["detail"]["code"] == "duplicate_key"

    # 4. Tampered SHA-256 rejected
    tampered = _make_znv()
    tampered["title"] = "Tampered!"
    r4 = client.post(
        "/api/v1/dashboards/import",
        content=format_znv_json(tampered).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    assert r4.status_code == 422
    assert r4.json()["detail"]["code"] == "integrity_hash_mismatch"

    # Nothing saved on any hostile attempt
    assert store.dashboards == {}


def test_import_preview_conflict_modes_and_rate_limit() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    auth = AuthContext(
        tenant_id=uuid4(), role="operator", actor_id=uuid4(), auth_method="api_token"
    )
    limiter = ImportRateLimiter(max_requests=10, window_seconds=60.0)
    client = _build_app(
        store=store,
        audit=audit,
        auth=auth,
        rate_limiter=limiter,
        known_metrics={"cpu_usage_pct"},
    )

    doc = _make_znv(
        znv_id="ops-board",
        min_app_version="9.9.9",
        requires_metrics=["cpu_usage_pct", "missing_metric_x"],
    )
    raw = format_znv_json(doc).encode("utf-8")

    # Preview saves nothing, reports warnings, missing_metrics, origin, signature_status
    prev = client.post(
        "/api/v1/dashboards/import/preview",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert prev.status_code == 200
    pdata = prev.json()
    assert pdata["origin"] == "imported"
    assert pdata["signature_status"] == "unsigned"
    assert pdata["missing_metrics"] == ["missing_metric_x"]
    assert pdata["warnings"]
    assert pdata["conflict"]["exists"] is False
    assert store.dashboards == {}

    # Import commit (copy) creates private v2 dashboard
    imp1 = client.post(
        "/api/v1/dashboards/import?conflict_mode=copy",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert imp1.status_code == 201
    d1 = imp1.json()["dashboard"]
    assert d1["visibility"] == "private"
    assert d1["schema_version"] == 2
    assert d1["znv_id"] == "ops-board"

    # Cancel returns 409 on conflict
    imp_cancel = client.post(
        "/api/v1/dashboards/import?conflict_mode=cancel",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert imp_cancel.status_code == 409

    # Replace increments version and appends version history row
    imp_replace = client.post(
        "/api/v1/dashboards/import?conflict_mode=replace",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert imp_replace.status_code == 201
    d_rep = imp_replace.json()["dashboard"]
    assert d_rep["id"] == d1["id"]
    assert d_rep["current_version"] == 2
    assert len(store.versions[d1["id"]]) == 2

    # Exhaust 10 req/min limit -> 11th request returns 429
    for _ in range(6):
        r = client.post(
            "/api/v1/dashboards/import/preview",
            content=raw,
            headers={"Content-Type": "application/json"},
        )
        assert r.status_code == 200
    r_limited = client.post(
        "/api/v1/dashboards/import/preview",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert r_limited.status_code == 429
    assert "retry-after" in r_limited.headers


def test_template_source_merge_hidden_and_instantiate(tmp_path: Path) -> None:
    # Missing dir returns []
    missing = FilesystemTemplateSource(tmp_path / "does-not-exist")
    assert missing.list_templates() == []

    # Valid visible built-in, hidden telegraf built-in, and invalid file
    (tmp_path / "storage-capacity.znv").write_text(
        format_znv_json(
            _make_znv(znv_id="zenvora.builtin.storage-capacity", title="Storage Capacity")
        ),
        encoding="utf-8",
    )
    (tmp_path / "telegraf-host-overview.znv").write_text(
        format_znv_json(
            _make_znv(
                znv_id="zenvora.builtin.telegraf-host-overview",
                title="Telegraf Host Overview",
                requires_sources=["influx-telegraf"],
            )
        ),
        encoding="utf-8",
    )
    (tmp_path / "broken.znv").write_text("{not valid json", encoding="utf-8")

    src = FilesystemTemplateSource(tmp_path)
    visible_ids = [t.id for t in src.list_templates(include_hidden=False)]
    assert visible_ids == ["zenvora.builtin.storage-capacity"]
    all_ids = [t.id for t in src.list_templates(include_hidden=True)]
    assert all_ids == [
        "zenvora.builtin.storage-capacity",
        "zenvora.builtin.telegraf-host-overview",
    ]

    store = _FakeStore()
    audit = _FakeAudit()
    auth = AuthContext(
        tenant_id=uuid4(), role="operator", actor_id=uuid4(), auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth, template_source=src)

    tpls = client.get("/api/v1/dashboards/templates")
    assert tpls.status_code == 200
    keys = [t["key"] for t in tpls.json()["templates"]]
    assert "fleet_overview" in keys
    assert "zenvora.builtin.storage-capacity" in keys
    assert "zenvora.builtin.telegraf-host-overview" not in keys

    # Instantiate creates private v2 copy with template_key & template_version
    inst = client.post("/api/v1/dashboards/templates/zenvora.builtin.storage-capacity/instantiate")
    assert inst.status_code == 201
    created = inst.json()["dashboard"]
    assert created["visibility"] == "private"
    assert created["schema_version"] == 2
    assert created["template_key"] == "zenvora.builtin.storage-capacity"
    assert created["template_version"] == "1.0.0"
    assert any(a["action"] == "dashboard.template.instantiate" for a in audit.events)


def test_upgrade_v1_to_v2_and_kiosk_excludes_operational_panels() -> None:
    original = DashboardItem(
        id=str(uuid4()),
        tenant_id=str(uuid4()),
        name="Legacy",
        schema_version=1,
        widgets=[
            {"id": "w1", "type": "timeseries", "title": "TS", "x": 0, "y": 0, "w": 6, "h": 3, "config": {}},
            {"id": "w2", "type": "stat", "title": "Stat", "x": 6, "y": 0, "w": 3, "h": 2, "config": {}},
            {"id": "w3", "type": "alerts_list", "title": "Alerts", "x": 0, "y": 3, "w": 6, "h": 3, "config": {}},
            {"id": "w4", "type": "logs_panel", "title": "Logs", "x": 6, "y": 3, "w": 6, "h": 3, "config": {}},
            {"id": "w5", "type": "slo_panel", "title": "SLO", "x": 0, "y": 6, "w": 6, "h": 3, "config": {}},
        ],
    )
    upgraded = upgrade_v1_to_v2(original)
    assert upgraded.schema_version == 2
    assert upgraded.widgets[0]["type"] == "chart"
    assert upgraded.widgets[1]["type"] == "number"
    # Non-mutating on original
    assert original.schema_version == 1
    assert original.widgets[0]["type"] == "timeseries"

    # Kiosk excludes alerts_list, logs_panel, slo_panel
    store = _FakeStore()
    tenant_id = UUID(original.tenant_id)
    did = UUID(original.id)
    store.dashboards[(str(tenant_id), str(did))] = original

    app = FastAPI()
    app.state.dashboards_store = store

    async def _override_kiosk() -> KioskAuthContext:
        return KioskAuthContext(
            token_id=uuid4(),
            tenant_id=tenant_id,
            dashboard_id=did,
            expires_at=datetime.now(UTC),
        )

    app.dependency_overrides[require_kiosk_token] = _override_kiosk
    app.include_router(dashboards_router.router)
    client = TestClient(app)

    kiosk_resp = client.get(f"/api/v1/kiosk/dashboards/{did}")
    assert kiosk_resp.status_code == 200
    k_types = [w["type"] for w in kiosk_resp.json()["dashboard"]["widgets"]]
    assert k_types == ["chart", "number"]


def test_normalize_variables_preserves_znv_keys_and_bounds() -> None:
    raw: dict[str, str] = {
        "device": "  eth0  ",
        "host_id": "prod-web-01",
        "array_id": "x" * 200,
        "1invalid": "drop",
        "bad-key": "drop",
        "bad key": "drop",
    }
    for i in range(25):
        raw[f"var_{i}"] = f"val_{i}"

    normalized = dashboards_router._normalize_variables(raw)
    assert normalized["host"] == ""
    assert normalized["group"] == ""
    assert normalized["device"] == "eth0"
    assert normalized["host_id"] == "prod-web-01"
    assert len(normalized["array_id"]) == 128
    assert "1invalid" not in normalized
    assert "bad-key" not in normalized
    assert "bad key" not in normalized
    assert len(normalized) == dashboards_router.MAX_VARIABLES_PER_DASHBOARD

    # Survives dashboard create, .znv import, and template instantiate
    store = _FakeStore()
    audit = _FakeAudit()
    auth = AuthContext(
        tenant_id=uuid4(), role="operator", actor_id=uuid4(), auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth)

    znv_doc = _make_znv(znv_id="vars-roundtrip")
    znv_doc["variables"] = [
        {"name": "device", "type": "custom", "default": "eth0"},
        {"name": "host_id", "type": "host", "default": "srv-1"},
        {"name": "array_id", "type": "custom", "default": "arr-9"},
    ]
    znv_doc["integrity"]["sha256"] = compute_sha256(znv_doc)
    imp = client.post(
        "/api/v1/dashboards/import",
        content=format_znv_json(znv_doc).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    assert imp.status_code == 201
    imp_vars = imp.json()["dashboard"]["variables"]
    assert imp_vars["device"] == "eth0"
    assert imp_vars["host_id"] == "srv-1"
    assert imp_vars["array_id"] == "arr-9"
    assert imp_vars["host"] == ""
    assert imp_vars["group"] == ""


def test_long_template_key_instantiation_succeeds(tmp_path: Path) -> None:
    long_id = "zenvora.builtin." + ("a" * 90)  # 106 chars (within 65..128)
    assert 65 <= len(long_id) <= 128
    (tmp_path / "long-tpl.znv").write_text(
        format_znv_json(_make_znv(znv_id=long_id, title="Long Template ID")),
        encoding="utf-8",
    )
    src = FilesystemTemplateSource(tmp_path)
    store = _FakeStore()
    audit = _FakeAudit()
    auth = AuthContext(
        tenant_id=uuid4(), role="operator", actor_id=uuid4(), auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth, template_source=src)

    resp = client.post(f"/api/v1/dashboards/templates/{long_id}/instantiate")
    assert resp.status_code == 201
    dash = resp.json()["dashboard"]
    assert dash["template_key"] == long_id
    assert dash["znv_id"] == long_id


def test_import_replace_preserves_team_visibility_and_team_id() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    tenant_id = uuid4()
    actor_id = uuid4()
    team_id = uuid4()
    did = uuid4()

    store.dashboards[(str(tenant_id), str(did))] = DashboardItem(
        id=str(did),
        tenant_id=str(tenant_id),
        name="Team Ops Board",
        znv_id="team-ops-board",
        owner_id=str(actor_id),
        visibility="team",
        team_id=str(team_id),
        schema_version=2,
        current_version=1,
    )
    auth = AuthContext(
        tenant_id=tenant_id, role="operator", actor_id=actor_id, auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth)

    payload = format_znv_json(
        _make_znv(znv_id="team-ops-board", title="Team Ops Board v2", version="2.0.0")
    ).encode("utf-8")
    resp = client.post(
        "/api/v1/dashboards/import?conflict_mode=replace",
        content=payload,
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 201
    updated = resp.json()["dashboard"]
    assert updated["id"] == str(did)
    assert updated["visibility"] == "team"
    assert updated["team_id"] == str(team_id)
    assert updated["current_version"] == 2


def test_telegraf_widget_level_formula_promoted_into_queries() -> None:
    from app.routers.dashboards_znv import _znv_dashboard_to_payloads

    builtin_dir = Path(__file__).resolve().parents[2] / "dashboards" / "builtin"
    src = FilesystemTemplateSource(builtin_dir)
    entry = src.get_template("zenvora.builtin.telegraf-host-overview", include_hidden=True)
    assert entry is not None

    # Template dict path (template_source.py)
    tpl_dict = entry.to_template_dict()
    cpu_tpl_widget = next(w for w in tpl_dict["widgets"] if w["id"] == "telegraf-cpu-used")
    assert cpu_tpl_widget["config"]["formula"] == "100 - A"
    tpl_formula_queries = [
        q for q in cpu_tpl_widget["config"]["queries"] if q.get("formula") == "100 - A"
    ]
    assert len(tpl_formula_queries) == 1
    assert tpl_formula_queries[0]["id"] == "B"
    assert tpl_formula_queries[0]["metric_name"] == ""

    # Import/instantiate payload path (dashboards_znv.py)
    widgets, variables = _znv_dashboard_to_payloads(entry.dashboard)
    assert variables["host_id"] == "all"
    cpu_widget = next(w for w in widgets if w["id"] == "telegraf-cpu-used")
    assert cpu_widget["config"]["formula"] == "100 - A"
    formula_queries = [
        q for q in cpu_widget["config"]["queries"] if q.get("formula") == "100 - A"
    ]
    assert len(formula_queries) == 1
    assert formula_queries[0]["id"] == "B"
    assert formula_queries[0]["metric_name"] == ""


def test_export_normalizes_legacy_camelcase_queries_and_validates_schema() -> None:
    from app.routers.dashboards_znv import _export_dashboard_to_znv
    from app.services.znv_format import validate_znv_document

    legacy_dash = DashboardItem(
        id=str(uuid4()),
        tenant_id=str(uuid4()),
        name="Legacy CamelCase Board",
        schema_version=2,
        widgets=[
            {
                "id": "w1",
                "type": "chart",
                "title": "CPU",
                "x": 0,
                "y": 0,
                "w": 6,
                "h": 3,
                "config": {
                    "queries": [
                        {
                            "id": "A",
                            "metricName": "system.cpu.utilization",
                            "aggregation": "max",
                            "splitBy": "host_id",
                            "unknownLegacyKey": "drop-me",
                            "x-custom": "keep-me",
                        }
                    ]
                },
            }
        ],
    )
    doc, _changes = _export_dashboard_to_znv(legacy_dash, portable=True)
    assert doc["requires"]["metrics"] == ["system.cpu.utilization"]
    exported_q = doc["widgets"][0]["queries"][0]
    assert exported_q["metric"] == "system.cpu.utilization"
    assert exported_q["agg"] == "max"
    assert exported_q["group_by"] == ["host_id"]
    assert exported_q["x-custom"] == "keep-me"
    assert "metricName" not in exported_q
    assert "unknownLegacyKey" not in exported_q
    validated = validate_znv_document(format_znv_json(doc).encode("utf-8"), verify_hash=True)
    assert validated.dashboard.id == doc["id"]


def test_import_replace_updates_template_version() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    tenant_id = uuid4()
    actor_id = uuid4()
    did = uuid4()
    store.dashboards[(str(tenant_id), str(did))] = DashboardItem(
        id=str(did),
        tenant_id=str(tenant_id),
        name="Versioned Board",
        znv_id="versioned-board",
        template_version="1.0.0",
        owner_id=str(actor_id),
        visibility="private",
        schema_version=2,
        current_version=1,
    )
    auth = AuthContext(
        tenant_id=tenant_id, role="operator", actor_id=actor_id, auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth)
    payload = format_znv_json(
        _make_znv(znv_id="versioned-board", title="Versioned Board", version="2.3.0")
    ).encode("utf-8")
    resp = client.post(
        "/api/v1/dashboards/import?conflict_mode=replace",
        content=payload,
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 201
    assert resp.json()["dashboard"]["template_version"] == "2.3.0"


def test_import_prefers_editable_duplicate_znv_id_and_target_id() -> None:
    store = _FakeStore()
    audit = _FakeAudit()
    tenant_id = uuid4()
    actor_id = uuid4()
    other_actor = uuid4()
    editable_id = uuid4()
    readonly_id = uuid4()

    store.dashboards[(str(tenant_id), str(editable_id))] = DashboardItem(
        id=str(editable_id),
        tenant_id=str(tenant_id),
        name="My Copy",
        znv_id="shared-znv",
        owner_id=str(actor_id),
        visibility="private",
        schema_version=2,
        updated_at="2026-12-01T00:00:00+00:00",
    )
    store.dashboards[(str(tenant_id), str(readonly_id))] = DashboardItem(
        id=str(readonly_id),
        tenant_id=str(tenant_id),
        name="Other Copy",
        znv_id="shared-znv",
        owner_id=str(other_actor),
        visibility="private",
        schema_version=2,
        updated_at="2026-12-30T00:00:00+00:00",
    )

    auth = AuthContext(
        tenant_id=tenant_id, role="operator", actor_id=actor_id, auth_method="api_token"
    )
    client = _build_app(store=store, audit=audit, auth=auth)
    payload = format_znv_json(
        _make_znv(znv_id="shared-znv", title="Shared Updated", version="1.2.0")
    ).encode("utf-8")

    # Without target_dashboard_id, picks caller's editable copy even though other copy is newer.
    preview = client.post(
        "/api/v1/dashboards/import/preview",
        content=payload,
        headers={"Content-Type": "application/json"},
    )
    assert preview.status_code == 200
    assert preview.json()["conflict"]["dashboard_id"] == str(editable_id)
    assert preview.json()["conflict"]["can_replace"] is True

    # Explicit target_dashboard_id pointing at uneditable copy returns 403 on replace.
    denied = client.post(
        f"/api/v1/dashboards/import?conflict_mode=replace&target_dashboard_id={readonly_id}",
        content=payload,
        headers={"Content-Type": "application/json"},
    )
    assert denied.status_code == 403


def test_rate_limiter_evicts_empty_and_caps_buckets() -> None:
    limiter = ImportRateLimiter(max_requests=2, window_seconds=0.05, max_buckets=3)
    assert limiter.check("k1")[0] is True
    assert limiter.check("k2")[0] is True
    assert limiter.check("k3")[0] is True
    assert len(limiter._buckets) == 3
    assert limiter.check("k4")[0] is True
    assert len(limiter._buckets) == 3
    assert "k1" not in limiter._buckets


def test_normalize_variables_accepts_leading_underscore() -> None:
    normalized = dashboards_router._normalize_variables({"_env": "prod", "1bad": "drop"})
    assert normalized["_env"] == "prod"
    assert "1bad" not in normalized
