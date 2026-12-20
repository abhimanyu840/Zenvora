-- +goose Up
CREATE TABLE IF NOT EXISTS data_source_connections (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('clickhouse', 'postgres', 'valkey', 'seaweedfs')),
    name            TEXT NOT NULL,
    endpoint_url    TEXT NOT NULL,
    secret_ref      TEXT NOT NULL DEFAULT '',
    tls_mode        TEXT NOT NULL DEFAULT 'require' CHECK (tls_mode IN ('disable', 'require', 'verify-full')),
    allow_private BOOLEAN NOT NULL DEFAULT false,
    last_status     TEXT NOT NULL DEFAULT 'unconfigured',
    last_latency_ms DOUBLE PRECISION,
    last_checked_at TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

CREATE INDEX IF NOT EXISTS idx_data_source_connections_tenant_kind
    ON data_source_connections (tenant_id, kind, name);

CREATE TABLE IF NOT EXISTS connector_configs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (
        kind IN ('servicenow', 'dynatrace', 'manageengine', 'snmp', 'winrm', 'ssh', 'k8s', 'cloud', 'otlp')
    ),
    name          TEXT NOT NULL,
    base_url      TEXT NOT NULL,
    secret_ref    TEXT NOT NULL DEFAULT '',
    allow_private BOOLEAN NOT NULL DEFAULT false,
    enabled       BOOLEAN NOT NULL DEFAULT true,
    last_sync_at  TIMESTAMPTZ,
    last_status   TEXT NOT NULL DEFAULT 'unconfigured',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, kind, name)
);

CREATE INDEX IF NOT EXISTS idx_connector_configs_tenant_kind
    ON connector_configs (tenant_id, kind, enabled);

CREATE TABLE IF NOT EXISTS agent_enrollment_tokens (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE,
    os_target     TEXT NOT NULL CHECK (os_target IN ('linux_amd64', 'linux_arm64', 'windows_amd64')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at    TIMESTAMPTZ NOT NULL,
    used_at       TIMESTAMPTZ,
    revoked_at    TIMESTAMPTZ,
    bound_host_id TEXT,
    created_by    UUID,
    CONSTRAINT chk_agent_enrollment_ttl CHECK (
        expires_at >= created_at + interval '5 minutes'
        AND expires_at <= created_at + interval '24 hours'
    )
);

CREATE INDEX IF NOT EXISTS idx_agent_enrollment_tokens_tenant_active
    ON agent_enrollment_tokens (tenant_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS ai_engine_configs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    provider            TEXT NOT NULL DEFAULT 'template' CHECK (provider IN ('vllm', 'ollama', 'template')),
    endpoint_url        TEXT NOT NULL DEFAULT '',
    model_name          TEXT NOT NULL DEFAULT '',
    secret_ref          TEXT NOT NULL DEFAULT '',
    pii_masking_enabled BOOLEAN NOT NULL DEFAULT true,
    rag_enabled         BOOLEAN NOT NULL DEFAULT true,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id)
);

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION consume_enrollment_token(p_token_hash TEXT, p_host_id TEXT)
RETURNS TABLE (
    token_id   UUID,
    tenant_id  UUID,
    os_target  TEXT,
    expires_at TIMESTAMPTZ,
    used_at    TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    UPDATE agent_enrollment_tokens
    SET used_at = now(),
        bound_host_id = p_host_id
    WHERE agent_enrollment_tokens.token_hash = p_token_hash
      AND agent_enrollment_tokens.used_at IS NULL
      AND agent_enrollment_tokens.revoked_at IS NULL
      AND agent_enrollment_tokens.expires_at > now()
    RETURNING
        agent_enrollment_tokens.id,
        agent_enrollment_tokens.tenant_id,
        agent_enrollment_tokens.os_target,
        agent_enrollment_tokens.expires_at,
        agent_enrollment_tokens.used_at;
END;
$$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION consume_enrollment_token(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_enrollment_token(TEXT, TEXT) TO zenvora_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON
    data_source_connections,
    connector_configs,
    agent_enrollment_tokens,
    ai_engine_configs
TO zenvora_app;

ALTER TABLE data_source_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_source_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON data_source_connections
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE connector_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE connector_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connector_configs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE agent_enrollment_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_enrollment_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_enrollment_tokens
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_engine_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_engine_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_engine_configs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP FUNCTION IF EXISTS consume_enrollment_token(TEXT, TEXT);
DROP TABLE IF EXISTS ai_engine_configs;
DROP TABLE IF EXISTS agent_enrollment_tokens;
DROP TABLE IF EXISTS connector_configs;
DROP TABLE IF EXISTS data_source_connections;
