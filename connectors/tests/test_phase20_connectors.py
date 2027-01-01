"""Offline unit tests for Phase 20 connectors: ServiceNow changes & Jira Cloud/DC."""

from __future__ import annotations

import base64
import builtins
import json
import socket
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from connectors.jira import JiraClient, JiraClientError, JiraConfig
from connectors.servicenow.client import (
    DEFAULT_CHANGE_FIELDS,
    ServiceNowClient,
    ServiceNowConfig,
)
from connectors.servicenow.mapper import map_change_request_to_change_event
from connectors.servicenow.sync import sync_servicenow_changes


class _FakeCursor:
    """Minimal synchronous cursor recording SQL statements and returning queued rows."""

    def __init__(self, conn: _FakeConn) -> None:
        self._conn = conn
        self._last_rows: list[tuple[Any, ...]] = []

    def __enter__(self) -> _FakeCursor:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def execute(self, query: str, params: tuple[Any, ...] | None = None) -> None:
        self._conn.queries.append((query, params))
        if "SELECT last_watermark FROM connector_watermarks" in query:
            if params and params[1] in self._conn.watermarks:
                self._last_rows = [(self._conn.watermarks[params[1]],)]
            else:
                self._last_rows = []
            return

        if "INSERT INTO change_events" in query and params is not None:
            meta = json.loads(params[8])
            sys_id = meta["sys_id"]
            inserted = sys_id not in self._conn.change_events
            self._conn.change_events[sys_id] = {
                "event_type": params[1],
                "title": params[2],
                "version": params[3],
                "source": params[4],
                "actor": params[5],
                "environment": params[6],
                "occurred_at": params[7],
                "metadata": meta,
            }
            self._last_rows = [(inserted,)]
            return

        if "INSERT INTO connector_watermarks" in query and params is not None:
            self._conn.watermarks[params[1]] = params[3]
            self._last_rows = []
            return

        self._last_rows = []

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._last_rows[0] if self._last_rows else None


class _FakeConn:
    def __init__(self, initial_watermarks: dict[str, str] | None = None) -> None:
        self.watermarks: dict[str, str] = dict(initial_watermarks or {})
        self.change_events: dict[str, dict[str, Any]] = {}
        self.queries: list[tuple[str, tuple[Any, ...] | None]] = []
        self.committed = 0

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def commit(self) -> None:
        self.committed += 1


def _fake_public_getaddrinfo(
    host: str,
    port: int,
    *args: Any,
    **kwargs: Any,
) -> list[tuple[Any, ...]]:
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]


# ---------------------------------------------------------------------------
# ServiceNow change_request tests
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_servicenow_fetch_changes_uses_table_and_default_fields() -> None:
    seen_paths: list[str] = []
    seen_queries: list[dict[str, list[str]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        parsed = urlparse(str(request.url))
        seen_paths.append(parsed.path)
        seen_queries.append(parse_qs(parsed.query))
        return httpx.Response(
            200,
            json={
                "result": [
                    {
                        "sys_id": "chg-1",
                        "number": "CHG0001001",
                        "short_description": "Deploy API v2",
                        "type": "Normal",
                        "category": "Deployment",
                        "state": "Closed",
                        "start_date": "2026-12-10 08:00:00",
                        "sys_updated_on": "2026-12-10 09:00:00",
                    }
                ]
            },
        )

    cfg = ServiceNowConfig(
        instance_url="http://127.0.0.1:9999",
        allow_private=True,
    )
    async with ServiceNowClient(cfg, transport=httpx.MockTransport(handler)) as client:
        rows = await client.fetch_changes(watermark="2026-12-10 00:00:00")

    assert len(rows) == 1
    assert seen_paths == ["/api/now/table/change_request"]
    assert seen_queries[0]["sysparm_fields"] == [",".join(DEFAULT_CHANGE_FIELDS)]
    assert seen_queries[0]["sysparm_query"] == [
        "sys_updated_on>=2026-12-10 00:00:00^ORDERBYsys_updated_on^ORDERBYsys_id"
    ]


@pytest.mark.parametrize(
    ("change_type", "category", "expected"),
    [
        ("Normal", "Deployment", "deploy"),
        ("Release", "", "deploy"),
        ("Normal", "Configuration", "config"),
        ("Standard", "Database Schema", "schema"),
        ("Emergency", "Rollback", "rollback"),
        ("Maintenance", "", "maintenance"),
        ("Normal", "Patching", "maintenance"),
        ("Unknown", "General", "other"),
        (None, None, "other"),
    ],
)
def test_map_change_request_event_type_mapping(
    change_type: str | None,
    category: str | None,
    expected: str,
) -> None:
    row: dict[str, Any] = {
        "sys_id": "chg-123",
        "number": "CHG000123",
        "short_description": "Test change",
        "type": change_type,
        "category": category,
        "state": "Implement",
        "cmdb_ci": {"value": "ci-99", "display_value": "web-01"},
        "start_date": "2026-12-15 12:30:00",
        "sys_updated_on": "2026-12-15 13:00:00",
    }
    mapped = map_change_request_to_change_event(row)
    assert mapped is not None
    assert mapped["event_type"] == expected
    assert mapped["source"] == "servicenow"
    assert mapped["occurred_at"] == datetime(2026, 12, 15, 12, 30, 0, tzinfo=UTC)
    assert mapped["metadata"]["sys_id"] == "chg-123"
    assert mapped["metadata"]["number"] == "CHG000123"
    assert mapped["metadata"]["state"] == "Implement"
    assert mapped["metadata"]["cmdb_ci"] == "ci-99"


@pytest.mark.parametrize(
    "bad_row",
    [
        {"sys_id": "chg-no-ts", "short_description": "Missing timestamps"},
        {"sys_id": "chg-bad-ts", "start_date": "not-a-date", "sys_updated_on": "still-bad"},
        {"sys_id": "", "start_date": "2026-12-15 12:00:00"},
        {"start_date": "2026-12-15 12:00:00"},
    ],
)
def test_map_change_request_skips_missing_or_invalid_timestamp_or_sys_id(
    bad_row: dict[str, Any],
) -> None:
    assert map_change_request_to_change_event(bad_row) is None


def test_map_change_request_falls_back_to_sys_updated_on() -> None:
    mapped = map_change_request_to_change_event(
        {
            "sys_id": "chg-fb",
            "number": "CHG000999",
            "short_description": "Fallback timestamp",
            "start_date": "",
            "sys_updated_on": "2026-12-16T05:15:00Z",
        }
    )
    assert mapped is not None
    assert mapped["occurred_at"] == datetime(2026, 12, 16, 5, 15, 0, tzinfo=UTC)


@pytest.mark.anyio
async def test_sync_servicenow_changes_watermark_isolation_and_dedup() -> None:
    tenant_id = uuid4()
    conn = _FakeConn(
        initial_watermarks={
            "servicenow": "2026-12-01 00:00:00",
            "servicenow_changes": "2026-12-10 00:00:00",
        }
    )
    rows = [
        {
            "sys_id": "chg-1",
            "number": "CHG001",
            "short_description": "Config tweak",
            "type": "Config",
            "state": "Closed",
            "start_date": "2026-12-10 01:00:00",
            "sys_updated_on": "2026-12-10 02:00:00",
        },
        {
            "sys_id": "chg-skip",
            "short_description": "No timestamp",
        },
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"result": rows})

    cfg = ServiceNowConfig(instance_url="http://127.0.0.1:9999", allow_private=True, page_limit=10)
    async with ServiceNowClient(cfg, transport=httpx.MockTransport(handler)) as client:
        first = await sync_servicenow_changes(conn, tenant_id, client)
        second = await sync_servicenow_changes(conn, tenant_id, client)

    assert first.fetched == 2
    assert first.inserted == 1
    assert first.updated == 0
    assert first.skipped == 1
    assert first.truncated is False
    assert first.new_watermark == "2026-12-10 02:00:00"

    assert second.inserted == 0
    assert second.updated == 1
    assert second.skipped == 1

    # CMDB watermark untouched; change watermark isolated under 'servicenow_changes'
    assert conn.watermarks["servicenow"] == "2026-12-01 00:00:00"
    assert conn.watermarks["servicenow_changes"] == "2026-12-10 02:00:00"
    assert conn.committed == 2
    assert any("set_config('app.tenant_id'" in q for q, _ in conn.queries)
    assert any(
        "ON CONFLICT (tenant_id, source, (metadata->>'sys_id'))" in q
        and "WHERE source = 'servicenow' AND metadata ? 'sys_id'" in q
        for q, _ in conn.queries
    )


@pytest.mark.anyio
async def test_sync_servicenow_changes_does_not_advance_watermark_when_truncated() -> None:
    tenant_id = uuid4()
    conn = _FakeConn(initial_watermarks={"servicenow_changes": "2026-12-05 00:00:00"})

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "result": [
                    {
                        "sys_id": "chg-1",
                        "number": "CHG1",
                        "start_date": "2026-12-06 01:00:00",
                        "sys_updated_on": "2026-12-06 01:00:00",
                    },
                    {
                        "sys_id": "chg-2",
                        "number": "CHG2",
                        "start_date": "2026-12-06 02:00:00",
                        "sys_updated_on": "2026-12-06 02:00:00",
                    },
                ]
            },
        )

    cfg = ServiceNowConfig(instance_url="http://127.0.0.1:9999", allow_private=True)
    async with ServiceNowClient(cfg, transport=httpx.MockTransport(handler)) as client:
        result = await sync_servicenow_changes(
            conn,
            tenant_id,
            client,
            limit=2,
            max_pages=1,
        )

    assert result.truncated is True
    assert result.inserted == 2
    assert result.new_watermark == "2026-12-05 00:00:00"
    assert conn.watermarks["servicenow_changes"] == "2026-12-05 00:00:00"


# ---------------------------------------------------------------------------
# Jira Cloud / Data Center client tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "blocked_url",
    [
        "http://127.0.0.1:8080",
        "http://169.254.169.254/latest/meta-data",
        "http://[fe80::1]/",
        "http://0.0.0.0:8080",
        "https://user:secret-pass@jira.example.com",
    ],
)
def test_jira_ssrf_blocks_disallowed_targets_and_userinfo(blocked_url: str) -> None:
    cfg = JiraConfig(
        base_url=blocked_url,
        project_key="OPS",
        email="ops@example.com",
        api_token="super-secret-token-value",
        allow_private=False,
    )
    with pytest.raises(JiraClientError) as exc_info:
        JiraClient(cfg)
    assert "super-secret-token-value" not in str(exc_info.value)
    assert "secret-pass" not in str(exc_info.value)


def test_jira_ssrf_fails_closed_if_app_ssrf_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_import = builtins.__import__

    def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "app.ssrf":
            raise ImportError("simulated missing app.ssrf")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    cfg = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        email="ops@example.com",
        api_token="tok-123",
    )
    with pytest.raises(JiraClientError, match="Fail-closed SSRF guard unavailable"):
        JiraClient(cfg)


@pytest.mark.anyio
async def test_jira_cloud_create_issue_and_get_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)
    seen: list[tuple[str, str, str | None, dict[str, Any] | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode()) if request.content else None
        seen.append(
            (
                request.method,
                request.url.path,
                request.headers.get("Authorization"),
                body,
            )
        )
        if request.method == "POST":
            return httpx.Response(201, json={"id": "10042", "key": "OPS-42"})
        return httpx.Response(
            200,
            json={
                "key": "OPS-42",
                "fields": {
                    "status": {
                        "name": "In Progress",
                        "statusCategory": {"name": "In Progress"},
                    }
                },
            },
        )

    cfg = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        deployment_mode="cloud",
        email="bot@example.com",
        api_token="cloud-secret-token",
    )
    assert "cloud-secret-token" not in repr(cfg)

    async with JiraClient(cfg, transport=httpx.MockTransport(handler)) as client:
        created = await client.create_issue(
            "CPU spike on web-01",
            "Sustained >95% CPU for 10m",
            labels=["severity-high"],
            external_ref="inc-99",
        )
        status = await client.get_issue_status("OPS-42")

    assert created == {
        "key": "OPS-42",
        "id": "10042",
        "url": "https://jira.example.com/browse/OPS-42",
    }
    assert status == {
        "key": "OPS-42",
        "status": "In Progress",
        "status_category": "In Progress",
    }
    expected_basic = base64.b64encode(b"bot@example.com:cloud-secret-token").decode()
    assert seen[0][0] == "POST"
    assert seen[0][1] == "/rest/api/3/issue"
    assert seen[0][2] == f"Basic {expected_basic}"
    assert seen[0][3] is not None
    assert seen[0][3]["fields"]["description"]["type"] == "doc"
    assert "zenvora:inc-99" in seen[0][3]["fields"]["labels"]
    assert seen[1][0] == "GET"
    assert seen[1][1] == "/rest/api/3/issue/OPS-42"


@pytest.mark.anyio
async def test_jira_datacenter_paths_and_bearer_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)
    seen: list[tuple[str, str, str | None, dict[str, Any] | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode()) if request.content else None
        seen.append(
            (
                request.method,
                request.url.path,
                request.headers.get("Authorization"),
                body,
            )
        )
        if request.method == "POST":
            return httpx.Response(201, json={"id": "55", "key": "PLAT-7"})
        return httpx.Response(
            200,
            json={"key": "PLAT-7", "fields": {"status": {"name": "Open"}}},
        )

    cfg = JiraConfig(
        base_url="https://jira-dc.example.com",
        project_key="PLAT",
        deployment_mode="datacenter",
        bearer_token="dc-pat-secret",
    )
    assert "dc-pat-secret" not in repr(cfg)

    async with JiraClient(cfg, transport=httpx.MockTransport(handler)) as client:
        created = await client.create_issue("Disk full", "/var at 98%")
        status = await client.get_issue_status("PLAT-7")

    assert created["key"] == "PLAT-7"
    assert status["status"] == "Open"
    assert seen[0][1] == "/rest/api/2/issue"
    assert seen[0][2] == "Bearer dc-pat-secret"
    assert seen[0][3] is not None
    assert seen[0][3]["fields"]["description"] == "/var at 98%"
    assert seen[1][1] == "/rest/api/2/issue/PLAT-7"


@pytest.mark.anyio
@pytest.mark.parametrize("bad_key", ["ops-1", "OPS", "../etc/passwd", "OPS-1?x=2", ""])
async def test_jira_invalid_issue_key_rejected(
    monkeypatch: pytest.MonkeyPatch,
    bad_key: str,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)
    cfg = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        email="bot@example.com",
        api_token="tok",
    )
    async with JiraClient(cfg, transport=httpx.MockTransport(lambda r: httpx.Response(200))) as c:
        with pytest.raises(ValueError, match="Invalid Jira issue key"):
            await c.get_issue_status(bad_key)


@pytest.mark.anyio
@pytest.mark.parametrize("status_code", [502, 504])
async def test_jira_create_issue_does_not_retry_502_or_504(
    monkeypatch: pytest.MonkeyPatch,
    status_code: int,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(status_code, json={"error": "bad gateway"})

    cfg = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        email="bot@example.com",
        api_token="no-leak-token",
        max_retries=3,
    )
    async with JiraClient(cfg, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(JiraClientError) as exc_info:
            await client.create_issue("Summary", "Desc")

    assert attempts == 1
    assert exc_info.value.status_code == status_code
    assert "no-leak-token" not in str(exc_info.value)


@pytest.mark.anyio
async def test_jira_create_issue_does_not_retry_read_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        raise httpx.ReadTimeout("timed out reading Authorization: Bearer secret-xyz")

    cfg = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        deployment_mode="datacenter",
        bearer_token="secret-xyz",
        max_retries=3,
    )
    async with JiraClient(cfg, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(JiraClientError) as exc_info:
            await client.create_issue("Summary", "Desc")

    assert attempts == 1
    assert "secret-xyz" not in str(exc_info.value)


@pytest.mark.anyio
async def test_jira_429_retry_after_capped_by_total_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)

    # Case 1: Retry-After exceeds total_deadline_seconds -> fail fast without sleeping 120s
    attempts_over = 0
    sleeps_over: list[float] = []
    now = 100.0

    def fake_monotonic() -> float:
        return now

    async def fake_sleep_over(delay: float) -> None:
        nonlocal now
        sleeps_over.append(delay)
        now += delay

    def handler_over(request: httpx.Request) -> httpx.Response:
        nonlocal attempts_over
        attempts_over += 1
        return httpx.Response(429, headers={"Retry-After": "120"})

    cfg_over = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        email="bot@example.com",
        api_token="tok-cap",
        max_retries=2,
        total_deadline_seconds=5.0,
    )
    async with JiraClient(
        cfg_over,
        transport=httpx.MockTransport(handler_over),
        sleep_fn=fake_sleep_over,
        monotonic_fn=fake_monotonic,
    ) as client:
        with pytest.raises(JiraClientError, match="deadline"):
            await client.create_issue("Retry me", "desc")

    assert attempts_over == 1
    assert sleeps_over == []

    # Case 2: Retry-After fits within total_deadline_seconds -> sleep and retry succeeds
    attempts_ok = 0
    sleeps_ok: list[float] = []
    now = 200.0

    async def fake_sleep_ok(delay: float) -> None:
        nonlocal now
        sleeps_ok.append(delay)
        now += delay

    def handler_ok(request: httpx.Request) -> httpx.Response:
        nonlocal attempts_ok
        attempts_ok += 1
        if attempts_ok == 1:
            return httpx.Response(429, headers={"Retry-After": "3"})
        return httpx.Response(201, json={"id": "9", "key": "OPS-9"})

    async with JiraClient(
        cfg_over,
        transport=httpx.MockTransport(handler_ok),
        sleep_fn=fake_sleep_ok,
        monotonic_fn=fake_monotonic,
    ) as client:
        created = await client.create_issue("Retry me", "desc")

    assert attempts_ok == 2
    assert sleeps_ok == [3.0]
    assert created["key"] == "OPS-9"


@pytest.mark.anyio
async def test_jira_error_scrubs_secrets_and_auth_headers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.ssrf.socket.getaddrinfo", _fake_public_getaddrinfo)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="Unauthorized")

    cfg = JiraConfig(
        base_url="https://jira.example.com",
        project_key="OPS",
        deployment_mode="datacenter",
        bearer_token="top-secret-pat-999",
    )
    async with JiraClient(cfg, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(JiraClientError) as exc_info:
            await client.get_issue_status("OPS-1")

    assert exc_info.value.status_code == 401
    assert "top-secret-pat-999" not in str(exc_info.value)
    err = JiraClientError(
        "failed Authorization: Bearer top-secret-pat-999 at https://u:p@jira.example.com",
        secrets=("top-secret-pat-999",),
    )
    assert "top-secret-pat-999" not in str(err)
    assert "u:p@" not in str(err)
