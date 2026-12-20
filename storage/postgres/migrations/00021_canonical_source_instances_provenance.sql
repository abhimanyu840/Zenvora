-- +goose Up
-- Canonical Envelope, Multi-Instance Source Registry, Four-Timestamp Provenance,
-- Per-Signal Freshness States, and Idempotent Sync Checkpoints (ADR-009, ADR-010, ADR-014).
-- Strictly additive expand migration: legacy columns and unique keys remain intact.
-- [HUMAN REVIEW] Multi-tenant row-level security policies and zenvora_app grants below require human review per AGENTS.md.

-- 1. Multi-instance source registry (contracts/v1/source-instance.v1.schema.json)
CREATE TABLE IF NOT EXISTS source_instances (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    instance_key            TEXT NOT NULL,
    source_type             TEXT NOT NULL,
    display_name            TEXT NOT NULL,
    operating_mode          TEXT NOT NULL DEFAULT 'standalone'
        CHECK (operating_mode IN ('standalone', 'aggregation', 'coexist_day1')),
    site_id                 TEXT,
    enabled                 BOOLEAN NOT NULL DEFAULT true,
    paused                  BOOLEAN NOT NULL DEFAULT false,
    pause_reason            TEXT,
    cadence_seconds         INTEGER
        CHECK (cadence_seconds IS NULL OR (cadence_seconds >= 1 AND cadence_seconds <= 604800)),
    endpoint_url            TEXT,
    secret_ref              TEXT, -- Vault KVv2 relative path only; raw secrets are forbidden
    mapping_profile_id      TEXT,
    mapping_profile_version TEXT,
    tls_verify              BOOLEAN NOT NULL DEFAULT true,
    health_status           TEXT NOT NULL DEFAULT 'unknown'
        CHECK (health_status IN ('healthy', 'degraded', 'credential_error', 'unreachable', 'unknown')),
    labels                  JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, instance_key)
);

-- 2. Per-signal cadence-derived freshness state (contracts/v1/freshness-state.v1.schema.json)
CREATE TABLE IF NOT EXISTS freshness_states (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id    UUID NOT NULL REFERENCES source_instances(id) ON DELETE CASCADE,
    signal_type           TEXT NOT NULL
        CHECK (signal_type IN ('metrics', 'logs', 'events', 'alerts', 'flows', 'entities', 'relationships', 'inventory')),
    freshness_state       TEXT NOT NULL
        CHECK (freshness_state IN ('fresh', 'delayed', 'stale', 'paused', 'never_seen', 'unavailable')),
    source_health_status  TEXT NOT NULL
        CHECK (source_health_status IN ('healthy', 'degraded', 'credential_error', 'unreachable', 'unknown')),
    cadence_seconds       INTEGER
        CHECK (cadence_seconds IS NULL OR (cadence_seconds >= 1 AND cadence_seconds <= 604800)),
    delayed_after_seconds INTEGER NOT NULL CHECK (delayed_after_seconds >= 30),
    stale_after_seconds   INTEGER NOT NULL CHECK (stale_after_seconds >= 60),
    last_observed_time    TIMESTAMPTZ,
    last_collected_time   TIMESTAMPTZ,
    last_ingested_time    TIMESTAMPTZ,
    age_seconds           DOUBLE PRECISION CHECK (age_seconds IS NULL OR age_seconds >= 0),
    pause_reason          TEXT,
    evaluated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_instance_id, signal_type)
);

-- 3. Idempotent sync checkpoints & tombstone safety valve (contracts/v1/sync-checkpoint.v1.schema.json)
CREATE TABLE IF NOT EXISTS sync_checkpoints (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_instance_id          UUID NOT NULL REFERENCES source_instances(id) ON DELETE CASCADE,
    signal_type                 TEXT NOT NULL
        CHECK (signal_type IN ('metrics', 'logs', 'events', 'alerts', 'flows', 'entities', 'relationships', 'inventory')),
    stream_name                 TEXT NOT NULL,
    sync_mode                   TEXT NOT NULL
        CHECK (sync_mode IN ('full_sync', 'incremental_watermark', 'event_stream')),
    sync_status                 TEXT NOT NULL
        CHECK (sync_status IN ('idle', 'running', 'partial_failure', 'failed', 'blocked_mass_delete', 'paused')),
    run_id                      UUID,
    committed_watermark         TIMESTAMPTZ,
    committed_cursor            TEXT,
    pending_cursor              TEXT,
    overlap_seconds             INTEGER NOT NULL DEFAULT 60
        CHECK (overlap_seconds >= 0 AND overlap_seconds <= 86400),
    last_successful_sync_at     TIMESTAMPTZ,
    last_full_sync_completed_at TIMESTAMPTZ,
    records_upserted            BIGINT NOT NULL DEFAULT 0,
    records_skipped_unchanged   BIGINT NOT NULL DEFAULT 0,
    records_failed              BIGINT NOT NULL DEFAULT 0,
    last_error_code             TEXT,
    last_error_message          TEXT,
    tombstone_policy            JSONB NOT NULL DEFAULT '{}'::jsonb,
    tombstone_stats             JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_instance_id, signal_type, stream_name)
);

-- 4. Additive provenance extension to entity_source_records (legacy UNIQUE preserved for expand window)
ALTER TABLE entity_source_records
    ADD COLUMN IF NOT EXISTS source_instance_id      UUID REFERENCES source_instances(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS source_type             TEXT,
    ADD COLUMN IF NOT EXISTS source_event_time       TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS observed_time           TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS collected_time          TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ingested_time           TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS mapping_profile_id      TEXT,
    ADD COLUMN IF NOT EXISTS mapping_profile_version TEXT,
    ADD COLUMN IF NOT EXISTS ingestion_mode          TEXT,
    ADD COLUMN IF NOT EXISTS raw_record_ref          TEXT,
    ADD COLUMN IF NOT EXISTS idempotency_key         TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uidx_entity_source_records_instance_ext
    ON entity_source_records (tenant_id, source_instance_id, external_id)
    WHERE source_instance_id IS NOT NULL;

-- 5. Deterministic backfill from legacy (tenant_id, source_system) rows
INSERT INTO source_instances (
    tenant_id,
    instance_key,
    source_type,
    display_name
)
SELECT DISTINCT
    esr.tenant_id,
    'legacy-' || regexp_replace(lower(esr.source_system), '[^a-z0-9._-]', '-', 'g'),
    lower(esr.source_system),
    'Legacy ' || esr.source_system
FROM entity_source_records esr
WHERE esr.source_system IS NOT NULL
  AND btrim(esr.source_system) <> ''
ON CONFLICT (tenant_id, instance_key) DO NOTHING;

UPDATE entity_source_records esr
SET
    source_instance_id = si.id,
    source_type        = COALESCE(esr.source_type, lower(esr.source_system)),
    observed_time      = COALESCE(esr.observed_time, esr.last_seen_at),
    collected_time     = COALESCE(esr.collected_time, esr.last_seen_at),
    ingested_time      = COALESCE(esr.ingested_time, esr.last_seen_at)
FROM source_instances si
WHERE esr.source_instance_id IS NULL
  AND si.tenant_id = esr.tenant_id
  AND si.instance_key = 'legacy-' || regexp_replace(lower(esr.source_system), '[^a-z0-9._-]', '-', 'g');

-- 6. Grants and row-level security
-- [HUMAN REVIEW] Application role grants and tenant isolation policies (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON source_instances, freshness_states, sync_checkpoints TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE source_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE source_instances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON source_instances;
CREATE POLICY tenant_isolation ON source_instances
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE freshness_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE freshness_states FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON freshness_states;
CREATE POLICY tenant_isolation ON freshness_states
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE sync_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_checkpoints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sync_checkpoints;
CREATE POLICY tenant_isolation ON sync_checkpoints
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
-- Rollback safety: during application rollback, leave additive nullable columns in place (ADR-014:28-31).
-- Only run Goose Down on isolated rollback environments.
DROP INDEX IF EXISTS uidx_entity_source_records_instance_ext;
ALTER TABLE entity_source_records
    DROP COLUMN IF EXISTS idempotency_key,
    DROP COLUMN IF EXISTS raw_record_ref,
    DROP COLUMN IF EXISTS ingestion_mode,
    DROP COLUMN IF EXISTS mapping_profile_version,
    DROP COLUMN IF EXISTS mapping_profile_id,
    DROP COLUMN IF EXISTS ingested_time,
    DROP COLUMN IF EXISTS collected_time,
    DROP COLUMN IF EXISTS observed_time,
    DROP COLUMN IF EXISTS source_event_time,
    DROP COLUMN IF EXISTS source_type,
    DROP COLUMN IF EXISTS source_instance_id;

DROP POLICY IF EXISTS tenant_isolation ON sync_checkpoints;
DROP TABLE IF EXISTS sync_checkpoints;
DROP POLICY IF EXISTS tenant_isolation ON freshness_states;
DROP TABLE IF EXISTS freshness_states;
DROP POLICY IF EXISTS tenant_isolation ON source_instances;
DROP TABLE IF EXISTS source_instances;
