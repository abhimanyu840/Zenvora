"""Unit tests for Phase 50 profile-packs and autodiscovery routers and RLS migration."""

from __future__ import annotations

import pathlib
from uuid import uuid4

from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant
from app.main import create_app


def _fake_auth(permission: str):
    async def _dep() -> AuthContext:
        return AuthContext(
            tenant_id=uuid4(),
            role="admin",
            actor_id=uuid4(),
            team_permissions=frozenset([permission]),
        )

    return _dep


def test_unauthenticated_requests_fail_closed() -> None:
    app = create_app()
    client = TestClient(app)

    r1 = client.get("/api/v1/profile-packs")
    r2 = client.get("/api/v1/autodiscovery/policies")
    assert r1.status_code in (401, 403)
    assert r2.status_code in (401, 403)


def test_autodiscovery_ssrf_guard_and_staged_default_enforced() -> None:
    app = create_app()
    app.dependency_overrides[get_current_tenant] = _fake_auth("telemetry:write")
    client = TestClient(app)

    base_payload = {
        "apiVersion": "zenvora/autodiscovery-policy/v1",
        "policy_id": str(uuid4()),
        "name": "campus-snmp",
        "enabled": True,
        "site_id": "dc-east-1",
        "source_instance_id": str(uuid4()),
        "default_state": "discovered_staged",
        "auto_enroll_enabled": False,
        "ssrf_guard": {
            "dns_pinning": False,
            "block_loopback": True,
            "block_link_local": True,
            "block_multicast": True,
            "allow_redirects": False,
        },
    }
    resp_dns = client.post("/api/v1/autodiscovery/policies", json=base_payload)
    assert resp_dns.status_code == 422

    base_payload["ssrf_guard"]["dns_pinning"] = True
    base_payload["ssrf_guard"]["allow_redirects"] = True
    resp_redir = client.post("/api/v1/autodiscovery/policies", json=base_payload)
    assert resp_redir.status_code == 422

    base_payload["ssrf_guard"]["allow_redirects"] = False
    base_payload["default_state"] = "active"
    base_payload["auto_enroll_enabled"] = False
    resp_active = client.post("/api/v1/autodiscovery/policies", json=base_payload)
    assert resp_active.status_code == 422


def test_profile_pack_bounds_and_secret_ref_enforced() -> None:
    app = create_app()
    app.dependency_overrides[get_current_tenant] = _fake_auth("telemetry:write")
    client = TestClient(app)

    bad_cel = {
        "apiVersion": "zenvora/universal-profile-pack/v1",
        "pack_id": "cisco.iosxe.switch",
        "version": "1.0.0",
        "vendor": "Cisco",
        "product": "IOS-XE",
        "domain": "network",
        "protocols": ["snmp"],
        "cel_cost_limit": 10001,
        "signature": {
            "algorithm": "ed25519",
            "key_id": "k1",
            "content_sha256": "a" * 64,
        },
    }
    assert client.post("/api/v1/profile-packs", json=bad_cel).status_code == 422

    bad_key = {
        **bad_cel,
        "cel_cost_limit": 10000,
        "signature": {"algorithm": "ed25519", "key_id": "", "content_sha256": "a" * 64},
    }
    assert client.post("/api/v1/profile-packs", json=bad_key).status_code == 422

    bad_secret = {**bad_cel, "cel_cost_limit": 10000, "auth": {"secret_ref": "../secret"}}
    assert client.post("/api/v1/profile-packs", json=bad_secret).status_code == 422


def test_migration_00022_rls_and_grants() -> None:
    repo_root = pathlib.Path(__file__).resolve().parents[2]
    sql = (
        repo_root
        / "storage"
        / "postgres"
        / "migrations"
        / "00022_phase50_profile_packs_autodiscovery.sql"
    ).read_text(encoding="utf-8")
    tables = [
        "universal_profile_packs",
        "autodiscovery_policies",
        "autodiscovery_runs",
        "discovered_entities_staged",
    ]
    for t in tables:
        assert f"CREATE TABLE IF NOT EXISTS {t}" in sql
        assert f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY" in sql
        assert f"ALTER TABLE {t} FORCE ROW LEVEL SECURITY" in sql
        assert f"{t}_tenant_isolation" in sql
        assert "TO zenvora_app" in sql
