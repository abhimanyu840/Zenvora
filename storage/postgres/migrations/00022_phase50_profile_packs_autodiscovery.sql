-- +goose Up
-- Phase 50: Universal Profile Packs, Auto-Discovery Policies, Discovery Runs,
-- and Staged Discovered Entities (G9, ADR-015, SEC-15).
-- Strictly additive migration: zero alterations to 00001..00021.
-- [HUMAN REVIEW] Multi-tenant row-level security policies and zenvora_app grants below require human review per AGENTS.md.

-- 1. Universal profile packs (contracts/v1/universal-profile-pack.v1.schema.json)
CREATE TABLE IF NOT EXISTS universal_profile_packs (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                 UUID NOT NULL,
    source_instance_id        UUID NULL,
    pack_id                   TEXT NOT NULL,
    version                   TEXT NOT NULL,
    vendor                    TEXT NOT NULL,
    product                   TEXT NOT NULL,
    domain                    TEXT NOT NULL,
    status                    TEXT NOT NULL,
    protocols                 TEXT[] NOT NULL,
    pack_json                 JSONB NOT NULL,
    signature_key_id          TEXT NOT NULL,
    content_sha256            TEXT NOT NULL,
    legacy_source_api_version TEXT NULL,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, pack_id, version)
);

CREATE INDEX IF NOT EXISTS idx_universal_profile_packs_tenant_domain_status
    ON universal_profile_packs (tenant_id, domain, status);

-- 2. Auto-discovery policies (contracts/v1/autodiscovery-policy.v1.schema.json)
CREATE TABLE IF NOT EXISTS autodiscovery_policies (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL,
    policy_id           UUID NOT NULL,
    name                TEXT NOT NULL,
    enabled             BOOLEAN NOT NULL DEFAULT false,
    site_id             TEXT NOT NULL,
    source_instance_id  UUID NOT NULL,
    policy_json         JSONB NOT NULL,
    default_state       TEXT NOT NULL DEFAULT 'discovered_staged',
    auto_enroll_enabled BOOLEAN NOT NULL DEFAULT false,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, policy_id)
);

CREATE INDEX IF NOT EXISTS idx_autodiscovery_policies_tenant_site_enabled
    ON autodiscovery_policies (tenant_id, site_id, enabled);

-- 3. Auto-discovery run history
CREATE TABLE IF NOT EXISTS autodiscovery_runs (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL,
    policy_id             UUID NOT NULL,
    site_id               TEXT NOT NULL,
    status                TEXT NOT NULL,
    targets_scanned       INT NOT NULL DEFAULT 0,
    entities_staged       INT NOT NULL DEFAULT 0,
    entities_auto_enrolled INT NOT NULL DEFAULT 0,
    edges_observed        INT NOT NULL DEFAULT 0,
    started_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at           TIMESTAMPTZ NULL,
    error_summary         TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_autodiscovery_runs_tenant_started
    ON autodiscovery_runs (tenant_id, started_at DESC);

-- 4. Staged discovered entities (default discovered_staged -> active / ignored via RBAC approval)
CREATE TABLE IF NOT EXISTS discovered_entities_staged (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            UUID NOT NULL,
    run_id               UUID NULL,
    policy_id            UUID NOT NULL,
    site_id              TEXT NOT NULL,
    source_instance_id   UUID NOT NULL,
    external_key         TEXT NOT NULL,
    display_name         TEXT NOT NULL,
    entity_family        TEXT NOT NULL,
    matched_pack_id      TEXT NULL,
    matched_pack_version TEXT NULL,
    fingerprint_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
    state                TEXT NOT NULL DEFAULT 'discovered_staged'
        CHECK (state IN ('discovered_staged', 'active', 'ignored')),
    reviewed_by          TEXT NULL,
    reviewed_at          TIMESTAMPTZ NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, site_id, external_key)
);

CREATE INDEX IF NOT EXISTS idx_discovered_entities_staged_tenant_state
    ON discovered_entities_staged (tenant_id, state, created_at DESC);

-- 5. Grants and row-level security
-- [HUMAN REVIEW] Application role grants and tenant isolation policies (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON universal_profile_packs TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON autodiscovery_policies TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON autodiscovery_runs TO zenvora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON discovered_entities_staged TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE universal_profile_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE universal_profile_packs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS universal_profile_packs_tenant_isolation ON universal_profile_packs;
CREATE POLICY universal_profile_packs_tenant_isolation ON universal_profile_packs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE autodiscovery_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE autodiscovery_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS autodiscovery_policies_tenant_isolation ON autodiscovery_policies;
CREATE POLICY autodiscovery_policies_tenant_isolation ON autodiscovery_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE autodiscovery_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE autodiscovery_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS autodiscovery_runs_tenant_isolation ON autodiscovery_runs;
CREATE POLICY autodiscovery_runs_tenant_isolation ON autodiscovery_runs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE discovered_entities_staged ENABLE ROW LEVEL SECURITY;
ALTER TABLE discovered_entities_staged FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS discovered_entities_staged_tenant_isolation ON discovered_entities_staged;
CREATE POLICY discovered_entities_staged_tenant_isolation ON discovered_entities_staged
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS discovered_entities_staged_tenant_isolation ON discovered_entities_staged;
DROP TABLE IF EXISTS discovered_entities_staged;
DROP POLICY IF EXISTS autodiscovery_runs_tenant_isolation ON autodiscovery_runs;
DROP TABLE IF EXISTS autodiscovery_runs;
DROP POLICY IF EXISTS autodiscovery_policies_tenant_isolation ON autodiscovery_policies;
DROP TABLE IF EXISTS autodiscovery_policies;
DROP POLICY IF EXISTS universal_profile_packs_tenant_isolation ON universal_profile_packs;
DROP TABLE IF EXISTS universal_profile_packs;
