-- +goose Up
-- Phase 61 (Dashboards v2 Phase B): Reversible schema extension for .znv v1
-- portability and v2 widget schema versioning.
-- [HUMAN REVIEW] HR-D1: Verify reversibility, RLS preservation, and zero data
-- loss on existing dashboards, dashboard_versions, and dashboard_kiosk_tokens.
-- Reuses existing dashboards.template_key (00015_u13_dashboards_reports.sql:12).
-- Existing FORCE ROW LEVEL SECURITY policies and zenvora_app DML grants remain
-- unchanged on both tables.

ALTER TABLE dashboards
    ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 1
        CHECK (schema_version IN (1, 2)),
    ADD COLUMN IF NOT EXISTS template_version TEXT,
    ADD COLUMN IF NOT EXISTS znv_id TEXT;

CREATE INDEX IF NOT EXISTS idx_dashboards_tenant_znv_id
    ON dashboards (tenant_id, znv_id)
    WHERE znv_id IS NOT NULL;

ALTER TABLE dashboard_versions
    ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 1
        CHECK (schema_version IN (1, 2));

-- +goose Down
-- Drops only the columns and partial index introduced in 00029.
-- Existing dashboards, dashboard_versions, dashboard_kiosk_tokens, RLS policies,
-- and zenvora_app grants are preserved.

ALTER TABLE dashboard_versions
    DROP COLUMN IF EXISTS schema_version;

DROP INDEX IF EXISTS idx_dashboards_tenant_znv_id;

ALTER TABLE dashboards
    DROP COLUMN IF EXISTS znv_id,
    DROP COLUMN IF EXISTS template_version,
    DROP COLUMN IF EXISTS schema_version;
