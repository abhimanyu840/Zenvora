-- +goose Up
ALTER TABLE agent_enrollment_tokens
    ADD COLUMN IF NOT EXISTS rollout_ring TEXT NOT NULL DEFAULT 'stable'
        CHECK (rollout_ring IN ('canary', 'stable', 'pinned'));

CREATE TABLE IF NOT EXISTS agent_rollout_policies (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE UNIQUE,
    canary_version       TEXT,
    stable_version       TEXT,
    auto_promote_enabled BOOLEAN NOT NULL DEFAULT false,
    health_window_secs   INTEGER NOT NULL DEFAULT 300 CHECK (health_window_secs BETWEEN 30 AND 86400),
    updated_by           UUID,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_rollout_policies TO zenvora_app;

ALTER TABLE agent_rollout_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_rollout_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_rollout_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON agent_rollout_policies;
DROP TABLE IF EXISTS agent_rollout_policies;
ALTER TABLE agent_enrollment_tokens
    DROP COLUMN IF EXISTS rollout_ring;
