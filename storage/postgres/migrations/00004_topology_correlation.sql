-- +goose Up
CREATE TABLE IF NOT EXISTS incident_alerts (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    incident_id        UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    rule_id            UUID REFERENCES alert_rules(id) ON DELETE SET NULL,
    entity_id          UUID REFERENCES entities(id) ON DELETE SET NULL,
    host_id            TEXT NOT NULL DEFAULT '',
    metric_name        TEXT NOT NULL DEFAULT '',
    value              DOUBLE PRECISION NOT NULL DEFAULT 0,
    threshold          DOUBLE PRECISION NOT NULL DEFAULT 0,
    severity           TEXT NOT NULL DEFAULT 'warning',
    hop_distance       INTEGER NOT NULL DEFAULT 0,
    correlation_reason TEXT NOT NULL DEFAULT 'time_window_2hop',
    fired_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (incident_id, rule_id, host_id, fired_at)
);

CREATE TABLE IF NOT EXISTS connector_watermarks (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    connector_kind TEXT NOT NULL,
    connector_name TEXT NOT NULL,
    last_watermark TIMESTAMPTZ,
    last_synced_at TIMESTAMPTZ,
    records_synced INTEGER NOT NULL DEFAULT 0,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, connector_kind, connector_name)
);

CREATE INDEX IF NOT EXISTS idx_entities_tenant_type
    ON entities (tenant_id, entity_type);

CREATE INDEX IF NOT EXISTS idx_entity_rel_source
    ON entity_relationships (tenant_id, source_entity_id);

CREATE INDEX IF NOT EXISTS idx_entity_rel_target
    ON entity_relationships (tenant_id, target_entity_id);

CREATE INDEX IF NOT EXISTS idx_incident_alerts_incident
    ON incident_alerts (tenant_id, incident_id, fired_at DESC);

CREATE INDEX IF NOT EXISTS idx_incidents_tenant_status_updated
    ON incidents (tenant_id, status, updated_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON
    incident_alerts,
    connector_watermarks
TO zenvora_app;

ALTER TABLE incident_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incident_alerts
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE connector_watermarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE connector_watermarks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connector_watermarks
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP TABLE IF EXISTS connector_watermarks;
DROP TABLE IF EXISTS incident_alerts;
DROP INDEX IF EXISTS idx_incidents_tenant_status_updated;
DROP INDEX IF EXISTS idx_incident_alerts_incident;
DROP INDEX IF EXISTS idx_entity_rel_target;
DROP INDEX IF EXISTS idx_entity_rel_source;
DROP INDEX IF EXISTS idx_entities_tenant_type;
