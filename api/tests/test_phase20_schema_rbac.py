"""Static SQL DDL assertions and RBAC matrix tests for Phase 20 (DIFF-05, DIFF-07)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.rbac import ROLE_PERMISSIONS
from app.schema_compat import CURRENT_PG_SCHEMA_HEAD

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = (
    REPO_ROOT / "storage" / "postgres" / "migrations" / "00030_phase20_remediation_finops.sql"
)

PHASE20_TABLES = (
    "remediation_runbooks",
    "remediation_requests",
    "finops_rate_cards",
    "finops_cost_records",
)

PHASE20_PERMISSIONS = frozenset(
    {
        "remediation:read",
        "remediation:write",
        "remediation:approve",
        "finops:read",
        "finops:write",
    }
)


def _split_up_down(sql: str) -> tuple[str, str]:
    up_marker = "-- +goose Up"
    down_marker = "-- +goose Down"
    assert up_marker in sql
    assert down_marker in sql
    _, rest = sql.split(up_marker, 1)
    up_sql, down_sql = rest.split(down_marker, 1)
    return up_sql, down_sql


def _strip_comments(sql: str) -> str:
    return "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--"))


def _collapse_ws(sql: str) -> str:
    return re.sub(r"\s+", " ", sql)


def test_schema_compat_head_is_30() -> None:
    assert CURRENT_PG_SCHEMA_HEAD == 30


def test_migration_00030_tables_grants_and_rls() -> None:
    assert MIGRATION_PATH.exists(), f"Missing {MIGRATION_PATH}"
    raw_up, _ = _split_up_down(MIGRATION_PATH.read_text(encoding="utf-8"))
    up_sql = _strip_comments(raw_up)

    for table in PHASE20_TABLES:
        assert f"CREATE TABLE IF NOT EXISTS {table}" in up_sql
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;" in up_sql
        assert f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;" in up_sql
        assert f"CREATE POLICY tenant_isolation ON {table}" in up_sql

    grant_match = re.search(
        r"GRANT\s+SELECT,\s*INSERT,\s*UPDATE,\s*DELETE\s+ON\s+(.*?)\s+TO\s+zenvora_app;",
        up_sql,
        re.DOTALL,
    )
    assert grant_match is not None, "Missing zenvora_app DML GRANT block"
    granted = grant_match.group(1)
    for table in PHASE20_TABLES:
        assert table in granted


def test_migration_00030_dedup_indexes_fks_and_immutability_trigger() -> None:
    raw_up, raw_down = _split_up_down(MIGRATION_PATH.read_text(encoding="utf-8"))
    up_sql = _collapse_ws(_strip_comments(raw_up))
    down_sql = _collapse_ws(_strip_comments(raw_down))

    # ServiceNow change_events partial unique index
    assert (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_change_events_servicenow_sys_id "
        "ON change_events (tenant_id, source, (metadata->>'sys_id')) "
        "WHERE source = 'servicenow' AND metadata ? 'sys_id';"
    ) in up_sql

    # incident_tickets atomic claim support (DIFF-02)
    assert "ADD COLUMN IF NOT EXISTS idempotency_key TEXT;" in up_sql
    assert (
        "CHECK (status IN ('pending_approval', 'dispatching', 'created', 'rejected', 'failed'));"
        in up_sql
    )

    # Remediation runbooks dry_run_only + composite FK target uniqueness
    assert "CHECK (action_type IN ('dry_run_only'))" in up_sql
    assert "UNIQUE (tenant_id, id)" in up_sql

    # Remediation requests composite FK + immutability trigger
    assert (
        "FOREIGN KEY (tenant_id, runbook_id) "
        "REFERENCES remediation_runbooks (tenant_id, id) ON DELETE RESTRICT"
    ) in up_sql
    assert "CREATE OR REPLACE FUNCTION trg_remediation_requests_immutable()" in up_sql
    assert (
        "CREATE TRIGGER trg_remediation_requests_immutable "
        "BEFORE UPDATE OR DELETE ON remediation_requests "
        "FOR EACH ROW EXECUTE FUNCTION trg_remediation_requests_immutable();"
    ) in up_sql
    assert "OLD.status <> 'pending_approval'" in up_sql
    assert "NEW.status NOT IN ('approved_dry_run', 'rejected')" in up_sql
    assert "NEW.requires_two_person IS DISTINCT FROM OLD.requires_two_person" in up_sql

    # FinOps rate cards & cost record dedup
    assert "currency CHAR(3) NOT NULL DEFAULT 'USD'" in up_sql
    assert "effective_from TIMESTAMPTZ NOT NULL DEFAULT now()" in up_sql
    assert "UNIQUE (tenant_id, row_sha256)" in up_sql

    # Goose Down drops in reverse FK order plus trigger, function, and index
    for stmt in (
        "DROP POLICY IF EXISTS tenant_isolation ON finops_cost_records;",
        "DROP TABLE IF EXISTS finops_cost_records;",
        "DROP POLICY IF EXISTS tenant_isolation ON finops_rate_cards;",
        "DROP TABLE IF EXISTS finops_rate_cards;",
        "DROP TRIGGER IF EXISTS trg_remediation_requests_immutable ON remediation_requests;",
        "DROP FUNCTION IF EXISTS trg_remediation_requests_immutable();",
        "DROP POLICY IF EXISTS tenant_isolation ON remediation_requests;",
        "DROP TABLE IF EXISTS remediation_requests;",
        "DROP POLICY IF EXISTS tenant_isolation ON remediation_runbooks;",
        "DROP TABLE IF EXISTS remediation_runbooks;",
        "DROP INDEX IF EXISTS uq_change_events_servicenow_sys_id;",
        "CHECK (status IN ('pending_approval', 'created', 'rejected', 'failed'));",
        "DROP COLUMN IF EXISTS idempotency_key;",
    ):
        assert stmt in down_sql

    assert down_sql.index("DROP TABLE IF EXISTS remediation_requests;") < down_sql.index(
        "DROP TABLE IF EXISTS remediation_runbooks;"
    )


@pytest.mark.parametrize(
    ("role", "expected_phase20_perms"),
    [
        ("viewer", frozenset({"remediation:read", "finops:read"})),
        ("auditor", frozenset({"remediation:read", "finops:read"})),
        (
            "operator",
            frozenset(
                {
                    "remediation:read",
                    "remediation:write",
                    "finops:read",
                    "finops:write",
                }
            ),
        ),
        (
            "admin",
            frozenset(
                {
                    "remediation:read",
                    "remediation:write",
                    "remediation:approve",
                    "finops:read",
                    "finops:write",
                }
            ),
        ),
    ],
)
def test_phase20_rbac_matrix(role: str, expected_phase20_perms: frozenset[str]) -> None:
    actual_phase20 = ROLE_PERMISSIONS[role] & PHASE20_PERMISSIONS
    assert actual_phase20 == expected_phase20_perms
