-- +goose Up
-- Phase 33 (U12: Admin): Governance schema for tenants quotas, user roles/teams,
-- scoped API tokens, tenant settings (white-label/PII/SSO/backup), and offline licenses.

-- 1. Tenants: quotas and updated_at
ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS quotas JSONB NOT NULL DEFAULT '{"max_hosts": 1000, "max_users": 100, "max_tokens": 50}'::jsonb,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 2. Users: role, teams, last_active_at, token_version
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'viewer'
        CHECK (role IN ('viewer', 'operator', 'auditor', 'admin')),
    ADD COLUMN IF NOT EXISTS teams TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- 3. Teams
CREATE TABLE IF NOT EXISTS teams (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

CREATE INDEX IF NOT EXISTS idx_teams_tenant
    ON teams (tenant_id, name);

-- 4. API tokens: scopes, token_kind, owner_user_id
ALTER TABLE api_tokens
    ADD COLUMN IF NOT EXISTS scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS token_kind TEXT NOT NULL DEFAULT 'service'
        CHECK (token_kind IN ('user', 'service')),
    ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

-- 5. Tenant settings (white-label, localization, notification defaults, require_sso, PII rules, backup status)
CREATE TABLE IF NOT EXISTS tenant_settings (
    tenant_id             UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    workspace_name        TEXT NOT NULL DEFAULT 'Zenvora',
    logo_data_uri         TEXT NOT NULL DEFAULT '',
    primary_color         TEXT NOT NULL DEFAULT '#14B8A6',
    accent_color          TEXT NOT NULL DEFAULT '#0F766E',
    timezone              TEXT NOT NULL DEFAULT 'UTC',
    language              TEXT NOT NULL DEFAULT 'en',
    default_landing_page  TEXT NOT NULL DEFAULT '/home',
    notification_defaults JSONB NOT NULL DEFAULT '{}'::jsonb,
    require_sso           BOOLEAN NOT NULL DEFAULT false,
    pii_masking_rules     JSONB NOT NULL DEFAULT '{"mask_emails": true, "mask_ips": true, "mask_tokens": true, "mask_keys": true}'::jsonb,
    backup_status         JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by            UUID,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Offline licenses (LIC-01)
CREATE TABLE IF NOT EXISTS licenses (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    license_key_id  TEXT NOT NULL,
    customer_name   TEXT NOT NULL DEFAULT '',
    tier            TEXT NOT NULL DEFAULT 'enterprise',
    max_hosts       INTEGER NOT NULL DEFAULT 1000,
    features        JSONB NOT NULL DEFAULT '[]'::jsonb,
    issued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ NOT NULL,
    signature_valid BOOLEAN NOT NULL DEFAULT false,
    uploaded_by     UUID,
    uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_licenses_tenant_uploaded
    ON licenses (tenant_id, uploaded_at DESC);

-- [HUMAN REVIEW] Least-privilege DML grants for application role (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    teams,
    tenant_settings,
    licenses
TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON teams;
CREATE POLICY tenant_isolation ON teams
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_settings;
CREATE POLICY tenant_isolation ON tenant_settings
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE licenses FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON licenses;
CREATE POLICY tenant_isolation ON licenses
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON licenses;
DROP TABLE IF EXISTS licenses;
DROP POLICY IF EXISTS tenant_isolation ON tenant_settings;
DROP TABLE IF EXISTS tenant_settings;
ALTER TABLE api_tokens
    DROP COLUMN IF EXISTS owner_user_id,
    DROP COLUMN IF EXISTS token_kind,
    DROP COLUMN IF EXISTS scopes;
DROP POLICY IF EXISTS tenant_isolation ON teams;
DROP TABLE IF EXISTS teams;
ALTER TABLE users
    DROP COLUMN IF EXISTS token_version,
    DROP COLUMN IF EXISTS last_active_at,
    DROP COLUMN IF EXISTS teams,
    DROP COLUMN IF EXISTS role;
ALTER TABLE tenants
    DROP COLUMN IF EXISTS quotas;
