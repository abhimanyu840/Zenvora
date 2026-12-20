"""Tests for Dynatrace Environment v2 / Smartscape connector and mock server."""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from connectors.dynatrace.client import (
    DynatraceClient,
    DynatraceConfig,
    DynatraceSSRFError,
)
from connectors.dynatrace.mapper import (
    map_dynatrace_entity,
    map_dynatrace_problem,
    map_dynatrace_relationships,
)
from connectors.dynatrace.mock_server import MockDynatraceServer
from connectors.dynatrace.sync import sync_dynatrace
from connectors.tests.test_resolution import InMemoryResolutionCursor


class _InMemoryConnectorConn:
    """In-memory Postgres connection wrapper supporting resolution + watermarks/relationships."""

    def __init__(self) -> None:
        self.cursor_impl = _ConnectorCursor()
        self.committed = False

    def cursor(self) -> _InMemoryConnectorConn:
        return self

    def __enter__(self) -> _ConnectorCursor:
        return self.cursor_impl

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def commit(self) -> None:
        self.committed = True


class _ConnectorCursor(InMemoryResolutionCursor):
    def __init__(self) -> None:
        super().__init__()
        self.watermarks: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.relationships: dict[tuple[str, str, str, str], dict[str, Any]] = {}

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
        normalized = " ".join(sql.split())
        self._results = []

        if normalized.startswith("SELECT last_watermark FROM connector_watermarks"):
            key = (str(params[0]), str(params[1]), str(params[2]))
            wm = self.watermarks.get(key)
            if wm is not None:
                self._results = [(wm["last_watermark"],)]
            return

        if normalized.startswith("INSERT INTO connector_watermarks"):
            tenant_id, kind, name, watermark, count = params
            key = (str(tenant_id), str(kind), str(name))
            self.watermarks[key] = {
                "last_watermark": watermark,
                "records_synced": int(count),
            }
            return

        if normalized.startswith("INSERT INTO entity_relationships"):
            tenant_id, src_id, dst_id, rel_type, confidence = params
            key = (str(tenant_id), str(src_id), str(dst_id), str(rel_type))
            self.relationships[key] = {
                "confidence": float(confidence),
                "source": "dynatrace",
            }
            return

        super().execute(sql, params)


@pytest.mark.anyio
async def test_dynatrace_client_ssrf_and_retry_and_redaction(
    caplog: pytest.LogCaptureFixture,
) -> None:
    blocked_cfg = DynatraceConfig(
        base_url="http://127.0.0.1:8080",
        api_token="dt0c01.super-secret-token",
        allow_private=False,
    )
    with pytest.raises(DynatraceSSRFError):
        async with DynatraceClient(blocked_cfg):
            pass

    assert "super-secret-token" not in repr(blocked_cfg)

    attempts = 0
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        assert request.headers["Authorization"] == "Api-Token dt0c01.super-secret-token"
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "1"}, json={"error": "rate limit"})
        parsed = urlparse(str(request.url))
        qs = parse_qs(parsed.query)
        if "nextPageKey" not in qs:
            return httpx.Response(
                200,
                json={
                    "entities": [{"entityId": "HOST-1", "type": "HOST", "displayName": "web-01"}],
                    "nextPageKey": "page-2",
                },
            )
        return httpx.Response(
            200,
            json={
                "entities": [{"entityId": "HOST-2", "type": "HOST", "displayName": "api-01"}],
            },
        )

    cfg = DynatraceConfig(
        base_url="http://127.0.0.1:9999",
        api_token="dt0c01.super-secret-token",
        allow_private=True,
        max_retries=2,
    )
    with caplog.at_level(logging.DEBUG, logger="zenvora.connectors.dynatrace"):
        async with DynatraceClient(
            cfg, transport=httpx.MockTransport(handler), sleep_fn=fake_sleep
        ) as client:
            entities = await client.fetch_entities()

    assert [e["entityId"] for e in entities] == ["HOST-1", "HOST-2"]
    assert attempts == 3
    assert len(sleeps) == 1
    assert "super-secret-token" not in caplog.text


def test_dynatrace_mappers() -> None:
    tid = uuid4()
    host_rec = {
        "entityId": "HOST-100",
        "type": "HOST",
        "displayName": "web-01.prod.internal",
        "properties": {
            "ipAddress": ["10.20.1.10"],
            "osType": "LINUX",
            "cloudType": "AWS",
            "awsInstanceId": "i-01234567",
        },
        "fromRelationships": {
            "runsOn": [{"id": "HOST-HYPERVISOR"}],
        },
        "toRelationships": {
            "runsOn": [{"id": "PROCESS_GROUP-200"}],
        },
    }
    entity = map_dynatrace_entity(tid, host_rec)
    assert entity.source_system == "dynatrace"
    assert entity.external_id == "dynatrace:HOST-100"
    assert entity.entity_type == "host"
    assert entity.attributes["host.name"] == "web-01.prod.internal"
    assert entity.attributes["net.host.ip"] == "10.20.1.10"
    assert entity.attributes["cloud.instance.id"] == "i-01234567"

    rels = map_dynatrace_relationships(tid, host_rec)
    assert any(
        r.source_external_id == "dynatrace:HOST-100"
        and r.target_external_id == "dynatrace:HOST-HYPERVISOR"
        and r.relationship_type == "runs_on"
        for r in rels
    )
    assert any(
        r.source_external_id == "dynatrace:PROCESS_GROUP-200"
        and r.target_external_id == "dynatrace:HOST-100"
        and r.relationship_type == "runs_on"
        for r in rels
    )

    prob = map_dynatrace_problem(
        tid,
        {
            "problemId": "P-2026-1",
            "title": "High CPU saturation",
            "severityLevel": "RESOURCE_CONTENTION",
            "status": "OPEN",
            "startTime": 1764920000000,
            "affectedEntities": [{"entityId": {"id": "HOST-100", "type": "HOST"}}],
        },
    )
    assert prob.external_id == "dynatrace:P-2026-1"
    assert prob.severity == "critical"
    assert prob.status == "firing"
    assert prob.entity_external_id == "dynatrace:HOST-100"


@pytest.mark.anyio
async def test_dynatrace_sync_with_mock_server_and_resolution() -> None:
    tid = uuid4()
    conn = _InMemoryConnectorConn()

    with MockDynatraceServer(page_size=2) as srv:
        cfg = DynatraceConfig(
            base_url=srv.base_url,
            api_token="dt0c01.mock-token",
            allow_private=True,
            page_size=2,
        )
        async with DynatraceClient(cfg) as client:
            result = await sync_dynatrace(conn, tid, client)

    assert conn.committed is True
    assert result.entities_fetched >= 3
    assert result.relationships_upserted >= 2
    assert result.alerts_mapped >= 1
    assert conn.cursor_impl.watermarks[(str(tid), "dynatrace", "dynatrace-default")][
        "records_synced"
    ] == result.entities_fetched


@pytest.mark.anyio
async def test_dynatrace_managed_url_default_from_page_size_and_ratelimit_reset() -> None:
    import time

    seen_paths: list[str] = []
    seen_from: list[str] = []
    seen_page_sizes: list[str] = []
    sleeps: list[float] = []
    attempts = 0

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        seen_paths.append(request.url.path)
        qs = parse_qs(urlparse(str(request.url)).query)
        if "from" in qs:
            seen_from.append(qs["from"][0])
        if "pageSize" in qs:
            seen_page_sizes.append(qs["pageSize"][0])
        if attempts == 1:
            reset_micros = int((time.time() + 2.0) * 1_000_000)
            return httpx.Response(
                429,
                headers={"X-RateLimit-Reset": str(reset_micros)},
                json={"error": {"code": 429}},
            )
        return httpx.Response(
            200,
            json={"entities": [{"entityId": "HOST-1", "displayName": "host-1", "type": "HOST"}]},
        )

    cfg = DynatraceConfig(
        base_url="http://127.0.0.1:9999/e/env-123",
        api_token="dt0c01.managed-secret",
        allow_private=True,
        page_size=4000,
        max_retries=2,
        max_retry_sleep_seconds=5.0,
    )
    async with DynatraceClient(
        cfg, transport=httpx.MockTransport(handler), sleep_fn=fake_sleep
    ) as client:
        entities = await client.fetch_entities()

    assert len(entities) == 1
    assert seen_paths == ["/e/env-123/api/v2/entities", "/e/env-123/api/v2/entities"]
    assert seen_from == ["now-72h", "now-72h"]
    assert seen_page_sizes == ["4000", "4000"]
    assert len(sleeps) == 1
    assert 0.5 <= sleeps[0] <= 5.0
