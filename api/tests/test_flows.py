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


class _StubCHResult:
    def __init__(self, cols: list[str], rows: list[tuple[object, ...]]) -> None:
        self.column_names = cols
        self.result_rows = rows


class _RecordingCHClient:
    def __init__(
        self,
        *,
        cols: list[str] | None = None,
        rows: list[tuple[object, ...]] | None = None,
        exc: Exception | None = None,
    ) -> None:
        self.cols = cols or []
        self.rows = rows or []
        self.exc = exc
        self.calls: list[tuple[str, dict[str, object]]] = []

    def query(self, query: str, parameters: dict[str, object] | None = None) -> _StubCHResult:
        self.calls.append((query, dict(parameters or {})))
        if self.exc is not None:
            raise self.exc
        return _StubCHResult(self.cols, self.rows)


def test_flows_top_talkers_queries_tenant_and_window() -> None:
    tenant_b = "00000000-0000-0000-0000-000000000002"
    ch = _RecordingCHClient(
        cols=["src_ip", "total_bytes", "total_packets", "total_flows"],
        rows=[("10.0.0.5", 4096, 12, 3)],
    )
    app = create_app()
    app.dependency_overrides[get_current_tenant] = lambda: AuthContext(
        tenant_id=tenant_b,
        role="viewer",
    )
    app.state.clickhouse = ch
    client = TestClient(app)

    resp = client.get("/api/v1/flows/top-talkers?window_minutes=30&limit=5")
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == tenant_b
    assert body["window_minutes"] == 30
    assert body["items"] == [
        {"src_ip": "10.0.0.5", "total_bytes": 4096, "total_packets": 12, "total_flows": 3}
    ]
    assert len(ch.calls) == 1
    query, params = ch.calls[0]
    assert "tenant_id = %(tenant_id)s" in query
    assert params["tenant_id"] == tenant_b
    assert params["limit"] == 5


def test_flows_rejects_invalid_query_params_and_unauthenticated() -> None:
    client = _make_client(role="viewer")
    assert client.get("/api/v1/flows/top-talkers?window_minutes=0").status_code == 422
    assert client.get("/api/v1/flows/top-talkers?limit=999").status_code == 422
    assert client.get("/api/v1/flows/conversations?window_minutes=2000").status_code == 422

    unauth_client = TestClient(create_app())
    assert unauth_client.get("/api/v1/flows/top-talkers").status_code == 401


def test_flows_surfaces_clickhouse_failure() -> None:
    app = create_app()
    app.dependency_overrides[get_current_tenant] = lambda: AuthContext(
        tenant_id="00000000-0000-0000-0000-000000000001",
        role="viewer",
    )
    app.state.clickhouse = _RecordingCHClient(exc=RuntimeError("clickhouse unavailable"))
    client = TestClient(app, raise_server_exceptions=False)
    resp = client.get("/api/v1/flows/top-talkers")
    assert resp.status_code == 500


def test_flows_policies_returns_503_without_pg_app_dsn() -> None:
    from app.config import Settings, get_settings

    app = create_app()
    app.dependency_overrides[get_current_tenant] = lambda: AuthContext(
        tenant_id="00000000-0000-0000-0000-000000000001",
        role="admin",
    )
    app.dependency_overrides[get_settings] = lambda: Settings(
        pg_app_dsn="",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=[],
    )
    client = TestClient(app)
    resp = client.put("/api/v1/flows/policies", json={"enabled": True})
    assert resp.status_code == 503


def test_flows_policies_updates_and_audits(monkeypatch: object) -> None:
    from uuid import UUID

    import pytest

    from app.audit import get_audit_logger
    from app.config import Settings, get_settings
    from app.routers import flows as flows_mod

    assert isinstance(monkeypatch, pytest.MonkeyPatch)
    recorded_upserts: list[tuple[str, str, dict[str, object]]] = []

    def _fake_upsert(dsn: str, tenant_id: str, body: flows_mod.FlowPolicyUpdate) -> None:
        recorded_upserts.append((dsn, tenant_id, body.model_dump()))

    class _FakeAudit:
        def __init__(self) -> None:
            self.events: list[dict[str, object]] = []

        async def log(
            self,
            tenant_id: UUID,
            actor_id: UUID | None,
            action: str,
            resource_type: str,
            resource_id: str,
            metadata: dict[str, object] | None = None,
        ) -> str:
            self.events.append(
                {
                    "tenant_id": tenant_id,
                    "actor_id": actor_id,
                    "action": action,
                    "resource_type": resource_type,
                    "resource_id": resource_id,
                    "metadata": metadata,
                }
            )
            return "audit-1"

    monkeypatch.setattr(flows_mod, "_upsert_flow_policy_sync", _fake_upsert)
    audit = _FakeAudit()
    tenant_uuid = UUID("00000000-0000-0000-0000-000000000001")
    actor_uuid = UUID("00000000-0000-0000-0000-000000000099")
    app = create_app()
    app.dependency_overrides[get_current_tenant] = lambda: AuthContext(
        tenant_id=tenant_uuid,
        actor_id=actor_uuid,
        role="admin",
    )
    app.dependency_overrides[get_settings] = lambda: Settings(
        pg_app_dsn="postgresql://unused:unused@127.0.0.1:5432/zenvora",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=[],
    )
    app.dependency_overrides[get_audit_logger] = lambda: audit
    client = TestClient(app)

    resp = client.put(
        "/api/v1/flows/policies",
        json={"enabled": True, "aggregation_window_sec": 120},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "updated"
    assert len(recorded_upserts) == 1
    assert recorded_upserts[0][1] == str(tenant_uuid)
    assert recorded_upserts[0][2]["aggregation_window_sec"] == 120
    assert len(audit.events) == 1
    assert audit.events[0]["tenant_id"] == tenant_uuid
    assert audit.events[0]["actor_id"] == actor_uuid
    assert audit.events[0]["action"] == "flows.policy.update"
    assert audit.events[0]["resource_type"] == "flow_policies"
