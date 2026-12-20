-- +goose Up
-- Phase 29 (U8: Alert Rules) schema extensions

ALTER TABLE alert_rules
    ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS runbook_url TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS target_type TEXT NOT NULL DEFAULT 'all'
        CHECK (target_type IN ('all', 'host', 'group', 'tag')),
    ADD COLUMN IF NOT EXISTS target_value TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS channel_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS last_triggered_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_eval_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_eval_error TEXT,
    ADD COLUMN IF NOT EXISTS last_eval_error_code TEXT;

ALTER TABLE webhook_targets
    ALTER COLUMN url SET DEFAULT '',
    ADD COLUMN IF NOT EXISTS channel_type TEXT NOT NULL DEFAULT 'webhook'
        CHECK (channel_type IN ('webhook', 'email', 'slack', 'teams', 'pagerduty', 'servicenow', 'jira')),
    ADD COLUMN IF NOT EXISTS config JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS last_test_status TEXT,
    ADD COLUMN IF NOT EXISTS last_tested_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_test_error TEXT;

CREATE TABLE IF NOT EXISTS alert_silences (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    rule_id      UUID REFERENCES alert_rules(id) ON DELETE CASCADE,
    target_type  TEXT NOT NULL CHECK (target_type IN ('all', 'rule', 'host', 'group', 'tag')),
    target_value TEXT NOT NULL DEFAULT '',
    reason       TEXT NOT NULL,
    starts_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    ends_at      TIMESTAMPTZ NOT NULL,
    created_by   UUID,
    cancelled_at TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_silences_tenant_ends
    ON alert_silences (tenant_id, ends_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON alert_silences TO zenvora_app;

ALTER TABLE alert_silences ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_silences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_silences
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON alert_silences;
DROP TABLE IF EXISTS alert_silences;

ALTER TABLE webhook_targets
    DROP COLUMN IF EXISTS last_test_error,
    DROP COLUMN IF EXISTS last_tested_at,
    DROP COLUMN IF EXISTS last_test_status,
    DROP COLUMN IF EXISTS config,
    DROP COLUMN IF EXISTS channel_type;

ALTER TABLE alert_rules
    DROP COLUMN IF EXISTS last_eval_error_code,
    DROP COLUMN IF EXISTS last_eval_error,
    DROP COLUMN IF EXISTS last_eval_at,
    DROP COLUMN IF EXISTS last_triggered_at,
    DROP COLUMN IF EXISTS owner,
    DROP COLUMN IF EXISTS channel_ids,
    DROP COLUMN IF EXISTS target_value,
    DROP COLUMN IF EXISTS target_type,
    DROP COLUMN IF EXISTS runbook_url,
    DROP COLUMN IF EXISTS description;
