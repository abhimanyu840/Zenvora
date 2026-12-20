"""Unit tests for Phase 19a (GW-04) /api/v1/traces endpoints, RBAC, isolation, and PII masking."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.storage import (
    TraceListResult,
    TraceSpan,
    TraceSummary,
    get_telemetry_storage,
)

TENANT_A = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
TENANT_B = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
USER_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")

TRACE_A = "0af7651916cd43dd8448eb211c80319c"
TRACE_B = "1bf7651916cd43dd8448eb211c80319d"
TRACE_BAD_JSON = "2cf7651916cd43dd8448eb211c80319e"
TRACE_MISSING = "3df7651916cd43dd8448eb211c80319f"


class _FakeTokenVerifier:
    def __init__(self, role: str = "viewer", tenant_id: UUID = TENANT_A) -> None:
        self._role = role
        self._tenant_id = tenant_id

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return AuthContext(
            tenant_id=self._tenant_id,
            actor_id=USER_ID,
            role=self._role,
        )


class _FakeTraceStorage:
    def __init__(self) -> None:
        self.list_calls: list[dict[str, Any]] = []
        self.span_calls: list[dict[str, Any]] = []

        t0 = datetime(2026, 12, 20, 6, 0, 0, tzinfo=UTC)
        self.spans_by_tenant: dict[UUID, list[TraceSpan]] = {
            TENANT_A: [
                # Intentionally out of chronological order to verify router sorting.
                TraceSpan(
                    trace_id=TRACE_A,
                    span_id="2222222222222222",
                    parent_span_id="1111111111111111",
                    service_name="auth-svc",
                    span_name="POST /login",
                    span_kind="SERVER",
                    start_time=t0 + timedelta(milliseconds=15),
                    end_time=t0 + timedelta(milliseconds=95),
                    duration_ns=80_000_000,
                    duration_ms=80.0,
                    status_code="ERROR",
                    status_message=(
                        "Auth failed for alice@example.com from 192.168.10.25 "
                        "Bearer secretTok999 password=topsecret"
                    ),
                    resource_attrs={
                        "service.name": "auth-svc",
                        "host.ip": "10.0.1.5",
                    },
                    span_attrs={
                        "http.method": "POST",
                        "user.email": "bob@corp.internal",
                        "client.ip": "10.20.30.40",
                        "auth.header": "Bearer abcdef123456",
                    },
                    events_json=json.dumps(
                        [
                            {
                                "time_unix_nano": 1766210400020000000,
                                "name": "exception",
                                "attributes": {
                                    "exception.message": (
                                        "denied carol@example.com at 172.16.0.4 "
                                        "token=evSecret42"
                                    ),
                                    "nested": ["david@example.com", 42],
                                },
                            }
                        ]
                    ),
                ),
                TraceSpan(
                    trace_id=TRACE_A,
                    span_id="1111111111111111",
                    parent_span_id="",
                    service_name="api-gateway",
                    span_name="GET /dashboard",
                    span_kind="SERVER",
                    start_time=t0,
                    end_time=t0 + timedelta(milliseconds=120),
                    duration_ns=120_000_000,
                    duration_ms=120.0,
                    status_code="OK",
                    status_message="",
                    resource_attrs={"service.name": "api-gateway"},
                    span_attrs={"http.status_code": "200"},
                    events_json="[]",
                ),
                TraceSpan(
                    trace_id=TRACE_BAD_JSON,
                    span_id="3333333333333333",
                    parent_span_id="",
                    service_name="billing-svc",
                    span_name="charge",
                    span_kind="INTERNAL",
                    start_time=t0,
                    end_time=t0 + timedelta(milliseconds=25),
                    duration_ns=25_000_000,
                    duration_ms=25.0,
                    status_code="ERROR",
                    status_message="bad json event",
                    resource_attrs={"service.name": "billing-svc"},
                    span_attrs={},
                    events_json="{not-valid-json email=eve@example.com ip=10.99.88.77",
                ),
            ],
            TENANT_B: [
                TraceSpan(
                    trace_id=TRACE_B,
                    span_id="bbbbbbbbbbbbbbbb",
                    parent_span_id="",
                    service_name="secret-svc",
                    span_name="internal-op",
                    span_kind="SERVER",
                    start_time=t0,
                    end_time=t0 + timedelta(milliseconds=50),
                    duration_ns=50_000_000,
                    duration_ms=50.0,
                    status_code="OK",
                    status_message="",
                    resource_attrs={"service.name": "secret-svc"},
                    span_attrs={},
                    events_json="[]",
                ),
            ],
        }
        self.summaries_by_tenant: dict[UUID, list[TraceSummary]] = {
            TENANT_A: [
                TraceSummary(
                    trace_id=TRACE_A,
                    root_service="api-gateway",
                    root_span_name="GET /dashboard",
                    start_time=t0,
                    duration_ms=120.0,
                    span_count=2,
                    error_count=1,
                    status_code="ERROR",
                ),
                TraceSummary(
                    trace_id=TRACE_BAD_JSON,
                    root_service="billing-svc",
                    root_span_name="charge",
                    start_time=t0 - timedelta(minutes=2),
                    duration_ms=25.0,
                    span_count=1,
                    error_count=1,
                    status_code="ERROR",
                ),
            ],
            TENANT_B: [
                TraceSummary(
                    trace_id=TRACE_B,
                    root_service="secret-svc",
                    root_span_name="internal-op",
                    start_time=t0,
                    duration_ms=50.0,
                    span_count=1,
                    error_count=0,
                    status_code="OK",
                ),
            ],
        }

    async def query_series(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_samples_since(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_logs(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_hosts(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_host_resource_gauges(self, tenant_id: UUID) -> dict[str, dict[str, float]]:
        return {}

    async def list_traces(
        self,
        tenant_id: UUID,
        service_name: str | None = None,
        status_code: str | None = None,
        min_duration_ms: float | None = None,
        window_minutes: int = 60,
        limit: int = 50,
        offset: int = 0,
    ) -> TraceListResult:
        self.list_calls.append(
            {
                "tenant_id": tenant_id,
                "service_name": service_name,
                "status_code": status_code,
                "min_duration_ms": min_duration_ms,
                "window_minutes": window_minutes,
                "limit": limit,
                "offset": offset,
            }
        )
        rows = list(self.summaries_by_tenant.get(tenant_id, []))
        if service_name:
            rows = [r for r in rows if r.root_service == service_name]
        if status_code:
            rows = [r for r in rows if r.status_code.upper() == status_code.upper()]
        if min_duration_ms is not None:
            rows = [r for r in rows if r.duration_ms >= min_duration_ms]
        total = len(rows)
        return TraceListResult(items=rows[offset : offset + limit], total=total)

    async def get_trace_spans(
        self,
        tenant_id: UUID,
        trace_id: str,
    ) -> list[TraceSpan]:
        self.span_calls.append({"tenant_id": tenant_id, "trace_id": trace_id})
        return [
            s
            for s in self.spans_by_tenant.get(tenant_id, [])
            if s.trace_id == trace_id
        ]


def _make_client(
    storage: _FakeTraceStorage,
    role: str = "viewer",
    tenant_id: UUID = TENANT_A,
    with_auth_override: bool = True,
) -> TestClient:
    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )
    app = create_app(cfg)
    if with_auth_override:
        app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier(
            role=role, tenant_id=tenant_id
        )
    app.dependency_overrides[get_telemetry_storage] = lambda: storage
    return TestClient(app)


def test_list_traces_filters_paginates_and_binds_tenant() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    resp = client.get(
        "/api/v1/traces",
        params={
            "service_name": "api-gateway",
            "status_code": "error",
            "min_duration_ms": 100,
            "window": "6h",
            "limit": 10,
            "offset": 0,
        },
        headers={"Authorization": "Bearer test-token", "X-Tenant-ID": str(TENANT_B)},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["tenant_id"] == str(TENANT_A)
    assert data["window"] == "6h"
    assert data["total"] == 1
    assert data["count"] == 1
    assert data["items"][0]["trace_id"] == TRACE_A
    assert storage.list_calls[0]["tenant_id"] == TENANT_A
    assert storage.list_calls[0]["window_minutes"] == 360
    assert storage.list_calls[0]["status_code"] == "ERROR"
    assert storage.list_calls[0]["min_duration_ms"] == 100.0


def test_list_traces_rejects_invalid_status_or_limit() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    r_status = client.get(
        "/api/v1/traces",
        params={"status_code": "BOGUS"},
        headers={"Authorization": "Bearer test-token"},
    )
    assert r_status.status_code == 422

    r_limit = client.get(
        "/api/v1/traces",
        params={"limit": 500},
        headers={"Authorization": "Bearer test-token"},
    )
    assert r_limit.status_code == 422


def test_get_trace_waterfall_ordering_and_mask_pii() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    resp = client.get(
        f"/api/v1/traces/{TRACE_A.upper()}",
        headers={"Authorization": "Bearer test-token", "X-Tenant-ID": str(TENANT_B)},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["tenant_id"] == str(TENANT_A)
    assert data["trace_id"] == TRACE_A
    assert data["span_count"] == 2
    assert storage.span_calls[0]["tenant_id"] == TENANT_A
    assert storage.span_calls[0]["trace_id"] == TRACE_A

    # Spans sorted chronologically (root span first even though storage returned child first).
    assert [s["span_id"] for s in data["spans"]] == [
        "1111111111111111",
        "2222222222222222",
    ]
    child = data["spans"][1]
    assert child["pii_redacted"] is True

    # status_message masked
    assert "alice@example.com" not in child["status_message"]
    assert "192.168.10.25" not in child["status_message"]
    assert "secretTok999" not in child["status_message"]
    assert "topsecret" not in child["status_message"]
    assert "[REDACTED_EMAIL]" in child["status_message"]
    assert "[REDACTED_IP]" in child["status_message"]
    assert "[REDACTED_TOKEN]" in child["status_message"]
    assert "[REDACTED_SECRET]" in child["status_message"]

    # span_attrs masked
    assert child["span_attrs"]["user.email"] == "[REDACTED_EMAIL]"
    assert child["span_attrs"]["client.ip"] == "[REDACTED_IP]"
    assert child["span_attrs"]["auth.header"] == "Bearer [REDACTED_TOKEN]"

    # resource_attrs masked
    assert child["resource_attrs"]["host.ip"] == "[REDACTED_IP]"

    # events_json recursively masked while remaining valid JSON
    events = json.loads(child["events_json"])
    exc_msg = events[0]["attributes"]["exception.message"]
    assert "carol@example.com" not in exc_msg
    assert "172.16.0.4" not in exc_msg
    assert "evSecret42" not in exc_msg
    assert "[REDACTED_EMAIL]" in exc_msg
    assert "[REDACTED_IP]" in exc_msg
    assert "[REDACTED_SECRET]" in exc_msg
    assert events[0]["attributes"]["nested"] == ["[REDACTED_EMAIL]", 42]


def test_get_trace_malformed_events_json_falls_back_to_raw_mask_pii() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    resp = client.get(
        f"/api/v1/traces/{TRACE_BAD_JSON}",
        headers={"Authorization": "Bearer test-token"},
    )
    assert resp.status_code == 200
    span = resp.json()["spans"][0]
    assert span["pii_redacted"] is True
    assert "eve@example.com" not in span["events_json"]
    assert "10.99.88.77" not in span["events_json"]
    assert "[REDACTED_EMAIL]" in span["events_json"]
    assert "[REDACTED_IP]" in span["events_json"]


@pytest.mark.parametrize("bad_id", ["short", "zzzzzzzzzzzzzzzz", "0af7651916cd43dd;DROP"])
def test_get_trace_rejects_invalid_trace_id_with_422(bad_id: str) -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    resp = client.get(
        f"/api/v1/traces/{bad_id}",
        headers={"Authorization": "Bearer test-token"},
    )
    assert resp.status_code == 422
    assert storage.span_calls == []


def test_get_trace_cross_tenant_and_missing_both_return_404() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    r_cross = client.get(
        f"/api/v1/traces/{TRACE_B}",
        headers={"Authorization": "Bearer test-token"},
    )
    r_missing = client.get(
        f"/api/v1/traces/{TRACE_MISSING}",
        headers={"Authorization": "Bearer test-token"},
    )
    assert r_cross.status_code == 404
    assert r_missing.status_code == 404
    assert r_cross.json()["detail"] == r_missing.json()["detail"]
    assert all(c["tenant_id"] == TENANT_A for c in storage.span_calls)


def test_traces_rbac_denies_unauthorized_role_with_403() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, role="guest", tenant_id=TENANT_A)

    r_list = client.get("/api/v1/traces", headers={"Authorization": "Bearer test-token"})
    r_get = client.get(
        f"/api/v1/traces/{TRACE_A}", headers={"Authorization": "Bearer test-token"}
    )
    assert r_list.status_code == 403
    assert r_get.status_code == 403


def test_traces_requires_authentication_401() -> None:
    storage = _FakeTraceStorage()
    client = _make_client(storage, with_auth_override=False)

    r_list = client.get("/api/v1/traces")
    r_get = client.get(f"/api/v1/traces/{TRACE_A}")
    assert r_list.status_code == 401
    assert r_get.status_code == 401
