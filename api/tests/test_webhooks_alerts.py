"""FastAPI TestClient tests for Phase 52 inbound alert webhooks and open-box correlation API."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from ai.correlation.models import default_open_box_policy
from ai.correlation.normalizers import SUPPORTED_SOURCE_TYPES
from fastapi.testclient import TestClient

from app.audit import AuditLogger
from app.auth import AuthContext, get_token_verifier
from app.main import create_app
from app.routers import correlation_policies as cp_router
from app.routers import webhooks_alerts as wh_router

TENANT_A = UUID("00000000-0000-0000-0000-000000000001")
TENANT_SPOOF = UUID("99999999-9999-9999-9999-999999999999")
SOURCE_INST_A = UUID("11111111-1111-1111-1111-111111111111")
ENDPOINT_ID = UUID("22222222-2222-2222-2222-222222222222")

ADMIN_TOKEN = "zenvora_admin_token_test"
VIEWER_TOKEN = "zenvora_viewer_token_test"
ADMIN_HASH = hashlib.sha256(ADMIN_TOKEN.encode("utf-8")).hexdigest()
VIEWER_HASH = hashlib.sha256(VIEWER_TOKEN.encode("utf-8")).hexdigest()


class FakeTokenVerifier:
    async def verify_token(self, token_hash: str) -> AuthContext | None:
        if token_hash == ADMIN_HASH:
            return AuthContext(tenant_id=TENANT_A, actor_id=uuid4(), role="admin")
        if token_hash == VIEWER_HASH:
            return AuthContext(tenant_id=TENANT_A, actor_id=uuid4(), role="viewer")
        return None


class NoopAuditLogger(AuditLogger):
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
        self.entries.append(
            {
                "tenant_id": tenant_id,
                "actor_id": actor_id,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata,
            }
        )
        return "0"


@pytest.fixture()
def client() -> TestClient:
    app = create_app()
    app.dependency_overrides[get_token_verifier] = lambda: FakeTokenVerifier()
    from app.audit import get_audit_logger

    audit = NoopAuditLogger()
    app.dependency_overrides[get_audit_logger] = lambda: audit
    return TestClient(app)


def _auth_headers(token: str = ADMIN_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _endpoint_record(
    *,
    auth_mode: str = "hmac_sha256",
    secret_ref: str = "env:ZENVORA_TEST_WH_SECRET",
    enabled: bool = True,
    source_type: str = "generic_json",
) -> dict[str, Any]:
    return {
        "tenant_id": TENANT_A,
        "source_instance_id": SOURCE_INST_A,
        "source_type": source_type,
        "auth_mode": auth_mode,
        "secret_ref": secret_ref,
        "enabled": enabled,
        "allowed_ips": [],
        "auto_resolve_incident": True,
    }


# ---------------------------------------------------------------------------
# 1. Inbound Webhook Ingestion: Auth, Replay, Size Cap, Disabled, Spoof
# ---------------------------------------------------------------------------


def test_webhook_hmac_valid_invalid_and_replay_window(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ZENVORA_TEST_WH_SECRET", "top-secret-hmac-key")
    monkeypatch.setattr(
        wh_router,
        "_resolve_endpoint_sync",
        lambda dsn, eid: _endpoint_record(auth_mode="hmac_sha256"),
    )
    monkeypatch.setattr(
        wh_router,
        "_ingest_webhook_sync",
        lambda dsn, tid, items, auto_res: [
            {
                "alert_event_id": str(uuid4()),
                "status": items[0].status,
                "incident_id": str(uuid4()),
                "suppressed": False,
                "dedup_count": 1,
            }
        ],
    )

    body_dict = {
        "external_alert_id": "ext-hmac-1",
        "title": "CPU high",
        "status": "firing",
        "severity": "critical",
        "host_id": "web-01",
    }
    raw_body = json.dumps(body_dict).encode("utf-8")
    now_ts = str(int(datetime.now(UTC).timestamp()))
    signed_payload = f"{now_ts}.".encode() + raw_body
    sig = hmac.new(b"top-secret-hmac-key", signed_payload, hashlib.sha256).hexdigest()

    resp = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-Zenvora-Timestamp": now_ts,
            "X-Zenvora-Signature-256": f"sha256={sig}",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["processed_count"] == 1
    assert resp.json()["tenant_id"] == str(TENANT_A)

    # Invalid signature -> 401
    bad_resp = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-Zenvora-Timestamp": now_ts,
            "X-Zenvora-Signature-256": "sha256=deadbeef",
        },
    )
    assert bad_resp.status_code == 401

    # Expired timestamp (>300s replay window) -> 401
    old_ts = str(int((datetime.now(UTC) - timedelta(seconds=600)).timestamp()))
    old_sig = hmac.new(
        b"top-secret-hmac-key", f"{old_ts}.".encode() + raw_body, hashlib.sha256
    ).hexdigest()
    replay_resp = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-Zenvora-Timestamp": old_ts,
            "X-Zenvora-Signature-256": f"sha256={old_sig}",
        },
    )
    assert replay_resp.status_code == 401


def test_webhook_bearer_and_basic_auth(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ZENVORA_TEST_WH_SECRET", "bearer-secret-123")
    monkeypatch.setattr(
        wh_router,
        "_ingest_webhook_sync",
        lambda dsn, tid, items, auto_res: [
            {
                "alert_event_id": str(uuid4()),
                "status": "firing",
                "incident_id": None,
                "suppressed": False,
                "dedup_count": 1,
            }
        ],
    )
    payload = {"external_alert_id": "ext-auth-1", "title": "Auth test", "severity": "warning"}

    monkeypatch.setattr(
        wh_router,
        "_resolve_endpoint_sync",
        lambda dsn, eid: _endpoint_record(auth_mode="bearer"),
    )
    r_bearer = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        json=payload,
        headers={"Authorization": "Bearer bearer-secret-123"},
    )
    assert r_bearer.status_code == 200

    monkeypatch.setenv("ZENVORA_TEST_WH_SECRET", "user1:pass1")
    monkeypatch.setattr(
        wh_router,
        "_resolve_endpoint_sync",
        lambda dsn, eid: _endpoint_record(auth_mode="basic"),
    )
    creds = base64.b64encode(b"user1:pass1").decode("ascii")
    r_basic = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        json=payload,
        headers={"Authorization": f"Basic {creds}"},
    )
    assert r_basic.status_code == 200


def test_webhook_size_cap_413_disabled_403_and_tenant_spoof_403(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ZENVORA_TEST_WH_SECRET", "bearer-secret-123")

    # > 1 MiB body -> 413
    oversized = b"x" * (1_048_576 + 10)
    r_413 = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        content=oversized,
        headers={"Content-Type": "application/json"},
    )
    assert r_413.status_code == 413

    # Disabled endpoint -> 403
    monkeypatch.setattr(
        wh_router,
        "_resolve_endpoint_sync",
        lambda dsn, eid: _endpoint_record(auth_mode="bearer", enabled=False),
    )
    r_disabled = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        json={"external_alert_id": "e1", "title": "t"},
        headers={"Authorization": "Bearer bearer-secret-123"},
    )
    assert r_disabled.status_code == 403

    # Mismatched payload tenant_id spoofing -> 403
    monkeypatch.setattr(
        wh_router,
        "_resolve_endpoint_sync",
        lambda dsn, eid: _endpoint_record(auth_mode="bearer", enabled=True),
    )
    r_spoof = client.post(
        f"/api/v1/webhooks/alerts/generic_json/{ENDPOINT_ID}",
        json={
            "tenant_id": str(TENANT_SPOOF),
            "external_alert_id": "e1",
            "title": "Spoofed tenant",
        },
        headers={"Authorization": "Bearer bearer-secret-123"},
    )
    assert r_spoof.status_code == 403


# ---------------------------------------------------------------------------
# 2. Catalog, Endpoints CRUD, validate_secret_ref & RBAC
# ---------------------------------------------------------------------------


def test_webhook_catalog_and_endpoints_crud_secret_ref_and_rbac(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    cat_resp = client.get("/api/v1/webhooks/alerts/catalog", headers=_auth_headers())
    assert cat_resp.status_code == 200
    data = cat_resp.json()
    assert data["supported_source_types"] == list(SUPPORTED_SOURCE_TYPES)
    assert len(data["templates"]) == 8

    # Viewer cannot create endpoint -> 403
    r_viewer = client.post(
        "/api/v1/webhooks/alerts/endpoints",
        json={
            "source_instance_id": str(SOURCE_INST_A),
            "source_type": "datadog",
            "name": "DD prod",
            "auth_mode": "hmac_sha256",
            "secret_ref": "env:ZENVORA_DD_SECRET",
        },
        headers=_auth_headers(VIEWER_TOKEN),
    )
    assert r_viewer.status_code == 403

    # Inline plaintext secret rejected -> 422
    r_plaintext = client.post(
        "/api/v1/webhooks/alerts/endpoints",
        json={
            "source_instance_id": str(SOURCE_INST_A),
            "source_type": "datadog",
            "name": "DD prod",
            "auth_mode": "hmac_sha256",
            "secret_ref": "my-raw-plaintext-secret",
        },
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_plaintext.status_code == 422

    created_ep = {
        "id": str(ENDPOINT_ID),
        "tenant_id": str(TENANT_A),
        "source_instance_id": str(SOURCE_INST_A),
        "source_type": "datadog",
        "name": "DD prod",
        "auth_mode": "hmac_sha256",
        "secret_ref": "vault://secret/data/zenvora/dd#secret",
        "enabled": True,
        "allowed_ips": [],
        "auto_resolve_incident": True,
        "created_at": datetime.now(UTC).isoformat(),
        "updated_at": datetime.now(UTC).isoformat(),
    }
    monkeypatch.setattr(wh_router, "_create_endpoint_sync", lambda dsn, tid, body: created_ep)
    monkeypatch.setattr(wh_router, "_list_endpoints_sync", lambda dsn, tid: [created_ep])
    monkeypatch.setattr(
        wh_router,
        "_update_endpoint_sync",
        lambda dsn, tid, eid, body: {**created_ep, "enabled": False},
    )
    monkeypatch.setattr(wh_router, "_delete_endpoint_sync", lambda dsn, tid, eid: True)

    r_create = client.post(
        "/api/v1/webhooks/alerts/endpoints",
        json={
            "source_instance_id": str(SOURCE_INST_A),
            "source_type": "datadog",
            "name": "DD prod",
            "auth_mode": "hmac_sha256",
            "secret_ref": "vault://secret/data/zenvora/dd#secret",
        },
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_create.status_code == 201
    assert r_create.json()["secret_ref"].startswith("vault://")

    r_list = client.get("/api/v1/webhooks/alerts/endpoints", headers=_auth_headers(VIEWER_TOKEN))
    assert r_list.status_code == 200
    assert len(r_list.json()["items"]) == 1

    r_patch = client.patch(
        f"/api/v1/webhooks/alerts/endpoints/{ENDPOINT_ID}",
        json={"enabled": False},
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["enabled"] is False

    r_del = client.delete(
        f"/api/v1/webhooks/alerts/endpoints/{ENDPOINT_ID}",
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_del.status_code == 204


# ---------------------------------------------------------------------------
# 3. Correlation Policy CRUD, Guardrails (422), Dry-Run, Events & RBAC
# ---------------------------------------------------------------------------


def test_correlation_policy_guardrails_dry_run_events_and_rbac(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    policy_dict = default_open_box_policy(TENANT_A).model_dump(mode="json")

    monkeypatch.setattr(cp_router, "_get_policy_sync", lambda dsn, tid: policy_dict)
    monkeypatch.setattr(
        cp_router,
        "_upsert_policy_sync",
        lambda dsn, tid, subj, pol: pol.model_dump(mode="json"),
    )
    monkeypatch.setattr(
        cp_router,
        "_dry_run_sync",
        lambda dsn, tid, pol_override, limit: {
            "tenant_id": tid,
            "policy_id": policy_dict["policy_id"],
            "policy_version": policy_dict["version"],
            "evaluated_count": 1,
            "outcomes": [{"created": True, "reason": "root_alert"}],
        },
    )
    ev_id = str(uuid4())
    monkeypatch.setattr(
        cp_router,
        "_list_events_sync",
        lambda dsn, tid, st, inc_id, limit, offset: {
            "tenant_id": tid,
            "total": 1,
            "limit": limit,
            "offset": offset,
            "items": [{"alert_event_id": ev_id, "status": "firing"}],
        },
    )

    r_get = client.get("/api/v1/correlation/policy", headers=_auth_headers(VIEWER_TOKEN))
    assert r_get.status_code == 200
    assert r_get.json()["audit"]["llm_enabled"] is False

    # Viewer cannot write policy -> 403
    r_viewer_put = client.put(
        "/api/v1/correlation/policy",
        json=policy_dict,
        headers=_auth_headers(VIEWER_TOKEN),
    )
    assert r_viewer_put.status_code == 403

    # llm_enabled=True -> 422
    bad_llm = {**policy_dict, "audit": {**policy_dict["audit"], "llm_enabled": True}}
    r_bad_llm = client.put(
        "/api/v1/correlation/policy",
        json=bad_llm,
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_bad_llm.status_code == 422

    # require_explanation=False -> 422
    bad_expl = {**policy_dict, "audit": {**policy_dict["audit"], "require_explanation": False}}
    r_bad_expl = client.put(
        "/api/v1/correlation/policy",
        json=bad_expl,
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_bad_expl.status_code == 422

    r_put_ok = client.put(
        "/api/v1/correlation/policy",
        json=policy_dict,
        headers=_auth_headers(ADMIN_TOKEN),
    )
    assert r_put_ok.status_code == 200

    r_dry = client.post(
        "/api/v1/correlation/policy/dry-run",
        json={"policy": policy_dict, "limit": 50},
        headers=_auth_headers(VIEWER_TOKEN),
    )
    assert r_dry.status_code == 200
    assert r_dry.json()["evaluated_count"] == 1

    r_events = client.get("/api/v1/correlation/events", headers=_auth_headers(VIEWER_TOKEN))
    assert r_events.status_code == 200
    assert r_events.json()["total"] == 1
