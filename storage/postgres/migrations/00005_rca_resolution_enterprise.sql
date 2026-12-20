-- +goose Up
CREATE TABLE IF NOT EXISTS rca_results (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    incident_id          UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    root_cause_entity_id UUID REFERENCES entities(id) ON DELETE SET NULL,
    candidates           JSONB NOT NULL DEFAULT '[]'::jsonb,
    evidence_ids         JSONB NOT NULL DEFAULT '[]'::jsonb,
    llm_summary          TEXT,
    llm_provider         TEXT,
    cited_evidence_ids   JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rca_results_tenant_incident
    ON rca_results (tenant_id, incident_id, created_at DESC);

CREATE TABLE IF NOT EXISTS entity_source_records (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    entity_id     UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    source_system TEXT NOT NULL,
    external_id   TEXT NOT NULL,
    name          TEXT NOT NULL,
    attributes    JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_system, external_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_source_records_entity
    ON entity_source_records (tenant_id, entity_id);

CREATE TABLE IF NOT EXISTS entity_merge_links (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    canonical_entity_id UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    merged_entity_id    UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    source_system       TEXT NOT NULL,
    confidence          DOUBLE PRECISION NOT NULL,
    match_signals       JSONB NOT NULL DEFAULT '[]'::jsonb,
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'split')),
    resolved_by         TEXT NOT NULL DEFAULT 'auto',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    split_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_entity_merge_links_canonical
    ON entity_merge_links (tenant_id, canonical_entity_id, status);

CREATE INDEX IF NOT EXISTS idx_entity_merge_links_merged
    ON entity_merge_links (tenant_id, merged_entity_id);

CREATE TABLE IF NOT EXISTS entity_resolution_candidates (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_entity_id UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    target_entity_id UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    confidence       DOUBLE PRECISION NOT NULL,
    match_signals    JSONB NOT NULL DEFAULT '[]'::jsonb,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'merged', 'rejected')),
    reviewed_by      TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_entity_id, target_entity_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_res_candidates_status
    ON entity_resolution_candidates (tenant_id, status, confidence DESC);

CREATE TABLE IF NOT EXISTS sso_providers (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    protocol      TEXT NOT NULL CHECK (protocol IN ('oidc', 'saml')),
    name          TEXT NOT NULL,
    issuer        TEXT NOT NULL,
    audience      TEXT NOT NULL DEFAULT '',
    jwks_url      TEXT,
    jwks_json     JSONB,
    saml_cert_pem TEXT,
    role_claim    TEXT NOT NULL DEFAULT 'roles',
    tenant_claim  TEXT NOT NULL DEFAULT 'tenant_id',
    enabled       BOOLEAN NOT NULL DEFAULT true,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

REVOKE UPDATE, DELETE ON audit_logs FROM zenvora_app;

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are forbidden'
        USING ERRCODE = '42501';
END;
$$;
-- +goose StatementEnd

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

GRANT SELECT, INSERT, UPDATE, DELETE ON
    rca_results,
    entity_source_records,
    entity_merge_links,
    entity_resolution_candidates,
    sso_providers
TO zenvora_app;

ALTER TABLE rca_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE rca_results FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON rca_results
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE entity_source_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_source_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_source_records
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE entity_merge_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_merge_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_merge_links
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE entity_resolution_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_resolution_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_resolution_candidates
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE sso_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_providers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sso_providers
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
DROP FUNCTION IF EXISTS prevent_audit_log_mutation();
GRANT UPDATE, DELETE ON audit_logs TO zenvora_app;
DROP TABLE IF EXISTS sso_providers;
DROP TABLE IF EXISTS entity_resolution_candidates;
DROP TABLE IF EXISTS entity_merge_links;
DROP TABLE IF EXISTS entity_source_records;
DROP TABLE IF EXISTS rca_results;
