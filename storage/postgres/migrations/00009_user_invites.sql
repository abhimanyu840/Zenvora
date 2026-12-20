-- +goose Up
ALTER TABLE sso_providers
    ADD COLUMN IF NOT EXISTS email_domains TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_sso_providers_email_domains
    ON sso_providers USING GIN (email_domains)
    WHERE enabled = true;

CREATE TABLE IF NOT EXISTS user_invites (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email       TEXT NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('viewer', 'operator', 'auditor', 'admin')),
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_invites_tenant_created
    ON user_invites (tenant_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON user_invites TO zenvora_app;

ALTER TABLE user_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_invites FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_invites
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION discover_sso_by_domain(p_domain TEXT)
RETURNS TABLE (
    id        UUID,
    tenant_id UUID,
    protocol  TEXT,
    name      TEXT,
    issuer    TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT id, tenant_id, protocol, name, issuer
    FROM sso_providers
    WHERE enabled = true
      AND lower(p_domain) = ANY(email_domains)
    ORDER BY name ASC
    LIMIT 10;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION resolve_user_invite(p_token_hash TEXT)
RETURNS TABLE (
    id         UUID,
    tenant_id  UUID,
    email      TEXT,
    role       TEXT,
    expires_at TIMESTAMPTZ,
    used_at    TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT id, tenant_id, email, role, expires_at, used_at
    FROM user_invites
    WHERE token_hash = p_token_hash
    LIMIT 1;
$$;
-- +goose StatementEnd

GRANT EXECUTE ON FUNCTION discover_sso_by_domain(TEXT) TO zenvora_app;
GRANT EXECUTE ON FUNCTION resolve_user_invite(TEXT) TO zenvora_app;

-- +goose Down
DROP FUNCTION IF EXISTS resolve_user_invite(TEXT);
DROP FUNCTION IF EXISTS discover_sso_by_domain(TEXT);
DROP POLICY IF EXISTS tenant_isolation ON user_invites;
DROP TABLE IF EXISTS user_invites;
DROP INDEX IF EXISTS idx_sso_providers_email_domains;
ALTER TABLE sso_providers
    DROP COLUMN IF EXISTS email_domains;
