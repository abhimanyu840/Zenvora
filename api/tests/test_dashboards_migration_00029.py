"""SQL structure checks for migration 00029_dashboards_v2_schema.sql (HR-D1)."""

from __future__ import annotations

from pathlib import Path

from app.schema_compat import CURRENT_PG_SCHEMA_HEAD

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = (
    REPO_ROOT / "storage" / "postgres" / "migrations" / "00029_dashboards_v2_schema.sql"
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


def test_schema_compat_head_matches_00029() -> None:
    assert CURRENT_PG_SCHEMA_HEAD >= 29


def test_migration_00029_up_adds_expected_columns_and_reuses_template_key() -> None:
    assert MIGRATION_PATH.exists(), f"Missing {MIGRATION_PATH}"
    raw_up, raw_down = _split_up_down(MIGRATION_PATH.read_text(encoding="utf-8"))
    up_sql = _strip_comments(raw_up)
    down_sql = _strip_comments(raw_down)

    # dashboards additions
    assert "ALTER TABLE dashboards" in up_sql
    assert "schema_version INTEGER NOT NULL DEFAULT 1" in up_sql
    assert "CHECK (schema_version IN (1, 2))" in up_sql
    assert "template_version TEXT" in up_sql
    assert "znv_id TEXT" in up_sql
    assert "template_id" not in up_sql, "Must reuse existing dashboards.template_key"

    # partial index on (tenant_id, znv_id)
    assert "idx_dashboards_tenant_znv_id" in up_sql
    assert "(tenant_id, znv_id)" in up_sql
    assert "WHERE znv_id IS NOT NULL" in up_sql

    # dashboard_versions addition
    assert "ALTER TABLE dashboard_versions" in up_sql

    # preserves RLS, grants, and kiosk tokens (never drops them in Up or Down)
    combined = up_sql + "\n" + down_sql
    assert "DROP POLICY" not in combined
    assert "DISABLE ROW LEVEL SECURITY" not in combined
    assert "REVOKE" not in combined
    assert "DROP TABLE" not in combined
    assert "dashboard_kiosk_tokens" not in up_sql
    assert "resolve_kiosk_token" not in combined


def test_migration_00029_down_drops_only_added_objects() -> None:
    _, down_sql = _split_up_down(MIGRATION_PATH.read_text(encoding="utf-8"))
    assert "DROP INDEX IF EXISTS idx_dashboards_tenant_znv_id" in down_sql
    assert "DROP COLUMN IF EXISTS znv_id" in down_sql
    assert "DROP COLUMN IF EXISTS template_version" in down_sql
    assert "DROP COLUMN IF EXISTS schema_version" in down_sql
