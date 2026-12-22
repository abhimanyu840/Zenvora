"""Tests for alert evaluator correlation and topology/CMDB-diff/ServiceNow API endpoints."""

from __future__ import annotations

import json
import socket
import sys
import types
from collections.abc import Awaitable, Callable
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from ai.tests.test_correlation import InMemoryCorrelationCursor
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, TokenVerifier, get_token_verifier
from app.config import Settings
from app.evaluator import evaluate_once
from app.main import create_app
from app.routers.topology import (
    BlastRadiusResponse,
    CmdbDiffEntity,
    CmdbDiffResponse,
    CorrelatedIncidentSummary,
    PostgresTopologyStore,
    TopologyEdge,
    TopologyNode,
    TopologyResponse,
    get_topology_store,
)

TENANT_A = uuid4()
TENANT_SPOOF = uuid4()
RAW_TOKEN = "hb-test-topology-token"


@pytest.mark.anyio
async def test_evaluator_collapses_100_correlated_firings_into_at_most_5_incidents(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cursor = InMemoryCorrelationCursor()
    # Build 2 connected topology clusters (each 10 hosts within 2 hops)
    host_ids: list[str] = []
    for c_idx in range(2):
        root_id = str(uuid4())
        root_host = f"eval-cluster-{c_idx}-root"
        cursor.add_entity(root_id, root_host)
        host_ids.append(root_host)
        for n_idx in range(1, 10):
            node_id = str(uuid4())
            node_host = f"eval-cluster-{c_idx}-node-{n_idx}"
            cursor.add_entity(node_id, node_host)
            cursor.add_edge(root_id, node_id)
            host_ids.append(node_host)

    rules = [
        (uuid4(), f"Rule {i}", f"metric.{i}", ">", 0.8, 300, "avg", "critical")
        for i in range(5)
    ]
    webhook_posts: list[str] = []

    class EvalCursor(InMemoryCorrelationCursor):
        def __init__(self) -> None:
            super().__init__()
            self.entities = cursor.entities
            self.relationships = cursor.relationships
            self.incidents = cursor.incidents
            self.incident_alerts = cursor.incident_alerts

        def __enter__(self) -> EvalCursor:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def execute(self, sql: str, params: Any = None) -> None:
            if "list_active_tenant_ids" in sql:
                self._rows = [(TENANT_A,)]
            elif "FROM alert_rules" in sql:
                self._rows = rules
            elif "FROM webhook_targets" in sql:
                self._rows = [("https://hooks.example.com/notify",)]
            else:
                super().execute(sql, params)

    @contextmanager
    def fake_pg_connect(_dsn: str) -> Any:
        class _Conn:
            def cursor(self) -> EvalCursor:
                return EvalCursor()

            @contextmanager
            def transaction(self) -> Any:
                yield self

        yield _Conn()

    class FakeCHResult:
        def __init__(self, rows: list[tuple[str, float]]) -> None:
            self.result_rows = rows

    class FakeCHClient:
        def query(self, sql: str, parameters: dict[str, Any]) -> FakeCHResult:
            # Return all 20 hosts exceeding threshold for each of the 5 rules = 100 firings
            return FakeCHResult([(h, 0.95) for h in host_ids])

        def close(self) -> None:
            return None

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )

    def handler(request: httpx.Request) -> httpx.Response:
        webhook_posts.append(str(request.url))
        return httpx.Response(200, json={"ok": True})

    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        triggered = await evaluate_once(
            cfg,
            pg_connect=fake_pg_connect,
            ch_connect=lambda _cfg: FakeCHClient(),
            http_client=http_client,
            allow_private_webhooks=False,
            now=datetime(2026, 12, 5, 12, 0, 0, tzinfo=UTC),
        )

    # 5 rules x 20 hosts = 100 firings across 2 clusters -> 2 incidents, 2 posts, 100 evidence
    assert len(cursor.incidents) == 2
    assert len(triggered) == 2
    assert len(webhook_posts) == 2
    assert len(cursor.incident_alerts) == 100


class _FakeTokenVerifier(TokenVerifier):
    def __init__(self, role: str = "admin") -> None:
        self._role = role

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return AuthContext(tenant_id=TENANT_A, actor_id=TENANT_A, role=self._role)


class _FakeAuditLogger:
    def __init__(self) -> None:
        self.entries: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        audit_id = str(uuid4())
        self.entries.append(
            {
                "id": audit_id,
                "tenant_id": tenant_id,
                "actor_id": actor_id,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return audit_id


class _FakeTopologyStore:
    def __init__(self) -> None:
        self.tx_tenants: list[UUID] = []
        now = datetime(2026, 12, 5, 12, 0, 0, tzinfo=UTC)
        self.node_1 = TopologyNode(
            id=str(uuid4()),
            entity_type="host",
            external_id="host-01",
            name="web-01.prod.local",
            attributes={"cmdb_sys_id": "ci-001", "host.name": "web-01.prod.local"},
            last_seen_at=now,
            active_incident_count=1,
            max_severity="critical",
        )
        self.node_2 = TopologyNode(
            id=str(uuid4()),
            entity_type="host",
            external_id="host-02",
            name="db-01.prod.local",
            attributes={"host.name": "db-01.prod.local"},
            last_seen_at=now,
        )
        self.node_3 = TopologyNode(
            id=str(uuid4()),
            entity_type="cmdb_ci",
            external_id="servicenow:ci-999",
            name="orphan-ci.prod.local",
            attributes={"cmdb_sys_id": "ci-999"},
            last_seen_at=now,
        )
        self.edge = TopologyEdge(
            id=str(uuid4()),
            source=self.node_1.id,
            target=self.node_2.id,
            relationship_type="depends_on",
            confidence=1.0,
            source_system="servicenow",
        )
        self.incident = CorrelatedIncidentSummary(
            id=str(uuid4()),
            title="High CPU on web-01",
            status="open",
            severity="critical",
            root_cause_entity_id=self.node_1.id,
            host_id="host-01",
            summary="avg(cpu) > 0.9",
            alert_count=12,
            created_at=now,
            updated_at=now,
        )

    async def get_topology(self, tenant_id: UUID, limit: int = 500) -> TopologyResponse:
        return TopologyResponse(
            tenant_id=str(tenant_id),
            nodes=[self.node_1, self.node_2, self.node_3],
            edges=[self.edge],
            incidents=[self.incident],
        )

    async def get_cmdb_diff(self, tenant_id: UUID) -> CmdbDiffResponse:
        return CmdbDiffResponse(
            tenant_id=str(tenant_id),
            matched_count=1,
            monitored_missing_from_cmdb=[
                CmdbDiffEntity(
                    id=self.node_2.id,
                    entity_type=self.node_2.entity_type,
                    external_id=self.node_2.external_id,
                    name=self.node_2.name,
                    attributes=self.node_2.attributes,
                    last_seen_at=self.node_2.last_seen_at,
                )
            ],
            cmdb_unmonitored=[
                CmdbDiffEntity(
                    id=self.node_3.id,
                    entity_type=self.node_3.entity_type,
                    external_id=self.node_3.external_id,
                    name=self.node_3.name,
                    attributes=self.node_3.attributes,
                    last_seen_at=self.node_3.last_seen_at,
                )
            ],
        )

    async def run_in_tx(self, tenant_id: UUID, fn: Callable[[Any], Any]) -> Any:
        self.tx_tenants.append(tenant_id)
        return fn(object())

    async def run_async_in_tx(
        self, tenant_id: UUID, fn: Callable[[Any], Awaitable[Any]]
    ) -> Any:
        self.tx_tenants.append(tenant_id)
        return await fn(object())

    async def get_blast_radius(
        self, tenant_id: UUID, entity_id: str
    ) -> BlastRadiusResponse:
        nodes_by_id = {n.id: n for n in (self.node_1, self.node_2, self.node_3)}
        if entity_id not in nodes_by_id:
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail="Entity not found")
        upstream = [self.edge.source] if entity_id == self.edge.target else []
        downstream = [self.edge.target] if entity_id == self.edge.source else []
        return BlastRadiusResponse(
            tenant_id=str(tenant_id),
            root_entity_id=entity_id,
            upstream_ids=upstream,
            downstream_ids=downstream,
            affected_services=[],
        )


def _make_topology_client() -> tuple[TestClient, _FakeTopologyStore]:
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
    store = _FakeTopologyStore()
    app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier()
    app.dependency_overrides[get_topology_store] = lambda: store
    return TestClient(app), store


def _auth_headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {RAW_TOKEN}",
        "X-Tenant-ID": str(TENANT_SPOOF),
    }


def test_get_topology_returns_nodes_edges_and_incidents() -> None:
    client, _ = _make_topology_client()
    resp = client.get("/api/v1/topology", headers=_auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_A)
    assert len(body["nodes"]) == 3
    assert body["nodes"][0]["active_incident_count"] == 1
    assert body["nodes"][0]["max_severity"] == "critical"
    assert len(body["edges"]) == 1
    assert body["incidents"][0]["alert_count"] == 12


def test_get_cmdb_diff_returns_matched_and_unmatched_counts() -> None:
    client, _ = _make_topology_client()
    resp = client.get("/api/v1/topology/cmdb-diff", headers=_auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_A)
    assert body["matched_count"] == 1
    assert len(body["monitored_missing_from_cmdb"]) == 1
    assert body["monitored_missing_from_cmdb"][0]["external_id"] == "host-02"
    assert len(body["cmdb_unmonitored"]) == 1
    assert body["cmdb_unmonitored"][0]["external_id"] == "servicenow:ci-999"


def test_servicenow_sync_ssrf_and_webhook_ingest(monkeypatch: pytest.MonkeyPatch) -> None:
    client, store = _make_topology_client()

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: (
            [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80))]
            if host == "127.0.0.1"
            else [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        ),
    )

    blocked = client.post(
        "/api/v1/connectors/servicenow/sync",
        json={"instance_url": "http://127.0.0.1/now", "allow_private": False},
        headers=_auth_headers(),
    )
    assert blocked.status_code == 422

    # Provide stub connectors.servicenow modules so 04-03 tests run independently of 04-01
    connectors_mod = types.ModuleType("connectors")
    snow_mod = types.ModuleType("connectors.servicenow")
    client_mod = types.ModuleType("connectors.servicenow.client")
    sync_mod = types.ModuleType("connectors.servicenow.sync")

    class _StubConfig:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs

    class _StubClient:
        def __init__(self, config: _StubConfig) -> None:
            self.config = config

        async def __aenter__(self) -> _StubClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

    async def _stub_sync(
        conn: Any, tenant_id: str, snow_client: Any, *, connector_name: str = "servicenow-default"
    ) -> dict[str, Any]:
        return {"cis_synced": 4, "rels_synced": 2, "connector_name": connector_name}

    def _stub_webhook(conn: Any, tenant_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return {"ingested": 1, "sys_id": payload.get("sys_id")}

    client_mod.ServiceNowConfig = _StubConfig  # type: ignore[attr-defined]
    client_mod.ServiceNowClient = _StubClient  # type: ignore[attr-defined]
    sync_mod.sync_servicenow_cmdb = _stub_sync  # type: ignore[attr-defined]
    sync_mod.ingest_servicenow_webhook = _stub_webhook  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "connectors", connectors_mod)
    monkeypatch.setitem(sys.modules, "connectors.servicenow", snow_mod)
    monkeypatch.setitem(sys.modules, "connectors.servicenow.client", client_mod)
    monkeypatch.setitem(sys.modules, "connectors.servicenow.sync", sync_mod)

    synced = client.post(
        "/api/v1/connectors/servicenow/sync",
        json={"instance_url": "https://example.service-now.com", "connector_name": "snow-prod"},
        headers=_auth_headers(),
    )
    assert synced.status_code == 200
    assert synced.json()["tenant_id"] == str(TENANT_A)
    assert synced.json()["result"]["cis_synced"] == 4

    hook = client.post(
        "/api/v1/connectors/servicenow/webhook",
        json={"sys_id": "ci-555", "name": "api-01"},
        headers=_auth_headers(),
    )
    assert hook.status_code == 200
    assert hook.json()["result"]["sys_id"] == "ci-555"
    assert store.tx_tenants == [TENANT_A, TENANT_A]


@pytest.mark.anyio
async def test_servicenow_create_ci_posts_and_returns_sys_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )

    attempts = 0
    seen_requests: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        seen_requests.append((request.method, request.url.path))
        if attempts == 1:
            return httpx.Response(503, json={"error": "temporary"})
        return httpx.Response(
            201,
            json={"result": {"sys_id": "snow-sys-123", "name": "web-02.prod.local"}},
        )

    async def _no_sleep(_seconds: float) -> None:
        return None

    cfg = ServiceNowConfig(
        instance_url="https://example.service-now.com",
        bearer_token="test-token",
        max_retries=2,
    )
    async with ServiceNowClient(
        cfg,
        transport=httpx.MockTransport(handler),
        sleep_fn=_no_sleep,
    ) as snow:
        created = await snow.create_ci(
            {"name": "web-02.prod.local", "host_name": "web-02"},
            table="cmdb_ci_linux_server",
        )

    assert created["sys_id"] == "snow-sys-123"
    assert seen_requests == [
        ("POST", "/api/now/table/cmdb_ci_linux_server"),
        ("POST", "/api/now/table/cmdb_ci_linux_server"),
    ]


@pytest.mark.anyio
async def test_servicenow_create_ci_rejects_invalid_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )

    cfg = ServiceNowConfig(instance_url="https://example.service-now.com")
    async with ServiceNowClient(
        cfg,
        transport=httpx.MockTransport(lambda _req: httpx.Response(200, json={"result": {}})),
    ) as snow:
        for bad_table in ("", "../cmdb_ci", "cmdb_ci;drop", "CMDB_CI"):
            with pytest.raises(ValueError, match="Invalid ServiceNow table name"):
                await snow.create_ci({"name": "x"}, table=bad_table)


class _InMemoryTopologyCursor:
    """Minimal cursor simulating RLS-scoped Postgres topology & blast-radius queries."""

    def __init__(self) -> None:
        self.entities: list[tuple[Any, ...]] = []
        self.relationships: list[tuple[Any, ...]] = []
        self.incidents: list[tuple[Any, ...]] = []
        self.candidates: list[tuple[Any, ...]] = []
        self.connector_configs: list[tuple[Any, ...]] = []
        self._rows: list[tuple[Any, ...]] = []
        self.rls_tenants: list[str] = []

    def __enter__(self) -> _InMemoryTopologyCursor:
        return self

    def __exit__(self, *args: Any) -> None:
        return None

    def execute(self, sql: str, params: Any = None) -> None:
        norm = " ".join(sql.split())
        if "set_config('app.tenant_id'" in norm:
            self.rls_tenants.append(str(params[0]))
            self._rows = []
        elif "FROM entities WHERE id::text = %s" in norm:
            eid = str(params[0])
            self._rows = [r for r in self.entities if str(r[0]) == eid]
        elif "FROM connector_configs" in norm:
            if params:
                cname = str(params[0])
                self._rows = [
                    c for c in self.connector_configs if c[1] == cname
                ]
            else:
                self._rows = list(self.connector_configs)
        elif norm.startswith("UPDATE entities SET attributes"):
            patch = json.loads(params[0])
            eid = str(params[1])
            updated_entities: list[tuple[Any, ...]] = []
            for r in self.entities:
                if str(r[0]) == eid:
                    merged = dict(r[4]) if isinstance(r[4], dict) else {}
                    merged.update(patch)
                    updated_entities.append((r[0], r[1], r[2], r[3], merged, r[5]))
                else:
                    updated_entities.append(r)
            self.entities = updated_entities
            self._rows = []
        elif "FROM entities WHERE id::text = ANY(%s)" in norm:
            wanted = {str(x) for x in params[0]}
            svc_types = {"service", "api", "application"}
            self._rows = [
                (r[0], r[3], r[1])
                for r in self.entities
                if str(r[0]) in wanted and str(r[1]) in svc_types
            ]
        elif "FROM entities ORDER BY last_seen_at DESC" in norm:
            self._rows = list(self.entities)
        elif (
            "FROM entity_relationships" in norm
            and "SELECT source_entity_id, target_entity_id" in norm
        ):
            self._rows = [(r[1], r[2]) for r in self.relationships]
        elif "FROM entity_relationships" in norm:
            self._rows = list(self.relationships)
        elif "FROM incidents AS i" in norm:
            self._rows = list(self.incidents)
        elif "FROM entity_resolution_candidates" in norm:
            self._rows = [
                (c[1], c[2]) for c in self.candidates if c[3] == "pending"
            ]
        else:
            self._rows = []

    def fetchall(self) -> list[tuple[Any, ...]]:
        return list(self._rows)

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._rows[0] if self._rows else None


def _make_pg_store_client(
    cursor: _InMemoryTopologyCursor,
    monkeypatch: pytest.MonkeyPatch,
    *,
    role: str = "admin",
    audit_logger: _FakeAuditLogger | None = None,
) -> TestClient:
    class _FakeConn:
        def __enter__(self) -> _FakeConn:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def cursor(self) -> _InMemoryTopologyCursor:
            return cursor

    monkeypatch.setattr(
        "app.routers.topology.psycopg.Connection.connect",
        lambda _dsn: _FakeConn(),
    )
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
    app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier(role=role)
    app.dependency_overrides[get_topology_store] = lambda: PostgresTopologyStore(
        "postgresql://unused"
    )
    if audit_logger is not None:
        app.dependency_overrides[get_audit_logger] = lambda: audit_logger
    return TestClient(app)


def test_get_topology_duplicate_flags_and_metadata_without_raw_candidate_ids(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    now = datetime(2026, 12, 6, 10, 0, 0, tzinfo=UTC)
    e1 = str(uuid4())
    e2 = str(uuid4())
    cand_uuid = str(uuid4())
    cur.entities = [
        (
            e1,
            "host",
            "host-01",
            "web-01",
            {
                "environment": "prod",
                "site": "us-east-1",
                "service": "checkout",
                "owner": "platform-team",
                "tags": {"tier": "web", "criticality": "p1"},
            },
            now,
        ),
        (e2, "host", "host-02", "web-01-dup", {"env": "prod"}, now),
    ]
    cur.candidates = [(cand_uuid, e1, e2, "pending")]

    client = _make_pg_store_client(cur, monkeypatch)
    resp = client.get("/api/v1/topology", headers=_auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert cur.rls_tenants == [str(TENANT_A)]
    assert cand_uuid not in resp.text

    by_id = {n["id"]: n for n in body["nodes"]}
    assert by_id[e1]["possible_duplicate"] is True
    assert by_id[e1]["duplicate_count"] == 1
    assert by_id[e1]["environment"] == "prod"
    assert by_id[e1]["site"] == "us-east-1"
    assert by_id[e1]["service"] == "checkout"
    assert by_id[e1]["owner"] == "platform-team"
    assert by_id[e1]["tags"] == {"tier": "web", "criticality": "p1"}
    assert by_id[e2]["possible_duplicate"] is True
    assert by_id[e2]["duplicate_count"] == 1


def test_get_blast_radius_bidirectional_bfs_and_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    now = datetime(2026, 12, 6, 10, 0, 0, tzinfo=UTC)
    svc_up = str(uuid4())
    host_mid = str(uuid4())
    svc_down = str(uuid4())
    db_down = str(uuid4())
    cur.entities = [
        (svc_up, "service", "svc:gateway", "api-gateway", {}, now),
        (host_mid, "host", "host-mid", "app-01", {}, now),
        (svc_down, "service", "svc:billing", "billing-api", {}, now),
        (db_down, "database", "db:orders", "orders-db", {}, now),
    ]
    # svc_up -> host_mid -> svc_down -> db_down
    cur.relationships = [
        (str(uuid4()), svc_up, host_mid, "calls", 1.0, "discovered"),
        (str(uuid4()), host_mid, svc_down, "depends_on", 1.0, "discovered"),
        (str(uuid4()), svc_down, db_down, "depends_on", 1.0, "discovered"),
    ]

    client = _make_pg_store_client(cur, monkeypatch)
    resp = client.get(
        f"/api/v1/topology/blast-radius?entity_id={host_mid}",
        headers=_auth_headers(),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["tenant_id"] == str(TENANT_A)
    assert body["root_entity_id"] == host_mid
    assert body["upstream_ids"] == [svc_up]
    assert body["downstream_ids"] == [svc_down, db_down]
    assert body["affected_services"] == [
        {"id": svc_up, "name": "api-gateway", "entity_type": "service"},
        {"id": svc_down, "name": "billing-api", "entity_type": "service"},
    ]

    missing = client.get(
        f"/api/v1/topology/blast-radius?entity_id={uuid4()}",
        headers=_auth_headers(),
    )
    assert missing.status_code == 404


def test_create_cmdb_record_success_updates_entity_and_logs_audit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    now = datetime(2026, 12, 6, 10, 0, 0, tzinfo=UTC)
    eid = str(uuid4())
    cur.entities = [
        (
            eid,
            "host",
            "host-02",
            "db-01.prod.local",
            {"host.name": "db-01.prod.local", "fqdn": "db-01.prod.local"},
            now,
        )
    ]
    cur.connector_configs = [
        (str(uuid4()), "snow-prod", "https://example.service-now.com", "", False)
    ]

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )

    async def _fake_create_ci(
        self: Any, payload: dict[str, Any], table: str = "cmdb_ci_linux_server"
    ) -> dict[str, Any]:
        assert table == "cmdb_ci_linux_server"
        assert payload["name"] == "db-01.prod.local"
        return {"sys_id": "snow-ci-777", "name": payload["name"]}

    monkeypatch.setattr(
        "connectors.servicenow.client.ServiceNowClient.create_ci",
        _fake_create_ci,
    )

    audit = _FakeAuditLogger()
    client = _make_pg_store_client(cur, monkeypatch, role="operator", audit_logger=audit)
    resp = client.post(
        "/api/v1/topology/cmdb-diff/create-record",
        json={"entity_id": eid, "ci_class": "cmdb_ci_linux_server"},
        headers=_auth_headers(),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["entity_id"] == eid
    assert body["cmdb_sys_id"] == "snow-ci-777"
    assert body["ci_class"] == "cmdb_ci_linux_server"
    assert body["name"] == "db-01.prod.local"
    assert body["audit_id"]

    assert cur.entities[0][4]["cmdb_sys_id"] == "snow-ci-777"
    assert len(audit.entries) == 1
    assert audit.entries[0]["action"] == "cmdb.create_record"
    assert audit.entries[0]["resource_id"] == eid
    assert audit.entries[0]["metadata"]["cmdb_sys_id"] == "snow-ci-777"


def test_create_cmdb_record_viewer_forbidden(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    client = _make_pg_store_client(cur, monkeypatch, role="viewer")
    resp = client.post(
        "/api/v1/topology/cmdb-diff/create-record",
        json={"entity_id": str(uuid4())},
        headers=_auth_headers(),
    )
    assert resp.status_code == 403


def test_create_cmdb_record_unconfigured_connector_returns_422(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    now = datetime(2026, 12, 6, 10, 0, 0, tzinfo=UTC)
    eid = str(uuid4())
    cur.entities = [(eid, "host", "host-02", "db-01.prod.local", {}, now)]
    cur.connector_configs = []

    client = _make_pg_store_client(cur, monkeypatch, role="operator")
    resp = client.post(
        "/api/v1/topology/cmdb-diff/create-record",
        json={"entity_id": eid},
        headers=_auth_headers(),
    )
    assert resp.status_code == 422
    assert "No ServiceNow CMDB connector configured" in resp.json()["detail"]


def test_create_cmdb_record_ssrf_private_url_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    now = datetime(2026, 12, 6, 10, 0, 0, tzinfo=UTC)
    eid = str(uuid4())
    cur.entities = [(eid, "host", "host-02", "db-01.prod.local", {}, now)]
    cur.connector_configs = [
        (str(uuid4()), "snow-private", "http://127.0.0.1/now", "", False)
    ]

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80))
        ],
    )

    client = _make_pg_store_client(cur, monkeypatch, role="admin")
    resp = client.post(
        "/api/v1/topology/cmdb-diff/create-record",
        json={"entity_id": eid},
        headers=_auth_headers(),
    )
    assert resp.status_code == 422


def test_get_topology_distinguishes_observed_vs_inferred_and_filters_edges(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cur = _InMemoryTopologyCursor()
    now = datetime(2026, 12, 20, 10, 0, 0, tzinfo=UTC)
    e_web = str(uuid4())
    e_api = str(uuid4())
    e_db = str(uuid4())
    e_cache = str(uuid4())
    cur.entities = [
        (e_web, "host", "host-web", "web-01", {}, now),
        (e_api, "service", "svc-api", "api-01", {}, now),
        (e_db, "database", "db-01", "orders-db", {}, now),
        (e_cache, "service", "svc-cache", "redis-01", {}, now),
    ]
    edge_obs = str(uuid4())
    edge_snow = str(uuid4())
    edge_inf = str(uuid4())
    edge_heur = str(uuid4())
    cur.relationships = [
        (edge_obs, e_web, e_api, "calls", 1.0, "discovered"),
        (edge_snow, e_api, e_db, "depends_on", 0.95, "servicenow"),
        (edge_inf, e_api, e_cache, "calls", 0.72, "inferred"),
        (edge_heur, e_web, e_cache, "connects_to", 0.45, "heuristic"),
    ]

    client = _make_pg_store_client(cur, monkeypatch)

    # Full unfiltered view classifies observed vs inferred accurately.
    all_resp = client.get("/api/v1/topology", headers=_auth_headers())
    assert all_resp.status_code == 200
    assert cur.rls_tenants == [str(TENANT_A)]
    edges_by_id = {e["id"]: e for e in all_resp.json()["edges"]}
    assert edges_by_id[edge_obs]["is_inferred"] is False
    assert edges_by_id[edge_obs]["evidence_type"] == "observed"
    assert edges_by_id[edge_obs]["freshness_state"] == "unknown"
    assert edges_by_id[edge_snow]["is_inferred"] is False
    assert edges_by_id[edge_snow]["evidence_type"] == "observed"
    assert edges_by_id[edge_inf]["is_inferred"] is True
    assert edges_by_id[edge_inf]["evidence_type"] == "inferred"
    assert edges_by_id[edge_heur]["is_inferred"] is True
    assert edges_by_id[edge_heur]["evidence_type"] == "inferred"

    # Filter: source
    by_source = client.get("/api/v1/topology?source=servicenow", headers=_auth_headers())
    assert by_source.status_code == 200
    assert [e["id"] for e in by_source.json()["edges"]] == [edge_snow]

    # Filter: min_confidence
    by_conf = client.get("/api/v1/topology?min_confidence=0.9", headers=_auth_headers())
    assert by_conf.status_code == 200
    assert {e["id"] for e in by_conf.json()["edges"]} == {edge_obs, edge_snow}

    # Filter: relationship_type
    by_rel = client.get("/api/v1/topology?relationship_type=calls", headers=_auth_headers())
    assert by_rel.status_code == 200
    assert {e["id"] for e in by_rel.json()["edges"]} == {edge_obs, edge_inf}

    # Missing freshness evidence must be "unknown", never fabricated as "fresh".
    fresh_only = client.get("/api/v1/topology?freshness=fresh", headers=_auth_headers())
    assert fresh_only.status_code == 200
    assert fresh_only.json()["edges"] == []

    unknown_only = client.get("/api/v1/topology?freshness=unknown", headers=_auth_headers())
    assert unknown_only.status_code == 200
    assert len(unknown_only.json()["edges"]) == 4

    stale_only = client.get("/api/v1/topology?freshness=stale", headers=_auth_headers())
    assert stale_only.status_code == 200
    assert stale_only.json()["edges"] == []

    # Combined filters execute within tenant RLS scope.
    combined = client.get(
        "/api/v1/topology?source=inferred&min_confidence=0.7&freshness=unknown&relationship_type=calls",
        headers=_auth_headers(),
    )
    assert combined.status_code == 200
    assert [e["id"] for e in combined.json()["edges"]] == [edge_inf]
    assert all(tid == str(TENANT_A) for tid in cur.rls_tenants)

    # Persisted 00027 provenance & joined freshness_state override fallbacks.
    si_id = str(uuid4())
    cur.relationships = [
        (edge_obs, e_web, e_api, "calls", 0.9, "servicenow", True, "inferred", si_id, "stale"),
        (
            edge_snow,
            e_api,
            e_db,
            "depends_on",
            0.95,
            "servicenow",
            False,
            "observed",
            si_id,
            "fresh",
        ),
    ]
    prov_resp = client.get("/api/v1/topology", headers=_auth_headers())
    assert prov_resp.status_code == 200
    prov_by_id = {e["id"]: e for e in prov_resp.json()["edges"]}
    assert prov_by_id[edge_obs]["is_inferred"] is True
    assert prov_by_id[edge_obs]["evidence_type"] == "inferred"
    assert prov_by_id[edge_obs]["source_instance_id"] == si_id
    assert prov_by_id[edge_obs]["freshness_state"] == "stale"
    assert prov_by_id[edge_snow]["freshness_state"] == "fresh"

    # Validation guard on min_confidence range.
    bad_conf = client.get("/api/v1/topology?min_confidence=1.5", headers=_auth_headers())
    assert bad_conf.status_code == 422


def test_get_topology_freshness_filter_keeps_stale_edges() -> None:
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
    now = datetime(2026, 12, 20, 10, 0, 0, tzinfo=UTC)
    node_a = TopologyNode(
        id=str(uuid4()), entity_type="host", external_id="h1", name="h1", last_seen_at=now
    )
    node_b = TopologyNode(
        id=str(uuid4()), entity_type="host", external_id="h2", name="h2", last_seen_at=now
    )
    stale_edge = TopologyEdge(
        id=str(uuid4()),
        source=node_a.id,
        target=node_b.id,
        relationship_type="depends_on",
        confidence=0.8,
        source_system="servicenow",
        is_inferred=False,
        evidence_type="observed",
        freshness_state="stale",
    )
    fresh_edge = TopologyEdge(
        id=str(uuid4()),
        source=node_b.id,
        target=node_a.id,
        relationship_type="calls",
        confidence=0.9,
        source_system="inferred",
        is_inferred=True,
        evidence_type="inferred",
        freshness_state="fresh",
    )

    class _MixedFreshnessStore(_FakeTopologyStore):
        async def get_topology(self, tenant_id: UUID, limit: int = 500) -> TopologyResponse:
            return TopologyResponse(
                tenant_id=str(tenant_id),
                nodes=[node_a, node_b],
                edges=[stale_edge, fresh_edge],
                incidents=[],
            )

    app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier()
    app.dependency_overrides[get_topology_store] = lambda: _MixedFreshnessStore()
    client = TestClient(app)

    resp = client.get("/api/v1/topology?freshness=stale", headers=_auth_headers())
    assert resp.status_code == 200
    assert [e["id"] for e in resp.json()["edges"]] == [stale_edge.id]
    assert resp.json()["edges"][0]["freshness_state"] == "stale"

    inferred_resp = client.get("/api/v1/topology?source=inferred", headers=_auth_headers())
    assert inferred_resp.status_code == 200
    assert inferred_resp.json()["edges"][0]["is_inferred"] is True
    assert inferred_resp.json()["edges"][0]["evidence_type"] == "inferred"
