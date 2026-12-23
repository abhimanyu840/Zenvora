"""Phase 33 (U12-01..U12-13) admin governance endpoints and security gates tests."""

from __future__ import annotations

import hashlib
import hmac
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.config import Settings, get_settings
from app.main import create_app
from app.routers import admin as admin_router
from app.routers.admin import (
    MAX_DIAGNOSTICS_BUNDLE_BYTES,
    CsvImportResponse,
    LicenseStatusResponse,
    PiiMaskingRules,
    TenantSettingsPayload,
    TenantSummary,
    _redact_value,
    get_admin_store,
)
from app.routers.enterprise import get_enterprise_store
from app.routers.resolution import get_resolution_store

TENANT_A = uuid4()
PLATFORM_TENANT = UUID("00000000-0000-0000-0000-000000000001")
ACTOR_ADMIN = uuid4()


class InMemoryAuditLogger:
    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str | None = None,
        details: dict[str, Any] | None = None,
        **_: Any,
    ) -> None:
        self.events.append(
            {
                "id": str(uuid4()),
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "details": details or {},
                "created_at": datetime.now(UTC).isoformat(),
            }
        )


class StubTokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = {hash_bearer_token(k): v for k, v in tokens.items()}

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


class InMemoryAdminStore:
    def __init__(self) -> None:
        self.users: list[dict[str, Any]] = [
            {
                "id": str(ACTOR_ADMIN),
                "tenant_id": str(TENANT_A),
                "email": "admin@zenvora.local",
                "display_name": "Admin User",
                "role": "admin",
                "teams": ["platform"],
                "status": "active",
                "last_active_at": datetime.now(UTC).isoformat(),
                "token_version": 1,
                "created_at": datetime.now(UTC).isoformat(),
            }
        ]
        self.teams: list[dict[str, Any]] = [
            {
                "id": str(uuid4()),
                "tenant_id": str(TENANT_A),
                "name": "platform",
                "description": "Platform team",
                "member_count": 1,
                "created_at": datetime.now(UTC).isoformat(),
            }
        ]
        self.tenants: list[dict[str, Any]] = [
            {
                "id": str(TENANT_A),
                "name": "Acme Corp",
                "slug": "acme",
                "status": "active",
                "quotas": {"max_hosts": 500, "max_users": 50},
                "created_at": datetime.now(UTC).isoformat(),
            }
        ]
        self.settings_by_tenant: dict[str, dict[str, Any]] = {
            str(TENANT_A): {
                "logo_data_url": None,
                "brand_name": "Zenvora",
                "primary_color": "#0ea5e9",
                "ai_provider": "disabled",
                "ai_endpoint_url": "",
                "pii_masking_enabled": True,
                "retention_days": 30,
            }
        }
        self.license_by_tenant: dict[str, dict[str, Any]] = {}

    async def list_users(self, tenant_id: UUID, *, q: str | None = None) -> list[dict[str, Any]]:
        rows = [u for u in self.users if u["tenant_id"] == str(tenant_id)]
        if q:
            rows = [u for u in rows if q.lower() in u["email"].lower()]
        return rows

    async def update_user(
        self, tenant_id: UUID, user_id: UUID, updates: dict[str, Any]
    ) -> dict[str, Any] | None:
        for u in self.users:
            if u["tenant_id"] == str(tenant_id) and u["id"] == str(user_id):
                u.update({k: v for k, v in updates.items() if v is not None})
                return u
        return None

    async def reset_user_access(self, tenant_id: UUID, user_id: UUID) -> dict[str, Any] | None:
        for u in self.users:
            if u["tenant_id"] == str(tenant_id) and u["id"] == str(user_id):
                u["token_version"] = int(u.get("token_version", 1)) + 1
                return u
        return None

    async def upsert_user_from_csv(
        self, tenant_id: UUID, *, email: str, display_name: str, role: str, teams: list[str]
    ) -> dict[str, Any]:
        for u in self.users:
            if u["tenant_id"] == str(tenant_id) and u["email"] == email:
                u["display_name"] = display_name
                u["role"] = role
                u["teams"] = teams
                return u
        created = {
            "id": str(uuid4()),
            "tenant_id": str(tenant_id),
            "email": email,
            "display_name": display_name,
            "role": role,
            "teams": teams,
            "status": "active",
            "last_active_at": None,
            "token_version": 1,
            "created_at": datetime.now(UTC).isoformat(),
        }
        self.users.append(created)
        return created

    async def list_teams(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [t for t in self.teams if t["tenant_id"] == str(tenant_id)]

    async def create_team(
        self, tenant_id: UUID, *, name: str, description: str
    ) -> dict[str, Any]:
        team = {
            "id": str(uuid4()),
            "tenant_id": str(tenant_id),
            "name": name,
            "description": description,
            "member_count": 0,
            "created_at": datetime.now(UTC).isoformat(),
        }
        self.teams.append(team)
        return team

    async def list_tenants(self) -> list[dict[str, Any]]:
        return list(self.tenants)

    async def create_tenant(self, payload: Any) -> TenantSummary:
        t = TenantSummary(
            id=str(uuid4()),
            name=payload.name,
            slug=payload.slug,
            status="active",
            quotas=payload.quotas,
            usage={},
            created_at=datetime.now(UTC).isoformat(),
        )
        self.tenants.append(t.model_dump(mode="json"))
        return t

    async def update_tenant(self, tenant_id: UUID, payload: Any) -> TenantSummary | None:
        for t in self.tenants:
            if t["id"] == str(tenant_id):
                updates = payload.model_dump(exclude_none=True)
                t.update(updates)
                return TenantSummary(**t)
        return None

    async def import_users_csv(self, tenant_id: UUID, csv_text: str) -> CsvImportResponse:
        import csv
        import io

        rows = list(csv.DictReader(io.StringIO(csv_text)))
        if len(rows) > 500:
            from fastapi import HTTPException

            raise HTTPException(status_code=422, detail="CSV import exceeds 500 rows")
        created = 0
        errors: list[dict[str, Any]] = []
        for idx, row in enumerate(rows, start=2):
            email = (row.get("email") or "").strip()
            role = (row.get("role") or "viewer").strip()
            if "@" not in email:
                errors.append({"row": idx, "email": email, "error": "invalid email"})
                continue
            if role not in ("viewer", "operator", "auditor", "admin"):
                errors.append({"row": idx, "email": email, "error": f"invalid role: {role}"})
                continue
            created += 1
        return CsvImportResponse(created=created, skipped=len(errors), errors=errors)

    async def get_settings(self, tenant_id: UUID) -> TenantSettingsPayload:
        data = self.settings_by_tenant.get(str(tenant_id), {})
        return TenantSettingsPayload(**data)

    async def update_settings(
        self, tenant_id: UUID, payload: TenantSettingsPayload, updated_by: UUID | None
    ) -> TenantSettingsPayload:
        self.settings_by_tenant[str(tenant_id)] = payload.model_dump(mode="json")
        return payload

    async def get_ai_endpoints(self, tenant_id: UUID) -> list[dict[str, str]]:
        s = self.settings_by_tenant.get(str(tenant_id), {})
        provider = s.get("ai_provider", "disabled")
        url = s.get("ai_endpoint_url", "")
        if provider == "disabled" or not url:
            return []
        return [{"provider": provider, "endpoint_url": url}]

    async def get_privacy_rules(self, tenant_id: UUID) -> PiiMaskingRules:
        return PiiMaskingRules()

    async def get_backup_status(self, tenant_id: UUID) -> dict[str, Any]:
        return {"status": "ok", "last_backup_at": datetime.now(UTC).isoformat()}

    async def get_ingest_stats(self, tenant_id: UUID) -> dict[str, Any]:
        return {"metrics_per_sec": 0, "active_hosts": 0}

    async def get_license_status(self, tenant_id: UUID) -> LicenseStatusResponse:
        lic = self.license_by_tenant.get(str(tenant_id))
        if lic is None:
            return LicenseStatusResponse(installed=False, signature_valid=False)
        return LicenseStatusResponse(**lic)

    async def upload_license(
        self,
        tenant_id: UUID,
        payload: Any,
        signature_valid: bool,
        warning: str | None,
        uploaded_by: UUID | None,
    ) -> LicenseStatusResponse:
        doc = {
            "signature_valid": signature_valid,
            "license_key_id": payload.license_key_id,
            "customer_name": payload.customer_name,
            "tier": payload.tier,
            "max_hosts": payload.max_hosts,
            "expires_at": payload.expires_at.isoformat(),
            "warning_level": "warning_30d",
            "warning": warning,
        }
        self.license_by_tenant[str(tenant_id)] = doc
        return LicenseStatusResponse(**doc)

    async def get_tenant_settings(self, tenant_id: UUID) -> dict[str, Any]:
        return dict(
            self.settings_by_tenant.get(
                str(tenant_id),
                {
                    "logo_data_url": None,
                    "brand_name": "Zenvora",
                    "primary_color": "#0ea5e9",
                    "ai_provider": "disabled",
                    "ai_endpoint_url": "",
                    "pii_masking_enabled": True,
                    "retention_days": 30,
                },
            )
        )

    async def update_tenant_settings(
        self, tenant_id: UUID, updates: dict[str, Any]
    ) -> dict[str, Any]:
        cur = await self.get_tenant_settings(tenant_id)
        cur.update({k: v for k, v in updates.items() if v is not None})
        self.settings_by_tenant[str(tenant_id)] = cur
        return cur

    async def export_tenant_data(self, tenant_id: UUID) -> dict[str, Any]:
        return {
            "tenant_id": str(tenant_id),
            "users": await self.list_users(tenant_id),
            "settings": await self.get_tenant_settings(tenant_id),
        }

    async def delete_tenant_data(self, tenant_id: UUID) -> dict[str, int]:
        before_users = len(self.users)
        self.users = [u for u in self.users if u["tenant_id"] != str(tenant_id)]
        self.settings_by_tenant.pop(str(tenant_id), None)
        return {"deleted_users": before_users - len(self.users)}

    async def get_license(self, tenant_id: UUID) -> dict[str, Any] | None:
        return self.license_by_tenant.get(str(tenant_id))

    async def upsert_license(
        self, tenant_id: UUID, license_doc: dict[str, Any]
    ) -> dict[str, Any]:
        self.license_by_tenant[str(tenant_id)] = license_doc
        return license_doc


class InMemoryEnterpriseStore:
    def __init__(self, audit_logger: InMemoryAuditLogger) -> None:
        self._audit = audit_logger
        self.providers: list[dict[str, Any]] = [
            {
                "id": str(uuid4()),
                "tenant_id": str(TENANT_A),
                "protocol": "oidc",
                "name": "Private IdP",
                "issuer": "https://127.0.0.1:8443",
                "jwks_url": "https://127.0.0.1:8443/.well-known/jwks.json",
                "client_id": "hb-client",
                "enabled": True,
            }
        ]
        self.tokens: list[dict[str, Any]] = [
            {
                "id": str(uuid4()),
                "tenant_id": str(TENANT_A),
                "name": "ci-readonly",
                "scopes": ["read:metrics"],
                "token_kind": "service",
                "owner_user_id": str(ACTOR_ADMIN),
                "last_used_at": datetime.now(UTC).isoformat(),
                "created_at": datetime.now(UTC).isoformat(),
                "expires_at": None,
                "revoked_at": None,
            }
        ]

    async def list_audit_logs(
        self, tenant_id: UUID, *, limit: int = 100, **filters: Any
    ) -> dict[str, Any]:
        rows = [e for e in self._audit.events if e["tenant_id"] == str(tenant_id)]
        if filters.get("action"):
            rows = [e for e in rows if e["action"] == filters["action"]]
        return {"items": rows[:limit], "total": len(rows)}

    async def export_audit_logs(
        self, tenant_id: UUID, **filters: Any
    ) -> list[dict[str, Any]]:
        return [e for e in self._audit.events if e["tenant_id"] == str(tenant_id)]

    async def list_sso_providers(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [p for p in self.providers if p["tenant_id"] == str(tenant_id)]

    async def get_sso_provider(
        self, tenant_id: UUID, provider_id: UUID
    ) -> dict[str, Any] | None:
        for p in self.providers:
            if p["tenant_id"] == str(tenant_id) and p["id"] == str(provider_id):
                return p
        return None

    async def list_api_tokens(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [t for t in self.tokens if t["tenant_id"] == str(tenant_id)]


class InMemoryResolutionStore:
    def __init__(self) -> None:
        self.candidates: list[dict[str, Any]] = [
            {
                "id": str(uuid4()),
                "tenant_id": str(TENANT_A),
                "source_entity_id": str(uuid4()),
                "target_entity_id": str(uuid4()),
                "source_name": "web-01.prod",
                "target_name": "web-01",
                "source_attributes": {"ip": "10.0.1.10"},
                "target_attributes": {"ip": "10.0.1.10"},
                "confidence": 0.94,
                "status": "pending",
            }
        ]
        self.links: list[dict[str, Any]] = []

    async def list_candidates(
        self, tenant_id: UUID, *, status: str | None = None
    ) -> list[dict[str, Any]]:
        rows = [c for c in self.candidates if c["tenant_id"] == str(tenant_id)]
        if status:
            rows = [c for c in rows if c["status"] == status]
        return rows

    async def list_candidates_and_links(
        self, tenant_id: UUID, *, candidate_status: str | None = None, **_: Any
    ) -> dict[str, Any]:
        return {
            "candidates": await self.list_candidates(tenant_id, status=candidate_status),
            "active_links": await self.list_active_links(tenant_id),
        }

    async def list_active_links(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [link for link in self.links if link["tenant_id"] == str(tenant_id)]

    async def manual_merge(
        self,
        tenant_id: UUID,
        canonical_entity_id: UUID,
        merged_entity_id: UUID,
        reason: str | None = None,
        **_: Any,
    ) -> dict[str, Any]:
        link = {
            "id": str(uuid4()),
            "tenant_id": str(tenant_id),
            "canonical_entity_id": str(canonical_entity_id),
            "merged_entity_id": str(merged_entity_id),
            "reason": reason or "manual",
            "status": "active",
        }
        self.links.append(link)
        return link

    async def reject_candidate(
        self, tenant_id: UUID, candidate_id: UUID, **_: Any
    ) -> dict[str, Any] | None:
        for c in self.candidates:
            if c["tenant_id"] == str(tenant_id) and c["id"] == str(candidate_id):
                c["status"] = "rejected"
                return c
        return None

    async def undo_candidate(
        self, tenant_id: UUID, candidate_id: UUID, **_: Any
    ) -> dict[str, Any] | None:
        for c in self.candidates:
            if c["tenant_id"] == str(tenant_id) and c["id"] == str(candidate_id):
                c["status"] = "pending"
                return c
        return None


def _make_client(
    *, allow_private_sso_urls: bool = False, license_hmac_secret: str = "test-license-secret"
) -> tuple[
    TestClient,
    InMemoryAuditLogger,
    InMemoryAdminStore,
    InMemoryEnterpriseStore,
    InMemoryResolutionStore,
]:
    app = create_app()
    audit_logger = InMemoryAuditLogger()
    admin_store = InMemoryAdminStore()
    enterprise_store = InMemoryEnterpriseStore(audit_logger)
    resolution_store = InMemoryResolutionStore()
    verifier = StubTokenVerifier(
        {
            "viewer-tok": AuthContext(tenant_id=TENANT_A, actor_id=uuid4(), role="viewer"),
            "operator-tok": AuthContext(tenant_id=TENANT_A, actor_id=uuid4(), role="operator"),
            "auditor-tok": AuthContext(tenant_id=TENANT_A, actor_id=uuid4(), role="auditor"),
            "admin-tok": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_ADMIN, role="admin"),
            "platform-admin-tok": AuthContext(
                tenant_id=PLATFORM_TENANT, actor_id=ACTOR_ADMIN, role="admin"
            ),
        }
    )

    test_settings = replace(
        Settings.from_env(),
        allow_private_sso_urls=allow_private_sso_urls,
        license_hmac_secret=license_hmac_secret,
        platform_tenant_id=str(PLATFORM_TENANT),
    )

    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_audit_logger] = lambda: audit_logger
    app.dependency_overrides[get_admin_store] = lambda: admin_store
    app.dependency_overrides[get_enterprise_store] = lambda: enterprise_store
    app.dependency_overrides[get_resolution_store] = lambda: resolution_store
    app.dependency_overrides[get_token_verifier] = lambda: verifier

    return TestClient(app), audit_logger, admin_store, enterprise_store, resolution_store


def test_rbac_enforcement_across_admin_and_audit_routes() -> None:
    client, _, _, _, _ = _make_client()

    for tok in ("viewer-tok", "operator-tok"):
        headers = {"Authorization": f"Bearer {tok}"}
        assert client.get("/api/v1/admin/users", headers=headers).status_code == 403
        assert client.get("/api/v1/admin/settings", headers=headers).status_code == 403
        assert client.get("/api/v1/admin/license", headers=headers).status_code == 403

    auditor_headers = {"Authorization": "Bearer auditor-tok"}
    assert client.get("/api/v1/audit-logs", headers=auditor_headers).status_code == 200
    assert client.get("/api/v1/audit-logs/export", headers=auditor_headers).status_code == 200
    assert client.get("/api/v1/admin/users", headers=auditor_headers).status_code == 403


def test_adm01_platform_admin_tenant_isolation() -> None:
    client, _, _, _, _ = _make_client()

    non_platform_headers = {"Authorization": "Bearer admin-tok"}
    assert client.get("/api/v1/admin/tenants", headers=non_platform_headers).status_code == 403
    assert (
        client.post(
            "/api/v1/admin/tenants",
            headers=non_platform_headers,
            json={"name": "Beta", "slug": "beta", "quotas": {"max_hosts": 100}},
        ).status_code
        == 403
    )

    platform_headers = {"Authorization": "Bearer platform-admin-tok"}
    created = client.post(
        "/api/v1/admin/tenants",
        headers=platform_headers,
        json={"name": "Beta", "slug": "beta", "quotas": {"max_hosts": 100}},
    )
    assert created.status_code == 201
    tenant_id = created.json()["tenant"]["id"]

    updated = client.patch(
        f"/api/v1/admin/tenants/{tenant_id}",
        headers=platform_headers,
        json={"status": "suspended", "quotas": {"max_hosts": 250}},
    )
    assert updated.status_code == 200
    assert updated.json()["tenant"]["status"] == "suspended"
    assert updated.json()["tenant"]["quotas"]["max_hosts"] == 250


def test_csv_bulk_import_bounds_and_row_errors() -> None:
    client, audit_logger, _, _, _ = _make_client()
    headers = {"Authorization": "Bearer admin-tok"}

    too_many_rows = "\n".join(
        ["email,display_name,role,teams"]
        + [f"user{i}@example.com,User {i},viewer,platform" for i in range(501)]
    )
    resp_501 = client.post(
        "/api/v1/admin/users/import-csv",
        headers={**headers, "Content-Type": "text/plain"},
        content=too_many_rows,
    )
    assert resp_501.status_code == 422

    oversized = "email,display_name,role,teams\n" + ("a@b.com,A,viewer,t\n" * 20000)
    resp_big = client.post(
        "/api/v1/admin/users/import-csv",
        headers={**headers, "Content-Type": "text/plain"},
        content=oversized,
    )
    assert resp_big.status_code == 422

    mixed_csv = "\n".join(
        [
            "email,display_name,role,teams",
            "good@example.com,Good User,operator,platform",
            "bad-email,Bad Email,viewer,platform",
            "badrole@example.com,Bad Role,superuser,platform",
        ]
    )
    resp = client.post(
        "/api/v1/admin/users/import-csv",
        headers={**headers, "Content-Type": "text/plain"},
        content=mixed_csv,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["created"] == 1
    assert body["skipped"] == 2
    assert len(body["errors"]) == 2
    assert any("csv" in e["action"] for e in audit_logger.events)


def test_sso_ssrf_and_token_metadata_without_secrets(monkeypatch: Any) -> None:
    client, _, _, enterprise_store, _ = _make_client(allow_private_sso_urls=False)
    headers = {"Authorization": "Bearer admin-tok"}

    provider = enterprise_store.providers[0]
    provider_id = provider["id"]
    monkeypatch.setattr(
        "app.routers.enterprise._get_sso_provider_sync",
        lambda dsn, tenant_id, pid: provider,
    )
    ssrf_resp = client.post(
        f"/api/v1/sso/providers/{provider_id}/test",
        headers=headers,
    )
    assert ssrf_resp.status_code == 422

    monkeypatch.setattr(
        "app.routers.enterprise._list_tokens_sync",
        lambda dsn, tid: enterprise_store.tokens,
    )
    tok_resp = client.get("/api/v1/auth/tokens", headers=headers)
    assert tok_resp.status_code == 200
    tokens = tok_resp.json()["tokens"]
    assert len(tokens) == 1
    assert tokens[0]["scopes"] == ["read:metrics"]
    assert tokens[0]["token_kind"] == "service"
    assert tokens[0]["last_used_at"] is not None
    assert "token_hash" not in tokens[0]
    assert "token" not in tokens[0]


def test_white_label_logo_validation_and_privacy_egress_check() -> None:
    client, _, _, _, _ = _make_client()
    headers = {"Authorization": "Bearer admin-tok"}

    bad_logo = client.put(
        "/api/v1/admin/settings",
        headers=headers,
        json={"logo_data_uri": "https://evil.example/logo.png"},
    )
    assert bad_logo.status_code == 422

    tiny_png_b64 = (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
        "+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    good_logo = client.put(
        "/api/v1/admin/settings",
        headers=headers,
        json={"logo_data_uri": f"data:image/png;base64,{tiny_png_b64}"},
    )
    assert good_logo.status_code == 200

    egress_local = client.get("/api/v1/admin/privacy/egress-check", headers=headers)
    assert egress_local.status_code == 200
    assert egress_local.json()["data_never_leaves"] is True


def test_lic01_offline_license_and_sup01_redacted_diagnostics() -> None:
    secret = "test-license-secret"
    client, _, _, _, _ = _make_client(license_hmac_secret=secret)
    headers = {"Authorization": "Bearer admin-tok"}

    expires_at = datetime.now(UTC) + timedelta(days=10)
    canonical = {
        "license_key_id": "LIC-2026-001",
        "customer_name": "Acme Corp",
        "tier": "enterprise",
        "max_hosts": 1000,
        "features": ["rca", "sso"],
        "issued_at": "",
        "expires_at": expires_at.isoformat(),
    }
    raw = json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    sig = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()

    bad_upload = client.post(
        "/api/v1/admin/license/upload",
        headers=headers,
        json={
            "license_key_id": "LIC-2026-001",
            "customer_name": "Acme Corp",
            "tier": "enterprise",
            "max_hosts": 1000,
            "features": ["rca", "sso"],
            "expires_at": expires_at.isoformat(),
            "signature": "0" * 64,
        },
    )
    assert bad_upload.status_code == 200
    assert bad_upload.json()["signature_valid"] is False

    good_upload = client.post(
        "/api/v1/admin/license/upload",
        headers=headers,
        json={
            "license_key_id": "LIC-2026-001",
            "customer_name": "Acme Corp",
            "tier": "enterprise",
            "max_hosts": 1000,
            "features": ["rca", "sso"],
            "expires_at": expires_at.isoformat(),
            "signature": sig,
        },
    )
    assert good_upload.status_code == 200
    assert good_upload.json()["warning_level"] in ("warning_30d", "critical_7d")

    diag = client.post(
        "/api/v1/admin/diagnostics/bundle",
        headers=headers,
        json={
            "notes": (
                "postgres://user:supersecret@db.local:5432/hb "
                "Bearer abc123secret admin@acme.com"
            )
        },
    )
    assert diag.status_code == 200
    dumped = json.dumps(diag.json())
    assert "supersecret" not in dumped
    assert "abc123secret" not in dumped
    assert "admin@acme.com" not in dumped


def test_u12_12_resolution_contract_and_reject_undo_audit() -> None:
    client, audit_logger, _, _, resolution_store = _make_client()
    headers = {"Authorization": "Bearer operator-tok"}

    cand_resp = client.get("/api/v1/resolution/candidates", headers=headers)
    assert cand_resp.status_code == 200
    cand_json = cand_resp.json()
    assert "active_links" in cand_json
    assert "merge_links" in cand_json
    candidate_id = cand_json["candidates"][0]["id"]
    src_id = cand_json["candidates"][0]["source_entity_id"]
    tgt_id = cand_json["candidates"][0]["target_entity_id"]

    merge_resp = client.post(
        "/api/v1/resolution/merge",
        headers=headers,
        json={"source_entity_id": src_id, "target_entity_id": tgt_id, "candidate_id": candidate_id},
    )
    assert merge_resp.status_code == 200

    reject_resp = client.post(
        f"/api/v1/resolution/candidates/{candidate_id}/reject",
        headers=headers,
    )
    assert reject_resp.status_code == 200
    assert resolution_store.candidates[0]["status"] == "rejected"

    undo_resp = client.post(
        f"/api/v1/resolution/candidates/{candidate_id}/undo",
        headers=headers,
    )
    assert undo_resp.status_code == 200
    assert resolution_store.candidates[0]["status"] == "pending"

    actions = {e["action"] for e in audit_logger.events}
    assert "resolution.candidate.reject" in actions
    assert "resolution.candidate.undo" in actions


def test_diagnostics_bundle_bounded_size_and_truncation(monkeypatch: Any) -> None:
    client, audit_logger, admin_store, _, _ = _make_client()
    headers = {"Authorization": "Bearer admin-tok"}

    async def _normal_health(tenant_id: UUID, settings: Settings, store: Any) -> dict[str, Any]:
        return {
            "status": "healthy",
            "checked_at": "2026-12-23T00:00:00Z",
            "profile": "standard",
            "components": {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "healthy"},
                "valkey": {"status": "healthy"},
            },
            "ingest": {
                "data_sources_total": 2,
                "data_sources_enabled": 2,
                "queue_lag_seconds": 0.0,
                "spool_bytes": 0,
                "dropped_records": 0,
            },
        }

    monkeypatch.setattr(admin_router, "_probe_system_health", _normal_health)

    # 1. Normal bundle fits within MAX_DIAGNOSTICS_BUNDLE_BYTES.
    resp_ok = client.post("/api/v1/admin/diagnostics/bundle", headers=headers)
    assert resp_ok.status_code == 200
    body_ok = resp_ok.json()
    assert body_ok["truncated"] is False
    assert body_ok["max_bytes"] == MAX_DIAGNOSTICS_BUNDLE_BYTES
    assert 0 < body_ok["size_bytes"] <= MAX_DIAGNOSTICS_BUNDLE_BYTES
    assert body_ok["bundle"]["system_health"]["status"] == "healthy"
    assert any(e["action"] == "admin.diagnostics.bundle" for e in audit_logger.events)

    # 2. Oversized tenant_settings trims tenant_settings first, keeping system_health intact.
    admin_store.settings_by_tenant[str(TENANT_A)]["notification_defaults"] = {
        "oversized_blob": "A" * (MAX_DIAGNOSTICS_BUNDLE_BYTES + 32_768),
        "api_key": "secret-should-be-masked",
    }
    resp_trim_settings = client.post("/api/v1/admin/diagnostics/bundle", headers=headers)
    assert resp_trim_settings.status_code == 200
    body_trim = resp_trim_settings.json()
    assert body_trim["truncated"] is True
    assert body_trim["max_bytes"] == MAX_DIAGNOSTICS_BUNDLE_BYTES
    assert body_trim["size_bytes"] <= MAX_DIAGNOSTICS_BUNDLE_BYTES
    assert body_trim["bundle"]["tenant_settings"]["_truncated"] is True
    assert body_trim["bundle"]["system_health"]["status"] == "healthy"
    assert "components" in body_trim["bundle"]["system_health"]
    assert "secret-should-be-masked" not in json.dumps(body_trim)

    # 3. Oversized system_health also stays strictly <= MAX_DIAGNOSTICS_BUNDLE_BYTES.
    async def _huge_health(tenant_id: UUID, settings: Settings, store: Any) -> dict[str, Any]:
        return {
            "status": "degraded",
            "checked_at": "2026-12-23T00:00:00Z",
            "profile": "standard",
            "components": {"blob": "B" * (MAX_DIAGNOSTICS_BUNDLE_BYTES + 16_384)},
        }

    monkeypatch.setattr(admin_router, "_probe_system_health", _huge_health)
    resp_trim_health = client.post("/api/v1/admin/diagnostics/bundle", headers=headers)
    assert resp_trim_health.status_code == 200
    body_huge = resp_trim_health.json()
    assert body_huge["truncated"] is True
    assert body_huge["size_bytes"] <= MAX_DIAGNOSTICS_BUNDLE_BYTES
    assert body_huge["bundle"]["system_health"]["_truncated"] is True
    assert body_huge["bundle"]["system_health"]["status"] == "degraded"


def test_redact_value_masks_secrets_pii_and_caps_recursion_depth() -> None:
    nested: dict[str, Any] = {"leaf": "ok"}
    for idx in range(12):
        nested = {f"level_{idx}": nested}

    sample = {
        "password": "p1",
        "client_secret": "s1",
        "auth_token": "t1",
        "pg_dsn": "postgresql://u:p@h/db",
        "api_key": "k1",
        "private_key": "pem1",
        "note": "contact ops@example.com from 10.20.30.40",
        "deep": nested,
    }
    redacted = _redact_value(sample)
    for secret_key in (
        "password",
        "client_secret",
        "auth_token",
        "pg_dsn",
        "api_key",
        "private_key",
    ):
        assert redacted[secret_key] == "[REDACTED]"
    assert "ops@example.com" not in redacted["note"]
    assert "[TRUNCATED_DEPTH]" in json.dumps(redacted["deep"])
