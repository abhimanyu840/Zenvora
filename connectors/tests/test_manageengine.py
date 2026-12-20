"""Tests for ManageEngine OpManager REST connector and mock server."""

from __future__ import annotations

import logging
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from connectors.manageengine.client import (
    OpManagerClient,
    OpManagerConfig,
    OpManagerSSRFError,
)
from connectors.manageengine.mapper import (
    map_opmanager_alarm,
    map_opmanager_device,
    map_opmanager_interface,
)
from connectors.manageengine.mock_server import MockOpManagerServer
from connectors.manageengine.sdp_client import (
    ServiceDeskPlusClient,
    ServiceDeskPlusConfig,
    ServiceDeskPlusSSRFError,
)
from connectors.manageengine.sdp_mapper import (
    map_sdp_asset_to_entity,
    map_sdp_ci_to_entity,
    map_sdp_request_to_alert,
)
from connectors.manageengine.sdp_mock import MockServiceDeskPlusServer
from connectors.manageengine.sdp_sync import sync_sdp_once
from connectors.manageengine.sync import sync_manageengine
from connectors.tests.test_dynatrace import _InMemoryConnectorConn


@pytest.mark.anyio
async def test_opmanager_client_ssrf_pagination_and_redaction(
    caplog: pytest.LogCaptureFixture,
) -> None:
    blocked_cfg = OpManagerConfig(
        base_url="http://127.0.0.1:8060",
        api_key="me-super-secret-apikey",
        allow_private=False,
    )
    with pytest.raises(OpManagerSSRFError):
        async with OpManagerClient(blocked_cfg):
            pass

    assert "me-super-secret-apikey" not in repr(blocked_cfg)

    attempts = 0
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        assert request.headers["apikey"] == "me-super-secret-apikey"
        if attempts == 1:
            return httpx.Response(503, json={"error": "unavailable"})
        parsed = urlparse(str(request.url))
        qs = parse_qs(parsed.query)
        page = int(qs.get("page", ["1"])[0])
        if page == 1:
            return httpx.Response(
                200,
                json={
                    "rows": [
                        {
                            "name": "core-sw-01",
                            "displayName": "core-sw-01",
                            "ipAddress": "10.20.5.1",
                        }
                    ],
                    "total": 2,
                },
            )
        return httpx.Response(
            200,
            json={
                "rows": [
                    {"name": "web-01", "displayName": "web-01", "ipAddress": "10.20.1.10"}
                ],
                "total": 2,
            },
        )

    cfg = OpManagerConfig(
        base_url="http://127.0.0.1:9999",
        api_key="me-super-secret-apikey",
        allow_private=True,
        page_size=1,
        max_retries=2,
    )
    with caplog.at_level(logging.DEBUG, logger="zenvora.connectors.manageengine"):
        async with OpManagerClient(
            cfg, transport=httpx.MockTransport(handler), sleep_fn=fake_sleep
        ) as client:
            devices = await client.fetch_devices()

    assert [d["name"] for d in devices] == ["core-sw-01", "web-01"]
    assert attempts == 3
    assert len(sleeps) == 1
    assert "me-super-secret-apikey" not in caplog.text


def test_opmanager_mappers() -> None:
    tid = uuid4()
    dev = map_opmanager_device(
        tid,
        {
            "name": "core-sw-01.net.internal",
            "displayName": "Core Switch 01",
            "ipAddress": "10.20.5.1",
            "type": "Switch",
            "sysDescr": "Cisco IOS XR",
            "osType": "IOS",
        },
    )
    assert dev.source_system == "manageengine"
    assert dev.external_id == "manageengine:core-sw-01.net.internal"
    assert dev.entity_type == "network_device"
    assert dev.attributes["host.name"] == "core-sw-01.net.internal"
    assert dev.attributes["net.host.ip"] == "10.20.5.1"

    iface_ent, rel = map_opmanager_interface(
        tid,
        {
            "name": "Gi0/0/1",
            "displayName": "Gi0/0/1 -> web-01",
            "deviceName": "core-sw-01.net.internal",
            "connectedDeviceName": "web-01.prod.internal",
            "ipAddress": "10.20.5.2",
        },
    )
    assert iface_ent.entity_type == "interface"
    assert rel is not None
    assert rel.relationship_type == "connects_to"
    assert rel.source_external_id == "manageengine:core-sw-01.net.internal"
    assert rel.target_external_id == "manageengine:web-01.prod.internal"

    alarm = map_opmanager_alarm(
        tid,
        {
            "alarmId": "ALM-501",
            "severity": "Critical",
            "message": "Interface Gi0/0/1 link down",
            "deviceName": "core-sw-01.net.internal",
            "modTime": "2026-12-05T12:00:00Z",
        },
    )
    assert alarm.external_id == "manageengine:ALM-501"
    assert alarm.severity == "critical"
    assert alarm.status == "firing"
    assert alarm.entity_external_id == "manageengine:core-sw-01.net.internal"


@pytest.mark.anyio
async def test_opmanager_sync_with_mock_server_and_resolution() -> None:
    tid = uuid4()
    conn = _InMemoryConnectorConn()

    with MockOpManagerServer() as srv:
        cfg = OpManagerConfig(
            base_url=srv.base_url,
            api_key="me-mock-apikey",
            allow_private=True,
            page_size=2,
        )
        async with OpManagerClient(cfg) as client:
            result = await sync_manageengine(conn, tid, client)

    assert conn.committed is True
    assert result.devices_fetched >= 2
    assert result.interfaces_fetched >= 1
    assert result.relationships_upserted >= 1
    assert result.alerts_mapped >= 1
    assert (
        conn.cursor_impl.watermarks[(str(tid), "manageengine", "manageengine-default")][
            "records_synced"
        ]
        == result.devices_fetched
    )


@pytest.mark.anyio
async def test_sdp_client_ssrf_pagination_auth_modes_and_redaction(
    caplog: pytest.LogCaptureFixture,
) -> None:
    blocked_cfg = ServiceDeskPlusConfig(
        base_url="http://127.0.0.1:8080",
        auth_token="sdp-super-secret-token",
        allow_private=False,
    )
    with pytest.raises(ServiceDeskPlusSSRFError):
        async with ServiceDeskPlusClient(blocked_cfg):
            pass
    assert "sdp-super-secret-token" not in repr(blocked_cfg)

    seen_headers: list[tuple[str | None, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(
            (request.headers.get("authtoken"), request.headers.get("authorization"))
        )
        return httpx.Response(
            200,
            json={
                "response_status": [{"status_code": 2000, "status": "success"}],
                "list_info": {"has_more_rows": False, "total_count": 1},
                "assets": [{"id": "101", "name": "web-01.prod.internal"}],
            },
        )

    cloud_cfg = ServiceDeskPlusConfig(
        base_url="http://127.0.0.1:9999",
        auth_token="sdp-super-secret-token",
        auth_mode="cloud_oauth",
        allow_private=True,
    )
    with caplog.at_level(logging.DEBUG, logger="zenvora.connectors.manageengine_sdp"):
        async with ServiceDeskPlusClient(
            cloud_cfg, transport=httpx.MockTransport(handler)
        ) as client:
            assets = await client.fetch_assets()

    assert len(assets) == 1
    assert seen_headers == [(None, "Zoho-oautoken sdp-super-secret-token")]
    assert "sdp-super-secret-token" not in caplog.text


def test_sdp_mappers() -> None:
    tid = uuid4()
    asset = map_sdp_asset_to_entity(
        tid,
        {
            "id": "101",
            "name": "web-01.prod.internal",
            "product_type": {"name": "Server"},
            "ip_address": "10.20.1.10",
            "serial_number": "SN-01",
        },
    )
    assert asset.source_system == "manageengine_sdp"
    assert asset.external_id == "manageengine_sdp:asset:101"
    assert asset.entity_type == "host"
    assert asset.attributes["net.host.ip"] == "10.20.1.10"

    ci = map_sdp_ci_to_entity(
        tid,
        {
            "id": "201",
            "name": "payments-api.prod.internal",
            "ci_type": {"name": "Service"},
            "ci_attributes": {"fqdn": "payments-api.prod.internal", "ip_address": "10.20.2.15"},
        },
    )
    assert ci.external_id == "manageengine_sdp:ci:201"
    assert ci.entity_type == "service"

    alert = map_sdp_request_to_alert(
        tid,
        {
            "id": "3001",
            "subject": "High CPU on web-01",
            "priority": {"name": "Urgent"},
            "status": {"name": "Open"},
            "created_time": {"value": "1764936000000"},
            "assets": [{"id": "101"}],
        },
    )
    assert alert.source_system == "manageengine_sdp"
    assert alert.severity == "critical"
    assert alert.status == "firing"
    assert alert.entity_external_id == "manageengine_sdp:asset:101"


@pytest.mark.anyio
async def test_sdp_sync_with_mock_server_and_pagination() -> None:
    tid = uuid4()
    conn = _InMemoryConnectorConn()

    with MockServiceDeskPlusServer() as srv:
        cfg = ServiceDeskPlusConfig(
            base_url=srv.base_url,
            auth_token="sdp-mock-token",
            allow_private=True,
            page_size=1,
        )
        assert "sdp-mock-token" not in repr(cfg)
        async with ServiceDeskPlusClient(cfg) as client:
            result = await sync_sdp_once(conn, tid, client)

    assert conn.committed is True
    assert result.assets_fetched == 2
    assert result.cis_fetched == 1
    assert result.alerts_mapped == 1
    assert (
        conn.cursor_impl.watermarks[
            (str(tid), "manageengine_sdp", "manageengine_sdp-default")
        ]["records_synced"]
        == 3
    )


@pytest.mark.anyio
async def test_opmanager_v3_devicelist_and_totalcount_pagination() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        qs = parse_qs(urlparse(str(request.url)).query)
        page = int(qs.get("page", ["1"])[0])
        if page == 1:
            return httpx.Response(
                200,
                json={
                    "deviceList": [{"name": "srv-1", "ipAddress": "10.0.0.1"}],
                    "totalCount": 2,
                },
            )
        return httpx.Response(
            200,
            json={
                "deviceList": [{"name": "srv-2", "ipAddress": "10.0.0.2"}],
                "totalCount": 2,
            },
        )

    cfg = OpManagerConfig(
        base_url="http://127.0.0.1:9999",
        api_key="op-v3-secret",
        allow_private=True,
        page_size=1,
    )
    async with OpManagerClient(cfg, transport=httpx.MockTransport(handler)) as client:
        devices = await client.fetch_devices()

    assert [d["name"] for d in devices] == ["srv-1", "srv-2"]
