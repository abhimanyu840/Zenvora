"""Unit tests for Zenvora FastAPI control plane."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.storage import MetricPoint, get_telemetry_storage

TENANT_A = UUID("00000000-0000-0000-0000-000000000001")
TENANT_SPOOF = UUID("99999999-9999-9999-9999-999999999999")
VALID_RAW_TOKEN = "hb_dev_token_local_only_00000001"
VALID_TOKEN_HASH = hashlib.sha256(VALID_RAW_TOKEN.encode("utf-8")).hexdigest()


class FakeTokenVerifier:
    async def verify_token(self, token_hash: str) -> AuthContext | None:
        if token_hash == VALID_TOKEN_HASH:
            return AuthContext(tenant_id=TENANT_A, role_id=None)
        return None


class FakeTelemetryStorage:
    def __init__(self) -> None:
        self.query_calls: list[tuple[UUID, str, str | None, int]] = []
        self.stream_calls: list[tuple[UUID, str, str | None, datetime]] = []
        self._stream_emitted = False

    async def query_series(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        window_minutes: int,
    ) -> list[MetricPoint]:
        self.query_calls.append((tenant_id, metric_name, host_id, window_minutes))
        return [
            MetricPoint(
                timestamp=datetime(2026, 12, 5, 10, 0, 0, tzinfo=UTC),
                value=42.5,
                host_id=host_id or "host-01",
                metric_name=metric_name,
                unit="%",
            )
        ]

    async def query_samples_since(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        since_ts: datetime,
    ) -> list[MetricPoint]:
        self.stream_calls.append((tenant_id, metric_name, host_id, since_ts))
        if self._stream_emitted:
            return []
        self._stream_emitted = True
        return [
            MetricPoint(
                timestamp=datetime(2026, 12, 5, 10, 0, 2, tzinfo=UTC),
                value=55.25,
                host_id=host_id or "host-01",
                metric_name=metric_name,
                unit="%",
            )
        ]


def _make_test_client(
    storage: FakeTelemetryStorage | None = None,
) -> tuple[TestClient, FakeTelemetryStorage]:
    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
        sse_poll_interval_seconds=0.01,
    )
    app = create_app(cfg)
    fake_storage = storage or FakeTelemetryStorage()
    app.dependency_overrides[get_token_verifier] = lambda: FakeTokenVerifier()
    app.dependency_overrides[get_telemetry_storage] = lambda: fake_storage
    return TestClient(app), fake_storage


def test_healthz_and_metrics_unauthenticated() -> None:
    client, _ = _make_test_client()

    health_resp = client.get("/healthz")
    assert health_resp.status_code == 200
    assert health_resp.json() == {"status": "ok"}

    metrics_resp = client.get("/metrics")
    assert metrics_resp.status_code == 200
    assert "python_gc_" in metrics_resp.text


def test_query_rejects_missing_or_invalid_bearer_even_with_spoofed_header() -> None:
    client, storage = _make_test_client()

    resp_missing = client.get(
        "/api/v1/metrics/query",
        headers={"X-Tenant-ID": str(TENANT_SPOOF)},
    )
    assert resp_missing.status_code == 401

    resp_invalid = client.get(
        "/api/v1/metrics/query",
        headers={
            "Authorization": "Bearer wrong_token",
            "X-Tenant-ID": str(TENANT_SPOOF),
        },
    )
    assert resp_invalid.status_code == 401
    assert storage.query_calls == []


def test_query_uses_authenticated_tenant_id_and_ignores_spoof_header() -> None:
    client, storage = _make_test_client()

    resp = client.get(
        "/api/v1/metrics/query",
        params={"metric_name": "system.cpu.utilization", "window": "15m", "host_id": "host-01"},
        headers={
            "Authorization": f"Bearer {VALID_RAW_TOKEN}",
            "X-Tenant-ID": str(TENANT_SPOOF),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_A)
    assert body["metric_name"] == "system.cpu.utilization"
    assert body["window"] == "15m"
    assert len(body["points"]) == 1
    assert body["points"][0]["value"] == 42.5
    assert storage.query_calls == [(TENANT_A, "system.cpu.utilization", "host-01", 15)]


def test_stream_yields_sse_sample_events() -> None:
    client, storage = _make_test_client()

    lines: list[str] = []
    with client.stream(
        "GET",
        "/api/v1/metrics/stream",
        params={"metric_name": "system.cpu.utilization", "host_id": "host-01"},
        headers={
            "Authorization": f"Bearer {VALID_RAW_TOKEN}",
            "X-Tenant-ID": str(TENANT_SPOOF),
        },
    ) as resp:
        assert resp.status_code == 200
        assert "text/event-stream" in resp.headers["content-type"]
        for line in resp.iter_lines():
            lines.append(line)
            if line.startswith("data: "):
                break

    joined = "\n".join(lines)
    assert ": connected" in joined
    assert "event: sample" in joined
    data_line = next(line for line in lines if line.startswith("data: "))
    payload = json.loads(data_line.removeprefix("data: "))
    assert payload["value"] == 55.25
    assert payload["host_id"] == "host-01"
    assert payload["metric_name"] == "system.cpu.utilization"
    assert storage.stream_calls[0][0] == TENANT_A


def test_stream_gateway_proxy_forwards_gap_and_reconnect(monkeypatch) -> None:
    import asyncio
    from types import SimpleNamespace

    from app.routers import metrics as metrics_router

    sample1 = json.dumps(
        {
            "timestamp": "2026-12-20T00:00:01Z",
            "value": 42.5,
            "host_id": "h-1",
            "metric_name": "system.cpu.utilization",
            "unit": "%",
        }
    )
    sample2 = json.dumps(
        {
            "timestamp": "2026-12-20T00:00:02Z",
            "value": 99.0,
            "host_id": "h-1",
            "metric_name": "system.cpu.utilization",
            "unit": "%",
        }
    )
    sse_lines = [
        ": connected",
        "",
        "event: sample",
        f"data: {sample1}",
        "",
        "event: gap",
        'data: {"dropped":7}',
        "",
        "event: malformed",
        "data: {not-json",
        "",
        "event: reconnect",
        'data: {"reason":"auth_invalid"}',
        "",
        "event: sample",
        f"data: {sample2}",
        "",
    ]

    class _FakeResp:
        def raise_for_status(self) -> None:
            return None

        async def aiter_lines(self):
            for line in sse_lines:
                yield line

    class _FakeStreamCM:
        async def __aenter__(self) -> _FakeResp:
            return _FakeResp()

        async def __aexit__(self, *args: object) -> None:
            return None

    class _FakeAsyncClient:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def __aenter__(self) -> _FakeAsyncClient:
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        def stream(self, *args: object, **kwargs: object) -> _FakeStreamCM:
            return _FakeStreamCM()

    monkeypatch.setattr(metrics_router.httpx, "AsyncClient", _FakeAsyncClient)

    class _FakeRequest:
        headers = {"Authorization": f"Bearer {VALID_RAW_TOKEN}"}
        app = SimpleNamespace(
            state=SimpleNamespace(
                settings=SimpleNamespace(
                    gateway_live_url="http://127.0.0.1:4318",
                    gateway_live_internal_key="",
                )
            )
        )

        async def is_disconnected(self) -> bool:
            return False

    async def _collect():
        events = []
        async for evt in metrics_router._relay_gateway_live_stream(
            _FakeRequest(),  # type: ignore[arg-type]
            str(TENANT_A),
            "system.cpu.utilization",
            "h-1",
        ):
            events.append(evt)
        return events

    events = asyncio.run(_collect())
    assert [e.event for e in events] == ["sample", "gap", "reconnect"]
    assert events[0].id == "2026-12-20T00:00:01Z"
    assert events[0].data["value"] == 42.5
    assert events[1].id is None
    assert events[1].data == {"dropped": 7}
    assert events[2].id is None
    assert events[2].data == {"reason": "auth_invalid"}

    # Full /api/v1/metrics/stream?source=gateway must also terminate cleanly on
    # reconnect instead of falling through to ClickHouse polling.
    client, storage = _make_test_client()
    raw_lines: list[str] = []
    with client.stream(
        "GET",
        "/api/v1/metrics/stream",
        params={"metric_name": "system.cpu.utilization", "host_id": "h-1", "source": "gateway"},
        headers={"Authorization": f"Bearer {VALID_RAW_TOKEN}"},
    ) as resp:
        assert resp.status_code == 200
        for line in resp.iter_lines():
            raw_lines.append(line)

    joined = "\n".join(raw_lines)
    assert "event: sample" in joined
    assert "event: gap" in joined
    assert "event: reconnect" in joined
    assert '"value": 99.0' not in joined and '"value":99.0' not in joined
    assert storage.stream_calls == []


def test_settings_valkey_url_and_host_port_fallback(monkeypatch) -> None:
    monkeypatch.delenv("ZENVORA_VALKEY_URL", raising=False)
    monkeypatch.delenv("ZENVORA_VALKEY_HOST", raising=False)
    monkeypatch.delenv("ZENVORA_VALKEY_PORT", raising=False)
    default_cfg = Settings.from_env()
    assert (default_cfg.valkey_host, default_cfg.valkey_port) == ("127.0.0.1", 6379)

    monkeypatch.setenv("ZENVORA_VALKEY_HOST", "zenvora-valkey")
    monkeypatch.setenv("ZENVORA_VALKEY_PORT", "6381")
    host_port_cfg = Settings.from_env()
    assert (host_port_cfg.valkey_host, host_port_cfg.valkey_port) == ("zenvora-valkey", 6381)

    monkeypatch.setenv("ZENVORA_VALKEY_URL", "redis://valkey-cluster.internal:6380/0")
    url_cfg = Settings.from_env()
    assert (url_cfg.valkey_host, url_cfg.valkey_port) == ("valkey-cluster.internal", 6380)

    monkeypatch.setenv("ZENVORA_VALKEY_URL", "valkey://zenvora-valkey:6379")
    valkey_scheme_cfg = Settings.from_env()
    assert (valkey_scheme_cfg.valkey_host, valkey_scheme_cfg.valkey_port) == (
        "zenvora-valkey",
        6379,
    )


def test_readyz_and_health_probe_use_configured_valkey_endpoint(monkeypatch) -> None:
    import asyncio
    from types import SimpleNamespace

    from app.services import health_probe

    seen_addresses: list[tuple[str, int]] = []

    class _FakeSocket:
        def __enter__(self) -> _FakeSocket:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def sendall(self, data: bytes) -> None:
            assert b"PING" in data

        def recv(self, size: int) -> bytes:
            return b"+PONG\r\n"

    def _fake_create_connection(addr: tuple[str, int], timeout: float = 1.5) -> _FakeSocket:
        seen_addresses.append(addr)
        return _FakeSocket()

    class _FakeCursor:
        def __enter__(self) -> _FakeCursor:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def execute(self, sql: str) -> None:
            return None

    class _FakePgConn:
        def __enter__(self) -> _FakePgConn:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def cursor(self) -> _FakeCursor:
            return _FakeCursor()

    class _FakeChClient:
        def command(self, sql: str) -> None:
            return None

        def close(self) -> None:
            return None

    monkeypatch.setattr("app.main.socket.create_connection", _fake_create_connection)
    monkeypatch.setattr("app.main.psycopg.connect", lambda *a, **kw: _FakePgConn())
    monkeypatch.setattr("app.main.clickhouse_connect.get_client", lambda **kw: _FakeChClient())
    monkeypatch.setattr(health_probe.socket, "create_connection", _fake_create_connection)
    monkeypatch.setattr(health_probe.psycopg.Connection, "connect", lambda *a, **kw: _FakePgConn())
    monkeypatch.setattr(health_probe.clickhouse_connect, "get_client", lambda **kw: _FakeChClient())

    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="clickhouse-svc",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
        valkey_host="zenvora-valkey",
        valkey_port=6382,
    )
    app = create_app(cfg)
    app.dependency_overrides[get_token_verifier] = lambda: FakeTokenVerifier()
    app.dependency_overrides[get_telemetry_storage] = lambda: FakeTelemetryStorage()
    client = TestClient(app)

    ready_resp = client.get("/readyz")
    assert ready_resp.status_code == 200
    assert ready_resp.json() == {"status": "ready"}
    assert seen_addresses == [("zenvora-valkey", 6382)]

    seen_addresses.clear()
    fake_store = SimpleNamespace()

    async def _get_ingest_stats(tenant_id: UUID) -> dict[str, int]:
        return {"data_sources_total": 1, "data_sources_enabled": 1}

    fake_store.get_ingest_stats = _get_ingest_stats
    probe = asyncio.run(health_probe.probe_system_health(TENANT_A, cfg, fake_store))
    assert probe["status"] == "healthy"
    assert probe["components"]["valkey"]["status"] == "healthy"
    assert seen_addresses == [("zenvora-valkey", 6382)]
