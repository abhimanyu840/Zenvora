-- +goose Up
-- Phase 41 (U20: SaaS-Grade Completeness): Multi-tenant schema for in-app notifications,
-- user preferences, team-shared saved views, and uniform tags/owner_team columns.

-- 1. In-app user notifications (U20-01)
CREATE TABLE IF NOT EXISTS user_notifications (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL,
    category      TEXT NOT NULL DEFAULT 'system'
        CHECK (category IN ('problem', 'assignment', 'mention', 'system')),
    title         TEXT NOT NULL,
    body          TEXT NOT NULL DEFAULT '',
    resource_type TEXT NOT NULL DEFAULT '',
    resource_id   TEXT NOT NULL DEFAULT '',
    link_path     TEXT NOT NULL DEFAULT '',
    is_read       BOOLEAN NOT NULL DEFAULT false,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_tenant_user_read
    ON user_notifications (tenant_id, user_id, is_read, created_at DESC);

-- 2. Personal user preferences (U20-02)
CREATE TABLE IF NOT EXISTS user_preferences (
    tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id              UUID NOT NULL,
    default_landing_page TEXT NOT NULL DEFAULT '/home',
    theme                TEXT NOT NULL DEFAULT 'system'
        CHECK (theme IN ('light', 'dark', 'system')),
    density              TEXT NOT NULL DEFAULT 'comfortable'
        CHECK (density IN ('comfortable', 'compact')),
    timezone             TEXT NOT NULL DEFAULT 'UTC',
    language             TEXT NOT NULL DEFAULT 'en',
    notification_rules   JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id)
);

-- [HUMAN REVIEW] Least-privilege DML grants for application role (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    user_notifications,
    user_preferences
TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_notifications_tenant_isolation ON user_notifications;
CREATE POLICY user_notifications_tenant_isolation ON user_notifications
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_preferences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_preferences_tenant_isolation ON user_preferences;
CREATE POLICY user_preferences_tenant_isolation ON user_preferences
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- 3. Team-shared saved views (U20-05)
ALTER TABLE saved_views
    ADD COLUMN IF NOT EXISTS shared_team_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS permission_level TEXT NOT NULL DEFAULT 'view'
        CHECK (permission_level IN ('view', 'edit'));

ALTER TABLE saved_views DROP CONSTRAINT IF EXISTS saved_views_visibility_check;
ALTER TABLE saved_views
    ADD CONSTRAINT saved_views_visibility_check
    CHECK (visibility IN ('private', 'team', 'workspace'));

-- 4. Uniform tags and team ownership across resource tables (U20-04)
ALTER TABLE alert_rules
    ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS owner_team TEXT NOT NULL DEFAULT '';

ALTER TABLE incidents
    ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS owner_team TEXT NOT NULL DEFAULT '';

ALTER TABLE service_definitions
    ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS owner_team TEXT NOT NULL DEFAULT '';

ALTER TABLE dashboards
    ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS owner_team TEXT NOT NULL DEFAULT '';
