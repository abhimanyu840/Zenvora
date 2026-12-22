-- +goose Up
-- Additive provenance and relationship freshness linkage columns on entity_relationships.
-- Missing provenance stays NULL (never fabricated as fresh/observed without evidence).
ALTER TABLE entity_relationships
    ADD COLUMN IF NOT EXISTS is_inferred        BOOLEAN,
    ADD COLUMN IF NOT EXISTS evidence_type      TEXT
        CHECK (evidence_type IS NULL OR evidence_type IN ('observed', 'inferred', 'declared', 'unknown')),
    ADD COLUMN IF NOT EXISTS source_instance_id UUID REFERENCES source_instances(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS observed_at        TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_at         TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_entity_rel_source_instance
    ON entity_relationships (tenant_id, source_instance_id)
    WHERE source_instance_id IS NOT NULL;

-- +goose Down
DROP INDEX IF EXISTS idx_entity_rel_source_instance;
ALTER TABLE entity_relationships
    DROP COLUMN IF EXISTS updated_at,
    DROP COLUMN IF EXISTS observed_at,
    DROP COLUMN IF EXISTS source_instance_id,
    DROP COLUMN IF EXISTS evidence_type,
    DROP COLUMN IF EXISTS is_inferred;
