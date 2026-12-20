-- +goose Up
-- Phase 51: High-Frequency Network Telemetry (NetFlow v5/v9, IPFIX, sFlow v5)
-- Flow collector configs, tier retention policies, and SeaweedFS cold archive manifests.
-- Strictly additive migration: zero alterations to 00001..00022.
-- [HUMAN REVIEW] Multi-tenant row-level security policies and zenvora_app grants below require human review per AGENTS.md.

-- 1. Flow collector configs (exporter allowlists, aggregation window, ephemeral port policy)
CREATE TABLE IF NOT EXISTS flow_collector_configs (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               UUID NOT NULL,
    exporter_allowlist      TEXT[] NOT NULL DEFAULT '{}',
    aggregation_window_sec  INTEGER NOT NULL DEFAULT 60 CHECK (aggregation_window_sec > 0),
    ephemeral_port_policy   TEXT NOT NULL DEFAULT 'collapse' CHECK (ephemeral_port_policy IN ('collapse', 'preserve', 'drop')),
    max_flows_per_sec       INTEGER NOT NULL DEFAULT 100000 CHECK (max_flows_per_sec > 0),
    enabled                 BOOLEAN NOT NULL DEFAULT false,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id)
);

-- 2. Flow tier retention policies (hot ClickHouse / warm ClickHouse / cold SeaweedFS TTLs)
CREATE TABLE IF NOT EXISTS flow_tier_policies (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    hot_ttl_days    INTEGER NOT NULL DEFAULT 7 CHECK (hot_ttl_days >= 1),
    warm_ttl_days   INTEGER NOT NULL DEFAULT 30 CHECK (warm_ttl_days >= 1),
    cold_ttl_days   INTEGER NOT NULL DEFAULT 365 CHECK (cold_ttl_days >= 1),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id)
);

-- 3. Flow tier archives (SeaweedFS cold archive manifests)
CREATE TABLE IF NOT EXISTS flow_tier_archives (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    archive_key     TEXT NOT NULL,
    window_start    TIMESTAMPTZ NOT NULL,
    window_end      TIMESTAMPTZ NOT NULL,
    row_count       BIGINT NOT NULL DEFAULT 0,
    bytes_size      BIGINT NOT NULL DEFAULT 0,
    checksum_sha256 TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, archive_key)
);

CREATE INDEX IF NOT EXISTS idx_flow_tier_archives_tenant_window
    ON flow_tier_archives (tenant_id, window_start, window_end);

-- 4. Grants and row-level security
-- [HUMAN REVIEW] Application role grants and tenant isolation policies (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON flow_collector_configs TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON flow_tier_policies TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON flow_tier_archives TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE flow_collector_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_collector_configs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flow_collector_configs_tenant_isolation ON flow_collector_configs;
CREATE POLICY flow_collector_configs_tenant_isolation ON flow_collector_configs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE flow_tier_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_tier_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flow_tier_policies_tenant_isolation ON flow_tier_policies;
CREATE POLICY flow_tier_policies_tenant_isolation ON flow_tier_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE flow_tier_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_tier_archives FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flow_tier_archives_tenant_isolation ON flow_tier_archives;
CREATE POLICY flow_tier_archives_tenant_isolation ON flow_tier_archives
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS flow_tier_archives_tenant_isolation ON flow_tier_archives;
DROP TABLE IF EXISTS flow_tier_archives;
DROP POLICY IF EXISTS flow_tier_policies_tenant_isolation ON flow_tier_policies;
DROP TABLE IF EXISTS flow_tier_policies;
DROP POLICY IF EXISTS flow_collector_configs_tenant_isolation ON flow_collector_configs;
DROP TABLE IF EXISTS flow_collector_configs;
