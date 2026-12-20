"""Unit and FastAPI TestClient tests for Phase 53 inventory adapters & reconciliation."""

from __future__ import annotations

import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from connectors.inventory.templates import resolve_allowlisted_template  # noqa: E402

from app.auth import AuthContext, get_current_tenant  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import reconciliation as reconciliation_router  # noqa: E402


def test_allowlisted_template_resolution_and_sql_injection_guard() -> None:
    resolved = resolve_allowlisted_template(
        "generic_hosts_v1",
        {"environment": "prod", "limit": 250},
        max_rows=500,
        timeout_seconds=15,
    )
    assert resolved.template_ref == "generic_hosts_v1"
    assert resolved.bound_params["environment"] == "prod"
    assert resolved.bound_params["limit"] == 250
    assert resolved.max_rows == 500
    assert resolved.timeout_seconds == 15

    # Unknown template_ref is rejected
    with pytest.raises(ValueError):
        resolve_allowlisted_template("arbitrary_custom_query_v1", {})

    # Raw SQL strings passed as template_ref are rejected
    with pytest.raises(ValueError):
        resolve_allowlisted_template("SELECT * FROM inventory_hosts_readonly; --", {})

    # Wrong parameter types are rejected
    with pytest.raises(ValueError):
        resolve_allowlisted_template("generic_hosts_v1", {"limit": "not-an-int"})


def test_reconciliation_adapters_dry_run_circuit_breaker_and_writeback_rbac(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = uuid4()
    actor_id = uuid4()
    adapters_store: dict[str, dict[str, Any]] = {}
    plans_store: dict[str, dict[str, Any]] = {}
    audit_calls: list[dict[str, Any]] = []

    def _fake_list_adapters(dsn: str, t_id: UUID) -> list[dict[str, Any]]:
        assert t_id == tenant_id
        return list(adapters_store.values())

    def _fake_upsert_adapter(dsn: str, t_id: UUID, validated: dict[str, Any]) -> dict[str, Any]:
        assert t_id == tenant_id
        row = {
            "id": str(uuid4()),
            "tenant_id": str(t_id),
            "source_instance_id": validated.get("source_instance_id"),
            "adapter_id": validated["adapter_id"],
            "adapter_kind": validated["adapter_kind"],
            "mode": validated["mode"],
            "read_only": True,
            "arbitrary_sql_forbidden": True,
            "secret_ref": validated.get("secret_ref"),
            "config": {
                k: validated[k]
                for k in (
                    "base_url",
                    "allowlisted_queries",
                    "field_mappings",
                    "reconciliation_policy",
                    "cmdb_writeback_enabled",
                    "cadence_seconds",
                    "max_batch_size",
                )
                if k in validated and validated[k] is not None
            },
            "enabled": bool(validated.get("enabled", True)),
            "created_at": datetime.now(UTC).isoformat(),
            "updated_at": datetime.now(UTC).isoformat(),
        }
        adapters_store[validated["adapter_id"]] = row
        return row

    def _fake_get_adapter(dsn: str, t_id: UUID, adapter_id: str) -> dict[str, Any] | None:
        assert t_id == tenant_id
        row = adapters_store.get(adapter_id)
        if row is None:
            return None
        merged = dict(row)
        merged.update(row.get("config", {}))
        return merged

    def _fake_insert_plan(
        dsn: str,
        t_id: UUID,
        adapter_id: str,
        source_instance_id: UUID | None,
        plan: Any,
        created_by: str,
    ) -> dict[str, Any]:
        assert t_id == tenant_id
        plan_id = str(uuid4())
        row = {
            "id": plan_id,
            "tenant_id": str(t_id),
            "adapter_id": adapter_id,
            "source_instance_id": str(source_instance_id) if source_instance_id else None,
            "direction": plan.direction,
            "status": plan.status,
            "dry_run": plan.dry_run,
            "summary_stats": plan.summary_stats,
            "diff_items": plan.diff_items,
            "created_by": created_by,
            "approved_by": None,
            "approved_at": None,
            "applied_at": None,
            "audit_log_id": None,
            "created_at": datetime.now(UTC).isoformat(),
        }
        plans_store[plan_id] = row
        return row

    def _fake_get_plan(dsn: str, t_id: UUID, plan_id: UUID) -> dict[str, Any] | None:
        assert t_id == tenant_id
        return plans_store.get(str(plan_id))

    def _fake_list_plans(
        dsn: str,
        t_id: UUID,
        status_filter: str | None,
        limit: int,
        offset: int,
    ) -> list[dict[str, Any]]:
        assert t_id == tenant_id
        items = list(plans_store.values())
        if status_filter:
            items = [p for p in items if p["status"] == status_filter]
        return items[offset : offset + limit]

    def _fake_approve_plan(
        dsn: str,
        t_id: UUID,
        plan_id: UUID,
        approved_by: str,
        audit_id: str,
    ) -> dict[str, Any] | None:
        assert t_id == tenant_id
        row = plans_store.get(str(plan_id))
        if row is None or row["status"] != "draft":
            return None
        row["status"] = "approved"
        row["approved_by"] = approved_by
        row["approved_at"] = datetime.now(UTC).isoformat()
        row["audit_log_id"] = audit_id
        return row

    def _fake_apply_plan(
        dsn: str,
        t_id: UUID,
        plan_id: UUID,
        audit_id: str,
    ) -> dict[str, Any] | None:
        assert t_id == tenant_id
        row = plans_store.get(str(plan_id))
        if row is None or row["status"] != "approved":
            return None
        row["status"] = "applied"
        row["dry_run"] = False
        row["applied_at"] = datetime.now(UTC).isoformat()
        row["audit_log_id"] = audit_id
        return row

    async def _fake_audit(
        dsn: str,
        t_id: UUID,
        act_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        audit_id = str(uuid4())
        audit_calls.append(
            {
                "id": audit_id,
                "tenant_id": t_id,
                "actor_id": act_id,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return audit_id

    monkeypatch.setattr(reconciliation_router, "_list_adapters_sync", _fake_list_adapters)
    monkeypatch.setattr(reconciliation_router, "_upsert_adapter_sync", _fake_upsert_adapter)
    monkeypatch.setattr(reconciliation_router, "_get_adapter_sync", _fake_get_adapter)
    monkeypatch.setattr(reconciliation_router, "_insert_plan_sync", _fake_insert_plan)
    monkeypatch.setattr(reconciliation_router, "_get_plan_sync", _fake_get_plan)
    monkeypatch.setattr(reconciliation_router, "_list_plans_sync", _fake_list_plans)
    monkeypatch.setattr(reconciliation_router, "_approve_plan_sync", _fake_approve_plan)
    monkeypatch.setattr(reconciliation_router, "_apply_plan_sync", _fake_apply_plan)
    monkeypatch.setattr(reconciliation_router, "append_audit_log", _fake_audit)

    current_role = {"role": "operator"}

    async def _override_auth() -> AuthContext:
        return AuthContext(tenant_id=tenant_id, actor_id=actor_id, role=current_role["role"])

    app.dependency_overrides[get_current_tenant] = _override_auth
    try:
        client = TestClient(app)

        # 1. standalone_no_cmdb adapter creation with zero CMDB config
        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "standalone-native",
                "adapter_kind": "native_zenvora",
                "mode": "standalone_no_cmdb",
            },
        )
        assert resp.status_code == 201
        assert resp.json()["mode"] == "standalone_no_cmdb"
        assert resp.json()["read_only"] is True
        assert resp.json()["arbitrary_sql_forbidden"] is True

        # 2. Inline secret rejected via validate_secret_ref (422)
        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "bad-secret-adapter",
                "adapter_kind": "readonly_db_allowlisted",
                "mode": "cmdb_enrichment",
                "source_instance_id": str(uuid4()),
                "secret_ref": "plaintext-password-123",
                "allowlisted_queries": [
                    {
                        "query_id": "q1",
                        "engine": "postgres",
                        "signal_type": "entities",
                        "template_ref": "generic_hosts_v1",
                        "params": {"limit": 100},
                    }
                ],
            },
        )
        assert resp.status_code == 422

        # 3. Private-IP SSRF rejected via validate_webhook_url (422)
        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "ssrf-adapter",
                "adapter_kind": "cmdb_generic_api",
                "mode": "cmdb_enrichment",
                "source_instance_id": str(uuid4()),
                "secret_ref": "env:ZENVORA_CMDB_TOKEN",
                "base_url": "http://169.254.169.254/latest/meta-data",
            },
        )
        assert resp.status_code == 422

        # 4. Raw SQL / unknown template_ref rejected (422)
        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "raw-sql-adapter",
                "adapter_kind": "readonly_db_allowlisted",
                "mode": "cmdb_enrichment",
                "source_instance_id": str(uuid4()),
                "secret_ref": "env:ZENVORA_DB_DSN",
                "allowlisted_queries": [
                    {
                        "query_id": "q_raw",
                        "engine": "postgres",
                        "signal_type": "entities",
                        "template_ref": "generic_hosts_v1",
                        "sql": "SELECT * FROM pg_shadow",
                    }
                ],
            },
        )
        assert resp.status_code == 422

        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "unknown-tpl-adapter",
                "adapter_kind": "readonly_db_allowlisted",
                "mode": "cmdb_enrichment",
                "source_instance_id": str(uuid4()),
                "secret_ref": "env:ZENVORA_DB_DSN",
                "allowlisted_queries": [
                    {
                        "query_id": "q_unknown",
                        "engine": "postgres",
                        "signal_type": "entities",
                        "template_ref": "not_an_allowlisted_template",
                        "params": {},
                    }
                ],
            },
        )
        assert resp.status_code == 422

        # Valid readonly_db_allowlisted adapter succeeds
        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "ro-db-valid",
                "adapter_kind": "readonly_db_allowlisted",
                "mode": "cmdb_enrichment",
                "source_instance_id": str(uuid4()),
                "secret_ref": "env:ZENVORA_DB_DSN",
                "allowlisted_queries": [
                    {
                        "query_id": "hosts_prod_sync",
                        "engine": "postgres",
                        "signal_type": "entities",
                        "template_ref": "generic_hosts_v1",
                        "params": {"environment": "prod", "limit": 100},
                    }
                ],
            },
        )
        assert resp.status_code == 201

        # 5. Dry-run-first reconciliation plan (dry_run=True)
        resp = client.post(
            "/api/v1/reconciliation/plans",
            json={
                "adapter_id": "standalone-native",
                "direction": "inbound_enrich",
                "zenvora_entities": [
                    {"canonical_id": "host-1", "fqdn": "web-01.internal", "owner_team": "sre"}
                ],
                "external_records": [
                    {"external_id": "ci-1", "fqdn": "web-01.internal", "owner_team": "platform"}
                ],
            },
        )
        assert resp.status_code == 201
        inbound_plan = resp.json()
        assert inbound_plan["dry_run"] is True
        assert inbound_plan["status"] == "draft"

        # Authoritative-sync ServiceNow adapter (opted in to CMDB writeback)
        resp = client.post(
            "/api/v1/inventory/adapters",
            json={
                "adapter_id": "snow-auth-sync",
                "adapter_kind": "cmdb_servicenow",
                "mode": "authoritative_sync",
                "source_instance_id": str(uuid4()),
                "secret_ref": "env:ZENVORA_SNOW_TOKEN",
                "cmdb_writeback_enabled": True,
            },
        )
        assert resp.status_code == 201

        # Outbound CMDB sync plan (zero tombstones, within circuit breaker)
        resp = client.post(
            "/api/v1/reconciliation/plans",
            json={
                "adapter_id": "snow-auth-sync",
                "direction": "outbound_cmdb_sync",
                "zenvora_entities": [
                    {"fqdn": "web-01.internal", "owner_team": "sre"},
                    {"fqdn": "app-01.internal", "owner_team": "sre"},
                ],
                "external_records": [
                    {"fqdn": "web-01.internal", "owner_team": "sre"}
                ],
            },
        )
        assert resp.status_code == 201
        plan_data = resp.json()
        assert plan_data["dry_run"] is True
        assert plan_data["status"] == "draft"
        plan_id = plan_data["id"]

        # 6. max_tombstone_ratio > 0.20 triggers blocked_mass_delete circuit breaker
        resp = client.post(
            "/api/v1/reconciliation/plans",
            json={
                "adapter_id": "standalone-native",
                "direction": "outbound_cmdb_sync",
                "zenvora_entities": [],
                "external_records": [
                    {"external_id": "ci-1", "fqdn": "web-01.internal"},
                    {"external_id": "ci-2", "fqdn": "web-02.internal"},
                ],
                "max_tombstone_ratio": 0.20,
            },
        )
        assert resp.status_code == 201
        blocked_plan = resp.json()
        assert blocked_plan["status"] == "blocked_mass_delete"

        # 7. cmdb:writeback RBAC: operator & viewer get 403 on approve/apply
        for role in ("viewer", "operator"):
            current_role["role"] = role
            assert client.post(f"/api/v1/reconciliation/plans/{plan_id}/approve").status_code == 403
            assert (
                client.post(
                    f"/api/v1/reconciliation/plans/{plan_id}/apply",
                    json={"confirm_writeback": True, "cmdb_writeback_enabled": True},
                ).status_code
                == 403
            )

        # Admin can approve, and blocked_mass_delete cannot be approved (409)
        current_role["role"] = "admin"
        assert (
            client.post(f"/api/v1/reconciliation/plans/{blocked_plan['id']}/approve").status_code
            == 409
        )

        resp = client.post(f"/api/v1/reconciliation/plans/{plan_id}/approve")
        assert resp.status_code == 200
        assert resp.json()["status"] == "approved"
        assert resp.json()["audit_log_id"] is not None

        # Applying without cmdb_writeback_enabled returns 501 unsupported_op
        resp = client.post(
            f"/api/v1/reconciliation/plans/{plan_id}/apply",
            json={"confirm_writeback": True, "cmdb_writeback_enabled": False},
        )
        assert resp.status_code == 501
        assert resp.json()["detail"]["error_class"] == "unsupported_op"

        # Applying with cmdb_writeback_enabled=True succeeds and emits audit log
        resp = client.post(
            f"/api/v1/reconciliation/plans/{plan_id}/apply",
            json={"confirm_writeback": True, "cmdb_writeback_enabled": True},
        )
        assert resp.status_code == 200
        assert resp.json()["status"] == "applied"
        assert resp.json()["dry_run"] is False
        assert resp.json()["audit_log_id"] is not None

        assert [c["action"] for c in audit_calls] == [
            "reconciliation.plan.approved",
            "reconciliation.plan.applied",
        ]
    finally:
        app.dependency_overrides.clear()
