"""Just-in-time (JIT) user enrollment for OIDC, SAML, and LDAP."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

_ROLE_RANK: dict[str, int] = {
    "viewer": 1,
    "auditor": 2,
    "operator": 3,
    "admin": 4,
}


@dataclass(frozen=True)
class JitUserResult:
    user_id: UUID
    email: str
    role: str
    teams: list[str]
    created: bool


def resolve_role_and_teams(
    conn: Any,
    tenant_id: UUID,
    provider_type: str,
    external_groups: list[str],
    default_role: str = "viewer",
) -> tuple[str, list[str]]:
    """Resolve initial role and teams from idp_group_mappings for a new user."""
    if not external_groups:
        return default_role, []

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT target_role, target_teams
            FROM idp_group_mappings
            WHERE tenant_id = %s
              AND provider_type = %s
              AND external_group = ANY(%s)
            """,
            (str(tenant_id), provider_type, external_groups),
        )
        rows = cur.fetchall()

    best_role = default_role
    best_rank = _ROLE_RANK.get(default_role, 1)
    teams_set: set[str] = set()

    for target_role, target_teams in rows:
        rank = _ROLE_RANK.get(target_role, 0)
        if rank > best_rank:
            best_rank = rank
            best_role = target_role
        for team in target_teams or []:
            if team:
                teams_set.add(team)

    return best_role, sorted(teams_set)


def ensure_jit_user(
    conn: Any,
    tenant_id: UUID,
    email: str,
    display_name: str,
    auth_provider: str,
    external_subject: str | None,
    external_groups: list[str] | None = None,
    default_role: str = "viewer",
) -> JitUserResult:
    """Enroll a new user on first IdP login, or preserve existing role/teams on return."""
    normalized_email = email.strip().lower()
    with conn.cursor() as cur:
        cur.execute(
            "SELECT set_config('app.tenant_id', %s, true)",
            (str(tenant_id),),
        )
        if external_subject:
            cur.execute(
                """
                SELECT id, email, role, teams
                FROM users
                WHERE tenant_id = %s
                  AND (
                    (auth_provider = %s AND external_subject = %s)
                    OR lower(email) = %s
                  )
                LIMIT 1
                """,
                (str(tenant_id), auth_provider, external_subject, normalized_email),
            )
        else:
            cur.execute(
                """
                SELECT id, email, role, teams
                FROM users
                WHERE tenant_id = %s AND lower(email) = %s
                LIMIT 1
                """,
                (str(tenant_id), normalized_email),
            )
        existing = cur.fetchone()

        if existing is not None:
            user_id, existing_email, existing_role, existing_teams = existing
            cur.execute(
                "UPDATE users SET last_active_at = now() WHERE id = %s AND tenant_id = %s",
                (str(user_id), str(tenant_id)),
            )
            return JitUserResult(
                user_id=user_id if isinstance(user_id, UUID) else UUID(str(user_id)),
                email=existing_email,
                role=existing_role,
                teams=list(existing_teams or []),
                created=False,
            )

        role, teams = resolve_role_and_teams(
            conn,
            tenant_id,
            auth_provider,
            external_groups or [],
            default_role=default_role,
        )
        cur.execute(
            """
            INSERT INTO users (
                tenant_id, email, display_name, role, teams,
                status, auth_provider, external_subject, last_active_at
            )
            VALUES (%s, %s, %s, %s, %s, 'active', %s, %s, now())
            RETURNING id
            """,
            (
                str(tenant_id),
                normalized_email,
                display_name.strip() or normalized_email,
                role,
                teams,
                auth_provider,
                external_subject,
            ),
        )
        inserted = cur.fetchone()
        if inserted is None:
            raise RuntimeError("Failed to JIT-enroll user")
        new_id = inserted[0]
        return JitUserResult(
            user_id=new_id if isinstance(new_id, UUID) else UUID(str(new_id)),
            email=normalized_email,
            role=role,
            teams=teams,
            created=True,
        )
