-- +goose Up
CREATE TABLE IF NOT EXISTS telemetry_mapping_profiles (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    vendor_family     TEXT NOT NULL CHECK (
        vendor_family IN ('redfish', 'hitachi_ops_center', 'netapp_ontap', 'switch_rest', 'custom_json')
    ),
    description       TEXT NOT NULL DEFAULT '',
    auth_config       JSONB NOT NULL DEFAULT '{}'::jsonb,
    pagination_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    mapping_rules     JSONB NOT NULL DEFAULT '[]'::jsonb,
    label_budget      JSONB NOT NULL DEFAULT '{"max_labels": 16, "max_value_bytes": 128}'::jsonb,
    version           INTEGER NOT NULL DEFAULT 1,
    is_builtin        BOOLEAN NOT NULL DEFAULT false,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

CREATE INDEX IF NOT EXISTS idx_telemetry_profiles_tenant_family
    ON telemetry_mapping_profiles (tenant_id, vendor_family, name);

CREATE TABLE IF NOT EXISTS telemetry_poll_targets (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id       TEXT NOT NULL DEFAULT 'default',
    target_id     TEXT NOT NULL,
    profile_id    UUID NOT NULL REFERENCES telemetry_mapping_profiles(id) ON DELETE RESTRICT,
    base_url      TEXT NOT NULL,
    endpoint_path TEXT NOT NULL DEFAULT '/',
    secret_ref    TEXT NOT NULL DEFAULT '',
    allow_private BOOLEAN NOT NULL DEFAULT true,
    interval_sec  INTEGER NOT NULL DEFAULT 30 CHECK (interval_sec >= 5 AND interval_sec <= 86400),
    enabled       BOOLEAN NOT NULL DEFAULT true,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, site_id, target_id)
);

CREATE INDEX IF NOT EXISTS idx_telemetry_targets_tenant_enabled
    ON telemetry_poll_targets (tenant_id, enabled, site_id);

CREATE TABLE IF NOT EXISTS json_ingest_endpoints (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    slug       TEXT NOT NULL,
    profile_id UUID REFERENCES telemetry_mapping_profiles(id) ON DELETE SET NULL,
    enabled    BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_json_ingest_endpoints_tenant_slug
    ON json_ingest_endpoints (tenant_id, slug);

GRANT SELECT, INSERT, UPDATE, DELETE ON
    telemetry_mapping_profiles,
    telemetry_poll_targets,
    json_ingest_endpoints
TO zenvora_app;

ALTER TABLE telemetry_mapping_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_mapping_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON telemetry_mapping_profiles
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE telemetry_poll_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_poll_targets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON telemetry_poll_targets
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE json_ingest_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE json_ingest_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON json_ingest_endpoints
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP TABLE IF EXISTS json_ingest_endpoints;
DROP TABLE IF EXISTS telemetry_poll_targets;
DROP TABLE IF EXISTS telemetry_mapping_profiles;
