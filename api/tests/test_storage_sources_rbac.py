"""RBAC matrix, tenant isolation, SSRF, secret_ref, TLS, and lockout tests for storage sources."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.main import create_app
from app.rbac import ROLE_PERMISSIONS
from app.routers.storage_sources import (
    DiscoveryPreview,
    InMemoryStorageSourcesStore,
    StorageTestRequest,
    StorageTestResponse,
    get_site_collector_tester,
    get_storage_sources_store,
)

TENANT_A = uuid4()
TENANT_B = uuid4()
ACTOR_A = uuid4()
ACTOR_B = uuid4()


class _FakeTokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = {hash_bearer_token(k): v for k, v in tokens.items()}

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


class _FakeAuditLogger:
    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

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
            {
                "tenant_id": tenant_id,
                "actor_id": actor_id,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return str(uuid4())


class _FakeSiteCollectorTester:
    def __init__(self, response: StorageTestResponse | None = None) -> None:
        self.response = response or StorageTestResponse(
            error_class="ok",
            message="Connected to array",
            over_privileged_warning=True,
            discovery_preview=DiscoveryPreview(
                arrays=1,
                pools=4,
                ports=8,
                items=[{"kind": "array", "name": "pure-fa-01"}],
            ),
        )
        self.calls: list[tuple[UUID, StorageTestRequest]] = []

    async def test_connection(
        self, tenant_id: UUID, req: StorageTestRequest
    ) -> StorageTestResponse:
        self.calls.append((tenant_id, req))
        return self.response


def _build_client(
    store: InMemoryStorageSourcesStore | None = None,
    audit: _FakeAuditLogger | None = None,
    tester: _FakeSiteCollectorTester | None = None,
) -> tuple[TestClient, InMemoryStorageSourcesStore, _FakeAuditLogger, _FakeSiteCollectorTester]:
    app = create_app()
    store_inst = store or InMemoryStorageSourcesStore()
    audit_inst = audit or _FakeAuditLogger()
    tester_inst = tester or _FakeSiteCollectorTester()
    verifier = _FakeTokenVerifier(
        {
            "viewer-a": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role="viewer"),
            "operator-a": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role="operator"),
            "auditor-a": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role="auditor"),
            "admin-a": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role="admin"),
            "admin-b": AuthContext(tenant_id=TENANT_B, actor_id=ACTOR_B, role="admin"),
        }
    )
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    app.dependency_overrides[get_storage_sources_store] = lambda: store_inst
    app.dependency_overrides[get_audit_logger] = lambda: audit_inst
    app.dependency_overrides[get_site_collector_tester] = lambda: tester_inst
    return TestClient(app), store_inst, audit_inst, tester_inst


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _create_site(client: TestClient, token: str = "admin-a", name: str = "dc-east") -> str:
    resp = client.post(
        "/api/v1/storage/sites",
        headers=_headers(token),
        json={"name": name, "region": "us-east-1", "description": "Primary DC"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def _create_source(
    client: TestClient,
    site_id: str,
    token: str = "admin-a",
    name: str = "pure-01",
    endpoint_url: str = "https://10.20.30.40/api/2.0",
    allow_private: bool = True,
) -> dict[str, Any]:
    resp = client.post(
        "/api/v1/storage/sources",
        headers=_headers(token),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": name,
            "endpoint_url": endpoint_url,
            "auth_type": "bearer_static",
            "secret_ref": "vault://kv/storage/pure-01",
            "tls_mode": "verify",
            "allow_private": allow_private,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_role_permissions_matrix() -> None:
    assert "storage:read" in ROLE_PERMISSIONS["viewer"]
    assert "storage:write" not in ROLE_PERMISSIONS["viewer"]
    assert "storage:credentials" not in ROLE_PERMISSIONS["viewer"]
    assert "storage:admin" not in ROLE_PERMISSIONS["viewer"]

    assert "storage:read" in ROLE_PERMISSIONS["operator"]
    assert "storage:write" in ROLE_PERMISSIONS["operator"]
    assert "storage:credentials" not in ROLE_PERMISSIONS["operator"]
    assert "storage:admin" not in ROLE_PERMISSIONS["operator"]

    assert "storage:read" in ROLE_PERMISSIONS["auditor"]
    assert "storage:write" not in ROLE_PERMISSIONS["auditor"]
    assert "storage:credentials" not in ROLE_PERMISSIONS["auditor"]
    assert "storage:admin" not in ROLE_PERMISSIONS["auditor"]

    assert {
        "storage:read",
        "storage:write",
        "storage:credentials",
        "storage:admin",
    }.issubset(ROLE_PERMISSIONS["admin"])


@pytest.mark.parametrize(
    ("role_token", "can_write", "can_creds"),
    [
        ("viewer-a", False, False),
        ("auditor-a", False, False),
        ("operator-a", True, False),
        ("admin-a", True, True),
    ],
)
def test_endpoint_rbac_matrix_all_roles(
    role_token: str, can_write: bool, can_creds: bool
) -> None:
    client, _, _, _ = _build_client()
    site_id = _create_site(client, token="admin-a")
    src = _create_source(client, site_id, token="admin-a")
    source_id = src["id"]

    # storage:read endpoints
    assert client.get("/api/v1/storage/sites", headers=_headers(role_token)).status_code == 200
    assert client.get("/api/v1/storage/sources", headers=_headers(role_token)).status_code == 200
    assert (
        client.get(f"/api/v1/storage/sources/{source_id}", headers=_headers(role_token)).status_code
        == 200
    )

    # storage:write endpoints
    site_resp = client.post(
        "/api/v1/storage/sites",
        headers=_headers(role_token),
        json={"name": f"site-{role_token}"},
    )
    assert site_resp.status_code == (201 if can_write else 403)

    patch_resp = client.patch(
        f"/api/v1/storage/sources/{source_id}",
        headers=_headers(role_token),
        json={"description": "unused", "perf_enabled": True},
    )
    assert patch_resp.status_code == (200 if can_write else 403)

    poll_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/poll",
        headers=_headers(role_token),
    )
    assert poll_resp.status_code == (200 if can_write else 403)

    # storage:credentials endpoints
    create_resp = client.post(
        "/api/v1/storage/sources",
        headers=_headers(role_token),
        json={
            "site_id": site_id,
            "pack_id": "netapp.ontap",
            "source_level": "array",
            "name": f"ontap-{role_token}",
            "endpoint_url": "https://10.20.30.50/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/ontap",
        },
    )
    assert create_resp.status_code == (201 if can_creds else 403)

    test_resp = client.post(
        "/api/v1/storage/sources/test",
        headers=_headers(role_token),
        json={
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "endpoint_url": "https://10.20.30.40/api/2.0",
            "auth_type": "bearer_static",
            "secret_ref": "vault://kv/storage/pure-01",
            "allow_private": True,
        },
    )
    assert test_resp.status_code == (200 if can_creds else 403)

    rotate_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/credentials/rotate",
        headers=_headers(role_token),
        json={"secret_ref": "vault://kv/storage/pure-02", "note": "scheduled"},
    )
    assert rotate_resp.status_code == (200 if can_creds else 403)

    retry_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/retry",
        headers=_headers(role_token),
    )
    assert retry_resp.status_code == (200 if can_creds else 403)

    del_resp = client.delete(
        f"/api/v1/storage/sources/{source_id}",
        headers=_headers(role_token),
    )
    assert del_resp.status_code == (200 if can_write else 403)


def test_cross_tenant_isolation() -> None:
    client, _, _, _ = _build_client()
    site_a = _create_site(client, token="admin-a", name="tenant-a-site")
    src_a = _create_source(client, site_a, token="admin-a", name="tenant-a-src")
    src_id = src_a["id"]

    # Tenant B cannot see Tenant A's sites or sources
    assert (
        client.get("/api/v1/storage/sites", headers=_headers("admin-b")).json()["sites"]
        == []
    )
    assert (
        client.get("/api/v1/storage/sources", headers=_headers("admin-b")).json()["sources"]
        == []
    )

    # Tenant B cannot create a source referencing Tenant A's site
    bad_create = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin-b"),
        json={
            "site_id": site_a,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": "cross-tenant",
            "endpoint_url": "https://10.20.30.40/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/x",
        },
    )
    assert bad_create.status_code == 404

    # Tenant B cannot get, patch, poll, rotate, retry, or delete Tenant A's source
    assert (
        client.get(f"/api/v1/storage/sources/{src_id}", headers=_headers("admin-b")).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/v1/storage/sources/{src_id}",
            headers=_headers("admin-b"),
            json={"name": "hijacked"},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/storage/sources/{src_id}/poll", headers=_headers("admin-b")
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/storage/sources/{src_id}/credentials/rotate",
            headers=_headers("admin-b"),
            json={"secret_ref": "vault://kv/storage/new"},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/storage/sources/{src_id}/retry", headers=_headers("admin-b")
        ).status_code
        == 404
    )
    assert (
        client.delete(
            f"/api/v1/storage/sources/{src_id}", headers=_headers("admin-b")
        ).status_code
        == 404
    )


def test_secret_ref_and_url_userinfo_rejected() -> None:
    client, _, _, _ = _build_client()
    site_id = _create_site(client, token="admin-a")

    for bad_secret in ("plaintext-password", "sk-secret123", "password=hunter2", "vault://kv/../oops"):
        resp = client.post(
            "/api/v1/storage/sources",
            headers=_headers("admin-a"),
            json={
                "site_id": site_id,
                "pack_id": "pure.flasharray",
                "source_level": "array",
                "name": "bad-secret",
                "endpoint_url": "https://10.20.30.40/api",
                "auth_type": "basic",
                "secret_ref": bad_secret,
            },
        )
        assert resp.status_code == 422, f"Expected 422 for secret_ref={bad_secret!r}"

    userinfo_resp = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin-a"),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": "bad-url",
            "endpoint_url": "https://admin:hunter2@10.20.30.40/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/pure-01",
        },
    )
    assert userinfo_resp.status_code == 422

    test_userinfo_resp = client.post(
        "/api/v1/storage/sources/test",
        headers=_headers("admin-a"),
        json={
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "endpoint_url": "https://admin:hunter2@10.20.30.40/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/pure-01",
        },
    )
    assert test_userinfo_resp.status_code == 422


def test_ssrf_blocks_loopback_and_metadata() -> None:
    client, _, _, _ = _build_client()
    site_id = _create_site(client, token="admin-a")

    # Loopback blocked when allow_private=False
    loopback_resp = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin-a"),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": "loopback",
            "endpoint_url": "https://127.0.0.1/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/pure-01",
            "allow_private": False,
        },
    )
    assert loopback_resp.status_code == 422

    # Metadata endpoint always blocked, even when allow_private=True
    for allow_priv in (False, True):
        meta_resp = client.post(
            "/api/v1/storage/sources/test",
            headers=_headers("admin-a"),
            json={
                "pack_id": "pure.flasharray",
                "source_level": "array",
                "endpoint_url": "http://169.254.169.254/latest/meta-data/",
                "auth_type": "none",
                "allow_private": allow_priv,
            },
        )
        assert meta_resp.status_code == 422


def test_insecure_expiring_tls_requires_reason_and_future_expiry() -> None:
    client, _, _, _ = _build_client()
    site_id = _create_site(client, token="admin-a")

    # Missing reason & expiry
    r1 = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin-a"),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": "tls-missing",
            "endpoint_url": "https://10.20.30.40/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/pure-01",
            "tls_mode": "insecure_expiring",
        },
    )
    assert r1.status_code == 422

    # Past expiry
    r2 = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin-a"),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": "tls-past",
            "endpoint_url": "https://10.20.30.40/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/pure-01",
            "tls_mode": "insecure_expiring",
            "tls_insecure_reason": "Lab self-signed cert",
            "tls_insecure_expires_at": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        },
    )
    assert r2.status_code == 422

    # Valid future expiry + reason
    r3 = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin-a"),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "name": "tls-valid",
            "endpoint_url": "https://10.20.30.40/api",
            "auth_type": "basic",
            "secret_ref": "vault://kv/storage/pure-01",
            "tls_mode": "insecure_expiring",
            "tls_insecure_reason": "Lab cert pending CA issuance",
            "tls_insecure_expires_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        },
    )
    assert r3.status_code == 201


def test_test_connection_preview_and_lockout_lifecycle_with_audit() -> None:
    tester = _FakeSiteCollectorTester(
        response=StorageTestResponse(
            error_class="ok",
            message="Discovered 1 array",
            over_privileged_warning=True,
            discovery_preview=DiscoveryPreview(
                arrays=1, pools=3, ports=12, items=[{"name": "fa-01"}]
            ),
        )
    )
    client, store, audit, _ = _build_client(tester=tester)
    site_id = _create_site(client, token="admin-a")
    src = _create_source(client, site_id, token="admin-a")
    source_id = src["id"]

    # Test connection returns classification, over-privileged warning, and preview
    test_resp = client.post(
        "/api/v1/storage/sources/test",
        headers=_headers("admin-a"),
        json={
            "site_id": site_id,
            "pack_id": "pure.flasharray",
            "source_level": "array",
            "endpoint_url": "https://10.20.30.40/api",
            "auth_type": "bearer_static",
            "secret_ref": "vault://kv/storage/pure-01",
        },
    )
    assert test_resp.status_code == 200
    body = test_resp.json()
    assert body["error_class"] == "ok"
    assert body["over_privileged_warning"] is True
    assert body["discovery_preview"]["arrays"] == 1
    assert body["discovery_preview"]["pools"] == 3
    assert body["discovery_preview"]["ports"] == 12

    # 3 consecutive auth failures trigger credential_error lockout
    src_uuid = UUID(source_id)
    store.record_auth_failure(TENANT_A, src_uuid)
    store.record_auth_failure(TENANT_A, src_uuid)
    locked = store.record_auth_failure(TENANT_A, src_uuid)
    assert locked is not None
    assert locked["consecutive_auth_failures"] == 3
    assert locked["poll_state"] == "credential_error"

    # Poll blocked with 409 while locked out
    blocked_poll = client.post(
        f"/api/v1/storage/sources/{source_id}/poll",
        headers=_headers("operator-a"),
    )
    assert blocked_poll.status_code == 409

    # Rotate clears lockout and restores polling eligibility
    rotate_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/credentials/rotate",
        headers=_headers("admin-a"),
        json={"secret_ref": "vault://kv/storage/pure-01-v2", "note": "rotated after lockout"},
    )
    assert rotate_resp.status_code == 200
    rotated = rotate_resp.json()
    assert rotated["consecutive_auth_failures"] == 0
    assert rotated["poll_state"] == "pending"
    assert rotated["secret_ref"] == "vault://kv/storage/pure-01-v2"
    assert rotated["credential_rotated_at"] is not None

    ok_poll = client.post(
        f"/api/v1/storage/sources/{source_id}/poll",
        headers=_headers("operator-a"),
    )
    assert ok_poll.status_code == 200
    assert ok_poll.json()["poll_state"] == "healthy"

    # Lock out again, then clear via retry
    for _ in range(3):
        store.record_auth_failure(TENANT_A, src_uuid)
    assert (
        client.post(
            f"/api/v1/storage/sources/{source_id}/poll",
            headers=_headers("operator-a"),
        ).status_code
        == 409
    )
    retry_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/retry",
        headers=_headers("admin-a"),
    )
    assert retry_resp.status_code == 200
    assert retry_resp.json()["consecutive_auth_failures"] == 0
    assert retry_resp.json()["poll_state"] == "pending"

    # Verify audit events emitted and contain no secret_ref values
    actions = [ev["action"] for ev in audit.events]
    assert "storage.site.create" in actions
    assert "storage.source.create" in actions
    assert "storage.source.test" in actions
    assert "storage.source.credentials_rotate" in actions
    assert "storage.source.poll" in actions
    assert "storage.source.retry" in actions
    for ev in audit.events:
        serialized = str(ev["metadata"])
        assert "vault://kv/storage/" not in serialized
