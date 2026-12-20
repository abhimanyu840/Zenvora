-- +goose Up
-- Phase 53: Capability-Aware Connector Framework, Attribute-Level Authority & Optional CMDB Sync
-- Strictly additive migration: zero edits to 00001..00024.
-- [HUMAN REVIEW] Multi-tenant row-level security policies and zenvora_app grants
-- require human review per AGENTS.md.

-- 1. Tenant-scoped connector manifests (contracts/v1/connector-manifest.v1.schema.json)
CREATE TABLE IF NOT EXISTS connector_manifests (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    connector_id  TEXT NOT NULL,
    source_type   TEXT NOT NULL,
    runtime       TEXT NOT NULL,
    version       TEXT NOT NULL,
    manifest_json JSONB NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, connector_id)
);

CREATE INDEX IF NOT EXISTS idx_connector_manifests_tenant_source
    ON connector_manifests (tenant_id, source_type);

-- 2. Attribute-level authority policies
CREATE TABLE IF NOT EXISTS attribute_authority_policies (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    entity_type       TEXT NOT NULL,
    attribute_name    TEXT NOT NULL,
    authorities       JSONB NOT NULL DEFAULT '[]'::jsonb,
    max_age_seconds   INTEGER CHECK (max_age_seconds IS NULL OR max_age_seconds >= 0),
    stale_fallback    TEXT NOT NULL DEFAULT 'allow_lower_rank_if_fresh'
        CHECK (stale_fallback IN ('allow_lower_rank_if_fresh', 'keep_last_known', 'mark_unknown')),
    enabled           BOOLEAN NOT NULL DEFAULT true,
    updated_by        TEXT,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, entity_type, attribute_name)
);

-- 3. Audited manual attribute overrides (highest precedence unless expired or revoked)
CREATE TABLE IF NOT EXISTS attribute_manual_overrides (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    entity_id      UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    attribute_name TEXT NOT NULL,
    override_value JSONB NOT NULL,
    actor          TEXT NOT NULL,
    reason         TEXT NOT NULL,
    audit_log_id   UUID,
    expires_at     TIMESTAMPTZ,
    revoked_at     TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attribute_manual_overrides_tenant_entity
    ON attribute_manual_overrides (tenant_id, entity_id, attribute_name);

-- 4. Detected attribute conflicts across competing source instances
CREATE TABLE IF NOT EXISTS attribute_conflicts (
    id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    entity_id                  UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    attribute_name             TEXT NOT NULL,
    winning_value              JSONB,
    winning_source_instance_id UUID,
    resolution_reason          TEXT NOT NULL,
    competing_assertions       JSONB NOT NULL DEFAULT '[]'::jsonb,
    status                     TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'overridden', 'resolved')),
    detected_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, entity_id, attribute_name)
);

-- 5. Pluggable inventory adapters (strictly read-only DB + no arbitrary SQL enforced at DB level)
CREATE TABLE IF NOT EXISTS inventory_adapters (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id      UUID REFERENCES source_instances(id) ON DELETE SET NULL,
    adapter_id              TEXT NOT NULL,
    adapter_kind            TEXT NOT NULL
        CHECK (adapter_kind IN ('native_zenvora', 'cmdb_servicenow', 'cmdb_generic_api', 'readonly_db_allowlisted', 'csv_file_drop')),
    mode                    TEXT NOT NULL DEFAULT 'standalone_no_cmdb'
        CHECK (mode IN ('standalone_no_cmdb', 'cmdb_enrichment', 'authoritative_sync')),
    read_only               BOOLEAN NOT NULL DEFAULT true CHECK (read_only = true),
    arbitrary_sql_forbidden BOOLEAN NOT NULL DEFAULT true CHECK (arbitrary_sql_forbidden = true),
    secret_ref              TEXT, -- Vault KVv2 relative path only; raw secrets are forbidden
    config_json             JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled                 BOOLEAN NOT NULL DEFAULT true,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, adapter_id)
);

-- 6. Dry-run-first reconciliation plans for optional CMDB sync
CREATE TABLE IF NOT EXISTS reconciliation_plans (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    adapter_id         TEXT NOT NULL,
    source_instance_id UUID,
    direction          TEXT NOT NULL
        CHECK (direction IN ('inbound_enrich', 'outbound_cmdb_sync', 'bidirectional_diff')),
    status             TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'approved', 'applied', 'rejected', 'blocked_mass_delete', 'failed')),
    dry_run            BOOLEAN NOT NULL DEFAULT true,
    summary_stats      JSONB NOT NULL DEFAULT '{}'::jsonb,
    diff_items         JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by         TEXT NOT NULL,
    approved_by        TEXT,
    approved_at        TIMESTAMPTZ,
    applied_at         TIMESTAMPTZ,
    audit_log_id       UUID,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_plans_tenant_status
    ON reconciliation_plans (tenant_id, status, created_at DESC);

-- 7. Grants and row-level security on all six new tables
-- [HUMAN REVIEW] Application role grants and tenant isolation policies (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON connector_manifests TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON attribute_authority_policies TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON attribute_manual_overrides TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON attribute_conflicts TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory_adapters TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON reconciliation_plans TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE connector_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE connector_manifests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS connector_manifests_tenant_isolation ON connector_manifests;
CREATE POLICY connector_manifests_tenant_isolation ON connector_manifests
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE attribute_authority_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE attribute_authority_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attribute_authority_policies_tenant_isolation ON attribute_authority_policies;
CREATE POLICY attribute_authority_policies_tenant_isolation ON attribute_authority_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE attribute_manual_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE attribute_manual_overrides FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attribute_manual_overrides_tenant_isolation ON attribute_manual_overrides;
CREATE POLICY attribute_manual_overrides_tenant_isolation ON attribute_manual_overrides
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE attribute_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE attribute_conflicts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attribute_conflicts_tenant_isolation ON attribute_conflicts;
CREATE POLICY attribute_conflicts_tenant_isolation ON attribute_conflicts
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE inventory_adapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_adapters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_adapters_tenant_isolation ON inventory_adapters;
CREATE POLICY inventory_adapters_tenant_isolation ON inventory_adapters
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE reconciliation_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reconciliation_plans_tenant_isolation ON reconciliation_plans;
CREATE POLICY reconciliation_plans_tenant_isolation ON reconciliation_plans
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP INDEX IF EXISTS idx_reconciliation_plans_tenant_status;
DROP POLICY IF EXISTS reconciliation_plans_tenant_isolation ON reconciliation_plans;
DROP TABLE IF EXISTS reconciliation_plans;

DROP POLICY IF EXISTS inventory_adapters_tenant_isolation ON inventory_adapters;
DROP TABLE IF EXISTS inventory_adapters;

DROP POLICY IF EXISTS attribute_conflicts_tenant_isolation ON attribute_conflicts;
DROP TABLE IF EXISTS attribute_conflicts;

DROP INDEX IF EXISTS idx_attribute_manual_overrides_tenant_entity;
DROP POLICY IF EXISTS attribute_manual_overrides_tenant_isolation ON attribute_manual_overrides;
DROP TABLE IF EXISTS attribute_manual_overrides;

DROP POLICY IF EXISTS attribute_authority_policies_tenant_isolation ON attribute_authority_policies;
DROP TABLE IF EXISTS attribute_authority_policies;

DROP INDEX IF EXISTS idx_connector_manifests_tenant_source;
DROP POLICY IF EXISTS connector_manifests_tenant_isolation ON connector_manifests;
DROP TABLE IF EXISTS connector_manifests;
