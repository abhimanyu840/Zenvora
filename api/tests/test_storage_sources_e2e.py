"""E2E tests for storage onboarding, credential lifecycle, and bulk CSV import (ST-20..ST-25)."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.main import create_app
from app.routers.storage_sources import (
    DiscoveryPreview,
    InMemoryStorageSourcesStore,
    StorageTestRequest,
    StorageTestResponse,
    get_site_collector_tester,
    get_storage_sources_store,
)

TENANT_ID = uuid4()
ACTOR_ID = uuid4()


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


class _SequenceSiteCollectorTester:
    def __init__(self, responses: list[StorageTestResponse]) -> None:
        self._responses = list(responses)
        self.calls: list[tuple[UUID, StorageTestRequest]] = []

    async def test_connection(
        self, tenant_id: UUID, req: StorageTestRequest
    ) -> StorageTestResponse:
        self.calls.append((tenant_id, req))
        if self._responses:
            return self._responses.pop(0)
        return StorageTestResponse(error_class="ok", message="OK")


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_storage_sources_onboarding_and_lifecycle_e2e() -> None:
    app = create_app()
    store = InMemoryStorageSourcesStore()
    audit = _FakeAuditLogger()
    tester = _SequenceSiteCollectorTester(
        [
            StorageTestResponse(
                error_class="bad_credentials",
                message="Invalid username or password for array REST API",
            ),
            StorageTestResponse(
                error_class="tls_trust",
                message="Untrusted self-signed array certificate",
            ),
            StorageTestResponse(
                error_class="ok",
                message="Connected to Hitachi VSP 5600",
                over_privileged_warning=True,
                discovery_preview=DiscoveryPreview(
                    arrays=1,
                    pools=3,
                    ports=12,
                    items=[
                        {"kind": "array", "name": "vsp-5600-01"},
                        {"kind": "pool", "name": "pool-nvme-01"},
                    ],
                ),
            ),
        ]
    )
    verifier = _FakeTokenVerifier(
        {
            "operator": AuthContext(tenant_id=TENANT_ID, actor_id=ACTOR_ID, role="operator"),
            "admin": AuthContext(tenant_id=TENANT_ID, actor_id=ACTOR_ID, role="admin"),
        }
    )

    app.dependency_overrides[get_token_verifier] = lambda: verifier
    app.dependency_overrides[get_storage_sources_store] = lambda: store
    app.dependency_overrides[get_audit_logger] = lambda: audit
    app.dependency_overrides[get_site_collector_tester] = lambda: tester

    client = TestClient(app)

    # 1. Site creation -> test connection sequence (bad_credentials, tls_trust, ok + discovery)
    site_resp = client.post(
        "/api/v1/storage/sites",
        headers=_headers("admin"),
        json={"name": "dc-east", "region": "us-east-1", "description": "Primary DC"},
    )
    assert site_resp.status_code == 201
    site_id = site_resp.json()["id"]

    test_payload = {
        "site_id": site_id,
        "pack_id": "hitachi-configuration-manager",
        "source_level": "array",
        "endpoint_url": "https://10.20.30.40/ConfigurationManager",
        "auth_type": "session_login",
        "secret_ref": "vault://kv/storage/vsp-01",
        "tls_mode": "verify",
        "allow_private": True,
    }

    r_bad_creds = client.post(
        "/api/v1/storage/sources/test", headers=_headers("admin"), json=test_payload
    )
    assert r_bad_creds.status_code == 200
    assert r_bad_creds.json()["error_class"] == "bad_credentials"

    r_tls = client.post(
        "/api/v1/storage/sources/test", headers=_headers("admin"), json=test_payload
    )
    assert r_tls.status_code == 200
    assert r_tls.json()["error_class"] == "tls_trust"

    r_ok = client.post(
        "/api/v1/storage/sources/test", headers=_headers("admin"), json=test_payload
    )
    assert r_ok.status_code == 200
    ok_body = r_ok.json()
    assert ok_body["error_class"] == "ok"
    assert ok_body["over_privileged_warning"] is True
    assert ok_body["discovery_preview"]["arrays"] == 1
    assert ok_body["discovery_preview"]["pools"] == 3
    assert ok_body["discovery_preview"]["ports"] == 12
    assert len(ok_body["discovery_preview"]["items"]) == 2

    # 2. Source creation -> poll -> 3 consecutive auth failures -> lockout blocks poll (409)
    create_resp = client.post(
        "/api/v1/storage/sources",
        headers=_headers("admin"),
        json={
            **test_payload,
            "name": "vsp-5600-01",
            "inventory_interval_sec": 900,
            "capacity_interval_sec": 300,
            "perf_interval_sec": 60,
            "perf_enabled": False,
        },
    )
    assert create_resp.status_code == 201
    source_id = create_resp.json()["id"]
    assert create_resp.json()["poll_state"] == "pending"

    poll_ok = client.post(
        f"/api/v1/storage/sources/{source_id}/poll", headers=_headers("operator")
    )
    assert poll_ok.status_code == 200
    assert poll_ok.json()["poll_state"] == "healthy"

    for _ in range(3):
        store.record_auth_failure(TENANT_ID, UUID(source_id))

    locked_get = client.get(
        f"/api/v1/storage/sources/{source_id}", headers=_headers("operator")
    )
    assert locked_get.status_code == 200
    assert locked_get.json()["poll_state"] == "credential_error"
    assert locked_get.json()["consecutive_auth_failures"] == 3

    poll_locked = client.post(
        f"/api/v1/storage/sources/{source_id}/poll", headers=_headers("operator")
    )
    assert poll_locked.status_code == 409

    # 3. Credential rotate + retry clears lockout and poll succeeds
    rotate_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/credentials/rotate",
        headers=_headers("admin"),
        json={"secret_ref": "vault://kv/storage/vsp-01-v2", "note": "Rotated key"},
    )
    assert rotate_resp.status_code == 200
    assert rotate_resp.json()["secret_ref"] == "vault://kv/storage/vsp-01-v2"
    assert rotate_resp.json()["consecutive_auth_failures"] == 0
    assert rotate_resp.json()["poll_state"] == "pending"

    retry_resp = client.post(
        f"/api/v1/storage/sources/{source_id}/retry", headers=_headers("admin")
    )
    assert retry_resp.status_code == 200
    assert retry_resp.json()["poll_state"] == "pending"

    poll_recovered = client.post(
        f"/api/v1/storage/sources/{source_id}/poll", headers=_headers("operator")
    )
    assert poll_recovered.status_code == 200
    assert poll_recovered.json()["poll_state"] == "healthy"

    # 4. Bulk CSV dry-run (with error row) -> fixed CSV apply -> sources listed -> audit check
    # Operator lacks storage:credentials permission
    forbidden_csv = client.post(
        "/api/v1/storage/sources/import-csv",
        headers=_headers("operator"),
        json={"csv_text": "name,site,pack_id,endpoint_url,auth_type,secret_ref\n", "dry_run": True},
    )
    assert forbidden_csv.status_code == 403

    bad_csv = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref,allow_private\n"
        "ontap-01,dc-west,netapp-ontap,https://10.20.40.10/api,basic,vault://kv/storage/ontap-01,true\n"
        "bad-row,dc-west,netapp-ontap,https://10.20.40.11/api,basic,,true\n"
    )
    dry_resp = client.post(
        "/api/v1/storage/sources/import-csv",
        headers=_headers("admin"),
        json={"csv_text": bad_csv},
    )
    assert dry_resp.status_code == 200
    dry_body = dry_resp.json()
    assert dry_body["dry_run"] is True
    assert dry_body["total_rows"] == 2
    assert len(dry_body["valid_rows"]) == 1
    assert len(dry_body["errors"]) == 1
    assert dry_body["errors"][0]["row"] == 2
    assert dry_body["errors"][0]["field"] == "secret_ref"
    assert dry_body["imported_count"] == 0

    # Ensure dry-run did not create dc-west or ontap-01
    sites_before = client.get("/api/v1/storage/sites", headers=_headers("operator")).json()["sites"]
    assert [s["name"] for s in sites_before] == ["dc-east"]

    fixed_csv = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref,allow_private\n"
        "ontap-01,dc-west,netapp-ontap,https://10.20.40.10/api,basic,vault://kv/storage/ontap-01,true\n"
        "powerstore-01,dc-east,dell-powerstore,https://10.20.40.11/api/rest,basic,vault://kv/storage/ps-01,true\n"
    )
    apply_resp = client.post(
        "/api/v1/storage/sources/import-csv",
        headers=_headers("admin"),
        json={"csv": fixed_csv, "dry_run": False},
    )
    assert apply_resp.status_code == 200
    apply_body = apply_resp.json()
    assert apply_body["dry_run"] is False
    assert apply_body["errors"] == []
    assert apply_body["imported_count"] == 2

    sources_resp = client.get("/api/v1/storage/sources", headers=_headers("operator"))
    all_sources = sources_resp.json()["sources"]
    assert {s["name"] for s in all_sources} == {"vsp-5600-01", "ontap-01", "powerstore-01"}

    all_sites = client.get("/api/v1/storage/sites", headers=_headers("operator")).json()["sites"]
    assert {s["name"] for s in all_sites} == {"dc-east", "dc-west"}

    actions = [ev["action"] for ev in audit.events]
    assert "storage.site.create" in actions
    assert "storage.source.test" in actions
    assert "storage.source.create" in actions
    assert "storage.source.poll" in actions
    assert "storage.source.credentials_rotate" in actions
    assert "storage.source.retry" in actions
    assert "storage.source.bulk_import_dry_run" in actions
    assert "storage.source.bulk_import" in actions

    audit_serialized = json.dumps(audit.events, default=str)
    assert "password" not in audit_serialized.lower()
    assert "hunter2" not in audit_serialized
    assert "vault://kv/" not in audit_serialized
