"""Unit and API tests for Phase 30 (U9) Problem Detail, Collaboration, Ticketing, and Simulation."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.config import Settings, get_settings
from app.main import create_app
from app.routers.incidents import get_problem_store
from app.routers.saas_completeness import SaasCompletenessStore, get_saas_store

TENANT_A = UUID("00000000-0000-0000-0000-000000000001")
ACTOR_VIEWER = UUID("00000000-0000-0000-0000-000000000011")
ACTOR_OP = UUID("00000000-0000-0000-0000-000000000012")
ACTOR_AUD = UUID("00000000-0000-0000-0000-000000000013")
INCIDENT_1 = UUID("10000000-0000-0000-0000-000000000001")
INCIDENT_2 = UUID("10000000-0000-0000-0000-000000000002")
RCA_1 = UUID("20000000-0000-0000-0000-000000000001")


class InMemoryTokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = tokens

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


class InMemoryAuditLogger:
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
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return str(uuid4())


class InMemoryProblemDetailStore:
    def __init__(self) -> None:
        now = datetime.now(UTC)
        self.incidents: dict[str, dict[str, Any]] = {
            str(INCIDENT_1): {
                "id": str(INCIDENT_1),
                "tenant_id": str(TENANT_A),
                "title": "High CPU on api-01",
                "status": "open",
                "severity": "critical",
                "host_id": "api-01",
                "summary": "CPU > 95% for 10m",
                "rule_id": None,
                "owner": "",
                "muted_until": None,
                "mute_reason": "",
                "is_simulated": False,
                "created_at": (now - timedelta(minutes=15)).isoformat(),
                "resolved_at": None,
                "alerts_grouped": 2,
                "affected_count": 1,
            },
            str(INCIDENT_2): {
                "id": str(INCIDENT_2),
                "tenant_id": str(TENANT_A),
                "title": "Memory pressure on worker-02",
                "status": "open",
                "severity": "warning",
                "host_id": "worker-02",
                "summary": "Memory > 90%",
                "rule_id": None,
                "owner": "",
                "muted_until": None,
                "mute_reason": "",
                "is_simulated": False,
                "created_at": (now - timedelta(minutes=8)).isoformat(),
                "resolved_at": None,
                "alerts_grouped": 1,
                "affected_count": 1,
            },
        }
        self.alerts: dict[str, list[dict[str, Any]]] = {
            str(INCIDENT_1): [
                {
                    "id": str(uuid4()),
                    "rule_id": None,
                    "entity_id": str(uuid4()),
                    "host_id": "api-01",
                    "metric_name": "system.cpu.utilization",
                    "value": 97.2,
                    "threshold": 90.0,
                    "severity": "critical",
                    "hop_distance": 0,
                    "correlation_reason": "time_window_2hop",
                    "fired_at": (now - timedelta(minutes=15)).isoformat(),
                    "created_at": (now - timedelta(minutes=15)).isoformat(),
                }
            ]
        }
        self.comments: dict[str, list[dict[str, Any]]] = {str(INCIDENT_1): []}
        self.history: dict[str, list[dict[str, Any]]] = {str(INCIDENT_1): []}
        self.tickets: dict[str, list[dict[str, Any]]] = {str(INCIDENT_1): []}
        self.feedback: list[dict[str, Any]] = []
        self.channels: dict[str, dict[str, Any]] = {}
        self.jira_connector: dict[str, Any] | None = None
        self.changes: list[dict[str, Any]] = []
        self.rca: dict[str, dict[str, Any]] = {
            str(INCIDENT_1): {
                "id": str(RCA_1),
                "incident_id": str(INCIDENT_1),
                "root_cause_entity_id": None,
                "candidates": [
                    {
                        "entity_id": "api-01",
                        "entity_name": "api-01",
                        "confidence": 0.88,
                        "rationale": "CPU saturation on api-01.",
                        "topology_path": ["db-01", "api-01"],
                    }
                ],
                "evidence_ids": ["ev-1"],
                "evidence_items": [
                    {
                        "id": "ev-1",
                        "kind": "metric",
                        "entity_id": "api-01",
                        "summary": "CPU utilization at 97.2%",
                        "timestamp": (now - timedelta(minutes=14)).isoformat(),
                    }
                ],
                "llm_summary": "CPU saturation on api-01 [ev:ev-1].",
                "llm_provider": "deterministic_template",
                "cited_evidence_ids": ["ev-1"],
                "created_at": (now - timedelta(minutes=10)).isoformat(),
            }
        }

    async def bulk_acknowledge(
        self,
        tenant_id: UUID,
        incident_ids: list[UUID],
        actor_id: UUID | None,
        actor_name: str,
    ) -> list[UUID]:
        acked: list[UUID] = []
        for inc_id in incident_ids:
            inc = self.incidents.get(str(inc_id))
            if inc and inc["tenant_id"] == str(tenant_id) and inc["status"] == "open":
                inc["status"] = "acknowledged"
                self.history.setdefault(str(inc_id), []).append(
                    {
                        "id": str(uuid4()),
                        "actor_id": str(actor_id) if actor_id else None,
                        "actor_name": actor_name,
                        "event_type": "acknowledge",
                        "from_status": "open",
                        "to_status": "acknowledged",
                        "detail": {"bulk": True},
                        "created_at": datetime.now(UTC).isoformat(),
                    }
                )
                acked.append(inc_id)
        return acked

    async def simulate_problem(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any]:
        inc_id = str(uuid4())
        now = datetime.now(UTC)
        inc = {
            "id": inc_id,
            "tenant_id": str(tenant_id),
            "title": "Simulated: Checkout API latency spike",
            "status": "open",
            "severity": "critical",
            "host_id": "sim-web-01",
            "summary": "Synthetic sandbox problem",
            "rule_id": None,
            "owner": "",
            "muted_until": None,
            "mute_reason": "",
            "is_simulated": True,
            "created_at": now.isoformat(),
            "resolved_at": None,
            "alerts_grouped": 3,
            "affected_count": 3,
        }
        self.incidents[inc_id] = inc
        self.alerts[inc_id] = [
            {
                "id": str(uuid4()),
                "host_id": f"sim-host-{i}",
                "metric_name": "cpu.util",
                "value": 95.0,
                "threshold": 80.0,
                "severity": "critical",
                "fired_at": now.isoformat(),
            }
            for i in range(3)
        ]
        rca = {
            "id": str(uuid4()),
            "incident_id": inc_id,
            "candidates": [{"entity_id": "sim-db-01", "confidence": 0.91}],
            "evidence_ids": ["ev-sim-1"],
            "evidence_items": [{"id": "ev-sim-1", "kind": "topology", "summary": "sim"}],
            "llm_summary": "Simulated RCA [ev:ev-sim-1].",
            "llm_provider": "deterministic_template",
            "cited_evidence_ids": ["ev-sim-1"],
            "created_at": now.isoformat(),
        }
        self.rca[inc_id] = rca
        return {"incident": inc, "alerts_count": 3, "rca": rca}

    async def get_problem_detail(
        self, tenant_id: UUID, incident_id: UUID
    ) -> dict[str, Any] | None:
        inc = self.incidents.get(str(incident_id))
        if not inc or inc["tenant_id"] != str(tenant_id):
            return None
        alerts = self.alerts.get(str(incident_id), [])
        rca = self.rca.get(str(incident_id))
        history = self.history.get(str(incident_id), [])
        return {
            "incident": inc,
            "alerts": alerts,
            "affected_entities": [{"host_id": inc["host_id"], "severity": inc["severity"]}],
            "timeline": [{"timestamp": inc["created_at"], "kind": "alert", "title": inc["title"]}],
            "similar_problems": [],
            "suggested_next_steps": [
                {"id": "step-1", "title": "Inspect api-01", "auto_executable": False}
            ],
            "comments": self.comments.get(str(incident_id), []),
            "status_history": history,
            "tickets": self.tickets.get(str(incident_id), []),
            "rca": rca,
        }

    async def mute_incident(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        duration_minutes: int,
        reason: str,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any] | None:
        inc = self.incidents.get(str(incident_id))
        if not inc or inc["tenant_id"] != str(tenant_id):
            return None
        muted_until = (datetime.now(UTC) + timedelta(minutes=duration_minutes)).isoformat()
        inc["muted_until"] = muted_until
        inc["mute_reason"] = reason
        self.history.setdefault(str(incident_id), []).append(
            {
                "id": str(uuid4()),
                "actor_id": str(actor_id) if actor_id else None,
                "actor_name": actor_name,
                "event_type": "mute",
                "from_status": inc["status"],
                "to_status": inc["status"],
                "detail": {"duration_minutes": duration_minutes, "reason": reason},
                "created_at": datetime.now(UTC).isoformat(),
            }
        )
        return {
            "id": inc["id"],
            "status": inc["status"],
            "muted_until": muted_until,
            "mute_reason": reason,
        }

    async def assign_incident(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        owner: str,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any] | None:
        inc = self.incidents.get(str(incident_id))
        if not inc or inc["tenant_id"] != str(tenant_id):
            return None
        inc["owner"] = owner
        self.history.setdefault(str(incident_id), []).append(
            {
                "id": str(uuid4()),
                "actor_id": str(actor_id) if actor_id else None,
                "actor_name": actor_name,
                "event_type": "assign",
                "from_status": inc["status"],
                "to_status": inc["status"],
                "detail": {"owner": owner},
                "created_at": datetime.now(UTC).isoformat(),
            }
        )
        return {"id": inc["id"], "status": inc["status"], "owner": owner}

    async def add_comment(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        author_id: UUID | None,
        author_name: str,
        body: str,
        mentions: list[str],
    ) -> dict[str, Any] | None:
        inc = self.incidents.get(str(incident_id))
        if not inc or inc["tenant_id"] != str(tenant_id):
            return None
        comment = {
            "id": str(uuid4()),
            "incident_id": str(incident_id),
            "author_id": str(author_id) if author_id else None,
            "author_name": author_name,
            "body": body,
            "mentions": mentions,
            "created_at": datetime.now(UTC).isoformat(),
        }
        self.comments.setdefault(str(incident_id), []).append(comment)
        return comment

    async def get_provider_channel(
        self, tenant_id: UUID, provider: str
    ) -> dict[str, Any] | None:
        return self.channels.get(provider)

    async def get_jira_connector_config(
        self, tenant_id: UUID
    ) -> dict[str, Any] | None:
        return self.jira_connector

    async def list_changes(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[dict[str, Any]]:
        return list(self.changes[:limit])

    async def claim_ticket_for_dispatch(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        ticket = await self.get_ticket(tenant_id, incident_id, ticket_id)
        if ticket is None or ticket["status"] != "pending_approval":
            return None
        ticket["status"] = "dispatching"
        ticket["idempotency_key"] = idempotency_key
        ticket["approved_by"] = str(approved_by) if approved_by else None
        ticket["approved_at"] = datetime.now(UTC).isoformat()
        return ticket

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
        inc = self.incidents.get(str(incident_id))
        if not inc or inc["tenant_id"] != str(tenant_id):
            return None
        ticket = {
            "id": str(uuid4()),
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
        self.tickets.setdefault(str(incident_id), []).append(ticket)
        return ticket

    async def get_ticket(
        self, tenant_id: UUID, incident_id: UUID, ticket_id: UUID
    ) -> dict[str, Any] | None:
        for ticket in self.tickets.get(str(incident_id), []):
            if ticket["id"] == str(ticket_id):
                return ticket
        return None

    async def approve_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        external_key: str,
        external_url: str,
    ) -> dict[str, Any] | None:
        ticket = await self.get_ticket(tenant_id, incident_id, ticket_id)
        if ticket is None:
            return None
        ticket["status"] = "created"
        ticket["approved_by"] = str(approved_by) if approved_by else None
        ticket["approved_at"] = datetime.now(UTC).isoformat()
        if external_key:
            ticket["external_key"] = external_key
        if external_url:
            ticket["external_url"] = external_url
        return ticket

    async def add_rca_feedback(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        rca_result_id: UUID | None,
        evidence_id: str,
        verdict: str,
        reason: str,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None:
        inc = self.incidents.get(str(incident_id))
        if not inc or inc["tenant_id"] != str(tenant_id):
            return None
        fb = {
            "id": str(uuid4()),
            "incident_id": str(incident_id),
            "rca_result_id": str(rca_result_id) if rca_result_id else None,
            "evidence_id": evidence_id,
            "verdict": verdict,
            "reason": reason,
            "actor_id": str(actor_id) if actor_id else None,
            "created_at": datetime.now(UTC).isoformat(),
        }
        self.feedback.append(fb)
        return fb


def _build_client(
    *, sandbox_mode: bool = False
) -> tuple[TestClient, InMemoryProblemDetailStore, InMemoryAuditLogger]:
    base = Settings.from_env()
    cfg = Settings(
        pg_app_dsn=base.pg_app_dsn,
        ch_host=base.ch_host,
        ch_port=base.ch_port,
        ch_user=base.ch_user,
        ch_password=base.ch_password,
        ch_db=base.ch_db,
        cors_origins=base.cors_origins,
        sandbox_mode=sandbox_mode,
    )
    tokens = {
        hash_bearer_token("tok-viewer"): AuthContext(
            tenant_id=TENANT_A, role="viewer", actor_id=ACTOR_VIEWER
        ),
        hash_bearer_token("tok-operator"): AuthContext(
            tenant_id=TENANT_A, role="operator", actor_id=ACTOR_OP
        ),
        hash_bearer_token("tok-auditor"): AuthContext(
            tenant_id=TENANT_A, role="auditor", actor_id=ACTOR_AUD
        ),
    }
    store = InMemoryProblemDetailStore()
    audit = InMemoryAuditLogger()

    app = create_app(cfg)
    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_token_verifier] = lambda: InMemoryTokenVerifier(tokens)
    app.dependency_overrides[get_problem_store] = lambda: store
    app.dependency_overrides[get_audit_logger] = lambda: audit
    mem_saas = SaasCompletenessStore(cfg, use_memory=True)
    app.dependency_overrides[get_saas_store] = lambda: mem_saas
    return TestClient(app), store, audit


def test_bulk_acknowledge_requires_write_and_audits() -> None:
    client, store, audit = _build_client()
    payload = {"incident_ids": [str(INCIDENT_1), str(INCIDENT_2)]}

    resp_viewer = client.post(
        "/api/v1/incidents/bulk-acknowledge",
        headers={"Authorization": "Bearer tok-viewer"},
        json=payload,
    )
    assert resp_viewer.status_code == 403

    resp_op = client.post(
        "/api/v1/incidents/bulk-acknowledge",
        headers={"Authorization": "Bearer tok-operator"},
        json=payload,
    )
    assert resp_op.status_code == 200
    body = resp_op.json()
    assert body["count"] == 2
    assert store.incidents[str(INCIDENT_1)]["status"] == "acknowledged"
    assert store.incidents[str(INCIDENT_2)]["status"] == "acknowledged"
    assert any(ev["action"] == "incident.bulk_acknowledge" for ev in audit.events)


def test_simulate_blocked_in_production_and_allowed_in_sandbox() -> None:
    prod_client, _, _ = _build_client(sandbox_mode=False)
    resp_prod = prod_client.post(
        "/api/v1/incidents/simulate",
        headers={"Authorization": "Bearer tok-operator"},
    )
    assert resp_prod.status_code == 403

    sb_client, _, sb_audit = _build_client(sandbox_mode=True)
    resp_viewer = sb_client.post(
        "/api/v1/incidents/simulate",
        headers={"Authorization": "Bearer tok-viewer"},
    )
    assert resp_viewer.status_code == 403

    resp_sb = sb_client.post(
        "/api/v1/incidents/simulate",
        headers={"Authorization": "Bearer tok-operator"},
    )
    assert resp_sb.status_code == 200
    data = resp_sb.json()
    assert data["incident"]["is_simulated"] is True
    assert data["alerts_count"] == 3
    assert len(data["rca"]["evidence_items"]) >= 1
    assert any(ev["action"] == "incident.simulate" for ev in sb_audit.events)


def test_problem_detail_returns_all_sections() -> None:
    client, _, _ = _build_client()
    resp = client.get(
        f"/api/v1/incidents/{INCIDENT_1}",
        headers={"Authorization": "Bearer tok-viewer"},
    )
    assert resp.status_code == 200
    data = resp.json()
    for key in (
        "incident",
        "alerts",
        "affected_entities",
        "timeline",
        "similar_problems",
        "suggested_next_steps",
        "comments",
        "status_history",
        "tickets",
        "rca",
    ):
        assert key in data
    assert data["rca"]["evidence_items"][0]["id"] == "ev-1"


def test_mute_and_assign_record_audit() -> None:
    client, store, audit = _build_client()
    op_headers = {"Authorization": "Bearer tok-operator"}

    mute_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/mute",
        headers=op_headers,
        json={"duration_minutes": 60, "reason": "Scheduled maintenance"},
    )
    assert mute_resp.status_code == 200
    assert mute_resp.json()["mute_reason"] == "Scheduled maintenance"
    assert store.incidents[str(INCIDENT_1)]["muted_until"] is not None

    assign_resp = client.patch(
        f"/api/v1/incidents/{INCIDENT_1}/assign",
        headers=op_headers,
        json={"owner": "alice"},
    )
    assert assign_resp.status_code == 200
    assert assign_resp.json()["owner"] == "alice"
    assert store.incidents[str(INCIDENT_1)]["owner"] == "alice"

    actions = [ev["action"] for ev in audit.events]
    assert "incident.mute" in actions
    assert "incident.assign" in actions


def test_comments_extract_mentions() -> None:
    client, store, audit = _build_client()
    resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/comments",
        headers={"Authorization": "Bearer tok-operator"},
        json={"body": "Investigating now, cc @alice @bob and @alice"},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["mentions"] == ["alice", "bob"]
    assert len(store.comments[str(INCIDENT_1)]) == 1
    assert any(ev["action"] == "incident.comment" for ev in audit.events)


def test_ticket_approval_gate_diff_02(monkeypatch: Any) -> None:
    import httpx

    client, store, audit = _build_client()
    op_headers = {"Authorization": "Bearer tok-operator"}

    create_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets",
        headers=op_headers,
        json={
            "provider": "servicenow",
            "title": "API CPU saturation",
            "description": "Needs approval before dispatch",
        },
    )
    assert create_resp.status_code == 201
    ticket = create_resp.json()
    assert ticket["status"] == "pending_approval"
    assert ticket["requires_approval"] is True

    # Unconfigured provider fails closed with 422 instead of fabricating SN-* keys.
    unconfigured_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets/{ticket['id']}/approve",
        headers=op_headers,
    )
    assert unconfigured_resp.status_code == 422
    assert unconfigured_resp.json()["detail"] == "no_itsm_connector_configured"

    # Reset ticket to pending_approval and configure a valid public webhook channel.
    store.tickets[str(INCIDENT_1)][0]["status"] = "pending_approval"
    store.channels["servicenow"] = {
        "id": str(uuid4()),
        "name": "sn-webhook",
        "url": "https://servicenow.example.com/api/tickets",
        "channel_type": "servicenow",
    }

    async def _fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(
            201,
            json={"key": "INC0012345", "url": "https://servicenow.example.com/browse/INC0012345"},
            headers={"content-type": "application/json"},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(
        "app.routers.incidents.validate_webhook_url",
        lambda u, allow_private=False: u,
    )
    monkeypatch.setattr(httpx.AsyncClient, "post", _fake_post)

    approve_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets/{ticket['id']}/approve",
        headers=op_headers,
    )
    assert approve_resp.status_code == 200
    approved = approve_resp.json()
    assert approved["status"] == "created"
    assert approved["external_key"] == "INC0012345"
    assert any(ev["action"] == "incident.ticket.approve" for ev in audit.events)

    # Replaying approval is rejected with 409 Conflict.
    replay_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets/{ticket['id']}/approve",
        headers=op_headers,
    )
    assert replay_resp.status_code == 409

    # SSRF guard check when a private webhook channel is configured.
    from app.ssrf import validate_webhook_url as real_validate_webhook_url

    monkeypatch.setattr("app.routers.incidents.validate_webhook_url", real_validate_webhook_url)
    store.channels["jira"] = {
        "id": str(uuid4()),
        "name": "jira-ssrf",
        "url": "http://127.0.0.1:8080/rest/api/2/issue",
        "channel_type": "jira",
    }
    ssrf_resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/tickets",
        headers=op_headers,
        json={"provider": "jira", "title": "SSRF check", "requires_approval": False},
    )
    assert ssrf_resp.status_code == 422


def test_rca_feedback_ai_16() -> None:
    client, store, audit = _build_client()
    resp = client.post(
        f"/api/v1/incidents/{INCIDENT_1}/rca/feedback",
        headers={"Authorization": "Bearer tok-viewer"},
        json={
            "rca_result_id": str(RCA_1),
            "evidence_id": "ev-1",
            "verdict": "wrong",
            "reason": "Metric spike was from backup job",
        },
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["verdict"] == "wrong"
    assert len(store.feedback) == 1
    assert any(ev["action"] == "rca.feedback" for ev in audit.events)
