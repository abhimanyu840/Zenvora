"""Tests for ServiceNow Table API client, mock server, and Postgres RLS sync."""

from __future__ import annotations

import json
import logging
from typing import Any
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from connectors.servicenow.client import (
    ServiceNowClient,
    ServiceNowClientError,
    ServiceNowConfig,
    ServiceNowSSRFError,
)
from connectors.servicenow.mock_server import MockServiceNowServer
from connectors.servicenow.sync import ingest_servicenow_webhook, sync_servicenow_cmdb


@pytest.mark.anyio
async def test_client_pagination_and_watermark() -> None:
    seen_queries: list[dict[str, list[str]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        parsed = urlparse(str(request.url))
        qs = parse_qs(parsed.query)
        seen_queries.append(qs)
        offset = int(qs.get("sysparm_offset", ["0"])[0])
        if offset == 0:
            rows = [
                {"sys_id": "ci-1", "name": "web-01", "sys_updated_on": "2026-12-05 10:00:00"},
                {"sys_id": "ci-2", "name": "web-02", "sys_updated_on": "2026-12-05 10:05:00"},
            ]
        else:
            rows = [
                {"sys_id": "ci-3", "name": "db-01", "sys_updated_on": "2026-12-05 10:10:00"},
            ]
        return httpx.Response(200, json={"result": rows})

    transport = httpx.MockTransport(handler)
    cfg = ServiceNowConfig(
        instance_url="http://127.0.0.1:9999",
        bearer_token="secret-token",
        allow_private=True,
        page_limit=2,
    )
    async with ServiceNowClient(cfg, transport=transport) as client:
        cis = await client.fetch_cis(watermark="2026-12-05 09:00:00")

    assert [row["sys_id"] for row in cis] == ["ci-1", "ci-2", "ci-3"]
    assert len(seen_queries) == 2
    assert seen_queries[0]["sysparm_limit"] == ["2"]
    assert seen_queries[0]["sysparm_offset"] == ["0"]
    assert seen_queries[0]["sysparm_query"] == [
        "sys_updated_on>=2026-12-05 09:00:00^ORDERBYsys_updated_on^ORDERBYsys_id"
    ]
    assert seen_queries[0]["sysparm_exclude_reference_link"] == ["true"]
    assert seen_queries[1]["sysparm_offset"] == ["2"]


@pytest.mark.anyio
async def test_client_429_retry_after() -> None:
    attempts = 0
    sleep_calls: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleep_calls.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "2"}, json={"error": "rate limit"})
        return httpx.Response(
            200,
            json={
                "result": [
                    {
                        "sys_id": "ci-1",
                        "name": "web-01",
                        "sys_updated_on": "2026-12-05 10:00:00",
                    }
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    cfg = ServiceNowConfig(
        instance_url="http://127.0.0.1:9999",
        allow_private=True,
        max_retries=3,
        max_retry_sleep_seconds=5.0,
    )
    async with ServiceNowClient(cfg, transport=transport, sleep_fn=fake_sleep) as client:
        cis = await client.fetch_cis()

    assert attempts == 2
    assert len(cis) == 1
    assert len(sleep_calls) == 1
    assert 2.0 <= sleep_calls[0] <= 5.0


@pytest.mark.anyio
async def test_client_ssrf_and_no_secret_logging(caplog: pytest.LogCaptureFixture) -> None:
    cfg_blocked = ServiceNowConfig(
        instance_url="http://127.0.0.1:8080",
        bearer_token="super-secret-bearer-value",
        allow_private=False,
    )
    with pytest.raises(ServiceNowSSRFError):
        async with ServiceNowClient(cfg_blocked) as client:
            await client.fetch_cis()

    with caplog.at_level(logging.DEBUG, logger="zenvora.connectors.servicenow"):
        cfg_ok = ServiceNowConfig(
            instance_url="http://127.0.0.1:8080",
            bearer_token="super-secret-bearer-value",
            password="super-secret-password",
            allow_private=True,
        )
        transport = httpx.MockTransport(lambda req: httpx.Response(200, json={"result": []}))
        async with ServiceNowClient(cfg_ok, transport=transport) as client:
            await client.fetch_cis()

    assert "super-secret-bearer-value" not in caplog.text
    assert "super-secret-password" not in caplog.text
    assert "super-secret-bearer-value" not in repr(cfg_ok)
    assert "super-secret-password" not in repr(cfg_ok)


@pytest.mark.anyio
async def test_mock_servicenow_server_end_to_end() -> None:
    with MockServiceNowServer() as server:
        cfg = ServiceNowConfig(
            instance_url=server.base_url,
            bearer_token="mock-token",
            allow_private=True,
            page_limit=2,
        )
        async with ServiceNowClient(cfg) as client:
            all_cis = await client.fetch_cis()
            all_rels = await client.fetch_relationships()
            inc_cis = await client.fetch_cis(watermark="2026-12-05 11:00:00")

    assert len(all_cis) >= 3
    assert len(all_rels) >= 2
    assert len(inc_cis) >= 1
    assert all(row["sys_updated_on"] >= "2026-12-05 11:00:00" for row in inc_cis)


class _FakeCursor:
    def __init__(self, db: _FakePostgresConn) -> None:
        self.db = db
        self._rows: list[tuple[Any, ...]] = []

    def __enter__(self) -> _FakeCursor:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def execute(self, query: str, params: tuple[Any, ...] | list[Any] = ()) -> None:
        sql = " ".join(query.split())
        self.db.executed.append((sql, tuple(params)))
        self._rows = []

        if "set_config('app.tenant_id'" in sql:
            self.db.tenant_id_guc = str(params[0])
            self._rows = [(self.db.tenant_id_guc,)]
            return

        if sql.startswith("SELECT last_watermark FROM connector_watermarks"):
            key = (str(params[0]), str(params[1]), str(params[2]))
            wm = self.db.watermarks.get(key)
            self._rows = [(wm,)] if wm is not None else []
            return

        if sql.startswith("SELECT id, external_id, name, attributes FROM entities"):
            tenant_id = str(params[0])
            self._rows = [
                (e["id"], e["external_id"], e["name"], dict(e["attributes"]))
                for e in self.db.entities.values()
                if e["tenant_id"] == tenant_id and e["entity_type"] == "host"
            ]
            return

        if sql.startswith("SELECT id FROM entities WHERE tenant_id = %s AND"):
            tenant_id, sys_id, ext_id = str(params[0]), str(params[1]), str(params[2])
            for e in self.db.entities.values():
                if e["tenant_id"] == tenant_id and (
                    e["attributes"].get("cmdb_sys_id") == sys_id or e["external_id"] == ext_id
                ):
                    self._rows = [(e["id"],)]
                    return
            return

        if sql.startswith("UPDATE entities SET attributes = attributes ||"):
            patch = json.loads(params[0]) if isinstance(params[0], str) else dict(params[0])
            entity_id = str(params[1])
            ent = self.db.entities[entity_id]
            ent["attributes"] = {**ent["attributes"], **patch}
            return

        if sql.startswith("INSERT INTO entities"):
            tenant_id, ext_id, name, raw_attrs, _last_seen = (
                str(params[0]),
                str(params[1]),
                str(params[2]),
                params[3],
                params[4],
            )
            attrs = json.loads(raw_attrs) if isinstance(raw_attrs, str) else dict(raw_attrs)
            for ent in self.db.entities.values():
                if (
                    ent["tenant_id"] == tenant_id
                    and ent["entity_type"] == "cmdb_ci"
                    and ent["external_id"] == ext_id
                ):
                    ent["name"] = name
                    ent["attributes"] = {**ent["attributes"], **attrs}
                    self._rows = [(ent["id"],)]
                    return
            new_id = str(uuid4())
            self.db.entities[new_id] = {
                "id": new_id,
                "tenant_id": tenant_id,
                "entity_type": "cmdb_ci",
                "external_id": ext_id,
                "name": name,
                "attributes": attrs,
            }
            self._rows = [(new_id,)]
            return

        if sql.startswith("INSERT INTO entity_relationships"):
            tenant_id, src_id, dst_id, rel_type, conf = (
                str(params[0]),
                str(params[1]),
                str(params[2]),
                str(params[3]),
                float(params[4]),
            )
            self.db.relationships[(tenant_id, src_id, dst_id, rel_type)] = {
                "confidence": conf,
                "source": "servicenow",
            }
            return

        if sql.startswith("INSERT INTO connector_watermarks"):
            key = (str(params[0]), str(params[1]), str(params[2]))
            self.db.watermarks[key] = str(params[3])
            return

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[tuple[Any, ...]]:
        return list(self._rows)


class _FakePostgresConn:
    def __init__(self) -> None:
        self.tenant_id_guc: str | None = None
        self.entities: dict[str, dict[str, Any]] = {}
        self.relationships: dict[tuple[str, str, str, str], dict[str, Any]] = {}
        self.watermarks: dict[tuple[str, str, str], str] = {}
        self.executed: list[tuple[str, tuple[Any, ...]]] = []
        self.committed = False

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def commit(self) -> None:
        self.committed = True


@pytest.mark.anyio
async def test_sync_servicenow_cmdb_merges_hosts_and_persists_unmatched_and_watermark() -> None:
    tenant_id = uuid4()
    conn = _FakePostgresConn()

    # Seed 2 agent-discovered hosts: one matched by FQDN, one matched by IP
    web_host_id = str(uuid4())
    api_host_id = str(uuid4())
    conn.entities[web_host_id] = {
        "id": web_host_id,
        "tenant_id": str(tenant_id),
        "entity_type": "host",
        "external_id": "agent-web-01",
        "name": "web-01.prod.internal",
        "attributes": {"host.name": "web-01.prod.internal", "net.host.ip": "10.20.1.10"},
    }
    conn.entities[api_host_id] = {
        "id": api_host_id,
        "tenant_id": str(tenant_id),
        "entity_type": "host",
        "external_id": "agent-api-01",
        "name": "api-node",
        "attributes": {"net.host.ip": "10.20.1.11"},
    }

    with MockServiceNowServer() as server:
        cfg = ServiceNowConfig(instance_url=server.base_url, allow_private=True)
        async with ServiceNowClient(cfg) as client:
            result = await sync_servicenow_cmdb(conn, tenant_id, client)

    assert conn.tenant_id_guc == str(tenant_id)
    assert conn.committed is True
    assert result.cis_fetched == 3
    assert result.hosts_matched == 2
    assert result.cis_created_or_updated == 1
    assert result.relationships_upserted == 2
    assert result.new_watermark == "2026-12-05 11:15:00"

    # Existing hosts enriched without creating duplicate nodes
    assert len(conn.entities) == 3
    assert conn.entities[web_host_id]["external_id"] == "agent-web-01"
    assert conn.entities[web_host_id]["attributes"]["cmdb_sys_id"] == "sn-ci-web-01"
    assert conn.entities[web_host_id]["attributes"]["source_cmdb"] is True
    assert conn.entities[api_host_id]["attributes"]["cmdb_sys_id"] == "sn-ci-api-01"

    # Unmatched db-01 created as cmdb_ci
    db_entities = [e for e in conn.entities.values() if e["entity_type"] == "cmdb_ci"]
    assert len(db_entities) == 1
    assert db_entities[0]["external_id"] == "servicenow:sn-ci-db-01"

    # Relationships resolved to UUIDs and watermark saved
    assert len(conn.relationships) == 2
    assert conn.watermarks[(str(tenant_id), "servicenow", "servicenow-default")] == (
        "2026-12-05 11:15:00"
    )


def test_ingest_servicenow_webhook_under_rls() -> None:
    tenant_id = uuid4()
    conn = _FakePostgresConn()
    host_id = str(uuid4())
    conn.entities[host_id] = {
        "id": host_id,
        "tenant_id": str(tenant_id),
        "entity_type": "host",
        "external_id": "agent-web-02",
        "name": "web-02",
        "attributes": {"host.name": "web-02.prod.local"},
    }

    summary = ingest_servicenow_webhook(
        conn,
        tenant_id,
        {
            "records": [
                {
                    "sys_id": "sn-wh-1",
                    "name": "web-02",
                    "host_name": "web-02",
                    "sys_class_name": "cmdb_ci_linux_server",
                },
                {
                    "sys_id": "sn-wh-2",
                    "name": "cache-01",
                    "ip_address": "10.20.5.5",
                    "sys_class_name": "cmdb_ci_redis",
                },
            ],
            "relationships": [
                {
                    "sys_id": "rel-wh-1",
                    "parent": {"value": "sn-wh-1"},
                    "child": {"value": "sn-wh-2"},
                    "type": {"display_value": "Connects to::Connected by"},
                }
            ],
        },
    )

    assert conn.tenant_id_guc == str(tenant_id)
    assert conn.committed is True
    assert summary.hosts_matched == 1
    assert summary.cis_created_or_updated == 1
    assert summary.relationships_upserted == 1
    assert conn.entities[host_id]["attributes"]["cmdb_sys_id"] == "sn-wh-1"


@pytest.mark.anyio
async def test_client_pdi_hibernation_html_200_and_503() -> None:
    attempts = 0
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    def handler_503_then_ok(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(
                503,
                headers={"Content-Type": "text/html"},
                text="<html><body>Instance hibernating</body></html>",
            )
        return httpx.Response(200, json={"result": [{"sys_id": "ci-1", "name": "web-01"}]})

    cfg = ServiceNowConfig(
        instance_url="http://127.0.0.1:9999",
        allow_private=True,
        max_retries=2,
    )
    async with ServiceNowClient(
        cfg, transport=httpx.MockTransport(handler_503_then_ok), sleep_fn=fake_sleep
    ) as client:
        cis = await client.fetch_cis()

    assert attempts == 2
    assert len(sleeps) == 1
    assert len(cis) == 1

    def handler_200_html(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"Content-Type": "text/html"},
            text="<html><body>Waking up instance...</body></html>",
        )

    async with ServiceNowClient(
        cfg, transport=httpx.MockTransport(handler_200_html), sleep_fn=fake_sleep
    ) as client:
        with pytest.raises(ServiceNowClientError) as exc_info:
            await client.fetch_cis()

    assert exc_info.value.error_class == "transient"
    assert exc_info.value.status_code == 200


@pytest.mark.anyio
async def test_client_oauth2_token_fetch_and_401_refresh() -> None:
    token_calls = 0
    api_calls = 0
    seen_auth_headers: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal token_calls, api_calls
        if request.url.path.endswith("/oauth_token.do"):
            token_calls += 1
            return httpx.Response(200, json={"access_token": f"tok-{token_calls}"})
        api_calls += 1
        seen_auth_headers.append(request.headers.get("authorization"))
        if api_calls == 1:
            return httpx.Response(401, json={"error": "expired"})
        return httpx.Response(200, json={"result": [{"sys_id": "ci-9", "name": "app-09"}]})

    cfg = ServiceNowConfig(
        instance_url="http://127.0.0.1:9999",
        client_id="sn-client-id",
        client_secret="sn-super-secret-oauth",
        allow_private=True,
    )
    assert "sn-super-secret-oauth" not in repr(cfg)

    async with ServiceNowClient(cfg, transport=httpx.MockTransport(handler)) as client:
        cis = await client.fetch_cis()

    assert token_calls == 2
    assert seen_auth_headers == ["Bearer tok-1", "Bearer tok-2"]
    assert [row["sys_id"] for row in cis] == ["ci-9"]
