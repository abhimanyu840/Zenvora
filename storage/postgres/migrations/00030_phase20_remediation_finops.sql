-- +goose Up
-- [HUMAN REVIEW] Phase 20 (DIFF-05 dry-run remediation & DIFF-07 hybrid FinOps):
-- Multi-tenant schema with FORCE ROW LEVEL SECURITY, composite FK tenant pinning,
-- decision immutability trigger, ServiceNow change_events deduplication index,
-- and FOCUS/on-prem cost record deduplication.
-- Requires human security review before applying to a live database (AGENTS.md).

-- 0. Partial unique index for ServiceNow change_events idempotency/deduplication
CREATE UNIQUE INDEX IF NOT EXISTS uq_change_events_servicenow_sys_id
    ON change_events (tenant_id, source, (metadata->>'sys_id'))
    WHERE source = 'servicenow' AND metadata ? 'sys_id';

-- 0b. Support atomic pending_approval -> dispatching claim on incident_tickets (DIFF-02)
ALTER TABLE incident_tickets
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE incident_tickets
    DROP CONSTRAINT IF EXISTS incident_tickets_status_check;
ALTER TABLE incident_tickets
    ADD CONSTRAINT incident_tickets_status_check
    CHECK (status IN ('pending_approval', 'dispatching', 'created', 'rejected', 'failed'));

-- 1. Dry-run remediation runbooks (DIFF-05)
CREATE TABLE IF NOT EXISTS remediation_runbooks (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    slug                TEXT NOT NULL,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    action_type         TEXT NOT NULL DEFAULT 'dry_run_only'
        CHECK (action_type IN ('dry_run_only')),
    parameters_schema   JSONB NOT NULL DEFAULT '{}'::jsonb,
    requires_two_person BOOLEAN NOT NULL DEFAULT true,
    enabled             BOOLEAN NOT NULL DEFAULT true,
    created_by          UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, slug),
    UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_remediation_runbooks_tenant_enabled
    ON remediation_runbooks (tenant_id, enabled, updated_at DESC);

-- 2. Dry-run remediation approval requests (DIFF-05)
CREATE TABLE IF NOT EXISTS remediation_requests (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    runbook_id          UUID NOT NULL,
    FOREIGN KEY (tenant_id, runbook_id)
        REFERENCES remediation_runbooks (tenant_id, id) ON DELETE RESTRICT,
    incident_id         UUID,
    target_entity       TEXT NOT NULL DEFAULT '',
    parameters          JSONB NOT NULL DEFAULT '{}'::jsonb,
    dry_run_preview     JSONB NOT NULL DEFAULT '{}'::jsonb,
    status              TEXT NOT NULL DEFAULT 'pending_approval'
        CHECK (status IN ('pending_approval', 'approved_dry_run', 'rejected')),
    requires_two_person BOOLEAN NOT NULL DEFAULT true,
    requested_by        UUID,
    decided_by          UUID,
    decision_reason     TEXT NOT NULL DEFAULT '',
    decided_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_remediation_requests_tenant_status
    ON remediation_requests (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_remediation_requests_tenant_runbook
    ON remediation_requests (tenant_id, runbook_id, created_at DESC);

-- [HUMAN REVIEW] Immutability trigger: decided remediation requests cannot be
-- mutated or deleted, and DELETE is forbidden on all remediation_requests rows.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION trg_remediation_requests_immutable()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'remediation_requests rows are immutable; DELETE is forbidden'
            USING ERRCODE = '42501';
    END IF;

    IF OLD.status <> 'pending_approval' THEN
        RAISE EXCEPTION 'remediation_requests row with status % is immutable; UPDATE is forbidden', OLD.status
            USING ERRCODE = '42501';
    END IF;

    IF NEW.status NOT IN ('approved_dry_run', 'rejected') THEN
        RAISE EXCEPTION 'remediation_requests transition from % to % is not permitted', OLD.status, NEW.status
            USING ERRCODE = '42501';
    END IF;

    IF NEW.requires_two_person IS DISTINCT FROM OLD.requires_two_person THEN
        RAISE EXCEPTION 'remediation_requests.requires_two_person cannot be modified on decision'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;
-- +goose StatementEnd

DROP TRIGGER IF EXISTS trg_remediation_requests_immutable ON remediation_requests;
CREATE TRIGGER trg_remediation_requests_immutable
    BEFORE UPDATE OR DELETE ON remediation_requests
    FOR EACH ROW EXECUTE FUNCTION trg_remediation_requests_immutable();

-- 3. Hybrid FinOps rate cards (DIFF-07)
CREATE TABLE IF NOT EXISTS finops_rate_cards (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name             TEXT NOT NULL,
    currency         CHAR(3) NOT NULL DEFAULT 'USD',
    cpu_core_hour    DOUBLE PRECISION NOT NULL CHECK (cpu_core_hour >= 0),
    ram_gb_hour      DOUBLE PRECISION NOT NULL CHECK (ram_gb_hour >= 0),
    storage_tb_month DOUBLE PRECISION NOT NULL CHECK (storage_tb_month >= 0),
    is_default       BOOLEAN NOT NULL DEFAULT false,
    effective_from   TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to     TIMESTAMPTZ,
    created_by       UUID,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

CREATE INDEX IF NOT EXISTS idx_finops_rate_cards_tenant_effective
    ON finops_rate_cards (tenant_id, is_default, effective_from DESC);

-- 4. Hybrid FinOps cost records (FOCUS CSV & on-prem estimates) (DIFF-07)
CREATE TABLE IF NOT EXISTS finops_cost_records (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source               TEXT NOT NULL
        CHECK (source IN ('focus_csv', 'onprem_estimate')),
    row_sha256           TEXT NOT NULL,
    billing_period_start TIMESTAMPTZ NOT NULL,
    billing_period_end   TIMESTAMPTZ NOT NULL,
    service_name         TEXT NOT NULL DEFAULT '',
    resource_id          TEXT NOT NULL DEFAULT '',
    currency             CHAR(3) NOT NULL DEFAULT 'USD',
    billed_cost          DOUBLE PRECISION NOT NULL CHECK (billed_cost >= 0),
    effective_cost       DOUBLE PRECISION NOT NULL CHECK (effective_cost >= 0),
    usage_quantity       DOUBLE PRECISION NOT NULL DEFAULT 0,
    usage_unit           TEXT NOT NULL DEFAULT '',
    metadata             JSONB NOT NULL DEFAULT '{}'::jsonb,
    imported_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, row_sha256)
);

CREATE INDEX IF NOT EXISTS idx_finops_cost_records_tenant_period
    ON finops_cost_records (tenant_id, billing_period_start DESC, source);

CREATE INDEX IF NOT EXISTS idx_finops_cost_records_tenant_service
    ON finops_cost_records (tenant_id, service_name, billing_period_start DESC);

-- [HUMAN REVIEW] Least-privilege DML grants for application role (AGENTS.md security gate)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    remediation_runbooks,
    remediation_requests,
    finops_rate_cards,
    finops_cost_records
TO zenvora_app;

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE remediation_runbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE remediation_runbooks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON remediation_runbooks;
CREATE POLICY tenant_isolation ON remediation_runbooks
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE remediation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE remediation_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON remediation_requests;
CREATE POLICY tenant_isolation ON remediation_requests
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE finops_rate_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE finops_rate_cards FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON finops_rate_cards;
CREATE POLICY tenant_isolation ON finops_rate_cards
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- [HUMAN REVIEW] Tenant isolation policy (AGENTS.md security gate)
ALTER TABLE finops_cost_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE finops_cost_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON finops_cost_records;
CREATE POLICY tenant_isolation ON finops_cost_records
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON finops_cost_records;
DROP TABLE IF EXISTS finops_cost_records;

DROP POLICY IF EXISTS tenant_isolation ON finops_rate_cards;
DROP TABLE IF EXISTS finops_rate_cards;

DROP TRIGGER IF EXISTS trg_remediation_requests_immutable ON remediation_requests;
DROP FUNCTION IF EXISTS trg_remediation_requests_immutable();
DROP POLICY IF EXISTS tenant_isolation ON remediation_requests;
DROP TABLE IF EXISTS remediation_requests;

DROP POLICY IF EXISTS tenant_isolation ON remediation_runbooks;
DROP TABLE IF EXISTS remediation_runbooks;

DROP INDEX IF EXISTS uq_change_events_servicenow_sys_id;

ALTER TABLE incident_tickets
    DROP CONSTRAINT IF EXISTS incident_tickets_status_check;
ALTER TABLE incident_tickets
    ADD CONSTRAINT incident_tickets_status_check
    CHECK (status IN ('pending_approval', 'created', 'rejected', 'failed'));
ALTER TABLE incident_tickets
    DROP COLUMN IF EXISTS idempotency_key;
