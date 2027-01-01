"""Unit tests for shared env:ZENVORA_* and Vault KV secret_ref resolution."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant
from app.routers import incidents as incidents_router
from app.routers import topology as topology_router
from app.secrets import SecretResolutionError, resolve_secret_value


def _make_auth(role: str = "operator") -> AuthContext:
    return AuthContext(
        tenant_id=uuid4(),
        actor_id=uuid4(),
        role=role,
        auth_method="api_token",
    )


def _mock_httpx_response(status_code: int, payload: dict[str, Any], url: str) -> httpx.Response:
    req = httpx.Request("GET", url)
    return httpx.Response(status_code, json=payload, request=req)


def test_resolve_env_secret_ref_set_and_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ZENVORA_TEST_TOKEN", "  s3cr3t-value  ")
    assert resolve_secret_value("env:ZENVORA_TEST_TOKEN") == "s3cr3t-value"

    monkeypatch.delenv("ZENVORA_TEST_TOKEN", raising=False)
    with pytest.raises(SecretResolutionError, match="environment secret is missing"):
        resolve_secret_value("env:ZENVORA_TEST_TOKEN")


def test_resolve_vault_kv_v2_v1_field_api_token_and_single_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("VAULT_ADDR", "https://vault.internal:8200/")
    monkeypatch.setenv("VAULT_TOKEN", "hvs.super-secret-vault-token")

    # KV v2 with explicit #field
    with patch("app.secrets.httpx.get") as mock_get:
        mock_get.return_value = _mock_httpx_response(
            200,
            {"data": {"data": {"token": "kv2-token-value"}}},
            "https://vault.internal:8200/v1/kv/data/servicenow",
        )
        assert resolve_secret_value("vault://kv/data/servicenow#token") == "kv2-token-value"
        mock_get.assert_called_once_with(
            "https://vault.internal:8200/v1/kv/data/servicenow",
            headers={"X-Vault-Token": "hvs.super-secret-vault-token"},
            timeout=3.0,
        )

    # KV v1 with api_token candidate key
    with patch("app.secrets.httpx.get") as mock_get:
        mock_get.return_value = _mock_httpx_response(
            200,
            {"data": {"api_token": "jira-kv1-token"}},
            "https://vault.internal:8200/v1/secret/jira",
        )
        assert resolve_secret_value("vault://secret/jira") == "jira-kv1-token"

    # Single-key fallback
    with patch("app.secrets.httpx.get") as mock_get:
        mock_get.return_value = _mock_httpx_response(
            200,
            {"data": {"data": {"custom_key": "only-val"}}},
            "https://vault.internal:8200/v1/kv/data/custom",
        )
        assert resolve_secret_value("kv/data/custom") == "only-val"


def test_resolve_vault_missing_config_and_error_redaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("VAULT_ADDR", raising=False)
    monkeypatch.delenv("VAULT_TOKEN", raising=False)
    with pytest.raises(SecretResolutionError, match="Vault configuration missing"):
        resolve_secret_value("vault://kv/data/servicenow#token")

    vault_token = "hvs.never-leak-this-token"
    monkeypatch.setenv("VAULT_ADDR", "https://vault.internal:8200")
    monkeypatch.setenv("VAULT_TOKEN", vault_token)
    with patch("app.secrets.httpx.get") as mock_get:
        mock_get.return_value = _mock_httpx_response(
            403,
            {"errors": ["permission denied"]},
            "https://vault.internal:8200/v1/kv/data/servicenow",
        )
        with pytest.raises(SecretResolutionError, match="HTTP 403") as exc_info:
            resolve_secret_value("vault://kv/data/servicenow#token")
        assert vault_token not in str(exc_info.value)


def test_topology_sync_changes_resolves_vault_and_fails_503_unconfigured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    auth = _make_auth("operator")
    fake_store = MagicMock()

    async def _run_async_in_tx(tenant_id: Any, fn: Any) -> Any:
        conn = MagicMock()
        cur = MagicMock()
        cur.fetchone.return_value = (
            uuid4(),
            "servicenow-default",
            "https://dev.service-now.com",
            "vault://kv/data/servicenow#token",
            False,
        )
        conn.cursor.return_value.__enter__.return_value = cur
        return await fn(conn)

    fake_store.run_async_in_tx = AsyncMock(side_effect=_run_async_in_tx)

    app = FastAPI()
    app.include_router(topology_router.router)
    app.dependency_overrides[get_current_tenant] = lambda: auth
    app.dependency_overrides[topology_router.get_topology_store] = lambda: fake_store
    client = TestClient(app)

    # Unconfigured Vault -> 503
    monkeypatch.delenv("VAULT_ADDR", raising=False)
    monkeypatch.delenv("VAULT_TOKEN", raising=False)
    with patch("app.routers.topology.validate_webhook_url", return_value="https://dev.service-now.com"):
        resp_503 = client.post(
            "/api/v1/connectors/servicenow/sync-changes",
            json={"connector_name": "servicenow-default"},
        )
    assert resp_503.status_code == 503

    # Configured Vault -> resolves token and invokes sync_servicenow_changes
    monkeypatch.setenv("VAULT_ADDR", "https://vault.internal:8200")
    monkeypatch.setenv("VAULT_TOKEN", "hvs.test-token")
    fake_result = MagicMock()
    fake_result.fetched = 1
    captured_token: dict[str, str | None] = {}

    class _FakeSNClient:
        def __init__(self, cfg: Any) -> None:
            captured_token["bearer"] = cfg.bearer_token

        async def __aenter__(self) -> _FakeSNClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

    with (
        patch(
            "app.routers.topology.validate_webhook_url",
            return_value="https://dev.service-now.com",
        ),
        patch(
            "app.secrets.httpx.get",
            return_value=_mock_httpx_response(
                200,
                {"data": {"data": {"token": "sn-vault-bearer"}}},
                "https://vault.internal:8200/v1/kv/data/servicenow",
            ),
        ),
        patch("connectors.servicenow.client.ServiceNowClient", _FakeSNClient),
        patch(
            "connectors.servicenow.sync.sync_servicenow_changes",
            new=AsyncMock(return_value={"fetched": 1, "inserted": 1}),
        ),
    ):
        resp_ok = client.post(
            "/api/v1/connectors/servicenow/sync-changes",
            json={"connector_name": "servicenow-default"},
        )
    assert resp_ok.status_code == 200
    assert captured_token["bearer"] == "sn-vault-bearer"


def test_incidents_jira_dispatch_resolves_vault_and_fails_503_unconfigured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    auth = _make_auth("operator")
    incident_id = uuid4()
    ticket_id = uuid4()
    ticket_row = {
        "id": str(ticket_id),
        "incident_id": str(incident_id),
        "provider": "jira",
        "title": "CPU high",
        "description": "Investigate node",
        "status": "pending_approval",
        "requires_approval": True,
    }
    approved_row = {**ticket_row, "status": "created", "external_key": "OPS-42"}

    fake_store = MagicMock()
    fake_store.get_ticket = AsyncMock(return_value=ticket_row)
    fake_store.claim_ticket_for_dispatch = AsyncMock(
        return_value={**ticket_row, "status": "dispatching"}
    )
    fake_store.get_jira_connector_config = AsyncMock(
        return_value={
            "base_url": "https://jira.example.com",
            "secret_ref": "vault://kv/data/jira#api_token",
            "allow_private": False,
            "config": {
                "deployment_mode": "cloud",
                "project_key": "OPS",
                "issue_type": "Task",
                "email": "bot@example.com",
            },
        }
    )
    fake_store.approve_ticket = AsyncMock(return_value=approved_row)
    fake_audit = MagicMock()
    fake_audit.log = AsyncMock()

    app = FastAPI()
    app.include_router(incidents_router.router)
    app.dependency_overrides[get_current_tenant] = lambda: auth
    app.dependency_overrides[incidents_router.get_problem_store] = lambda: fake_store
    app.dependency_overrides[incidents_router.get_audit_logger] = lambda: fake_audit
    client = TestClient(app)

    # Unconfigured Vault -> 503
    monkeypatch.delenv("VAULT_ADDR", raising=False)
    monkeypatch.delenv("VAULT_TOKEN", raising=False)
    with patch(
        "app.routers.incidents.validate_webhook_url",
        return_value="https://jira.example.com",
    ):
        resp_503 = client.post(
            f"/api/v1/incidents/{incident_id}/tickets/{ticket_id}/approve",
        )
    assert resp_503.status_code == 503

    # Configured Vault -> resolves token and invokes JiraClient.create_issue
    monkeypatch.setenv("VAULT_ADDR", "https://vault.internal:8200")
    monkeypatch.setenv("VAULT_TOKEN", "hvs.test-token")
    captured: dict[str, str | None] = {}

    class _FakeJiraClient:
        def __init__(self, cfg: Any) -> None:
            captured["api_token"] = cfg.api_token

        async def __aenter__(self) -> _FakeJiraClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def create_issue(self, *args: Any, **kwargs: Any) -> dict[str, str]:
            return {"key": "OPS-42", "url": "https://jira.example.com/browse/OPS-42"}

    with (
        patch(
            "app.routers.incidents.validate_webhook_url",
            return_value="https://jira.example.com",
        ),
        patch(
            "app.secrets.httpx.get",
            return_value=_mock_httpx_response(
                200,
                {"data": {"data": {"api_token": "jira-vault-token"}}},
                "https://vault.internal:8200/v1/kv/data/jira",
            ),
        ),
        patch("connectors.jira.JiraClient", _FakeJiraClient),
    ):
        resp_ok = client.post(
            f"/api/v1/incidents/{incident_id}/tickets/{ticket_id}/approve",
        )
    assert resp_ok.status_code == 200
    assert captured["api_token"] == "jira-vault-token"
