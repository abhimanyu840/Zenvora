"""Route-level RBAC role and permission enforcement."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import Depends, HTTPException, status

from app.auth import AuthContext, get_current_tenant

VALID_ROLES: frozenset[str] = frozenset({"viewer", "operator", "admin", "auditor"})

_VIEWER_PERMISSIONS: frozenset[str] = frozenset(
    {
        "metrics:read",
        "logs:read",
        "traces:read",
        "hosts:read",
        "alerts:read",
        "topology:read",
        "incidents:read",
        "rca:read",
        "resolution:read",
        "telemetry:read",
        # [HUMAN REVIEW] Phase 34 (U13): read-only dashboards/reports + personal saved views
        "dashboards:read",
        "reports:read",
        "saved_views:read",
        "saved_views:write",
        # [HUMAN REVIEW] Phase 35 (U14): read-only service health, SLOs, and change events
        "services:read",
        "slos:read",
        "changes:read",
        # [HUMAN REVIEW] Phase 46 (S3): storage onboarding & credentials
        "storage:read",
        # [HUMAN REVIEW] Phase 52: read-only webhook catalog & endpoint listing
        "webhooks:read",
        # [HUMAN REVIEW] Phase 20: read-only remediation and FinOps
        "remediation:read",
        "finops:read",
    }
)

_OPERATOR_PERMISSIONS: frozenset[str] = _VIEWER_PERMISSIONS | frozenset(
    {
        "alerts:write",
        "incidents:write",
        "rca:run",
        "resolution:write",
        "connectors:sync",
        "telemetry:test",
        "telemetry:write",
        # [HUMAN REVIEW] Phase 34 (U13): dashboard authoring, kiosk tokens, and report schedules
        "dashboards:write",
        "reports:write",
        # [HUMAN REVIEW] Phase 35 (U14): service definitions, SLOs, and change-event mutations
        "services:write",
        "slos:write",
        "changes:write",
        # [HUMAN REVIEW] Phase 46 (S3): storage onboarding & credentials
        "storage:write",
        # [HUMAN REVIEW] Phase 53: attribute-level authority policies & manual overrides
        "authority:write",
        # [HUMAN REVIEW] Phase 20: dry-run remediation requests and FinOps authoring/import
        "remediation:write",
        "finops:write",
    }
)

_AUDITOR_PERMISSIONS: frozenset[str] = _VIEWER_PERMISSIONS | frozenset(
    {
        "audit:read",
        "tokens:read",
        "logs:reveal_pii",
    }
)

_ADMIN_PERMISSIONS: frozenset[str] = _OPERATOR_PERMISSIONS | _AUDITOR_PERMISSIONS | frozenset(
    {
        "sso:read",
        "sso:write",
        "roles:write",
        "tokens:read",
        "tokens:write",
        "webhooks:write",
        # [HUMAN REVIEW] Phase 46 (S3): storage onboarding & credentials
        "storage:credentials",
        "storage:admin",
        # [HUMAN REVIEW] Phase 53: CMDB writeback (admin-only by default)
        "cmdb:writeback",
        # [HUMAN REVIEW] Phase 20: remediation dry-run approval (admin-only separation of duties)
        "remediation:approve",
    }
)

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "viewer": _VIEWER_PERMISSIONS,
    "operator": _OPERATOR_PERMISSIONS,
    "auditor": _AUDITOR_PERMISSIONS,
    "admin": _ADMIN_PERMISSIONS,
}

ALL_PERMISSIONS: frozenset[str] = _ADMIN_PERMISSIONS


def require_role(
    *allowed_roles: str,
) -> Callable[..., Coroutine[Any, Any, AuthContext]]:
    """Return a FastAPI dependency that enforces membership in allowed_roles."""
    allowed = frozenset(role.strip().lower() for role in allowed_roles)

    async def _dependency(
        auth: AuthContext = Depends(get_current_tenant),  # noqa: B008
    ) -> AuthContext:
        if auth.role.lower() not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=(
                    f"Role '{auth.role}' is not authorized; "
                    f"required one of: {', '.join(sorted(allowed))}"
                ),
            )
        return auth

    _dependency.__authz__ = True  # type: ignore[attr-defined]
    return _dependency


def require_permission(
    permission: str,
) -> Callable[..., Coroutine[Any, Any, AuthContext]]:
    """Return a FastAPI dependency that enforces a specific RBAC permission."""

    async def _dependency(
        auth: AuthContext = Depends(get_current_tenant),  # noqa: B008
    ) -> AuthContext:
        perms = ROLE_PERMISSIONS.get(auth.role.lower(), frozenset()) | auth.team_permissions
        if permission not in perms:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required permission: {permission}",
            )
        return auth

    _dependency.__authz__ = True  # type: ignore[attr-defined]
    return _dependency


def team_scope_filter(auth: AuthContext) -> list[str] | None:
    """Return allowed team names for resource scoping, or None if unrestricted (admin/auditor)."""
    if auth.role.lower() in ("admin", "auditor"):
        return None
    return list(auth.teams)
