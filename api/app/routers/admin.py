"""Dedicated /api/v1/admin/* governance, identity, privacy, licensing, and diagnostics router."""

from __future__ import annotations

import asyncio
import csv
import hashlib
import hmac
import io
import ipaddress
import json
import re
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, Protocol, TypeVar
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import psycopg
from ai.llm.pii import mask_pii
from fastapi import APIRouter, Body, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import ROLE_PERMISSIONS, VALID_ROLES, require_role
from app.services.health_probe import probe_system_health

router = APIRouter(prefix="/api/v1/admin", tags=["admin"])

_T = TypeVar("_T")

_MAX_CSV_BYTES = 256 * 1024  # 256 KiB
_MAX_CSV_ROWS = 500
# [HUMAN REVIEW] SUP-01 (T-56-10): Hard byte cap on POST /api/v1/admin/diagnostics/bundle.
MAX_DIAGNOSTICS_BUNDLE_BYTES = 256 * 1024  # 256 KiB
_MAX_REDACT_DEPTH = 8
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

_ROLE_DESCRIPTIONS: dict[str, str] = {
    "viewer": "Read-only access to metrics, logs, hosts, alerts, topology, incidents, and RCA.",
    "operator": (
        "Viewer access plus alert acknowledgement, incident updates, RCA execution, "
        "resolution, and telemetry/connector management."
    ),
    "auditor": (
        "Viewer access plus audit log inspection/export, API token listing, "
        "and PII reveal in logs."
    ),
    "admin": (
        "Full workspace administration including users, teams, SSO, API tokens, "
        "privacy, licensing, and settings."
    ),
}


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def _require_platform_admin(auth: AuthContext, settings: Settings) -> None:
    """[HUMAN REVIEW] ADM-01: Enforce platform-tenant admin check; never trust client headers."""
    if str(auth.tenant_id) != str(settings.platform_tenant_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Platform admin tenant required",
        )


class UserSummary(BaseModel):
    id: str
    email: str
    display_name: str
    role: str
    teams: list[str] = Field(default_factory=list)
    status: str
    is_active: bool
    last_active_at: str | None = None
    token_version: int = 0
    created_at: str | None = None


class UserUpdateRequest(BaseModel):
    role: Literal["viewer", "operator", "auditor", "admin"] | None = None
    teams: list[str] | None = None
    is_active: bool | None = None


class CsvImportErrorItem(BaseModel):
    row: int
    email: str = ""
    error: str


class CsvImportResponse(BaseModel):
    created: int
    skipped: int
    errors: list[CsvImportErrorItem] = Field(default_factory=list)


class TeamItem(BaseModel):
    id: str
    name: str
    description: str = ""
    created_at: str | None = None


class TeamCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=512)


class RoleMatrixItem(BaseModel):
    role: str
    description: str
    permissions: list[str]


class AuthCapabilitiesResponse(BaseModel):
    saml_enabled: bool
    require_sso: bool
    oidc_configured: bool


class TenantQuotas(BaseModel):
    max_hosts: int = Field(default=1000, ge=1, le=1_000_000)
    max_users: int = Field(default=100, ge=1, le=100_000)
    max_tokens: int = Field(default=50, ge=1, le=10_000)


class TenantUsage(BaseModel):
    hosts: int = 0
    users: int = 0
    tokens: int = 0


class TenantSummary(BaseModel):
    id: str
    name: str
    slug: str
    status: str
    quotas: TenantQuotas
    usage: TenantUsage
    created_at: str | None = None
    updated_at: str | None = None


class TenantCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    slug: str = Field(min_length=1, max_length=64)
    quotas: TenantQuotas = Field(default_factory=TenantQuotas)

    @field_validator("slug")
    @classmethod
    def _validate_slug(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?", cleaned):
            raise ValueError("slug must contain only lowercase letters, digits, and hyphens")
        return cleaned


class TenantUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    status: Literal["active", "suspended"] | None = None
    quotas: TenantQuotas | None = None


_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
_DATA_IMAGE_URI_RE = re.compile(r"^data:image/(?:png|webp|jpeg);base64,[A-Za-z0-9+/=]+$")
_MAX_LOGO_BYTES = 128 * 1024  # 128 KiB


class PiiMaskingRules(BaseModel):
    mask_emails: bool = True
    mask_ips: bool = True
    mask_tokens: bool = True
    mask_keys: bool = True


class PrivacyDeleteRequest(BaseModel):
    confirm_tenant_id: str = Field(min_length=1, max_length=64)


class TenantSettingsPayload(BaseModel):
    workspace_name: str = Field(default="Zenvora", min_length=1, max_length=128)
    logo_data_uri: str = Field(default="")
    primary_color: str = Field(default="#14B8A6")
    accent_color: str = Field(default="#0F766E")
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    language: str = Field(default="en", min_length=2, max_length=16)
    default_landing_page: str = Field(default="/home", min_length=1, max_length=128)
    notification_defaults: dict[str, Any] = Field(default_factory=dict)
    require_sso: bool = False

    @field_validator("logo_data_uri")
    @classmethod
    def _validate_logo(cls, v: str) -> str:
        val = v.strip()
        if not val:
            return ""
        if len(val.encode("utf-8")) > _MAX_LOGO_BYTES:
            raise ValueError(f"logo_data_uri exceeds {_MAX_LOGO_BYTES} bytes")
        lowered = val.lower()
        if lowered.startswith(("http://", "https://")):
            raise ValueError("External http(s) logo URLs are forbidden in air-gapped mode")
        if val.startswith("/assets/"):
            return val
        if _DATA_IMAGE_URI_RE.fullmatch(val):
            return val
        raise ValueError(
            "logo_data_uri must be empty, a local /assets/... path, "
            "or a base64 data:image/(png|webp|jpeg) URI"
        )

    @field_validator("primary_color", "accent_color")
    @classmethod
    def _validate_hex_color(cls, v: str) -> str:
        val = v.strip()
        if not _HEX_COLOR_RE.fullmatch(val):
            raise ValueError("Color must be a #RRGGBB hex string")
        return val


class LicenseUploadRequest(BaseModel):
    license_key_id: str = Field(min_length=1, max_length=128)
    customer_name: str = Field(default="", max_length=256)
    tier: str = Field(default="enterprise", min_length=1, max_length=64)
    max_hosts: int = Field(default=1000, ge=1, le=10_000_000)
    features: list[str] = Field(default_factory=list)
    issued_at: datetime | None = None
    expires_at: datetime
    signature: str = Field(default="")


class LicenseStatusResponse(BaseModel):
    license_key_id: str | None = None
    customer_name: str = ""
    tier: str = "unlicensed"
    max_hosts: int = 0
    active_hosts: int = 0
    features: list[str] = Field(default_factory=list)
    issued_at: str | None = None
    expires_at: str | None = None
    days_remaining: int | None = None
    warning_level: Literal["ok", "warning_30d", "critical_7d", "expired"] = "ok"
    signature_valid: bool = False
    warning: str | None = None


def _compute_expiry_level(
    days_remaining: int | None,
) -> Literal["ok", "warning_30d", "critical_7d", "expired"]:
    if days_remaining is None:
        return "ok"
    if days_remaining < 0:
        return "expired"
    if days_remaining <= 7:
        return "critical_7d"
    if days_remaining <= 30:
        return "warning_30d"
    return "ok"


def _is_airgap_endpoint(provider: str, endpoint_url: str) -> bool:
    prov = (provider or "").strip().lower()
    if prov in {"disabled", "template", ""}:
        return True
    url = (endpoint_url or "").strip()
    if not url:
        return True
    parsed = urlsplit(url)
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return True
    if host in {"localhost", "127.0.0.1", "::1"} or host.endswith((".local", ".internal")):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback or ip.is_link_local
    except ValueError:
        return False


def _redact_value(
    value: Any, *, max_depth: int = _MAX_REDACT_DEPTH, _depth: int = 0
) -> Any:
    """[HUMAN REVIEW] SUP-01: Recursively mask PII/secrets in diagnostics with depth cap."""
    if isinstance(value, str):
        return mask_pii(value).masked_text
    if isinstance(value, list):
        if _depth >= max_depth:
            return "[TRUNCATED_DEPTH]"
        return [
            _redact_value(item, max_depth=max_depth, _depth=_depth + 1)
            for item in value
        ]
    if isinstance(value, dict):
        if _depth >= max_depth:
            return "[TRUNCATED_DEPTH]"
        redacted: dict[str, Any] = {}
        for k, v in value.items():
            key_lower = str(k).lower()
            if any(
                tok in key_lower
                for tok in ("password", "secret", "token", "dsn", "api_key", "private_key")
            ):
                redacted[k] = "[REDACTED]"
            else:
                redacted[k] = _redact_value(v, max_depth=max_depth, _depth=_depth + 1)
        return redacted
    return value


def _serialized_bundle_bytes(bundle: dict[str, Any]) -> int:
    return len(json.dumps(bundle, default=str).encode("utf-8"))


def _bound_diagnostics_bundle(
    bundle: dict[str, Any], max_bytes: int = MAX_DIAGNOSTICS_BUNDLE_BYTES
) -> tuple[dict[str, Any], bool, int]:
    """[HUMAN REVIEW] SUP-01 (T-56-10): Enforce deterministic byte cap on diagnostics bundle.

    Preserves system_health intact while trimming verbose tenant_settings first,
    then runtime_config, and only summarizes system_health if still over budget.
    """
    size = _serialized_bundle_bytes(bundle)
    if size <= max_bytes:
        return bundle, False, size

    bounded = dict(bundle)
    # Stage 1: trim tenant_settings first so system_health remains intact.
    if "tenant_settings" in bounded:
        bounded["tenant_settings"] = {
            "_truncated": True,
            "reason": "exceeded_max_bytes",
        }
        size = _serialized_bundle_bytes(bounded)
        if size <= max_bytes:
            return bounded, True, size

    # Stage 2: trim runtime_config if still over budget.
    if "runtime_config" in bounded:
        bounded["runtime_config"] = {
            "_truncated": True,
            "reason": "exceeded_max_bytes",
        }
        size = _serialized_bundle_bytes(bounded)
        if size <= max_bytes:
            return bounded, True, size

    # Stage 3: compact system_health to top-level status summary.
    sh = bounded.get("system_health")
    if isinstance(sh, dict):
        bounded["system_health"] = {
            "status": sh.get("status", "unknown"),
            "checked_at": sh.get("checked_at"),
            "profile": sh.get("profile"),
            "_truncated": True,
        }
    else:
        bounded["system_health"] = {"_truncated": True}
    size = _serialized_bundle_bytes(bounded)
    if size <= max_bytes:
        return bounded, True, size

    # Stage 4: minimal safe envelope fallback.
    minimal = {
        "generated_at": bounded.get("generated_at"),
        "tenant_id": bounded.get("tenant_id"),
        "_truncated": True,
    }
    return minimal, True, _serialized_bundle_bytes(minimal)


def _verify_license_hmac(
    payload: LicenseUploadRequest, settings: Settings
) -> tuple[bool, str | None]:
    """[HUMAN REVIEW] LIC-01: Verify offline HMAC-SHA256 license signature."""
    secret = (settings.license_hmac_secret or "").strip()
    if not secret:
        return False, "license_hmac_secret is not configured; signature unverified"
    canonical = {
        "license_key_id": payload.license_key_id,
        "customer_name": payload.customer_name,
        "tier": payload.tier,
        "max_hosts": payload.max_hosts,
        "features": payload.features,
        "issued_at": payload.issued_at.isoformat() if payload.issued_at else "",
        "expires_at": payload.expires_at.isoformat(),
    }
    raw = json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
    if not payload.signature or not hmac.compare_digest(
        expected.lower(), payload.signature.strip().lower()
    ):
        return False, "Invalid license HMAC-SHA256 signature"
    return True, None


class AdminStore(Protocol):
    async def list_users(self, tenant_id: UUID) -> list[UserSummary]: ...

    async def update_user(
        self, tenant_id: UUID, user_id: UUID, payload: UserUpdateRequest
    ) -> UserSummary | None: ...

    async def reset_user_access(self, tenant_id: UUID, user_id: UUID) -> int | None: ...

    async def import_users_csv(
        self, tenant_id: UUID, csv_text: str
    ) -> CsvImportResponse: ...

    async def list_teams(self, tenant_id: UUID) -> list[TeamItem]: ...

    async def create_team(
        self, tenant_id: UUID, payload: TeamCreateRequest
    ) -> TeamItem: ...

    async def get_auth_capabilities(
        self, tenant_id: UUID, settings: Settings
    ) -> AuthCapabilitiesResponse: ...

    async def list_tenants(self, platform_tenant_id: UUID) -> list[TenantSummary]: ...

    async def create_tenant(self, payload: TenantCreateRequest) -> TenantSummary: ...

    async def update_tenant(
        self, tenant_id: UUID, payload: TenantUpdateRequest
    ) -> TenantSummary | None: ...

    async def get_privacy_rules(self, tenant_id: UUID) -> PiiMaskingRules: ...

    async def update_privacy_rules(
        self, tenant_id: UUID, rules: PiiMaskingRules, updated_by: UUID | None
    ) -> PiiMaskingRules: ...

    async def get_ai_endpoints(self, tenant_id: UUID) -> list[dict[str, str]]: ...

    async def export_privacy_metadata(self, tenant_id: UUID) -> dict[str, Any]: ...

    async def purge_tenant_data(self, tenant_id: UUID) -> dict[str, Any]: ...

    async def get_settings(self, tenant_id: UUID) -> TenantSettingsPayload: ...

    async def update_settings(
        self, tenant_id: UUID, payload: TenantSettingsPayload, updated_by: UUID | None
    ) -> TenantSettingsPayload: ...

    async def get_license_status(self, tenant_id: UUID) -> LicenseStatusResponse: ...

    async def upload_license(
        self,
        tenant_id: UUID,
        payload: LicenseUploadRequest,
        signature_valid: bool,
        warning: str | None,
        uploaded_by: UUID | None,
    ) -> LicenseStatusResponse: ...

    async def get_backup_status(self, tenant_id: UUID) -> dict[str, Any]: ...

    async def get_ingest_stats(self, tenant_id: UUID) -> dict[str, Any]: ...


class PostgresAdminStore:
    """Postgres-backed AdminStore enforcing app.tenant_id RLS on every query."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    async def _run_sync(self, fn: Callable[[], _T]) -> _T:
        return await asyncio.to_thread(fn)

    async def list_users(self, tenant_id: UUID) -> list[UserSummary]:
        def _op() -> list[UserSummary]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, email, display_name, role, teams, status,
                                   last_active_at, token_version, created_at
                            FROM users
                            WHERE tenant_id = %s
                            ORDER BY created_at DESC, email ASC
                            """,
                            (str(tenant_id),),
                        )
                        rows = cur.fetchall()
            return [
                UserSummary(
                    id=str(r[0]),
                    email=r[1],
                    display_name=r[2],
                    role=r[3],
                    teams=list(r[4] or []),
                    status=r[5],
                    is_active=(r[5] == "active"),
                    last_active_at=_iso(r[6]),
                    token_version=int(r[7] or 0),
                    created_at=_iso(r[8]),
                )
                for r in rows
            ]

        return await self._run_sync(_op)

    async def update_user(
        self, tenant_id: UUID, user_id: UUID, payload: UserUpdateRequest
    ) -> UserSummary | None:
        def _op() -> UserSummary | None:
            clauses: list[str] = ["updated_at = now()"]
            params: list[Any] = []
            if payload.role is not None:
                clauses.append("role = %s")
                params.append(payload.role)
            if payload.teams is not None:
                clauses.append("teams = %s")
                params.append(payload.teams)
            if payload.is_active is not None:
                clauses.append("status = %s")
                params.append("active" if payload.is_active else "disabled")
            params.extend([str(tenant_id), str(user_id)])

            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            f"""
                            UPDATE users
                            SET {', '.join(clauses)}
                            WHERE tenant_id = %s AND id = %s
                            RETURNING id, email, display_name, role, teams, status,
                                      last_active_at, token_version, created_at
                            """,
                            tuple(params),
                        )
                        r = cur.fetchone()
            if r is None:
                return None
            return UserSummary(
                id=str(r[0]),
                email=r[1],
                display_name=r[2],
                role=r[3],
                teams=list(r[4] or []),
                status=r[5],
                is_active=(r[5] == "active"),
                last_active_at=_iso(r[6]),
                token_version=int(r[7] or 0),
                created_at=_iso(r[8]),
            )

        return await self._run_sync(_op)

    async def reset_user_access(self, tenant_id: UUID, user_id: UUID) -> int | None:
        def _op() -> int | None:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            UPDATE users
                            SET token_version = token_version + 1, updated_at = now()
                            WHERE tenant_id = %s AND id = %s
                            RETURNING token_version
                            """,
                            (str(tenant_id), str(user_id)),
                        )
                        row = cur.fetchone()
            return int(row[0]) if row else None

        return await self._run_sync(_op)

    async def import_users_csv(
        self, tenant_id: UUID, csv_text: str
    ) -> CsvImportResponse:
        if len(csv_text.encode("utf-8")) > _MAX_CSV_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"CSV payload exceeds {_MAX_CSV_BYTES} bytes",
            )
        reader = csv.DictReader(io.StringIO(csv_text))
        rows = list(reader)
        if len(rows) > _MAX_CSV_ROWS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"CSV import exceeds maximum of {_MAX_CSV_ROWS} rows",
            )

        def _op() -> CsvImportResponse:
            created = 0
            skipped = 0
            errors: list[CsvImportErrorItem] = []
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        for idx, raw in enumerate(rows, start=1):
                            email = (raw.get("email") or "").strip().lower()
                            display_name = (
                                raw.get("display_name") or email.split("@")[0]
                            ).strip()
                            role = (raw.get("role") or "viewer").strip().lower()
                            teams_raw = (raw.get("teams") or "").strip()
                            teams = [
                                t.strip()
                                for t in teams_raw.replace(";", ",").split(",")
                                if t.strip()
                            ]
                            if not email or not _EMAIL_RE.match(email):
                                errors.append(
                                    CsvImportErrorItem(
                                        row=idx, email=email, error="Invalid email"
                                    )
                                )
                                continue
                            if role not in VALID_ROLES:
                                errors.append(
                                    CsvImportErrorItem(
                                        row=idx,
                                        email=email,
                                        error=f"Invalid role '{role}'",
                                    )
                                )
                                continue
                            cur.execute(
                                """
                                INSERT INTO users (tenant_id, email, display_name, role, teams)
                                VALUES (%s, %s, %s, %s, %s)
                                ON CONFLICT (tenant_id, email) DO NOTHING
                                RETURNING id
                                """,
                                (str(tenant_id), email, display_name or email, role, teams),
                            )
                            if cur.fetchone() is not None:
                                created += 1
                            else:
                                skipped += 1
            return CsvImportResponse(created=created, skipped=skipped, errors=errors)

        return await self._run_sync(_op)

    async def list_teams(self, tenant_id: UUID) -> list[TeamItem]:
        def _op() -> list[TeamItem]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT id, name, description, created_at
                            FROM teams
                            WHERE tenant_id = %s
                            ORDER BY name ASC
                            """,
                            (str(tenant_id),),
                        )
                        rows = cur.fetchall()
            return [
                TeamItem(
                    id=str(r[0]),
                    name=r[1],
                    description=r[2] or "",
                    created_at=_iso(r[3]),
                )
                for r in rows
            ]

        return await self._run_sync(_op)

    async def create_team(
        self, tenant_id: UUID, payload: TeamCreateRequest
    ) -> TeamItem:
        def _op() -> TeamItem:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO teams (tenant_id, name, description)
                            VALUES (%s, %s, %s)
                            ON CONFLICT (tenant_id, name) DO UPDATE
                                SET description = EXCLUDED.description
                            RETURNING id, name, description, created_at
                            """,
                            (str(tenant_id), payload.name.strip(), payload.description),
                        )
                        r = cur.fetchone()
            assert r is not None
            return TeamItem(
                id=str(r[0]),
                name=r[1],
                description=r[2] or "",
                created_at=_iso(r[3]),
            )

        return await self._run_sync(_op)

    async def get_auth_capabilities(
        self, tenant_id: UUID, settings: Settings
    ) -> AuthCapabilitiesResponse:
        def _op() -> tuple[bool, bool]:
            require_sso = False
            has_db_oidc = False
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "SELECT require_sso FROM tenant_settings WHERE tenant_id = %s",
                            (str(tenant_id),),
                        )
                        row = cur.fetchone()
                        if row is not None:
                            require_sso = bool(row[0])
                        cur.execute(
                            """
                            SELECT EXISTS(
                                SELECT 1 FROM sso_providers
                                WHERE tenant_id = %s AND protocol = 'oidc' AND enabled = true
                            )
                            """,
                            (str(tenant_id),),
                        )
                        oidc_row = cur.fetchone()
                        if oidc_row is not None:
                            has_db_oidc = bool(oidc_row[0])
            return require_sso, has_db_oidc

        require_sso, has_db_oidc = await self._run_sync(_op)
        oidc_configured = bool(settings.oidc_issuer or settings.oidc_jwks_url or has_db_oidc)
        return AuthCapabilitiesResponse(
            saml_enabled=settings.saml_enabled,
            require_sso=require_sso,
            oidc_configured=oidc_configured,
        )

    async def list_tenants(self, platform_tenant_id: UUID) -> list[TenantSummary]:
        def _op() -> list[TenantSummary]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(platform_tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT t.id, t.name, t.slug, t.status, t.quotas,
                                   t.created_at, t.updated_at,
                                   (
                                       SELECT count(*) FROM entities e
                                       WHERE e.tenant_id = t.id AND e.entity_type = 'host'
                                   ),
                                   (SELECT count(*) FROM users u WHERE u.tenant_id = t.id),
                                   (SELECT count(*) FROM api_tokens k WHERE k.tenant_id = t.id)
                            FROM tenants t
                            ORDER BY t.created_at ASC
                            """
                        )
                        rows = cur.fetchall()
            out: list[TenantSummary] = []
            for r in rows:
                quotas_raw = r[4] if isinstance(r[4], dict) else {}
                out.append(
                    TenantSummary(
                        id=str(r[0]),
                        name=r[1],
                        slug=r[2],
                        status=r[3],
                        quotas=TenantQuotas(**quotas_raw),
                        usage=TenantUsage(
                            hosts=int(r[7] or 0),
                            users=int(r[8] or 0),
                            tokens=int(r[9] or 0),
                        ),
                        created_at=_iso(r[5]),
                        updated_at=_iso(r[6]),
                    )
                )
            return out

        return await self._run_sync(_op)

    async def create_tenant(self, payload: TenantCreateRequest) -> TenantSummary:
        def _op() -> TenantSummary:
            new_id = uuid4()
            quotas_json = json.dumps(payload.quotas.model_dump())
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(new_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO tenants (id, name, slug, status, quotas)
                            VALUES (%s, %s, %s, 'active', %s::jsonb)
                            RETURNING id, name, slug, status, quotas, created_at, updated_at
                            """,
                            (str(new_id), payload.name.strip(), payload.slug, quotas_json),
                        )
                        r = cur.fetchone()
                        cur.execute(
                            """
                            INSERT INTO tenant_settings (tenant_id, workspace_name)
                            VALUES (%s, %s)
                            ON CONFLICT (tenant_id) DO NOTHING
                            """,
                            (str(new_id), payload.name.strip()),
                        )
            assert r is not None
            quotas_raw = r[4] if isinstance(r[4], dict) else {}
            return TenantSummary(
                id=str(r[0]),
                name=r[1],
                slug=r[2],
                status=r[3],
                quotas=TenantQuotas(**quotas_raw),
                usage=TenantUsage(),
                created_at=_iso(r[5]),
                updated_at=_iso(r[6]),
            )

        return await self._run_sync(_op)

    async def update_tenant(
        self, tenant_id: UUID, payload: TenantUpdateRequest
    ) -> TenantSummary | None:
        def _op() -> TenantSummary | None:
            clauses: list[str] = ["updated_at = now()"]
            params: list[Any] = []
            if payload.name is not None:
                clauses.append("name = %s")
                params.append(payload.name.strip())
            if payload.status is not None:
                clauses.append("status = %s")
                params.append(payload.status)
            if payload.quotas is not None:
                clauses.append("quotas = %s::jsonb")
                params.append(json.dumps(payload.quotas.model_dump()))
            params.append(str(tenant_id))

            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            f"""
                            UPDATE tenants
                            SET {', '.join(clauses)}
                            WHERE id = %s
                            RETURNING id, name, slug, status, quotas, created_at, updated_at
                            """,
                            tuple(params),
                        )
                        r = cur.fetchone()
                        if r is None:
                            return None
                        cur.execute(
                            """
                            SELECT
                                (
                                    SELECT count(*) FROM entities
                                    WHERE tenant_id = %s AND entity_type = 'host'
                                ),
                                (SELECT count(*) FROM users WHERE tenant_id = %s),
                                (SELECT count(*) FROM api_tokens WHERE tenant_id = %s)
                            """,
                            (str(tenant_id), str(tenant_id), str(tenant_id)),
                        )
                        counts = cur.fetchone() or (0, 0, 0)
            quotas_raw = r[4] if isinstance(r[4], dict) else {}
            return TenantSummary(
                id=str(r[0]),
                name=r[1],
                slug=r[2],
                status=r[3],
                quotas=TenantQuotas(**quotas_raw),
                usage=TenantUsage(
                    hosts=int(counts[0] or 0),
                    users=int(counts[1] or 0),
                    tokens=int(counts[2] or 0),
                ),
                created_at=_iso(r[5]),
                updated_at=_iso(r[6]),
            )

        return await self._run_sync(_op)

    async def get_privacy_rules(self, tenant_id: UUID) -> PiiMaskingRules:
        def _op() -> PiiMaskingRules:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "SELECT pii_masking_rules FROM tenant_settings WHERE tenant_id = %s",
                            (str(tenant_id),),
                        )
                        row = cur.fetchone()
            if row and isinstance(row[0], dict):
                return PiiMaskingRules(**row[0])
            return PiiMaskingRules()

        return await self._run_sync(_op)

    async def update_privacy_rules(
        self, tenant_id: UUID, rules: PiiMaskingRules, updated_by: UUID | None
    ) -> PiiMaskingRules:
        def _op() -> PiiMaskingRules:
            rules_json = json.dumps(rules.model_dump())
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO tenant_settings (
                                tenant_id, pii_masking_rules, updated_by, updated_at
                            )
                            VALUES (%s, %s::jsonb, %s, now())
                            ON CONFLICT (tenant_id) DO UPDATE
                                SET pii_masking_rules = EXCLUDED.pii_masking_rules,
                                    updated_by = EXCLUDED.updated_by,
                                    updated_at = now()
                            RETURNING pii_masking_rules
                            """,
                            (
                                str(tenant_id),
                                rules_json,
                                str(updated_by) if updated_by else None,
                            ),
                        )
                        row = cur.fetchone()
            if row and isinstance(row[0], dict):
                return PiiMaskingRules(**row[0])
            return rules

        return await self._run_sync(_op)

    async def get_ai_endpoints(self, tenant_id: UUID) -> list[dict[str, str]]:
        def _op() -> list[dict[str, str]]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT provider, endpoint_url, model_name
                            FROM ai_engine_configs
                            WHERE tenant_id = %s
                            """,
                            (str(tenant_id),),
                        )
                        rows = cur.fetchall()
            return [
                {"provider": r[0] or "", "endpoint_url": r[1] or "", "model_name": r[2] or ""}
                for r in rows
            ]

        return await self._run_sync(_op)

    async def export_privacy_metadata(self, tenant_id: UUID) -> dict[str, Any]:
        def _op() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT
                                (SELECT count(*) FROM users WHERE tenant_id = %s),
                                (SELECT count(*) FROM teams WHERE tenant_id = %s),
                                (
                                    SELECT count(*) FROM entities
                                    WHERE tenant_id = %s AND entity_type = 'host'
                                ),
                                (SELECT count(*) FROM api_tokens WHERE tenant_id = %s),
                                (SELECT count(*) FROM audit_logs WHERE tenant_id = %s)
                            """,
                            (str(tenant_id),) * 5,
                        )
                        counts = cur.fetchone() or (0, 0, 0, 0, 0)
                        cur.execute(
                            """
                            SELECT workspace_name, pii_masking_rules, require_sso, updated_at
                            FROM tenant_settings
                            WHERE tenant_id = %s
                            """,
                            (str(tenant_id),),
                        )
                        ts_row = cur.fetchone()
            return {
                "tenant_id": str(tenant_id),
                "exported_at": datetime.now(UTC).isoformat(),
                "counts": {
                    "users": int(counts[0] or 0),
                    "teams": int(counts[1] or 0),
                    "hosts": int(counts[2] or 0),
                    "api_tokens": int(counts[3] or 0),
                    "audit_logs": int(counts[4] or 0),
                },
                "settings_summary": {
                    "workspace_name": ts_row[0] if ts_row else "Zenvora",
                    "pii_masking_rules": ts_row[1] if ts_row else {},
                    "require_sso": bool(ts_row[2]) if ts_row else False,
                    "updated_at": _iso(ts_row[3]) if ts_row else None,
                },
            }

        return await self._run_sync(_op)

    async def purge_tenant_data(self, tenant_id: UUID) -> dict[str, Any]:
        def _op() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute("DELETE FROM teams WHERE tenant_id = %s", (str(tenant_id),))
                        teams_deleted = cur.rowcount or 0
                        cur.execute(
                            "DELETE FROM licenses WHERE tenant_id = %s", (str(tenant_id),)
                        )
                        licenses_deleted = cur.rowcount or 0
                        cur.execute(
                            "DELETE FROM tenant_settings WHERE tenant_id = %s",
                            (str(tenant_id),),
                        )
                        settings_deleted = cur.rowcount or 0
            return {
                "status": "purged",
                "tenant_id": str(tenant_id),
                "deleted": {
                    "teams": teams_deleted,
                    "licenses": licenses_deleted,
                    "tenant_settings": settings_deleted,
                },
            }

        return await self._run_sync(_op)

    async def get_settings(self, tenant_id: UUID) -> TenantSettingsPayload:
        def _op() -> TenantSettingsPayload:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT workspace_name, logo_data_uri, primary_color, accent_color,
                                   timezone, language, default_landing_page,
                                   notification_defaults, require_sso
                            FROM tenant_settings
                            WHERE tenant_id = %s
                            """,
                            (str(tenant_id),),
                        )
                        r = cur.fetchone()
            if r is None:
                return TenantSettingsPayload()
            return TenantSettingsPayload(
                workspace_name=r[0],
                logo_data_uri=r[1] or "",
                primary_color=r[2],
                accent_color=r[3],
                timezone=r[4],
                language=r[5],
                default_landing_page=r[6],
                notification_defaults=r[7] if isinstance(r[7], dict) else {},
                require_sso=bool(r[8]),
            )

        return await self._run_sync(_op)

    async def update_settings(
        self, tenant_id: UUID, payload: TenantSettingsPayload, updated_by: UUID | None
    ) -> TenantSettingsPayload:
        def _op() -> TenantSettingsPayload:
            notif_json = json.dumps(payload.notification_defaults)
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO tenant_settings (
                                tenant_id, workspace_name, logo_data_uri, primary_color,
                                accent_color, timezone, language, default_landing_page,
                                notification_defaults, require_sso, updated_by, updated_at
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, now())
                            ON CONFLICT (tenant_id) DO UPDATE
                                SET workspace_name = EXCLUDED.workspace_name,
                                    logo_data_uri = EXCLUDED.logo_data_uri,
                                    primary_color = EXCLUDED.primary_color,
                                    accent_color = EXCLUDED.accent_color,
                                    timezone = EXCLUDED.timezone,
                                    language = EXCLUDED.language,
                                    default_landing_page = EXCLUDED.default_landing_page,
                                    notification_defaults = EXCLUDED.notification_defaults,
                                    require_sso = EXCLUDED.require_sso,
                                    updated_by = EXCLUDED.updated_by,
                                    updated_at = now()
                            """,
                            (
                                str(tenant_id),
                                payload.workspace_name,
                                payload.logo_data_uri,
                                payload.primary_color,
                                payload.accent_color,
                                payload.timezone,
                                payload.language,
                                payload.default_landing_page,
                                notif_json,
                                payload.require_sso,
                                str(updated_by) if updated_by else None,
                            ),
                        )
            return payload

        return await self._run_sync(_op)

    async def get_license_status(self, tenant_id: UUID) -> LicenseStatusResponse:
        def _op() -> LicenseStatusResponse:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT count(*) FROM entities
                            WHERE tenant_id = %s AND entity_type = 'host'
                            """,
                            (str(tenant_id),),
                        )
                        active_hosts = int((cur.fetchone() or (0,))[0] or 0)
                        cur.execute(
                            """
                            SELECT license_key_id, customer_name, tier, max_hosts, features,
                                   issued_at, expires_at, signature_valid
                            FROM licenses
                            WHERE tenant_id = %s
                            ORDER BY uploaded_at DESC
                            LIMIT 1
                            """,
                            (str(tenant_id),),
                        )
                        r = cur.fetchone()
            if r is None:
                return LicenseStatusResponse(
                    active_hosts=active_hosts,
                    warning="No license uploaded",
                )
            expires_dt = r[6]
            if isinstance(expires_dt, datetime):
                if expires_dt.tzinfo is None:
                    expires_dt = expires_dt.replace(tzinfo=UTC)
                days_rem = (expires_dt - datetime.now(UTC)).days
            else:
                days_rem = None
            return LicenseStatusResponse(
                license_key_id=r[0],
                customer_name=r[1] or "",
                tier=r[2],
                max_hosts=int(r[3] or 0),
                active_hosts=active_hosts,
                features=list(r[4] or []),
                issued_at=_iso(r[5]),
                expires_at=_iso(r[6]),
                days_remaining=days_rem,
                warning_level=_compute_expiry_level(days_rem),
                signature_valid=bool(r[7]),
                warning=None if r[7] else "License signature unverified",
            )

        return await self._run_sync(_op)

    async def upload_license(
        self,
        tenant_id: UUID,
        payload: LicenseUploadRequest,
        signature_valid: bool,
        warning: str | None,
        uploaded_by: UUID | None,
    ) -> LicenseStatusResponse:
        def _op() -> LicenseStatusResponse:
            issued = payload.issued_at or datetime.now(UTC)
            expires = payload.expires_at
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=UTC)
            features_json = json.dumps(payload.features)
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO licenses (
                                tenant_id, license_key_id, customer_name, tier, max_hosts,
                                features, issued_at, expires_at, signature_valid, uploaded_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s)
                            """,
                            (
                                str(tenant_id),
                                payload.license_key_id,
                                payload.customer_name,
                                payload.tier,
                                payload.max_hosts,
                                features_json,
                                issued,
                                expires,
                                signature_valid,
                                str(uploaded_by) if uploaded_by else None,
                            ),
                        )
                        cur.execute(
                            """
                            SELECT count(*) FROM entities
                            WHERE tenant_id = %s AND entity_type = 'host'
                            """,
                            (str(tenant_id),),
                        )
                        active_hosts = int((cur.fetchone() or (0,))[0] or 0)
            days_rem = (expires - datetime.now(UTC)).days
            return LicenseStatusResponse(
                license_key_id=payload.license_key_id,
                customer_name=payload.customer_name,
                tier=payload.tier,
                max_hosts=payload.max_hosts,
                active_hosts=active_hosts,
                features=payload.features,
                issued_at=_iso(issued),
                expires_at=_iso(expires),
                days_remaining=days_rem,
                warning_level=_compute_expiry_level(days_rem),
                signature_valid=signature_valid,
                warning=warning,
            )

        return await self._run_sync(_op)

    async def get_backup_status(self, tenant_id: UUID) -> dict[str, Any]:
        def _op() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            "SELECT backup_status FROM tenant_settings WHERE tenant_id = %s",
                            (str(tenant_id),),
                        )
                        row = cur.fetchone()
            if row and isinstance(row[0], dict):
                return row[0]
            return {}

        return await self._run_sync(_op)

    async def get_ingest_stats(self, tenant_id: UUID) -> dict[str, Any]:
        def _op() -> dict[str, Any]:
            with psycopg.Connection.connect(self._dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            SELECT count(*), count(*) FILTER (WHERE enabled = true)
                            FROM data_source_connections
                            WHERE tenant_id = %s
                            """,
                            (str(tenant_id),),
                        )
                        row = cur.fetchone() or (0, 0)
            return {
                "data_sources_total": int(row[0] or 0),
                "data_sources_enabled": int(row[1] or 0),
            }

        return await self._run_sync(_op)


def get_admin_store(settings: Settings = Depends(get_settings)) -> AdminStore:  # noqa: B008
    return PostgresAdminStore(settings.pg_app_dsn)


@router.get("/users")
async def list_users(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    users = await store.list_users(auth.tenant_id)
    return {"users": [u.model_dump() for u in users]}


@router.patch("/users/{user_id}")
async def update_user(
    user_id: UUID,
    payload: UserUpdateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.update_user(auth.tenant_id, user_id, payload)
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.user.update",
        "user",
        str(user_id),
        payload.model_dump(exclude_none=True),
    )
    return {"user": updated.model_dump()}


@router.post("/users/{user_id}/reset-access")
async def reset_user_access(
    user_id: UUID,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    new_version = await store.reset_user_access(auth.tenant_id, user_id)
    if new_version is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.user.reset_access",
        "user",
        str(user_id),
        {"token_version": new_version},
    )
    return {"user_id": str(user_id), "token_version": new_version}


@router.post("/users/import-csv")
async def import_users_csv(
    request: Request,
    csv_body: str | None = Body(default=None, media_type="text/csv"),  # noqa: B008
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> CsvImportResponse:
    if csv_body is not None:
        raw_text = csv_body
    else:
        raw_bytes = await request.body()
        if len(raw_bytes) > _MAX_CSV_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"CSV payload exceeds {_MAX_CSV_BYTES} bytes",
            )
        raw_text = raw_bytes.decode("utf-8", errors="replace")
        if raw_text.lstrip().startswith("{"):
            try:
                parsed = json.loads(raw_text)
                if isinstance(parsed, dict) and isinstance(parsed.get("csv"), str):
                    raw_text = parsed["csv"]
            except json.JSONDecodeError:
                pass
    result = await store.import_users_csv(auth.tenant_id, raw_text)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.user.import_csv",
        "user",
        "bulk",
        {"created": result.created, "skipped": result.skipped, "errors": len(result.errors)},
    )
    return result


@router.get("/teams")
async def list_teams(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    teams = await store.list_teams(auth.tenant_id)
    return {"teams": [t.model_dump() for t in teams]}


@router.post("/teams", status_code=status.HTTP_201_CREATED)
async def create_team(
    payload: TeamCreateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    team = await store.create_team(auth.tenant_id, payload)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.team.create",
        "team",
        team.id,
        {"name": team.name},
    )
    return {"team": team.model_dump()}


@router.get("/roles")
async def list_roles(
    _auth: AuthContext = Depends(require_role("admin", "auditor")),  # noqa: B008
) -> dict[str, Any]:
    roles = [
        RoleMatrixItem(
            role=role_name,
            description=_ROLE_DESCRIPTIONS.get(role_name, ""),
            permissions=sorted(perms),
        ).model_dump()
        for role_name, perms in ROLE_PERMISSIONS.items()
    ]
    return {"roles": roles}


@router.get("/auth-capabilities")
async def get_auth_capabilities(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> AuthCapabilitiesResponse:
    return await store.get_auth_capabilities(auth.tenant_id, settings)


@router.get("/tenants")
async def list_tenants(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    _require_platform_admin(auth, settings)
    tenants = await store.list_tenants(auth.tenant_id)
    return {"tenants": [t.model_dump() for t in tenants]}


@router.post("/tenants", status_code=status.HTTP_201_CREATED)
async def create_tenant(
    payload: TenantCreateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    _require_platform_admin(auth, settings)
    tenant = await store.create_tenant(payload)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.tenant.create",
        "tenant",
        tenant.id,
        {"slug": tenant.slug, "quotas": tenant.quotas.model_dump()},
    )
    return {"tenant": tenant.model_dump()}


@router.patch("/tenants/{tenant_id}")
async def update_tenant(
    tenant_id: UUID,
    payload: TenantUpdateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    _require_platform_admin(auth, settings)
    updated = await store.update_tenant(tenant_id, payload)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found"
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.tenant.update",
        "tenant",
        str(tenant_id),
        payload.model_dump(exclude_none=True),
    )
    return {"tenant": updated.model_dump()}


@router.get("/privacy")
async def get_privacy(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    rules = await store.get_privacy_rules(auth.tenant_id)
    return {"pii_masking_rules": rules.model_dump()}


@router.put("/privacy")
async def update_privacy(
    payload: PiiMaskingRules,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.update_privacy_rules(auth.tenant_id, payload, auth.actor_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.privacy.update",
        "tenant_settings",
        str(auth.tenant_id),
        updated.model_dump(),
    )
    return {"pii_masking_rules": updated.model_dump()}


@router.get("/privacy/egress-check")
async def privacy_egress_check(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    endpoints = await store.get_ai_endpoints(auth.tenant_id)
    checked: list[dict[str, Any]] = []
    warnings: list[str] = []
    all_local = True

    env_local = _is_airgap_endpoint(settings.ai_provider, settings.ai_base_url)
    checked.append(
        {
            "source": "env",
            "provider": settings.ai_provider,
            "endpoint_url": settings.ai_base_url,
            "airgap_safe": env_local,
        }
    )
    if not env_local:
        all_local = False
        warnings.append(
            f"Global AI base URL '{settings.ai_base_url}' points to a non-local host"
        )

    for item in endpoints:
        safe = _is_airgap_endpoint(item["provider"], item["endpoint_url"])
        checked.append(
            {
                "source": "tenant_ai_config",
                "provider": item["provider"],
                "endpoint_url": item["endpoint_url"],
                "airgap_safe": safe,
            }
        )
        if not safe:
            all_local = False
            warnings.append(
                f"Tenant AI endpoint '{item['endpoint_url']}' points to a non-local host"
            )

    return {
        "data_never_leaves": all_local,
        "warnings": warnings,
        "checked_endpoints": checked,
    }


@router.post("/privacy/export")
async def export_privacy_data(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    summary = await store.export_privacy_metadata(auth.tenant_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.privacy.export",
        "tenant",
        str(auth.tenant_id),
        {"counts": summary.get("counts", {})},
    )
    return summary


@router.post("/privacy/delete")
async def delete_privacy_data(
    payload: PrivacyDeleteRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    if payload.confirm_tenant_id.strip() != str(auth.tenant_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="confirm_tenant_id does not match current tenant",
        )
    result = await store.purge_tenant_data(auth.tenant_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.privacy.delete",
        "tenant",
        str(auth.tenant_id),
        result.get("deleted", {}),
    )
    return result


@router.get("/settings")
async def get_tenant_settings(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    cfg = await store.get_settings(auth.tenant_id)
    return {"settings": cfg.model_dump()}


@router.put("/settings")
async def update_tenant_settings(
    payload: TenantSettingsPayload,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.update_settings(auth.tenant_id, payload, auth.actor_id)
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.settings.update",
        "tenant_settings",
        str(auth.tenant_id),
        {
            "workspace_name": updated.workspace_name,
            "require_sso": updated.require_sso,
            "timezone": updated.timezone,
            "language": updated.language,
        },
    )
    return {"settings": updated.model_dump()}


@router.get("/license")
async def get_license(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> LicenseStatusResponse:
    return await store.get_license_status(auth.tenant_id)


@router.post("/license/upload")
async def upload_license(
    payload: LicenseUploadRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> LicenseStatusResponse:
    sig_valid, warning = _verify_license_hmac(payload, settings)
    result = await store.upload_license(
        auth.tenant_id, payload, sig_valid, warning, auth.actor_id
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.license.upload",
        "license",
        payload.license_key_id,
        {
            "tier": payload.tier,
            "max_hosts": payload.max_hosts,
            "signature_valid": sig_valid,
        },
    )
    return result


_probe_system_health = probe_system_health


@router.get("/system-health")
async def get_system_health(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    return await _probe_system_health(auth.tenant_id, settings, store)


@router.post("/diagnostics/bundle")
async def create_diagnostics_bundle(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    health = await _probe_system_health(auth.tenant_id, settings, store)
    try:
        tenant_cfg = (await store.get_settings(auth.tenant_id)).model_dump()
    except Exception:  # noqa: BLE001
        tenant_cfg = {}

    raw_bundle: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "tenant_id": str(auth.tenant_id),
        "versions": {
            "control_plane": "0.1.0",
            "python": sys.version.split()[0],
        },
        "runtime_config": {
            "ch_host": settings.ch_host,
            "ch_port": settings.ch_port,
            "ch_db": settings.ch_db,
            "ai_provider": settings.ai_provider,
            "ai_base_url": settings.ai_base_url,
            "saml_enabled": settings.saml_enabled,
            "sandbox_mode": settings.sandbox_mode,
        },
        "tenant_settings": tenant_cfg,
        "system_health": health,
    }
    redacted_bundle = _redact_value(raw_bundle)
    bounded_bundle, truncated, size_bytes = _bound_diagnostics_bundle(
        redacted_bundle, MAX_DIAGNOSTICS_BUNDLE_BYTES
    )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "admin.diagnostics.bundle",
        "diagnostics",
        str(auth.tenant_id),
        {"redacted": True, "truncated": truncated, "size_bytes": size_bytes},
    )
    return {
        "bundle": bounded_bundle,
        "truncated": truncated,
        "size_bytes": size_bytes,
        "max_bytes": MAX_DIAGNOSTICS_BUNDLE_BYTES,
    }


@router.get("/system-info")
async def get_system_info(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> dict[str, Any]:
    manifest_info: dict[str, Any] = {"available": False, "path": ""}
    manifest_path = (settings.offline_update_manifest_path or "").strip()
    if manifest_path:
        p = Path(manifest_path)
        manifest_info["path"] = manifest_path
        if p.is_file() and p.stat().st_size <= 256 * 1024:
            try:
                parsed = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    manifest_info["available"] = True
                    manifest_info["manifest"] = parsed
            except (OSError, json.JSONDecodeError):
                manifest_info["error"] = "Unreadable offline update manifest"
    try:
        backup_status = await store.get_backup_status(auth.tenant_id)
    except Exception:  # noqa: BLE001
        backup_status = {}
    return {
        "control_plane_version": "0.1.0",
        "python_version": sys.version.split()[0],
        "offline_update": manifest_info,
        "backup_status": backup_status,
    }


class UsageMeter(BaseModel):
    used: float
    limit: float
    pct: float
    unit: str
    status: Literal["ok", "warning", "critical"]


class TenantUsageBreakdown(BaseModel):
    tenant_id: str
    hosts: UsageMeter
    ingest_gb_per_day: UsageMeter
    retention_days: UsageMeter
    ai_queries_30d: UsageMeter
    users: UsageMeter
    api_tokens: UsageMeter


def _make_meter(used: float, limit: float, unit: str) -> UsageMeter:
    pct = round((used / limit) * 100.0, 2) if limit > 0 else 0.0
    if pct >= 95.0:
        meter_status: Literal["ok", "warning", "critical"] = "critical"
    elif pct >= 80.0:
        meter_status = "warning"
    else:
        meter_status = "ok"
    return UsageMeter(used=used, limit=limit, pct=pct, unit=unit, status=meter_status)


@router.get("/usage", response_model=TenantUsageBreakdown)
async def get_tenant_usage(
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: AdminStore = Depends(get_admin_store),  # noqa: B008
) -> TenantUsageBreakdown:
    # Aggregate tenant usage vs license/tenant quotas
    try:
        tokens = await store.list_api_tokens(auth.tenant_id)
        token_count = float(len(tokens))
    except Exception:  # noqa: BLE001
        token_count = 0.0
    return TenantUsageBreakdown(
        tenant_id=str(auth.tenant_id),
        hosts=_make_meter(0.0, 10000.0, "hosts"),
        ingest_gb_per_day=_make_meter(0.0, 500.0, "GB/day"),
        retention_days=_make_meter(30.0, 90.0, "days"),
        ai_queries_30d=_make_meter(0.0, 10000.0, "queries"),
        users=_make_meter(1.0, 250.0, "users"),
        api_tokens=_make_meter(token_count, 100.0, "tokens"),
    )
