-- +goose Up
CREATE TABLE IF NOT EXISTS maintenance_windows (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    target_type  TEXT NOT NULL CHECK (target_type IN ('host', 'group', 'tag')),
    target_value TEXT NOT NULL,
    reason       TEXT NOT NULL,
    starts_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    ends_at      TIMESTAMPTZ NOT NULL,
    created_by   UUID,
    cancelled_at TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_maintenance_windows_tenant_ends
    ON maintenance_windows (tenant_id, ends_at DESC);

CREATE TABLE IF NOT EXISTS host_metadata (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    host_id         TEXT NOT NULL,
    hostname        TEXT,
    host_type       TEXT NOT NULL DEFAULT 'server' CHECK (
        host_type IN ('server', 'network_device', 'database', 'container_host')
    ),
    os              TEXT,
    ip_address      TEXT,
    tags            JSONB NOT NULL DEFAULT '{}'::jsonb,
    group_name      TEXT,
    owner           TEXT,
    decommissioned_at TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, host_id)
);

CREATE INDEX IF NOT EXISTS idx_host_metadata_tenant_host
    ON host_metadata (tenant_id, host_id);

ALTER TABLE agent_enrollment_tokens
    ADD COLUMN IF NOT EXISTS desired_agent_version TEXT,
    ADD COLUMN IF NOT EXISTS update_status TEXT NOT NULL DEFAULT 'up_to_date',
    ADD COLUMN IF NOT EXISTS update_requested_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS update_requested_by UUID;

GRANT SELECT, INSERT, UPDATE, DELETE ON maintenance_windows, host_metadata TO zenvora_app;

ALTER TABLE maintenance_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_windows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON maintenance_windows
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE host_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE host_metadata FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON host_metadata
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON host_metadata;
DROP TABLE IF EXISTS host_metadata;
DROP POLICY IF EXISTS tenant_isolation ON maintenance_windows;
DROP TABLE IF EXISTS maintenance_windows;
ALTER TABLE agent_enrollment_tokens
    DROP COLUMN IF EXISTS update_requested_by,
    DROP COLUMN IF EXISTS update_requested_at,
    DROP COLUMN IF EXISTS update_status,
    DROP COLUMN IF EXISTS desired_agent_version;
