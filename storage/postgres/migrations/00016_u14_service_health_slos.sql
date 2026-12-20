-- +goose Up
-- Phase 35 (U14: Service Health, SLOs and Capacity): Multi-tenant schema for
-- business service definitions, service SLO targets, and audited change/deploy events.

-- 1. Business service definitions (U14-01)
CREATE TABLE IF NOT EXISTS service_definitions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    slug        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner       TEXT NOT NULL DEFAULT '',
    tier        TEXT NOT NULL DEFAULT 'standard'
        CHECK (tier IN ('critical', 'standard', 'internal')),
    entity_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
    host_ids    JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_service_definitions_tenant_updated
    ON service_definitions (tenant_id, updated_at DESC);

-- 2. Service Level Objectives (U14-02, DIFF-03)
CREATE TABLE IF NOT EXISTS service_slos (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    service_id      UUID NOT NULL REFERENCES service_definitions(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    indicator       TEXT NOT NULL
        CHECK (indicator IN ('availability', 'latency', 'errors')),
    target_pct      DOUBLE PRECISION NOT NULL
        CHECK (target_pct > 0 AND target_pct <= 100),
    window_days     INTEGER NOT NULL
        CHECK (window_days IN (1, 7, 30)),
    metric_name     TEXT NOT NULL DEFAULT '',
    threshold_value DOUBLE PRECISION,
    comparator      TEXT NOT NULL DEFAULT '<='
        CHECK (comparator IN ('<=', '<', '>=', '>')),
    enabled         BOOLEAN NOT NULL DEFAULT true,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_service_slos_tenant_service
    ON service_slos (tenant_id, service_id);

-- 3. Minimal audited change/deploy events for incident correlation (U14-05, DIFF-01)
CREATE TABLE IF NOT EXISTS change_events (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    service_id  UUID REFERENCES service_definitions(id) ON DELETE SET NULL,
    host_id     TEXT NOT NULL DEFAULT '',
    event_type  TEXT NOT NULL DEFAULT 'deploy'
        CHECK (event_type IN ('deploy', 'config', 'schema', 'rollback', 'maintenance', 'other')),
    title       TEXT NOT NULL,
    version     TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT 'manual',
    actor       TEXT NOT NULL DEFAULT '',
    environment TEXT NOT NULL DEFAULT '',
    occurred_at TIMESTAMPTZ NOT NULL,
    metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_change_events_tenant_occurred
    ON change_events (tenant_id, occurred_at DESC);

-- [HUMAN REVIEW] Least-privilege DML grants for application role (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    service_definitions,
    service_slos,
    change_events
TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE service_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_definitions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON service_definitions;
CREATE POLICY tenant_isolation ON service_definitions
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE service_slos ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_slos FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON service_slos;
CREATE POLICY tenant_isolation ON service_slos
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE change_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE change_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON change_events;
CREATE POLICY tenant_isolation ON change_events
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON change_events;
DROP TABLE IF EXISTS change_events;

DROP POLICY IF EXISTS tenant_isolation ON service_slos;
DROP TABLE IF EXISTS service_slos;

DROP POLICY IF EXISTS tenant_isolation ON service_definitions;
DROP TABLE IF EXISTS service_definitions;
