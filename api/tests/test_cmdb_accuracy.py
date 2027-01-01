"""Unit and FastAPI TestClient tests for CMDB accuracy, ServiceNow change sync,
correlated changes on problem detail, Jira connector dispatch, and ticket approval hardening.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.cmdb_accuracy import (
    build_cmdb_accuracy_csv_bytes,
    build_cmdb_accuracy_pdf_bytes,
    compute_cmdb_accuracy,
)
from app.config import Settings, get_settings
from app.main import create_app
from app.routers.incidents import get_problem_store
from app.routers.saas_completeness import SaasCompletenessStore, get_saas_store
from app.routers.topology import CmdbDiffEntity, CmdbDiffResponse, get_topology_store

TENANT_A = UUID("11111111-1111-1111-1111-111111111111")
ACTOR_OP = UUID("22222222-2222-2222-2222-222222222222")
ACTOR_VIEWER = UUID("33333333-3333-3333-3333-333333333333")
INCIDENT_1 = UUID("44444444-4444-4444-4444-444444444444")


class _TokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = tokens

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


class _AuditLogger:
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
        event_id = str(uuid4())
        self.events.append(
            {
                "id": event_id,
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return event_id


class _FakeTopologyStore:
    def __init__(self, diff: CmdbDiffResponse) -> None:
        self._diff = diff

    async def get_cmdb_diff(self, tenant_id: UUID) -> CmdbDiffResponse:
        return self._diff

    async def run_async_in_tx(self, tenant_id: UUID, fn: Any) -> Any:
        raise AssertionError("run_async_in_tx should not be called when request is rejected")


class _FakeProblemStore:
    def __init__(self) -> None:
        now = datetime.now(UTC)
        self.incident: dict[str, Any] = {
            "id": str(INCIDENT_1),
            "tenant_id": str(TENANT_A),
            "title": "Latency spike on api-01",
            "status": "open",
            "severity": "critical",
            "host_id": "api-01",
            "created_at": now.isoformat(),
        }
        self.changes: list[dict[str, Any]] = [
            {
                "id": str(uuid4()),
                "tenant_id": str(TENANT_A),
                "service_id": None,
                "host_id": "api-01",
                "event_type": "deployment",
                "title": "Deploy api v2.4.1",
                "version": "2.4.1",
                "source": "servicenow",
                "actor": "ci-bot",
                "environment": "prod",
                "occurred_at": (now - timedelta(minutes=15)).isoformat(),
                "metadata": {"sys_id": "chg-1"},
            }
        ]
        self.tickets: dict[str, dict[str, Any]] = {}
        self.channels: dict[str, dict[str, Any]] = {}
        self.jira_connector: dict[str, Any] | None = None

    async def get_problem_detail(self, tenant_id: UUID, incident_id: UUID) -> dict[str, Any] | None:
        if tenant_id != TENANT_A or incident_id != INCIDENT_1:
            return None
        return {
            "incident": dict(self.incident),
            "alerts": [],
            "affected_entities": [],
            "timeline": [],
            "similar_problems": [],
            "suggested_next_steps": [],
            "comments": [],
            "status_history": [],
            "tickets": list(self.tickets.values()),
            "rca": None,
        }

    async def list_changes(self, tenant_id: UUID, *, limit: int = 200) -> list[dict[str, Any]]:
        return list(self.changes[:limit])

    async def get_provider_channel(self, tenant_id: UUID, provider: str) -> dict[str, Any] | None:
        return self.channels.get(provider)

    async def get_jira_connector_config(self, tenant_id: UUID) -> dict[str, Any] | None:
        return self.jira_connector

    async def create_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        provider: str,
        title: str,
        description: str,
        requires_approval: bool,
        status_value: str,
        external_key: str,
        external_url: str,
        requested_by: UUID | None,
    ) -> dict[str, Any] | None:
        tid = str(uuid4())
        ticket = {
            "id": tid,
            "incident_id": str(incident_id),
            "provider": provider,
            "external_key": external_key,
            "external_url": external_url,
            "title": title,
            "description": description,
            "status": status_value,
            "requires_approval": requires_approval,
            "requested_by": str(requested_by) if requested_by else None,
            "approved_by": None,
            "approved_at": None,
            "created_at": datetime.now(UTC).isoformat(),
        }
        self.tickets[tid] = ticket
        return ticket

    async def get_ticket(
        self, tenant_id: UUID, incident_id: UUID, ticket_id: UUID
    ) -> dict[str, Any] | None:
        return self.tickets.get(str(ticket_id))

    async def claim_ticket_for_dispatch(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        ticket = self.tickets.get(str(ticket_id))
        if ticket is None or ticket["status"] != "pending_approval":
            return None
        ticket["status"] = "dispatching"
        ticket["idempotency_key"] = idempotency_key
        ticket["approved_by"] = str(approved_by) if approved_by else None
        ticket["approved_at"] = datetime.now(UTC).isoformat()
        return ticket

    async def approve_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        external_key: str,
        external_url: str,
    ) -> dict[str, Any] | None:
        ticket = self.tickets.get(str(ticket_id))
        if ticket is None or ticket["status"] not in ("pending_approval", "dispatching"):
            return None
        ticket["status"] = "created"
        ticket["external_key"] = external_key
        ticket["external_url"] = external_url
        return ticket


def _make_client(
    diff: CmdbDiffResponse | None = None,
    problem_store: _FakeProblemStore | None = None,
) -> tuple[TestClient, _FakeProblemStore, _AuditLogger]:
    cfg = Settings.from_env()
    tokens = {
        hash_bearer_token("tok-viewer"): AuthContext(
            tenant_id=TENANT_A, role="viewer", actor_id=ACTOR_VIEWER
        ),
        hash_bearer_token("tok-operator"): AuthContext(
            tenant_id=TENANT_A, role="operator", actor_id=ACTOR_OP
        ),
    }
    pstore = problem_store or _FakeProblemStore()
    audit = _AuditLogger()
    tstore = _FakeTopologyStore(
        diff
        or CmdbDiffResponse(
            tenant_id=str(TENANT_A),
            matched_count=0,
            monitored_missing_from_cmdb=[],
            cmdb_unmonitored=[],
        )
    )

    app = create_app(cfg)
    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_token_verifier] = lambda: _TokenVerifier(tokens)
    app.dependency_overrides[get_topology_store] = lambda: tstore
    app.dependency_overrides[get_problem_store] = lambda: pstore
    app.dependency_overrides[get_audit_logger] = lambda: audit
    app.dependency_overrides[get_saas_store] = lambda: SaasCompletenessStore(cfg, use_memory=True)
    return TestClient(app), pstore, audit


def test_compute_cmdb_accuracy_empty() -> None:
    report = compute_cmdb_accuracy(0, [], [])
    assert report["matched_count"] == 0
    assert report["missing_from_cmdb_count"] == 0
    assert report["unmonitored_in_cmdb_count"] == 0
    assert report["stale_count"] == 0
    assert report["attribute_mismatch_count"] is None
    assert report["attribute_mismatch_evaluated"] is False
    assert report["total_evaluated"] == 0
    assert report["accuracy_pct"] is None


def test_compute_cmdb_accuracy_mixed_and_stale() -> None:
    now = datetime(2026, 1, 15, 12, 0, tzinfo=UTC)
    fresh_ts = now - timedelta(days=2)
    stale_ts = now - timedelta(days=10)

    missing = [
        CmdbDiffEntity(
            id="e-1",
            entity_type="host",
            external_id="h-1",
            name="web-01",
            last_seen_at=stale_ts,
        ),
        {
            "id": "e-2",
            "entity_type": "host",
            "external_id": "h-2",
            "name": "web-02",
            "last_seen_at": fresh_ts.isoformat(),
        },
    ]
    unmonitored = [
        {
            "id": "e-3",
            "entity_type": "server",
            "external_id": "sn-3",
            "name": "db-old-01",
            "last_seen_at": stale_ts,
        }
    ]

    report = compute_cmdb_accuracy(7, missing, unmonitored, stale_after_days=7, now=now)
    assert report["matched_count"] == 7
    assert report["missing_from_cmdb_count"] == 2
    assert report["unmonitored_in_cmdb_count"] == 1
    assert report["stale_count"] == 2
    assert report["attribute_mismatch_count"] is None
    assert report["attribute_mismatch_evaluated"] is False
    assert report["total_evaluated"] == 10
    assert report["accuracy_pct"] == 70.0


def test_cmdb_accuracy_csv_and_pdf_export_reuse_pdf_writer() -> None:
    now = datetime(2026, 1, 15, 12, 0, tzinfo=UTC)
    missing = [
        {
            "id": "e-1",
            "entity_type": "host",
            "external_id": "h-1",
            "name": "=CMD|' /C calc'!A0",
            "last_seen_at": now.isoformat(),
        }
    ]
    report = compute_cmdb_accuracy(3, missing, [], now=now)

    csv_bytes = build_cmdb_accuracy_csv_bytes(
        report,
        monitored_missing_from_cmdb=missing,
        tenant_id=str(TENANT_A),
    )
    csv_text = csv_bytes.decode("utf-8")
    # Formula injection prefix neutralized by app.pdf_writer.sanitize_csv_cell
    assert "'=CMD|' /C calc'!A0" in csv_text
    assert ",=CMD" not in csv_text

    pdf_bytes = build_cmdb_accuracy_pdf_bytes(
        report,
        monitored_missing_from_cmdb=missing,
        tenant_id=str(TENANT_A),
    )
    assert pdf_bytes.startswith(b"%PDF-1.4")
    assert b"CMDB Accuracy Report" in pdf_bytes


def test_topology_cmdb_accuracy_endpoints() -> None:
    now = datetime.now(UTC)
    diff = CmdbDiffResponse(
        tenant_id=str(TENANT_A),
        matched_count=4,
        monitored_missing_from_cmdb=[
            CmdbDiffEntity(
                id="m-1",
                entity_type="host",
                external_id="h-1",
                name="=2+2",
                last_seen_at=now - timedelta(days=9),
            )
        ],
        cmdb_unmonitored=[],
    )
    client, _, _ = _make_client(diff=diff)
    headers = {"Authorization": "Bearer tok-viewer"}

    acc_resp = client.get("/api/v1/topology/cmdb-accuracy", headers=headers)
    assert acc_resp.status_code == 200
    body = acc_resp.json()
    assert body["matched_count"] == 4
    assert body["missing_from_cmdb_count"] == 1
    assert body["stale_count"] == 1
    assert body["attribute_mismatch_count"] is None
    assert body["accuracy_pct"] == 80.0

    csv_resp = client.get("/api/v1/topology/cmdb-accuracy/export?format=csv", headers=headers)
    assert csv_resp.status_code == 200
    assert csv_resp.headers["content-type"].startswith("text/csv")
    assert "'=2+2" in csv_resp.text

    pdf_resp = client.get("/api/v1/topology/cmdb-accuracy/export?format=pdf", headers=headers)
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"].startswith("application/pdf")
    assert pdf_resp.content.startswith(b"%PDF-1.4")

    json_resp = client.get("/api/v1/topology/cmdb-accuracy/export?format=json", headers=headers)
    assert json_resp.status_code == 200
    assert json_resp.json()["accuracy_pct"] == 80.0


def test_servicenow_sync_changes_rejects_bad_secret_ref_and_caller_allow_private() -> None:
    client, _, _ = _make_client()
    op_headers = {"Authorization": "Bearer tok-operator"}

    bad_ref = client.post(
        "/api/v1/connectors/servicenow/sync-changes",
        headers=op_headers,
        json={"connector_name": "sn-prod", "secret_ref": "http://evil.example/secret"},
    )
    assert bad_ref.status_code == 422

    raw_secret = client.post(
        "/api/v1/connectors/servicenow/sync-changes",
        headers=op_headers,
        json={"connector_name": "sn-prod", "secret_ref": "password=supersecret"},
    )
    assert raw_secret.status_code == 422

    with_allow_private = client.post(
        "/api/v1/connectors/servicenow/sync-changes",
        headers=op_headers,
        json={"connector_name": "sn-prod", "allow_private": True},
    )
    assert with_allow_private.status_code == 422

    with_raw_pw = client.post(
        "/api/v1/connectors/servicenow/sync-changes",
        headers=op_headers,
        json={"connector_name": "sn-prod", "password": "secret", "bearer_token": "tok"},
    )
    assert with_raw_pw.status_code == 422


def test_problem_detail_includes_correlated_changes() -> None:
    client, _, _ = _make_client()
    resp = client.get(
        f"/api/v1/incidents/{INCIDENT_1}",
        headers={"Authorization": "Bearer tok-viewer"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert "correlated_changes" in data
    assert len(data["correlated_changes"]) == 1
    assert data["correlated_changes"][0]["match_scope"] == "host"
    assert data["correlated_changes"][0]["title"] == "Deploy api v2.4.1"


def test_ticket_defaults_approval_rejects_replay_and_dispatches_via_jira_connector(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, pstore, audit = _make_client()
    op_headers = {"Authorization": "Bearer tok-operator"}

    # Default requires_approval is True
    create_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets",
        headers=op_headers,
        json={"provider": "jira", "title": "High p99 latency"},
    )
    assert create_resp.status_code == 201
    ticket = create_resp.json()
    assert ticket["requires_approval"] is True
    assert ticket["status"] == "pending_approval"

    # Unconfigured Jira fails closed with 422 instead of synthesizing JIRA-*
    unconf_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets/{ticket['id']}/approve",
        headers=op_headers,
    )
    assert unconf_resp.status_code == 422
    assert unconf_resp.json()["detail"] == "no_itsm_connector_configured"
    assert ticket["external_key"] == ""

    # Configure connector_configs Jira hook and verify dispatch + replay rejection
    pstore.tickets[ticket["id"]]["status"] = "pending_approval"
    monkeypatch.setenv("ZENVORA_TEST_JIRA_TOKEN", "jira-secret-token")
    pstore.jira_connector = {
        "id": str(uuid4()),
        "name": "jira-prod",
        "base_url": "https://jira.example.com",
        "secret_ref": "env:ZENVORA_TEST_JIRA_TOKEN",
        "allow_private": False,
        "config": {
            "deployment_mode": "datacenter",
            "project_key": "OPS",
            "issue_type": "Incident",
        },
    }

    monkeypatch.setattr(
        "app.routers.incidents.validate_webhook_url",
        lambda u, allow_private=False: u,
    )

    class _FakeJiraClient:
        def __init__(self, config: Any) -> None:
            self.config = config

        async def __aenter__(self) -> _FakeJiraClient:
            return self

        async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
            return None

        async def create_issue(
            self,
            summary: str,
            description: str,
            *,
            labels: list[str] | None = None,
            external_ref: str | None = None,
        ) -> dict[str, Any]:
            assert self.config.project_key == "OPS"
            assert self.config.bearer_token == "jira-secret-token"
            return {
                "key": "OPS-42",
                "id": "10042",
                "url": "https://jira.example.com/browse/OPS-42",
            }

    monkeypatch.setattr("connectors.jira.JiraClient", _FakeJiraClient)

    ok_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets/{ticket['id']}/approve",
        headers=op_headers,
    )
    assert ok_resp.status_code == 200
    approved = ok_resp.json()
    assert approved["status"] == "created"
    assert approved["external_key"] == "OPS-42"
    assert approved["external_url"] == "https://jira.example.com/browse/OPS-42"
    assert any(ev["action"] == "incident.ticket.approve" for ev in audit.events)

    replay_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets/{ticket['id']}/approve",
        headers=op_headers,
    )
    assert replay_resp.status_code == 409
