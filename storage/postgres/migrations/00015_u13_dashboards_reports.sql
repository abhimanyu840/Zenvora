-- +goose Up
-- Phase 34 (U13: Dashboards and Reports): Multi-tenant schema for custom dashboards,
-- immutable dashboard versions, scoped NOC kiosk tokens, unified saved views,
-- scheduled reports, and offline report run artifacts.

-- 1. Custom dashboards (U13-01, U13-02, U13-03)
CREATE TABLE IF NOT EXISTS dashboards (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    template_key    TEXT,
    visibility      TEXT NOT NULL DEFAULT 'workspace'
        CHECK (visibility IN ('private', 'team', 'workspace')),
    team_id         UUID REFERENCES teams(id) ON DELETE SET NULL,
    owner_id        UUID,
    owner_label     TEXT NOT NULL DEFAULT '',
    time_range      TEXT NOT NULL DEFAULT '1h'
        CHECK (time_range IN ('15m', '1h', '6h', '24h', '7d')),
    variables       JSONB NOT NULL DEFAULT '{"host": "", "group": ""}'::jsonb,
    widgets         JSONB NOT NULL DEFAULT '[]'::jsonb,
    current_version INTEGER NOT NULL DEFAULT 1,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dashboards_tenant_updated
    ON dashboards (tenant_id, updated_at DESC);

-- 2. Immutable dashboard version snapshots (U13-03)
CREATE TABLE IF NOT EXISTS dashboard_versions (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    dashboard_id     UUID NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
    version_number   INTEGER NOT NULL,
    name             TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    time_range       TEXT NOT NULL DEFAULT '1h',
    variables        JSONB NOT NULL DEFAULT '{}'::jsonb,
    widgets          JSONB NOT NULL DEFAULT '[]'::jsonb,
    change_summary   TEXT NOT NULL DEFAULT '',
    created_by       UUID,
    created_by_label TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (dashboard_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_dashboard_versions_lookup
    ON dashboard_versions (tenant_id, dashboard_id, version_number DESC);

-- 3. Scoped, copy-once, revocable NOC kiosk tokens (U13-07)
-- [HUMAN REVIEW] Token hashes only (SHA-256); raw secrets are never persisted.
CREATE TABLE IF NOT EXISTS dashboard_kiosk_tokens (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    dashboard_id UUID NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    revoked_at   TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    created_by   UUID,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kiosk_tokens_dashboard
    ON dashboard_kiosk_tokens (tenant_id, dashboard_id, created_at DESC);

-- 4. Unified saved views across Servers, Logs, Problems, and Metrics (U13-04)
CREATE TABLE IF NOT EXISTS saved_views (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    owner_id    UUID,
    scope       TEXT NOT NULL
        CHECK (scope IN ('servers', 'logs', 'problems', 'metrics')),
    name        TEXT NOT NULL,
    filters     JSONB NOT NULL DEFAULT '{}'::jsonb,
    pinned_nav  BOOLEAN NOT NULL DEFAULT false,
    pinned_home BOOLEAN NOT NULL DEFAULT false,
    visibility  TEXT NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'workspace')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saved_views_tenant_scope
    ON saved_views (tenant_id, scope, updated_at DESC);

-- 5. Scheduled offline PDF/CSV reports (U13-05)
CREATE TABLE IF NOT EXISTS scheduled_reports (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    report_type   TEXT NOT NULL
        CHECK (report_type IN ('weekly_health', 'sla_slo', 'top_problems', 'capacity')),
    format        TEXT NOT NULL DEFAULT 'pdf'
        CHECK (format IN ('pdf', 'csv')),
    cadence       TEXT NOT NULL DEFAULT 'weekly'
        CHECK (cadence IN ('daily', 'weekly', 'monthly')),
    schedule_cron TEXT NOT NULL DEFAULT '0 8 * * 1',
    recipients    JSONB NOT NULL DEFAULT '[]'::jsonb,
    filters       JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled       BOOLEAN NOT NULL DEFAULT true,
    last_run_at   TIMESTAMPTZ,
    next_run_at   TIMESTAMPTZ,
    created_by    UUID,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_reports_tenant
    ON scheduled_reports (tenant_id, updated_at DESC);

-- 6. Offline report run history & binary artifacts (U13-05)
CREATE TABLE IF NOT EXISTS report_runs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    report_id      UUID NOT NULL REFERENCES scheduled_reports(id) ON DELETE CASCADE,
    report_type    TEXT NOT NULL,
    format         TEXT NOT NULL CHECK (format IN ('pdf', 'csv')),
    status         TEXT NOT NULL DEFAULT 'completed'
        CHECK (status IN ('completed', 'failed')),
    row_count      INTEGER NOT NULL DEFAULT 0,
    byte_size      INTEGER NOT NULL DEFAULT 0,
    summary        JSONB NOT NULL DEFAULT '{}'::jsonb,
    artifact_bytes BYTEA NOT NULL,
    error_message  TEXT,
    triggered_by   UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_report_runs_tenant_report
    ON report_runs (tenant_id, report_id, created_at DESC);

-- [HUMAN REVIEW] SECURITY DEFINER lookup for unauthenticated kiosk token verification.
-- Scoped strictly to non-revoked, non-expired single-dashboard tuples; mirrors resolve_api_token(TEXT).
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION resolve_kiosk_token(p_token_hash TEXT)
RETURNS TABLE (token_id UUID, tenant_id UUID, dashboard_id UUID, expires_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT id, tenant_id, dashboard_id, expires_at
    FROM dashboard_kiosk_tokens
    WHERE token_hash = p_token_hash
      AND revoked_at IS NULL
      AND expires_at > now()
    LIMIT 1;
$$;
-- +goose StatementEnd

-- [HUMAN REVIEW] Least-privilege DML grants for application role (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    dashboards,
    dashboard_versions,
    dashboard_kiosk_tokens,
    saved_views,
    scheduled_reports,
    report_runs
TO zenvora_app;

-- [HUMAN REVIEW] Execute grant for kiosk token resolution function (AGENTS.md security gate)
GRANT EXECUTE ON FUNCTION resolve_kiosk_token(TEXT) TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboards FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON dashboards;
CREATE POLICY tenant_isolation ON dashboards
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE dashboard_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON dashboard_versions;
CREATE POLICY tenant_isolation ON dashboard_versions
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE dashboard_kiosk_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_kiosk_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON dashboard_kiosk_tokens;
CREATE POLICY tenant_isolation ON dashboard_kiosk_tokens
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON saved_views;
CREATE POLICY tenant_isolation ON saved_views
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE scheduled_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduled_reports;
CREATE POLICY tenant_isolation ON scheduled_reports
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON report_runs;
CREATE POLICY tenant_isolation ON report_runs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP FUNCTION IF EXISTS resolve_kiosk_token(TEXT);

DROP POLICY IF EXISTS tenant_isolation ON report_runs;
DROP TABLE IF EXISTS report_runs;

DROP POLICY IF EXISTS tenant_isolation ON scheduled_reports;
DROP TABLE IF EXISTS scheduled_reports;

DROP POLICY IF EXISTS tenant_isolation ON saved_views;
DROP TABLE IF EXISTS saved_views;

DROP POLICY IF EXISTS tenant_isolation ON dashboard_kiosk_tokens;
DROP TABLE IF EXISTS dashboard_kiosk_tokens;

DROP POLICY IF EXISTS tenant_isolation ON dashboard_versions;
DROP TABLE IF EXISTS dashboard_versions;

DROP POLICY IF EXISTS tenant_isolation ON dashboards;
DROP TABLE IF EXISTS dashboards;
