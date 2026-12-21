"""Tests for Phase 51 network flow telemetry router (/api/v1/flows/*)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant
from app.main import create_app


def _make_client(
    role: str = "admin", tenant_id: str = "00000000-0000-0000-0000-000000000001"
) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_current_tenant] = lambda: AuthContext(
        tenant_id=tenant_id,
        role=role,
    )
    return TestClient(app)


def test_flows_top_talkers_empty_without_clickhouse() -> None:
    client = _make_client(role="viewer")
    resp = client.get("/api/v1/flows/top-talkers")
    assert resp.status_code == 200
    data = resp.json()
    assert data["tenant_id"] == "00000000-0000-0000-0000-000000000001"
    assert data["items"] == []


def test_flows_conversations_empty_without_clickhouse() -> None:
    client = _make_client(role="viewer")
    resp = client.get("/api/v1/flows/conversations")
    assert resp.status_code == 200
    assert resp.json()["items"] == []


def test_flows_exporters_empty_without_clickhouse() -> None:
    client = _make_client(role="viewer")
    resp = client.get("/api/v1/flows/exporters")
    assert resp.status_code == 200
    assert resp.json()["items"] == []


def test_flows_policies_requires_admin_write() -> None:
    client = _make_client(role="viewer")
    resp = client.put("/api/v1/flows/policies", json={"enabled": True})
    assert resp.status_code == 403
