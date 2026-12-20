-- +goose Up
-- Phase 30 (U9: Problems) schema extensions

ALTER TABLE incidents
    ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS muted_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS mute_reason TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE rca_results
    ADD COLUMN IF NOT EXISTS evidence_items JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS incident_comments (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    author_id   UUID,
    author_name TEXT NOT NULL,
    body        TEXT NOT NULL,
    mentions    JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_incident_comments_tenant_inc
    ON incident_comments (tenant_id, incident_id, created_at ASC);

GRANT SELECT, INSERT, UPDATE, DELETE ON incident_comments TO zenvora_app;

ALTER TABLE incident_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incident_comments
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS incident_status_history (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    actor_id    UUID,
    actor_name  TEXT NOT NULL DEFAULT 'system',
    event_type  TEXT NOT NULL,
    from_status TEXT,
    to_status   TEXT,
    detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_incident_status_history_tenant_inc
    ON incident_status_history (tenant_id, incident_id, created_at ASC);

GRANT SELECT, INSERT, UPDATE, DELETE ON incident_status_history TO zenvora_app;

ALTER TABLE incident_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_status_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incident_status_history
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS incident_tickets (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    incident_id       UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    provider          TEXT NOT NULL CHECK (provider IN ('servicenow', 'jira', 'servicedesk_plus')),
    external_key      TEXT NOT NULL DEFAULT '',
    external_url      TEXT NOT NULL DEFAULT '',
    title             TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL CHECK (status IN ('pending_approval', 'created', 'rejected', 'failed')),
    requires_approval BOOLEAN NOT NULL DEFAULT false,
    requested_by      UUID,
    approved_by       UUID,
    approved_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_incident_tickets_tenant_inc
    ON incident_tickets (tenant_id, incident_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON incident_tickets TO zenvora_app;

ALTER TABLE incident_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incident_tickets
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS rca_feedback (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    incident_id   UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    rca_result_id UUID REFERENCES rca_results(id) ON DELETE SET NULL,
    evidence_id   TEXT NOT NULL DEFAULT '',
    verdict       TEXT NOT NULL CHECK (verdict IN ('wrong', 'helpful')),
    reason        TEXT NOT NULL DEFAULT '',
    actor_id      UUID,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rca_feedback_tenant_inc
    ON rca_feedback (tenant_id, incident_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON rca_feedback TO zenvora_app;

ALTER TABLE rca_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE rca_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON rca_feedback
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON rca_feedback;
DROP TABLE IF EXISTS rca_feedback;

DROP POLICY IF EXISTS tenant_isolation ON incident_tickets;
DROP TABLE IF EXISTS incident_tickets;

DROP POLICY IF EXISTS tenant_isolation ON incident_status_history;
DROP TABLE IF EXISTS incident_status_history;

DROP POLICY IF EXISTS tenant_isolation ON incident_comments;
DROP TABLE IF EXISTS incident_comments;

ALTER TABLE rca_results
    DROP COLUMN IF EXISTS evidence_items;

ALTER TABLE incidents
    DROP COLUMN IF EXISTS is_simulated,
    DROP COLUMN IF EXISTS mute_reason,
    DROP COLUMN IF EXISTS muted_until,
    DROP COLUMN IF EXISTS owner;
