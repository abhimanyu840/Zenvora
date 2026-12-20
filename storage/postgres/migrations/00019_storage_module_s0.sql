-- [HUMAN REVIEW REQUIRED]
-- Draft migration for Storage Module Phase S0 (ST-02).
-- DO NOT apply to any live database until a human security reviewer verifies:
--   1. Multi-tenant RLS isolation policies on all 14 tables.
--   2. secret_ref-only credential model (zero password/token/key columns).
--   3. Ed25519 signature metadata for storage_profile_packs (SEC-15).
--   4. raw_attrs and evidence JSONB size caps (bounded resources).
--   5. Reversible Down migration order.
--
-- Reference conventions: storage/postgres/migrations/00006_universal_telemetry.sql
-- Spec: ai-workspace/prompts/specs/04-storage-module.md

-- +goose Up

-- 1. storage_sites: Admin-defined datacenter / site records per tenant.
CREATE TABLE IF NOT EXISTS storage_sites (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    region      TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    tags        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name),
    CHECK (octet_length(tags::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_sites_tenant_name
    ON storage_sites (tenant_id, name);

-- 2. storage_profile_packs: Signed, versioned declarative vendor profile pack metadata.
CREATE TABLE IF NOT EXISTS storage_profile_packs (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    pack_id           TEXT NOT NULL,
    version           TEXT NOT NULL,
    vendor            TEXT NOT NULL,
    product           TEXT NOT NULL,
    source_level      TEXT NOT NULL CHECK (source_level IN ('array', 'manager')),
    manifest_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
    signature_ed25519 TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL DEFAULT 'experimental' CHECK (
        status IN ('experimental', 'supported')
    ),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, pack_id, version)
);

CREATE INDEX IF NOT EXISTS idx_storage_profile_packs_tenant_vendor
    ON storage_profile_packs (tenant_id, vendor, product, status);

-- 3. storage_sources: Manager or array collection endpoints (secret_ref only; no secrets).
CREATE TABLE IF NOT EXISTS storage_sources (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                 UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id                   UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    pack_id                   TEXT NOT NULL,
    source_level              TEXT NOT NULL CHECK (source_level IN ('array', 'manager')),
    name                      TEXT NOT NULL,
    endpoint_url              TEXT NOT NULL,
    auth_type                 TEXT NOT NULL CHECK (
        auth_type IN (
            'basic',
            'session_login',
            'oauth2_client_credentials',
            'bearer_static',
            'client_cert',
            'none'
        )
    ),
    secret_ref                TEXT NOT NULL DEFAULT '',
    tls_mode                  TEXT NOT NULL DEFAULT 'verify' CHECK (
        tls_mode IN ('verify', 'custom_ca', 'pin', 'insecure_expiring')
    ),
    tls_ca_cert_ref           TEXT NOT NULL DEFAULT '',
    tls_pin_sha256            TEXT NOT NULL DEFAULT '',
    tls_insecure_expires_at   TIMESTAMPTZ,
    tls_insecure_reason       TEXT NOT NULL DEFAULT '',
    poll_state                TEXT NOT NULL DEFAULT 'pending' CHECK (
        poll_state IN (
            'pending',
            'healthy',
            'degraded',
            'credential_error',
            'unreachable',
            'disabled'
        )
    ),
    consecutive_auth_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_auth_failures >= 0),
    inventory_interval_sec    INTEGER NOT NULL DEFAULT 900 CHECK (inventory_interval_sec >= 30 AND inventory_interval_sec <= 86400),
    capacity_interval_sec     INTEGER NOT NULL DEFAULT 300 CHECK (capacity_interval_sec >= 30 AND capacity_interval_sec <= 86400),
    perf_interval_sec         INTEGER NOT NULL DEFAULT 60 CHECK (perf_interval_sec >= 15 AND perf_interval_sec <= 86400),
    perf_enabled              BOOLEAN NOT NULL DEFAULT false,
    enabled                   BOOLEAN NOT NULL DEFAULT true,
    last_poll_at              TIMESTAMPTZ,
    last_success_at           TIMESTAMPTZ,
    tags                      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, site_id, name),
    CHECK (
        tls_mode <> 'insecure_expiring' OR tls_insecure_expires_at IS NOT NULL
    ),
    CHECK (octet_length(tags::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_sources_tenant_site_state
    ON storage_sources (tenant_id, site_id, poll_state);

CREATE INDEX IF NOT EXISTS idx_storage_sources_tenant_enabled
    ON storage_sources (tenant_id, enabled, site_id);

-- 4. storage_arrays: Discovered physical or virtual storage arrays.
CREATE TABLE IF NOT EXISTS storage_arrays (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id     UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id   UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    vendor      TEXT NOT NULL DEFAULT '',
    model       TEXT NOT NULL DEFAULT '',
    serial      TEXT NOT NULL DEFAULT '',
    firmware    TEXT NOT NULL DEFAULT '',
    owner       TEXT NOT NULL DEFAULT '',
    state       TEXT NOT NULL DEFAULT 'unknown',
    tags        JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_attrs   JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096),
    CHECK (octet_length(tags::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_arrays_tenant_site_state
    ON storage_arrays (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_arrays_tenant_source
    ON storage_arrays (tenant_id, source_id);

-- 5. storage_pools: Storage pools / aggregates with binary capacity fields.
CREATE TABLE IF NOT EXISTS storage_pools (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id             UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id           UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id            UUID NOT NULL REFERENCES storage_arrays(id) ON DELETE CASCADE,
    external_id         TEXT NOT NULL,
    name                TEXT NOT NULL DEFAULT '',
    tier                TEXT NOT NULL DEFAULT '',
    pool_type           TEXT NOT NULL DEFAULT '',
    raw_bytes           BIGINT CHECK (raw_bytes IS NULL OR raw_bytes >= 0),
    usable_bytes        BIGINT CHECK (usable_bytes IS NULL OR usable_bytes >= 0),
    used_bytes          BIGINT CHECK (used_bytes IS NULL OR used_bytes >= 0),
    free_bytes          BIGINT CHECK (free_bytes IS NULL OR free_bytes >= 0),
    virtual_alloc_bytes BIGINT CHECK (virtual_alloc_bytes IS NULL OR virtual_alloc_bytes >= 0),
    is_thin             BOOLEAN NOT NULL DEFAULT false,
    subscription_limit  DOUBLE PRECISION,
    is_unlimited        BOOLEAN NOT NULL DEFAULT false,
    state               TEXT NOT NULL DEFAULT 'unknown',
    raw_attrs           JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen          TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen           TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_pools_tenant_site_state
    ON storage_pools (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_pools_tenant_array
    ON storage_pools (tenant_id, array_id);

-- 6. storage_ports: Array front-end / back-end ports (FC, iSCSI, NVMe-oF, Ethernet).
CREATE TABLE IF NOT EXISTS storage_ports (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id     UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id   UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id    UUID NOT NULL REFERENCES storage_arrays(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    port_type   TEXT NOT NULL DEFAULT '',
    speed_mbps  BIGINT CHECK (speed_mbps IS NULL OR speed_mbps >= 0),
    wwpn        TEXT NOT NULL DEFAULT '',
    iqn         TEXT NOT NULL DEFAULT '',
    fabric      TEXT NOT NULL DEFAULT '',
    state       TEXT NOT NULL DEFAULT 'unknown',
    raw_attrs   JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_ports_tenant_site_state
    ON storage_ports (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_ports_tenant_array
    ON storage_ports (tenant_id, array_id);

-- 7. storage_access_groups: Neutral AccessGroup (host group / igroup / storage group / host).
CREATE TABLE IF NOT EXISTS storage_access_groups (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id          UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id        UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id         UUID NOT NULL REFERENCES storage_arrays(id) ON DELETE CASCADE,
    external_id      TEXT NOT NULL,
    name             TEXT NOT NULL DEFAULT '',
    vendor_kind      TEXT NOT NULL DEFAULT '',
    os_personality   TEXT NOT NULL DEFAULT '',
    configured_paths INTEGER NOT NULL DEFAULT 0 CHECK (configured_paths >= 0),
    active_paths     INTEGER NOT NULL DEFAULT 0 CHECK (active_paths >= 0),
    state            TEXT NOT NULL DEFAULT 'unknown',
    raw_attrs        JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen       TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen        TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_access_groups_tenant_site_state
    ON storage_access_groups (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_access_groups_tenant_array
    ON storage_access_groups (tenant_id, array_id);

-- 8. storage_initiators: WWPN / IQN / NQN initiators associated with access groups.
CREATE TABLE IF NOT EXISTS storage_initiators (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id         UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id       UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id        UUID NOT NULL REFERENCES storage_arrays(id) ON DELETE CASCADE,
    access_group_id UUID REFERENCES storage_access_groups(id) ON DELETE SET NULL,
    external_id     TEXT NOT NULL,
    initiator_addr  TEXT NOT NULL DEFAULT '',
    protocol        TEXT NOT NULL DEFAULT '',
    logged_in       BOOLEAN NOT NULL DEFAULT false,
    login_port_id   UUID REFERENCES storage_ports(id) ON DELETE SET NULL,
    state           TEXT NOT NULL DEFAULT 'unknown',
    raw_attrs       JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen      TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen       TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_initiators_tenant_site_state
    ON storage_initiators (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_initiators_tenant_array
    ON storage_initiators (tenant_id, array_id);

-- 9. storage_volumes: LUN / LDEV / volume inventory snapshot.
CREATE TABLE IF NOT EXISTS storage_volumes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id     UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id   UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id    UUID NOT NULL REFERENCES storage_arrays(id) ON DELETE CASCADE,
    pool_id     UUID REFERENCES storage_pools(id) ON DELETE SET NULL,
    external_id TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    size_bytes  BIGINT CHECK (size_bytes IS NULL OR size_bytes >= 0),
    is_thin     BOOLEAN NOT NULL DEFAULT false,
    state       TEXT NOT NULL DEFAULT 'unknown',
    tags        JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_attrs   JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096),
    CHECK (octet_length(tags::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_volumes_tenant_site_state
    ON storage_volumes (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_volumes_tenant_array
    ON storage_volumes (tenant_id, array_id);

-- 10. storage_mappings: Volume-to-AccessGroup LUN masking entries.
CREATE TABLE IF NOT EXISTS storage_mappings (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id         UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id       UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id        UUID NOT NULL REFERENCES storage_arrays(id) ON DELETE CASCADE,
    access_group_id UUID REFERENCES storage_access_groups(id) ON DELETE SET NULL,
    volume_id       UUID REFERENCES storage_volumes(id) ON DELETE SET NULL,
    port_id         UUID REFERENCES storage_ports(id) ON DELETE SET NULL,
    external_id     TEXT NOT NULL,
    lun_id          TEXT NOT NULL DEFAULT '',
    state           TEXT NOT NULL DEFAULT 'unknown',
    raw_attrs       JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen      TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen       TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_mappings_tenant_site_state
    ON storage_mappings (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_mappings_tenant_array
    ON storage_mappings (tenant_id, array_id);

-- 11. storage_relationships: Neutral topology edges linking storage entities.
CREATE TABLE IF NOT EXISTS storage_relationships (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id     UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
    source_id   UUID NOT NULL REFERENCES storage_sources(id) ON DELETE CASCADE,
    array_id    UUID REFERENCES storage_arrays(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    from_kind   TEXT NOT NULL,
    from_id     UUID NOT NULL,
    rel_type    TEXT NOT NULL,
    to_kind     TEXT NOT NULL,
    to_id       UUID NOT NULL,
    state       TEXT NOT NULL DEFAULT 'active',
    raw_attrs   JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_id, external_id),
    CHECK (octet_length(raw_attrs::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_relationships_tenant_site_state
    ON storage_relationships (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_relationships_tenant_array
    ON storage_relationships (tenant_id, array_id);

-- 12. storage_change_events: Append-only entity change log (created/changed/absent/removed).
CREATE TABLE IF NOT EXISTS storage_change_events (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id     UUID REFERENCES storage_sites(id) ON DELETE SET NULL,
    source_id   UUID REFERENCES storage_sources(id) ON DELETE SET NULL,
    array_id    UUID REFERENCES storage_arrays(id) ON DELETE SET NULL,
    entity_kind TEXT NOT NULL,
    entity_id   UUID NOT NULL,
    change_type TEXT NOT NULL CHECK (
        change_type IN ('created', 'changed', 'absent', 'removed', 'restored')
    ),
    diff_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (octet_length(diff_json::text) <= 8192)
);

CREATE INDEX IF NOT EXISTS idx_storage_change_events_tenant_observed
    ON storage_change_events (tenant_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_storage_change_events_tenant_array
    ON storage_change_events (tenant_id, array_id);

-- 13. storage_health_states: Evaluated health rule results with bounded evidence.
CREATE TABLE IF NOT EXISTS storage_health_states (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id      UUID REFERENCES storage_sites(id) ON DELETE SET NULL,
    array_id     UUID REFERENCES storage_arrays(id) ON DELETE CASCADE,
    entity_kind  TEXT NOT NULL,
    entity_id    UUID NOT NULL,
    rule_id      TEXT NOT NULL,
    severity     TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    state        TEXT NOT NULL CHECK (
        state IN ('ok', 'warning', 'critical', 'unknown', 'not_reporting', 'masked')
    ),
    reason       TEXT NOT NULL DEFAULT '',
    evidence     JSONB NOT NULL DEFAULT '{}'::jsonb,
    evaluated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, entity_kind, entity_id, rule_id),
    CHECK (octet_length(evidence::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_health_states_tenant_site_state
    ON storage_health_states (tenant_id, site_id, state);

CREATE INDEX IF NOT EXISTS idx_storage_health_states_tenant_array
    ON storage_health_states (tenant_id, array_id);

-- 14. storage_rule_overrides: Tenant/site/array threshold overrides and exclusions.
CREATE TABLE IF NOT EXISTS storage_rule_overrides (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    site_id     UUID REFERENCES storage_sites(id) ON DELETE CASCADE,
    array_id    UUID REFERENCES storage_arrays(id) ON DELETE CASCADE,
    rule_id     TEXT NOT NULL,
    enabled     BOOLEAN NOT NULL DEFAULT true,
    params_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    reason      TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (octet_length(params_json::text) <= 4096)
);

CREATE INDEX IF NOT EXISTS idx_storage_rule_overrides_tenant_rule
    ON storage_rule_overrides (tenant_id, rule_id, enabled);

CREATE INDEX IF NOT EXISTS idx_storage_rule_overrides_tenant_array
    ON storage_rule_overrides (tenant_id, array_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON
    storage_sites,
    storage_profile_packs,
    storage_sources,
    storage_arrays,
    storage_pools,
    storage_ports,
    storage_access_groups,
    storage_initiators,
    storage_volumes,
    storage_mappings,
    storage_relationships,
    storage_change_events,
    storage_health_states,
    storage_rule_overrides
TO zenvora_app;

ALTER TABLE storage_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_sites FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_sites
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_profile_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_profile_packs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_profile_packs
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_sources
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_arrays ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_arrays FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_arrays
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_pools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_pools
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_ports ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_ports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_ports
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_access_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_access_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_access_groups
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_initiators ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_initiators FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_initiators
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_volumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_volumes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_volumes
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_mappings
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_relationships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_relationships
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_change_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_change_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_change_events
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_health_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_health_states FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_health_states
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE storage_rule_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_rule_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON storage_rule_overrides
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP TABLE IF EXISTS storage_rule_overrides;
DROP TABLE IF EXISTS storage_health_states;
DROP TABLE IF EXISTS storage_change_events;
DROP TABLE IF EXISTS storage_relationships;
DROP TABLE IF EXISTS storage_mappings;
DROP TABLE IF EXISTS storage_volumes;
DROP TABLE IF EXISTS storage_initiators;
DROP TABLE IF EXISTS storage_access_groups;
DROP TABLE IF EXISTS storage_ports;
DROP TABLE IF EXISTS storage_pools;
DROP TABLE IF EXISTS storage_arrays;
DROP TABLE IF EXISTS storage_sources;
DROP TABLE IF EXISTS storage_profile_packs;
DROP TABLE IF EXISTS storage_sites;
