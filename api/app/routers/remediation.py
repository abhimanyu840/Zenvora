"""Dry-run remediation runbook catalog and four-eyes approval workflow (DIFF-05).

[HUMAN REVIEW] Approval workflows, separation-of-duties (four-eyes) checks,
PostgreSQL FORCE ROW LEVEL SECURITY via app.tenant_id, and immutable audit
logging require human security review before merge (AGENTS.md).

All remediation actions execute strictly in ``dry_run_only`` mode with
``live_execution_enabled: False``. No shell, subprocess, PTY, or outbound HTTP
dispatch is permitted in this module.
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime
from typing import Annotated, Any, Literal, Protocol
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from psycopg import errors as pg_errors
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.audit import AuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import ROLE_PERMISSIONS, require_permission

router = APIRouter(prefix="/api/v1/remediation", tags=["remediation"])

MAX_PARAMETERS_KEYS = 32
MAX_PARAMETERS_BYTES = 16 * 1024
MAX_SCHEMA_BYTES = 16 * 1024
MAX_LIST_LIMIT = 200

RemediationStatus = Literal["pending_approval", "approved_dry_run", "rejected"]


class RunbookNotFoundError(Exception):
    """Raised when a remediation runbook does not exist for the tenant."""


class RunbookConflictError(Exception):
    """Raised when a runbook violates uniqueness or ON DELETE RESTRICT."""


class RequestNotFoundError(Exception):
    """Raised when a remediation request does not exist for the tenant."""


class RequestConflictError(Exception):
    """Raised when a remediation request cannot transition from its current status."""


def _validate_json_size(value: dict[str, Any], *, max_bytes: int, label: str) -> dict[str, Any]:
    encoded = json.dumps(value, separators=(",", ":"), default=str).encode("utf-8")
    if len(encoded) > max_bytes:
        raise ValueError(f"{label} serialized size exceeds {max_bytes} bytes")
    return value


class RunbookCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=256)
    description: str = Field(default="", max_length=2000)
    action_type: Literal["dry_run_only"] = "dry_run_only"
    parameters_schema: dict[str, Any] = Field(default_factory=dict)
    requires_two_person: bool = True

    @field_validator("parameters_schema")
    @classmethod
    def _validate_schema_size(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_json_size(value, max_bytes=MAX_SCHEMA_BYTES, label="parameters_schema")


class RemediationRequestCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    runbook_id: UUID
    incident_id: UUID | None = None
    target_entity: str = Field(min_length=1, max_length=256)
    parameters: dict[str, Any] = Field(default_factory=dict)

    @field_validator("parameters")
    @classmethod
    def _validate_parameters(cls, value: dict[str, Any]) -> dict[str, Any]:
        if len(value) > MAX_PARAMETERS_KEYS:
            raise ValueError(f"parameters must have at most {MAX_PARAMETERS_KEYS} keys")
        return _validate_json_size(value, max_bytes=MAX_PARAMETERS_BYTES, label="parameters")


class RemediationDecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(default="", max_length=1000)


def build_dry_run_preview(
    runbook: dict[str, Any],
    target_entity: str,
    parameters: dict[str, Any],
) -> dict[str, Any]:
    """Build a deterministic dry-run preview without executing any live action."""
    slug = str(runbook["slug"])
    return {
        "execution_mode": "dry_run_only",
        "live_execution_enabled": False,
        "runbook_slug": slug,
        "target_entity": target_entity,
        "validated_parameters": dict(parameters),
        "planned_steps": [
            f"DRY-RUN validate parameters for {slug}",
            f"DRY-RUN target entity {target_entity}",
        ],
    }


def _parse_json(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    if isinstance(raw, str):
        return json.loads(raw)
    return raw


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def _format_runbook_row(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(row[0]),
        "tenant_id": str(row[1]),
        "slug": str(row[2]),
        "name": str(row[3]),
        "description": str(row[4]),
        "action_type": str(row[5]),
        "parameters_schema": _parse_json(row[6], {}),
        "requires_two_person": bool(row[7]),
        "enabled": bool(row[8]),
        "created_by": str(row[9]) if row[9] is not None else None,
        "created_at": _iso(row[10]),
        "updated_at": _iso(row[11]),
    }


def _format_request_row(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "id": str(row[0]),
        "tenant_id": str(row[1]),
        "runbook_id": str(row[2]),
        "incident_id": str(row[3]) if row[3] is not None else None,
        "target_entity": str(row[4]),
        "parameters": _parse_json(row[5], {}),
        "dry_run_preview": _parse_json(row[6], {}),
        "status": str(row[7]),
        "requires_two_person": bool(row[8]),
        "requested_by": str(row[9]) if row[9] is not None else None,
        "decided_by": str(row[10]) if row[10] is not None else None,
        "decision_reason": str(row[11]),
        "decided_at": _iso(row[12]),
        "created_at": _iso(row[13]),
        "updated_at": _iso(row[14]),
        "live_execution_enabled": False,
    }


class RemediationStore(Protocol):
    async def list_runbooks(self, tenant_id: UUID) -> list[dict[str, Any]]: ...

    async def get_runbook(self, tenant_id: UUID, runbook_id: UUID) -> dict[str, Any] | None: ...

    async def create_runbook(
        self,
        tenant_id: UUID,
        body: RunbookCreateRequest,
        created_by: UUID | None,
    ) -> dict[str, Any]: ...

    async def delete_runbook(self, tenant_id: UUID, runbook_id: UUID) -> bool: ...

    async def list_requests(
        self,
        tenant_id: UUID,
        status_filter: str | None = None,
    ) -> list[dict[str, Any]]: ...

    async def get_request(self, tenant_id: UUID, request_id: UUID) -> dict[str, Any] | None: ...

    async def create_request(
        self,
        tenant_id: UUID,
        body: RemediationRequestCreate,
        *,
        requires_two_person: bool,
        dry_run_preview: dict[str, Any],
        requested_by: UUID | None,
    ) -> dict[str, Any]: ...

    async def decide_request(
        self,
        tenant_id: UUID,
        request_id: UUID,
        *,
        new_status: Literal["approved_dry_run", "rejected"],
        decided_by: UUID | None,
        reason: str,
    ) -> dict[str, Any]: ...


class PostgresRemediationStore:
    """PostgreSQL store enforcing app.tenant_id RLS (migration 00030)."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _list_runbooks_sync(self, tenant_id: UUID) -> list[dict[str, Any]]:
        with psycopg.connect(self._dsn, connect_timeout=2) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                    cur.execute(
                        """
                        SELECT id, tenant_id, slug, name, description, action_type,
                               parameters_schema, requires_two_person, enabled,
                               created_by, created_at, updated_at
                        FROM remediation_runbooks
                        WHERE tenant_id = %s
                        ORDER BY updated_at DESC
                        LIMIT %s
                        """,
                        (str(tenant_id), MAX_LIST_LIMIT),
                    )
                    rows = cur.fetchall()
        return [_format_runbook_row(r) for r in rows]

    def _get_runbook_sync(self, tenant_id: UUID, runbook_id: UUID) -> dict[str, Any] | None:
        with psycopg.connect(self._dsn, connect_timeout=2) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                    cur.execute(
                        """
                        SELECT id, tenant_id, slug, name, description, action_type,
                               parameters_schema, requires_two_person, enabled,
                               created_by, created_at, updated_at
                        FROM remediation_runbooks
                        WHERE tenant_id = %s AND id = %s
                        """,
                        (str(tenant_id), str(runbook_id)),
                    )
                    row = cur.fetchone()
        return _format_runbook_row(row) if row is not None else None

    def _create_runbook_sync(
        self,
        tenant_id: UUID,
        body: RunbookCreateRequest,
        created_by: UUID | None,
    ) -> dict[str, Any]:
        try:
            with psycopg.connect(self._dsn, connect_timeout=2) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            INSERT INTO remediation_runbooks (
                                tenant_id, slug, name, description, action_type,
                                parameters_schema, requires_two_person, created_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                            RETURNING id, tenant_id, slug, name, description, action_type,
                                      parameters_schema, requires_two_person, enabled,
                                      created_by, created_at, updated_at
                            """,
                            (
                                str(tenant_id),
                                body.slug,
                                body.name,
                                body.description,
                                body.action_type,
                                json.dumps(body.parameters_schema),
                                body.requires_two_person,
                                str(created_by) if created_by is not None else None,
                            ),
                        )
                        row = cur.fetchone()
        except pg_errors.UniqueViolation as exc:
            raise RunbookConflictError(f"Runbook slug '{body.slug}' already exists") from exc
        if row is None:
            raise RuntimeError("Failed to create remediation_runbooks row")
        return _format_runbook_row(row)

    def _delete_runbook_sync(self, tenant_id: UUID, runbook_id: UUID) -> bool:
        try:
            with psycopg.connect(self._dsn, connect_timeout=2) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (str(tenant_id),),
                        )
                        cur.execute(
                            """
                            DELETE FROM remediation_runbooks
                            WHERE tenant_id = %s AND id = %s
                            RETURNING id
                            """,
                            (str(tenant_id), str(runbook_id)),
                        )
                        row = cur.fetchone()
        except pg_errors.ForeignKeyViolation as exc:
            raise RunbookConflictError(
                "Runbook is referenced by existing remediation requests"
            ) from exc
        return row is not None

    def _list_requests_sync(
        self,
        tenant_id: UUID,
        status_filter: str | None,
    ) -> list[dict[str, Any]]:
        with psycopg.connect(self._dsn, connect_timeout=2) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                    if status_filter is not None:
                        cur.execute(
                            """
                            SELECT id, tenant_id, runbook_id, incident_id, target_entity,
                                   parameters, dry_run_preview, status, requires_two_person,
                                   requested_by, decided_by, decision_reason, decided_at,
                                   created_at, updated_at
                            FROM remediation_requests
                            WHERE tenant_id = %s AND status = %s
                            ORDER BY created_at DESC
                            LIMIT %s
                            """,
                            (str(tenant_id), status_filter, MAX_LIST_LIMIT),
                        )
                    else:
                        cur.execute(
                            """
                            SELECT id, tenant_id, runbook_id, incident_id, target_entity,
                                   parameters, dry_run_preview, status, requires_two_person,
                                   requested_by, decided_by, decision_reason, decided_at,
                                   created_at, updated_at
                            FROM remediation_requests
                            WHERE tenant_id = %s
                            ORDER BY created_at DESC
                            LIMIT %s
                            """,
                            (str(tenant_id), MAX_LIST_LIMIT),
                        )
                    rows = cur.fetchall()
        return [_format_request_row(r) for r in rows]

    def _get_request_sync(self, tenant_id: UUID, request_id: UUID) -> dict[str, Any] | None:
        with psycopg.connect(self._dsn, connect_timeout=2) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                    cur.execute(
                        """
                        SELECT id, tenant_id, runbook_id, incident_id, target_entity,
                               parameters, dry_run_preview, status, requires_two_person,
                               requested_by, decided_by, decision_reason, decided_at,
                               created_at, updated_at
                        FROM remediation_requests
                        WHERE tenant_id = %s AND id = %s
                        """,
                        (str(tenant_id), str(request_id)),
                    )
                    row = cur.fetchone()
        return _format_request_row(row) if row is not None else None

    def _create_request_sync(
        self,
        tenant_id: UUID,
        body: RemediationRequestCreate,
        *,
        requires_two_person: bool,
        dry_run_preview: dict[str, Any],
        requested_by: UUID | None,
    ) -> dict[str, Any]:
        with psycopg.connect(self._dsn, connect_timeout=2) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                    cur.execute(
                        """
                        INSERT INTO remediation_requests (
                            tenant_id, runbook_id, incident_id, target_entity,
                            parameters, dry_run_preview, status, requires_two_person,
                            requested_by
                        )
                        VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, 'pending_approval', %s, %s)
                        RETURNING id, tenant_id, runbook_id, incident_id, target_entity,
                                  parameters, dry_run_preview, status, requires_two_person,
                                  requested_by, decided_by, decision_reason, decided_at,
                                  created_at, updated_at
                        """,
                        (
                            str(tenant_id),
                            str(body.runbook_id),
                            str(body.incident_id) if body.incident_id is not None else None,
                            body.target_entity,
                            json.dumps(body.parameters),
                            json.dumps(dry_run_preview),
                            requires_two_person,
                            str(requested_by) if requested_by is not None else None,
                        ),
                    )
                    row = cur.fetchone()
        if row is None:
            raise RuntimeError("Failed to create remediation_requests row")
        return _format_request_row(row)

    def _decide_request_sync(
        self,
        tenant_id: UUID,
        request_id: UUID,
        *,
        new_status: Literal["approved_dry_run", "rejected"],
        decided_by: UUID | None,
        reason: str,
    ) -> dict[str, Any]:
        with psycopg.connect(self._dsn, connect_timeout=2) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
                    cur.execute(
                        """
                        UPDATE remediation_requests
                        SET status = %s,
                            decided_by = %s,
                            decision_reason = %s,
                            decided_at = now(),
                            updated_at = now()
                        WHERE tenant_id = %s AND id = %s AND status = 'pending_approval'
                        RETURNING id, tenant_id, runbook_id, incident_id, target_entity,
                                  parameters, dry_run_preview, status, requires_two_person,
                                  requested_by, decided_by, decision_reason, decided_at,
                                  created_at, updated_at
                        """,
                        (
                            new_status,
                            str(decided_by) if decided_by is not None else None,
                            reason,
                            str(tenant_id),
                            str(request_id),
                        ),
                    )
                    row = cur.fetchone()
                    if row is None:
                        cur.execute(
                            "SELECT id FROM remediation_requests WHERE tenant_id = %s AND id = %s",
                            (str(tenant_id), str(request_id)),
                        )
                        if cur.fetchone() is None:
                            raise RequestNotFoundError("Remediation request not found")
                        raise RequestConflictError(
                            "Remediation request has already been decided"
                        )
        return _format_request_row(row)

    async def list_runbooks(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_runbooks_sync, tenant_id)

    async def get_runbook(self, tenant_id: UUID, runbook_id: UUID) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_runbook_sync, tenant_id, runbook_id)

    async def create_runbook(
        self,
        tenant_id: UUID,
        body: RunbookCreateRequest,
        created_by: UUID | None,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._create_runbook_sync, tenant_id, body, created_by)

    async def delete_runbook(self, tenant_id: UUID, runbook_id: UUID) -> bool:
        return await asyncio.to_thread(self._delete_runbook_sync, tenant_id, runbook_id)

    async def list_requests(
        self,
        tenant_id: UUID,
        status_filter: str | None = None,
    ) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_requests_sync, tenant_id, status_filter)

    async def get_request(self, tenant_id: UUID, request_id: UUID) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_request_sync, tenant_id, request_id)

    async def create_request(
        self,
        tenant_id: UUID,
        body: RemediationRequestCreate,
        *,
        requires_two_person: bool,
        dry_run_preview: dict[str, Any],
        requested_by: UUID | None,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(
            self._create_request_sync,
            tenant_id,
            body,
            requires_two_person=requires_two_person,
            dry_run_preview=dry_run_preview,
            requested_by=requested_by,
        )

    async def decide_request(
        self,
        tenant_id: UUID,
        request_id: UUID,
        *,
        new_status: Literal["approved_dry_run", "rejected"],
        decided_by: UUID | None,
        reason: str,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(
            self._decide_request_sync,
            tenant_id,
            request_id,
            new_status=new_status,
            decided_by=decided_by,
            reason=reason,
        )


def get_remediation_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> RemediationStore:
    return PostgresRemediationStore(settings.pg_app_dsn)


def _has_permission(auth: AuthContext, permission: str) -> bool:
    perms = ROLE_PERMISSIONS.get(auth.role.lower(), frozenset()) | auth.team_permissions
    return permission in perms


@router.get("/runbooks")
async def list_runbooks(
    auth: Annotated[AuthContext, Depends(require_permission("remediation:read"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
) -> dict[str, Any]:
    """List tenant-scoped dry-run remediation runbooks."""
    runbooks = await store.list_runbooks(auth.tenant_id)
    return {"tenant_id": str(auth.tenant_id), "runbooks": runbooks}


@router.post("/runbooks", status_code=status.HTTP_201_CREATED)
async def create_runbook(
    body: RunbookCreateRequest,
    auth: Annotated[AuthContext, Depends(require_permission("remediation:write"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Create a dry-run-only remediation runbook."""
    if not body.requires_two_person and not _has_permission(auth, "remediation:approve"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Setting requires_two_person=False requires remediation:approve permission",
        )
    try:
        runbook = await store.create_runbook(auth.tenant_id, body, auth.actor_id)
    except RunbookConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "remediation.runbook.create",
        "remediation_runbook",
        str(runbook["id"]),
        {
            "slug": runbook["slug"],
            "action_type": runbook["action_type"],
            "requires_two_person": runbook["requires_two_person"],
        },
    )
    return {"tenant_id": str(auth.tenant_id), "runbook": runbook}


@router.delete("/runbooks/{runbook_id}")
async def delete_runbook(
    runbook_id: UUID,
    auth: Annotated[AuthContext, Depends(require_permission("remediation:write"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Delete an unreferenced remediation runbook (404 missing, 409 referenced)."""
    try:
        deleted = await store.delete_runbook(auth.tenant_id, runbook_id)
    except RunbookConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Remediation runbook not found",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "remediation.runbook.delete",
        "remediation_runbook",
        str(runbook_id),
        {"deleted": True},
    )
    return {"tenant_id": str(auth.tenant_id), "deleted": True, "id": str(runbook_id)}


@router.get("/requests")
async def list_requests(
    auth: Annotated[AuthContext, Depends(require_permission("remediation:read"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
    status_filter: Annotated[RemediationStatus | None, Query(alias="status")] = None,
) -> dict[str, Any]:
    """List tenant-scoped dry-run remediation approval requests."""
    requests = await store.list_requests(auth.tenant_id, status_filter=status_filter)
    return {"tenant_id": str(auth.tenant_id), "requests": requests}


@router.post("/requests", status_code=status.HTTP_201_CREATED)
async def create_request(
    body: RemediationRequestCreate,
    auth: Annotated[AuthContext, Depends(require_permission("remediation:write"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Create a pending dry-run remediation approval request."""
    runbook = await store.get_runbook(auth.tenant_id, body.runbook_id)
    if runbook is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Remediation runbook not found",
        )
    preview = build_dry_run_preview(runbook, body.target_entity, body.parameters)
    req = await store.create_request(
        auth.tenant_id,
        body,
        requires_two_person=bool(runbook["requires_two_person"]),
        dry_run_preview=preview,
        requested_by=auth.actor_id,
    )
    req["live_execution_enabled"] = False
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "remediation.request.create",
        "remediation_request",
        str(req["id"]),
        {
            "runbook_id": str(body.runbook_id),
            "target_entity": body.target_entity,
            "requires_two_person": req["requires_two_person"],
            "live_execution_enabled": False,
        },
    )
    return {
        "tenant_id": str(auth.tenant_id),
        "live_execution_enabled": False,
        "request": req,
    }


@router.post("/requests/{request_id}/approve")
async def approve_request(
    request_id: UUID,
    body: RemediationDecisionRequest,
    auth: Annotated[AuthContext, Depends(require_permission("remediation:approve"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Approve a pending dry-run remediation request (admin-only, four-eyes enforced)."""
    if auth.actor_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval requires an authenticated actor_id",
        )
    existing = await store.get_request(auth.tenant_id, request_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Remediation request not found",
        )
    if existing["status"] != "pending_approval":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Remediation request is already '{existing['status']}'",
        )
    if bool(existing["requires_two_person"]) and str(auth.actor_id) == str(
        existing["requested_by"]
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Four-eyes violation: requester cannot approve their own request",
        )
    try:
        updated = await store.decide_request(
            auth.tenant_id,
            request_id,
            new_status="approved_dry_run",
            decided_by=auth.actor_id,
            reason=body.reason,
        )
    except RequestNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except RequestConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    updated["live_execution_enabled"] = False
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "remediation.request.approve",
        "remediation_request",
        str(request_id),
        {
            "status": "approved_dry_run",
            "reason": body.reason,
            "live_execution_enabled": False,
        },
    )
    return {
        "tenant_id": str(auth.tenant_id),
        "live_execution_enabled": False,
        "request": updated,
    }


@router.post("/requests/{request_id}/reject")
async def reject_request(
    request_id: UUID,
    body: RemediationDecisionRequest,
    auth: Annotated[AuthContext, Depends(require_permission("remediation:approve"))],
    store: Annotated[RemediationStore, Depends(get_remediation_store)],
    audit: Annotated[AuditLogger, Depends(get_audit_logger)],
) -> dict[str, Any]:
    """Reject a pending dry-run remediation request (admin-only)."""
    existing = await store.get_request(auth.tenant_id, request_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Remediation request not found",
        )
    if existing["status"] != "pending_approval":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Remediation request is already '{existing['status']}'",
        )
    try:
        updated = await store.decide_request(
            auth.tenant_id,
            request_id,
            new_status="rejected",
            decided_by=auth.actor_id,
            reason=body.reason,
        )
    except RequestNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except RequestConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    updated["live_execution_enabled"] = False
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "remediation.request.reject",
        "remediation_request",
        str(request_id),
        {
            "status": "rejected",
            "reason": body.reason,
            "live_execution_enabled": False,
        },
    )
    return {
        "tenant_id": str(auth.tenant_id),
        "live_execution_enabled": False,
        "request": updated,
    }
