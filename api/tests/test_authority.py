"""Unit and FastAPI TestClient tests for Phase 53 attribute-level authority & overrides."""

from __future__ import annotations

import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from connectors.resolution.precedence import (  # noqa: E402
    authority_policy_enabled,
    resolve_attributes_with_provenance,
)

from app.auth import AuthContext, get_current_tenant  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import authority as authority_router  # noqa: E402


def _sample_records(now: datetime) -> list[dict[str, Any]]:
    return [
        {
            "source_system": "servicenow",
            "source_type": "servicenow",
            "source_instance_id": "snow-prod-1",
            "external_id": "ci-100",
            "observed_time": (now - timedelta(hours=3)).isoformat(),
            "ingested_time": (now - timedelta(hours=3)).isoformat(),
            "attributes": {"owner_team": "legacy-ops", "os_version": "22.04"},
        },
        {
            "source_system": "dynatrace",
            "source_type": "dynatrace",
            "source_instance_id": "dt-prod-1",
            "external_id": "HOST-100",
            "observed_time": (now - timedelta(minutes=5)).isoformat(),
            "ingested_time": (now - timedelta(minutes=4)).isoformat(),
            "attributes": {"owner_team": "platform-sre", "os_version": "24.04"},
        },
    ]


def test_authority_policy_feature_flag_and_stale_fallback_modes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 17, 12, 0, 0, tzinfo=UTC)
    records = _sample_records(now)
    policy = {
        "owner_team": {
            "authorities": ["servicenow", "dynatrace"],
            "max_age_seconds": 3600,
            "stale_fallback": "allow_lower_rank_if_fresh",
            "enabled": True,
        }
    }

    # Default false: falls back to DEFAULT_SOURCE_PRECEDENCE (servicenow > dynatrace)
    monkeypatch.delenv("AUTHORITY_POLICY_ENABLED", raising=False)
    assert authority_policy_enabled() is False
    merged_off, res_off, conflicts_off = resolve_attributes_with_provenance(
        records, authority_policy=policy, now=now
    )
    assert merged_off["owner_team"] == "legacy-ops"
    assert res_off["owner_team"]["resolution_reason"] == "source_precedence"
    assert len(conflicts_off) == 2

    # Enabled: allow_lower_rank_if_fresh picks fresh dynatrace over stale servicenow
    monkeypatch.setenv("AUTHORITY_POLICY_ENABLED", "true")
    assert authority_policy_enabled() is True
    merged_fresh, res_fresh, conflicts_fresh = resolve_attributes_with_provenance(
        records, authority_policy=policy, now=now
    )
    assert merged_fresh["owner_team"] == "platform-sre"
    assert res_fresh["owner_team"]["resolution_reason"] == "stale_fallback_lower_rank_fresh"
    owner_conflict = next(c for c in conflicts_fresh if c["attribute_name"] == "owner_team")
    assert owner_conflict["status"] == "open"
    assert len(owner_conflict["competing_assertions"]) == 2
    assert {a["value"] for a in owner_conflict["competing_assertions"]} == {
        "legacy-ops",
        "platform-sre",
    }

    # keep_last_known: keeps top-ranked servicenow even when stale
    policy_keep = {
        "owner_team": {
            "authorities": ["servicenow", "dynatrace"],
            "max_age_seconds": 3600,
            "stale_fallback": "keep_last_known",
            "enabled": True,
        }
    }
    merged_keep, res_keep, _ = resolve_attributes_with_provenance(
        records, authority_policy=policy_keep, now=now
    )
    assert merged_keep["owner_team"] == "legacy-ops"
    assert res_keep["owner_team"]["resolution_reason"] == "stale_fallback_keep_last_known"

    # mark_unknown: when all assertions are stale, omits attribute and sets reason
    policy_unknown = {
        "owner_team": {
            "authorities": ["servicenow", "dynatrace"],
            "max_age_seconds": 60,
            "stale_fallback": "mark_unknown",
            "enabled": True,
        }
    }
    merged_unk, res_unk, _ = resolve_attributes_with_provenance(
        records, authority_policy=policy_unknown, now=now
    )
    assert "owner_team" not in merged_unk
    assert res_unk["owner_team"]["value"] is None
    assert res_unk["owner_team"]["resolution_reason"] == "stale_fallback_mark_unknown"


def test_manual_override_wins_and_preserves_conflicts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTHORITY_POLICY_ENABLED", "true")
    now = datetime(2026, 12, 17, 12, 0, 0, tzinfo=UTC)
    records = _sample_records(now)

    merged, res, conflicts = resolve_attributes_with_provenance(
        records,
        manual_overrides={
            "owner_team": {
                "id": "ovr-1",
                "override_value": "security-ops",
                "actor": "admin-1",
                "reason": "Incident ownership transfer",
                "expires_at": (now + timedelta(days=1)).isoformat(),
            }
        },
        now=now,
    )
    assert merged["owner_team"] == "security-ops"
    assert res["owner_team"]["resolution_reason"] == "manual_override"
    owner_conflict = next(c for c in conflicts if c["attribute_name"] == "owner_team")
    assert owner_conflict["status"] == "overridden"
    assert len(owner_conflict["competing_assertions"]) == 2


def test_authority_endpoints_rbac_and_audit_logs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_a = uuid4()
    actor_id = uuid4()
    entity_id = uuid4()
    override_id = uuid4()
    audit_calls: list[dict[str, Any]] = []
    seen_tenants: list[UUID] = []

    def _fake_list_policies(
        dsn: str, tenant_id: UUID, entity_type: str | None
    ) -> list[dict[str, Any]]:
        seen_tenants.append(tenant_id)
        return [
            {
                "id": str(uuid4()),
                "entity_type": entity_type or "host",
                "attribute_name": "owner_team",
                "authorities": ["servicenow", "dynatrace"],
                "max_age_seconds": 3600,
                "stale_fallback": "allow_lower_rank_if_fresh",
                "enabled": True,
                "updated_by": str(actor_id),
                "updated_at": datetime.now(UTC).isoformat(),
            }
        ]

    def _fake_upsert_policy(
        dsn: str,
        tenant_id: UUID,
        entity_type: str,
        attribute_name: str,
        body: Any,
        updated_by: str,
    ) -> dict[str, Any]:
        seen_tenants.append(tenant_id)
        return {
            "id": str(uuid4()),
            "entity_type": entity_type,
            "attribute_name": attribute_name,
            "authorities": body.authorities,
            "max_age_seconds": body.max_age_seconds,
            "stale_fallback": body.stale_fallback,
            "enabled": body.enabled,
            "updated_by": updated_by,
            "updated_at": datetime.now(UTC).isoformat(),
        }

    def _fake_list_conflicts(
        dsn: str,
        tenant_id: UUID,
        status_filter: str | None,
        ent_id: UUID | None,
        limit: int,
    ) -> list[dict[str, Any]]:
        seen_tenants.append(tenant_id)
        return [
            {
                "id": str(uuid4()),
                "entity_id": str(ent_id or entity_id),
                "attribute_name": "owner_team",
                "winning_value": "platform-sre",
                "winning_source_instance_id": None,
                "resolution_reason": "stale_fallback_lower_rank_fresh",
                "competing_assertions": [
                    {"source_system": "servicenow", "value": "legacy-ops"},
                    {"source_system": "dynatrace", "value": "platform-sre"},
                ],
                "status": status_filter or "open",
                "detected_at": datetime.now(UTC).isoformat(),
                "updated_at": datetime.now(UTC).isoformat(),
            }
        ]

    def _fake_create_override(
        dsn: str,
        tenant_id: UUID,
        body: Any,
        actor: str,
    ) -> dict[str, Any]:
        seen_tenants.append(tenant_id)
        return {
            "id": str(override_id),
            "entity_id": str(body.entity_id),
            "attribute_name": body.attribute_name,
            "override_value": body.override_value,
            "actor": actor,
            "reason": body.reason,
            "expires_at": body.expires_at.isoformat() if body.expires_at else None,
            "revoked_at": None,
            "created_at": datetime.now(UTC).isoformat(),
        }

    def _fake_revoke_override(
        dsn: str,
        tenant_id: UUID,
        ovr_id: UUID,
    ) -> dict[str, Any]:
        seen_tenants.append(tenant_id)
        return {
            "id": str(ovr_id),
            "entity_id": str(entity_id),
            "attribute_name": "owner_team",
            "revoked_at": datetime.now(UTC).isoformat(),
        }

    async def _fake_audit(
        dsn: str,
        tenant_id: UUID,
        act_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        audit_calls.append(
            {
                "tenant_id": tenant_id,
                "actor_id": act_id,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return str(uuid4())

    monkeypatch.setattr(authority_router, "_list_policies_sync", _fake_list_policies)
    monkeypatch.setattr(authority_router, "_upsert_policy_sync", _fake_upsert_policy)
    monkeypatch.setattr(authority_router, "_list_conflicts_sync", _fake_list_conflicts)
    monkeypatch.setattr(authority_router, "_create_override_sync", _fake_create_override)
    monkeypatch.setattr(authority_router, "_revoke_override_sync", _fake_revoke_override)
    monkeypatch.setattr(authority_router, "append_audit_log", _fake_audit)

    current_role = {"role": "viewer"}

    async def _override_auth() -> AuthContext:
        return AuthContext(tenant_id=tenant_a, actor_id=actor_id, role=current_role["role"])

    app.dependency_overrides[get_current_tenant] = _override_auth
    try:
        client = TestClient(app)

        # Viewer can read policies and conflicts
        resp = client.get("/api/v1/authority/policies?entity_type=host")
        assert resp.status_code == 200
        assert resp.json()["tenant_id"] == str(tenant_a)
        assert len(resp.json()["policies"]) == 1

        resp = client.get(f"/api/v1/authority/conflicts?status=open&entity_id={entity_id}")
        assert resp.status_code == 200
        assert len(resp.json()["conflicts"]) == 1

        # Viewer gets 403 on write endpoints
        resp = client.put(
            "/api/v1/authority/policies/host/owner_team",
            json={
                "authorities": ["servicenow", "dynatrace"],
                "max_age_seconds": 3600,
                "stale_fallback": "allow_lower_rank_if_fresh",
                "enabled": True,
            },
        )
        assert resp.status_code == 403

        resp = client.post(
            "/api/v1/authority/overrides",
            json={
                "entity_id": str(entity_id),
                "attribute_name": "owner_team",
                "override_value": "security-ops",
                "reason": "Incident transfer",
            },
        )
        assert resp.status_code == 403

        resp = client.delete(f"/api/v1/authority/overrides/{override_id}")
        assert resp.status_code == 403

        # Operator/admin can mutate policies and overrides; audit_logs emitted on create & revoke
        current_role["role"] = "operator"
        resp = client.put(
            "/api/v1/authority/policies/host/owner_team",
            json={
                "authorities": ["dynatrace", "servicenow"],
                "max_age_seconds": 1800,
                "stale_fallback": "keep_last_known",
                "enabled": True,
            },
        )
        assert resp.status_code == 200
        assert resp.json()["policy"]["authorities"] == ["dynatrace", "servicenow"]

        resp = client.post(
            "/api/v1/authority/overrides",
            json={
                "entity_id": str(entity_id),
                "attribute_name": "owner_team",
                "override_value": "security-ops",
                "reason": "Incident transfer",
            },
        )
        assert resp.status_code == 201
        assert resp.json()["override"]["audit_log_id"] is not None

        resp = client.delete(f"/api/v1/authority/overrides/{override_id}")
        assert resp.status_code == 200
        assert resp.json()["override"]["audit_log_id"] is not None

        assert [c["action"] for c in audit_calls] == [
            "authority.override.create",
            "authority.override.revoke",
        ]
        assert all(t == tenant_a for t in seen_tenants)
    finally:
        app.dependency_overrides.clear()
