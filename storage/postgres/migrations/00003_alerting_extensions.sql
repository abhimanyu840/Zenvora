-- +goose Up
ALTER TABLE alert_rules
    ALTER COLUMN condition_expr SET DEFAULT '',
    ADD COLUMN IF NOT EXISTS operator TEXT NOT NULL DEFAULT '>',
    ADD COLUMN IF NOT EXISTS threshold DOUBLE PRECISION NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS window_seconds INTEGER NOT NULL DEFAULT 300,
    ADD COLUMN IF NOT EXISTS aggregation TEXT NOT NULL DEFAULT 'avg';

ALTER TABLE incidents
    ADD COLUMN IF NOT EXISTS rule_id UUID REFERENCES alert_rules(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS host_id TEXT,
    ADD COLUMN IF NOT EXISTS dedup_key TEXT,
    ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open_dedup
    ON incidents (tenant_id, dedup_key)
    WHERE status = 'open';

CREATE TABLE IF NOT EXISTS webhook_targets (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    url        TEXT NOT NULL,
    secret_ref TEXT NOT NULL DEFAULT '',
    enabled    BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_targets TO zenvora_app;

ALTER TABLE webhook_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_targets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_targets
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION list_active_tenant_ids()
RETURNS TABLE (tenant_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT id AS tenant_id
    FROM tenants
    WHERE status = 'active';
$$;
-- +goose StatementEnd

GRANT EXECUTE ON FUNCTION list_active_tenant_ids() TO zenvora_app;

-- +goose Down
DROP FUNCTION IF EXISTS list_active_tenant_ids();
DROP TABLE IF EXISTS webhook_targets;
DROP INDEX IF EXISTS idx_incidents_open_dedup;
ALTER TABLE incidents
    DROP COLUMN IF EXISTS updated_at,
    DROP COLUMN IF EXISTS acknowledged_at,
    DROP COLUMN IF EXISTS dedup_key,
    DROP COLUMN IF EXISTS host_id,
    DROP COLUMN IF EXISTS rule_id;
ALTER TABLE alert_rules
    DROP COLUMN IF EXISTS aggregation,
    DROP COLUMN IF EXISTS window_seconds,
    DROP COLUMN IF EXISTS threshold,
    DROP COLUMN IF EXISTS operator;
