-- +goose Up
-- Phase 32 (U11): Integration sync health, sync logs, and tenant retention policies.

ALTER TABLE connector_configs
    ADD COLUMN IF NOT EXISTS poll_interval_sec INTEGER NOT NULL DEFAULT 300
        CHECK (poll_interval_sec >= 30 AND poll_interval_sec <= 86400),
    ADD COLUMN IF NOT EXISTS items_synced INTEGER NOT NULL DEFAULT 0
        CHECK (items_synced >= 0),
    ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS connector_sync_logs (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    connector_id UUID NOT NULL REFERENCES connector_configs(id) ON DELETE CASCADE,
    status       TEXT NOT NULL,
    items_synced INTEGER NOT NULL DEFAULT 0 CHECK (items_synced >= 0),
    error_cause  TEXT NOT NULL DEFAULT '',
    detail       TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_connector_sync_logs_tenant_connector
    ON connector_sync_logs (tenant_id, connector_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_retention_policies (
    tenant_id           UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    metrics_raw_days    INTEGER NOT NULL DEFAULT 30 CHECK (metrics_raw_days >= 1 AND metrics_raw_days <= 3650),
    metrics_rollup_days INTEGER NOT NULL DEFAULT 365 CHECK (metrics_rollup_days >= 1 AND metrics_rollup_days <= 3650),
    logs_days           INTEGER NOT NULL DEFAULT 30 CHECK (logs_days >= 1 AND logs_days <= 3650),
    traces_days         INTEGER NOT NULL DEFAULT 14 CHECK (traces_days >= 1 AND traces_days <= 3650),
    audit_days          INTEGER NOT NULL DEFAULT 365 CHECK (audit_days >= 1 AND audit_days <= 3650),
    updated_by          UUID,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- [HUMAN REVIEW] Least-privilege DML grants for application role (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    connector_sync_logs,
    tenant_retention_policies
TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE connector_sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE connector_sync_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connector_sync_logs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation via FORCE ROW LEVEL SECURITY (AGENTS.md security gate)
ALTER TABLE tenant_retention_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_retention_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_retention_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON tenant_retention_policies;
DROP TABLE IF EXISTS tenant_retention_policies;
DROP POLICY IF EXISTS tenant_isolation ON connector_sync_logs;
DROP TABLE IF EXISTS connector_sync_logs;
ALTER TABLE connector_configs
    DROP COLUMN IF EXISTS last_error,
    DROP COLUMN IF EXISTS items_synced,
    DROP COLUMN IF EXISTS poll_interval_sec;
