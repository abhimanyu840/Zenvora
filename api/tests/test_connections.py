"""Unit, security, RBAC, SSRF, enrollment, and overview tests for Phase 8 APIs."""

from __future__ import annotations

import http.server
import socket
import socketserver
import ssl
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.config import Settings
from app.main import create_app
from app.routers.connections import (
    AiEngineConfigUpsert,
    ConnectorConfigCreate,
    ConnectorConfigUpdate,
    DataSourceCreate,
    DataSourceUpdate,
    RetentionPolicyUpsert,
    SecretResourceType,
    _probe_http_pinned,
    _probe_postgres_pinned,
    _probe_valkey_pinned,
    get_connections_store,
    probe_data_source,
    validate_secret_ref,
)
from app.routers.overview import (
    AiEngineHealth,
    ConnectorHealthItem,
    DataSourceHealthItem,
    OverviewResponse,
    PostgresClickHouseOverviewStore,
    get_overview_store,
)
from app.ssrf import (
    PinnedTarget,
    SSRFValidationError,
    resolve_and_pin_url,
    scrub_url_userinfo,
    validate_webhook_url,
)

TENANT_A = uuid4()
ACTOR_A = uuid4()


class _FakeTokenVerifier:
    def __init__(self, role: str) -> None:
        self._role = role

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        if token_hash == hash_bearer_token("valid-token"):
            return AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role=self._role)
        return None


class _FakeAuditLogger:
    def __init__(self) -> None:
        self.events: list[tuple[Any, ...]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        self.events.append(
            (tenant_id, actor_id, action, resource_type, resource_id, metadata or {})
        )
        return str(uuid4())


class _FakeConnectionsStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.sources: dict[str, dict[str, Any]] = {}
        self.connectors: dict[str, dict[str, Any]] = {}
        self.connector_logs: list[dict[str, Any]] = []
        self.tokens: dict[str, dict[str, Any]] = {}
        self.agents: list[dict[str, Any]] = []
        self.retention_policies: dict[str, dict[str, Any]] = {}
        self.ai_engine: dict[str, Any] = {
            "id": None,
            "tenant_id": str(TENANT_A),
            "provider": "template",
            "endpoint_url": "",
            "model_name": "",
            "secret_ref": "",
            "has_secret": False,
            "pii_masking_enabled": True,
            "rag_enabled": True,
            "updated_at": None,
        }

    async def list_sources(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [s for s in self.sources.values() if s["tenant_id"] == str(tenant_id)]

    async def get_source(self, tenant_id: UUID, source_id: UUID) -> dict[str, Any] | None:
        item = self.sources.get(str(source_id))
        if item and item["tenant_id"] == str(tenant_id):
            return item
        return None

    async def create_source(self, tenant_id: UUID, body: DataSourceCreate) -> dict[str, Any]:
        sid = str(uuid4())
        now = datetime.now(UTC).isoformat()
        row = {
            "id": sid,
            "tenant_id": str(tenant_id),
            "kind": body.kind,
            "name": body.name,
            "endpoint_url": body.endpoint_url,
            "secret_ref": body.secret_ref,
            "has_secret": bool(body.secret_ref),
            "tls_mode": body.tls_mode,
            "allow_private": body.allow_private,
            "last_status": "unconfigured",
            "last_latency_ms": None,
            "last_checked_at": None,
            "created_at": now,
            "updated_at": now,
        }
        self.sources[sid] = row
        return row

    async def update_source(
        self, tenant_id: UUID, source_id: UUID, body: DataSourceUpdate
    ) -> dict[str, Any] | None:
        row = await self.get_source(tenant_id, source_id)
        if row is None:
            return None
        updates = body.model_dump(exclude_unset=True)
        row.update(updates)
        row["has_secret"] = bool(row.get("secret_ref"))
        row["updated_at"] = datetime.now(UTC).isoformat()
        return row

    async def delete_source(self, tenant_id: UUID, source_id: UUID) -> bool:
        row = await self.get_source(tenant_id, source_id)
        if row is None:
            return False
        del self.sources[str(source_id)]
        return True

    async def record_source_probe(
        self,
        tenant_id: UUID,
        source_id: UUID,
        probe_status: str,
        latency_ms: float,
        checked_at: datetime,
    ) -> None:
        row = await self.get_source(tenant_id, source_id)
        if row is not None:
            row["last_status"] = probe_status
            row["last_latency_ms"] = latency_ms
            row["last_checked_at"] = checked_at.isoformat()

    async def list_connectors(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [c for c in self.connectors.values() if c["tenant_id"] == str(tenant_id)]

    async def get_connector(self, tenant_id: UUID, connector_id: UUID) -> dict[str, Any] | None:
        item = self.connectors.get(str(connector_id))
        if item and item["tenant_id"] == str(tenant_id):
            return item
        return None

    async def create_connector(
        self, tenant_id: UUID, body: ConnectorConfigCreate
    ) -> dict[str, Any]:
        cid = str(uuid4())
        now = datetime.now(UTC).isoformat()
        row = {
            "id": cid,
            "tenant_id": str(tenant_id),
            "kind": body.kind,
            "name": body.name,
            "base_url": body.base_url,
            "secret_ref": body.secret_ref,
            "has_secret": bool(body.secret_ref),
            "allow_private": body.allow_private,
            "enabled": body.enabled,
            "last_sync_at": None,
            "last_status": "unconfigured",
            "poll_interval_sec": body.poll_interval_sec,
            "items_synced": 0,
            "last_error": "",
            "created_at": now,
            "updated_at": now,
        }
        self.connectors[cid] = row
        return row

    async def update_connector(
        self, tenant_id: UUID, connector_id: UUID, body: ConnectorConfigUpdate
    ) -> dict[str, Any] | None:
        row = await self.get_connector(tenant_id, connector_id)
        if row is None:
            return None
        updates = body.model_dump(exclude_unset=True)
        updates.pop("override_untested", None)
        row.update(updates)
        row["has_secret"] = bool(row.get("secret_ref"))
        row["updated_at"] = datetime.now(UTC).isoformat()
        return row

    async def delete_connector(self, tenant_id: UUID, connector_id: UUID) -> bool:
        row = await self.get_connector(tenant_id, connector_id)
        if row is None:
            return False
        del self.connectors[str(connector_id)]
        return True

    async def record_connector_sync(
        self,
        tenant_id: UUID,
        connector_id: UUID,
        sync_status: str,
        synced_at: datetime,
        *,
        items_synced: int = 0,
        error_cause: str = "",
        detail: str = "",
    ) -> dict[str, Any] | None:
        row = await self.get_connector(tenant_id, connector_id)
        if row is None:
            return None
        row["last_status"] = sync_status
        row["last_sync_at"] = synced_at.isoformat()
        row["items_synced"] = items_synced
        row["last_error"] = error_cause
        self.connector_logs.append(
            {
                "id": str(uuid4()),
                "tenant_id": str(tenant_id),
                "connector_id": str(connector_id),
                "status": sync_status,
                "items_synced": items_synced,
                "error_cause": error_cause,
                "detail": detail,
                "created_at": synced_at.isoformat(),
            }
        )
        return row

    async def list_connector_logs(
        self, tenant_id: UUID, connector_id: UUID, limit: int = 50
    ) -> list[dict[str, Any]]:
        matching = [
            entry
            for entry in self.connector_logs
            if entry["tenant_id"] == str(tenant_id)
            and entry["connector_id"] == str(connector_id)
        ]
        matching.reverse()
        return matching[:limit]

    async def create_enrollment_token(
        self,
        tenant_id: UUID,
        token_hash: str,
        os_target: str,
        expires_at: datetime,
        created_by: UUID | None,
    ) -> dict[str, Any]:
        tid = str(uuid4())
        now = datetime.now(UTC)
        with self._lock:
            self.tokens[tid] = {
                "id": tid,
                "tenant_id": str(tenant_id),
                "token_hash": token_hash,
                "os_target": os_target,
                "created_at": now.isoformat(),
                "expires_at_dt": expires_at,
                "expires_at": expires_at.isoformat(),
                "used_at": None,
                "revoked_at": None,
                "bound_host_id": None,
                "created_by": str(created_by) if created_by else None,
            }
        return {
            "id": tid,
            "tenant_id": str(tenant_id),
            "os_target": os_target,
            "created_at": now.isoformat(),
            "expires_at": expires_at.isoformat(),
        }

    async def list_enrollment_tokens(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [
            {
                "id": t["id"],
                "os_target": t["os_target"],
                "created_at": t["created_at"],
                "expires_at": t["expires_at"],
                "used_at": t["used_at"],
                "revoked_at": t["revoked_at"],
                "bound_host_id": t["bound_host_id"],
                "created_by": t["created_by"],
            }
            for t in self.tokens.values()
            if t["tenant_id"] == str(tenant_id)
        ]

    async def revoke_enrollment_token(self, tenant_id: UUID, token_id: UUID) -> bool:
        with self._lock:
            tok = self.tokens.get(str(token_id))
            if tok is None or tok["tenant_id"] != str(tenant_id) or tok["revoked_at"] is not None:
                return False
            tok["revoked_at"] = datetime.now(UTC).isoformat()
            return True

    async def consume_enrollment_token(
        self,
        token_hash: str,
        host_id: str,
        *,
        hostname: str | None = None,
        agent_version: str | None = None,
    ) -> dict[str, Any] | None:
        now = datetime.now(UTC)
        with self._lock:
            for tok in self.tokens.values():
                if tok["token_hash"] != token_hash:
                    continue
                if tok["used_at"] is not None or tok["revoked_at"] is not None:
                    return None
                if tok["expires_at_dt"] <= now:
                    return None
                tok["used_at"] = now.isoformat()
                tok["bound_host_id"] = host_id
                self.agents.append(
                    {
                        "host_id": host_id,
                        "hostname": hostname or host_id,
                        "os_target": tok["os_target"],
                        "agent_version": agent_version or "unknown",
                        "token_id": tok["id"],
                        "enrolled_at": tok["used_at"],
                        "last_seen_at": tok["used_at"],
                    }
                )
                return {
                    "token_id": tok["id"],
                    "tenant_id": tok["tenant_id"],
                    "os_target": tok["os_target"],
                    "expires_at": tok["expires_at"],
                    "used_at": tok["used_at"],
                }
            return None

    async def list_enrolled_agents(self, tenant_id: UUID) -> list[dict[str, Any]]:
        _ = tenant_id
        return list(self.agents)

    async def get_ai_engine(self, tenant_id: UUID) -> dict[str, Any]:
        _ = tenant_id
        return dict(self.ai_engine)

    async def upsert_ai_engine(
        self, tenant_id: UUID, body: AiEngineConfigUpsert
    ) -> dict[str, Any]:
        self.ai_engine = {
            "id": str(uuid4()),
            "tenant_id": str(tenant_id),
            "provider": body.provider,
            "endpoint_url": body.endpoint_url,
            "model_name": body.model_name,
            "secret_ref": body.secret_ref,
            "has_secret": bool(body.secret_ref),
            "pii_masking_enabled": body.pii_masking_enabled,
            "rag_enabled": body.rag_enabled,
            "updated_at": datetime.now(UTC).isoformat(),
        }
        return dict(self.ai_engine)

    async def list_secret_refs(self, tenant_id: UUID) -> list[str]:
        refs: set[str] = set()
        for src in self.sources.values():
            if src["tenant_id"] == str(tenant_id) and src.get("secret_ref"):
                refs.add(str(src["secret_ref"]))
        for conn in self.connectors.values():
            if conn["tenant_id"] == str(tenant_id) and conn.get("secret_ref"):
                refs.add(str(conn["secret_ref"]))
        if self.ai_engine.get("tenant_id") == str(tenant_id) and self.ai_engine.get("secret_ref"):
            refs.add(str(self.ai_engine["secret_ref"]))
        return sorted(refs)

    async def rotate_secret_ref(
        self,
        tenant_id: UUID,
        resource_type: SecretResourceType,
        resource_id: UUID,
        new_secret_ref: str,
    ) -> dict[str, Any] | None:
        target: dict[str, Any] | None = None
        if resource_type == "source":
            target = await self.get_source(tenant_id, resource_id)
        elif resource_type == "connector":
            target = await self.get_connector(tenant_id, resource_id)
        elif resource_type == "ai_engine" and self.ai_engine.get("id") == str(resource_id):
            target = self.ai_engine
        if target is None or target.get("tenant_id") != str(tenant_id):
            return None
        old_ref_set = bool(target.get("secret_ref"))
        now = datetime.now(UTC).isoformat()
        target["secret_ref"] = new_secret_ref
        target["has_secret"] = True
        target["updated_at"] = now
        return {
            "old_ref_set": old_ref_set,
            "new_ref_set": True,
            "secret_ref": new_secret_ref,
            "rotated_at": now,
        }

    async def get_retention_policy(self, tenant_id: UUID) -> dict[str, Any]:
        existing = self.retention_policies.get(str(tenant_id))
        if existing is not None:
            return dict(existing)
        return {
            "tenant_id": str(tenant_id),
            "metrics_raw_days": 30,
            "metrics_rollup_days": 365,
            "logs_days": 30,
            "traces_days": 14,
            "audit_days": 365,
            "updated_by": None,
            "updated_at": None,
        }

    async def upsert_retention_policy(
        self, tenant_id: UUID, body: RetentionPolicyUpsert, actor_id: UUID | None
    ) -> dict[str, Any]:
        policy = {
            "tenant_id": str(tenant_id),
            "metrics_raw_days": body.metrics_raw_days,
            "metrics_rollup_days": body.metrics_rollup_days,
            "logs_days": body.logs_days,
            "traces_days": body.traces_days,
            "audit_days": body.audit_days,
            "updated_by": str(actor_id) if actor_id else None,
            "updated_at": datetime.now(UTC).isoformat(),
        }
        self.retention_policies[str(tenant_id)] = policy
        return dict(policy)


class _FakeOverviewStore:
    def __init__(self, response: OverviewResponse | None = None) -> None:
        self._response = response

    async def get_overview(self, tenant_id: UUID) -> OverviewResponse:
        if self._response is not None:
            return self._response
        return OverviewResponse(tenant_id=str(tenant_id))


def _make_client(
    role: str = "admin",
    *,
    conn_store: _FakeConnectionsStore | None = None,
    overview_store: Any = None,
) -> tuple[TestClient, _FakeConnectionsStore, _FakeAuditLogger]:
    app = create_app()
    c_store = conn_store or _FakeConnectionsStore()
    o_store = overview_store or _FakeOverviewStore()
    audit = _FakeAuditLogger()
    app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier(role)
    app.dependency_overrides[get_connections_store] = lambda: c_store
    app.dependency_overrides[get_overview_store] = lambda: o_store
    app.dependency_overrides[get_audit_logger] = lambda: audit
    return TestClient(app), c_store, audit


def test_rbac_enforcement_across_connections_and_overview() -> None:
    unauth_client, _, _ = _make_client("admin")
    assert unauth_client.get("/api/v1/connections/sources").status_code == 401
    assert unauth_client.get("/api/v1/overview").status_code == 401

    viewer_client, _, _ = _make_client("viewer")
    headers = {"Authorization": "Bearer valid-token"}

    assert viewer_client.get("/api/v1/connections/sources", headers=headers).status_code == 200
    assert viewer_client.get("/api/v1/connections/connectors", headers=headers).status_code == 200
    assert viewer_client.get("/api/v1/connections/agents", headers=headers).status_code == 200
    tok_list = viewer_client.get(
        "/api/v1/connections/agents/enrollment-tokens", headers=headers
    )
    assert tok_list.status_code == 200
    assert viewer_client.get("/api/v1/connections/ai-engine", headers=headers).status_code == 200
    assert viewer_client.get("/api/v1/overview", headers=headers).status_code == 200

    assert (
        viewer_client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "clickhouse",
                "name": "ch-prod",
                "endpoint_url": "https://ch.example.com:8443",
            },
        ).status_code
        == 403
    )
    assert (
        viewer_client.post(
            "/api/v1/connections/agents/enrollment-tokens",
            headers=headers,
            json={"os_target": "linux_amd64"},
        ).status_code
        == 403
    )
    assert (
        viewer_client.put(
            "/api/v1/connections/ai-engine",
            headers=headers,
            json={"provider": "template"},
        ).status_code
        == 403
    )
    fake_id = str(uuid4())
    assert (
        viewer_client.post(
            f"/api/v1/connections/sources/{fake_id}/test",
            headers=headers,
        ).status_code
        == 403
    )
    assert (
        viewer_client.put(
            f"/api/v1/connections/sources/{fake_id}",
            headers=headers,
            json={"name": "updated"},
        ).status_code
        == 403
    )
    assert (
        viewer_client.delete(
            f"/api/v1/connections/sources/{fake_id}",
            headers=headers,
        ).status_code
        == 403
    )
    assert (
        viewer_client.post(
            "/api/v1/connections/connectors",
            headers=headers,
            json={
                "kind": "servicenow",
                "name": "sn-test",
                "base_url": "https://sn.example.com",
            },
        ).status_code
        == 403
    )
    assert (
        viewer_client.post(
            f"/api/v1/connections/connectors/{fake_id}/sync",
            headers=headers,
        ).status_code
        == 403
    )


def test_ssrf_and_allow_private_defaults() -> None:
    client, _, _ = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    # allow_private defaults to False, so 127.0.0.1 is rejected unless explicitly enabled.
    resp_private_default = client.post(
        "/api/v1/connections/sources",
        headers=headers,
        json={
            "kind": "clickhouse",
            "name": "ch-local",
            "endpoint_url": "http://127.0.0.1:8123",
        },
    )
    assert resp_private_default.status_code == 422

    # Metadata & unspecified IPs must be blocked even when allow_private=True.
    for blocked in (
        "http://169.254.169.254/latest/meta-data",
        "http://[fd00:ec2::254]/latest/meta-data",
        "http://0.0.0.0:8123/",
    ):
        with pytest.raises(SSRFValidationError):
            resolve_and_pin_url(blocked, allow_private=True)
        with pytest.raises(SSRFValidationError):
            validate_webhook_url(blocked, allow_private=True)

        resp_src = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "clickhouse",
                "name": "blocked-src",
                "endpoint_url": blocked,
                "allow_private": True,
            },
        )
        assert resp_src.status_code == 422

        resp_conn = client.post(
            "/api/v1/connections/connectors",
            headers=headers,
            json={
                "kind": "servicenow",
                "name": "blocked-conn",
                "base_url": blocked,
                "allow_private": True,
            },
        )
        assert resp_conn.status_code == 422


def test_credential_pointer_hygiene_and_audit_redaction() -> None:
    assert validate_secret_ref("") == ""
    assert validate_secret_ref("prod/clickhouse") == "prod/clickhouse"
    assert validate_secret_ref("env:ZENVORA_CH_PASSWORD") == "env:ZENVORA_CH_PASSWORD"

    for bad in (
        "../etc/passwd",
        "/leading/slash",
        "trailing/",
        "Bearer my-secret-jwt",
        "-----BEGIN PRIVATE KEY-----",
        "password=supersecret",
    ):
        with pytest.raises(ValueError):
            validate_secret_ref(bad)

    client, _, audit = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    # Embedded user:pass@host rejected with 422.
    bad_url = client.post(
        "/api/v1/connections/sources",
        headers=headers,
        json={
            "kind": "postgres",
            "name": "pg-bad",
            "endpoint_url": "postgresql://admin:hunter2@10.0.0.5:5432/zenvora",
            "allow_private": True,
        },
    )
    assert bad_url.status_code == 422

    with patch("socket.getaddrinfo") as mock_dns:
        mock_dns.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 8443))
        ]
        pinned = resolve_and_pin_url("https://ch.example.com:8443/ping?x=1")
        assert isinstance(pinned, PinnedTarget)
        assert pinned.pinned_ip == "93.184.216.34"
        assert pinned.path_and_query == "/ping?x=1"
        good = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "clickhouse",
                "name": "ch-prod",
                "endpoint_url": "https://ch.example.com:8443",
                "secret_ref": "prod/clickhouse",
            },
        )
    assert good.status_code == 201
    body = good.json()
    assert body["allow_private"] is False
    assert body["secret_ref"] == "prod/clickhouse"
    assert body["has_secret"] is True

    listed = client.get("/api/v1/connections/sources", headers=headers).json()["sources"]
    assert len(listed) == 1
    assert listed[0]["has_secret"] is True

    assert len(audit.events) == 1
    audit_meta = audit.events[0][5]
    assert audit_meta["secret_ref_set"] is True
    assert "prod/clickhouse" not in str(audit_meta)


def test_live_source_probes_http_valkey_and_unreachable() -> None:
    class _PingHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/ping":
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"Ok.\n")
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format: str, *args: Any) -> None:
            _ = format, args

    class _ValkeyHandler(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            _ = self.rfile.readline()
            _ = self.rfile.readline()
            _ = self.rfile.readline()
            self.wfile.write(b"+PONG\r\n")

    http_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _PingHandler)
    http_thread = threading.Thread(target=http_srv.serve_forever, daemon=True)
    http_thread.start()

    valkey_srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), _ValkeyHandler)
    valkey_thread = threading.Thread(target=valkey_srv.serve_forever, daemon=True)
    valkey_thread.start()

    # Reserve an unused port for unreachable test.
    unused_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    unused_sock.bind(("127.0.0.1", 0))
    dead_port = unused_sock.getsockname()[1]
    unused_sock.close()

    try:
        assert callable(_probe_http_pinned)
        assert callable(_probe_postgres_pinned)
        assert callable(_probe_valkey_pinned)
        assert callable(probe_data_source)

        client, _, _ = _make_client("operator")
        headers = {"Authorization": "Bearer valid-token"}

        ch_port = http_srv.server_address[1]
        ch_created = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "clickhouse",
                "name": "ch-local",
                "endpoint_url": f"http://127.0.0.1:{ch_port}",
                "allow_private": True,
            },
        )
        assert ch_created.status_code == 201
        ch_id = ch_created.json()["id"]

        ch_probe = client.post(f"/api/v1/connections/sources/{ch_id}/test", headers=headers)
        assert ch_probe.status_code == 200
        assert ch_probe.json()["status"] == "healthy"
        assert ch_probe.json()["latency_ms"] >= 0

        # SeaweedFS probes /cluster/status first, falling back to /ping on 404.
        sw_created = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "seaweedfs",
                "name": "sw-local",
                "endpoint_url": f"http://127.0.0.1:{ch_port}",
                "allow_private": True,
            },
        )
        assert sw_created.status_code == 201
        sw_id = sw_created.json()["id"]

        sw_probe = client.post(f"/api/v1/connections/sources/{sw_id}/test", headers=headers)
        assert sw_probe.status_code == 200
        assert sw_probe.json()["status"] == "healthy"

        vk_port = valkey_srv.server_address[1]
        vk_created = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "valkey",
                "name": "vk-local",
                "endpoint_url": f"redis://127.0.0.1:{vk_port}",
                "tls_mode": "disable",
                "allow_private": True,
            },
        )
        assert vk_created.status_code == 201
        vk_id = vk_created.json()["id"]

        vk_probe = client.post(f"/api/v1/connections/sources/{vk_id}/test", headers=headers)
        assert vk_probe.status_code == 200
        assert vk_probe.json()["status"] == "healthy"

        dead_created = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "clickhouse",
                "name": "ch-dead",
                "endpoint_url": f"http://127.0.0.1:{dead_port}",
                "allow_private": True,
            },
        )
        assert dead_created.status_code == 201
        dead_id = dead_created.json()["id"]

        dead_probe = client.post(f"/api/v1/connections/sources/{dead_id}/test", headers=headers)
        assert dead_probe.status_code == 200
        dead_body = dead_probe.json()
        assert dead_body["status"] == "error"
        assert "Traceback" not in (dead_body["error"] or "")

        # Postgres probe passes hostaddr=pinned_ip and maps 28P01 auth rejection to degraded.
        with patch("socket.getaddrinfo") as mock_dns:
            mock_dns.return_value = [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.20.30.40", 5432))
            ]
            pg_created = client.post(
                "/api/v1/connections/sources",
                headers=headers,
                json={
                    "kind": "postgres",
                    "name": "pg-pinned",
                    "endpoint_url": "postgresql://pg.internal:5432/zenvora",
                    "tls_mode": "require",
                    "allow_private": True,
                },
            )
            assert pg_created.status_code == 201
            pg_id = pg_created.json()["id"]

            class _AuthFail(psycopg.OperationalError):
                sqlstate = "28P01"

            captured_kwargs: dict[str, Any] = {}

            def _fake_pg_connect(**kwargs: Any) -> Any:
                captured_kwargs.update(kwargs)
                raise _AuthFail("password authentication failed")

            with patch("psycopg.Connection.connect", side_effect=_fake_pg_connect):
                pg_probe = client.post(f"/api/v1/connections/sources/{pg_id}/test", headers=headers)
            assert pg_probe.status_code == 200
            pg_body = pg_probe.json()
            assert pg_body["status"] == "degraded"
            assert "secret_ref" in (pg_body["error"] or "")
            assert captured_kwargs["host"] == "pg.internal"
            assert captured_kwargs["hostaddr"] == "10.20.30.40"
            assert captured_kwargs["port"] == 5432
            assert captured_kwargs["dbname"] == "zenvora"
            assert captured_kwargs["connect_timeout"] == 3
    finally:
        http_srv.shutdown()
        http_srv.server_close()
        valkey_srv.shutdown()
        valkey_srv.server_close()


def test_valkey_noauth_returns_degraded_without_traceback() -> None:
    class _NoAuthValkeyHandler(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            _ = self.rfile.readline()
            _ = self.rfile.readline()
            _ = self.rfile.readline()
            self.wfile.write(b"-NOAUTH Authentication required.\r\n")

    vk_srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), _NoAuthValkeyHandler)
    vk_thread = threading.Thread(target=vk_srv.serve_forever, daemon=True)
    vk_thread.start()
    try:
        client, _, _ = _make_client("operator")
        headers = {"Authorization": "Bearer valid-token"}
        vk_port = vk_srv.server_address[1]
        created = client.post(
            "/api/v1/connections/sources",
            headers=headers,
            json={
                "kind": "valkey",
                "name": "vk-auth",
                "endpoint_url": f"redis://127.0.0.1:{vk_port}",
                "tls_mode": "disable",
                "allow_private": True,
            },
        )
        assert created.status_code == 201
        resp = client.post(
            f"/api/v1/connections/sources/{created.json()['id']}/test",
            headers=headers,
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "degraded"
        assert "secret_ref" in (body["error"] or "")
    finally:
        vk_srv.shutdown()
        vk_srv.server_close()


def test_enrollment_token_ttl_revocation_expiry_and_single_use() -> None:
    client, store, audit = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    # TTL bounds: 300..86400, default 900.
    assert (
        client.post(
            "/api/v1/connections/agents/enrollment-tokens",
            headers=headers,
            json={"os_target": "linux_amd64", "ttl_seconds": 299},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/connections/agents/enrollment-tokens",
            headers=headers,
            json={"os_target": "linux_amd64", "ttl_seconds": 86401},
        ).status_code
        == 422
    )

    tok_resp = client.post(
        "/api/v1/connections/agents/enrollment-tokens",
        headers=headers,
        json={"os_target": "windows_amd64"},
    )
    assert tok_resp.status_code == 201
    tok_data = tok_resp.json()
    assert tok_data["ttl_seconds"] == 900
    raw_token = tok_data["token"]
    assert raw_token.startswith("hb_enroll_")
    assert set(tok_data["install_commands"].keys()) == {
        "linux_amd64",
        "linux_arm64",
        "windows_amd64",
    }
    assert raw_token in tok_data["install_commands"]["windows_amd64"]

    # Listing tokens never exposes plaintext token or token_hash.
    listed = client.get("/api/v1/connections/agents/enrollment-tokens", headers=headers).json()
    assert len(listed["tokens"]) == 1
    assert "token_hash" not in listed["tokens"][0]
    assert raw_token not in str(listed)

    # First enroll succeeds; replay returns 409.
    enroll_ok = client.post(
        "/api/v1/connections/agents/enroll",
        json={"enrollment_token": raw_token, "host_id": "win-host-01", "agent_version": "0.1.0"},
    )
    assert enroll_ok.status_code == 200
    assert enroll_ok.json()["enrolled"] is True

    enroll_replay = client.post(
        "/api/v1/connections/agents/enroll",
        json={"enrollment_token": raw_token, "host_id": "win-host-02"},
    )
    assert enroll_replay.status_code == 409

    # Fleet inventory reflects enrolled agent.
    agents = client.get("/api/v1/connections/agents", headers=headers).json()["agents"]
    assert len(agents) == 1
    assert agents[0]["host_id"] == "win-host-01"

    # Revoked token cannot be consumed.
    tok2 = client.post(
        "/api/v1/connections/agents/enrollment-tokens",
        headers=headers,
        json={"os_target": "linux_amd64"},
    ).json()
    rev = client.delete(
        f"/api/v1/connections/agents/enrollment-tokens/{tok2['id']}",
        headers=headers,
    )
    assert rev.status_code == 200
    assert (
        client.post(
            "/api/v1/connections/agents/enroll",
            json={"enrollment_token": tok2["token"], "host_id": "revoked-host"},
        ).status_code
        == 409
    )

    # Expired token cannot be consumed.
    tok3 = client.post(
        "/api/v1/connections/agents/enrollment-tokens",
        headers=headers,
        json={"os_target": "linux_arm64"},
    ).json()
    store.tokens[tok3["id"]]["expires_at_dt"] = datetime.now(UTC) - timedelta(minutes=1)
    assert (
        client.post(
            "/api/v1/connections/agents/enroll",
            json={"enrollment_token": tok3["token"], "host_id": "expired-host"},
        ).status_code
        == 409
    )

    # Audit trail must never record raw enrollment tokens.
    assert raw_token not in str(audit.events)
    assert tok2["token"] not in str(audit.events)


def test_concurrent_agent_enroll_single_use_race() -> None:
    client, _, _ = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    tok = client.post(
        "/api/v1/connections/agents/enrollment-tokens",
        headers=headers,
        json={"os_target": "linux_amd64"},
    ).json()

    def _attempt(idx: int) -> int:
        resp = client.post(
            "/api/v1/connections/agents/enroll",
            json={"enrollment_token": tok["token"], "host_id": f"race-host-{idx}"},
        )
        return resp.status_code

    with ThreadPoolExecutor(max_workers=10) as pool:
        codes = list(pool.map(_attempt, range(10)))

    assert codes.count(200) == 1
    assert codes.count(409) == 9


def test_overview_empty_and_populated_shapes() -> None:
    unauth_client, _, _ = _make_client("viewer")
    assert unauth_client.get("/api/v1/overview").status_code == 401

    empty_client, _, _ = _make_client("viewer")
    headers = {"Authorization": "Bearer valid-token"}
    resp = empty_client.get("/api/v1/overview", headers=headers)
    assert resp.status_code == 200
    data = resp.json()
    assert data["active_hosts"] == 0
    assert data["online_hosts"] == 0
    assert data["stale_hosts"] == 0
    assert data["offline_hosts"] == 0
    assert data["firing_rules"] == 0
    assert data["open_incidents"] == 0
    assert data["metrics_per_sec"] == 0.0
    assert data["ai_engine"]["status"] == "unconfigured"
    assert data["agent_footprint"]["max_binary_mb"] == 7.0
    assert data["agent_footprint"]["max_rss_mb"] == 10.0

    populated = OverviewResponse(
        tenant_id=str(TENANT_A),
        active_hosts=12,
        online_hosts=9,
        stale_hosts=2,
        offline_hosts=1,
        agent_hosts=8,
        agentless_hosts=4,
        metrics_per_sec=420.5,
        open_incidents=2,
        alerts_total=20,
        firing_rules=3,
        noise_reduction_ratio=0.9,
        data_sources=[
            DataSourceHealthItem(
                id=str(uuid4()),
                kind="clickhouse",
                name="ch-main",
                status="healthy",
                latency_ms=4.2,
            )
        ],
        connectors=[
            ConnectorHealthItem(
                id=str(uuid4()),
                kind="servicenow",
                name="sn-prod",
                enabled=True,
                status="healthy",
            )
        ],
        ai_engine=AiEngineHealth(
            provider="vllm",
            model_name="llama3",
            pii_masking_enabled=True,
            rag_enabled=True,
            status="healthy",
        ),
    )
    pop_client, _, _ = _make_client("admin", overview_store=_FakeOverviewStore(populated))
    pop_resp = pop_client.get("/api/v1/overview", headers=headers)
    assert pop_resp.status_code == 200
    pop_json = pop_resp.json()
    assert pop_json["noise_reduction_ratio"] == 0.9
    assert pop_json["agent_hosts"] == 8
    assert pop_json["agentless_hosts"] == 4
    assert pop_json["online_hosts"] == 9
    assert pop_json["stale_hosts"] == 2
    assert pop_json["offline_hosts"] == 1
    assert pop_json["firing_rules"] == 3
    assert pop_json["open_incidents"] == 2
    assert pop_json["active_hosts"] == 12
    assert pop_json["metrics_per_sec"] == 420.5


def test_concurrent_overview_clickhouse_degraded() -> None:
    settings = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=1,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )
    live_store = PostgresClickHouseOverviewStore(settings)

    def _fake_pg(tenant_id: UUID) -> dict[str, Any]:
        _ = tenant_id
        return {
            "pg_active_hosts": 3,
            "agent_hosts": 2,
            "agentless_hosts": 1,
            "open_incidents": 1,
            "alerts_total": 5,
            "enrolled_agents": 2,
            "data_sources": [
                DataSourceHealthItem(
                    id="ds-ch-1",
                    kind="clickhouse",
                    name="ch-main",
                    status="healthy",
                    latency_ms=2.1,
                )
            ],
            "connectors": [],
            "ai_engine": AiEngineHealth(status="unconfigured"),
        }

    client, _, _ = _make_client("viewer", overview_store=live_store)
    headers = {"Authorization": "Bearer valid-token"}

    with (
        patch.object(live_store, "_query_postgres_sync", side_effect=_fake_pg),
        patch.object(
            live_store,
            "_query_clickhouse_sync",
            side_effect=TimeoutError("clickhouse unreachable"),
        ),
    ):
        with ThreadPoolExecutor(max_workers=5) as pool:
            responses = list(
                pool.map(lambda _: client.get("/api/v1/overview", headers=headers), range(5))
            )

    for r in responses:
        assert r.status_code == 200
        body = r.json()
        assert body["metrics_per_sec"] == 0.0
        assert body["active_hosts"] == 3
        assert body["data_sources"][0]["status"] == "degraded"


def test_connector_sync_and_ai_engine_crud() -> None:
    client, _, audit = _make_client("admin")
    headers = {"Authorization": "Bearer valid-token"}

    assert (
        scrub_url_userinfo("https://admin:hunter2@10.0.0.5:8123")
        == "https://[REDACTED]@10.0.0.5:8123"
    )
    with pytest.raises(SSRFValidationError):
        resolve_and_pin_url("https://admin:hunter2@10.0.0.5:8443", allow_private=True)

    with patch("socket.getaddrinfo") as mock_dns:
        mock_dns.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ]
        conn_resp = client.post(
            "/api/v1/connections/connectors",
            headers=headers,
            json={
                "kind": "servicenow",
                "name": "sn-prod",
                "base_url": "https://servicenow.example.com",
                "secret_ref": "prod/servicenow",
            },
        )
        assert conn_resp.status_code == 201
        cid = conn_resp.json()["id"]

        sync_resp = client.post(f"/api/v1/connections/connectors/{cid}/sync", headers=headers)
        assert sync_resp.status_code == 200
        assert sync_resp.json()["status"] == "healthy"

        ai_resp = client.put(
            "/api/v1/connections/ai-engine",
            headers=headers,
            json={
                "provider": "vllm",
                "endpoint_url": "https://vllm.example.com",
                "model_name": "llama3-70b",
                "secret_ref": "env:ZENVORA_AI_KEY",
            },
        )
        assert ai_resp.status_code == 200
        assert ai_resp.json()["has_secret"] is True

    # Ensure psycopg import is exercised cleanly for lint cleanliness.
    assert psycopg.__name__ == "psycopg"
    assert len(audit.events) == 3


def test_connector_test_probe_rbac_ssrf_and_results() -> None:
    headers = {"Authorization": "Bearer valid-token"}

    # 1. Viewer role receives 403 Forbidden; unauthenticated receives 401.
    unauth_client, _, _ = _make_client("operator")
    assert (
        unauth_client.post(
            "/api/v1/connections/connectors/test",
            json={"kind": "snmp", "base_url": "snmp://10.0.0.5:161", "allow_private": True},
        ).status_code
        == 401
    )
    viewer_client, _, _ = _make_client("viewer")
    assert (
        viewer_client.post(
            "/api/v1/connections/connectors/test",
            headers=headers,
            json={"kind": "snmp", "base_url": "snmp://10.0.0.5:161", "allow_private": True},
        ).status_code
        == 403
    )

    op_client, _, audit = _make_client("operator")

    # 2. Inline secret in secret_ref returns 422 Validation Error.
    bad_secret = op_client.post(
        "/api/v1/connections/connectors/test",
        headers=headers,
        json={
            "kind": "winrm",
            "base_url": "winrm://10.0.0.5:5985",
            "secret_ref": "password=supersecret",
            "allow_private": True,
        },
    )
    assert bad_secret.status_code == 422

    # 3. SSRF block: metadata IP always 422 even with allow_private=True;
    # private IP 422 when allow_private=False.
    meta_resp = op_client.post(
        "/api/v1/connections/connectors/test",
        headers=headers,
        json={
            "kind": "servicenow",
            "base_url": "http://169.254.169.254/latest/meta-data",
            "allow_private": True,
        },
    )
    assert meta_resp.status_code == 422

    priv_resp = op_client.post(
        "/api/v1/connections/connectors/test",
        headers=headers,
        json={
            "kind": "winrm",
            "base_url": "http://10.0.0.5:5985",
            "allow_private": False,
        },
    )
    assert priv_resp.status_code == 422

    # 4. Mocked asyncio.open_connection success returns 200 with healthy status
    # and numeric latency_ms.
    class _FakeWriter:
        def __init__(self) -> None:
            self.closed = False

        def close(self) -> None:
            self.closed = True

        async def wait_closed(self) -> None:
            return None

    fake_writer = _FakeWriter()

    async def _fake_open_ok(*args: Any, **kwargs: Any) -> tuple[Any, _FakeWriter]:
        _ = args, kwargs
        return object(), fake_writer

    with (
        patch("socket.getaddrinfo") as mock_dns,
        patch("asyncio.open_connection", side_effect=_fake_open_ok),
    ):
        mock_dns.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ]
        ok_resp = op_client.post(
            "/api/v1/connections/connectors/test",
            headers=headers,
            json={
                "kind": "servicenow",
                "base_url": "https://servicenow.example.com",
                "secret_ref": "prod/servicenow",
                "allow_private": False,
            },
        )
    assert ok_resp.status_code == 200
    ok_body = ok_resp.json()
    assert ok_body["status"] == "healthy"
    assert isinstance(ok_body["latency_ms"], (int, float))
    assert ok_body["latency_ms"] >= 0
    assert ok_body["resolved_ip"] == "93.184.216.34"
    assert ok_body["error"] is None
    assert fake_writer.closed is True
    assert len(audit.events) == 1
    assert audit.events[0][2] == "connection.connector.test"
    assert "prod/servicenow" not in str(audit.events[0])

    # 5. TimeoutError / ConnectionRefusedError / ssl.SSLError / DNS gaierror
    # return 200 unreachable with plain-language error.
    for exc_factory in (
        lambda: TimeoutError("timed out"),
        lambda: ConnectionRefusedError("connection refused"),
        lambda: ssl.SSLError("CERTIFICATE_VERIFY_FAILED"),
    ):
        with (
            patch("socket.getaddrinfo") as mock_dns,
            patch("asyncio.open_connection", side_effect=exc_factory()),
        ):
            mock_dns.return_value = [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
            ]
            fail_resp = op_client.post(
                "/api/v1/connections/connectors/test",
                headers=headers,
                json={
                    "kind": "dynatrace",
                    "base_url": "https://dt.example.com",
                },
            )
        assert fail_resp.status_code == 200
        fail_body = fail_resp.json()
        assert fail_body["status"] == "unreachable"
        assert isinstance(fail_body["error"], str) and len(fail_body["error"]) > 0
        assert "Traceback" not in fail_body["error"]

    with patch("socket.getaddrinfo", side_effect=socket.gaierror("Name or service not known")):
        dns_resp = op_client.post(
            "/api/v1/connections/connectors/test",
            headers=headers,
            json={
                "kind": "ssh",
                "base_url": "ssh://missing.invalid",
                "allow_private": True,
            },
        )
    assert dns_resp.status_code == 200
    dns_body = dns_resp.json()
    assert dns_body["status"] == "unreachable"
    assert "resolve" in dns_body["error"].lower()
    assert "Traceback" not in dns_body["error"]


def test_connector_sync_logs_and_health() -> None:
    client, _, _ = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    with patch("socket.getaddrinfo") as mock_dns:
        mock_dns.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ]
        created = client.post(
            "/api/v1/connections/connectors",
            headers=headers,
            json={
                "kind": "servicenow",
                "name": "sn-logs",
                "base_url": "https://servicenow.example.com",
                "secret_ref": "vault://kv/sn-logs",
                "poll_interval_sec": 120,
            },
        )
    assert created.status_code == 201
    cid = created.json()["id"]
    assert created.json()["poll_interval_sec"] == 120

    sync_resp = client.post(f"/api/v1/connections/connectors/{cid}/sync", headers=headers)
    assert sync_resp.status_code == 200
    assert sync_resp.json()["status"] == "healthy"
    assert sync_resp.json()["items_synced"] == 0
    assert sync_resp.json()["last_sync_at"] is not None

    logs_resp = client.get(f"/api/v1/connections/connectors/{cid}/logs", headers=headers)
    assert logs_resp.status_code == 200
    logs = logs_resp.json()["logs"]
    assert len(logs) == 1
    assert logs[0]["status"] == "healthy"
    assert logs[0]["items_synced"] == 0

    missing_logs = client.get(f"/api/v1/connections/connectors/{uuid4()}/logs", headers=headers)
    assert missing_logs.status_code == 404


def test_secret_ref_rotation_and_listing() -> None:
    client, _, audit = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    with patch("socket.getaddrinfo") as mock_dns:
        mock_dns.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ]
        created = client.post(
            "/api/v1/connections/connectors",
            headers=headers,
            json={
                "kind": "dynatrace",
                "name": "dt-rotate",
                "base_url": "https://dynatrace.example.com",
                "secret_ref": "vault://kv/dt-old",
            },
        )
    assert created.status_code == 201
    cid = created.json()["id"]

    # Reject inline secrets on rotate
    for bad_secret in ("Bearer supersecrettoken", "-----BEGIN RSA PRIVATE KEY-----"):
        bad_resp = client.post(
            "/api/v1/connections/secrets/rotate",
            headers=headers,
            json={
                "resource_type": "connector",
                "resource_id": cid,
                "new_secret_ref": bad_secret,
            },
        )
        assert bad_resp.status_code == 422

    rotate_resp = client.post(
        "/api/v1/connections/secrets/rotate",
        headers=headers,
        json={
            "resource_type": "connector",
            "resource_id": cid,
            "new_secret_ref": "env:ZENVORA_DT_TOKEN_V2",
        },
    )
    assert rotate_resp.status_code == 200
    assert rotate_resp.json()["has_secret"] is True
    assert rotate_resp.json()["secret_ref"] == "env:ZENVORA_DT_TOKEN_V2"

    refs_resp = client.get("/api/v1/connections/secrets/refs", headers=headers)
    assert refs_resp.status_code == 200
    assert refs_resp.json()["refs"] == ["env:ZENVORA_DT_TOKEN_V2"]

    rotate_events = [e for e in audit.events if e[2] == "connection.secret.rotate"]
    assert len(rotate_events) == 1
    assert rotate_events[0][5] == {"old_ref_set": True, "new_ref_set": True}
    assert "ZENVORA_DT_TOKEN_V2" not in str(rotate_events[0])


def test_retention_policy_rbac_and_persistence() -> None:
    headers = {"Authorization": "Bearer valid-token"}

    viewer_client, _, _ = _make_client("viewer")
    get_default = viewer_client.get("/api/v1/connections/retention", headers=headers)
    assert get_default.status_code == 200
    assert get_default.json()["metrics_raw_days"] == 30

    assert (
        viewer_client.put(
            "/api/v1/connections/retention",
            headers=headers,
            json={"metrics_raw_days": 60},
        ).status_code
        == 403
    )

    op_client, _, _ = _make_client("operator")
    assert (
        op_client.put(
            "/api/v1/connections/retention",
            headers=headers,
            json={"metrics_raw_days": 60},
        ).status_code
        == 403
    )

    admin_client, _, audit = _make_client("admin")
    put_resp = admin_client.put(
        "/api/v1/connections/retention",
        headers=headers,
        json={
            "metrics_raw_days": 90,
            "metrics_rollup_days": 730,
            "logs_days": 45,
            "traces_days": 21,
            "audit_days": 1095,
        },
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["metrics_raw_days"] == 90
    assert put_resp.json()["audit_days"] == 1095

    get_updated = admin_client.get("/api/v1/connections/retention", headers=headers)
    assert get_updated.status_code == 200
    assert get_updated.json()["metrics_rollup_days"] == 730

    retention_events = [e for e in audit.events if e[2] == "retention.policy.update"]
    assert len(retention_events) == 1
    assert retention_events[0][5]["metrics_raw_days"] == 90


def test_connector_untested_override_audit() -> None:
    client, _, audit = _make_client("operator")
    headers = {"Authorization": "Bearer valid-token"}

    with patch("socket.getaddrinfo") as mock_dns:
        mock_dns.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ]
        resp = client.post(
            "/api/v1/connections/connectors",
            headers=headers,
            json={
                "kind": "manageengine",
                "name": "me-override",
                "base_url": "https://me.example.com",
                "secret_ref": "vault://kv/me",
                "override_untested": True,
            },
        )
    assert resp.status_code == 201
    override_events = [e for e in audit.events if e[2] == "connection.connector.override_untested"]
    assert len(override_events) == 1
    assert override_events[0][5]["override_untested"] is True
