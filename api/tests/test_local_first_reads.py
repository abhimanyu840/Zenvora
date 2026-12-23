"""Automated local-first read audit, pagination bounds, freshness, and slow-query tests."""

from __future__ import annotations

import logging
import time
import urllib.request
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.routers.hosts import get_hosts_metadata_store
from app.routers.overview import OverviewResponse, get_overview_store
from app.routers.sources_freshness import get_sources_freshness_store
from app.routers.topology import (
    TopologyEdge,
    TopologyNode,
    TopologyResponse,
    get_topology_store,
)
from app.storage import (
    CH_QUERY_DURATION_SECONDS,
    CH_SLOW_QUERIES_TOTAL,
    SLOW_QUERY_THRESHOLD_SECONDS,
    ClickHouseTelemetryStorage,
    HostSummary,
    LogEntry,
    MetricPoint,
    get_telemetry_storage,
)

TENANT_ID = uuid4()
AUTH_HEADERS = {"Authorization": "Bearer local-first-test-token"}


class _FakeTokenVerifier:
    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return AuthContext(
            tenant_id=TENANT_ID,
            actor_id=uuid4(),
            role="admin",
        )


class _FakeOverviewStore:
    async def get_overview(self, tenant_id: UUID) -> OverviewResponse:
        return OverviewResponse(tenant_id=str(tenant_id), active_hosts=2)


class _FakeTelemetryStorage:
    def __init__(
        self,
        hosts: list[HostSummary] | None = None,
        points: list[MetricPoint] | None = None,
        logs: list[LogEntry] | None = None,
    ) -> None:
        now = datetime.now(UTC)
        self._hosts = (
            hosts
            if hosts is not None
            else [
                HostSummary(host_id="host-1", last_seen=now, series_count=5, status="online"),
                HostSummary(host_id="host-2", last_seen=now, series_count=3, status="online"),
                HostSummary(host_id="host-3", last_seen=now, series_count=2, status="online"),
            ]
        )
        self._points = (
            points
            if points is not None
            else [
                MetricPoint(
                    timestamp=now,
                    value=0.42,
                    host_id="host-1",
                    metric_name="system.cpu.utilization",
                    unit="1",
                ),
                MetricPoint(
                    timestamp=now,
                    value=0.55,
                    host_id="host-1",
                    metric_name="system.cpu.utilization",
                    unit="1",
                ),
                MetricPoint(
                    timestamp=now,
                    value=0.61,
                    host_id="host-1",
                    metric_name="system.cpu.utilization",
                    unit="1",
                ),
            ]
        )
        self._logs = (
            logs
            if logs is not None
            else [
                LogEntry(
                    timestamp=now,
                    host_id="host-1",
                    severity="INFO",
                    source="syslog",
                    body="service healthy",
                    attributes={},
                )
            ]
        )

    async def query_hosts(
        self,
        tenant_id: UUID,
        window_minutes: int,
        include_simulated: bool = False,
    ) -> list[HostSummary]:
        return list(self._hosts)

    async def query_series(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        window_minutes: int,
    ) -> list[MetricPoint]:
        return list(self._points)

    async def query_logs(
        self,
        tenant_id: UUID,
        host_id: str | None,
        severity: str | None,
        search: str | None,
        window_minutes: int,
        limit: int,
    ) -> list[LogEntry]:
        return list(self._logs[:limit])


class _FakeHostsMetadataStore:
    async def get_fleet_enrichment(self, tenant_id: UUID) -> dict[str, Any]:
        return {
            "metadata": {},
            "decommissioned": set(),
            "entities": {},
            "open_problems": {},
            "maintenance": [],
            "agents": {},
        }


class _FakeTopologyStore:
    def __init__(
        self,
        nodes: list[TopologyNode] | None = None,
        edges: list[TopologyEdge] | None = None,
    ) -> None:
        now = datetime.now(UTC)
        self._nodes = (
            nodes
            if nodes is not None
            else [
                TopologyNode(
                    id="n1",
                    entity_type="host",
                    external_id="host-1",
                    name="host-1",
                    last_seen_at=now,
                ),
                TopologyNode(
                    id="n2",
                    entity_type="host",
                    external_id="host-2",
                    name="host-2",
                    last_seen_at=now,
                ),
                TopologyNode(
                    id="n3",
                    entity_type="service",
                    external_id="svc-1",
                    name="svc-1",
                    last_seen_at=now,
                ),
            ]
        )
        self._edges = (
            edges
            if edges is not None
            else [
                TopologyEdge(id="e1", source="n1", target="n2", relationship_type="connects_to"),
                TopologyEdge(id="e2", source="n2", target="n3", relationship_type="runs"),
            ]
        )

    async def get_topology(
        self, tenant_id: UUID, limit: int = 500, include_storage: bool = True
    ) -> TopologyResponse:
        return TopologyResponse(
            tenant_id=str(tenant_id),
            nodes=list(self._nodes),
            edges=list(self._edges),
            incidents=[],
        )


class _FakeSourcesFreshnessStore:
    async def list_freshness_rows(
        self,
        tenant_id: UUID,
        *,
        source_type: str | None = None,
        signal_type: str | None = None,
    ) -> list[dict[str, Any]]:
        return [
            {
                "tenant_id": tenant_id,
                "source_instance_id": "src-1",
                "source_type": "agent",
                "enabled": True,
                "paused": False,
                "si_pause_reason": None,
                "si_cadence_seconds": 60,
                "health_status": "healthy",
                "signal_type": "metrics",
                "fs_cadence_seconds": 60,
                "last_observed_time": datetime.now(UTC),
                "last_collected_time": datetime.now(UTC),
                "last_ingested_time": datetime.now(UTC),
                "fs_pause_reason": None,
                "last_successful_sync_at": datetime.now(UTC),
            }
        ]


def _make_client(
    *,
    telemetry: _FakeTelemetryStorage | None = None,
    topology: _FakeTopologyStore | None = None,
) -> TestClient:
    app = create_app(Settings.from_env())
    app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier()
    app.dependency_overrides[get_overview_store] = lambda: _FakeOverviewStore()
    app.dependency_overrides[get_telemetry_storage] = lambda: telemetry or _FakeTelemetryStorage()
    app.dependency_overrides[get_hosts_metadata_store] = lambda: _FakeHostsMetadataStore()
    app.dependency_overrides[get_topology_store] = lambda: topology or _FakeTopologyStore()
    app.dependency_overrides[get_sources_freshness_store] = lambda: _FakeSourcesFreshnessStore()
    return TestClient(app)


def _block_outbound_http(monkeypatch: pytest.MonkeyPatch) -> None:
    orig_sync_request = httpx.Client.request

    async def _fail_async_request(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("Unexpected outbound HTTP call during local-first GET")

    def _guard_sync_request(
        self: httpx.Client, method: str, url: Any, *args: Any, **kwargs: Any
    ) -> Any:
        if isinstance(self, TestClient):
            return orig_sync_request(self, method, url, *args, **kwargs)
        raise AssertionError("Unexpected outbound HTTP call during local-first GET")

    def _fail_urlopen(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("Unexpected outbound HTTP call during local-first GET")

    monkeypatch.setattr(httpx.AsyncClient, "request", _fail_async_request)
    monkeypatch.setattr(httpx.Client, "request", _guard_sync_request)
    monkeypatch.setattr(urllib.request, "urlopen", _fail_urlopen)


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/overview",
        "/api/v1/hosts",
        "/api/v1/metrics/query",
        "/api/v1/logs/query",
        "/api/v1/topology",
        "/api/v1/sources/freshness",
    ],
)
def test_routine_get_routes_are_strictly_local_first(
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    _block_outbound_http(monkeypatch)
    client = _make_client()
    resp = client.get(path, headers=AUTH_HEADERS)
    assert resp.status_code == 200, f"{path} returned {resp.status_code}: {resp.text}"


def test_hosts_pagination_bounds_truncation_and_freshness() -> None:
    client = _make_client()

    # Over-limit returns 422
    assert client.get("/api/v1/hosts?limit=1001", headers=AUTH_HEADERS).status_code == 422
    assert client.get("/api/v1/hosts?offset=50001", headers=AUTH_HEADERS).status_code == 422

    # Paginated slice sets truncated=True and preserves existing fields
    resp = client.get("/api/v1/hosts?limit=2&offset=0", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_ID)
    assert body["window"] == "1h"
    assert body["total"] == 3
    assert body["limit"] == 2
    assert body["offset"] == 0
    assert body["truncated"] is True
    assert body["freshness"] == "fresh"
    assert [h["host_id"] for h in body["hosts"]] == ["host-1", "host-2"]

    # Empty store reports unavailable freshness
    empty_client = _make_client(telemetry=_FakeTelemetryStorage(hosts=[]))
    empty_body = empty_client.get("/api/v1/hosts", headers=AUTH_HEADERS).json()
    assert empty_body["total"] == 0
    assert empty_body["truncated"] is False
    assert empty_body["freshness"] == "unavailable"


def test_metrics_query_limit_bounds_truncation_and_freshness() -> None:
    client = _make_client()

    assert client.get("/api/v1/metrics/query?limit=10001", headers=AUTH_HEADERS).status_code == 422

    resp = client.get("/api/v1/metrics/query?limit=2", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_ID)
    assert body["metric_name"] == "system.cpu.utilization"
    assert body["window"] == "15m"
    assert len(body["points"]) == 2
    assert body["truncated"] is True
    assert body["freshness"] == "fresh"

    empty_client = _make_client(telemetry=_FakeTelemetryStorage(points=[]))
    empty_body = empty_client.get("/api/v1/metrics/query", headers=AUTH_HEADERS).json()
    assert empty_body["points"] == []
    assert empty_body["truncated"] is False
    assert empty_body["freshness"] == "unavailable"


def test_topology_offset_bounds_and_freshness() -> None:
    client = _make_client()

    assert client.get("/api/v1/topology?limit=2001", headers=AUTH_HEADERS).status_code == 422
    assert client.get("/api/v1/topology?offset=10001", headers=AUTH_HEADERS).status_code == 422

    resp = client.get("/api/v1/topology?limit=2&offset=1", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_ID)
    assert [n["id"] for n in body["nodes"]] == ["n2", "n3"]
    # Edge e1 (n1->n2) must be dropped because n1 is outside the paginated node slice
    assert [e["id"] for e in body["edges"]] == ["e2"]
    assert body["freshness"] == "fresh"

    empty_client = _make_client(topology=_FakeTopologyStore(nodes=[], edges=[]))
    empty_body = empty_client.get("/api/v1/topology", headers=AUTH_HEADERS).json()
    assert empty_body["nodes"] == []
    assert empty_body["freshness"] == "unavailable"


@pytest.mark.anyio
async def test_clickhouse_run_bounded_emits_slow_query_diagnostics(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    assert SLOW_QUERY_THRESHOLD_SECONDS == 0.5
    storage = ClickHouseTelemetryStorage(Settings.from_env())

    def _fake_slow_query(sql: str, secret_token: str) -> str:
        return "ok"

    counter_before = CH_SLOW_QUERIES_TOTAL.labels(operation="_fake_slow_query")._value.get()
    hist_count_before = CH_QUERY_DURATION_SECONDS.labels(operation="_fake_slow_query")._sum.get()

    ticks = iter([10.0, 10.75])
    monkeypatch.setattr(time, "perf_counter", lambda: next(ticks))

    with caplog.at_level(logging.WARNING, logger="zenvora.storage"):
        result = await storage._run_bounded(_fake_slow_query, "SELECT 1", "super-secret-value")

    assert result == "ok"
    assert any(
        "slow_clickhouse_query operation=_fake_slow_query duration_ms=750.0" in rec.getMessage()
        for rec in caplog.records
    )
    # Never log raw query parameters or credentials
    assert all("super-secret-value" not in rec.getMessage() for rec in caplog.records)
    assert all("SELECT 1" not in rec.getMessage() for rec in caplog.records)

    counter_after = CH_SLOW_QUERIES_TOTAL.labels(operation="_fake_slow_query")._value.get()
    hist_sum_after = CH_QUERY_DURATION_SECONDS.labels(operation="_fake_slow_query")._sum.get()
    assert counter_after == counter_before + 1.0
    assert hist_sum_after == pytest.approx(hist_count_before + 0.75)
