---
phase: 52-deterministic-open-box-event-correlation-3rd-party-alert-web
plan: 01
subsystem: database, auth
tags: [postgres, rls, security-definer, rbac, webhooks, correlation]
requires:
  - phase: 00021_canonical_source_instances_provenance
    provides: source_instances(id) foreign key target
  - phase: 00001_init_core
    provides: tenants(id), entities(id), incidents(id)
  - phase: 00004_topology_correlation
    provides: incident_alerts table
provides:
  - Additive Postgres migration 00024_phase52_event_correlation.sql with 5 tenant-isolated tables and resolve_webhook_endpoint(UUID)
  - webhooks:read RBAC permission for viewer/operator/auditor/admin roles in api/app/rbac.py
affects:
  - 52-02 (alert webhook ingestion & normalization)
  - 52-03 (open-box correlation engine & policy API)
tech-stack:
  added: []
  patterns:
    - "Pre-RLS SECURITY DEFINER lookup (resolve_webhook_endpoint) with SET search_path = public and GRANT EXECUTE TO zenvora_app"
    - "FORCE ROW LEVEL SECURITY with nullif(current_setting('app.tenant_id', true), '')::uuid on all 5 new tables"
    - "Partial unique index idx_alert_events_active_dedup on (tenant_id, source_instance_id, fingerprint) for active alert deduplication"
key-files:
  created:
    - storage/postgres/migrations/00024_phase52_event_correlation.sql
  modified:
    - api/app/rbac.py
decisions:
  - "Kept webhooks:write restricted to _ADMIN_PERMISSIONS while adding webhooks:read to _VIEWER_PERMISSIONS (inherited by operator, auditor, admin)."
  - "Added standard tenant/status/incident indexes on alert_events, webhook_endpoints, and open_box_correlation_policies alongside idx_alert_events_active_dedup."
metrics:
  tasks: 2/3 (Task 3 human-review checkpoint deferred to phase completion per orchestrator)
  completed_date: 2026-12-17
status: complete
---

# Phase 52 Plan 01: Postgres Schema, RLS & RBAC Foundation Summary

**Additive Phase 52 PostgreSQL schema (`00024_phase52_event_correlation.sql`) with `FORCE ROW LEVEL SECURITY`, `zenvora_app` grants, `resolve_webhook_endpoint` `SECURITY DEFINER` lookup, and `webhooks:read` RBAC permission.**

## Performance

- **Tasks executed:** 2 automated/implementation tasks (`Task 1`, `Task 2`); `Task 3` (`[HUMAN REVIEW]` checkpoint) deferred to orchestrator phase completion gate.
- **Files created:** 1 (`storage/postgres/migrations/00024_phase52_event_correlation.sql`)
- **Files modified:** 1 (`api/app/rbac.py`)

## Accomplishments

1. **Additive Postgres Migration (`storage/postgres/migrations/00024_phase52_event_correlation.sql`):**
   - Created `webhook_endpoints` (`auth_mode IN ('hmac_sha256', 'bearer', 'basic')`, `secret_ref`, `allowed_ips`, `auto_resolve_incident`, FK to `source_instances(id)`).
   - Created `SECURITY DEFINER` function `resolve_webhook_endpoint(p_endpoint_id UUID)` (`STABLE`, `SET search_path = public`, `GRANT EXECUTE TO zenvora_app`) returning endpoint metadata and verified `tenant_id` without exposing raw secrets.
   - Created `open_box_correlation_policies` (`version`, `name`, `enabled`, `policy_json`, `updated_by`).
   - Created `alert_events` aligned with `contracts/v1/alert-event.v1.schema.json`, enforcing `octet_length(original_payload_json) <= 16384`, status/severity/flapping_state CHECK constraints, `dedup_count >= 1`, and partial unique index `idx_alert_events_active_dedup` on `(tenant_id, source_instance_id, fingerprint) WHERE status IN ('firing', 'acknowledged', 'suppressed')`.
   - Created `alert_flapping_state` with PK `(tenant_id, source_instance_id, fingerprint)` and `storm_circuit_breakers` with PK `(tenant_id, source_instance_id)`.
   - Added additive columns `alert_count` and `correlation_tags` on `incidents`, and `alert_event_id` and `correlation_explanation` on `incident_alerts`.
   - Applied `GRANT SELECT, INSERT, UPDATE, DELETE ... TO zenvora_app`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid` policies on all 5 new tables, with full `-- +goose Down` rollback.

2. **RBAC Permission (`api/app/rbac.py`):**
   - Added `"webhooks:read"` to `_VIEWER_PERMISSIONS` (inherited by `viewer`, `operator`, `auditor`, `admin`), while keeping `"webhooks:write"` restricted to `_ADMIN_PERMISSIONS`.

## Verification Results

- **Task 1 (`00024_phase52_event_correlation.sql` structure check):**
  - Command: `Select-String -Path "storage\postgres\migrations\00024_phase52_event_correlation.sql" -Pattern "FORCE ROW LEVEL SECURITY" ...`
  - Output: `00024 migration structure verified` (exit code 0)
- **Task 2 (`api/app/rbac.py` permissions & lint):**
  - Command: `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -c "from app.rbac import ROLE_PERMISSIONS; assert 'webhooks:read' in ROLE_PERMISSIONS['viewer']; assert 'webhooks:write' in ROLE_PERMISSIONS['admin']; assert 'webhooks:write' not in ROLE_PERMISSIONS['viewer']; print('RBAC permissions verified')"; api\.venv\Scripts\python.exe -m ruff check api/app/rbac.py`
  - Output:
    - `RBAC permissions verified`
    - `All checks passed!`

## Deviations from Plan

None - Tasks 1 and 2 executed as written. Task 3 (`checkpoint:human-verify`) was not paused on mid-execution per orchestrator instruction and is surfaced below for phase-completion gating. No `git commit` was run per orchestrator instruction.

## [HUMAN REVIEW] Items for Phase Completion Gate

1. **`storage/postgres/migrations/00024_phase52_event_correlation.sql`:**
   - Verify all 5 new tables (`webhook_endpoints`, `open_box_correlation_policies`, `alert_events`, `alert_flapping_state`, `storm_circuit_breakers`) enforce `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid` with `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants.
   - Verify `resolve_webhook_endpoint(p_endpoint_id UUID)` uses `SECURITY DEFINER`, `STABLE`, `SET search_path = public`, `GRANT EXECUTE ... TO zenvora_app`, and returns only endpoint metadata + `secret_ref` (never raw secrets).
2. **`api/app/rbac.py`:**
   - Verify `"webhooks:read"` is granted to `_VIEWER_PERMISSIONS` (viewers+) while `"webhooks:write"` remains restricted to `_ADMIN_PERMISSIONS`.

## Self-Check: PASSED

- `storage/postgres/migrations/00024_phase52_event_correlation.sql`: Created and verified.
- `api/app/rbac.py`: Modified and verified (`ROLE_PERMISSIONS` assertions + `ruff check`).
- `52-01-SUMMARY.md`: Created.
