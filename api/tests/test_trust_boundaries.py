"""[HUMAN REVIEW] Consolidated trust-boundary negative security test suite (Phase 56, P56-04).

Covers all Python trust-boundary surfaces per D-56-03:
1. Cross-tenant isolation & forged source_instance_id / spoofed X-Tenant-ID rejection.
2. RBAC negative checks (viewer/operator denied admin/writeback/diagnostics/merge routes),
   webhook replay window enforcement, deterministic open-box correlation guardrails,
   and static verification of trg_audit_logs_immutable + FORCE ROW LEVEL SECURITY across
   Postgres migrations 00001..00027.
3. Pointer-only secret_ref hygiene (validate_secret_ref) and recursive diagnostics/error
   redaction (_redact_value, scrub_url_userinfo).
4. Python SSRF guards (resolve_and_pin_url, validate_webhook_url, ensure_no_url_userinfo)
   blocking cloud metadata, link-local, loopback, IPv4-mapped IPv6, and URL userinfo.
"""

from __future__ import annotations

import hashlib
import hmac
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.main import create_app
from app.routers import correlation_policies, reconciliation
from app.routers.admin import _redact_value
from app.routers.resolution import get_resolution_store
from app.routers.sources_freshness import get_sources_freshness_store
from app.routers.webhooks_alerts import WEBHOOK_REPLAY_WINDOW_SECONDS, _verify_hmac_signature
from app.secrets import validate_secret_ref
from app.ssrf import (
    SSRFValidationError,
    ensure_no_url_userinfo,
    resolve_and_pin_url,
    scrub_url_userinfo,
    validate_webhook_url,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = REPO_ROOT / "storage" / "postgres" / "migrations"

TENANT_A = uuid4()
TENANT_B = uuid4()
ACTOR_A = uuid4()
ACTOR_B = uuid4()
SOURCE_A = uuid4()
SOURCE_B = uuid4()
PLAN_B = uuid4()
LINK_B = uuid4()
EVENT_B = uuid4()

TOKEN_A_ADMIN = "zv-trust-tenant-a-admin"
TOKEN_A_OPERATOR = "zv-trust-tenant-a-operator"
TOKEN_A_VIEWER = "zv-trust-tenant-a-viewer"
TOKEN_A_AUDITOR = "zv-trust-tenant-a-auditor"
TOKEN_B_ADMIN = "zv-trust-tenant-b-admin"


class _StubTokenVerifier:
    def __init__(self, mapping: dict[str, AuthContext]) -> None:
        self._mapping = mapping

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._mapping.get(token_hash)


class _StubAuditLogger:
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
        entry_id = str(uuid4())
        self.entries.append(
            {
                "id": entry_id,
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return entry_id


class _TenantScopedFreshnessStore:
    """In-memory store simulating Postgres FORCE RLS by filtering strictly on tenant_id."""

    def __init__(self) -> None:
        now = datetime.now(UTC)
        self._rows: list[dict[str, Any]] = [
            {
                "tenant_id": str(TENANT_A),
                "source_instance_id": str(SOURCE_A),
                "source_type": "restapi",
                "signal_type": "metrics",
                "health_status": "healthy",
                "enabled": True,
                "paused": False,
                "fs_cadence_seconds": 60,
                "si_cadence_seconds": 60,
                "last_observed_time": now,
                "last_collected_time": now,
                "last_ingested_time": now,
                "fs_pause_reason": None,
                "si_pause_reason": None,
            },
            {
                "tenant_id": str(TENANT_B),
                "source_instance_id": str(SOURCE_B),
                "source_type": "restapi",
                "signal_type": "metrics",
                "health_status": "healthy",
                "enabled": True,
                "paused": False,
                "fs_cadence_seconds": 60,
                "si_cadence_seconds": 60,
                "last_observed_time": now,
                "last_collected_time": now,
                "last_ingested_time": now,
                "fs_pause_reason": None,
                "si_pause_reason": None,
            },
        ]

    async def list_freshness_rows(
        self,
        tenant_id: UUID,
        *,
        source_type: str | None = None,
        signal_type: str | None = None,
    ) -> list[dict[str, Any]]:
        out = [r for r in self._rows if r["tenant_id"] == str(tenant_id)]
        if source_type is not None:
            out = [r for r in out if r["source_type"] == source_type]
        if signal_type is not None:
            out = [r for r in out if r["signal_type"] == signal_type]
        return out


class _TenantScopedResolutionStore:
    """Simulates RLS-isolated entity merge links across tenants."""

    def __init__(self) -> None:
        self._links: dict[tuple[UUID, UUID], dict[str, Any]] = {
            (TENANT_B, LINK_B): {
                "link_id": str(LINK_B),
                "canonical_entity_id": str(uuid4()),
                "restored_entity_id": str(uuid4()),
                "status": "split",
            }
        }

    async def list_candidates_and_links(
        self, tenant_id: UUID, *, candidate_status: str = "pending"
    ) -> dict[str, Any]:
        return {"tenant_id": str(tenant_id), "candidates": [], "active_links": []}

    async def manual_merge(
        self,
        tenant_id: UUID,
        canonical_entity_id: UUID,
        merged_entity_id: UUID,
        *,
        reviewed_by: str,
        source_system: str | None = None,
    ) -> dict[str, Any]:
        return {
            "link_id": str(uuid4()),
            "canonical_entity_id": str(canonical_entity_id),
            "merged_entity_id": str(merged_entity_id),
            "status": "active",
            "attributes": {},
        }

    async def manual_split(
        self,
        tenant_id: UUID,
        link_id: UUID,
        *,
        reviewed_by: str,
    ) -> dict[str, Any]:
        key = (tenant_id, link_id)
        if key not in self._links:
            raise KeyError(f"Merge link {link_id} not found for tenant")
        return self._links[key]


def _build_client() -> tuple[TestClient, _StubAuditLogger]:
    app = create_app()
    audit = _StubAuditLogger()
    tokens = {
        hash_bearer_token(TOKEN_A_ADMIN): AuthContext(
            tenant_id=TENANT_A, role="admin", actor_id=ACTOR_A
        ),
        hash_bearer_token(TOKEN_A_OPERATOR): AuthContext(
            tenant_id=TENANT_A, role="operator", actor_id=ACTOR_A
        ),
        hash_bearer_token(TOKEN_A_VIEWER): AuthContext(
            tenant_id=TENANT_A, role="viewer", actor_id=ACTOR_A
        ),
        hash_bearer_token(TOKEN_A_AUDITOR): AuthContext(
            tenant_id=TENANT_A, role="auditor", actor_id=ACTOR_A
        ),
        hash_bearer_token(TOKEN_B_ADMIN): AuthContext(
            tenant_id=TENANT_B, role="admin", actor_id=ACTOR_B
        ),
    }
    app.dependency_overrides[get_token_verifier] = lambda: _StubTokenVerifier(tokens)
    app.dependency_overrides[get_audit_logger] = lambda: audit
    app.dependency_overrides[get_sources_freshness_store] = _TenantScopedFreshnessStore
    app.dependency_overrides[get_resolution_store] = _TenantScopedResolutionStore
    return TestClient(app), audit


# ---------------------------------------------------------------------------
# 1. Cross-tenant isolation & forged source_instance_id / X-Tenant-ID rejection
# ---------------------------------------------------------------------------


def test_spoofed_tenant_header_and_query_param_cannot_leak_foreign_source_instance() -> None:
    """Tenant A with spoofed X-Tenant-ID / tenant_id query only sees Tenant A source_instance_id."""
    client, _ = _build_client()

    resp = client.get(
        f"/api/v1/sources/freshness?tenant_id={TENANT_B}&source_instance_id={SOURCE_B}",
        headers={
            "Authorization": f"Bearer {TOKEN_A_ADMIN}",
            "X-Tenant-ID": str(TENANT_B),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    returned_tenants = {item["tenant_id"] for item in body["items"]}
    returned_sources = {item["source_instance_id"] for item in body["items"]}
    assert returned_tenants == {str(TENANT_A)}
    assert returned_sources == {str(SOURCE_A)}
    assert str(SOURCE_B) not in returned_sources


def test_cross_tenant_reconciliation_plan_and_resolution_split_denied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Tenant A cannot read, approve, or apply Tenant B's reconciliation plan or split its link."""
    client, _ = _build_client()

    def _fake_get_plan(dsn: str, tenant_id: UUID, plan_id: UUID) -> dict[str, Any] | None:
        if tenant_id == TENANT_B and plan_id == PLAN_B:
            return {
                "id": str(PLAN_B),
                "tenant_id": str(TENANT_B),
                "source_instance_id": str(SOURCE_B),
                "adapter_id": "servicenow-prod",
                "direction": "outbound",
                "status": "draft",
            }
        return None

    monkeypatch.setattr(reconciliation, "_get_plan_sync", _fake_get_plan)

    # Tenant A attempting to view or approve Tenant B's plan gets 404 even with spoofed header
    headers_a = {
        "Authorization": f"Bearer {TOKEN_A_ADMIN}",
        "X-Tenant-ID": str(TENANT_B),
    }
    assert (
        client.get(f"/api/v1/reconciliation/plans/{PLAN_B}", headers=headers_a).status_code == 404
    )
    assert (
        client.post(f"/api/v1/reconciliation/plans/{PLAN_B}/approve", headers=headers_a).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/reconciliation/plans/{PLAN_B}/apply",
            headers=headers_a,
            json={"confirm_writeback": True},
        ).status_code
        == 404
    )

    # Tenant A attempting to split Tenant B's entity merge link gets 404
    split_resp = client.post(f"/api/v1/resolution/{LINK_B}/split", headers=headers_a)
    assert split_resp.status_code == 404


def test_cross_tenant_correlation_event_read_denied(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tenant A cannot fetch Tenant B's AlertEvent even with spoofed X-Tenant-ID."""
    client, _ = _build_client()

    def _fake_get_event(dsn: str, tenant_id: str, event_id: UUID) -> dict[str, Any] | None:
        if tenant_id == str(TENANT_B) and event_id == EVENT_B:
            return {"alert_event_id": str(EVENT_B), "tenant_id": str(TENANT_B)}
        return None

    monkeypatch.setattr(correlation_policies, "_get_event_sync", _fake_get_event)

    resp = client.get(
        f"/api/v1/correlation/events/{EVENT_B}",
        headers={
            "Authorization": f"Bearer {TOKEN_A_ADMIN}",
            "X-Tenant-ID": str(TENANT_B),
        },
    )
    assert resp.status_code == 404


def test_unauthenticated_request_rejected_even_with_spoofed_tenant_header() -> None:
    """Requests without valid Bearer token receive 401 regardless of X-Tenant-ID."""
    client, _ = _build_client()
    resp = client.get(
        "/api/v1/sources/freshness",
        headers={"X-Tenant-ID": str(TENANT_A)},
    )
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# 2. RBAC negative checks, replay window, open-box guardrail & static SQL RLS
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("token", [TOKEN_A_VIEWER, TOKEN_A_OPERATOR, TOKEN_A_AUDITOR])
def test_non_admin_roles_denied_cmdb_writeback_and_diagnostics_bundle(token: str) -> None:
    """viewer, operator, and auditor receive 403 on cmdb:writeback and admin diagnostics bundle."""
    client, _ = _build_client()
    headers = {"Authorization": f"Bearer {token}"}

    approve_resp = client.post(
        f"/api/v1/reconciliation/plans/{PLAN_B}/approve",
        headers=headers,
    )
    assert approve_resp.status_code == 403

    apply_resp = client.post(
        f"/api/v1/reconciliation/plans/{PLAN_B}/apply",
        headers=headers,
        json={"confirm_writeback": True},
    )
    assert apply_resp.status_code == 403

    diag_resp = client.post("/api/v1/admin/diagnostics/bundle", headers=headers)
    assert diag_resp.status_code == 403

    webhook_resp = client.post(
        "/api/v1/webhooks/alerts/endpoints",
        headers=headers,
        json={
            "source_instance_id": str(SOURCE_A),
            "name": "unpriv-hook",
            "source_type": "pagerduty",
            "auth_mode": "hmac_sha256",
            "secret_ref": "vault://kv/zenvora/hooks/pd",
        },
    )
    assert webhook_resp.status_code == 403


@pytest.mark.parametrize("token", [TOKEN_A_VIEWER, TOKEN_A_AUDITOR])
def test_viewer_and_auditor_denied_entity_merge_split_and_policy_write(token: str) -> None:
    """viewer and auditor receive 403 on entity resolution merge/split and correlation writes."""
    client, _ = _build_client()
    headers = {"Authorization": f"Bearer {token}"}

    merge_resp = client.post(
        "/api/v1/resolution/merge",
        headers=headers,
        json={
            "canonical_entity_id": str(uuid4()),
            "merged_entity_id": str(uuid4()),
        },
    )
    assert merge_resp.status_code == 403

    split_resp = client.post(f"/api/v1/resolution/{uuid4()}/split", headers=headers)
    assert split_resp.status_code == 403

    policy_resp = client.put(
        "/api/v1/correlation/policy",
        headers=headers,
        json={"audit": {"llm_enabled": False, "require_explanation": True}},
    )
    assert policy_resp.status_code == 403


def test_open_box_correlation_rejects_llm_enabled_true() -> None:
    """Phase 48 Matrix #7: deterministic open-box correlation rejects llm_enabled=True with 422."""
    client, _ = _build_client()
    resp = client.put(
        "/api/v1/correlation/policy",
        headers={"Authorization": f"Bearer {TOKEN_A_ADMIN}"},
        json={
            "audit": {
                "llm_enabled": True,
                "require_explanation": True,
            }
        },
    )
    assert resp.status_code == 422


def test_webhook_hmac_replay_window_rejects_stale_and_forged_signatures() -> None:
    """Webhook HMAC verification rejects timestamps outside the 300s replay window."""
    secret = "test-webhook-signing-secret"
    body = b'{"alert":"disk_full","host":"db-01"}'
    now_ts = 1_700_000_000.0
    stale_ts = str(int(now_ts - WEBHOOK_REPLAY_WINDOW_SECONDS - 60))
    fresh_ts = str(int(now_ts - 10))

    stale_sig = hmac.new(
        secret.encode("utf-8"),
        f"{stale_ts}.".encode() + body,
        hashlib.sha256,
    ).hexdigest()
    fresh_sig = hmac.new(
        secret.encode("utf-8"),
        f"{fresh_ts}.".encode() + body,
        hashlib.sha256,
    ).hexdigest()

    assert (
        _verify_hmac_signature(
            {"X-Zenvora-Timestamp": stale_ts, "X-Zenvora-Signature-256": f"sha256={stale_sig}"},
            body,
            secret,
            now_epoch=now_ts,
        )
        is False
    )
    assert (
        _verify_hmac_signature(
            {"X-Zenvora-Timestamp": fresh_ts, "X-Zenvora-Signature-256": "sha256=deadbeef"},
            body,
            secret,
            now_epoch=now_ts,
        )
        is False
    )
    assert (
        _verify_hmac_signature(
            {"X-Zenvora-Timestamp": fresh_ts, "X-Zenvora-Signature-256": f"sha256={fresh_sig}"},
            body,
            secret,
            now_epoch=now_ts,
        )
        is True
    )


def test_postgres_audit_logs_immutable_and_force_rls_across_all_migrations() -> None:
    """Verify trg_audit_logs_immutable and FORCE ROW LEVEL SECURITY across 00001..00027."""
    audit_migration = MIGRATIONS_DIR / "00005_rca_resolution_enterprise.sql"
    assert audit_migration.is_file(), f"Missing migration: {audit_migration}"
    audit_sql = audit_migration.read_text(encoding="utf-8")
    assert "REVOKE UPDATE, DELETE ON audit_logs FROM zenvora_app;" in audit_sql
    assert "CREATE TRIGGER trg_audit_logs_immutable" in audit_sql
    assert "BEFORE UPDATE OR DELETE ON audit_logs" in audit_sql

    migration_files = sorted(MIGRATIONS_DIR.glob("000*.sql"))
    assert len(migration_files) >= 27, f"Expected >=27 migrations, found {len(migration_files)}"

    total_tables = 0
    total_force_rls = 0
    for sql_file in migration_files:
        text = sql_file.read_text(encoding="utf-8")
        # Only inspect the Goose Up section before "-- +goose Down"
        up_section = text.split("-- +goose Down", 1)[0]
        table_count = len(re.findall(r"\bCREATE TABLE\b", up_section))
        force_rls_count = len(re.findall(r"\bFORCE ROW LEVEL SECURITY\b", up_section))
        assert force_rls_count >= table_count, (
            f"{sql_file.name}: {table_count} CREATE TABLE statements "
            f"but only {force_rls_count} FORCE ROW LEVEL SECURITY statements"
        )
        total_tables += table_count
        total_force_rls += force_rls_count

    assert total_tables >= 88
    assert total_force_rls >= total_tables


# ---------------------------------------------------------------------------
# 3. secret_ref hygiene & recursive log/diagnostics redaction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_ref",
    [
        "password=SuperSecret123",
        "secret=inline-token",
        "api_key=abc123456",
        "Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig",
        "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature123",
        "-----BEGIN PRIVATE KEY-----MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw-----END PRIVATE KEY-----",
        "sk-live-1234567890abcdef",
        "ghp_1234567890abcdefghijklmnop",
        "AKIAIOSFODNN7EXAMPLE",
        "http://vault.internal/v1/kv/secret",
        "vault://kv/../escape/secret",
        "vault:///leading/slash",
        "env:AWS_SECRET_ACCESS_KEY",
        "user:pass@vault.local/kv/secret",
        "kv\\windows\\path",
        "single-segment-only",
    ],
)
def test_validate_secret_ref_rejects_inline_secrets_and_invalid_pointers(bad_ref: str) -> None:
    """validate_secret_ref rejects inline passwords, JWTs, PEMs, traversal, and raw creds."""
    with pytest.raises(ValueError):
        validate_secret_ref(bad_ref)


@pytest.mark.parametrize(
    "good_ref",
    [
        "vault://kv/zenvora/connectors/servicenow",
        "kv/data/zenvora/storage/array01#password",
        "env:ZENVORA_SERVICENOW_TOKEN",
    ],
)
def test_validate_secret_ref_accepts_pointer_formats(good_ref: str) -> None:
    assert validate_secret_ref(good_ref) == good_ref


def test_redact_value_masks_secret_keys_and_pii_patterns() -> None:
    """_redact_value masks secret keys and PII inside nested diagnostics/error structures."""
    payload = {
        "database_dsn": "postgresql://zenvora:supersecret@10.0.0.5:5432/zenvora",
        "nested": {
            "admin_password": "correct-horse-battery-staple",
            "api_key": "zv-live-key",
            "jwt_token": "tok-value",
            "client_secret": "sec-value",
            "tls_private_key": "-----BEGIN PRIVATE KEY-----",
            "operator_note": (
                "Contact alice@corp.example from 10.24.8.19 with Bearer secret-token-999"
            ),
        },
        "items": [{"webhook_secret": "hook-sec"}],
    }
    redacted = _redact_value(payload)
    assert redacted["database_dsn"] == "[REDACTED]"
    assert redacted["nested"]["admin_password"] == "[REDACTED]"
    assert redacted["nested"]["api_key"] == "[REDACTED]"
    assert redacted["nested"]["jwt_token"] == "[REDACTED]"
    assert redacted["nested"]["client_secret"] == "[REDACTED]"
    assert redacted["nested"]["tls_private_key"] == "[REDACTED]"
    assert redacted["items"][0]["webhook_secret"] == "[REDACTED]"
    assert "alice@corp.example" not in redacted["nested"]["operator_note"]
    assert "10.24.8.19" not in redacted["nested"]["operator_note"]
    assert "secret-token-999" not in redacted["nested"]["operator_note"]


def test_scrub_url_userinfo_redacts_embedded_credentials() -> None:
    """scrub_url_userinfo strips user:pass@ from HTTP, Postgres, and Redis URLs."""
    raw = (
        "connect failed: https://svc:topsecret@api.example.com/v1 "
        "and postgresql://admin:pw123@db.internal:5432/zenvora"
    )
    scrubbed = scrub_url_userinfo(raw)
    assert "topsecret" not in scrubbed
    assert "pw123" not in scrubbed
    assert "https://[REDACTED]@api.example.com/v1" in scrubbed
    assert "postgresql://[REDACTED]@db.internal:5432/zenvora" in scrubbed


# ---------------------------------------------------------------------------
# 4. Python SSRF guards (link-local metadata, loopback, private, userinfo)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "blocked_url",
    [
        "http://169.254.169.254/latest/meta-data/",
        "https://169.254.169.254/latest/api/token",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://[fe80::1]/status",
        "http://127.0.0.1:8080/admin",
        "http://[::1]:8080/admin",
        "http://[::ffff:127.0.0.1]/admin",
        "http://0.0.0.0:9443/metrics",
        "http://10.0.0.5/internal",
        "http://192.168.1.10/router",
        "file:///etc/passwd",
        "gopher://127.0.0.1:6379/_INFO",
        "https://user:pass@93.184.216.34/webhook",
    ],
)
def test_ssrf_resolve_and_pin_blocks_metadata_loopback_private_and_userinfo(
    blocked_url: str,
) -> None:
    """resolve_and_pin_url and validate_webhook_url reject all disallowed SSRF targets."""
    with pytest.raises(SSRFValidationError):
        resolve_and_pin_url(blocked_url, allow_private=False)
    with pytest.raises(SSRFValidationError):
        validate_webhook_url(blocked_url, allow_private=False)


@pytest.mark.parametrize(
    "always_blocked_url",
    [
        "http://169.254.169.254/latest/meta-data/",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://[fe80::1]/",
        "http://0.0.0.0/",
        "http://[::]/",
    ],
)
def test_ssrf_always_blocks_metadata_and_unspecified_even_when_allow_private_true(
    always_blocked_url: str,
) -> None:
    """Link-local cloud metadata and unspecified IPs remain blocked even with allow_private=True."""
    with pytest.raises(SSRFValidationError):
        resolve_and_pin_url(always_blocked_url, allow_private=True)


@pytest.mark.parametrize(
    "bad_userinfo_url",
    [
        "",
        "   ",
        "https://admin:secret@array.corp.local/redfish/v1",
        "https://tokenonly@array.corp.local/api",
    ],
)
def test_ensure_no_url_userinfo_rejects_empty_and_embedded_credentials(
    bad_userinfo_url: str,
) -> None:
    with pytest.raises(ValueError):
        ensure_no_url_userinfo(bad_userinfo_url)
