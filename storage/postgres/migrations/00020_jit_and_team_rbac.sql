-- +goose Up
-- JIT User Enrollment (LDAP / SSO) & Team-Based Access Control

-- 1. Teams: explicit permission grants
ALTER TABLE teams
    ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. Users: external identity provider metadata
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local'
        CHECK (auth_provider IN ('local', 'oidc', 'saml', 'ldap')),
    ADD COLUMN IF NOT EXISTS external_subject TEXT;

CREATE INDEX IF NOT EXISTS idx_users_external_identity
    ON users (tenant_id, auth_provider, external_subject)
    WHERE external_subject IS NOT NULL;

-- 3. LDAP / LDAPS configuration per tenant
CREATE TABLE IF NOT EXISTS ldap_configs (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name              TEXT NOT NULL DEFAULT 'default',
    server_url        TEXT NOT NULL,
    bind_dn           TEXT NOT NULL DEFAULT '',
    bind_password_ref TEXT NOT NULL DEFAULT '',
    user_base_dn      TEXT NOT NULL,
    user_filter       TEXT NOT NULL DEFAULT '(uid={username})',
    group_base_dn     TEXT NOT NULL DEFAULT '',
    group_filter      TEXT NOT NULL DEFAULT '(member={user_dn})',
    tls_ca_pem        TEXT,
    enabled           BOOLEAN NOT NULL DEFAULT true,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

-- 4. IdP group-to-role & team mappings (OIDC / SAML / LDAP)
CREATE TABLE IF NOT EXISTS idp_group_mappings (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    provider_type  TEXT NOT NULL CHECK (provider_type IN ('oidc', 'saml', 'ldap')),
    external_group TEXT NOT NULL,
    target_role    TEXT NOT NULL DEFAULT 'viewer'
        CHECK (target_role IN ('viewer', 'operator', 'auditor', 'admin')),
    target_teams   TEXT[] NOT NULL DEFAULT '{}',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, provider_type, external_group)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON ldap_configs, idp_group_mappings TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE ldap_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ldap_configs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON ldap_configs;
CREATE POLICY tenant_isolation ON ldap_configs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE idp_group_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE idp_group_mappings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON idp_group_mappings;
CREATE POLICY tenant_isolation ON idp_group_mappings
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON idp_group_mappings;
DROP TABLE IF EXISTS idp_group_mappings;
DROP POLICY IF EXISTS tenant_isolation ON ldap_configs;
DROP TABLE IF EXISTS ldap_configs;
DROP INDEX IF EXISTS idx_users_external_identity;
ALTER TABLE users
    DROP COLUMN IF EXISTS external_subject,
    DROP COLUMN IF EXISTS auth_provider;
ALTER TABLE teams
    DROP COLUMN IF EXISTS permissions;
