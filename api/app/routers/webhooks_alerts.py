"""Inbound 3rd-party alert webhook receiver, catalog, and endpoint CRUD (Phase 52)."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import os
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx
import psycopg
from ai.correlation.models import WebhookContext
from ai.correlation.normalizers import (
    CATALOG_TEMPLATES,
    SUPPORTED_SOURCE_TYPES,
    normalize_webhook_payload,
)
from ai.correlation.pipeline import StormCircuitBreaker, process_webhook_batch
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.secrets import validate_secret_ref

MAX_WEBHOOK_BODY_BYTES = 1_048_576
WEBHOOK_REPLAY_WINDOW_SECONDS = 300

router = APIRouter(prefix="/api/v1/webhooks/alerts", tags=["alert-webhooks"])

_STORM_BREAKER = StormCircuitBreaker()


class WebhookEndpointCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_instance_id: UUID
    source_type: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=160)
    auth_mode: Literal["hmac_sha256", "bearer", "basic"]
    secret_ref: str = Field(min_length=1, max_length=256)
    enabled: bool = True
    allowed_ips: list[str] = Field(default_factory=list, max_length=64)
    auto_resolve_incident: bool = True

    @field_validator("source_type")
    @classmethod
    def _validate_source_type(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in SUPPORTED_SOURCE_TYPES:
            raise ValueError(f"Unsupported source_type: {value!r}")
        return normalized

    @field_validator("secret_ref")
    @classmethod
    def _validate_secret_ref(cls, value: str) -> str:
        cleaned = validate_secret_ref(value)
        if not cleaned:
            raise ValueError("secret_ref is required")
        return cleaned

    @field_validator("allowed_ips")
    @classmethod
    def _validate_allowed_ips(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for entry in value:
            item = entry.strip()
            if not item:
                continue
            try:
                if "/" in item:
                    ipaddress.ip_network(item, strict=False)
                else:
                    ipaddress.ip_address(item)
            except ValueError as exc:
                raise ValueError(f"Invalid IP or CIDR in allowed_ips: {item!r}") from exc
            cleaned.append(item)
        return cleaned


class WebhookEndpointUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=160)
    auth_mode: Literal["hmac_sha256", "bearer", "basic"] | None = None
    secret_ref: str | None = Field(default=None, min_length=1, max_length=256)
    enabled: bool | None = None
    allowed_ips: list[str] | None = Field(default=None, max_length=64)
    auto_resolve_incident: bool | None = None

    @field_validator("secret_ref")
    @classmethod
    def _validate_secret_ref(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = validate_secret_ref(value)
        if not cleaned:
            raise ValueError("secret_ref cannot be empty")
        return cleaned

    @field_validator("allowed_ips")
    @classmethod
    def _validate_allowed_ips(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return WebhookEndpointCreate._validate_allowed_ips(value)


def resolve_secret_value(secret_ref: str) -> str:
    """Resolve a validated env:ZENVORA_* or Vault KV secret_ref without logging secrets."""
    cleaned = validate_secret_ref(secret_ref)
    if not cleaned:
        raise ValueError("Empty secret_ref")

    if cleaned.startswith("env:"):
        env_key = cleaned[len("env:") :]
        secret_val = os.environ.get(env_key, "")
        if not secret_val:
            raise RuntimeError("Configured environment secret is missing")
        return secret_val

    vault_addr = os.environ.get("VAULT_ADDR", "").strip().rstrip("/")
    vault_token = os.environ.get("VAULT_TOKEN", "").strip()
    if not vault_addr or not vault_token:
        raise RuntimeError("Vault configuration missing for secret_ref resolution")

    vault_path = cleaned[len("vault://") :] if cleaned.startswith("vault://") else cleaned
    field_name: str | None = None
    if "#" in vault_path:
        vault_path, field_name = vault_path.split("#", 1)

    resp = httpx.get(
        f"{vault_addr}/v1/{vault_path}",
        headers={"X-Vault-Token": vault_token},
        timeout=3.0,
    )
    resp.raise_for_status()
    body = resp.json()
    data = body.get("data", {})
    if isinstance(data, dict) and isinstance(data.get("data"), dict):
        data = data["data"]
    if not isinstance(data, dict):
        raise RuntimeError("Invalid Vault KV response structure")

    if field_name:
        val = data.get(field_name)
        if not isinstance(val, str) or not val:
            raise RuntimeError("Requested field missing in Vault secret")
        return val

    for candidate in ("secret", "token", "value", "password"):
        val = data.get(candidate)
        if isinstance(val, str) and val:
            return val
    if len(data) == 1:
        only_val = next(iter(data.values()))
        if isinstance(only_val, str) and only_val:
            return only_val
    raise RuntimeError("Unable to extract secret field from Vault response")


def _ip_is_allowed(client_ip: str, allowed_ips: list[str]) -> bool:
    if not allowed_ips:
        return True
    if not client_ip:
        return False
    try:
        addr = ipaddress.ip_address(client_ip)
    except ValueError:
        return client_ip in allowed_ips

    for allowed in allowed_ips:
        try:
            if "/" in allowed:
                if addr in ipaddress.ip_network(allowed, strict=False):
                    return True
            elif addr == ipaddress.ip_address(allowed):
                return True
        except ValueError:
            if client_ip == allowed:
                return True
    return False


def _parse_timestamp_header(raw_ts: str) -> float:
    cleaned = raw_ts.strip()
    try:
        return float(cleaned)
    except ValueError:
        pass
    iso_str = cleaned[:-1] + "+00:00" if cleaned.endswith("Z") else cleaned
    dt = datetime.fromisoformat(iso_str)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.timestamp()


def _verify_hmac_signature(
    headers: Any,
    raw_body: bytes,
    secret_val: str,
    now_epoch: float | None = None,
) -> bool:
    ts_header = (
        headers.get("X-Zenvora-Timestamp")
        or headers.get("DD-WEBHOOK-TIMESTAMP")
        or headers.get("X-Webhook-Timestamp")
    )
    if ts_header is not None:
        try:
            ts_epoch = _parse_timestamp_header(ts_header)
        except ValueError:
            return False
        current = now_epoch if now_epoch is not None else datetime.now(UTC).timestamp()
        if abs(current - ts_epoch) > WEBHOOK_REPLAY_WINDOW_SECONDS:
            return False

    sig_candidates: list[str] = []
    for header_name in (
        "X-Zenvora-Signature-256",
        "X-PagerDuty-Signature",
        "DD-WEBHOOK-SIGNATURE",
    ):
        raw_sig = headers.get(header_name)
        if not raw_sig:
            continue
        for part in raw_sig.split(","):
            token = part.strip()
            if token.startswith("sha256="):
                token = token[len("sha256=") :]
            elif token.startswith("v1="):
                token = token[len("v1=") :]
            if token:
                sig_candidates.append(token.lower())

    if not sig_candidates:
        return False

    secret_bytes = secret_val.encode("utf-8")
    expected_raw = hmac.new(secret_bytes, raw_body, hashlib.sha256).hexdigest().lower()
    expected_ts: str | None = None
    if ts_header is not None:
        signed_payload = f"{ts_header.strip()}.".encode() + raw_body
        expected_ts = hmac.new(secret_bytes, signed_payload, hashlib.sha256).hexdigest().lower()

    for candidate in sig_candidates:
        if expected_ts is not None and hmac.compare_digest(candidate, expected_ts):
            return True
        if hmac.compare_digest(candidate, expected_raw):
            return True
    return False


def _verify_webhook_auth(
    auth_mode: str,
    headers: Any,
    raw_body: bytes,
    secret_val: str,
) -> bool:
    if auth_mode == "hmac_sha256":
        return _verify_hmac_signature(headers, raw_body, secret_val)

    auth_header = (headers.get("Authorization") or "").strip()
    if auth_mode == "bearer":
        if not auth_header.lower().startswith("bearer "):
            return False
        token = auth_header[7:].strip()
        return bool(token) and hmac.compare_digest(token, secret_val)

    if auth_mode == "basic":
        if not auth_header.lower().startswith("basic "):
            return False
        b64_part = auth_header[6:].strip()
        try:
            decoded = base64.b64decode(b64_part, validate=True).decode("utf-8")
        except Exception:
            return False
        if ":" in secret_val:
            return hmac.compare_digest(decoded, secret_val)
        if ":" not in decoded:
            return False
        _, password = decoded.split(":", 1)
        return hmac.compare_digest(password, secret_val)

    return False


async def _read_bounded_body(request: Request, max_bytes: int = MAX_WEBHOOK_BODY_BYTES) -> bytes:
    content_length = request.headers.get("Content-Length")
    if content_length is not None:
        try:
            if int(content_length) > max_bytes:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail=f"Webhook payload exceeds {max_bytes} bytes limit",
                )
        except ValueError:
            pass

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"Webhook payload exceeds {max_bytes} bytes limit",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _resolve_endpoint_sync(dsn: str, endpoint_id: UUID) -> dict[str, Any] | None:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    tenant_id,
                    source_instance_id,
                    source_type,
                    auth_mode,
                    secret_ref,
                    enabled,
                    allowed_ips,
                    auto_resolve_incident
                FROM resolve_webhook_endpoint(%s)
                """,
                (str(endpoint_id),),
            )
            row = cur.fetchone()
            if row is None:
                return None
            return {
                "tenant_id": UUID(str(row[0])),
                "source_instance_id": UUID(str(row[1])),
                "source_type": str(row[2]),
                "auth_mode": str(row[3]),
                "secret_ref": str(row[4]),
                "enabled": bool(row[5]),
                "allowed_ips": list(row[6] or []),
                "auto_resolve_incident": bool(row[7]),
            }


def _ingest_webhook_sync(
    dsn: str,
    verified_tenant_id: UUID,
    normalized_items: list[Any],
    auto_resolve_incident: bool,
) -> list[dict[str, Any]]:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(verified_tenant_id),))
            events = process_webhook_batch(
                cur,
                verified_tenant_id,
                normalized_items,
                breaker=_STORM_BREAKER,
                auto_resolve_incident=auto_resolve_incident,
            )
        conn.commit()
    return [
        {
            "alert_event_id": str(ev.alert_event_id),
            "status": ev.status,
            "incident_id": str(ev.incident_id) if ev.incident_id is not None else None,
            "suppressed": ev.suppression_state.suppressed,
            "dedup_count": ev.dedup_count,
        }
        for ev in events
    ]


@router.get("/catalog")
async def get_webhook_catalog(
    auth: Annotated[AuthContext, Depends(require_permission("webhooks:read"))],
) -> dict[str, Any]:
    """Return deterministic 8-source 3rd-party alert webhook catalog templates."""
    del auth
    return {
        "supported_source_types": list(SUPPORTED_SOURCE_TYPES),
        "templates": CATALOG_TEMPLATES,
    }


def _row_to_endpoint_dict(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(row[0]),
        "tenant_id": str(row[1]),
        "source_instance_id": str(row[2]),
        "source_type": str(row[3]),
        "name": str(row[4]),
        "auth_mode": str(row[5]),
        "secret_ref": str(row[6]),
        "enabled": bool(row[7]),
        "allowed_ips": list(row[8] or []),
        "auto_resolve_incident": bool(row[9]),
        "created_at": row[10].isoformat() if hasattr(row[10], "isoformat") else row[10],
        "updated_at": row[11].isoformat() if hasattr(row[11], "isoformat") else row[11],
    }


def _list_endpoints_sync(dsn: str, tenant_id: str) -> list[dict[str, Any]]:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                """
                SELECT
                    id, tenant_id, source_instance_id, source_type, name,
                    auth_mode, secret_ref, enabled, allowed_ips,
                    auto_resolve_incident, created_at, updated_at
                FROM webhook_endpoints
                WHERE tenant_id = %s
                ORDER BY created_at DESC
                """,
                (tenant_id,),
            )
            return [_row_to_endpoint_dict(row) for row in cur.fetchall()]


def _create_endpoint_sync(
    dsn: str, tenant_id: str, body: WebhookEndpointCreate
) -> dict[str, Any]:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                """
                INSERT INTO webhook_endpoints (
                    tenant_id, source_instance_id, source_type, name,
                    auth_mode, secret_ref, enabled, allowed_ips, auto_resolve_incident
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING
                    id, tenant_id, source_instance_id, source_type, name,
                    auth_mode, secret_ref, enabled, allowed_ips,
                    auto_resolve_incident, created_at, updated_at
                """,
                (
                    tenant_id,
                    str(body.source_instance_id),
                    body.source_type,
                    body.name,
                    body.auth_mode,
                    body.secret_ref,
                    body.enabled,
                    body.allowed_ips,
                    body.auto_resolve_incident,
                ),
            )
            row = cur.fetchone()
        conn.commit()
    if row is None:
        raise RuntimeError("Failed to create webhook endpoint")
    return _row_to_endpoint_dict(row)


def _update_endpoint_sync(
    dsn: str, tenant_id: str, endpoint_id: UUID, body: WebhookEndpointUpdate
) -> dict[str, Any] | None:
    updates = body.model_dump(exclude_unset=True)
    if not updates:
        with psycopg.connect(dsn) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
                cur.execute(
                    """
                    SELECT
                        id, tenant_id, source_instance_id, source_type, name,
                        auth_mode, secret_ref, enabled, allowed_ips,
                        auto_resolve_incident, created_at, updated_at
                    FROM webhook_endpoints
                    WHERE id = %s AND tenant_id = %s
                    """,
                    (str(endpoint_id), tenant_id),
                )
                row = cur.fetchone()
                return _row_to_endpoint_dict(row) if row else None

    set_clauses: list[str] = []
    params: list[Any] = []
    for col in (
        "name",
        "auth_mode",
        "secret_ref",
        "enabled",
        "allowed_ips",
        "auto_resolve_incident",
    ):
        if col in updates:
            set_clauses.append(f"{col} = %s")
            params.append(updates[col])
    set_clauses.append("updated_at = now()")
    params.extend([str(endpoint_id), tenant_id])

    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                f"""
                UPDATE webhook_endpoints
                SET {', '.join(set_clauses)}
                WHERE id = %s AND tenant_id = %s
                RETURNING
                    id, tenant_id, source_instance_id, source_type, name,
                    auth_mode, secret_ref, enabled, allowed_ips,
                    auto_resolve_incident, created_at, updated_at
                """,
                params,
            )
            row = cur.fetchone()
        conn.commit()
    return _row_to_endpoint_dict(row) if row else None


def _delete_endpoint_sync(dsn: str, tenant_id: str, endpoint_id: UUID) -> bool:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
            cur.execute(
                "DELETE FROM webhook_endpoints WHERE id = %s AND tenant_id = %s RETURNING id",
                (str(endpoint_id), tenant_id),
            )
            row = cur.fetchone()
        conn.commit()
    return row is not None


@router.get("/endpoints")
async def list_webhook_endpoints(
    auth: Annotated[AuthContext, Depends(require_permission("webhooks:read"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """List tenant-scoped inbound alert webhook endpoints (pointer-only secret_ref)."""
    items = await asyncio.to_thread(_list_endpoints_sync, settings.pg_app_dsn, str(auth.tenant_id))
    return {"tenant_id": str(auth.tenant_id), "items": items}


@router.post("/endpoints", status_code=status.HTTP_201_CREATED)
async def create_webhook_endpoint(
    body: WebhookEndpointCreate,
    auth: Annotated[AuthContext, Depends(require_permission("webhooks:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Create a tenant-scoped inbound alert webhook endpoint."""
    created = await asyncio.to_thread(
        _create_endpoint_sync, settings.pg_app_dsn, str(auth.tenant_id), body
    )
    await audit.log(
        tenant_id=auth.tenant_id,
        actor_id=auth.actor_id,
        action="webhook_endpoint.create",
        resource_type="webhook_endpoint",
        resource_id=created["id"],
        metadata={"source_type": body.source_type, "auth_mode": body.auth_mode},
    )
    return created


@router.patch("/endpoints/{endpoint_id}")
async def update_webhook_endpoint(
    endpoint_id: UUID,
    body: WebhookEndpointUpdate,
    auth: Annotated[AuthContext, Depends(require_permission("webhooks:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Update a tenant-scoped inbound alert webhook endpoint."""
    updated = await asyncio.to_thread(
        _update_endpoint_sync, settings.pg_app_dsn, str(auth.tenant_id), endpoint_id, body
    )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook endpoint not found",
        )
    await audit.log(
        tenant_id=auth.tenant_id,
        actor_id=auth.actor_id,
        action="webhook_endpoint.update",
        resource_type="webhook_endpoint",
        resource_id=str(endpoint_id),
        metadata={"updated_fields": sorted(body.model_dump(exclude_unset=True).keys())},
    )
    return updated


@router.delete("/endpoints/{endpoint_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_webhook_endpoint(
    endpoint_id: UUID,
    auth: Annotated[AuthContext, Depends(require_permission("webhooks:write"))],
    settings: Annotated[Settings, Depends(get_settings)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> Response:
    """Delete a tenant-scoped inbound alert webhook endpoint."""
    deleted = await asyncio.to_thread(
        _delete_endpoint_sync, settings.pg_app_dsn, str(auth.tenant_id), endpoint_id
    )
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook endpoint not found",
        )
    await audit.log(
        tenant_id=auth.tenant_id,
        actor_id=auth.actor_id,
        action="webhook_endpoint.delete",
        resource_type="webhook_endpoint",
        resource_id=str(endpoint_id),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{source_type}/{endpoint_id}")
async def ingest_alert_webhook(
    source_type: str,
    endpoint_id: UUID,
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Receive, authenticate, normalize, and correlate an inbound 3rd-party alert webhook."""
    normalized_source = source_type.strip().lower()
    if normalized_source not in SUPPORTED_SOURCE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported source_type: {source_type!r}",
        )

    raw_body = await _read_bounded_body(request, MAX_WEBHOOK_BODY_BYTES)

    endpoint = await asyncio.to_thread(_resolve_endpoint_sync, settings.pg_app_dsn, endpoint_id)
    if endpoint is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook endpoint not found",
        )
    if endpoint["source_type"].strip().lower() != normalized_source:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook source_type does not match endpoint configuration",
        )
    if not endpoint["enabled"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Webhook endpoint is disabled",
        )

    client_ip = request.client.host if request.client else ""
    if not _ip_is_allowed(client_ip, endpoint["allowed_ips"]):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Client IP is not allowed for this webhook endpoint",
        )

    try:
        secret_val = await asyncio.to_thread(resolve_secret_value, endpoint["secret_ref"])
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Webhook authentication secret unavailable",
        ) from exc

    if not _verify_webhook_auth(endpoint["auth_mode"], request.headers, raw_body, secret_val):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook authentication credentials",
        )

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid JSON webhook payload",
        ) from exc

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook payload must be a JSON object",
        )

    verified_tenant_id: UUID = endpoint["tenant_id"]
    if "tenant_id" in payload and payload["tenant_id"] is not None:
        if str(payload["tenant_id"]).strip() != str(verified_tenant_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Payload tenant_id spoofing rejected",
            )

    ctx = WebhookContext(
        tenant_id=verified_tenant_id,
        source_instance_id=endpoint["source_instance_id"],
        endpoint_id=endpoint_id,
        source_type=normalized_source,
    )
    normalized_items = normalize_webhook_payload(
        normalized_source,
        payload,
        request.headers,
        ctx,
    )
    events = await asyncio.to_thread(
        _ingest_webhook_sync,
        settings.pg_app_dsn,
        verified_tenant_id,
        normalized_items,
        endpoint["auto_resolve_incident"],
    )
    return {
        "tenant_id": str(verified_tenant_id),
        "endpoint_id": str(endpoint_id),
        "processed_count": len(events),
        "events": events,
    }
