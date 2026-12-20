-- +goose Up
-- Phase 52: Deterministic Open-Box Event Correlation & 3rd-Party Alert Webhooks
-- Strictly additive migration: zero edits to 00001..00023.
-- [HUMAN REVIEW] Multi-tenant row-level security policies, zenvora_app grants,
-- and SECURITY DEFINER resolve_webhook_endpoint require human review per AGENTS.md.

-- 1. Inbound 3rd-party alert webhook endpoints
CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id    UUID NOT NULL REFERENCES source_instances(id) ON DELETE CASCADE,
    source_type           TEXT NOT NULL,
    name                  TEXT NOT NULL,
    auth_mode             TEXT NOT NULL CHECK (auth_mode IN ('hmac_sha256', 'bearer', 'basic')),
    secret_ref            TEXT NOT NULL, -- Vault KVv2 relative path only; raw secrets are forbidden
    enabled               BOOLEAN NOT NULL DEFAULT true,
    allowed_ips           TEXT[] NOT NULL DEFAULT '{}',
    auto_resolve_incident BOOLEAN NOT NULL DEFAULT true,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_tenant_source
    ON webhook_endpoints (tenant_id, source_instance_id);

-- 2. Pre-RLS webhook endpoint resolution for unauthenticated inbound webhook requests
-- [HUMAN REVIEW] SECURITY DEFINER crosses RLS boundary using endpoint UUID only;
-- returns endpoint metadata + verified tenant_id + secret_ref (never raw secrets).
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION resolve_webhook_endpoint(p_endpoint_id UUID)
RETURNS TABLE (
    tenant_id             UUID,
    source_instance_id    UUID,
    source_type           TEXT,
    auth_mode             TEXT,
    secret_ref            TEXT,
    enabled               BOOLEAN,
    allowed_ips           TEXT[],
    auto_resolve_incident BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        tenant_id,
        source_instance_id,
        source_type,
        auth_mode,
        secret_ref,
        enabled,
        allowed_ips,
        auto_resolve_incident
    FROM webhook_endpoints
    WHERE id = p_endpoint_id
    LIMIT 1;
$$;
-- +goose StatementEnd

GRANT EXECUTE ON FUNCTION resolve_webhook_endpoint(UUID) TO zenvora_app;

-- 3. Versioned open-box correlation policies
CREATE TABLE IF NOT EXISTS open_box_correlation_policies (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    version     TEXT NOT NULL,
    name        TEXT NOT NULL,
    enabled     BOOLEAN NOT NULL DEFAULT true,
    policy_json JSONB NOT NULL,
    updated_by  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_open_box_correlation_policies_tenant_enabled
    ON open_box_correlation_policies (tenant_id, enabled);

-- 4. Stateful canonical alert events (contracts/v1/alert-event.v1.schema.json)
CREATE TABLE IF NOT EXISTS alert_events (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id      UUID NOT NULL REFERENCES source_instances(id) ON DELETE CASCADE,
    schema_version          TEXT NOT NULL DEFAULT '1.0.0',
    fingerprint             TEXT NOT NULL,
    external_alert_id       TEXT NOT NULL,
    source_type             TEXT NOT NULL DEFAULT '',
    entity_id               UUID REFERENCES entities(id) ON DELETE SET NULL,
    host_id                 TEXT,
    rule_id                 TEXT,
    metric_name             TEXT,
    metric_value            DOUBLE PRECISION,
    threshold               DOUBLE PRECISION,
    status                  TEXT NOT NULL CHECK (status IN ('firing', 'acknowledged', 'suppressed', 'resolved', 'auto_closed')),
    severity                TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'minor', 'major', 'critical', 'cleared')),
    original_severity       TEXT NOT NULL,
    title                   TEXT NOT NULL,
    summary                 TEXT,
    dedup_count             INTEGER NOT NULL DEFAULT 1 CHECK (dedup_count >= 1),
    flapping_state          TEXT NOT NULL DEFAULT 'stable' CHECK (flapping_state IN ('stable', 'flapping', 'recovered')),
    suppression_state       JSONB NOT NULL DEFAULT '{"suppressed": false}'::jsonb,
    enrichment              JSONB NOT NULL DEFAULT '{}'::jsonb,
    incident_id             UUID REFERENCES incidents(id) ON DELETE SET NULL,
    correlation_explanation JSONB,
    source_event_time       TIMESTAMPTZ,
    observed_time           TIMESTAMPTZ NOT NULL DEFAULT now(),
    collected_time          TIMESTAMPTZ NOT NULL DEFAULT now(),
    ingested_time           TIMESTAMPTZ NOT NULL DEFAULT now(),
    original_payload_json   TEXT NOT NULL DEFAULT '{}' CHECK (octet_length(original_payload_json) <= 16384),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_events_active_dedup
    ON alert_events (tenant_id, source_instance_id, fingerprint)
    WHERE status IN ('firing', 'acknowledged', 'suppressed');

CREATE INDEX IF NOT EXISTS idx_alert_events_tenant_status_ingested
    ON alert_events (tenant_id, status, ingested_time DESC);

CREATE INDEX IF NOT EXISTS idx_alert_events_tenant_incident
    ON alert_events (tenant_id, incident_id)
    WHERE incident_id IS NOT NULL;

-- 5. Per-fingerprint flapping detection state
CREATE TABLE IF NOT EXISTS alert_flapping_state (
    tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id    UUID NOT NULL REFERENCES source_instances(id) ON DELETE CASCADE,
    fingerprint           TEXT NOT NULL,
    transition_timestamps TIMESTAMPTZ[] NOT NULL DEFAULT '{}',
    flapping_state        TEXT NOT NULL DEFAULT 'stable' CHECK (flapping_state IN ('stable', 'flapping', 'recovered')),
    last_status           TEXT,
    last_transition_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, source_instance_id, fingerprint)
);

-- 6. Per-source storm circuit breaker state
CREATE TABLE IF NOT EXISTS storm_circuit_breakers (
    tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id   UUID NOT NULL REFERENCES source_instances(id) ON DELETE CASCADE,
    state                TEXT NOT NULL DEFAULT 'closed' CHECK (state IN ('closed', 'open', 'half_open')),
    window_start         TIMESTAMPTZ NOT NULL DEFAULT now(),
    event_count          INTEGER NOT NULL DEFAULT 0 CHECK (event_count >= 0),
    threshold_per_minute INTEGER NOT NULL DEFAULT 500 CHECK (threshold_per_minute > 0),
    tripped_at           TIMESTAMPTZ,
    cooldown_until       TIMESTAMPTZ,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, source_instance_id)
);

-- 7. Additive columns on incidents and incident_alerts
ALTER TABLE incidents
    ADD COLUMN IF NOT EXISTS alert_count INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS correlation_tags JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE incident_alerts
    ADD COLUMN IF NOT EXISTS alert_event_id UUID REFERENCES alert_events(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS correlation_explanation JSONB;

-- 8. Grants and row-level security on all five new tables
-- [HUMAN REVIEW] Application role grants and tenant isolation policies (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_endpoints TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON open_box_correlation_policies TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON alert_events TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON alert_flapping_state TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON storm_circuit_breakers TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_endpoints_tenant_isolation ON webhook_endpoints;
CREATE POLICY webhook_endpoints_tenant_isolation ON webhook_endpoints
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE open_box_correlation_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_box_correlation_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS open_box_correlation_policies_tenant_isolation ON open_box_correlation_policies;
CREATE POLICY open_box_correlation_policies_tenant_isolation ON open_box_correlation_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE alert_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS alert_events_tenant_isolation ON alert_events;
CREATE POLICY alert_events_tenant_isolation ON alert_events
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE alert_flapping_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_flapping_state FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS alert_flapping_state_tenant_isolation ON alert_flapping_state;
CREATE POLICY alert_flapping_state_tenant_isolation ON alert_flapping_state
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE storm_circuit_breakers ENABLE ROW LEVEL SECURITY;
ALTER TABLE storm_circuit_breakers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storm_circuit_breakers_tenant_isolation ON storm_circuit_breakers;
CREATE POLICY storm_circuit_breakers_tenant_isolation ON storm_circuit_breakers
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
ALTER TABLE incident_alerts
    DROP COLUMN IF EXISTS correlation_explanation,
    DROP COLUMN IF EXISTS alert_event_id;

ALTER TABLE incidents
    DROP COLUMN IF EXISTS correlation_tags,
    DROP COLUMN IF EXISTS alert_count;

DROP POLICY IF EXISTS storm_circuit_breakers_tenant_isolation ON storm_circuit_breakers;
DROP TABLE IF EXISTS storm_circuit_breakers;

DROP POLICY IF EXISTS alert_flapping_state_tenant_isolation ON alert_flapping_state;
DROP TABLE IF EXISTS alert_flapping_state;

DROP INDEX IF EXISTS idx_alert_events_tenant_incident;
DROP INDEX IF EXISTS idx_alert_events_tenant_status_ingested;
DROP INDEX IF EXISTS idx_alert_events_active_dedup;
DROP POLICY IF EXISTS alert_events_tenant_isolation ON alert_events;
DROP TABLE IF EXISTS alert_events;

DROP INDEX IF EXISTS idx_open_box_correlation_policies_tenant_enabled;
DROP POLICY IF EXISTS open_box_correlation_policies_tenant_isolation ON open_box_correlation_policies;
DROP TABLE IF EXISTS open_box_correlation_policies;

DROP FUNCTION IF EXISTS resolve_webhook_endpoint(UUID);

DROP INDEX IF EXISTS idx_webhook_endpoints_tenant_source;
DROP POLICY IF EXISTS webhook_endpoints_tenant_isolation ON webhook_endpoints;
DROP TABLE IF EXISTS webhook_endpoints;
