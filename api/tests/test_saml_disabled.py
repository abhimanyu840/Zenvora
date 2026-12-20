"""SEC-10a: Verify hand-rolled SAML is disabled by default behind ZENVORA_SAML_ENABLED."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant, get_saml_verifier
from app.config import get_settings
from app.main import app


def test_saml_disabled_by_default_in_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ZENVORA_SAML_ENABLED", raising=False)
    assert get_settings().saml_enabled is False


def test_saml_exchange_returns_503_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ZENVORA_SAML_ENABLED", raising=False)
    app.dependency_overrides[get_saml_verifier] = lambda: object()
    try:
        client = TestClient(app)
        resp = client.post(
            "/api/v1/sso/saml/exchange",
            json={"saml_response_b64": "dGVzdA=="},
        )
        assert resp.status_code == 503
        assert "disabled" in resp.json()["detail"].lower()
    finally:
        app.dependency_overrides.clear()


def test_saml_header_rejected_with_503_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ZENVORA_SAML_ENABLED", raising=False)
    app.dependency_overrides[get_saml_verifier] = lambda: object()
    try:
        client = TestClient(app)
        resp = client.get(
            "/api/v1/sso/providers",
            headers={"X-SAML-Assertion": "dGVzdA=="},
        )
        assert resp.status_code == 503
        assert "disabled" in resp.json()["detail"].lower()
    finally:
        app.dependency_overrides.clear()


def test_saml_provider_upsert_rejected_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ZENVORA_SAML_ENABLED", raising=False)
    app.dependency_overrides[get_current_tenant] = lambda: AuthContext(
        tenant_id="00000000-0000-0000-0000-000000000001",
        actor_id="admin",
        role="admin",
        auth_method="bearer",
    )
    try:
        client = TestClient(app)
        resp = client.post(
            "/api/v1/sso/providers",
            json={
                "protocol": "saml",
                "name": "okta-saml",
                "issuer": "https://idp.example.com",
                "audience": "zenvora",
            },
        )
        assert resp.status_code == 503
        assert "disabled" in resp.json()["detail"].lower()
    finally:
        app.dependency_overrides.clear()
