"""Unit, RBAC, four-eyes, replay, and AST safety tests for dry-run remediation (DIFF-05)."""

from __future__ import annotations

import ast
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from uuid import UUID, uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_current_tenant
from app.routers import remediation as remediation_router
from app.routers.remediation import (
    RemediationRequestCreate,
    RequestConflictError,
    RequestNotFoundError,
    RunbookConflictError,
    RunbookCreateRequest,
    get_remediation_store,
)

TENANT_ID = UUID("11111111-1111-1111-1111-111111111111")
OTHER_TENANT_ID = UUID("22222222-2222-2222-2222-222222222222")
OPERATOR_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
ADMIN_ID_1 = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
ADMIN_ID_2 = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")

ROUTER_PATH = Path(__file__).resolve().parents[1] / "app" / "routers" / "remediation.py"


class FakeAuditLogger:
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
                "actor_id": str(actor_id) if actor_id is not None else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return event_id


class FakeRemediationStore:
    def __init__(self) -> None:
        self.runbooks: dict[tuple[UUID, UUID], dict[str, Any]] = {}
        self.requests: dict[tuple[UUID, UUID], dict[str, Any]] = {}

    async def list_runbooks(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [rb for (tid, _), rb in self.runbooks.items() if tid == tenant_id]

    async def get_runbook(self, tenant_id: UUID, runbook_id: UUID) -> dict[str, Any] | None:
        return self.runbooks.get((tenant_id, runbook_id))

    async def create_runbook(
        self,
        tenant_id: UUID,
        body: RunbookCreateRequest,
        created_by: UUID | None,
    ) -> dict[str, Any]:
        for (tid, _), existing in self.runbooks.items():
            if tid == tenant_id and existing["slug"] == body.slug:
                raise RunbookConflictError(f"Runbook slug '{body.slug}' already exists")
        now = datetime.now(UTC).isoformat()
        rb_id = uuid4()
        record = {
            "id": str(rb_id),
            "tenant_id": str(tenant_id),
            "slug": body.slug,
            "name": body.name,
            "description": body.description,
            "action_type": body.action_type,
            "parameters_schema": dict(body.parameters_schema),
            "requires_two_person": body.requires_two_person,
            "enabled": True,
            "created_by": str(created_by) if created_by is not None else None,
            "created_at": now,
            "updated_at": now,
        }
        self.runbooks[(tenant_id, rb_id)] = record
        return dict(record)

    async def delete_runbook(self, tenant_id: UUID, runbook_id: UUID) -> bool:
        key = (tenant_id, runbook_id)
        if key not in self.runbooks:
            return False
        rb_id_str = str(runbook_id)
        for (tid, _), req in self.requests.items():
            if tid == tenant_id and req["runbook_id"] == rb_id_str:
                raise RunbookConflictError(
                    "Runbook is referenced by existing remediation requests"
                )
        del self.runbooks[key]
        return True

    async def list_requests(
        self,
        tenant_id: UUID,
        status_filter: str | None = None,
    ) -> list[dict[str, Any]]:
        results = [req for (tid, _), req in self.requests.items() if tid == tenant_id]
        if status_filter is not None:
            results = [req for req in results if req["status"] == status_filter]
        return results

    async def get_request(self, tenant_id: UUID, request_id: UUID) -> dict[str, Any] | None:
        return self.requests.get((tenant_id, request_id))

    async def create_request(
        self,
        tenant_id: UUID,
        body: RemediationRequestCreate,
        *,
        requires_two_person: bool,
        dry_run_preview: dict[str, Any],
        requested_by: UUID | None,
    ) -> dict[str, Any]:
        now = datetime.now(UTC).isoformat()
        req_id = uuid4()
        record = {
            "id": str(req_id),
            "tenant_id": str(tenant_id),
            "runbook_id": str(body.runbook_id),
            "incident_id": str(body.incident_id) if body.incident_id is not None else None,
            "target_entity": body.target_entity,
            "parameters": dict(body.parameters),
            "dry_run_preview": dict(dry_run_preview),
            "status": "pending_approval",
            "requires_two_person": requires_two_person,
            "requested_by": str(requested_by) if requested_by is not None else None,
            "decided_by": None,
            "decision_reason": "",
            "decided_at": None,
            "created_at": now,
            "updated_at": now,
            "live_execution_enabled": False,
        }
        self.requests[(tenant_id, req_id)] = record
        return dict(record)

    async def decide_request(
        self,
        tenant_id: UUID,
        request_id: UUID,
        *,
        new_status: Literal["approved_dry_run", "rejected"],
        decided_by: UUID | None,
        reason: str,
    ) -> dict[str, Any]:
        key = (tenant_id, request_id)
        if key not in self.requests:
            raise RequestNotFoundError("Remediation request not found")
        record = self.requests[key]
        if record["status"] != "pending_approval":
            raise RequestConflictError("Remediation request has already been decided")
        now = datetime.now(UTC).isoformat()
        record["status"] = new_status
        record["decided_by"] = str(decided_by) if decided_by is not None else None
        record["decision_reason"] = reason
        record["decided_at"] = now
        record["updated_at"] = now
        record["live_execution_enabled"] = False
        return dict(record)


def _make_client(
    store: FakeRemediationStore,
    audit: FakeAuditLogger,
    auth: AuthContext,
) -> TestClient:
    app = FastAPI()
    app.include_router(remediation_router.router)
    app.dependency_overrides[get_remediation_store] = lambda: store
    app.dependency_overrides[get_audit_logger] = lambda: audit
    app.dependency_overrides[get_current_tenant] = lambda: auth
    return TestClient(app)


def test_runbook_crud_and_validation() -> None:
    store = FakeRemediationStore()
    audit = FakeAuditLogger()
    operator_auth = AuthContext(tenant_id=TENANT_ID, role="operator", actor_id=OPERATOR_ID)
    client = _make_client(store, audit, operator_auth)

    # Reject non-dry_run_only action_type
    bad_action = client.post(
        "/api/v1/remediation/runbooks",
        json={"slug": "restart", "name": "Restart", "action_type": "shell_exec"},
    )
    assert bad_action.status_code == 422

    # Operator cannot disable four-eyes
    no_four_eyes = client.post(
        "/api/v1/remediation/runbooks",
        json={
            "slug": "restart",
            "name": "Restart",
            "action_type": "dry_run_only",
            "requires_two_person": False,
        },
    )
    assert no_four_eyes.status_code == 403

    # Create valid runbook
    created = client.post(
        "/api/v1/remediation/runbooks",
        json={
            "slug": "drain-node",
            "name": "Drain Node",
            "description": "Dry-run drain",
            "action_type": "dry_run_only",
            "parameters_schema": {"node": "string"},
            "requires_two_person": True,
        },
    )
    assert created.status_code == 201
    rb = created.json()["runbook"]
    assert rb["action_type"] == "dry_run_only"
    assert rb["requires_two_person"] is True
    assert len(audit.events) == 1
    assert audit.events[0]["action"] == "remediation.runbook.create"

    # List runbooks
    listed = client.get("/api/v1/remediation/runbooks")
    assert listed.status_code == 200
    assert len(listed.json()["runbooks"]) == 1

    # Duplicate slug returns 409
    dup = client.post(
        "/api/v1/remediation/runbooks",
        json={"slug": "drain-node", "name": "Drain Node Dup"},
    )
    assert dup.status_code == 409

    # Delete unreferenced runbook returns 200
    deleted = client.delete(f"/api/v1/remediation/runbooks/{rb['id']}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert audit.events[-1]["action"] == "remediation.runbook.delete"

    # Delete missing runbook returns 404
    missing = client.delete(f"/api/v1/remediation/runbooks/{uuid4()}")
    assert missing.status_code == 404


def test_delete_referenced_runbook_returns_409() -> None:
    store = FakeRemediationStore()
    audit = FakeAuditLogger()
    operator_auth = AuthContext(tenant_id=TENANT_ID, role="operator", actor_id=OPERATOR_ID)
    client = _make_client(store, audit, operator_auth)

    rb = client.post(
        "/api/v1/remediation/runbooks",
        json={"slug": "clear-cache", "name": "Clear Cache"},
    ).json()["runbook"]

    req_res = client.post(
        "/api/v1/remediation/requests",
        json={
            "runbook_id": rb["id"],
            "target_entity": "host-01",
            "parameters": {"cache": "dns"},
        },
    )
    assert req_res.status_code == 201

    del_res = client.delete(f"/api/v1/remediation/runbooks/{rb['id']}")
    assert del_res.status_code == 409


def test_request_bounds_and_dry_run_preview() -> None:
    store = FakeRemediationStore()
    audit = FakeAuditLogger()
    operator_auth = AuthContext(tenant_id=TENANT_ID, role="operator", actor_id=OPERATOR_ID)
    client = _make_client(store, audit, operator_auth)

    rb = client.post(
        "/api/v1/remediation/runbooks",
        json={"slug": "scale-pool", "name": "Scale Pool"},
    ).json()["runbook"]

    too_many_keys = client.post(
        "/api/v1/remediation/requests",
        json={
            "runbook_id": rb["id"],
            "target_entity": "svc-api",
            "parameters": {f"k{i}": i for i in range(33)},
        },
    )
    assert too_many_keys.status_code == 422

    too_large_body = client.post(
        "/api/v1/remediation/requests",
        json={
            "runbook_id": rb["id"],
            "target_entity": "svc-api",
            "parameters": {"blob": "x" * 17000},
        },
    )
    assert too_large_body.status_code == 422

    ok = client.post(
        "/api/v1/remediation/requests",
        json={
            "runbook_id": rb["id"],
            "target_entity": "svc-api",
            "parameters": {"replicas": 3},
        },
    )
    assert ok.status_code == 201
    payload = ok.json()
    assert payload["live_execution_enabled"] is False
    req = payload["request"]
    assert req["status"] == "pending_approval"
    assert req["live_execution_enabled"] is False
    preview = req["dry_run_preview"]
    assert preview["execution_mode"] == "dry_run_only"
    assert preview["live_execution_enabled"] is False
    assert preview["planned_steps"] == [
        "DRY-RUN validate parameters for scale-pool",
        "DRY-RUN target entity svc-api",
    ]


def test_rbac_four_eyes_approve_reject_and_replay() -> None:
    store = FakeRemediationStore()
    audit = FakeAuditLogger()

    admin1_auth = AuthContext(tenant_id=TENANT_ID, role="admin", actor_id=ADMIN_ID_1)
    admin2_auth = AuthContext(tenant_id=TENANT_ID, role="admin", actor_id=ADMIN_ID_2)
    admin_no_actor = AuthContext(tenant_id=TENANT_ID, role="admin", actor_id=None)
    operator_auth = AuthContext(tenant_id=TENANT_ID, role="operator", actor_id=OPERATOR_ID)

    admin1_client = _make_client(store, audit, admin1_auth)
    admin2_client = _make_client(store, audit, admin2_auth)
    no_actor_client = _make_client(store, audit, admin_no_actor)
    operator_client = _make_client(store, audit, operator_auth)

    rb = admin1_client.post(
        "/api/v1/remediation/runbooks",
        json={"slug": "rotate-dry", "name": "Rotate Dry", "requires_two_person": True},
    ).json()["runbook"]

    req = admin1_client.post(
        "/api/v1/remediation/requests",
        json={
            "runbook_id": rb["id"],
            "target_entity": "db-01",
            "parameters": {"mode": "check"},
        },
    ).json()["request"]
    req_id = UUID(req["id"])

    # Operator gets 403 on approve and reject
    assert (
        operator_client.post(
            f"/api/v1/remediation/requests/{req_id}/approve", json={"reason": "ok"}
        ).status_code
        == 403
    )
    assert (
        operator_client.post(
            f"/api/v1/remediation/requests/{req_id}/reject", json={"reason": "no"}
        ).status_code
        == 403
    )

    # Admin with actor_id=None fails closed with 403
    assert (
        no_actor_client.post(
            f"/api/v1/remediation/requests/{req_id}/approve", json={"reason": "ok"}
        ).status_code
        == 403
    )

    # Simulate UUID vs str mismatch in stored requested_by: self-approval must still return 403
    store.requests[(TENANT_ID, req_id)]["requested_by"] = ADMIN_ID_1
    self_approve = admin1_client.post(
        f"/api/v1/remediation/requests/{req_id}/approve", json={"reason": "self"}
    )
    assert self_approve.status_code == 403

    # Distinct admin approves successfully
    approved = admin2_client.post(
        f"/api/v1/remediation/requests/{req_id}/approve", json={"reason": "verified"}
    )
    assert approved.status_code == 200
    body = approved.json()
    assert body["live_execution_enabled"] is False
    assert body["request"]["status"] == "approved_dry_run"
    assert body["request"]["live_execution_enabled"] is False
    assert audit.events[-1]["action"] == "remediation.request.approve"

    # Repeat approve returns 409
    replay = admin2_client.post(
        f"/api/v1/remediation/requests/{req_id}/approve", json={"reason": "again"}
    )
    assert replay.status_code == 409

    # Reject flow on a second request
    req2 = admin1_client.post(
        "/api/v1/remediation/requests",
        json={"runbook_id": rb["id"], "target_entity": "db-02", "parameters": {}},
    ).json()["request"]
    rejected = admin2_client.post(
        f"/api/v1/remediation/requests/{req2['id']}/reject", json={"reason": "risky"}
    )
    assert rejected.status_code == 200
    assert rejected.json()["request"]["status"] == "rejected"
    assert audit.events[-1]["action"] == "remediation.request.reject"

    # Repeat reject returns 409
    replay_reject = admin2_client.post(
        f"/api/v1/remediation/requests/{req2['id']}/reject", json={"reason": "twice"}
    )
    assert replay_reject.status_code == 409

    # Status filter on list requests
    pending = admin2_client.get("/api/v1/remediation/requests?status=pending_approval")
    assert pending.status_code == 200
    assert pending.json()["requests"] == []
    approved_list = admin2_client.get("/api/v1/remediation/requests?status=approved_dry_run")
    assert approved_list.status_code == 200
    assert len(approved_list.json()["requests"]) == 1


def test_postgres_store_uses_set_config_and_not_set_local() -> None:
    source = ROUTER_PATH.read_text(encoding="utf-8")
    assert "SELECT set_config('app.tenant_id', %s, true)" in source
    assert "SET LOCAL" not in source.upper()


def test_ast_no_banned_imports_or_os_system() -> None:
    source = ROUTER_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(ROUTER_PATH))
    banned = {"subprocess", "pty", "httpx"}

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".", 1)[0]
                assert root not in banned, f"Banned import detected: {alias.name}"
        elif isinstance(node, ast.ImportFrom) and node.module:
            root = node.module.split(".", 1)[0]
            assert root not in banned, f"Banned import-from detected: {node.module}"
        elif isinstance(node, ast.Call):
            if (
                isinstance(node.func, ast.Attribute)
                and node.func.attr == "system"
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "os"
            ):
                raise AssertionError("Banned call os.system(...) detected")
